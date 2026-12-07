// F143 (chat 1, 2026-12-07): `work take` on the holder's own step in progress records a branch made after the take. The live case: B1831
// (W5) was taken with no branch; its builder made and pushed one and wrote its checkpoint after its "blocked by" record, but no call set
// the step's Branch, so F74 could never put it down. Made-up names. Mutants: the branch not saved; the refusal for another branch dropped.

import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { workApi } from '../../src/work/api.mjs'
import { parseItem, valueOf } from '../../src/work/item.mjs'
import { stamp } from '../../src/work/migrate.mjs'
import { putDownCheck } from '../../src/work/parked.mjs'
import { readStore, writeStore } from '../../src/work/store.mjs'

const MIN = 60_000
const NOW = new Date(2026, 11, 7, 18, 0).getTime()
const ago = minutes => NOW - minutes * MIN
const file = (head, sections = {}) => parseItem(`${Object.entries(head).map(([key, value]) => `${key}: ${value}`).join('\n')}\n${Object.entries(sections).map(([name, lines]) => `\n## ${name}\n${lines.join('\n')}\n`).join('')}`)
const said = (minutesAgo, who, words) => `- ${stamp(ago(minutesAgo))} ${who}: ${words}`
const historyOf = item => (item.sections.get('History') ?? []).map(String)
/** Worker 5 holds B31 in progress, taken with `branch` (none: no branch), and B30 (the unrefined step it waits for). */
const held = (branch, more = {}, lines = []) => file({ Id: 'B31', Kind: 'step', Title: 'Step B31', State: 'in progress', Since: stamp(ago(90)), Owner: 'Worker 5', Branch: branch, Goal: 'G7', Refined: 'ready', 'Taken for': '60 min', ...more },
  { History: [said(601, 'Worker 5', 'queued → taken'), said(600, 'Worker 5', 'taken → in progress'), ...lines] })
const marker = () => file({ Id: 'B30', Kind: 'step', Title: 'Step B30', State: 'new', Since: stamp(ago(120)), Goal: 'G7' })

async function garden(items) {
  const dir = await mkdtemp(join(tmpdir(), 'f143-'))
  const byId = new Map(items.map(item => [item.head.get('Id'), item]))
  await writeStore(dir, { items: byId, activities: [{ name: 'Lag', isFocus: true, steps: [...byId.keys()], notes: [], loose: [] }] }, undefined, { now: ago(600) })
  const ROLES = { Lead: 'main', 'Worker 5': 'worker', 'Worker 2': 'worker' }
  const ctx = { dir, now: NOW, prefix: '', roleOf: chat => ROLES[chat] ?? null, chats: Object.keys(ROLES), overlapsOfStore: true, isPushed: async () => true }
  return {
    as: chat => body => workApi({ chat, ...body }, ctx),
    read: async () => (await readStore(dir)).items,
    end: () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }),
  }
}

test('F143: a take of its own step in progress with no branch records the branch made later, in one History line; nothing else changes', async () => {
  const { as, read, end } = await garden([held('none'), marker()])
  try {
    const before = (await read()).get('B31')
    const took = await as('Worker 5')({ action: 'take', id: 'B31', branch: 'b31-lag-proof' })
    assert.equal(took.ok, true, took.why)
    assert.equal(took.result.changed, true)
    const after = (await read()).get('B31')
    assert.equal(valueOf(after, 'Branch'), 'b31-lag-proof')
    assert.match(historyOf(after).at(-1), /Worker 5: branch b31-lag-proof recorded$/)
    assert.equal(historyOf(after).length, historyOf(before).length + 1)
    for (const key of ['State', 'Owner', 'Taken for', 'Since', 'Plan']) assert.equal(valueOf(after, key), valueOf(before, key), key)
    // Again, with the same branch: answered as before, nothing written.
    const again = await as('Worker 5')({ action: 'take', id: 'B31', branch: 'b31-lag-proof' })
    assert.deepEqual([again.ok, again.result.changed], [true, false])
    assert.equal(historyOf((await read()).get('B31')).length, historyOf(after).length)
  } finally {
    await end()
  }
})

test('F143: a step already on another branch refuses the new name; no branch given, or the same, answers as before; a bad name is refused', async () => {
  const { as, read, end } = await garden([held('b31-first'), marker()])
  try {
    const w5 = as('Worker 5')
    const other = await w5({ action: 'take', id: 'B31', branch: 'b31-second' })
    assert.deepEqual([other.ok, other.status, other.why], [false, 409, 'B31 is on b31-first'])
    for (const body of [{}, { branch: 'b31-first' }]) {
      const same = await w5({ action: 'take', id: 'B31', ...body })
      assert.deepEqual([same.ok, same.result.changed], [true, false])
    }
    assert.equal((await w5({ action: 'take', id: 'B31', branch: 'b31 two' })).status, 400)
    assert.equal(valueOf((await read()).get('B31'), 'Branch'), 'b31-first')
  } finally {
    await end()
  }
})

test('F143, the real case: blocked by an unrefined step, its checkpoint after the record, the branch recorded late: put down at its next checkpoint', async () => {
  const lines = [said(30, 'Worker 5', 'blocked by B30')]
  const { as, read, end } = await garden([held('none', { 'Blocked by': 'B30', Checkpoint: `636738f9 · measure in the next Low period · ${stamp(ago(10))}` }, lines), marker()])
  try {
    const w5 = as('Worker 5')
    let items = await read()
    assert.equal(putDownCheck(items.get('B31'), items, { who: 'Worker 5' }).why, 'checkpoint', 'without a branch it can never be put down')
    assert.equal((await w5({ action: 'take', id: 'B31', branch: 'b31-lag-proof' })).ok, true)
    items = await read()
    assert.deepEqual(putDownCheck(items.get('B31'), items, { who: 'Worker 5' }), { ok: true, wait: { kind: 'blocked', on: ['B30'], words: 'waits for B30' }, branch: 'b31-lag-proof', commit: '636738f9' })
    const saved = await w5({ action: 'step', id: 'B31', commit: '636738f9', next: 'measure in the next Low period' })
    assert.equal(saved.ok, true, saved.why)
    assert.match(saved.result.text, /The board put B31 down: it waits for B30/)
    const put = (await read()).get('B31')
    assert.deepEqual([valueOf(put, 'State'), valueOf(put, 'Owner'), valueOf(put, 'Branch')], ['refined', null, 'b31-lag-proof'])
  } finally {
    await end()
  }
})
