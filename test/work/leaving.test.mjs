// B1619 (the person, 2026-11-30: "worker 7,8,9,10 need to finish their current work but dont pick up new things so i can remove them"):
// a worker marked "Finish its task, then remove" gets nothing new, keeps its last step and the fix rounds a failed result check makes,
// and leaves once that is done. The one rule (src/work/leaving.mjs) and every reader of a free worker that goes by it. Made-up samples.

import assert from 'node:assert/strict'
import test from 'node:test'

import { idleWorkers, match, nobodyMay, workerStart } from '../../src/work/handOut.mjs'
import { decide } from '../../src/work/handover.mjs'
import { parseItem } from '../../src/work/item.mjs'
import { fileDue, hasLeft, isVoided, keptForLeaving, lastStepAt, leaveDue, leavingText, markOf, mayGet, parseLeaving, takesNothing } from '../../src/work/leaving.mjs'
import { isCheckFix } from '../../src/work/resultCheck.mjs'
import { atRest, stopStep } from '../../src/hands.mjs'
import { countsOf } from '../../src/chatStatus.mjs'

const T = (h, m, s = 0) => new Date(2026, 10, 30, h, m, s).getTime()
const NOW = T(14, 30)
const MIN = 60_000

const file = (head, sections = {}) => parseItem(`${Object.entries(head).map(([key, value]) => `${key}: ${value}`).join('\n')}\n${Object.entries(sections).map(([name, lines]) => `\n## ${name}\n${lines.join('\n')}\n`).join('')}`)
const step = (id, state, more = {}, sections = {}) => file({ Id: id, Kind: 'step', Title: `Task ${id}`, State: state, Since: '2026-11-30 13:00', ...(state === 'refined' ? { Refined: 'ready' } : {}), ...more }, sections)
const mapOf = items => new Map(items.map(item => [item.head.get('Id'), item]))
const lane = (name, more = {}) => ({ name, state: 'free', isMain: false, isLeftover: false, isRunning: true, onSequence: true, report: { state: 'idle', since: T(14, 0), background: false, at: NOW - 2000 }, ...more })
const entry = (id, more = {}) => ({ id, rank: 2, keptFor: null, keptUntil: null, pinned: null, ...more })
const mark = (chat, lastStep, more = {}) => ({ chat, lastStep, at: T(14, 19), by: 'person', origin: 'limit', appSession: null, filed: null, ...more })
const leaving = (...marks) => ({ marks, broken: null })

/** A step the go-live line gave back, as lineReturned writes it: no Owner, its Returned field, the builder's move into the line. */
const returned = (id, builder, more = {}) => step(id, 'refined', { Returned: 'refused: the gate fails', ...more }, { History: [`- 2026-11-30 14:00 ${builder}: in progress → in line`, '- 2026-11-30 14:20 server: in line → refined (returned by the go-live line)'] })

/** B1601 in review, its failed result check made fix B1650 (a fix ROUND); B1651 a Send back fix of it (not a round). */
const reviewed = () => [
  step('B1601', 'review', { Owner: 'Worker 9' }, { History: ['- 2026-11-30 14:40 server: result check failed: 2 of 3 points pass; fix B1650 for Worker 9'] }),
  step('B1650', 'refined', { 'Fix of': 'B1601', Priority: 'fix' }),
  step('B1651', 'refined', { 'Fix of': 'B1601', Priority: 'fix' }, { History: ['- 2026-11-30 15:00 person: made by your Send back in Q7'] }),
]

test('leaving.json: no file is no marks; a broken file is no "no marks" but a why; the text round-trips', () => {
  assert.deepEqual(parseLeaving(null), { marks: [], broken: null })
  assert.match(parseLeaving('{nope').broken, /no JSON/)
  assert.match(parseLeaving('{"marks":5}').broken, /no list of marks/)
  const one = mark('Worker 9', 'B1601')
  assert.deepEqual(parseLeaving(leavingText([one])).marks, [one])
})

test('markOf finds a mark by the plain name, prefix or not', () => {
  const record = leaving(mark('Worker 9', 'B1601'))
  assert.equal(markOf(record, 'Team - worker 9', 'Team - ')?.lastStep, 'B1601')
  assert.equal(markOf(record, 'Worker 1'), null)
})

test('mayGet: its last step while it owns it, a fix round of it; never a Send back fix, another step, or anything once its removal is open', () => {
  const items = mapOf([...reviewed(), step('B1700', 'refined'), step('B1702', 'refined', { Pinned: 'Worker 9' })])
  const m = mark('Worker 9', 'B1601')
  assert.equal(isCheckFix(items.get('B1650'), items), true)
  assert.equal(isCheckFix(items.get('B1651'), items), false)
  assert.equal(mayGet(m, items.get('B1601'), items), true)
  assert.equal(mayGet(m, items.get('B1650'), items), true)
  assert.equal(mayGet(m, items.get('B1651'), items), false, 'a Send back fix goes to any worker')
  assert.equal(mayGet(m, items.get('B1700'), items), false)
  assert.equal(mayGet(m, items.get('B1702'), items), false, 'never a pin')
  assert.equal(mayGet(m, items.get('B1650'), items, { removalOpen: true }), false, 'nothing once the remove word is filed')
  assert.equal(mayGet(null, items.get('B1700'), items), true, 'a worker not marked may get anything')
  // A give-back ends the claim: the step's Owner is gone.
  const back = mapOf([step('B1601', 'refined')])
  assert.equal(mayGet(m, back.get('B1601'), back), false)
})

test('leaveDue: not while it holds the step or a round is open; due once done, dropped, or no longer its', () => {
  const m = mark('Worker 9', 'B1601')
  assert.equal(leaveDue(m, mapOf([step('B1601', 'in progress', { Owner: 'Worker 9' })])).due, false)
  assert.equal(leaveDue(m, mapOf([step('B1601', 'in line', { Owner: 'Worker 9' })])).due, false)
  assert.equal(leaveDue(m, mapOf(reviewed())).due, false, 'its fix round B1650 is open')
  assert.equal(leaveDue(m, mapOf([step('B1601', 'done', { Owner: 'Worker 9' })])).due, true)
  assert.equal(leaveDue(m, mapOf([step('B1601', 'dropped', { Owner: 'Worker 9' })])).due, true)
  assert.equal(leaveDue(m, mapOf([step('B1601', 'refined')])).due, true, 'given back by the timers: it has none left')
  assert.equal(leaveDue(m, mapOf([step('B1601', 'in progress', { Owner: 'Worker 3' })])).due, true, 'moved to another worker')
  // A Send back fix taken by another worker keeps nobody: only the rounds mayGet allows count.
  const sendBack = mapOf([step('B1601', 'done', { Owner: 'Worker 9' }), step('B1651', 'in progress', { 'Fix of': 'B1601', Owner: 'Worker 3' }, { History: ['- 2026-11-30 15:00 person: made by your Send back in Q7'] })])
  assert.equal(leaveDue(m, sendBack).due, true)
})

test('lastStepAt: the step it holds, else in the go-live line; none for an idle worker', () => {
  assert.equal(lastStepAt(mapOf([step('B1601', 'in progress', { Owner: 'Worker 9' }), step('B1500', 'done', { Owner: 'Worker 9' })]), 'Worker 9'), 'B1601')
  assert.equal(lastStepAt(mapOf([step('B1602', 'in line', { Owner: 'Worker 9' })]), 'Worker 9'), 'B1602')
  assert.equal(lastStepAt(mapOf([step('B1500', 'done', { Owner: 'Worker 9' })]), 'Worker 9'), null)
})

test('keptForLeaving: its returned step is kept for it unless it can\'t be woken; a follow-up naming it is lifted; a stale keep goes', () => {
  const items = mapOf([returned('B1601', 'Worker 9'), step('B1700', 'refined')])
  const lanes = [lane('Worker 9'), lane('Worker 1')]
  const ready = [entry('B1601', { rank: -2 }), entry('B1700', { keptFor: 'Worker 9', prefers: 'Worker 9' })]
  const kept = keptForLeaving(ready, { leaving: leaving(mark('Worker 9', 'B1601')), lanes, items })
  assert.deepEqual(kept.map(one => [one.id, one.keptFor, one.leaving === true]), [['B1601', 'Worker 9', true], ['B1700', null, false]])
  assert.equal(kept[1].prefers, null)
  const off = keptForLeaving(ready, { leaving: leaving(mark('Worker 9', 'B1601')), lanes, items, unwakeable: new Set(['Worker 9']) })
  assert.equal(off[0].keptFor, null, 'one it can\'t wake: any worker takes it')
  assert.equal(keptForLeaving(kept, { leaving: leaving(), lanes, items })[0].keptFor, null, 'an Undo lifts the keep')
})

test('match bars a leaving worker from all but its own steps; idleWorkers and nobodyMay leave it out', () => {
  const items = mapOf([...reviewed(), step('B1700', 'refined')])
  const marks = leaving(mark('Worker 9', 'B1601'))
  const w9 = lane('Worker 9')
  assert.deepEqual(match({ ready: [entry('B1700')], idle: [w9], items, leaving: marks }), [])
  assert.deepEqual(match({ ready: [entry('B1650')], idle: [w9], items, leaving: marks }).map(one => one.chat), ['Worker 9'])
  assert.deepEqual(match({ ready: [entry('B1651')], idle: [w9], items, leaving: marks }), [], 'a Send back fix is not its')
  assert.deepEqual(idleWorkers([w9, lane('Worker 1')], { items, leaving: marks }).map(one => one.name), ['Worker 1'])
  assert.deepEqual(idleWorkers([lane('Worker 2', { removal: { isOpen: true } })], { items }), [], 'a removal under way takes nothing new either')
  assert.equal(takesNothing(w9, marks), true)
  // A check only Worker 9 could do (Worker 1 built its step): Worker 9 leaves, so no worker may do it: nobodyMay names it.
  const qa = mapOf([step('B1800', 'refined', { Checks: 'B1601', 'Not by': 'Worker 1' })])
  const found = nobodyMay({ ready: [entry('B1800', { notBy: ['Worker 1'] })], lanes: [lane('Worker 1'), w9], maxWorkers: 2, items: qa, leaving: marks })
  assert.deepEqual(found.map(one => [one.id, one.workers]), [['B1800', ['Worker 1']]], 'a leaving worker is no usable checker')
})

test('the real case: limit 10 to 6, Workers 7-10 marked, a ready step goes to others, none starts; W9 off gets its fix round back at the limit', () => {
  const names = Array.from({ length: 10 }, (_, at) => `Worker ${at + 1}`)
  const held = names.slice(6).map((name, at) => step(`B${1600 + at}`, 'in line', { Owner: name }))
  const items = mapOf([...held, step('B1700', 'refined'), step('B1701', 'refined')])
  const marks = leaving(...names.slice(6).map((name, at) => mark(name, `B${1600 + at}`)))
  const lanes = names.map(name => lane(name))
  // Workers 1-6 busy, 7-10 free but leaving: nobody idle, and no start (ten places taken, limit 6).
  const busy = lanes.map((one, at) => (at < 6 ? { ...one, report: { ...one.report, state: 'busy' } } : one))
  const idle = idleWorkers(busy, { items, leaving: marks })
  assert.deepEqual(idle, [])
  assert.equal(workerStart({ ready: [entry('B1700'), entry('B1701')], idle, lanes: busy, maxWorkers: 6, items, now: NOW, leaving: marks }), null)
  // Worker 9's step failed its check: its fix round comes back while Worker 9 is off; at the limit it is started for it, no spawn.
  const failed = mapOf([
    step('B1602', 'review', { Owner: 'Worker 9' }, { History: ['- 2026-11-30 14:40 server: result check failed: 2 of 3 points pass; fix B1660 for Worker 9'] }),
    step('B1660', 'refined', { 'Fix of': 'B1602', Priority: 'fix' }),
  ])
  const w9off = busy.map(one => (one.name === 'Worker 9' ? { ...one, state: 'off', isRunning: false } : one))
  const ready = keptForLeaving([entry('B1660', { rank: -0.5 })], { leaving: marks, lanes: w9off, items: failed })
  assert.equal(ready[0].keptFor, 'Worker 9')
  assert.deepEqual(workerStart({ ready, idle: [], lanes: w9off, maxWorkers: 6, items: failed, now: NOW, leaving: marks }), { start: 'Worker 9', pinned: 'B1660' })
})

test('decide: a leaving worker is FREE with "leaves after B<n>" and gets no new step; its own fix round it gets', () => {
  const items = mapOf([...reviewed().map(one => (one.head.get('Id') === 'B1601' ? step('B1601', 'done', { Owner: 'Worker 9' }) : one)), step('B1700', 'refined')])
  const worker = lane('Worker 9', { mod: '0.40.0' })
  const marks = leaving(mark('Worker 9', 'B1601'))
  const base = { worker, items, prefix: '', now: NOW, event: { kind: 'turn-ended', since: NOW - MIN }, leaving: marks, lanes: [worker] }
  const none = decide({ ...base, ready: [entry('B1700')] })
  assert.equal(none.state, 'free')
  assert.match(none.why, /leaves after B1601/)
  assert.equal(none.give, null)
  // A broken leaving.json gives nothing to anyone.
  const broken = decide({ ...base, worker: lane('Worker 1', { mod: '0.40.0' }), leaving: { marks: [], broken: 'leaving.json is no JSON' }, ready: [entry('B1700')] })
  assert.equal(broken.give, null)
})

test('a peer that leaves never wins a step; the deciding worker takes it', () => {
  // Without the bar the peer, on the step's model, would win it (B1160): the deciding worker runs another.
  const items = mapOf([step('B1700', 'refined')])
  const worker = lane('Worker 1', { mod: '0.40.0', model: 'claude-opus-5-5' })
  const peer = { ...lane('Worker 9', { model: 'claude-sonnet-5-5' }), envelopes: [] }
  const without = decide({ worker, peers: [peer], items, prefix: '', now: NOW, event: { kind: 'turn-ended', since: NOW - MIN }, lanes: [worker, peer], ready: [entry('B1700')] })
  assert.equal(without.give, null, 'the control: the peer wins it when it does not leave')
  const got = decide({ worker, peers: [peer], items, prefix: '', now: NOW, event: { kind: 'turn-ended', since: NOW - MIN }, leaving: leaving(mark('Worker 9', 'B1601')), lanes: [worker, peer], ready: [entry('B1700')] })
  assert.equal(got.give, 'B1700')
})

test('stopStep: a remove needs a worker at rest: since the word, or still in the rest stamped on it; background work or an old report waits', () => {
  const word = { command: 'remove', at: T(14, 20) }
  const resting = lane('Worker 9', { report: { state: 'idle', since: T(14, 0), background: false, at: NOW - 2000 } })
  assert.equal(stopStep(word, resting, NOW), 'wait', 'rested before the word, no stamp')
  assert.equal(stopStep({ ...word, restSince: T(14, 0) }, resting, NOW), 'remove', 'the leave filed at rest')
  assert.equal(stopStep(word, lane('W', { report: { state: 'idle', since: T(14, 25), background: true, at: NOW - 2000 } }), NOW), 'wait', 'background work')
  assert.equal(stopStep(word, lane('W', { report: { state: 'idle', since: T(14, 25), background: false, at: NOW - 2000 } }), NOW), 'remove')
  assert.equal(stopStep(word, lane('W', { report: { state: 'asking', since: T(14, 25), at: NOW - 2000 } }), NOW), 'wait', 'an open question is no rest')
  assert.equal(stopStep(word, lane('W', { report: { state: 'idle', since: T(14, 25), background: false, at: NOW - 5 * MIN } }), NOW), 'wait', 'a stale report')
  assert.equal(stopStep(word, lane('W', { isRunning: false }), NOW), 'remove')
  assert.equal(atRest(lane('W', { report: { state: 'idle', since: T(14, 25), background: false, at: NOW - 2000, compacting: NOW - 1000 } }), NOW), null, 'compacting')
})

test('fileDue: files once due and at rest, not in the start window, not under a hold, not while a removal is open, not again at once', () => {
  const items = mapOf([step('B1601', 'done', { Owner: 'Worker 9' })])
  const m = mark('Worker 9', 'B1601')
  const w9 = lane('Worker 9')
  const rest = { since: T(14, 0) }
  const at = { items, now: NOW, startedAt: NOW - 10 * MIN, rest }
  assert.deepEqual(fileDue(m, w9, at), { file: true, restSince: T(14, 0), why: 'B1601 is done' })
  assert.equal(fileDue(m, w9, { ...at, startedAt: NOW - MIN }).file, false)
  assert.equal(fileDue(m, w9, { ...at, holding: true }).file, false)
  assert.equal(fileDue(m, { ...w9, removal: { isOpen: true } }, at).file, false)
  assert.equal(fileDue(m, w9, { ...at, rest: null }).file, false, 'its turn runs')
  const ended = [{ command: 'remove', about: 'Worker 9', state: 'failed', at: NOW - 6 * MIN, failedAt: NOW - 5 * MIN }]
  assert.equal(fileDue(m, w9, { ...at, sent: ended }).file, false, 'a word that ended just now: no second at once')
  assert.equal(fileDue(m, w9, { ...at, sent: ended, now: NOW + 20 * MIN }).file, true, 'filed again after the cool-down')
  assert.equal(fileDue(m, w9, { ...at, items: mapOf([step('B1601', 'in progress', { Owner: 'Worker 9' })]) }).file, false)
})

test('hasLeft and isVoided: only positive evidence ends a mark', () => {
  const m = mark('Worker 9', 'B1601', { appSession: 'local_a' })
  assert.equal(hasLeft(m, undefined, []), false, 'a lane merely missing')
  assert.equal(hasLeft(m, lane('Worker 9', { removedAt: NOW }), []), true)
  assert.equal(hasLeft(m, undefined, [{ command: 'remove', about: 'Worker 9', state: 'delivered', at: NOW }]), true)
  assert.equal(hasLeft(m, undefined, [{ command: 'remove', about: 'Worker 9', state: 'delivered', at: NOW, why: 'carried out by code: Worker 9 is not on the board' }]), false)
  // The lane's OWN app chat id (its report, listed), never the title's.
  const other = lane('Worker 9', { appSession: 'local_title', own: { by: 'report', appSession: 'local_b', isListed: true, isShown: true } })
  const owned = mapOf([step('B1601', 'in progress', { Owner: 'Worker 9' })])
  assert.equal(isVoided(m, other, owned), false, 'its step still open: the name owns it')
  assert.equal(isVoided(m, other, mapOf([step('B1601', 'done', { Owner: 'Worker 9' })])), true, 'its last step ended: a new chat of the name')
  assert.equal(isVoided(m, other, mapOf([step('B1601', 'done', { Owner: 'Worker 3' })])), true)
  assert.equal(isVoided(m, lane('Worker 9', { appSession: 'local_b' }), mapOf([step('B1601', 'done', { Owner: 'Worker 9' })])), false, 'the title\'s id is no proof')
  assert.equal(isVoided(m, { ...other, own: { ...other.own, appSession: 'local_a' } }, mapOf([step('B1601', 'done', { Owner: 'Worker 9' })])), false, 'the same chat')
})

test('countsOf: a leaving worker is not counted free', () => {
  const counts = countsOf([{ status: 'Free', leaving: { lastStep: 'B1601' } }, { status: 'Free' }])
  assert.equal(counts.free, 1)
  assert.equal(counts.leaving, 1)
})

test('decide: a step kept for a leaving worker (its returned step) is not given to another free worker while it can be woken', () => {
  const items = mapOf([returned('B1601', 'Worker 9')])
  const worker = lane('Worker 1', { mod: '0.40.0' })
  const w9 = lane('Worker 9', { report: { state: 'busy', since: NOW - MIN, at: NOW - 2000 } })
  const facts = { worker, items, prefix: '', now: NOW, event: { kind: 'turn-ended', since: NOW - MIN }, leaving: leaving(mark('Worker 9', 'B1601')), lanes: [worker, w9], ready: [entry('B1601', { rank: -2 })] }
  assert.equal(decide(facts).give, null)
  assert.equal(decide({ ...facts, unwakeable: new Set(['Worker 9']) }).give, 'B1601', 'one it can\'t wake: the next worker takes it')
})

test('reconcile: a broken leaving.json holds the hand-out; a leaving worker off is started for its own kept step at the limit', async () => {
  const { reconcile } = await import('../../src/work/reconcile.mjs')
  const { DEFAULT_FLOW } = await import('../../src/work/flow.mjs')
  const items = mapOf([returned('B1601', 'Worker 9', { Activity: 'Board' })])
  const lanes = [lane('Worker 1', { report: { state: 'busy', since: NOW - MIN, at: NOW - 2000 } }), lane('Worker 9', { state: 'off', isRunning: false })]
  const base = { store: { items, problems: [], pause: null, flow: DEFAULT_FLOW }, lanes, now: NOW, settings: { maxWorkers: 2 } }
  assert.equal(reconcile({ ...base, store: { ...base.store, leaving: { marks: [], broken: 'leaving.json is no JSON' } } }).handOutHeld, true)
  const marked = reconcile({ ...base, store: { ...base.store, leaving: leaving(mark('Worker 9', 'B1601')) } })
  assert.equal(marked.handOutHeld, false)
  assert.deepEqual(marked.start, { start: 'Worker 9', pinned: 'B1601' })
})
