import type { NoteEvent } from '../transcribe/types'
import { type HandFrame, pressAt } from './number'
import { FRETS } from './board'
import type { Seen } from './seen'

/** A frame belongs to the notes that began this shortly around the onset it was taken for. */
const SAME = 0.06
/**
 * Slanted views put a fingertip a little off its place, and the numbering of a run can be one fret
 * out. The same pitch on the next string is five frets away, so a finger one fret off still counts.
 */
const BESIDE = 1.2

const bestNear = (f: HandFrame, shift: number, string: number, fret: number) => {
  let at: { v: number; k: number } | null = null
  for (let d = -1; d <= 1; d++) {
    if (fret + d < 1) continue
    const v = pressAt(f, shift, string, fret + d)
    if (v === null) continue
    const w = v - (d ? BESIDE : 0)
    if (!at || w > at.v) at = { v: w, k: fret + d - shift }
  }
  return at
}

const logShare = (v: ArrayLike<number>) => {
  const top = Math.max(...Array.from(v))
  const all = Math.log(Array.from(v).reduce((a, x) => a + Math.exp(x - top), 0)) + top
  return Array.from(v, (x) => x - all)
}

/** What the fretting hand's frames say about one note: is a finger where the pitch would need one, on each string? */
export function seeNote(note: NoteEvent, frames: HandFrame[], shifts: Map<number, { shift: number } | null>, tuning: number[]): Pick<Seen, 'press' | 'finger'> | null {
  let frame: HandFrame | null = null
  for (const f of frames) if (Math.abs(f.t - note.start) < SAME && (!frame || Math.abs(f.t - note.start) < Math.abs(frame.t - note.start))) frame = f
  const run = frame && shifts.get(frame.run)
  if (!frame || !run) return null
  const press: Array<number | null> = []
  const finger: Array<number[] | null> = []
  for (let s = 1; s <= tuning.length; s++) {
    const fret = Math.round(note.pitch) - tuning[s - 1]
    const at = fret > 0 ? bestNear(frame, run.shift, s, fret) : null
    press.push(at ? at.v : null)
    const o = at ? ((s - 1) * FRETS + at.k - 1) * 4 : 0
    finger.push(at ? logShare(frame.finger.subarray(o, o + 4)) : null)
  }
  return press.some((v) => v !== null) ? { press, finger } : null
}
