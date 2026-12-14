import { useEffect, useRef, useState } from 'react'
import { api, finops, ApiError, type CloudAccount, type Finding, type Recommendation } from './api'
import { date, dateTime } from './fmt'
import { count, findingKind, severity } from './labels'
import { describeFilter, filterFindings, kindOptions, severities, severityCounts, sortFindings, sortNames, sorts, statuses, type FindingFilter } from './findingsList'
import { NoMatches, Pager, ResultCount } from './ListParts'
import { paginate, useQueryState } from './listQuery'
import { manualSteps, opensPullRequest, ownershipOf, readOnlyReason, recommendationAccounts } from './ownership'

const PAGE = 20
// The API lists at most this many findings, most urgent first.
const API_LIMIT = 200
const defaults = { severity: '', kind: '', status: 'open', overdue: '', sort: 'severity', page: '1' }
const allowed = { severity: severities, status: statuses, sort: sorts, overdue: ['1'] }
const statusNames = { open: 'Open', resolved: 'Resolved', all: 'Open and resolved' }

export function FindingsView({ tenantId, focus }: { tenantId: string; focus?: string }) {
  const { state: q, set, clear } = useQueryState(defaults, allowed)
  const status = q.status as (typeof statuses)[number]
  const [items, setItems] = useState<Finding[] | null>(null)
  // A Finding linked from elsewhere that the inbox's first 200 do not include, fetched on its own.
  const [fetched, setFetched] = useState<{ id: string; finding: Finding | 'missing' }>()
  const outside = focus !== undefined && items !== null && !items.some((f) => f.id === focus)
  const linked = outside && fetched?.id === focus ? fetched.finding : null
  const focused = useRef<HTMLElement>(null)
  const consumed = useRef<string | undefined>(undefined)
  const jumped = useRef<string | undefined>(undefined)
  useEffect(() => {
    let stale = false
    if (!outside) return
    finops
      .finding(tenantId, focus)
      .then((f) => !stale && setFetched({ id: focus, finding: f }))
      .catch(() => !stale && setFetched({ id: focus, finding: 'missing' }))
    return () => {
      stale = true
    }
  }, [tenantId, focus, outside])
  const [error, setError] = useState<string | null>(null)
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let stale = false
    finops
      .findings(tenantId, status)
      .then((f) => !stale && (setItems(f), setError(null)))
      .catch((e: Error) => !stale && setError(e.message))
    return () => {
      stale = true
    }
  }, [tenantId, status, reload])

  const [recs, setRecs] = useState<Record<string, Recommendation>>({})
  const [accounts, setAccounts] = useState<CloudAccount[]>([])
  useEffect(() => {
    finops
      .recommendations(tenantId)
      .then((rs) => setRecs(Object.fromEntries(rs.map((r) => [r.finding_id, r]))))
      .catch(() => setRecs({}))
    api
      .cloudAccounts(tenantId)
      .then(setAccounts)
      .catch(() => setAccounts([]))
  }, [tenantId, reload])

  const want: FindingFilter = { severity: q.severity, kind: q.kind, overdue: q.overdue === '1' }
  const sorted = sortFindings(filterFindings(items ?? [], want), q.sort as (typeof sorts)[number])
  const paged = paginate(sorted, q.page, PAGE)

  // A link to a finding opens the page of the list that holds it.
  useEffect(() => {
    if (!focus || jumped.current === focus) return
    const i = sorted.findIndex((f) => f.id === focus)
    if (i < 0) return
    jumped.current = focus
    const page = Math.floor(i / PAGE) + 1
    if (page !== paged.page) set({ page: String(page) })
  })
  const onScreen = paged.rows.some((f) => f.id === focus) || (linked !== null && linked !== 'missing')
  useEffect(() => {
    if (!focused.current || consumed.current === focus) return
    consumed.current = focus
    focused.current.scrollIntoView?.({ block: 'center' })
    focused.current.focus()
  }, [onScreen, focus])

  const openPR = async (f: Finding) => {
    const r = recs[f.id]
    if (!r) return
    try {
      const { pr_url } = await finops.applyRecommendation(tenantId, r.id)
      window.open(pr_url, '_blank', 'noopener')
      setReload((n) => n + 1)
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const resolve = async (f: Finding) => {
    const reason = window.prompt('How was this resolved?')
    if (!reason) return
    try {
      await finops.resolve(tenantId, f.id, reason)
      setReload((n) => n + 1)
    } catch (e) {
      setError(e instanceof ApiError && e.status === 403 ? 'You are not allowed to resolve findings here.' : (e as Error).message)
    }
  }

  if (error) return <p className="notice error">{error}</p>
  if (!items) return <p className="muted">Loading findings…</p>
  const pinned = linked && linked !== 'missing' ? linked : null
  if (items.length === 0 && !pinned && linked !== 'missing' && status === 'open') return <p className="muted">No open findings.</p>

  const tally = severityCounts(items, want)
  const kinds = kindOptions(items)
  const filters = describeFilter(want)
  const clearFilters = () => clear(['severity', 'kind', 'overdue', 'page'])
  const card = (f: Finding) => (
    <FindingCard key={f.id} f={f} rec={recs[f.id]} accounts={accounts} focusRef={f.id === focus ? focused : undefined} onOpenPR={() => openPR(f)} onResolve={() => resolve(f)} />
  )
  return (
    <section className="findings">
      {linked === 'missing' && (
        <p className="notice error" role="alert">
          The linked Finding could not be loaded. It may have been removed.
        </p>
      )}
      {pinned && (
        <p className="notice" role="status">
          The linked Finding is not among the {items.length} Findings listed below, so it is shown first.
        </p>
      )}
      {pinned && card(pinned)}

      <div className="chips" role="group" aria-label="Filter by severity">
        <button type="button" className="chip" aria-pressed={q.severity === ''} onClick={() => set({ severity: '' })}>
          All <strong>{tally.all}</strong>
        </button>
        {severities.map((s) => (
          <button key={s} type="button" className={`chip ${severity(s).cls}`} aria-pressed={q.severity === s} onClick={() => set({ severity: q.severity === s ? '' : s })}>
            <span aria-hidden>{severity(s).icon}</span> {severity(s).text} <strong>{tally.counts[s]}</strong>
          </button>
        ))}
      </div>
      <form className="filters" role="search" aria-label="Filter findings" onSubmit={(e) => e.preventDefault()}>
        <label>
          Kind
          <select value={q.kind} onChange={(e) => set({ kind: e.target.value })}>
            <option value="">All kinds</option>
            {kinds.map((k) => (
              <option key={k.kind} value={k.kind}>
                {k.name} ({k.count})
              </option>
            ))}
          </select>
        </label>
        <label>
          Status
          <select value={status} onChange={(e) => set({ status: e.target.value })}>
            {statuses.map((s) => (
              <option key={s} value={s}>
                {statusNames[s]}
              </option>
            ))}
          </select>
        </label>
        <label>
          Sort by
          <select value={q.sort} onChange={(e) => set({ sort: e.target.value })}>
            {sorts.map((s) => (
              <option key={s} value={s}>
                {sortNames[s]}
              </option>
            ))}
          </select>
        </label>
        <label className="check">
          <input type="checkbox" checked={want.overdue} onChange={(e) => set({ overdue: e.target.checked ? '1' : '' })} /> Overdue only
        </label>
      </form>
      <ResultCount>{sorted.length === items.length ? count(items.length, 'finding') : `${sorted.length} of ${items.length} ${items.length === 1 ? 'finding' : 'findings'} match`}</ResultCount>
      {items.length >= API_LIMIT && <p className="meta">Keel lists the {API_LIMIT} most urgent findings at a time. Resolve some to see the rest.</p>}

      {sorted.length === 0 ? (
        items.length === 0 ? (
          <p className="muted">No {status === 'all' ? '' : `${status} `}findings.</p>
        ) : (
          <NoMatches lead="No findings match" filters={filters} onClear={clearFilters} />
        )
      ) : (
        paged.rows.filter((f) => f.id !== pinned?.id).map(card)
      )}
      <Pager page={paged} noun="Findings" onPage={(n) => set({ page: String(n) })} />
    </section>
  )
}

function FindingCard({ f, rec: r, accounts, focusRef, onOpenPR, onResolve }: { f: Finding; rec?: Recommendation; accounts: CloudAccount[]; focusRef?: React.RefObject<HTMLElement | null>; onOpenPR: () => void; onResolve: () => void }) {
  const s = severity(f.severity)
  const top = (f.detail.top_resources as { resource_id: string; delta: string }[] | undefined) ?? []
  const cur = f.detail.current as Record<string, string> | undefined
  const rec = f.detail.recommended as Record<string, string> | undefined
  const ev = f.detail.evidence as Record<string, unknown> | undefined
  const readOnly = r ? readOnlyReason(ownershipOf(recommendationAccounts(r, accounts))) : null
  const resolved = f.status === 'resolved'
  const hasMore = top.length > 0 || (r && !opensPullRequest(r)) || (r && opensPullRequest(r) && readOnly)
  return (
    <article id={`finding-${f.id}`} className="card finding" tabIndex={-1} ref={focusRef as React.RefObject<HTMLElement>}>
      <span className={`status ${s.cls}`}>
        <span aria-hidden>{s.icon}</span> {s.text} · {findingKind(f.kind)}
      </span>
      <h3>{f.title}</h3>
      {cur && rec && (
        <span className="meta">
          {Object.keys(rec)
            .filter((k) => k in cur)
            .map((k) => `${k}: ${cur[k] ?? '—'} → ${rec[k]}`)
            .join(' · ')}
          {ev?.lookback_days !== undefined && ` · based on ${String(ev.lookback_days)} days`}
          {ev?.replicas !== undefined && `, ${String(ev.replicas)} replica(s)`}
        </span>
      )}
      <div className="meta-row">
        {resolved && f.resolution && <span className="meta">Resolved: {f.resolution}</span>}
        <span className="meta">First seen {dateTime(f.first_seen_at)}</span>
        {f.due_at && (
          <span className={f.overdue_at ? 'status critical' : 'meta'}>
            {f.overdue_at ? '✕ Overdue since ' : 'Due '}
            {date(f.due_at)}
          </span>
        )}
      </div>
      {hasMore && (
        <details className="raw">
          <summary>More about this finding</summary>
          {top.length > 0 && <span className="meta">Top contributors: {top.map((t) => `${t.resource_id} (+${t.delta})`).join(', ')}</span>}
          {r && !opensPullRequest(r) && (
            <span className="meta">
              Manual steps: {manualSteps(r)} {readOnly ?? 'Keel opens pull requests only for Kubernetes request changes and off-hours schedules.'}
            </span>
          )}
          {r && opensPullRequest(r) && readOnly && <span className="meta">The pull request goes to your Git repository; Keel does not change the client-owned account.</span>}
        </details>
      )}
      {!resolved && (
        <div className="toolbar">
          {r && opensPullRequest(r) && r.pr_url && (
            <a href={r.pr_url} target="_blank" rel="noopener noreferrer">
              View pull request
            </a>
          )}
          {r && opensPullRequest(r) && !r.pr_url && (
            <button className="primary" onClick={onOpenPR}>
              Open pull request
            </button>
          )}
          <button className="secondary" onClick={onResolve}>
            Resolve…
          </button>
        </div>
      )}
    </article>
  )
}
