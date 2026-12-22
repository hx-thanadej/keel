import { useEffect, useState } from 'react'
import { NoCostData } from '../../components/BillSyncStatus'
import { api, finops, windowFor, ApiError, type Budget, type BudgetStatus, type Environment, type Period, type Project } from '../../lib/api'
import { AmountField } from './AmountField'
import { yearlyAmount, type Per } from './amount'
import { BudgetChart } from './BudgetChart'
import { BudgetOverview, type Scope } from './BudgetOverview'
import { EditBudget } from './EditBudget'
import { runningTotals, varianceStatus } from './budgetStatus'
import { Breakdown } from '../../components/Breakdown'
import { money as fmtMoney } from '../../lib/fmt'
import { Field, FormStatus } from '../../components/Field'
import { useFieldErrors } from '../../hooks/useFieldErrors'
import { costBasis, providerName } from '../../lib/labels'

const today = () => new Date().toISOString().slice(0, 10)

export function BudgetsView({ tenantId }: { tenantId: string }) {
  const [budgets, setBudgets] = useState<Budget[] | null>(null)
  const [projects, setProjects] = useState<Project[]>([])
  const [envs, setEnvs] = useState<Record<string, Environment[]>>({})
  const [selected, setSelected] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const [created, setCreated] = useState<string | null>(null)
  const [asked, setAsked] = useState<Scope | null>(null) // "Set a budget" pressed for one project and environment

  useEffect(() => {
    let stale = false
    ;(async () => {
      try {
        const [bs, ps] = await Promise.all([finops.budgets(tenantId), api.projects(tenantId)])
        const es = Object.fromEntries(await Promise.all(ps.map(async (p) => [p.id, await api.environments(tenantId, p.id)] as const)))
        if (stale) return
        setBudgets(bs)
        setProjects(ps)
        setEnvs(es)
        setSelected((s) => s ?? bs[0]?.id ?? null)
      } catch (e) {
        if (!stale) setError((e as Error).message)
      }
    })()
    return () => {
      stale = true
    }
  }, [tenantId, reload])

  const scope = (b: Budget) => {
    const p = projects.find((x) => x.id === b.project_id)
    const e = b.environment_id ? envs[b.project_id]?.find((x) => x.id === b.environment_id) : null
    return [p?.name ?? 'Project', e ? e.name : 'all environments', b.provider ? providerName(b.provider) : null].filter(Boolean).join(' · ')
  }

  const again = () => setReload((n) => n + 1)

  if (error) return <p className="notice error" role="alert">{error}</p>
  if (!budgets) return <p className="muted" role="status">Loading budgets…</p>
  const current = budgets.find((b) => b.id === selected) ?? budgets[0]
  return (
    <section>
      {budgets.length === 0 && (
        <>
          <p className="muted">No budgets yet.</p>
          <NoCostData tenantId={tenantId} />
        </>
      )}
      <BudgetOverview tenantId={tenantId} budgets={budgets} projects={projects} envs={envs} selected={current?.id ?? null} scope={scope} onSelect={setSelected} onNew={setAsked} />
      {current && (
        <>
          <h2>{current.name}</h2>
          <EditBudget key={`edit-${current.id}-${reload}`} tenantId={tenantId} budget={current} onSaved={again} onRemoved={() => (setSelected(null), setCreated(`Budget “${current.name}” removed.`), again())} />
          <BudgetDetail key={`${current.id}-${reload}`} tenantId={tenantId} budget={current} scope={scope(current)} />
        </>
      )}
      <p role="status" className={created ? 'notice ok' : undefined}>
        {created}
      </p>
      <NewBudget
        key={asked ? `${asked.project}-${asked.env}` : 'new'}
        preset={asked}
        onClose={() => setAsked(null)}
        tenantId={tenantId}
        projects={projects}
        envs={envs}
        currency={budgets[0]?.currency}
        onCreated={(name) => {
          setCreated(`Budget “${name}” created.`)
          setAsked(null)
          again()
        }}
      />
    </section>
  )
}

function BudgetDetail({ tenantId, budget, scope }: { tenantId: string; budget: Budget; scope: string }) {
  const [period, setPeriod] = useState<Period>('month')
  const [running, setRunning] = useState(false)
  const [date, setDate] = useState(() => {
    const t = today()
    return t.startsWith(String(budget.year)) ? t : `${budget.year}-12-31`
  })
  const [st, setSt] = useState<BudgetStatus | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let stale = false
    finops
      .status(tenantId, budget.id, period, date)
      .then((s) => !stale && (setSt(s), setError(null)))
      .catch((e: Error) => !stale && setError(e.message))
    return () => {
      stale = true
    }
  }, [tenantId, budget.id, period, date])

  // Breakdown covers the same days as "Actual to date": window start through the as-of date.
  const full = windowFor(period, date)
  const dayAfter = new Date(new Date(date + 'T00:00:00Z').getTime() + 86400000).toISOString().slice(0, 10)
  const w = { from: full.from, to: dayAfter < full.to ? dayAfter : full.to }
  const vs = st && varianceStatus(st)
  const past = st?.series?.filter((p) => p.actual !== '') ?? []
  const over = past.filter((p) => Number(p.actual) > Number(p.budget)).length
  const step = period === 'year' ? 'month' : 'day'
  const windowName = period === 'day' ? 'Today' : period === 'month' ? 'Month' : 'Year'
  return (
    <>
      <div className="toolbar">
        <div className="segmented" role="group" aria-label="Period">
          {(['day', 'month', 'year'] as const).map((p) => (
            <button key={p} aria-pressed={period === p} onClick={() => setPeriod(p)}>
              {p[0].toUpperCase() + p.slice(1)}
            </button>
          ))}
        </div>
        <input type="date" aria-label="As of" value={date} min={`${budget.year}-01-01`} max={`${budget.year}-12-31`} onChange={(e) => e.target.value && setDate(e.target.value)} />
        <span className="muted">{[scope, costBasis(budget.cost_basis)].filter(Boolean).join(' · ')}</span>
      </div>
      {error && <p className="notice error" role="alert">{error}</p>}
      {st && vs && (
        <>
          <div className="badges">
            {st.providers.map((p) => (
              <span key={p.provider} className={`status ${p.final ? 'good' : 'warning'}`}>
                <span className="dot" aria-hidden />
                {providerName(p.provider)}: {p.final ? 'data final' : 'data not final'}
              </span>
            ))}
            {st.missing_fx && (
              <span className="status serious">
                <span className="dot" aria-hidden />
                Some spend has no exchange rate yet
              </span>
            )}
          </div>
          <div className="tiles">
            <div className="tile">
              <div className="label">{windowName} budget</div>
              <div className="value">{fmtMoney(st.budget, st.currency)}</div>
              <div className="sub">
                {period === 'month' && st.series?.[0] ? `${fmtMoney(st.series[0].budget)} a day · ` : ''}
                {fmtMoney(st.budget_to_date)} to date
              </div>
            </div>
            <div className="tile">
              <div className="label">Actual to date</div>
              <div className="value">{fmtMoney(st.actual, st.currency)}</div>
              <div className={`status ${vs.cls}`}>
                <span aria-hidden>{vs.icon}</span> {vs.text} {vs.by}
              </div>
            </div>
            <div className="tile">
              <div className="label">Forecast at {period === 'year' ? 'year' : 'month'} end</div>
              {period === 'day' ? (
                <div className="sub">Switch to Month or Year</div>
              ) : st.forecast ? (
                <>
                  <div className="value">{fmtMoney(st.forecast, st.currency)}</div>
                  <div className="sub">
                    likely {fmtMoney(st.forecast_p10)} – {fmtMoney(st.forecast_p90)}
                  </div>
                </>
              ) : (
                <div className="sub">Needs 28 days of history ({st.history_days} so far)</div>
              )}
            </div>
            <div className="tile">
              <div className="label">Forecast vs budget</div>
              {st.forecast && period !== 'day' ? (
                <>
                  <div className="value">{Math.round((Number(st.forecast) / Number(st.budget)) * 100)}%</div>
                  <div className="sub">{st.backtest_mape !== undefined ? `backtest error ${(st.backtest_mape * 100).toFixed(1)}%` : 'no backtest yet'}</div>
                </>
              ) : (
                <div className="value">—</div>
              )}
            </div>
          </div>
          {st.series && st.series.length > 0 && (
            <>
              <div className="toolbar">
                <h3 style={{ marginRight: 'auto' }}>{period === 'day' ? 'Today against the budget' : running ? 'Running total against the budget' : `Each ${step} against the budget`}</h3>
                {period !== 'day' && (
                  <div className="segmented" role="group" aria-label="Chart shows">
                    <button aria-pressed={!running} onClick={() => setRunning(false)}>
                      Per {step}
                    </button>
                    <button aria-pressed={running} onClick={() => setRunning(true)}>
                      Running total
                    </button>
                  </div>
                )}
              </div>
              {period !== 'day' && past.length > 0 && (
                <p className="muted">{`${over} of ${past.length} ${step}s over the ${step === 'day' ? 'daily' : 'monthly'} budget.`}</p>
              )}
              <BudgetChart series={running && period !== 'day' ? runningTotals(st.series) : st.series} currency={st.currency} unit={step} />
            </>
          )}
          <Breakdown tenantId={tenantId} from={w.from} to={w.to} project={budget.project_id} environment={budget.environment_id ?? undefined} />
        </>
      )}
    </>
  )
}

function NewBudget({ tenantId, projects, envs, currency, preset, onClose, onCreated }: { tenantId: string; projects: Project[]; envs: Record<string, Environment[]>; currency?: string; preset: Scope | null; onClose: () => void; onCreated: (name: string) => void }) {
  const [open, setOpen] = useState(preset !== null)
  const [project, setProject] = useState(preset?.project ?? '')
  const [env, setEnv] = useState(preset?.env ?? '')
  const [amount, setAmount] = useState('')
  const [per, setPer] = useState<Per>('day')
  const [year, setYear] = useState(() => String(new Date().getUTCFullYear()))
  const [error, setError] = useState<string | null>(null)
  const errors = useFieldErrors()
  if (projects.length === 0) return null
  if (!open)
    return (
      <button id="new-budget" className="secondary" onClick={() => setOpen(true)}>
        New budget
      </button>
    )
  const p = projects.find((x) => x.id === project)
  const en = envs[project]?.find((x) => x.id === env)
  const y = Number(year)
  const cleaned = amount.replace(/[,\s]/g, '')
  const name = `${p?.slug ?? 'project'}${en ? '-' + en.name : ''} ${year}`
  const unit = currency ?? 'your organisation’s currency'
  const problem = {
    project: project ? null : 'Choose the project this budget is for.',
    year: Number.isInteger(y) && y >= 2000 && y <= 2100 ? null : 'Enter a year between 2000 and 2100, for example 2026.',
    amount: cleaned === '' ? `Enter the amount in ${unit}, for example ${per === 'day' ? '30' : '10950'}.` : !/^\d+(\.\d+)?$/.test(cleaned) ? 'Use digits only, like 30 or 30.50. Commas are fine; currency signs and letters are not.' : Number(cleaned) <= 0 ? 'The amount must be more than zero.' : null,
  }
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    if (!errors.attempt(problem, e)) return
    try {
      await finops.createBudget(tenantId, { project_id: project, ...(env ? { environment_id: env } : {}), name, year: y, amount: yearlyAmount(Number(cleaned), per, y) })
      setOpen(false)
      onCreated(name)
    } catch (err) {
      setError(err instanceof ApiError && err.status === 403 ? 'You are not allowed to create budgets for this project.' : (err as Error).message)
    }
  }
  return (
    <form className="card form" noValidate onSubmit={submit} aria-label="New budget">
      <h2>New budget</h2>
      <Field label="Project" help="The budget covers all spend that belongs to this project." error={errors.shows('project') ? problem.project : null}>
        {(f) => (
          <select {...f} required value={project} onChange={(e) => (setProject(e.target.value), setEnv(''))} onBlur={() => errors.leave('project')}>
            <option value="">Choose…</option>
            {projects.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field label="Environment" optional help="Pick one to budget only that environment. Leave on All environments to cover the whole project.">
        {(f) => (
          <select {...f} value={env} onChange={(e) => setEnv(e.target.value)} disabled={!project}>
            <option value="">All environments</option>
            {(envs[project] ?? []).map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field label="Year" help="The calendar year the budget covers, 1 January to 31 December. Budgets are yearly; Keel shows them by day, month or year." error={errors.shows('year') ? problem.year : null}>
        {(f) => <input {...f} type="number" inputMode="numeric" value={year} min={2000} max={2100} onChange={(e) => setYear(e.target.value)} onBlur={() => errors.leave('year')} />}
      </Field>
      <AmountField value={amount} per={per} year={y} currency={currency} autoFocus={preset !== null} error={errors.shows('amount') ? problem.amount : null} onChange={setAmount} onPer={setPer} onBlur={() => errors.leave('amount')} />
      {p && <p className="help">It will be named “{name}”.</p>}
      <FormStatus error={error} />
      <div className="actions">
        <button className="primary" type="submit">
          Create budget
        </button>
        <button className="secondary" type="button" onClick={() => (setOpen(false), onClose())}>
          Cancel
        </button>
      </div>
    </form>
  )
}
