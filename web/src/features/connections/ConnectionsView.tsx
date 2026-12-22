import { useEffect, useId, useState } from 'react'
import { connections, type CloudConnection, type ConnectionChange, type ConnectionKeys } from '../../lib/api'
import { BillSyncSection } from '../../components/BillSyncStatus'
import { actorName } from '../../lib/activityLabels'
import { Moment } from '../../components/Moment'
import { useDialog } from '../../components/useDialog'
import { Field, FormStatus } from '../../components/Field'
import { useFieldErrors } from '../../hooks/useFieldErrors'

const message = (e: unknown) => String((e as Error)?.message ?? e)

/**
 * Cloud connections (ADR-0022): Tencent keys a platform admin stores in Keel.
 * Key fields are write-only: they are sent once and cleared, and the API never returns the secret key.
 */
export function ConnectionsView({ tenantId }: { tenantId?: string }) {
  const [items, setItems] = useState<CloudConnection[] | null>(null)
  const [error, setError] = useState<string>()

  useEffect(() => {
    connections
      .list()
      .then(setItems)
      .catch((e) => setError(message(e)))
  }, [])

  const replace = (c: CloudConnection) => setItems((xs) => (xs ?? []).map((x) => (x.id === c.id ? c : x)))

  return (
    <section className="delivery">
      <p className="muted">
        A stored key is Keel's Tencent identity and only reads. Vending, guardrail remediation and other writes still need keyless identity.
      </p>
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
      {items === null && !error && <p className="muted" role="status">Loading connections…</p>}
      {items?.length === 0 && <p className="muted">No Tencent connection. Keel uses its keyless identity (TKE or CVM role).</p>}
      {items?.map((c) => (
        <ConnectionCard key={c.id} connection={c} onChange={replace} onDeleted={() => setItems((xs) => (xs ?? []).filter((x) => x.id !== c.id))} />
      ))}
      {items?.length === 0 && <AddConnection onAdded={(c) => setItems([c])} />}
      {tenantId && <BillSyncSection tenantId={tenantId} />}
    </section>
  )
}

function ConnectionCard({
  connection: c,
  onChange,
  onDeleted,
}: {
  connection: CloudConnection
  onChange: (c: CloudConnection) => void
  onDeleted: () => void
}) {
  const titleId = useId()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [tested, setTested] = useState<string>()
  const [rotating, setRotating] = useState(false)
  const [editing, setEditing] = useState(false)
  const [dialog, ask] = useDialog()

  const run = async (fn: () => Promise<void>) => {
    setBusy(true)
    setError(undefined)
    try {
      await fn()
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  const test = () =>
    run(async () => {
      setTested(undefined)
      const next = await connections.test(c.id)
      onChange(next)
      setTested(next.last_test?.ok ? 'The test passed: Keel can use this key.' : 'The test failed. The reason is under Last test.')
    })
  const remove = () =>
    ask({
      title: 'Delete this connection',
      consequence: `Keel forgets the stored keys for ${c.name} and stops reading Tencent with them. It does not delete the CAM user or its key in Tencent Cloud. This cannot be undone; add the connection again to restore it.`,
      confirmLabel: 'Delete connection',
      tone: 'danger',
      run: async () => {
        await connections.remove(c.id)
        onDeleted()
      },
    })
  const rotate = (keys: ConnectionKeys) =>
    ask({
      title: 'Replace the stored keys',
      consequence: `Keel starts using the new keys for ${c.name} straight away and forgets the old ones. It does not delete the old key in Tencent Cloud; disable and delete it there once Test connection passes.`,
      confirmLabel: 'Replace keys',
      tone: 'danger',
      run: async () => {
        onChange(await connections.update(c.id, { keys }))
        setRotating(false)
      },
    })

  return (
    <article className="card" aria-labelledby={titleId}>
      <h2 id={titleId}>{c.name}</h2>
      <div className="badges">
        <span className="badge">Tencent</span>
        <span className="badge">Read-only</span>
      </div>
      <dl className="meta">
        <dt>Payer UIN</dt>
        <dd>{c.payer_uin}</dd>
        <dt>Default region</dt>
        <dd>{c.default_region}</dd>
        <dt>Organisation region</dt>
        <dd>{c.org_region || 'none'}</dd>
        <dt>Member role</dt>
        <dd>{c.member_role || 'none'}</dd>
        <dt>SecretId</dt>
        <dd>{c.secret_id}</dd>
        <dt>Added</dt>
        <dd>
          <Moment iso={c.created_at} /> by {actorName(c.created_by)}
        </dd>
        <dt>Keys rotated</dt>
        <dd>{c.rotated_at ? <Moment iso={c.rotated_at} /> : 'never'}</dd>
        <dt>Last test</dt>
        <dd>
          {!c.last_test ? (
            'Not tested yet'
          ) : c.last_test.ok ? (
            <>
              Passed: account {c.last_test.caller_uin}, <Moment iso={c.last_test.at} />
            </>
          ) : (
            <>
              Failed: {c.last_test.detail}, <Moment iso={c.last_test.at} />
            </>
          )}
        </dd>
      </dl>
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
      <div className="toolbar">
        <button type="button" className="primary" onClick={test} disabled={busy} aria-busy={busy}>
          {busy ? 'Testing…' : 'Test connection'}
        </button>
        <button type="button" className="secondary" onClick={() => setEditing((e) => !e)} disabled={busy} aria-expanded={editing}>
          Edit settings
        </button>
        <button type="button" className="secondary" onClick={() => setRotating((r) => !r)} disabled={busy} aria-expanded={rotating}>
          Rotate keys
        </button>
        <button type="button" className="danger-outline" onClick={remove} disabled={busy}>
          Delete
        </button>
      </div>
      <FormStatus ok={tested} />
      {editing && (
        <EditSettings
          connection={c}
          onSaved={(next) => {
            onChange(next)
            setEditing(false)
            setTested(undefined)
          }}
        />
      )}
      {rotating && <KeyFields label="New " submit="Save new keys" onSubmit={rotate} />}
      {dialog}
    </article>
  )
}

/** The settings that are not secret. Only what changed is sent, and the keys are never part of this form. */
function EditSettings({ connection: c, onSaved }: { connection: CloudConnection; onSaved: (c: CloudConnection) => void }) {
  const [name, setName] = useState(c.name)
  const [payer, setPayer] = useState(c.payer_uin)
  const [region, setRegion] = useState(c.default_region)
  const [orgRegion, setOrgRegion] = useState(c.org_region)
  const [memberRole, setMemberRole] = useState(c.member_role)
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const errors = useFieldErrors()
  const problem = {
    name: name.trim() ? null : 'Give the connection a name.',
    payer: /^[0-9]{5,20}$/.test(payer.trim()) ? null : 'The payer UIN is the account number: digits only, 5 to 20 of them.',
    region: region.trim() ? null : 'Enter the region Keel should call, for example ap-bangkok.',
  }
  const change: ConnectionChange = {}
  if (name.trim() !== c.name) change.name = name.trim()
  if (payer.trim() !== c.payer_uin) change.payer_uin = payer.trim()
  if (region.trim() !== c.default_region) change.default_region = region.trim()
  if (orgRegion.trim() !== c.org_region) change.org_region = orgRegion.trim()
  if (memberRole.trim() !== c.member_role) change.member_role = memberRole.trim()
  const unchanged = Object.keys(change).length === 0

  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(undefined)
    if (!errors.attempt(problem, e) || unchanged) return
    setBusy(true)
    try {
      onSaved(await connections.update(c.id, change))
    } catch (err) {
      setError(message(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <form className="card form" noValidate onSubmit={save} aria-label={`Edit ${c.name}`}>
      <Field label="Name" error={errors.shows('name') ? problem.name : null}>
        {(p) => <input {...p} value={name} onChange={(e) => setName(e.target.value)} onBlur={() => errors.leave('name')} required maxLength={100} />}
      </Field>
      <Field label="Payer UIN" help="The account number of the Tencent account that pays the bills." error={errors.shows('payer') ? problem.payer : null}>
        {(p) => <input {...p} value={payer} onChange={(e) => setPayer(e.target.value)} onBlur={() => errors.leave('payer')} required pattern="[0-9]{5,20}" inputMode="numeric" />}
      </Field>
      <Field label="Default region" error={errors.shows('region') ? problem.region : null}>
        {(p) => <input {...p} value={region} onChange={(e) => setRegion(e.target.value)} onBlur={() => errors.leave('region')} required />}
      </Field>
      <Field label="Organisation region" optional help="Blank if you do not use a Tencent Cloud Organization.">
        {(p) => <input {...p} value={orgRegion} onChange={(e) => setOrgRegion(e.target.value)} />}
      </Field>
      <Field label="Member role" optional help="The role Keel assumes in each member account to read it. Blank if Keel should not read member accounts.">
        {(p) => <input {...p} value={memberRole} onChange={(e) => setMemberRole(e.target.value)} />}
      </Field>
      <FormStatus error={error} />
      <div className="actions">
        <button className="primary" type="submit" disabled={busy || unchanged}>
          {busy ? 'Saving…' : 'Save settings'}
        </button>
      </div>
    </form>
  )
}

/** The two key fields. They keep what was typed until the form closes, so cancelling the confirmation loses nothing. */
function KeyFields({ label, submit, onSubmit }: { label: string; submit: string; onSubmit: (k: ConnectionKeys) => void }) {
  const [id, setId] = useState('')
  const [key, setKey] = useState('')
  const errors = useFieldErrors()
  const problem = { id: id.trim() ? null : 'Paste the SecretId of the new key.', key: key.trim() ? null : 'Paste the SecretKey of the new key.' }
  return (
    <form
      className="card form"
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        if (!errors.attempt(problem, e)) return
        onSubmit({ secret_id: id.trim(), secret_key: key.trim() })
      }}
    >
      <Field label={`${label}SecretId`} help="The access key ID from the CAM user, starting AKID." error={errors.shows('id') ? problem.id : null}>
        {(p) => <input {...p} value={id} onChange={(e) => setId(e.target.value)} onBlur={() => errors.leave('id')} required autoComplete="off" spellCheck={false} />}
      </Field>
      <Field label={`${label}SecretKey`} help="Shown only once, when the key is created. Keel never displays it again." error={errors.shows('key') ? problem.key : null}>
        {(p) => <input {...p} type="password" value={key} onChange={(e) => setKey(e.target.value)} onBlur={() => errors.leave('key')} required autoComplete="new-password" />}
      </Field>
      <div className="actions">
        <button className="primary" type="submit">
          {submit}
        </button>
      </div>
    </form>
  )
}

function AddConnection({ onAdded }: { onAdded: (c: CloudConnection) => void }) {
  const [name, setName] = useState('')
  const [payer, setPayer] = useState('')
  const [region, setRegion] = useState('ap-bangkok')
  const [orgRegion, setOrgRegion] = useState('')
  const [memberRole, setMemberRole] = useState('')
  const [secretId, setSecretId] = useState('')
  const [secretKey, setSecretKey] = useState('')
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const errors = useFieldErrors()

  const problem = {
    name: name.trim() ? null : 'Give the connection a name, for example “HarmonyX payer”.',
    payer: /^[0-9]{5,20}$/.test(payer.trim()) ? null : 'The payer UIN is the account number: digits only, 5 to 20 of them.',
    region: region.trim() ? null : 'Enter the region Keel should call, for example ap-bangkok.',
    secretId: secretId.trim() ? null : 'Paste the SecretId of the CAM user’s access key.',
    secretKey: secretKey.trim() ? null : 'Paste the SecretKey of the same access key.',
  }

  const add = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(undefined)
    if (!errors.attempt(problem, e)) return
    const keys = { secret_id: secretId.trim(), secret_key: secretKey.trim() }
    // The secret leaves the page as soon as it is sent, whatever the answer; after a refusal it has to be typed again.
    setSecretKey('')
    setBusy(true)
    try {
      const c = await connections.create({
        provider: 'tencent',
        name: name.trim(),
        payer_uin: payer.trim(),
        default_region: region.trim(),
        org_region: orgRegion.trim(),
        member_role: memberRole.trim(),
        keys,
      })
      setSecretId('')
      onAdded(c)
    } catch (err) {
      setError(`${message(err)} The SecretKey was cleared; paste it again to retry.`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="card form" noValidate onSubmit={add} aria-label="Add Tencent connection">
      <h2>Add Tencent connection</h2>
      <Field label="Name" help="Only for you to recognise it, for example “HarmonyX payer”." error={errors.shows('name') ? problem.name : null}>
        {(p) => <input {...p} value={name} onChange={(e) => setName(e.target.value)} onBlur={() => errors.leave('name')} required maxLength={100} />}
      </Field>
      <Field label="Payer UIN" help="The account number (UIN) of the Tencent account that pays the bills. In the Tencent Cloud console, open Account Info and copy the Account ID." error={errors.shows('payer') ? problem.payer : null}>
        {(p) => <input {...p} value={payer} onChange={(e) => setPayer(e.target.value)} onBlur={() => errors.leave('payer')} required pattern="[0-9]{5,20}" inputMode="numeric" />}
      </Field>
      <Field label="Default region" help="The Tencent region Keel calls by default, for example ap-bangkok." error={errors.shows('region') ? problem.region : null}>
        {(p) => <input {...p} value={region} onChange={(e) => setRegion(e.target.value)} onBlur={() => errors.leave('region')} required />}
      </Field>
      <Field label="Organisation region" optional help="The region of your Tencent Cloud Organization, for example ap-bangkok. Keel uses it to discover the member accounts. Leave it blank if you do not use an Organization.">
        {(p) => <input {...p} value={orgRegion} onChange={(e) => setOrgRegion(e.target.value)} />}
      </Field>
      <Field label="Member role" optional help="The role Keel assumes in each member account to read it, for example OrganizationAccessControlRole. Leave it blank if Keel should not read member accounts.">
        {(p) => <input {...p} value={memberRole} onChange={(e) => setMemberRole(e.target.value)} />}
      </Field>
      <Field label="SecretId" help="The access key ID of a read-only CAM user." error={errors.shows('secretId') ? problem.secretId : null}>
        {(p) => <input {...p} value={secretId} onChange={(e) => setSecretId(e.target.value)} onBlur={() => errors.leave('secretId')} required autoComplete="off" spellCheck={false} />}
      </Field>
      <Field label="SecretKey" help="Keel seals the key and never shows it again. Give its CAM user read-only policies." error={errors.shows('secretKey') ? problem.secretKey : null}>
        {(p) => <input {...p} type="password" value={secretKey} onChange={(e) => setSecretKey(e.target.value)} onBlur={() => errors.leave('secretKey')} required autoComplete="new-password" />}
      </Field>
      <FormStatus error={error} />
      <div className="actions">
        <button className="primary" type="submit" disabled={busy}>
          {busy ? 'Adding…' : 'Add connection'}
        </button>
      </div>
    </form>
  )
}
