import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '../app/App'
import { rememberPage, takeRememberedPage } from '../app/returnTo'
import { member, mockFetch, operator, tenantRoutes } from './support'

const KEY = 'keel.returnTo'
const stored = () => sessionStorage.getItem(KEY)

beforeEach(() => {
  sessionStorage.clear()
  window.location.hash = ''
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  sessionStorage.clear()
  window.location.hash = ''
})

describe('keeping the page across sign-in (#263)', () => {
  it('remembers only an address that names a page, rebuilt from its parts', () => {
    rememberPage('#/t/tat/findings?finding=v2&evil=1')
    expect(JSON.parse(stored() ?? '{}').href).toBe('#/t/tat/findings?finding=v2')
    rememberPage('#/t/tat') // a tenant alone is not a page
    expect(stored()).toBeNull()
    rememberPage('')
    expect(stored()).toBeNull()
  })

  it('gives the page back once, and not after ten minutes', () => {
    rememberPage('#/t/tat/access', 1_000)
    expect(takeRememberedPage('', 2_000)).toBe('#/t/tat/access')
    expect(takeRememberedPage('', 2_000)).toBeNull()
    rememberPage('#/t/tat/access', 1_000)
    expect(takeRememberedPage('', 1_000 + 10 * 60 * 1000 + 1)).toBeNull()
    expect(stored()).toBeNull() // an expired entry is cleared too
  })

  it('does not override an address the person already has', () => {
    rememberPage('#/t/tat/access', 1_000)
    expect(takeRememberedPage('#/t/harmonyx/costs', 2_000)).toBeNull()
  })

  it.each([
    ['an off-site target', { href: '//evil.example/', at: 1_000 }],
    ['a script target', { href: 'javascript:alert(1)', at: 1_000 }],
    ['a page of an unknown shape', { href: '#/t/tat/../../x', at: 1_000 }],
    ['a missing time', { href: '#/t/tat/access' }],
  ])('ignores tampered storage: %s', (_, value) => {
    sessionStorage.setItem(KEY, JSON.stringify(value))
    expect(takeRememberedPage('', 2_000)).toBeNull()
  })

  it('ignores storage that is not JSON', () => {
    sessionStorage.setItem(KEY, '{nope')
    expect(takeRememberedPage('', 2_000)).toBeNull()
  })

  it('carries a deep link through sign-in and opens it afterwards', async () => {
    window.location.hash = '#/t/tat/access'
    mockFetch({ '/auth/me': new Response('{"error":"unauthenticated"}', { status: 401 }) })
    vi.stubGlobal('location', { ...window.location, assign: vi.fn() })
    render(<App />)
    await userEvent.type(await screen.findByLabelText('Organisation'), 'tat')
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect(JSON.parse(stored() ?? '{}').href).toBe('#/t/tat/access')
    cleanup()
    vi.unstubAllGlobals()

    window.location.hash = '' // the identity provider sends the person back to a bare address
    mockFetch({ '/auth/me': operator, ...tenantRoutes })
    render(<App />)
    expect(await screen.findByRole('heading', { level: 1, name: 'TAT' })).toBeTruthy()
    const pages = screen.getByRole('navigation', { name: 'Pages' })
    expect(within(pages).getByRole('link', { current: 'page' }).textContent).toBe('Access')
    expect(window.location.hash).toBe('#/t/tat/access')
    expect(stored()).toBeNull()
  })

  it('falls back to the first tenant and Budgets when the person cannot see the remembered tenant', async () => {
    rememberPage('#/t/nobody/connections')
    mockFetch({ '/auth/me': member, ...tenantRoutes })
    render(<App />)
    expect(await screen.findByRole('heading', { level: 1, name: 'TAT' })).toBeTruthy()
    const pages = screen.getByRole('navigation', { name: 'Pages' })
    expect(within(pages).getByRole('link', { current: 'page' }).textContent).toBe('Budgets')
  })
})
