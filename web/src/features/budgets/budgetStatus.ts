import type { BudgetStatus } from '../../lib/api'
import { money } from '../../lib/fmt'

/** How spend stands against the budget, in words: to date first, then where the forecast is heading. */
export function varianceStatus(st: BudgetStatus) {
  const v = Number(st.variance)
  const r = v / (Number(st.budget_to_date) || 1)
  const by = `by ${money(String(Math.abs(v).toFixed(2)), st.currency)}`
  if (r <= 0 && st.period !== 'day' && st.forecast && Number(st.forecast) > Number(st.budget)) return { cls: 'warning', icon: '!', text: 'On course to go over', by: '' }
  if (r <= 0) return { cls: 'good', icon: '✓', text: 'Under budget', by }
  if (r < 0.1) return { cls: 'warning', icon: '!', text: 'Slightly over', by }
  if (r < 0.25) return { cls: 'serious', icon: '!', text: 'Over budget', by }
  return { cls: 'critical', icon: '✕', text: 'Well over budget', by }
}

/** Each day's (or month's) figures added to all before it; days with no actual yet stay empty. */
export function runningTotals(series: { start: string; budget: string; actual: string }[]) {
  let budget = 0
  let actual = 0
  return series.map((p) => {
    budget += Number(p.budget)
    if (p.actual !== '') actual += Number(p.actual)
    return { start: p.start, budget: budget.toFixed(2), actual: p.actual === '' ? '' : actual.toFixed(2) }
  })
}
