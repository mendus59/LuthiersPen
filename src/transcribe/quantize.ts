import { type Beat, type Dur, MAX_FRET, type Measure, type Note, type Score, STANDARD_TUNING } from '../model/score'
import { type Key, keyFromHistogram } from '../model/keys'
import { assignFingerboard, type GridNote, type GroupMark } from './fingering'
import { beatsToTime, rescaleTiming, type Timing, timeToBeats, timingTempo } from './tempo'
import type { NoteEvent } from './types'

export interface QuantizeOptions {
  timing: Timing
  timeSig: [number, number]
  /** Beats of the tracked pulse before the first full measure (pickup). */
  pickupBeats: number
  /** Split the bass onto its own stems-down voice. */
  twoVoices: boolean
  /** Swung eighths: the second of each pair of eighths is played late and written straight. */
  swing?: boolean
  /**
   * Beats in each measure from measure 1 (the pickup measure included), where some are shorter or
   * longer than the time signature's; measures past the end of the list are regular.
   */
  barBeats?: number[]
  /** Smallest note value. */
  grid: 8 | 16
  key?: Key
  title?: string
  composer?: string
  tuning?: number[]
}

export interface QuantizeResult {
  score: Score
  /** Beat times re-based so that index 0 is the start of measure 1. */
  timing: Timing
}

/** Sixteenths per tracked beat: a dotted quarter in compound time, else a quarter. */
/** Sixteenths in one beat of the tracked pulse: a dotted quarter in 6/8, an eighth in 3/8, otherwise a quarter. */
export function stepsPerBeat(timeSig: [number, number]): number {
  if (timeSig[1] !== 8) return 4
  return timeSig[0] % 3 === 0 && timeSig[0] > 3 ? 6 : 2
}

export function stepsPerMeasure(timeSig: [number, number]): number {
  return (timeSig[0] * 16) / timeSig[1]
}

// [length in sixteenths, note value, dots, the grid the value must start on]
const VALUES: Array<[number, Dur, number, number]> = [
  [16, 1, 0, 16], [12, 2, 1, 4], [8, 2, 0, 4], [6, 4, 1, 4], [4, 4, 0, 2], [3, 8, 1, 2], [2, 8, 0, 2], [1, 16, 0, 1],
]

/** Split a span inside one measure into legal note values (rests complete the beat first). */
function splitSpan(pos: number, len: number, rest: boolean, beat: number): Array<{ dur: Dur; dots: number; len: number }> {
  const out: Array<{ dur: Dur; dots: number; len: number }> = []
  while (len > 0) {
    let v: [number, Dur, number, number] | undefined
    if (rest) {
      const inBeat = pos % beat
      if (inBeat !== 0) {
        // Off the beat: the largest plain value that stays inside this beat.
        const room = Math.min(len, beat - inBeat)
        v = VALUES.find(([l, , dots]) => dots === 0 && l <= room && pos % l === 0)
      } else {
        v = VALUES.find(([l, , dots]) => l <= len && pos % l === 0 && (dots === 0 || (beat === 6 && l === 6)))
      }
    } else {
      v = VALUES.find(([l, , , align]) => l <= len && pos % align === 0)
    }
    v ??= VALUES[VALUES.length - 1]
    out.push({ dur: v[1], dots: v[2], len: v[0] })
    pos += v[0]
    len -= v[0]
  }
  return out
}

/** How strongly each beat of the pulse is marked by the bass: low, loud, long notes landing on it. */
function bassAccents(notes: NoteEvent[], timing: Timing): number[] {
  const accents = new Array<number>(timing.beatTimes.length + 2).fill(0)
  for (const n of notes) {
    const b = timeToBeats(timing, n.start)
    const nearest = Math.round(b)
    if (Math.abs(b - nearest) > 0.2 || nearest < 0 || nearest >= accents.length) continue
    accents[nearest] += n.amplitude * Math.max(0, (60 - n.pitch) / 20) * Math.min(1, n.duration)
  }
  return accents
}

/** Autocorrelation of a sequence: how alike its values are `lag` steps apart (1 = the same). */
function selfSimilarity(values: number[]): (lag: number) => number {
  const n = values.length
  const mean = values.reduce((a, b) => a + b, 0) / n
  const variance = values.reduce((a, b) => a + (b - mean) * (b - mean), 0)
  return (lag: number) => {
    if (variance === 0) return 0
    let sum = 0
    for (let i = 0; i + lag < n; i++) sum += (values[i] - mean) * (values[i + lag] - mean)
    return sum / variance
  }
}

/**
 * How much the harmony changes at each beat of the pulse: the pitch classes sounding in the two
 * beats before it against the two beats after it (0 = the same chord, 1 = nothing in common).
 */
function harmonyChanges(notes: NoteEvent[], timing: Timing): number[] {
  const n = timing.beatTimes.length + 2
  const profile = Array.from({ length: n }, () => new Array<number>(12).fill(0))
  for (const note of notes) {
    const b = Math.floor(timeToBeats(timing, note.start) + 0.15)
    if (b >= 0 && b < n) profile[b][Math.round(note.pitch) % 12] += note.amplitude * Math.min(1, note.duration)
  }
  const span = (a: number, z: number) => {
    const v = new Array<number>(12).fill(0)
    for (let q = Math.max(0, a); q < Math.min(n, z); q++) for (let c = 0; c < 12; c++) v[c] += profile[q][c]
    return v
  }
  return Array.from({ length: n }, (_, q) => {
    const x = span(q - 2, q)
    const y = span(q, q + 2)
    let dot = 0
    let xx = 0
    let yy = 0
    for (let c = 0; c < 12; c++) {
      dot += x[c] * y[c]
      xx += x[c] * x[c]
      yy += y[c] * y[c]
    }
    return xx && yy ? 1 - dot / Math.sqrt(xx * yy) : 0
  })
}

/**
 * Settle the pulse and the meter together. Running notes give the beat tracker no reason to prefer
 * the quarter over the eighth in a slow piece, so it can tick twice per beat, which then reads as
 * a quick pulse. The bar gives it away: when such a quick pulse has the bass coming back every
 * eight ticks rather than every four, or the harmony changing every eight ticks while the bass does
 * not mark four, the bar is twice as long as the pulse makes it and the real beat is every other
 * tick. Triple time needs no such check: a quick pulse there is already written in 3/8.
 */
export function hearPulse(notes: NoteEvent[], timing: Timing): { timing: Timing; timeSig: [number, number] } {
  const timeSig = guessMeter(notes, timing)
  const accents = bassAccents(notes, timing)
  if (timeSig[0] !== 4 || timingTempo(timing) < QUICK_PULSE || accents.length < 32) return { timing, timeSig }
  const bass = selfSimilarity(accents)
  const harmony = selfSimilarity(harmonyChanges(notes, timing))
  const bassSays = bass(8) >= 0.2 && bass(8) >= bass(4) + 0.03
  const harmonySays = harmony(8) >= 0.3 && harmony(8) >= harmony(4) + 0.3 && bass(4) < 0.3
  if (!bassSays && !harmonySays) return { timing, timeSig }
  return { timing: rescaleTiming(timing, 0.5), timeSig: [4, 4] }
}

/** Beats per minute from which a tracked pulse may be the eighths of a slower beat. */
const QUICK_PULSE = 115

/**
 * Guess the meter from how often the bass returns: every three beats means triple time, written
 * in 3/8 when the beat is quick and 3/4 otherwise. Anything else is written in 4/4.
 */
export function guessMeter(notes: NoteEvent[], timing: Timing): [number, number] {
  const accents = bassAccents(notes, timing)
  if (accents.length < 16 || accents.every((a) => a === accents[0])) return [4, 4]
  const repeat = selfSimilarity(accents)
  const triple = repeat(3)
  if (triple < 0.1 || triple < Math.max(repeat(2), repeat(4)) + 0.05) return [4, 4]
  return timingTempo(timing) >= 110 ? [3, 8] : [3, 4]
}

/** A swung beat is split long-short, two to one; written as straight eighths, the split moves to the middle. */
function straighten(beats: number): number {
  const whole = Math.floor(beats)
  const f = beats - whole
  return whole + (f <= 2 / 3 ? f * 0.75 : 0.5 + (f - 2 / 3) * 1.5)
}

/**
 * Hear whether eighths are swung: notes between beats land two thirds of the way through the beat
 * rather than halfway.
 */
export function hearSwing(notes: NoteEvent[], timing: Timing): boolean {
  let half = 0
  let swung = 0
  let all = 0
  for (const n of notes) {
    const x = timeToBeats(timing, n.start)
    const f = x - Math.floor(x)
    all += n.amplitude
    if (f > 0.44 && f < 0.56) half += n.amplitude
    if (f > 0.6 && f < 0.72) swung += n.amplitude
  }
  return all > 0 && swung > 0.18 * all && swung > 2 * half
}

/** Turn detected notes into an engraved score: quantize, split voices, finger, and bar. */
export function quantize(events: NoteEvent[], opts: QuantizeOptions): QuantizeResult {
  const tuning = opts.tuning ?? STANDARD_TUNING
  const spb = stepsPerBeat(opts.timeSig)
  const spm = stepsPerMeasure(opts.timeSig)
  const beatsPerMeasure = spm / spb
  const unit = opts.grid === 8 ? 2 : 1
  // Measure 1 starts at this (possibly negative) beat of the tracked pulse.
  const origin = opts.pickupBeats > 0 ? opts.pickupBeats - beatsPerMeasure * Math.ceil(opts.pickupBeats / beatsPerMeasure) : 0
  const low = tuning[tuning.length - 1]
  const high = tuning[0] + MAX_FRET
  // Where each measure starts and how long it is, in grid steps.
  const lens = (opts.barBeats ?? []).map((b) => b * spb)
  const starts = [0]
  for (const l of lens) starts.push(starts[starts.length - 1] + l)
  const listed = starts[starts.length - 1]
  const lenOf = (mi: number) => lens[mi] ?? spm
  const barStart = (mi: number) => (mi < starts.length ? starts[mi] : listed + (mi - lens.length) * spm)
  const barOf = (step: number) => {
    if (step >= listed) return lens.length + Math.floor((step - listed) / spm)
    let mi = 0
    while (starts[mi + 1] <= step) mi++
    return mi
  }
  const inBar = (step: number) => step - barStart(barOf(step))

  // 1. Onto the grid.
  const seen = new Map<string, GridNote>()
  for (const e of events) {
    let pitch = Math.round(e.pitch)
    while (pitch < low) pitch += 12
    while (pitch > high) pitch -= 12
    const at = (sec: number) => (opts.swing ? straighten(timeToBeats(opts.timing, sec)) : timeToBeats(opts.timing, sec))
    const startPos = (at(e.start) - origin) * spb
    const endPos = (at(e.start + e.duration) - origin) * spb
    let step = Math.round(startPos / unit) * unit
    // A first note just ahead of the first beat is that beat played early, not a note to lose.
    if (step < 0 && step >= -spb / 2) step = 0
    if (step < 0) continue
    let end = Math.max(step + unit, Math.round(endPos / unit) * unit)
    // A tie of one grid unit over the barline is rounding noise, not music.
    const over = inBar(end)
    if (over > 0 && over <= unit && end - over > step) end -= over
    const key = `${step}:${pitch}`
    const old = seen.get(key)
    if (old) {
      old.end = Math.max(old.end, end)
      old.amplitude = Math.max(old.amplitude, e.amplitude)
      if (!old.string && e.string && e.fret !== undefined && pitch === e.pitch) {
        old.string = e.string
        old.fret = e.fret
      }
      old.seen ??= e.seen
    } else {
      const placed = e.string && e.fret !== undefined && pitch === e.pitch ? { string: e.string, fret: e.fret } : { string: 0, fret: 0 }
      seen.set(key, { step, end, pitch, amplitude: e.amplitude, bass: false, ...placed, ...(e.seen && pitch === e.pitch ? { seen: e.seen } : {}) })
    }
  }
  // A bass note on the last grid step of a measure, with no bass on the barline that follows,
  // is the next downbeat played a touch early.
  const bassRange = tuning[tuning.length - 3] + 2
  for (const n of [...seen.values()]) {
    if (n.pitch > bassRange || inBar(n.step) !== lenOf(barOf(n.step)) - unit) continue
    const barline = n.step + unit
    if ([...seen.values()].some((o) => o.step === barline && o.pitch <= bassRange)) continue
    seen.delete(`${n.step}:${n.pitch}`)
    n.step = barline
    n.end = Math.max(n.end, barline + unit)
    seen.set(`${n.step}:${n.pitch}`, n)
  }
  let grid = [...seen.values()].sort((a, b) => a.step - b.step || a.pitch - b.pitch)

  // 2. Voices, the way an edition prints them: the bass voice holds only the notes that carry
  //    the harmony (low notes on the beat, and the bottom of a chord); everything else, even a
  //    low note inside an arpeggio that rises from the bass, runs on in the upper voice.
  if (opts.twoVoices) {
    const byStep = new Map<number, GridNote[]>()
    for (const n of grid) byStep.set(n.step, [...(byStep.get(n.step) ?? []), n])
    const bassTop = bassRange // E on the fourth string
    let lastBass: GridNote | null = null
    for (const step of [...byStep.keys()].sort((x, y) => x - y)) {
      const group = byStep.get(step)!
      const lowest = group[0]
      const onBeat = step % spb === 0
      // Above a bass note already sounding in this measure: part of the figure that rises from
      // it, not a new bass. A bass line that walks by step on the beat is still a bass line.
      const sameBar = lastBass !== null && barOf(lastBass.step) === barOf(step)
      const rise = lastBass ? lowest.pitch - lastBass.pitch : 0
      const figure = sameBar && rise > 0 && (!onBeat || rise >= 3)
      if (lowest.pitch <= bassTop ? !figure : group.length > 1 && onBeat && lowest.pitch <= bassTop + 3) {
        lowest.bass = true
        lastBass = lowest
      }
    }
  }

  // 3. Strings, frets, fingerings.
  const placed = assignFingerboard(grid, tuning)
  grid = placed.notes
  const marks = new Map<number, GroupMark>(placed.marks.map((x) => [x.step, x]))

  // 4. Measures and beats.
  const last = grid.reduce((mx, n) => Math.max(mx, n.end), 0)
  const measureCount = Math.max(1, last > 0 ? barOf(last - 1) + 1 : 1)
  const measures: Measure[] = Array.from({ length: measureCount }, () => ({ voices: opts.twoVoices ? [[], []] : [[]] }))
  const usedMarks = new Set<number>()

  const buildVoice = (voiceNotes: GridNote[], vi: number) => {
    const chords = new Map<number, GridNote[]>()
    for (const n of voiceNotes) chords.set(n.step, [...(chords.get(n.step) ?? []), n])
    const steps = [...chords.keys()].sort((a, b) => a - b)
    let cursor = 0
    const emit = (from: number, to: number, chord: GridNote[] | null) => {
      let pos = from
      let first = true
      while (pos < to) {
        const mi = barOf(pos)
        const into = pos - barStart(mi)
        const len = Math.min(to - pos, lenOf(mi) - into)
        for (const piece of splitSpan(into, len, chord === null, spb)) {
          const beat: Beat = { dur: piece.dur, notes: [] }
          if (piece.dots) beat.dots = piece.dots
          if (chord) {
            beat.notes = chord.map((n) => {
              const note: Note = { string: n.string, fret: n.fret }
              if (n.finger) note.finger = n.finger
              if (first) {
                if (n.lh) note.lh = n.lh
                if (n.rh) note.rh = n.rh
                if (n.showString) note.showString = true
              } else {
                note.tie = true
              }
              return note
            })
            if (first) {
              const mark = marks.get(chord[0].step)
              if (mark && !usedMarks.has(mark.step)) {
                usedMarks.add(mark.step)
                if (mark.barre) beat.barre = mark.barre
                if (mark.text) beat.text = mark.text
              }
            }
          }
          measures[mi].voices[vi].push(beat)
          first = false
        }
        pos += len
      }
    }
    steps.forEach((step, i) => {
      if (step < cursor) return // swallowed by a longer note
      const chord = chords.get(step)!
      const next = i + 1 < steps.length ? steps[i + 1] : Infinity
      const sustain = Math.max(...chord.map((n) => n.end)) - step
      const gap = next - step
      // Plucked notes are written as one plain value where possible; a tie is only worth its
      // ink when the note really is held for (nearly) the whole gap.
      const barEnd = lenOf(barOf(step)) - inBar(step)
      const plain = splitSpan(inBar(step), Math.min(gap === Infinity ? sustain : gap, barEnd), false, spb)[0].len
      let len = gap === Infinity ? sustain : sustain >= gap * 0.85 ? gap : sustain >= plain * 0.6 ? Math.max(plain, Math.min(sustain, gap)) : sustain
      if (len > plain && len < gap) len = plain
      len = Math.max(unit, Math.min(len, Math.max(lenOf(barOf(step)), sustain)))
      if (gap !== Infinity) len = Math.min(len, gap)
      if (vi === 1 && opts.twoVoices) {
        // A bass note rings until the next one, or to the barline.
        len = Math.min(gap, barEnd)
      } else if (gap <= spb && splitSpan(inBar(step), Math.min(gap, barEnd), false, spb).length === 1) {
        // In a run of plucked notes each one lasts until the next: no rests between them.
        len = Math.min(gap, barEnd)
      }
      if (step > cursor) emit(cursor, step, null)
      emit(step, step + len, chord)
      cursor = step + len
    })
    // Complete the last measure this voice touches.
    if (cursor > 0 && inBar(cursor) !== 0) emit(cursor, barStart(barOf(cursor) + 1), null)
  }

  if (opts.twoVoices) {
    buildVoice(grid.filter((n) => !n.bass), 0)
    buildVoice(grid.filter((n) => n.bass), 1)
  } else {
    buildVoice(grid, 0)
  }

  // Carry a barre across the beats between two chords that share it (up to a measure apart),
  // so it prints as one bracket instead of a mark per chord.
  for (let vi = 0; vi < (opts.twoVoices ? 2 : 1); vi++) {
    const flat = measures.flatMap((x) => x.voices[vi])
    let lastIndex = -1
    flat.forEach((beat, i) => {
      if (!beat.barre) return
      const prev = lastIndex >= 0 ? flat[lastIndex] : null
      if (prev?.barre && prev.barre.fret === beat.barre.fret && i - lastIndex <= 16) {
        if (prev.barre.half !== beat.barre.half) beat.barre = { ...prev.barre }
        for (let k = lastIndex + 1; k < i; k++) flat[k].barre = { ...prev.barre }
      }
      lastIndex = i
    })
  }

  // A final measure holding nothing but the tail of a tied note is the last chord ringing out.
  while (measures.length > 1 && measures[measures.length - 1].voices.every((v) => v.every((b) => b.notes.every((n) => n.tie)))) measures.pop()

  // Beat times re-based to measure 1, long enough to cover the whole score.
  const totalBeats = barStart(measures.length) / spb
  // A measure of another length carries its own time signature.
  measures.forEach((m, mi) => {
    if (lenOf(mi) !== spm) m.timeSig = [(opts.timeSig[0] * lenOf(mi)) / spm, opts.timeSig[1]]
  })
  const beatTimes: number[] = []
  for (let i = 0; i <= totalBeats; i++) beatTimes.push(beatsToTime(opts.timing, origin + i))

  const tempo = Math.round((timingTempo(opts.timing) * spb) / 4)
  const score: Score = {
    title: opts.title ?? 'Transcription',
    composer: opts.composer ?? '',
    ...(opts.swing ? { tempoText: 'Swing' } : {}),
    tempo,
    timeSig: opts.timeSig,
    key: opts.key?.sharps ?? 0,
    ...(opts.key?.minor ? { keyMinor: true } : {}),
    tuning: [...tuning],
    measures,
  }
  return { score, timing: { beatTimes } }
}

/**
 * Find the key of a performance from how long each pitch class sounds (Krumhansl-Schmuckler).
 * Short notes count by their length, long ones are capped so a ringing bass does not drown the
 * melody, and louder notes count more.
 */
export function guessKey(events: NoteEvent[]): Key {
  const hist = new Array<number>(12).fill(0)
  for (const e of events) hist[((Math.round(e.pitch) % 12) + 12) % 12] += Math.min(e.duration, 0.4) * e.amplitude
  return keyFromHistogram(hist)
}
