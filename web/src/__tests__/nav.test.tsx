/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { vi } from 'vitest'
import App from '../app/App'
import { parseRoute, routeHref } from '../lib/nav'
import { tat, member, findingsEndpoint, mockFetch, operator, pageNames, tenantRoutes } from './support'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

// Vitest drops stylesheets from the page, so the CSS rules are read from the file.
const css = readFileSync('src/index.css', 'utf8')
const pages = () => screen.getByRole('navigation', { name: 'Pages' })
const current = () => within(pages()).getByRole('link', { current: 'page' }).textContent

describe('route in the URL', () => {
  it('writes and reads back tenant, page and finding', () => {
    expect(routeHref({ tenant: 'harmonyx', tab: 'costs' })).toBe('#/t/harmonyx/costs')
    expect(routeHref({ tenant: 'tat', tab: 'findings', finding: 'v2' })).toBe('#/t/tat/findings?finding=v2')
    expect(parseRoute('#/t/tat/findings?finding=v2')).toEqual({ tenant: 'tat', tab: 'findings', finding: 'v2' })
    expect(parseRoute('#/t/tat')).toEqual({ tenant: 'tat' })
  })

  it('ignores anything it does not recognise', () => {
    expect(parseRoute('')).toEqual({})
    expect(parseRoute('#something-else')).toEqual({})
    expect(parseRoute('#/t/tat/not-a-page')).toEqual({ tenant: 'tat' })
  })

  it.each([['#/t/%/budgets'], ['#/t/%E0%A4%A/budgets'], ['#/t/%'], ['#/t/%zz/costs?finding=x'], ['#/t/'], ['#/t'], ['#'], ['#/']])('treats the malformed or empty address %s as a bare one', (hash) => {
    expect(parseRoute(hash)).toEqual({})
  })

  it('treats an extremely long address as bare without throwing', () => {
    expect(parseRoute(`#/t/${'a'.repeat(100_000)}/budgets`)).toMatchObject({ tab: 'budgets' })
    expect(parseRoute(`#/t/${'%'.repeat(100_000)}/budgets`)).toEqual({})
    expect(parseRoute(`#/t/x/budgets?finding=${'%'.repeat(100_000)}`)).toEqual({ tenant: 'x', tab: 'budgets', finding: '%'.repeat(100_000) })
    expect(() => parseRoute(`#${'/'.repeat(100_000)}`)).not.toThrow()
  })

  it('still decodes a valid escaped tenant', () => {
    expect(parseRoute('#/t/a%20b/costs')).toEqual({ tenant: 'a b', tab: 'costs' })
  })

  it('round trips every page', () => {
    for (const name of pageNames) {
      const tab = name === 'Projects' ? 'projects' : (name.toLowerCase() as never)
      expect(parseRoute(routeHref({ tenant: 'x', tab }))).toEqual({ tenant: 'x', tab })
    }
  })
})

describe('grouped navigation', () => {
  it('shows every page once, under Cost, Risk, Delivery and Govern, with no tab strip', async () => {
    mockFetch({ '/auth/me': operator, ...tenantRoutes })
    render(<App />)
    await screen.findByRole('link', { name: 'Budgets' })
    expect(screen.queryByRole('tablist')).toBeNull()
    const groups = within(pages()).getAllByRole('group')
    expect(groups.map((g) => g.getAttribute('aria-label'))).toEqual(['Cost', 'Risk', 'Delivery', 'Govern'])
    const names = groups.map((g) => within(g).getAllByRole('link').map((a) => a.textContent))
    expect(names).toEqual([['Budgets', 'Costs', 'Savings'], ['Findings', 'Security', 'Compliance'], ['Delivery', 'Insights'], ['Access', 'Projects', 'Activity', 'Connections']])
    expect(names.flat().sort()).toEqual([...pageNames].sort())
  })

  it('leaves Connections out for someone who cannot manage them', async () => {
    mockFetch({ '/auth/me': member, ...tenantRoutes })
    render(<App />)
    await screen.findByRole('link', { name: 'Budgets' })
    expect(within(pages()).getAllByRole('link')).toHaveLength(pageNames.length - 1)
    expect(screen.queryByRole('link', { name: 'Connections' })).toBeNull()
  })

  it('marks the current page without relying on colour', async () => {
    mockFetch({ '/auth/me': operator, ...tenantRoutes })
    render(<App />)
    await screen.findByRole('link', { name: 'Budgets' })
    expect(current()).toBe('Budgets')
    await userEvent.click(screen.getByRole('link', { name: 'Savings' }))
    await waitFor(() => expect(current()).toBe('Savings'))
    expect(within(pages()).getAllByRole('link', { current: 'page' })).toHaveLength(1)
  })
})

describe('page in the URL', () => {
  it('puts the tenant and page in the address and keeps them on reload', async () => {
    mockFetch({ '/auth/me': operator, ...tenantRoutes })
    render(<App />)
    await userEvent.click(await screen.findByRole('link', { name: 'Costs' }))
    expect(window.location.hash).toBe('#/t/harmonyx/costs')
    await userEvent.click(screen.getByRole('link', { name: 'TAT' }))
    expect(window.location.hash).toBe('#/t/tat/costs')
    expect(await screen.findByRole('heading', { level: 1, name: 'TAT' })).toBeTruthy()

    cleanup() // a reload: same address, fresh app
    render(<App />)
    expect(await screen.findByRole('heading', { level: 1, name: 'TAT' })).toBeTruthy()
    expect(current()).toBe('Costs')
  })

  it('opens the page a shared link names', async () => {
    window.location.hash = '#/t/tat/access'
    mockFetch({ '/auth/me': operator, ...tenantRoutes })
    render(<App />)
    expect(await screen.findByRole('heading', { level: 1, name: 'TAT' })).toBeTruthy()
    expect(current()).toBe('Access')
  })

  it('falls back to the first tenant and Budgets for a link it cannot use', async () => {
    window.location.hash = '#/t/nobody/connections'
    mockFetch({ '/auth/me': member, ...tenantRoutes })
    render(<App />)
    expect(await screen.findByRole('heading', { level: 1, name: 'TAT' })).toBeTruthy()
    expect(current()).toBe('Budgets')
  })

  it.each([['#/t/%/budgets'], ['#/t/%E0%A4%A/budgets']])('shows the first tenant and Budgets, not a blank page, for %s', async (hash) => {
    window.location.hash = hash
    mockFetch({ '/auth/me': operator, ...tenantRoutes })
    render(<App />)
    expect(await screen.findByRole('heading', { level: 1, name: 'HarmonyX' })).toBeTruthy()
    expect(current()).toBe('Budgets')
  })

  it('makes the browser Back button return to the previous page', async () => {
    mockFetch({ '/auth/me': operator, ...tenantRoutes })
    render(<App />)
    await userEvent.click(await screen.findByRole('link', { name: 'Costs' }))
    await userEvent.click(screen.getByRole('link', { name: 'Findings' }))
    await waitFor(() => expect(current()).toBe('Findings'))
    window.history.back()
    await waitFor(() => expect(current()).toBe('Costs'))
  })

  it('keeps the finding in the address when Compliance jumps to it', async () => {
    window.location.hash = '#/t/tat/findings?finding=v2'
    mockFetch({
      '/auth/me': operator,
      ...tenantRoutes,
      [`/v1/tenants/${tat}/findings`]: (u: URL) => findingsEndpoint([
          { id: 'v1', kind: 'vulnerability', severity: 'critical', status: 'open', title: 'CVE-1 in openssl', detail: {}, first_seen_at: '2026-10-01T00:00:00Z', resolution: null },
          { id: 'v2', kind: 'vulnerability', severity: 'high', status: 'open', title: 'SQL injection in crm-api', detail: {}, first_seen_at: '2026-10-01T00:00:00Z', resolution: null },
        ])(u),
      [`/v1/tenants/${tat}/findings/v2`]: { id: 'v2', kind: 'vulnerability', severity: 'high', status: 'open', title: 'SQL injection in crm-api', detail: {}, first_seen_at: '2026-10-01T00:00:00Z', resolution: null },
    })
    render(<App />)
    const card = (await screen.findByText('SQL injection in crm-api')).closest('article') as HTMLElement
    await waitFor(() => expect(document.activeElement).toBe(card))
    expect(current()).toBe('Findings')
  })
})

describe('keyboard', () => {
  it('reaches every page link with Tab, in reading order, and opens one with Enter', async () => {
    mockFetch({ '/auth/me': operator, ...tenantRoutes })
    render(<App />)
    await screen.findByRole('link', { name: 'Budgets' })
    const links = within(pages()).getAllByRole('link')
    for (const a of links) expect(a.getAttribute('tabindex')).not.toBe('-1')
    const costs = screen.getByRole('link', { name: 'Costs' })
    costs.focus()
    await userEvent.keyboard('{Tab}')
    expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Savings' }))
    await userEvent.keyboard('{Shift>}{Tab}{Tab}{/Shift}')
    expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Budgets' }))
    await userEvent.keyboard('{Tab}{Enter}')
    await waitFor(() => expect(current()).toBe('Costs'))
    expect(window.location.hash).toBe('#/t/harmonyx/costs')
  })

  it('lets a keyboard user skip the navigation', async () => {
    mockFetch({ '/auth/me': operator, ...tenantRoutes })
    render(<App />)
    await screen.findByRole('link', { name: 'Budgets' })
    await userEvent.keyboard('{Tab}')
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Skip to page content' }))
    await userEvent.keyboard('{Enter}')
    expect(document.activeElement).toBe(screen.getByRole('main'))
  })
})

describe('small screens (375 px)', () => {
  it('keeps every page behind a Menu button that opens, closes with Escape, and closes after a choice', async () => {
    mockFetch({ '/auth/me': operator, ...tenantRoutes })
    render(<App />)
    const menu = await screen.findByRole('button', { name: /^Menu/ })
    expect(menu.textContent).toContain('Budgets')
    expect(menu.getAttribute('aria-expanded')).toBe('false')
    expect(document.getElementById(menu.getAttribute('aria-controls') ?? '')).toBeTruthy()

    await userEvent.click(menu)
    expect(menu.getAttribute('aria-expanded')).toBe('true')
    await userEvent.keyboard('{Escape}')
    expect(menu.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(menu)

    await userEvent.click(menu)
    await userEvent.click(screen.getByRole('link', { name: 'Compliance' }))
    await waitFor(() => expect(menu.getAttribute('aria-expanded')).toBe('false'))
    expect(menu.textContent).toContain('Compliance')
  })

  it('has no horizontally scrolling strip for navigation', () => {
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, sel, body]) => ({ sel: sel.trim(), body }))
    expect(rules.length).toBeGreaterThan(50)
    const scrollers = rules.filter((r) => /overflow(-x)?\s*:\s*(auto|scroll)/.test(r.body)).map((r) => r.sel)
    for (const sel of scrollers) expect(sel).not.toMatch(/nav|sidebar|tablist|\[role='tab'\]|\.shell/)
  })

  it('wraps long labels instead of widening the page', () => {
    expect(css).toMatch(/\.sidebar[^{]*\{[^}]*min-width:\s*0/)
  })
})
