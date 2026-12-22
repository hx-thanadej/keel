import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = readFileSync('src/index.css', 'utf8')
const rules = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1].trim().replace(/\s+/g, ' '), body: m[2].trim() }))
const withProp = (prop: RegExp) => rules.filter((r) => prop.test(r.body))

describe('keyboard focus', () => {
  it('has one shared :focus-visible style, in the focus colour', () => {
    const shared = rules.filter((r) => /:focus-visible/.test(r.selector))
    expect(shared.map((r) => r.selector)).toEqual([':focus-visible'])
    expect(shared[0].body).toMatch(/outline:\s*2px solid var\(--focus\)/)
    expect(shared[0].body).toMatch(/outline-offset:\s*2px/)
  })
  it('never removes an outline, and draws no second kind', () => {
    for (const r of withProp(/outline/)) expect(r.body.match(/outline(?!-offset)[^;]*/g), r.selector).toEqual(['outline: 2px solid var(--focus)'])
  })
  it('lets the skip link show itself on focus', () => {
    expect(rules.find((r) => r.selector === '.skip:focus')?.body).toMatch(/top:\s*8px/)
  })
})

describe('motion', () => {
  it('stops animation, transition and smooth scrolling when the viewer asks for less motion', () => {
    const m = css.replace(/\s+/g, ' ').match(/@media \(prefers-reduced-motion: reduce\) \{(.*?)\} \}/)?.[1] ?? ''
    expect(m).toMatch(/animation-duration:\s*0\.01ms !important/)
    expect(m).toMatch(/transition-duration:\s*0\.01ms !important/)
    expect(m).toMatch(/scroll-behavior:\s*auto !important/)
  })
})

describe('touch targets', () => {
  const px = (v: string) => Number(/^(\d+)px$/.exec(v)?.[1])
  const root = rules.find((r) => r.selector === ':root')!.body
  it('names a minimum of at least 24px, and a larger one for a thumb', () => {
    expect(px(/--target-min:\s*([^;]+)/.exec(root)?.[1] ?? '')).toBeGreaterThanOrEqual(24)
    expect(px(/--target-touch:\s*([^;]+)/.exec(root)?.[1] ?? '')).toBeGreaterThanOrEqual(44)
  })
  it('gives every button, field and link-styled action that minimum', () => {
    const r = rules.find((x) => /^button,/.test(x.selector) && /min-height:\s*var\(--target-min\)/.test(x.body))
    expect(r?.selector).toMatch(/select/)
    expect(r?.selector).toMatch(/input/)
    expect(r?.selector).toMatch(/summary/)
  })
  it('makes the phone menu and its items 44px', () => {
    const phone = css.replace(/\s+/g, ' ').match(/@media \(max-width: 640px\) \{ \.shell \{.*?\} \.menu-button \{([^}]*)\}.*?\.sidebar a \{([^}]*)\}/)
    expect(phone?.[1]).toMatch(/min-height:\s*var\(--target-touch\)/)
    expect(phone?.[2]).toMatch(/min-height:\s*var\(--target-touch\)/)
  })
})

describe('one set of building blocks', () => {
  it('defines spacing, radius and type tokens', () => {
    const root = rules.find((r) => r.selector === ':root')!.body
    for (const t of ['--space-1', '--space-2', '--space-3', '--space-4', '--radius', '--radius-pill', '--text-small'])
      expect(root, t).toMatch(new RegExp(`${t}:`))
  })
  it('draws every button kind from them: primary, secondary, danger, link', () => {
    for (const sel of ['button.primary', 'button.secondary', 'button.danger', 'button.link'])
      expect(rules.some((r) => r.selector.split(',').map((s) => s.trim()).includes(sel) && /var\(--(space|radius)/.test(r.body)), sel).toBe(true)
    expect(css).toMatch(/primary[\s\S]{0,200}secondary[\s\S]{0,200}danger[\s\S]{0,200}link/i)
  })
  it('spends tokens, not loose numbers, in the shared pieces', () => {
    expect((css.match(/var\(--space-\d\)/g) ?? []).length).toBeGreaterThan(30)
    expect((css.match(/var\(--radius(-pill)?\)/g) ?? []).length).toBeGreaterThan(15)
  })
  it('takes the status colours from tokens and keeps the badge on its own pair', () => {
    expect(rules.find((r) => r.selector === '.badge')?.body).toMatch(/color:\s*var\(--badge-text\)/)
    expect(rules.find((r) => r.selector === '.status.critical')?.body).toMatch(/var\(--critical-text\)/)
    expect(rules.find((r) => r.selector === '.status.warning')?.body).toMatch(/var\(--warning-text\)/)
  })
})

describe('a phone', () => {
  it('lets a control shrink inside its column instead of pushing the page wider', () => {
    expect(rules.some((r) => /(^|, )select\b/.test(r.selector) && /max-width:\s*100%/.test(r.body))).toBe(true)
    expect(rules.find((r) => r.selector === '.toolbar label')?.body).toMatch(/flex-wrap:\s*wrap/)
    expect(rules.find((r) => r.selector === '.field')?.body).toMatch(/min-width:\s*0/)
    expect(rules.find((r) => r.selector === 'form.form')?.body).toMatch(/minmax\(min\(16rem, 100%\), 1fr\)/)
  })
  // jsdom has no layout, so these only pin the rules that keep a page inside 375px; `pnpm run test:browser` measures
  // document.scrollingElement.scrollWidth of every page in Chrome, with long names and ids.
  it('breaks a name, id or address that has nowhere to break, instead of widening the page', () => {
    expect(rules.find((r) => r.selector === 'body')?.body).toMatch(/overflow-wrap:\s*anywhere/)
  })
  it('keeps a scrolling table\'s columns, which anywhere-wrapping would squeeze to nothing', () => {
    expect(rules.find((r) => r.selector === '.table-wrap, .scroll-table')?.body).toMatch(/overflow-wrap:\s*normal/)
  })
  it('lets a card\'s content shrink: its one grid column is minmax(0, 1fr), so a wide select cannot stretch it', () => {
    const finding = rules.find((r) => r.selector === '.finding')?.body
    expect(finding).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\)/)
    expect(rules.find((r) => r.selector === '.finding > *')?.body).toMatch(/min-width:\s*0/)
  })
})

describe('no colour written into a component', () => {
  const dir = 'src'
  const sources = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f) && !f.startsWith('__tests__') && f !== 'lib/theme.ts').map((f) => [f, readFileSync(`${dir}/${f}`, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')] as const)
  it('reads some sources', () => expect(sources.length).toBeGreaterThan(30))
  it.each(sources)('%s draws colour only through the theme tokens (var(--…)), never a hex, rgb or hsl literal', (_f, text) => {
    expect(text.match(/(["'`])\s*#[0-9a-fA-F]{3,8}\s*\1|\brgba?\(|\bhsla?\(/g) ?? []).toEqual([])
    expect(text.match(/\b(?:color|fill|stroke|background|backgroundColor|borderColor)\s*[:=]\s*\{?\s*["'](?!var\(|none|transparent|currentColor|inherit)[^"']*/g) ?? []).toEqual([])
  })
})
