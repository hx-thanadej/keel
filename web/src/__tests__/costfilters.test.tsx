import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { CostsView } from '../features/costs/CostsView'
import { apiRange, previousRange, rangeFor } from '../features/costs/costRange'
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
    expect((await screen.findByRole('button', { name: /^Date range/ })).textContent).toContain('2026-11-22 ~ 2026-12-21')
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

describe('the date range picker', () => {
  const field = () => screen.getByRole('button', { name: /^Date range/ })
  const open = async () => {
    serve()
    render(<CostsView tenantId={tat} />)
    await userEvent.click(await screen.findByRole('button', { name: /^Date range/ }))
    return screen.getByRole('dialog', { name: 'Choose a date range' })
  }
  const day = (name: string) => screen.getByRole('button', { name })

  it('shows two months, with the range marked and the days not yet billed greyed out', async () => {
    const dialog = await open()
    expect(within(dialog).getAllByRole('group').map((g) => g.getAttribute('aria-label'))).toEqual(['November 2026', 'December 2026'])
    expect(day('22 November 2026').getAttribute('aria-pressed')).toBe('true')
    expect(day('21 November 2026').getAttribute('aria-pressed')).toBe('false')
    expect((day('22 December 2026') as HTMLButtonElement).disabled).toBe(true)
    expect((within(dialog).getByRole('button', { name: 'Later' }) as HTMLButtonElement).disabled).toBe(true)
    expect(dialog.textContent).toContain('The maximum time span is 12 months.')
  })

  it('takes a first and a last day in either order, then closes', async () => {
    await open()
    await userEvent.click(day('10 December 2026'))
    expect(screen.getByRole('dialog')).toBeTruthy()
    await userEvent.click(day('3 December 2026'))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(field().textContent).toContain('2026-12-03 ~ 2026-12-10')
  })

  it('offers the last 7, 14 and 30 days', async () => {
    await open()
    await userEvent.click(screen.getByRole('button', { name: 'Last 7 days' }))
    expect(field().textContent).toContain('2026-12-15 ~ 2026-12-21')
  })

  it('moves by keyboard, and Escape returns to the field unchanged', async () => {
    await open()
    expect(document.activeElement).toBe(day('21 December 2026'))
    await userEvent.keyboard('{ArrowUp}{ArrowLeft}')
    expect(document.activeElement).toBe(day('13 December 2026'))
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(field())
    expect(field().textContent).toContain('2026-11-22 ~ 2026-12-21')
  })

  it('does not reach further than twelve months from the first day picked', async () => {
    const dialog = await open()
    await userEvent.click(day('5 December 2026'))
    for (let i = 0; i < 12; i++) await userEvent.click(within(dialog).getByRole('button', { name: 'Earlier' }))
    expect((day('5 December 2025') as HTMLButtonElement).disabled).toBe(true)
    expect((day('6 December 2025') as HTMLButtonElement).disabled).toBe(false)
  })

  it('picks months from two years in the monthly view', async () => {
    serve()
    render(<CostsView tenantId={tat} />)
    await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Period' }), 'monthly')
    await userEvent.click(field())
    await userEvent.click(screen.getByRole('button', { name: 'February 2026' }))
    await userEvent.click(screen.getByRole('button', { name: 'April 2026' }))
    expect(field().textContent).toContain('2026-02 ~ 2026-04')
  })
})

describe('pointing at a column', () => {
  const column = (label: string) => document.querySelector(`[data-column="${label}"]`) as Element
  const open = async () => {
    serve()
    render(<CostsView tenantId={tat} />)
    await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Categorize by' }), 'account')
    await screen.findByRole('list', { name: 'Legend' })
  }

  it('shows the day, its total and each category, and hides it on leaving', async () => {
    await open()
    await userEvent.hover(column('2026-12-21'))
    const tip = screen.getByText('Aggregate').closest('[role="status"]') as HTMLElement
    expect(tip.textContent).toBe('2026-12-21Aggregate30.00 USDtat-crm-prod30.00 USD')
    await userEvent.unhover(screen.getByRole('group', { name: /chart/ }))
    expect(screen.queryByText('Aggregate')).toBeNull()
  })

  it('moves along the columns with the arrow keys, and Escape hides it', async () => {
    await open()
    screen.getByRole('group', { name: /chart/ }).focus()
    await userEvent.keyboard('{ArrowRight}')
    expect(screen.getByText('Aggregate').closest('[role="status"]')?.textContent).toContain('2026-12-20')
    await userEvent.keyboard('{End}{ArrowRight}')
    expect(screen.getByText('Aggregate').closest('[role="status"]')?.textContent).toContain('2026-12-21')
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByText('Aggregate')).toBeNull()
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
