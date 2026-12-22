export type Per = 'day' | 'year'

export const daysInYear = (year: number) => (Date.UTC(year + 1, 0, 1) - Date.UTC(year, 0, 1)) / 86400000

/** A budget is stored as its yearly total; every day's share of a year typed per day is then exactly that amount. */
export const yearlyAmount = (value: number, per: Per, year: number) => String(Number((per === 'day' ? value * daysInYear(year) : value).toFixed(2)))

/** How a stored yearly total was most likely typed: a whole number of cents per day reads back as per day. */
export function typedAs(yearly: string, year: number): { value: string; per: Per } {
  const daily = Number(yearly) / daysInYear(year)
  return Math.abs(daily * 100 - Math.round(daily * 100)) < 1e-6 ? { value: String(Math.round(daily * 100) / 100), per: 'day' } : { value: yearly, per: 'year' }
}
