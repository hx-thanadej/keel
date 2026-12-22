import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '../app/App'
import { findingsEndpoint, operator, tat, tenantRoutes, type Routes } from './support'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

type Sent = { method: string; path: string; body?: Record<string, unknown> }

/** Stubs fetch like the shared helper, and also records what was sent, so a test can say what a confirm did. */
function serve(routes: Routes) {
  const sent: Sent[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input, 'http://keel.test')
      if (init?.method && init.method !== 'GET') sent.push({ method: init.method, path: url.pathname, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined })
      if (!(url.pathname in routes)) return new Response(JSON.stringify({ error: 'forbidden' }), { status: 403 })
      const v = routes[url.pathname]
      const body = typeof v === 'function' ? await (v as (u: URL) => unknown)(url) : v
      return body instanceof Response ? body : new Response(JSON.stringify(body), { status: 200 })
    }),
  )
  return sent
}

const t = (rest: string) => `/v1/tenants/${tat}/${rest}`
const visit = (tab: string) => {
  window.location.hash = `#/t/tat/${tab}`
}

const finding = { id: 'f1', kind: 'vulnerability', severity: 'high', status: 'open', title: 'Finding one', detail: {}, first_seen_at: '2026-10-01T12:00:00Z', resolution: null }
const grant = (over: Record<string, unknown>) => ({ id: 'g1', role_id: 'r1', requester: 'user:eng@harmonyx.co', reason: 'incident 4711', hours: 2, state: 'requested', decision: { allow: true, reasons: [], approvals: ['team_lead'], policy: 'keel-access@1' }, approvals: [], error: null, expires_at: null, ...over })
const accessRoutes: Routes = {
  [t('teams')]: { items: [{ id: 't1', slug: 'crm', name: 'CRM' }] },
  [t('access/templates')]: { items: [{ name: 'operator', description: '', write: true, max_hours: 2 }] },
  [t('access/roles')]: { items: [{ id: 'r1', environment_id: 'e1', team_id: 't1', template: 'operator', state: 'active', requested_by: 'u' }] },
  [t('access/grants')]: { items: [grant({}), grant({ id: 'g2', requester: 'user:ops@harmonyx.co', state: 'active', expires_at: '2026-10-07T12:00:00Z' })] },
  [t('access/grants/g1/reject')]: { id: 'g1', state: 'rejected' },
  [t('access/grants/g2/revoke')]: { id: 'g2', state: 'revoked' },
  [t('findings')]: { items: [] },
}
const securityRoutes: Routes = {
  [t('services')]: { items: [] },
  [t('releases')]: { items: [] },
  [t('vex')]: { items: [] },
  [t('exceptions')]: { items: [{ id: 'x1', fingerprint: 'vuln:CVE-2026-1:', finding_ids: [], reason: 'patch next sprint', state: 'requested', requested_by: 'user:eng@harmonyx.co', decided_by: null, expires_at: '2026-11-01T00:00:00Z' }] },
  [t('exceptions/x1/approve')]: { id: 'x1', state: 'approved' },
  [t('exceptions/x1/reject')]: { id: 'x1', state: 'rejected' },
}
const catalogRoutes: Routes = {
  [t('projects/p1/environments')]: { items: [{ id: 'e1', project_id: 'p1', name: 'dev', waste_cleanup: false }, { id: 'e2', project_id: 'p1', name: 'staging', waste_cleanup: true }] },
  [t('projects/p1/environments/e1')]: { id: 'e1', waste_cleanup: true },
  [t('projects/p1/environments/e2')]: { id: 'e2', waste_cleanup: false },
  [t('cloud-accounts')]: { items: [] },
}

/** Every place that used to call `window.prompt`, with what its dialog must say and send. */
const places = [
  { name: 'Findings: Resolve', tab: 'findings', routes: { [t('findings')]: findingsEndpoint([finding]), [t('findings/f1/resolve')]: { ...finding, status: 'resolved' } },
    trigger: 'Resolve…', title: 'Resolve this finding', consequence: /leave the open list and be recorded in Activity/, label: 'How was it resolved?', confirm: 'Resolve finding', method: 'POST', path: t('findings/f1/resolve'), key: 'resolution', required: true, announced: 'Finding resolved.' },
  { name: 'Access: Reject', tab: 'access', routes: accessRoutes,
    trigger: 'Reject', title: 'Reject this access request', consequence: /eng@harmonyx.co will not get this access.*recorded in Activity/, label: 'Why is it rejected?', confirm: 'Reject request', method: 'POST', path: t('access/grants/g1/reject'), key: 'reason', required: true, announced: 'Access request rejected.' },
  { name: 'Access: Revoke', tab: 'access', routes: accessRoutes,
    trigger: 'Revoke now', title: 'End this access now', consequence: /ops@harmonyx.co loses this access immediately.*recorded in Activity/, label: 'Why end it early?', confirm: 'End access now', method: 'POST', path: t('access/grants/g2/revoke'), key: 'reason', required: true, announced: 'Access ended.' },
  { name: 'Security: Approve', tab: 'security', routes: securityRoutes,
    trigger: 'Approve exception', title: 'Approve this exception', consequence: /accepted as a known risk until 1 Nov 2026.*recorded in Activity/, label: 'Note', confirm: 'Approve exception', method: 'POST', path: t('exceptions/x1/approve'), key: 'note', required: false, announced: 'Exception approved.' },
  { name: 'Security: Reject', tab: 'security', routes: securityRoutes,
    trigger: 'Reject', title: 'Reject this exception', consequence: /request is closed.*findings stay open.*recorded in Activity/, label: 'Why is it rejected?', confirm: 'Reject exception', method: 'POST', path: t('exceptions/x1/reject'), key: 'note', required: true, announced: 'Exception rejected.' },
  { name: 'Projects: turn on waste cleanup', tab: 'projects', routes: catalogRoutes,
    trigger: /Automatic waste cleanup/, within: 'dev', title: 'Turn on automatic waste cleanup in dev', consequence: /delete unattached disks \(after a snapshot\) and unbound IP addresses in dev.*recorded in Activity/, label: 'Why turn it on?', confirm: 'Turn on cleanup', method: 'PATCH', path: t('projects/p1/environments/e1'), key: 'why', required: true, extra: { waste_cleanup: true } },
  { name: 'Projects: turn off waste cleanup', tab: 'projects', routes: catalogRoutes,
    trigger: /Automatic waste cleanup/, within: 'staging', title: 'Turn off automatic waste cleanup in staging', consequence: /stops deleting.*in staging.*stay listed/, label: 'Why turn it off?', confirm: 'Turn off cleanup', method: 'PATCH', path: t('projects/p1/environments/e2'), key: 'why', required: true, extra: { waste_cleanup: false } },
] as const

describe.each(places)('$name', (p) => {
  const start = async () => {
    const sent = serve({ '/auth/me': operator, ...tenantRoutes, [t('projects')]: { items: [{ id: 'p1', tenant_id: tat, team_id: 'x', slug: 'crm', name: 'CRM' }] }, ...p.routes })
    visit(p.tab)
    render(<App />)
    const scope = 'within' in p ? within((await screen.findByText(p.within, { selector: '.env' })).closest('li') as HTMLElement) : screen
    const trigger = p.trigger instanceof RegExp ? await scope.findByRole('checkbox', { name: p.trigger }) : await screen.findByRole('button', { name: p.trigger })
    return { sent, trigger, user: userEvent.setup() }
  }

  it('asks in the shared dialog and says what will happen, in plain words', async () => {
    const { trigger, user } = await start()
    await user.click(trigger)
    const dialog = await screen.findByRole('dialog', { name: p.title })
    expect(document.getElementById(dialog.getAttribute('aria-describedby')!)?.textContent).toMatch(p.consequence)
    expect(within(dialog).getByRole('button', { name: p.confirm })).toBeTruthy()
    expect(within(dialog).getByText(/For example:/)).toBeTruthy()
    expect(within(dialog).getByLabelText(new RegExp(`^${p.label}`))).toBeTruthy()
  })

  it('sends nothing when cancelled with Escape, and gives focus back to the control that opened it', async () => {
    const { sent, trigger, user } = await start()
    await user.click(trigger)
    await screen.findByRole('dialog')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(sent).toEqual([])
    expect(document.activeElement).toBe(trigger)
  })

  if (p.required) {
    it('will not go on without a reason, and says why next to the field', async () => {
      const { sent, trigger, user } = await start()
      await user.click(trigger)
      await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: p.confirm }))
      expect(screen.getByText(/Say why in a short sentence/)).toBeTruthy()
      expect(sent).toEqual([])
    })
  }

  it('sends the reason once confirmed and closes', async () => {
    const { sent, trigger, user } = await start()
    await user.click(trigger)
    await user.type(await screen.findByLabelText(new RegExp(`^${p.label}`)), 'Agreed with the platform team')
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: p.confirm }))
    await waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toMatchObject({ method: p.method, path: p.path, body: { [p.key]: 'Agreed with the platform team', ...('extra' in p ? p.extra : {}) } })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    if ('announced' in p) expect((await screen.findByText(new RegExp(`^${p.announced}`))).getAttribute('role')).toBe('status')
  })
})

describe('Security: Approve', () => {
  it('goes ahead with no note, as before, because the note is optional there', async () => {
    const sent = serve({ '/auth/me': operator, ...tenantRoutes, ...securityRoutes })
    visit('security')
    render(<App />)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Approve exception' }))
    expect(screen.getByText(/optional/)).toBeTruthy()
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Approve exception' }))
    await waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0].body).toEqual({ note: '' })
  })
})

describe('no prompt left', () => {
  it('never asks the browser for a reason', async () => {
    const prompt = vi.fn(() => 'x')
    vi.stubGlobal('prompt', prompt)
    serve({ '/auth/me': operator, ...tenantRoutes, ...accessRoutes })
    visit('access')
    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: 'Reject' }))
    await screen.findByRole('dialog')
    expect(prompt).not.toHaveBeenCalled()
  })
})

describe('Projects: change who owns an account', () => {
  const role = { role_arn: 'qcs::cam::uin/200048351622:roleName/keel-readonly' }
  const accounts = {
    [t('cloud-accounts')]: { items: [
      { id: 'a1', environment_id: 'e1', provider: 'tencent', external_id: '200048351622', name: 'crm-dev', ownership: 'client', read_only_role: role },
      { id: 'a2', environment_id: 'e2', provider: 'tencent', external_id: '200048351623', name: 'crm-stg', ownership: 'platform', read_only_role: null },
    ] },
    [t('cloud-accounts/role-health')]: { items: [] },
    [t('cloud-accounts/a1')]: { id: 'a1' },
    [t('cloud-accounts/a2')]: { id: 'a2' },
  }
  const start = () => {
    const sent = serve({ '/auth/me': operator, ...tenantRoutes, [t('projects')]: { items: [{ id: 'p1', tenant_id: tat, team_id: 'x', slug: 'crm', name: 'CRM' }] }, ...catalogRoutes, ...accounts })
    visit('projects')
    render(<App />)
    return { sent, user: userEvent.setup() }
  }

  it('makes an account platform-owned only after a dialog says what changes and takes a reason', async () => {
    const { sent, user } = start()
    await user.click(await screen.findByRole('button', { name: 'Make platform-owned…' }))
    const dialog = await screen.findByRole('dialog', { name: 'Make crm-dev platform-owned' })
    expect(dialog.textContent).toMatch(/Keel will manage crm-dev as its own again: vending, waste cleanup and access grants work there/)
    expect(sent).toEqual([])
    await user.type(within(dialog).getByLabelText('Why is the ownership changing?'), 'The contract ended')
    await user.click(within(dialog).getByRole('button', { name: 'Make platform-owned' }))
    await waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toMatchObject({ method: 'PATCH', path: t('cloud-accounts/a1'), body: { ownership: 'platform', why: 'The contract ended' } })
  })

  it('asks for the role first, in plain words with where to find it, then for the reason', async () => {
    const { sent, user } = start()
    await user.click(await screen.findByRole('button', { name: 'Make client-owned…' }))
    const form = screen.getByRole('form', { name: 'Change ownership of crm-stg' })
    const arn = within(form).getByLabelText('Role ARN')
    expect(document.getElementById(arn.getAttribute('aria-describedby')!)?.textContent).toMatch(/read-only role the client created for Keel/)
    await user.click(within(form).getByRole('button', { name: 'Continue' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.getElementById(arn.getAttribute('aria-describedby')!.split(' ').at(-1)!)?.textContent).toBe('Enter the Role ARN the client gave you.')
    expect(document.activeElement).toBe(arn)
    expect(sent).toEqual([])
  })
})
