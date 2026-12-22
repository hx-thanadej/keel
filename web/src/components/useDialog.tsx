import { useCallback, useState, type ReactNode } from 'react'
import { ConfirmDialog, type Ask } from './Dialog'

/**
 * The portal's only dialog, for every confirmation and every question that needs a reason.
 * Returns the element to render and the function that opens it. A native `<dialog>` is modal where the browser
 * supports it; Tab, Escape and the return of focus are handled here as well, so they work the same everywhere.
 */
export function useDialog(): [ReactNode, (ask: Ask) => void] {
  const [open, setOpen] = useState<{ ask: Ask; opener: HTMLElement | null } | null>(null)
  const ask = useCallback((a: Ask) => setOpen({ ask: a, opener: document.activeElement as HTMLElement | null }), [])
  const close = useCallback(() => setOpen(null), [])
  return [open && <ConfirmDialog key={open.ask.title} ask={open.ask} opener={open.opener} onClose={close} />, ask]
}
