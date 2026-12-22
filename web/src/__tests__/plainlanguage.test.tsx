import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '../app/App'
import { tat, findingsEndpoint, mockFetch, operator, releasesEndpoint, tenantRoutes } from './support'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const open = (tab: string) => {
  window.location.hash = `#/t/tat/${tab}`
}

const finding = (over: Record<string, unknown>) => ({ id: 'f1', kind: 'vulnerability', severity: 'high', status: 'open', title: 'A finding', detail: {}, first_seen_at: '2026-10-01T12:00:00Z', resolution: null, ...over })

describe('Findings', () => {
  it('names every kind in words, with every underscore replaced', async () => {
    open('findings')
    mockFetch({
      '/auth/me': operator,
      ...tenantRoutes,
      [`/v1/tenants/${tat}/findings`]: findingsEndpoint([
        finding({ id: 'a', kind: 'landing_zone_drift', title: 'Baseline changed' }),
        finding({ id: 'b', kind: 'bill_sync_blocked', severity: 'critical', title: 'Bills stopped' }),
        finding({ id: 'c', kind: 'rightsizing', severity: 'low', title: 'Shrink the node pool', due_at: '2026-11-08T12:00:00Z' }),
      ]),
    })
    render(<App />)
    const drift = (await screen.findByText('Baseline changed')).closest('article') as HTMLElement
    expect(within(drift).getByText(/High · Landing zone drift/)).toBeTruthy()
    expect(within((screen.getByText('Bills stopped').closest('article')) as HTMLElement).getByText(/Critical · Bill sync blocked/)).toBeTruthy()
    expect(screen.getByText(/Low · Rightsizing/)).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/landing zone_drift|sync_blocked/)
  })

  it('writes dates in one format', async () => {
    open('findings')
    mockFetch({ '/auth/me': operator, ...tenantRoutes, [`/v1/tenants/${tat}/findings`]: findingsEndpoint([finding({ due_at: '2026-11-08T12:00:00Z' })]) })
    render(<App />)
    const text = (re: RegExp) => (_: string, el: Element | null) => el?.tagName === 'SPAN' && re.test(el.textContent ?? '')
    expect(await screen.findByText(text(/^Due 8 Nov 2026$/))).toBeTruthy()
    expect(screen.getByText(text(/^First seen 1 Oct 2026, \d\d:\d\d$/))).toBeTruthy()
    expect(screen.getByText('8 Nov 2026').getAttribute('title')).toMatch(/^8 Nov 2026, \d\d:\d\d:\d\d \S+$/)
  })
})

describe('Activity', () => {
  const row = (seq: number, over: Record<string, unknown> = {}) => ({
    id: `id-${seq}`,
    seq,
    occurred_at: '2026-10-15T12:19:39Z',
    type: 'keel.cloud_connection.tested',
    actor_uid: 'user:demo@harmonyx.co',
    operation: 'TestConnection',
    event: { data: { status_id: 1 } },
    ...over,
  })
  const routes = (calls: { types: (string | null)[]; actors: (string | null)[] }) => ({
    '/auth/me': operator,
    ...tenantRoutes,
    [`/v1/tenants/${tat}/activities`]: (u: URL) => {
      calls.types.push(u.searchParams.get('type'))
      calls.actors.push(u.searchParams.get('actor'))
      return {
        items: [
          row(3),
          row(2, { type: 'keel.finding.raised', actor_uid: 'keel:cost-anomaly' }),
          row(1, { type: 'keel.widget.frobnicated', actor_uid: 'user:demo@harmonyx.co' }),
          row(0, { type: 'keel.project.create.denied', actor_uid: 'user:eng@harmonyx.co', event: { data: { status_id: 2, status_detail: 'keel-authz@1: deny', why: { reason: 'onboarding' } } } }),
        ],
      }
    },
  })

  it('reads each row as a sentence and keeps the raw type behind a details link', async () => {
    open('activity')
    mockFetch(routes({ types: [], actors: [] }))
    render(<App />)
    expect(await screen.findByText('demo@harmonyx.co tested the Tencent connection')).toBeTruthy()
    expect(screen.getByText('Keel (cost anomaly) raised a finding')).toBeTruthy()
    expect(screen.getByText('demo@harmonyx.co recorded “widget frobnicated”')).toBeTruthy()
    expect(screen.getByText('eng@harmonyx.co was not allowed to create a project')).toBeTruthy()
    expect(screen.getByText('“onboarding”')).toBeTruthy()
    // The failure says why in words, not as a policy id.
    expect(screen.getByText('Who may do what: deny')).toBeTruthy()
    // The raw type and actor are in the page, but inside a closed disclosure.
    const detail = screen.getAllByText('keel.cloud_connection.tested')[0]
    expect(detail.closest('details')?.hasAttribute('open')).toBe(false)
    expect(screen.queryByText('user:demo@harmonyx.co', { selector: '.what' })).toBeNull()
    // one heading for the day, then each row gives only its time
    expect(screen.getByRole('heading', { name: '15 Oct 2026' })).toBeTruthy()
    expect(screen.getAllByText(/^\d\d:\d\d$/).length).toBe(4)
  })

  it('filters by what happened from a list of plain names, not a typed identifier', async () => {
    open('activity')
    const calls = { types: [] as (string | null)[], actors: [] as (string | null)[] }
    mockFetch(routes(calls))
    render(<App />)
    await screen.findByText('demo@harmonyx.co tested the Tencent connection')
    const select = screen.getByLabelText('What happened') as HTMLSelectElement
    expect(select.tagName).toBe('SELECT')
    expect(within(select).getByRole('option', { name: 'All activity' })).toBeTruthy()
    const group = within(select).getByRole('group', { name: 'Cloud connections' })
    await userEvent.selectOptions(select, within(group).getByRole('option', { name: 'Tested the Tencent connection' }))
    await waitFor(() => expect(calls.types).toContain('keel.cloud_connection.tested'))
    expect(Array.from(select.options).every((o) => !/keel\./.test(o.textContent ?? ''))).toBe(true)
  })

  it('takes an email for the actor without the internal prefix', async () => {
    open('activity')
    const calls = { types: [] as (string | null)[], actors: [] as (string | null)[] }
    mockFetch(routes(calls))
    render(<App />)
    await screen.findByText('demo@harmonyx.co tested the Tencent connection')
    await userEvent.type(screen.getByLabelText('Who'), 'demo@harmonyx.co')
    await waitFor(() => expect(calls.actors).toContain('user:demo@harmonyx.co'))
  })
})

describe('Delivery', () => {
  const digest = 'sha256:' + 'a'.repeat(64)
  const routes = {
    '/auth/me': operator,
    ...tenantRoutes,
    [`/v1/tenants/${tat}/projects`]: { items: [{ id: 'p1', team_id: 't', name: 'TAT CRM', slug: 'tat-crm' }] },
    [`/v1/tenants/${tat}/projects/p1/environments`]: { items: [{ id: 'e1', project_id: 'p1', name: 'Production' }] },
    [`/v1/tenants/${tat}/services`]: { items: [{ id: 's1', project_id: 'p1', slug: 'crm-api', name: 'CRM API', repository: '', template: 'go' }] },
    [`/v1/tenants/${tat}/releases`]: releasesEndpoint([{ id: 'r1', service_id: 's1', version: '1.5.0', images: [{ name: 'ccr/tat/crm-api', digest }], created_at: '2026-10-01T00:00:00Z' }]),
    [`/v1/tenants/${tat}/flows`]: { items: [{ id: 'f1', kind: 'vend_environment_tencent', subject: 'environment/e1/tencent', state: 'failed', error: 'account: quota', created_by: 'u', created_at: '2026-10-01T00:00:00Z' }] },
    [`/v1/tenants/${tat}/releases/r1/preview`]: { allow: false, reasons: ['release is not deployed to dev yet'], needs_approval: false, policy: 'keel-promotion@1' },
  }

  it('names runs by what they do and to what, not by kind and id', async () => {
    open('delivery')
    mockFetch(routes)
    render(<App />)
    expect(await screen.findByText('Create Tencent account · Production (Tencent)')).toBeTruthy()
    expect(screen.getByText('Failed')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/vend_environment|vend environment|environment\/e1/)
  })

  it('shows the image name and keeps the digest for a copy button', async () => {
    open('delivery')
    mockFetch(routes)
    const writeText = vi.fn(async () => undefined)
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    render(<App />)
    expect(await screen.findByText('ccr/tat/crm-api')).toBeTruthy()
    expect(document.body.textContent).not.toContain('sha256:')
    await userEvent.click(screen.getByRole('button', { name: 'Copy digest' }))
    expect(writeText).toHaveBeenCalledWith(digest)
  })

  it('names the policy that blocked a promotion and keeps its id as a tooltip', async () => {
    open('delivery')
    mockFetch(routes)
    render(<App />)
    await userEvent.selectOptions(await screen.findByLabelText('Promote to'), 'e1')
    const blocked = await screen.findByText(/Blocked: release is not deployed to dev yet/)
    expect(blocked.textContent).toContain('Promotion to an environment')
    expect(blocked.textContent).not.toContain('keel-promotion@1')
    expect(blocked.querySelector('[title="keel-promotion@1"]')).toBeTruthy()
  })
})

describe('Compliance', () => {
  it('names policies and counts services, with the id in a tooltip', async () => {
    open('compliance')
    mockFetch({
      '/auth/me': operator,
      ...tenantRoutes,
      [`/v1/tenants/${tat}/controls`]: {
        version: 'keel-controls@3',
        services: 5,
        frameworks: [{ id: 'ISO27001', name: 'ISO/IEC 27001:2022 Annex A', controls: 1, mapped: 1, covered: 1, gaps: 0 }],
        controls: [{ id: '8.8', framework: 'ISO27001', title: 'Technical vulnerabilities', covered_by: ['keel-scans@1'], coverage: [{ name: 'keel-scans@1', point: 'pipeline', covered_services: 5 }, { name: 'keel-sbom@1', point: 'pipeline', covered_services: 1 }], gap: false, open_findings: { count: 0, items: [] } }],
      },
    })
    render(<App />)
    const table = await screen.findByRole('table')
    const cell = within(table).getByText(/Security scans/).closest('td') as HTMLElement
    expect(cell.textContent).toBe('Security scans, 5 services · Software bill of materials, 1 service')
    expect(cell.querySelector('[title="keel-scans@1, enforced in the build pipeline"]')).toBeTruthy()
    expect(table.textContent).not.toMatch(/keel-scans|@pipeline/)
  })
})

describe('Security', () => {
  it('names an exception by what it covers and a VEX status in words', async () => {
    open('security')
    mockFetch({
      '/auth/me': operator,
      ...tenantRoutes,
      [`/v1/tenants/${tat}/services`]: { items: [{ id: 's1', project_id: 'p1', slug: 'crm-api', name: 'CRM API', repository: '', template: '' }] },
      [`/v1/tenants/${tat}/exceptions`]: {
        items: [
          { id: 'x1', fingerprint: 'vuln:CVE-2026-1:', finding_ids: [], reason: 'patch next sprint', state: 'requested', requested_by: 'user:eng@harmonyx.co', decided_by: null, expires_at: '2026-11-08T12:00:00Z' },
          { id: 'x2', fingerprint: '', finding_ids: ['a', 'b'], reason: 'accepted by the board', state: 'approved', requested_by: 'user:eng@harmonyx.co', decided_by: 'u', expires_at: '2026-11-08T12:00:00Z' },
        ],
      },
      [`/v1/tenants/${tat}/vex`]: { items: [{ id: 'v1', vulnerability: 'CVE-2026-9', service_id: 's1', status: 'not_affected', justification: 'vulnerable_code_not_in_execute_path', impact_statement: null, action_statement: null }] },
    })
    render(<App />)
    expect(await screen.findByText('CVE-2026-1 in every service')).toBeTruthy()
    expect(screen.getByText('2 findings')).toBeTruthy()
    expect(screen.getAllByText(/until 8 Nov 2026/)).toHaveLength(2)
    const vex = screen.getByText('CVE-2026-9 · crm-api: not affected').closest('article') as HTMLElement
    expect(within(vex).getByText('Vulnerable code not in execute path')).toBeTruthy()
  })
})
