import { useEffect, useRef, useState } from 'react'
import { api, finops, ApiError, type CloudAccount, type Finding, type FindingPage, type Recommendation } from '../../lib/api'
import { Moment } from '../../components/Moment'
import { amountsIn, date, exactTime, number } from '../../lib/fmt'
import { useDialog } from '../../components/useDialog'
import { count, findingKind, severity } from '../../lib/labels'
import { describeFilter, kindOptions, passes, severities, sortNames, sorts, statuses, type FindingFilter } from './findingsList'
import { NoMatches, Pager, ResultCount } from '../../components/ListParts'
import { pageInfo, pageNumber, useQueryState } from '../../lib/listQuery'
import { manualSteps, opensPullRequest, ownershipOf, readOnlyReason, recommendationAccounts } from '../../lib/ownership'

const PAGE = 20
const defaults = { severity: '', kind: '', status: 'open', overdue: '', sort: 'severity', page: '1' }
const allowed = { severity: severities, status: statuses, sort: sorts, overdue: ['1'] }
const statusNames = { open: 'Open', resolved: 'Resolved', all: 'Open and resolved' }
const total = number

/**
 * The inbox. Filtering, sorting and paging happen on the server, which also counts what each choice would show,
 * so every number on this page is the real one however many Findings the tenant has.
 */
export function FindingsView({ tenantId, focus }: { tenantId: string; focus?: string }) {
  const { state: q, set, clear } = useQueryState(defaults, allowed)
  const status = q.status as (typeof statuses)[number]
  const page = pageNumber(q.page)
  const want: FindingFilter = { severity: q.severity, kind: q.kind, overdue: q.overdue === '1' }
  const [data, setData] = useState<FindingPage | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const [dialog, ask] = useDialog()
  const [done, setDone] = useState<string | null>(null)
  // The Finding a link points at, fetched on its own: it may be on another page or behind a filter.
  const [fetched, setFetched] = useState<{ id: string; finding: Finding | 'missing' }>()
  const linked = focus !== undefined && fetched?.id === focus ? fetched.finding : null
  const pinned = linked && linked !== 'missing' ? linked : null
  const focused = useRef<HTMLElement>(null)
  const consumed = useRef<string | undefined>(undefined)
  const setRef = useRef(set)
  useEffect(() => {
    setRef.current = set
  })

  useEffect(() => {
    let stale = false
    if (!focus) return
    finops
      .finding(tenantId, focus)
      .then((f) => !stale && setFetched({ id: focus, finding: f }))
      .catch(() => !stale && setFetched({ id: focus, finding: 'missing' }))
    return () => {
      stale = true
    }
  }, [tenantId, focus, reload])

  useEffect(() => {
    let stale = false
    finops
      .findings(tenantId, { status, severity: q.severity, kind: q.kind, overdue: q.overdue === '1', sort: q.sort, limit: PAGE, offset: (page - 1) * PAGE })
      .then((p) => {
        if (stale) return
        setData(p)
        setError(null)
        // A link to a page that has since emptied shows the last page that exists.
        const last = pageInfo(p.total, page, PAGE).page
        if (last !== page) setRef.current({ page: String(last) })
      })
      .catch((e: Error) => !stale && setError(e.message))
    return () => {
      stale = true
    }
  }, [tenantId, status, q.severity, q.kind, q.overdue, q.sort, page, reload])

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

  useEffect(() => {
    if (!focused.current || consumed.current === focus) return
    consumed.current = focus
    focused.current.scrollIntoView?.({ block: 'center' })
    focused.current.focus()
    // The card exists only once the list has rendered, which can be after the linked finding came back, so `data` is a dependency too.
  }, [pinned, focus, data])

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

  const resolve = (f: Finding) =>
    ask({
      title: 'Resolve this finding',
      consequence: `“${amountsIn(f.title)}” will leave the open list and be recorded in Activity, with your reason.`,
      confirmLabel: 'Resolve finding',
      reason: { label: 'How was it resolved?', example: 'Fixed in PR 482, deployed on 3 Nov' },
      run: async (reason) => {
        try {
          await finops.resolve(tenantId, f.id, reason)
        } catch (e) {
          throw e instanceof ApiError && e.status === 403 ? new Error('You are not allowed to resolve findings here.') : e
        }
        setDone('Finding resolved. It is now under Resolved, with your reason.')
        setReload((n) => n + 1)
      },
    })

  if (error) return <p className="notice error" role="alert">{error}</p>
  if (!data) return <p className="muted" role="status">Loading findings…</p>
  const filters = describeFilter(want)
  if (data.total === 0 && filters.length === 0 && !pinned && linked !== 'missing' && status === 'open') return <p className="muted">No open findings.</p>

  const sum = (counts: Record<string, number>) => Object.values(counts).reduce((a, n) => a + n, 0)
  const all = sum(data.counts.severity)
  const kinds = kindOptions(data.counts.kind, q.kind)
  const paged = pageInfo(data.total, page, PAGE)
  const clearFilters = () => clear(['severity', 'kind', 'overdue', 'page'])
  // A linked Finding that the filters would hide is still shown; the reader is told why it is out of place, and can drop the filters.
  const hidden = pinned !== null && !passes(pinned, want, status)
  const showLinked = () => set({ severity: '', kind: '', overdue: '', ...(status !== 'all' && pinned && pinned.status !== status ? { status: 'all' } : {}) })
  const card = (f: Finding) => (
    <FindingCard key={f.id} f={f} rec={recs[f.id]} accounts={accounts} focusRef={f.id === focus ? focused : undefined} onOpenPR={() => openPR(f)} onResolve={() => resolve(f)} />
  )
  const rows = data.items.filter((f) => f.id !== pinned?.id)
  return (
    <section className="findings">
      <p role="status" className={done ? 'notice ok' : undefined}>
        {done}
      </p>
      {linked === 'missing' && (
        <p className="notice error" role="alert">
          The linked Finding could not be loaded. It may have been removed.
        </p>
      )}
      {pinned && (
        <p className="notice" role="status">
          {hidden ? (
            <>
              This finding is hidden by your filters.{' '}
              <button type="button" className="link" onClick={showLinked}>
                Clear filters
              </button>
            </>
          ) : (
            'Showing the finding you linked to first.'
          )}
        </p>
      )}
      {pinned && card(pinned)}

      <div className="chips" role="group" aria-label="Filter by severity">
        <button type="button" className="chip" aria-pressed={q.severity === ''} onClick={() => set({ severity: '' })}>
          All <strong>{total(all)}</strong>
        </button>
        {severities.map((s) => (
          <button key={s} type="button" className={`chip ${severity(s).cls}`} aria-pressed={q.severity === s} onClick={() => set({ severity: q.severity === s ? '' : s })}>
            <span aria-hidden>{severity(s).icon}</span> {severity(s).text} <strong>{total(data.counts.severity[s] ?? 0)}</strong>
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
                {k.name} ({total(k.count)})
              </option>
            ))}
          </select>
        </label>
        <label>
          Status
          <select value={status} onChange={(e) => set({ status: e.target.value })}>
            {statuses.map((s) => (
              <option key={s} value={s}>
                {statusNames[s]} ({total(s === 'all' ? data.counts.status.open + data.counts.status.resolved : data.counts.status[s])})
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
      <ResultCount>{filters.length > 0 ? `${total(data.total)} ${data.total === 1 ? 'finding matches' : 'findings match'}` : count(data.total, 'finding')}</ResultCount>

      {data.total === 0 ? (
        filters.length === 0 ? (
          <p className="muted">No {status === 'all' ? '' : `${status} `}findings.</p>
        ) : (
          <NoMatches lead="No findings match" filters={filters} onClear={clearFilters} />
        )
      ) : (
        rows.map(card)
      )}
      <Pager page={paged} noun="Findings" onPage={(n) => set({ page: String(n) })} />
      {dialog}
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
      <h3>{amountsIn(f.title)}</h3>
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
        <span className="meta">
          First seen <Moment iso={f.first_seen_at} />
        </span>
        {f.due_at && (
          <span className={f.overdue_at ? 'status critical' : 'meta'}>
            {f.overdue_at ? '✕ Overdue since ' : 'Due '}
            <time dateTime={f.due_at} title={exactTime(f.due_at)}>
              {date(f.due_at)}
            </time>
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
