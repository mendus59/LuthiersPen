import { useMemo } from 'react'
import type { Selection } from '../model/edit'
import { handMoments, momentOf } from '../model/hand'
import { type Score, pitchName } from '../model/score'

interface Props {
  score: Score
  selection: Selection
  select(sel: Selection): void
}

const ROMAN = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII', 'XIII', 'XIV', 'XV', 'XVI', 'XVII', 'XVIII', 'XIX']
const NAMES = ['open', 'index', 'middle', 'ring', 'little finger']
/** Frets with an inlay or, on a classical guitar, a side dot. */
const DOTS = new Set([3, 5, 7, 9, 12, 15, 17, 19])
const W = 308
const LEFT = 26
const TOP = 12
const GAP = 17

/** The fretting hand on the fingerboard, moment by moment through the selected measure. */
export function HandPanel({ score, selection, select }: Props) {
  const moments = useMemo(() => handMoments(score, selection.m), [score, selection.m])
  const at = momentOf(score, moments, selection)
  const now = moments[at]
  if (!now) {
    return (
      <section className="hand" aria-label="Fretting hand">
        <h3>Fretting hand · measure {selection.m + 1}</h3>
        <p className="hint">This measure has no notes.</p>
      </section>
    )
  }
  const strings = score.tuning.length
  // The same stretch of neck for the whole measure, so the hand is seen to move.
  const used = moments.flatMap((x) => x.held.filter((n) => n.fret > 0).map((n) => n.fret))
  const low = used.length ? Math.min(...used) : 1
  const high = used.length ? Math.max(...used) : 1
  const first = low <= 3 ? 1 : low - 1
  const count = Math.max(5, high - first + 2)
  const cell = (W - LEFT - 20) / count
  const x = (fret: number) => LEFT + (fret - first + 0.5) * cell
  const y = (string: number) => TOP + (string - 1) * GAP
  const bottom = y(strings)
  const right = LEFT + count * cell
  // Every other place the hand goes in this measure, faintly.
  const others = new Map<string, { string: number; fret: number; finger: number }>()
  for (const m of moments) for (const n of m.held) if (n.fret > 0) others.set(`${n.string}:${n.fret}`, n)
  for (const n of now.held) others.delete(`${n.string}:${n.fret}`)
  const places = [...now.held].sort((a, b) => b.string - a.string)
  const words = places.map((n) => `string ${n.string} ${n.fret ? `fret ${n.fret}, ${NAMES[n.finger]}` : 'open'}`).join('; ')
  const go = (i: number) => {
    const m = moments[i]
    if (m) select({ m: selection.m, v: m.at.v, b: m.at.b, string: m.at.string })
  }

  return (
    <section className="hand" aria-label="Fretting hand">
      <h3>
        Fretting hand · measure {selection.m + 1}
        <span>{now.position ? `Position ${ROMAN[now.position] ?? now.position}` : 'Open strings'}</span>
      </h3>
      <svg viewBox={`0 0 ${W} ${bottom + 24}`} role="img" aria-label={`Position ${now.position}: ${words}`}>
        <rect className="board" x={LEFT} y={TOP - 5} width={right - LEFT} height={bottom - TOP + 10} rx={2} />
        {Array.from({ length: count + 1 }, (_, i) => (
          <line key={i} className={first === 1 && i === 0 ? 'nut' : 'fret'} x1={LEFT + i * cell} x2={LEFT + i * cell} y1={TOP - 5} y2={bottom + 5} />
        ))}
        {Array.from({ length: count }, (_, i) => first + i).map((f) => (
          <text key={f} className={DOTS.has(f) ? 'num dot' : 'num'} x={x(f)} y={bottom + 20}>{f}</text>
        ))}
        {score.tuning.map((p, i) => (
          <g key={i}>
            <line className="string" x1={LEFT} x2={right} y1={y(i + 1)} y2={y(i + 1)} strokeWidth={0.7 + i * 0.25} />
            <text className="name" x={9} y={y(i + 1) + 3.5}>{pitchName(p).replace(/-?\d+$/, '')}</text>
          </g>
        ))}
        {[...others.values()].map((n) => (
          <g key={`${n.string}:${n.fret}`} className="later">
            <circle cx={x(n.fret)} cy={y(n.string)} r={7} />
            <text x={x(n.fret)} y={y(n.string) + 3.5}>{n.finger}</text>
          </g>
        ))}
        {now.barre && now.barre.fret >= first && (
          <rect className="barre" x={x(now.barre.fret) - 8} y={y(now.barre.from) - 8} width={16} height={(now.barre.to - now.barre.from) * GAP + 16} rx={8} />
        )}
        {now.held.map((n) =>
          n.fret > 0 ? (
            <g key={n.string} className={n.plucked ? 'finger plucked' : 'finger'}>
              <circle cx={x(n.fret)} cy={y(n.string)} r={8} />
              <text x={x(n.fret)} y={y(n.string) + 4}>{n.finger}</text>
            </g>
          ) : (
            <circle key={n.string} className={n.plucked ? 'open plucked' : 'open'} cx={LEFT - 6} cy={y(n.string)} r={3.5} />
          ),
        )}
        {now.held.map((n) => n.rh && <text key={n.string} className="rh" x={right + 10} y={y(n.string) + 4}>{n.rh}</text>)}
      </svg>
      <div className="steps">
        <button onClick={() => go(at - 1)} disabled={at === 0} aria-label="Previous hand shape">‹</button>
        <span>{at + 1} of {moments.length}</span>
        <button onClick={() => go(at + 1)} disabled={at === moments.length - 1} aria-label="Next hand shape">›</button>
      </div>
      <p className="hint">Filled: plucked now. Outlined: still held. Faint: elsewhere in this measure. Letters on the right: picking hand.</p>
    </section>
  )
}
