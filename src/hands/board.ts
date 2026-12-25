import { fretX, invert, type Mat3, SCALE } from './neck'

/**
 * The fingerboard laid out level for the fretting-hand reader: nut to the left, bass string on top,
 * every fret space 20 pixels wide and the strings evenly apart, whatever angle it was filmed from.
 */
export const BOARD_W = 400
export const BOARD_H = 96
/** The first column is at fret −0.6, a little behind the nut. */
const FRET0 = -0.6
const PER_FRET = 20
/** Rows run from a little over the bass side to well below the treble side, where the hand comes from. */
const ROW0 = -1.6
const PER_ROW = BOARD_H / 4.6

export const STRINGS = 6
export const FRETS = 20
/** Where the reader looks for the finger that stops a string at a fret: just behind the fret. */
export const cellX = (fret: number) => (fret - 0.35 - FRET0) * PER_FRET
export const cellY = (string: number) => ((3.5 - string) / 2.5 - ROW0) * PER_ROW

export interface Picture {
  width: number
  height: number
  /** RGBA, as a canvas gives it. */
  data: Uint8ClampedArray | Uint8Array
}

/**
 * The level fingerboard as blue-green-red values 0..1 (the order the reader was trained on). Places
 * outside the picture are black.
 */
export function levelBoard(picture: Picture, toBoard: Mat3): Float32Array {
  const { width: w, height: h, data } = picture
  const g = invert(toBoard)
  const out = new Float32Array(BOARD_W * BOARD_H * 3)
  // Points on the far side of the horizon come out with the other sign.
  const mid = Math.sign(g[6] * fretX(9) + g[8]) || 1
  for (let i = 0; i < BOARD_W; i++) {
    const x = fretX(FRET0 + (i + 0.5) / PER_FRET)
    const half = 21.5 + (7.5 * x) / SCALE
    for (let j = 0; j < BOARD_H; j++) {
      const y = (ROW0 + (j + 0.5) / PER_ROW) * half
      const d = g[6] * x + g[7] * y + g[8]
      if (d * mid <= 0) continue
      const u = (g[0] * x + g[1] * y + g[2]) / d
      const v = (g[3] * x + g[4] * y + g[5]) / d
      const u0 = Math.floor(u)
      const v0 = Math.floor(v)
      if (u0 < 0 || v0 < 0 || u0 >= w - 1 || v0 >= h - 1) continue
      const fu = u - u0
      const fv = v - v0
      const p = (v0 * w + u0) * 4
      const q = p + w * 4
      const o = (j * BOARD_W + i) * 3
      for (let c = 0; c < 3; c++) {
        const s = 2 - c
        out[o + c] = ((data[p + s] * (1 - fu) + data[p + 4 + s] * fu) * (1 - fv) + (data[q + s] * (1 - fu) + data[q + 4 + s] * fu) * fv) / 255
      }
    }
  }
  return out
}
