import type { Promotion, Release, ServiceEntry } from './api'

/** One service's releases: the newest on top, the rest folded away, and how many of its promotions wait for an approver. */
export type ReleaseGroup = { id: string; service?: ServiceEntry; latest: Release; older: Release[]; pending: number }

const time = (r: Release) => new Date(r.created_at).getTime()

/**
 * Groups releases by service. A service with an approval waiting comes first, so it is found without scrolling;
 * the rest go by how recently they shipped. Order inside a group is by date, not by the order the server sent.
 */
export function groupReleases(releases: readonly Release[], services: readonly ServiceEntry[], promotions: readonly Promotion[]): ReleaseGroup[] {
  const byId = new Map(releases.map((r) => [r.id, r]))
  const waiting = new Map<string, number>()
  for (const p of promotions) {
    const service = byId.get(p.release_id)?.service_id
    if (p.state === 'pending_approval' && service !== undefined) waiting.set(service, (waiting.get(service) ?? 0) + 1)
  }
  const bySvc = new Map<string, Release[]>()
  for (const r of releases) bySvc.set(r.service_id, [...(bySvc.get(r.service_id) ?? []), r])
  return [...bySvc]
    .map(([id, rs]): ReleaseGroup => {
      const [latest, ...older] = [...rs].sort((a, b) => time(b) - time(a))
      return { id, service: services.find((s) => s.id === id), latest, older, pending: waiting.get(id) ?? 0 }
    })
    .sort((a, b) => Number(b.pending > 0) - Number(a.pending > 0) || time(b.latest) - time(a.latest) || (a.service?.name ?? '').localeCompare(b.service?.name ?? ''))
}
