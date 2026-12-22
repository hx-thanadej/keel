import { useEffect, useState } from 'react'
import { accessApi, api, finops, ApiError, type AccessGrant, type AccessRole, type AccessTemplate, type CloudAccount, type Environment, type Finding, type FindingPage, type Team } from '../../lib/api'
import { actorName } from '../../lib/activityLabels'
import { amountsIn, number } from '../../lib/fmt'
import { Moment } from '../../components/Moment'
import { REASON_MIN } from '../../components/Dialog'
import { useDialog } from '../../components/useDialog'
import { Field, FormStatus } from '../../components/Field'
import { useFieldErrors } from '../../hooks/useFieldErrors'
import { roleName, stateLabel } from '../../lib/labels'
import { accountsIn, ownershipOf, readOnlyReason } from '../../lib/ownership'
import { GuardedButton } from '../../components/OwnershipBadge'

const message = (e: unknown) => (e instanceof ApiError && e.status === 403 ? 'You are not allowed to do that here.' : (e as Error).message)

/** Access: eligible roles, time-boxed Access Grants, approvals and standing access (#138). */
export function AccessView({ tenantId }: { tenantId: string }) {
  const [templates, setTemplates] = useState<AccessTemplate[]>([])
  const [roles, setRoles] = useState<AccessRole[]>([])
  const [grants, setGrants] = useState<AccessGrant[]>([])
  const [envs, setEnvs] = useState<Environment[]>([])
  const [teams, setTeams] = useState<Team[]>([])
  const [standing, setStanding] = useState<Finding[]>([])
  const [standingTotal, setStandingTotal] = useState(0)
  const [moreBusy, setMoreBusy] = useState(false)
  const [accounts, setAccounts] = useState<CloudAccount[]>([])
  const [error, setError] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const [dialog, ask] = useDialog()
  const [done, setDone] = useState<string | null>(null)

  useEffect(() => {
    let stale = false
    const ok = <T,>(p: Promise<T>, fallback: T) => p.catch(() => fallback)
    Promise.all([ok(accessApi.templates(tenantId), []), ok(accessApi.roles(tenantId), []), ok(accessApi.grants(tenantId), []), ok(accessApi.teams(tenantId), []), ok(api.projects(tenantId), []), ok(finops.findings(tenantId, { kind: 'standing_access' }), { items: [] as Finding[], total: 0 } as Pick<FindingPage, 'items' | 'total'>), ok(api.cloudAccounts(tenantId), [])])
      .then(async ([ts, rs, gs, tm, ps, fs, cas]) => {
        const es = (await Promise.all(ps.map((p) => ok(api.environments(tenantId, p.id), [])))).flat()
        if (stale) return
        setTemplates(ts)
        setRoles(rs)
        setGrants(gs)
        setTeams(tm)
        setEnvs(es)
        setAccounts(cas)
        setStanding(fs.items)
        setStandingTotal(fs.total)
      })
      .catch((e: Error) => !stale && setError(e.message))
    return () => {
      stale = true
    }
  }, [tenantId, reload])

  const again = () => setReload((n) => n + 1)
  /** Runs a change and reloads; answers whether it went through, so a form can say so. */
  const showMoreStanding = async () => {
    setMoreBusy(true)
    try {
      const page = await finops.findings(tenantId, { kind: 'standing_access', offset: standing.length })
      setStanding((cur) => [...cur, ...page.items.filter((f) => !cur.some((c) => c.id === f.id))])
      setStandingTotal(page.total)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setMoreBusy(false)
    }
  }
  const act = async (fn: () => Promise<unknown>) => {
    try {
      await fn()
      setError(null)
      again()
      return true
    } catch (e) {
      setError(message(e))
      return false
    }
  }
  /** Asks for a reason in the shared dialog, then does the change; a refusal shows in the dialog so the reason is kept. */
  const withReason = (a: Omit<Parameters<typeof ask>[0], 'run'>, fn: (reason: string) => Promise<unknown>, success: string) =>
    ask({
      ...a,
      run: async (reason) => {
        try {
          await fn(reason)
        } catch (e) {
          throw new Error(message(e))
        }
        setError(null)
        setDone(success)
        again()
      },
    })
  const env = (id: string) => envs.find((e) => e.id === id)?.name ?? 'environment'
  const team = (id: string) => teams.find((t) => t.id === id)?.name ?? 'team'
  const role = (id: string) => roles.find((r) => r.id === id)
  const label = (r?: AccessRole) => (r ? `${r.template} in ${env(r.environment_id)}` : 'role')
  const refusal = (r?: AccessRole) => (r ? readOnlyReason(ownershipOf(accountsIn(accounts, [r.environment_id]))) : null)

  const pending = grants.filter((g) => g.state === 'requested')
  const active = grants.filter((g) => g.state === 'active')
  return (
    <section className="delivery">
      <p role="status" className={done ? 'notice ok' : undefined}>
        {done}
      </p>
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}

      {standing.length > 0 && (
        <>
          <h2>Standing production access</h2>
          {standing.map((f) => (
            <article key={f.id} className="card finding">
              <span className="status critical">✕ Critical</span>
              <strong>{amountsIn(f.title)}</strong>
            </article>
          ))}
          {standing.length < standingTotal && (
            <p className="muted" role="status">
              Showing {number(standing.length)} of {number(standingTotal)} standing-access findings.{' '}
              <button type="button" className="link" disabled={moreBusy} onClick={showMoreStanding}>
                {moreBusy ? 'Loading…' : 'Show more'}
              </button>
            </p>
          )}
        </>
      )}

      <h2>Request access</h2>
      <GrantForm roles={roles.filter((r) => r.state === 'active')} label={label} refusal={refusal} templates={templates} onSubmit={(b) => act(() => accessApi.requestGrant(tenantId, b))} />

      {pending.length > 0 && <h2>Waiting for approval</h2>}
      {pending.map((g) => (
        <article key={g.id} className="card finding">
          <strong>
            {actorName(g.requester)}: {label(role(g.role_id))} for {g.hours}h
          </strong>
          <span className="meta">
            {g.reason} · needs {g.decision.approvals.map(roleName).join(' + ')} · approved by {g.approvals.length ? g.approvals.map((a) => `${actorName(a.by)} (${roleName(a.role)})`).join(', ') : 'nobody yet'}
          </span>
          <div className="toolbar">
            <button className="primary" onClick={() => act(() => accessApi.approve(tenantId, g.id))}>
              Approve access
            </button>
            <button
              className="link"
              onClick={() =>
                withReason(
                  {
                    title: 'Reject this access request',
                    consequence: `${actorName(g.requester)} will not get this access (${label(role(g.role_id))}, ${g.hours}h). Your reason is recorded in Activity; they can ask again.`,
                    confirmLabel: 'Reject request',
                    reason: { label: 'Why is it rejected?', example: 'No incident is open for this; please link a ticket' },
                  },
                  (why) => accessApi.reject(tenantId, g.id, why),
                  'Access request rejected.',
                )
              }
            >
              Reject
            </button>
          </div>
        </article>
      ))}

      <h2>Active grants</h2>
      {active.length === 0 && <p className="muted">Nobody holds access right now.</p>}
      {active.map((g) => (
        <article key={g.id} className="card finding">
          <span className="status warning">! active</span>
          <strong>
            {actorName(g.requester)}: {label(role(g.role_id))}
          </strong>
          <span className="meta">
            until {g.expires_at ? <Moment iso={g.expires_at} /> : '—'} · {g.reason}
          </span>
          <button
            className="link"
            onClick={() =>
              withReason(
                {
                  title: 'End this access now',
                  consequence: `${actorName(g.requester)} loses this access immediately (${label(role(g.role_id))}), before it would have expired. Your reason is recorded in Activity.`,
                  confirmLabel: 'End access now',
                  tone: 'danger',
                  reason: { label: 'Why end it early?', example: 'Incident 4711 is closed' },
                },
                (why) => accessApi.revoke(tenantId, g.id, why),
                'Access ended.',
              )
            }
          >
            Revoke now
          </button>
        </article>
      ))}

      <h2>Eligible roles</h2>
      {roles.map((r) => (
        <article key={r.id} className="card finding">
          <span className={`status ${r.state === 'active' ? 'good' : r.state === 'requested' ? 'warning' : 'serious'}`}>{stateLabel(r.state).text}</span>
          <strong>
            {team(r.team_id)} · {label(r)}
          </strong>
          {r.state === 'requested' && (
            <div className="toolbar">
              <button className="primary" onClick={() => act(() => accessApi.decideRole(tenantId, r.id, true))}>
                Approve eligibility
              </button>
              <button className="link" onClick={() => act(() => accessApi.decideRole(tenantId, r.id, false))}>
                Deny
              </button>
            </div>
          )}
        </article>
      ))}
      {teams.length > 0 && envs.length > 0 && templates.length > 0 && (
        <RoleForm teams={teams} envs={envs} templates={templates} onSubmit={(b) => act(() => accessApi.requestRole(tenantId, b))} />
      )}
      <h2>Sign someone out</h2>
      <EndSessionsForm onSubmit={(b) => accessApi.endSessions(tenantId, b)} />
      {dialog}
    </section>
  )
}

/** For someone who left or whose account is compromised: a session otherwise keeps its roles until it expires. */
function EndSessionsForm({ onSubmit }: { onSubmit: (b: { email: string; reason: string }) => Promise<{ ended: number }> }) {
  const [email, setEmail] = useState('')
  const [reason, setReason] = useState('')
  const [sent, setSent] = useState<string | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const errors = useFieldErrors()
  const problem = {
    email: email.includes('@') ? null : 'Enter their email address.',
    reason: reason.trim().length < REASON_MIN ? `Say why, in at least ${REASON_MIN} characters. It is recorded in Activity.` : null,
  }
  return (
    <form
      className="card form"
      noValidate
      onSubmit={async (e) => {
        e.preventDefault()
        setSent(null)
        setFailed(null)
        if (!errors.attempt(problem, e)) return
        try {
          const { ended } = await onSubmit({ email: email.trim(), reason: reason.trim() })
          setSent(ended === 0 ? `${email.trim()} was not signed in.` : `Signed ${email.trim()} out (${number(ended)} session${ended === 1 ? '' : 's'}).`)
          setEmail('')
          setReason('')
        } catch (err) {
          setFailed(message(err))
        }
      }}
    >
      <Field label="Their email" help="Ends every session they have here. To stop them signing in again, remove them in your identity provider." error={errors.shows('email') ? problem.email : null}>
        {(p) => <input {...p} type="email" value={email} onChange={(e) => setEmail(e.target.value)} onBlur={() => errors.leave('email')} required />}
      </Field>
      <Field label="Why sign them out" error={errors.shows('reason') ? problem.reason : null}>
        {(p) => <input {...p} value={reason} onChange={(e) => setReason(e.target.value)} onBlur={() => errors.leave('reason')} required />}
      </Field>
      {failed && (
        <p className="notice error" role="alert">
          {failed}
        </p>
      )}
      <p role="status" className={sent ? 'notice ok' : undefined}>
        {sent}
      </p>
      <button className="primary" type="submit">
        Sign out everywhere
      </button>
    </form>
  )
}

function GrantForm({ roles, label, refusal, templates, onSubmit }: { roles: AccessRole[]; label: (r?: AccessRole) => string; refusal: (r?: AccessRole) => string | null; templates: AccessTemplate[]; onSubmit: (b: { role_id: string; hours: number; reason: string }) => Promise<boolean> }) {
  const [roleId, setRoleId] = useState(roles[0]?.id ?? '')
  const [hours, setHours] = useState('1')
  const [reason, setReason] = useState('')
  const [sent, setSent] = useState<string | null>(null)
  const errors = useFieldErrors()
  const selected = roles.find((r) => r.id === (roleId || roles[0]?.id))
  const max = templates.find((t) => t.name === selected?.template)?.max_hours ?? 8
  if (roles.length === 0) return <p className="muted">No eligible roles yet. A Team Lead requests them below.</p>
  const n = Number(hours)
  const problem = {
    hours: !Number.isInteger(n) || n < 1 || n > max ? `Choose a whole number of hours from 1 to ${max} for this role.` : null,
    reason: reason.trim().length === 0 ? `Say why you need it, in at least ${REASON_MIN} characters. Approvers read this.` : reason.trim().length < REASON_MIN ? `That is a little short: ${REASON_MIN - reason.trim().length} more character${REASON_MIN - reason.trim().length === 1 ? '' : 's'}, please.` : null,
  }
  return (
    <form
      className="card form"
      noValidate
      onSubmit={async (e) => {
        e.preventDefault()
        setSent(null)
        if (!errors.attempt(problem, e)) return
        if (await onSubmit({ role_id: roleId || roles[0].id, hours: n, reason: reason.trim() })) {
          setReason('')
          setSent('Access requested. The approvers it needs are listed under Waiting for approval.')
        }
      }}
    >
      <Field label="Role" help="What you will be able to do, and where. Only roles a team lead made eligible are listed.">
        {(p) => (
          <select {...p} value={roleId || roles[0].id} onChange={(e) => setRoleId(e.target.value)}>
            {roles.map((r) => (
              <option key={r.id} value={r.id}>
                {label(r)}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field label="Hours" help={`How long you need it, 1 to ${max} hours. Access ends by itself after that.`} error={errors.shows('hours') ? problem.hours : null}>
        {(p) => <input {...p} type="number" inputMode="numeric" min={1} max={max} value={hours} onChange={(e) => setHours(e.target.value)} onBlur={() => errors.leave('hours')} />}
      </Field>
      <Field label="Reason" help="An incident or ticket number and what you need to do, for example “INC-4711: restart the stuck worker”." error={errors.shows('reason') ? problem.reason : null}>
        {(p) => <input {...p} value={reason} onChange={(e) => setReason(e.target.value)} onBlur={() => errors.leave('reason')} required />}
      </Field>
      <div className="actions">
        <GuardedButton className="primary" type="submit" reason={refusal(selected)}>
          Request access
        </GuardedButton>
      </div>
      <FormStatus ok={sent} />
    </form>
  )
}

function RoleForm({ teams, envs, templates, onSubmit }: { teams: Team[]; envs: Environment[]; templates: AccessTemplate[]; onSubmit: (b: { environment_id: string; team_id: string; template: string }) => Promise<boolean> }) {
  const [teamId, setTeamId] = useState(teams[0].id)
  const [envId, setEnvId] = useState(envs[0].id)
  const [template, setTemplate] = useState(templates[0].name)
  const [sent, setSent] = useState<string | null>(null)
  const chosen = templates.find((t) => t.name === template)
  return (
    <form
      className="card form"
      onSubmit={async (e) => {
        e.preventDefault()
        setSent(null)
        if (await onSubmit({ environment_id: envId, team_id: teamId, template })) setSent('Eligibility requested. It shows above as soon as it is approved.')
      }}
    >
      <h3>Make a team eligible</h3>
      <Field label="Team" help="The team whose members may then ask for this access.">
        {(p) => (
          <select {...p} value={teamId} onChange={(e) => setTeamId(e.target.value)}>
            {teams.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field label="Environment" help="Where the access applies.">
        {(p) => (
          <select {...p} value={envId} onChange={(e) => setEnvId(e.target.value)}>
            {envs.map((e) => (
              <option key={e.id} value={e.id}>
                {e.name}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field label="Template" help={chosen ? `${chosen.write ? 'Can change things.' : 'Can only read.'} Grants last at most ${chosen.max_hours} hours.` : undefined}>
        {(p) => (
          <select {...p} value={template} onChange={(e) => setTemplate(e.target.value)}>
            {templates.map((t) => (
              <option key={t.name} value={t.name}>
                {t.name}
                {t.write ? ' (write)' : ''}
              </option>
            ))}
          </select>
        )}
      </Field>
      <div className="actions">
        <button className="primary" type="submit">
          Make eligible
        </button>
      </div>
      <FormStatus ok={sent} />
    </form>
  )
}
