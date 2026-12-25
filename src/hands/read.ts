import type { HandLandmarker } from '@mediapipe/tasks-vision'
import wasmLoader from '../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.js?url'
import wasmBinary from '../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.wasm?url'
import { openVideo } from '../tabread/seek'
import type { NoteEvent } from '../transcribe/types'
import { FRETS, levelBoard, type Picture, STRINGS } from './board'
import { seeNote } from './evidence'
import { lookAt } from './look'
import { apply, fretX, invert, type Mat3, neckFrame, renumber, stringY } from './neck'
import { type HandCells, loadNets, markNeck, readHand } from './nets'
import { type HandFrame, numberRuns } from './number'
import type { Seen } from './seen'
import { NeckTracker, steady } from './track'

/** Frames are read at this width, whatever the video's size. */
const WIDTH = 1280
/** Frames looked at first, to find where the hands are and whether they can be read at all. */
const PEEK = 16
/** Notes this close together are one onset, read from the same frames. */
const TOGETHER = 0.045
/** The fretting hand is read this long after an onset (it is certain to be down), the picking hand just before and at it. */
const FRETTED = 0.07
const PLUCKED = [-0.05, 0]
/** A hand that can be read for less than this share of the notes is left out altogether. */
export const ENOUGH = 0.3
/** The last fret of most classical guitars. */
const LAST = 19
/** A finger shows somewhere on the board when a place reaches these log-odds. */
const SHOWS = -0.5

/** How much of the piece a hand could be read for; it was used only if `used`. */
export interface HandView {
  share: number
  used: boolean
}

export interface HandReading {
  /** For each note given, what the video showed as it was played. */
  seen: Array<Seen | undefined>
  fretting: HandView
  picking: HandView
}

type Point = { x: number; y: number }

async function landmarker(running: 'IMAGE' | 'VIDEO', hands: number): Promise<HandLandmarker> {
  const { HandLandmarker } = await import('@mediapipe/tasks-vision')
  return HandLandmarker.createFromOptions(
    { wasmLoaderPath: wasmLoader, wasmBinaryPath: wasmBinary },
    {
      baseOptions: { modelAssetPath: `${import.meta.env.BASE_URL}hands/hand_landmarker.task`, delegate: 'CPU' },
      runningMode: running,
      numHands: hands,
      minHandDetectionConfidence: running === 'IMAGE' ? 0.2 : 0.3,
      minHandPresenceConfidence: 0.4,
      minTrackingConfidence: 0.4,
    },
  )
}

/** Thumb, index, middle and ring fingertips among the 21 points of a hand. */
const TIPS = [4, 8, 12, 16]

/** Half a hand at the edge of the picture cannot be read: a place counts only when the picture reaches past it. */
const MARGIN = 1.3

function hideEdges(cells: HandCells, toBoard: Mat3, w: number, h: number): void {
  const toPicture = invert(toBoard)
  for (let f = 1; f <= FRETS; f++)
    for (let s = 1; s <= STRINGS; s++) {
      const inside = [f - 0.35 - MARGIN, f - 0.35 + MARGIN].every((k) => {
        const [x, y] = apply(toPicture, fretX(k), stringY(s, fretX(k)))
        return x > 0 && y > 0 && x < w && y < h
      })
      if (!inside) cells.press[(s - 1) * FRETS + f - 1] = NaN
    }
}

const middle = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b)
  return s[s.length >> 1]
}

/**
 * Read both hands off a video at every note: where the fretting hand's fingers stand on the
 * fingerboard, and where the picking hand's fingertips are across the strings. The angle of the
 * camera does not matter and the headstock need not be in view, but a hand that cannot be made out
 * for enough of the notes is reported and left out. Everything happens in the browser. Returns null
 * when no guitar neck is found.
 *
 * `from` is where in the video the recording that `notes` come from begins.
 */
export async function readHands(file: Blob, notes: NoteEvent[], tuning: number[], from: number, onProgress: (fraction: number) => void = () => {}): Promise<HandReading | null> {
  await loadNets()
  const video = await openVideo(file)
  const makers: HandLandmarker[] = []
  try {
    const width = WIDTH
    const height = Math.round((video.height * WIDTH) / video.width)
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) return null
    const show = async (t: number) => {
      await video.seek(Math.max(0, Math.min(video.duration - 0.05, t + from)))
      ctx.drawImage(video.element, 0, 0, width, height)
    }
    const picture = (): Picture => ctx.getImageData(0, 0, width, height)
    let now: Picture
    const tracker = () => new NeckTracker(width, height, [1, 0], (view) => markNeck(lookAt(now, view)))

    const onsets: number[] = []
    for (const n of [...notes].sort((a, b) => a.start - b.start)) if (!onsets.length || n.start - onsets[onsets.length - 1] > TOGETHER) onsets.push(n.start)
    if (!onsets.length) return null

    // A first look: is there a neck, and where is the hand that plucks?
    const scout = await landmarker('IMAGE', 2)
    makers.push(scout)
    const boxes: Array<[number, number, number, number]> = []
    let necks = 0
    const peeks = Math.min(PEEK, onsets.length)
    for (let k = 0; k < peeks; k++) {
      await show(onsets[Math.floor(((k + 0.5) * onsets.length) / peeks)])
      now = picture()
      const neck = await tracker().step(0)
      if (neck) {
        necks++
        for (const hand of scout.detect(canvas).landmarks) {
          const at = hand.map((p: Point) => ({ x: p.x * width, y: p.y * height }))
          // Beyond the end of the fingerboard, or nearly: the plucking hand.
          const along = middle(TIPS.map((i) => apply(neck.toBoard, at[i].x, at[i].y)[0]))
          if (along < fretX(15) || along > 900) continue
          const xs = at.map((p) => p.x)
          const ys = at.map((p) => p.y)
          boxes.push([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)])
        }
      }
      onProgress((0.08 * (k + 1)) / peeks)
    }
    if (necks < peeks * 0.25) return null

    let crop: { x: number; y: number; w: number; h: number } | null = null
    let picker: HandLandmarker | null = null
    if (boxes.length >= Math.max(3, peeks * 0.25)) {
      const size = middle(boxes.map((b) => Math.max(b[2] - b[0], b[3] - b[1])))
      const x0 = Math.max(0, middle(boxes.map((b) => b[0])) - 0.7 * size)
      const y0 = Math.max(0, middle(boxes.map((b) => b[1])) - 0.7 * size)
      const x1 = Math.min(width, middle(boxes.map((b) => b[2])) + 0.7 * size)
      const y1 = Math.min(height, middle(boxes.map((b) => b[3])) + 0.7 * size)
      // The hand reader wants a square picture; what lies outside the frame stays black.
      const side = Math.round(Math.max(x1 - x0, y1 - y0))
      crop = { x: Math.round((x0 + x1 - side) / 2), y: Math.round((y0 + y1 - side) / 2), w: side, h: side }
      picker = await landmarker('VIDEO', 1)
      makers.push(picker)
    }
    const small = document.createElement('canvas')
    if (crop) {
      small.width = crop.w
      small.height = crop.h
    }
    const smallCtx = small.getContext('2d')!
    let stamp = 0
    const pluckingTips = (): Point[] | null => {
      if (!crop || !picker) return null
      smallCtx.drawImage(canvas, crop.x, crop.y, crop.w, crop.h, 0, 0, crop.w, crop.h)
      const hand = picker.detectForVideo(small, (stamp += 33)).landmarks[0] as Point[] | undefined
      return hand ? TIPS.map((i) => ({ x: crop!.x + hand[i].x * crop!.w, y: crop!.y + hand[i].y * crop!.h })) : null
    }

    // Then every onset. The fretting hand is read once the neck has been followed and evened out,
    // so the piece of each picture round the neck is kept for a while.
    const neck = tracker()
    const frames: HandFrame[] = []
    const tips: Array<Point[] | null> = []
    const mats: Array<{ t: number; toBoard: Mat3 }> = []
    const waiting: Array<{ picture: Picture; at: number }> = []
    const settle = async (all: boolean) => {
      while (waiting.length && (all || neck.frames.length - waiting[0].at > 6)) {
        const w = waiting.shift()!
        const lo = Math.max(0, w.at - 8)
        const near = steady(neck.frames.slice(lo, w.at + 9), width, height)
        const f = near[w.at - lo]
        mats.push({ t: f.t, toBoard: f.toBoard })
        // Until the sound settles the count, the frets are numbered from wherever the first one was
        // found. The part of the neck that is laid out should be the part a hand plays on.
        const base = f.lastFret !== null ? LAST - f.lastFret : Math.max(0, -f.frets[0])
        const laid = base ? renumber(f.toBoard, base, width, height) : f.toBoard
        const cells = await readHand(levelBoard(w.picture, laid))
        hideEdges(cells, laid, width, height)
        frames.push({ ...cells, base, t: f.t, run: f.run, nut: f.nut, lastFret: f.lastFret })
      }
    }
    for (let k = 0; k < onsets.length; k++) {
      const t = onsets[k]
      const found: Point[][] = []
      if (picker)
        for (const d of PLUCKED) {
          await show(t + d)
          const p = pluckingTips()
          if (p) found.push(p)
        }
      tips.push(found.length ? TIPS.map((_, i) => ({ x: found.reduce((a, p) => a + p[i].x, 0) / found.length, y: found.reduce((a, p) => a + p[i].y, 0) / found.length })) : null)
      await show(t + FRETTED)
      now = picture()
      if (await neck.step(t)) waiting.push({ picture: now, at: neck.frames.length - 1 })
      await settle(false)
      onProgress(0.08 + (0.92 * (k + 1)) / onsets.length)
    }
    await settle(true)

    // Which fret is which, from the sound; then what each note's frame says about it.
    const shifts = numberRuns(frames, notes, tuning)
    const legible = new Set<number>()
    for (const f of frames) if (shifts.get(f.run) && f.press.some((v) => v > SHOWS)) legible.add(f.t)
    const seen = notes.map((n): Seen | undefined => {
      const k = nearest(onsets, n.start)
      const out: Seen = {}
      if (legible.has(onsets[k])) Object.assign(out, seeNote(n, frames, shifts, tuning))
      const tip = tips[k]
      const mat = tip && mats.length ? mats[nearest(mats.map((m) => m.t), n.start)] : null
      if (tip && mat && Math.abs(mat.t - n.start) < 4) {
        const place = neckFrame(mat.toBoard)
        out.tips = tip.map((p) => place(p.x, p.y))
      }
      return out.press || out.tips ? out : undefined
    })
    const share = (has: (s: Seen) => unknown) => seen.filter((s) => s && has(s)).length / Math.max(1, notes.length)
    const view = (value: number): HandView => ({ share: value, used: value >= ENOUGH })
    const fretting = view(share((s) => s.press))
    const picking = view(share((s) => s.tips))
    for (const s of seen) {
      if (!s) continue
      if (!fretting.used) {
        delete s.press
        delete s.finger
      }
      if (!picking.used) delete s.tips
    }
    return { seen: seen.map((s) => (s && (s.press || s.tips) ? s : undefined)), fretting, picking }
  } finally {
    for (const m of makers) m.close()
    video.close()
  }
}

function nearest(sorted: number[], t: number): number {
  let best = 0
  for (let i = 1; i < sorted.length; i++) if (Math.abs(sorted[i] - t) < Math.abs(sorted[best] - t)) best = i
  return best
}
