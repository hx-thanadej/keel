import { useEffect, useState } from 'react'
import { finops, type BreakdownRow } from '../lib/api'
import { money } from '../lib/fmt'
import { useHasResources } from '../hooks/useHasResources'

const views = { service: ['Service', 'services'], subproduct: ['Subproduct', 'subproducts'], region: ['Region', 'regions'], resource: ['Resource', 'resources'], account: ['Account', 'accounts'] } as const

/** Where the money went: top services or resources, ranked, single hue. */
export function Breakdown({ tenantId, from, to, project, environment, account }: { tenantId: string; from: string; to: string; project?: string; environment?: string; account?: string }) {
  const [picked, setBy] = useState<keyof typeof views>('service')
  const hasResources = useHasResources(tenantId, { from, to, project, environment, account })
  const by = picked === 'resource' && !hasResources ? 'service' : picked
  const [rows, setRows] = useState<BreakdownRow[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let stale = false
    finops
      .breakdown(tenantId, { from, to, by, project, environment, account })
      .then((r) => !stale && (setRows(r), setError(null)))
      .catch((e: Error) => !stale && setError(e.message))
    return () => {
      stale = true
    }
  }, [tenantId, from, to, by, project, environment, account])

  const max = Math.max(1, ...(rows ?? []).map((r) => Number(r.effective || 0)))
  return (
    <section className="card">
      <div className="toolbar">
        <h2 style={{ marginRight: 'auto' }}>Top {views[by][1]}</h2>
        <div className="segmented" role="group" aria-label="Break down by">
          {(Object.keys(views) as (keyof typeof views)[]).filter((b) => b !== 'resource' || hasResources).map((b) => (
            <button key={b} aria-pressed={by === b} onClick={() => setBy(b)}>
              {views[b][0]}
            </button>
          ))}
        </div>
      </div>
      {error && <p className="notice error" role="alert">{error}</p>}
      {rows && rows.length === 0 && <p className="muted">No spend in this window.</p>}
      {rows?.some((r) => r.missing_fx) && (
        <p className="status serious" role="status">
          <span className="dot" aria-hidden />
          Some spend has no exchange rate yet and is not in this ranking.
        </p>
      )}
      <ol className="rank">
        {rows?.map((r) => (
          <li key={r.key}>
            <span className="name">
              {(by === 'account' || by === 'region') && r.name ? r.name : r.key}
              {by === 'resource' && <span className="muted"> · {r.service}</span>}
              {by === 'account' && r.name && <span className="muted"> · {r.key}</span>}
            </span>
            <span className="amt">{money(r.effective, r.currency)}</span>
            <span className="bar" style={{ width: `${(Number(r.effective || 0) / max) * 100}%` }} aria-hidden />
          </li>
        ))}
      </ol>
    </section>
  )
}
