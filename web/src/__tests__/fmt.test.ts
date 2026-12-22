import { describe, expect, it } from 'vitest'
import { amountsIn, compactNumber, date, dateTime, exactTime, list, money, monthLabel, moment, number, relativeTime, timeOfDay } from '../lib/fmt'

const NOW = Date.parse('2026-10-15T12:00:00Z')
const pad2 = (n: number) => String(n).padStart(2, '0')
const ago = (seconds: number) => new Date(NOW - seconds * 1000).toISOString()

describe('dates and times', () => {
  it('reads one way everywhere: day month year, 24-hour clock', () => {
    expect(date('2026-11-08T00:00:00Z', { timeZone: 'UTC' })).toBe('8 Nov 2026')
    expect(dateTime('2026-10-15T18:19:39Z', { timeZone: 'UTC' })).toBe('15 Oct 2026, 18:19')
    expect(timeOfDay('2026-10-15T18:19:39Z', { timeZone: 'UTC' })).toBe('18:19')
  })

  it('shows the same moment in the reader zone, or in UTC when a deadline must read the same for everyone', () => {
    const iso = '2026-10-15T18:30:00Z'
    expect(dateTime(iso, { timeZone: 'Asia/Bangkok' })).toBe('16 Oct 2026, 01:30')
    expect(dateTime(iso, { timeZone: 'America/Los_Angeles' })).toBe('15 Oct 2026, 11:30')
    expect(dateTime(iso, { utc: true })).toBe('15 Oct 2026, 18:30 UTC')
  })

  it('moves the calendar day with the zone', () => {
    expect(date('2026-10-15T20:00:00Z', { timeZone: 'Asia/Bangkok' })).toBe('16 Oct 2026')
    expect(date('2026-10-15T20:00:00Z', { timeZone: 'UTC' })).toBe('15 Oct 2026')
  })

  it('names the time zone in the exact text used on hover', () => {
    expect(exactTime('2026-10-15T18:19:39Z', { timeZone: 'Asia/Bangkok' })).toBe('16 Oct 2026, 01:19:39 GMT+7')
    expect(exactTime('2026-10-15T18:19:39Z', { timeZone: 'UTC' })).toBe('15 Oct 2026, 18:19:39 UTC')
  })

  it('hands back text that is not a date as it was, instead of "Invalid Date"', () => {
    expect(date('')).toBe('')
    expect(dateTime('soon')).toBe('soon')
    expect(exactTime('nope')).toBe('nope')
    expect(timeOfDay('nope')).toBe('nope')
    expect(relativeTime('nope', NOW)).toBe('nope')
  })

  it('names months in UTC, so a billing month never slips a day', () => {
    expect(monthLabel('2026-10-01T00:00:00Z')).toBe('Oct 2026')
    expect(monthLabel('2026-09-30T23:59:59Z')).toBe('Sept 2026')
    expect(monthLabel('2026-12-31T23:59:59Z')).toBe('Dec 2026')
    expect(monthLabel('2026-10', { long: true })).toBe('October 2026')
    expect(monthLabel('2026-10-01T00:00:00Z', { shortYear: true })).toBe('Oct ’26')
    expect(monthLabel('2026-10-01T00:00:00Z', { dayOfMonth: true })).toBe('1 Oct')
    expect(monthLabel('2026-10-01T00:00:00Z', { year: false })).toBe('Oct')
  })

  /**
   * The exact text for a table of moments, written out by hand. It must hold on every Node and ICU version and
   * under any TZ, so nothing here is computed with `Intl`. Update a row only to change what the portal prints.
   */
  describe('exact text for a table of moments', () => {
    type Row = [iso: string, timeZone: string, date: string, dateTime: string, exactTime: string, timeOfDay: string]
    const rows: Row[] = [
      ['2026-10-15T18:19:39Z', 'UTC', '15 Oct 2026', '15 Oct 2026, 18:19', '15 Oct 2026, 18:19:39 UTC', '18:19'],
      ['2026-10-15T18:19:39Z', 'Asia/Bangkok', '16 Oct 2026', '16 Oct 2026, 01:19', '16 Oct 2026, 01:19:39 GMT+7', '01:19'],
      ['2026-10-15T18:19:39Z', 'America/Los_Angeles', '15 Oct 2026', '15 Oct 2026, 11:19', '15 Oct 2026, 11:19:39 GMT-7', '11:19'],
      ['2026-12-15T18:19:39Z', 'America/Los_Angeles', '15 Dec 2026', '15 Dec 2026, 10:19', '15 Dec 2026, 10:19:39 GMT-8', '10:19'],
      ['2026-07-15T18:19:39Z', 'Asia/Kolkata', '15 Jul 2026', '15 Jul 2026, 23:49', '15 Jul 2026, 23:49:39 GMT+5:30', '23:49'],
      ['2026-12-15T18:19:39Z', 'Asia/Kathmandu', '16 Dec 2026', '16 Dec 2026, 00:04', '16 Dec 2026, 00:04:39 GMT+5:45', '00:04'],
      ['2026-12-15T18:19:39Z', 'Australia/Lord_Howe', '16 Dec 2026', '16 Dec 2026, 05:19', '16 Dec 2026, 05:19:39 GMT+11', '05:19'],
      ['2026-07-15T18:19:39Z', 'Australia/Lord_Howe', '16 Jul 2026', '16 Jul 2026, 04:49', '16 Jul 2026, 04:49:39 GMT+10:30', '04:49'],
      ['2026-07-15T18:19:39Z', 'Europe/London', '15 Jul 2026', '15 Jul 2026, 19:19', '15 Jul 2026, 19:19:39 GMT+1', '19:19'],
      ['2026-12-15T18:19:39Z', 'Europe/London', '15 Dec 2026', '15 Dec 2026, 18:19', '15 Dec 2026, 18:19:39 GMT', '18:19'],
      ['2026-01-01T00:00:00Z', 'UTC', '1 Jan 2026', '1 Jan 2026, 00:00', '1 Jan 2026, 00:00:00 UTC', '00:00'],
      ['2026-09-30T23:59:59Z', 'UTC', '30 Sept 2026', '30 Sept 2026, 23:59', '30 Sept 2026, 23:59:59 UTC', '23:59'],
      ['2026-12-31T20:00:00Z', 'Asia/Bangkok', '1 Jan 2027', '1 Jan 2027, 03:00', '1 Jan 2027, 03:00:00 GMT+7', '03:00'],
      ['2026-03-08T10:00:00Z', 'America/Los_Angeles', '8 Mar 2026', '8 Mar 2026, 03:00', '8 Mar 2026, 03:00:00 GMT-7', '03:00'],
      ['2026-11-01T09:30:00Z', 'America/Los_Angeles', '1 Nov 2026', '1 Nov 2026, 01:30', '1 Nov 2026, 01:30:00 GMT-8', '01:30'],
      ['2000-02-29T12:00:00Z', 'UTC', '29 Feb 2000', '29 Feb 2000, 12:00', '29 Feb 2000, 12:00:00 UTC', '12:00'],
    ]

    it.each(rows)('%s in %s', (iso, timeZone, d, dt, exact, time) => {
      expect({ date: date(iso, { timeZone }), dateTime: dateTime(iso, { timeZone }), exactTime: exactTime(iso, { timeZone }), timeOfDay: timeOfDay(iso, { timeZone }) }).toEqual({ date: d, dateTime: dt, exactTime: exact, timeOfDay: time })
    })

    it('reads the reader zone the way the platform clock does, whatever TZ the tests run under', () => {
      const iso = '2026-10-15T18:19:39Z'
      const at = new Date(iso)
      const pad = (n: number) => String(n).padStart(2, '0')
      expect(timeOfDay(iso)).toBe(`${pad(at.getHours())}:${pad(at.getMinutes())}`)
      expect(date(iso)).toBe(`${at.getDate()} Oct 2026`)
      expect(dateTime(iso, { utc: true })).toBe('15 Oct 2026, 18:19 UTC')
    })

    it('prints plain characters only: no no-break or narrow spaces, no locale-specific marks', () => {
      const out = rows.flatMap(([iso, timeZone]) => [date(iso, { timeZone }), dateTime(iso, { timeZone }), exactTime(iso, { timeZone }), timeOfDay(iso, { timeZone }), dateTime(iso, { utc: true })])
      out.push(...Array.from({ length: 12 }, (_, m) => monthLabel(`2026-${pad2(m + 1)}`, { long: true })), ...Array.from({ length: 12 }, (_, m) => monthLabel(`2026-${pad2(m + 1)}`, { shortYear: true })))
      out.push(money(-1234567.891, 'THB'), money(1.005), number(1234567.891), compactNumber(1260000), list(['a', 'b', 'c']), relativeTime(ago(3 * 3600), NOW))
      for (const text of out) expect(text).toMatch(/^[\x20-\x7e’]+$/)
    })

    it('names all twelve months, September with the "Sept" en-GB uses', () => {
      const months = Array.from({ length: 12 }, (_, m) => monthLabel(`2026-${pad2(m + 1)}`))
      expect(months).toEqual(['Jan 2026', 'Feb 2026', 'Mar 2026', 'Apr 2026', 'May 2026', 'Jun 2026', 'Jul 2026', 'Aug 2026', 'Sept 2026', 'Oct 2026', 'Nov 2026', 'Dec 2026'])
      expect(Array.from({ length: 12 }, (_, m) => monthLabel(`2026-${pad2(m + 1)}`, { long: true, year: false }))).toEqual(['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'])
      expect(Array.from({ length: 12 }, (_, m) => monthLabel(`2026-${pad2(m + 1)}`, { shortYear: true }))[8]).toBe('Sept ’26')
    })
  })

  describe('relative time boundaries', () => {
    it.each([
      [0, 'just now'],
      [44, 'just now'],
      [45, '1 minute ago'],
      [119, '1 minute ago'],
      [120, '2 minutes ago'],
      [3599, '59 minutes ago'],
      [3600, '1 hour ago'],
      [7199, '1 hour ago'],
      [86399, '23 hours ago'],
      [86400, '1 day ago'],
      [172800, '2 days ago'],
    ])('%i seconds before now reads "%s"', (s, text) => {
      expect(relativeTime(ago(s), NOW)).toBe(text)
    })

    it('reads the future the other way round', () => {
      expect(relativeTime(ago(-7200), NOW)).toBe('in 2 hours')
      expect(relativeTime(ago(-86400 * 3), NOW)).toBe('in 3 days')
      expect(relativeTime(ago(-10), NOW)).toBe('just now')
    })
  })

  describe('moment: relative when recent, absolute otherwise, exact time on hover', () => {
    it('says "3 hours ago" for something recent and keeps the exact time for the tooltip', () => {
      const m = moment(ago(3 * 3600), { now: NOW, timeZone: 'UTC' })
      expect(m.text).toBe('3 hours ago')
      expect(m.title).toBe('15 Oct 2026, 09:00:00 UTC')
    })

    it('switches to the absolute date at 7 days, the last relative moment being 6 days 23 hours', () => {
      expect(moment(ago(7 * 86400 - 3600), { now: NOW, timeZone: 'UTC' }).text).toBe('6 days ago')
      expect(moment(ago(7 * 86400), { now: NOW, timeZone: 'UTC' }).text).toBe('8 Oct 2026, 12:00')
    })

    it('treats an upcoming deadline the same way', () => {
      expect(moment(ago(-2 * 86400), { now: NOW, timeZone: 'UTC' }).text).toBe('in 2 days')
      expect(moment(ago(-30 * 86400), { now: NOW, timeZone: 'UTC' }).text).toBe('14 Nov 2026, 12:00')
    })
  })
})

describe('money', () => {
  it('groups thousands and puts the currency code after, with two decimals', () => {
    expect(money('1234567.5', 'THB')).toBe('1,234,567.50 THB')
    expect(money(365000, 'USD')).toBe('365,000.00 USD')
    expect(money(0, 'THB')).toBe('0.00 THB')
  })

  it('keeps the sign on a negative amount', () => {
    expect(money(-1234.5, 'THB')).toBe('-1,234.50 THB')
    expect(money('-0.5', 'USD')).toBe('-0.50 USD')
  })

  it('stays exact for large amounts', () => {
    expect(money('987654321012.34', 'THB')).toBe('987,654,321,012.34 THB')
  })

  it('leaves the code out when the currency is not known, and shows a dash for no value', () => {
    expect(money(1500)).toBe('1,500.00')
    expect(money(null, 'THB')).toBe('—')
    expect(money(undefined)).toBe('—')
    expect(money('', 'THB')).toBe('—')
    expect(money('abc', 'THB')).toBe('—')
  })

  it('rounds an estimate to whole units, since "about 9,850 THB" is not more exact with satang', () => {
    expect(money('9850.4', 'THB', { estimate: true })).toBe('9,850 THB')
    expect(money(12499.6, 'USD', { estimate: true })).toBe('12,500 USD')
  })

  it('rewrites amounts that sit inside a sentence from the server', () => {
    expect(amountsIn('Downsize vm-1: save about 9850 THB/month')).toBe('Downsize vm-1: save about 9,850 THB/month')
    expect(amountsIn('save about 1234567.89 USD/month')).toBe('save about 1,234,568 USD/month')
    expect(amountsIn('4 replicas on 3 nodes, 12 vCPU')).toBe('4 replicas on 3 nodes, 12 vCPU')
  })
})

describe('numbers', () => {
  it('groups counts', () => {
    expect(number(2002)).toBe('2,002')
    expect(number(0)).toBe('0')
    expect(number(-1500)).toBe('-1,500')
  })

  it('shortens axis labels', () => {
    expect(compactNumber(365000)).toBe('365k')
    expect(compactNumber(1260000)).toBe('1.3m')
    expect(compactNumber(0)).toBe('0')
  })

  it('shortens axis labels at every size, rolling up when rounding reaches the next unit', () => {
    expect(compactNumber(999)).toBe('999')
    expect(compactNumber(999.96)).toBe('1k')
    expect(compactNumber(1500)).toBe('1.5k')
    expect(compactNumber(12345)).toBe('12.3k')
    expect(compactNumber(999949)).toBe('999.9k')
    expect(compactNumber(999950)).toBe('1m')
    expect(compactNumber(1e9)).toBe('1bn')
    expect(compactNumber(2.5e12)).toBe('2.5tn')
    expect(compactNumber(1e15)).toBe('1000tn')
    expect(compactNumber(1e16)).toBe('10,000tn')
    expect(compactNumber(-1500)).toBe('-1.5k')
  })

  it('rounds half up on the decimal, as written, and keeps the sign of a tiny negative', () => {
    expect(money(1.005)).toBe('1.01')
    expect(money(2.675, 'USD')).toBe('2.68 USD')
    expect(money(-0.0001, 'THB')).toBe('-0.00 THB')
    expect(number(1234.5678)).toBe('1,234.568')
    expect(number(999)).toBe('999')
    expect(number(1000)).toBe('1,000')
  })
})

describe('lists', () => {
  it('joins with commas and "and", no Oxford comma', () => {
    expect(list([])).toBe('')
    expect(list(['a'])).toBe('a')
    expect(list(['a', 'b'])).toBe('a and b')
    expect(list(['a', 'b', 'c'])).toBe('a, b and c')
    expect(list(['a', 'b', 'c', 'd'])).toBe('a, b, c and d')
  })
})
