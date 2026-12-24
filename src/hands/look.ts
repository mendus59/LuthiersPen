import type { Picture } from './board'
import { NET_H, NET_W, type View } from './track'

/**
 * The part of a picture a view covers, turned level and scaled to the size the neck finder reads:
 * blue-green-red values 0..1. Pixels are averaged where the picture is shrunk.
 */
export function lookAt(picture: Picture, view: View): Float32Array {
  const { width: w, height: h, data } = picture
  const s = view.width / NET_W
  const c = Math.cos(view.angle) * s
  const d = Math.sin(view.angle) * s
  const n = Math.max(1, Math.round(s))
  const out = new Float32Array(NET_W * NET_H * 3)
  for (let j = 0; j < NET_H; j++) {
    for (let i = 0; i < NET_W; i++) {
      let r = 0
      let g = 0
      let b = 0
      for (let q = 0; q < n * n; q++) {
        const x = i + ((q % n) + 0.5) / n - NET_W / 2
        const y = j + (Math.floor(q / n) + 0.5) / n - NET_H / 2
        const u = view.x + c * x - d * y - 0.5
        const v = view.y + d * x + c * y - 0.5
        const u0 = Math.floor(u)
        const v0 = Math.floor(v)
        if (u0 < 0 || v0 < 0 || u0 >= w - 1 || v0 >= h - 1) continue
        const fu = u - u0
        const fv = v - v0
        const p = (v0 * w + u0) * 4
        const e = p + w * 4
        const k0 = (1 - fu) * (1 - fv)
        const k1 = fu * (1 - fv)
        const k2 = (1 - fu) * fv
        const k3 = fu * fv
        r += data[p] * k0 + data[p + 4] * k1 + data[e] * k2 + data[e + 4] * k3
        g += data[p + 1] * k0 + data[p + 5] * k1 + data[e + 1] * k2 + data[e + 5] * k3
        b += data[p + 2] * k0 + data[p + 6] * k1 + data[e + 2] * k2 + data[e + 6] * k3
      }
      const o = (j * NET_W + i) * 3
      const k = 255 * n * n
      out[o] = b / k
      out[o + 1] = g / k
      out[o + 2] = r / k
    }
  }
  return out
}
