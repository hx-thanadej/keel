import type { CostSeries } from './api'

export type Mode = 'daily' | 'monthly' | 'compare'
export type Range = { from: string; to: string }

const day = (d: Date) => d.toISOString().slice(0, 10)
const month = (y: number, m: number) => new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7)

/** The range a view opens on. Cost data is a day behind, so days end yesterday: 30 days, 6 months, or 2 to compare. */
export function rangeFor(mode: Mode, now: Date): Range {
  const y = now.getUTCFullYear()
  const m = now.getUTCMonth()
  const d = now.getUTCDate()
  if (mode === 'daily') return { from: day(new Date(Date.UTC(y, m, d - 30))), to: day(new Date(Date.UTC(y, m, d - 1))) }
  return { from: month(y, m - (mode === 'monthly' ? 5 : 1)), to: month(y, m) }
}

/** The inputs name the last day or month included; the API takes the first one left out. */
export function apiRange(mode: Mode, r: Range): Range {
  const [y, m, d] = r.to.split('-').map(Number)
  if (mode === 'daily') return { from: r.from, to: day(new Date(Date.UTC(y, m - 1, d + 1))) }
  return { from: `${r.from}-01`, to: `${month(y, m)}-01` }
}

/** The table as shown, as a CSV the browser saves. A name is quoted, and one that would start a formula is defused. */
export function costsCsv(s: CostSeries, names: string[]): string {
  const cell = (v: string) => `"${(/^[=+\-@]/.test(v) ? `'${v}` : v).replaceAll('"', '""')}"`
  const rows = [['category', 'total', ...s.periods].map(cell), ...s.items.map((i, n) => [cell(names[n]), i.total, ...i.values])]
  return `data:text/csv;charset=utf-8,${encodeURIComponent(rows.map((r) => r.join(',')).join('\n') + '\n')}`
}
