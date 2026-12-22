import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '../app/App'
import { buildSteps, type Facts } from '../app/setup'
import { headingOrderViolations, home, tat, member, mockFetch, operator, tenantRoutes, type Routes } from './support'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const tested = { id: 'c1', provider: 'tencent', name: 'HarmonyX payer', last_test: { at: '2026-12-01T10:00:00Z', ok: true, caller_uin: '1', detail: '' } }
const account = { id: 'a1', environment_id: 'e1', provider: 'tencent', external_id: '2000', name: 'crm-prod', ownership: 'platform', read_only_role: null }
const loadedBill = { provider: 'tencent', billing_account_id: '1', source: 'api', checked_at: '2026-12-01T10:00:00Z', state: 'ok', since: '2026-12-01T10:00:00Z', months: [{ month: '2026-11', state: 'loaded', lines: 40, since: '2026-12-01T10:00:00Z', checked_at: '2026-12-01T10:00:00Z' }] }
const budget = { id: 'b1', project_id: 'p1', name: 'CRM 2026', year: 2026, amount: '1000', provider: 'tencent', thresholds: [] }
const role = { id: 'r1', environment_id: 'e1', team_id: 't1', template: 'read-only', state: 'active', requested_by: 'user:a' }
const release = { id: 'rel1', service_id: 's1', version: '1.0.0', images: [], created_at: '2026-12-01T10:00:00Z' }

const project = { id: 'p1', tenant_id: 't', team_id: 'x', slug: 'crm', name: 'CRM' }
const empty = (t: string): Routes => ({
  [`/v1/tenants/${t}/projects`]: { items: [project] },
  [`/v1/tenants/${t}/projects/p1/environments`]: { items: [] },
  [`/v1/tenants/${t}/cloud-accounts`]: { items: [] },
  [`/v1/tenants/${t}/discovered-accounts`]: { items: [] },
  [`/v1/tenants/${t}/bill-sync`]: { items: [] },
  [`/v1/tenants/${t}/budgets`]: { items: [] },
  [`/v1/tenants/${t}/access/roles`]: { items: [] },
  [`/v1/tenants/${t}/releases`]: { items: [] },
})
const done = (t: string): Routes => ({
  ...empty(t),
  [`/v1/tenants/${t}/cloud-accounts`]: { items: [account] },
  [`/v1/tenants/${t}/discovered-accounts`]: { items: [] },
  [`/v1/tenants/${t}/bill-sync`]: { items: [loadedBill] },
  [`/v1/tenants/${t}/budgets`]: { items: [budget] },
  [`/v1/tenants/${t}/access/roles`]: { items: [role] },
  [`/v1/tenants/${t}/releases`]: { items: [release] },
})

const checklist = () => screen.findByRole('region', { name: 'Getting started' })
const stepNames = (c: HTMLElement) => within(c).getAllByRole('listitem').map((li) => li.querySelector('h3')?.textContent)
const stateOf = (c: HTMLElement, title: string) => (within(c).getByRole('heading', { name: title }).closest('li') as HTMLElement).querySelector('.step-state')?.textContent

describe('Getting started: a tenant that is not set up', () => {
  it('lists every step in order as not done, and points at the first one', async () => {
    mockFetch({ '/auth/me': operator, ...tenantRoutes, '/v1/cloud-connections': { items: [] }, ...empty(home) })
    render(<App />)
    const c = await checklist()
    expect(stepNames(c)).toEqual(['Add a cloud connection and test it', 'Register your cloud accounts', 'Load your first bill', 'Create your first budget', 'Set up access roles', 'Connect your CI'])
    expect(within(c).getAllByText('To do')).toHaveLength(6)
    expect(within(c).getByText('0 of 6 steps done')).toBeTruthy()
    const current = within(c).getAllByRole('listitem').filter((li) => li.getAttribute('aria-current') === 'step')
    expect(current).toHaveLength(1)
    expect(current[0].querySelector('h3')?.textContent).toBe('Add a cloud connection and test it')
    expect(await headingOrderViolations()).toEqual([])
    for (const li of within(c).getAllByRole('listitem')) expect(li.querySelector('.step-why')?.textContent?.length).toBeGreaterThan(10)
  })

  it('sends each step to the screen where it is done', async () => {
    mockFetch({ '/auth/me': operator, ...tenantRoutes, '/v1/cloud-connections': { items: [] }, ...empty(home) })
    render(<App />)
    const c = await checklist()
    const hrefs = within(c).getAllByRole('link').map((a) => a.getAttribute('href'))
    expect(hrefs).toEqual(['#/t/harmonyx/connections', '#/t/harmonyx/projects', '#/t/harmonyx/costs', '#/t/harmonyx/budgets', '#/t/harmonyx/access', '#/t/harmonyx/delivery'])
  })

  it('sends the budget step to Projects while there is no project to budget for', async () => {
    mockFetch({ '/auth/me': operator, ...tenantRoutes, '/v1/cloud-connections': { items: [] }, ...empty(home), [`/v1/tenants/${home}/projects`]: { items: [] } })
    render(<App />)
    const c = await checklist()
    const link = within(within(c).getByRole('heading', { name: 'Create your first budget' }).closest('li') as HTMLElement).getByRole('link')
    expect(link.getAttribute('href')).toBe('#/t/harmonyx/projects')
    expect(within(c).getByText(/It needs a project first/)).toBeTruthy()
  })

  it('gives only the next step the main button', async () => {
    mockFetch({ '/auth/me': operator, ...tenantRoutes, '/v1/cloud-connections': { items: [] }, ...empty(home) })
    render(<App />)
    const c = await checklist()
    const links = within(c).getAllByRole('link')
    expect(links.filter((a) => a.classList.contains('primary'))).toEqual([links[0]])
  })

  it('marks done steps in words and moves the highlight on', async () => {
    mockFetch({
      '/auth/me': operator,
      ...tenantRoutes,
      '/v1/cloud-connections': { items: [tested] },
      ...empty(home),
      [`/v1/tenants/${home}/cloud-accounts`]: { items: [account] },
      [`/v1/tenants/${home}/bill-sync`]: { items: [loadedBill] },
    })
    render(<App />)
    const c = await checklist()
    expect(stateOf(c, 'Add a cloud connection and test it')).toBe('Done')
    expect(stateOf(c, 'Register your cloud accounts')).toBe('Done')
    expect(stateOf(c, 'Load your first bill')).toBe('Done')
    expect(stateOf(c, 'Create your first budget')).toBe('To do')
    expect(within(c).getByText('3 of 6 steps done')).toBeTruthy()
    const current = within(c).getAllByRole('listitem').find((li) => li.getAttribute('aria-current') === 'step')
    expect(current?.querySelector('h3')?.textContent).toBe('Create your first budget')
  })

  it('says why the connection step is still open', async () => {
    const connections = (c: unknown) => mockFetch({ '/auth/me': operator, ...tenantRoutes, '/v1/cloud-connections': { items: c }, ...empty(home) })
    connections([{ ...tested, last_test: null }])
    render(<App />)
    let c = await checklist()
    expect(within(c).getByText('Added, but not tested yet.')).toBeTruthy()
    cleanup()
    connections([{ ...tested, last_test: { at: '2026-12-01T10:00:00Z', ok: false, caller_uin: '', detail: 'AuthFailure' } }])
    render(<App />)
    c = await checklist()
    expect(within(c).getByText('The last test failed.')).toBeTruthy()
  })

  it('says when accounts are found but not registered yet', async () => {
    mockFetch({
      '/auth/me': operator,
      ...tenantRoutes,
      '/v1/cloud-connections': { items: [tested] },
      ...empty(home),
      [`/v1/tenants/${home}/discovered-accounts`]: { items: [{ provider: 'tencent', external_id: '1', name: 'a', parent: '', first_seen_at: '', last_seen_at: '', registered: false }, { provider: 'tencent', external_id: '2', name: 'b', parent: '', first_seen_at: '', last_seen_at: '', registered: true }] },
    })
    render(<App />)
    const c = await checklist()
    expect(within(c).getByText('Keel found 1 account waiting to be registered.')).toBeTruthy()
  })

  it('does not count an account that is not in an environment as registered', async () => {
    mockFetch({ '/auth/me': operator, ...tenantRoutes, '/v1/cloud-connections': { items: [tested] }, ...empty(home), [`/v1/tenants/${home}/cloud-accounts`]: { items: [{ ...account, environment_id: null }] } })
    render(<App />)
    expect(stateOf(await checklist(), 'Register your cloud accounts')).toBe('To do')
  })

  it('does not count a bill that found nothing as loaded', async () => {
    const none = { ...loadedBill, state: 'empty', months: [{ ...loadedBill.months[0], state: 'empty', lines: 0 }] }
    mockFetch({ '/auth/me': operator, ...tenantRoutes, '/v1/cloud-connections': { items: [tested] }, ...empty(home), [`/v1/tenants/${home}/bill-sync`]: { items: [none] } })
    render(<App />)
    expect(stateOf(await checklist(), 'Load your first bill')).toBe('To do')
  })

  it('counts an access role only once it is active', async () => {
    mockFetch({ '/auth/me': operator, ...tenantRoutes, '/v1/cloud-connections': { items: [tested] }, ...empty(home), [`/v1/tenants/${home}/access/roles`]: { items: [{ ...role, state: 'requested' }] } })
    render(<App />)
    const c = await checklist()
    expect(stateOf(c, 'Set up access roles')).toBe('To do')
    expect(within(c).getByText('A role is waiting for approval.')).toBeTruthy()
  })
})

describe('Getting started: who sees which steps', () => {
  it('leaves out the connection step on a client tenant', async () => {
    mockFetch({ '/auth/me': operator, ...tenantRoutes, '/v1/cloud-connections': { items: [] }, ...empty(tat) })
    window.location.hash = '#/t/tat/budgets'
    render(<App />)
    const c = await checklist()
    expect(stepNames(c)[0]).toBe('Register your cloud accounts')
    expect(within(c).getByText('0 of 5 steps done')).toBeTruthy()
  })

  it('leaves out a step the person is not allowed to look at, instead of calling it not done', async () => {
    const routes = { '/auth/me': member, ...tenantRoutes, ...empty(tat) } as Routes
    delete routes[`/v1/tenants/${tat}/access/roles`] // answers 403
    mockFetch(routes)
    render(<App />)
    const c = await checklist()
    expect(stepNames(c)).not.toContain('Set up access roles')
    expect(within(c).getByText('0 of 4 steps done')).toBeTruthy()
  })

  it('says so when a step could not be checked, and does not point at it', async () => {
    mockFetch({ '/auth/me': operator, ...tenantRoutes, '/v1/cloud-connections': new Response('{}', { status: 500 }), ...empty(home) })
    render(<App />)
    const c = await checklist()
    expect(stateOf(c, 'Add a cloud connection and test it')).toBe('Could not check')
    const current = within(c).getAllByRole('listitem').find((li) => li.getAttribute('aria-current') === 'step')
    expect(current?.querySelector('h3')?.textContent).toBe('Register your cloud accounts')
  })
})

describe('Getting started: when everything is done', () => {
  it('shrinks to a one-line Setup complete', async () => {
    mockFetch({ '/auth/me': operator, ...tenantRoutes, '/v1/cloud-connections': { items: [tested] }, ...done(home) })
    render(<App />)
    expect(await screen.findByText('Setup complete')).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Getting started' })).toBeNull()
    expect(screen.queryByText(/steps done/)).toBeNull()
  })

  it('keeps the heading order: no step heading sits straight under the page title', async () => {
    mockFetch({ '/auth/me': operator, ...tenantRoutes, '/v1/cloud-connections': { items: [tested] }, ...done(home) })
    render(<App />)
    await screen.findByText('Setup complete')
    expect(await headingOrderViolations()).toEqual([])
    const levels = [...document.querySelectorAll('main h1, main h2, main h3')].map((h) => Number(h.tagName[1]))
    for (let i = 1; i < levels.length; i++) expect(levels[i], `heading ${i} after ${levels[i - 1]}`).toBeLessThanOrEqual(levels[i - 1] + 1)
  })

  it('is not shown on other pages', async () => {
    mockFetch({ '/auth/me': operator, ...tenantRoutes, '/v1/cloud-connections': { items: [] }, ...empty(home) })
    window.location.hash = '#/t/harmonyx/costs'
    render(<App />)
    await screen.findByRole('link', { name: 'Costs' })
    expect(screen.queryByRole('region', { name: 'Getting started' })).toBeNull()
  })
})

describe('buildSteps', () => {
  const ok = <T,>(value: T) => ({ status: 'ok' as const, value })
  const base: Facts = { accounts: ok([]), discovered: ok([]), projects: ok([]), bill: ok([]), budgets: ok([]), roles: ok([]), releases: ok([]) }
  it('has no connection step unless connections were asked for', () => {
    expect(buildSteps(base, 'harmonyx').map((s) => s.id)).toEqual(['accounts', 'bill', 'budget', 'access', 'ci'])
    expect(buildSteps({ ...base, connections: ok([]) }, 'harmonyx').map((s) => s.id)[0]).toBe('connection')
  })
})

describe('Getting started: switching tenant on Budgets', () => {
  const routes = (): Routes => ({ '/auth/me': operator, ...tenantRoutes, '/v1/cloud-connections': { items: [] }, ...empty(home), ...done(tat) })
  const setupNav = () => screen.getByRole('navigation', { name: 'Tenants' })

  it('drops the old tenant checklist and shows the new tenant one, both ways', async () => {
    window.location.hash = '#/t/harmonyx/budgets'
    mockFetch(routes())
    render(<App />)
    expect(within(await checklist()).getByText('0 of 6 steps done')).toBeTruthy()

    await userEvent.click(within(setupNav()).getByRole('link', { name: 'TAT' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'TAT' })).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Getting started' })).toBeNull())
    expect(screen.getAllByText('Setup complete')).toHaveLength(1)

    await userEvent.click(within(setupNav()).getByRole('link', { name: /HarmonyX/ }))
    await waitFor(() => expect(screen.queryByText('Setup complete')).toBeNull())
    expect(screen.getAllByRole('region', { name: 'Getting started' })).toHaveLength(1)
    expect(within(await checklist()).getByText('0 of 6 steps done')).toBeTruthy()
  })
})
