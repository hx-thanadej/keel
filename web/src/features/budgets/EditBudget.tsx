import { useState } from 'react'
import { Field, FormStatus } from '../../components/Field'
import { useDialog } from '../../components/useDialog'
import { useFieldErrors } from '../../hooks/useFieldErrors'
import { finops, ApiError, type Budget, type Threshold } from '../../lib/api'
import { AmountField } from './AmountField'
import { typedAs, yearlyAmount } from './amount'

const failure = (e: unknown) => (e instanceof ApiError && e.status === 403 ? 'You are not allowed to change budgets for this project.' : (e as Error).message)

/** Change a budget's amount and alerts, or remove it. */
export function EditBudget({ tenantId, budget, onSaved, onRemoved }: { tenantId: string; budget: Budget; onSaved: () => void; onRemoved: () => void }) {
  const [open, setOpen] = useState(false)
  const [first] = useState(() => typedAs(budget.amount, budget.year))
  const [amount, setAmount] = useState(first.value)
  const [per, setPer] = useState(first.per)
  const [alerts, setAlerts] = useState<Threshold[]>(budget.thresholds ?? [])
  const [webhook, setWebhook] = useState(budget.webhook_url ?? '')
  const [error, setError] = useState<string | null>(null)
  const [dialog, ask] = useDialog()
  const errors = useFieldErrors()

  const cleaned = amount.replace(/[,\s]/g, '')
  const problem = {
    amount: /^\d+(\.\d+)?$/.test(cleaned) && Number(cleaned) > 0 ? null : 'Enter the amount in digits, more than zero.',
    alerts: alerts.every((a) => a.pct > 0 && a.pct <= 1000) ? null : 'Each alert needs a percentage from 1 to 1000.',
    webhook: webhook === '' || webhook.startsWith('https://') ? null : 'The address must start with https://',
  }
  const set = (i: number, patch: Partial<Threshold>) => setAlerts((all) => all.map((a, n) => (n === i ? { ...a, ...patch } : a)))
  const remove = () =>
    ask({
      title: 'Remove this budget?',
      consequence: `“${budget.name}” stops being tracked and sends no more alerts. Your costs are not affected.`,
      confirmLabel: 'Remove budget',
      tone: 'danger',
      run: async () => {
        await finops.archiveBudget(tenantId, budget.id)
        onRemoved()
      },
    })

  return (
    <>
      <div className="toolbar">
        <button type="button" className="secondary" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          Edit budget and alerts
        </button>
        <button type="button" className="link" onClick={remove}>
          Remove budget
        </button>
      </div>
      {open && (
        <form
          className="card form"
          noValidate
          aria-label="Edit budget"
          onSubmit={async (e) => {
            e.preventDefault()
            setError(null)
            if (!errors.attempt(problem, e)) return
            try {
              await finops.updateBudget(tenantId, budget.id, { amount: yearlyAmount(Number(cleaned), per, budget.year), thresholds: alerts, webhook_url: webhook || null })
              setOpen(false)
              onSaved()
            } catch (err) {
              setError(failure(err))
            }
          }}
        >
          <AmountField value={amount} per={per} year={budget.year} currency={budget.currency} error={errors.shows('amount') ? problem.amount : null} onChange={setAmount} onPer={setPer} onBlur={() => errors.leave('amount')} />
          <fieldset>
            <legend>Alert me when a month</legend>
            {alerts.map((a, i) => (
              <div className="toolbar" key={i}>
                <select aria-label={`Alert ${i + 1}: measured by`} value={a.basis} onChange={(e) => set(i, { basis: e.target.value as Threshold['basis'] })}>
                  <option value="actual">has spent</option>
                  <option value="forecast">is forecast to reach</option>
                </select>
                <input type="number" inputMode="numeric" min={1} max={1000} aria-label={`Alert ${i + 1}: percent of budget`} value={a.pct || ''} onChange={(e) => set(i, { pct: Number(e.target.value) })} />
                <span className="muted">% of its budget</span>
                <button type="button" className="link" onClick={() => setAlerts((all) => all.filter((_, n) => n !== i))}>
                  Remove alert {i + 1}
                </button>
              </div>
            ))}
            {alerts.length === 0 && <p className="muted">No alerts: this budget will not warn anyone.</p>}
            {errors.shows('alerts') && problem.alerts && (
              <p className="notice error" role="alert">
                {problem.alerts}
              </p>
            )}
            <button type="button" className="secondary" onClick={() => setAlerts((all) => [...all, { pct: 80, basis: 'actual' }])}>
              Add an alert
            </button>
          </fieldset>
          <Field label="Send alerts to" optional help="A Slack or Teams incoming-webhook address. Without it, alerts are only listed in Activity." error={errors.shows('webhook') ? problem.webhook : null}>
            {(f) => <input {...f} type="url" placeholder="https://hooks.slack.com/…" value={webhook} onChange={(e) => setWebhook(e.target.value)} onBlur={() => errors.leave('webhook')} />}
          </Field>
          <FormStatus error={error} />
          <div className="actions">
            <button className="primary" type="submit">
              Save changes
            </button>
            <button type="button" className="secondary" onClick={() => setOpen(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {dialog}
    </>
  )
}
