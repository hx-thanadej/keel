import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Jump } from '../app/Jump'

afterEach(() => {
  cleanup()
  window.location.hash = ''
})

const places = [
  { label: 'Costs', hint: 'Cost', href: '#/t/tat/costs' },
  { label: 'Findings', hint: 'Risk', href: '#/t/tat/findings' },
  { label: 'TAT', hint: 'Organisation', href: '#/t/tat/budgets' },
]

describe('Jump to…', () => {
  it('opens with ⌘K, narrows as you type, and goes there on Enter', async () => {
    render(<Jump destinations={places} />)
    await userEvent.keyboard('{Meta>}k{/Meta}')
    const box = screen.getByRole('combobox', { name: 'Page or organisation' })
    expect(screen.getAllByRole('option')).toHaveLength(3)
    await userEvent.type(box, 'find')
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['FindingsRisk'])
    await userEvent.keyboard('{Enter}')
    expect(window.location.hash).toBe('#/t/tat/findings')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('moves with the arrows, wrapping, and Escape closes without going anywhere', async () => {
    render(<Jump destinations={places} />)
    const opener = screen.getByRole('button', { name: /Jump to/ })
    await userEvent.click(opener)
    await userEvent.keyboard('{ArrowUp}')
    expect(screen.getByRole('option', { selected: true }).textContent).toBe('TATOrganisation')
    await userEvent.keyboard('{ArrowDown}{ArrowDown}')
    expect(screen.getByRole('option', { selected: true }).textContent).toBe('FindingsRisk')
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(window.location.hash).toBe('')
    expect(document.activeElement).toBe(opener)
  })

  it('says when nothing matches, and Enter then does nothing', async () => {
    const assign = vi.fn()
    render(<Jump destinations={places} />)
    await userEvent.click(screen.getByRole('button', { name: /Jump to/ }))
    await userEvent.type(screen.getByRole('combobox'), 'zzz{Enter}')
    expect(screen.getByText('Nothing matches.')).toBeTruthy()
    expect(window.location.hash).toBe('')
    expect(assign).not.toHaveBeenCalled()
  })
})
