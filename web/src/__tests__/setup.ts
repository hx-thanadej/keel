import { afterEach } from 'vitest'

// The portal keeps the current page in the address, so one test must not leave its page for the next.
afterEach(() => {
  window.history.replaceState(null, '', '/')
  window.localStorage.clear()
})
