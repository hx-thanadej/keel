import { vi } from 'vitest'
import type { Principal } from '../api'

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
