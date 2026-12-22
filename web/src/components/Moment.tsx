import { moment } from '../lib/fmt'

/** A moment as people read it: "3 hours ago" when recent, the date and time otherwise, with the exact time and zone on hover. */
export function Moment({ iso }: { iso: string }) {
  const m = moment(iso)
  return (
    <time dateTime={iso} title={m.title}>
      {m.text}
    </time>
  )
}
