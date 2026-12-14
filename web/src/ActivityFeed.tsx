import { useEffect, useRef, useState } from 'react'
import { api, type Activity } from './api'
import { activityCategory, activityTypes, describeActivity } from './activityLabels'
import { date, dateTime, relativeTime } from './fmt'
import { count, plainText } from './labels'
import { NoMatches, ResultCount } from './ListParts'
import { useQueryState } from './listQuery'

const PAGE = 50

/** The event types people can filter by, grouped by what they are about and named by what happened. */
const groups = Object.entries(
  Object.keys(activityTypes).reduce<Record<string, { type: string; name: string }[]>>((acc, type) => {
    const phrase = describeActivity({ type, actor_uid: '' }).phrase
    ;(acc[activityCategory(type)] ??= []).push({ type, name: phrase.charAt(0).toUpperCase() + phrase.slice(1) })
    return acc
  }, {}),
)
  .map(([category, options]) => [category, options.sort((a, b) => a.name.localeCompare(b.name))] as const)
  .sort(([a], [b]) => a.localeCompare(b))

const defaults = { who: '', type: '', since: '' }
const allowed = { type: Object.keys(activityTypes) }
const typeName = (type: string) => groups.flatMap(([, options]) => options).find((o) => o.type === type)?.name ?? type

/** The reader's own calendar day, so "today" is the day they lived, not UTC's. */
const dayOf = (iso: string) => {
  const d = new Date(iso)
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
}

/** People type an email; the API knows the actor as `user:<email>`. */
const actorQuery = (v: string) => (v.includes('@') && !v.includes(':') ? `user:${v}` : v)

export function ActivityFeed({ tenantId }: { tenantId: string }) {
  const { state: q, set, clear } = useQueryState(defaults, allowed)
  const actor = q.who
  const type = q.type
  const since = /^\d{4}-\d{2}-\d{2}$/.test(q.since) ? q.since : ''
  // null until the first page arrives, so "nothing happened" is never said before it is known.
  const [items, setItems] = useState<Activity[] | null>(null)
  const [more, setMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const firstNew = useRef<string>(undefined)

  const filter = (before?: number) => ({
    actor: actorQuery(actor.trim()) || undefined,
    type: type || undefined,
    since: since ? new Date(since).toISOString() : undefined,
    before,
    limit: PAGE,
  })

  // Refetch the first page whenever a filter changes; ignore stale responses.
  useEffect(() => {
    let stale = false
    api
      .activities(tenantId, filter())
      .then((page) => {
        if (stale) return
        setItems(page)
        setMore(page.length === PAGE)
        setError(null)
      })
      .catch((e: Error) => !stale && setError(e.message))
    return () => {
      stale = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- filter() is derived from these
  }, [tenantId, actor, type, since])

  // After older events load, keyboard and screen-reader users are put at the first new one, not left on a button that has moved.
  useEffect(() => {
    if (firstNew.current) document.getElementById(`event-${firstNew.current}`)?.focus()
    firstNew.current = undefined
  }, [items])

  const loadOlder = async () => {
    try {
      const page = await api.activities(tenantId, filter(items?.[items.length - 1]?.seq))
      firstNew.current = page[0]?.id
      setItems((prev) => [...(prev ?? []), ...page])
      setMore(page.length === PAGE)
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const days = (items ?? []).reduce<{ key: string; at: string; rows: Activity[] }[]>((acc, a) => {
    const key = dayOf(a.occurred_at)
    const last = acc[acc.length - 1]
    if (last?.key === key) last.rows.push(a)
    else acc.push({ key, at: a.occurred_at, rows: [a] })
    return acc
  }, [])
  const on = [actor && `the person “${actor}”`, type && `the event “${typeName(type)}”`, since && `anything since ${date(since)}`].filter((x): x is string => Boolean(x))

  return (
    <section>
      <form className="filters" role="search" aria-label="Filter activity" onSubmit={(e) => e.preventDefault()}>
        <label>
          Who
          <input value={actor} onChange={(e) => set({ who: e.target.value })} placeholder="alice@example.com" />
        </label>
        <label>
          What happened
          <select value={type} onChange={(e) => set({ type: e.target.value })}>
            <option value="">All activity</option>
            {groups.map(([category, options]) => (
              <optgroup key={category} label={category}>
                {options.map((o) => (
                  <option key={o.type} value={o.type}>
                    {o.name}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
        <label>
          Since
          <input type="date" value={since} onChange={(e) => set({ since: e.target.value })} />
        </label>
      </form>
      {error && <p className="notice error">{error}</p>}
      {items === null && !error && <p className="muted">Loading activity…</p>}
      {items !== null && items.length === 0 && !error && (on.length > 0 ? <NoMatches lead="No activity matches" filters={on} onClear={() => clear()} /> : <p className="muted">No activity yet.</p>)}
      {items !== null && items.length > 0 && (
        <>
          <ResultCount>{more ? `Showing the ${items.length} newest events` : items.length === 1 ? 'Showing the only event' : `All ${items.length} events are shown`}</ResultCount>
          {days.map((d) => (
            <section key={d.key} className="feed-day">
              <h3>{date(d.at)}</h3>
              <ol className="feed">
                {d.rows.map((a) => {
                  const failed = a.event.data.status_id !== 1
                  return (
                    <li key={a.id} id={`event-${a.id}`} tabIndex={-1} className={failed ? 'failed' : undefined}>
                      <time dateTime={a.occurred_at} title={`${dateTime(a.occurred_at)}, ${relativeTime(a.occurred_at)}`}>
                        {new Date(a.occurred_at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}
                      </time>
                      <span className="what">{describeActivity(a).sentence}</span>
                      {a.event.data.why?.reason && <span className="why">“{a.event.data.why.reason}”</span>}
                      {failed && <span className="detail">{a.event.data.status_detail ? plainText(a.event.data.status_detail) : 'This did not go through.'}</span>}
                      <details className="raw">
                        <summary>Details</summary>
                        <dl className="meta">
                          <dt>Event type</dt>
                          <dd className="mono">{a.type}</dd>
                          <dt>Done by</dt>
                          <dd className="mono">{a.actor_uid}</dd>
                          <dt>Operation</dt>
                          <dd className="mono">{a.operation}</dd>
                        </dl>
                      </details>
                    </li>
                  )
                })}
              </ol>
            </section>
          ))}
        </>
      )}
      {more && (
        <button className="secondary" onClick={loadOlder}>
          Show {count(PAGE, 'older event')}
        </button>
      )}
    </section>
  )
}
