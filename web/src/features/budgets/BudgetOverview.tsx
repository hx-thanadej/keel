import { useEffect, useState } from 'react'
import { TableRegion } from '../../components/TableRegion'
import { finops, type Budget, type BudgetStatus, type CostSeries, type Environment, type Project } from '../../lib/api'
import { money } from '../../lib/fmt'
import { providerName } from '../../lib/labels'
import { varianceStatus } from './budgetStatus'

export type Scope = { project: string; env: string }

/** Every budget with where it stands this month, then what is being spent with no budget at all. */
export function BudgetOverview({ tenantId, budgets, projects, envs, selected, scope, onSelect, onNew }: {
  tenantId: string
  budgets: Budget[]
  projects: Project[]
  envs: Record<string, Environment[]>
  selected: string | null
  scope: (b: Budget) => string
  onSelect: (id: string) => void
  onNew: (s: Scope) => void
}) {
  const [statuses, setStatuses] = useState<Record<string, BudgetStatus>>({})
  const [spend, setSpend] = useState<CostSeries | null>(null)
  const [today] = useState(() => new Date().toISOString().slice(0, 10))
  const [tomorrow] = useState(() => new Date(Date.now() + 86400000).toISOString().slice(0, 10))

  useEffect(() => {
    let stale = false
    const current = budgets.filter((b) => today.startsWith(String(b.year)))
    // One status that fails leaves its row without figures, not the whole table.
    Promise.all(current.map((b) => finops.status(tenantId, b.id, 'month', today).then((s) => [b.id, s] as const, () => null))).then((all) => !stale && setStatuses(Object.fromEntries(all.filter((x) => x !== null))))
    finops.series(tenantId, { from: `${today.slice(0, 7)}-01`, to: tomorrow, granularity: 'month', by: 'environment' }).then((s) => !stale && setSpend(s), () => !stale && setSpend(null))
    return () => {
      stale = true
    }
  }, [tenantId, budgets, today, tomorrow])

  const spent = new Map((spend?.items ?? []).map((i) => [i.key, i.total]))
  const covered = (project: string, env: string) => budgets.some((b) => b.project_id === project && today.startsWith(String(b.year)) && (!b.environment_id || b.environment_id === env))
  const unbudgeted = projects.flatMap((p) => (envs[p.id] ?? []).filter((e) => Number(spent.get(e.id) ?? 0) > 0 && !covered(p.id, e.id)).map((e) => ({ p, e, total: spent.get(e.id)! })))
  if (budgets.length === 0 && unbudgeted.length === 0) return null

  return (
    <section className="card" aria-label="All budgets">
      <h2>This month</h2>
      <TableRegion label="Budgets and spend this month" className="data-table controls">
        <thead>
          <tr>
            <th scope="col">Project · Environment</th>
            <th scope="col">Spent</th>
            <th scope="col">Month budget</th>
            <th scope="col">Forecast</th>
            <th scope="col">Status</th>
          </tr>
        </thead>
        <tbody>
          {budgets.map((b) => {
            const st = statuses[b.id]
            const vs = st && varianceStatus(st)
            return (
              <tr key={b.id} aria-current={b.id === selected ? 'true' : undefined}>
                <td>
                  <button type="button" className="link" aria-pressed={b.id === selected} onClick={() => onSelect(b.id)}>
                    {[scope(b), b.provider ? providerName(b.provider) : null, today.startsWith(String(b.year)) ? null : b.year].filter(Boolean).join(' · ')}
                  </button>
                </td>
                <td>{st ? money(st.actual, st.currency) : '—'}</td>
                <td>{st ? money(st.budget, st.currency) : '—'}</td>
                <td>{st?.forecast ? money(st.forecast, st.currency) : '—'}</td>
                <td>
                  {vs ? (
                    <span className={`status ${vs.cls}`}>
                      <span aria-hidden>{vs.icon}</span> {vs.text}
                    </span>
                  ) : (
                    '—'
                  )}
                </td>
              </tr>
            )
          })}
          {unbudgeted.map(({ p, e, total }) => (
            <tr key={e.id}>
              <td>
                {p.name} · {e.name}
              </td>
              <td>{money(total, spend?.currency)}</td>
              <td>—</td>
              <td>—</td>
              <td>
                <span className="muted">No budget </span>
                <button type="button" className="link" onClick={() => onNew({ project: p.id, env: e.id })}>
                  Set one for {p.name} · {e.name}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </TableRegion>
    </section>
  )
}
