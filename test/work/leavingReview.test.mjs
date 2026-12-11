// B1619, chat 1's early core review (.claude/plans/review-b1619-2026-12-11.md): each real finding as a test that fails on the code it
// found. Made-up samples, but the fixtures write what the board writes (the go-live line's return, the hand-over's take-back, a check's
// ask point that names its ask).

import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { workerStart } from '../../src/work/handOut.mjs'
import { parseItem } from '../../src/work/item.mjs'
import { keptForLeaving, leaveDue, leaveLateOf, mayGet, rowOf } from '../../src/work/leaving.mjs'
import { leavePass, leaveUndo } from '../../src/work/leavePass.mjs'
import { onlyPersonLeft } from '../../src/work/resultCheck.mjs'
import { workApi } from '../../src/work/api.mjs'
import { stamp } from '../../src/work/migrate.mjs'
import { readStore, writeStore } from '../../src/work/store.mjs'
import { checkSay } from '../../src/say.mjs'
import { stopStep } from '../../src/hands.mjs'

const MIN = 60_000
const NOW = new Date(2026, 10, 30, 16, 0).getTime()
const file = (head, sections = {}) => parseItem(`${Object.entries(head).map(([key, value]) => `${key}: ${value}`).join('\n')}\n${Object.entries(sections).map(([name, lines]) => `\n## ${name}\n${lines.join('\n')}\n`).join('')}`)
const step = (id, state, more = {}, sections = {}) => file({ Id: id, Kind: 'step', Title: `Task ${id}`, State: state, Since: '2026-11-30 15:00', ...(state === 'refined' ? { Refined: 'ready' } : {}), ...more }, sections)
const mapOf = items => new Map(items.map(item => [item.head.get('Id'), item]))
const mark = (chat, lastStep, more = {}) => ({ chat, lastStep, at: NOW - 60 * MIN, by: 'person', origin: 'button', appSession: null, filed: null, ...more })
const lane = (name, more = {}) => ({ name, state: 'free', isMain: false, isLeftover: false, isRunning: true, onSequence: true, report: { state: 'idle', since: NOW - 10 * MIN, background: false, at: NOW - 2000 }, ...more })
const entry = (id, more = {}) => ({ id, rank: 2, keptFor: null, keptUntil: null, pinned: null, ...more })
const failedCheck = fix => [`- 2026-11-30 15:10 server: result check failed: 2 of 3 points pass; fix ${fix} for Worker 9`]

test('finding 1: a fix round taken back from the leaving worker (not taken in its turn) has moved away: not its, and the leave comes due', () => {
  const items = mapOf([
    step('B1601', 'review', { Owner: 'Worker 9' }, { History: failedCheck('B1650') }),
    step('B1650', 'refined', { 'Fix of': 'B1601', Priority: 'fix' }, { History: ['- 2026-11-30 15:20 server: queued → refined (taken back from Worker 9: did not take it in its turn)'] }),
  ])
  const m = mark('Worker 9', 'B1601')
  assert.equal(mayGet(m, items.get('B1650'), items), false)
  assert.deepEqual(leaveDue(m, items), { due: true, why: 'fix B1650 went to the list: it has none left' })
  // A person's pin wins over a keep.
  const kept = keptForLeaving([entry('B1601', { pinned: 'Worker 3', keptFor: 'Worker 3' })], { leaving: { marks: [m] }, lanes: [lane('Worker 9')], items: mapOf([step('B1601', 'in progress', { Owner: 'Worker 9' })]) })
  assert.equal(kept[0].keptFor, 'Worker 3')
})

test('finding 2: a step the go-live line returned (Owner cleared) is still its builder\'s last step, until it is taken back from it', () => {
  const line = ['- 2026-11-30 15:00 Worker 9: in progress → in line', '- 2026-11-30 15:20 server: in line → refined (returned by the go-live line)']
  const back = step('B1601', 'refined', { Returned: 'refused: the gate fails' }, { History: line })
  const m = mark('Worker 9', 'B1601')
  assert.equal(mayGet(m, back, mapOf([back])), true)
  assert.equal(leaveDue(m, mapOf([back])).due, false)
  const takenBack = step('B1601', 'refined', { Returned: 'refused: the gate fails' }, { History: [...line, '- 2026-11-30 15:30 server: queued → refined (taken back from Worker 9: did not take it in its turn)'] })
  assert.equal(leaveDue(m, mapOf([takenBack])).due, true)
})

test('finding 3: at the limit, a plain pin to an off worker never keeps a leaving worker from its own round', () => {
  const items = mapOf([step('B1640', 'refined', { Pinned: 'Worker 3' }), step('B1660', 'refined', { 'Fix of': 'B1602', Priority: 'fix' })])
  const lanes = [lane('Worker 1', { report: { state: 'busy', since: NOW, at: NOW } }), lane('Worker 3', { state: 'off', isRunning: false }), lane('Worker 9', { state: 'off', isRunning: false })]
  const ready = [entry('B1640', { pinned: 'Worker 3', keptFor: 'Worker 3', rank: -2 }), entry('B1660', { keptFor: 'Worker 9', leaving: true, rank: -0.5 })]
  assert.deepEqual(workerStart({ ready, lanes, maxWorkers: 3, items, now: NOW, leaving: { marks: [mark('Worker 9', 'B1602')] } }), { start: 'Worker 9', pinned: 'B1660' })
  // A plain pin never starts a leaving worker.
  assert.equal(workerStart({ ready: [entry('B1640', { pinned: 'Worker 9', keptFor: 'Worker 9' })], lanes, maxWorkers: 9, items, now: NOW, leaving: { marks: [mark('Worker 9', 'B1602')] } })?.start === 'Worker 9', false)
})

test('finding 5: not due while the chat holds another step', () => {
  const items = mapOf([step('B1601', 'done', { Owner: 'Worker 9' }), step('B1500', 'waiting on you', { Owner: 'Worker 9' })])
  assert.deepEqual(leaveDue(mark('Worker 9', 'B1601'), items), { due: false, why: 'B1500 is still its (waiting on you)' })
})

test('finding 8: the row says why the board has not filed it yet; past 30 min a Late under Needs your attention', () => {
  const items = mapOf([step('B1601', 'done', { Owner: 'Worker 9', Since: stamp(NOW - 40 * MIN) })])
  const m = mark('Worker 9', 'B1601', { at: NOW - 60 * MIN })
  const asking = { file: false, why: 'it asks you a question: it is removed once that is answered' }
  assert.deepEqual([rowOf(m, items, '', NOW, { file: asking }).waits, rowOf(m, items, '', NOW, { file: asking }).filing], [asking.why, false])
  assert.equal(rowOf(m, items, '', NOW, { file: { file: true, why: 'B1601 is done' } }).filing, true)
  const late = leaveLateOf(m, lane('Worker 9'), { items, file: asking, now: NOW })
  assert.equal(late.kind, 'leave')
  assert.match(late.text, /asks you a question/)
  assert.equal(leaveLateOf(m, lane('Worker 9'), { items, file: asking, now: NOW - 15 * MIN }), null, 'not before 30 minutes')
})

test('onlyPersonLeft: an answer to an ask point that names its ask is the person\'s; one still being filed is not', () => {
  const B = asks => file({ Id: 'B1091', Kind: 'step', Title: 'Fix', State: 'review', Owner: 'Worker 9', Goal: 'G60', Since: '2026-11-09 15:02' }, {
    'What we build': ['- the bridges read as bridges'],
    History: ['- 2026-11-09 15:02 Worker 9: in progress → review', '- 2026-11-09 15:02 server: check passed with warnings: work in the game; branch gone; worktree gone; result named', '- 2026-11-09 15:05 Worker 1: result check waits for you: 1 of 8 points pass; 7 for you to judge'],
    Checked: ['Evidence: none', ...asks.map(one => `- ${one}`)],
  })
  const q = file({ Id: 'Q712', Kind: 'ask', Title: 'Where?', State: 'open', Of: 'G60', Since: '2026-11-09 15:10', Filed: String(new Date(2026, 10, 9, 15, 10).getTime()) })
  const at = new Date(2026, 10, 9, 15, 20).getTime()
  const named = mapOf([B(['ask: the bridges read as bridges (Q712)']), q])
  assert.equal(onlyPersonLeft(named.get('B1091'), named, null, at), true)
  const filing = mapOf([B(['ask: the bridges read as bridges'])])
  assert.equal(onlyPersonLeft(filing.get('B1091'), filing, null, at), false)
})

test('finding 7: the remove word carries no rest from the request; the leave word names why it leaves', () => {
  const state = { restart: { main: 'Main' }, chats: [{ name: 'Main', state: 'free', isLeftover: false, isMain: true }, { name: 'Worker 9', state: 'free', isLeftover: false, isMain: false, queue: [] }] }
  const said = checkSay({ to: 'Main', command: 'remove', chat: 'Worker 9', sure: true, restSince: 1, leave: { lastStep: 'B1601', origin: 'limit', why: 'B1601 is no longer its: it has none left' } }, state, 4000)
  assert.equal(said.ok, true, said.why)
  assert.equal(said.message.restSince, undefined)
  assert.equal(said.message.leave, true)
  assert.match(said.message.text, /Why: B1601 is no longer its: it has none left \(more workers than "Workers at most"\)/)
  const done = checkSay({ to: 'Main', command: 'remove', chat: 'Worker 9', sure: true, leave: { lastStep: 'B1601', origin: 'button', why: 'B1601 is done' } }, state, 4000)
  assert.match(done.message.text, /Why: finished its last step B1601 \(Finish its task, then remove\)/)
  // Stamped by the server with the rest it sees, a hand removes the worker resting since before the word.
  assert.equal(stopStep({ ...said.message, at: NOW - MIN, restSince: NOW - 10 * MIN }, lane('Worker 9'), NOW), 'remove')
})

/** The leave pass's inputs: a store read, a state, an outbox and the board's say and work API, recorded. */
function passKit({ marks, items, lanes, outbox = [], owns = true, sayOk = true, filedChanged = true }) {
  const calls = { say: [], work: [], close: [] }
  return {
    calls,
    run: (now = NOW) => leavePass({
      read: { leaving: { marks, broken: null }, items }, state: { chatPrefix: '', chats: lanes, workers: { main: 'Main' }, pause: null }, sent: () => outbox,
      now, startedAt: now - 10 * MIN, unknownAfterMs: 30_000, ownsLoops: async () => owns,
      say: async body => (calls.say.push(body), sayOk ? { ok: true, message: { id: `w${calls.say.length}` } } : { ok: false, why: 'An earlier ask to remove this worker is still open.' }),
      work: async body => (calls.work.push(body), { ok: true, result: { changed: body.action === 'leave-filed' ? filedChanged : true } }),
      close: async (id, why) => (calls.close.push([id, why]), true),
    }),
  }
}

test('finding 11, the leave pass: files once due and at rest, never on absence, re-asks the loop lock, closes a word whose mark ended', async () => {
  const items = mapOf([step('B1601', 'done', { Owner: 'Worker 9' })])
  const m = mark('Worker 9', 'B1601')
  const filed = passKit({ marks: [m], items, lanes: [lane('Worker 9')] })
  assert.deepEqual(await filed.run(), { ended: [], filed: ['Worker 9'] })
  assert.deepEqual(filed.calls.say.map(one => [one.command, one.chat, one.leave.why]), [['remove', 'Worker 9', 'B1601 is done']])
  assert.deepEqual(filed.calls.work.map(one => one.action), ['leave-filed'])
  // A lane merely missing: nothing ends, nothing is filed.
  const absent = passKit({ marks: [m], items, lanes: [] })
  assert.deepEqual(await absent.run(), { ended: [], filed: [] })
  assert.deepEqual(absent.calls.work, [])
  // Another board holds the loops: nothing is filed.
  const other = passKit({ marks: [m], items, lanes: [lane('Worker 9')], owns: false })
  assert.deepEqual((await other.run()).filed, [])
  assert.deepEqual(other.calls.say, [])
  // A remove word about it delivered after the mark: the mark ends.
  const left = passKit({ marks: [m], items, lanes: [lane('Worker 9')], outbox: [{ id: 'r', command: 'remove', about: 'Worker 9', state: 'delivered', at: NOW - MIN }] })
  assert.deepEqual((await left.run()).ended, ['Worker 9'])
  // An Undo between the read and the word: the word is closed again.
  const undone = passKit({ marks: [m], items, lanes: [lane('Worker 9')], filedChanged: false })
  assert.deepEqual((await undone.run()).filed, [])
  assert.deepEqual(undone.calls.close.map(one => one[0]), ['w1'])
  // A refused say (a removal still open) files nothing.
  const refused = passKit({ marks: [m], items, lanes: [lane('Worker 9')], sayOk: false })
  assert.deepEqual((await refused.run()).filed, [])
})

test('finding 10, Undo: closes the leave words still waiting or failed, refuses while one is taken, ends the mark only after every close', async () => {
  const word = (id, state, more = {}) => ({ id, command: 'remove', about: 'Worker 9', leave: true, state, ...more })
  const run = async (outbox, closes = true) => {
    const closed = []
    let undone = false
    const answer = await leaveUndo({ chat: 'Worker 9', outbox, close: async id => (closed.push(id), closes), undo: async () => ((undone = true), { ok: true }) })
    return { answer, closed, undone }
  }
  const waiting = await run([word('a', 'waiting'), word('b', 'failed'), word('c', 'failed', { retriedAs: 'd' }), { ...word('e', 'waiting'), leave: undefined }])
  assert.deepEqual([waiting.closed, waiting.undone], [['a', 'b'], true])
  const taken = await run([word('a', 'taken')])
  assert.deepEqual([taken.answer.status, taken.undone], [409, false])
  const lost = await run([word('a', 'waiting')], false)
  assert.deepEqual([lost.answer.status, lost.undone], [409, false])
})

test('finding 4: leave-after puts a step given and pinned to it back unpinned', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'leaving-review-'))
  try {
    const item = (head, sections = {}) => ({ head: new Map(Object.entries(head)), sections: new Map(Object.entries(sections)), problem: null })
    const all = [
      item({ Id: 'B1601', Kind: 'step', Title: 'A', State: 'in progress', Activity: 'Garden', Owner: 'Worker 9', Since: stamp(NOW - 60 * MIN) }, { History: [`- ${stamp(NOW - 60 * MIN)} Partner: made`] }),
      item({ Id: 'B1702', Kind: 'step', Title: 'B', State: 'queued', Activity: 'Garden', Owner: 'Worker 9', Pinned: 'Worker 9', Since: stamp(NOW - 60 * MIN) }, { History: [`- ${stamp(NOW - 60 * MIN)} Partner: made`] }),
    ]
    await writeStore(dir, { items: new Map(all.map(one => [one.head.get('Id'), one])), activities: [{ name: 'Garden', isFocus: false, steps: ['B1601', 'B1702'], notes: [], loose: [] }] }, undefined, { now: NOW - 60 * MIN })
    const roles = { 'Worker 9': 'worker' }
    const done = await workApi({ action: 'leave-after', chat: 'Worker 9' }, { dir, now: NOW, prefix: '', roleOf: chat => roles[chat] ?? null, chats: Object.keys(roles), as: 'person' })
    assert.equal(done.ok, true, done.why)
    assert.deepEqual([done.result.back, done.result.unpinned], [['B1702'], ['B1702']])
    const b1702 = (await readStore(dir)).items.get('B1702')
    assert.deepEqual([b1702.head.get('State'), b1702.head.get('Pinned') ?? null], ['refined', null])
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
