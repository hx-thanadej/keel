import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { daysInYear, typedAs, yearlyAmount } from '../features/budgets/amount'
import { runningTotals, varianceStatus } from '../features/budgets/budgetStatus'
import { BudgetsView } from '../features/budgets/BudgetsView'
import type { BudgetStatus } from '../lib/api'

afterEach(() => (cleanup(), vi.unstubAllGlobals()))

const year = new Date().getUTCFullYear()
const status = { period: 'month', start: `${year}-01-01`, as_of: `${year}-01-02`, currency: 'USD', cost_basis: 'effective', budget: '310.00', budget_to_date: '20.00', actual: '30.00', forecast: '400.00', forecast_p10: '380.00', forecast_p90: '420.00', forecast_method: 'seasonal_trend', history_days: 90, variance: '10.00', final: false, providers: [], missing_fx: false, series: [{ start: `${year}-01-01`, budget: '10.00', actual: '30.00' }, { start: `${year}-01-02`, budget: '10.00', actual: '' }] }
const budget = { id: 'b1', project_id: 'p1', environment_id: 'e1', provider: null, name: 'crm-prod', year, amount: '3650', currency: 'USD', cost_basis: 'effective', thresholds: [{ pct: 80, basis: 'actual' }] }

/** The API for a project with a budgeted environment and an unbudgeted one; records every change asked for. */
function serve() {
  const sent: { method: string; path: string; body: unknown }[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const path = url.split('?')[0].replace('/v1/tenants/t1/', '')
    if (init?.method && init.method !== 'GET') sent.push({ method: init.method, path, body: init.body ? JSON.parse(String(init.body)) : null })
    if (path.endsWith('/archive')) return new Response(null, { status: 204 })
    const body =
      path === 'budgets' ? { items: [budget] }
      : path === 'projects' ? { items: [{ id: 'p1', slug: 'crm', name: 'CRM' }] }
      : path === 'projects/p1/environments' ? { items: [{ id: 'e1', project_id: 'p1', name: 'prod' }, { id: 'e2', project_id: 'p1', name: 'dev' }] }
      : path === 'budgets/b1/status' ? status
      : path === 'costs/series' ? { currency: 'USD', periods: [], totals: [], total: '75.00', items: [{ key: 'e2', values: [], total: '45.00' }] }
      : { items: [] }
    return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } })
  }))
  return sent
}

describe('budget screen', () => {
  it('lists each budget with its standing, and spend that has no budget, with a way to set one', async () => {
    serve()
    const user = userEvent.setup()
    render(<BudgetsView tenantId="t1" />)
    const all = within(await screen.findByRole('region', { name: 'All budgets' }))
    expect(await all.findByText('Well over budget')).toBeTruthy()
    expect(await all.findByText('45.00 USD')).toBeTruthy()
    await user.click(all.getByRole('button', { name: 'Set one for CRM · dev' }))
    const form = within(screen.getByRole('form', { name: 'New budget' }))
    expect((form.getByLabelText(/^Project/) as HTMLSelectElement).value).toBe('p1')
    expect((form.getByLabelText(/^Environment/) as HTMLSelectElement).value).toBe('e2')
    expect(document.activeElement).toBe(form.getByLabelText(/^Amount \(/)) // the form is far down the page: take them there
  })

  it('changes the amount, alerts and address of a budget', async () => {
    const sent = serve()
    const user = userEvent.setup()
    render(<BudgetsView tenantId="t1" />)
    await user.click(await screen.findByRole('button', { name: 'Edit budget and alerts' }))
    const form = within(screen.getByRole('form', { name: 'Edit budget' }))
    // 3650 a year reads back as 10 a day.
    expect((form.getByLabelText(/^Amount \(/) as HTMLInputElement).value).toBe('10')
    await user.clear(form.getByLabelText(/^Amount \(/))
    await user.type(form.getByLabelText(/^Amount \(/), '30')
    await user.click(form.getByRole('button', { name: 'Add an alert' }))
    await user.selectOptions(form.getByLabelText('Alert 2: measured by'), 'forecast')
    await user.clear(form.getByLabelText('Alert 2: percent of budget'))
    await user.type(form.getByLabelText('Alert 2: percent of budget'), '100')
    await user.click(form.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(sent).toEqual([{ method: 'PATCH', path: 'budgets/b1', body: { amount: String(30 * daysInYear(year)), thresholds: [{ pct: 80, basis: 'actual' }, { pct: 100, basis: 'forecast' }], webhook_url: null } }]))
  })

  it('removes a budget only after asking', async () => {
    const sent = serve()
    const user = userEvent.setup()
    render(<BudgetsView tenantId="t1" />)
    await user.click(await screen.findByRole('button', { name: 'Remove budget' }))
    expect(sent).toEqual([])
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove budget' }))
    await waitFor(() => expect(sent).toEqual([{ method: 'POST', path: 'budgets/b1/archive', body: null }]))
  })

  it('turns an amount per day into the year it is stored as, leap years included, and reads it back', () => {
    expect([yearlyAmount(30, 'day', 2026), yearlyAmount(30, 'day', 2028), yearlyAmount(9000, 'year', 2026)]).toEqual(['10950', '10980', '9000'])
    expect(typedAs('10950', 2026)).toEqual({ value: '30', per: 'day' })
    expect(typedAs('365000', 2026)).toEqual({ value: '1000', per: 'day' })
    expect(typedAs('7800', 2026)).toEqual({ value: '7800', per: 'year' })
  })

  it('adds up a month day by day, leaving days not yet billed empty', () => {
    expect(runningTotals(status.series)).toEqual([{ start: `${year}-01-01`, budget: '10.00', actual: '30.00' }, { start: `${year}-01-02`, budget: '20.00', actual: '' }])
  })

  it('warns when the forecast passes the budget although spend so far is under', () => {
    expect(varianceStatus({ ...status, variance: '-5.00' } as BudgetStatus).text).toBe('On course to go over')
  })
})
