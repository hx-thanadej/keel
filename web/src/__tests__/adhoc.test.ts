import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const src = join(__dirname, '..')

const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name)
    if (e.isDirectory()) return e.name === '__tests__' ? [] : sources(path)
    return /\.(ts|tsx)$/.test(e.name) ? [path] : []
  })

/**
 * What the portal must not do on its own. Each rule has one home: reasons and confirmations go through the
 * shared dialog (`Dialog.tsx`), and every date, time, number and amount goes through `fmt.ts`.
 */
export const rules: { name: string; pattern: RegExp; use: string; allowed?: string[] }[] = [
  { name: 'a browser prompt, confirm or alert', pattern: /(?<![\w.])(?:window\.|globalThis\.)?(?:prompt|confirm|alert)\(/, use: 'useDialog() from Dialog.tsx' },
  { name: 'toLocale*', pattern: /\.toLocale\w*\(/, use: 'date, dateTime, money or number from fmt.ts', allowed: ['fmt.ts'] },
  { name: 'Intl', pattern: /\bIntl\./, use: 'fmt.ts', allowed: ['fmt.ts'] },
]

export function violations(files: Record<string, string>): string[] {
  const found: string[] = []
  for (const [file, text] of Object.entries(files)) {
    for (const r of rules) {
      if (r.allowed?.includes(file)) continue
      text.split('\n').forEach((line, i) => {
        if (r.pattern.test(line)) found.push(`${file}:${i + 1} uses ${r.name}; use ${r.use}`)
      })
    }
  }
  return found
}

describe('nothing ad hoc in web/src', () => {
  const files = Object.fromEntries(sources(src).map((p) => [relative(src, p), readFileSync(p, 'utf8')]))

  it('reads the real sources, so an empty folder cannot pass', () => {
    expect(Object.keys(files).length).toBeGreaterThan(30)
    expect(Object.keys(files)).toContain('fmt.ts')
    expect(Object.keys(files)).toContain('Dialog.tsx')
  })

  it('has no window.prompt or window.confirm, no raw toLocale* and no Intl outside fmt.ts', () => {
    expect(violations(files)).toEqual([])
  })

  it('does catch each of them when one appears', () => {
    const bad = {
      'A.tsx': "const why = window.prompt('Why?')",
      'B.tsx': 'if (confirm("Sure?")) go()',
      'C.tsx': 'const s = n.toLocaleString("en-GB")',
      'D.tsx': 'const d = x.toLocaleDateString()',
      'E.tsx': "new Intl.NumberFormat('en-GB').format(n)",
      'F.tsx': 'globalThis.alert("no")',
    }
    expect(violations(bad)).toHaveLength(6)
    expect(violations({ 'fmt.ts': 'n.toLocaleString("en-GB"); new Intl.ListFormat()' })).toEqual([])
    expect(violations({ 'G.tsx': 'const [dialog, confirmLater] = useDialog(); ask.confirmLabel; onConfirm()' })).toEqual([])
  })
})
