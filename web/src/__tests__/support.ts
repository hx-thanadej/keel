import { vi } from 'vitest'
import axe from 'axe-core'
import type { Principal } from '../lib/api'

export const home = 'h-1'
export const tat = 't-1'

export type Routes = Record<string, unknown | ((url: URL) => unknown)>

/** Stubs fetch: a path with no route answers 403, as the real API does for a call the caller may not make. */
export function mockFetch(routes: Routes) {
  const calls: string[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      const url = new URL(input, 'http://keel.test')
      calls.push(url.pathname + url.search)
      if (!(url.pathname in routes)) return new Response(JSON.stringify({ error: 'forbidden' }), { status: 403 })
      const v = routes[url.pathname]
      const body = typeof v === 'function' ? await (v as (u: URL) => unknown)(url) : v
      if (body instanceof Response) return body
      return new Response(JSON.stringify(body), { status: 200 })
    }),
  )
  return calls
}

export const operator: Principal = {
  subject: 'user:admin@harmonyx.co',
  kind: 'human',
  tenant_id: home,
  home: true,
  mfa: true,
  bindings: [
    { role: 'platform_admin', tenant_id: home },
    { role: 'platform_admin', tenant_id: tat },
  ],
}
export const member: Principal = { subject: 'user:somchai@tat.or.th', kind: 'human', tenant_id: tat, home: false, bindings: [{ role: 'tenant_viewer', tenant_id: tat }] }

export const tenantRoutes: Routes = {
  [`/v1/tenants/${home}`]: { id: home, slug: 'harmonyx', name: 'HarmonyX', is_home: true },
  [`/v1/tenants/${tat}`]: { id: tat, slug: 'tat', name: 'TAT', is_home: false },
  [`/v1/tenants/${home}/budgets`]: { items: [] },
  [`/v1/tenants/${tat}/budgets`]: { items: [] },
  [`/v1/tenants/${home}/projects`]: { items: [] },
  [`/v1/tenants/${tat}/projects`]: { items: [] },
}

export const pageNames = ['Budgets', 'Costs', 'Savings', 'Findings', 'Security', 'Compliance', 'Delivery', 'Insights', 'Access', 'Projects', 'Activity', 'Connections']

// ---- Fakes of the list endpoints that page on the server. They answer as the API does: they filter, sort and
// page the rows they hold, and count the whole, so a test sees what the portal does with the real contract.

type FakeFinding = { severity: string; kind: string; status: string; first_seen_at: string; due_at?: string | null; overdue_at?: string | null }
const rank = ['critical', 'high', 'medium', 'low']
const at = (iso: string | null | undefined) => (iso ? new Date(iso).getTime() : Infinity)

function tally<T>(rows: T[], key: (r: T) => string, zero: string[] = []) {
  const out: Record<string, number> = Object.fromEntries(zero.map((k) => [k, 0]))
  for (const r of rows) out[key(r)] = (out[key(r)] ?? 0) + 1
  return out
}

/** Where a request's `limit` and `offset` land, as the API reads them (no limit means 200). */
const window_ = (u: URL) => ({ limit: Math.min(200, Number(u.searchParams.get('limit') ?? 200)), offset: Number(u.searchParams.get('offset') ?? 0) })

/** GET /findings: filters by status, severity, kind and overdue, sorts, pages, and counts each facet without its own filter. */
export function findingsEndpoint<F extends FakeFinding>(all: F[]) {
  return (u: URL) => {
    const p = u.searchParams
    const status = p.get('status') ?? 'open'
    const pass = (f: F, skip: 'status' | 'severity' | 'kind' | '' = '') =>
      (skip === 'status' || status === 'all' || f.status === status) &&
      (skip === 'severity' || !p.get('severity') || f.severity === p.get('severity')) &&
      (skip === 'kind' || !p.get('kind') || f.kind === p.get('kind')) &&
      (p.get('overdue') !== 'true' || Boolean(f.overdue_at))
    const sort = p.get('sort') ?? ''
    const order: Record<string, (a: F, b: F) => number> = {
      severity: (a, b) => rank.indexOf(a.severity) - rank.indexOf(b.severity),
      age: (a, b) => at(a.first_seen_at) - at(b.first_seen_at),
      due: (a, b) => at(a.due_at) - at(b.due_at),
    }
    const matching = all.filter((f) => pass(f)).sort(order[sort] ?? (() => 0))
    const { limit, offset } = window_(u)
    return {
      items: matching.slice(offset, offset + limit),
      total: matching.length,
      limit,
      offset,
      counts: {
        severity: tally(all.filter((f) => pass(f, 'severity')), (f) => f.severity, rank),
        kind: tally(all.filter((f) => pass(f, 'kind')), (f) => f.kind),
        status: tally(all.filter((f) => pass(f, 'status')), (f) => f.status, ['open', 'resolved']),
      },
    }
  }
}

type FakeRelease = { id: string; service_id: string; created_at: string }

/** GET /releases: newest first, optionally one service or only each service's latest, with the true counts. */
export function releasesEndpoint<R extends FakeRelease>(all: R[]) {
  return (u: URL) => {
    const svc = u.searchParams.get('service')
    const mine = all.filter((r) => !svc || r.service_id === svc).sort((a, b) => at(b.created_at) - at(a.created_at))
    const rows = u.searchParams.get('latest') === 'service' ? mine.filter((r, i) => mine.findIndex((x) => x.service_id === r.service_id) === i) : mine
    const { limit, offset } = window_(u)
    return { items: rows.slice(offset, offset + limit), total: mine.length, by_service: tally(mine, (r) => r.service_id), limit, offset }
  }
}

/** GET /promotions: newest request first, optionally one state, with the count of every state. */
export function promotionsEndpoint<P extends { state: string; requested_at: string }>(all: P[]) {
  return (u: URL) => {
    const state = u.searchParams.get('state')
    const rows = all.filter((p) => !state || p.state === state).sort((a, b) => at(b.requested_at) - at(a.requested_at))
    const { limit, offset } = window_(u)
    return { items: rows.slice(offset, offset + limit), total: rows.length, counts: tally(all, (p) => p.state), limit, offset }
  }
}

/** What axe's heading-order rule reports for the page now showing: a heading level skipped on the way down (h1 straight to h3). */
export async function headingOrderViolations(): Promise<string[]> {
  const result = await axe.run(document.documentElement, { runOnly: ['heading-order'], resultTypes: ['violations'] })
  return result.violations.flatMap((v) => v.nodes.map((n) => `${v.id}: ${n.target.join(' ')} ${n.html}`))
}

const FOCUSABLE = 'a[href], button, input:not([type=hidden]), select, textarea, summary, [tabindex]:not([tabindex^="-"])'

/**
 * Markup mistakes a screen reader trips on that axe 4 no longer reports or that jsdom cannot judge:
 * two elements with one id (axe retired its duplicate-id rules), a focusable control hidden from assistive tech with
 * aria-hidden (a keyboard user lands on something that is not announced), and an error notice that is not an alert.
 */
export function domProblems(root: ParentNode = document): string[] {
  const out: string[] = []
  const seen = new Map<string, number>()
  for (const el of root.querySelectorAll('[id]')) seen.set(el.id, (seen.get(el.id) ?? 0) + 1)
  for (const [id, n] of seen) if (n > 1) out.push(`id "${id}" is used ${n} times`)
  for (const el of root.querySelectorAll('[aria-hidden="true"]')) {
    const hit = el.matches(FOCUSABLE) ? el : el.querySelector(FOCUSABLE)
    if (hit) out.push(`aria-hidden hides a focusable <${hit.tagName.toLowerCase()}> ${hit.textContent?.trim().slice(0, 30)}`)
  }
  for (const el of root.querySelectorAll('.notice.error')) {
    if (el.getAttribute('role') !== 'alert' && !el.hasAttribute('aria-live')) out.push(`error notice "${el.textContent?.slice(0, 40)}" has neither role="alert" nor aria-live`)
  }
  return out
}
