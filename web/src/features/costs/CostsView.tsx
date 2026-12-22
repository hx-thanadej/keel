import { useEffect, useMemo, useState } from 'react'
import { TableRegion } from '../../components/TableRegion'
import { finops, type BreakdownRow, type CostSeries, type DailyCost, type Granularity, type SeriesBy } from '../../lib/api'
import { money } from '../../lib/fmt'
import { CostChart, type Bar } from './CostChart'
import { RangePicker } from './RangePicker'
import { apiRange, previousRange, rangeFor, type Mode } from './costRange'
import { useHasResources } from '../../hooks/useHasResources'
import { Breakdown } from '../../components/Breakdown'
import { providerName } from '../../lib/labels'
import { NoCostsForMonth } from '../../components/BillSyncStatus'

const modes: [Mode, string][] = [
  ['daily', 'Daily'],
  ['monthly', 'Monthly'],
  ['compare', 'Monthly - Compare'],
]
const categories: [SeriesBy, string][] = [
  ['none', 'None'],
  ['service', 'Product'],
  ['subproduct', 'Subproduct'],
  ['region', 'Region'],
  ['account', 'Account'],
  ['project', 'Project'],
  ['environment', 'Environment'],
  ['resource', 'Resource'],
  ['provider', 'Provider'],
]

/** Read-only cost view: spend over a range, by day or month and category, and by Project × Environment, with CSV export. */
export function CostsView({ tenantId }: { tenantId: string }) {
  const [mode, setMode] = useState<Mode>('daily')
  const [today] = useState(() => new Date())
  const [range, setRange] = useState(() => rangeFor('daily', today))
  const [by, setBy] = useState<SeriesBy>('none')
  const [chart, setChart] = useState<{ series: CostSeries; by: SeriesBy; mode: Mode } | null>(null)
  const [chartError, setChartError] = useState<string | null>(null)
  const [rows, setRows] = useState<DailyCost[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [account, setAccount] = useState('')
  const [accounts, setAccounts] = useState<BreakdownRow[]>([])
  const [before, setBefore] = useState<DailyCost[]>([])
  const granularity: Granularity = mode === 'daily' ? 'day' : 'month'
  const { from, to } = apiRange(mode, range)
  const previousFrom = previousRange(mode, range).from
  const hasResources = useHasResources(tenantId, { from, to, account })
  const pickMode = (next: Mode) => {
    setMode(next)
    setRange(rangeFor(next, today))
  }

  // The accounts that spent in this range, for the filter. Without them the page still works, unfiltered.
  useEffect(() => {
    let stale = false
    finops
      .breakdown(tenantId, { from, to, by: 'account', limit: 200 })
      .then((r) => !stale && setAccounts(r))
      .catch(() => !stale && setAccounts([]))
    return () => {
      stale = true
    }
  }, [tenantId, from, to])

  useEffect(() => {
    let stale = false
    finops
      .daily(tenantId, from, to, account)
      .then((r) => !stale && (setRows(r), setError(null)))
      .catch((e: Error) => !stale && setError(e.message))
    return () => {
      stale = true
    }
  }, [tenantId, from, to, account])

  // The same length of time just before, only for the comparison figure.
  useEffect(() => {
    let stale = false
    finops
      .daily(tenantId, previousFrom, from, account)
      .then((r) => !stale && setBefore(r))
      .catch(() => !stale && setBefore([]))
    return () => {
      stale = true
    }
  }, [tenantId, previousFrom, from, account])

  // The chart: by day or month, split by the chosen category. The server sums it exactly, in the organisation's currency.
  useEffect(() => {
    let stale = false
    finops
      .series(tenantId, { from, to, granularity, by, account })
      .then((series) => !stale && (setChart({ series, by, mode }), setChartError(null)))
      .catch((e: Error) => !stale && setChartError(e.message))
    return () => {
      stale = true
    }
  }, [tenantId, from, to, granularity, by, account, mode])

  // The summary figures add amounts up, so they are shown only when the range is in a single currency.
  const summary = useMemo(() => {
    if (!rows?.length || new Set(rows.map((r) => r.currency)).size !== 1) return null
    const currency = rows[0].currency
    const byDay = new Map<string, number>()
    for (const r of rows) byDay.set(r.day.slice(0, 10), (byDay.get(r.day.slice(0, 10)) ?? 0) + Number(r.billed))
    const days = [...byDay].sort(([a], [b]) => a.localeCompare(b)).map(([day, amount]) => ({ day, amount }))
    const total = days.reduce((a, d) => a + d.amount, 0)
    const previous = before.filter((r) => r.currency === currency).reduce((a, r) => a + Number(r.billed), 0)
    const ranked = accounts.filter((a) => Number(a.effective) > 0)
    const all = ranked.reduce((a, r) => a + Number(r.effective), 0)
    const largest = !account && ranked.length > 1 && all > 0 ? { name: ranked[0].name || ranked[0].key, share: Math.round((Number(ranked[0].effective) / all) * 100) } : null
    return { currency, days, total, previous, largest }
  }, [rows, before, accounts, account])

  const totals = useMemo(() => {
    const m = new Map<string, { scope: string; currency: string; billed: number; effective: number }>()
    for (const r of rows ?? []) {
      const k = `${r.project_slug ?? 'Unallocated'} · ${r.environment_name || '—'} · ${providerName(r.provider)}`
      const cur = m.get(k + r.currency) ?? { scope: k, currency: r.currency, billed: 0, effective: 0 }
      cur.billed += Number(r.billed)
      cur.effective += Number(r.effective ?? r.billed)
      m.set(k + r.currency, cur)
    }
    return [...m.values()].sort((a, b) => b.effective - a.effective)
  }, [rows])

  return (
    <section>
      <div className="toolbar">
        <select aria-label="Period" value={mode} onChange={(e) => pickMode(e.target.value as Mode)}>
          {modes.map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
        {/* Keyed by period, so switching between days and months starts the calendars afresh. */}
        <RangePicker key={mode} unit={granularity} value={range} max={rangeFor(mode, today).to} onChange={setRange} />
        <label>
          Categorize by{' '}
          <select value={by} onChange={(e) => setBy(e.target.value as SeriesBy)}>
            {categories.filter(([id]) => id !== 'resource' || hasResources || by === 'resource').map(([id, name]) => (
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
        <a className="secondary" style={{ padding: '6px 12px', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--text)', textDecoration: 'none' }} href={finops.dailyCsvUrl(tenantId, from, to, account)} download>
          Download CSV
        </a>
      </div>
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
      {rows && rows.length === 0 && !account && <NoCostsForMonth key={range.to} tenantId={tenantId} month={range.to.slice(0, 7)} />}
      {rows && rows.length === 0 && account && <p className="muted">No spend for this account in this range.</p>}
      {summary && (
        <>
          <div className="tiles" role="group" aria-label="Summary">
            <div className="tile">
              <div className="label">Total cost</div>
              <div className="value">{money(chart?.series.currency === summary.currency ? chart.series.total : summary.total, summary.currency)}</div>
              <div className="sub">
                {summary.days.length} {summary.days.length === 1 ? 'day' : 'days'} with spend
              </div>
            </div>
            <div className="tile">
              <div className="label">Period before</div>
              <div className="value">{summary.previous > 0 ? money(summary.previous, summary.currency) : '—'}</div>
              <div className="sub">{summary.previous > 0 ? 'same length of time' : 'no data'}</div>
            </div>
            <div className="tile">
              <div className="label">Average per day</div>
              <div className="value">{money(summary.total / summary.days.length, summary.currency)}</div>
              <div className="sub">over days with spend</div>
            </div>
            {summary.largest && (
              <div className="tile">
                <div className="label">Largest account</div>
                <div className="value">{summary.largest.share}%</div>
                <div className="sub">{summary.largest.name}</div>
              </div>
            )}
          </div>
        </>
      )}
      {/* One place in the tree for the ranking, with or without a chart beside it, so the chosen tab survives loading. */}
      <div className={summary ? 'split' : undefined}>
        {summary && <SpendChart chart={chart} error={chartError} />}
        <Breakdown tenantId={tenantId} from={from} to={to} account={account || undefined} />
      </div>
      {totals.length > 0 && (
        <div className="card">
          <TableRegion label="Spend by project, environment and provider">
            <thead>
              <tr>
                <th scope="col">Project · Environment · Provider</th>
                <th scope="col">Billed</th>
                <th scope="col">Effective</th>
              </tr>
            </thead>
            <tbody>
              {totals.map((t) => (
                <tr key={t.scope + t.currency}>
                  <td>{t.scope}</td>
                  <td>{money(t.billed, t.currency)}</td>
                  <td>{money(t.effective, t.currency)}</td>
                </tr>
              ))}
            </tbody>
          </TableRegion>
          <p className="muted" style={{ fontSize: '0.85em' }}>
            Billed is what the invoice shows; effective spreads prepaid purchases over their term. Amounts are in the provider’s billing currency.
          </p>
        </div>
      )}
    </section>
  )
}

/** The chart and its legend. Each category's total is written beside its colour, so nothing is told by colour alone. */
function SpendChart({ chart, error }: { chart: { series: CostSeries; by: SeriesBy; mode: Mode } | null; error: string | null }) {
  const compare = chart?.mode === 'compare'
  const heading = compare ? 'Months compared' : chart?.mode === 'monthly' ? 'Spend by month' : 'Spend by day'
  const series = chart?.series
  const title = (i: CostSeries['items'][number]) => {
    if (i.other) return 'Other'
    if (chart?.by === 'none') return 'Total cost'
    if (chart?.by === 'provider') return providerName(i.key)
    return i.name || i.key
  }
  const tone = (i: CostSeries['items'][number], n: number) => (i.other ? 'cother' : `c${n}`)
  const bars: Bar[] = !series
    ? []
    : compare
      ? series.items.map((i) => ({ label: title(i), total: Number(i.total), parts: series.periods.map((p, n) => ({ name: p, tone: `c${n % 10}`, amount: Number(i.values[n]) })) }))
      : series.periods.map((p, n) => ({ label: p, total: Number(series.totals[n]), parts: series.items.map((i, k) => ({ name: title(i), tone: tone(i, k), amount: Number(i.values[n]) })) }))
  const legend = !series
    ? []
    : compare
      ? series.periods.map((p, n) => ({ name: p, tone: `c${n % 10}`, total: series.totals[n] }))
      : chart?.by === 'none'
        ? []
        : series.items.map((i, k) => ({ name: title(i), tone: tone(i, k), total: i.total }))
  return (
    <section className="card" aria-label={heading}>
      <h2>{heading}</h2>
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
      {series?.missing_fx && (
        <p className="status serious" role="status">
          <span className="dot" aria-hidden />
          Some spend has no exchange rate yet and is not in these figures.
        </p>
      )}
      {series && <CostChart bars={bars} stacked={!compare} currency={series.currency} label={heading} />}
      {series && legend.length > 0 && (
        <ul className="legend-list" aria-label="Legend">
          {legend.map((l) => (
            <li key={l.name}>
              <span className={`swatch ${l.tone}`} aria-hidden="true" />
              {l.name} <span className="muted">{money(l.total, series.currency)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
