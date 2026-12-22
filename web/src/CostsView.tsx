import { useEffect, useState } from 'react'
import { finops, type BreakdownRow, type CostSeries, type Granularity, type SeriesBy } from './api'
import { money } from './fmt'
import { NoCostsForMonth } from './BillSyncStatus'
import { CostChart, type Bar } from './CostChart'
import { TableRegion } from './TableRegion'
import { providerName } from './labels'
import { costsCsv, rangeFor, apiRange, type Mode } from './costRange'

const modes: [Mode, string][] = [
  ['daily', 'Daily'],
  ['monthly', 'Monthly'],
  ['compare', 'Monthly - Compare'],
]
const categories: [SeriesBy, string][] = [
  ['none', 'None'],
  ['service', 'Product'],
  ['account', 'Account'],
  ['project', 'Project'],
  ['environment', 'Environment'],
  ['resource', 'Resource'],
  ['provider', 'Provider'],
]

/** Cost explorer: daily or monthly spend over a range, split by a category, as a chart and a table with totals. */
export function CostsView({ tenantId }: { tenantId: string }) {
  const [mode, setMode] = useState<Mode>('daily')
  const [range, setRange] = useState(() => rangeFor('daily', new Date()))
  const [by, setBy] = useState<SeriesBy>('none')
  const [account, setAccount] = useState('')
  const [accounts, setAccounts] = useState<BreakdownRow[]>([])
  const [data, setData] = useState<{ series: CostSeries; by: SeriesBy; mode: Mode } | null>(null)
  const [error, setError] = useState<string | null>(null)

  const granularity: Granularity = mode === 'daily' ? 'day' : 'month'
  const { from, to } = apiRange(mode, range)
  const backwards = range.from > range.to

  // The accounts that spent in this range, for the filter. Without them the page still works, unfiltered.
  useEffect(() => {
    if (backwards) return
    let stale = false
    finops
      .breakdown(tenantId, { from, to, by: 'account', limit: 200 })
      .then((r) => !stale && setAccounts(r))
      .catch(() => !stale && setAccounts([]))
    return () => {
      stale = true
    }
  }, [tenantId, from, to, backwards])

  useEffect(() => {
    if (backwards) return
    let stale = false
    finops
      .series(tenantId, { from, to, granularity, by, account })
      .then((series) => !stale && (setData({ series, by, mode }), setError(null)))
      .catch((e: Error) => !stale && setError(e.message))
    return () => {
      stale = true
    }
  }, [tenantId, from, to, granularity, by, account, mode, backwards])

  const pickMode = (next: Mode) => {
    setMode(next)
    setRange(rangeFor(next, new Date()))
  }

  const series = data?.series
  const title = (i: CostSeries['items'][number]) => {
    if (i.other) return 'Other'
    if (data?.by === 'none') return 'Total cost'
    if (data?.by === 'provider') return providerName(i.key)
    if (data?.by === 'account') return i.name ? `${i.name} (${i.key})` : i.key
    return i.name || i.key
  }
  const tone = (i: CostSeries['items'][number], n: number) => (i.other ? 'cother' : `c${n}`)
  const compare = data?.mode === 'compare'
  const bars: Bar[] = !series
    ? []
    : compare
      ? series.items.map((i) => ({ label: title(i), parts: series.periods.map((p, n) => ({ name: p, tone: `c${n % 10}`, amount: Number(i.values[n]) })) }))
      : series.periods.map((p, n) => ({ label: p, parts: series.items.map((i, k) => ({ name: title(i), tone: tone(i, k), amount: Number(i.values[n]) })) }))
  const legend = !series ? [] : compare ? series.periods.map((p, n) => ({ name: p, tone: `c${n % 10}` })) : data?.by === 'none' ? [] : series.items.map((i, k) => ({ name: title(i), tone: tone(i, k) }))
  const spent = series ? series.totals.filter((t) => Number(t) !== 0).length : 0
  const change = (values: string[]) => {
    if (values.length < 2) return '—'
    const [a, b] = [Number(values[values.length - 2]), Number(values[values.length - 1])]
    if (a === 0) return b === 0 ? '—' : 'new'
    const percent = Math.round(((b - a) / a) * 100)
    return `${percent > 0 ? '+' : ''}${percent}%`
  }

  return (
    <section>
      <div className="toolbar" role="group" aria-label="Cost filters">
        <select aria-label="Period" value={mode} onChange={(e) => pickMode(e.target.value as Mode)}>
          {modes.map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
        <input type={granularity === 'day' ? 'date' : 'month'} aria-label="From" value={range.from} max={range.to} onChange={(e) => e.target.value && setRange({ ...range, from: e.target.value })} />
        <span aria-hidden="true">~</span>
        <input type={granularity === 'day' ? 'date' : 'month'} aria-label="To" value={range.to} min={range.from} onChange={(e) => e.target.value && setRange({ ...range, to: e.target.value })} />
        <label>
          Categorize by{' '}
          <select value={by} onChange={(e) => setBy(e.target.value as SeriesBy)}>
            {categories.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Account{' '}
          <select value={account} onChange={(e) => setAccount(e.target.value)}>
            <option value="">All accounts</option>
            {account && !accounts.some((a) => a.key === account) && <option value={account}>{account} (no spend in this range)</option>}
            {accounts.map((a) => (
              <option key={a.key} value={a.key}>
                {a.name ? `${a.name} (${a.key})` : a.key}
              </option>
            ))}
          </select>
        </label>
        {series && series.items.length > 0 && (
          <a className="action-link" download="keel-costs.csv" href={costsCsv(series, series.items.map(title))}>
            Download CSV
          </a>
        )}
      </div>
      {backwards && (
        <p className="notice error" role="alert">
          The first date is after the last one.
        </p>
      )}
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
      {series && series.items.length === 0 && !account && <NoCostsForMonth key={range.to} tenantId={tenantId} month={range.to.slice(0, 7)} />}
      {series && series.items.length === 0 && account && <p className="muted">No spend for this account in this range.</p>}
      {series && series.items.length > 0 && (
        <>
          <div className="tiles" role="group" aria-label="Summary">
            <div className="tile">
              <div className="label">Total cost</div>
              <div className="value">{money(series.total, series.currency)}</div>
              <div className="sub">
                {series.periods[0]} ~ {series.periods[series.periods.length - 1]}
              </div>
            </div>
            <div className="tile">
              <div className="label">Average per {granularity}</div>
              <div className="value">{money(spent ? Number(series.total) / spent : 0, series.currency)}</div>
              <div className="sub">
                over {spent} {granularity}
                {spent === 1 ? '' : 's'} with spend
              </div>
            </div>
            {data?.by !== 'none' && (
              <div className="tile">
                <div className="label">Largest</div>
                <div className="value">{money(series.items[0].total, series.currency)}</div>
                <div className="sub">{title(series.items[0])}</div>
              </div>
            )}
          </div>
          <section className="card" aria-label="Chart">
            <CostChart bars={bars} stacked={!compare} currency={series.currency} label={compare ? 'Spend compared month by month' : `Spend per ${granularity}`} />
            {legend.length > 0 && (
              <ul className="legend-list" aria-label="Legend">
                {legend.map((l) => (
                  <li key={l.name}>
                    <span className={`swatch ${l.tone}`} aria-hidden="true" />
                    {l.name}
                  </li>
                ))}
              </ul>
            )}
            <p className="muted">Cost data is a day behind. Amounts are billed cost in {series.currency}. The chart and table show the ten largest; the rest are added up as Other.</p>
          </section>
          <div className="card explorer-table">
            <TableRegion label="Cost by period">
              <thead>
                <tr>
                  <th scope="col">{categories.find(([id]) => id === data?.by)?.[1] === 'None' ? 'Cost' : categories.find(([id]) => id === data?.by)?.[1]}</th>
                  {!compare && <th scope="col">Total</th>}
                  {series.periods.map((p) => (
                    <th scope="col" key={p}>
                      {p}
                    </th>
                  ))}
                  {compare && <th scope="col">Change</th>}
                </tr>
              </thead>
              <tbody>
                {series.items.map((i, k) => (
                  <tr key={i.other ? 'other' : i.key}>
                    <th scope="row">
                      {!compare && data?.by !== 'none' && <span className={`swatch ${tone(i, k)}`} aria-hidden="true" />}
                      {title(i)}
                    </th>
                    {!compare && <td>{money(i.total)}</td>}
                    {i.values.map((v, n) => (
                      <td key={series.periods[n]}>{money(v)}</td>
                    ))}
                    {compare && <td>{change(i.values)}</td>}
                  </tr>
                ))}
                {series.items.length > 1 && (
                  <tr>
                    <th scope="row">All</th>
                    {!compare && <td>{money(series.total)}</td>}
                    {series.totals.map((v, n) => (
                      <td key={series.periods[n]}>{money(v)}</td>
                    ))}
                    {compare && <td>{change(series.totals)}</td>}
                  </tr>
                )}
              </tbody>
            </TableRegion>
          </div>
        </>
      )}
    </section>
  )
}
