// B1646 (2026-11-30): in the person's pause the day bar shows what the chat's row and card said at that time. The person, 2026-11-29: "the pause
// itsnt visually up-to-date when i click it it says workers still working but it was over 30 min". The two pauses of that evening (Pause all
// at 18:11 and at 20:20) are played look by look: each look builds the whole state over the history so far, as the server does, and the
// store's `tick` keeps what it shows; the page then draws the bars. The reports say what runs in the background (`agents`), as the mod will.

import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { answer, step, typed } from '../fixtures/lines.mjs'
import { parseConfig } from '../src/config.mjs'
import { changes, gapsOf, lastByChat, notWorkedBetween, parseHistory, startGap, taskFacts, today } from '../src/history.mjs'
import { spawnWhenAlone } from '../src/say.mjs'
import { interventionsOf } from '../src/stability.mjs'
import { fileStore, memoryStore, tick } from '../src/store.mjs'
import { buildView } from '../src/supervisor/view.mjs'
import { parseItem } from '../src/work/item.mjs'
import { storeFromText } from '../src/work/read.mjs'
import { openPage } from './pageHarness.mjs'
import { buildState } from './withStore.mjs'

const MIN = 60_000
const at = (hour, minute) => new Date(2026, 10, 29, hour, minute).getTime()
const PROJECT = 'C:\\game'
const config = { ...parseConfig('{}', {}), project: PROJECT }
const two = n => String(n).padStart(2, '0')
const stampOf = ms => {
  const date = new Date(ms)
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`
}
const workers = count => Array.from({ length: count }, (_, i) => `Worker ${i + 1}`)

/** The whole state at `now`: `reports` by chat (each heard 2 s before), `saved` when each worker's checkpoint was written. */
function stateAt(now, { names, reports, pause, lines, saved = {}, cards = {} }) {
  const all = ['Main', ...names]
  const work = storeFromText('## Board\n', { now: at(12, 0) })
  names.forEach((name, i) => {
    const id = `B${200 + i}`
    work.items.set(id, parseItem(`Id: ${id}\nKind: step\nTitle: Step ${id}\nState: in progress\nOwner: ${name}\nSince: ${stampOf(at(15, 0))}\n${saved[name] === undefined ? '' : `Checkpoint: a1b2c3d · go on · ${stampOf(saved[name])}\n`}`))
  })
  work.pause = pause
  const turn = [typed(at(16, 0), 'Go on.'), step(at(16, 10), 'Build'), answer(at(16, 20), 'Done for now.')].join('\n')
  const raw = {
    listText: '{"prefix":"Game - ","main":"Main"}',
    appChatTexts: all.map((name, i) => JSON.stringify({ title: `Game - ${name}`, sessionId: `local_${name}`, cliSessionId: `cli-${name}`, cwd: PROJECT, isArchived: false, createdAt: i + 1, lastActivityAt: at(16, 20), lastAssistantUuid: 'u-1' })),
    tails: Object.fromEntries(all.map(name => [`cli-${name}`, { text: turn, isCut: false, modifiedAt: at(16, 20) }])),
    planLineTexts: Object.fromEntries(Object.entries(cards).map(([name, card]) => [`cli-${name}`, JSON.stringify({ name, role: 'worker', ...card })])),
    planLineAt: Object.fromEntries(Object.entries(cards).map(([name, card]) => [`cli-${name}`, card.at])), work, adviceText: null, folders: null, askTexts: [], pictureLists: {}, appStartedAt: at(12, 0), restartNote: null,
  }
  const kept = new Map(Object.entries(reports).map(([name, report]) => [name, { session: `cli-${name}`, mod: '0.40.0', at: now - 2_000, ...report }]))
  const seen = { shown: Object.fromEntries(all.map(name => [name, now - 2_000])), other: {} }
  return buildState(raw, { lines, outbox: [], runs: [], now, config, seen, board: { startedAt: at(13, 0), offSince: null }, reports: kept })
}

const idle = { state: 'idle', since: at(16, 20), background: false }
const command = { state: 'idle', since: at(16, 20), background: true, agents: false }
const helper = { ...command, agents: true }
const unknown = { state: 'idle', since: at(16, 20), background: true }
const busy = { state: 'busy', since: at(16, 0), background: false }
const pausing = since => ({ state: 'pausing', since, by: 'person' })
const resumed = (pausedSince, resumedSince) => ({ state: 'running', since: resumedSince + MIN, by: 'server', pausedSince, resumedSince })

/**
 * The evening: `looks` is `[[time, { <chat>: report }, pause]]`, one look at each time given (what a look leaves out stays as it was).
 * `statuses` gets every look's statuses by chat. Answers the store and the state of the last look (its bars hold what was kept by then).
 */
async function play(looks, { names = ['Worker 1'], saved = {}, cards = {}, store = memoryStore(), statuses = [] } = {}) {
  let reports = { Main: idle, ...Object.fromEntries(names.map(name => [name, command])) }
  let pause = { state: 'running' }
  let state = null
  for (const [now, said = {}, held = pause] of looks) {
    reports = { ...reports, ...said }
    pause = held
    const ctx = { names, reports, pause, saved, cards }
    const shown = stateAt(now, { ...ctx, lines: store.lines() })
    statuses.push(Object.fromEntries(shown.chats.map(chat => [chat.name, chat.status])))
    // The board's looks are one a minute: between two looks given here it ran (no gap), unless the store is read from its files.
    if (store.aliveAt() !== null && store.startedGap === undefined) await store.alive(now - MIN)
    await tick(store, shown, now)
    state = stateAt(now + 1_000, { ...ctx, lines: store.lines() })
  }
  return { store, state, statuses }
}

/** The bars of a chat on the page: `[class, start, end]`, the times as the hover says them. */
async function barsOf(state, name) {
  const page = await openPage({ state: JSON.parse(JSON.stringify(state)), now: state.day.to })
  try {
    const row = page.all('#timeline .row').find(one => one.querySelector('.row-name')?.textContent === name)
    return [...row.querySelectorAll('.span')].filter(one => !/is-(ahead|queued)/.test(one.className))
      .map(one => [one.className.replace(/^span is-/, ''), ...one.title.match(/(\d\d:\d\d) to (\d\d:\d\d)/).slice(1, 3)])
  } finally { await page.close() }
}

const SAVED = { 'Worker 1': at(18, 12) }

test('the 18:11 pause: eight workers with only a command in the background are Paused on the row and on the bar, not working', async () => {
  const names = workers(8)
  const { state, statuses, store } = await play([[at(18, 10)], [at(18, 12), {}, pausing(at(18, 11))], [at(18, 45)]], { names })
  for (const name of names) {
    assert.deepEqual(statuses.map(one => one[name]), ['Working', 'Paused', 'Paused'], name)
    // Up to the first look after the press the bar can still show working (the board looks once a minute).
    assert.deepEqual(await barsOf(state, name), [['working', '18:10', '18:12'], ['suspended', '18:12', '18:45']], name)
  }
  // The kept state stays "working": only the mark says the status was Paused.
  assert.deepEqual(store.lines().filter(line => line.chat === 'Worker 1').map(line => [line.state, line.paused]), [['working', undefined], ['working', true]])
})

test('the 20:20 pause after the 18:11 one: seven workers; both pauses stay Paused, the time between them working', async () => {
  const names = workers(7)
  const { state } = await play([
    [at(18, 10)], [at(18, 12), {}, pausing(at(18, 11))], [at(19, 0), {}, resumed(at(18, 11), at(18, 59))],
    [at(20, 21), {}, pausing(at(20, 20))], [at(20, 40)],
  ], { names })
  for (const name of names) {
    assert.deepEqual(await barsOf(state, name), [['working', '18:10', '18:12'], ['suspended', '18:12', '19:00'], ['working', '19:00', '20:21'], ['suspended', '20:21', '20:40']], name)
  }
})

test('a turn that ends after the press: working, then Paused', async () => {
  const { state, statuses } = await play([[at(18, 10), { 'Worker 1': busy }], [at(18, 12), {}, pausing(at(18, 11))], [at(18, 20), { 'Worker 1': command }], [at(18, 45)]])
  assert.deepEqual(statuses.map(one => one['Worker 1']), ['Working', 'Working', 'Paused', 'Paused'])
  assert.deepEqual(await barsOf(state, 'Worker 1'), [['working', '18:10', '18:20'], ['suspended', '18:20', '18:45']])
})

test('a command whose end starts a turn: Paused, working, Paused', async () => {
  const { state } = await play([[at(18, 12), {}, pausing(at(18, 11))], [at(18, 20), { 'Worker 1': busy }], [at(18, 30), { 'Worker 1': command }], [at(18, 45)]])
  assert.deepEqual(await barsOf(state, 'Worker 1'), [['suspended', '18:12', '18:20'], ['working', '18:20', '18:30'], ['suspended', '18:30', '18:45']])
})

test('a helper, or background work of an unknown kind, stays working on the row and on the bar', async () => {
  for (const said of [helper, unknown]) {
    const { state, statuses } = await play([[at(18, 10), { 'Worker 1': said }], [at(18, 12), {}, pausing(at(18, 11))], [at(18, 45)]])
    assert.deepEqual(statuses.map(one => one['Worker 1']), ['Working', 'Working', 'Working'])
    assert.deepEqual(await barsOf(state, 'Worker 1'), [['working', '18:10', '18:45']])
  }
})

test('an unexpected stop (no checkpoint since the pause) stays Stopped; a saved one is Paused and stays so in a later turn of the pause', async () => {
  const looks = more => [[at(18, 10), { 'Worker 1': busy }], [at(18, 12), {}, pausing(at(18, 11))], [at(18, 20), { 'Worker 1': idle }], ...more]
  const cut = await play(looks([[at(18, 45)]]))
  assert.equal(cut.statuses.at(-1)['Worker 1'], 'Stopped')
  assert.deepEqual(await barsOf(cut.state, 'Worker 1'), [['working', '18:10', '18:20'], ['interrupted', '18:20', '18:45']])
  const saved = await play(looks([[at(18, 30), { 'Worker 1': busy }], [at(18, 45)]]), { saved: { 'Worker 1': at(18, 19) } })
  assert.deepEqual(saved.statuses.map(one => one['Worker 1']), ['Working', 'Working', 'Paused', 'Working', 'Working'])
  assert.deepEqual(await barsOf(saved.state, 'Worker 1'), [['working', '18:10', '18:20'], ['suspended', '18:20', '18:30'], ['working', '18:30', '18:45']])
})

test('a free chat under the pause is Paused and stays so in a later turn of the pause', async () => {
  const { state, statuses } = await play([[at(18, 12), {}, pausing(at(18, 11))], [at(18, 30), { Main: busy }], [at(18, 45)]])
  assert.deepEqual(statuses.map(one => one.Main), ['Paused', 'Working', 'Working'])
  assert.deepEqual(await barsOf(state, 'Main'), [['suspended', '18:12', '18:30'], ['working', '18:30', '18:45']])
})

test('a free chat that stays free under the pause has one Paused bar from the press on, as before', async () => {
  const { state } = await play([[at(18, 10)], [at(18, 12), {}, pausing(at(18, 11))], [at(18, 45)]])
  assert.deepEqual(await barsOf(state, 'Main'), [['free', '18:10', '18:11'], ['suspended', '18:11', '18:45']])
})

test('the same bars after a page reload, a restart of the board in the pause, the resume and a second pause', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pause-bar-'))
  try {
    const first = [['suspended', '18:12', '18:14'], ['working', '18:14', '18:16']]
    const store = await fileStore(dir, at(18, 12))
    const one = await play([[at(18, 12), {}, pausing(at(18, 11))], [at(18, 14), { 'Worker 1': busy }], [at(18, 16), { 'Worker 1': command }], [at(18, 18)]], { store })
    // A reload: the page reads the same state anew.
    for (let load = 0; load < 2; load += 1) assert.deepEqual(await barsOf(one.state, 'Worker 1'), [...first, ['suspended', '18:16', '18:18']])
    // A short restart (no gap): the new process goes on from the mark in the file and writes no line of its own.
    const again = await fileStore(dir, at(18, 20))
    const count = again.lines().length
    const short = await play([[at(18, 20), {}, pausing(at(18, 11))]], { store: again })
    assert.equal(again.lines().length, count)
    assert.deepEqual(await barsOf(short.state, 'Worker 1'), [...first, ['suspended', '18:16', '18:20']])
    // A long one leaves a gap, and the chat is kept afresh after it, with the mark.
    const third = await fileStore(dir, at(18, 50))
    assert.equal(third.startedGap?.gap, true)
    const before = [...first, ['suspended', '18:16', '18:20'], ['suspended', '18:50', '18:53']]
    const long = await play([[at(18, 50), {}, pausing(at(18, 11))], [at(18, 53), {}, resumed(at(18, 11), at(18, 52))], [at(18, 56)]], { store: third })
    assert.deepEqual(await barsOf(long.state, 'Worker 1'), [...before, ['working', '18:53', '18:56']])
    // A second pause: the board's record of the first one is gone, its bars are not.
    const second = await play([[at(18, 58), {}, pausing(at(18, 57))], [at(19, 0)]], { store: third })
    assert.deepEqual(await barsOf(second.state, 'Worker 1'), [...before, ['working', '18:53', '18:58'], ['suspended', '18:58', '19:00']])
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('with no pause there is no mark and no extra line; the resume ends a mark with one line', async () => {
  const reports = [{ 'Worker 1': busy }, { 'Worker 1': command }, { 'Worker 1': helper }, { 'Worker 1': command }, { 'Worker 1': idle }]
  const plainRun = await play(reports.map((said, i) => [at(17, i), said]))
  assert.deepEqual(plainRun.store.lines().filter(line => line.chat === 'Worker 1').map(line => line.state), ['working', 'interrupted'])
  assert.ok(plainRun.store.lines().every(line => !('paused' in line) && !('markOnly' in line)))
  assert.ok(plainRun.state.today.every(lane => lane.spans.every(span => !('paused' in span))))
  // A status that reads Paused without the person's pause (a limit, a parked step) is no mark.
  const limited = changes(new Map(), [{ name: 'Units', state: 'suspended', status: 'Paused', task: null }], MIN)
  assert.ok(!('paused' in limited[0]))

  const { store } = await play([[at(18, 10)], [at(18, 12), {}, pausing(at(18, 11))], [at(18, 13)], [at(18, 14)], [at(19, 0), {}, resumed(at(18, 11), at(18, 59))], [at(19, 1)], [at(19, 2)]])
  assert.deepEqual(store.lines().filter(line => line.chat === 'Worker 1').map(line => [line.at, line.paused ?? null, line.markOnly ?? null]), [
    [at(18, 10), null, null], [at(18, 12), true, true], [at(19, 0), null, true],
  ])
})

// ---- The readers of the history answer the same over the lines with marks and over the same lines without them.
const row = (minute, state, more = {}) => ({ at: minute * MIN, chat: 'Units', state, task: 'B1 Archer', step: 1, steps: 4, leftMs: 90 * MIN, estimateAt: MIN, startedAt: 0, source: 'step', by: null, ...more })
const chatNow = (state, status, more = {}) => ({ name: 'Units', state, status, held: { id: 'B1' }, task: { text: 'B1 Archer', step: 1, steps: 4, leftMs: 90 * MIN, estimateAt: MIN, startedAt: 0, by: null, ...more } })

test('a line only for the mark is the line before it at its new time: a renewed time left or start is not kept by it', () => {
  const before = row(5, 'working')
  const renewed = chatNow('working', 'Paused', { leftMs: 30 * MIN, estimateAt: 8 * MIN, startedAt: 7 * MIN })
  const marked = changes(lastByChat([before]), [renewed], 10 * MIN, { isPersonPause: true })
  assert.deepEqual(marked, [{ ...before, at: 10 * MIN, paused: true, markOnly: true }])
  assert.deepEqual(changes(lastByChat([before, ...marked]), [renewed], 11 * MIN, { isPersonPause: true }), [])
  assert.deepEqual(changes(lastByChat([before, ...marked]), [renewed], 12 * MIN), [{ ...before, at: 12 * MIN, markOnly: true }])
  // A real change in the pause is a line as ever, with the mark; it is no copy.
  assert.deepEqual(changes(lastByChat([before, ...marked]), [chatNow('interrupted', 'Paused')], 13 * MIN, { isPersonPause: true }), [{ ...row(13, 'interrupted'), paused: true }])
})

test('the worked time, the time left, the gaps and the last gap are the same with and without the marks', () => {
  const now = 100 * MIN
  const plainLines = [row(5, 'working'), row(30, 'interrupted'), row(40, 'working'), { at: 60 * MIN, gap: true }, row(70, 'working'), row(90, 'free', { task: null })]
  const marks = [[10, 5, true], [20, 5, false], [35, 30, true], [45, 40, true], [75, 70, true], [80, 70, false]]
  const withMarks = [...plainLines, ...marks.map(([minute, of, on]) => ({ ...plainLines.find(one => one.at === of * MIN), at: minute * MIN, ...(on ? { paused: true } : {}), markOnly: true }))].sort((a, b) => a.at - b.at)
  const read = parseHistory(withMarks.map(one => JSON.stringify(one)).join('\n'))
  assert.deepEqual(read, withMarks)
  assert.deepEqual(gapsOf(read, now), gapsOf(plainLines, now))
  assert.deepEqual(startGap(read, 95 * MIN, now), startGap(plainLines, 95 * MIN, now))
  for (const end of [25, 38, 50, 85]) {
    const upTo = all => all.filter(one => one.at <= end * MIN)
    assert.deepEqual(taskFacts(upTo(read), 'Units', 'B1 Archer', end * MIN), taskFacts(upTo(plainLines), 'Units', 'B1 Archer', end * MIN))
  }
  const [marked, bare] = [notWorkedBetween(read, 'Units', now), notWorkedBetween(plainLines, 'Units', now)]
  for (let from = 0; from < 100; from += 5) for (let to = from; to <= 100; to += 5) assert.equal(marked(from * MIN, to * MIN), bare(from * MIN, to * MIN), `${from} to ${to}`)
  // The bars' parts differ in the mark alone, and parts that differ in it are never joined.
  const spans = today(read, { from: 0, to: now, names: ['Units'] })[0].spans
  assert.deepEqual(spans.filter(span => span.paused === true).map(span => [span.from / MIN, span.to / MIN]), [[10, 20], [35, 40], [45, 60], [75, 80]])
  const worked = all => all.filter(span => span.state === 'working').reduce((sum, span) => sum + span.to - span.from, 0)
  assert.equal(worked(spans), worked(today(plainLines, { from: 0, to: now, names: ['Units'] })[0].spans))
})

test('the whole state (worked time, time left, when an estimate was said) and the Supervisor\'s view are the same with and without the marks', async () => {
  // A card with a time left that the mod rewrote at 18:13 with the plan it held (`estimateSaidAt` reads the history for when it was said).
  const card = minutes => ({ 'Worker 1': { state: 'working', task: { text: 'B200 Step B200', step: 1, steps: 4, left: minutes * MIN, isReported: false }, at: at(17, 0) } })
  const looks = [
    [at(17, 1), { 'Worker 1': busy }], [at(18, 10), { 'Worker 1': command }], [at(18, 12), {}, pausing(at(18, 11))], [at(18, 20), { 'Worker 1': busy }],
    [at(18, 30), { 'Worker 1': command }], [at(18, 40), { 'Worker 1': idle }], [at(18, 50), { 'Worker 1': command }],
  ]
  const { store } = await play(looks, { cards: card(90), saved: SAVED })
  const marked = store.lines()
  const bare = marked.filter(one => one.markOnly !== true).map(({ paused, ...kept }) => kept)
  assert.ok(marked.filter(one => one.markOnly === true).length >= 2 && marked.some(one => one.paused === true && one.markOnly !== true))
  for (const [now, pause] of [[at(18, 55), pausing(at(18, 11))], [at(19, 30), resumed(at(18, 11), at(18, 59))]]) {
    for (const minutes of [90, 40]) {
      const moved = card(minutes)
      moved['Worker 1'].at = at(18, 13)
      const of = lines => stateAt(now, { names: ['Worker 1'], reports: { Main: idle, 'Worker 1': command }, pause, saved: SAVED, cards: moved, lines })
      const [a, b] = [of(marked), of(bare)]
      assert.notDeepEqual(a.today, b.today)
      assert.equal(a.chats.find(one => one.name === 'Worker 1').task.leftMs, minutes * MIN)
      assert.deepEqual({ ...a, today: null }, { ...b, today: null }, `${minutes} min left`)
      const since = state => [...buildView({ state, limits: null, pause, now }).since]
      assert.ok(since(a).length > 0)
      assert.deepEqual(since(a), since(b))
      // The bars differ in the mark alone: joined without it, they are the bars of the lines without marks.
      const joined = a.today.map(lane => ({ ...lane, spans: lane.spans.reduce((all, { paused, ...span }) => {
        const before = all.at(-1)
        if (before !== undefined && before.to === span.from && before.state === span.state && before.task === span.task) before.to = span.to
        else all.push(span)
        return all
      }, []) }))
      assert.deepEqual(joined, b.today)
    }
  }
})

test('a line only for the mark is no worker that was there: the board asks for workers no second time', () => {
  const state = { workers: { main: 'Main', count: 0, ask: null }, chats: [{ name: 'Main', isRunning: true }] }
  const asked = { command: 'spawn', why: 'alone', at: 20 * MIN }
  const off = { ...row(10, 'off'), task: null }
  const marked = changes(lastByChat([off]), [{ name: 'Units', state: 'off', status: 'Paused', held: { id: 'B1' }, task: null }], 30 * MIN, { isPersonPause: true })
  // `off` was kept with the step's number; only the mark is new in the second look.
  const only = [{ ...off, at: 30 * MIN, paused: true, markOnly: true }]
  assert.equal(marked.length, 1)
  assert.equal(spawnWhenAlone(state, [asked], [off, ...only]), null)
  assert.notEqual(spawnWhenAlone(state, [asked], [off, ...only, row(40, 'working')]), null, 'a real line counts')
})

test('a line only for the mark gives a chat no state before in the stability record, and tracks no chat', () => {
  // The worker went off before the part of the history that is read; the mark's copy of that line stands inside it.
  const off = { at: at(8, 0), chat: 'Worker 1', state: 'off', task: null }
  const copy = { ...off, at: at(18, 12), paused: true, markOnly: true }
  const back = { at: at(19, 5), chat: 'Worker 1', state: 'working', task: null }
  const found = history => interventionsOf({ history, day: '2026-11-29' })
  assert.deepEqual(found([copy, back]), found([back]))
  assert.notDeepEqual(found([{ ...off, at: at(18, 12) }, back]), found([back]), 'a real line does give one')
})
