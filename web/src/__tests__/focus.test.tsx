import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '../app/App'
import { findingsEndpoint, mockFetch, operator, tat, tenantRoutes } from './support'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const t = (rest: string) => `/v1/tenants/${tat}/${rest}`
const finding = (id: string) => ({ id, kind: 'vulnerability', severity: 'high', status: 'open', title: `Finding ${id}`, detail: {}, first_seen_at: '2026-10-01T12:00:00Z', resolution: null })

/** A findings list that really loses a finding when it is resolved, as the server's does. */
function findings(ids: string[]) {
  let open = ids.map(finding)
  mockFetch({
    '/auth/me': operator,
    ...tenantRoutes,
    [t('findings')]: (u: URL) => findingsEndpoint(open)(u),
    ...Object.fromEntries(
      ids.map((id) => [
        t(`findings/${id}/resolve`),
        () => {
          open = open.filter((f) => f.id !== id)
          return { ...finding(id), status: 'resolved' }
        },
      ]),
    ),
  })
  window.location.hash = '#/t/tat/findings'
}

async function resolveCard(user: ReturnType<typeof userEvent.setup>, index: number) {
  const card = (await screen.findAllByRole('article'))[index]
  await user.click(within(card).getByRole('button', { name: 'Resolve…' }))
  await user.type(await screen.findByLabelText(/^How was it resolved/), 'Fixed in PR 482, deployed')
  await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Resolve finding' }))
  const title = card.querySelector('h3')!.textContent!
  await waitFor(() => expect(screen.queryByText(title)).toBeNull())
}

describe('after an action removes its card, focus stays in the list', () => {
  it('moves to the next finding', async () => {
    findings(['a', 'b', 'c'])
    render(<App />)
    const user = userEvent.setup()
    await resolveCard(user, 0)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByText('Finding b').closest('article')))
  })

  it('moves to the one before when the last finding of the list is resolved', async () => {
    findings(['a', 'b'])
    render(<App />)
    const user = userEvent.setup()
    await resolveCard(user, 1)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByText('Finding a').closest('article')))
  })

  it('stays in the page, not at the top of the document, when the only finding is resolved', async () => {
    findings(['a'])
    render(<App />)
    const user = userEvent.setup()
    await resolveCard(user, 0)
    await screen.findByText('No open findings.')
    await waitFor(() => expect(document.activeElement).not.toBe(document.body))
    expect(document.activeElement).toBe(screen.getByRole('main'))
  })

  it('moves to a heading of the page when the only access request disappears', async () => {
    let grants = [{ id: 'g1', role_id: 'r1', requester: 'user:eng@harmonyx.co', reason: 'incident 4711', hours: 2, state: 'requested', decision: { allow: true, reasons: [], approvals: ['team_lead'], policy: 'keel-access@1' }, approvals: [], error: null, expires_at: null }]
    mockFetch({
      '/auth/me': operator,
      ...tenantRoutes,
      [t('teams')]: { items: [{ id: 't1', slug: 'crm', name: 'CRM' }] },
      [t('access/templates')]: { items: [{ name: 'operator', description: '', write: true, max_hours: 2 }] },
      [t('access/roles')]: { items: [{ id: 'r1', environment_id: 'e1', team_id: 't1', template: 'operator', state: 'active', requested_by: 'u' }] },
      [t('access/grants')]: () => ({ items: grants }),
      [t('access/grants/g1/reject')]: () => {
        grants = []
        return { id: 'g1', state: 'rejected' }
      },
      [t('findings')]: { items: [] },
    })
    window.location.hash = '#/t/tat/access'
    render(<App />)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Reject' }))
    await user.type(await screen.findByLabelText(/^Why is it rejected/), 'Not needed any more')
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Reject request' }))
    await waitFor(() => expect(screen.queryByText(/incident 4711/)).toBeNull())
    await waitFor(() => expect(document.activeElement).not.toBe(document.body))
    expect(document.activeElement?.tagName).toBe('H2')
    expect(screen.getByRole('main').contains(document.activeElement)).toBe(true)
  })
})
