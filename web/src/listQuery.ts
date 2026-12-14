import { useHash } from './nav'

/** The hash is `#/t/<tenant>/<page>?<query>`; the query belongs to the page and holds its filters, sort and page number. */
const split = (hash: string): [path: string, query: URLSearchParams] => {
  const i = hash.indexOf('?')
  return i < 0 ? [hash, new URLSearchParams()] : [hash.slice(0, i), new URLSearchParams(hash.slice(i + 1))]
}

/**
 * Replaces the page's query without adding a history entry, so Back leaves the page instead of undoing each click.
 * Nothing but `hashchange` tells React the hash moved, and `replaceState` fires none, so it is sent by hand.
 */
function writeQuery(patch: Record<string, string>) {
  const [path, query] = split(window.location.hash)
  for (const [k, v] of Object.entries(patch)) {
    if (v === '') query.delete(k)
    else query.set(k, v)
  }
  const text = query.toString()
  const base = window.location.href.split('#')[0]
  window.history.replaceState(null, '', `${base}${path}${text ? `?${text}` : ''}`)
  window.dispatchEvent(new HashChangeEvent('hashchange'))
}

/**
 * A page's view state, kept in the address. Every key has a default, a key at its default is left out of the
 * address (so a clean link stays clean), and a value the page does not understand reads as the default.
 * A page that has a `page` key goes back to page 1 whenever anything else changes, because the old page may not exist any more.
 */
export function useQueryState<K extends string>(defaults: Record<K, string>, allowed: Partial<Record<K, readonly string[]>> = {}) {
  const [, query] = split(useHash())
  const state = {} as Record<K, string>
  for (const k of Object.keys(defaults) as K[]) {
    const v = query.get(k)
    const ok = v !== null && v !== '' && (allowed[k]?.includes(v) ?? true)
    state[k] = ok ? v : defaults[k]
  }
  const set = (patch: Partial<Record<K, string>>) => {
    const next: Partial<Record<string, string>> = { ...patch }
    if (!('page' in patch) && 'page' in defaults) next.page = defaults['page' as K]
    writeQuery(Object.fromEntries(Object.entries(next).map(([k, v]) => [k, v === defaults[k as K] ? '' : (v ?? '')])))
  }
  /** Drops the named keys (all of them when none are named); keys it is not told about, such as a sort order, stay. */
  const clear = (keys: K[] = Object.keys(defaults) as K[]) => writeQuery(Object.fromEntries(keys.map((k) => [k, ''])))
  return { state, set, clear }
}

export type Page<T> = { rows: T[]; page: number; pages: number; from: number; to: number; total: number }

/** One page of a list. A page past the end reads as the last one, so a stale link still shows something. */
export function paginate<T>(items: readonly T[], requested: string | number, size: number): Page<T> {
  const total = items.length
  const pages = Math.max(1, Math.ceil(total / size))
  const asked = Math.floor(Number(requested))
  const page = Math.min(pages, Number.isFinite(asked) && asked >= 1 ? asked : 1)
  const start = (page - 1) * size
  return { rows: items.slice(start, start + size), page, pages, from: total === 0 ? 0 : start + 1, to: Math.min(total, start + size), total }
}
