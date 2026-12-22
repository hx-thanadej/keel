import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { SavingsView } from '../features/savings/SavingsView'
import type { Savings } from '../lib/api'
import { mockFetch, tat, tenantRoutes } from './support'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const base: Savings = { currency: 'USD', open: '0.00', accepted: '0.00', applied: '0.00', realised: '0.00', regressions: 0, unconverted: [], items: [] }
const item = (o: Partial<Savings['items'][number]>): Savings['items'][number] => ({
  id: 'r1', resource_id: 'tke/ns/api/app', action: 'resize_requests', project_id: null, recommended: '0.00', realised: null, currency: 'USD', converted_from: null, method: null, regression: null,
  applied_at: '2026-09-15T00:00:00Z', ...o,
})

async function show(data: Savings) {
  mockFetch({ ...tenantRoutes, [`/v1/tenants/${tat}/savings`]: data })
  render(<SavingsView tenantId={tat} />)
  return screen.findByText(/Applied 15 Sept 2026/)
}

describe('Savings states the currency every amount is in', () => {
  it('shows a converted item in the tenant currency and says what it was computed in', async () => {
    const line = await show({ ...base, applied: '281.43', realised: '281.43', items: [item({ recommended: '281.43', realised: '281.43', method: 'estimated', converted_from: 'THB' })] })
    expect(line.textContent).toContain('recommended 281.43 USD/month')
    expect(line.textContent).toContain('realised 281.43 USD/month')
    expect(line.textContent).toContain('converted from THB')
    expect(screen.queryByText(/9,850/)).toBeNull()
  })

  it('shows an item with no exchange rate in its own currency, with a plain notice, and never in the tenant currency', async () => {
    const line = await show({ ...base, unconverted: ['CNY'], items: [item({ recommended: '500.00', realised: '500.00', method: 'estimated', currency: 'CNY' })] })
    expect(line.textContent).toContain('recommended 500.00 CNY/month')
    expect(line.textContent).toContain('realised 500.00 CNY/month')
    expect(line.textContent).toContain('no exchange rate to USD yet')
    expect(line.textContent).not.toMatch(/500\.00 USD/)
    expect(screen.getByText('Advice in CNY has no exchange rate to USD yet, so it is not in these totals.')).toBeTruthy()
  })

  it('names the one currency the totals are in, and has no notice when everything converts', async () => {
    const line = await show({ ...base, items: [item({ recommended: '40.00' })] })
    expect(screen.getByText(/^Totals are in USD, converted at today’s exchange rate\. Each amount is rounded for display, so a total can differ by a cent or two/)).toBeTruthy()
    expect(line.textContent).not.toContain('converted from')
    expect(screen.queryByText(/no exchange rate/)).toBeNull()
  })
})
