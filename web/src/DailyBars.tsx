import { money } from './fmt'

export type Day = { day: string; amount: number }

const W = 640
const H = 180

/** Spend per day as bars. The same figures are in the table and the CSV; the chart is for the shape of the month. */
export function DailyBars({ days, currency }: { days: Day[]; currency: string }) {
  const top = Math.max(...days.map((d) => d.amount), 0)
  if (top <= 0) return null
  const step = (W - 40) / days.length
  const lo = Math.min(...days.map((d) => d.amount))
  return (
    <svg className="days" viewBox={`0 0 ${W} ${H + 30}`} role="img" aria-label={`Daily spend over ${days.length} days, between ${money(lo, currency)} and ${money(top, currency)}`}>
      {[0, 0.5, 1].map((f) => (
        <g key={f}>
          <line x1="36" x2={W} y1={10 + H - f * H} y2={10 + H - f * H} />
          <text x="0" y={14 + H - f * H}>
            {Math.round(top * f)}
          </text>
        </g>
      ))}
      {days.map((d, i) => (
        <g key={d.day}>
          <rect x={40 + i * step} y={10 + H - (Math.max(d.amount, 0) / top) * H} width={Math.max(step - 4, 1)} height={(Math.max(d.amount, 0) / top) * H} rx="2">
            <title>{`${Number(d.day.slice(8, 10))}: ${money(d.amount, currency)}`}</title>
          </rect>
          {i % Math.ceil(days.length / 8) === 0 && (
            <text x={40 + i * step} y={H + 26}>
              {Number(d.day.slice(8, 10))}
            </text>
          )}
        </g>
      ))}
    </svg>
  )
}
