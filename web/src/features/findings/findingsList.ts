import type { Finding } from '../../lib/api'
import { findingKind, severity } from '../../lib/labels'

export const severities = ['critical', 'high', 'medium', 'low'] as const
export const sorts = ['severity', 'age', 'due'] as const
export const statuses = ['open', 'resolved', 'all'] as const

export type FindingFilter = { severity: string; kind: string; overdue: boolean }
export const sortNames: Record<(typeof sorts)[number], string> = { severity: 'Most severe first', age: 'Oldest first', due: 'Due soonest' }

/** The kinds the server counted, named in words, so the kind menu never offers an empty choice. The chosen kind stays on the menu even when the other filters leave none of it. */
export function kindOptions(counts: Record<string, number>, chosen: string) {
  const kinds = new Set(Object.keys(counts))
  if (chosen) kinds.add(chosen)
  return [...kinds].map((kind) => ({ kind, count: counts[kind] ?? 0, name: findingKind(kind) })).sort((a, b) => a.name.localeCompare(b.name))
}

/** The filters that are on, in words, for the "nothing matches" message. */
export function describeFilter(want: FindingFilter): string[] {
  return [want.severity && `${severity(want.severity).text} severity`, want.kind && findingKind(want.kind), want.overdue && 'overdue only'].filter((x): x is string => Boolean(x))
}

/**
 * Whether the filters would show a Finding. The server does the filtering; this only answers, for a Finding that
 * a link points at, whether it is on the other side of them.
 */
export function passes(f: Finding, want: FindingFilter, status: string, now = Date.now()): boolean {
  const overdue = Boolean(f.overdue_at) || (f.due_at != null && new Date(f.due_at).getTime() < now)
  return (status === 'all' || f.status === status) && (want.severity === '' || f.severity === want.severity) && (want.kind === '' || f.kind === want.kind) && (!want.overdue || overdue)
}
