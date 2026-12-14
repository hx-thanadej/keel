import { useRef, type ReactNode } from 'react'
import type { Page } from './listQuery'

/** "Showing 21–40 of 187" with Previous and Next. Nothing at all while everything fits on one page. */
export function Pager({ page, noun, onPage }: { page: Page<unknown>; noun: string; onPage: (n: number) => void }) {
  const nav = useRef<HTMLElement>(null)
  if (page.pages <= 1) return null
  // The pager sits under the list, so without this a click on Next would leave the reader looking at the end of the new page.
  const go = (n: number) => {
    onPage(n)
    nav.current?.closest('section')?.scrollIntoView?.({ block: 'start' })
  }
  return (
    <nav className="pager" aria-label={`${noun} pages`} ref={nav}>
      <button type="button" className="secondary" disabled={page.page <= 1} onClick={() => go(page.page - 1)}>
        Previous page
      </button>
      <span>
        <span>
          Showing {page.from}–{page.to} of {page.total}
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

/** Said aloud when it changes, so the person who just filtered hears what is left. */
export const ResultCount = ({ children }: { children: ReactNode }) => (
  <p className="result-count" aria-live="polite">
    {children}
  </p>
)

/** What is left when filters hide every row: says which filters did it and offers to drop them. */
export function NoMatches({ lead, filters, detail, onClear }: { lead: string; filters: string[]; detail?: string; onClear: () => void }) {
  return (
    <div className="no-matches">
      <p>
        {lead}
        {filters.length > 0 && ` ${new Intl.ListFormat('en-GB').format(filters)}.`}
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
