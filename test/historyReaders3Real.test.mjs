// B1728 (entries 33, 34 and 37 of logs/b1642-other-patterns.md), by the work API's own calls on a real store: a hold for the person's
// words (rule 15) and its end are read from the board's own lines, whole; a question another chat joins to the ask with the same words
// neither releases it nor moves its hold's time; and an incident's "old case still standing" is written once, whatever a close said.
// Made-up garden project in a temporary folder.

import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { recordFindings } from '../src/supervisor/incidents.mjs'
import { heldAtMinute, heldAtMs, wasReleased } from '../src/work/askHold.mjs'
import { workApi } from '../src/work/api.mjs'
import { migrateBacklog, stamp } from '../src/work/migrate.mjs'
import { readStore, share, writeStore } from '../src/work/store.mjs'

share.ms = 0

const MIN = 60_000
const START = new Date(2026, 11, 9, 9, 0).getTime()
const ROLES = { Lead: 'main', Digger: 'worker', Planter: 'worker', Partner: 'advisor', Watcher: 'supervisor' }

async function garden(t) {
  const dir = await mkdtemp(join(tmpdir(), 'readers3-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  await writeStore(dir, migrateBacklog('## Beds\n- [ ] B1 Dig the beds (for Digger; about 1 h)\n- [ ] B2 Another fix (for Digger; about 1 h)\n', { now: START }), undefined, { now: START })
  const g = { now: START }
  const ctx = (chat, more = {}) => ({ dir, now: g.now, prefix: '', roleOf: one => ROLES[one] ?? null, chats: Object.keys(ROLES), ...(['server', 'person'].includes(chat) ? { as: chat } : {}), ...more })
  Object.assign(g, {
    call: (chat, body, more) => workApi(['server', 'person'].includes(chat) ? body : { chat, ...body }, ctx(chat, more)),
    do: async (chat, body, more) => {
      const done = await g.call(chat, body, more)
      assert.equal(done.ok, true, done.why)
      return done.result
    },
    pass: minutes => { g.now += minutes * MIN },
    item: async id => (await readStore(dir)).items.get(id),
    history: async id => (await g.item(id)).sections.get('History'),
    /** Digger's open ask of the person under B1; then Planter's question that joins it with `words`. */
    joined: async words => {
      const { id } = await g.do('Digger', { action: 'ask', of: 'B1', kind: 'provide', blocking: false, title: 'Which soil for the beds?', text: ['The beds need soil.'] })
      const also = await g.do('Lead', { action: 'ask', of: 'B1', kind: 'provide', blocking: false, title: words, text: ['Asked beside it.'] })
      assert.equal(also.id ?? id, id, 'the question joined the open ask')
      return id
    },
    words: () => g.call('Lead', { action: 'words', id: 'B1', text: ['The beds are raised now.'], where: 'chat 2' }),
    board: body => workApi(body, { dir, now: g.now, prefix: '', roleOf: one => ROLES[one] ?? null, as: 'server' }),
  })
  return g
}

test('33: a joined question that ends a hold in words releases nothing: the person\'s words still hold the ask; the board\'s own release does', async t => {
  const g = await garden(t)
  const id = await g.joined('hold lifted: Digger says it still stands')
  assert.match((await g.history(id)).at(-1), /Lead: also from Lead: hold lifted: Digger says it still stands$/)
  assert.equal(wasReleased(await g.item(id)), false, 'the quotes release nothing')
  g.pass(1)
  const said = await g.words()
  assert.equal(said.ok, true, said.why)
  assert.deepEqual(said.result.held, [id], 'the person\'s words hold it')
  // Its hold ends by itself after 60 minutes: the board's own line, and now it was released.
  g.pass(61)
  assert.deepEqual((await g.do('server', { action: 'holds-ended', gaps: [] })).released, [id])
  assert.match((await g.history(id)).at(-1), /: hold ended: Digger did not re-check it in 60 minutes of the board's running time$/)
  assert.equal(wasReleased(await g.item(id)), true)
  g.pass(1)
  assert.deepEqual((await g.words()).result.held ?? [], [], 'once released, later words never hold it again')
})

test('33: the asking chat\'s "still stands" lifts the hold: its own line, whatever its writer, counts as released', async t => {
  const g = await garden(t)
  const id = await g.joined('Deep, I think')
  g.pass(1)
  assert.deepEqual((await g.words()).result.held, [id])
  await g.do('Digger', { action: 'note', to: 'main', of: id, text: 'still stands: raised beds change nothing here' })
  assert.match((await g.history(id)).at(-1), /Digger: hold lifted: Digger says it still stands$/)
  assert.equal(wasReleased(await g.item(id)), true)
})

test('34: a question that joins later with the hold\'s words gives no later hold time: the step\'s freed time stays the real hold\'s', async t => {
  const g = await garden(t)
  const id = await g.joined('Deep, I think')
  g.pass(1)
  const heldAt = g.now - (g.now % MIN)
  assert.deepEqual((await g.words()).result.held, [id])
  assert.equal(heldAtMs(await g.item(id)), heldAt)
  // While it is held nothing joins it (it is routed to its asker); once its hour ran out, a question joins it again.
  g.pass(61)
  assert.deepEqual((await g.do('server', { action: 'holds-ended', gaps: [] })).released, [id])
  await g.do('Lead', { action: 'ask', of: 'B1', kind: 'provide', blocking: false, title: 'held: the person\'s words at 23:59 on B1 may change this', text: ['Asked beside it.'] })
  assert.match((await g.history(id)).at(-1), /Lead: also from Lead: held: the person's words at 23:59 on B1 may change this$/)
  assert.equal(heldAtMs(await g.item(id)), heldAt, 'the hold\'s time stays its own')
  assert.equal(heldAtMinute(await g.item(id)), stamp(heldAt), 'the minute the step\'s refine block counts from')
})

test('37: a close whose why ends in the old case\'s words does not keep the board from writing its own line, once', async t => {
  const g = await garden(t)
  const finding = { rule: 'stale-suspended', key: 'stale-suspended Digger', subject: 'Digger', text: 'Digger unknown for 11 min', evidence: 'since 08:49' }
  const began = g.now - 30 * MIN
  await recordFindings([{ ...finding, since: began }], { work: g.board })
  g.pass(10)
  const why = `old case still standing (began ${new Date(began).toTimeString().slice(0, 5)}, before it was closed at ${new Date(g.now).toTimeString().slice(0, 5)})`
  await g.do('Watcher', { action: 'drop', id: 'X1', why: `no fault left: ${why}` })
  assert.match((await g.history('X1')).at(-1), /closed: no fault left: old case still standing/)
  g.pass(3)
  await recordFindings([{ ...finding, since: began }], { work: g.board })
  const lines = (await g.history('X1')).filter(one => one.includes('old case still standing'))
  assert.equal(lines.length, 2, 'the board wrote its own line beside the close')
  assert.match(lines.at(-1), new RegExp(`server: ${why.replace(/[()]/g, '\\$&')}$`))
  g.pass(3)
  await recordFindings([{ ...finding, since: began }], { work: g.board })
  assert.equal((await g.history('X1')).filter(one => one.includes('old case still standing')).length, 2, 'and only once')
})
