import type * as TF from '@tensorflow/tfjs'
import { BOARD_H, BOARD_W, cellX, cellY, FRETS, STRINGS } from './board'
import type { NeckMaps } from './neck'
import { MAP_H, MAP_W, NET_H, NET_W } from './track'

/**
 * The two networks trained for this app, run in the browser with TensorFlow.js: one finds the neck
 * in a picture, one reads the fretting hand off the level fingerboard. Their weights are in
 * public/hands/, about 1.6 megabytes together.
 */
interface Entry {
  name: string
  shape: number[]
  /** Weights are stored as 16-bit whole numbers times this. */
  scale: number
  offset: number
}

type Tensors = Map<string, TF.Tensor>

let tf: typeof TF
let neck: Tensors
let hand: Tensors
let loading: Promise<void> | null = null

function unpack(data: ArrayBuffer, entries: Entry[]): Tensors {
  const all = new Int16Array(data)
  const out: Tensors = new Map()
  for (const e of entries) {
    const size = e.shape.reduce((a, b) => a * b, 1)
    const values = new Float32Array(size)
    for (let i = 0; i < size; i++) values[i] = all[e.offset + i] * e.scale
    out.set(e.name, tf.tensor(values, e.shape))
  }
  return out
}

/** Load both networks (once). */
export function loadNets(base = `${import.meta.env.BASE_URL}hands/`): Promise<void> {
  loading ??= (async () => {
    tf = await import('@tensorflow/tfjs')
    await tf.ready()
    const get = async (path: string) => {
      const r = await fetch(base + path)
      if (!r.ok) throw new Error('The hand reader could not be loaded.')
      return r
    }
    const [index, data] = await Promise.all([get('nets.json').then((r) => r.json()), get('nets.bin').then((r) => r.arrayBuffer())])
    neck = unpack(data, index.neck)
    hand = unpack(data, index.hand)
  })().catch((err) => {
    loading = null
    throw err
  })
  return loading
}

function layers(weights: Tensors) {
  const conv = (x: TF.Tensor4D, name: string, stride = 1, relu = true) => {
    const k = weights.get(`${name}.w`) as TF.Tensor4D
    const y = tf.conv2d(x, k, stride, k.shape[0] === 1 ? 'valid' : 1).add(weights.get(`${name}.b`)!) as TF.Tensor4D
    return relu ? tf.relu(y) : y
  }
  const join = (low: TF.Tensor4D, high: TF.Tensor4D) => tf.concat([tf.image.resizeNearestNeighbor(low, [high.shape[1], high.shape[2]]), high], 3)
  return { conv, join }
}

/** Mark frets, strings, board and nut in a picture of NET_W × NET_H blue-green-red values 0..1. */
export async function markNeck(picture: Float32Array): Promise<NeckMaps> {
  await loadNets()
  const out = tf.tidy(() => {
    const { conv, join } = layers(neck)
    const x = tf.tensor4d(picture, [1, NET_H, NET_W, 3])
    const a = conv(conv(x, 'i', 2), 'i2')
    const b = conv(conv(a, 'd1', 2), 'd1b')
    const c = conv(conv(b, 'd2', 2), 'd2b')
    const d = conv(conv(c, 'd3', 2), 'd3b')
    const e = conv(conv(conv(d, 'd4', 2), 'd4b'), 'd4c')
    let y = conv(join(e, d), 'u3')
    y = conv(join(y, c), 'u2')
    y = conv(join(y, b), 'u1')
    y = conv(join(y, a), 'u0')
    return tf.sigmoid(conv(y, 'o', 1, false)).transpose([0, 3, 1, 2])
  })
  const all = (await out.data()) as Float32Array
  out.dispose()
  const n = MAP_W * MAP_H
  return { w: MAP_W, h: MAP_H, frets: all.subarray(0, n), strings: all.subarray(n, 2 * n), board: all.subarray(2 * n, 3 * n), nut: all.subarray(3 * n, 4 * n) }
}

/** What the reader sees on each string (1-6) and fret (1-20) of the level fingerboard. */
export interface HandCells {
  /** Log-odds that a finger stops the string there, at (string − 1) × 20 + fret − 1; NaN where nothing can be seen. */
  press: Float32Array
  /** For the same places, how strongly each finger 1-4 looks to be the one, four values each. */
  finger: Float32Array
}

/** Read the fretting hand off a level fingerboard (see levelBoard). */
export async function readHand(board: Float32Array): Promise<HandCells> {
  await loadNets()
  const out = tf.tidy(() => {
    const { conv, join } = layers(hand)
    const x = tf.tensor4d(board, [1, BOARD_H, BOARD_W, 3])
    const a = conv(x, 'a', 2)
    const b = conv(conv(a, 'b', 2), 'b2')
    const c = conv(conv(b, 'c', 2), 'c2')
    const d = conv(conv(conv(c, 'd', 2), 'd2'), 'd3')
    const y = conv(conv(join(conv(join(d, c), 'uc'), b), 'ub'), 'ub2')
    // The features at the spot where a fingertip would be for each string and fret.
    const boxes: number[][] = []
    const [, fh, fw, depth] = y.shape
    for (let s = 1; s <= STRINGS; s++)
      for (let f = 1; f <= FRETS; f++) {
        const u = Math.min(1, (cellX(f) / 4 - 0.5) / (fw - 1))
        const v = (cellY(s) / 4 - 0.5) / (fh - 1)
        boxes.push([v, u, v, u])
      }
    const at = tf.image.cropAndResize(y, boxes, new Array<number>(boxes.length).fill(0), [1, 1]).reshape([boxes.length, depth]) as TF.Tensor2D
    const h = tf.relu(tf.matMul(at, hand.get('h1.w') as TF.Tensor2D).add(hand.get('h1.b')!)) as TF.Tensor2D
    return tf.matMul(h, hand.get('h2.w') as TF.Tensor2D).add(hand.get('h2.b')!)
  })
  const all = await out.data()
  out.dispose()
  const n = STRINGS * FRETS
  const cells: HandCells = { press: new Float32Array(n), finger: new Float32Array(n * 4) }
  for (let i = 0; i < n; i++) {
    cells.press[i] = all[i * 5]
    for (let k = 0; k < 4; k++) cells.finger[i * 4 + k] = all[i * 5 + 1 + k]
    // The last fret's place is past the edge of the picture: nothing can be seen there.
    if (i % FRETS === FRETS - 1) cells.press[i] = NaN
  }
  return cells
}
