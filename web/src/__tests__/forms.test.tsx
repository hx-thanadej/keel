import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '../app/App'
import { ConnectionsView } from '../features/connections/ConnectionsView'
import type { CloudConnection } from '../lib/api'
import { findingsEndpoint, operator, tat, tenantRoutes, type Routes } from './support'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

type Sent = { method: string; path: string; body?: Record<string, unknown> }

function serve(routes: Routes | Record<string, (call: Sent) => unknown>) {
  const sent: Sent[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input, 'http://keel.test')
      const method = init?.method ?? 'GET'
      const call: Sent = { method, path: url.pathname, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined }
      if (method !== 'GET') sent.push(call)
      const key = `${method} ${url.pathname}`
      const hit = key in routes ? key : url.pathname in routes ? url.pathname : null
      if (!hit) return new Response(JSON.stringify({ error: 'forbidden' }), { status: 403 })
      const v = (routes as Record<string, unknown>)[hit]
      const body = typeof v === 'function' ? await (v as (c: Sent | URL) => unknown)(hit === key ? call : url) : v
      if (body instanceof Response) return body
      return new Response(body === undefined ? null : JSON.stringify(body), { status: body === undefined ? 204 : 200 })
    }),
  )
  return sent
}

const t = (rest: string) => `/v1/tenants/${tat}/${rest}`
const described = (el: HTMLElement) =>
  (el.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' | ')

const conn: CloudConnection = {
  id: 'c-1', provider: 'tencent', name: 'HarmonyX payer', payer_uin: '100000000001', default_region: 'ap-bangkok', org_region: '', member_role: '', mode: 'read_only',
  secret_id: '****FAKE', created_at: '2026-10-15T01:00:00Z', created_by: 'user:admin@harmonyx.co', updated_at: '2026-10-15T01:00:00Z', rotated_at: null, last_test: null,
}

describe('Add Tencent connection', () => {
  const start = async (extra: Record<string, unknown> = {}) => {
    const sent = serve({ 'GET /v1/cloud-connections': { items: [] }, ...extra })
    render(<ConnectionsView />)
    await screen.findByLabelText('Name')
    return { sent, user: userEvent.setup() }
  }

  it('says where to find the terms that are not obvious: Payer UIN, Organisation region, Member role', async () => {
    await start()
    expect(described(screen.getByLabelText('Payer UIN'))).toMatch(/Account Info.*Account ID/)
    expect(described(screen.getByLabelText(/^Organisation region/))).toMatch(/region of your Tencent Cloud Organization/)
    expect(described(screen.getByLabelText(/^Member role/))).toMatch(/assumes in each member account/)
    expect(screen.getByText('Organisation region').parentElement?.textContent).toContain('(optional)')
    expect(described(screen.getByLabelText('SecretKey'))).toMatch(/never shows it again/)
  })

  it('tells you what is wrong with the Payer UIN in plain words as soon as you leave the field', async () => {
    const { sent, user } = await start()
    const payer = screen.getByLabelText('Payer UIN')
    await user.type(payer, 'abc')
    expect(screen.queryByText(/digits only/)).toBeNull()
    await user.tab()
    expect(described(payer)).toContain('The payer UIN is the account number: digits only, 5 to 20 of them.')
    expect(payer.getAttribute('aria-invalid')).toBe('true')
    await user.clear(payer)
    await user.type(payer, '100000000001')
    await user.tab()
    expect(payer.getAttribute('aria-invalid')).toBeNull()
    expect(sent).toEqual([])
  })

  it('on submit lists every missing field, sends nothing and takes you to the first one', async () => {
    const { sent, user } = await start()
    await user.click(screen.getByRole('button', { name: 'Add connection' }))
    expect(described(screen.getByLabelText('Name'))).toContain('Give the connection a name')
    expect(described(screen.getByLabelText('SecretId'))).toContain('Paste the SecretId')
    expect(described(screen.getByLabelText('SecretKey'))).toContain('Paste the SecretKey')
    expect(document.activeElement).toBe(screen.getByLabelText('Name'))
    expect(sent).toEqual([])
  })

  it('never echoes the secret key: it is a password field, cleared when sent, and a refusal says to paste it again', async () => {
    const secret = 'Gu5t9xGARNpq86cd98joQYCN3EXAMPLEKEY'
    const { sent, user } = await start({ 'POST /v1/cloud-connections': new Response(JSON.stringify({ error: 'conflict\nKEEL_SECRETS_KEY is not set' }), { status: 409 }) })
    await user.type(screen.getByLabelText('Name'), 'x')
    await user.type(screen.getByLabelText('Payer UIN'), '100000000001')
    await user.type(screen.getByLabelText('SecretId'), 'TESTIDfakefakefakefake')
    const key = screen.getByLabelText('SecretKey') as HTMLInputElement
    expect(key.type).toBe('password')
    await user.type(key, secret)
    await user.click(screen.getByRole('button', { name: 'Add connection' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('KEEL_SECRETS_KEY is not set')
    expect(alert.textContent).toContain('The SecretKey was cleared; paste it again to retry.')
    expect(key.value).toBe('')
    expect(document.body.innerHTML).not.toContain(secret)
    expect(sent).toHaveLength(1)
  })

  it('announces the result of a connection test where a screen reader will hear it', async () => {
    serve({
      'GET /v1/cloud-connections': { items: [conn] },
      'POST /v1/cloud-connections/c-1/test': { ...conn, last_test: { at: '2026-10-15T02:00:00Z', ok: true, caller_uin: '100000000001', detail: 'ok' } },
    })
    render(<ConnectionsView />)
    await userEvent.click(await screen.findByRole('button', { name: 'Test connection' }))
    const status = await screen.findByText('The test passed: Keel can use this key.')
    expect(status.getAttribute('role')).toBe('status')
  })

  it('shows recent times as relative with the exact time and zone on hover, and old ones as dates', async () => {
    const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString()
    serve({ 'GET /v1/cloud-connections': { items: [{ ...conn, rotated_at: hoursAgo(3), last_test: { at: hoursAgo(1), ok: true, caller_uin: '100000000001', detail: '' } }] } })
    render(<ConnectionsView />)
    const rotated = (await screen.findByText('3 hours ago')) as HTMLElement
    expect(rotated.tagName).toBe('TIME')
    expect(rotated.getAttribute('title')).toMatch(/^\d{1,2} \w{3} \d{4}, \d\d:\d\d:\d\d UTC$/)
    expect(screen.getByText('1 hour ago')).toBeTruthy()
    expect(screen.getByText('15 Oct 2026, 01:00')).toBeTruthy()
  })
})

describe('Request access', () => {
  const grantRoutes: Routes = {
    '/auth/me': operator,
    ...tenantRoutes,
    [t('teams')]: { items: [{ id: 't1', slug: 'crm', name: 'CRM' }] },
    [t('access/templates')]: { items: [{ name: 'operator', description: '', write: true, max_hours: 2 }] },
    [t('access/roles')]: { items: [{ id: 'r1', environment_id: 'e1', team_id: 't1', template: 'operator', state: 'active', requested_by: 'u' }] },
    [t('access/grants')]: { items: [] },
    [t('findings')]: { items: [] },
    [t('projects')]: { items: [{ id: 'p1', tenant_id: tat, team_id: 'x', slug: 'crm', name: 'CRM' }] },
    [t('projects/p1/environments')]: { items: [{ id: 'e1', project_id: 'p1', name: 'prod' }] },
    [t('cloud-accounts')]: { items: [] },
  }
  const start = async () => {
    const sent = serve({ ...grantRoutes, 'POST /v1/tenants/t-1/access/grants': { id: 'g9', state: 'requested' } })
    window.location.hash = '#/t/tat/access'
    render(<App />)
    await screen.findByRole('button', { name: 'Request access' })
    return { sent, user: userEvent.setup() }
  }

  it('explains Hours (with the real maximum for the role) and Reason before anything is typed', async () => {
    await start()
    expect(described(screen.getByLabelText('Hours'))).toContain('1 to 2 hours')
    expect(described(screen.getByLabelText('Reason'))).toMatch(/incident or ticket number/)
  })

  it('says a short reason is short, and by how much, once you leave the field', async () => {
    const { user } = await start()
    await user.type(screen.getByLabelText('Reason'), 'INC-1')
    await user.tab()
    expect(described(screen.getByLabelText('Reason'))).toContain('That is a little short: 5 more characters, please.')
  })

  it('rejects hours above the role maximum in words, not with a browser bubble', async () => {
    const { sent, user } = await start()
    await user.clear(screen.getByLabelText('Hours'))
    await user.type(screen.getByLabelText('Hours'), '9')
    await user.type(screen.getByLabelText('Reason'), 'INC-4711: restart the worker')
    await user.click(screen.getByRole('button', { name: 'Request access' }))
    expect(described(screen.getByLabelText('Hours'))).toContain('Choose a whole number of hours from 1 to 2 for this role.')
    expect(sent).toEqual([])
  })

  it('sends the request and announces it was made', async () => {
    const { sent, user } = await start()
    await user.type(screen.getByLabelText('Reason'), '  INC-4711: restart the worker ')
    await user.click(screen.getByRole('button', { name: 'Request access' }))
    const status = await screen.findByText(/Access requested\./)
    expect(status.getAttribute('role')).toBe('status')
    expect(sent[0].body).toEqual({ role_id: 'r1', hours: 1, reason: 'INC-4711: restart the worker' })
  })
})

describe('Request an exception', () => {
  const start = async () => {
    const sent = serve({ '/auth/me': operator, ...tenantRoutes, [t('services')]: { items: [] }, [t('releases')]: { items: [] }, [t('vex')]: { items: [] }, [t('exceptions')]: { items: [] }, 'POST /v1/tenants/t-1/exceptions': { id: 'x9' } })
    window.location.hash = '#/t/tat/security'
    render(<App />)
    await screen.findByRole('button', { name: 'Request exception' })
    return { sent, user: userEvent.setup() }
  }

  it('asks for the findings in plain words, and explains the days', async () => {
    await start()
    expect(screen.getByLabelText('Findings covered')).toBeTruthy()
    expect(described(screen.getByLabelText('Days'))).toContain('1 to 90 days')
  })

  it('blocks an empty request with a message for each missing part', async () => {
    const { sent, user } = await start()
    await user.click(screen.getByRole('button', { name: 'Request exception' }))
    expect(described(screen.getByLabelText('Findings covered'))).toContain('Enter which findings this covers')
    expect(described(screen.getByLabelText('Reason'))).toContain('at least 10 characters')
    expect(sent).toEqual([])
  })

  it('announces the request, and explains an empty VEX list', async () => {
    const { sent, user } = await start()
    await user.type(screen.getByLabelText('Findings covered'), 'vuln:CVE-2026-1:')
    await user.type(screen.getByLabelText('Reason'), 'Patch ships next sprint')
    await user.click(screen.getByRole('button', { name: 'Request exception' }))
    expect((await screen.findByText(/Exception requested\./)).getAttribute('role')).toBe('status')
    expect(sent[0].body).toMatchObject({ fingerprint: 'vuln:CVE-2026-1:', reason: 'Patch ships next sprint' })
    expect(screen.getByText(/A VEX statement says whether a known vulnerability really affects/)).toBeTruthy()
    expect(screen.getByText('No exceptions requested.')).toBeTruthy()
  })
})

describe('New budget', () => {
  const budget = { id: 'b1', project_id: 'p1', environment_id: null, provider: null, name: 'crm 2026', year: 2026, amount: '365000', currency: 'THB', cost_basis: 'effective', thresholds: [] }
  const start = async (create: unknown = { ...budget, id: 'b2' }) => {
    const sent = serve({
      '/auth/me': operator,
      ...tenantRoutes,
      [t('budgets')]: { items: [budget] },
      [t('budgets/b1/status')]: new Response('{"error":"no data"}', { status: 404 }),
      [t('costs/breakdown')]: { items: [] },
      [t('projects')]: { items: [{ id: 'p1', tenant_id: tat, team_id: 'x', slug: 'crm', name: 'CRM' }] },
      [t('projects/p1/environments')]: { items: [{ id: 'e1', project_id: 'p1', name: 'prod' }] },
      'POST /v1/tenants/t-1/budgets': create,
    })
    window.location.hash = '#/t/tat/budgets'
    render(<App />)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'New budget' }))
    return { sent, user, form: screen.getByRole('form', { name: 'New budget' }) }
  }

  it('names the currency in the amount label and explains each choice', async () => {
    const { form } = await start()
    expect(within(form).getByLabelText('Amount (THB)')).toBeTruthy()
    expect(described(within(form).getByLabelText('Amount (THB)'))).toMatch(/each day, for example 30/)
    expect(described(within(form).getByLabelText('Amount applies'))).toMatch(/the same limit every day/)
    expect(described(within(form).getByLabelText(/^Environment/))).toMatch(/All environments to cover the whole project/)
    expect(described(within(form).getByLabelText('Year'))).toMatch(/1 January to 31 December/)
    expect(within(form).getByLabelText('Project')).toBeTruthy()
  })

  it('explains what is wrong with the amount in plain words', async () => {
    const { form, sent, user } = await start()
    await user.selectOptions(within(form).getByLabelText('Project'), 'p1')
    const amount = within(form).getByLabelText('Amount (THB)')
    await user.type(amount, 'THB 5')
    await user.tab()
    expect(described(amount)).toContain('Use digits only, like 30 or 30.50.')
    await user.clear(amount)
    await user.type(amount, '0')
    await user.tab()
    expect(described(amount)).toContain('The amount must be more than zero.')
    await user.click(within(form).getByRole('button', { name: 'Create budget' }))
    expect(sent).toEqual([])
  })

  it('asks for a project before anything else and takes you to it', async () => {
    const { form, user } = await start()
    await user.click(within(form).getByRole('button', { name: 'Create budget' }))
    expect(described(within(form).getByLabelText('Project'))).toContain('Choose the project this budget is for.')
    expect(document.activeElement).toBe(within(form).getByLabelText('Project'))
  })

  it('shows what the budget will be called, accepts thousands separators, and announces it was created', async () => {
    const { form, sent, user } = await start()
    await user.selectOptions(within(form).getByLabelText('Project'), 'p1')
    await user.selectOptions(within(form).getByLabelText(/^Environment/), 'e1')
    expect(within(form).getByText(/It will be named “crm-prod 20\d\d”\./)).toBeTruthy()
    await user.selectOptions(within(form).getByLabelText('Amount applies'), 'year')
    await user.type(within(form).getByLabelText('Amount (THB)'), '365,000')
    await user.click(within(form).getByRole('button', { name: 'Create budget' }))
    const status = await screen.findByText(/Budget “crm-prod 20\d\d” created\./)
    expect(status.getAttribute('role')).toBe('status')
    expect(sent[0].body).toMatchObject({ project_id: 'p1', environment_id: 'e1', amount: '365000' })
  })

  it('takes an amount per day and says what the year comes to', async () => {
    const { form, sent, user } = await start()
    await user.selectOptions(within(form).getByLabelText('Project'), 'p1')
    await user.clear(within(form).getByLabelText('Year'))
    await user.type(within(form).getByLabelText('Year'), '2026')
    await user.type(within(form).getByLabelText('Amount (THB)'), '30')
    expect(described(within(form).getByLabelText('Amount (THB)'))).toContain('That is 10,950.00 THB for 2026.')
    await user.click(within(form).getByRole('button', { name: 'Create budget' }))
    await screen.findByText(/Budget “crm 2026” created\./)
    expect(sent[0].body).toMatchObject({ amount: '10950', year: 2026 })
  })

  it('turns a refusal into a plain sentence in an alert', async () => {
    const { form, user } = await start(new Response('{"error":"forbidden"}', { status: 403 }))
    await user.selectOptions(within(form).getByLabelText('Project'), 'p1')
    await user.type(within(form).getByLabelText('Amount (THB)'), '1000')
    await user.click(within(form).getByRole('button', { name: 'Create budget' }))
    // Scoped to the form: another part of the page (the bill sync panel, which this test does not route) may announce its own failure.
    expect((await within(form).findByRole('alert')).textContent).toBe('You are not allowed to create budgets for this project.')
  })
})

describe('money reads one way', () => {
  it('formats the amounts a finding title carries from the server', async () => {
    const finding = { id: 'f1', kind: 'rightsizing', severity: 'medium', status: 'open', title: 'Downsize ins-1: save about 9850 THB/month', detail: {}, first_seen_at: '2026-10-01T12:00:00Z', resolution: null }
    serve({ '/auth/me': operator, ...tenantRoutes, [t('findings')]: findingsEndpoint([finding]) })
    window.location.hash = '#/t/tat/findings'
    render(<App />)
    expect(await screen.findByText('Downsize ins-1: save about 9,850 THB/month')).toBeTruthy()
  })

  it('shows savings with grouping and the currency code', async () => {
    serve({ '/auth/me': operator, ...tenantRoutes, [t('savings')]: { currency: 'THB', open: '9850.00', accepted: '0', applied: '1234567.5', realised: '-250.00', regressions: 0, unconverted: [], items: [] } })
    window.location.hash = '#/t/tat/savings'
    render(<App />)
    await waitFor(() => expect(screen.getByText('9,850.00 THB')).toBeTruthy())
    expect(screen.getByText('1,234,567.50 THB')).toBeTruthy()
    expect(screen.getByText('-250.00 THB')).toBeTruthy()
  })
})
