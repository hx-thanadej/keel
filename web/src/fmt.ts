/** Dates and times, in one locale and one shape, so the same moment never reads two ways. */
const LOCALE = 'en-GB'

const valid = (iso: string) => iso !== '' && !Number.isNaN(new Date(iso).getTime())

/** "8 Nov 2026". Text that is not a date comes back as it was. */
export const date = (iso: string) => (valid(iso) ? new Date(iso).toLocaleDateString(LOCALE, { day: 'numeric', month: 'short', year: 'numeric' }) : iso)

/** "15 Oct 2026, 18:19" in the reader's time zone, or in UTC with the suffix when a deadline must read the same for everyone. */
export function dateTime(iso: string, opts: { utc?: boolean } = {}): string {
  if (!valid(iso)) return iso
  const text = new Date(iso).toLocaleString(LOCALE, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', ...(opts.utc && { timeZone: 'UTC' }) })
  return opts.utc ? `${text} UTC` : text
}

/** "3 hours ago" or "in 2 days"; pair it with `dateTime` in a tooltip. */
export function relativeTime(iso: string, now = Date.now()): string {
  const s = Math.round((new Date(iso).getTime() - now) / 1000)
  const a = Math.abs(s)
  if (a < 45) return 'just now'
  const [n, unit] = a < 3600 ? [Math.max(1, Math.floor(a / 60)), 'minute'] : a < 86400 ? [Math.floor(a / 3600), 'hour'] : [Math.floor(a / 86400), 'day']
  const words = `${n} ${unit}${n === 1 ? '' : 's'}`
  return s < 0 ? `${words} ago` : `in ${words}`
}
