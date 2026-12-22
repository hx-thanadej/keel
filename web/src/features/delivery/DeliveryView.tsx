import { useEffect, useState } from 'react'
import { actorName } from '../../lib/activityLabels'
import { count, flowKind, plainText, policyName, stateLabel, subjectName } from '../../lib/labels'
import { date, exactTime, number, relativeTime } from '../../lib/fmt'
import { Field, FormStatus } from '../../components/Field'
import { useFieldErrors } from '../../hooks/useFieldErrors'
import { ListHeading, Pager, RawError, SummaryStrip } from '../../components/ListParts'
import { pageInfo, pageNumber, paginate, useQueryState } from '../../lib/listQuery'
import { groupReleases } from './releaseGroups'
import { api, delivery, ApiError, type Decision, type Environment, type Flow, type Project, type Promotion, type PromotionPage, type Release, type ReleasePage, type ServiceEntry, type Template } from '../../lib/api'

function State({ s }: { s: string }) {
  const l = stateLabel(s)
  return (
    <span className={`status ${l.cls}`}>
      <span aria-hidden>{l.icon}</span> {l.text}
    </span>
  )
}

/** A policy by its name, with its id on hover. */
const Policy = ({ id }: { id: string }) => <span title={id}>{policyName(id)}</span>

/** The image's name, with the long digest behind a button so it can still be copied. */
function ImageRef({ name, digest }: { name: string; digest: string }) {
  const [copied, setCopied] = useState(false)
  const copy = () => {
    void navigator.clipboard.writeText(digest).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    })
  }
  return (
    <span className="image">
      <span title={digest}>{name}</span>{' '}
      <button type="button" className="link" onClick={copy}>
        {copied ? 'Copied' : 'Copy digest'}
      </button>
    </span>
  )
}

const PAGE = 10
// The API lists at most this many runs, newest first. Releases and promotions are paged by the server and counted in full.
const RUNS_LIMIT = 200
const defaults = { promotions: '1', runs: '1', approvals: '1' }
const noReleases: ReleasePage = { items: [], total: 0, by_service: {}, limit: 0, offset: 0 }
const noPromotions: PromotionPage = { items: [], total: 0, counts: {}, limit: 0, offset: 0 }

const message = (e: unknown) => (e instanceof ApiError && e.status === 403 ? 'You are not allowed to do that here.' : (e as Error).message)

/** Delivery: services from templates, releases and promotions, and the durable flows behind them (#95). */
export function DeliveryView({ tenantId }: { tenantId: string }) {
  const [projects, setProjects] = useState<Project[]>([])
  const [envs, setEnvs] = useState<Environment[]>([])
  const [services, setServices] = useState<ServiceEntry[]>([])
  const [templates, setTemplates] = useState<Template[]>([])
  // The newest release of every service, with the true count of each service's releases and of all of them.
  const [releases, setReleases] = useState<ReleasePage>(noReleases)
  // Every promotion waiting for an approver; its own total says if there are more than were sent.
  const [waiting, setWaiting] = useState<PromotionPage>(noPromotions)
  // The page of promotion history being read; its counts are the true count in every state.
  const [history, setHistory] = useState<PromotionPage>(noPromotions)
  const [flows, setFlows] = useState<Flow[]>([])
  const [error, setError] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const { state: q, set } = useQueryState(defaults)
  const historyPage = pageNumber(q.promotions)

  // The promotion history is a page of the server's list, so it is read again when the page turns.
  useEffect(() => {
    let stale = false
    delivery
      .promotions(tenantId, { limit: PAGE, offset: (historyPage - 1) * PAGE })
      .then((p) => !stale && setHistory(p))
      .catch(() => undefined)
    return () => {
      stale = true
    }
  }, [tenantId, historyPage, reload])

  useEffect(() => {
    let stale = false
    const ok = <T,>(p: Promise<T>, fallback: T) => p.catch(() => fallback)
    Promise.all([
      api.projects(tenantId),
      ok(delivery.services(tenantId), []),
      ok(delivery.templates(tenantId), []),
      ok(delivery.releases(tenantId, { latest: 'service' }), noReleases),
      ok(delivery.promotions(tenantId, { state: 'pending_approval' }), noPromotions),
      ok(delivery.flows(tenantId), []),
    ])
      .then(async ([ps, ss, ts, rs, ws, fs]) => {
        const es = (await Promise.all(ps.map((p) => ok(api.environments(tenantId, p.id), [])))).flat()
        if (stale) return
        setProjects(ps)
        setEnvs(es)
        setServices(ss)
        setTemplates(ts)
        setReleases(rs)
        setWaiting(ws)
        setFlows(fs)
        setError(null)
      })
      .catch((e: Error) => !stale && setError(e.message))
    return () => {
      stale = true
    }
  }, [tenantId, reload])

  const runs = paginate(flows, q.runs, PAGE)
  const approvals = paginate(waiting.items, q.approvals, PAGE)
  const past = pageInfo(history.total, historyPage, PAGE)
  const again = () => setReload((n) => n + 1)
  const svc = (id: string) => services.find((s) => s.id === id)
  const env = (id: string) => envs.find((e) => e.id === id)
  const names = new Map<string, string>(envs.map((e) => [e.id, e.name]))

  const approve = async (p: Promotion) => {
    try {
      await delivery.approve(tenantId, p.id)
      again()
    } catch (e) {
      setError(message(e))
    }
  }
  const retry = async (f: Flow) => {
    try {
      await delivery.retryFlow(tenantId, f.id)
      again()
    } catch (e) {
      setError(message(e))
    }
  }

  const groups = groupReleases(releases.items, releases.by_service, services, waiting.items)
  const failedRuns = flows.filter((f) => f.state === 'failed').length
  return (
    <section className="delivery">
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
      <SummaryStrip
        label="Delivery summary"
        items={[
          { text: count(services.length, 'service') },
          { text: count(releases.total, 'release') },
          waiting.total > 0 ? { text: `${number(waiting.total)} awaiting approval`, tone: 'warning' } : { text: 'Nothing awaiting approval' },
          ...(failedRuns > 0 ? [{ text: `${count(failedRuns, 'run')} failed`, tone: 'critical' as const }] : []),
        ]}
      />
      {waiting.total > 0 && (
        <>
          <ListHeading>Awaiting approval</ListHeading>
          {approvals.rows.map((p) => (
            <article key={p.id} className="card finding">
              <strong>
                {svc(p.service_id)?.name ?? 'Release'} {p.version} → {env(p.environment_id)?.name ?? 'environment'}
              </strong>
              <span className="meta">Requested by {actorName(p.requested_by)} · passed the <Policy id={p.decision.policy} /> check</span>
              <button className="primary" onClick={() => approve(p)}>
                Approve promotion
              </button>
            </article>
          ))}
          <Pager page={approvals} noun="Approval" onPage={(n) => set({ approvals: String(n) })} />
          {waiting.total > waiting.items.length && <p className="meta">Showing {number(waiting.items.length)} of {number(waiting.total)} waiting. Approve some to see the rest.</p>}
        </>
      )}

      <ListHeading>Releases</ListHeading>
      {releases.total === 0 && <p className="muted">No releases yet. CI creates them after a signed build.</p>}
      {releases.items.length < Object.keys(releases.by_service).length && (
        <p className="meta">Showing {number(releases.items.length)} of {number(Object.keys(releases.by_service).length)} services that have releases.</p>
      )}
      {groups.map((g) => {
        const card = (r: Release) => <ReleaseCard key={r.id} tenantId={tenantId} release={r} service={g.service} envs={envs.filter((e) => e.project_id === g.service?.project_id)} onDone={again} onError={(m) => setError(m)} />
        return (
          <section key={g.id} className="service-group" aria-label={g.service?.name ?? 'Other releases'}>
            <div className="group-head">
              <h3>{g.service?.name ?? 'Other releases'}</h3>
              <span className="meta" title={exactTime(g.latest.created_at)}>
                {count(g.olderCount + 1, 'release')} · latest {relativeTime(g.latest.created_at)}
              </span>
              {g.pending > 0 && <span className="status warning">
                  <span aria-hidden>!</span> {g.pending} awaiting approval
                </span>}
            </div>
            {card(g.latest)}
            {g.olderCount > 0 && <Older tenantId={tenantId} service={g.id} count={g.olderCount} label={count(g.olderCount, 'older release')} render={card} onError={(m) => setError(m)} />}
          </section>
        )
      })}

      {history.total > 0 && (
        <>
          <ListHeading>Promotions</ListHeading>
          {history.items.map((p) => (
            <article key={p.id} className="card finding">
              <State s={p.state} />
              <strong>
                {svc(p.service_id)?.slug ?? 'release'} {p.version} → {env(p.environment_id)?.name ?? 'environment'}
              </strong>
              {p.decision.reasons.length > 0 && <span className="meta">Denied: {plainText(p.decision.reasons.join('; '))}</span>}
              {p.error && <RawError lead="This promotion hit an error." raw={p.error} />}
              {p.pr_url && (
                <a className="action-link" href={p.pr_url} target="_blank" rel="noopener noreferrer">
                  Pull request
                </a>
              )}
            </article>
          ))}
          <Pager page={past} noun="Promotion" onPage={(n) => set({ promotions: String(n) })} />
        </>
      )}

      <ListHeading>Runs</ListHeading>
      {flows.length === 0 && <p className="muted">No vending or service-creation runs.</p>}
      {flows.length >= RUNS_LIMIT && <p className="meta">Keel lists the {RUNS_LIMIT} newest runs at a time.</p>}
      {runs.rows.map((f) => (
        <RunCard key={f.id} tenantId={tenantId} flow={f} version={reload} names={names} onRetry={retry} />
      ))}
      <Pager page={runs} noun="Run" onPage={(n) => set({ runs: String(n) })} />

      {templates.length > 0 && projects.length > 0 && <NewService tenantId={tenantId} projects={projects} templates={templates} onDone={again} onError={(m) => setError(m)} />}
    </section>
  )
}

/** A run's steps cost a request each, so a card fetches its own, and only the cards on the page being read exist. */
function RunCard({ tenantId, flow, version, names, onRetry }: { tenantId: string; flow: Flow; version: number; names: Map<string, string>; onRetry: (f: Flow) => void }) {
  const [full, setFull] = useState(flow)
  useEffect(() => {
    let stale = false
    delivery
      .flow(tenantId, flow.id)
      .then((f) => !stale && setFull(f))
      .catch(() => undefined)
    return () => {
      stale = true
    }
  }, [tenantId, flow.id, version])
  const f = full.id === flow.id ? full : flow
  return (
    <article className="card finding">
      <State s={f.state} />
      <strong>
        {flowKind(f.kind)} · {subjectName(f.subject, names)}
      </strong>
      {f.steps && (
        <span className="meta">
          {f.steps.map((s) => `${s.name} ${s.state === 'succeeded' ? '✓' : s.state === 'failed' ? '✕' : s.state === 'running' ? '…' : '·'}`).join('  ')}
        </span>
      )}
      {f.error && <RawError lead="This run stopped because a step failed." raw={f.error} />}
      {f.state === 'failed' && (
        <button className="link" onClick={() => onRetry(f)}>
          Retry from the failed step
        </button>
      )}
    </article>
  )
}

/** A service's older releases are not on the page, or even fetched, until opened. They then come ten at a time from the server, newest first. */
function Older({ tenantId, service, count: total, label, render, onError }: { tenantId: string; service: string; count: number; label: string; render: (r: Release) => React.ReactNode; onError: (m: string) => void }) {
  const [open, setOpen] = useState(false)
  const [rows, setRows] = useState<Release[]>([])
  const left = total - rows.length
  // Offset 0 is the service's latest release, which is already on the page.
  const more = async () => {
    try {
      const page = await delivery.releases(tenantId, { service, limit: PAGE, offset: 1 + rows.length })
      setRows((prev) => [...prev, ...page.items.filter((r) => !prev.some((p) => p.id === r.id))])
    } catch (e) {
      onError(message(e))
    }
  }
  return (
    <details className="older" open={open}>
      <summary
        onClick={(e) => {
          e.preventDefault()
          if (!open && rows.length === 0) void more()
          setOpen((o) => !o)
        }}
      >
        {label}
      </summary>
      {open && rows.map(render)}
      {open && left > 0 && (
        <button type="button" className="secondary" onClick={more}>
          Show {Math.min(PAGE, left)} more
        </button>
      )}
    </details>
  )
}

function ReleaseCard({ tenantId, release, service, envs, onDone, onError }: {
  tenantId: string
  release: Release
  service?: ServiceEntry
  envs: Environment[]
  onDone: () => void
  onError: (m: string) => void
}) {
  const [target, setTarget] = useState('')
  const [decision, setDecision] = useState<Decision | null>(null)

  const check = async (env: string) => {
    setTarget(env)
    setDecision(null)
    if (!env) return
    try {
      setDecision(await delivery.preview(tenantId, release.id, env))
    } catch (e) {
      onError(message(e))
    }
  }
  const promote = async () => {
    try {
      await delivery.promote(tenantId, release.id, target)
      setDecision(null)
      setTarget('')
      onDone()
    } catch (e) {
      onError(message(e))
    }
  }
  return (
    <article className="card finding release">
      <strong>
        {service?.name ?? 'Service'} {release.version}
      </strong>
      <span className="meta">
        Released <time dateTime={release.created_at} title={exactTime(release.created_at)}>{date(release.created_at)}</time>
        {release.images.length > 0 && ' · '}
        {release.images.map((i) => (
          <ImageRef key={i.digest} name={i.name} digest={i.digest} />
        ))}
      </span>
      <div className="toolbar">
        <Field label="Promote to" help="Pick where this version should go next; Keel checks the rules before you confirm.">
          {(p) => (
            <select {...p} value={target} onChange={(e) => check(e.target.value)}>
              <option value="">Choose an environment</option>
              {envs.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name}
                </option>
              ))}
            </select>
          )}
        </Field>
        {decision && (
          <button className="primary" disabled={!decision.allow} onClick={promote}>
            {decision.needs_approval ? 'Request promotion' : 'Promote'}
          </button>
        )}
      </div>
      {decision && !decision.allow && <span className="status critical">✕ Blocked: {plainText(decision.reasons.join('; '))} (<Policy id={decision.policy} />)</span>}
      {decision?.allow && decision.needs_approval && <span className="status warning">! Allowed; a Tenant Approver must approve before the pull request opens</span>}
      {decision?.allow && !decision.needs_approval && <span className="status good">✓ Allowed (<Policy id={decision.policy} />); promoting opens a pull request</span>}
    </article>
  )
}

function NewService({ tenantId, projects, templates, onDone, onError }: { tenantId: string; projects: Project[]; templates: Template[]; onDone: () => void; onError: (m: string) => void }) {
  const [project, setProject] = useState(projects[0]?.id ?? '')
  const [template, setTemplate] = useState(templates[0]?.name ?? '')
  const [slug, setSlug] = useState('')
  const [tier, setTier] = useState('nonprod')
  const [sent, setSent] = useState<string | null>(null)
  const errors = useFieldErrors()
  const name = slug.trim()
  const problem = {
    slug: name === '' ? 'Give the service a name, for example crm-api.' : !/^[a-z0-9][a-z0-9-]*$/.test(name) ? 'Use lowercase letters, numbers and hyphens only, starting with a letter or number, like crm-api.' : null,
  }
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setSent(null)
    if (!errors.attempt(problem, e)) return
    try {
      await delivery.createService(tenantId, project, { slug: name, title: name, template, tier })
      setSlug('')
      setSent(`Creating ${name}. Its setup shows under Runs.`)
      onDone()
    } catch (err) {
      onError(message(err))
    }
  }
  return (
    <form className="card form" noValidate onSubmit={submit}>
      <h2>New service</h2>
      <Field label="Project" help="The project the service belongs to.">
        {(p) => (
          <select {...p} value={project} onChange={(e) => setProject(e.target.value)}>
            {projects.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field label="Template" help="The starter code and pipeline the new repository is created from.">
        {(p) => (
          <select {...p} value={template} onChange={(e) => setTemplate(e.target.value)}>
            {templates.map((t) => (
              <option key={t.name} value={t.name}>
                {t.name}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field label="Name" help="Lowercase letters, numbers and hyphens. It becomes the repository name." error={errors.shows('slug') ? problem.slug : null}>
        {(p) => <input {...p} value={slug} onChange={(e) => setSlug(e.target.value)} onBlur={() => errors.leave('slug')} placeholder="crm-api" pattern="[a-z0-9][a-z0-9-]*" required />}
      </Field>
      <Field label="Tier" help="Non-production for dev and test, Production for live traffic, Sandbox for experiments.">
        {(p) => (
          <select {...p} value={tier} onChange={(e) => setTier(e.target.value)}>
            <option value="nonprod">Non-production</option>
            <option value="prod">Production</option>
            <option value="sandbox">Sandbox</option>
          </select>
        )}
      </Field>
      <div className="actions">
        <button className="primary" type="submit">
          Create repository and service
        </button>
      </div>
      <FormStatus ok={sent} />
    </form>
  )
}
