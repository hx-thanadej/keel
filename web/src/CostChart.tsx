import { money } from './fmt'

export type Bar = { label: string; parts: { name: string; tone: string; amount: number }[] }

const W = 640
const H = 180
const LEFT = 40

/**
 * Bars for a cost explorer. `stacked` piles each bar's parts (spend over time); otherwise the parts stand side by
 * side (months compared). The figures are in the legend, the table and the CSV, so the chart is for the shape.
 */
export function CostChart({ bars, stacked, currency, label }: { bars: Bar[]; stacked: boolean; currency: string; label: string }) {
  const height = (b: Bar) => (stacked ? b.parts.reduce((a, p) => a + Math.max(p.amount, 0), 0) : Math.max(...b.parts.map((p) => p.amount), 0))
  const top = Math.max(...bars.map(height), 0)
  if (top <= 0) return null
  const slot = (W - LEFT) / bars.length
  const width = Math.max(Math.min(slot * 0.75, 64), 2)
  const every = Math.max(1, Math.ceil(bars.length / 7))
  const y = (v: number) => 10 + H - (v / top) * H
  return (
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
          <g key={b.label}>
            {b.parts.map((p, j) => {
              const amount = Math.max(p.amount, 0)
              const from = stacked ? under : 0
              under += amount
              const w = stacked ? width : width / b.parts.length
              return (
                <rect key={p.name + j} className={p.tone} x={stacked ? x : x + j * w} y={y(from + amount)} width={Math.max(w - (stacked ? 0 : 1), 1)} height={(amount / top) * H}>
                  <title>{`${b.label} · ${p.name}: ${money(p.amount, currency)}`}</title>
                </rect>
              )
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
  )
}
