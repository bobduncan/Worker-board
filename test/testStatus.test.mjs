// B1643 (the person, 2026-11-30: "i have 5 workers but only 2 test suite slots, so i can see which worker is currently running test
// suite?"; their pick B: "an additional green status like running tests, or waiting for test spot"): each worker's row shows "Running
// tests" while a run of its step holds a slot of the PC's test queue, and "Waiting for a test slot" with its place while it waits in the
// line. Display only: the lane keeps its own status for everything that decides. The queue's real shapes (src/testQueue.mjs
// `readTestQueue`: `{ cwd, label, state, since, ahead, idle?, settles?, gaveWay?, gate? }`) with made-up folders, steps and names.

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  GOLIVE_WHY, STATUSES, TEST_READ_FRESH_MS, countsOf, isBusyStatus, knowsTestStatus, ordinal, shownStatusOf, statusesOf, testStatusOf, testWhy,
} from '../src/chatStatus.mjs'
import { parseConfig } from '../src/config.mjs'
import { HOLD_WORDS, holderWords } from '../src/rebuildMarks.mjs'
import { buildState } from '../src/state.mjs'
import { TEST_READ_EVERY_MS, TEST_READ_JOB, TEST_READ_SLOW_MS, TEST_READ_WORDS, placeOf, readMeasure, runIdsOf, stepRunOf, testQueueKeeper, workerRunsOf } from '../src/testQueue.mjs'
import { wordJudge } from '../src/supervisor/index.mjs'
import { waitLineOf } from '../src/waitLine.mjs'
import { parseItem } from '../src/work/item.mjs'
import { stamp } from '../src/work/migrate.mjs'
import { storeFromText } from '../src/work/read.mjs'

const MIN = 60_000
const SEC = 1000
const NOW = new Date(2026, 10, 30, 15, 0).getTime()

/** A run of the queue as readTestQueue gives it. */
const running = (cwd, sinceMin, more = {}) => ({ cwd, label: 'test', state: 'running', since: NOW - sinceMin * MIN, ahead: 0, ...more })
const waiting = (cwd, ahead, sinceMin, more = {}) => ({ cwd, label: 'test', state: 'waiting', since: NOW - sinceMin * MIN, ahead, ...more })
const folder = id => `C:\\Work\\board-${id.toLowerCase()}`

// --- which run is a worker's, and its place ---

test('one run and eleven waiting: each waiting run\'s place counts the waiting ones alone, the next to start is 1st', () => {
  const runs = [running(folder('B1'), 4), ...Array.from({ length: 11 }, (_, n) => waiting(folder(`B${n + 2}`), n + 1, 20 - n))]
  assert.equal(placeOf(runs[0], runs), null, 'a run that runs has no place')
  assert.deepEqual(runs.slice(1).map(run => placeOf(run, runs)), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])
})

test('two slots with two runs: the first waiting run is 1st, not 3rd (the running ones are not in the line)', () => {
  const runs = [running(folder('B1'), 4), running(folder('B2'), 2), waiting(folder('B3'), 2, 9), waiting(folder('B4'), 3, 5)]
  assert.deepEqual(runs.map(run => placeOf(run, runs)), [null, null, 1, 2])
  const rows = workerRunsOf([{ name: 'W1', ids: ['B1'] }, { name: 'W2', ids: ['B2'] }, { name: 'W3', ids: ['B3'] }, { name: 'W4', ids: ['B4'] }], runs)
  assert.deepEqual([...rows].map(([name, one]) => [name, one.run.state, one.place]), [['W1', 'running', null], ['W2', 'running', null], ['W3', 'waiting', 1], ['W4', 'waiting', 2]])
})

test('a worker with two runs: the one that holds a slot counts; else the first in the line, not the oldest', () => {
  const both = [waiting(folder('B5'), 1, 30, { label: 'yield:b5-mutants' }), running(folder('B5'), 3)]
  assert.equal(stepRunOf(both, ['B5']).state, 'running')
  // a run that gave way keeps its first moment (oldest) but stands behind: the first in line is the newer one
  const line = [waiting(folder('B5'), 4, 50, { gaveWay: 2 }), waiting(folder('B5'), 1, 10)]
  assert.equal(stepRunOf(line, ['B5']).ahead, 1)
  assert.equal(placeOf(stepRunOf(line, ['B5']), line), 1)
})

test('a run that gives way and goes back in the line shows its new place', () => {
  const before = [running(folder('B6'), 40)]
  assert.equal(stepRunOf(before, ['B6']).state, 'running')
  const after = [running('C:\\Temp\\land-gate-0a1b2c3d', 1, { cwd: 'b9-other', gate: 'C:\\Temp\\land-gate-0a1b2c3d' }), waiting(folder('B6'), 1, 41, { gaveWay: 1, settles: true })]
  const rows = workerRunsOf([{ name: 'W6', ids: ['B6'] }], after)
  assert.deepEqual([rows.get('W6').run.state, rows.get('W6').place], ['waiting', 1])
})

test('a run known by its label only (started in the project folder) is its step\'s; a chat\'s run and the big suite are nobody\'s', () => {
  const runs = [waiting('C:\\Work\\project', 1, 5, { label: 'yield:b1629-mutants' }), running('C:\\Work\\board', 7, { label: 'test' }), waiting('C:\\Work\\project', 2, 3, { label: 'yield:check-chat' })]
  const rows = workerRunsOf([{ name: 'W7', ids: ['B1629'] }, { name: 'W8', ids: ['B88'] }], runs)
  assert.deepEqual([...rows.keys()], ['W7'])
  assert.equal(rows.get('W7').place, 1)
})

test('a run that fits two workers shows on no row', () => {
  const runs = [running('C:\\Work\\project', 2, { label: 'yield:b10-b11-proof' })]
  assert.equal(workerRunsOf([{ name: 'A', ids: ['B10'] }, { name: 'B', ids: ['B11'] }], runs).size, 0)
})

test('a Quality Assurance task\'s run is found by the step it checks', () => {
  const rows = workerRunsOf([{ name: 'QA', ids: ['B30', 'B21'] }], [waiting('C:\\Work\\check-b21', 1, 2)])
  assert.equal(rows.get('QA').place, 1)
})

// --- what the row shows ---

const lane = (state, more = {}) => ({ name: 'W', state, isRunning: true, asleep: false, report: null, suspended: null, ...more })
const working = (why = null, more = {}) => ({ status: STATUSES.WORKING, why, since: NOW - 30 * MIN, reportAt: NOW - 2 * SEC, age: 2 * SEC, ...more })
const fresh = (run, place = null, at = NOW - 5 * SEC) => ({ run, place, at })
const show = (shown, test, more = {}) => testStatusOf({ shown, lane: lane('working'), test, now: NOW, ...more })

test('running: shown also during its turn, with how long it runs from its start', () => {
  const run = running(folder('B1'), 4)
  const found = show(working(), fresh(run), { isTurn: true })
  assert.deepEqual(found, { status: STATUSES.RUNNING_TESTS, why: null, since: NOW - 4 * MIN, place: null, isGoLive: false })
  assert.equal(testWhy(found, NOW), '4 min')
})

test('waiting: only once its turn ended; in its turn it stays Working', () => {
  const run = waiting(folder('B1'), 2, 6)
  assert.equal(show(working(), fresh(run, 2), { isTurn: true }), null)
  const found = show(working('background'), fresh(run, 2), { isTurn: false })
  assert.equal(found.status, STATUSES.TEST_WAIT)
  assert.equal(found.place, 2)
  assert.equal(found.why, null, 'never "background" beside it')
  assert.equal(testWhy(found, NOW), '2nd')
})

test('a run that waits for an idle PC changes nothing', () => {
  const idle = waiting(folder('B1'), 5, 9, { idle: true })
  assert.equal(show(working(), fresh(idle, null)), null)
  assert.equal(placeOf(idle, [running(folder('B2'), 1), idle]), null, 'it has no place in the line')
  // and it takes no place from the runs of the line
  const line = waiting(folder('B3'), 1, 2)
  assert.equal(placeOf(line, [running(folder('B2'), 1), { ...idle, ahead: 0 }, line]), 1)
})

test('a worker that waits on chat 1: its own go-live\'s gate shows the test status, its words beside it', () => {
  const held = { by: 'parked', kind: 'chat', on: ['chat 1'], since: NOW - 20 * MIN }
  const shown = { status: STATUSES.PAUSED, why: 'waits for chat 1 (its go to land) since 14:40', since: NOW - 20 * MIN, reportAt: null, age: null }
  const gate = running('b1-step', 3, { gate: 'C:\\Temp\\land-gate-0a1b2c3d' })
  const found = testStatusOf({ shown, lane: lane('suspended', { suspended: held }), test: fresh(gate), now: NOW })
  assert.equal(found.status, STATUSES.RUNNING_TESTS)
  assert.equal(found.why, `${GOLIVE_WHY} · waits for chat 1 (its go to land) since 14:40`)
  const waits = testStatusOf({ shown, lane: lane('suspended', { suspended: held }), test: fresh(waiting('b1-step', 2, 4, { gate: 'C:\\Temp\\land-gate-0a1b2c3d' }), 1), now: NOW })
  assert.equal(waits.status, STATUSES.TEST_WAIT)
  // the person's pause goes first, as does a Paused for the limit
  assert.equal(testStatusOf({ shown, lane: lane('suspended', { suspended: held }), test: fresh(gate), now: NOW, isPersonPause: true }), null)
  assert.equal(testStatusOf({ shown: { ...shown, why: 'paused for the session limit' }, lane: lane('suspended', { suspended: { by: 'note', limit: 'fiveHour' } }), test: fresh(gate), now: NOW }), null)
})

test('chat 1\'s review: under its wait on a chat any other run of its step (chat 1\'s own, a builder\'s on a checker\'s row) leaves it Paused, not busy', () => {
  const held = { by: 'parked', kind: 'chat', on: ['chat 1'], since: NOW - 20 * MIN }
  const shown = { status: STATUSES.PAUSED, why: 'waits for chat 1 (its review) since 14:40', since: NOW - 20 * MIN, reportAt: null, age: null }
  for (const run of [running('C:\\Work\\project', 3, { label: 'yield:b1-review' }), running(folder('B1'), 3), waiting(folder('B1'), 1, 2)]) {
    assert.equal(testStatusOf({ shown, lane: lane('suspended', { suspended: held }), test: fresh(run, run.state === 'waiting' ? 1 : null), now: NOW }), null, run.label)
  }
  const chat = { status: STATUSES.PAUSED }
  assert.equal(isBusyStatus(shownStatusOf(chat)), false)
})

test('every status that goes first stays: Waiting for you, Held, Did not answer, Stopped, Link gone, Not running, Unknown, Free, an attention Working', () => {
  const run = fresh(running(folder('B1'), 3))
  for (const status of [STATUSES.WAITING, STATUSES.HELD, STATUSES.NO_ANSWER, STATUSES.STOPPED, STATUSES.LINK_GONE, STATUSES.NOT_RUNNING, STATUSES.UNKNOWN, STATUSES.FREE, STATUSES.CHECKING, STATUSES.HANDING, STATUSES.RESTARTING, STATUSES.COMPACTING, STATUSES.ASLEEP]) {
    assert.equal(show({ status, why: null, since: null }, run), null, status)
  }
  assert.equal(show(working('no news for an hour', { attention: true }), run), null, 'a Working that needs a look stays')
})

test('an old read (over 60 s) or none gives no test status', () => {
  const run = running(folder('B1'), 3)
  assert.equal(show(working(), fresh(run, null, NOW - TEST_READ_FRESH_MS - 1)), null)
  assert.notEqual(show(working(), fresh(run, null, NOW - TEST_READ_FRESH_MS)), null)
  assert.equal(show(working(), null), null)
})

test('a go-live\'s gate says it is for its go-live (no third status)', () => {
  const gate = running('b12-sandbox', 12, { gate: 'C:\\Temp\\land-gate-0a1b2c3d' })
  const found = show(working(), fresh(gate))
  assert.equal(found.status, STATUSES.RUNNING_TESTS)
  assert.equal(found.why, GOLIVE_WHY)
  assert.equal(testWhy(found, NOW), `12 min · ${GOLIVE_WHY}`)
})

test('ordinals and the mod version that knows the test statuses', () => {
  assert.deepEqual([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 111].map(ordinal), ['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '23rd', '111th'])
  assert.deepEqual(['0.47.0', '0.48.0', '0.48.1', '0.100.0', '1.0.0', null, 'x'].map(knowsTestStatus), [false, true, true, true, true, false, false])
})

// --- the state: display only, counts, the pane ---

const NAMES = ['Lead', 'Worker 1', 'Worker 2', 'Worker 3', 'Worker 4']
const config = { ...parseConfig('{}', {}), project: 'C:\\game' }
const app = name => JSON.stringify({ title: `Studio · ${name}`, sessionId: `local_${name}`, cliSessionId: `cli-${name}`, cwd: 'C:\\game', isArchived: false, createdAt: name.length, lastActivityAt: NOW - 2 * MIN, lastAssistantUuid: 'u-1' })
const report = (name, state, more = {}) => [name, { state, since: NOW - 30 * MIN, background: false, at: NOW - 2 * SEC, session: `cli-${name}`, mod: '0.48.0', ...more }]
const step = (id, owner) => parseItem(`Id: ${id}\nKind: step\nTitle: Step ${id}\nState: in progress\nOwner: ${owner}\nSince: ${stamp(NOW - 60 * MIN)}\n`)

function build({ queue = undefined, reports = [] } = {}) {
  const work = storeFromText('## Work\n', { now: NOW - 60 * MIN })
  for (const [id, owner] of [['B41', 'Worker 1'], ['B42', 'Worker 2'], ['B43', 'Worker 3']]) work.items.set(id, step(id, owner))
  const raw = { listText: '{"prefix":"Studio · ","main":"Lead"}', appChatTexts: NAMES.map(app), tails: {}, planLineTexts: {}, work, adviceText: null, folders: null, askTexts: [], pictureLists: {}, appStartedAt: NOW - 5 * 60 * MIN }
  return buildState(raw, {
    lines: [], outbox: [], runs: [], now: NOW, config, seen: { shown: Object.fromEntries(NAMES.map(name => [name, NOW - 5 * SEC])), other: {} }, board: { startedAt: NOW - 30 * MIN, offSince: null },
    reports: new Map(reports), mods: Object.fromEntries(NAMES.map(name => [name, '0.48.0'])), ...(queue === undefined ? {} : { testQueue: queue }),
  })
}
const lanes = state => Object.fromEntries(state.chats.map(chat => [chat.name, chat]))
const REPORTS = [report('Lead', 'idle'), report('Worker 1', 'busy'), report('Worker 2', 'idle', { background: true }), report('Worker 3', 'idle', { background: true }), report('Worker 4', 'idle')]
const QUEUE = { at: NOW - 4 * SEC, runs: [running(folder('B41'), 4), waiting(folder('B43'), 1, 8), waiting(folder('B42'), 2, 3)] }

test('the state: the lane keeps its own status; the test status stands beside it; the head counts what the pills show', () => {
  const without = lanes(build({ reports: REPORTS }))
  const state = build({ reports: REPORTS, queue: QUEUE })
  const by = lanes(state)
  for (const name of NAMES) {
    assert.equal(by[name].status, without[name].status, `${name}: its own status stays (display only)`)
    assert.equal(by[name].state, without[name].state, `${name}: the state the decisions read stays`)
  }
  assert.deepEqual(['Worker 1', 'Worker 2', 'Worker 3', 'Worker 4'].map(name => by[name].testStatus?.status ?? null), [STATUSES.RUNNING_TESTS, STATUSES.TEST_WAIT, STATUSES.TEST_WAIT, null])
  assert.deepEqual([by['Worker 3'].testStatus.place, by['Worker 2'].testStatus.place], [1, 2])
  assert.equal(by.Lead.testStatus, undefined, 'the main chat holds no step')
  assert.deepEqual([state.counts.working, state.counts.tests, state.counts.testwait], [0, 1, 2])
  assert.equal(state.chats.filter(chat => isBusyStatus(shownStatusOf(chat))).length, 3, 'all three are busy')
  assert.deepEqual(countsOf(state.chats), state.counts)
})

test('the state: a read with no queue tool (null), an empty one or an old one shows no test status', () => {
  for (const queue of [null, { at: NOW - 4 * SEC, runs: [] }, { ...QUEUE, at: NOW - 61 * SEC }]) {
    const by = lanes(build({ reports: REPORTS, queue }))
    assert.deepEqual(NAMES.map(name => by[name].testStatus ?? null), [null, null, null, null, null])
  }
})

test('the Workers pane: 0.48.0 gets the test status with its words; an older mod gets the chat\'s own status', () => {
  const state = build({ reports: REPORTS, queue: QUEUE })
  const newer = Object.fromEntries(statusesOf(state, NOW, '0.48.0').map(one => [one.name, one]))
  assert.deepEqual([newer['Worker 1'].status, newer['Worker 1'].why, newer['Worker 1'].tone], [STATUSES.RUNNING_TESTS, '4 min', 'quiet'])
  assert.deepEqual([newer['Worker 2'].status, newer['Worker 2'].why], [STATUSES.TEST_WAIT, '2nd'])
  const older = Object.fromEntries(statusesOf(state, NOW, '0.47.0').map(one => [one.name, one]))
  assert.deepEqual(['Worker 1', 'Worker 2', 'Worker 3'].map(name => older[name].status), ['Worker 1', 'Worker 2', 'Worker 3'].map(name => lanes(state)[name].status))
  assert.ok(Object.values(older).every(one => ![STATUSES.RUNNING_TESTS, STATUSES.TEST_WAIT].includes(one.status)))
  assert.deepEqual(statusesOf(state, NOW), statusesOf(state, NOW, null), 'no version said: the own status')
})

test('a word\'s pick-up reads the lane\'s own status: the same with and without a test run', () => {
  const word = { id: 'w1', to: 'Worker 1', command: 'go-on', at: NOW - 10 * MIN, state: 'taken', takenAt: NOW - 9 * MIN }
  const picked = queue => {
    const state = build({ reports: [report('Worker 1', 'busy', { since: NOW - 9 * MIN, word: 'w1', turnAt: NOW - 9 * MIN })], queue })
    const one = lanes(state)['Worker 1']
    const judge = wordJudge({ state: { chats: state.chats, advisor: null, pause: null, chatPrefix: 'Studio · ' }, outbox: [word], settings: {}, now: NOW })
    return { line: waitLineOf({ word, lane: one, report: one.report, now: NOW, judge }), test: one.testStatus?.status ?? null }
  }
  const plain = picked(undefined)
  const withRun = picked({ at: NOW - 4 * SEC, runs: [running(folder('B41'), 4)] })
  assert.equal(withRun.test, STATUSES.RUNNING_TESTS, 'the row shows Running tests')
  assert.equal(plain.line?.state, 'picked-up')
  assert.deepEqual(withRun.line, plain.line)
})

// --- the read: on a timer of its own, named in the stall log ---

test('the keeper reads as the job "test queue read", its time as the test queue\'s block, and keeps the read', () => {
  const begun = []
  const blocks = []
  let clock = 0
  const keeper = testQueueKeeper({
    read: () => { clock += 40; return [running(folder('B1'), 2)] },
    now: () => NOW, clock: () => clock, begin: (kind, words) => { begun.push([kind, words]); return () => begun.push(['end']) }, block: (part, ms) => blocks.push([part, ms]),
  })
  assert.equal(keeper.view(), null, 'nothing before the first look')
  const kept = keeper.look()
  assert.deepEqual(kept, { runs: [running(folder('B1'), 2)], at: NOW })
  assert.deepEqual(keeper.view(), kept)
  assert.deepEqual(begun, [['job', TEST_READ_WORDS], ['end']])
  assert.deepEqual(blocks, [['read', 40]])
  assert.deepEqual(keeper.times(), [40])
  assert.equal(holderWords({ job: TEST_READ_JOB, part: 'read' }), "the test queue's read")
  assert.ok(Object.hasOwn(HOLD_WORDS, TEST_READ_JOB))
})

test('a read that fails keeps nothing (no row guesses), says so once, and is timed all the same', () => {
  const said = []
  const blocks = []
  let fails = true
  let first = true
  const keeper = testQueueKeeper({ read: () => { if (first) { first = false; return [running(folder('B1'), 2)] } if (fails) throw new Error('busy file'); return [] }, now: () => NOW, clock: () => 0, block: (part, ms) => blocks.push(part), log: line => said.push(line) })
  assert.equal(keeper.look().runs.length, 1)
  keeper.look()
  assert.equal(keeper.view(), null, 'the read before is not kept over a failed one')
  keeper.look()
  assert.equal(keeper.view(), null)
  assert.equal(said.length, 1)
  assert.deepEqual(blocks, ['read', 'read', 'read'])
  fails = false
  assert.deepEqual(keeper.look(), { runs: [], at: NOW })
})

test('chat 1: a read that hangs never delays a build: the build takes the kept read only, and once it is over 60 s old no row shows a test status', () => {
  let reads = 0
  let hangs = false
  const keeper = testQueueKeeper({ read: () => { reads += 1; if (hangs) throw new Error('never answers'); return QUEUE.runs }, now: () => NOW - 30 * SEC, clock: () => 0 })
  keeper.look()
  assert.equal(reads, 1)
  hangs = true
  // the builds read only what the keeper kept: no read of their own, however often they run
  const kept = keeper.view()
  const builtAt = when => lanes(buildStateAt(when, kept))
  assert.equal(builtAt(NOW)['Worker 1'].testStatus?.status, STATUSES.RUNNING_TESTS, '30 s old: still shown')
  assert.equal(builtAt(NOW + 31 * SEC)['Worker 1'].testStatus, undefined, 'over 60 s old: Working as before')
  assert.equal(builtAt(NOW + 31 * SEC)['Worker 1'].status, STATUSES.WORKING)
  assert.equal(reads, 1, 'no build read the queue')
})

// --- B1916 (B1643's check: these three did not bite) ---

/** The state with the steps `steps` (`[[id, owner, more head lines]]`), the reports and the kept read `queue`. */
function buildWith({ steps, reports, queue }) {
  const work = storeFromText('## Work\n', { now: NOW - 60 * MIN })
  for (const [id, owner, more = ''] of steps) work.items.set(id, parseItem(`Id: ${id}\nKind: step\nTitle: Step ${id}\nState: in progress\nOwner: ${owner}\nSince: ${stamp(NOW - 60 * MIN)}\n${more}`))
  const raw = { listText: '{"prefix":"Studio · ","main":"Lead"}', appChatTexts: NAMES.map(app), tails: {}, planLineTexts: {}, work, adviceText: null, folders: null, askTexts: [], pictureLists: {}, appStartedAt: NOW - 5 * 60 * MIN }
  return lanes(buildState(raw, {
    lines: [], outbox: [], runs: [], now: NOW, config, seen: { shown: Object.fromEntries(NAMES.map(name => [name, NOW - 5 * SEC])), other: {} }, board: { startedAt: NOW - 30 * MIN, offSince: null },
    reports: new Map(reports), mods: Object.fromEntries(NAMES.map(name => [name, '0.48.0'])), testQueue: queue,
  }))
}

test('B1916 (mutant G): the state asks the pause\'s rule whether a turn runs: a run that waits stays Working in the turn, shows once it ended', () => {
  const queue = { at: NOW - 4 * SEC, runs: [waiting(folder('B41'), 1, 5), waiting(folder('B42'), 2, 3)] }
  const by = buildWith({
    steps: [['B41', 'Worker 1'], ['B42', 'Worker 2']],
    reports: [report('Lead', 'idle'), report('Worker 1', 'busy'), report('Worker 2', 'idle', { background: true }), report('Worker 3', 'idle'), report('Worker 4', 'idle')],
    queue,
  })
  assert.equal(by['Worker 1'].status, STATUSES.WORKING, 'Worker 1 runs a turn and works')
  assert.equal(by['Worker 1'].testStatus, undefined, 'in its turn a run that waits leaves it Working')
  assert.equal(by['Worker 2'].testStatus?.status, STATUSES.TEST_WAIT, 'its turn ended: Waiting for a test slot')
  // a run that holds a slot shows also in the turn
  const runs = buildWith({ steps: [['B41', 'Worker 1']], reports: [report('Lead', 'idle'), report('Worker 1', 'busy')], queue: { at: NOW - 4 * SEC, runs: [running(folder('B41'), 2)] } })
  assert.equal(runs['Worker 1'].testStatus?.status, STATUSES.RUNNING_TESTS)
})

test('B1916 (mutant H): a Quality Assurance task\'s row shows the run of the step it checks, through the state', () => {
  const qa = ['B50', 'Worker 4', 'Checks: B44\n']
  const reports = [report('Lead', 'idle'), report('Worker 4', 'idle', { background: true })]
  const by = buildWith({ steps: [qa], reports, queue: { at: NOW - 4 * SEC, runs: [waiting('C:\\Work\\check-b44', 1, 2)] } })
  assert.equal(by['Worker 4'].testStatus?.status, STATUSES.TEST_WAIT, 'found by its checked step\'s folder')
  assert.equal(by['Worker 4'].testStatus.place, 1)
  const label = buildWith({ steps: [qa], reports, queue: { at: NOW - 4 * SEC, runs: [running('C:\\Work\\project', 3, { label: 'yield:check-b44' })] } })
  assert.equal(label['Worker 4'].testStatus?.status, STATUSES.RUNNING_TESTS, 'and by a label naming its checked step')
  // the Supervisor matches by the same ids (one matching, no copy)
  assert.deepEqual(runIdsOf(parseItem('Id: B50\nKind: step\nChecks: B44\n')), ['B50', 'B44'])
  assert.deepEqual(runIdsOf(parseItem('Id: B51\nKind: step\n')), ['B51', null])
})

test('B1916 (mutant E): the server reads the queue only on its own timer; the build and the work calls take the kept read', async () => {
  const { readFile } = await import('node:fs/promises')
  const server = await readFile(new URL('../server.mjs', import.meta.url), 'utf8')
  const looks = [...server.matchAll(/testReads\.look\(\)/g)].map(one => one.index)
  assert.equal(looks.length, 2, 'two reads: the first one, and the 15 s timer')
  const timer = server.indexOf("import('./tools/one-at-a-time.mjs').then(tool => {")
  const timerEnd = server.indexOf('}).catch(', timer)
  assert.ok(timer > 0 && looks.every(at => at > timer && at < timerEnd), 'both stand in the timer\'s block')
  assert.match(server.slice(timerEnd - 200, timerEnd), /setInterval\(\(\) => testReads\.look\(\), TEST_READ_EVERY_MS\)/)
  assert.match(server, /\n {6}testQueue: testReads\.view\(\),\n/, 'the build takes the kept read')
  assert.equal(TEST_READ_EVERY_MS, 15_000)
})

test('B1916: the measure: median and longest of the first 20 reads, said once per start in the board\'s log; a read over 300 ms is said', () => {
  assert.deepEqual(readMeasure([5, 1, 3]), { count: 3, median: 3, longest: 5 })
  assert.deepEqual(readMeasure([4, 1, 3, 2]), { count: 4, median: 2.5, longest: 4 })
  assert.equal(readMeasure([]), null)
  const said = []
  let ms = 60
  let clock = 0
  const keeper = testQueueKeeper({ read: () => { clock += ms; return [] }, now: () => NOW, clock: () => clock, log: line => said.push(line) })
  for (let n = 0; n < 19; n += 1) keeper.look()
  assert.deepEqual(said, [], 'nothing before the 20th read')
  keeper.look()
  assert.deepEqual(said, ['B1916: the test queue\'s first 20 reads in this board: median 60 ms, longest 60 ms (read every 15 s).'])
  for (let n = 0; n < 20; n += 1) keeper.look()
  assert.equal(said.length, 1, 'once per start')
  ms = TEST_READ_SLOW_MS + 1
  keeper.look()
  assert.equal(said.length, 2, 'a read over 300 ms is said')
  assert.match(said[1], /took 301 ms, over 300 ms: it should leave the board's main thread/)
  assert.equal(keeper.times().length, 20)
})

/** The state built at `when` with the kept read `queue`, the reports as REPORTS (aged with it). */
function buildStateAt(when, queue) {
  const work = storeFromText('## Work\n', { now: when - 60 * MIN })
  for (const [id, owner] of [['B41', 'Worker 1'], ['B42', 'Worker 2'], ['B43', 'Worker 3']]) work.items.set(id, step(id, owner))
  const raw = { listText: '{"prefix":"Studio · ","main":"Lead"}', appChatTexts: NAMES.map(app), tails: {}, planLineTexts: {}, work, adviceText: null, folders: null, askTexts: [], pictureLists: {}, appStartedAt: when - 5 * 60 * MIN }
  const reports = REPORTS.map(([name, one]) => [name, { ...one, at: when - 2 * SEC }])
  return buildState(raw, {
    lines: [], outbox: [], runs: [], now: when, config, seen: { shown: Object.fromEntries(NAMES.map(name => [name, when - 5 * SEC])), other: {} }, board: { startedAt: when - 30 * MIN, offSince: null },
    reports: new Map(reports), mods: Object.fromEntries(NAMES.map(name => [name, '0.48.0'])), testQueue: queue,
  })
}
