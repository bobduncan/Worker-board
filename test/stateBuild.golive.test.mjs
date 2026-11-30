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

test('from that raw: the step shows its place, and the rules line-stopped and line-lost see the line', async () => {
  const step = { head: new Map([['Id', 'B7'], ['Kind', 'step'], ['Title', 'Lamps'], ['State', 'in line'], ['Since', stamp(NOW - 30 * 60_000)]]), sections: new Map() }
  const items = new Map([['B7', step]])
  const waiting = (await rawOf({ goliveLine: { items: [{ step: 'B9' }, { step: 'B7', held: false, state: 'waiting' }], stopped: null } })).raw.goliveLine
  assert.equal(stepStatusOf(step, { items, now: NOW, golive: waiting }).words, 'in the go-live line, place 2')
  const stopped = (await rawOf({ goliveLine: { items: [{ step: 'B7' }], stopped: { why: 'refused: the landing lock could not be taken', at: NOW } } })).raw.goliveLine
  const run = (id, line, seen) => WATCH_RULES.find(one => one.id === id).check(buildView({ state: { chats: [], goliveLine: line }, items, now: NOW }), { seen, observed: [] })
  assert.deepEqual(run('line-stopped', stopped, new Map()).map(one => one.key), ['line-stopped board'])
  const lost = (await rawOf({ goliveLine: { items: [], stopped: null } })).raw.goliveLine
  assert.deepEqual(run('line-lost', lost, new Map([['line-lost B7', NOW - 10 * 60_000]])).map(one => one.key), ['line-lost B7'])
  // The mutant's state: the line never arrives (null), so a step has no place and neither rule fires.
  assert.equal(stepStatusOf(step, { items, now: NOW, golive: null }).words, 'in the go-live line')
  assert.deepEqual([run('line-stopped', null, new Map()), run('line-lost', null, new Map([['line-lost B7', NOW - 10 * 60_000]]))], [[], []])
})
