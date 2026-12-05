// B739 (X91): Worker 1 reported B720 at 21:39 and ended its turn with background work still running; its clear was refused
// (409) and its next step held, and nothing told the worker at the moment it counts. The board now types it one line, once
// per report: `B720 is reported; your background work still runs: stop it or wait for it, then end your turn`
// (src/say.mjs `reportedBackgroundDue`). Made-up chats only.

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

import { messageText } from '../src/bridge.mjs'
import { clearOwed } from '../src/clearOwed.mjs'
import { REPORTED_BACKGROUND_MS, reportedBackgroundDue, reportedBackgroundWords, waitsLong } from '../src/say.mjs'
import { parseItem } from '../src/work/item.mjs'

const MIN = 60_000
const NOW = new Date(2026, 9, 27, 21, 45).getTime()
const REPORTED_AT = new Date(2026, 9, 27, 21, 39).getTime()

/** A worker lane as the state gives it, with a clear owed for B720 (its Workers mod can clear) and background work running. */
const lane = (more = {}) => ({
  name: 'Worker 1', isMain: false, isLeftover: false, state: 'free', isRunning: true, isTurnOpen: false, background: 1,
  clearOwed: { step: 'B720', reportedAt: REPORTED_AT, clearedAt: null, why: null, isDropped: false, canClear: true }, ...more,
})
const board = (workers, more = {}) => ({ restart: { main: 'Main' }, chats: [{ name: 'Main', isMain: true }, ...workers], pause: { state: 'running', since: NOW - 5 * 60 * MIN }, ...more })
const LINE = 'B720 is reported; your background work still runs: stop it or wait for it, then end your turn'

test('Worker 1\'s case: the turn ended after the report of B720 with background work running → one line to Worker 1', () => {
  const [one, ...more] = reportedBackgroundDue(board([lane()]), [], NOW)
  assert.deepEqual(more, [])
  assert.equal(one.to, 'Worker 1')
  assert.equal(one.command, 'report-background')
  assert.equal(one.about, 'B720')
  assert.equal(one.reportedAt, REPORTED_AT)
  assert.equal(one.text, LINE)
  // Typed as the board's own word, not the person's.
  assert.equal(messageText(one, () => '21:45'), LINE)
  // It goes to a running worker whose turn has ended; it is no partner word and does not wait for ever.
  assert.equal(waitsLong(one.command), false)
})

test('no line without background work, with the turn still open, with nothing owed, for a dropped step or an old mod', () => {
  assert.deepEqual(reportedBackgroundDue(board([lane({ background: 0 })]), [], NOW), [])
  assert.deepEqual(reportedBackgroundDue(board([lane({ isTurnOpen: true })]), [], NOW), [])
  assert.deepEqual(reportedBackgroundDue(board([lane({ clearOwed: null })]), [], NOW), [])
  assert.deepEqual(reportedBackgroundDue(board([lane({ clearOwed: { ...lane().clearOwed, isDropped: true } })]), [], NOW), [])
  assert.deepEqual(reportedBackgroundDue(board([lane({ clearOwed: { ...lane().clearOwed, canClear: false } })]), [], NOW), [])
  assert.deepEqual(reportedBackgroundDue(board([lane({ isRunning: false })]), [], NOW), [])
  assert.deepEqual(reportedBackgroundDue(board([{ ...lane(), isMain: true }, { ...lane({ name: 'Old fork' }), isLeftover: true }]), [], NOW), [])
})

test('the lazy clear (Task 4, D7): a worker on its next step (its clear refused, its line typed anyway) whose background work is that step\'s is not told to stop it (mutant: B739 for a holder)', () => {
  const working = lane({ held: { id: 'B721', state: 'in progress' } })
  assert.deepEqual(reportedBackgroundDue(board([working]), [], NOW), [])
  // Holding nothing, as before: told once.
  assert.equal(reportedBackgroundDue(board([lane({ held: null })]), [], NOW).length, 1)
})

test('a second idle tick with the same report gives no second line; a report again does', () => {
  const [first] = reportedBackgroundDue(board([lane()]), [], NOW)
  // Whatever became of the first word (waiting, taken, expired): it was told.
  for (const state of ['waiting', 'taken', 'expired']) assert.deepEqual(reportedBackgroundDue(board([lane()]), [{ ...first, state }], NOW), [])
  const again = lane({ clearOwed: { ...lane().clearOwed, reportedAt: NOW - MIN } })
  assert.equal(reportedBackgroundDue(board([again]), [first], NOW).length, 1)
  // Another step of the same worker is another report.
  const other = lane({ clearOwed: { ...lane().clearOwed, step: 'B721' } })
  assert.equal(reportedBackgroundDue(board([other]), [first], NOW)[0].text, LINE.replace('B720', 'B721'))
})

// F98 (the core review of 2026-11-30): a chat that loaded a new Workers mod and is not sure says "background" for ten minutes when
// nothing runs. Without the wait, each free worker that owes a clear got the line at the board's next look, and a turn with it.
test('F98: the line waits until the chat\'s own report of it has stood for more than 11 minutes', () => {
  const since = ago => board([lane({ report: { state: 'idle', background: true, since: ago === null ? null : NOW - ago, at: NOW } })])
  for (const ago of [0, 10 * MIN, 11 * MIN, null]) assert.deepEqual(reportedBackgroundDue(since(ago), [], NOW), [], String(ago))
  assert.equal(reportedBackgroundDue(since(11 * MIN + 1), [], NOW)[0].text, LINE)
  // A chat with no report of its own (an older mod, read from its conversation) gets it at once, as before.
  assert.equal(reportedBackgroundDue(board([lane({ report: null })]), [], NOW)[0].text, LINE)
})

test('F98: that wait is a minute longer than the mod says so when it is not sure', async () => {
  const mod = await readFile(new URL('../mods/workers/hooks/register.tsx', import.meta.url), 'utf8')
  const minutes = Number(/^const UNSURE_MS = (\d+) \* 60_000$/m.exec(mod)?.[1])
  assert.equal(REPORTED_BACKGROUND_MS, (minutes + 1) * MIN)
  assert.ok(mod.includes('src/say.mjs REPORTED_BACKGROUND_MS'), 'the mod names the pair')
})

test('the person\'s pause holds the line', () => {
  assert.deepEqual(reportedBackgroundDue(board([lane()], { pause: { state: 'pausing', since: NOW - MIN } }), [], NOW), [])
})

test('the state\'s clear owed names a dropped step; a failed report is none', () => {
  const step = (id, state, history) => parseItem(['Id: ' + id, 'Kind: step', 'Title: Fix', 'State: ' + state, 'Owner: Worker 1', 'Activity: Board', '', '## History', ...history, ''].join('\n'))
  const stamp = ms => { const d = new Date(ms); const p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}` }
  const history = [`- ${stamp(REPORTED_AT)} Worker 1: in progress → review`]
  const owed = state => clearOwed({ lane: { name: 'Worker 1', compaction: null }, items: [step('B720', state, history)], afterStep: 'clear' })
  assert.notEqual(owed('review').isDropped, true)
  assert.equal(owed('dropped').isDropped, true)
  assert.equal(owed('review').step, 'B720')
})

test('the words are the same for the same report', () => {
  assert.deepEqual(reportedBackgroundWords('Worker 1', 'B720', REPORTED_AT), reportedBackgroundWords('Worker 1', 'B720', REPORTED_AT))
})
