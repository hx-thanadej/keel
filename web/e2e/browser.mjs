// Real-browser checks that jsdom cannot make: it has no layout engine, so "does the page scroll sideways" and
// "what colour does the browser really draw" need Chrome. Run with `pnpm run test:browser`.
//
//   node e2e/browser.mjs                 every page at 375px with long names and ids: no horizontal overflow
//   node e2e/browser.mjs --axe           also axe-core on 12 pages x desktop/phone x light/dark, and computed colours
//   node e2e/browser.mjs --json          print the measurements as JSON
//
// It starts its own Vite server on a free port and answers the API from the test fixtures (long names substituted),
// so it touches no real backend and no port a developer already uses. CHROME_PATH picks the browser.
import { existsSync } from 'node:fs'
import { createServer } from 'vite'
import puppeteer from 'puppeteer-core'
import axe from 'axe-core'

const args = new Set(process.argv.slice(2))
const chromePath =
  process.env.CHROME_PATH ??
  ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(existsSync)
if (!chromePath) throw new Error('no Chrome found: set CHROME_PATH')

const server = await createServer({ configFile: './vite.config.ts', logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false, proxy: undefined } })
await server.listen()
const origin = `http://127.0.0.1:${server.httpServer.address().port}`
const fixtures = await server.ssrLoadModule('/src/__tests__/fixtures.ts')
const support = await server.ssrLoadModule('/src/__tests__/support.ts')

// ---- the API, as the unit tests fake it, with every displayed name, id, address and reason made long and unbreakable.
const LONG = 'x'.repeat(70)
const displayed = new Set(['name', 'external_id', 'requested_by', 'created_by', 'author', 'reason', 'title', 'service', 'repository', 'project_slug', 'environment_name', 'actor_uid', 'payer_uin', 'secret_id', 'role_arn', 'decided_by', 'vulnerability', 'fingerprint', 'parent', 'description', 'question'])
const lengthen = (v, path = '') => {
  if (Array.isArray(v)) return v.map((x) => lengthen(x, path))
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, typeof x === 'string' && displayed.has(k) && !/templates$|^templates/.test(path) ? `${x}.${LONG}@${LONG}.example` : lengthen(x, path)]))
  return v
}
const answer = (url, long) => {
  const { pathname } = url
  const wrap = (x) => (long ? lengthen(x, pathname.includes('access/templates') ? 'templates' : '') : x)
  if (pathname === '/auth/me') return wrap(fixtures.operator)
  if (pathname === '/v1/cloud-connections') return wrap({ items: [fixtures.connection] })
  const m = /^\/v1\/tenants\/([^/]+)\/?(.*)$/.exec(pathname)
  if (!m) return undefined
  if (m[2] === '' && m[1] === support.home) return wrap({ id: support.home, slug: 'harmonyx', name: 'HarmonyX', is_home: true })
  // The shared fixture's bill-sync rows predate the current contract; the real shape has failed and blocked months with codes.
  if (m[2] === 'bill-sync') {
    const at = '2026-10-01T00:00:00Z'
    const month = (month, state, extra = {}) => ({ month, state, lines: 0, since: at, checked_at: at, ...extra })
    return wrap({ items: [{ provider: 'tencent', billing_account_id: '200045645249', source: 'api', checked_at: at, state: 'blocked', reason: 'currency_unknown', since: at, months: [month('2026-10', 'blocked', { reason: 'currency_unknown' }), month('2026-09', 'failed', { reason: 'denied', code: `AuthFailure.UnauthorizedOperation.${LONG}` }), month('2026-08', 'loaded', { lines: 120, total: '1200.00', currency: 'THB' })] }] })
  }
  if (m[2] === 'maturity') {
    // Level descriptions are sentences, and each one is an <option> of a <select> whose width follows its longest option.
    const sentence = (n) => `Level ${n}: work is done by hand when someone remembers, with no shared way of doing it and no record of what was done afterwards`
    const levels = [sentence(1), sentence(2), sentence(3)]
    const body = fixtures.tenantApi.maturity(url)
    return wrap({ ...body, questionnaire: { ...body.questionnaire, levels, aspects: body.questionnaire.aspects.map((a) => ({ ...a, levels })) } })
  }
  const handler = fixtures.tenantApi[m[2]]
  return handler ? wrap(handler(url)) : undefined
}

const pages = [
  ['budgets', 'tat'], ['costs', 'tat'], ['savings', 'tat'], ['findings', 'tat'], ['security', 'tat'], ['compliance', 'tat'],
  ['delivery', 'tat'], ['insights', 'tat'], ['access', 'tat'], ['projects', 'harmonyx'], ['activity', 'tat'], ['connections', 'harmonyx'],
]
// Projects and Connections are the home tenant's pages.

const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7)
if (only) pages.splice(0, pages.length, ...pages.filter((p) => p[0] === only))

const browser = await puppeteer.launch({ executablePath: chromePath, headless: true, args: ['--no-sandbox'] })
let failed = 0
const out = []

async function open({ width, height, dark, long }) {
  const page = await browser.newPage()
  await page.setViewport({ width, height })
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }, { name: 'prefers-reduced-motion', value: 'reduce' }])
  await page.setRequestInterception(true)
  page.on('request', (req) => {
    const url = new URL(req.url())
    if (url.origin !== origin || !(url.pathname.startsWith('/v1/') || url.pathname.startsWith('/auth/'))) return req.continue()
    const body = answer(url, long)
    if (body === undefined) return req.respond({ status: 403, contentType: 'application/json', body: '{"error":"forbidden"}' })
    return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
  })
  return page
}
const settle = async (page, tab, slug) => {
  await page.goto(`${origin}/#/t/${slug}/${tab}`, { waitUntil: 'networkidle0' })
  await page.reload({ waitUntil: 'networkidle0' })
  await page.waitForFunction(() => document.querySelector('main') && !/^Loading/.test(document.querySelector('main').innerText) , { timeout: 8000 }).catch(() => {})
  await new Promise((r) => setTimeout(r, 250))
}

/** How far the page scrolls sideways, and which elements stick out (not counting ones that scroll inside a region of their own). */
const measure = (page) =>
  page.evaluate(() => {
    const w = document.documentElement.clientWidth
    const wide = [...document.querySelectorAll('body *')]
      .filter((e) => {
        if (e.closest('.table-wrap, .scroll-table, [role="region"][tabindex], svg, .sr-only')) return false
        const b = e.getBoundingClientRect()
        return b.width > 0 && b.right > w + 1
      })
      .slice(0, 3)
      .map((e) => `${e.tagName.toLowerCase()}${e.className && typeof e.className === 'string' ? '.' + e.className.split(' ')[0] : ''}`)
    const all = [...document.querySelectorAll('body *')].map((e) => [e, e.scrollWidth + e.getBoundingClientRect().left /* where its content ends */]).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([e, r]) => `${e.tagName.toLowerCase()}.${String(e.className?.baseVal ?? e.className).split(' ')[0]}@${Math.round(r)} in ${e.parentElement?.tagName.toLowerCase()}.${e.parentElement?.className}`)
    return { scrollWidth: document.scrollingElement.scrollWidth, width: w, wide, widest: all }
  })

// ---- 1. No horizontal overflow at 375px, with ordinary and with very long names.
for (const long of [false, true]) {
  for (const [tab, slug] of pages) {
    const page = await open({ width: 375, height: 812, dark: false, long })
    await settle(page, tab, slug)
    const m = await measure(page)
    out.push({ check: 'overflow', page: tab, long, ...m })
    if (m.scrollWidth > 375) {
      failed++
      console.error(`FAIL ${tab} (${long ? 'long names' : 'plain'}): scrollWidth ${m.scrollWidth} > 375; wide: ${m.wide.join(', ')}; widest: ${m.widest.join(' | ')}`)
    }
    await page.close()
  }
}

// ---- 1b. The menu's collapse button sits at the bottom of the window on a long page, before and after scrolling.
for (const [tab, slug] of pages) {
  const page = await open({ width: 900, height: 500, dark: false, long: false })
  await settle(page, tab, slug)
  for (const at of ['top', 'bottom']) {
    const r = await page.evaluate((where) => {
      window.scrollTo(0, where === 'top' ? 0 : document.documentElement.scrollHeight)
      const b = document.querySelector('.rail-toggle')?.getBoundingClientRect()
      return b ? { top: Math.round(b.top), bottom: Math.round(b.bottom), height: window.innerHeight } : null
    }, at)
    // On screen, and at the bottom: not floating up as the page scrolls.
    if (!r || r.top < 0 || r.bottom > r.height || r.height - r.bottom > 16) {
      failed++
      console.error(`FAIL ${tab}: the collapse button is not at the bottom of the window at the ${at} of the page: ${JSON.stringify(r)}`)
    }
  }
  await page.close()
}

// ---- 1c. Chart text stays the size of text: the plot is drawn at its own width, not stretched to it.
for (const width of [1920, 900]) {
  const page = await open({ width, height: 900, dark: false, long: false })
  await settle(page, 'costs', 'tat')
  await page.waitForSelector('.plot text')
  const tall = await page.evaluate(() => Math.max(...[...document.querySelectorAll('.plot text')].map((t) => t.getBoundingClientRect().height)))
  if (tall > 18) {
    failed++
    console.error(`FAIL costs at ${width}px: chart text is ${tall.toFixed(1)}px tall`)
  }
  await page.close()
}

// ---- 2. axe and the colours the browser really draws, on every page in both themes and sizes.
if (args.has('--axe')) {
  const ratio = (a, b) => {
    const lum = ([r, g, bl]) => [r, g, bl].map((c) => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((s, c, i) => s + c * [0.2126, 0.7152, 0.0722][i], 0)
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x)
    return (hi + 0.05) / (lo + 0.05)
  }
  for (const dark of (process.env.ONLYDARK ? [process.env.ONLYDARK === '1'] : [false, true])) {
    for (const [width, height] of [[1440, 900], [375, 812]]) {
      for (const [tab, slug] of pages) {
        const page = await open({ width, height, dark, long: true })
        await settle(page, tab, slug)
        await page.evaluate(axe.source)
        const result = await page.evaluate(() => axe.run(document, { resultTypes: ['violations'] }))
        const bad = result.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')
        const label = `${tab} ${width}px ${dark ? 'dark' : 'light'}`
        out.push({ check: 'axe', page: label, serious: bad.length })
        for (const v of bad) { failed++; console.error(`FAIL axe ${label}: ${v.id} (${v.nodes.length} nodes)`) }

        // Placeholder, disabled and focus-outline colours as computed by Chrome, against the surface they sit on.
        const colours = await page.evaluate(async () => {
          const rgb = (s) => s.match(/[\d.]+/g).map(Number)
          const solid = (e) => { for (let n = e; n; n = n.parentElement) { const c = rgb(getComputedStyle(n).backgroundColor); if ((c[3] ?? 1) > 0.99) return c.slice(0, 3) } return [255, 255, 255] }
          const mix = (fg, bg, a) => fg.map((c, i) => c * a + bg[i] * (1 - a))
          const found = []
          for (const e of document.querySelectorAll('input[placeholder], textarea[placeholder]')) {
            const c = rgb(getComputedStyle(e, '::placeholder').color)
            found.push({ what: 'placeholder', fg: mix(c.slice(0, 3), solid(e), c[3] ?? 1), bg: solid(e), min: 4.5, name: e.getAttribute('placeholder') })
          }
          for (const e of document.querySelectorAll('button:disabled, input:disabled, select:disabled')) {
            const s = getComputedStyle(e); const bg = solid(e); const c = rgb(s.color)
            found.push({ what: 'disabled', fg: mix(c.slice(0, 3), bg, Number(s.opacity)), bg: mix(bg, solid(e.parentElement ?? e), 1 - Number(s.opacity) + Number(s.opacity)), min: 3, name: e.textContent || e.name })
          }
          for (const e of [...document.querySelectorAll('a[href], button, input, select, textarea, summary')].slice(0, 40)) {
            e.focus({ focusVisible: true }); await new Promise((r) => setTimeout(r, 40)); if (!e.matches(':focus-visible')) continue
            const s = getComputedStyle(e)
            if (s.outlineStyle === 'none' || parseFloat(s.outlineWidth) < 2) found.push({ what: 'focus-missing', fg: [0, 0, 0], bg: [0, 0, 0], min: 0, name: e.tagName })
            else found.push({ what: 'focus', fg: rgb(s.outlineColor).slice(0, 3), bg: solid(e.parentElement ?? e), min: 3, name: e.tagName + '.' + e.className + ' ' + s.outlineColor + ' on ' + getComputedStyle(e.parentElement ?? e).backgroundColor })
          }
          return found
        })
        for (const c of colours) {
          if (c.what === 'focus-missing') { failed++; console.error(`FAIL focus ring missing on ${c.name} (${label})`); continue }
          const r = ratio(c.fg, c.bg)
          if (r < c.min) { failed++; console.error(`FAIL ${c.what} colour ${r.toFixed(2)}:1 < ${c.min} on ${label} (${c.name})`) }
        }
        out.push({ check: 'colours', page: label, measured: colours.length })
        await page.close()
      }
    }
  }
}

await browser.close()
await server.close()
if (args.has('--json')) console.log(JSON.stringify(out, null, 1))
else {
  const table = out.filter((o) => o.check === 'overflow')
  for (const tab of pages.map((p) => p[0])) {
    const row = table.filter((o) => o.page === tab)
    console.log(`${tab.padEnd(12)} plain ${row.find((o) => !o.long)?.scrollWidth}  long ${row.find((o) => o.long)?.scrollWidth}`)
  }
  console.log(failed ? `${failed} failure(s)` : 'ok')
}
process.exit(failed ? 1 : 0)
