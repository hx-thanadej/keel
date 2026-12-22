import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode, type SyntheticEvent } from 'react'
import { Field } from './Field'
import { focusLanding, landingNear, watchRemoval } from '../lib/landing'

export const REASON_MIN = 10

/** One question put to the person before something happens: what will happen, and optionally why they are doing it. */
export type Ask = {
  title: string
  /** What will happen, in plain words. */
  consequence: ReactNode
  /** The confirm button, named for the action ("Resolve finding"), never "OK". */
  confirmLabel: string
  /** A danger button also starts with focus on Cancel, so Enter cannot do the damage. */
  tone?: 'danger'
  /** Asks for a reason, kept in Activity. `example` shows what a good one looks like. */
  reason?: { label: string; example: string; optional?: boolean }
  /** Does the thing. A rejection keeps the dialog open and shows the message. */
  run: (reason: string) => Promise<unknown> | void
}

/** Why a reason cannot be accepted yet, in words, or null. */
function reasonProblem(text: string, optional: boolean): string | null {
  const n = text.trim().length
  if (optional && n === 0) return null
  if (n === 0) return `Say why in a short sentence, at least ${REASON_MIN} characters. It is kept in Activity.`
  if (n < REASON_MIN) return `That is a little short: ${REASON_MIN - n} more character${REASON_MIN - n === 1 ? '' : 's'}, please.`
  return null
}

const focusable = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>('textarea, input, select, button, a[href], [tabindex]:not([tabindex="-1"])')].filter((e) => !(e as HTMLButtonElement).disabled)

export function ConfirmDialog({ ask, opener, onClose }: { ask: Ask; opener: HTMLElement | null; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const confirm = useRef<HTMLButtonElement>(null)
  const id = useId()
  const [landing] = useState(() => landingNear(opener))
  const [text, setText] = useState('')
  const [left, setLeft] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string>()
  const optional = ask.reason?.optional ?? false
  const problem = ask.reason ? reasonProblem(text, optional) : null

  useEffect(() => {
    const d = dialog.current!
    if (!d.open) {
      if (typeof d.showModal === 'function') d.showModal()
      else d.setAttribute('open', '')
    }
    ;(ask.reason ? field.current : ask.tone === 'danger' ? cancel.current : confirm.current)?.focus()
    return () => {
      if (typeof d.close === 'function' && d.open) d.close()
      else d.removeAttribute('open')
      // The control that opened the dialog may be gone (a resolved finding leaves its list); the list is the next best place.
      if (opener?.isConnected) opener.focus()
      else focusLanding(landing)
    }
  }, [ask, opener, landing])

  const keys = (e: KeyboardEvent<HTMLDialogElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      if (!busy) onClose()
      return
    }
    if (e.key !== 'Tab') return
    const items = focusable(e.currentTarget)
    const first = items[0]
    const last = items[items.length - 1]
    const at = document.activeElement
    const outside = !items.includes(at as HTMLElement)
    if (e.shiftKey && (at === first || outside)) {
      e.preventDefault()
      last?.focus()
    } else if (!e.shiftKey && (at === last || outside)) {
      e.preventDefault()
      first?.focus()
    }
  }

  const cancelNative = (e: SyntheticEvent) => {
    e.preventDefault()
    if (!busy) onClose()
  }

  const submit = async () => {
    if (busy) return
    if (problem) {
      setLeft(true)
      field.current?.focus()
      return
    }
    setBusy(true)
    setFailure(undefined)
    try {
      await ask.run(text.trim())
      watchRemoval(opener, landing) // the list reloads after this, and may drop the card the person acted on
      onClose()
    } catch (err) {
      setFailure(err instanceof Error ? err.message : String(err))
      setBusy(false)
    }
  }

  return (
    <dialog ref={dialog} className="confirm" aria-labelledby={`${id}-title`} aria-describedby={`${id}-what`} aria-modal="true" onKeyDown={keys} onCancel={cancelNative}>
      <div>
        <h2 id={`${id}-title`}>{ask.title}</h2>
        <p id={`${id}-what`}>{ask.consequence}</p>
        {ask.reason && (
          <Field label={ask.reason.label} optional={optional} help={`For example: ${ask.reason.example}${optional ? '' : `. At least ${REASON_MIN} characters.`}`} error={left ? problem : null}>
            {(p) => <textarea {...p} ref={field} rows={3} value={text} onChange={(e) => setText(e.target.value)} onBlur={() => text !== '' && setLeft(true)} disabled={busy} />}
          </Field>
        )}
        {failure && (
          <p role="alert" className="notice error">
            {failure}
          </p>
        )}
        <div className="toolbar actions">
          <button type="button" className="secondary" ref={cancel} onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="button" className={ask.tone === 'danger' ? 'danger' : 'primary'} ref={confirm} onClick={submit} disabled={busy}>
            {busy ? 'Working…' : ask.confirmLabel}
          </button>
        </div>
      </div>
    </dialog>
  )
}
