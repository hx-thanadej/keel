import { describe, expect, it } from 'vitest'
import { amountsIn, compactNumber, date, dateTime, exactTime, money, monthLabel, moment, number, relativeTime, timeOfDay } from '../fmt'

const NOW = Date.parse('2026-10-15T12:00:00Z')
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
    expect(monthLabel('2026-10', { long: true })).toBe('October 2026')
    expect(monthLabel('2026-10-01T00:00:00Z', { shortYear: true })).toBe('Oct ’26')
    expect(monthLabel('2026-10-01T00:00:00Z', { dayOfMonth: true })).toBe('1 Oct')
    expect(monthLabel('2026-10-01T00:00:00Z', { year: false })).toBe('Oct')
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
})
