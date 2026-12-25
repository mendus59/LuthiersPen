import { chooseFingers } from '../hands/seen'
import { type Note, type RhFinger, type Score, beatTicks } from './score'

/** One stopped or open string while the hand holds a shape. */
export interface Held {
  string: number
  fret: number
  /** Finger 1-4; 0 for an open string. */
  finger: number
  /** Plucked at this moment, rather than still sounding from an earlier one. */
  plucked: boolean
  rh?: RhFinger
}

/** What the fretting hand does at one moment of a measure. */
export interface HandMoment {
  /** Ticks from the start of the measure. */
  tick: number
  held: Held[]
  /** Fret the first finger is at, or lies over; 0 when every string is open. */
  position: number
  barre: { fret: number; from: number; to: number } | null
  /** The beat to select for this moment. */
  at: { v: number; b: number; string: number }
}

/** How many measures back a printed finger still holds for the same place. */
const REMEMBER = 4

/** The finger last printed for a place, looking back from the end of measure `m`. */
function printedFinger(score: Score, m: number, string: number, fret: number): number | undefined {
  for (let i = m; i >= 0 && i >= m - REMEMBER; i--)
    for (const voice of score.measures[i].voices)
      for (const beat of voice) for (const n of beat.notes) if (n.string === string && n.fret === fret && n.lh) return n.lh
  return undefined
}

/**
 * The shapes the fretting hand goes through in a measure: at every new note, which strings are
 * stopped where and by which finger. Fingers come from the notes (as seen in the video or written
 * in), then from what is printed nearby, and only then from the hand's position.
 */
export function handMoments(score: Score, m: number): HandMoment[] {
  const measure = score.measures[m]
  if (!measure) return []
  interface Sounding extends Pick<Note, 'string' | 'fret' | 'rh'> {
    from: number
    to: number
    finger?: number
    tie: boolean
    v: number
    b: number
    barre?: { fret: number; half?: boolean }
  }
  const all: Sounding[] = []
  measure.voices.forEach((voice, v) => {
    let tick = 0
    voice.forEach((beat, b) => {
      const to = tick + beatTicks(beat)
      for (const n of beat.notes)
        all.push({ string: n.string, fret: n.fret, rh: n.rh, from: tick, to, finger: n.lh ?? n.finger ?? (n.fret ? printedFinger(score, m, n.string, n.fret) : undefined), tie: !!n.tie, v, b, barre: beat.barre })
      tick = to
    })
  })
  const ticks = [...new Set(all.map((n) => Math.round(n.from)))].sort((a, b) => a - b)
  // Fingers stay down until they are needed elsewhere, as players leave them: an arpeggio is one shape.
  let down: Sounding[] = []
  return ticks.map((tick) => {
    const fresh = [...new Map(all.filter((n) => Math.abs(n.from - tick) <= 1).map((n) => [n.string, n])).values()]
    const reach = fresh.filter((n) => n.fret > 0).map((n) => n.fret)
    down = down.filter(
      (n) =>
        !fresh.some((f) => f.string === n.string || (f.fret > 0 && f.finger !== undefined && f.finger === n.finger && f.fret !== n.fret)) &&
        (n.fret > 0 ? reach.every((f) => Math.abs(f - n.fret) <= 4) : n.to > tick + 1),
    )
    const list = [...down, ...fresh].sort((a, b) => a.string - b.string)
    const stopped = list.filter((n) => n.fret > 0)
    // Where the first finger is, judging by the fingers known, or else the lowest fret.
    const known = stopped.filter((n) => n.finger).map((n) => n.fret - n.finger! + 1)
    const low = stopped.length ? Math.min(...stopped.map((n) => n.fret)) : 0
    const position = stopped.length ? Math.max(1, Math.min(low, ...(known.length ? [Math.max(...known)] : []))) : 0
    const guess = chooseFingers(stopped, position)
    stopped.forEach((n, i) => (n.finger ??= guess[i]))
    down = list
    const held = list.map((n): Held => {
      const now = fresh.includes(n)
      return { string: n.string, fret: n.fret, finger: n.fret ? n.finger! : 0, plucked: now && !n.tie, rh: now ? n.rh : undefined }
    })
    const first = held.filter((n) => n.finger === 1)
    const marked = fresh.find((n) => n.barre)?.barre
    const flat = first.length > 1 && first.every((n) => n.fret === first[0].fret)
    const barre = marked
      ? { fret: marked.fret, from: 1, to: Math.max(marked.half ? 3 : 5, ...first.filter((n) => n.fret === marked.fret).map((n) => n.string)) }
      : flat
        ? { fret: first[0].fret, from: Math.min(...first.map((n) => n.string)), to: Math.max(...first.map((n) => n.string)) }
        : null
    const lead = fresh[0] ?? list[0]
    return { tick, held, position, barre, at: { v: lead.v, b: lead.b, string: lead.string } }
  })
}

/** Which moment of the measure a beat of a voice falls in. */
export function momentOf(score: Score, moments: HandMoment[], sel: { m: number; v: number; b: number }): number {
  const voice = score.measures[sel.m]?.voices[sel.v] ?? []
  const tick = voice.slice(0, sel.b).reduce((s, b) => s + beatTicks(b), 0)
  let at = 0
  moments.forEach((x, i) => {
    if (x.tick <= tick + 1) at = i
  })
  return at
}
