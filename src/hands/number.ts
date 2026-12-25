import type { NoteEvent } from '../transcribe/types'
import { FRETS, STRINGS } from './board'
import type { HandCells } from './nets'

/**
 * What one frame of the video shows of the fretting hand, in the numbering of its run (see
 * NeckTracker): the real fret is the number here plus the run's shift.
 */
export interface HandFrame extends HandCells {
  t: number
  run: number
  /** Where the hand was read: place `k` of `press` is fret `k - base` of this numbering. */
  base: number
  /** How strongly the nut shows at fret 0 of this numbering. */
  nut: number
  /** Last fret before the end of the board, when that is in the picture. */
  lastFret: number | null
}

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x))

/** The place in a frame's readings of a (real) fret on a string; -1 outside what was read. */
export function cellAt(frame: HandFrame, shift: number, string: number, fret: number): number {
  const k = fret - shift + frame.base
  return k >= 1 && k <= FRETS && string >= 1 && string <= STRINGS ? (string - 1) * FRETS + k - 1 : -1
}

/** Log-odds that a string is stopped at a (real) fret in a frame; null where the picture does not reach. */
export function pressAt(frame: HandFrame, shift: number, string: number, fret: number): number | null {
  const i = cellAt(frame, shift, string, fret)
  return i < 0 || Number.isNaN(frame.press[i]) ? null : frame.press[i]
}

/** Shifts tried: the first fret found may be up to this many frets from its real number, either way. */
const REACH = 12
/** What a note counts for when it can be an open string: the hand says little about those. */
const OPEN = 0.35
/** The end of the board is found to within a fret or so. */
const END_COST = 3

/**
 * Settle which fret is which by the sound. The picture alone cannot say when the nut is out of
 * view, but each note heard has only a few places on the neck, and only under the right numbering do
 * the fingers keep standing on them. Every run of frames gets its own shift; the end of the board,
 * the same fret all through the video, ties them together. Returns the shift for each run, or null
 * for the runs that fit the sound no better than chance.
 */
export function numberRuns(frames: HandFrame[], notes: NoteEvent[], tuning: number[]): Map<number, { shift: number; fit: number } | null> {
  const byRun = new Map<number, HandFrame[]>()
  for (const f of frames) byRun.set(f.run, [...(byRun.get(f.run) ?? []), f])
  const sorted = [...notes].sort((a, b) => a.start - b.start)
  interface Run {
    score: number[]
    fit: number[]
    count: number
    end: number | null
  }
  const runs = new Map<number, Run>()
  for (const [id, list] of byRun) {
    const score = new Array<number>(2 * REACH + 1).fill(0)
    const fit = new Array<number>(2 * REACH + 1).fill(0)
    let count = 0
    let nut = 0
    const ends: number[] = []
    for (const f of list) {
      nut += f.nut
      if (f.lastFret !== null) ends.push(f.lastFret)
      for (const n of sorted) {
        if (n.start > f.t + 0.03) break
        if (n.start < f.t - 0.03) continue
        const p = Math.round(n.pitch)
        count++
        for (let i = 0; i < score.length; i++) {
          let best = 0.02
          for (let s = 1; s <= tuning.length; s++) {
            const fret = p - tuning[s - 1]
            if (fret === 0) best = Math.max(best, OPEN)
            const v = fret > 0 ? pressAt(f, i - REACH, s, fret) : null
            if (v !== null) best = Math.max(best, sigmoid(v))
          }
          score[i] += Math.log(best)
          fit[i] += best
        }
      }
    }
    // A nut that shows at fret 0 is good evidence that the numbering is right already.
    score[REACH] += 12 * Math.max(0, nut / list.length - 0.15)
    ends.sort((a, b) => a - b)
    runs.set(id, { score, fit: fit.map((v) => v / Math.max(1, count)), count, end: ends.length >= Math.max(1, list.length * 0.1) ? ends[ends.length >> 1] : null })
  }
  // The fret the board ends at: classical guitars mostly have 19, some more.
  let bestEnd: { total: number; end: number } | null = null
  const cost = (r: Run, i: number, end: number) => r.score[i] - (r.end === null ? 0 : END_COST * Math.max(0, Math.min(4, Math.abs(r.end + i - REACH - end) - 0.5)))
  for (let end = 17; end <= 24; end++) {
    let total = end === 19 ? 1 : 0
    for (const r of runs.values()) if (r.end !== null) total += Math.max(...r.score.map((_, i) => cost(r, i, end)))
    if (!bestEnd || total > bestEnd.total) bestEnd = { total, end }
  }
  const out = new Map<number, { shift: number; fit: number } | null>()
  for (const [id, r] of runs) {
    let at = REACH
    let best = -Infinity
    r.score.forEach((_, i) => {
      const v = cost(r, i, bestEnd!.end)
      if (v > best) {
        best = v
        at = i
      }
    })
    out.set(id, r.count < 4 && r.end === null ? null : { shift: at - REACH, fit: r.fit[at] })
  }
  return out
}
