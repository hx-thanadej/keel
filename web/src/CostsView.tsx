import { useEffect, useMemo, useState } from 'react'
import { TableRegion } from './TableRegion'
import { finops, type BreakdownRow, type DailyCost } from './api'
import { money } from './fmt'
import { Breakdown } from './Breakdown'
import { providerName } from './labels'
import { NoCostsForMonth } from './BillSyncStatus'

const thisMonth = () => new Date().toISOString().slice(0, 7)

/** Read-only cost view: daily spend by Project × Environment, with CSV export. */
export function CostsView({ tenantId }: { tenantId: string }) {
  const [month, setMonth] = useState(thisMonth)
  const [rows, setRows] = useState<DailyCost[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [account, setAccount] = useState('')
  const [accounts, setAccounts] = useState<BreakdownRow[]>([])
  const from = `${month}-01`
  const to = useMemo(() => {
    const [y, m] = month.split('-').map(Number)
    return new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10)
  }, [month])

  // The accounts that spent in this month, for the filter. Without them the page still works, unfiltered.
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
        <input type="month" aria-label="Month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />
        <label>
          Account{' '}
          <select value={account} onChange={(e) => setAccount(e.target.value)}>
            <option value="">All accounts</option>
            {account && !accounts.some((a) => a.key === account) && <option value={account}>{account} (no spend this month)</option>}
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
      {rows && rows.length === 0 && !account && <NoCostsForMonth key={month} tenantId={tenantId} month={month} />}
      {rows && rows.length === 0 && account && <p className="muted">No spend for this account in this month.</p>}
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
      <Breakdown tenantId={tenantId} from={from} to={to} account={account || undefined} />
    </section>
  )
}
