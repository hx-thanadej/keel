import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '../app/App'
import { tat, findingsEndpoint, mockFetch, operator, promotionsEndpoint, releasesEndpoint, tenantRoutes } from './support'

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
  const resolved = finding('r', { status: 'resolved', resolution: 'patched in 1.2' })
  const serve = (items: ReturnType<typeof finding>[] = sample, extra: Record<string, unknown> = {}) =>
    mockFetch({ '/auth/me': operator, ...tenantRoutes, [`/v1/tenants/${tat}/findings`]: findingsEndpoint([...items, resolved]), ...extra })
  const chip = (name: string) => screen.getByRole('button', { name })
  const asked = (calls: string[]) => calls.filter((c) => c.includes('/findings?')).map((c) => new URLSearchParams(c.split('?')[1]))

  it('shows how many findings each severity has, before the list', async () => {
    open('findings')
    serve()
    render(<App />)
    await screen.findByText('Finding a')
    expect(['All 7', 'Critical 1', 'High 3', 'Medium 2', 'Low 1'].map((n) => chip(n).getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false', 'false', 'false'])
    expect(screen.getByText('7 findings')).toBeTruthy()
  })

  // The API once sent only the 200 most urgent findings, so with 2,002 open the chips read Medium 0 and Low 0.
  // The counts now come from the server, which counts them all; the page only holds twenty rows.
  it('prints the counts the server sends, not the count of the rows on the page', async () => {
    open('findings')
    const counts = { severity: { critical: 163, high: 384, medium: 812, low: 643 }, kind: { vulnerability: 1500, secret: 502 }, status: { open: 2002, resolved: 150 } }
    const calls = mockFetch({
      '/auth/me': operator,
      ...tenantRoutes,
      [`/v1/tenants/${tat}/findings`]: { items: Array.from({ length: 20 }, (_, i) => finding(`c${i}`, { severity: 'critical' })), total: 2002, limit: 20, offset: 0, counts },
    })
    render(<App />)
    await screen.findByText('Finding c0')
    expect(['All 2,002', 'Critical 163', 'High 384', 'Medium 812', 'Low 643'].every((n) => screen.queryByRole('button', { name: n }))).toBe(true)
    expect(screen.getByText('2,002 findings')).toBeTruthy()
    expect(screen.getByText('Showing 1–20 of 2,002')).toBeTruthy()
    expect(screen.getByText('Page 1 of 101')).toBeTruthy()
    expect(screen.queryByText(/most urgent/)).toBeNull() // nothing is capped, so there is nothing to disclose
    expect(asked(calls)[0].get('limit')).toBe('20')
    expect(screen.getByRole('option', { name: 'Vulnerability (1,500)' })).toBeTruthy()
    expect(screen.getByRole('option', { name: 'Open (2,002)' })).toBeTruthy()
  })

  it('a severity chip asks the server for that severity, says how many match and clears on a second press', async () => {
    open('findings')
    const calls = serve()
    render(<App />)
    await screen.findByText('Finding a')
    const entries = window.history.length
    await userEvent.click(chip('High 3'))
    expect(window.history.length).toBe(entries) // a filter click does not add a Back step
    await waitFor(() => expect(titles()).toEqual(['Finding a', 'Finding c', 'Finding g']))
    expect(asked(calls).at(-1)?.get('severity')).toBe('high')
    expect(screen.getByText('3 findings match')).toBeTruthy()
    expect(chip('High 3').getAttribute('aria-pressed')).toBe('true')
    // the other chips keep their numbers: choosing a severity does not change what the choices next to it would show
    expect(['All 7', 'Critical 1', 'Medium 2', 'Low 1'].every((n) => screen.queryByRole('button', { name: n }))).toBe(true)
    expect(query().get('severity')).toBe('high')
    await userEvent.click(chip('High 3'))
    await screen.findByText('7 findings')
    expect(query().has('severity')).toBe(false)
  })

  it('chip counts follow the other filters, so the numbers always add up', async () => {
    open('findings')
    serve()
    render(<App />)
    await screen.findByText('Finding a')
    await userEvent.selectOptions(screen.getByLabelText('Kind'), 'secret')
    await screen.findByRole('button', { name: 'All 2' })
    expect(['Critical 1', 'High 1', 'Medium 0', 'Low 0'].every((n) => screen.queryByRole('button', { name: n }))).toBe(true)
    await userEvent.click(screen.getByLabelText('Overdue only'))
    await waitFor(() => expect(titles()).toEqual(['Finding b']))
    expect(screen.getByText('1 finding matches')).toBeTruthy()
    await userEvent.click(chip('High 0'))
    expect(await screen.findByText(/No findings match/)).toBeTruthy()
  })

  it('sorts on the server by severity, age or due date and keeps equal items in the server order', async () => {
    open('findings')
    const calls = serve()
    render(<App />)
    await screen.findByText('Finding a')
    expect(titles()).toEqual(['Finding b', 'Finding a', 'Finding c', 'Finding g', 'Finding e', 'Finding f', 'Finding d'])
    await userEvent.selectOptions(screen.getByLabelText('Sort by'), 'age')
    await waitFor(() => expect(titles()).toEqual(['Finding c', 'Finding d', 'Finding b', 'Finding e', 'Finding a', 'Finding f', 'Finding g']))
    await userEvent.selectOptions(screen.getByLabelText('Sort by'), 'due')
    await waitFor(() => expect(titles()).toEqual(['Finding b', 'Finding g', 'Finding d', 'Finding c', 'Finding a', 'Finding e', 'Finding f']))
    expect(query().get('sort')).toBe('due')
    expect(asked(calls).at(-1)?.get('sort')).toBe('due')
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
    const calls = serve()
    render(<App />)
    await screen.findByText('Finding a')
    expect(titles()).toHaveLength(7)
    expect(asked(calls)[0].get('severity')).toBeNull()
  })

  it('works from the keyboard: a chip toggles on Enter, and the pager moves on Space', async () => {
    open('findings')
    serve(Array.from({ length: 45 }, (_, i) => finding(`k${i}`, { severity: i % 3 === 0 ? 'critical' : 'low' })))
    render(<App />)
    await screen.findByText('Finding k0')
    chip('Critical 15').focus()
    await userEvent.keyboard('{Enter}')
    await screen.findByText('15 findings match')
    expect(chip('Critical 15').getAttribute('aria-pressed')).toBe('true')
    await userEvent.keyboard('{Enter}')
    await screen.findByText('45 findings')
    expect(chip('All 45').getAttribute('aria-pressed')).toBe('true')
    const next = screen.getByRole('button', { name: 'Next page' })
    next.focus()
    await userEvent.keyboard(' ')
    expect(await screen.findByText('Page 2 of 3')).toBeTruthy()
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
    await waitFor(() => expect(titles()).toHaveLength(7))
    expect(window.location.hash).toBe('#/t/tat/findings')
  })

  it('pages a 2,000-finding list from the server at 20 rows and returns to page 1 when a filter changes', async () => {
    open('findings')
    const calls = serve(Array.from({ length: 2000 }, (_, i) => finding(`n${i}`, { severity: (['critical', 'high', 'medium', 'low'] as const)[i % 4] })))
    render(<App />)
    await screen.findByText('Finding n0')
    expect(titles()).toHaveLength(20)
    expect(screen.getByText('2,000 findings')).toBeTruthy()
    expect(screen.getByText('Showing 1–20 of 2,000')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Next page' }))
    await screen.findByText('Showing 21–40 of 2,000')
    await userEvent.click(screen.getByRole('button', { name: 'Next page' }))
    await screen.findByText('Showing 41–60 of 2,000')
    expect(asked(calls).at(-1)?.get('offset')).toBe('40')
    await userEvent.click(chip('Low 500'))
    await screen.findByText('Showing 1–20 of 500')
    expect(query().has('page')).toBe(false)
    expect(asked(calls).at(-1)?.get('offset')).toBe('0')
    expect(document.querySelectorAll('article').length).toBeLessThanOrEqual(20)
  })

  it('moves focus to the list heading after Next and Previous, also on the last page where Next goes away', async () => {
    open('findings')
    serve(Array.from({ length: 45 }, (_, i) => finding(`k${i}`)))
    render(<App />)
    await screen.findByText('Finding k0')
    const heading = () => screen.getByRole('heading', { name: '45 findings' })
    await userEvent.click(screen.getByRole('button', { name: 'Next page' }))
    expect(document.activeElement).toBe(heading())
    await screen.findByText('Page 2 of 3')
    screen.getByRole('button', { name: 'Next page' }).focus()
    await userEvent.keyboard('{Enter}')
    await screen.findByText('Page 3 of 3')
    expect((screen.getByRole('button', { name: 'Next page' }) as HTMLButtonElement).disabled).toBe(true)
    expect(document.activeElement).toBe(heading())
    await userEvent.click(screen.getByRole('button', { name: 'Previous page' }))
    expect(document.activeElement).toBe(heading())
  })

  it('shows the last page that exists when the address asks for one past the end', async () => {
    open('findings', '?page=99')
    // The clamped page 3 is fetched after the empty page 99 answers; hold it back so the cards arrive late, as they do on a slow machine.
    const endpoint = findingsEndpoint(Array.from({ length: 45 }, (_, i) => finding(`k${i}`)))
    mockFetch({
      '/auth/me': operator,
      ...tenantRoutes,
      [`/v1/tenants/${tat}/findings`]: async (u: URL) => {
        if (u.searchParams.get('offset') === '40') await new Promise((r) => setTimeout(r, 100))
        return endpoint(u)
      },
    })
    render(<App />)
    await screen.findByText('Page 3 of 3')
    expect(query().get('page')).toBe('3')
    await waitFor(() => expect(titles()).toHaveLength(5))
  })

  it('shows resolved findings with their reason when asked, read from the server', async () => {
    open('findings', '?status=resolved')
    const calls = serve()
    render(<App />)
    const card = (await screen.findByText('Finding r')).closest('article') as HTMLElement
    expect(within(card).getByText(/Resolved: patched in 1.2/)).toBeTruthy()
    expect(within(card).queryByRole('button', { name: /Resolve/ })).toBeNull()
    expect(asked(calls)[0].get('status')).toBe('resolved')
    expect(screen.getByRole('option', { name: 'Resolved (1)' })).toBeTruthy()
  })

  it('pins a linked finding first and puts focus on it, however far down the list it is', async () => {
    open('findings', '?finding=zz')
    serve([finding('a')], { [`/v1/tenants/${tat}/findings/zz`]: finding('zz', { title: 'The linked one' }) })
    render(<App />)
    const card = (await screen.findByText('The linked one')).closest('article') as HTMLElement
    await waitFor(() => expect(document.activeElement).toBe(card))
    expect(titles()).toEqual(['The linked one', 'Finding a'])
  })

  // The two loads race. When the single finding comes back first the card is not on the page yet, so focus has to wait for the list (#267).
  it.each([
    ['the list arrives after the linked finding', 0, 150],
    ['the linked finding arrives after the list', 150, 0],
  ])('puts focus on a linked finding when %s', async (_, linkedDelay, listDelay) => {
    open('findings', '?finding=zz')
    const list = findingsEndpoint([finding('a')]) as (u: URL) => unknown
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
    serve([], {
      [`/v1/tenants/${tat}/findings`]: async (u: URL) => {
        await wait(listDelay)
        return list(u)
      },
      [`/v1/tenants/${tat}/findings/zz`]: async () => {
        await wait(linkedDelay)
        return finding('zz', { title: 'The linked one' })
      },
    })
    render(<App />)
    const card = (await screen.findByText('The linked one')).closest('article') as HTMLElement
    await waitFor(() => expect(document.activeElement).toBe(card))
  })

  // A link can carry both a filter and a finding the filter hides. It used to show the list with no card and no word.
  it('says a linked finding is hidden by the filters, still opens it, and drops the filters on request', async () => {
    open('findings', '?severity=high&finding=zz')
    serve([finding('a')], { [`/v1/tenants/${tat}/findings/zz`]: finding('zz', { title: 'The linked one', severity: 'critical' }) })
    render(<App />)
    const card = (await screen.findByText('The linked one')).closest('article') as HTMLElement
    await waitFor(() => expect(document.activeElement).toBe(card))
    expect(screen.getByText(/This finding is hidden by your filters/)).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    await waitFor(() => expect(screen.queryByText(/hidden by your filters/)).toBeNull())
    expect(query().has('severity')).toBe(false)
    expect(query().get('finding')).toBe('zz')
    expect(screen.getByText('The linked one')).toBeTruthy()
  })

  it('also finds a linked finding that is resolved while the list shows open ones', async () => {
    open('findings', '?finding=zz')
    serve([finding('a')], { [`/v1/tenants/${tat}/findings/zz`]: finding('zz', { title: 'Already fixed', status: 'resolved', resolution: 'patched' }) })
    render(<App />)
    await screen.findByText('Already fixed')
    expect(screen.getByText(/hidden by your filters/)).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    await waitFor(() => expect(query().get('status')).toBe('all'))
    expect(screen.queryByText(/hidden by your filters/)).toBeNull()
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
  const pending = (id: string, release: string) => ({ id, release_id: release, service_id: releases.find((r) => r.id === release)?.service_id ?? '', version: releases.find((r) => r.id === release)?.version ?? '', environment_id: 'e1', state: 'pending_approval', decision: { allow: true, reasons: [], needs_approval: true, policy: 'keel-promotion@1' }, pr_url: null, error: null, requested_by: 'user:eng@harmonyx.co', requested_at: '2026-10-02T00:00:00Z' })
  const routes = (promotions: { state: string; requested_at: string }[] = [], flows: unknown[] = []) => ({
    '/auth/me': operator,
    ...tenantRoutes,
    [`/v1/tenants/${tat}/projects`]: { items: [{ id: 'p1', team_id: 't', name: 'CRM', slug: 'crm' }] },
    [`/v1/tenants/${tat}/projects/p1/environments`]: { items: [{ id: 'e1', project_id: 'p1', name: 'Production' }] },
    [`/v1/tenants/${tat}/services`]: { items: services },
    [`/v1/tenants/${tat}/releases`]: releasesEndpoint(releases),
    [`/v1/tenants/${tat}/promotions`]: promotionsEndpoint(promotions),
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
    expect(await screen.findByText('CRM API 1.13.0')).toBeTruthy()
    expect(screen.getByText('CRM API 1.4.0')).toBeTruthy()
    expect(screen.queryByText('CRM API 1.3.0')).toBeNull()
    await userEvent.click(within(group('CRM API')).getByRole('button', { name: 'Show 3 more' }))
    expect(await screen.findByText('CRM API 1.1.0')).toBeTruthy()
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
    const calls = mockFetch(routes(done))
    render(<App />)
    await screen.findByText('CRM API 1.14.0')
    expect(await screen.findAllByText(/^crm-jobs 1\.9\.0 →/)).toHaveLength(10)
    await userEvent.click(screen.getByRole('button', { name: 'Next page' }))
    expect(await screen.findByText('Page 2 of 3')).toBeTruthy()
    expect(query().get('promotions')).toBe('2')
    expect(calls.some((c) => c.includes('/promotions?limit=10&offset=10'))).toBe(true)
    expect(screen.getAllByText(/^crm-jobs 1\.9\.0 →/)).toHaveLength(10)
  })

  // The API once sent the newest 200 releases and promotions, so a busy tenant read "200 releases" for 336.
  it('prints the true number of releases and of releases per service, not what the first response held', async () => {
    open('delivery')
    const all = releasesEndpoint(releases)
    const calls = mockFetch({
      ...routes(),
      [`/v1/tenants/${tat}/releases`]: (u: URL) => {
        const page = all(u)
        return { ...page, total: 336, by_service: { 's-api': 250, 's-web': 85, 's-job': 1 } }
      },
    })
    render(<App />)
    await screen.findByText('CRM API 1.14.0')
    const strip = screen.getByRole('list', { name: 'Delivery summary' })
    expect(within(strip).getAllByRole('listitem')[1].textContent).toBe('336 releases')
    expect(within(group('CRM API')).getByText('249 older releases')).toBeTruthy()
    expect(within(group('CRM API')).getByText(/250 releases · latest/)).toBeTruthy()
    await userEvent.click(within(group('CRM API')).getByText('249 older releases'))
    await screen.findByText('CRM API 1.13.0')
    expect(calls).toContain(`/v1/tenants/${tat}/releases?service=s-api&limit=10&offset=1`)
    expect(screen.getByRole('button', { name: 'Show 10 more' })).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/200 newest/)
  })

  it('names the service and version of a waiting promotion whose release is not in the newest releases', async () => {
    open('delivery')
    mockFetch({
      ...routes(),
      [`/v1/tenants/${tat}/promotions`]: (u: URL) => ({
        items: u.searchParams.get('state') ? [{ ...pending('old', 'gone'), service_id: 's-job', version: '0.0.1' }] : [],
        total: u.searchParams.get('state') ? 1 : 0,
        counts: { pending_approval: 1 },
        limit: 200,
        offset: 0,
      }),
    })
    render(<App />)
    expect(await screen.findByText('CRM Jobs 0.0.1 → Production')).toBeTruthy()
  })

  it('counts the promotions waiting from the server and says when it shows fewer than there are', async () => {
    open('delivery')
    mockFetch({
      ...routes(),
      [`/v1/tenants/${tat}/promotions`]: (u: URL) => ({
        items: u.searchParams.get('state') ? Array.from({ length: 12 }, (_, i) => pending(`w${i}`, 'job1')) : [],
        total: u.searchParams.get('state') ? 230 : 0,
        counts: { pending_approval: 230 },
        limit: 200,
        offset: 0,
      }),
    })
    render(<App />)
    await screen.findByText('CRM API 1.14.0')
    const strip = screen.getByRole('list', { name: 'Delivery summary' })
    expect(within(strip).getAllByRole('listitem').map((li) => li.textContent)).toContain('230 awaiting approval')
    expect(screen.getByText(/Showing 12 of 230 waiting/)).toBeTruthy()
    expect(screen.getByText('Page 1 of 2')).toBeTruthy()
  })

  it('moves focus to the list heading after Next and Previous on the promotion history', async () => {
    open('delivery')
    const done = Array.from({ length: 25 }, (_, i) => ({ ...pending(`h${i}`, 'job1'), state: 'merged', requested_at: '2026-10-02T00:00:00Z' }))
    mockFetch(routes(done))
    render(<App />)
    await screen.findAllByText(/^crm-jobs 1\.9\.0 →/)
    await userEvent.click(screen.getByRole('button', { name: 'Next page' }))
    await screen.findByText('Page 2 of 3')
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Promotions' }))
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

  // A date input holds a calendar day with no zone. It used to be read as midnight UTC, which is the evening before in Los Angeles.
  it.each([
    ['America/Los_Angeles', '2026-12-31T08:00:00.000Z'],
    ['Asia/Bangkok', '2026-12-30T17:00:00.000Z'],
    ['UTC', '2026-12-31T00:00:00.000Z'],
  ])('reads the Since day as the reader\'s own day in %s', async (zone, startOfDay) => {
    const before = process.env.TZ
    process.env.TZ = zone
    try {
      open('activity', '?since=2026-12-31')
      const urls = serve([])
      render(<App />)
      expect(await screen.findByText(/anything since 31 Dec 2026/)).toBeTruthy()
      expect(urls.at(-1)!.searchParams.get('since')).toBe(startOfDay)
      expect((screen.getByLabelText('Since') as HTMLInputElement).value).toBe('2026-12-31')
    } finally {
      process.env.TZ = before
    }
  })

  it('shows older events 50 at a time, says which ones, and moves focus to the first of the new page', async () => {
    open('activity')
    serve(many(120))
    render(<App />)
    await screen.findByText('Showing the 50 newest events')
    expect(feedRows()).toHaveLength(50)
    await userEvent.click(screen.getByRole('button', { name: 'Show 50 older events' }))
    expect(await screen.findByText('Showing events 51 to 100, newest first')).toBeTruthy()
    await waitFor(() => expect(document.activeElement).toBe(feedRows()[0]))
    expect(feedRows()[0].id).toBe('event-id-70')
    await userEvent.click(screen.getByRole('button', { name: 'Show 50 older events' }))
    expect(await screen.findByText('Showing events 101 to 120, newest first')).toBeTruthy()
    expect(feedRows()).toHaveLength(20)
    expect(screen.queryByRole('button', { name: /older events/ })).toBeNull()
  })

  // Every click used to add 50 rows to the page, so reading 1,227 events left 15,000 elements in the document.
  it('never holds more than one page of events in the document, however far back it is read', async () => {
    open('activity')
    serve(many(1227))
    render(<App />)
    await screen.findByText('Showing the 50 newest events')
    let widest = 0
    for (let i = 0; i < 24; i++) {
      await userEvent.click(screen.getByRole('button', { name: 'Show 50 older events' }))
      await waitFor(() => expect(feedRows()[0].id).toBe(`event-id-${1227 - 50 * (i + 1)}`))
      widest = Math.max(widest, feedRows().length)
    }
    expect(widest).toBe(50)
    expect(screen.getByText('Showing events 1,201 to 1,227, newest first')).toBeTruthy()
    expect(feedRows()).toHaveLength(27)
    // 24 clicks, each re-drawing 50 rows in jsdom: about 3 s alone, and on a busy CI runner it has taken over 5 s (the default).
  }, 30_000)

  it('goes back to newer events, and starts again from the newest when a filter changes', async () => {
    open('activity')
    serve(many(120))
    render(<App />)
    await screen.findByText('Showing the 50 newest events')
    await userEvent.click(screen.getByRole('button', { name: 'Show 50 older events' }))
    await screen.findByText('Showing events 51 to 100, newest first')
    await userEvent.click(screen.getByRole('button', { name: 'Show 50 newer events' }))
    await screen.findByText('Showing the 50 newest events')
    expect(feedRows()[0].id).toBe('event-id-120')
    expect(screen.queryByRole('button', { name: /newer events/ })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Show 50 older events' }))
    await screen.findByText('Showing events 51 to 100, newest first')
    await userEvent.selectOptions(screen.getByLabelText('What happened'), 'keel.cloud_connection.tested')
    await screen.findByText('Showing the 50 newest events')
    expect(screen.queryByRole('button', { name: /newer events/ })).toBeNull()
  })

  it('keeps focus on the page when the last click finds that exactly 50 events were all there was', async () => {
    open('activity')
    serve(many(50))
    render(<App />)
    await screen.findByText('Showing the 50 newest events')
    const older = screen.getByRole('button', { name: 'Show 50 older events' })
    older.focus()
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(screen.queryByRole('button', { name: /older events/ })).toBeNull())
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'All 50 events are shown' }))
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

// ---------------------------------------------------------------- Access

describe('Access standing-access list (#267)', () => {
  const rows = (n: number) => Array.from({ length: n }, (_, i) => finding(`s${i}`, { kind: 'standing_access', severity: 'critical', title: `Standing production access in 100002: CAM user u${i} (standing credentials)` }))
  const serve = (n: number) => {
    const calls = mockFetch({ '/auth/me': operator, ...tenantRoutes, [`/v1/tenants/${tat}/findings`]: findingsEndpoint(rows(n)) })
    return calls
  }

  it('says how many there are when the list is longer than a page, and loads the rest on request', async () => {
    open('access')
    const calls = serve(450)
    render(<App />)
    expect(await screen.findByText(/Showing 200 of 450 standing-access findings/)).toBeTruthy()
    expect(screen.getAllByRole('article')).toHaveLength(200)
    await userEvent.click(screen.getByRole('button', { name: 'Show more' }))
    expect(await screen.findByText(/Showing 400 of 450/)).toBeTruthy()
    expect(calls.some((c) => c.includes('kind=standing_access') && c.includes('offset=200'))).toBe(true)
    await userEvent.click(screen.getByRole('button', { name: 'Show more' }))
    await waitFor(() => expect(screen.queryByText(/standing-access findings\./)).toBeNull())
    expect(screen.getAllByRole('article')).toHaveLength(450)
  })

  it('shows no count line when everything fits', async () => {
    open('access')
    serve(3)
    render(<App />)
    await screen.findByText(/CAM user u0 /)
    expect(screen.queryByText(/Showing/)).toBeNull()
  })
})
