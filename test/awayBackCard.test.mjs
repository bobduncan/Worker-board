// Away part 6, go-live 2: the card "While you were away" on the Overview (the person's choice A), cut out of public/board.js between its
// marks (awayback:start/end) and run with a small stand-in page: its text from a full summary, every "not known" line with its reason,
// no card for none or a Seen one, the Seen click's visible wait, its 200 (the card goes), and a refusal (409, the board's words in the card,
// the button usable again). A clock of its own; made-up samples only.

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

import { NEWER_BEING_MADE } from '../src/awayBack.mjs'
import { goLivesOf, workersOf } from '../src/awaySummary.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const script = await readFile(join(ROOT, 'public', 'board.js'), 'utf8')
const html = await readFile(join(ROOT, 'public', 'index.html'), 'utf8')
const style = await readFile(join(ROOT, 'public', 'board.css'), 'utf8')
/** The board's own once() (C6: the card draws through it), cut out of board.js. */
const onceOf = () => { const from = script.indexOf('function once(key, data, draw) {'); return script.slice(from, script.indexOf('\n}\n', from) + 3) }
const cut = name => script.slice(script.indexOf(`// ${name}:start`), script.indexOf(`// ${name}:end`))

const MIN = 60_000
const at = (h, m = 0, day = 6) => new Date(2026, 11, day, h, m).getTime()
const NOW = at(17)
const FROM = at(8, 14)
const TO = at(16, 58)

/** A small stand-in for the page's nodes: enough for el, fill and the card's drawing. */
function node(tag) {
  const one = {
    tag, className: '', children: [], hidden: false, href: null, type: null, disabled: false, title: '', listeners: {},
    set textContent(text) { one.children = [String(text)] },
    get textContent() { return one.children.map(child => (typeof child === 'string' ? child : child.textContent)).join('') },
    append(...more) { one.children.push(...more) },
    replaceChildren(...more) { one.children = [...more] },
    addEventListener(kind, fn) { one.listeners[kind] = fn },
  }
  return one
}
const all = (root, test) => (typeof root === 'string' ? [] : [...(test(root) ? [root] : []), ...root.children.flatMap(child => all(child, test))])

/**
 * B1727 (its gate of 2026-12-07): the page's clock is pinned to NOW. A redraw without a time of its own (drawAwayBack() after a refused
 * Seen) read the real clock, so from 7 Dec on the card wrote the day beside each time and C5 failed on every day after the samples' day.
 */
const pinnedDate = now => class extends Date {
  constructor(...args) { if (args.length === 0) super(now); else super(...args) }
  static now() { return now }
}

function page({ fetch = async () => ({ ok: true, json: async () => null }), setTimeout = () => {}, now = NOW } = {}) {
  const card = node('section')
  card.hidden = true
  const context = {
    TOKEN: 't', fetch, setTimeout, JSON, Date: pinnedDate(now), Math, Number, String, Array,
    document: { getElementById: id => (id === 'away-back' ? card : null), createElement: node },
  }
  vm.runInNewContext(`
function el(tag, className = '', text = null) { const n = document.createElement(tag); if (className !== '') n.className = className; if (text !== null) n.textContent = text; return n }
function fill(parent, children) { parent.replaceChildren(...children.filter(child => child !== null)); return parent }
const drawn = {}
${onceOf()}
${cut('awayback')}
Object.assign(this, { awayBackView, awayBackButton, awayBackShown, sendAwayBackSeen, readAwayBack, drawAwayBack })`, context)
  return { ...context, card, ctx: context }
}

const FULL = {
  from: FROM, to: TO, how: 'off', by: 'the person', who: 'the person', until: null, builtAt: TO + 2000, seen: null,
  needsYou: { known: true, asks: [{ id: 'Q12', title: 'Which bridge look?', of: 'B40' }, { id: 'Q15', title: 'Music for the menu', of: null }] },
  done: { known: true, tasks: 6, steps: [1, 2, 3, 4, 5, 6].map(n => ({ id: `B${n}`, title: `Step ${n}`, goal: null, at: TO - n * MIN })), checks: 2 },
  goLives: { known: true, landed: 21, refused: 2, refusedBranches: ['away-card', 'bridge-look'], other: 0 },
  workers: { known: true, freeMinutes: 8, waitingMinutes: 386, recordedMinutes: 469, windowMinutes: 524, basis: 'only the minutes the board ran' },
  pc: { lines: [{ kind: 'sleep', from: at(12, 40), to: at(13, 55) }, { kind: 'restart', at: at(14, 2), unexpected: true, stoppedAt: null }], noSleepSeen: false, notKnown: null, readAt: TO },
}
const plain = view => JSON.parse(JSON.stringify(view))
const section = (view, key) => view.sections.find(one => one.key === key)

test('the card from a full summary: title, from-to, how it ended, Needs you first with links, steps, go-lives, workers and the PC', () => {
  const { awayBackView } = page()
  const view = plain(awayBackView(FULL, NOW))
  assert.deepEqual([view.title, view.range, view.ended, view.to], ['While you were away', '08:14 to 16:58', 'Away was switched off by the person.', TO])
  assert.deepEqual(view.sections.map(one => one.key), ['needs', 'done', 'golives', 'workers', 'pc'], 'Needs you first')
  assert.deepEqual(section(view, 'needs'), { key: 'needs', head: 'Needs you: 2', lines: [
    { text: 'Q12 Which bridge look?', href: '#details=Q12', of: { text: 'for B40', href: '#details=B40' } },
    { text: 'Q15 Music for the menu', href: '#details=Q15', of: null }] })
  const done = section(view, 'done')
  assert.equal(done.head, 'Tasks done: 6')
  assert.deepEqual(done.lines.map(line => [line.text, line.href ?? null]), [['B1 Step 1', '#details=B1'], ['B2 Step 2', '#details=B2'], ['B3 Step 3', '#details=B3'], ['B4 Step 4', '#details=B4'], ['and 2 more', null], ['2 result checks done as well', null]])
  assert.deepEqual(section(view, 'golives').lines.map(line => line.text), ['21 landed, 2 refused.', 'Refused: away-card, bridge-look'])
  assert.deepEqual(section(view, 'workers').lines.map(line => line.text), ['Free for 8 min together; waiting for you 6 h 26 min.', 'Only the minutes the board recorded count: 7 h 49 min of 8 h 44 min.'])
  assert.deepEqual(section(view, 'pc').lines.map(line => line.text), ['Slept from 12:40 to 13:55.', 'The PC restarted at 14:02, after it stopped unexpectedly.'])
  // Another day than today: the day is named.
  assert.equal(awayBackView({ ...FULL, from: at(22, 10, 5), to: at(6, 5) }, NOW).range, '5 Dec 22:10 to 06:05')
  // How it ended, each way.
  assert.equal(awayBackView({ ...FULL, how: 'until', by: null, until: TO }, NOW).ended, 'Away ended by itself at its end time (16:58).')
  assert.equal(awayBackView({ ...FULL, how: 'low', by: 'Main' }, NOW).ended, 'Away ended with a switch to Low by Main.')
  assert.equal(awayBackView({ ...FULL, how: 'dropped', by: null }, NOW).ended, 'Away was dropped when the board started: it could not stand.')
  assert.equal(awayBackView({ ...FULL, by: 'Shut down' }, NOW).ended, 'Away ended with Shut down.')
  assert.equal(section(plain(awayBackView({ ...FULL, needsYou: { known: true, asks: [] } }, NOW)), 'needs').head, 'Needs you: nothing')
  assert.equal(section(plain(awayBackView({ ...FULL, pc: { lines: [], noSleepSeen: true, notKnown: null } }, NOW)), 'pc').lines[0].text, 'No sleep seen.')
})

test('every line that is not known says so with its reason, never a zero', () => {
  const { awayBackView } = page()
  const why = text => ({ known: false, why: text })
  const view = plain(awayBackView({
    ...FULL, from: null, needsYou: why('the work store could not be read'), done: why('when Away went on is not known'),
    goLives: why('the go-live record could not be read'), workers: why("the board's record of the workers begins after Away went on"),
    pc: { lines: [], noSleepSeen: false, notKnown: "Windows' log did not answer", readAt: TO },
  }, NOW))
  assert.equal(view.range, 'a start not known to 16:58')
  assert.deepEqual(view.sections.map(one => [one.head, one.lines.map(line => [line.text, line.muted === true])]), [
    ['Needs you', [['Not known: the work store could not be read.', true]]],
    ['Tasks done', [['Not known: when Away went on is not known.', true]]],
    ['Go-lives', [['Not known: the go-live record could not be read.', true]]],
    ['Workers', [["Not known: the board's record of the workers begins after Away went on.", true]]],
    ['The PC', [["Not known: Windows' log did not answer.", true]]],
  ])
  assert.ok(!JSON.stringify(view).includes(': 0'), 'no zero where the record could not be read')
  // The PC: still being read, and a sleep with the rest not known.
  assert.deepEqual(section(plain(awayBackView({ ...FULL, pc: null }, NOW)), 'pc').lines, [{ text: "Not known yet: Windows' log is still being read.", muted: true }])
  assert.deepEqual(section(plain(awayBackView({ ...FULL, pc: { lines: [{ kind: 'sleep', from: at(12), to: at(13) }], noSleepSeen: false, notKnown: 'a sleep without its wake' } }, NOW)), 'pc').lines.map(line => line.text),
    ['Slept from 12:00 to 13:00.', 'The rest is not known: a sleep without its wake.'])
})

test('no card for none kept, a broken one, or one already Seen; the drawn card hides', () => {
  const { awayBackView, awayBackShown, drawAwayBack, card } = page()
  assert.equal(awayBackView(null, NOW), null)
  assert.equal(awayBackView({ from: FROM }, NOW), null)
  assert.equal(awayBackView({ ...FULL, seen: TO + MIN }, NOW), null)
  awayBackShown.summary = FULL
  drawAwayBack(NOW)
  assert.equal(card.hidden, false)
  assert.match(card.textContent, /While you were away08:14 to 16:58/)
  awayBackShown.summary = { ...FULL, seen: TO + MIN }
  drawAwayBack(NOW)
  assert.deepEqual([card.hidden, card.children.length], [true, 0])
})

test('the card reads GET /api/away-back with the page token and draws it; null draws none', async () => {
  const asked = []
  let answer = FULL
  const { readAwayBack, card } = page({ fetch: async (url, options) => { asked.push([url, options?.headers?.['X-Board-Token']]); return { ok: true, json: async () => answer } } })
  await readAwayBack()
  assert.deepEqual(asked, [['/api/away-back', 't']])
  assert.equal(card.hidden, false)
  answer = null
  await readAwayBack()
  assert.equal(card.hidden, true)
})

test('Seen: a visible wait while it is out (Saving…, disabled), POST { to } with the token, and on 200 the card hides', async () => {
  let release
  const posts = []
  const { awayBackShown, sendAwayBackSeen, drawAwayBack, awayBackButton, card } = page({
    fetch: (url, options) => { posts.push([url, options.method, options.headers['X-Board-Token'], options.body]); return new Promise(done => { release = done }) },
  })
  assert.deepEqual({ ...awayBackButton({ busy: true, problem: 'old words' }) }, { label: 'Saving…', disabled: true, note: null })
  awayBackShown.summary = FULL
  drawAwayBack(NOW)
  const button = () => all(card, one => one.tag === 'button')[0]
  assert.deepEqual([button().textContent, button().disabled], ['Seen', false])
  const out = sendAwayBackSeen(TO)
  assert.deepEqual([button().textContent, button().disabled], ['Saving…', true], 'the wait shows at once')
  await sendAwayBackSeen(TO)
  assert.equal(posts.length, 1, 'a second click while one is out sends nothing')
  assert.deepEqual(posts[0], ['/api/away-back/seen', 'POST', 't', JSON.stringify({ to: TO })])
  release({ ok: true, status: 200, text: async () => '' })
  await out
  assert.equal(card.hidden, true, 'on 200 the card hides')
})

test('a refused Seen (409 "a newer summary is being made") shows the board\'s words in the card, and the button is usable again', async () => {
  const { awayBackShown, sendAwayBackSeen, drawAwayBack, card } = page({ fetch: async () => ({ ok: false, status: 409, text: async () => `${NEWER_BEING_MADE}\n` }) })
  awayBackShown.summary = FULL
  drawAwayBack(NOW)
  await sendAwayBackSeen(TO)
  assert.equal(card.hidden, false, 'the card stays')
  const button = all(card, one => one.tag === 'button')[0]
  assert.deepEqual([button.textContent, button.disabled], ['Seen', false])
  assert.deepEqual(all(card, one => one.className === 'away-back-problem').map(one => one.textContent), [NEWER_BEING_MADE], 'never a silent no-op')
  // A board that does not answer: words too.
  const silent = page({ fetch: async () => { throw new TypeError('Failed to fetch') } })
  silent.awayBackShown.summary = FULL
  await silent.sendAwayBackSeen(TO)
  assert.deepEqual(all(silent.card, one => one.className === 'away-back-problem').map(one => one.textContent), ['The board\'s server does not answer; try again.'])
})

test('the card\'s place and look: one hidden section under the simple bar; no amber, orange or red in its rules; text only', () => {
  assert.match(html, /<section class="simple-bar" id="simple-bar" aria-label="At a glance"><\/section>\s*<section class="away-back" id="away-back" aria-label="While you were away" hidden><\/section>/)
  const rules = style.slice(style.indexOf('/* Away part 6')).replace(/\/\*[^]*?\*\//g, '')
  assert.ok(rules.includes('.away-back {'))
  assert.doesNotMatch(rules, /--waiting|--warn|#f6b93b|#ff7a59|#e5484d|amber|orange/i)
  assert.doesNotMatch(cut('awayback'), /innerHTML|insertAdjacentHTML|outerHTML/)
  assert.match(script, /draw\(state\)\n\s*\/\/ Away part 6[^\n]*\n\s*readAwayBack\(\)/, 'read at each refresh')
})

test('a not-known reason names no file: the go-live record and the board\'s record of the workers, in plain words', () => {
  const torn = ['{"at":"2026-12', JSON.stringify({ at: new Date(TO - MIN).toISOString(), branch: 'b', result: 'landed' })].join('\n')
  const history = [JSON.stringify({ at: FROM + MIN, chat: 'Worker 1', state: 'free' })].join('\n')
  const reasons = [
    goLivesOf(null, FROM, TO), goLivesOf(torn, FROM, TO),
    workersOf(null, FROM, TO, { names: ['Worker 1'] }), workersOf('', FROM, TO, { names: ['Worker 1'] }),
    workersOf(`{"at":${FROM}\n${history}`, FROM, TO, { names: ['Worker 1'] }), workersOf(history, FROM, TO, { names: ['Worker 1'] }),
  ].map(one => one.why)
  assert.deepEqual(reasons, [
    'the go-live record could not be read', 'the go-live record has a line from that time that cannot be read',
    "the board's record of the workers could not be read", "the board's record of the workers is empty",
    "the board's record of the workers has a line from that time that cannot be read", "the board's record of the workers begins after Away went on",
  ])
  assert.ok(reasons.every(why => !/data\/|\.jsonl?\b|\.mjs\b/.test(why)))
})

// ---- The short check of go-live 2 (C5, C6)

/** A board that answers the card's two routes: `seen` the POST's answer, `summaries` the GETs' answers in turn (the last one stays). */
function board({ seen, summaries }) {
  const asked = []
  const timers = []
  const one = page({
    fetch: async (url, options) => {
      asked.push(url)
      if (url === '/api/away-back/seen') return seen
      const summary = summaries.length > 1 ? summaries.shift() : summaries[0]
      return { ok: true, json: async () => summary }
    },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }) },
  })
  return { ...one, asked, timers }
}
const refusal = words => ({ ok: false, status: 409, text: async () => words })

test('C5: after a refused Seen the card reads the summary again at once; a newer one shows and the old words go', async () => {
  const newer = { ...FULL, from: at(16, 59), to: at(16, 59, 6) + 30 * MIN }
  const { awayBackShown, sendAwayBackSeen, drawAwayBack, card, asked, timers } = board({ seen: refusal('A newer summary came: look at it first.'), summaries: [newer] })
  awayBackShown.summary = FULL
  drawAwayBack(NOW)
  await sendAwayBackSeen(TO)
  assert.deepEqual(asked, ['/api/away-back/seen', '/api/away-back'], 'read again right after the refusal')
  assert.equal(awayBackShown.summary.to, newer.to)
  assert.match(card.textContent, /16:59 to 17:29/)
  assert.deepEqual(all(card, one => one.className === 'away-back-problem'), [], 'the old words went with the old summary')
  assert.deepEqual(timers, [], 'no later read for this refusal')
})

test('C5: a "being made" refusal keeps its words while the summary is the same, and reads once more a moment later', async () => {
  const newer = { ...FULL, from: at(16, 59), to: at(17, 29) }
  const { awayBackShown, sendAwayBackSeen, drawAwayBack, card, asked, timers } = board({ seen: refusal(NEWER_BEING_MADE), summaries: [FULL, newer] })
  awayBackShown.summary = FULL
  drawAwayBack(NOW)
  await sendAwayBackSeen(TO)
  assert.deepEqual(all(card, one => one.className === 'away-back-problem').map(one => one.textContent), [NEWER_BEING_MADE], 'the same summary: the words stay')
  assert.deepEqual(timers.map(one => one.ms), [4000])
  await timers[0].fn()
  await new Promise(done => setImmediate(done))
  assert.equal(asked.filter(url => url === '/api/away-back').length, 2)
  assert.equal(awayBackShown.summary.to, at(17, 29), 'the newer summary shows a moment later')
  assert.deepEqual(all(card, one => one.className === 'away-back-problem'), [])
})

test('C6: a refresh with the same summary leaves the card as it is: the same Seen button node', async () => {
  const { readAwayBack, card } = board({ seen: null, summaries: [FULL] })
  await readAwayBack()
  const first = all(card, one => one.tag === 'button')[0]
  assert.ok(first, 'the card drew its Seen button')
  await readAwayBack()
  await readAwayBack()
  assert.equal(all(card, one => one.tag === 'button')[0], first, 'not rebuilt')
  assert.match(script, /once\('away-back', \{ view, look \}, \(\) => drawAwayBackNow\(card, view, look\)\)/)
})

// ---- The clean-up round (2026-12-06, chat 4): C8, D3

test('C8: a damaged kept summary shows "not known" for parts without numbers, never "undefined" or a made-up 0; a null entry stops nothing', async () => {
  const damaged = { to: TO, done: { known: true }, goLives: { known: true }, workers: { known: true }, needsYou: { known: true, asks: [null, 'x', { id: 'Q7', title: 'Kept' }] }, pc: { lines: [null], noSleepSeen: true } }
  const { awayBackView } = page()
  const view = plain(awayBackView(damaged, NOW))
  const text = JSON.stringify(view)
  assert.doesNotMatch(text, /undefined|NaN|\b0\smin\b/)
  assert.deepEqual(['done', 'golives', 'workers'].map(key => section(view, key).lines.map(one => [one.text, one.muted])),
    [[['Not known: the saved summary has no numbers for this.', true]], [['Not known: the saved summary has no numbers for this.', true]], [['Not known: the saved summary has no numbers for this.', true]]])
  assert.deepEqual(section(view, 'needs'), { key: 'needs', head: 'Needs you: 1', lines: [{ text: 'Q7 Kept', href: '#details=Q7', of: null }] })
  assert.deepEqual(section(view, 'pc').lines.map(one => one.text), ['No sleep seen.'])
  // Through a refresh: the card draws, and nothing rejects.
  const { readAwayBack, card } = board({ seen: null, summaries: [damaged] })
  await readAwayBack()
  assert.equal(card.hidden, false)
  assert.match(card.textContent, /Needs you: 1Q7 Kept/)
  // A part that cannot be drawn at all ends the refresh quietly (inside readAwayBack's try), never as an unhandled rejection.
  const broken = board({ seen: null, summaries: [{ ...FULL, get from() { throw new Error('broken getter') } }] })
  await broken.readAwayBack()
})

test('D3: a "being made" refusal whose newer build failed: the read a moment later finds the same summary and the words go', async () => {
  const { awayBackShown, sendAwayBackSeen, drawAwayBack, card, timers } = board({ seen: refusal(NEWER_BEING_MADE), summaries: [FULL] })
  awayBackShown.summary = FULL
  drawAwayBack(NOW)
  await sendAwayBackSeen(TO)
  assert.deepEqual(all(card, one => one.className === 'away-back-problem').map(one => one.textContent), [NEWER_BEING_MADE], 'at once: the words stay')
  assert.deepEqual(timers.map(one => one.ms), [4000])
  await timers[0].fn()
  await new Promise(done => setImmediate(done))
  assert.equal(awayBackShown.summary.to, TO, 'the same summary')
  assert.deepEqual(all(card, one => one.className === 'away-back-problem'), [], 'no promise of a summary that will not come')
  const button = all(card, one => one.tag === 'button')[0]
  assert.deepEqual([button.textContent, button.disabled], ['Seen', false])
})

test('clean-up 3: the late read keeps "being made" while the board says a newer build still runs (a build longer than 4 s)', async () => {
  const running = { ...FULL, building: true }
  const { awayBackShown, sendAwayBackSeen, drawAwayBack, card, timers } = board({ seen: refusal(NEWER_BEING_MADE), summaries: [running] })
  awayBackShown.summary = FULL
  drawAwayBack(NOW)
  await sendAwayBackSeen(TO)
  assert.deepEqual(timers.map(one => one.ms), [4000])
  await timers[0].fn()
  await new Promise(done => setImmediate(done))
  assert.equal(awayBackShown.summary.to, TO)
  assert.deepEqual(all(card, one => one.className === 'away-back-problem').map(one => one.textContent), [NEWER_BEING_MADE], 'the words stay while it is made')
})
