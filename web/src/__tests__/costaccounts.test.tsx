import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { CostsView } from '../CostsView'
import { apiRange, costsCsv, rangeFor } from '../costRange'
import { mockFetch, tat } from './support'

const NOW = new Date('2026-12-22T09:00:00Z')

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const series = (u: URL) => {
  const by = u.searchParams.get('by')
  const months = u.searchParams.get('granularity') === 'month'
  const periods = months ? ['2026-11', '2026-12'] : ['2026-12-20', '2026-12-21']
  const items =
    by === 'account'
      ? [
          { key: '200048351622', name: 'tat-crm-prod', values: ['20.00', '30.00'], total: '50.00' },
          { key: '200099999999', values: ['5.00', '0.00'], total: '5.00' },
        ]
      : [{ key: '', values: ['25.00', '30.00'], total: '55.00' }]
  return { currency: 'USD', periods, items, totals: ['25.00', '30.00'], total: '55.00' }
}
const serve = () =>
  mockFetch({
    [`/v1/tenants/${tat}/costs/series`]: series,
    [`/v1/tenants/${tat}/costs/breakdown`]: { items: [{ key: '200048351622', name: 'tat-crm-prod', service: '', billed: '50.00', effective: '50.00', currency: 'USD' }] },
    [`/v1/tenants/${tat}/bill-sync`]: { items: [] },
  })
const asked = (calls: string[]) => calls.filter((c) => c.includes('/costs/series?')).map((c) => new URLSearchParams(c.split('?')[1]))
const table = () => screen.getByRole('table', { name: 'Cost by period' })

describe('the cost explorer', () => {
  it('opens on the last 30 days by day, uncategorised, ending yesterday', async () => {
    const calls = serve()
    render(<CostsView tenantId={tat} />)
    expect(await screen.findByRole('table', { name: 'Cost by period' })).toBeTruthy()
    expect((screen.getByLabelText('From') as HTMLInputElement).value).toBe('2026-11-22')
    expect((screen.getByLabelText('To') as HTMLInputElement).value).toBe('2026-12-21')
    const q = asked(calls)[0]
    expect([q.get('from'), q.get('to'), q.get('granularity'), q.get('by')]).toEqual(['2026-11-22', '2026-12-22', 'day', 'none'])
    expect(within(table()).getByRole('rowheader', { name: 'Total cost' })).toBeTruthy()
    expect(within(table()).getAllByRole('columnheader').map((c) => c.textContent)).toEqual(['Cost', 'Total', '2026-12-20', '2026-12-21'])
  })

  it('categorises by account, with a legend, and filters to one', async () => {
    const calls = serve()
    render(<CostsView tenantId={tat} />)
    await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Categorize by' }), 'account')
    expect(await within(await screen.findByRole('list', { name: 'Legend' })).findByText('tat-crm-prod (200048351622)')).toBeTruthy()
    expect(within(table()).getByRole('rowheader', { name: '200099999999' })).toBeTruthy()
    expect(within(table()).getByRole('rowheader', { name: 'All' })).toBeTruthy()
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Account' }), '200048351622')
    await waitFor(() => expect(asked(calls).some((q) => q.get('account') === '200048351622' && q.get('by') === 'account')).toBe(true))
  })

  it('shows months, and compares them with the change', async () => {
    const calls = serve()
    render(<CostsView tenantId={tat} />)
    const period = await screen.findByRole('combobox', { name: 'Period' })
    await userEvent.selectOptions(period, 'monthly')
    await waitFor(() => expect(asked(calls).some((q) => q.get('granularity') === 'month' && q.get('from') === '2026-07-01' && q.get('to') === '2027-01-01')).toBe(true))
    await userEvent.selectOptions(period, 'compare')
    await waitFor(() => expect(within(table()).getAllByRole('columnheader').map((c) => c.textContent)).toEqual(['Cost', '2026-11', '2026-12', 'Change']))
    expect(within(table()).getByText('+20%')).toBeTruthy()
  })

  it('refuses a range that runs backwards without asking the server', async () => {
    const calls = serve()
    render(<CostsView tenantId={tat} />)
    await screen.findByRole('table', { name: 'Cost by period' })
    const before = asked(calls).length
    const from = screen.getByLabelText('From') as HTMLInputElement
    from.removeAttribute('max')
    const { fireEvent } = await import('@testing-library/react')
    fireEvent.change(from, { target: { value: '2026-12-25' } })
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(asked(calls)).toHaveLength(before)
  })
})

describe('ranges and the CSV', () => {
  it('ends days yesterday and turns the last day or month shown into the first left out', () => {
    expect(rangeFor('daily', new Date('2026-03-01T00:00:00Z'))).toEqual({ from: '2026-01-30', to: '2026-02-28' })
    expect(rangeFor('monthly', NOW)).toEqual({ from: '2026-07', to: '2026-12' })
    expect(rangeFor('compare', new Date('2027-01-05T00:00:00Z'))).toEqual({ from: '2026-12', to: '2027-01' })
    expect(apiRange('daily', { from: '2026-12-01', to: '2026-12-31' })).toEqual({ from: '2026-12-01', to: '2027-01-01' })
    expect(apiRange('compare', { from: '2026-11', to: '2026-12' })).toEqual({ from: '2026-11-01', to: '2027-01-01' })
  })

  it('quotes names and defuses one that a spreadsheet would run', () => {
    const href = costsCsv({ currency: 'USD', periods: ['2026-12'], items: [{ key: 'k', values: ['1.00'], total: '1.00' }], totals: ['1.00'], total: '1.00' }, ['=cmd("x")'])
    expect(decodeURIComponent(href)).toContain(`"'=cmd(""x"")",1.00,1.00`)
  })
})
