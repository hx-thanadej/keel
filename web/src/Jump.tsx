import { useEffect, useId, useRef, useState } from 'react'
import { Icon } from './Icon'

export type Destination = { label: string; hint: string; href: string }

/** "Jump to…": type part of a page or organisation name, move with the arrows, press Enter. Opens with ⌘K or Ctrl+K. */
export function Jump({ destinations }: { destinations: Destination[] }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const opener = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [at, setAt] = useState(0)
  const id = useId()
  const q = query.trim().toLowerCase()
  const found = destinations.filter((d) => `${d.label} ${d.hint}`.toLowerCase().includes(q))
  const current = Math.min(at, found.length - 1)

  const show = () => {
    setQuery('')
    setAt(0)
    setOpen(true)
  }
  const close = () => {
    setOpen(false)
    opener.current?.focus()
  }
  const go = (d?: Destination) => {
    if (!d) return
    setOpen(false)
    window.location.hash = d.href
    document.getElementById('main')?.focus()
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        show()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    const d = dialog.current
    if (!open || !d || d.open) return
    if (typeof d.showModal === 'function') d.showModal()
    else d.setAttribute('open', '')
    d.querySelector('input')?.focus()
  }, [open])

  return (
    <>
      <button ref={opener} type="button" className="jump-button" onClick={show} aria-haspopup="dialog">
        <Icon name="search" />
        <span className="jump-label">Jump to…</span>
        <kbd aria-hidden="true">⌘K</kbd>
      </button>
      {open && (
        <dialog
          ref={dialog}
          className="jump"
          aria-label="Jump to a page"
          onCancel={(e) => {
            e.preventDefault()
            close()
          }}
          onClick={(e) => e.target === dialog.current && close()}
        >
          <input
            role="combobox"
            aria-label="Page or organisation"
            aria-expanded="true"
            aria-controls={`${id}-list`}
            aria-activedescendant={found[current] ? `${id}-${current}` : undefined}
            autoComplete="off"
            placeholder="Page or organisation"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setAt(0)
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault()
                if (found.length) setAt((current + (e.key === 'ArrowDown' ? 1 : found.length - 1)) % found.length)
              } else if (e.key === 'Enter') {
                e.preventDefault()
                go(found[current])
              } else if (e.key === 'Escape') {
                e.preventDefault()
                e.stopPropagation()
                close()
              }
            }}
          />
          <ul id={`${id}-list`} role="listbox" aria-label="Results">
            {found.map((d, i) => (
              <li key={d.href + d.label} id={`${id}-${i}`} role="option" aria-selected={i === current} onMouseMove={() => setAt(i)} onClick={() => go(d)}>
                <span>{d.label}</span>
                <span className="muted">{d.hint}</span>
              </li>
            ))}
          </ul>
          {found.length === 0 && <p className="muted">Nothing matches.</p>}
        </dialog>
      )}
    </>
  )
}
