import type { Promotion, Release, ServiceEntry } from '../../lib/api'

/** One service's releases: the newest on top, how many older ones there are (loaded on request), and how many of its promotions wait for an approver. */
export type ReleaseGroup = { id: string; service?: ServiceEntry; latest: Release; olderCount: number; pending: number }

const time = (r: Release) => new Date(r.created_at).getTime()

/**
 * Groups each service's newest release with the server's count of that service's releases. A service with an
 * approval waiting comes first, so it is found without scrolling; the rest go by how recently they shipped.
 */
export function groupReleases(latest: readonly Release[], byService: Readonly<Record<string, number>>, services: readonly ServiceEntry[], pending: readonly Promotion[]): ReleaseGroup[] {
  const waiting = new Map<string, number>()
  for (const p of pending) if (p.state === 'pending_approval') waiting.set(p.service_id, (waiting.get(p.service_id) ?? 0) + 1)
  return latest
    .map((r): ReleaseGroup => ({ id: r.service_id, service: services.find((s) => s.id === r.service_id), latest: r, olderCount: Math.max(0, (byService[r.service_id] ?? 1) - 1), pending: waiting.get(r.service_id) ?? 0 }))
    .sort((a, b) => Number(b.pending > 0) - Number(a.pending > 0) || time(b.latest) - time(a.latest) || (a.service?.name ?? '').localeCompare(b.service?.name ?? ''))
}
