import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { RawError } from '../components/ListParts'
import { failingCheck, plainText } from '../lib/labels'

afterEach(cleanup)

describe('raw text stays out of the secondary lines (#265)', () => {
  it('says what went wrong first and keeps the system text behind Details', () => {
    const { container } = render(<RawError lead="This run stopped because a step failed." raw="open-pr: github 422: Validation Failed" />)
    expect(screen.getByText(/This run stopped because a step failed\./)).toBeTruthy()
    const details = container.querySelector('details')
    expect(details?.open).toBe(false)
    expect(details?.querySelector('summary')?.textContent).toBe('Details')
    expect(details?.textContent).toContain('github 422')
  })

  it('swaps a policy id inside a Compliance gap reason for the policy name', () => {
    expect(plainText('Releases are signed (keel-release@1), but no Policy covers encryption')).toBe('Releases are signed (Release provenance), but no Policy covers encryption')
  })

  it.each(['owner', 'repository', 'golden_path', 'scanned', 'provenance', 'sbom', 'findings_sla', 'critical_findings', 'deployed_recently'])('names the failed check %s in words', (name) => {
    const text = failingCheck({ name })
    expect(text).not.toMatch(/[_.]|\([^)]*\)/)
    expect(text[0]).toBe(text[0].toUpperCase())
  })

  it('reads an unknown check as its words, never as an id or a control code', () => {
    expect(failingCheck({ name: 'new_check', why: 'PW.9.9' })).toBe('New check')
  })
})
