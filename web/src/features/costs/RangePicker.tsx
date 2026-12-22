import { useEffect, useId, useRef, useState } from 'react'
import { monthTitle, shortMonth } from '../../lib/fmt'
import { addSteps, type Range } from './costRange'

type Unit = 'day' | 'month'

const WEEK = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
/** The longest range, counting both ends: twelve months. */
const SPAN = 12

const presets: Record<Unit, [string, number][]> = {
  day: [['Last 7 days', 7], ['Last 14 days', 14], ['Last 30 days', 30]],
  month: [['Last 3 months', 3], ['Last 6 months', 6], ['Last 12 months', 12]],
}

/** The furthest a range may reach from `from`: twelve months on, less one step. */
const furthest = (unit: Unit, from: string) => (unit === 'month' ? addSteps('month', from, SPAN - 1) : addSteps('day', `${addSteps('month', from.slice(0, 7), SPAN)}-${from.slice(8)}`, -1))
const nearest = (unit: Unit, to: string) => (unit === 'month' ? addSteps('month', to, 1 - SPAN) : addSteps('day', `${addSteps('month', to.slice(0, 7), -SPAN)}-${to.slice(8)}`, 1))

/** A panel is a month of days, or a year of months. */
const panelOf = (unit: Unit, value: string) => value.slice(0, unit === 'day' ? 7 : 4)
const nextPanel = (unit: Unit, panel: string, by: number) => (unit === 'day' ? addSteps('month', panel, by) : String(Number(panel) + by))

/**
 * One field holding "from ~ to". It opens two calendars side by side: pick a first and a last day (or month), or one
 * of the quick choices. Arrow keys move between days; nothing past `max` or longer than twelve months can be picked.
 */
export function RangePicker({ unit, value, max, onChange }: { unit: Unit; value: Range; max: string; onChange: (r: Range) => void }) {
  const [open, setOpen] = useState(false)
  const [first, setFirst] = useState<string>()
  const [hover, setHover] = useState<string>()
  const [right, setRight] = useState(() => panelOf(unit, value.to))
  const [cursor, setCursor] = useState(value.to)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const moved = useRef(false)
  const id = useId()

  const show = () => {
    setFirst(undefined)
    setHover(undefined)
    setRight(panelOf(unit, value.to))
    setCursor(value.to)
    moved.current = true
    setOpen(true)
  }
  const close = () => {
    setOpen(false)
    trigger.current?.focus()
  }

  useEffect(() => {
    if (!open) return
    const outside = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', outside)
    return () => document.removeEventListener('mousedown', outside)
  }, [open])

  // Focus follows the cursor, but only when the keyboard or the opening moved it.
  useEffect(() => {
    if (!open || !moved.current) return
    moved.current = false
    root.current?.querySelector<HTMLButtonElement>(`[data-value="${cursor}"]`)?.focus()
  }, [open, cursor, right])

  const low = first ? nearest(unit, first) : ''
  const high = first ? furthest(unit, first) : max
  const allowed = (v: string) => v <= max && (!first || (v >= low && v <= high))
  const [from, to] = first ? [first, hover ?? first].sort() : [value.from, value.to]

  const pick = (v: string) => {
    if (!first) {
      setFirst(v)
      return
    }
    const [a, b] = [first, v].sort()
    onChange({ from: a, to: b })
    close()
  }
  const preset = (count: number) => {
    onChange({ from: addSteps(unit, max, 1 - count), to: max })
    close()
  }

  const keys = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      close()
      return
    }
    if (!(e.target as HTMLElement).dataset.value) return
    const across = unit === 'day' ? 7 : 4
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -across, ArrowDown: across }[e.key]
    if (!step) return
    e.preventDefault()
    const next = addSteps(unit, cursor, step)
    if (!allowed(next)) return
    moved.current = true
    setCursor(next)
    const panel = panelOf(unit, next)
    if (panel > right) setRight(panel)
    else if (panel < nextPanel(unit, right, -1)) setRight(nextPanel(unit, panel, 1))
  }

  const left = nextPanel(unit, right, -1)
  // One button in the whole popover is in the tab order; if the cursor is not on screen, the first allowed one is.
  const shown = [left, right].includes(panelOf(unit, cursor)) ? cursor : `${right}-01`

  const cell = (v: string, label: string | number, name: string) => (
    <button
      type="button"
      data-value={v}
      className={`cell${v >= from && v <= to ? ' in' : ''}${v === from || v === to ? ' end' : ''}`}
      aria-label={name}
      aria-pressed={v >= from && v <= to}
      disabled={!allowed(v)}
      tabIndex={v === shown ? 0 : -1}
      onClick={() => {
        setCursor(v)
        pick(v)
      }}
      onMouseEnter={() => setHover(v)}
    >
      {label}
    </button>
  )

  const panel = (p: string, side: 'left' | 'right') => {
    const title = unit === 'day' ? monthTitle(p) : p
    const start = unit === 'day' ? new Date(`${p}-01T00:00:00Z`).getUTCDay() : 0
    const length = unit === 'day' ? Number(addSteps('day', `${addSteps('month', p, 1)}-01`, -1).slice(8)) : 0
    const spill = unit === 'day' ? Array.from({ length: 42 - start - length }, (_, i) => i + 1) : []
    return (
      <div className="calendar" role="group" aria-label={title}>
        <div className="calendar-head">
          {side === 'left' ? (
            <button type="button" className="nav" aria-label="Earlier" onClick={() => setRight(nextPanel(unit, right, -1))}>
              ‹
            </button>
          ) : (
            <span />
          )}
          <strong>{title}</strong>
          {side === 'right' ? (
            <button type="button" className="nav" aria-label="Later" disabled={right >= panelOf(unit, max)} onClick={() => setRight(nextPanel(unit, right, 1))}>
              ›
            </button>
          ) : (
            <span />
          )}
        </div>
        {unit === 'day' ? (
          <div className="days-grid">
            {WEEK.map((d) => (
              <span key={d} className="weekday" aria-hidden="true">
                {d}
              </span>
            ))}
            {Array.from({ length: start }, (_, i) => (
              <span key={`before-${i}`} className="outside" aria-hidden="true">
                {Number(addSteps('day', `${p}-01`, i - start).slice(8))}
              </span>
            ))}
            {Array.from({ length }, (_, i) => {
              const v = `${p}-${String(i + 1).padStart(2, '0')}`
              return <span key={v}>{cell(v, i + 1, `${i + 1} ${title}`)}</span>
            })}
            {spill.map((n) => (
              <span key={`after-${n}`} className="outside" aria-hidden="true">
                {n}
              </span>
            ))}
          </div>
        ) : (
          <div className="months-grid">
            {Array.from({ length: 12 }, (_, i) => {
              const v = `${p}-${String(i + 1).padStart(2, '0')}`
              return <span key={v}>{cell(v, shortMonth(i + 1), monthTitle(v))}</span>
            })}
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="range" ref={root} onKeyDown={open ? keys : undefined}>
      <button ref={trigger} type="button" className="range-field" aria-expanded={open} aria-controls={open ? id : undefined} aria-haspopup="dialog" onClick={() => (open ? close() : show())}>
        <span className="sr-only">Date range </span>
        {value.from} ~ {value.to}
      </button>
      {open && (
        <div id={id} className="range-popover" role="dialog" aria-label="Choose a date range">
          <div className="range-presets">
            {presets[unit].map(([name, count]) => (
              <button key={name} type="button" className="link" onClick={() => preset(count)}>
                {name}
              </button>
            ))}
            <span className="muted">The maximum time span is 12 months.</span>
          </div>
          <p className="sr-only" role="status">
            {first ? `From ${first}. Now pick the last ${unit}.` : ''}
          </p>
          <div className="calendars" onMouseLeave={() => setHover(undefined)}>
            {panel(left, 'left')}
            {panel(right, 'right')}
          </div>
        </div>
      )}
    </div>
  )
}
