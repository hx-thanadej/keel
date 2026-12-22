import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '../app/App'
import { applyStoredTheme, THEME_KEY } from '../lib/theme'
import { tenantRoutes, mockFetch, operator } from './support'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  document.documentElement.removeAttribute('data-theme')
})

describe('theme', () => {
  const open = async () => {
    mockFetch({ '/auth/me': operator, ...tenantRoutes })
    render(<App />)
    return screen.findByLabelText('Theme')
  }

  it('offers system, light and dark in the header, on system by default', async () => {
    const select = (await open()) as HTMLSelectElement
    expect(select.closest('header')).toBeTruthy()
    expect([...select.options].map((o) => o.textContent)).toEqual(['System', 'Light', 'Dark'])
    expect(select.value).toBe('system')
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false)
  })

  it('applies a choice at once and remembers it for the next visit', async () => {
    const select = await open()
    await userEvent.selectOptions(select, 'Dark')
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(window.localStorage.getItem(THEME_KEY)).toBe('dark')
    await userEvent.selectOptions(select, 'Light')
    expect(document.documentElement.dataset.theme).toBe('light')
    await userEvent.selectOptions(select, 'System')
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false)
    expect(window.localStorage.getItem(THEME_KEY)).toBeNull()
  })

  it('restores the remembered choice before anything is drawn, and shows it selected', async () => {
    window.localStorage.setItem(THEME_KEY, 'light')
    applyStoredTheme()
    expect(document.documentElement.dataset.theme).toBe('light')
    const select = (await open()) as HTMLSelectElement
    expect(select.value).toBe('light')
  })

  it('ignores a stored value it does not know', () => {
    window.localStorage.setItem(THEME_KEY, 'neon')
    applyStoredTheme()
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false)
  })

  it('survives storage being unavailable', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    expect(() => applyStoredTheme()).not.toThrow()
    const select = await open()
    await userEvent.selectOptions(select, 'Dark')
    expect(document.documentElement.dataset.theme).toBe('dark')
    vi.restoreAllMocks()
  })
})
