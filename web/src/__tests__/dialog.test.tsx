import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Ask } from '../components/Dialog'
import { useDialog } from '../components/useDialog'

afterEach(cleanup)

const resolveAsk = (run: Ask['run']): Ask => ({
  title: 'Resolve this finding',
  consequence: 'It will leave the open list and be recorded in Activity.',
  confirmLabel: 'Resolve finding',
  reason: { label: 'How was it resolved?', example: 'Fixed in PR 482, deployed on 3 Nov' },
  run,
})

function Harness({ ask }: { ask: Ask }) {
  const [dialog, open] = useDialog()
  return (
    <>
      <button onClick={() => open(ask)}>Open</button>
      <button>After</button>
      {dialog}
    </>
  )
}

const opened = async (ask: Ask) => {
  const user = userEvent.setup()
  render(<Harness ask={ask} />)
  const opener = screen.getByRole('button', { name: 'Open' })
  await user.click(opener)
  return { user, opener, dialog: await screen.findByRole('dialog') }
}

describe('the one dialog', () => {
  it('is labelled by its title and described by what will happen', async () => {
    await opened(resolveAsk(vi.fn()))
    const dialog = screen.getByRole('dialog', { name: 'Resolve this finding' })
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    const describedBy = dialog.getAttribute('aria-describedby')!
    expect(document.getElementById(describedBy)?.textContent).toBe('It will leave the open list and be recorded in Activity.')
  })

  it('gives the reason field a visible label and a short example', async () => {
    await opened(resolveAsk(vi.fn()))
    const field = screen.getByLabelText('How was it resolved?') as HTMLTextAreaElement
    expect(field.tagName).toBe('TEXTAREA')
    const help = document.getElementById(field.getAttribute('aria-describedby')!.split(' ')[0])
    expect(help?.textContent).toContain('For example: Fixed in PR 482, deployed on 3 Nov')
    expect(help?.textContent).toMatch(/at least 10 characters/i)
  })

  it('moves focus into the reason field when it opens', async () => {
    await opened(resolveAsk(vi.fn()))
    expect(document.activeElement).toBe(screen.getByLabelText('How was it resolved?'))
  })

  it('names the confirm button for the action, not "OK"', async () => {
    await opened(resolveAsk(vi.fn()))
    expect(screen.getByRole('button', { name: 'Resolve finding' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^(ok|yes|confirm)$/i })).toBeNull()
  })

  it('keeps Tab inside the dialog, wrapping from the last control to the first and back', async () => {
    const { user } = await opened(resolveAsk(vi.fn()))
    const field = screen.getByLabelText('How was it resolved?')
    const confirm = screen.getByRole('button', { name: 'Resolve finding' })
    confirm.focus()
    await user.tab()
    expect(document.activeElement).toBe(field)
    await user.tab({ shift: true })
    expect(document.activeElement).toBe(confirm)
    await user.tab()
    await user.tab()
    expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true)
    expect(document.activeElement).not.toBe(screen.getByRole('button', { name: 'After' }))
  })

  it('closes on Escape without running anything, and gives focus back to what opened it', async () => {
    const run = vi.fn()
    const { user, opener } = await opened(resolveAsk(run))
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(run).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(opener)
  })

  it('closes on Cancel and gives focus back', async () => {
    const run = vi.fn()
    const { user, opener } = await opened(resolveAsk(run))
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(run).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(opener)
  })

  it('does not accept an empty reason, and says so in plain words next to the field', async () => {
    const run = vi.fn()
    const { user } = await opened(resolveAsk(run))
    await user.click(screen.getByRole('button', { name: 'Resolve finding' }))
    const field = screen.getByLabelText('How was it resolved?')
    expect(run).not.toHaveBeenCalled()
    expect(field.getAttribute('aria-invalid')).toBe('true')
    const message = document.getElementById(field.getAttribute('aria-describedby')!.split(' ').at(-1)!)
    expect(message?.textContent).toBe('Say why in a short sentence, at least 10 characters. It is kept in Activity.')
    expect(document.activeElement).toBe(field)
  })

  it('says how much more is needed when the reason is too short, as soon as the field is left', async () => {
    const run = vi.fn()
    const { user } = await opened(resolveAsk(run))
    await user.type(screen.getByLabelText('How was it resolved?'), 'done')
    expect(screen.queryByText(/a little short/)).toBeNull()
    await user.tab()
    expect(screen.getByText('That is a little short: 6 more characters, please.')).toBeTruthy()
    await user.click(screen.getByLabelText('How was it resolved?'))
    await user.type(screen.getByLabelText('How was it resolved?'), ' in PR 12')
    expect(screen.queryByText(/a little short/)).toBeNull()
    expect(run).not.toHaveBeenCalled()
  })

  it('runs with the trimmed reason, then closes and gives focus back', async () => {
    const run = vi.fn().mockResolvedValue(undefined)
    const { user, opener } = await opened(resolveAsk(run))
    await user.type(screen.getByLabelText('How was it resolved?'), '  Fixed in PR 482  ')
    await user.click(screen.getByRole('button', { name: 'Resolve finding' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(run).toHaveBeenCalledWith('Fixed in PR 482')
    expect(document.activeElement).toBe(opener)
  })

  it('stays open and shows what went wrong when the action fails, so the reason is not lost', async () => {
    const run = vi.fn().mockRejectedValue(new Error('You are not allowed to resolve findings here.'))
    const { user } = await opened(resolveAsk(run))
    await user.type(screen.getByLabelText('How was it resolved?'), 'Fixed in PR 482')
    await user.click(screen.getByRole('button', { name: 'Resolve finding' }))
    expect((await screen.findByRole('alert')).textContent).toBe('You are not allowed to resolve findings here.')
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect((screen.getByLabelText('How was it resolved?') as HTMLTextAreaElement).value).toBe('Fixed in PR 482')
  })

  it('does not run twice when the button is pressed again while working, and says it is working', async () => {
    let finish: () => void = () => {}
    const run = vi.fn(() => new Promise<void>((r) => (finish = r)))
    const { user } = await opened(resolveAsk(run))
    await user.type(screen.getByLabelText('How was it resolved?'), 'Fixed in PR 482')
    await user.click(screen.getByRole('button', { name: 'Resolve finding' }))
    const busy = screen.getByRole('button', { name: 'Working…' }) as HTMLButtonElement
    expect(busy.disabled).toBe(true)
    await user.click(busy)
    expect(run).toHaveBeenCalledTimes(1)
    finish()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('asks no reason when the action does not need one, and puts the safe choice first when it is destructive', async () => {
    const run = vi.fn().mockResolvedValue(undefined)
    const { user } = await opened({
      title: 'Delete this connection',
      consequence: 'Keel forgets the stored keys. This cannot be undone.',
      confirmLabel: 'Delete connection',
      tone: 'danger',
      run,
    })
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('button', { name: 'Delete connection' }).className).toContain('danger')
    await user.click(screen.getByRole('button', { name: 'Delete connection' }))
    await waitFor(() => expect(run).toHaveBeenCalledWith(''))
  })

  it('lets an optional note stay empty but still shows its label and example', async () => {
    const run = vi.fn().mockResolvedValue(undefined)
    const { user } = await opened({
      title: 'Approve this exception',
      consequence: 'The risk is accepted until 1 Nov 2026.',
      confirmLabel: 'Approve exception',
      reason: { label: 'Note', example: 'Patch ships next sprint', optional: true },
      run,
    })
    expect(screen.getByText(/optional/i)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Approve exception' }))
    await waitFor(() => expect(run).toHaveBeenCalledWith(''))
  })
})
