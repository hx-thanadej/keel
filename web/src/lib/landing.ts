/**
 * Where focus goes when the card a person just acted on leaves the page (a resolved finding, a rejected request).
 * Without this it falls to the top of the document, and a keyboard or screen-reader user starts again from the top.
 * The next item comes first, then the one before it, then a heading of the list.
 */
export type Landing = { neighbours: Element[]; headings: Element[]; section: Element | null }

const isCard = (e: Element | null): e is Element => e?.matches('article, li') ?? false

/** Taken while the card is still in the page, because a removed card no longer knows its neighbours. */
export function landingNear(opener: HTMLElement | null): Landing | null {
  const card = opener?.closest('article, li') ?? null
  if (!card) return null
  const neighbours = [card.nextElementSibling, card.previousElementSibling].filter(isCard)
  const headings: Element[] = []
  for (let e = card.previousElementSibling; e; e = e.previousElementSibling) if (e.matches('h2, h3')) headings.push(e)
  return { neighbours, headings, section: card.closest('section, main') }
}

/** Puts focus on the first of the landing places that is still in the page. */
export function focusLanding(landing: Landing | null) {
  const places = [...(landing?.neighbours ?? []), landing?.section?.querySelector('[data-list-heading]'), ...(landing?.headings ?? []), landing?.section?.querySelector('h2'), document.querySelector('main')]
  const target = places.find((e): e is HTMLElement => e instanceof HTMLElement && e.isConnected)
  if (!target) return
  if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1')
  target.focus()
}

/** After a confirmed action: if the control that opened the dialog leaves the page and focus fell to the document, move it to the landing. */
export function watchRemoval(opener: HTMLElement | null, landing: Landing | null) {
  if (!opener) return
  const done = () => {
    observer.disconnect()
    clearTimeout(timer)
  }
  const observer = new MutationObserver(() => {
    if (opener.isConnected) return
    done()
    if (!document.activeElement || document.activeElement === document.body) focusLanding(landing)
  })
  observer.observe(document.body, { childList: true, subtree: true })
  const timer = setTimeout(done, 5000)
}
