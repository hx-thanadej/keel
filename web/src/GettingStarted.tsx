import { buildSteps, isComplete, nextStep, useSetupFacts, type Step } from './setup'

/** First-run checklist for the Budgets page. Shown while any step is open; shrinks to "Setup complete" when none is. */
export function GettingStarted({ tenantId, tenantSlug, canManageConnections }: { tenantId: string; tenantSlug: string; canManageConnections: boolean }) {
  const facts = useSetupFacts(tenantId, canManageConnections)
  if (!facts) return null
  const steps = buildSteps(facts, tenantSlug)
  if (steps.length === 0) return null
  if (isComplete(steps)) {
    return (
      <details className="setup-complete">
        <summary>Setup complete</summary>
        <StepList steps={steps} next={undefined} />
      </details>
    )
  }
  const done = steps.filter((s) => s.state === 'done').length
  return (
    <section className="card setup" aria-labelledby="setup-title">
      <div className="setup-head">
        <h2 id="setup-title">Getting started</h2>
        <p className="muted">{`${done} of ${steps.length} steps done`}</p>
      </div>
      <StepList steps={steps} next={nextStep(steps)} />
    </section>
  )
}

const stateText = { done: 'Done', todo: 'To do', unknown: 'Could not check' } as const
const stateMark = { done: '✓', todo: '○', unknown: '?' } as const

function StepList({ steps, next }: { steps: Step[]; next: Step | undefined }) {
  return (
    <ol className="steps">
      {steps.map((s) => {
        const isNext = s === next
        return (
          <li key={s.id} className={`step ${s.state}${isNext ? ' next' : ''}`} aria-current={isNext ? 'step' : undefined}>
            <div className="step-top">
              <h3>{s.title}</h3>
              <span className="step-state">{stateText[s.state]}</span>
              <span className="step-mark" aria-hidden="true">
                {stateMark[s.state]}
              </span>
            </div>
            <p className="step-why">{s.why}</p>
            {s.detail && <p className="step-detail">{s.detail}</p>}
            {s.state !== 'done' && (
              <a className={isNext ? 'button primary' : 'button'} href={s.href} onClick={(e) => goToNewBudget(e, s)}>
                {s.action}
              </a>
            )}
          </li>
        )
      })}
    </ol>
  )
}

/** The budget step lives on this very page: take the person to the "New budget" button instead of re-opening the page. */
function goToNewBudget(e: React.MouseEvent, s: Step) {
  const button = s.id === 'budget' && s.tab === 'budgets' ? document.getElementById('new-budget') : null
  if (!button) return
  e.preventDefault()
  button.scrollIntoView?.({ block: 'center' })
  button.focus()
}
