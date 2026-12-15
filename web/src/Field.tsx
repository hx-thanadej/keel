import { useId, type ReactNode } from 'react'

/** What a control needs to be tied to its label, help text and error. */
export type FieldProps = { id: string; 'aria-describedby'?: string; 'aria-invalid'?: true }

/**
 * A labelled form field: a visible label, optional help text under it, and an inline message in plain words.
 * The control comes from `children` so that any input, select or textarea can be wrapped without a second path.
 * A required field says nothing extra (a stray "(required)" on every field is noise); an optional one says so.
 */
export function Field({ label, help, error, optional, children }: { label: string; help?: ReactNode; error?: string | null; optional?: boolean; children: (p: FieldProps) => ReactNode }) {
  const id = useId()
  const helpId = `${id}-help`
  const errorId = `${id}-error`
  const described = [help && helpId, error && errorId].filter(Boolean).join(' ')
  return (
    <div className={`field${error ? ' invalid' : ''}`}>
      <label htmlFor={id}>
        {label}
        {optional && <span className="muted"> (optional)</span>}
      </label>
      {children({ id, ...(described && { 'aria-describedby': described }), ...(error && { 'aria-invalid': true as const }) })}
      {help && (
        <p id={helpId} className="help">
          {help}
        </p>
      )}
      {error && (
        <p id={errorId} className="field-error">
          {error}
        </p>
      )}
    </div>
  )
}

/** Success and failure of a form, announced to screen readers when they appear. */
export function FormStatus({ ok, error }: { ok?: string | null; error?: string | null }) {
  return (
    <>
      <p role="status" className={ok ? 'notice ok' : undefined}>
        {ok}
      </p>
      {error && (
        <p role="alert" className="notice error">
          {error}
        </p>
      )}
    </>
  )
}
