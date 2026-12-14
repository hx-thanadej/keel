import { useEffect, useState } from 'react'
import { actorName } from './activityLabels'
import { count, flowKind, plainText, policyName, stateLabel, subjectName } from './labels'
import { date, relativeTime } from './fmt'
import { Pager, SummaryStrip } from './ListParts'
import { paginate, useQueryState } from './listQuery'
import { groupReleases } from './releaseGroups'
import { api, delivery, ApiError, type Decision, type Environment, type Flow, type Project, type Promotion, type Release, type ServiceEntry, type Template } from './api'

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
// The API lists at most this many releases, newest first.
const API_LIMIT = 200
const defaults = { promotions: '1', runs: '1' }

const message = (e: unknown) => (e instanceof ApiError && e.status === 403 ? 'You are not allowed to do that here.' : (e as Error).message)

/** Delivery: services from templates, releases and promotions, and the durable flows behind them (#95). */
export function DeliveryView({ tenantId }: { tenantId: string }) {
  const [projects, setProjects] = useState<Project[]>([])
  const [envs, setEnvs] = useState<Environment[]>([])
  const [services, setServices] = useState<ServiceEntry[]>([])
  const [templates, setTemplates] = useState<Template[]>([])
  const [releases, setReleases] = useState<Release[]>([])
  const [promotions, setPromotions] = useState<Promotion[]>([])
  const [flows, setFlows] = useState<Flow[]>([])
  const [error, setError] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const { state: q, set } = useQueryState(defaults)

  useEffect(() => {
    let stale = false
    const ok = <T,>(p: Promise<T>, fallback: T) => p.catch(() => fallback)
    Promise.all([
      api.projects(tenantId),
      ok(delivery.services(tenantId), []),
      ok(delivery.templates(tenantId), []),
      ok(delivery.releases(tenantId), []),
      ok(delivery.promotions(tenantId), []),
      ok(delivery.flows(tenantId), []),
    ])
      .then(async ([ps, ss, ts, rs, prs, fs]) => {
        const es = (await Promise.all(ps.map((p) => ok(api.environments(tenantId, p.id), [])))).flat()
        if (stale) return
        setProjects(ps)
        setEnvs(es)
        setServices(ss)
        setTemplates(ts)
        setReleases(rs)
        setPromotions(prs)
        setFlows(fs)
        setError(null)
      })
      .catch((e: Error) => !stale && setError(e.message))
    return () => {
      stale = true
    }
  }, [tenantId, reload])

  const runs = paginate(flows, q.runs, PAGE)
  const history = paginate(promotions, q.promotions, PAGE)
  const again = () => setReload((n) => n + 1)
  const svc = (id: string) => services.find((s) => s.id === id)
  const env = (id: string) => envs.find((e) => e.id === id)
  const release = (id: string) => releases.find((r) => r.id === id)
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

  const pending = promotions.filter((p) => p.state === 'pending_approval')
  const groups = groupReleases(releases, services, promotions)
  const failedRuns = flows.filter((f) => f.state === 'failed').length
  return (
    <section className="delivery">
      {error && <p className="notice error">{error}</p>}
      <SummaryStrip
        label="Delivery summary"
        items={[
          { text: count(services.length, 'service') },
          { text: count(releases.length, 'release') },
          pending.length > 0 ? { text: `${pending.length} awaiting approval`, tone: 'warning' } : { text: 'Nothing awaiting approval' },
          ...(failedRuns > 0 ? [{ text: `${count(failedRuns, 'run')} failed`, tone: 'critical' as const }] : []),
        ]}
      />
      {pending.length > 0 && (
        <>
          <h2>Awaiting approval</h2>
          {pending.map((p) => {
            const r = release(p.release_id)
            return (
              <article key={p.id} className="card finding">
                <strong>
                  {svc(r?.service_id ?? '')?.name ?? 'Release'} {r?.version} → {env(p.environment_id)?.name ?? 'environment'}
                </strong>
                <span className="meta">Requested by {actorName(p.requested_by)} · passed the <Policy id={p.decision.policy} /> check</span>
                <button className="primary" onClick={() => approve(p)}>
                  Approve promotion
                </button>
              </article>
            )
          })}
        </>
      )}

      <h2>Releases</h2>
      {releases.length === 0 && <p className="muted">No releases yet. CI creates them after a signed build.</p>}
      {releases.length >= API_LIMIT && <p className="meta">Keel lists the {API_LIMIT} newest releases at a time, so the oldest of a busy service may not appear.</p>}
      {groups.map((g) => {
        const card = (r: Release) => <ReleaseCard key={r.id} tenantId={tenantId} release={r} service={g.service} envs={envs.filter((e) => e.project_id === g.service?.project_id)} onDone={again} onError={(m) => setError(m)} />
        return (
          <section key={g.id} className="service-group" aria-label={g.service?.name ?? 'Other releases'}>
            <div className="group-head">
              <h3>{g.service?.name ?? 'Other releases'}</h3>
              <span className="meta" title={date(g.latest.created_at)}>
                {count(g.older.length + 1, 'release')} · latest {relativeTime(g.latest.created_at)}
              </span>
              {g.pending > 0 && <span className="status warning">
                  <span aria-hidden>!</span> {g.pending} awaiting approval
                </span>}
            </div>
            {card(g.latest)}
            {g.older.length > 0 && <Older label={count(g.older.length, 'older release')} releases={g.older} render={card} />}
          </section>
        )
      })}

      {promotions.length > 0 && (
        <>
          <h2>Promotions</h2>
          {history.rows.map((p) => {
            const r = release(p.release_id)
            return (
              <article key={p.id} className="card finding">
                <State s={p.state} />
                <strong>
                  {svc(r?.service_id ?? '')?.slug ?? 'release'} {r?.version} → {env(p.environment_id)?.name ?? 'environment'}
                </strong>
                {p.decision.reasons.length > 0 && <span className="meta">Denied: {plainText(p.decision.reasons.join('; '))}</span>}
                {p.error && <span className="meta">{p.error}</span>}
                {p.pr_url && (
                  <a href={p.pr_url} target="_blank" rel="noopener noreferrer">
                    Pull request
                  </a>
                )}
              </article>
            )
          })}
          <Pager page={history} noun="Promotion" onPage={(n) => set({ promotions: String(n) })} />
        </>
      )}

      <h2>Runs</h2>
      {flows.length === 0 && <p className="muted">No vending or service-creation runs.</p>}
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
      {f.error && <span className="meta">Stopped at {f.error}</span>}
      {f.state === 'failed' && (
        <button className="link" onClick={() => onRetry(f)}>
          Retry from the failed step
        </button>
      )}
    </article>
  )
}

/** Folded releases are not rendered until opened, so a service with 200 of them costs one line. Opens ten at a time. */
function Older({ label, releases, render }: { label: string; releases: Release[]; render: (r: Release) => React.ReactNode }) {
  const [open, setOpen] = useState(false)
  const [shown, setShown] = useState(PAGE)
  const left = releases.length - shown
  return (
    <details className="older" open={open}>
      <summary
        onClick={(e) => {
          e.preventDefault()
          setOpen((o) => !o)
        }}
      >
        {label}
      </summary>
      {open && releases.slice(0, shown).map(render)}
      {open && left > 0 && (
        <button type="button" className="secondary" onClick={() => setShown((n) => n + PAGE)}>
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
        Released {date(release.created_at)}
        {release.images.length > 0 && ' · '}
        {release.images.map((i) => (
          <ImageRef key={i.digest} name={i.name} digest={i.digest} />
        ))}
      </span>
      <div className="toolbar">
        <label>
          Promote to{' '}
          <select value={target} onChange={(e) => check(e.target.value)}>
            <option value="">Choose an environment</option>
            {envs.map((e) => (
              <option key={e.id} value={e.id}>
                {e.name}
              </option>
            ))}
          </select>
        </label>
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
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    try {
      await delivery.createService(tenantId, project, { slug, title: slug, template, tier })
      setSlug('')
      onDone()
    } catch (err) {
      onError(message(err))
    }
  }
  return (
    <form className="card" onSubmit={submit}>
      <h2>New service</h2>
      <div className="toolbar">
        <label>
          Project{' '}
          <select value={project} onChange={(e) => setProject(e.target.value)}>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Template{' '}
          <select value={template} onChange={(e) => setTemplate(e.target.value)}>
            {templates.map((t) => (
              <option key={t.name} value={t.name}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Name{' '}
          <input value={slug} onChange={(e) => setSlug(e.target.value)} placeholder="crm-api" pattern="[a-z0-9][a-z0-9-]*" required />
        </label>
        <label>
          Tier{' '}
          <select value={tier} onChange={(e) => setTier(e.target.value)}>
            <option value="nonprod">Non-production</option>
            <option value="prod">Production</option>
            <option value="sandbox">Sandbox</option>
          </select>
        </label>
        <button className="primary" type="submit">
          Create repository and service
        </button>
      </div>
    </form>
  )
}
