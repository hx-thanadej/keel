import type { ReactNode } from 'react'

/**
 * A data table that scrolls sideways inside a region of its own, so a wide table never widens the page on a phone.
 * The region is named and reachable by keyboard, which is what lets a person without a mouse scroll it; the caption names the table itself.
 */
export function TableRegion({ label, className = 'data-table', children }: { label: string; className?: string; children: ReactNode }) {
  return (
    <div className="table-wrap" role="region" aria-label={label} tabIndex={0}>
      <table className={className}>
        <caption className="sr-only">{label}</caption>
        {children}
      </table>
    </div>
  )
}
