/**
 * Where the guitar's neck is in a picture. A small network (see net.ts) marks the frets, strings
 * and fingerboard; this turns its marks into one mapping between the picture and the fingerboard,
 * from whatever angle it is filmed.
 *
 * The fingerboard is measured in millimetres on a 650 mm scale: x runs from the nut towards the
 * bridge, y across it from the bass side (negative) to the treble side (positive).
 */

export const SCALE = 650
/** Distance from the nut to fret k. Every fret divides what is left of the string by the same ratio. */
export const fretX = (k: number) => SCALE * (1 - 2 ** (-k / 12))
/** Which fret space a distance from the nut falls in, as a fraction: 3.5 is halfway between frets 3 and 4. */
export const fretAt = (x: number) => (x >= SCALE ? Infinity : -12 * Math.log2(1 - x / SCALE))
/** Half the width covered by the strings, and by the board, at x. Both widen towards the bridge. */
const stringHalf = (x: number) => 21.5 + (7.5 * x) / SCALE
const BOARD = [26, 5 / 325] as const
/** Which string (1 = high E … 6 = low E) a place lies on, as a fraction. */
export const stringAt = (x: number, y: number) => 3.5 - (2.5 * y) / stringHalf(x)
export const stringY = (string: number, x: number) => ((3.5 - string) / 2.5) * stringHalf(x)

/** What the network marks, each a picture of w × h values 0..1. */
export interface NeckMaps {
  w: number
  h: number
  frets: Float32Array
  strings: Float32Array
  board: Float32Array
  nut: Float32Array
}

/** Row-major 3 × 3 matrix. */
export type Mat3 = number[]

export function apply(m: Mat3, x: number, y: number): [number, number] {
  const w = m[6] * x + m[7] * y + m[8]
  return [(m[0] * x + m[1] * y + m[2]) / w, (m[3] * x + m[4] * y + m[5]) / w]
}

export function invert(m: Mat3): Mat3 {
  const [a, b, c, d, e, f, g, h, i] = m
  const A = e * i - f * h
  const B = f * g - d * i
  const C = d * h - e * g
  const k = 1 / (a * A + b * B + c * C)
  return [A * k, (c * h - b * i) * k, (b * f - c * e) * k, B * k, (a * i - c * g) * k, (c * d - a * f) * k, C * k, (b * g - a * h) * k, (a * e - b * d) * k]
}

export interface NeckFit {
  /** Picture (in the maps' pixels) to fingerboard, in the numbering below. */
  toBoard: Mat3
  /** Frets found, in a numbering that may be off by a constant when the nut is out of view. */
  frets: number[]
  /** Share of the frets that should be in view and were found. */
  found: number
  /** How well the nut is seen at fret 0, 0..1. */
  nut: number
  /** How strong the marks are along the frets and strings of the mapping, 0..2. */
  quality: number
  /** Last fret before the board ends inside the picture, when it does. */
  lastFret: number | null
}

interface Point {
  x: number
  y: number
  weight: number
}

function sample(map: Float32Array, w: number, h: number, x: number, y: number): number {
  const x0 = Math.floor(x)
  const y0 = Math.floor(y)
  if (x0 < 0 || y0 < 0 || x0 >= w - 1 || y0 >= h - 1) return 0
  const fx = x - x0
  const fy = y - y0
  const i = y0 * w + x0
  return (map[i] * (1 - fx) + map[i + 1] * fx) * (1 - fy) + (map[i + w] * (1 - fx) + map[i + w + 1] * fx) * fy
}

/** The largest patch of board in the picture, as a list of pixels. */
function largestPatch(map: Float32Array, w: number, h: number, level = 0.5): number[] {
  const seen = new Uint8Array(w * h)
  let best: number[] = []
  for (let s = 0; s < w * h; s++) {
    if (seen[s] || map[s] < level) continue
    const patch = [s]
    seen[s] = 1
    for (let q = 0; q < patch.length; q++) {
      const p = patch[q]
      const x = p % w
      for (const n of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w]) {
        if (n < 0 || n >= w * h || seen[n] || map[n] < level) continue
        seen[n] = 1
        patch.push(n)
      }
    }
    if (patch.length > best.length) best = patch
  }
  return best
}

/** From this mark up a pixel counts as fingerboard. */
const LEVEL = 0.33

/** The board as one solid patch: frets and strings lie on it too, and the marks are evened out a little. */
function solidBoard(maps: NeckMaps): Float32Array {
  const { w, h } = maps
  const any = new Float32Array(w * h)
  for (let i = 0; i < any.length; i++) any[i] = Math.max(maps.board[i], 0.9 * maps.frets[i], 0.9 * maps.strings[i])
  const out = new Float32Array(w * h)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let s = 0
      let n = 0
      for (let j = Math.max(0, y - 1); j <= Math.min(h - 1, y + 1); j++)
        for (let i = Math.max(0, x - 1); i <= Math.min(w - 1, x + 1); i++) {
          s += any[j * w + i]
          n++
        }
      out[y * w + x] = s / n
    }
  return out
}

/** Robust straight line v = a + b·u through points (iteratively reweighted). */
function fitLine(u: number[], v: number[]): [number, number] | null {
  if (u.length < 4) return null
  let a = 0
  let b = 0
  const weight = u.map(() => 1)
  for (let round = 0; round < 8; round++) {
    let s = 0, su = 0, sv = 0, suu = 0, suv = 0
    u.forEach((x, i) => {
      const w = weight[i]
      s += w
      su += w * x
      sv += w * v[i]
      suu += w * x * x
      suv += w * x * v[i]
    })
    const det = s * suu - su * su
    if (Math.abs(det) < 1e-9) return null
    b = (s * suv - su * sv) / det
    a = (sv - b * su) / s
    u.forEach((x, i) => (weight[i] = 1 / (0.3 + Math.abs(v[i] - a - b * x))))
  }
  return [a, b]
}

/** Smallest-eigenvalue eigenvector of a symmetric matrix (Jacobi rotations). */
function nullVector(m: number[][]): number[] {
  const n = m.length
  const a = m.map((r) => [...r])
  const v = a.map((_, i) => a.map((__, j): number => (i === j ? 1 : 0)))
  for (let sweep = 0; sweep < 40; sweep++) {
    let off = 0
    for (let p = 0; p < n; p++)
      for (let q = p + 1; q < n; q++) {
        off += a[p][q] * a[p][q]
        if (Math.abs(a[p][q]) < 1e-300) continue
        const th = (a[q][q] - a[p][p]) / (2 * a[p][q])
        const t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1))
        const c = 1 / Math.sqrt(t * t + 1)
        const s = t * c
        for (let k = 0; k < n; k++) {
          const x = a[k][p]
          const y = a[k][q]
          a[k][p] = c * x - s * y
          a[k][q] = s * x + c * y
        }
        for (let k = 0; k < n; k++) {
          const x = a[p][k]
          const y = a[q][k]
          a[p][k] = c * x - s * y
          a[q][k] = s * x + c * y
        }
        for (let k = 0; k < n; k++) {
          const x = v[k][p]
          const y = v[k][q]
          v[k][p] = c * x - s * y
          v[k][q] = s * x + c * y
        }
      }
    if (off < 1e-22) break
  }
  let best = 0
  for (let i = 1; i < n; i++) if (a[i][i] < a[best][best]) best = i
  return v.map((r) => r[best])
}

/** A point of the picture known to lie on fret x = c (axis 'x'), or on the lengthwise line y = side·(c0 + c1·x) (axis 'y'). */
interface Tie extends Point {
  axis: 'x' | 'y'
  c0: number
  c1: number
}

/** The mapping that best puts every tied point on its line: linear least squares, all ties at once. */
function solve(ties: Tie[], w: number, h: number): Mat3 | null {
  const S = 2 / w
  const m = Array.from({ length: 9 }, () => new Array<number>(9).fill(0))
  for (const t of ties) {
    const p = [(t.x - w / 2) * S, (t.y - h / 2) * S, 1]
    const row = new Array<number>(9).fill(0)
    // Fingerboard lengths are scaled to about one too, to keep the sums well balanced.
    for (let k = 0; k < 3; k++) {
      if (t.axis === 'x') {
        row[k] = p[k]
        row[6 + k] = (-t.c0 / 300) * p[k]
      } else {
        row[3 + k] = p[k]
        row[k] = -t.c1 * 10 * p[k]
        row[6 + k] = (-t.c0 / 30) * p[k]
      }
    }
    for (let i = 0; i < 9; i++) if (row[i]) for (let j = 0; j < 9; j++) m[i][j] += t.weight * row[i] * row[j]
  }
  const g = nullVector(m)
  if (!g.every(Number.isFinite)) return null
  const A = [300, 30, 1].flatMap((s, r) => [0, 1, 2].map((k) => g[r * 3 + k] * s))
  // Undo the scaling of the picture.
  const out: Mat3 = []
  for (let r = 0; r < 3; r++) out.push(A[r * 3] * S, A[r * 3 + 1] * S, A[r * 3 + 2] - A[r * 3] * (w / 2) * S - A[r * 3 + 1] * (h / 2) * S)
  const mid = out[6] * (w / 2) + out[7] * (h / 2) + out[8]
  return out.map((v) => v / (Math.abs(mid) > 1e-9 ? mid : 1))
}

const RATIO = 2 ** (-1 / 12)

/** Fit positions along the neck to p = (a·r^k + b) / (c·r^k + 1) from three frets. */
function through(p: number[], k: number[]): ((k: number) => number) | null {
  // Linear in a, b, c:  a·t + b − c·t·p = p
  const t = k.map((q) => RATIO ** q)
  const M = t.map((v, i) => [v, 1, -v * p[i], p[i]])
  for (let i = 0; i < 3; i++) {
    let r = i
    for (let j = i + 1; j < 3; j++) if (Math.abs(M[j][i]) > Math.abs(M[r][i])) r = j
    if (Math.abs(M[r][i]) < 1e-12) return null
    ;[M[i], M[r]] = [M[r], M[i]]
    for (let j = 0; j < 3; j++) {
      if (j === i) continue
      const f = M[j][i] / M[i][i]
      for (let c = i; c < 4; c++) M[j][c] -= f * M[i][c]
    }
  }
  const [a, b, c] = [0, 1, 2].map((i) => M[i][3] / M[i][i])
  return (q) => {
    const v = RATIO ** q
    return (a * v + b) / (c * v + 1)
  }
}

/**
 * Number the frets found along the neck's middle. Frets get closer by a fixed ratio, seen in
 * perspective, so any three of them with the right count of frets between predict all the others;
 * the numbering that explains most of what is seen wins.
 */
function numberFrets(peaks: Array<{ u: number; s: number }>, lo: number, hi: number): Map<number, number> | null {
  const n = peaks.length
  if (n < 5) return null
  let best: { score: number; map: Map<number, number> } | null = null
  const tried = new Set<string>()
  for (let i = 0; i < n - 2; i++)
    for (let j = i + 1; j < Math.min(n - 1, i + 6); j++)
      for (let l = j + 1; l < Math.min(n, j + 7); l++)
        for (let g1 = j - i; g1 <= j - i + 2; g1++)
          for (let g2 = l - j; g2 <= l - j + 2; g2++) {
            if (l - i < Math.min(4, n - 1)) continue
            const at = through([peaks[i].u, peaks[j].u, peaks[l].u], [0, g1, g1 + g2])
            if (!at) continue
            const map = new Map<number, number>()
            let score = 0
            let used = 0
            for (const dir of [1, -1]) {
              let before = at(dir > 0 ? -1 : 1)
              for (let k = dir > 0 ? 0 : -1; Math.abs(k) < 26; k += dir) {
                const u = at(k)
                const step = (u - before) * dir
                // Positions must keep moving the same way; past the horizon they do not.
                if (!(step > 0.4) || !Number.isFinite(u)) break
                before = u
                if (u < lo - step * 0.3 || u > hi + step * 0.3) break
                let near = -1
                for (let q = 0; q < n; q++) if (near < 0 || Math.abs(peaks[q].u - u) < Math.abs(peaks[near].u - u)) near = q
                const d = Math.abs(peaks[near].u - u)
                const tol = Math.max(0.45, 0.14 * step)
                if (d < tol) {
                  score += peaks[near].s * (1 - 0.5 * (d / tol) ** 2)
                  map.set(k, peaks[near].u)
                  used++
                } else score -= 0.35
              }
            }
            if (used < 5) continue
            score -= 0.5 * (n - used)
            const key = [...map].join()
            if (tried.has(key)) continue
            tried.add(key)
            if (!best || score > best.score) best = { score, map }
          }
  return best && best.score > 1.5 ? best.map : null
}

/** Strongest spot of a map on a straight path, near its middle. */
function strongest(map: Float32Array, w: number, h: number, x0: number, y0: number, dx: number, dy: number, reach: number, level: number): Point | null {
  let best = level
  let at = NaN
  const N = 16
  for (let i = -N; i <= N; i++) {
    const t = (i / N) * reach
    const v = sample(map, w, h, x0 + dx * t, y0 + dy * t) * (1 - 0.3 * Math.abs(i / N))
    if (v > best) {
      best = v
      at = t
    }
  }
  return Number.isNaN(at) ? null : { x: x0 + dx * at, y: y0 + dy * at, weight: best }
}

/**
 * Find the fingerboard in the network's marks. `nutward` is a direction in the picture pointing
 * from the body to the headstock, worked out from the hands: frets seen in perspective look the
 * same from either end.
 */
export function fitNeck(maps: NeckMaps, nutward: [number, number] | null): NeckFit | null {
  const { w, h } = maps
  const solid = solidBoard(maps)
  const patch = largestPatch(solid, w, h, LEVEL)
  if (patch.length < w * h * 0.004) return null
  // The long axis of the patch.
  let mx = 0
  let my = 0
  for (const p of patch) {
    mx += p % w
    my += Math.floor(p / w)
  }
  mx /= patch.length
  my /= patch.length
  let xx = 0
  let xy = 0
  let yy = 0
  for (const p of patch) {
    const x = (p % w) - mx
    const y = Math.floor(p / w) - my
    xx += x * x
    xy += x * y
    yy += y * y
  }
  const angle = 0.5 * Math.atan2(2 * xy, xx - yy)
  let ax = Math.cos(angle)
  let ay = Math.sin(angle)
  // Point it from the headstock towards the body.
  if (nutward ? ax * nutward[0] + ay * nutward[1] > 0 : ax > 0) {
    ax = -ax
    ay = -ay
  }
  // Across the neck, from the bass strings to the treble strings: seen from the front, always the same turn.
  let bx = ay
  let by = -ax
  let lo = 0
  let hi = 0
  let el: [number, number] | null = null
  let eh: [number, number] | null = null
  // The two edges, away from the picture's own border. A hand lying on the board pulls the first
  // guess of the axis off, so it is done again along the edges found.
  for (let round = 0; round < 3; round++) {
    lo = Infinity
    hi = -Infinity
    for (const p of patch) {
      const u = ((p % w) - mx) * ax + (Math.floor(p / w) - my) * ay
      lo = Math.min(lo, u)
      hi = Math.max(hi, u)
    }
    const low = new Map<number, number>()
    const high = new Map<number, number>()
    const mid = (u: number) => (el && eh ? (el[0] + el[1] * u + eh[0] + eh[1] * u) / 2 : 0)
    for (let u = Math.ceil(lo); u <= hi; u++) {
      const on = (v: number) => sample(solid, w, h, mx + ax * u + bx * v, my + ay * u + by * v) >= LEVEL
      const inside = (v: number) => {
        const x = mx + ax * u + bx * v
        const y = my + ay * u + by * v
        return x > 2 && y > 2 && x < w - 3 && y < h - 3
      }
      const start = mid(u)
      for (const [dir, edge] of [[-1, low], [1, high]] as const) {
        let last = NaN
        for (let v = start; Math.abs(v - start) < w && inside(v); v += dir * 0.25) {
          if (on(v)) last = v
          else if (Math.abs(v - (Number.isNaN(last) ? start : last)) > 1.5) break
        }
        if (!Number.isNaN(last) && inside(last + dir * 1.5)) edge.set(u, last)
      }
    }
    el = fitLine([...low.keys()], [...low.values()])
    eh = fitLine([...high.keys()], [...high.values()])
    if (!el || !eh) return null
    if (round === 2) break
    const turn = Math.atan((el[1] + eh[1]) / 2)
    const shift = (el[0] + eh[0]) / 2
    mx += bx * shift
    my += by * shift
    const c = Math.cos(turn)
    const d = Math.sin(turn)
    ;[ax, ay] = [ax * c + bx * d, ay * c + by * d]
    bx = ay
    by = -ax
    el = eh = null
  }
  if (!el || !eh) return null
  const [low0, low1] = el
  const [high0, high1] = eh
  const at = (u: number, f: number): [number, number] => {
    // f runs from 0 at the bass edge to 1 at the treble edge.
    const v = (low0 + low1 * u) * (1 - f) + (high0 + high1 * u) * f
    return [mx + ax * u + bx * v, my + ay * u + by * v]
  }

  // Frets along the neck: the direction they run in is found first, as the lean that lines them up best.
  let bestLean = 0
  let bestSharp = -1
  let bestProfile: Float32Array | null = null
  const STEP = 0.25
  const count = Math.floor((hi - lo) / STEP) + 1
  const mid = (low0 + high0) / 2
  const breadth = high0 - low0
  if (breadth < 3) return null
  for (let lean = -0.7; lean <= 0.7001; lean += 0.05) {
    const profile = new Float32Array(count)
    for (let i = 0; i < count; i++) {
      const u = lo + i * STEP
      let s = 0
      for (let f = 0.1; f < 0.95; f += 0.08) {
        const v = low0 + breadth * f - mid
        const [x, y] = at(u + lean * v, f)
        s += sample(maps.frets, w, h, x, y)
      }
      profile[i] = s / 11
    }
    let sharp = 0
    for (const v of profile) sharp += v * v
    if (sharp > bestSharp) {
      bestSharp = sharp
      bestLean = lean
      bestProfile = profile
    }
  }
  const prof = bestProfile!
  const peaks: Array<{ u: number; s: number }> = []
  for (let i = 2; i < count - 2; i++) {
    const v = prof[i]
    if (v < 0.12 || v < prof[i - 1] || v <= prof[i + 1] || v < prof[i - 2] || v < prof[i + 2]) continue
    const d = prof[i - 1] - 2 * v + prof[i + 1]
    peaks.push({ u: lo + (i + (d ? (0.5 * (prof[i - 1] - prof[i + 1])) / d : 0)) * STEP, s: Math.min(1, v / 0.4) })
  }
  const numbered = numberFrets(peaks, lo, hi)
  if (!numbered) return null

  // Number them so that the lowest seen is fret 1 for now; which it really is gets settled below.
  const ks = [...numbered.keys()].sort((a, b) => a - b)
  const base = ks[0] - 1
  const ties: Tie[] = []
  for (const [k, u] of numbered) {
    for (const f of [0.12, 0.3, 0.5, 0.7, 0.88]) {
      const v = low0 + breadth * f - mid
      const [x, y] = at(u + bestLean * v, f)
      ties.push({ x, y, weight: 0.5, axis: 'x', c0: fretX(k - base), c1: 0 })
    }
  }
  const edges: Tie[] = []
  for (const [side, line] of [[-1, el], [1, eh]] as const)
    for (let i = 0; i <= 12; i++) {
      const u = lo + ((hi - lo) * i) / 12
      const v = line[0] + line[1] * u
      edges.push({ x: mx + ax * u + bx * v, y: my + ay * u + by * v, weight: 0.6, axis: 'y', c0: side * BOARD[0], c1: side * BOARD[1] })
    }
  let toBoard = solve([...ties, ...edges], w, h)
  if (!toBoard) return null

  // Settle which fret is which from the picture alone: the nut, if it shows, is fret 0. The other
  // clue, how many frets there are to the end of the board, is only a guess and left to the caller.
  let shift = 0
  let nut = 0
  {
    const inv = invert(toBoard)
    for (let k = -2; k <= ks.length + 4; k++) {
      let s = 0
      for (const y of [-20, -12, -4, 4, 12, 20]) s += sample(maps.nut, w, h, ...apply(inv, fretX(k), y))
      if (s / 6 > nut) {
        nut = s / 6
        shift = k
      }
    }
    if (nut < 0.15) shift = 0
  }
  const refit = (by: number) => {
    const all = [...ties.map((t) => ({ ...t, c0: fretX(fretAt(t.c0) - by) })), ...edges]
    return solve(all, w, h)
  }
  if (shift) toBoard = refit(shift) ?? toBoard

  return refine(maps, solid, toBoard, edges, nut)
}

/** Tighten a mapping on the marks themselves: each fret and string where the network drew it. */
function refine(maps: NeckMaps, solid: Float32Array, start: Mat3, edges: Tie[], nut: number, reach = 4): NeckFit | null {
  const { w, h } = maps
  let toBoard = start
  let seen: number[] = []
  let expected = 0
  let quality = 0
  for (let round = 0; round < 4; round++) {
    const inv = invert(toBoard)
    const good: Tie[] = []
    seen = []
    expected = 0
    let marks = 0
    let places = 0
    // The numbering may start anywhere yet, so frets are looked for below 0 too.
    for (let k = -14; k <= 24; k++) {
      let here = 0
      let could = 0
      for (const f of [-0.85, -0.6, -0.35, -0.1, 0.1, 0.35, 0.6, 0.85]) {
        const X = fretX(k)
        const Y = f * (BOARD[0] + BOARD[1] * X)
        const [x, y] = apply(inv, X, Y)
        if (x < 1 || y < 1 || x > w - 2 || y > h - 2 || sample(solid, w, h, x, y) < LEVEL) continue
        could++
        places++
        marks += sample(maps.frets, w, h, x, y)
        const [x2, y2] = apply(inv, fretX(k + 0.4), Y)
        const d = Math.hypot(x2 - x, y2 - y)
        if (d < 0.2) continue
        const p = strongest(maps.frets, w, h, x, y, (x2 - x) / d, (y2 - y) / d, Math.min(d, round ? 3 : reach), 0.2)
        if (!p) continue
        here++
        good.push({ ...p, axis: 'x', c0: X, c1: 0 })
      }
      if (could >= 5) {
        expected++
        if (here >= 3) seen.push(k)
      }
    }
    if (seen.length < 4) return null
    const centre = seen[seen.length >> 1]
    const [x0, y0] = apply(inv, fretX(centre), 0)
    const [x1, y1] = apply(inv, fretX(centre), 9)
    const gap = Math.hypot(x1 - x0, y1 - y0)
    if (gap > 3) {
      let on = 0
      let spots = 0
      for (let s = 1; s <= 6; s++)
        for (let k = -14; k <= 22; k++) {
          const X = fretX(k + 0.5)
          const [x, y] = apply(inv, X, stringY(s, X))
          if (x < 1 || y < 1 || x > w - 2 || y > h - 2 || sample(solid, w, h, x, y) < LEVEL) continue
          spots++
          on += sample(maps.strings, w, h, x, y)
          const [x2, y2] = apply(inv, X, stringY(s, X) + 3.8)
          const d = Math.hypot(x2 - x, y2 - y)
          if (d < 0.3) continue
          const p = strongest(maps.strings, w, h, x, y, (x2 - x) / d, (y2 - y) / d, d, 0.2)
          if (p) good.push({ ...p, weight: p.weight * 0.7, axis: 'y', c0: stringY(s, 0), c1: (stringY(s, SCALE) - stringY(s, 0)) / SCALE })
        }
      if (spots) quality = on / spots
    } else quality = marks / Math.max(1, places)
    quality += marks / Math.max(1, places)
    // Where the strings themselves are clear the edges matter little.
    const weightEdges = gap > 3 ? 0.15 : 0.6
    toBoard = solve([...good, ...edges.map((e) => ({ ...e, weight: weightEdges }))], w, h) ?? toBoard
  }
  const inv = invert(toBoard)
  const end = Math.max(...seen)
  const [xe, ye] = apply(inv, fretX(end + 0.8), 0)
  const inFrame = xe > 3 && ye > 3 && xe < w - 4 && ye < h - 4
  const lastFret = inFrame && sample(solid, w, h, xe, ye) < LEVEL ? end : null
  return { toBoard, frets: seen, found: expected ? seen.length / expected : 0, nut: nut || nutAt(maps, toBoard), lastFret, quality }
}

/** How strongly the nut is marked where this mapping has fret 0. */
function nutAt(maps: NeckMaps, toBoard: Mat3): number {
  const inv = invert(toBoard)
  let s = 0
  for (const y of [-20, -12, -4, 4, 12, 20]) s += sample(maps.nut, maps.w, maps.h, ...apply(inv, 0, y))
  return s / 6
}

/** The neck as it was a moment ago, moved to where it is now. `before` maps this picture as if nothing had moved. */
export function followNeck(maps: NeckMaps, before: Mat3): NeckFit | null {
  return refine(maps, solidBoard(maps), before, [], 0, 6)
}

/** The same neck with every fret counted `by` higher (the first fret found was not the first of the neck). */
export function renumber(toBoard: Mat3, by: number, w: number, h: number): Mat3 {
  if (!by) return toBoard
  const inv = invert(toBoard)
  const ties: Tie[] = []
  for (let k = 0; k <= 19; k++)
    for (const f of [-1, 0, 1]) {
      const X = fretX(k)
      const to = fretX(k + by)
      const [x, y] = apply(inv, X, f * (BOARD[0] + BOARD[1] * X))
      ties.push({ x, y, weight: 1, axis: 'x', c0: to, c1: 0 }, { x, y, weight: 1, axis: 'y', c0: f * BOARD[0], c1: f * BOARD[1] })
    }
  return solve(ties, w, h) ?? toBoard
}

/** Fingerboard places used to compare and average mappings. */
const ANCHORS: Array<[number, number]> = [0, 5, 12, 19].flatMap((k): Array<[number, number]> => [[fretX(k), -25], [fretX(k), 25]])

/** Where the anchors of a mapping lie in the picture. */
export function anchorsOf(toBoard: Mat3): Array<[number, number]> {
  const inv = invert(toBoard)
  return ANCHORS.map(([x, y]) => apply(inv, x, y))
}

/** The mapping that puts the anchors at these places of a w × h picture. */
export function fromAnchors(places: Array<[number, number]>, w: number, h: number): Mat3 | null {
  const ties = places.flatMap(([x, y], i): Tie[] => [
    { x, y, weight: 1, axis: 'x', c0: ANCHORS[i][0], c1: 0 },
    { x, y, weight: 1, axis: 'y', c0: ANCHORS[i][1], c1: 0 },
  ])
  return solve(ties, w, h)
}

/**
 * A steady frame for things near the neck but not on it, such as the picking hand: origin at the
 * 17th fret, the way to the 12th as the first axis and as the unit of length. Unlike the
 * fingerboard's own mapping it does not run away with distance when the neck is seen at a slant.
 */
export function neckFrame(toBoard: Mat3): (x: number, y: number) => [number, number] {
  const g = invert(toBoard)
  const [ox, oy] = apply(g, fretX(17), 0)
  const [ax, ay] = apply(g, fretX(12), 0)
  const dx = ax - ox
  const dy = ay - oy
  const n = dx * dx + dy * dy || 1
  return (x, y) => [((x - ox) * dx + (y - oy) * dy) / n, ((y - oy) * dx - (x - ox) * dy) / n]
}
