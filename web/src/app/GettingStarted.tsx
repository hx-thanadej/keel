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
        <StepList steps={steps} next={undefined} level={2} />
      </details>
    )
  }
  const done = steps.filter((s) => s.state === 'done').length
  const count = `${done} of ${steps.length} steps done`
  // With a budget in place this page has something to show: the remaining steps wait, folded, above it.
  if (steps.some((s) => s.id === 'budget' && s.state === 'done')) {
    return (
      <details className="setup-complete">
        <summary>
          Getting started: <span>{count}</span>
        </summary>
        <StepList steps={steps} next={nextStep(steps)} level={2} />
      </details>
    )
  }
  return (
    <section className="card setup" aria-labelledby="setup-title">
      <div className="setup-head">
        <h2 id="setup-title">Getting started</h2>
        <p className="muted">{count}</p>
      </div>
      <StepList steps={steps} next={nextStep(steps)} level={3} />
    </section>
  )
}

const stateText = { done: 'Done', todo: 'To do', unknown: 'Could not check' } as const
const stateMark = { done: '✓', todo: '○', unknown: '?' } as const

/** `level` is the heading level of a step: h3 under the card's own h2, h2 when the finished list stands alone under the page's h1. */
function StepList({ steps, next, level }: { steps: Step[]; next: Step | undefined; level: 2 | 3 }) {
  const Heading = `h${level}` as const
  return (
    <ol className="steps">
      {steps.map((s) => {
        const isNext = s === next
        return (
          <li key={s.id} className={`step ${s.state}${isNext ? ' next' : ''}`} aria-current={isNext ? 'step' : undefined}>
            <div className="step-top">
              <Heading>{s.title}</Heading>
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
