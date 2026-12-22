import { useEffect, useState } from 'react'
import { actorName } from '../../lib/activityLabels'
import { date } from '../../lib/fmt'
import { REASON_MIN } from '../../components/Dialog'
import { useDialog } from '../../components/useDialog'
import { Field, FormStatus } from '../../components/Field'
import { useFieldErrors } from '../../hooks/useFieldErrors'
import { count, fingerprintName, humanize, stateLabel } from '../../lib/labels'
import { delivery, security, ApiError, type Attestation, type Exception, type Release, type ServiceEntry, type VexStatement } from '../../lib/api'

const justifications = [
  'component_not_present',
  'vulnerable_code_not_present',
  'vulnerable_code_not_in_execute_path',
  'vulnerable_code_cannot_be_controlled_by_adversary',
  'inline_mitigations_already_exist',
]

const message = (e: unknown) => (e instanceof ApiError && e.status === 403 ? 'You are not allowed to do that here.' : (e as Error).message)

/** Security: Exceptions, VEX and release provenance (#117). Controls coverage lives in ComplianceView. */
export function SecurityView({ tenantId }: { tenantId: string }) {
  const [exceptions, setExceptions] = useState<Exception[]>([])
  const [vex, setVex] = useState<VexStatement[]>([])
  const [services, setServices] = useState<ServiceEntry[]>([])
  const [releases, setReleases] = useState<Release[]>([])
  const [attestations, setAttestations] = useState<Record<string, Attestation[]>>({})
  const [error, setError] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const [dialog, ask] = useDialog()
  const [done, setDone] = useState<string | null>(null)

  useEffect(() => {
    let stale = false
    const ok = <T,>(p: Promise<T>, fallback: T) => p.catch(() => fallback)
    Promise.all([ok(security.exceptions(tenantId), []), ok(security.vex(tenantId), []), ok(delivery.services(tenantId), []), ok(delivery.releases(tenantId, { limit: 8 }).then((page) => page.items), [])])
      .then(async ([ex, vx, ss, rs]) => {
        const recent = rs.slice(0, 8)
        const att = await Promise.all(recent.map((r) => ok(security.attestations(tenantId, r.id), [])))
        if (stale) return
        setExceptions(ex)
        setVex(vx)
        setServices(ss)
        setReleases(recent)
        setAttestations(Object.fromEntries(recent.map((r, i) => [r.id, att[i]])))
      })
      .catch((e: Error) => !stale && setError(e.message))
    return () => {
      stale = true
    }
  }, [tenantId, reload])

  const again = () => setReload((n) => n + 1)
  const fail = (e: unknown) => setError(message(e))
  const svc = (id: string) => services.find((s) => s.id === id)

  const decide = (e: Exception, d: 'approve' | 'reject') =>
    ask({
      title: d === 'approve' ? 'Approve this exception' : 'Reject this exception',
      consequence:
        d === 'approve'
          ? `The findings it covers are accepted as a known risk until ${date(e.expires_at)}, then they count again. Your note is recorded in Activity.`
          : 'The request is closed and the findings stay open. Your reason is recorded in Activity.',
      confirmLabel: d === 'approve' ? 'Approve exception' : 'Reject exception',
      reason: d === 'approve' ? { label: 'Note', example: 'The fix ships next sprint, tracked in JIRA-123', optional: true } : { label: 'Why is it rejected?', example: 'The fix is a one-line upgrade; please do that instead' },
      run: async (note) => {
        try {
          await security.decideException(tenantId, e.id, d, note)
        } catch (err) {
          throw new Error(message(err))
        }
        setError(null)
        setDone(d === 'approve' ? 'Exception approved.' : 'Exception rejected.')
        again()
      },
    })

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

      <h2>Releases: provenance</h2>
      {releases.length === 0 && <p className="muted">No releases yet.</p>}
      {releases.map((r) => {
        const latest = attestations[r.id]?.[0]
        return (
          <article key={r.id} className="card finding">
            <strong>
              {svc(r.service_id)?.name ?? 'Service'} {r.version}
            </strong>
            {!latest && <span className="status warning">! No provenance submitted; promotion is blocked</span>}
            {latest && (
              <span className={`status ${latest.passed ? 'good' : 'critical'}`}>
                {latest.passed ? '✓ VSA passed' : '✕ VSA failed: ' + latest.checks.filter((c) => !c.pass).map((c) => c.name).join(', ')}
              </span>
            )}
            {latest && !latest.passed && (
              <span className="meta">
                {latest.checks
                  .filter((c) => !c.pass)
                  .map((c) => c.detail)
                  .join(' · ')}
              </span>
            )}
          </article>
        )
      })}

      <h2>Exceptions</h2>
      {exceptions.length === 0 && <p className="muted">No exceptions requested.</p>}
      {exceptions.map((e) => (
        <article key={e.id} className="card finding">
          <span className={`status ${e.state === 'approved' ? 'warning' : e.state === 'requested' ? 'serious' : 'good'}`}>{stateLabel(e.state).text}</span>
          <strong title={e.fingerprint || undefined}>{e.fingerprint ? fingerprintName(e.fingerprint) : count(e.finding_ids.length, 'finding')}</strong>
          <span className="meta">
            {e.reason} · requested by {actorName(e.requested_by)} · until {date(e.expires_at)}
          </span>
          {e.state === 'requested' && (
            <div className="toolbar">
              <button className="primary" onClick={() => decide(e, 'approve')}>
                Approve exception
              </button>
              <button className="link" onClick={() => decide(e, 'reject')}>
                Reject
              </button>
            </div>
          )}
        </article>
      ))}
      <ExceptionForm tenantId={tenantId} onDone={again} onError={fail} />

      <h2>Vulnerability statements (VEX)</h2>
      <p className="muted">A VEX statement says whether a known vulnerability really affects one of your services, so scanners and auditors can set aside the ones that do not.</p>
      {vex.length === 0 && <p className="muted">No statements recorded yet.</p>}
      {vex.map((v) => (
        <article key={v.id} className="card finding">
          <strong>
            {v.vulnerability} · {svc(v.service_id)?.slug ?? 'service'}: {stateLabel(v.status).text.toLowerCase()}
          </strong>
          <span className="meta">{v.justification ? humanize(v.justification) : (v.impact_statement ?? v.action_statement)}</span>
        </article>
      ))}
      {services.length > 0 && <VexForm tenantId={tenantId} services={services} onDone={again} onError={fail} />}
      {dialog}
    </section>
  )
}

function ExceptionForm({ tenantId, onDone, onError }: { tenantId: string; onDone: () => void; onError: (e: unknown) => void }) {
  const [fingerprint, setFingerprint] = useState('')
  const [reason, setReason] = useState('')
  const [days, setDays] = useState('30')
  const [sent, setSent] = useState<string | null>(null)
  const errors = useFieldErrors()
  const n = Number(days)
  const r = reason.trim().length
  const problem = {
    fingerprint: fingerprint.trim() === '' ? 'Enter which findings this covers, for example vuln:CVE-2026-1234:.' : null,
    reason: r === 0 ? `Say why the risk is acceptable, in at least ${REASON_MIN} characters.` : r < REASON_MIN ? `That is a little short: ${REASON_MIN - r} more character${REASON_MIN - r === 1 ? '' : 's'}, please.` : null,
    days: !Number.isInteger(n) || n < 1 || n > 90 ? 'Choose a whole number of days from 1 to 90.' : null,
  }
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setSent(null)
    if (!errors.attempt(problem, e)) return
    try {
      await security.requestException(tenantId, { fingerprint: fingerprint.trim(), reason: reason.trim(), expires_at: new Date(Date.now() + n * 86400000).toISOString() })
      setFingerprint('')
      setReason('')
      setSent('Exception requested. It needs approval before it takes effect.')
      onDone()
    } catch (err) {
      onError(err)
    }
  }
  return (
    <form className="card form" noValidate onSubmit={submit}>
      <h3>Request an exception</h3>
      <Field label="Findings covered" help="The fingerprint shared by the findings, for example vuln:CVE-2026-1234: covers every finding for that CVE." error={errors.shows('fingerprint') ? problem.fingerprint : null}>
        {(p) => <input {...p} value={fingerprint} onChange={(e) => setFingerprint(e.target.value)} onBlur={() => errors.leave('fingerprint')} placeholder="vuln:CVE-2026-1234:" required />}
      </Field>
      <Field label="Reason" help="Why the risk is acceptable for now. Approvers read this." error={errors.shows('reason') ? problem.reason : null}>
        {(p) => <input {...p} value={reason} onChange={(e) => setReason(e.target.value)} onBlur={() => errors.leave('reason')} required />}
      </Field>
      <Field label="Days" help="How long the exception lasts, 1 to 90 days. It lapses by itself." error={errors.shows('days') ? problem.days : null}>
        {(p) => <input {...p} type="number" inputMode="numeric" min={1} max={90} value={days} onChange={(e) => setDays(e.target.value)} onBlur={() => errors.leave('days')} />}
      </Field>
      <div className="actions">
        <button className="primary" type="submit">
          Request exception
        </button>
      </div>
      <FormStatus ok={sent} />
    </form>
  )
}

function VexForm({ tenantId, services, onDone, onError }: { tenantId: string; services: ServiceEntry[]; onDone: () => void; onError: (e: unknown) => void }) {
  const [vulnerability, setVulnerability] = useState('')
  const [service, setService] = useState(services[0]?.id ?? '')
  const [status, setStatus] = useState('not_affected')
  const [justification, setJustification] = useState('')
  const [statement, setStatement] = useState('')
  const [sent, setSent] = useState<string | null>(null)
  const errors = useFieldErrors()
  const problem = {
    vulnerability: vulnerability.trim() === '' ? 'Enter the vulnerability ID, for example CVE-2026-1234.' : null,
    justification: status === 'not_affected' && !justification && !statement.trim() ? 'Choose why the service is not affected, or describe the impact below.' : null,
    statement: status === 'affected' && statement.trim() === '' ? 'Say what will be done about it.' : null,
  }
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setSent(null)
    if (!errors.attempt(problem, e)) return
    try {
      await security.recordVex(tenantId, {
        vulnerability: vulnerability.trim(),
        service_id: service,
        status,
        justification: justification || undefined,
        impact_statement: status === 'not_affected' && statement ? statement : undefined,
        action_statement: status === 'affected' ? statement : undefined,
      })
      setVulnerability('')
      setStatement('')
      setSent('Statement recorded.')
      onDone()
    } catch (err) {
      onError(err)
    }
  }
  return (
    <form className="card form" noValidate onSubmit={submit}>
      <h3>Record a statement</h3>
      <Field label="Vulnerability" help="Its public ID, such as CVE-2026-1234." error={errors.shows('vulnerability') ? problem.vulnerability : null}>
        {(p) => <input {...p} value={vulnerability} onChange={(e) => setVulnerability(e.target.value)} onBlur={() => errors.leave('vulnerability')} placeholder="CVE-2026-1234" required />}
      </Field>
      <Field label="Service" help="The service the statement is about.">
        {(p) => (
          <select {...p} value={service} onChange={(e) => setService(e.target.value)}>
            {services.map((s) => (
              <option key={s.id} value={s.id}>
                {s.slug}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field label="Status" help="Not affected means the vulnerability cannot be exploited in this service. Affected means it can.">
        {(p) => (
          <select {...p} value={status} onChange={(e) => setStatus(e.target.value)}>
            {['not_affected', 'affected', 'fixed', 'under_investigation'].map((s) => (
              <option key={s} value={s}>
                {stateLabel(s).text}
              </option>
            ))}
          </select>
        )}
      </Field>
      {status === 'not_affected' && (
        <Field label="Justification" help="The reason it cannot be exploited." error={errors.shows('justification') ? problem.justification : null}>
          {(p) => (
            <select {...p} value={justification} onChange={(e) => setJustification(e.target.value)} onBlur={() => errors.leave('justification')} required={!statement}>
              <option value="">Choose…</option>
              {justifications.map((j) => (
                <option key={j} value={j}>
                  {humanize(j)}
                </option>
              ))}
            </select>
          )}
        </Field>
      )}
      {(status === 'not_affected' || status === 'affected') && (
        <Field label={status === 'affected' ? 'Action' : 'Impact'} optional={status !== 'affected'} help={status === 'affected' ? 'What will be done about it, and by when.' : 'Anything a reader should know about why there is no impact.'} error={errors.shows('statement') ? problem.statement : null}>
          {(p) => <input {...p} value={statement} onChange={(e) => setStatement(e.target.value)} onBlur={() => errors.leave('statement')} required={status === 'affected'} />}
        </Field>
      )}
      <div className="actions">
        <button className="primary" type="submit">
          Record VEX statement
        </button>
      </div>
      <FormStatus ok={sent} />
    </form>
  )
}
