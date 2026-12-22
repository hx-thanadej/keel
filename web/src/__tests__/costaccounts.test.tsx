import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { CostsView } from '../features/costs/CostsView'
import { mockFetch, tat } from './support'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const accounts = [
  { key: '200048351622', name: 'tat-crm-prod', service: '', billed: '30.00', effective: '30.00', currency: 'USD' },
  { key: '200099999999', service: '', billed: '5.00', effective: '5.00', currency: 'USD' }, // not registered
]
const day = (billed: string) => ({ day: '2026-12-02T00:00:00Z', project_slug: 'tat-crm', environment_name: 'prod', provider: 'tencent', currency: 'USD', billed, effective: billed })

const serve = () =>
  mockFetch({
    [`/v1/tenants/${tat}/costs/breakdown`]: (u: URL) => ({
      items: u.searchParams.get('by') === 'account' ? accounts : [{ key: u.searchParams.get('account') ? 'Only this account' : 'Everything', service: '', billed: '1', effective: '1', currency: 'USD' }],
    }),
    [`/v1/tenants/${tat}/costs/daily`]: (u: URL) => ({ items: [day(u.searchParams.get('account') ? '30.00' : '35.00')] }),
    [`/v1/tenants/${tat}/bill-sync`]: { items: [] },
  })

describe('Costs by sub account', () => {
  it('lists the accounts that spent, and narrows the table, the ranking and the CSV to one', async () => {
    const calls = serve()
    render(<CostsView tenantId={tat} />)
    const select = await screen.findByRole('combobox', { name: 'Account' })
    await within(select).findByRole('option', { name: 'tat-crm-prod (200048351622)' })
    expect(within(select).getByRole('option', { name: '200099999999' })).toBeTruthy()
    expect((await screen.findAllByText('35.00 USD')).length).toBeGreaterThan(0)
    await userEvent.selectOptions(select, '200048351622')
    expect((await screen.findAllByText('30.00 USD')).length).toBeGreaterThan(0)
    expect(await screen.findByText('Only this account')).toBeTruthy()
    await waitFor(() => expect(calls.some((c) => c.includes('/costs/daily') && c.includes('account=200048351622'))).toBe(true))
    expect(screen.getByRole('link', { name: 'Download CSV' }).getAttribute('href')).toContain('account=200048351622')
  })

  it('ranks accounts by name, with the id beside it', async () => {
    serve()
    render(<CostsView tenantId={tat} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Account' }))
    expect(await screen.findByRole('heading', { name: 'Top accounts' })).toBeTruthy()
    const list = screen.getByRole('list')
    expect(await within(list).findByText(/tat-crm-prod/)).toBeTruthy()
    expect(within(list).getByText(/· 200048351622/)).toBeTruthy()
    expect(within(list).getByText('200099999999')).toBeTruthy()
  })
})
