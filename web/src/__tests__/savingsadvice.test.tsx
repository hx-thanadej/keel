import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SavingsView } from '../features/savings/SavingsView'

afterEach(() => (cleanup(), vi.unstubAllGlobals()))

describe('savings screen', () => {
  it('lists the advice waiting for a decision, and never shows an unpriced saving as zero', async () => {
    const rec = { finding_id: 'f', pr_url: null, provider: 'tencent', account_id: '111', environment_id: null, resource_type: 'vm', current: null, recommended: null, currency: 'USD' }
    const answers: Record<string, unknown> = {
      recommendations: { items: [{ ...rec, id: 'a', state: 'open', resource_id: 'ins-idle', action: 'stop', monthly_savings: '36.50', savings_basis: 'list' }, { ...rec, id: 'b', state: 'open', resource_id: 'disk-1', action: 'delete', monthly_savings: '0.00', savings_basis: 'effective' }, { ...rec, id: 'c', state: 'dismissed', resource_id: 'ins-gone', action: 'stop', monthly_savings: '9.00' }] },
      savings: { currency: 'USD', open: '36.50', accepted: '0', applied: '0', realised: '0', regressions: 0, unconverted: [], items: [] },
      projects: { items: [] },
    }
    vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(JSON.stringify(answers[url.split('?')[0].split('/').pop()!] ?? { items: [] }), { headers: { 'Content-Type': 'application/json' } })))
    render(<SavingsView tenantId="t1" />)
    expect(await screen.findByText('Stop idle server ins-idle')).toBeTruthy()
    expect(screen.getByText(/Save about 36.50 USD a month at list price/)).toBeTruthy()
    expect(screen.getByText(/Saving not known/)).toBeTruthy()
    expect(screen.queryByText(/ins-gone/)).toBeNull()
  })
})
