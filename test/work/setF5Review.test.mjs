// F5, chat 1's review of e18a62c0 (.claude/plans/2026-11-14-f5-review.md): rule 8 and the words for Main's model (1-4, 8, 13), the
// next check that already passed (5), overlap holds in none-ready and review-held (6, 7), and nits 9-12, 14, 15. The refusal's words and
// the B1149 overlap are the live ones; the garden is made up.

import assert from 'node:assert/strict'
import test from 'node:test'

import { partnerEffort } from '../../src/partnerEffort.mjs'
import { leftOutWhy } from '../../src/stepStatus.mjs'
import { WATCH_RULES, holdMoves, isUndelivered } from '../../src/supervisor/rules/watch.mjs'
import { buildView } from '../../src/supervisor/view.mjs'
import { probeOf } from '../../src/work/effort.mjs'
import { readyList } from '../../src/work/handOut.mjs'
import { refusedWords } from '../../src/work/handover.mjs'
import { stamp } from '../../src/work/migrate.mjs'
import { whyClosed } from '../../src/work/outboxSweep.mjs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_FLOW } from '../../src/work/flow.mjs'
import { lineFileOf, readLine } from '../../src/work/goliveLine.mjs'
import { LAMP, fresh, remove } from '../qaKit.mjs'
import { queueFor } from '../queueFor.mjs'

const MIN = 60_000
const NOW = new Date(2026, 10, 14, 10, 0).getTime()
const SONNET = 'claude-sonnet-5-5'
const OPUS = 'claude-opus-5-5'
const KEEP = { messageMs: 10 * MIN, answerMs: 48 * 60 * MIN, pause: null }
const REFUSAL = 'PreToolUse:mcp__ccd_session_mgmt__set_session_model hook error: Not run: in auto mode Claude Desktop doesn\'t run this tool when a plugin\'s own code calls it. Have Claude make the call.'
const item = (head, sections = {}) => ({ head: new Map(Object.entries(head)), sections: new Map(Object.entries(sections)), problem: null })
const step = (id, state, more = {}, sections = {}) => item({ Id: id, Kind: 'step', Title: `Task ${id}`, State: state, Activity: 'Garden', Since: stamp(NOW - 60 * MIN), ...more }, { History: [`- ${stamp(NOW - 60 * MIN)} Partner: made`], ...sections })
const LEAD = { name: 'Lead', isMain: true, isLeftover: false, state: 'working', isRunning: true }
const viewOf = ({ chats = [LEAD], outbox = [], items = new Map(), now = NOW, held = [], ready = [], goliveLine = null, awakeMs = null }) => buildView({ state: { chats, today: [], limits: {}, pause: null, chatPrefix: '', restart: { main: 'Lead' }, readyList: { ready, held }, goliveLine, awakeMs }, items, outbox, settings: {}, now })

test('review 1, 2: a partner switch Main carried out is never "not delivered", at 11 min nor hours later', () => {
  const word = { id: 'p1', to: 'Lead', command: 'partner-effort', about: 'Partner', mode: 'high', forModel: true, state: 'delivered', at: NOW, takenAt: NOW + 5000, deliveredAt: NOW + 6000, text: 'partner effort' }
  assert.equal(isUndelivered(viewOf({ outbox: [word], now: NOW + 11 * MIN }), word), false)
  assert.equal(isUndelivered(viewOf({ outbox: [word], now: NOW + 5 * 60 * MIN }), word), false)
})

test('review 3, 8: a worker set word for Main\'s model counts only while its step is still the worker\'s, and not for ever', () => {
  const word = { id: 'w1', to: 'Lead', command: 'worker-effort', about: 'Digger', model: OPUS, effort: 'high', forModel: true, forStep: 'B1163', envelope: 'e1', state: 'delivered', at: NOW - 11 * MIN, takenAt: NOW - 11 * MIN, deliveredAt: NOW - 11 * MIN, text: 'set model and effort' }
  const digger = { name: 'Digger', isMain: false, isLeftover: false, state: 'working', isRunning: true, model: SONNET, effort: 'low' }
  const held = new Map([['B1163', step('B1163', 'in progress', { Owner: 'Digger' })]])
  assert.equal(isUndelivered(viewOf({ chats: [LEAD, digger], outbox: [word], items: held }), word), true, 'its step is at work, the worker still not at it: named')
  const done = new Map([['B1163', step('B1163', 'done', { Owner: 'Digger' })]])
  assert.equal(isUndelivered(viewOf({ chats: [LEAD, digger], outbox: [word], items: done }), word), false, 'its step is done')
  assert.equal(isUndelivered(viewOf({ chats: [LEAD], outbox: [word], items: new Map() }), word), false, 'Digger is gone')
  const old = { ...word, at: NOW - 3 * 60 * MIN }
  assert.equal(isUndelivered(viewOf({ chats: [LEAD, digger], outbox: [old], items: held }), old), false, 'past UNDELIVERED_LOOK_MS')
})

test('review 4, 13: a Main word still waiting is closed once its hand-over went on without it', () => {
  const word = { id: 'w2', to: 'Lead', command: 'worker-effort', about: 'Digger', model: OPUS, effort: 'high', forModel: true, envelope: 'm2', state: 'waiting', at: NOW - 6 * MIN }
  const gone = { id: 'm2', command: 'handover', to: 'Digger', step: 'B1163', state: 'dropped', at: NOW - 6 * MIN }
  assert.deepEqual(whyClosed(word, { all: [word, gone], items: new Map(), now: NOW, keep: KEEP, lanes: [] }), { state: 'dropped', why: 'its hand-over went on without it' })
  const released = { ...gone, state: 'waiting', waitsFor: null }
  assert.equal(whyClosed(word, { all: [word, released], items: new Map(), now: NOW, keep: KEEP, lanes: [] }).state, 'dropped', 'released: no longer waits for it')
  const waits = { ...gone, state: 'waiting', waitsFor: 'w2' }
  assert.notEqual(whyClosed(word, { all: [word, waits], items: new Map(), now: NOW, keep: KEEP, lanes: [{ name: 'Digger', model: SONNET, effort: 'low' }] })?.why, 'its hand-over went on without it')
})

test('review 5: a next check that already passed is never stated as a time', () => {
  assert.match(refusedWords({ model: SONNET, effort: 'medium' }, NOW - 60 * MIN, NOW), /\(the app no longer lets the board switch it; next check when a worker is free\)$/)
  assert.match(refusedWords({ model: SONNET, effort: 'medium' }, NOW + 60 * MIN, NOW), /next check 11:00\)$/)
})

test('review 6: a step held back by an overlap with a step at work is no cause for none-ready', () => {
  const items = new Map([['B1149', step('B1149', 'in progress', { Owner: 'Worker 3' })]])
  assert.equal(leftOutWhy({ id: 'B1150', kind: 'held', why: 'waits: same files as B1149, under way' }, { items, skip: new Map() }), 'its files\' step B1149 is at work')
})

test('review 7: review-held reads a fix held back by an overlap with a moving step as a wait', () => {
  const items = new Map([['B1149', step('B1149', 'in progress', { Owner: 'Worker 3' })]])
  const view = viewOf({ items })
  assert.equal(holdMoves(view, 'waits: same files as B1149, under way'), true)
  assert.equal(holdMoves(viewOf({ items: new Map([['B1149', step('B1149', 'refined')]]) }), 'waits: same files as B1149, under way'), false)
})

test('P3 × F74, B1615 (chat 1\'s re-check): one rule for a refined blocker or put-down step: listed by the ready list it moves; held, only as its own hold moves', () => {
  // In the go-live line: the line lands it (hours apart at times); a line that stands still is line-stopped's or line-lost's case.
  const inLine = new Map([['B7', step('B7', 'in line')]])
  assert.equal(holdMoves(viewOf({ items: inLine }), 'waits: same files as B7, in the go-live line'), true, 'line 3')
  assert.equal(holdMoves(viewOf({ items: inLine }), 'blocked by B7 (in line)'), true, 'line 4')
  // Chat 1 (part B): its item held by Main's line-hold, or after a second could-not-check: it stands still (review-held applies).
  const lineOf = item => ({ items: [{ step: 'B7', branch: 'b7', head: 'a'.repeat(40), state: 'waiting', ...item }], stopped: null })
  for (const [name, item] of [['line-hold', { held: true }], ['second could-not-check', { held: true, unchecked: 2, uncheckedTold: true }]]) {
    assert.equal(holdMoves(viewOf({ items: inLine, goliveLine: lineOf(item) }), 'blocked by B7 (in line)'), false, name)
    assert.equal(holdMoves(viewOf({ items: inLine, goliveLine: lineOf(item) }), 'waits: same files as B7, in the go-live line'), false, name)
  }
  // Waiting for chat 1's go, as the board writes it since the one rule (a go is no hold: held false, waitsGo true): moving for the first
  // two hours, then standing still. Chat 1's small check of the fixes (2026-12-01): the two things apart.
  assert.equal(holdMoves(viewOf({ items: inLine, goliveLine: lineOf({ held: false, waitsGo: true, waitsGoSince: NOW - 90 * MIN }) }), 'blocked by B7 (in line)'), true)
  assert.equal(holdMoves(viewOf({ items: inLine, goliveLine: lineOf({ held: false, waitsGo: true, waitsGoSince: NOW - 121 * MIN }) }), 'blocked by B7 (in line)'), false)
  assert.equal(holdMoves(viewOf({ items: inLine, goliveLine: lineOf({ held: false, waitsGo: true, waitsGoSince: NOW - 600 * MIN }) }), 'blocked by B7 (in line)'), false, 'a forgotten go shows')
  assert.equal(holdMoves(viewOf({ items: inLine, goliveLine: lineOf({ held: false, waitsGo: true, at: NOW - 121 * MIN }) }), 'blocked by B7 (in line)'), false, 'the entry time when no wait time is kept')
  // Main's hold stands still at once, also while the item waits for a fresh go.
  assert.equal(holdMoves(viewOf({ items: inLine, goliveLine: lineOf({ held: true, waitsGo: true, waitsGoSince: NOW - 30 * MIN }) }), 'blocked by B7 (in line)'), false, 'held and a fresh go wait: still')
  // The hours are AWAKE hours: the view's clock (one-check's, once live) decides; wall time says 3 h, the awake clock 1 h: still moving.
  const asleep = (since, now) => (now - since) / 3
  assert.equal(holdMoves(viewOf({ items: inLine, goliveLine: lineOf({ held: false, waitsGo: true, waitsGoSince: NOW - 180 * MIN }), awakeMs: asleep }), 'blocked by B7 (in line)'), true, 'the awake clock')
  assert.equal(holdMoves(viewOf({ items: inLine, goliveLine: lineOf({ held: false, waitsGo: true, waitsGoSince: NOW - 400 * MIN }), awakeMs: asleep }), 'blocked by B7 (in line)'), false)
  // Everything else in line moves: waiting free, landing, or an item the line lost (line-lost's case).
  assert.equal(holdMoves(viewOf({ items: inLine, goliveLine: lineOf({ held: false }) }), 'blocked by B7 (in line)'), true)
  assert.equal(holdMoves(viewOf({ items: inLine, goliveLine: lineOf({ state: 'landing', pid: 9, startedAt: NOW }) }), 'blocked by B7 (in line)'), true)
  assert.equal(holdMoves(viewOf({ items: inLine, goliveLine: { items: [], stopped: null } }), 'blocked by B7 (in line)'), true)
  // Put down while it waited for B9 (F74), B9 done, and on the ready list: it waits only for a free worker, so a fix behind its files or
  // blocked by it waits as for a step in progress.
  const putDown = (more = {}) => step('B11', 'refined', { 'Put down': `Worker 2 · ${stamp(NOW - 30 * MIN)}`, Branch: 'b11-lamps', ...more })
  const items = new Map([['B9', step('B9', 'done')], ['B11', putDown()]])
  const listed = viewOf({ items, ready: [{ id: 'B11', rank: -0.5 }] })
  assert.equal(holdMoves(listed, 'waits: same files as B11, put down (nearly finished: it comes first)'), true, 'line 10')
  assert.equal(holdMoves(listed, 'blocked by B11 (refined)'), true, 'line 11')
  // Held by the ready list for words, a standard, an ask or its refine: the hold stands still, whatever its Put down line says (re-check, finding 1).
  for (const why of ['waits for: the lamps of the square first', 'waits for its standard', 'its refine is not ready']) {
    const heldView = viewOf({ items, held: [{ id: 'B11', why }] })
    assert.equal(holdMoves(heldView, 'waits: same files as B11, put down (nearly finished: it comes first)'), false, why)
    assert.equal(holdMoves(heldView, 'blocked by B11 (refined)'), false, why)
  }
  // Held for the person's answer to an ask: the person's own hold, no case (B660), as for any fix.
  assert.equal(holdMoves(viewOf({ items, held: [{ id: 'B11', why: 'waits for the answer to Q9' }] }), 'blocked by B11 (refined)'), true, 'line 19')
  // Held by the ready list behind a step in progress: its own hold moves, so it moves.
  const behind = viewOf({ items: new Map([...items, ['B9', step('B9', 'in progress', { Owner: 'Worker 3' })]]), held: [{ id: 'B11', why: 'blocked by B9 (in progress)' }] })
  assert.equal(holdMoves(behind, 'blocked by B11 (refined)'), true, 'line 22')
  // A refined step the lists know nothing of stands still, put down or not.
  assert.equal(holdMoves(viewOf({ items }), 'waits: same files as B11, put down'), false, 'line 24')
  assert.equal(holdMoves(viewOf({ items: new Map([['B11', step('B11', 'refined')]]) }), 'waits: same files as B11, under way'), false, 'line 25')
  // Finding 2a: a put-down fix B12 blocked by B9, in review for its check: the block moves while that check is not late; a check that is
  // late (review-stuck's case), or the same block on a fix nobody put down, stands still as before.
  const fix = step('B12', 'refined', { 'Put down': `Worker 2 · ${stamp(NOW - 30 * MIN)}`, 'Fix of': 'B10', 'Blocked by': 'B9' })
  const checked = minutes => ({ 'What we build': ['- a lamp at every bench'], History: [`- ${stamp(NOW - minutes * MIN)} Worker 4: in progress → review`, `- ${stamp(NOW - minutes * MIN)} server: check passed`] })
  const checking = new Map([['B9', step('B9', 'review', { Owner: 'Worker 4' }, checked(20))], ['B10', step('B10', 'review')], ['B12', fix]])
  assert.equal(holdMoves(viewOf({ items: checking, held: [{ id: 'B12', why: 'blocked by B9 (review)' }] }), 'blocked by B9 (review)', new Set(), 'B12'), true, 'line 30')
  assert.equal(holdMoves(viewOf({ items: checking, held: [{ id: 'B12', why: 'blocked by B9 (review)' }] }), 'blocked by B9 (review)'), false, 'no put-down fix named: as before')
  const late = new Map([...checking, ['B9', step('B9', 'review', { Owner: 'Worker 4' }, checked(300))]])
  assert.equal(holdMoves(viewOf({ items: late, held: [{ id: 'B12', why: 'blocked by B9 (review)' }] }), 'blocked by B9 (review)', new Set(), 'B12'), false, 'the check is late: review-stuck\'s case')
})

test('review 9: a failed partner word whose retry is still to come shows settling, not "flip the switch again"', () => {
  const first = { id: 'p1', command: 'partner-effort', about: 'Partner', mode: 'high', at: NOW - 30_000, state: 'failed', failedAt: NOW - 20_000, why: REFUSAL, tries: 1 }
  const effort = partnerEffort({ sent: [first], partner: 'Partner', entries: [{ type: 'assistant', isSidechain: false, model: OPUS, effort: 'xhigh', at: NOW - MIN }], now: NOW })
  assert.deepEqual([effort.missed, effort.isSet, effort.mode], [null, false, 'high'])
})

test('review 10: a probe a hand gave back in doubt stays open until DOUBT_MS', () => {
  const probe = { id: 'pr', to: 'Lead', command: 'worker-effort', about: 'Mower', model: OPUS, effort: 'high', probe: true, state: 'waiting', at: NOW - 3 * MIN, doubtAt: NOW - MIN }
  assert.equal(whyClosed(probe, { all: [probe], items: new Map(), now: NOW, keep: KEEP, lanes: [] }), null)
  assert.equal(whyClosed(probe, { all: [probe], items: new Map(), now: NOW + 5 * MIN, keep: KEEP, lanes: [] }).state, 'dropped')
})

test('review 11, 12: overlap words say where the step stands; overlap-idle never gives each worker the board\'s span', () => {
  const items = new Map([
    ['B1149', step('B1149', 'waiting on you', { Owner: 'Worker 3' }, { Context: ['  Touches: public/units'] })],
    ['B1150', step('B1150', 'refined', { Refined: 'ready' }, { Context: ['  Touches: public/units/knight'] })],
  ])
  assert.equal(readyList(items, { now: NOW, beyondFocus: true }).held.find(one => one.id === 'B1150').why, 'waits: same files as B1149, which waits for you')
  const lanes = [LEAD, ...['Worker 1', 'Worker 2'].map(name => ({ name, isMain: false, isLeftover: false, state: 'free', isRunning: true, onSequence: true, handover: { state: 'free', why: null } }))]
  const held = [{ id: 'B1150', why: 'waits: same files as B1149, under way', overlap: 'B1149' }]
  const found = WATCH_RULES.find(one => one.id === 'overlap-idle').check(viewOf({ chats: lanes, held }), { seen: new Map([['overlap-idle board', NOW - 36 * MIN]]), observed: [] })
  assert.match(found[0].text, /^workers free behind Touches overlaps for 36 min \(Worker 1, Worker 2\)/)
  assert.doesNotMatch(found[0].text, /Worker 2 free for 36 min/)
})

test('review 15: the probe never picks a worker whose hand-over waits or that got a set word lately', () => {
  const refused = { id: 'r', command: 'worker-effort', about: 'X', at: NOW - 25 * 60 * MIN, state: 'failed', failedAt: NOW - 25 * 60 * MIN, why: REFUSAL }
  const lanes = [{ name: 'Digger', state: 'free', isRunning: true, model: SONNET, effort: 'low' }, { name: 'Mower', state: 'free', isRunning: true, model: OPUS, effort: 'high' }]
  const forDigger = { id: 'w', command: 'worker-effort', about: 'Digger', forModel: true, state: 'delivered', at: NOW - MIN }
  assert.equal(probeOf({ sent: [refused, forDigger], lanes, now: NOW, main: 'Lead' }).word.chat, 'Mower')
  const envelope = { id: 'e', command: 'handover', to: 'Mower', state: 'waiting', at: NOW - MIN }
  assert.equal(probeOf({ sent: [refused, forDigger, envelope], lanes, now: NOW, main: 'Lead' }).word, null)
})

test('verifier 1, 5: a Main set word is met by the model alone while the app shows no effort, never by a wrong model', () => {
  const word = { id: 'w3', to: 'Lead', command: 'worker-effort', about: 'Digger', model: OPUS, effort: 'high', forModel: true, state: 'delivered', at: NOW - 2 * MIN }
  const met = whyClosed(word, { all: [word], items: new Map(), now: NOW, keep: KEEP, lanes: [{ name: 'Digger', model: OPUS, effort: null }] })
  assert.deepEqual([met?.state, met?.met], ['dropped', true])
  assert.notEqual(whyClosed(word, { all: [word], items: new Map(), now: NOW, keep: KEEP, lanes: [{ name: 'Digger', model: SONNET, effort: null }] })?.met, true, 'wrong model')
  assert.notEqual(whyClosed(word, { all: [word], items: new Map(), now: NOW, keep: KEEP, lanes: [{ name: 'Digger', model: OPUS, effort: 'low' }] })?.met, true, 'shown effort differs')
  const effortOnly = { ...word, model: null }
  assert.notEqual(whyClosed(effortOnly, { all: [effortOnly], items: new Map(), now: NOW, keep: KEEP, lanes: [{ name: 'Digger', model: OPUS, effort: null }] })?.met, true, 'no model to judge by')
})

test('verifier 3, 6: a hold behind a Touches overlap is a wait while its step waits for you too', () => {
  assert.equal(holdMoves(viewOf({ items: new Map([['B1149', step('B1149', 'waiting on you', { Owner: 'Worker 3' })]]) }), 'waits: same files as B1149, which waits for you'), true)
  assert.equal(holdMoves(viewOf({ items: new Map([['B1149', step('B1149', 'queued', { Owner: 'Worker 3' })]]) }), 'waits: same files as B1149, given'), true)
  assert.equal(holdMoves(viewOf({ items: new Map([['B1149', step('B1149', 'done')]]) }), 'waits: same files as B1149, under way'), false)
})

test('verifier 4: a failed partner word with no retry coming is missed, not settling', () => {
  const entries = [{ type: 'assistant', isSidechain: false, model: OPUS, effort: 'xhigh', at: NOW - MIN }]
  const word = more => ({ id: 'p2', command: 'partner-effort', about: 'Partner', mode: 'high', at: NOW - 30 * MIN, state: 'failed', failedAt: NOW - 20_000, why: REFUSAL, tries: 1, ...more })
  assert.notEqual(partnerEffort({ sent: [word({ failedAt: NOW - 20 * MIN })], partner: 'Partner', entries, now: NOW }).missed, null, 'its retry time long past')
  assert.notEqual(partnerEffort({ sent: [word({ tries: 3 })], partner: 'Partner', entries, now: NOW }).missed, null, 'no try left')
  assert.notEqual(partnerEffort({ sent: [word({ final: true })], partner: 'Partner', entries, now: NOW }).missed, null, 'final')
  assert.notEqual(partnerEffort({ sent: [word({})], partner: 'Partner', entries, now: null }).missed, null, 'no clock: no retry assumed')
  assert.equal(partnerEffort({ sent: [word({})], partner: 'Partner', entries, now: NOW }).missed, null, 'retry due')
  const retried = word({ retriedAs: 'p3' })
  assert.equal(partnerEffort({ sent: [retried, { ...word({}), id: 'p3', state: 'waiting', failedAt: undefined, at: NOW - 5000 }], partner: 'Partner', entries, now: NOW }).missed, null, 'its copy waits')
})

test('review-held on an item the real `work line` wrote (chat 1\'s small check, 1): it waits for the go, not held; moving for two awake hours, then still; Main\'s hold still at once', async () => {
  const data = await mkdtemp(join(tmpdir(), 'golive-held-'))
  const store = await fresh({ lineFile: lineFileOf(data), lineGit: async () => ({ remoteHead: 'a'.repeat(40), worktrees: [] }) })
  try {
    await writeFile(join(store.dir, 'flow.json'), JSON.stringify(DEFAULT_FLOW))
    const made = await store.partner({ ...LAMP, title: 'Light the lamps of b7' })
    const id = made.result.id
    await queueFor(store.dir, id, 'Lamplighter', { now: NOW + 60_000 })
    assert.equal((await store.lamplighter({ action: 'take', minutes: 30, id, branch: 'b7' })).ok, true)
    const lined = await store.lamplighter({ action: 'line', id, branch: 'b7', head: 'a'.repeat(40), result: 'Every path has a warm lamp.', points: ['pass: a lamp at every bench', 'pass: warm yellow light, never white', 'pass: Not in it: new paths'] })
    assert.equal(lined.ok, true, lined.why)
    const line = await readLine(lineFileOf(data))
    assert.deepEqual([line.items[0].held, line.items[0].waitsGo], [false, true], 'what work line writes')
    const blocked = new Map([[id, step(id, 'in line')]])
    const since = line.items[0].waitsGoSince
    assert.equal(holdMoves(viewOf({ items: blocked, goliveLine: line, now: since + 90 * MIN }), `blocked by ${id} (in line)`), true)
    assert.equal(holdMoves(viewOf({ items: blocked, goliveLine: line, now: since + 121 * MIN }), `blocked by ${id} (in line)`), false)
    assert.equal((await store.keeper({ action: 'line-hold', id, on: 'on', why: 'not today' })).ok, true)
    assert.equal(holdMoves(viewOf({ items: blocked, goliveLine: await readLine(lineFileOf(data)), now: since + 10 * MIN }), `blocked by ${id} (in line)`), false, 'held by Main: still at once')
  } finally {
    await remove(store.dir)
    await rm(data, { recursive: true, force: true })
  }
})

