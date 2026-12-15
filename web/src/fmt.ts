/**
 * Every date, time, number and amount the portal shows is formatted here, in one locale and one shape,
 * so the same moment or sum never reads two ways. Nothing else in `src` may call `toLocale*` or `Intl`
 * (the `adhoc.test.ts` guard fails if it does).
 */
const LOCALE = 'en-GB'

/** `timeZone` pins a zone (a deadline, or a test); left out, the reader's own zone is used. */
type Zone = { timeZone?: string }

const valid = (iso: string) => iso !== '' && !Number.isNaN(new Date(iso).getTime())

/** "8 Nov 2026". Text that is not a date comes back as it was. */
export const date = (iso: string, { timeZone }: Zone = {}) => (valid(iso) ? new Date(iso).toLocaleDateString(LOCALE, { day: 'numeric', month: 'short', year: 'numeric', timeZone }) : iso)

/** "15 Oct 2026, 18:19" in the reader's time zone, or in UTC with the suffix when a deadline must read the same for everyone. */
export function dateTime(iso: string, opts: Zone & { utc?: boolean } = {}): string {
  if (!valid(iso)) return iso
  const timeZone = opts.utc ? 'UTC' : opts.timeZone
  const text = new Date(iso).toLocaleString(LOCALE, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone })
  return opts.utc ? `${text} UTC` : text
}

/** "15 Oct 2026, 18:19:39 GMT+7": the full moment with its zone, for a tooltip. */
export function exactTime(iso: string, { timeZone }: Zone = {}): string {
  if (!valid(iso)) return iso
  return new Date(iso).toLocaleString(LOCALE, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZoneName: 'short', timeZone })
}

/** "18:19". */
export const timeOfDay = (iso: string, { timeZone }: Zone = {}) => (valid(iso) ? new Date(iso).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone }) : iso)

/**
 * A month in UTC, so a billing month never slips a day: "Oct 2026". Takes a timestamp or "2026-10".
 * `long` spells the month out, `shortYear` gives "Oct 26", `year: false` drops it, `dayOfMonth` gives "1 Oct".
 */
export function monthLabel(iso: string, o: { long?: boolean; shortYear?: boolean; year?: boolean; dayOfMonth?: boolean } = {}): string {
  const d = new Date(/^\d{4}-\d{2}$/.test(iso) ? `${iso}-01T00:00:00Z` : iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleDateString(LOCALE, {
    month: o.long ? 'long' : 'short',
    ...(o.dayOfMonth && { day: 'numeric' as const }),
    ...(o.year !== false && !o.dayOfMonth && { year: o.shortYear ? ('2-digit' as const) : ('numeric' as const) }),
    timeZone: 'UTC',
  })
}

/** "3 hours ago" or "in 2 days"; pair it with `exactTime` in a tooltip. */
export function relativeTime(iso: string, now = Date.now()): string {
  if (!valid(iso)) return iso
  const s = Math.round((new Date(iso).getTime() - now) / 1000)
  const a = Math.abs(s)
  if (a < 45) return 'just now'
  const [n, unit] = a < 3600 ? [Math.max(1, Math.floor(a / 60)), 'minute'] : a < 86400 ? [Math.floor(a / 3600), 'hour'] : [Math.floor(a / 86400), 'day']
  const words = `${n} ${unit}${n === 1 ? '' : 's'}`
  return s < 0 ? `${words} ago` : `in ${words}`
}

const RECENT = 7 * 86400

/** What to print for a moment: relative within a week either way, absolute beyond, and the exact time with its zone for the tooltip. */
export function moment(iso: string, o: Zone & { now?: number } = {}): { text: string; title: string } {
  const now = o.now ?? Date.now()
  const recent = valid(iso) && Math.abs(new Date(iso).getTime() - now) / 1000 < RECENT
  return { text: recent ? relativeTime(iso, now) : dateTime(iso, o), title: exactTime(iso, o) }
}

/** "1,234.50 THB". Estimates ("save about") drop the decimals. No value, or one that is not a number, is a dash. */
export function money(v: string | number | null | undefined, currency?: string, o: { estimate?: boolean } = {}): string {
  if (v === null || v === undefined || v === '') return '—'
  const n = typeof v === 'number' ? v : Number(v)
  if (!Number.isFinite(n)) return '—'
  const digits = o.estimate ? 0 : 2
  const text = n.toLocaleString(LOCALE, { minimumFractionDigits: digits, maximumFractionDigits: digits })
  return currency ? `${text} ${currency}` : text
}

const codes = 'THB|USD|CNY|EUR|GBP|JPY|SGD|HKD'

/** Rewrites "9850 THB" inside a sentence the server wrote as "9,850 THB". */
export const amountsIn = (text: string) => text.replace(new RegExp(`(\\d+(?:\\.\\d+)?) (${codes})\\b`, 'g'), (_, n: string, c: string) => money(n, c, { estimate: true }))

/** "a, b and c". */
export const list = (items: string[]) => new Intl.ListFormat(LOCALE).format(items)

/** A count with thousands separators. */
export const number = (n: number) => n.toLocaleString(LOCALE)

/** "365K", for chart axes. */
export const compactNumber = (n: number) => n.toLocaleString(LOCALE, { notation: 'compact', maximumFractionDigits: 1 })
