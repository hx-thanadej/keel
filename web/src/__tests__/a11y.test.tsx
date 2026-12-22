import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { readFileSync } from 'node:fs'
import axe from 'axe-core'
import App from '../app/App'
import { domProblems, headingOrderViolations, home } from './support'
import { connection, operator, tenantApi } from './fixtures'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

/** Answers by path, whichever tenant is asked about. */
function serve() {
  const by = tenantApi
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      const url = new URL(input, 'http://keel.test')
      const [, , , , ...rest] = url.pathname.split('/')
      if (url.pathname === '/auth/me') return new Response(JSON.stringify(operator))
      if (url.pathname === '/v1/cloud-connections') return new Response(JSON.stringify({ items: [connection] }))
      if (url.pathname.startsWith('/v1/tenants/')) {
        const handler = by[rest.join('/')]
        if (handler) return new Response(JSON.stringify(handler(url)))
      }
      return new Response(JSON.stringify({ error: 'forbidden' }), { status: 403 })
    }),
  )
}

/** The violations axe can see in jsdom. Contrast needs real layout and stylesheets, so contrast.test.ts checks the tokens instead. */
async function violations() {
  const result = await axe.run(document.documentElement, { rules: { 'color-contrast': { enabled: false }, 'document-title': { enabled: false }, 'html-has-lang': { enabled: false } }, resultTypes: ['violations'] })
  return result.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`)
}

/**
 * What axe cannot judge for us: a page reads in order (one h1, no skipped level), a table says what it is and which cells
 * are headings, a table too wide for a phone scrolls inside a region of its own, and a message that appears later is announced.
 */
function structure(): string[] {
  const out: string[] = []
  const h1 = document.querySelectorAll('h1').length
  if (h1 !== 1) out.push(`${h1} h1 elements, want 1`)
  let last = 0
  for (const h of document.querySelectorAll('h1, h2, h3, h4, h5, h6')) {
    const level = Number(h.tagName[1])
    if (last && level > last + 1) out.push(`heading jumps from h${last} to h${level}: ${h.textContent}`)
    last = level
  }
  for (const t of document.querySelectorAll('table')) {
    const name = t.querySelector('caption')?.textContent || t.getAttribute('aria-label') || t.getAttribute('aria-labelledby')
    const where = `table with headings ${[...t.querySelectorAll('th')].map((c) => c.textContent).join(', ')}`
    if (!name) out.push(`${where} has no caption`)
    for (const th of t.querySelectorAll('th')) if (!th.getAttribute('scope')) out.push(`${where}: heading "${th.textContent}" has no scope`)
    const region = t.closest('[role="region"]')
    if (!region || region.getAttribute('tabindex') !== '0' || !region.getAttribute('aria-label')) out.push(`${where} does not scroll in a labelled, focusable region of its own`)
  }
  for (const el of document.querySelectorAll('main p, main div')) {
    if (el.children.length === 0 && /^Loading\b/.test(el.textContent ?? '') && !el.closest('[role="status"], [aria-live]') && el.getAttribute('role') !== 'status') out.push(`"${el.textContent}" is not announced`)
  }
  out.push(...domProblems())
  for (const el of document.querySelectorAll('.status')) if (!el.textContent?.trim()) out.push('a status carries no text, only colour')
  return out
}

const pages: [string, string, RegExp][] = [
  ['budgets', 'tat', /crm-prod 2026/],
  ['costs', 'tat', /Top services.*cvm/],
  ['savings', 'tat', /ins-1/],
  ['findings', 'tat', /Finding f1/],
  ['security', 'tat', /patch next sprint/],
  ['compliance', 'tat', /Policies for information security/],
  ['delivery', 'tat', /CRM API/],
  ['insights', 'tat', /Platform maturity/],
  ['access', 'tat', /incident 4711/],
  ['projects', 'tat', /CRM/],
  ['activity', 'tat', /admin@harmonyx.co created a project/],
  ['connections', 'harmonyx', /Tencent payer/],
]

describe('axe finds no serious or critical violation', () => {
  it('on the sign-in page', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error":"unauthenticated"}', { status: 401 })))
    render(<App />)
    await screen.findByLabelText('Organisation')
    expect(await violations()).toEqual([])
  })

  /** Opens a page of the fake tenant; the home tenant is described separately because only it holds Connections and discovery. */
  async function visit(tab: string, slug: string, ready: RegExp) {
    serve()
    window.location.hash = `#/t/${slug}/${tab}`
    if (slug === 'harmonyx') {
      const real = globalThis.fetch
      vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => (String(input) === `/v1/tenants/${home}` ? new Response(JSON.stringify({ id: home, slug: 'harmonyx', name: 'HarmonyX', is_home: true })) : real(input, init))))
    }
    render(<App />)
    await waitFor(() => expect(screen.getByRole('main').textContent).toMatch(ready), { timeout: 3000 })
    await waitFor(() => expect(screen.queryByText(/^Loading/)).toBeNull())
  }

  it.each(pages)('on %s', async (tab, slug, ready) => {
    await visit(tab, slug, ready)
    expect(await violations()).toEqual([])
    expect(structure()).toEqual([])
    expect(await headingOrderViolations()).toEqual([])
  })

  it('on Connections with the rotate-keys form open', async () => {
    await visit('connections', 'harmonyx', /Tencent payer/)
    await userEvent.click(screen.getByRole('button', { name: /Rotate keys/ }))
    await screen.findByLabelText(/SecretKey/, undefined, { timeout: 2000 })
    expect(await violations()).toEqual([])
    expect(structure()).toEqual([])
  })

  it('on Projects with a discovered account chosen for registration', async () => {
    await visit('projects', 'harmonyx', /crm-test/)
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select crm-test' }))
    await screen.findByRole('button', { name: /Register 1 selected account/ })
    expect(await violations()).toEqual([])
    expect(structure()).toEqual([])
  })

  it('on Budgets with the getting-started checklist', async () => {
    serve()
    window.location.hash = '#/t/tat/budgets'
    render(<App />)
    await waitFor(() => expect(screen.getByRole('main').textContent).toMatch(/crm-prod 2026/))
    expect(screen.getByRole('main').textContent).toMatch(/Getting started|Set up|steps/i)
    expect(await violations()).toEqual([])
    expect(structure()).toEqual([])
    expect(await headingOrderViolations()).toEqual([])
  })

  it('on Budgets with the chart shown as a table', async () => {
    serve()
    window.location.hash = '#/t/tat/budgets'
    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: 'Show table' }))
    expect(await screen.findByRole('table', { name: /Actual spend versus budget/ })).toBeTruthy()
    expect(await violations()).toEqual([])
    expect(structure()).toEqual([])
  })

  it.each(pages)('announces what %s is waiting for', async (tab, slug) => {
    // Every request after the first never answers, so the page stays in its loading state.
    serve()
    const answer = globalThis.fetch
    vi.stubGlobal('fetch', vi.fn((input: string, init?: RequestInit) => (/^\/v1\/tenants\/[^/]+\/./.test(String(input)) || String(input) === '/v1/cloud-connections' ? new Promise<Response>(() => {}) : answer(input, init))))
    window.location.hash = `#/t/${slug}/${tab}`
    render(<App />)
    await screen.findByRole('main')
    await new Promise((r) => setTimeout(r, 50))
    const waiting = [...document.querySelectorAll('main *')].filter((e) => e.children.length === 0 && /^Loading/.test(e.textContent ?? ''))
    if (['budgets', 'findings', 'savings', 'activity', 'compliance', 'connections', 'projects'].includes(tab)) expect(waiting.length, `${tab} shows a loading message`).toBeGreaterThan(0)
    for (const e of waiting) expect(e.closest('[role="status"], [aria-live]'), e.textContent ?? '').not.toBeNull()
    expect(await violations()).toEqual([])
  })

  it('with a confirmation dialog open', async () => {
    serve()
    window.location.hash = '#/t/tat/findings'
    render(<App />)
    await screen.findByText('Finding f1')
    await userEvent.click(screen.getAllByRole('button', { name: 'Resolve…' })[0])
    await screen.findByRole('dialog')
    expect(await violations()).toEqual([])
  })
})

describe('the page shell', () => {
  const html = readFileSync('index.html', 'utf8')
  it('declares its language and a title, which jsdom does not load from index.html', () => {
    expect(html).toMatch(/<html[^>]*\slang="en"/)
    expect(html).toMatch(/<title>[^<]+<\/title>/)
  })
})
