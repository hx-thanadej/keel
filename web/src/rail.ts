const KEY = 'keel.rail'

/** Whether the viewer collapsed the menu to icons; storage can be blocked, and then the full menu stands. */
export function storedRail(): boolean {
  try {
    return window.localStorage.getItem(KEY) === '1'
  } catch {
    return false
  }
}

export function storeRail(rail: boolean) {
  try {
    if (rail) window.localStorage.setItem(KEY, '1')
    else window.localStorage.removeItem(KEY)
  } catch {
    /* the choice still holds for this visit */
  }
}
