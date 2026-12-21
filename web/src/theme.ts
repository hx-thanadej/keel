export type Theme = 'system' | 'light' | 'dark'
export const THEME_KEY = 'keel.theme'
export const themes: readonly [Theme, string][] = [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']]

const known = (v: string | null): v is 'light' | 'dark' => v === 'light' || v === 'dark'

/** The remembered choice; storage can be blocked (private windows, strict settings), and then the system theme stands. */
export function storedTheme(): Theme {
  try {
    const v = window.localStorage.getItem(THEME_KEY)
    return known(v) ? v : 'system'
  } catch {
    return 'system'
  }
}

/** Puts a choice on the page: the system theme is no attribute at all, so the stylesheet's media query decides. */
export function setTheme(theme: Theme) {
  const root = document.documentElement
  if (theme === 'system') root.removeAttribute('data-theme')
  else root.dataset.theme = theme
  try {
    if (theme === 'system') window.localStorage.removeItem(THEME_KEY)
    else window.localStorage.setItem(THEME_KEY, theme)
  } catch {
    /* the choice still holds for this visit */
  }
}

/** Run before the first paint, so a viewer who chose dark is never shown a white page first. */
export function applyStoredTheme() {
  const theme = storedTheme()
  if (theme === 'system') document.documentElement.removeAttribute('data-theme')
  else document.documentElement.dataset.theme = theme
}
