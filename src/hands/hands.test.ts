import { describe, expect, it } from 'vitest'
import { demoScore } from '../model/demo'
import { handMoments, momentOf } from '../model/hand'
import { STANDARD_TUNING } from '../model/score'
import { assignFingerboard, type GridNote } from '../transcribe/fingering'
import type { NoteEvent } from '../transcribe/types'
import { FRETS, STRINGS } from './board'
import { seeNote } from './evidence'
import { apply, fitNeck, fretX, invert, type Mat3, type NeckMaps, stringY } from './neck'
import { type HandFrame, numberRuns } from './number'
import { chooseFingers, choosePluck, type Seen } from './seen'
import { MAP_H, MAP_W } from './track'

const TUNING = STANDARD_TUNING

/** What the neck finder would mark for a neck filmed through `toPicture`, frets `from`-`to` in view. */
function draw(toPicture: Mat3, from: number, to: number): NeckMaps {
  const toBoard = invert(toPicture)
  const n = MAP_W * MAP_H
  const maps: NeckMaps = { w: MAP_W, h: MAP_H, frets: new Float32Array(n), strings: new Float32Array(n), board: new Float32Array(n), nut: new Float32Array(n) }
  const bump = (d: number) => Math.exp(-0.5 * (d / 0.8) ** 2)
  for (let y = 0; y < MAP_H; y++)
    for (let x = 0; x < MAP_W; x++) {
      const i = y * MAP_W + x
      const [bx, by] = apply(toBoard, x, y)
      const [cx, cy] = apply(toBoard, x + 1, y)
      const px = 1 / Math.max(0.05, Math.hypot(cx - bx, cy - by))
      if (Math.abs(by) > 26 + (5 * bx) / 325 || bx < fretX(from) || bx > fretX(to)) continue
      maps.board[i] = 1
      for (let k = Math.ceil(from); k <= to; k++) maps.frets[i] = Math.max(maps.frets[i], bump((bx - fretX(k)) * px))
      for (let s = 1; s <= 6; s++) maps.strings[i] = Math.max(maps.strings[i], bump((by - stringY(s, bx)) * px))
      if (from <= 0) maps.nut[i] = bump(bx * px)
    }
  return maps
}

describe('finding the neck', () => {
  // Headstock to the right of the picture, the neck running down to the left, seen in perspective.
  const camera: Mat3 = [-0.42, 0.1, 185, 0.12, 0.4, 30, 0.0004, 0, 1]
  it('finds every fret and string of a slanted neck', () => {
    const fit = fitNeck(draw(camera, 0, 14), [1, 0])!
    expect(fit).not.toBeNull()
    for (const [k, s] of [[1, 1], [5, 3], [9, 6], [12, 2]]) {
      const [px, py] = apply(camera, fretX(k), stringY(s, fretX(k)))
      const [x, y] = apply(fit.toBoard, px, py)
      expect(Math.abs(x - fretX(k))).toBeLessThan(5)
      expect(Math.abs(y - stringY(s, fretX(k)))).toBeLessThan(3)
    }
  })
  it('finds nothing in an empty picture', () => {
    const n = MAP_W * MAP_H
    const none = () => new Float32Array(n)
    expect(fitNeck({ w: MAP_W, h: MAP_H, frets: none(), strings: none(), board: none(), nut: none() }, null)).toBeNull()
  })
})

const note = (start: number, pitch: number): NoteEvent => ({ start, duration: 0.4, pitch, amplitude: 0.5 })

/** A frame showing fingers at the given places, numbered `off` frets too low. */
function frame(t: number, places: Array<[number, number, number]>, off: number, extra: Partial<HandFrame> = {}): HandFrame {
  const press = new Float32Array(STRINGS * FRETS).fill(-5)
  const finger = new Float32Array(STRINGS * FRETS * 4)
  for (const [s, f, g] of places) {
    const i = (s - 1) * FRETS + f - off - 1
    press[i] = 3
    finger[i * 4 + g - 1] = 5
  }
  return { t, run: 0, nut: 0, lastFret: null, press, finger, ...extra }
}

/** A tune in fifth to eighth position: time, string, fret, finger. */
const TUNE: Array<[number, number, number, number]> = [[0, 2, 5, 1], [1, 2, 8, 4], [2, 3, 7, 3], [3, 1, 5, 1], [4, 4, 7, 3], [5, 3, 5, 1], [6, 2, 6, 2], [7, 1, 8, 4]]

describe('which fret is which', () => {
  const notes = TUNE.map(([t, s, f]) => note(t, TUNING[s - 1] + f))
  it('is settled by the sound when the headstock is out of view', () => {
    const frames = TUNE.map(([t, s, f, g]) => frame(t, [[s, f, g]], 3))
    expect(numberRuns(frames, notes, TUNING).get(0)!.shift).toBe(3)
  })
  it('puts each note on the string the finger is on', () => {
    const frames = TUNE.map(([t, s, f, g]) => frame(t, [[s, f, g]], 3))
    const shifts = numberRuns(frames, notes, TUNING)
    TUNE.forEach(([, s, , g], i) => {
      const seen = seeNote(notes[i], frames, shifts, TUNING)!
      const best = seen.press!.reduce<number>((b, v, k, all) => (v !== null && v > (all[b] ?? -99) ? k : b), 0)
      expect(best + 1).toBe(s)
      expect(seen.finger![s - 1]!.indexOf(Math.max(...seen.finger![s - 1]!)) + 1).toBe(g)
    })
  })
  it('says nothing about a note no frame was taken for', () => {
    expect(seeNote(note(50, 64), [frame(0, [], 0)], new Map([[0, { shift: 0 }]]), TUNING)).toBeNull()
  })
})

describe('fingering with the hands seen', () => {
  const grid = (step: number, pitch: number, seen?: Seen): GridNote => ({ step, end: step + 1, pitch, amplitude: 0.5, bass: false, string: 0, fret: 0, seen })
  it('follows the hand up the neck instead of the easiest place', () => {
    // E4 is an open string, but the hand stops it at the fifth fret of the second string.
    const press = [null, 4, -4, -5, null, null]
    const alone = assignFingerboard([grid(0, 64)], TUNING).notes[0]
    const seen = assignFingerboard([grid(0, 64, { press, finger: [null, [-0.1, -3, -4, -5], [-1, -1, -1, -1], [-1, -1, -1, -1], null, null] })], TUNING).notes[0]
    expect([alone.string, alone.fret]).toEqual([1, 0])
    expect([seen.string, seen.fret, seen.finger]).toEqual([2, 5, 1])
  })
  it('drops an overtone the hand was nowhere near, and keeps the hand where it is', () => {
    const none = [null, null, null, null] as const
    const low = { press: [-12, 3, -10, -12, null, null], finger: [null, [-0.1, -3, -4, -5], null, null, null, null] }
    const over = { press: [-14, null, null, null, null, null], finger: [...none, null, null] }
    // A4 with its octave, heard as a second note that only the 17th fret could give.
    const { notes } = assignFingerboard([grid(0, 69, low), grid(0, 81, over)], TUNING)
    expect(notes.map((n) => [n.string, n.fret])).toEqual([[2, 10]])
    expect(assignFingerboard([grid(0, 69), grid(0, 81)], TUNING).notes).toHaveLength(2)
  })
  it('never crosses the fingers of a chord', () => {
    expect(chooseFingers([{ string: 5, fret: 3 }, { string: 4, fret: 2 }, { string: 2, fret: 1 }], 1)).toEqual([3, 2, 1])
  })
  it('tells the picking fingers apart by where their tips are', () => {
    // The whole hand moves so that the finger that plays is at its string; i and m take turns on the second.
    const played = ['p', 'i', 'm', 'a', 'p', 'm', 'i', 'm'] as const
    const strings = [5, 3, 2, 1, 4, 2, 2, 1]
    const reach = [4.8, 3, 2.2, 1.4]
    const notes = Array.from({ length: 64 }, (_, i) => {
      const f = 'pima'.indexOf(played[i % 8])
      const move = strings[i % 8] - reach[f]
      return { group: i, string: strings[i % 8], tips: reach.map((_, k): [number, number] => [0.2 * k, 0.3 + 0.1 * k - 0.07 * move]) }
    })
    const got = choosePluck(notes).map((x) => x!.finger)
    expect(got.filter((f, i) => f === played[i % 8]).length).toBe(64)
  })
  it('leaves the picking hand alone when it was hardly seen', () => {
    expect(choosePluck([{ group: 0, string: 1, tips: [[0, 0], [0, 0], [0, 0], [0, 0]] }, { group: 1, string: 2 }])).toEqual([null, null])
  })
})

describe('the hand in a measure', () => {
  const score = demoScore()
  it('keeps the shape of an arpeggio down', () => {
    const moments = handMoments(score, 1)
    const at = momentOf(score, moments, { m: 1, v: 0, b: 3 })
    const stopped = moments[at].held.filter((n) => n.fret > 0).map((n) => [n.string, n.fret, n.finger])
    expect(stopped).toEqual([[1, 1, 1], [2, 3, 3], [3, 2, 2]])
    expect(moments[at].position).toBe(1)
  })
  it('has nothing to show for an empty measure', () => {
    expect(handMoments({ ...score, measures: [{ voices: [[]] }] }, 0)).toEqual([])
  })
})
