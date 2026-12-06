// P3 (chat 1's core review of the combo, 2026-11-30, part B): a step or fix in the go-live line is under way: the recap asks no verdict on
// the old result while its fix waits in the line (hours, at times), and the autopilot's list of a fix still to be built is the same list.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { UNDER_WAY_STATES, isUnderWay, reworkOf } from '../../src/recapRound.mjs'
import { stamp } from '../../src/work/migrate.mjs'

const NOW = new Date(2026, 10, 30, 15, 0).getTime()
const item = (head, sections = {}) => ({ head: new Map(Object.entries(head)), sections: new Map(Object.entries(sections)), problem: null })
const step = (id, state, more = {}) => item({ Id: id, Kind: 'step', Title: `Lamps ${id}`, State: state, Since: stamp(NOW - 30 * 60_000), ...more }, { History: [`- ${stamp(NOW - 60 * 60_000)} Partner: made`] })

test('a step in the go-live line is under way, so a row whose fix waits in the line is still being reworked', () => {
  assert.ok(UNDER_WAY_STATES.includes('in line'))
  const items = new Map([['B7', step('B7', 'review')], ['B8', step('B8', 'in line', { 'Fix of': 'B7', Owner: 'Worker 2' })]])
  assert.equal(isUnderWay(items.get('B8'), items), true)
  const statusOf = one => `${one.head.get('Id')} · ${one.head.get('State')}`
  assert.equal(reworkOf(['B7'], items, { statusOf })?.step, 'B8')
  // Landed and in review for its check: no longer under way by its state alone.
  items.get('B8').head.set('State', 'review')
  assert.equal(isUnderWay(items.get('B8'), items), false)
})

test('the autopilot reads the same list (one rule, one place)', async () => {
  const source = await readFile(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'work', 'autopilot.mjs'), 'utf8')
  assert.match(source, /^import \{ UNDER_WAY_STATES \} from '\.\.\/recapRound\.mjs'$/m)
  assert.match(source, /^const FIX_UNDER_WAY = UNDER_WAY_STATES$/m)
  assert.doesNotMatch(source, /const FIX_UNDER_WAY = \[/)
})
