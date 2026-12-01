// B1693: the one reading of a hold in words (wordsHold.mjs), for review-held and the repair old-hold: its words, who set it and since
// when, by the step's own "Waits for" without ids and its NEWEST "held:" line. Made-up steps and words.

import assert from 'node:assert/strict'
import test from 'node:test'

import { stamp } from '../../src/work/migrate.mjs'
import { isWordsHold, wordsHoldOf } from '../../src/work/wordsHold.mjs'

const NOW = new Date(2026, 11, 1, 10, 30).getTime()
const H = 3_600_000
const item = (head, history = []) => ({ head: new Map(Object.entries({ Id: 'B1', Kind: 'step', State: 'refined', ...head })), sections: new Map([['History', history]]) })
const line = (ms, words, who = 'Advisor') => `- ${stamp(NOW - ms)} ${who}: held: waits for ${words}`

test('its words, who set it and since when, by the newest "held:" line', () => {
  const step = item({ 'Waits for': 'a date' }, [line(9 * H, 'the old words'), `- ${stamp(NOW - 5 * H)} Main: no longer waits for: the old words`, line(2 * H, 'a date (checked 2026-12-01)', 'Main')])
  assert.deepEqual(wordsHoldOf(step), { words: 'a date', by: 'Main', since: NOW - 2 * H })
  assert.equal(isWordsHold(step), true)
  // A line with seconds reads too, and so does the person's own.
  const exact = item({ 'Waits for': 'a date' }, [`- 2026-12-01 08:00:30 person: held: waits for a date`])
  assert.deepEqual(wordsHoldOf(exact), { words: 'a date', by: 'person', since: new Date(2026, 11, 1, 8, 0, 30).getTime() })
})

test('B1682: the "held:" line of a chat whose name had ": " (History writes "Maps 2" for "Maps: 2") is read, with that name', () => {
  const step = item({ 'Waits for': 'a date' }, [line(H, 'a date', 'Maps 2')])
  assert.deepEqual(wordsHoldOf(step), { words: 'a date', by: 'Maps 2', since: NOW - H })
})

test('a hold with no "held:" line has no time: no wait on purpose', () => {
  const step = item({ 'Waits for': 'a date' })
  assert.equal(wordsHoldOf(step).by, null)
  assert.ok(Number.isNaN(wordsHoldOf(step).since))
  assert.equal(isWordsHold(step), false)
})

test('none: no "Waits for", words that name a step, a rethink hold', () => {
  assert.equal(wordsHoldOf(item({}, [line(H, 'a date')])), null)
  assert.equal(wordsHoldOf(item({ 'Waits for': 'B5' }, [line(H, 'a date')])), null)
  assert.equal(wordsHoldOf(item({ 'Waits for': 'the rethink of G1 "maps" (2026-11-28 10:00)' }, [line(H, 'a date')])), null)
  assert.equal(wordsHoldOf(item({ 'Waits for': 'a date; the rethink of G1 "maps" (2026-11-28 10:00)' }, [line(H, 'a date')])), null)
  assert.equal(wordsHoldOf(undefined), null)
})

test('only on a new, refined or queued step', () => {
  for (const State of ['new', 'refined', 'queued']) assert.equal(isWordsHold(item({ State, 'Waits for': 'a date' }, [line(H, 'a date')])), true, State)
  for (const State of ['taken', 'in progress', 'waiting on you', 'review', 'done', 'dropped']) assert.equal(wordsHoldOf(item({ State, 'Waits for': 'a date' }, [line(H, 'a date')])), null, State)
})
