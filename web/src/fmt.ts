/**
 * Every date, time, number and amount the portal shows is formatted here, in one locale and one shape,
 * so the same moment or sum never reads two ways. Nothing else in `src` may call `toLocale*` or `Intl`
 * (`pnpm run lint` fails if it does; the rules are in `.oxlintrc.json`).
 *
 * The text is assembled here from fixed tables and from the digits `Intl` hands back, never from its
 * wording, so it reads the same on every Node and browser whatever ICU/CLDR revision they ship
 * (the apostrophe in "Oct ’26", "Sep" against "Sept", U+202F in a time, "GMT+7" against "UTC+7").
 */
const LOCALE = 'en-GB-u-ca-gregory-nu-latn'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sept', 'Oct', 'Nov', 'Dec']
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const two = (n: number) => String(n).padStart(2, '0')

/** `timeZone` pins a zone (a deadline, or a test); left out, the reader's own zone is used. */
type Zone = { timeZone?: string }

const valid = (iso: string) => iso !== '' && !Number.isNaN(new Date(iso).getTime())

const formatters = new Map<string, Intl.DateTimeFormat>()

/** The wall clock in a zone, read from the numeric parts only, plus the zone's offset at that moment. */
function wall(iso: string, timeZone?: string) {
  const key = timeZone ?? ''
  let f = formatters.get(key)
  if (!f) {
    f = new Intl.DateTimeFormat(LOCALE, { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23', timeZone })
    formatters.set(key, f)
  }
  const ms = new Date(iso).getTime()
  const p: Record<string, number> = {}
  for (const { type, value } of f.formatToParts(ms)) p[type] = Number(value)
  const hour = p.hour % 24
  const offsetMin = Math.round((Date.UTC(p.year, p.month - 1, p.day, hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000) / 60000)
  return { year: p.year, month: p.month, day: p.day, hour, minute: p.minute, second: p.second, offsetMin, utc: /^(Etc\/)?UTC$/.test(f.resolvedOptions().timeZone) }
}

/** "GMT+7", "GMT+5:30", "GMT-8", and "UTC" for the UTC zone itself. */
function zoneName({ offsetMin, utc }: { offsetMin: number; utc: boolean }) {
  if (offsetMin === 0) return utc ? 'UTC' : 'GMT'
  const a = Math.abs(offsetMin)
  return `GMT${offsetMin < 0 ? '-' : '+'}${Math.floor(a / 60)}${a % 60 ? `:${two(a % 60)}` : ''}`
}

type Wall = ReturnType<typeof wall>
const day = (w: Wall) => `${w.day} ${MONTHS[w.month - 1]} ${w.year}`
const clock = (w: Wall) => `${two(w.hour)}:${two(w.minute)}`

/** "8 Nov 2026". Text that is not a date comes back as it was. */
export const date = (iso: string, { timeZone }: Zone = {}) => (valid(iso) ? day(wall(iso, timeZone)) : iso)

/** "31 Dec 2026" for a calendar day typed as "2026-12-31". It names the same day in every zone, never the one before. */
export const calendarDay = (ymd: string) => date(ymd, { timeZone: 'UTC' })

/** The instant, as ISO text, at which the reader's own calendar day "2026-12-31" begins, for a server filter. */
export function startOfLocalDay(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number)
  return new Date(y, m - 1, d).toISOString()
}

/** "15 Oct 2026, 18:19" in the reader's time zone, or in UTC with the suffix when a deadline must read the same for everyone. */
export function dateTime(iso: string, opts: Zone & { utc?: boolean } = {}): string {
  if (!valid(iso)) return iso
  const w = wall(iso, opts.utc ? 'UTC' : opts.timeZone)
  const text = `${day(w)}, ${clock(w)}`
  return opts.utc ? `${text} UTC` : text
}

/** "15 Oct 2026, 18:19:39 GMT+7": the full moment with its zone, for a tooltip. */
export function exactTime(iso: string, { timeZone }: Zone = {}): string {
  if (!valid(iso)) return iso
  const w = wall(iso, timeZone)
  return `${day(w)}, ${clock(w)}:${two(w.second)} ${zoneName(w)}`
}

/** "18:19". */
export const timeOfDay = (iso: string, { timeZone }: Zone = {}) => (valid(iso) ? clock(wall(iso, timeZone)) : iso)

/**
 * A month in UTC, so a billing month never slips a day: "Oct 2026". Takes a timestamp or "2026-10".
 * `long` spells the month out, `shortYear` gives "Oct ’26", `year: false` drops it, `dayOfMonth` gives "1 Oct".
 */
export function monthLabel(iso: string, o: { long?: boolean; shortYear?: boolean; year?: boolean; dayOfMonth?: boolean } = {}): string {
  const d = new Date(/^\d{4}-\d{2}$/.test(iso) ? `${iso}-01T00:00:00Z` : iso)
  if (Number.isNaN(d.getTime())) return iso
  const month = (o.long ? MONTHS_LONG : MONTHS)[d.getUTCMonth()]
  if (o.dayOfMonth) return `${d.getUTCDate()} ${month}`
  if (o.year === false) return month
  return o.shortYear ? `${month} ’${two(d.getUTCFullYear() % 100)}` : `${month} ${d.getUTCFullYear()}`
}

/** "3 hours ago" or "in 2 days"; pair it with `exactTime` in a tooltip. */
/** "2026-12" as "December 2026", and the short name of a month, for calendars. */
export const monthTitle = (ym: string) => `${MONTHS_LONG[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`
export const shortMonth = (month: number) => MONTHS[month - 1]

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

/** Rounds the way `Intl` does (a rule of the spec, not of the locale data) but keeps only its digits, then groups them here. */
function decimal(n: number, minFraction: number, maxFraction: number): string {
  if (!Number.isFinite(n)) return Number.isNaN(n) ? 'NaN' : n < 0 ? '-∞' : '∞'
  let sign = ''
  let integer = ''
  let fraction = ''
  for (const { type, value } of new Intl.NumberFormat(LOCALE, { useGrouping: false, minimumFractionDigits: minFraction, maximumFractionDigits: maxFraction }).formatToParts(n)) {
    if (type === 'minusSign') sign = '-'
    else if (type === 'integer') integer += value
    else if (type === 'fraction') fraction += value
  }
  return `${sign}${integer.replace(/\B(?=(\d{3})+$)/g, ',')}${fraction && `.${fraction}`}`
}

/** "1,234.50 THB". Estimates ("save about") drop the decimals. No value, or one that is not a number, is a dash. */
export function money(v: string | number | null | undefined, currency?: string, o: { estimate?: boolean } = {}): string {
  if (v === null || v === undefined || v === '') return '—'
  const n = typeof v === 'number' ? v : Number(v)
  if (!Number.isFinite(n)) return '—'
  const digits = o.estimate ? 0 : 2
  const text = decimal(n, digits, digits)
  return currency ? `${text} ${currency}` : text
}

const codes = 'THB|USD|CNY|EUR|GBP|JPY|SGD|HKD'

/** Rewrites "9850 THB" inside a sentence the server wrote as "9,850 THB". */
export const amountsIn = (text: string) => text.replace(new RegExp(`(\\d+(?:\\.\\d+)?) (${codes})\\b`, 'g'), (_, n: string, c: string) => money(n, c, { estimate: true }))

/** "a, b and c". */
export function list(items: string[]): string {
  if (items.length < 2) return items.join('')
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`
}

/** A count with thousands separators. */
export const number = (n: number) => decimal(n, 0, 3)

const COMPACT = [['', 1], ['k', 1e3], ['m', 1e6], ['bn', 1e9], ['tn', 1e12]] as const

/** "365k", for chart axes. */
export function compactNumber(n: number): string {
  if (!Number.isFinite(n)) return decimal(n, 0, 1)
  const scaled = (i: number) => decimal(n / COMPACT[i][1], 0, 1)
  let i = 0
  while (i + 1 < COMPACT.length && Math.abs(n) >= COMPACT[i + 1][1]) i++
  // 999,950 rounds to "1,000k", which reads "1m".
  while (i + 1 < COMPACT.length && Math.abs(Number(scaled(i).replaceAll(',', ''))) >= 1000) i++
  // Compact text groups from five digits on: "1000tn", "10,000tn".
  return `${scaled(i).replace(/^(-?\d),(\d{3})(?=\.|$)/, '$1$2')}${COMPACT[i][0]}`
}
