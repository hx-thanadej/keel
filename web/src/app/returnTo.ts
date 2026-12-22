import { parseRoute, routeHref } from '../lib/nav'

const KEY = 'keel.returnTo'
/** As long as the server keeps a login in progress (oidcauth.go, 10 minutes). */
const TTL_MS = 10 * 60 * 1000

/** The address as a route, or null for one that names no page. Rebuilt from the parsed parts, so nothing else the hash carried is kept. */
function canonical(hash: string): string | null {
  const r = parseRoute(hash)
  return r.tenant && r.tab ? routeHref({ tenant: r.tenant, tab: r.tab, finding: r.finding }) : null
}

/** Before the browser leaves for the identity provider: the hash does not travel in return_to, so the page the person asked for waits here. */
export function rememberPage(hash: string, now = Date.now()) {
  const href = canonical(hash)
  try {
    if (href) sessionStorage.setItem(KEY, JSON.stringify({ href, at: now }))
    else sessionStorage.removeItem(KEY)
  } catch {
    // storage blocked: sign-in still works and lands on the first page
  }
}

/** After sign-in: the remembered page, once, and only when the address is still a bare one and the wait was short. */
export function takeRememberedPage(currentHash: string, now = Date.now()): string | null {
  let saved: { href?: unknown; at?: unknown } | null = null
  try {
    const raw = sessionStorage.getItem(KEY)
    sessionStorage.removeItem(KEY)
    saved = raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
  if (!saved || typeof saved.href !== 'string' || typeof saved.at !== 'number') return null
  if (now - saved.at > TTL_MS || now < saved.at) return null
  if (parseRoute(currentHash).tenant) return null
  return canonical(saved.href)
}
