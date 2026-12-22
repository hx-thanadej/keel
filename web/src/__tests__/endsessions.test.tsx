import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AccessView } from '../features/access/AccessView'

afterEach(() => vi.unstubAllGlobals())

describe('signing someone out', () => {
  it('asks for an email and a reason, sends them, and says how many sessions ended', async () => {
    const sent: unknown[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/sessions/revoke')) {
        sent.push(JSON.parse(String(init?.body)))
        return new Response('{"ended":2}', { headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(url.includes('/findings') ? '{"items":[],"total":0}' : '{"items":[]}', { headers: { 'Content-Type': 'application/json' } })
    }))
    const user = userEvent.setup()
    render(<AccessView tenantId="t1" />)
    await user.click(screen.getByRole('button', { name: 'Sign out everywhere' }))
    expect(sent).toEqual([])
    await user.type(screen.getByLabelText(/^Their email/), 'gone@harmonyx.co')
    await user.type(screen.getByLabelText(/^Why sign them out/), 'left the company today')
    await user.click(screen.getByRole('button', { name: 'Sign out everywhere' }))
    await waitFor(() => expect(screen.getByText('Signed gone@harmonyx.co out (2 sessions).')).toBeTruthy())
    expect(sent).toEqual([{ email: 'gone@harmonyx.co', reason: 'left the company today' }])
  })
})
