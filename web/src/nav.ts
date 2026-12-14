import { useSyncExternalStore } from 'react'

/** The portal's pages, grouped by the question each answers. The order here is the order on screen. */
export const groups = [
  { name: 'Cost', pages: [['budgets', 'Budgets'], ['costs', 'Costs'], ['savings', 'Savings']] },
  { name: 'Risk', pages: [['findings', 'Findings'], ['security', 'Security'], ['compliance', 'Compliance']] },
  { name: 'Delivery', pages: [['delivery', 'Delivery'], ['insights', 'Insights']] },
  { name: 'Govern', pages: [['access', 'Access'], ['projects', 'Projects'], ['activity', 'Activity'], ['connections', 'Connections']] },
] as const

export type Tab = (typeof groups)[number]['pages'][number][0]

const labels = new Map<string, string>(groups.flatMap((g): (readonly [string, string])[] => [...g.pages]))
export const tabLabel = (t: Tab): string => labels.get(t) ?? t
const isTab = (s: string): s is Tab => labels.has(s)

/** What the address says: all parts optional, because a bare address is a valid first visit. */
export type Route = { tenant?: string; tab?: Tab; finding?: string }

/** Tenant, page and (for the Compliance to Findings jump) finding live in the hash, so any static host serves the app and Back works. */
export function routeHref(r: { tenant: string; tab: Tab; finding?: string }): string {
  const query = r.finding ? `?finding=${encodeURIComponent(r.finding)}` : ''
  return `#/t/${encodeURIComponent(r.tenant)}/${r.tab}${query}`
}

export function parseRoute(hash: string): Route {
  const m = /^#\/t\/([^/?]+)(?:\/([^/?]+))?(?:\?(.*))?$/.exec(hash)
  if (!m) return {}
  let tenant: string
  try {
    tenant = decodeURIComponent(m[1])
  } catch {
    return {} // a typed or damaged address (a lone %) reads as a bare one; the shell then opens the first tenant on Budgets
  }
  const route: Route = { tenant }
  if (m[2] && isTab(m[2])) route.tab = m[2]
  const finding = new URLSearchParams(m[3]).get('finding')
  if (route.tab && finding) route.finding = finding
  return route
}

const subscribe = (notify: () => void) => {
  window.addEventListener('hashchange', notify)
  return () => window.removeEventListener('hashchange', notify)
}

/** The current hash; re-renders on Back, Forward, a followed link or a typed address. */
export const useHash = () => useSyncExternalStore(subscribe, () => window.location.hash, () => '')
