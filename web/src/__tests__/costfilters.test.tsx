import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { CostsView } from '../CostsView'
import { apiRange, previousRange, rangeFor } from '../costRange'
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

const serve = () =>
  mockFetch({
    [`/v1/tenants/${tat}/costs/series`]: (u: URL) => {
      const months = u.searchParams.get('granularity') === 'month'
      const periods = months ? ['2026-11', '2026-12'] : ['2026-12-20', '2026-12-21']
      const items = u.searchParams.get('by') === 'account' ? [{ key: '200048351622', name: 'tat-crm-prod', values: ['20.00', '30.00'], total: '50.00' }] : [{ key: '', values: ['25.00', '30.00'], total: '55.00' }]
      return { currency: 'USD', periods, items, totals: ['25.00', '30.00'], total: '55.00' }
    },
    [`/v1/tenants/${tat}/costs/daily`]: { items: [{ day: '2026-12-20T00:00:00Z', project_slug: 'tat-crm', environment_name: 'prod', provider: 'tencent', currency: 'USD', billed: '54.99', effective: '54.99' }] },
    [`/v1/tenants/${tat}/costs/breakdown`]: { items: [] },
  })
const asked = (calls: string[]) => calls.filter((c) => c.includes('/costs/series?')).map((c) => new URLSearchParams(c.split('?')[1]))

describe('the Costs filters', () => {
  it('opens on the last 30 days, ending yesterday, and shows the server’s exact total', async () => {
    const calls = serve()
    render(<CostsView tenantId={tat} />)
    expect((await screen.findByLabelText<HTMLInputElement>('From')).value).toBe('2026-11-22')
    expect(screen.getByLabelText<HTMLInputElement>('To').value).toBe('2026-12-21')
    const summary = await screen.findByRole('group', { name: 'Summary' })
    expect(await within(summary).findByText('55.00 USD')).toBeTruthy()
    const q = asked(calls)[0]
    expect([q.get('from'), q.get('to'), q.get('granularity'), q.get('by')]).toEqual(['2026-11-22', '2026-12-22', 'day', 'none'])
  })

  it('categorises the chart, with each total written in the legend', async () => {
    serve()
    render(<CostsView tenantId={tat} />)
    await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Categorize by' }), 'account')
    const legend = await screen.findByRole('list', { name: 'Legend' })
    expect(legend.textContent).toBe('tat-crm-prod 50.00 USD')
  })

  it('switches to months and compares them', async () => {
    const calls = serve()
    render(<CostsView tenantId={tat} />)
    const period = await screen.findByRole('combobox', { name: 'Period' })
    await userEvent.selectOptions(period, 'monthly')
    await waitFor(() => expect(asked(calls).some((q) => q.get('granularity') === 'month' && q.get('from') === '2026-07-01' && q.get('to') === '2027-01-01')).toBe(true))
    await userEvent.selectOptions(period, 'compare')
    expect(await screen.findByRole('heading', { name: 'Months compared' })).toBeTruthy()
  })
})

describe('ranges', () => {
  it('ends days yesterday, includes the last day or month, and finds the same length before', () => {
    expect(rangeFor('daily', new Date('2026-03-01T00:00:00Z'))).toEqual({ from: '2026-01-30', to: '2026-02-28' })
    expect(apiRange('daily', { from: '2026-12-01', to: '2026-12-31' })).toEqual({ from: '2026-12-01', to: '2027-01-01' })
    expect(previousRange('daily', { from: '2026-12-11', to: '2026-12-20' })).toEqual({ from: '2026-12-01', to: '2026-12-11' })
    expect(previousRange('monthly', { from: '2026-07', to: '2026-12' })).toEqual({ from: '2026-01-01', to: '2026-07-01' })
    expect(previousRange('compare', { from: '2027-01', to: '2027-02' })).toEqual({ from: '2026-11-01', to: '2027-01-01' })
  })
})
