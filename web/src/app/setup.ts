// "Getting started": which first-run steps a Tenant has finished, worked out from
// what the API already says (connections, accounts, bills, budgets, roles,
// releases). Nothing is stored about the checklist itself, so it cannot drift.
import { useEffect, useState } from 'react'
import { accessApi, ApiError, api, connections, delivery, finops, type AccessRole, type Budget, type CloudAccount, type CloudConnection, type DiscoveredAccount, type Project, type Release } from '../lib/api'
import { billSync, hasCosts, type SyncStatus } from '../lib/billSync'
import { routeHref, type Tab } from '../lib/nav'

/** One thing we asked the API: answered, not ours to see (403), or failed. */
export type Check<T> = { status: 'ok'; value: T } | { status: 'forbidden' } | { status: 'error' }
export type Facts = {
  connections?: Check<CloudConnection[]> // only asked of someone who manages connections
  accounts: Check<CloudAccount[]>
  discovered: Check<DiscoveredAccount[]>
  projects: Check<Project[]>
  bill: Check<SyncStatus[]>
  budgets: Check<Budget[]>
  roles: Check<AccessRole[]>
  releases: Check<Release[]>
}

export type StepId = 'connection' | 'accounts' | 'bill' | 'budget' | 'access' | 'ci'
export type Step = {
  id: StepId
  title: string
  why: string
  state: 'done' | 'todo' | 'unknown'
  /** Extra words on why a step is still open. */
  detail?: string
  tab: Tab
  action: string
  href: string
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

type Open = { done: boolean; detail?: string }
const decide = <T,>(c: Check<T>, f: (v: T) => Open): Pick<Step, 'state' | 'detail'> | null => {
  if (c.status === 'forbidden') return null
  if (c.status === 'error') return { state: 'unknown' }
  const o = f(c.value)
  return { state: o.done ? 'done' : 'todo', detail: o.done ? undefined : o.detail }
}

/** The steps this person can see, in the order a new admin does them. A step they may not look at is left out, not called "not done". */
export function buildSteps(facts: Facts, tenantSlug: string): Step[] {
  const found = (n: number) => (n > 0 ? `Keel found ${plural(n, 'account')} waiting to be registered.` : undefined)
  const rows: [Omit<Step, 'state' | 'detail' | 'href'>, Pick<Step, 'state' | 'detail'> | null][] = []
  if (facts.connections) {
    rows.push([
      { id: 'connection', title: 'Add a cloud connection and test it', why: 'Keel reads your cloud bill with a read-only key. Add the key, then press Test to check it works.', tab: 'connections', action: 'Open Connections' },
      decide(facts.connections, (cs) => ({
        done: cs.some((c) => c.last_test?.ok),
        detail: cs.length === 0 ? 'No connection added yet.' : cs.some((c) => c.last_test) ? 'The last test failed.' : 'Added, but not tested yet.',
      })),
    ])
  }
  rows.push(
    [
      { id: 'accounts', title: 'Register your cloud accounts', why: 'Put each cloud account under a project and environment, so its costs and findings have an owner.', tab: 'projects', action: 'Open Projects' },
      decide(facts.accounts, (as) => ({ done: as.some((a) => a.environment_id), detail: facts.discovered.status === 'ok' ? found(facts.discovered.value.filter((d) => !d.registered).length) : undefined })),
    ],
    [
      { id: 'bill', title: 'Load your first bill', why: 'Keel pulls the bill by itself once accounts are registered. Check here that costs have arrived.', tab: 'costs', action: 'Open Costs' },
      decide(facts.bill, (ss) => ({ done: hasCosts(ss), detail: ss.length === 0 ? 'No bill has been pulled yet.' : 'The last pull found no costs.' })),
    ],
    [
      // A budget belongs to a project, so with none the way forward is Projects.
      facts.projects.status === 'ok' && facts.projects.value.length === 0
        ? { id: 'budget', title: 'Create your first budget', why: 'A budget tells Keel when spending is heading over what you planned. It needs a project first.', tab: 'projects', action: 'Open Projects' }
        : { id: 'budget', title: 'Create your first budget', why: 'A budget tells Keel when spending is heading over what you planned.', tab: 'budgets', action: 'Create a budget' },
      decide(facts.budgets, (bs) => ({ done: bs.length > 0 })),
    ],
    [
      { id: 'access', title: 'Set up access roles', why: 'Let teams ask for time-limited access to an environment instead of keeping standing access.', tab: 'access', action: 'Open Access' },
      decide(facts.roles, (rs) => ({ done: rs.some((r) => r.state === 'active'), detail: rs.some((r) => r.state === 'requested') ? 'A role is waiting for approval.' : undefined })),
    ],
    [
      { id: 'ci', title: 'Connect your CI', why: 'When your pipeline publishes its first release, Keel can track and promote it.', tab: 'delivery', action: 'Open Delivery' },
      decide(facts.releases, (rs) => ({ done: rs.length > 0 })),
    ],
  )
  return rows.flatMap(([s, d]) => (d ? [{ ...s, ...d, href: routeHref({ tenant: tenantSlug, tab: s.tab }) }] : []))
}

/** The step to point at: the first one known to be open. A step that could not be checked is never it. */
export const nextStep = (steps: Step[]) => steps.find((s) => s.state === 'todo')
export const isComplete = (steps: Step[]) => steps.length > 0 && steps.every((s) => s.state === 'done')

async function check<T>(p: Promise<T>): Promise<Check<T>> {
  try {
    return { status: 'ok', value: await p }
  } catch (e) {
    return e instanceof ApiError && e.status === 403 ? { status: 'forbidden' } : { status: 'error' }
  }
}

export async function loadFacts(tenantId: string, withConnections: boolean): Promise<Facts> {
  const [conns, accounts, discovered, projects, bill, budgets, roles, releases] = await Promise.all([
    withConnections ? check(connections.list()) : undefined,
    check(api.cloudAccounts(tenantId)),
    check(api.discovered(tenantId)),
    check(api.projects(tenantId)),
    check(billSync.list(tenantId)),
    check(finops.budgets(tenantId)),
    check(accessApi.roles(tenantId)),
    check(delivery.releases(tenantId, { limit: 1 }).then((page) => page.items)),
  ])
  return { connections: conns, accounts, discovered, projects, bill, budgets, roles, releases }
}

/** Null while loading. Reads again each time the Budgets page opens, so a step finished elsewhere shows as done on return. */
export function useSetupFacts(tenantId: string, withConnections: boolean): Facts | null {
  const [state, setState] = useState<{ key: string; facts: Facts } | null>(null)
  const key = `${tenantId}:${withConnections}`
  useEffect(() => {
    let stale = false
    loadFacts(tenantId, withConnections).then((facts) => !stale && setState({ key, facts }))
    return () => {
      stale = true
    }
  }, [tenantId, withConnections, key])
  return state?.key === key ? state.facts : null
}
