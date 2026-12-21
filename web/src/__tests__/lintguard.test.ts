import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const web = join(__dirname, '..', '..')

/**
 * What the portal must not do on its own is enforced by `pnpm run lint` (`.oxlintrc.json`): reasons and confirmations
 * go through the shared dialog (`Dialog.tsx`), and every date, time, number and amount goes through `fmt.ts`.
 * These tests keep that rule set honest: it must stay quiet on the real sources and speak on every way of getting around it.
 */
function lint(target: string): { status: number | null; lines: number[]; output: string } {
  const run = spawnSync(join(web, 'node_modules/.bin/oxlint'), ['-c', join(web, '.oxlintrc.json'), '--format', 'unix', target], { cwd: web, encoding: 'utf8' })
  const output = `${run.stdout}${run.stderr}`
  const lines = [...output.matchAll(/:(\d+):\d+: /g)].map((m) => Number(m[1]))
  return { status: run.status, lines, output }
}

describe('the lint rules that keep ad hoc dialogs and formatting out of web/src', () => {
  it('find nothing in the real sources', () => {
    const { status, output } = lint('src')
    expect(output).toBe('')
    expect(status).toBe(0)
  })

  it('catch every way of reaching a browser dialog or a locale formatter, and leave ordinary code alone', () => {
    const text = readFileSync(join(__dirname, 'lint-fixtures', 'aliases.ts.txt'), 'utf8').split('\n')
    const copy = join(mkdtempSync(join(tmpdir(), 'keel-lint-')), 'aliases.ts')
    writeFileSync(copy, text.join('\n'))
    const { lines } = lint(copy)
    const reported = new Set(lines)
    const caught = text.flatMap((l, i) => (l.endsWith('// caught') ? [i + 1] : []))
    const allowed = text.flatMap((l, i) => (l.endsWith('// allowed') ? [i + 1] : []))
    expect(caught.length).toBeGreaterThan(30)
    expect(caught.filter((n) => !reported.has(n)).map((n) => `${n}: ${text[n - 1]}`)).toEqual([])
    expect(allowed.filter((n) => reported.has(n)).map((n) => `${n}: ${text[n - 1]}`)).toEqual([])
  })
})
