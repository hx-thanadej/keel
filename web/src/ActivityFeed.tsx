import { useEffect, useState } from 'react'
import { api, type Activity } from './api'
import { activityCategory, activityTypes, describeActivity } from './activityLabels'
import { dateTime, relativeTime } from './fmt'
import { plainText } from './labels'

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

/** People type an email; the API knows the actor as `user:<email>`. */
const actorQuery = (v: string) => (v.includes('@') && !v.includes(':') ? `user:${v}` : v)

export function ActivityFeed({ tenantId }: { tenantId: string }) {
  const [actor, setActor] = useState('')
  const [type, setType] = useState('')
  const [since, setSince] = useState('')
  const [items, setItems] = useState<Activity[]>([])
  const [more, setMore] = useState(false)
  const [error, setError] = useState<string | null>(null)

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

  const loadOlder = async () => {
    try {
      const page = await api.activities(tenantId, filter(items[items.length - 1]?.seq))
      setItems((prev) => [...prev, ...page])
      setMore(page.length === PAGE)
    } catch (e) {
      setError((e as Error).message)
    }
  }

  return (
    <section>
      <form className="filters" onSubmit={(e) => e.preventDefault()}>
        <label>
          Who
          <input value={actor} onChange={(e) => setActor(e.target.value)} placeholder="alice@example.com" />
        </label>
        <label>
          What happened
          <select value={type} onChange={(e) => setType(e.target.value)}>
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
          <input type="date" value={since} onChange={(e) => setSince(e.target.value)} />
        </label>
      </form>
      {error && <p className="notice error">{error}</p>}
      {items.length === 0 && !error ? (
        <p className="muted">No activity.</p>
      ) : (
        <ol className="feed">
          {items.map((a) => {
            const failed = a.event.data.status_id !== 1
            return (
              <li key={a.id} className={failed ? 'failed' : undefined}>
                <time dateTime={a.occurred_at} title={relativeTime(a.occurred_at)}>
                  {dateTime(a.occurred_at)}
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
      )}
      {more && (
        <button className="secondary" onClick={loadOlder}>
          Load older
        </button>
      )}
    </section>
  )
}
