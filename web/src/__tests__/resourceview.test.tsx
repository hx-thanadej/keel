import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Breakdown } from '../components/Breakdown'
import { mockFetch, tat } from './support'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const row = (key: string, name?: string) => ({ key, name, service: '', billed: '1.00', effective: '1.00', currency: 'USD' })
const serve = (resources: string[]) =>
  mockFetch({
    [`/v1/tenants/${tat}/costs/breakdown`]: (u: URL) => {
      const by = u.searchParams.get('by')
      return { items: by === 'resource' ? resources.map((k) => row(k)) : by === 'region' ? [row('23', 'Asia Pacific (Bangkok)')] : [row(`top-${by}`)] }
    },
  })
const show = () => render(<Breakdown tenantId={tat} from="2026-12-01" to="2027-01-01" />)
const tab = (name: string) => screen.queryByRole('button', { name })

describe('the ranking card', () => {
  it('offers no Resource view when no spend names a resource', async () => {
    const calls = serve(['(no resource id)'])
    show()
    expect(await screen.findByText('top-service')).toBeTruthy()
    await waitFor(() => expect(calls.some((c) => c.includes('by=resource'))).toBe(true))
    expect(tab('Resource')).toBeNull()
    expect(['Service', 'Subproduct', 'Region', 'Account'].every((n) => tab(n))).toBe(true)
  })

  it('offers it when some spend does, even if the unnamed spend ranks first', async () => {
    serve(['(no resource id)', 'ins-1'])
    show()
    await userEvent.click(await screen.findByRole('button', { name: 'Resource' }))
    expect(await screen.findByText('ins-1')).toBeTruthy()
  })

  it('names a region by its name, not its number', async () => {
    serve([])
    show()
    await userEvent.click(screen.getByRole('button', { name: 'Region' }))
    expect(await screen.findByRole('heading', { name: 'Top regions' })).toBeTruthy()
    expect(await screen.findByText('Asia Pacific (Bangkok)')).toBeTruthy()
  })
})
