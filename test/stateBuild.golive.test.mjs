// P3 (chat 1's core review of the combo of P3, F74 and P1, 2026-11-30, finding 1): the live board builds its state from the loop's
// facts (B1579: `buildFrom({ facts })` → `rawOf`), and the go-live line the loop read (server.mjs `withAssets`) must reach the raw, or
// no step shows its place, the page never shows the stopped line, and the rules line-stopped and line-lost are dead. The mutant that
// drops `goliveLine` from `rawOf` turns every assertion here red.
import assert from 'node:assert/strict'
import test from 'node:test'

import { parseConfig } from '../src/config.mjs'
import { buildFrom } from '../src/stateBuild.mjs'
import { stepStatusOf } from '../src/stepStatus.mjs'
import { WATCH_RULES } from '../src/supervisor/rules/watch.mjs'
import { buildView } from '../src/supervisor/view.mjs'
import { stamp } from '../src/work/migrate.mjs'

const NOW = new Date(2026, 10, 30, 12, 0).getTime()
const config = parseConfig('{}', {})
/** The demo's way in: made-up sources, so `rawOf` reads no file. */
const facts = (more = {}) => ({ config, sources: { chats: [], folders: [], branches: [] }, assets: [], ...more })
const rawOf = async more => buildFrom({ facts: facts(more) }, {}, { build: raw => ({ chats: [], raw }) })
/** The real build (buildState behind buildFrom), as the thread and the loop fallback run it. */
const stateOf = async more => buildFrom({ facts: facts(more) }, { config, lines: [], now: NOW })

test('the go-live line in the facts reaches the raw and the STATE the real build makes; a board that runs no line gives null', async () => {
  const line = { items: [{ step: 'B7', branch: 'b7-lamps', head: 'a'.repeat(40), state: 'waiting', held: false }], stopped: null }
  const { raw } = await rawOf({ goliveLine: line })
  assert.deepEqual(raw.goliveLine, line)
  assert.equal((await rawOf({ goliveLine: null })).raw.goliveLine, null)
  assert.equal((await rawOf({})).raw.goliveLine, null, 'no line in the facts (the trial board, a demo): null, never undefined')
  // What the facts carried beside it still arrives.
  assert.deepEqual([raw.assets, raw.chats], [[], []])
  // Chat 1's re-check: through the real buildState (state.mjs reads raw.goliveLine), so a later change that drops the field there is red too.
  const state = await stateOf({ goliveLine: line })
  assert.deepEqual(state.goliveLine, line)
  assert.equal((await stateOf({})).goliveLine, null)
})

test('part B: the line\'s record of sleeps in the facts reaches the state as data (it crosses the state thread), and the status and the supervisor view count the go wait in awake time by it', async () => {
  // Ten wall hours, of which a sleep lost all but five minutes.
  const lineAwake = { beatMs: 30_000, sleeps: [{ from: NOW - 9 * 60 * 60_000, to: NOW - 60_000, lost: 9 * 60 * 60_000 - 60_000 - 30_000 }] }
  const state = await stateOf({ goliveLine: { items: [], stopped: null }, lineAwake })
  assert.deepEqual(state.lineAwake, lineAwake)
  assert.deepEqual(JSON.parse(JSON.stringify(state)).lineAwake, lineAwake, 'data: it survives the thread\'s message')
  assert.equal((await stateOf({ goliveLine: { items: [], stopped: null } })).lineAwake, null, 'no record: null, never undefined')
  const awakeMs = buildView({ state, items: new Map(), now: NOW }).awakeMs
  assert.equal(typeof awakeMs, 'function')
  assert.equal(Math.round(awakeMs(NOW - 10 * 60 * 60_000, NOW) / 60_000), 62, 'the view counts awake minutes: an hour before the sleep, its beat, the two minutes after')
  assert.equal(buildView({ state: { chats: [] }, items: new Map(), now: NOW }).awakeMs, null, 'no record: wall time')
  const step = { head: new Map([['Id', 'B7'], ['Kind', 'step'], ['Title', 'Lamps'], ['State', 'in line'], ['Since', stamp(NOW - 30 * 60_000)]]), sections: new Map() }
  const golive = { items: [{ step: 'B7', held: true, waitsGo: true, waitsGoSince: NOW - 10 * 60 * 60_000, head: 'a'.repeat(40), state: 'waiting' }], stopped: null }
  assert.match(stepStatusOf(step, { items: new Map([['B7', step]]), now: NOW, golive, awakeMs }).words, /, 62 min; held\)/, 'the status: the same awake minutes, and the hold by Main as a second thing')
  assert.match(stepStatusOf(step, { items: new Map([['B7', step]]), now: NOW, golive }).words, /, 600 min; held\)/, 'wall time without the record')
})
