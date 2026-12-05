// B1651 (2026-12-01): in the person's pause a chat with only a command in the background keeps the state "working", and its line the
// Paused mark (B1646, `paused: true`). B793's agreed point: "paused, Suspended, asleep, not running, waiting for the person and board-off
// time count for nothing". So a line with the mark is no worked time, in both counts of src/history.mjs (`taskFacts` and
// `notWorkedBetween`, which `notWorkedCounter` and `notWorkedSince` use); a turn or a helper that really works in the pause has no mark
// (its status is Working) and still counts. Lines without the mark count as before. It fails when a step's time left runs down in a pause.

import assert from 'node:assert/strict'
import test from 'node:test'

import { isWorkedLine, notWorkedBetween, notWorkedSince, taskFacts } from '../src/history.mjs'

const MIN = 60_000
const at = (hour, minute) => new Date(2026, 10, 29, hour, minute).getTime()
const TASK = 'B1 Archer'
const line = (time, state = 'working', more = {}) => ({ at: time, chat: 'Units', state, task: TASK, step: 1, steps: 4, leftMs: 60 * MIN, estimateAt: at(17, 41), startedAt: at(17, 41), source: 'step', by: null, ...more })
/** The line B1646's look adds when only the mark changes: the line before at its new time. */
const mark = (before, time, isOn) => ({ ...before, at: time, ...(isOn ? { paused: true } : {}), markOnly: true })
const worked = (lines, now) => taskFacts(lines, 'Units', TASK, now).workedMs
const notWorked = (lines, from, to, aliveAt = null) => notWorkedBetween(lines, 'Units', to, aliveAt)(from, to)

// The case of the step: working since 17:41, the press at 18:11, the resume at 18:35; only a command runs in between.
const start = line(at(17, 41))
const pausedOnly = [start, mark(start, at(18, 11), true), mark(start, at(18, 35), false)]

test('a pause with only a command running: its 24 minutes are not worked, in both counts', () => {
  assert.equal(notWorked(pausedOnly, at(18, 11), at(18, 35)), 24 * MIN)
  assert.equal(notWorked(pausedOnly, at(17, 41), at(18, 45)), 24 * MIN)
  assert.equal(worked(pausedOnly, at(18, 35)), 30 * MIN)
  assert.equal(worked(pausedOnly, at(18, 45)), 40 * MIN)
  assert.equal(notWorkedSince(pausedOnly, 'Units', at(17, 41), at(18, 45)), 24 * MIN)
  // The same as a chat that had nothing running in the pause (its state not working): the case the person's screenshot was about.
  const nothing = [start, line(at(18, 11), 'suspended'), line(at(18, 35))]
  assert.equal(notWorked(nothing, at(17, 41), at(18, 45)), 24 * MIN)
  assert.equal(worked(nothing, at(18, 45)), 40 * MIN)
})

test('in the middle of the pause and with no resume yet the pause counts for nothing up to now', () => {
  const open = pausedOnly.slice(0, 2)
  for (const minute of [12, 20, 34, 59]) {
    assert.equal(worked(open, at(18, minute)), 30 * MIN, `18:${minute}`)
    assert.equal(notWorked(open, at(17, 41), at(18, minute)), (minute - 11) * MIN, `18:${minute}`)
  }
})

test('paused, working, paused again: only the middle counts (a turn a command\'s end started, or one that ran on after the press)', () => {
  // A turn in the pause: its status is Working, so its line has no mark; the kept state stays "working" all along.
  const turn = [start, mark(start, at(18, 11), true), mark(start, at(18, 20), false), mark(start, at(18, 30), true), mark(start, at(18, 35), false)]
  assert.equal(worked(turn, at(18, 35)), (30 + 10) * MIN)
  assert.equal(notWorked(turn, at(18, 11), at(18, 35)), 14 * MIN)
  // A turn that ran on after the press: no mark until it ended at 18:20.
  const ranOn = [start, mark(start, at(18, 20), true), mark(start, at(18, 35), false)]
  assert.equal(worked(ranOn, at(18, 35)), 39 * MIN)
  assert.equal(notWorked(ranOn, at(18, 11), at(18, 35)), 15 * MIN)
})

test('a helper or background work of an unknown kind has no mark and stays worked time', () => {
  // B1646: their row says Working, so the look writes no mark for them: the lines are those of no pause at all.
  const helper = [start]
  assert.equal(worked(helper, at(18, 35)), 54 * MIN)
  assert.equal(notWorked(helper, at(18, 11), at(18, 35)), 0)
  // Beside a chat that is Paused in the same pause: the pause's times say nothing, only each chat's own mark does.
  const other = { ...start, chat: 'Other' }
  const beside = [start, other, mark(other, at(18, 11), true), mark(other, at(18, 35), false)]
  assert.equal(worked(beside, at(18, 35)), 54 * MIN)
  assert.equal(notWorked(beside, at(18, 11), at(18, 35)), 0)
  assert.equal(notWorkedBetween(beside, 'Other', at(18, 45))(at(18, 11), at(18, 35)), 24 * MIN)
})

test('a second pause counts for nothing too; the time between the two counts', () => {
  const two = [...pausedOnly, mark(start, at(20, 20), true), mark(start, at(20, 40), false)]
  assert.equal(notWorked(two, at(17, 41), at(21, 0)), (24 + 20) * MIN)
  assert.equal(worked(two, at(21, 0)), (199 - 44) * MIN)
})

test('a board restart in the pause: the gap counts for nothing as ever, and the mark after it too', () => {
  // The board went off at 18:20 and came back at 18:30; after a gap the chat is kept afresh, still with the mark.
  const restarted = [start, mark(start, at(18, 11), true), { at: at(18, 20), gap: true }, { ...line(at(18, 30)), paused: true }, mark(start, at(18, 35), false)]
  assert.equal(notWorked(restarted, at(18, 11), at(18, 35)), 24 * MIN)
  assert.equal(worked(restarted, at(18, 45)), 40 * MIN)
  // A gap still open (alive.json's age) in the pause: off, and before it paused.
  const open = pausedOnly.slice(0, 2)
  assert.equal(notWorked(open, at(17, 41), at(18, 40), at(18, 25)), 29 * MIN)
})

test('which lines are worked time: working without the mark; any line with the mark, or another state, is not', () => {
  assert.equal(isWorkedLine(line(0)), true)
  assert.equal(isWorkedLine(mark(line(0), MIN, false)), true)
  assert.equal(isWorkedLine({ ...line(0), paused: true }), false)
  assert.equal(isWorkedLine(mark(line(0), MIN, true)), false)
  // Only `paused: true` is the mark: no other value, and no other field, reads as Paused.
  for (const more of [{ paused: false }, { paused: 'true' }, { paused: 1 }, { markOnly: true }, { status: 'Paused' }]) assert.equal(isWorkedLine(line(0, 'working', more)), true, JSON.stringify(more))
  for (const state of ['waiting', 'suspended', 'interrupted', 'free', 'off', 'asleep', 'unknown']) assert.equal(isWorkedLine(line(0, state)), false, state)
  assert.equal(isWorkedLine({ at: 0, gap: true }), false)
})

test('lines without a mark count as before: outside a pause nothing changes', () => {
  const plain = [start, line(at(18, 0), 'waiting'), line(at(18, 10)), { at: at(18, 20), gap: true }, line(at(18, 30)), line(at(18, 40), 'interrupted'), line(at(18, 50))]
  assert.equal(worked(plain, at(19, 0)), (19 + 10 + 10 + 10) * MIN)
  assert.equal(taskFacts(plain, 'Units', TASK, at(19, 0)).waitedMs, 10 * MIN)
  assert.equal(notWorked(plain, at(17, 41), at(19, 0)), (10 + 10 + 10) * MIN)
})

test('the wait for the person stays waited time with or without the mark; the mark takes nothing from it', () => {
  const waits = [start, line(at(18, 0), 'waiting'), mark(line(at(18, 0), 'waiting'), at(18, 11), true), line(at(18, 35))]
  const facts = taskFacts(waits, 'Units', TASK, at(18, 35))
  assert.equal(facts.waitedMs, 35 * MIN)
  assert.equal(facts.workedMs, 19 * MIN)
})
