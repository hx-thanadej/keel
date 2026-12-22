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

/** The same length of time just before the range, in the API's terms. */
export function previousRange(mode: Mode, r: Range): Range {
  const { from, to } = apiRange(mode, r)
  const [fy, fm, fd] = from.split('-').map(Number)
  if (mode === 'daily') {
    const length = (Date.parse(to) - Date.parse(from)) / 86_400_000
    return { from: day(new Date(Date.UTC(fy, fm - 1, fd - length))), to: from }
  }
  const [ty, tm] = to.split('-').map(Number)
  return { from: `${month(fy, fm - 1 - ((ty - fy) * 12 + tm - fm))}-01`, to: from }
}

/** A day ("2026-12-21") or month ("2026-12") moved by a number of its own steps. */
export function addSteps(unit: 'day' | 'month', value: string, by: number): string {
  const [y, m, d] = value.split('-').map(Number)
  return unit === 'day' ? day(new Date(Date.UTC(y, m - 1, d + by))) : month(y, m - 1 + by)
}
