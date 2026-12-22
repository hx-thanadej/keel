import { useId, useState } from 'react'
import { money } from '../../lib/fmt'
import { useWidth } from '../../hooks/useWidth'

export type Bar = { label: string; total: number; parts: { name: string; tone: string; amount: number }[] }

const H = 180
const LEFT = 40

/**
 * Bars for spend. `stacked` piles each bar's parts (spend over time); otherwise the parts stand side by side (months
 * compared). Pointing at a column, or moving with the arrow keys, shows its total and every part, largest first.
 */
export function CostChart({ bars, stacked, currency, label }: { bars: Bar[]; stacked: boolean; currency: string; label: string }) {
  const [active, setActive] = useState<number | null>(null)
  const tipId = useId()
  const [measure, W] = useWidth(640)
  const height = (b: Bar) => (stacked ? b.parts.reduce((a, p) => a + Math.max(p.amount, 0), 0) : Math.max(...b.parts.map((p) => p.amount), 0))
  const top = Math.max(...bars.map(height), 0)
  if (top <= 0) return null
  const slot = (W - LEFT) / bars.length
  const width = Math.max(Math.min(slot * 0.75, 64), 2)
  // A label every so often, leaving each the room a date takes.
  const every = Math.max(1, Math.ceil(bars.length / Math.max(1, Math.floor((W - LEFT) / 90))))
  const y = (v: number) => 10 + H - (v / top) * H
  // The range can change under a column being pointed at.
  const at = active !== null && active < bars.length ? active : null
  const shown = at === null ? null : bars[at]
  // Where the column stands across the chart, so the card opens toward the side with room.
  const middle = at === null ? 0 : ((LEFT + at * slot + slot / 2) / W) * 100
  const rows = shown ? shown.parts.filter((p) => p.amount !== 0).sort((a, b) => b.amount - a.amount) : []

  const keys = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') setActive(null)
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key]
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? bars.length - 1 : step ? Math.min(Math.max((at ?? (step > 0 ? -1 : bars.length)) + step, 0), bars.length - 1) : null
    if (next === null) return
    e.preventDefault()
    setActive(next)
  }

  return (
    <div
      ref={measure}
      className="chart-wrap"
      role="group"
      aria-label={`${label} chart. Use the left and right arrow keys to read each column.`}
      aria-describedby={shown ? tipId : undefined}
      tabIndex={0}
      onKeyDown={keys}
      onBlur={() => setActive(null)}
      onMouseLeave={() => setActive(null)}
    >
      <svg className="plot" viewBox={`0 0 ${W} ${H + 34}`} role="img" aria-label={`${label}, up to ${money(top, currency)}`}>
        {[0, 0.25, 0.5, 0.75, 1].map((f) => (
          <g key={f}>
            <line x1={LEFT - 4} x2={W} y1={y(top * f)} y2={y(top * f)} />
            <text x="0" y={y(top * f) + 4}>
              {Math.round(top * f)}
            </text>
          </g>
        ))}
        {bars.map((b, i) => {
          const x = LEFT + i * slot + (slot - width) / 2
          let under = 0
          return (
            <g key={b.label} onMouseEnter={() => setActive(i)} onClick={() => setActive(i)}>
              {/* The whole column answers the pointer, not only the painted part of a short bar. */}
              <rect className={`column${at === i ? ' on' : ''}`} data-column={b.label} x={LEFT + i * slot} y={10} width={slot} height={H} />
              {b.parts.map((p, j) => {
                const amount = Math.max(p.amount, 0)
                const from = stacked ? under : 0
                under += amount
                const w = stacked ? width : width / b.parts.length
                return <rect key={p.name + j} className={p.tone} x={stacked ? x : x + j * w} y={y(from + amount)} width={Math.max(w - (stacked ? 0 : 1), 1)} height={(amount / top) * H} />
              })}
              {i % every === 0 && (
                <text x={LEFT + i * slot + slot / 2} y={H + 28} textAnchor="middle">
                  {b.label.length > 14 ? `${b.label.slice(0, 13)}…` : b.label}
                </text>
              )}
            </g>
          )
        })}
      </svg>
      {shown && (
        <div id={tipId} className="chart-tip" role="status" style={middle < 50 ? { left: `${middle + 2}%` } : { right: `${102 - middle}%` }}>
          <strong>{shown.label}</strong>
          <dl>
            <dt>Aggregate</dt>
            <dd className="sum">{money(shown.total, currency)}</dd>
            {/* One part called "Total cost" would only repeat the line above. */}
            {!(rows.length === 1 && rows[0].name === 'Total cost') &&
              rows.map((p) => (
                <div key={p.name}>
                  <dt>
                    <span className={`swatch ${p.tone}`} aria-hidden="true" />
                    {p.name}
                  </dt>
                  <dd>{money(p.amount, currency)}</dd>
                </div>
              ))}
          </dl>
        </div>
      )}
    </div>
  )
}
