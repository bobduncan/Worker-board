// B1700: a check that every worker the board may use is barred from, while it may start no other (`nobodyMay`), and which worker
// that is off the hand-out starts first (`workerStart`). Made-up lanes and a made-up store; the real loop is in nobodyMayLoop.test.mjs.
import assert from 'node:assert/strict'
import test from 'node:test'

import { isBarred, nobodyMay, workerStart } from '../src/work/handOut.mjs'
import { parseItem } from '../src/work/item.mjs'
import { DEFAULT_FLOW } from '../src/work/flow.mjs'
import { reconcile } from '../src/work/reconcile.mjs'
import { stamp } from '../src/work/migrate.mjs'
import { findStuck } from '../src/supervisor/rules/repair.mjs'

const NOW = Date.parse('2026-10-27T10:00:00')
const MIN = 60_000
const NL = String.fromCharCode(10)
const step = text => parseItem(text)
const items = new Map([
  ['B1', step('Id: B1\nKind: step\nTitle: Built\nState: review\nOwner: W1\nSince: 2026-10-27 09:00')],
  ['B2', step('Id: B2\nKind: step\nTitle: Quality Assurance: B1 Built\nState: refined\nRefined: ready\nChecks: B1\nNot by: W1, W2\nSince: 2026-10-27 09:30')],
  ['B3', step('Id: B3\nKind: step\nTitle: A plain step\nState: refined\nRefined: ready\nSince: 2026-10-27 09:30')],
])
const check = { id: 'B2', rank: -1, keptFor: null, pinned: null, notBy: ['W1', 'W2'] }
const plain = { id: 'B3', rank: 2, keptFor: null, pinned: null }
const on = (name, more = {}) => ({ name, state: 'working', isRunning: true, report: { state: 'busy', since: NOW, at: NOW, heardAt: NOW }, ...more })
const off = (name, more = {}) => on(name, { state: 'off', isRunning: false, offSince: NOW - 1000, ...more })
const wake = (unwakeable = [], waking = []) => ({ unwakeable: new Set(unwakeable), waking: new Set(waking) })
const base = { ready: [check], items, now: NOW, maxWorkers: 2 }
const may = args => nobodyMay({ ...base, ...args })
const names = args => may(args).flatMap(one => one.workers)

test('every worker barred and the limit reached: the check is listed with the names, the limit and the limit it needs', () => {
  assert.deepEqual(may({ lanes: [on('W1'), on('W2')] }), [{ id: 'B2', checks: 'B1', workers: ['W1', 'W2'], limit: 2, needed: 3 }])
})

test('the needed limit is the places taken plus one, not the limit plus one (the limit was lowered while both work)', () => {
  assert.deepEqual(may({ lanes: [on('W1'), on('W2')], maxWorkers: 1 }).map(one => [one.limit, one.needed]), [[1, 3]])
})

test('a free place (below the limit): nobody is listed, the board starts one', () => {
  assert.deepEqual(may({ lanes: [on('W1'), on('W2')], maxWorkers: 3 }), [])
})

test('a worker that may do it counts, busy, asleep or unwakeable: nobody is listed', () => {
  assert.deepEqual(may({ lanes: [on('W1'), on('W2'), on('W3')] }), [])
  assert.deepEqual(may({ lanes: [on('W1'), on('W2'), off('W3', { asleep: true })] }), [])
  assert.deepEqual(may({ lanes: [on('W1'), on('W2'), off('W3')], wakeable: wake(['W3']) }), [])
})

test('a worker that may do it but is off with no place left does not count: the check is listed', () => {
  assert.deepEqual(names({ lanes: [on('W1'), on('W2'), off('W3')] }), ['W1', 'W2'])
})

test('a worker that is off and being woken is on its way: nothing is listed', () => {
  assert.deepEqual(may({ lanes: [on('W1'), on('W2'), off('W3')], wakeable: wake([], ['W3']) }), [])
})

test('an off barred worker that cannot be woken counts and is named', () => {
  assert.deepEqual(names({ lanes: [on('W1'), off('W2')], wakeable: wake(['W2']) }), ['W1', 'W2'])
})

test('a new worker asked for 5 minutes ago is on its way; one asked 11 minutes ago and never come is not', () => {
  const asked = at => [{ command: 'spawn', reported: 2, at: NOW - at * MIN, state: 'taken' }]
  assert.deepEqual(may({ lanes: [on('W1'), on('W2')], sent: asked(5) }), [])
  assert.equal(may({ lanes: [on('W1'), on('W2')], sent: asked(11) }).length, 1)
})

test('the main chat and a leftover never count', () => {
  assert.deepEqual(names({ lanes: [on('Lead', { isMain: true }), on('W9', { isLeftover: true }), on('W1'), on('W2')] }), ['W1', 'W2'])
})

test('a pinned check, a plain step, no limit and no workers list nothing', () => {
  assert.deepEqual(may({ ready: [{ ...check, keptFor: 'W1', pinned: 'W1' }], lanes: [on('W1'), on('W2')] }), [])
  // The plain step names both workers in its notBy, so only being no check keeps it out of the list.
  assert.deepEqual(may({ ready: [{ ...plain, notBy: ['W1', 'W2'] }], lanes: [on('W1'), on('W2')] }), [])
  assert.deepEqual(may({ lanes: [on('W1'), on('W2')], maxWorkers: null }), [])
  assert.deepEqual(may({ lanes: [], maxWorkers: 1 }), [])
})

test('one worker that may do it is enough: nothing is listed', () => {
  const one = new Map(items)
  one.set('B2', step('Id: B2\nKind: step\nTitle: Quality Assurance: B1 Built\nState: refined\nRefined: ready\nChecks: B1\nNot by: W1\nSince: 2026-10-27 09:30'))
  assert.deepEqual(may({ ready: [{ ...check, notBy: ['W1'] }], items: one, lanes: [on('W1'), on('W2')] }), [])
})

test('the barred names are the stored Not by and the builders of the step and its fix chain, by the name without the prefix, any letters', () => {
  const lanes = [on('Team - w1'), on('Team - W2')]
  assert.equal(may({ lanes, prefix: 'Team - ' }).length, 1)
  // Only the builders name the second worker: the stored Not by on the ready entry lists W1 alone.
  const fixed = new Map(items)
  fixed.set('B1', step('Id: B1\nKind: step\nTitle: Built\nState: review\nOwner: W1\nSince: 2026-10-27 09:00'))
  fixed.set('B9', step('Id: B9\nKind: step\nTitle: Fix\nState: done\nOwner: W2\nFix of: B1\nSince: 2026-10-27 09:10'))
  fixed.set('B2', step('Id: B2\nKind: step\nTitle: Quality Assurance: B1 Built\nState: refined\nRefined: ready\nChecks: B1\nNot by: W1\nSince: 2026-10-27 09:30'))
  assert.deepEqual(names({ ready: [{ ...check, notBy: ['W1'] }], items: fixed, lanes: [on('W1'), on('W2')] }), ['W1', 'W2'])
})

test('isBarred: the stored names, with or without the items, and a plain step bars nobody', () => {
  assert.equal(isBarred(check, on('W1')), true)
  assert.equal(isBarred(check, on('W3')), false)
  assert.equal(isBarred(plain, on('W1'), '', items), false)
})

test('the start: the off worker that may do the first waiting check comes before one that is barred, though the barred one was off longer', () => {
  const lanes = [on('W1'), off('W2', { offSince: NOW - 9000 }), off('W3')]
  assert.deepEqual(workerStart({ ...base, lanes }), { start: 'W3' })
})

test('the start: with a plain step first, the one off longest is still the first, as before', () => {
  const lanes = [on('W1'), off('W2', { offSince: NOW - 9000 }), off('W3')]
  assert.deepEqual(workerStart({ ...base, ready: [plain, check], lanes }), { start: 'W2' })
})

test('the start: when every worker that is off is barred, one is still started', () => {
  assert.deepEqual(workerStart({ ...base, lanes: [on('W1'), off('W2')] }), { start: 'W2' })
})

// The repair rule nobody-may-check: the list the hand-out made, read as the loop's view gives it (never worked out again).
const LEAD = { name: 'Lead', isMain: true, isLeftover: false, state: 'working', isRunning: true }
const entry = { id: 'B2', checks: 'B1', workers: ['W1', 'W2'], limit: 2, needed: 3 }
const rule = (more, seen = new Map()) => {
  const observed = []
  const found = findStuck({ lanes: [LEAD], now: NOW, nobody: [entry], seen, observed, ...more }).filter(one => one.check === 'nobody-may-check')
  return { found, observed }
}
const since = minutes => new Map([['nobody B2', NOW - minutes * MIN]])

test('the rule: first seen is observed and says nothing; 9 minutes say nothing; 10 say it once, with the key of the check and the limit', () => {
  assert.deepEqual(rule({}).observed, ['nobody B2'])
  assert.equal(rule({}).found.length, 0)
  assert.equal(rule({}, since(9)).found.length, 0)
  const { found } = rule({}, since(10))
  assert.equal(found.length, 1)
  assert.equal(found[0].key, 'nobody-may-check B2 2')
  assert.equal(found[0].fix.do, 'send')
  assert.match(found[0].fix.text, /no worker may do B2, the check of B1: W1, W2 helped build it/)
  assert.match(found[0].fix.text, /set "Workers at most" to 3/)
})

test('the rule: the key has no time and no names; a new limit is a new key', () => {
  assert.equal(rule({}, since(60)).found[0].key, rule({ nobody: [{ ...entry, workers: ['W1', 'W2', 'W3'] }] }, since(600)).found[0].key)
  assert.notEqual(rule({}, since(60)).found[0].key, rule({ nobody: [{ ...entry, limit: 3, needed: 4 }] }, since(60)).found[0].key)
})

test('the rule: nothing while the person pauses or a limit is full, and nothing observed then, so the 10 minutes start again', () => {
  const paused = rule({ pause: { state: 'pausing', since: stamp(NOW - 5 * MIN) } }, since(60))
  assert.deepEqual([paused.found.length, paused.observed], [0, []])
  const full = rule({ limits: { fiveHour: { level: 'full' } } }, since(60))
  assert.deepEqual([full.found.length, full.observed], [0, []])
})

test('the rule: above the panel\'s highest limit it names only the person\'s own check', () => {
  const text = rule({ nobody: [{ ...entry, limit: 10, needed: 11 }] }, since(60)).found[0].fix.text
  assert.doesNotMatch(text, /to 11/)
  assert.match(text, /check B1 themselves and mark it done/)
  assert.match(rule({ nobody: [{ ...entry, limit: 9, needed: 10 }] }, since(60)).found[0].fix.text, /to 10/)
})

test('the rule: no list (a view without it) says nothing', () => {
  assert.deepEqual(rule({ nobody: undefined }, since(60)).found, [])
})

test('the start with [check, plain] waiting: the first waiting task is the check, so the worker that may do it starts', () => {
  const lanes = [on('W1'), off('W2', { offSince: NOW - 9000 }), off('W3')]
  assert.deepEqual(workerStart({ ...base, ready: [check, plain], lanes }), { start: 'W3' })
})

test('a builder that only a no-change report names (B1299) is barred: the check lists both workers', () => {
  const report = '  Reported by W1 on 2026-10-27 at 09:20: Context: x. Change: No change: B7 built all of this and is live.'
  const store = new Map(items)
  store.set('B7', step(['Id: B7', 'Kind: step', 'Title: Built before', 'State: done', 'Owner: W3', 'Since: 2026-10-26 09:00', '', '## History', '- 2026-10-26 09:05 W3: queued → taken', '- 2026-10-26 09:05 W3: taken → in progress'].join(NL)))
  store.set('B1', step(['Id: B1', 'Kind: step', 'Title: Built', 'State: review', 'Owner: W1', 'Since: 2026-10-27 09:00', '', '## Context', report, '', '## History', '- 2026-10-27 09:00 W1: queued → taken', '- 2026-10-27 09:00 W1: taken → in progress'].join(NL)))
  store.set('B2', step(['Id: B2', 'Kind: step', 'Title: Quality Assurance: B1 Built', 'State: refined', 'Refined: ready', 'Checks: B1', 'Not by: W1', 'Since: 2026-10-27 09:30'].join(NL)))
  assert.deepEqual(names({ ready: [{ ...check, notBy: ['W1'] }], items: store, lanes: [on('W1'), on('W3')] }), ['W1', 'W3'])
})

// reconcile: the list is made where the hand-out is on, and empty where it is off.
const world = step(['Id: B1', 'Kind: step', 'Title: Built', 'State: review', 'Owner: W1', 'Since: 2026-10-27 09:00', '', '## History', '- 2026-10-27 09:00 W1: queued → taken', '- 2026-10-27 09:00 W1: taken → in progress', '- 2026-10-27 09:29 server: check passed: the branch is merged'].join(NL))
const askOf = (settings, flow = DEFAULT_FLOW) => reconcile({
  store: { items: new Map([['B1', world], ['B2', step(['Id: B2', 'Kind: step', 'Title: Quality Assurance: B1 Built', 'State: refined', 'Refined: ready', 'Checks: B1', 'Not by: W1, W2', 'Since: 2026-10-27 09:30', '', '## What we build', '- Check B1', '', '## History', '- 2026-10-27 09:30 server: made for the result check of B1'].join(NL))]]), flow, problems: [] }, flow, lanes: [on('W1', { isMain: false, isLeftover: false }), on('W2', { isMain: false, isLeftover: false })],
  now: NOW, times: { graceMs: 600_000, askMs: 3_600_000, idleMs: 600_000 }, prefix: '', settings: { maxWorkers: 2, handOutBeyondFocus: true, ...settings },
}).nobody

test('reconcile lists the check where the hand-out is on', () => {
  assert.deepEqual(askOf({}).map(one => one.id), ['B2'])
})

test('reconcile: the list is empty when the hand-out is off (handover timers) and when the flow lets the board hand out no task', () => {
  assert.deepEqual(askOf({ handover: 'timers' }), [])
  const moves = DEFAULT_FLOW.step.moves.filter(move => !(move.from === 'refined' && move.to === 'queued' && move.by === 'server'))
  assert.equal(moves.length, DEFAULT_FLOW.step.moves.length - 1)
  assert.deepEqual(askOf({}, { ...DEFAULT_FLOW, step: { ...DEFAULT_FLOW.step, moves } }), [])
})
