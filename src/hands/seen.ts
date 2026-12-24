import type { RhFinger } from '../model/score'

/** What the video showed of the hands at the moment a note was played. */
export interface Seen {
  /**
   * For strings 1-6: log-odds that a finger stopped the string at the fret this note's pitch needs
   * there. Null where the string cannot give the pitch, or the place was out of the picture.
   */
  press?: Array<number | null>
  /** For strings 1-6: log-probability of each finger 1-4 being the one there. */
  finger?: Array<number[] | null>
  /** Where the tips of p, i, m and a were: x and y each, in the neck's own frame (see neckFrame). */
  tips?: Array<[number, number]>
}

/** How likely an open string looks beside a stopped one: the hand says nothing for it, only against the others. */
const OPEN = -0.6
/** What a string that could not be seen counts for. */
const HIDDEN = -2.5
/** Weight of the picture against the ease of the fingering, and the most it may cost to go against it. */
const WEIGHT = 1.6
const MOST = 6

/** What it costs, on the scale of the fingering search, to put a note where the picture does not show a finger. */
export function placeCosts(seen: Seen | undefined, places: Array<{ string: number; fret: number }>): number[] {
  if (!seen?.press || places.length < 2) return places.map(() => 0)
  const { press } = seen
  // Nothing was in view for this note at all.
  if (places.every((p) => p.fret === 0 || press[p.string - 1] === null)) return places.map(() => 0)
  const odds = places.map((p) => (p.fret === 0 ? OPEN : (press[p.string - 1] ?? HIDDEN)))
  const top = Math.max(...odds)
  return odds.map((v) => Math.min(MOST, WEIGHT * (top - v)))
}

/** No finger is anywhere near a place reaching less than this. */
const NOWHERE = -9

/**
 * The hand was in view, and stood at none of the places that give this note: a harmonic, or an
 * overtone heard as a note. It must not pull the hand up the neck.
 */
export function outOfHand(seen: Seen | undefined, places: Array<{ string: number; fret: number }>): boolean {
  return !!seen?.press && places.every((p) => p.fret > 0 && (seen.press![p.string - 1] ?? 0) < NOWHERE)
}

export interface StoppedNote {
  string: number
  fret: number
  seen?: Seen
}

/** How much the finger the position suggests counts beside what was seen. */
const HABIT = 1.2

/**
 * Give the stopped notes of a chord their fingers: what the video showed, together with what a hand
 * can do (one finger per fret unless it lies flat, and never crossed over each other) and what the
 * position suggests.
 */
export function chooseFingers(notes: StoppedNote[], handPos: number): number[] {
  const n = notes.length
  let best = -Infinity
  let pick = notes.map((x) => Math.max(1, Math.min(4, x.fret - handPos + 1)))
  const usual = [...pick]
  const cur = new Array<number>(n).fill(0)
  const walk = (i: number, score: number) => {
    if (i === n) {
      if (score > best) {
        best = score
        pick = [...cur]
      }
      return
    }
    for (let f = 1; f <= 4; f++) {
      let v = score
      const seen = notes[i].seen?.finger?.[notes[i].string - 1]
      if (seen) v += Math.max(-4, seen[f - 1])
      v -= HABIT * Math.abs(f - usual[i])
      for (let j = 0; j < i; j++) {
        const df = notes[i].fret - notes[j].fret
        const dg = f - cur[j]
        // One finger on two frets is impossible; on one fret it is a barre, the first finger's job.
        if (dg === 0 && df !== 0) v -= 20
        else if (dg === 0) v -= f === 1 ? 0.7 : 5
        else if (df !== 0 && Math.sign(dg) !== Math.sign(df)) v -= 12
        // On one fret the higher finger goes on the higher (thinner) string.
        else if (df === 0 && dg > 0 !== notes[i].string < notes[j].string) v -= 2.5
      }
      cur[i] = f
      walk(i + 1, v)
    }
  }
  if (n) walk(0, 0)
  return pick
}

const FINGERS: RhFinger[] = ['p', 'i', 'm', 'a']
/** How often each finger plays each string (1-6), as classical guitarists are taught. */
const HABITS = [
  [0.02, 0.2, 0.38, 0.4],
  [0.04, 0.36, 0.4, 0.2],
  [0.15, 0.5, 0.25, 0.1],
  [0.6, 0.3, 0.07, 0.03],
  [0.92, 0.06, 0.015, 0.005],
  [0.97, 0.02, 0.005, 0.005],
]
/** Which string each finger rests by before anything is known about the video. */
const REST = [4.8, 3, 2, 1.4]
/** A finger's place is not known better than to half a string. */
const FINEST = 0.5
/** Weight of the usual sharing-out of the strings against the picture, once the hand has been worked out. */
const USUAL = 0.5

export interface PluckedNote {
  /** Notes with the same number sound together. */
  group: number
  string: number
  tips?: Array<[number, number]>
}

const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b)
  return s[s.length >> 1]
}

/** Solve a small system of linear equations (Gaussian elimination). */
function solve(a: number[][], y: number[]): number[] {
  const n = y.length
  const m = a.map((row, i) => [...row, y[i]])
  for (let c = 0; c < n; c++) {
    let p = c
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r][c]) > Math.abs(m[p][c])) p = r
    ;[m[c], m[p]] = [m[p], m[c]]
    for (let r = 0; r < n; r++) {
      if (r === c || !m[c][c]) continue
      const k = m[r][c] / m[c][c]
      for (let j = c; j <= n; j++) m[r][j] -= k * m[c][j]
    }
  }
  return m.map((row, i) => row[n] / row[i])
}

/**
 * Tell which finger of the picking hand played each note: the one whose tip was at the string.
 * Where the strings lie under the hand depends on the camera and the player, so it is worked out
 * from the notes themselves: the string a finger plays is taken to be a resting string of its own
 * plus a slope, the same for all fingers, times where its tip is. Starting from how guitarists
 * usually share out the strings, slope and resting strings are refitted until they agree with the
 * hand's movements. Null for notes without a view of the hand.
 */
export function choosePluck(notes: PluckedNote[]): Array<{ finger: RhFinger; sure: number } | null> {
  const seen = notes.map((n, i) => ({ ...n, i })).filter((n) => n.tips)
  const out: Array<{ finger: RhFinger; sure: number } | null> = notes.map(() => null)
  if (seen.length < 12) return out
  const mid = [0, 1, 2, 3].map((f) => [0, 1].map((c) => median(seen.map((n) => n.tips![f][c]))))
  let size = 0
  for (const n of seen) for (let f = 0; f < 4; f++) for (let c = 0; c < 2; c++) size += Math.abs(n.tips![f][c] - mid[f][c]) / (seen.length * 8)
  const used = seen.map((n) => ({ ...n, at: n.tips!.map((t, f) => t.map((v, c) => (v - mid[f][c]) / (2 * size || 1))) }))
  type Used = (typeof used)[number]
  // Four resting strings, then the slope along x and y.
  let fit = [...REST, 0, 0]
  let spread = [1.2, 0.9, 0.9, 0.9]
  const off = (n: Used, f: number) => n.string - fit[f] - fit[4] * n.at[f][0] - fit[5] * n.at[f][1]
  const score = (n: Used, f: number, usual: number) => -0.5 * Math.min(9, (off(n, f) / spread[f]) ** 2) - Math.log(spread[f]) + usual * Math.log(HABITS[n.string - 1][f])
  for (let round = 0; round < 25; round++) {
    const a = fit.map((_, i) => fit.map((__, j) => (i === j ? (i < 4 ? 2 : 1) : 0)))
    const y = fit.map((_, i) => (i < 4 ? 2 * REST[i] : 0))
    const shares = used.map((n) => {
      const s = [0, 1, 2, 3].map((f) => score(n, f, 1))
      const top = Math.max(...s)
      const all = s.reduce((t, v) => t + Math.exp(v - top), 0)
      return s.map((v) => Math.exp(v - top) / all)
    })
    used.forEach((n, k) => {
      for (let f = 0; f < 4; f++) {
        const w = shares[k][f] / spread[f] ** 2
        const x: Array<[number, number]> = [[f, 1], [4, n.at[f][0]], [5, n.at[f][1]]]
        for (const [i, u] of x) {
          y[i] += w * u * n.string
          for (const [j, v] of x) a[i][j] += w * u * v
        }
      }
    })
    fit = solve(a, y)
    spread = [0, 1, 2, 3].map((f) => {
      let sum = 1.5
      let count = 3
      used.forEach((n, k) => {
        sum += shares[k][f] * off(n, f) ** 2
        count += shares[k][f]
      })
      return Math.max(FINEST, Math.sqrt(sum / count))
    })
  }
  const groups = new Map<number, typeof used>()
  for (const n of used) groups.set(n.group, [...(groups.get(n.group) ?? []), n])
  for (const group of groups.values()) {
    group.sort((a, b) => b.string - a.string)
    const list = group.map((n) => [0, 1, 2, 3].map((f) => score(n, f, USUAL)))
    // From the bass up the fingers go p, i, m, a; only the thumb can take several strings at once.
    let best = -Infinity
    let pick: number[] = []
    const cur: number[] = []
    const walk = (k: number, from: number, v: number) => {
      if (k === list.length) {
        if (v > best) {
          best = v
          pick = [...cur]
        }
        return
      }
      for (let f = from; f < 4; f++) {
        cur[k] = f
        walk(k + 1, f === 0 ? 0 : f + 1, v + list[k][f])
      }
      // More strings than fingers left: the last finger strums on.
      if (from > 3) {
        cur[k] = 3
        walk(k + 1, 4, v + list[k][3] - 6)
      }
    }
    walk(0, 0, 0)
    group.forEach((n, k) => {
      const top = Math.max(...list[k])
      const all = list[k].reduce((a, v) => a + Math.exp(v - top), 0)
      out[n.i] = { finger: FINGERS[pick[k]], sure: Math.exp(list[k][pick[k]] - top) / all }
    })
  }
  return out
}
