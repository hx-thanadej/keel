import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// The stylesheet is the single source of the colours, so the contrast of every pairing is checked from the file itself:
// jsdom has no layout engine, so axe cannot judge colour there. Each pair below is text or a control that the portal really draws.

const css = readFileSync('src/index.css', 'utf8')

/** The declarations of the first rule whose selector is exactly `selector` (whitespace aside). */
function block(selector: string, from = 0): string {
  const flat = css.replace(/\s+/g, ' ')
  const start = flat.indexOf(`${selector} {`, from)
  if (start < 0) throw new Error(`no rule for ${selector}`)
  return flat.slice(start + selector.length + 3, flat.indexOf('}', start))
}
const tokens = (decls: string) => Object.fromEntries([...decls.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]))

const light = tokens(block(':root'))
const dark = { ...light, ...tokens(block(":root[data-theme='dark']")) }
const osDark = { ...light, ...tokens(css.replace(/\s+/g, ' ').match(/@media \(prefers-color-scheme: dark\) \{ :root:not\(\[data-theme='light'\]\) \{([^}]*)\}/)?.[1] ?? '') }

type Rgba = [number, number, number, number]
function parse(v: string, t: Record<string, string>): Rgba {
  const ref = /^var\((--[\w-]+)\)$/.exec(v)
  if (ref) return parse(t[ref[1]], t)
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(v)
  if (hex) {
    const h = hex[1].length === 3 ? [...hex[1]].map((c) => c + c).join('') : hex[1]
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)).concat(1) as Rgba
  }
  const rgba = /^rgba?\(([^)]+)\)$/.exec(v)
  if (rgba) {
    const p = rgba[1].split(',').map(Number)
    return [p[0], p[1], p[2], p[3] ?? 1]
  }
  throw new Error(`cannot read colour ${v}`)
}
const over = (top: Rgba, under: Rgba): Rgba => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1) as Rgba
const lum = ([r, g, b]: Rgba) => {
  const f = (c: number) => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
}
function ratio(fg: string, bg: string, t: Record<string, string>, backdrop = 'var(--surface)'): number {
  const under = parse(backdrop, t)
  const back = over(parse(bg, t), under)
  const a = lum(over(parse(fg, t), back))
  const b = lum(back)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

// [what, foreground, background, minimum ratio, backdrop the background sits on]
const pairs: [string, string, string, number, string?][] = [
  ['body text on the page', '--text', '--bg', 4.5],
  ['body text on a card', '--text', '--surface', 4.5],
  ['muted text on the page', '--muted', '--bg', 4.5],
  ['muted text on a card', '--muted', '--surface', 4.5],
  ['badge text on its pill', '--badge-text', '--badge-bg', 4.5],
  ['chart axis text on a card', '--ink-muted', '--surface', 4.5],
  ['link and ghost-button text on a card', '--accent', '--surface', 4.5],
  ['link text on the page', '--accent', '--bg', 4.5],
  ['link text on the highlighted next step', '--accent', '--series-1-wash', 4.5, '--surface'],
  ['primary button label', '--accent-text', '--accent', 4.5],
  ['error text on its box', '--danger', '--danger-bg', 4.5],
  ['error text on a card', '--danger', '--surface', 4.5],
  ['danger button label', '--danger-solid-text', '--danger-solid', 4.5],
  ['good status text on a card', '--good-text', '--surface', 4.5],
  ['good status text on the page', '--good-text', '--bg', 4.5],
  ['good notice on its wash', '--good-text', '--series-1-wash', 4.5, '--bg'],
  ['critical status text on a card', '--critical-text', '--surface', 4.5],
  ['critical status text on the page', '--critical-text', '--bg', 4.5],
  ['warning status text on a card', '--warning-text', '--surface', 4.5],
  ['warning status text on the page', '--warning-text', '--bg', 4.5],
  ['serious status text on a card', '--serious-text', '--surface', 4.5],
  ['selected chip label', '--bg', '--text', 4.5],
  // Things that are seen but not read need 3:1 (WCAG 1.4.11).
  ['keyboard focus ring on the page', '--focus', '--bg', 3],
  ['keyboard focus ring on a card', '--focus', '--surface', 3],
  ['keyboard focus ring on the dialog backdrop', '--focus', '--surface', 3],
  ['keyboard focus ring beside the highlighted next step', '--focus', '--series-1-wash', 3, '--surface'],
  ['keyboard focus ring on an error box', '--focus', '--danger-bg', 3],
  ['edge of an input, select or secondary button on a card', '--control-border', '--surface', 3],
  ['edge of an input on the page', '--control-border', '--bg', 3],
  ['chart bars on a card', '--series-1', '--surface', 3],
  ['critical marker on a card', '--critical', '--surface', 3],
  ['warning marker on a card', '--warning', '--surface', 3],
]

describe.each([
  ['light', light],
  ['dark', dark],
])('%s theme contrast', (_name, t) => {
  it.each(pairs)('%s', (what, fg, bg, min, backdrop) => {
    expect(ratio(`var(${fg})`, `var(${bg})`, t, backdrop ? `var(${backdrop})` : undefined), `${what}: ${fg} on ${bg}`).toBeGreaterThanOrEqual(min)
  })
})

// What the stylesheet really paints, not only the pairs listed above: each rule is read from the file and resolved per theme.
const flat = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ')
const ruleBody = (selector: string) => {
  const hit = [...flat.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find((m) => m[1].trim() === selector)
  if (!hit) throw new Error(`no rule for ${selector}`)
  return hit[2]
}
const declared = (selector: string, prop: string) => new RegExp(`(?:^|[; ])${prop}:\\s*([^;]+)`).exec(ruleBody(selector))?.[1].trim()

describe.each([
  ['light', light],
  ['dark', dark],
])('%s theme: what the browser draws, resolved from the stylesheet', (_name, t) => {
  it('draws placeholder text at 4.5:1 on the field, and does not fade it', () => {
    const colour = declared('::placeholder', 'color')
    expect(colour, 'a ::placeholder rule sets the colour: the browser default is 3.66:1 on the dark surface').toBeDefined()
    expect(declared('::placeholder', 'opacity'), 'Firefox fades placeholders unless opacity is 1').toBe('1')
    expect(ratio(colour!, 'var(--surface)', t)).toBeGreaterThanOrEqual(4.5)
    expect(ratio(colour!, 'var(--bg)', t)).toBeGreaterThanOrEqual(4.5)
  })

  it('keeps a disabled control legible (3:1) after its opacity is applied', () => {
    // WCAG exempts disabled controls, but a label nobody can read is still a bug.
    const faded = [...flat.matchAll(/([^{}]+):disabled([^{}]*)\{([^{}]*opacity:\s*([\d.]+)[^{}]*)\}/g)]
    expect(faded.length).toBeGreaterThan(0)
    const surface = parse('var(--surface)', t)
    for (const m of faded) {
      const opacity = Number(m[4])
      for (const [fg, bg] of [['--text', '--surface'], ['--accent-text', '--accent'], ['--danger-solid-text', '--danger-solid'], ['--muted', '--surface']]) {
        // The whole control fades: its label and its fill each mix with the surface behind it.
        const fade = (c: Rgba) => over([...c.slice(0, 3), opacity] as Rgba, surface)
        const shown = fade(over(parse(`var(${fg})`, t), over(parse(`var(${bg})`, t), surface)))
        const ground = fade(over(parse(`var(${bg})`, t), surface))
        const [hi, lo] = [lum(shown), lum(ground)].sort((a, b) => b - a)
        expect((hi + 0.05) / (lo + 0.05), `${m[1].trim()}:disabled ${fg} on ${bg} at opacity ${opacity}`).toBeGreaterThanOrEqual(3)
      }
    }
  })

  it('draws the focus ring in a colour that stands out from every surface it can sit on', () => {
    const ring = declared(':focus-visible', 'outline')
    expect(ring).toMatch(/var\(--focus\)/)
    for (const surface of ['--bg', '--surface', '--danger-bg']) expect(ratio('var(--focus)', `var(${surface})`, t), surface).toBeGreaterThanOrEqual(3)
  })
})

describe('every colour the stylesheet uses for text is one the pairs above check', () => {
  it('lists each text colour token as the foreground of a checked pair', () => {
    const checked = new Set(pairs.map((p) => p[1]))
    const used = new Set([...flat.matchAll(/[;{ ]color:\s*var\((--[\w-]+)\)/g)].map((m) => m[1]))
    const unchecked = [...used].filter((u) => !checked.has(u))
    expect(unchecked, 'a text colour with no contrast check').toEqual([])
  })
  it('has no colour written out in a rule: components draw from the tokens', () => {
    const outsideTokens = flat
      .replace(/:root\s*\{[^}]*\}/g, '')
      .replace(/:root\[data-theme='dark'\]\s*\{[^}]*\}/g, '')
      .replace(/@media \(prefers-color-scheme: dark\) \{ :root:not\(\[data-theme='light'\]\) \{[^}]*\} \}/g, '')
      .replace(/::backdrop \{ background: rgba\(0, 0, 0, [\d.]+\); \}/g, '')
    expect(outsideTokens.match(/#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/g) ?? []).toEqual([])
  })
})

describe('themes', () => {
  it('follows the system theme unless the viewer chose one, with the same dark colours either way', () => {
    expect(osDark).toEqual(dark)
  })
  it('defines the same tokens in both themes', () => {
    for (const k of Object.keys(light).filter((k) => /^--(bg|surface|text|muted|border|accent|focus|control-border|badge-bg|badge-text|critical-text|warning-text)$/.test(k))) expect(dark[k], k).toBeDefined()
    expect(Object.keys(light)).toEqual(expect.arrayContaining(['--focus', '--control-border', '--badge-bg', '--badge-text', '--critical-text', '--warning-text', '--serious-text']))
  })
})
