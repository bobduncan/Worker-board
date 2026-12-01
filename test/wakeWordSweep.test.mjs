// F92 (2026-12-01): the outbox sweep's rule for a wake word (B577: the main chat's word to wake a chat whose session a stop cut), pinned
// where the garden of test/wakeCarryBoard.test.mjs 'review 8' stands on it. The sweep (src/work/outboxSweep.mjs `whyClosed`, run by the
// deliver pass on every tick) keeps the word while a waiting word TO that chat is held by the stop (stopped.mjs `stoppedOf`), and closes it
// "no longer stopped" once no such word is held, or the chat began a turn after the stop. Without a held word the sweep closes it at its
// FIRST run, before any carry pass: that was the race the board test lost under load ("Not within 130 s: a carry word for the wake word").
// A made-up clock, no board: the sweep in its dry mode over a store that only lists its words.

import assert from 'node:assert/strict'
import test from 'node:test'

import { shownChats } from '../src/bridge.mjs'
import { isCarriedWord } from '../src/wakeCarry.mjs'
import { sweepOutbox } from '../src/work/outboxSweep.mjs'

const NOW = Date.parse('2026-12-01T10:00:00Z')
const MIN = 60_000
const WAKE_WORD = { id: 'wakeword0000001', at: NOW - MIN, to: 'Main', ask: null, step: null, title: null, version: null, verdict: null, command: 'wake', about: 'Worker 2', text: 'The worker board holds words for you: run work next', state: 'waiting' }
const HELD = { id: 'heldword0000001', at: NOW - 5 * MIN, to: 'Worker 2', ask: null, step: null, title: null, version: null, verdict: null, text: 'Go on.', state: 'waiting', stoppedAt: NOW - 4 * MIN }
const lane = (name, isRunning, turnAt = null) => ({ name, isRunning, isLeftover: false, session: `local_${name.toLowerCase().replace(' ', '')}`, turnAt, role: name === 'Main' ? 'main' : 'worker' })
const stateWith = (turnAt = null) => ({ chats: [lane('Main', true), lane('Worker 1', true), lane('Worker 2', false, turnAt)], chatPrefix: 'Game - ', pause: null })
const keep = { messageMs: 10 * MIN, answerMs: 72 * 3_600_000 }

/** The sweep's judgement of the words, dry (nothing written): `[{ id, state, why }]`. */
const sweep = (lines, state, now) => sweepOutbox({ dir: null, outbox: { outbox: () => lines }, state, now, keep, fs: {}, dry: true })
const closedOf = closed => closed.map(one => [one.id, one.state, one.why])

test('the garden of review 8 as it was: Worker 2 is shown and nothing it waits for is held, so the first sweep closes the wake word, whatever the clock; the carry pass carries only a waiting word', async () => {
  assert.deepEqual(shownChats(stateWith()).map(one => one.name), ['Main', 'Worker 1', 'Worker 2'])
  for (const after of [0, 1_000, 10_000, 5 * MIN]) {
    assert.deepEqual(closedOf(await sweep([WAKE_WORD], stateWith(), NOW + after)), [[WAKE_WORD.id, 'dropped', 'Worker 2 is no longer stopped']], `at start + ${after} ms`)
  }
  assert.equal(isCarriedWord(WAKE_WORD, NOW), true, 'while it waits, the carry pass makes the courier its word')
  assert.equal(isCarriedWord({ ...WAKE_WORD, state: 'dropped' }, NOW + 1_000), false, 'once the sweep closed it, nothing is carried')
})

test('the garden as the board writes a wake word (say.mjs wakeStoppedWords): a word to Worker 2 held by the stop keeps the wake word through every sweep', async () => {
  const lines = [{ ...WAKE_WORD, stoppedAt: HELD.stoppedAt }, HELD]
  for (const after of [0, 1_000, 10_000, 5 * MIN]) assert.deepEqual(closedOf(await sweep(lines, stateWith(), NOW + after)), [], `at start + ${after} ms`)
  assert.equal(isCarriedWord(lines[0], NOW), true)
})

test('the stop ends (Worker 2 began a turn after it: turnAt past stoppedAt): the sweep closes the wake word "no longer stopped"', async () => {
  const lines = [{ ...WAKE_WORD, stoppedAt: HELD.stoppedAt }, HELD]
  assert.deepEqual(closedOf(await sweep(lines, stateWith(HELD.stoppedAt - 1), NOW + 30_000)), [], 'a turn from before the stop ends nothing')
  assert.deepEqual(closedOf(await sweep(lines, stateWith(NOW + 20_000), NOW + 30_000)), [[WAKE_WORD.id, 'dropped', 'Worker 2 is no longer stopped']])
})
