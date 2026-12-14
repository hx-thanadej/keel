import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '../App'
import { tat, mockFetch, operator, tenantRoutes } from './support'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  window.localStorage.clear()
})

const open = (tab: string, query = '') => {
  window.location.hash = `#/t/tat/${tab}${query}`
}
const query = () => new URLSearchParams(window.location.hash.split('?')[1] ?? '')
const feedRows = () => within(screen.getByRole('main')).getAllByRole('listitem')
const titles = () => screen.getAllByRole('article').map((a) => a.querySelector('h3')?.textContent)

// ---------------------------------------------------------------- Findings

const finding = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  kind: 'vulnerability',
  severity: 'high',
  status: 'open',
  title: `Finding ${id}`,
  detail: {},
  first_seen_at: '2026-10-01T12:00:00Z',
  resolution: null,
  ...over,
})

describe('Findings', () => {
  const sample = [
    finding('a', { severity: 'high', first_seen_at: '2026-10-05T00:00:00Z' }),
    finding('b', { severity: 'critical', kind: 'secret', first_seen_at: '2026-10-03T00:00:00Z', due_at: '2026-10-10T00:00:00Z', overdue_at: '2026-10-11T00:00:00Z' }),
    finding('c', { severity: 'high', kind: 'secret', first_seen_at: '2026-10-01T00:00:00Z', due_at: '2026-11-20T00:00:00Z' }),
    finding('d', { severity: 'low', kind: 'rightsizing', first_seen_at: '2026-10-02T00:00:00Z', due_at: '2026-11-01T00:00:00Z' }),
    finding('e', { severity: 'medium', first_seen_at: '2026-10-04T00:00:00Z' }),
    finding('f', { severity: 'medium', kind: 'rightsizing', first_seen_at: '2026-10-06T00:00:00Z' }),
    finding('g', { severity: 'high', kind: 'rightsizing', first_seen_at: '2026-10-07T00:00:00Z', due_at: '2026-10-12T00:00:00Z', overdue_at: '2026-10-13T00:00:00Z' }),
  ]
  const serve = (items: unknown[] = sample) => {
    const calls = mockFetch({
      '/auth/me': operator,
      ...tenantRoutes,
      [`/v1/tenants/${tat}/findings`]: (u: URL) => ({ items: u.searchParams.get('status') === 'resolved' ? [finding('r', { status: 'resolved', resolution: 'patched in 1.2' })] : items }),
    })
    return calls
  }
  const chip = (name: string) => screen.getByRole('button', { name })

  it('shows how many findings each severity has, before the list', async () => {
    open('findings')
    serve()
    render(<App />)
    await screen.findByText('Finding a')
    expect(['All 7', 'Critical 1', 'High 3', 'Medium 2', 'Low 1'].map((n) => chip(n).getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false', 'false', 'false'])
    expect(screen.getByText('7 findings')).toBeTruthy()
  })

  it('a severity chip filters the list, says how many match and clears on a second press', async () => {
    open('findings')
    serve()
    render(<App />)
    await screen.findByText('Finding a')
    const entries = window.history.length
    await userEvent.click(chip('High 3'))
    expect(window.history.length).toBe(entries) // a filter click does not add a Back step
    expect(titles()).toEqual(['Finding a', 'Finding c', 'Finding g'])
    expect(screen.getByText('3 of 7 findings match')).toBeTruthy()
    expect(chip('High 3').getAttribute('aria-pressed')).toBe('true')
    expect(query().get('severity')).toBe('high')
    await userEvent.click(chip('High 3'))
    expect(screen.getByText('7 findings')).toBeTruthy()
    expect(query().has('severity')).toBe(false)
  })

  it('chip counts follow the other filters, so the numbers always add up', async () => {
    open('findings')
    serve()
    render(<App />)
    await screen.findByText('Finding a')
    await userEvent.selectOptions(screen.getByLabelText('Kind'), 'secret')
    expect(['All 2', 'Critical 1', 'High 1', 'Medium 0', 'Low 0'].every((n) => screen.queryByRole('button', { name: n }))).toBe(true)
    await userEvent.click(screen.getByLabelText('Overdue only'))
    expect(titles()).toEqual(['Finding b'])
    expect(screen.getByText('1 of 7 findings match')).toBeTruthy()
    await userEvent.click(chip('High 0'))
    expect(screen.getByText(/No findings match/)).toBeTruthy()
  })

  it('sorts by severity, age or due date and keeps equal items in the server order', async () => {
    open('findings')
    serve()
    render(<App />)
    await screen.findByText('Finding a')
    expect(titles()).toEqual(['Finding b', 'Finding a', 'Finding c', 'Finding g', 'Finding e', 'Finding f', 'Finding d'])
    await userEvent.selectOptions(screen.getByLabelText('Sort by'), 'age')
    expect(titles()).toEqual(['Finding c', 'Finding d', 'Finding b', 'Finding e', 'Finding a', 'Finding f', 'Finding g'])
    await userEvent.selectOptions(screen.getByLabelText('Sort by'), 'due')
    expect(titles()).toEqual(['Finding b', 'Finding g', 'Finding d', 'Finding c', 'Finding a', 'Finding e', 'Finding f'])
    expect(query().get('sort')).toBe('due')
  })

  it('restores every control from the address, so a reload or a shared link shows the same view', async () => {
    open('findings', '?severity=high&kind=rightsizing&sort=age&overdue=1')
    serve()
    const first = render(<App />)
    await screen.findByText('Finding g')
    expect(titles()).toEqual(['Finding g'])
    expect((screen.getByLabelText('Kind') as HTMLSelectElement).value).toBe('rightsizing')
    expect((screen.getByLabelText('Sort by') as HTMLSelectElement).value).toBe('age')
    expect((screen.getByLabelText('Overdue only') as HTMLInputElement).checked).toBe(true)
    expect(chip('High 1').getAttribute('aria-pressed')).toBe('true')
    first.unmount()
    render(<App />)
    await screen.findByText('Finding g')
    expect(titles()).toEqual(['Finding g'])
  })

  it('ignores a value in the address it does not know instead of showing nothing', async () => {
    open('findings', '?severity=banana&sort=sideways&page=-4&kind=')
    serve()
    render(<App />)
    await screen.findByText('Finding a')
    expect(titles()).toHaveLength(7)
  })

  it('works from the keyboard: a chip toggles on Enter, and the pager moves on Space', async () => {
    open('findings')
    serve(Array.from({ length: 45 }, (_, i) => finding(`k${i}`, { severity: i % 3 === 0 ? 'critical' : 'low' })))
    render(<App />)
    await screen.findByText('Finding k0')
    chip('Critical 15').focus()
    await userEvent.keyboard('{Enter}')
    expect(chip('Critical 15').getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText('15 of 45 findings match')).toBeTruthy()
    await userEvent.keyboard('{Enter}')
    expect(chip('All 45').getAttribute('aria-pressed')).toBe('true')
    const next = screen.getByRole('button', { name: 'Next page' })
    next.focus()
    await userEvent.keyboard(' ')
    expect(screen.getByText('Page 2 of 3')).toBeTruthy()
    expect(query().get('page')).toBe('2')
  })

  it('says which filters hid everything and clears them in one press', async () => {
    open('findings', '?severity=low&overdue=1')
    serve()
    render(<App />)
    const note = await screen.findByText(/No findings match/)
    expect(note.textContent).toMatch(/Low severity/)
    expect(note.textContent).toMatch(/overdue/i)
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(titles()).toHaveLength(7)
    expect(window.location.hash).toBe('#/t/tat/findings')
  })

  it('pages a 2,000-finding list at 20 rows and returns to page 1 when a filter changes', async () => {
    open('findings')
    serve(Array.from({ length: 2000 }, (_, i) => finding(`n${i}`, { severity: (['critical', 'high', 'medium', 'low'] as const)[i % 4] })))
    const started = performance.now()
    render(<App />)
    await screen.findByText('Finding n0')
    expect(performance.now() - started).toBeLessThan(2000)
    expect(titles()).toHaveLength(20)
    expect(screen.getByText('2000 findings')).toBeTruthy()
    expect(screen.getByText('Showing 1–20 of 2000')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Next page' }))
    await userEvent.click(screen.getByRole('button', { name: 'Next page' }))
    expect(screen.getByText('Showing 41–60 of 2000')).toBeTruthy()
    await userEvent.click(chip('Low 500'))
    expect(screen.getByText('Showing 1–20 of 500')).toBeTruthy()
    expect(query().has('page')).toBe(false)
    expect(document.querySelectorAll('article').length).toBeLessThanOrEqual(20)
  })

  it('shows resolved findings with their reason when asked, read from the server', async () => {
    open('findings', '?status=resolved')
    const calls = serve()
    render(<App />)
    const card = (await screen.findByText('Finding r')).closest('article') as HTMLElement
    expect(within(card).getByText(/Resolved: patched in 1.2/)).toBeTruthy()
    expect(within(card).queryByRole('button', { name: /Resolve/ })).toBeNull()
    expect(calls.some((c) => c.includes('findings?status=resolved'))).toBe(true)
  })

  it('still pins a linked finding that the current page does not show', async () => {
    open('findings', '?finding=zz')
    mockFetch({
      '/auth/me': operator,
      ...tenantRoutes,
      [`/v1/tenants/${tat}/findings`]: { items: [finding('a')] },
      [`/v1/tenants/${tat}/findings/zz`]: finding('zz', { title: 'The linked one' }),
    })
    render(<App />)
    expect(await screen.findByText('The linked one')).toBeTruthy()
    expect(titles()).toEqual(['The linked one', 'Finding a'])
  })

  it('moves to the page that holds a linked finding', async () => {
    open('findings', '?finding=n45')
    serve(Array.from({ length: 60 }, (_, i) => finding(`n${i}`, { severity: 'low' })))
    render(<App />)
    const card = (await screen.findByText('Finding n45')).closest('article') as HTMLElement
    await waitFor(() => expect(document.activeElement).toBe(card))
    expect(screen.getByText('Page 3 of 3')).toBeTruthy()
  })
})

// ---------------------------------------------------------------- Delivery

describe('Delivery', () => {
  const rel = (id: string, service: string, n: number) => ({ id, service_id: service, version: `1.${n}.0`, images: [{ name: `ccr/${service}`, digest: `sha256:${id}` }], created_at: `2026-10-${String(n).padStart(2, '0')}T00:00:00Z` })
  const releases = [
    // newest first, as the API returns them
    ...Array.from({ length: 14 }, (_, i) => rel(`api${14 - i}`, 's-api', 14 - i)),
    rel('web2', 's-web', 20),
    rel('web1', 's-web', 3),
    rel('job1', 's-job', 9),
  ]
  const services = [
    { id: 's-api', project_id: 'p1', slug: 'crm-api', name: 'CRM API', repository: '', template: 'go' },
    { id: 's-web', project_id: 'p1', slug: 'crm-web', name: 'CRM Web', repository: '', template: 'go' },
    { id: 's-job', project_id: 'p1', slug: 'crm-jobs', name: 'CRM Jobs', repository: '', template: 'go' },
  ]
  const pending = (id: string, release: string) => ({ id, release_id: release, environment_id: 'e1', state: 'pending_approval', decision: { allow: true, reasons: [], needs_approval: true, policy: 'keel-promotion@1' }, pr_url: null, error: null, requested_by: 'user:eng@harmonyx.co', requested_at: '2026-10-02T00:00:00Z' })
  const routes = (promotions: unknown[] = [], flows: unknown[] = []) => ({
    '/auth/me': operator,
    ...tenantRoutes,
    [`/v1/tenants/${tat}/projects`]: { items: [{ id: 'p1', team_id: 't', name: 'CRM', slug: 'crm' }] },
    [`/v1/tenants/${tat}/projects/p1/environments`]: { items: [{ id: 'e1', project_id: 'p1', name: 'Production' }] },
    [`/v1/tenants/${tat}/services`]: { items: services },
    [`/v1/tenants/${tat}/releases`]: { items: releases },
    [`/v1/tenants/${tat}/promotions`]: { items: promotions },
    [`/v1/tenants/${tat}/flows`]: { items: flows },
  })
  const group = (name: string) => screen.getByRole('region', { name })

  it('shows the newest release of each service and folds the rest behind a count', async () => {
    open('delivery')
    mockFetch(routes())
    render(<App />)
    await screen.findByText('CRM API 1.14.0')
    expect(within(group('CRM API')).getByText('13 older releases')).toBeTruthy()
    expect(within(group('CRM Web')).getByText('1 older release')).toBeTruthy()
    expect(within(group('CRM Jobs')).queryByText(/older release/)).toBeNull()
    // the folded releases are not on the page at all
    expect(screen.queryByText('CRM API 1.13.0')).toBeNull()
    expect(document.querySelectorAll('article').length).toBe(3)
  })

  it('opens older releases on request, ten at a time', async () => {
    open('delivery')
    mockFetch(routes())
    render(<App />)
    await screen.findByText('CRM API 1.14.0')
    await userEvent.click(within(group('CRM API')).getByText('13 older releases'))
    expect(screen.getByText('CRM API 1.13.0')).toBeTruthy()
    expect(screen.getByText('CRM API 1.4.0')).toBeTruthy()
    expect(screen.queryByText('CRM API 1.3.0')).toBeNull()
    await userEvent.click(within(group('CRM API')).getByRole('button', { name: 'Show 3 more' }))
    expect(screen.getByText('CRM API 1.1.0')).toBeTruthy()
    await userEvent.click(within(group('CRM API')).getByText('13 older releases'))
    expect(screen.queryByText('CRM API 1.13.0')).toBeNull()
  })

  it('opens the older releases from the keyboard', async () => {
    open('delivery')
    mockFetch(routes())
    render(<App />)
    await screen.findByText('CRM API 1.14.0')
    const summary = within(group('CRM API')).getByText('13 older releases')
    expect(summary.closest('summary')).toBeTruthy()
    // a <summary> is focusable and a browser turns Enter and Space into a click on it
    summary.closest('summary')!.focus()
    expect(document.activeElement).toBe(summary.closest('summary'))
  })

  it('puts approvals that are waiting first and sorts their service to the top', async () => {
    open('delivery')
    mockFetch(routes([pending('pr1', 'job1')]))
    render(<App />)
    await screen.findByText('CRM API 1.14.0')
    const awaiting = screen.getByRole('heading', { name: 'Awaiting approval' })
    const releasesHeading = screen.getByRole('heading', { name: 'Releases' })
    expect(awaiting.compareDocumentPosition(releasesHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Approve promotion' })).toBeTruthy()
    const order = screen.getAllByRole('region').map((r) => r.getAttribute('aria-label'))
    expect(order.slice(0, 3)).toEqual(['CRM Jobs', 'CRM Web', 'CRM API'])
    expect(within(group('CRM Jobs')).getByText('1 awaiting approval')).toBeTruthy()
  })

  it('opens with a summary strip of what needs attention', async () => {
    open('delivery')
    mockFetch(routes([pending('pr1', 'job1'), pending('pr2', 'web1')]))
    render(<App />)
    await screen.findByText('CRM API 1.14.0')
    const strip = screen.getByRole('list', { name: 'Delivery summary' })
    expect(within(strip).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['3 services', '17 releases', '2 awaiting approval'])
  })

  it('pages the promotion history instead of listing every one', async () => {
    open('delivery')
    const done = Array.from({ length: 25 }, (_, i) => ({ ...pending(`h${i}`, 'job1'), state: 'merged', requested_at: '2026-10-02T00:00:00Z' }))
    mockFetch(routes(done))
    render(<App />)
    await screen.findByText('CRM API 1.14.0')
    expect(screen.getAllByText(/^crm-jobs 1\.9\.0 →/)).toHaveLength(10)
    await userEvent.click(screen.getByRole('button', { name: 'Next page' }))
    expect(screen.getByText('Page 2 of 3')).toBeTruthy()
    expect(query().get('promotions')).toBe('2')
  })

  it('pages the runs and reads the steps only of the runs on screen', async () => {
    open('delivery')
    const flows = Array.from({ length: 25 }, (_, i) => ({ id: `fl${i}`, kind: 'vend_environment_tencent', subject: 'environment/e1/tencent', state: 'succeeded', error: null, created_by: 'u', created_at: '2026-10-01T00:00:00Z' }))
    const calls = mockFetch(routes([], flows))
    render(<App />)
    await screen.findByText('CRM API 1.14.0')
    expect(screen.getAllByText('Create Tencent account · Production (Tencent)')).toHaveLength(10)
    await waitFor(() => expect(calls.filter((c) => /\/flows\/fl\d+$/.test(c))).toHaveLength(10))
    await userEvent.click(screen.getByRole('button', { name: 'Next page' }))
    expect(screen.getByText('Page 2 of 3')).toBeTruthy()
    await waitFor(() => expect(calls.filter((c) => /\/flows\/fl\d+$/.test(c))).toHaveLength(20))
    expect(query().get('runs')).toBe('2')
  })
})

// ---------------------------------------------------------------- Activity

describe('Activity', () => {
  const row = (seq: number, at: string, over: Record<string, unknown> = {}) => ({
    id: `id-${seq}`,
    seq,
    occurred_at: at,
    type: 'keel.cloud_connection.tested',
    actor_uid: 'user:demo@harmonyx.co',
    operation: 'TestConnection',
    event: { data: { status_id: 1 } },
    ...over,
  })
  const serve = (all: ReturnType<typeof row>[], slow = false) => {
    const urls: URL[] = []
    mockFetch({
      '/auth/me': operator,
      ...tenantRoutes,
      [`/v1/tenants/${tat}/activities`]: async (u: URL) => {
        urls.push(u)
        if (slow) await new Promise((r) => setTimeout(r, 60))
        const before = Number(u.searchParams.get('before') ?? Infinity)
        const type = u.searchParams.get('type')
        return { items: all.filter((r) => r.seq < before && (!type || r.type === type)).slice(0, Number(u.searchParams.get('limit') ?? 50)) }
      },
    })
    return urls
  }
  const many = (n: number) => Array.from({ length: n }, (_, i) => row(n - i, `2026-10-${String(15 - Math.floor(i / 20)).padStart(2, '0')}T12:00:00Z`))

  it('says it is loading rather than that nothing happened', async () => {
    open('activity')
    serve([], true)
    render(<App />)
    expect(await screen.findByText('Loading activity…')).toBeTruthy()
    expect(await screen.findByText('No activity yet.')).toBeTruthy()
  })

  it('starts each day under its own sticky heading', async () => {
    open('activity')
    serve([row(3, '2026-10-15T12:00:00Z'), row(2, '2026-10-15T09:00:00Z'), row(1, '2026-10-14T09:00:00Z')])
    render(<App />)
    const days = await screen.findAllByRole('heading', { level: 3 })
    expect(days.map((d) => d.textContent)).toEqual(['15 Oct 2026', '14 Oct 2026'])
    expect(within(days[0].parentElement as HTMLElement).getAllByRole('listitem')).toHaveLength(2)
  })

  it('keeps the filters in the address and sends them to the server', async () => {
    open('activity', '?type=keel.finding.raised&who=demo%40harmonyx.co&since=2026-10-01')
    const urls = serve([row(1, '2026-10-15T12:00:00Z', { type: 'keel.finding.raised' })])
    render(<App />)
    await waitFor(() => expect(feedRows()).toHaveLength(1))
    expect((screen.getByLabelText('What happened') as HTMLSelectElement).value).toBe('keel.finding.raised')
    expect((screen.getByLabelText('Who') as HTMLInputElement).value).toBe('demo@harmonyx.co')
    const last = urls.at(-1)!
    expect(last.searchParams.get('type')).toBe('keel.finding.raised')
    expect(last.searchParams.get('actor')).toBe('user:demo@harmonyx.co')
    expect(last.searchParams.get('since')).toMatch(/^2026-10-01/)
    await userEvent.selectOptions(screen.getByLabelText('What happened'), '')
    expect(query().has('type')).toBe(false)
    expect(query().get('who')).toBe('demo@harmonyx.co')
  })

  it('loads older events 50 at a time, says how many are shown and moves focus to the first new one', async () => {
    open('activity')
    serve(many(120))
    render(<App />)
    await screen.findByText('Showing the 50 newest events')
    expect(feedRows()).toHaveLength(50)
    await userEvent.click(screen.getByRole('button', { name: 'Show 50 older events' }))
    expect(await screen.findByText('Showing the 100 newest events')).toBeTruthy()
    expect(feedRows()).toHaveLength(100)
    await waitFor(() => expect(document.activeElement).toBe(feedRows()[50]))
    await userEvent.click(screen.getByRole('button', { name: 'Show 50 older events' }))
    expect(await screen.findByText('All 120 events are shown')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /older events/ })).toBeNull()
  })

  it('says which filters hid everything and clears them', async () => {
    open('activity', '?type=keel.finding.raised')
    serve([row(1, '2026-10-15T12:00:00Z')])
    render(<App />)
    const note = await screen.findByText(/No activity matches/)
    expect(note.textContent).toMatch(/Raised a finding/i)
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    await waitFor(() => expect(feedRows()).toHaveLength(1))
    expect(window.location.hash).toBe('#/t/tat/activity')
  })
})

// ---------------------------------------------------------------- Compliance

describe('Compliance', () => {
  const control = (id: string, gap: boolean, framework = 'ISO27001') => ({ id, framework, title: `Control ${id}`, covered_by: [], coverage: [], gap, gap_reason: gap ? 'Outside Keel' : undefined, open_findings: { count: 0, items: [] } })
  const report = (n: number) => ({
    services: 3,
    frameworks: [
      { id: 'ISO27001', name: 'ISO/IEC 27001', controls: n, mapped: n, covered: n - 3, gaps: 3 },
      { id: 'PDPA', name: 'PDPA', controls: 1, mapped: 1, covered: 1, gaps: 0 },
    ],
    controls: [...Array.from({ length: n }, (_, i) => control(`A.${i}`, i < 3)), control('s.1', false, 'PDPA')],
  })
  const serve = (n = 93) =>
    mockFetch({
      '/auth/me': operator,
      ...tenantRoutes,
      [`/v1/tenants/${tat}/controls`]: report(n),
      [`/v1/tenants/${tat}/pdpa`]: { settings: { data_regions: ['th'], legal_hold: '', deletion_enabled: false }, breaches: [], last_retention_run: null },
    })

  it('keeps the header row in view by scrolling the table inside its own labelled region', async () => {
    open('compliance')
    serve()
    render(<App />)
    const region = await screen.findByRole('region', { name: 'Controls table' })
    expect(region.getAttribute('tabindex')).toBe('0')
    expect(region.classList.contains('scroll-table')).toBe(true)
    expect(within(region).getByRole('table')).toBeTruthy()
  })

  it('remembers "gaps only" in the address and for the next visit', async () => {
    open('compliance')
    serve()
    const first = render(<App />)
    await screen.findByText(/ Control A\.50$/)
    await userEvent.click(screen.getByLabelText('Show gaps only'))
    expect(screen.getAllByRole('row')).toHaveLength(1 + 3)
    expect(query().get('gaps')).toBe('1')
    first.unmount()
    // a link with no choice in it falls back to what this person chose last
    open('compliance')
    render(<App />)
    await screen.findByText(/ Control A\.0$/)
    expect((screen.getByLabelText('Show gaps only') as HTMLInputElement).checked).toBe(true)
    expect(screen.queryByText(/ Control A\.50$/)).toBeNull()
    // and a link that says otherwise wins
    cleanup()
    open('compliance', '?gaps=0')
    render(<App />)
    expect(await screen.findByText(/ Control A\.50$/)).toBeTruthy()
    expect((screen.getByLabelText('Show gaps only') as HTMLInputElement).checked).toBe(false)
  })

  it('keeps the chosen framework in the address', async () => {
    open('compliance', '?framework=pdpa')
    serve()
    render(<App />)
    expect(await screen.findByText(/ Control s\.1$/)).toBeTruthy()
    expect((screen.getByLabelText('Framework') as HTMLSelectElement).selectedOptions[0].textContent).toBe('PDPA')
    await userEvent.selectOptions(screen.getByLabelText('Framework'), 'ISO/IEC 27001:2022')
    expect(query().get('framework')).toBeNull()
  })

  it('shows the share of controls covered next to the counts', async () => {
    open('compliance')
    serve()
    render(<App />)
    await screen.findByText(/ Control A\.50$/)
    const bar = screen.getByRole('progressbar', { name: 'Controls covered' })
    expect(bar.getAttribute('aria-valuenow')).toBe('90')
    expect(bar.getAttribute('aria-valuemax')).toBe('93')
  })

  it('says why the table is empty when gaps only hides every control, and clears it', async () => {
    open('compliance', '?framework=pdpa&gaps=1')
    serve()
    render(<App />)
    expect(await screen.findByText(/No gaps in this framework/)).toBeTruthy()
    expect(screen.getByText(/Gaps only is on/)).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(await screen.findByText(/ Control s\.1$/)).toBeTruthy()
  })
})
