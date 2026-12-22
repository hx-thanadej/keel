import { useRef, type ReactNode, type Ref } from 'react'
import { list, number } from '../lib/fmt'
import type { PageInfo } from '../lib/listQuery'

/** "Showing 21–40 of 187" with Previous and Next. Nothing at all while everything fits on one page. */
export function Pager({ page, noun, onPage }: { page: PageInfo; noun: string; onPage: (n: number) => void }) {
  const nav = useRef<HTMLElement>(null)
  if (page.pages <= 1) return null
  // The pager sits under the list, so a click on Next would leave the reader looking at the end of the new page, and
  // on the last page the button they pressed is disabled and takes focus with it. Focus goes to the list's heading instead.
  const go = (n: number) => {
    onPage(n)
    let heading = nav.current?.previousElementSibling
    while (heading && !heading.matches('[data-list-heading]')) heading = heading.previousElementSibling
    if (heading instanceof HTMLElement) {
      heading.scrollIntoView?.({ block: 'start' })
      heading.focus({ preventScroll: true })
    }
  }
  return (
    <nav className="pager" aria-label={`${noun} pages`} ref={nav}>
      <button type="button" className="secondary" disabled={page.page <= 1} onClick={() => go(page.page - 1)}>
        Previous page
      </button>
      <span>
        <span>
          Showing {number(page.from)}–{number(page.to)} of {number(page.total)}
        </span>
        <span className="muted"> · </span>
        <span>
          Page {page.page} of {page.pages}
        </span>
      </span>
      <button type="button" className="secondary" disabled={page.page >= page.pages} onClick={() => go(page.page + 1)}>
        Next page
      </button>
    </nav>
  )
}

/** The heading of a list. Paging moves focus here, so it can take focus without being a stop in the Tab order. */
export const ListHeading = ({ children, className }: { children: ReactNode; className?: string }) => (
  <h2 className={className} tabIndex={-1} data-list-heading>
    {children}
  </h2>
)

/** The heading that says how many rows there are. Said aloud when it changes, so the person who just filtered hears what is left. */
export const ResultCount = ({ children, ref }: { children: ReactNode; ref?: Ref<HTMLHeadingElement> }) => (
  <h2 className="result-count" tabIndex={-1} data-list-heading aria-live="polite" ref={ref}>
    {children}
  </h2>
)

/** What is left when filters hide every row: says which filters did it and offers to drop them. */
export function NoMatches({ lead, filters, detail, onClear }: { lead: string; filters: string[]; detail?: string; onClear: () => void }) {
  return (
    <div className="no-matches">
      <p>
        {lead}
        {filters.length > 0 && ` ${list(filters)}.`}
      </p>
      {detail && <p className="meta">{detail}</p>}
      <button type="button" className="secondary" onClick={onClear}>
        Clear filters
      </button>
    </div>
  )
}

/** A row of numbers that answers "do I need to do anything here?" before the list starts. */
export function SummaryStrip({ label, items }: { label: string; items: { text: string; tone?: 'warning' | 'critical' }[] }) {
  return (
    <ul className="summary-strip" aria-label={label}>
      {items.map((i) => (
        <li key={i.text} className={i.tone}>
          {i.text}
        </li>
      ))}
    </ul>
  )
}

/** What went wrong in a sentence, with the system's own text one click away for whoever needs it. */
export function RawError({ lead, raw }: { lead: string; raw: string }) {
  return (
    <span className="meta">
      {lead}
      <details className="raw">
        <summary>Details</summary>
        <span className="mono">{raw}</span>
      </details>
    </span>
  )
}
