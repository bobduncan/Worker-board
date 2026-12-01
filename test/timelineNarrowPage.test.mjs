// F118 (2026-12-01): in a window narrower than about 1250 px, the Overview's Timeline was squeezed into a thin strip at Now.
// `.today` lays the timeline and the legend out as a row with `align-items: flex-start`; under 1250 px (and in a narrow
// column) it becomes a column, and then `.timeline { flex: 1 }` only shares the height: the timeline's width shrank to its
// contents, the tracks to 0 px. The person's own window is about 1030 px wide. The fix is `align-self: stretch` on `.timeline`.
//
// Two checks. The rules in the CSS, always. And the real layout in a headless Edge or Chrome (tools/evidence.mjs `shootPage`,
// skipped where none is): the page served from this public/ with the real state of test/fixtures/pause-2026-11-05 (six
// timeline lanes), laid out at 1024 px (the column) and 1400 px (the row), measured by the page itself.

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { dirname, extname, join, normalize } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { findBrowser, shootPage } from '../tools/evidence.mjs'
import { tempDir } from './tempDir.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const PUBLIC = join(ROOT, 'public')
const STATE = join(ROOT, 'test', 'fixtures', 'pause-2026-11-05', 'state-4310-trimmed.json')
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.ico': 'image/x-icon', '.png': 'image/png', '.svg': 'image/svg+xml' }

test('F118: the CSS keeps the row at flex-start, makes .today a column in both narrow rules, and stretches the timeline', async () => {
  const css = await readFile(join(PUBLIC, 'board.css'), 'utf8')
  const rule = name => css.match(new RegExp(`^${name.replace('.', '\\.')} \\{([^}]*)\\}`, 'm'))?.[1] ?? ''
  assert.match(rule('.today'), /align-items: flex-start/, 'the row keeps its top alignment (the legend sits at the top beside the timeline)')
  assert.match(rule('.timeline'), /flex: 1/)
  assert.match(rule('.timeline'), /align-self: stretch/, 'the timeline takes the full width of the column')
  const columns = css.match(/^\s*\.today \{ flex-direction: column; \}\n\s*\.timeline \{ padding-right: 18px; \}/gm) ?? []
  assert.equal(columns.length, 2, 'under 1250 px, and in a narrow column, .today is a column and the timeline keeps half a label of room on the right')
})

/** This public/ with the fixture's state, on a port of its own; nothing else is answered. */
export async function servePage({ publicDir = PUBLIC, stateFile = STATE } = {}) {
  const state = JSON.parse(await readFile(stateFile, 'utf8'))
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://127.0.0.1')
    if (pathname === '/api/state') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(state)) }
    if (pathname.startsWith('/api/')) { res.writeHead(404, { 'content-type': 'application/json' }); return res.end('{}') }
    const file = normalize(join(publicDir, pathname === '/' ? 'index.html' : pathname))
    if (!file.startsWith(publicDir)) { res.writeHead(403); return res.end() }
    try {
      let body = await readFile(file)
      // The page's own version is the state's (B454: a page that reads another version of itself idle loads itself anew, and the measure is lost).
      if (pathname === '/') body = Buffer.from(body.toString('utf8').replaceAll('{{token}}', 'picture').replaceAll('{{page}}', String(state.version?.page ?? 'picture')))
      res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' })
      res.end(body)
    } catch { res.writeHead(404); res.end() }
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  return { address: `http://127.0.0.1:${server.address().port}/`, close: () => new Promise(done => server.close(done)) }
}

/** The page's own measure of the Timeline once drawn: the widths of .today, .timeline, the widest .track and .legend, and the row's direction. */
export const MEASURE = `(async () => {
  const until = async (check, ms) => { for (const end = Date.now() + ms; Date.now() < end;) { if (check()) return true; await new Promise(done => setTimeout(done, 250)) } return check() }
  // No fixed waits (a busy PC): first the Overview says which mode it is in; the Timeline is drawn in Details (Simple hides it), and on a
  // phone width behind "Show the timeline"; then the tracks.
  await until(() => typeof document.getElementById('view-overview')?.dataset.mode === 'string', 30_000)
  if (document.getElementById('view-overview')?.dataset.mode === 'simple') document.querySelector('#overview-mode [data-overview-mode="details"]')?.click()
  const more = document.getElementById('phone-more')
  if (more !== null && more.offsetParent !== null && more.getAttribute('aria-expanded') !== 'true') more.click()
  await until(() => document.querySelector('#timeline .track') !== null, 30_000)
  const width = el => el === null ? null : Math.round(el.getBoundingClientRect().width)
  const today = document.querySelector('.today')
  const tracks = [...document.querySelectorAll('#timeline .track')].map(width)
  const section = document.querySelector('#today')
  return { width: window.innerWidth, height: Math.min(Math.ceil(section === null ? 600 : section.getBoundingClientRect().bottom + 24), 1800),
    direction: today === null ? null : getComputedStyle(today).flexDirection, today: width(today), timeline: width(document.querySelector('#timeline')),
    track: tracks.length === 0 ? null : Math.max(...tracks), tracks: tracks.length, legend: width(document.querySelector('#legend')) }
})()`

test('F118 in a real window: at 1024 px the Timeline is a column as wide as its box with tracks drawn; at 1400 px the row is unchanged', { skip: findBrowser() === null ? 'no Edge or Chrome on this PC' : false, timeout: 180_000 }, async t => {
  const page = await servePage()
  const dir = await tempDir(t, 'timeline-narrow-')
  try {
    const at = async width => (await shootPage({ url: page.address, layoutScript: MEASURE, viewport: { width, height: 900 }, out: join(dir, `${width}.png`) })).layout
    const narrow = await at(1024)
    assert.equal(narrow.direction, 'column', JSON.stringify(narrow))
    assert.ok(narrow.tracks >= 6, `the fixture's lanes are drawn: ${JSON.stringify(narrow)}`)
    assert.ok(Math.abs(narrow.timeline - narrow.today) <= 1, `the timeline is as wide as its box: ${JSON.stringify(narrow)}`)
    assert.ok(narrow.track >= narrow.today - 200 && narrow.track <= narrow.today - 160 - 18, `the tracks fill the box next to the 150 px names, with 18 px for the last hour's label: ${JSON.stringify(narrow)}`)
    const wide = await at(1400)
    assert.equal(wide.direction, 'row', JSON.stringify(wide))
    assert.ok(wide.legend > 0 && Math.abs(wide.timeline + 22 + wide.legend - wide.today) <= 1, `the row: timeline, the 22 px gap, the legend: ${JSON.stringify(wide)}`)
    // The legend is not part of the fix: in the row it is its contents' width (flex: none), in the column its own rule lays it out in two rows.
    assert.ok(wide.legend < wide.timeline, `the legend stays the narrow box beside the timeline: ${JSON.stringify(wide)}`)
  } finally {
    await page.close()
  }
})
