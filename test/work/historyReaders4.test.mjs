// B1854 (chat 1's follow-up to B1715): the last two step readers with a pattern of their own now read through reportLines.mjs, and the
// board's own take FOR a chat ("server: queued → taken (for X)") is X's take. A must-match and a must-not-match case per reader, and what
// the board then does. Made-up names only.

import assert from 'node:assert/strict'
import test from 'node:test'

import { WATCH_RULES, switchOf } from '../../src/supervisor/rules/watch.mjs'
import { lineBuilderOf } from '../../src/work/goliveLine.mjs'
import { notOfferedAgain } from '../../src/work/handover.mjs'
import { givenBackFrom } from '../../src/work/holderTimers.mjs'
import { stamp } from '../../src/work/migrate.mjs'
import { queuedTakeOf } from '../../src/work/reportLines.mjs'
import { MIN, NOW, ago, freeLines, line, mapOf, step } from './historyLines.mjs'

const X = 'Digger'
const GIVE_BACK = `queued → refined (taken back from ${X}: did not take it in its turn)`
const lane = { name: X, model: 'claude-sonnet-5-5', effort: 'medium' }
const view = { now: NOW, settings: { switchMinutes: 10 }, gaps: [], pause: null, limits: {} }
const takenAt = history => switchOf(lane, step('B1', 'in progress', { Owner: X, Since: stamp(ago(500)) }, history), view).takenAt

// -- queuedTakeOf: the board's take for a chat is that chat's -----------------------------------------------------------------------------

test('queuedTakeOf: the board\'s take for X is X\'s; a chat\'s own take is its own; any other take by the board stays the server\'s', () => {
  assert.equal(queuedTakeOf(line(30, 'server', `queued → taken (for ${X})`)).who, X)
  assert.equal(queuedTakeOf(line(30, X, 'queued → taken')).who, X)
  assert.equal(queuedTakeOf(line(30, 'server', 'queued → taken')).who, 'server')
  assert.equal(queuedTakeOf(line(30, 'server', 'queued → in progress')).who, 'server')
  assert.equal(queuedTakeOf(line(30, 'server', `queued → taken (for ${X} (and more))`)).who, 'server')
})

test('queuedTakeOf: "(for X)" in a chat\'s line stays that chat\'s; in a checkpoint, a plan or a why it is none', () => {
  assert.equal(queuedTakeOf(line(30, 'Spare', `queued → taken (for ${X})`)).who, 'Spare')
  for (const { kind, line: one } of freeLines([`queued → taken (for ${X})`, 'queued → taken', 'queued → in progress'], 30, 'server')) assert.equal(queuedTakeOf(one), null, `${kind}: ${one}`)
  for (const { kind, line: one } of freeLines([`queued → taken (for ${X})`], 30, 'Spare')) assert.equal(queuedTakeOf(one), null, `${kind}: ${one}`)
})

// -- what the board does with it ----------------------------------------------------------------------------------------------------

test('a task taken back from X, then the board takes another step for X: the first is offered to X again', () => {
  const back = step('B12', 'refined', {}, [line(60, 'server', GIVE_BACK)])
  assert.deepEqual([...notOfferedAgain(mapOf(back), X)], ['B12'])
  const other = step('B14', 'in progress', { Owner: X }, [line(30, 'server', `queued → taken (for ${X})`)])
  assert.deepEqual([...notOfferedAgain(mapOf(back, other), X)], [])
  // A take for another chat does not free it for X; and the same words as a chat's own line or a why neither.
  const forOther = step('B14', 'in progress', { Owner: 'Spare' }, [line(30, 'server', 'queued → taken (for Spare)')])
  assert.deepEqual([...notOfferedAgain(mapOf(back, forOther), X)], ['B12'])
  const quoted = step('B14', 'in progress', { Owner: 'Spare' }, [line(30, 'Spare', `checkpoint none · queued → taken (for ${X})`), line(20, 'server', `in progress → waiting on you (queued → taken (for ${X}))`)])
  assert.deepEqual([...notOfferedAgain(mapOf(back, quoted), X)], ['B12'])
})

test('a give-back from X, then a board take for X: "did not resume" leaves X\'s lane; a take for another chat does not', () => {
  const given = step('B12', 'refined', {}, [line(60, 'server', `in progress → refined (given back by the board: ${X} did not resume it (asked 10:00))`)])
  assert.equal(givenBackFrom(mapOf(given), X).length, 1)
  const took = step('B14', 'in progress', { Owner: X }, [line(30, 'server', `queued → taken (for ${X})`)])
  assert.deepEqual(givenBackFrom(mapOf(given, took), X), [])
  const forOther = step('B14', 'in progress', { Owner: 'Spare' }, [line(30, 'server', 'queued → taken (for Spare)')])
  assert.equal(givenBackFrom(mapOf(given, forOther), X).length, 1)
})

// -- watch.mjs takenAtOf (the effort-mismatch alarm's clock) ------------------------------------------------------------------------------

test('takenAtOf: the newest take from the queue, with seconds, by any writer; none falls back to the row\'s Since', () => {
  assert.equal(takenAt([line(100, X, 'queued → taken')]), ago(100))
  assert.equal(takenAt([line(100, X, 'queued → taken'), line(90, X, 'taken → in progress'), line(50, 'server', `queued → taken (for ${X})`)]), ago(50))
  assert.equal(takenAt([line(100, X, 'queued → in progress')]), ago(100))
  assert.equal(takenAt([]), ago(500))
})

test('a History line with seconds is read as one without: the take, the move and the writer (one time rule for every moveOf reader)', () => {
  const secs = (minutes, who, words) => `${line(minutes, who, words).replace(/^(- \S+ \d\d:\d\d) /, '$1:15 ')}`
  assert.match(secs(30, X, 'x'), /:15 Digger: x$/)
  assert.equal(queuedTakeOf(secs(30, X, 'queued → taken')).who, X)
  assert.equal(queuedTakeOf(secs(30, 'server', `queued → taken (for ${X})`)).who, X)
  assert.equal(lineBuilderOf(step('B1', 'in line', {}, [secs(30, X, 'in progress → in line')])), X)
  assert.equal(takenAt([secs(100, X, 'queued → taken')]), ago(100) + 15_000)
})

test('takenAtOf: the words of a take in a checkpoint, a plan, a wait or a why move nothing (the old reader took any state before "→ taken")', () => {
  const real = [line(100, X, 'queued → taken')]
  for (const { kind, line: one } of freeLines(['queued → taken', 'refined → taken', 'queued → in progress'], 20, X)) assert.equal(takenAt([...real, one]), ago(100), `${kind}: ${one}`)
  // What the old pattern read: any one word before "→ taken", and anything after the new state.
  for (const words of ['refined → taken', 'review → taken', 'queued → taken, then more', 'queued → taken now', 'queued → in progress soon']) assert.equal(takenAt([line(100, X, 'queued → taken'), line(20, X, words)]), ago(100), words)
})

test('the effort-mismatch alarm counts from the real take, not from a quote of one', () => {
  const rule = WATCH_RULES.find(one => one.id === 'effort-mismatch')
  assert.ok(rule !== undefined)
  const late = history => switchOf(lane, step('B1', 'in progress', { Owner: X, Since: stamp(ago(500)) }, history), view)
  const some = late([line(100, X, 'queued → taken'), line(1, X, 'checkpoint none · queued → taken')])
  assert.equal(some.since, 100 * MIN)
})

// -- goliveLine.mjs lineBuilderOf ---------------------------------------------------------------------------------------------------

test('lineBuilderOf: the writer of the newest real move from in progress into the line', () => {
  const one = step('B1', 'in line', {}, [line(90, 'Spare', 'in progress → in line (go: ok)'), line(60, 'server', 'in line → in progress (returned)'), line(30, X, 'in progress → in line')])
  assert.equal(lineBuilderOf(one), X)
  assert.equal(lineBuilderOf(step('B1', 'in line', {}, [line(30, X, 'in progress → review')])), null)
  assert.equal(lineBuilderOf(step('B1', 'in line', {}, [line(30, 'Worker 3', 'in progress → in line')])), 'Worker 3')
})

test('lineBuilderOf: the same words in a checkpoint, a plan step, a wait or a why are none, and never a later builder', () => {
  const real = line(90, X, 'in progress → in line')
  for (const { kind, line: one } of freeLines(['in progress → in line', 'in progress → in line (go: now)'], 20, 'Spare')) assert.equal(lineBuilderOf(step('B1', 'in line', {}, [real, one])), X, `${kind}: ${one}`)
  assert.equal(lineBuilderOf(step('B1', 'in line', {}, [line(20, 'Spare', 'review → in line')])), null)
  assert.equal(lineBuilderOf(step('B1', 'in line', {}, [line(20, 'Spare', 'in progress → in line and more words')])), null)
})
