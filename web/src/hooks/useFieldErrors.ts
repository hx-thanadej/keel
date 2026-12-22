import { useState, type FormEvent } from 'react'

/**
 * When a field's message appears: once the person has left the field, and for every field once they try to submit.
 * A failed submit moves focus to the first field with a message, so the reader is taken to what to fix.
 */
export function useFieldErrors() {
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set())
  const [attempted, setAttempted] = useState(false)
  return {
    shows: (name: string) => attempted || left.has(name),
    leave: (name: string) => setLeft((s) => (s.has(name) ? s : new Set(s).add(name))),
    /** Call first in a submit handler with the form's problems (a message or null per field); true means go on. */
    attempt: (problems: Record<string, string | null>, e: FormEvent): boolean => {
      setAttempted(true)
      if (Object.values(problems).every((p) => p === null)) return true
      const form = e.currentTarget
      // Once the messages are on the page, the first field they name takes focus.
      setTimeout(() => form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(), 0)
      return false
    },
  }
}
