import type { Finding } from './api'
import { findingKind, severity } from './labels'

export const severities = ['critical', 'high', 'medium', 'low'] as const
export const sorts = ['severity', 'age', 'due'] as const
export const statuses = ['open', 'resolved', 'all'] as const

export type FindingFilter = { severity: string; kind: string; overdue: boolean }
export const sortNames: Record<(typeof sorts)[number], string> = { severity: 'Most severe first', age: 'Oldest first', due: 'Due soonest' }

const rank = (s: string) => {
  const i = (severities as readonly string[]).indexOf(s)
  return i < 0 ? severities.length : i
}
const when = (iso: string | null | undefined, missing: number) => (iso ? new Date(iso).getTime() : missing)

/** Every comparison ends in 0 for a tie, and `Array.sort` is stable, so equal findings keep the order the server gave them. */
const compare: Record<(typeof sorts)[number], (a: Finding, b: Finding) => number> = {
  severity: (a, b) => rank(a.severity) - rank(b.severity),
  age: (a, b) => when(a.first_seen_at, Infinity) - when(b.first_seen_at, Infinity) || 0,
  // Findings with no deadline go last, however the sort runs.
  due: (a, b) => {
    const [x, y] = [when(a.due_at, Infinity), when(b.due_at, Infinity)]
    return x === y ? 0 : x < y ? -1 : 1
  },
}

export const sortFindings = (items: readonly Finding[], by: (typeof sorts)[number]): Finding[] => [...items].sort(compare[by])

const matches = (f: Finding, want: FindingFilter, skip?: 'severity') =>
  (skip === 'severity' || want.severity === '' || f.severity === want.severity) && (want.kind === '' || f.kind === want.kind) && (!want.overdue || Boolean(f.overdue_at))

export const filterFindings = (items: readonly Finding[], want: FindingFilter) => items.filter((f) => matches(f, want))

/** Counts per severity among findings that pass every filter except severity, so the chips add up to what the other filters leave. */
export function severityCounts(items: readonly Finding[], want: FindingFilter) {
  const counts = Object.fromEntries(severities.map((s) => [s, 0])) as Record<(typeof severities)[number], number>
  let all = 0
  for (const f of items) {
    if (!matches(f, want, 'severity')) continue
    all++
    if (f.severity in counts) counts[f.severity as (typeof severities)[number]]++
  }
  return { all, counts }
}

/** The kinds present in the list, named in words and counted, so the kind menu never offers an empty choice. */
export function kindOptions(items: readonly Finding[]) {
  const n = new Map<string, number>()
  for (const f of items) n.set(f.kind, (n.get(f.kind) ?? 0) + 1)
  return [...n].map(([kind, count]) => ({ kind, count, name: findingKind(kind) })).sort((a, b) => a.name.localeCompare(b.name))
}

/** The filters that are on, in words, for the "nothing matches" message. */
export function describeFilter(want: FindingFilter): string[] {
  return [want.severity && `${severity(want.severity).text} severity`, want.kind && findingKind(want.kind), want.overdue && 'overdue only'].filter((x): x is string => Boolean(x))
}
