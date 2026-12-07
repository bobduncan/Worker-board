// Away part 6 ("I'm back"): the summary of an Away (src/awaySummary.mjs, pure) and its keeper (src/awayBack.mjs). Its own clock and fake
// records: what needs the person, the steps done with result checks apart, the go-lives, the workers' free and waiting minutes in the
// minutes the board ran, "not known" for a missing or broken record (never a throw, never a wrong zero), and the keeper: saved before
// the sleep read, once per end, replaced by a later Away, Seen kept, a sleep read that fails or hangs changes nothing else.

import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { awayBackKeeper } from '../src/awayBack.mjs'
import { WORKERS_BASIS, awaySummary, doneOf, goLivesOf, keptSummaryOf, needsYouOf, workersOf } from '../src/awaySummary.mjs'
import { parseItem } from '../src/work/item.mjs'

const MIN = 60_000
// Local times, as the store's History writes them.
const at = (h, m = 0) => new Date(2026, 11, 3, h, m).getTime()
const stamp = ms => { const d = new Date(ms); const two = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}` }
const FROM = at(9)
const TO = at(17)

const step = (id, title, doneAt, { checks = null, state = 'done' } = {}) => parseItem([
  `Id: ${id}`, 'Kind: step', `Title: ${title}`, `State: ${state}`, 'Owner: Game - Worker 1', 'Goal: G7', ...(checks ? [`Checks: ${checks}`] : []), `Since: ${stamp(doneAt)}`, '',
  '## History', `- ${stamp(doneAt - 30 * MIN)} Game - Worker 1: taken → in progress`, ...(doneAt === null ? [] : [`- ${stamp(doneAt)} server: review → done`]), '',
].join('\n'))
const ask = (id, title, state = 'open') => parseItem([`Id: ${id}`, 'Kind: ask', `Title: ${title}`, `State: ${state}`, 'Since: 2026-12-03 08:00', ''].join('\n'))
const storeOf = (...items) => new Map(items.map(item => [item.head.get('Id'), item]))

test('needs you first: the open store asks the board lists for the person, by id; an answered one, a chat\'s card and a missing store are left out or not known', () => {
  const items = storeOf(ask('Q12', 'Which bridge?'), ask('Q3', 'Look at the lava'), ask('Q20', 'Old one', 'answered'))
  const forYou = [
    { id: 'work:Q12', workId: 'Q12', title: 'Which bridge?', of: 'B5' },
    { id: 'lane:Worker 2', kind: 'input', title: 'a chat waits' },
    { id: 'work:Q20', workId: 'Q20', title: 'Old one' },
    { id: 'work:Q3', workId: 'Q3', title: 'Look at the lava', of: null },
  ]
  assert.deepEqual(needsYouOf(forYou, items), { known: true, asks: [{ id: 'Q3', title: 'Look at the lava', of: null }, { id: 'Q12', title: 'Which bridge?', of: 'B5' }] })
  assert.deepEqual(needsYouOf([], items), { known: true, asks: [] })
  assert.equal(needsYouOf(null, items).known, false)
  assert.equal(needsYouOf(forYou, null).known, false)
})

test('steps done in the window, a result check counted apart; a step done before or after it, or not done, is not', () => {
  const items = storeOf(
    step('B1', 'Lava glow', at(10)),
    step('B2', 'Quality Assurance: B1 Lava glow', at(11), { checks: 'B1' }),
    step('B3', 'Before', at(8, 59)),
    step('B4', 'After', at(17, 1)),
    step('B5', 'Same minute as the start', at(9)),
    step('B6', 'Open', at(12), { state: 'in progress' }),
  )
  const done = doneOf(items, FROM + 20_000, TO)
  assert.equal(done.known, true)
  assert.deepEqual(done.steps.map(one => one.id), ['B1', 'B5'])
  assert.deepEqual([done.tasks, done.checks], [2, 1])
  assert.deepEqual(done.steps[0], { id: 'B1', title: 'Lava glow', goal: 'G7', at: at(10) })
  assert.deepEqual(doneOf(storeOf(), FROM, TO), { known: true, tasks: 0, steps: [], checks: 0 })
  assert.equal(doneOf(null, FROM, TO).known, false)
})

test('go-lives: landed and refused in the window, the refused branches once; missing or broken is not known; an empty file is a true zero', () => {
  const line = (ms, branch, result) => JSON.stringify({ at: new Date(ms).toISOString(), branch, result })
  const text = [
    // A broken line between two lines before the window cannot lie in it (one inside makes it not known: awayBackReview, review 9).
    line(at(7), 'earlier', 'landed'), 'not json', line(at(8), 'early', 'landed'), line(at(10), 'b1', 'landed'), line(at(11), 'b2', 'refused'), line(at(12), 'b2', 'refused'),
    line(at(13), 'b3', 'refused'), line(at(14), 'b4', 'held'), line(at(18), 'late', 'refused'),
  ].join('\n')
  assert.deepEqual(goLivesOf(text, FROM, TO), { known: true, landed: 1, refused: 3, refusedBranches: ['b2', 'b3'], other: 1 })
  assert.deepEqual(goLivesOf('', FROM, TO), { known: true, landed: 0, refused: 0, refusedBranches: [], other: 0 })
  assert.equal(goLivesOf(null, FROM, TO).known, false)
  assert.equal(goLivesOf('{ broken\nnope', FROM, TO).known, false)
})

test('workers: free and waiting minutes, all workers together, only in the minutes the board ran; other chats and states left out', () => {
  const lines = [
    { at: at(8), chat: 'Worker 1', state: 'free' },
    { at: at(8), chat: 'Main', state: 'free' },
    { at: at(8, 30), chat: 'Worker 2', state: 'working' },
    { at: at(10), chat: 'Worker 1', state: 'working' },
    { at: at(11), chat: 'Worker 2', state: 'waiting' },
    // The board was off 12:00-13:00: a gap forgets every state until the chat's next line.
    { at: at(12), gap: true },
    { at: at(13), chat: 'Worker 2', state: 'waiting' },
    { at: at(14), chat: 'Worker 2', state: 'free' },
    { at: at(15), kind: 'came down', id: 'Q1' },
    { at: at(16), chat: 'Worker 3', state: 'free' },
    { at: at(18), chat: 'Worker 1', state: 'free' },
  ].map(one => JSON.stringify(one))
  const found = workersOf(`${lines.join('\n')}\n`, FROM, TO)
  // Free: Worker 1 09-10 (60), Worker 2 14-17 (180), Worker 3 16-17 (60); Worker 1 after the gap has no state. Waiting: Worker 2 11-12, 13-14.
  assert.deepEqual(found, { known: true, freeMinutes: 300, waitingMinutes: 120, recordedMinutes: 420, windowMinutes: 480, basis: WORKERS_BASIS })
})

test('workers not known: no file, no line, a broken file, or a record that begins after Away went on', () => {
  assert.equal(workersOf(null, FROM, TO).known, false)
  assert.equal(workersOf('', FROM, TO).known, false)
  assert.equal(workersOf('{ broken\n[1,2', FROM, TO).known, false)
  assert.equal(workersOf(JSON.stringify({ at: at(10), chat: 'Worker 1', state: 'free' }), FROM, TO).known, false)
})

test('the summary: from and to of the Away, how and by, seen null, pc null; every line from its record; nothing there gives not known, never a throw', () => {
  const ended = { since: FROM, who: 'the board page', until: TO + MIN, at: TO, how: 'off', by: 'chat Main' }
  const records = {
    items: storeOf(step('B1', 'Lava glow', at(10)), ask('Q1', 'Pick one')), forYou: [{ workId: 'Q1', title: 'Pick one' }],
    landings: JSON.stringify({ at: new Date(at(10)).toISOString(), branch: 'b1', result: 'landed' }),
    history: JSON.stringify({ at: at(8), chat: 'Worker 1', state: 'free' }), workers: ['Worker 1'],
  }
  const made = awaySummary(ended, records, TO + 5)
  assert.deepEqual([made.from, made.to, made.how, made.by, made.who, made.until, made.builtAt, made.seen, made.pc], [FROM, TO, 'off', 'chat Main', 'the board page', TO + MIN, TO + 5, null, null])
  assert.deepEqual(made.needsYou.asks.map(one => one.id), ['Q1'])
  assert.deepEqual([made.done.tasks, made.goLives.landed, made.workers.freeMinutes], [1, 1, 480])
  const bare = awaySummary(ended, {}, TO)
  for (const line of ['needsYou', 'done', 'goLives', 'workers']) assert.equal(bare[line].known, false, line)
  const noStart = awaySummary({ ...ended, since: null }, records, TO)
  assert.deepEqual([noStart.from, noStart.done.known, noStart.goLives.known, noStart.workers.known, noStart.needsYou.known], [null, false, false, false, true])
  assert.equal(awaySummary(ended, null, TO).done.known, false)
})

test('two Aways in one day: each summary counts only its own window', () => {
  const items = storeOf(step('B1', 'Morning', at(10)), step('B2', 'Afternoon', at(15)))
  const landings = [at(10), at(15)].map(ms => JSON.stringify({ at: new Date(ms).toISOString(), branch: `b${ms}`, result: 'landed' })).join('\n')
  const morning = awaySummary({ since: at(9), at: at(12), how: 'off', by: 'p', who: 'p', until: null }, { items, landings }, at(12))
  const afternoon = awaySummary({ since: at(14), at: at(16), how: 'until', by: null, who: 'p', until: at(16) }, { items, landings }, at(16))
  assert.deepEqual([morning.done.steps.map(one => one.id), morning.goLives.landed], [['B1'], 1])
  assert.deepEqual([afternoon.done.steps.map(one => one.id), afternoon.goLives.landed], [['B2'], 1])
})

test('a kept summary reads back; broken, empty or one without a time reads null', () => {
  assert.deepEqual(keptSummaryOf('{"to":5,"seen":null}'), { to: 5, seen: null })
  for (const text of ['', '{ broken', 'null', '{"to":"x"}', '[]']) assert.equal(keptSummaryOf(text), null, text)
})

// ---- the keeper (src/awayBack.mjs)

const ENDED = { since: FROM, who: 'p', until: null, at: TO, how: 'off', by: 'q' }
const RECORDS = async () => ({ items: storeOf(step('B1', 'Lava glow', at(10))), forYou: [], landings: '', history: JSON.stringify({ at: at(8), chat: 'Worker 1', state: 'free' }) })

async function within(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'away-back-'))
  try {
    await fn(join(dir, 'away-back.json'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('the keeper saves the summary first, then reads the log, and saves the PC line into the same file', () => within(async file => {
  const clock = { now: TO + 1000 }
  const order = []
  let release
  const keeper = awayBackKeeper({
    file, now: () => clock.now, records: RECORDS,
    readPc: async from => { order.push(['read', from, JSON.parse(await readFile(file, 'utf8')).pc]); await new Promise(done => { release = done }); return { ok: true, oldest: 0, events: [] } },
  })
  const heard = keeper.hear(ENDED)
  for (let turn = 0; turn < 500 && release === undefined; turn += 1) await new Promise(done => setTimeout(done, 10))
  assert.deepEqual(order, [['read', FROM, null]], 'the summary was on disk, with pc null, before the read began')
  assert.equal((await keeper.view()).pc, null, 'the page reads it meanwhile, and Seen does not wait for the read')
  clock.now = TO + 2000
  release()
  assert.equal(await heard, true)
  const kept = JSON.parse(await readFile(file, 'utf8'))
  assert.deepEqual([kept.from, kept.to, kept.how, kept.by, kept.builtAt, kept.seen, kept.done.tasks], [FROM, TO, 'off', 'q', TO + 1000, null, 1])
  assert.deepEqual(kept.pc, { lines: [], noSleepSeen: true, notKnown: null, readAt: TO + 2000 })
}))

test('the keeper builds once per end: the same end heard again (each level change, a restart) makes nothing new', () => within(async file => {
  let builds = 0
  const keeper = awayBackKeeper({ file, now: () => TO, records: async () => { builds += 1; return RECORDS() }, readPc: async () => ({ ok: true, oldest: 0, events: [] }) })
  assert.equal(await keeper.hear(ENDED), true)
  assert.equal(await keeper.hear(ENDED), false)
  assert.equal(await keeper.hear(null), false)
  const again = awayBackKeeper({ file, now: () => TO, records: async () => { builds += 1; return RECORDS() }, readPc: async () => ({ ok: true, oldest: 0, events: [] }) })
  assert.equal(await again.hear(ENDED), false, 'a restarted board reads the kept one')
  assert.equal(builds, 1)
}))

test('a later Away makes a new summary that replaces the old one; Seen is kept and starts again at null', () => within(async file => {
  const clock = { now: TO }
  const keeper = awayBackKeeper({ file, now: () => clock.now, records: RECORDS, readPc: async () => ({ ok: true, oldest: 0, events: [] }) })
  await keeper.hear(ENDED)
  clock.now = TO + MIN
  const seen = await keeper.seen({ to: TO })
  assert.deepEqual([seen.ok, seen.result.seen], [true, TO + MIN])
  assert.equal(JSON.parse(await readFile(file, 'utf8')).seen, TO + MIN)
  await keeper.hear({ ...ENDED, since: at(18), at: at(19) })
  const kept = await keeper.view()
  assert.deepEqual([kept.from, kept.to, kept.seen], [at(18), at(19), null])
}))

test('Seen with nothing kept is refused; a broken file is none (GET gives null) and is made anew at the next end', () => within(async file => {
  const keeper = awayBackKeeper({ file, now: () => TO, records: RECORDS, readPc: async () => ({ ok: true, oldest: 0, events: [] }) })
  assert.deepEqual(await keeper.seen({ to: TO }), { ok: false, status: 404, why: 'No summary of an Away is kept.' })
  assert.equal(await keeper.view(), null)
  await writeFile(file, '{ broken')
  const other = awayBackKeeper({ file, now: () => TO, records: RECORDS, readPc: async () => ({ ok: true, oldest: 0, events: [] }) })
  assert.equal(await other.view(), null)
  assert.equal(await other.hear(ENDED), true)
  assert.equal((await other.view()).to, TO)
}))

test('a sleep read that fails, throws or times out gives "not known" and changes nothing else; records that throw give not known lines', () => within(async file => {
  const logged = []
  const keeper = awayBackKeeper({ file, now: () => TO, log: line => logged.push(line), records: async () => { throw new Error('store busy') }, readPc: async () => { throw new Error('no PowerShell') } })
  assert.equal(await keeper.hear(ENDED), true)
  const kept = await keeper.view()
  assert.deepEqual([kept.done.known, kept.goLives.known, kept.workers.known, kept.needsYou.known], [false, false, false, false])
  assert.deepEqual([kept.pc.lines, kept.pc.noSleepSeen, /no PowerShell/.test(kept.pc.notKnown)], [[], false, true])
  assert.ok(logged.some(line => /store busy/.test(line)))
  const timed = awayBackKeeper({ file, now: () => TO, records: RECORDS, readPc: async () => ({ ok: false, why: "Windows' log did not answer (PowerShell did not answer in 20 s)" }) })
  assert.equal(await timed.hear({ ...ENDED, at: TO + MIN }), true)
  const after = await timed.view()
  assert.deepEqual([after.done.tasks, after.pc.notKnown], [1, "Windows' log did not answer (PowerShell did not answer in 20 s)"])
}))

test('a write that fails is logged, keeps nothing new, and the next hearing of the same end tries again', () => within(async file => {
  const logged = []
  let fail = true
  const keeper = awayBackKeeper({
    file, now: () => TO, log: line => logged.push(line), records: RECORDS, readPc: async () => ({ ok: true, oldest: 0, events: [] }),
    write: async (path, text) => { if (fail) throw new Error('disk full'); await writeFile(path, text) },
  })
  assert.equal(await keeper.hear(ENDED), null, 'R2: nothing kept')
  assert.ok(logged.some(line => /disk full/.test(line)))
  assert.equal(await keeper.view(), null)
  fail = false
  assert.equal(await keeper.hear(ENDED), true)
  assert.equal((await keeper.view()).to, TO)
}))
