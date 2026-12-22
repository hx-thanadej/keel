import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { readdirSync, readFileSync } from 'node:fs'
import App from '../app/App'
import { domProblems, headingOrderViolations } from './support'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

const mount = (html: string) => {
  document.body.innerHTML = html
  return domProblems()
}

describe('the markup checks catch what axe 4 and jsdom cannot', () => {
  it('passes clean markup', () => {
    expect(mount('<main><h1 id="a">T</h1><button>Go</button><span aria-hidden="true">✓</span><p class="notice error" role="alert">No</p></main>')).toEqual([])
  })
  it('reports a duplicate id', () => {
    expect(mount('<div id="x"></div><p id="x"></p><p id="y"></p>')).toEqual(['id "x" is used 2 times'])
  })
  it('reports a focusable control hidden with aria-hidden, directly or inside', () => {
    expect(mount('<button aria-hidden="true">Save</button>')).toHaveLength(1)
    expect(mount('<div aria-hidden="true"><a href="/x">Go</a></div>')).toHaveLength(1)
    expect(mount('<div aria-hidden="true"><span>dot</span></div>')).toEqual([])
  })
  it('reports an error notice that is not announced', () => {
    expect(mount('<p class="notice error">Failed</p>')).toHaveLength(1)
    expect(mount('<p class="notice error" aria-live="assertive">Failed</p>')).toEqual([])
  })
  it('reports a skipped heading level through axe heading-order', async () => {
    document.body.innerHTML = '<main><h1>Page</h1><h3>Step</h3></main>'
    expect(await headingOrderViolations()).toHaveLength(1)
    document.body.innerHTML = '<main><h1>Page</h1><h2>Step</h2></main>'
    expect(await headingOrderViolations()).toEqual([])
  })
})

describe('an error is announced the moment it appears', () => {
  it('in the source: every element with the error-notice class carries role="alert" or aria-live', () => {
    const bad: string[] = []
    for (const f of readdirSync('src', { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx$/.test(f) && !f.startsWith('__tests__'))) {
      const text = readFileSync(`src/${f}`, 'utf8')
      for (const m of text.matchAll(/notice error/g)) {
        const open = text.lastIndexOf('<', m.index)
        const tag = text.slice(open, text.indexOf('>', m.index) + 1)
        if (!/role=["']alert["']|aria-live=/.test(tag)) bad.push(`${f}: ${tag.replace(/\s+/g, ' ').slice(0, 80)}`)
      }
    }
    expect(bad).toEqual([])
  })

  it('when Keel cannot be reached at all', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error":"boom"}', { status: 500 })))
    render(<App />)
    const note = await screen.findByText(/Keel is unreachable/)
    expect(note.getAttribute('role')).toBe('alert')
    expect(domProblems()).toEqual([])
  })
})
