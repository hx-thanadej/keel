import { useEffect, useId, useState } from 'react'
import { api, ApiError, type CloudAccount, type Environment, type Project, type ReadOnlyRole, type RoleHealth, type Tenant } from '../../lib/api'
import { Moment } from '../../components/Moment'
import { useDialog } from '../../components/useDialog'
import { Field } from '../../components/Field'
import { useFieldErrors } from '../../hooks/useFieldErrors'
import { providerName, severity } from '../../lib/labels'
import { accountsIn, grantsBlocking, ownershipOf, readOnlyReason } from '../../lib/ownership'
import { GuardedButton, OwnershipBadge } from '../../components/OwnershipBadge'
import { DiscoveredAccounts } from './DiscoveredAccounts'

type Row = { project: Project; envs: Environment[] }
/** What the signed-in principal may change in this Tenant; a Tenant Member (viewer) gets none of it. */
export type CatalogRights = { vend: boolean; wasteCleanup: boolean; ownership: boolean }

const when = (iso: string | null) => (iso ? <Moment iso={iso} /> : null)

/** discovery lists the organisations discovered accounts may be registered into; set only where discovery runs. */
export function TenantView({ tenant, rights, discovery }: { tenant: Tenant; rights: CatalogRights; discovery?: Tenant[] }) {
  const [rows, setRows] = useState<Row[] | null>(null)
  const [accounts, setAccounts] = useState<CloudAccount[]>([])
  const [health, setHealth] = useState<RoleHealth[]>([])
  const [error, setError] = useState<string | null>(null)
  const [reload, setReload] = useState(0)

  // Shell keys this component by Tenant, so state starts fresh per Tenant.
  useEffect(() => {
    ;(async () => {
      try {
        const projects = await api.projects(tenant.id)
        const withEnvs = await Promise.all(projects.map(async (p) => ({ project: p, envs: await api.environments(tenant.id, p.id) })))
        setRows(withEnvs)
        setAccounts(await api.cloudAccounts(tenant.id).catch(() => []))
        setHealth(await api.roleHealth(tenant.id).catch(() => []))
      } catch (e) {
        setError((e as Error).message)
      }
    })()
  }, [tenant.id, reload])

  const act = async (fn: () => Promise<unknown>) => {
    try {
      await fn()
      setError(null)
      setReload((n) => n + 1)
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const discovered = discovery && <DiscoveredAccounts home={tenant} targets={discovery} onRegistered={() => setReload((n) => n + 1)} />
  if (!rows || rows.length === 0)
    return (
      <section>
        {discovered}
        {!rows ? error ? <p className="notice error" role="alert">{error}</p> : <p className="muted" role="status">Loading projects…</p> : <p className="muted">No projects yet.</p>}
      </section>
    )

  const unassigned = accounts.filter((a) => a.environment_id === null)
  const groups: [string, CloudAccount[]][] = [
    ['Unassigned client-owned accounts', unassigned.filter((a) => a.ownership === 'client')],
    ['Platform accounts', unassigned.filter((a) => a.ownership !== 'client')],
  ]
  const account = (a: CloudAccount) => (
    <AccountItem key={a.id} tenantId={tenant.id} account={a} health={health.find((h) => h.cloud_account_id === a.id)} canSwitch={rights.ownership} onChanged={() => setReload((n) => n + 1)} />
  )
  return (
    <section>
      {discovered}
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
      {rows.map(({ project, envs }) => (
        <article key={project.id} className="card">
          <h2>
            {project.name} <OwnershipBadge ownership={ownershipOf(accountsIn(accounts, envs.map((e) => e.id)))} />
          </h2>
          <p className="muted mono">{project.slug}</p>
          {envs.length === 0 ? (
            <p className="muted">No environments.</p>
          ) : (
            <ul className="envs">
              {envs.map((e) => {
                const accs = accountsIn(accounts, [e.id])
                const owned = ownershipOf(accs)
                const reason = readOnlyReason(owned)
                return (
                  <li key={e.id}>
                    <span className="env">{e.name}</span>
                    <OwnershipBadge ownership={owned} />
                    {accs.length === 0 ? <span className="muted">no cloud account</span> : <ul className="accounts">{accs.map(account)}</ul>}
                    {(rights.vend || rights.wasteCleanup) && (
                      <div className="toolbar">
                        {rights.vend && !accs.some((a) => a.provider === 'tencent' && a.ownership === 'platform') && (
                          <GuardedButton className="secondary" reason={reason} onClick={() => act(() => api.vend(tenant.id, project.id, e.id, 'tencent'))}>
                            Vend Tencent account
                          </GuardedButton>
                        )}
                        {rights.wasteCleanup && (
                          <WasteCleanup
                            env={e}
                            reason={reason}
                            onChange={async (on, why) => {
                              await api.setWasteCleanup(tenant.id, project.id, e.id, on, why)
                              setError(null)
                              setReload((n) => n + 1)
                            }}
                          />
                        )}
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </article>
      ))}
      {groups.map(
        ([title, accs]) =>
          accs.length > 0 && (
            <article key={title} className="card">
              <h2>{title}</h2>
              <ul className="envs accounts">{accs.map(account)}</ul>
            </article>
          ),
      )}
    </section>
  )
}

/** Turning cleanup off is always allowed; turning it on in a client-owned scope is refused with the reason. */
function WasteCleanup({ env, reason, onChange }: { env: Environment; reason: string | null; onChange: (on: boolean, why: string) => Promise<void> }) {
  const id = useId()
  const [dialog, ask] = useDialog()
  const on = env.waste_cleanup ?? false
  const refused = !on && reason !== null
  const change = (turnOn: boolean) =>
    ask(
      turnOn
        ? {
            title: `Turn on automatic waste cleanup in ${env.name}`,
            consequence: `Keel will delete unattached disks (after a snapshot) and unbound IP addresses in ${env.name} once they have sat unused for the grace period, without asking each time. Your reason is recorded in Activity.`,
            confirmLabel: 'Turn on cleanup',
            tone: 'danger',
            reason: { label: 'Why turn it on?', example: 'Dev is rebuilt weekly, so idle disks only cost money' },
            run: (why) => onChange(true, why),
          }
        : {
            title: `Turn off automatic waste cleanup in ${env.name}`,
            consequence: `Keel stops deleting unused resources in ${env.name}. They stay listed as findings for people to handle. Your reason is recorded in Activity.`,
            confirmLabel: 'Turn off cleanup',
            reason: { label: 'Why turn it off?', example: 'A team keeps test disks here on purpose' },
            run: (why) => onChange(false, why),
          },
    )
  return (
    <>
      <label>
        <input type="checkbox" checked={on} disabled={refused} aria-describedby={refused ? id : undefined} onChange={(ev) => change(ev.target.checked)} /> Automatic waste cleanup
        {refused && (
          <span id={id} className="reason">
            {' '}
            {reason}
          </span>
        )}
      </label>
      {dialog}
    </>
  )
}

function roleText(r: ReadOnlyRole): string {
  if ('role_arn' in r) return r.role_arn
  if ('client_id' in r) return `${r.tenant_id} / ${r.client_id}`
  return `${r.workload_identity_provider} as ${r.service_account}`
}

function AccountItem({ tenantId, account: a, health, canSwitch, onChanged }: { tenantId: string; account: CloudAccount; health?: RoleHealth; canSwitch: boolean; onChanged: () => void }) {
  return (
    <li className="account">
      <span>
        {providerName(a.provider)} · {a.name} <span className="muted mono">{a.external_id}</span> <OwnershipBadge ownership={a.ownership} />
      </span>
      {a.ownership === 'client' && <RoleHealthPanel role={a.read_only_role} health={health} />}
      {canSwitch && <OwnershipSwitch tenantId={tenantId} account={a} onChanged={onChanged} />}
    </li>
  )
}

function RoleHealthPanel({ role, health }: { role: ReadOnlyRole; health?: RoleHealth }) {
  const findings = health?.findings ?? []
  return (
    <dl className="role-health" aria-label="Read-only role health">
      <dt>Read-only role</dt>
      <dd className="mono">{roleText(role)}</dd>
      <dt>Last successful assume</dt>
      <dd>{when(health?.last_assume_at ?? null) ?? (health?.client_payer ? 'never' : 'never (Keel assumes this role only to read a client payer’s bills)')}</dd>
      <dt>Last bill ingested</dt>
      <dd>{when(health?.last_ingest_at ?? null) ?? 'never'}</dd>
      <dt>Open role and delivery Findings</dt>
      <dd>
        {findings.length === 0 ? (
          'none'
        ) : (
          <ul>
            {findings.map((f) => (
              <li key={f.id}>
                <span className={`status ${severity(f.severity).cls}`}>
                  <span aria-hidden>{severity(f.severity).icon}</span> {severity(f.severity).text}
                </span>{' '}
                {f.title}
              </li>
            ))}
          </ul>
        )}
      </dd>
    </dl>
  )
}

/** Fields of the read-only role each provider's client grants (catalog.checkOwnership), with where to find each. */
const roleFields: Record<string, [key: string, label: string, help: string][]> = {
  tencent: [['role_arn', 'Role ARN', 'The ARN of the read-only role the client created for Keel, like qcs::cam::uin/100000000001:roleName/KeelReadOnly.']],
  aws: [['role_arn', 'Role ARN', 'The ARN of the read-only IAM role the client created for Keel, like arn:aws:iam::123456789012:role/keel-readonly.']],
  alibaba: [['role_arn', 'Role ARN', 'The ARN of the read-only RAM role the client created for Keel.']],
  azure: [
    ['tenant_id', 'Entra tenant ID', 'The client’s directory (tenant) ID, a GUID from the Entra overview page.'],
    ['client_id', 'Client ID', 'The application (client) ID Keel signs in with, a GUID from the app registration.'],
  ],
  gcp: [
    ['workload_identity_provider', 'Workload identity provider', 'The full provider name, starting projects/.'],
    ['service_account', 'Service account', 'The service account email Keel impersonates, ending iam.gserviceaccount.com.'],
  ],
}

function OwnershipSwitch({ tenantId, account: a, onChanged }: { tenantId: string; account: CloudAccount; onChanged: () => void }) {
  const [open, setOpen] = useState(false)
  const [role, setRole] = useState<Record<string, string>>({})
  const [refusal, setRefusal] = useState<{ message: string; grants: string[] } | null>(null)
  const [dialog, ask] = useDialog()
  const errors = useFieldErrors()
  const to = a.ownership === 'client' ? 'platform' : 'client'
  const fields = to === 'client' ? (roleFields[a.provider] ?? []) : []
  const problem = Object.fromEntries(fields.map(([k, label]) => [k, (role[k] ?? '').trim() ? null : `Enter the ${label} the client gave you.`]))

  /** Never rejects: a refusal (such as open Access Grants) is shown next to the account, with what to do about it. */
  const change = async (why: string) => {
    try {
      await api.setOwnership(tenantId, a.id, to === 'client' ? { ownership: 'client', read_only_role: Object.fromEntries(Object.entries(role).map(([k, v]) => [k, v.trim()])) as ReadOnlyRole, why } : { ownership: 'platform', why })
      setOpen(false)
      setRefusal(null)
      onChanged()
    } catch (e) {
      const message = (e as Error).message
      setRefusal({ message, grants: e instanceof ApiError && e.status === 409 ? grantsBlocking(message) : [] })
    }
  }
  const askOwnership = () =>
    ask(
      to === 'client'
        ? {
            title: `Make ${a.name} client-owned`,
            consequence: `Keel will treat ${a.name} as the client’s account. It will only read it through the role you entered and never change anything in it, so vending, waste cleanup and access grants stop working there. Your reason is recorded in Activity.`,
            confirmLabel: 'Make client-owned',
            tone: 'danger',
            reason: { label: 'Why is the ownership changing?', example: 'The client took the account back under their own organisation' },
            run: change,
          }
        : {
            title: `Make ${a.name} platform-owned`,
            consequence: `Keel will manage ${a.name} as its own again: vending, waste cleanup and access grants work there. Your reason is recorded in Activity.`,
            confirmLabel: 'Make platform-owned',
            tone: 'danger',
            reason: { label: 'Why is the ownership changing?', example: 'The contract ended and we manage the account again' },
            run: change,
          },
    )
  const refused = refusal && (
    <div className="notice error" role="alert">
      {refusal.grants.length > 0 ? (
        <>
          <p>Keel cannot make {a.name} client-owned while these Access Grants are open in it, because it could no longer remove their assignments afterwards. Reject or revoke them on the Access tab, then try again.</p>
          <ul>
            {refusal.grants.map((g) => (
              <li key={g} className="mono">
                {g}
              </li>
            ))}
          </ul>
        </>
      ) : (
        refusal.message
      )}
    </div>
  )
  // Going back to platform-owned needs no role, so the dialog is the whole form.
  if (to === 'platform')
    return (
      <>
        <button className="link" onClick={askOwnership}>
          Make platform-owned…
        </button>
        {refused}
        {dialog}
      </>
    )
  if (!open)
    return (
      <button className="link" onClick={() => setOpen(true)}>
        Make client-owned…
      </button>
    )
  return (
    <>
      <form
          className="toolbar"
        noValidate
        aria-label={`Change ownership of ${a.name}`}
        onSubmit={(ev) => {
          ev.preventDefault()
          if (errors.attempt(problem, ev)) askOwnership()
        }}
      >
        {fields.map(([k, label, help]) => (
          <Field key={k} label={label} help={help} error={errors.shows(k) ? problem[k] : null}>
            {(p) => <input {...p} value={role[k] ?? ''} onChange={(ev) => setRole({ ...role, [k]: ev.target.value })} onBlur={() => errors.leave(k)} required autoComplete="off" spellCheck={false} />}
          </Field>
        ))}
        <button className="primary" type="submit">
          Continue
        </button>
        <button className="link" type="button" onClick={() => (setOpen(false), setRefusal(null))}>
          Cancel
        </button>
        {refused}
      </form>
      {dialog}
    </>
  )
}
