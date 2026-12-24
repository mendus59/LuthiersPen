import { anchorsOf, apply, fitNeck, followNeck, fretX, fromAnchors, invert, type Mat3, type NeckMaps, renumber } from './neck'

/** The part of the picture shown to the network: centred at (x, y), `width` wide, turned by `angle`. In picture pixels. */
export interface View {
  x: number
  y: number
  width: number
  angle: number
}

/** The network's picture and map sizes. */
export const NET_W = 384
export const NET_H = 216
export const MAP_W = NET_W / 2
export const MAP_H = NET_H / 2

export const wholePicture = (w: number, h: number): View => ({ x: w / 2, y: h / 2, width: Math.max(w, (h * NET_W) / NET_H), angle: 0 })

/** From map pixels to picture pixels. */
export function viewMatrix(v: View): Mat3 {
  const s = v.width / MAP_W
  const c = Math.cos(v.angle) * s
  const d = Math.sin(v.angle) * s
  // The middle of a map pixel is half a pixel in.
  const ox = 0.5 - MAP_W / 2
  const oy = 0.5 - MAP_H / 2
  return [c, -d, v.x + c * ox - d * oy, d, c, v.y + d * ox + c * oy, 0, 0, 1]
}

export function multiply(a: Mat3, b: Mat3): Mat3 {
  const out: Mat3 = []
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) out.push(a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c])
  return out
}

/** The neck in one frame of the video. */
export interface NeckFrame {
  t: number
  /** Picture pixels to fingerboard millimetres; the fret numbers may still be off by a constant. */
  toBoard: Mat3
  frets: number[]
  found: number
  nut: number
  lastFret: number | null
  quality: number
  /** Frames numbered alike share a run; a cut or a lost neck begins a new one. */
  run: number
}

/** Marks this strong along the frets and strings mean the mapping sits on them. */
const GOOD = 0.7

/** The view that shows the fitted neck as large as will fit, lying level with the nut on the right. */
function closeUp(toBoard: Mat3, frets: number[], w: number, h: number): View | null {
  const inv = invert(toBoard)
  const pts: Array<[number, number]> = []
  for (let k = frets[0] - 1.5; k <= frets[frets.length - 1] + 1.5; k += 0.5) {
    const p = apply(inv, fretX(k), 0)
    if (p[0] > -0.05 * w && p[0] < 1.05 * w && p[1] > -0.05 * h && p[1] < 1.05 * h) pts.push(p)
  }
  if (pts.length < 6) return null
  const a = pts[0]
  const b = pts[pts.length - 1]
  const len = Math.hypot(a[0] - b[0], a[1] - b[1])
  let across = 0
  for (const k of [frets[0], frets[frets.length - 1]]) {
    const p = apply(inv, fretX(k), -28)
    const q = apply(inv, fretX(k), 28)
    across = Math.max(across, Math.hypot(p[0] - q[0], p[1] - q[1]))
  }
  return {
    x: (a[0] + b[0]) / 2,
    y: (a[1] + b[1]) / 2,
    width: Math.min(Math.max(len * 1.12, (across * 1.7 * NET_W) / NET_H), Math.hypot(w, h) * 1.1),
    angle: Math.atan2(a[1] - b[1], a[0] - b[0]),
  }
}

/** How far apart two numberings of the neck put the same frets in the picture, in fret spaces. */
function apart(a: Mat3, b: Mat3, frets: number[]): number {
  const ia = invert(a)
  const ib = invert(b)
  let sum = 0
  let n = 0
  for (const k of frets) {
    const p = apply(ia, fretX(k), 0)
    const q = apply(ib, fretX(k), 0)
    const r = apply(ia, fretX(k + 1), 0)
    sum += Math.hypot(p[0] - q[0], p[1] - q[1]) / Math.max(1, Math.hypot(p[0] - r[0], p[1] - r[1]))
    n++
  }
  return n ? sum / n : Infinity
}

/**
 * Follows the neck through a video. Each frame is read in close-up where the neck was last; the
 * whole picture is searched only at the start or when the neck is lost.
 */
export class NeckTracker {
  readonly frames: NeckFrame[] = []
  private view: View | null = null
  private last: NeckFrame | null = null
  private run = 0
  private readonly w: number
  private readonly h: number
  private readonly nutward: [number, number] | null
  private readonly look: (view: View) => Promise<NeckMaps>

  constructor(w: number, h: number, nutward: [number, number] | null, look: (view: View) => Promise<NeckMaps>) {
    this.w = w
    this.h = h
    this.nutward = nutward
    this.look = look
  }

  private async read(view: View, before: Mat3 | null) {
    // The side the headstock is on is known in the picture; turn it into the view.
    const n = this.nutward
    const c = Math.cos(view.angle)
    const s = Math.sin(view.angle)
    const turned: [number, number] | null = this.view === view ? [1, 0] : n ? [n[0] * c + n[1] * s, n[1] * c - n[0] * s] : null
    const maps = await this.look(view)
    const m = viewMatrix(view)
    // Moved on from the last frame if that explains the picture, or else found afresh.
    let fit = before ? followNeck(maps, multiply(before, m)) : null
    if (!fit || fit.found < 0.8 || fit.quality < GOOD) {
      const fresh = fitNeck(maps, turned)
      if (fresh && (!fit || fresh.quality * fresh.found > fit.quality * fit.found * 1.1)) fit = fresh
    }
    if (!fit || fit.found < 0.6 || fit.frets.length < 5) return null
    return { ...fit, toBoard: multiply(fit.toBoard, invert(m)) }
  }

  async step(t: number): Promise<NeckFrame | null> {
    let fit = this.view ? await this.read(this.view, this.last?.toBoard ?? null) : null
    if (!fit) {
      this.view = null
      const rough = await this.read(wholePicture(this.w, this.h), null)
      if (!rough) return null
      this.view = closeUp(rough.toBoard, rough.frets, this.w, this.h)
      if (!this.view) return null
      fit = await this.read(this.view, rough.toBoard)
      if (!fit) {
        this.view = null
        return null
      }
    }
    let { toBoard } = fit
    let by = 0
    const before = this.last
    if (before && t - before.t < 4) {
      let best = Infinity
      for (let s = -14; s <= 14; s++) {
        const d = apart(before.toBoard, renumber(toBoard, s, this.w, this.h), before.frets)
        if (d < best) {
          best = d
          by = s
        }
      }
      if (best > 0.45) {
        // A poor reading that disagrees with the last good one is a slip, not a move.
        if (fit.quality < GOOD) return null
        by = 0
        this.run++
      }
    } else if (before) this.run++
    toBoard = renumber(toBoard, by, this.w, this.h)
    const frame: NeckFrame = {
      t,
      toBoard,
      frets: fit.frets.map((k) => k + by),
      found: fit.found,
      nut: fit.nut,
      quality: fit.quality,
      lastFret: fit.lastFret === null ? null : fit.lastFret + by,
      run: this.run,
    }
    this.view = closeUp(toBoard, frame.frets, this.w, this.h)
    if (!this.view) return null
    this.last = frame
    this.frames.push(frame)
    return frame
  }
}

/** Frames this close in time are averaged. */
const NEARBY = 1.6

/**
 * Even out the frames: each mapping becomes the middle one of its neighbours in time, so a single
 * frame read a little off does not matter, while a neck that moves slowly is still followed.
 */
export function steady(frames: NeckFrame[], w: number, h: number): NeckFrame[] {
  const places = frames.map((f) => anchorsOf(f.toBoard))
  const middle = (v: number[]) => {
    v.sort((a, b) => a - b)
    const k = v.length >> 1
    return v.length % 2 ? v[k] : (v[k - 1] + v[k]) / 2
  }
  return frames.map((f, i) => {
    const near: number[] = []
    for (let k = i; k >= 0 && f.t - frames[k].t < NEARBY; k--) if (frames[k].run === f.run) near.push(k)
    for (let k = i + 1; k < frames.length && frames[k].t - f.t < NEARBY; k++) if (frames[k].run === f.run) near.push(k)
    const mean = places[i].map((_, a): [number, number] => [middle(near.map((k) => places[k][a][0])), middle(near.map((k) => places[k][a][1]))])
    return { ...f, toBoard: fromAnchors(mean, w, h) ?? f.toBoard }
  })
}
