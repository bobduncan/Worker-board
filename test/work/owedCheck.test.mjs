// B1629 (2026-11-30 15:29: the partner refined two steps in review, B1582 and B1567, to change one agreed point; the refine
// took their points away until `refined`, their Standard was "none", and the board closed both with no result check): the old
// points stay until `refined` writes the new ones, `refine` and `refined` refuse a reported step, and a report fixes whether its
// step owes a result check, so no later edit of the points or the Standard takes that check away. Made-up samples only.

import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
import test from 'node:test'

import { valueOf } from '../../src/work/item.mjs'
import { reconcile } from '../../src/work/reconcile.mjs'
import { readStore } from '../../src/work/store.mjs'
import { queueFor } from '../queueFor.mjs'
import { LAMP, NOW, fileCheck, fresh, item, items, openQa, remove, reported, takeQa } from '../qaKit.mjs'

const MIN = 60_000
const NONE = 'none (a rule of the board, no look)'
const LAMP_NONE = { ...LAMP, standard: NONE }
const ROUND_TWO = { action: 'refine', summary: 'Every path has a warm lamp, the gate too.' }
const history = one => one.sections.get('History') ?? []
const state = async (store, id) => valueOf(await item(store.dir, id), 'State')

/** The board's refresh: the reconciler reads the store anew from its files, and the board makes each move it names. */
async function refresh(store, { hasPartner = true } = {}) {
  const made = []
  for (let pass = 0; pass < 3; pass += 1) {
    const read = await readStore(store.dir)
    const plan = reconcile({ store: read, flow: read.flow, lanes: [], now: NOW + 10 * MIN, times: { graceMs: 10 * MIN, askMs: 60 * MIN, idleMs: 30 * MIN }, prefix: '', hasPartner })
    for (const move of plan.moves) {
      const done = await store.server({ action: 'advance', id: move.id, to: move.to })
      if (done.ok) made.push(`${move.id} ${move.to}`)
    }
    if (plan.moves.length === 0) break
  }
  return made
}

/** The step's file changed by hand, as an editor would. */
async function byHand(store, id, change) {
  const file = join(store.dir, `${id}.md`)
  const text = await readFile(file, 'utf8')
  const next = change(text)
  assert.notEqual(next, text, 'the hand edit changes the file')
  await writeFile(file, next)
}

/** A section of the file taken out by hand. */
const without = name => text => text.replace(new RegExp(`\\n## ${name}\\n[\\s\\S]*?(?=\\n## |$)`), '')

/** What a refine of a step in review did to its file on 2026-11-30: its points gone, its block in an open round. */
const emptied = text => without('What we build')(text).replace(/\n {2}What we build:\n(?: {2}- .*\n)+/, '\n').replace('Refined: ready', 'Refined: open')

test('the real case: a refine of a step in review, its check task at work, never closes it', async () => {
  const store = await fresh()
  try {
    const { id } = await reported(store, { lamp: LAMP_NONE })
    const qa = await openQa(store.dir, id)
    await takeQa(store, valueOf(qa, 'Id'))
    await store.partner({ ...ROUND_TWO, id })
    assert.deepEqual(await refresh(store), [], 'the refresh closes nothing')
    assert.equal(await state(store, id), 'review')
    // What that refine left in the file, also when something else leaves it.
    await byHand(store, id, emptied)
    assert.deepEqual(await refresh(store), [], 'the refresh closes nothing with the points gone')
    assert.equal(await state(store, id), 'review')
    assert.equal(history(await item(store.dir, id)).some(one => /result check passed/.test(one)), false)
    assert.equal(valueOf(await openQa(store.dir, id), 'State'), 'in progress')
  } finally {
    await remove(store.dir)
  }
})

test('the real case in a fix chain: neither the fix nor the step it fixes, never refined, closes', async () => {
  const store = await fresh()
  try {
    const { id } = await reported(store, { lamp: LAMP_NONE })
    const failed = await fileCheck(store, id, { evidence: 'none (no look)', points: ['fail: a lamp at every bench', 'pass: warm yellow light, never white'] })
    assert.equal(failed.ok, true, failed.why)
    const fix = failed.result.fix
    await queueFor(store.dir, fix, 'Lamplighter', { now: NOW + MIN })
    assert.equal((await store.lamplighter({ action: 'take', minutes: 30, id: fix, branch: 'b-fix' })).ok, true)
    assert.equal((await store.lamplighter({ action: 'report', id: fix, result: 'A lamp at every bench.', merged: 'c0ffee2' })).ok, true)
    assert.equal((await store.server({ action: 'check', id: fix, passed: true, lines: ['work in garden'] })).ok, true)
    await takeQa(store, valueOf(await openQa(store.dir, fix), 'Id'))
    await store.partner({ ...ROUND_TWO, id: fix })
    assert.deepEqual(await refresh(store), [], 'the refresh closes neither')
    await byHand(store, fix, emptied)
    assert.deepEqual(await refresh(store), [], 'the refresh closes neither with the points gone')
    assert.deepEqual([await state(store, fix), await state(store, id)], ['review', 'review'])
  } finally {
    await remove(store.dir)
  }
})
