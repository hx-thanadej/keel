import { useCallback, useState } from 'react'

/**
 * The width an element is drawn at, so a chart can use it as its own coordinate width: one unit is then one pixel and
 * its text stays the size of text, however wide the window. `fallback` holds where nothing can be measured (tests).
 */
export function useWidth(fallback: number): [(el: Element | null) => (() => void) | undefined, number] {
  const [width, setWidth] = useState(fallback)
  const measure = useCallback(
    (el: Element | null) => {
      if (!el || typeof ResizeObserver === 'undefined') return undefined
      const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width) || fallback))
      observer.observe(el)
      return () => observer.disconnect()
    },
    [fallback],
  )
  return [measure, width]
}
