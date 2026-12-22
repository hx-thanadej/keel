import { useEffect, useState } from 'react'
import { api, finops, type Project, type Recommendation, type Savings } from '../../lib/api'
import { date, list, money } from '../../lib/fmt'

const actions: Record<string, string> = { resize: 'Resize', change_family: 'Resize', resize_requests: 'Right-size', stop: 'Stop idle server', delete: 'Delete unused', schedule: 'Stop out of hours', schedule_offhours: 'Stop out of hours' }

/** What acting on the advice would save, never showing an unpriced one as zero. */
function saving(r: Recommendation) {
  if (!Number(r.monthly_savings ?? 0)) return 'Saving not known'
  return `Save about ${money(r.monthly_savings ?? '0', r.currency ?? '')} a month${r.savings_basis === 'list' ? ' at list price' : ''}`
}

/** Savings recommended → accepted → applied → realised, for the Tenant or one Project (#75). */
export function SavingsView({ tenantId }: { tenantId: string }) {
  const [projects, setProjects] = useState<Project[]>([])
  const [project, setProject] = useState('')
  const [data, setData] = useState<Savings | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [advice, setAdvice] = useState<Recommendation[]>([])

  useEffect(() => {
    let stale = false
    finops
      .recommendations(tenantId)
      .then((all) => !stale && setAdvice(all.filter((r) => r.state === 'open' || r.state === 'accepted')))
      .catch(() => !stale && setAdvice([]))
    return () => {
      stale = true
    }
  }, [tenantId])

  useEffect(() => {
    api
      .projects(tenantId)
      .then(setProjects)
      .catch(() => setProjects([]))
  }, [tenantId])

  useEffect(() => {
    let stale = false
    finops
      .savings(tenantId, project || undefined)
      .then((s) => !stale && (setData(s), setError(null)))
      .catch((e: Error) => !stale && setError(e.message))
    return () => {
      stale = true
    }
  }, [tenantId, project])

  if (error) return <p className="notice error" role="alert">{error}</p>
  if (!data) return <p className="muted" role="status">Loading savings…</p>
  const c = data.currency
  const shown = advice.filter((r) => !project || r.project_id === project)
  return (
    <section>
      <div className="toolbar">
        <label>
          Project{' '}
          <select value={project} onChange={(e) => setProject(e.target.value)}>
            <option value="">All projects</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="muted">Totals are in {c}, converted at today’s exchange rate. Each amount is rounded for display, so a total can differ by a cent or two from the sum of the lines below.</p>
      {data.unconverted.length > 0 && (
        <p className="notice">
          Advice in {list(data.unconverted)} has no exchange rate to {c} yet, so it is not in these totals.
        </p>
      )}
      <div className="tiles">
        <div className="tile">
          <div className="label">Open advice</div>
          <div className="value">{money(data.open, c)}</div>
          <div className="sub">per month, not yet decided</div>
        </div>
        <div className="tile">
          <div className="label">Accepted</div>
          <div className="value">{money(data.accepted, c)}</div>
          <div className="sub">per month, awaiting change</div>
        </div>
        <div className="tile">
          <div className="label">Applied</div>
          <div className="value">{money(data.applied, c)}</div>
          <div className="sub">per month, as recommended</div>
        </div>
        <div className="tile">
          <div className="label">Realised</div>
          <div className="value">{money(data.realised, c)}</div>
          <div className={`status ${data.regressions > 0 ? 'serious' : 'good'}`}>
            <span aria-hidden>{data.regressions > 0 ? '!' : '✓'}</span>{' '}
            {data.regressions > 0 ? `${data.regressions} regression${data.regressions > 1 ? 's' : ''}` : 'No regressions'}
          </div>
        </div>
      </div>
      <h2>Waiting for a decision</h2>
      {shown.length === 0 && <p className="muted">No advice waiting. Sizing advice needs 14 days of usage, and 32 for production.</p>}
      {shown.map((r) => (
        <article key={r.id} className="card finding">
          <strong>
            {actions[r.action] ?? 'Improve'} {r.resource_id}
          </strong>
          <span className="meta">
            {saving(r)} · account {r.account_id}
            {typeof r.current?.instance_type === 'string' && typeof r.recommended?.instance_type === 'string' && ` · ${r.current.instance_type} → ${r.recommended.instance_type}`}
            {r.state === 'accepted' && ' · accepted, awaiting change'}
          </span>
        </article>
      ))}
      {shown.length > 0 && <p className="muted">Accept or dismiss each one in Findings.</p>}
      <h2>Applied</h2>
      {data.items.length === 0 && <p className="muted">Nothing applied yet.</p>}
      {data.items.map((i) => (
        <article key={i.id} className="card finding">
          <strong>{i.resource_id}</strong>
          <span className="meta">
            Applied {date(i.applied_at)} · recommended {money(i.recommended, i.currency)}/month ·{' '}
            {i.realised === null ? 'waiting for 7 days of data' : `realised ${money(i.realised, i.currency)}/month (${i.method})`}
            {i.converted_from && ` · converted from ${i.converted_from}`}
            {i.currency !== c && ` · no exchange rate to ${c} yet`}
          </span>
          {i.regression && (
            <span className="status serious">
              <span aria-hidden>!</span> Regression: {i.regression}
            </span>
          )}
        </article>
      ))}
    </section>
  )
}
