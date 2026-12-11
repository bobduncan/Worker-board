// B1619: "Finish its task, then remove" through the work API, in the store's one queue: the person's leave-after writes the mark first
// (leaving.json), puts a step given to it and not taken back on the list and unpins steps pinned to it; the give, a take, a pin and a
// put-down refuse what the leaving rule refuses; rename moves the mark; Undo and the board's leave-end end it; a broken leaving.json is
// never written over. Made-up samples only.

import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { workApi } from '../../src/work/api.mjs'
import { valueOf } from '../../src/work/item.mjs'
import { stamp } from '../../src/work/migrate.mjs'
import { readStore, writeStore } from '../../src/work/store.mjs'

const MIN = 60_000
const NOW = new Date(2026, 10, 30, 14, 30).getTime()
const ROLES = { Lead: 'main', 'Worker 1': 'worker', 'Worker 9': 'worker', 'Worker 12': 'worker' }

const item = (head, sections = {}) => ({ head: new Map(Object.entries(head)), sections: new Map(Object.entries(sections)), problem: null })
const step = (id, state, more = {}) => item({ Id: id, Kind: 'step', Title: `Task ${id}`, State: state, Activity: 'Garden', Since: stamp(NOW - 60 * MIN), ...(state === 'refined' ? { Refined: 'ready' } : {}), ...more },
  { History: [`- ${stamp(NOW - 60 * MIN)} Partner: made`] })

async function garden(...all) {
  const dir = await mkdtemp(join(tmpdir(), 'leaving-api-'))
  const items = new Map(all.map(one => [one.head.get('Id'), one]))
  await writeStore(dir, { items, activities: [{ name: 'Garden', isFocus: false, steps: [...items.keys()], notes: [], loose: [] }] }, undefined, { now: NOW - 60 * MIN })
  const ctx = (at = NOW) => ({ dir, now: at, prefix: '', roleOf: chat => ROLES[chat] ?? null, chats: Object.keys(ROLES), overlapsOfStore: true })
  return {
    dir,
    server: (body, at) => workApi(body, { ...ctx(at), as: 'server' }),
    person: (body, at) => workApi(body, { ...ctx(at), as: 'person' }),
    as: chat => (body, at) => workApi({ chat, ...body }, ctx(at)),
    read: async id => (await readStore(dir)).items.get(id),
    marks: async () => (await readStore(dir)).leaving,
  }
}
const cleanUp = dir => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })

test('leave-after: the mark first, a given step back on the list, its pins lifted; the give, a take and a pin refuse new work', async () => {
  // B1601 in the go-live line: it holds no step for the give's own "no second task", so the leave's bar is what refuses.
  const one = await garden(step('B1601', 'in line', { Owner: 'Worker 9' }), step('B1700', 'refined', { Pinned: 'Worker 9' }), step('B1701', 'refined'))
  try {
    const marked = await one.person({ action: 'leave-after', chat: 'Worker 9', origin: 'limit' })
    assert.equal(marked.ok, true, marked.why)
    assert.match(marked.result.text, /leaves after B1601/)
    assert.deepEqual(marked.result.unpinned, ['B1700'])
    assert.deepEqual((await one.marks()).marks.map(m => [m.chat, m.lastStep, m.origin]), [['Worker 9', 'B1601', 'limit']])
    assert.equal(valueOf(await one.read('B1700'), 'Pinned'), null)
    // The give of a new step to it: refused, in plain words.
    const given = await one.server({ action: 'advance', id: 'B1701', to: 'queued', for: 'Worker 9' })
    assert.equal(given.status, 409)
    assert.match(given.why, /leaves after B1601: it gets nothing new/)
    // A pin to it: refused.
    assert.equal((await one.person({ action: 'pin', id: 'B1701', for: 'Worker 9' })).status, 409)
    // Another worker is given B1701.
    assert.equal((await one.server({ action: 'advance', id: 'B1701', to: 'queued', for: 'Worker 1' })).ok, true)
    // Its work next says it leaves.
    assert.match((await one.as('Worker 9')({ action: 'next' })).result.text, /^You leave after B1601/)
    // A second mark changes nothing.
    assert.equal((await one.person({ action: 'leave-after', chat: 'Worker 9' })).result.changed, false)
  } finally {
    await cleanUp(one.dir)
  }
})

test('leave-after: a step given and not taken goes back to the list; an idle worker is refused (Remove takes it out at once)', async () => {
  const one = await garden(step('B1601', 'in progress', { Owner: 'Worker 9' }), step('B1702', 'queued', { Owner: 'Worker 9' }), step('B1500', 'done', { Owner: 'Worker 12' }))
  try {
    const marked = await one.person({ action: 'leave-after', chat: 'Worker 9' })
    assert.equal(marked.ok, true, marked.why)
    assert.deepEqual(marked.result.back, ['B1702'])
    const b1702 = await one.read('B1702')
    assert.deepEqual([valueOf(b1702, 'State'), valueOf(b1702, 'Owner')], ['refined', null])
    assert.match(b1702.sections.get('History').at(-1), /back on the list: Worker 9 leaves after B1601/)
    assert.equal((await one.person({ action: 'leave-after', chat: 'Worker 12' })).status, 409)
    // Only the person marks a worker.
    assert.equal((await one.as('Lead')({ action: 'leave-after', chat: 'Worker 9' })).status, 403)
  } finally {
    await cleanUp(one.dir)
  }
})

test('take: a leaving worker takes nothing new before the claim branch; its own step and a fix round of it it takes', async () => {
  const one = await garden(
    step('B1601', 'review', { Owner: 'Worker 9' }),
    step('B1650', 'queued', { Owner: 'Worker 9', 'Fix of': 'B1601', Priority: 'fix' }),
    step('B1703', 'in progress'),
    step('B1704', 'queued', { Owner: 'Worker 9' }),
  )
  try {
    // The check's fix line on B1601 makes B1650 a fix round.
    const b1601 = await one.read('B1601')
    b1601.sections.set('History', [...b1601.sections.get('History'), `- ${stamp(NOW - 10 * MIN)} server: result check failed: 2 of 3 points pass; fix B1650 for Worker 9`])
    await writeStore(one.dir, { items: new Map([...(await readStore(one.dir)).items].map(([id, it]) => [id, id === 'B1601' ? b1601 : it])), activities: [{ name: 'Garden', isFocus: false, steps: ['B1601', 'B1650', 'B1703', 'B1704'], notes: [], loose: [] }] }, undefined, { now: NOW - 5 * MIN })
    await writeFile(join(one.dir, 'leaving.json'), JSON.stringify({ marks: [{ chat: 'Worker 9', lastStep: 'B1601', at: NOW - 20 * MIN, by: 'person', origin: 'button', appSession: null, filed: null }] }))
    const claim = await one.as('Worker 9')({ action: 'take', id: 'B1703', minutes: 30 })
    assert.equal(claim.status, 409)
    assert.match(claim.why, /leaves after B1601/)
    assert.equal((await one.as('Worker 9')({ action: 'take', id: 'B1704', minutes: 30 })).status, 409)
    const round = await one.as('Worker 9')({ action: 'take', id: 'B1650', minutes: 30 })
    assert.equal(round.ok, true, round.why)
  } finally {
    await cleanUp(one.dir)
  }
})

test('rename moves the mark; Undo and leave-end end it; a broken leaving.json is never written over and refuses the give', async () => {
  const one = await garden(step('B1601', 'in progress', { Owner: 'Worker 9' }), step('B1701', 'refined'))
  try {
    assert.equal((await one.person({ action: 'leave-after', chat: 'Worker 9' })).ok, true)
    const renamed = await one.as('Lead')({ action: 'rename', from: 'Worker 9', to: 'Worker 12' })
    assert.equal(renamed.ok, true, renamed.why)
    assert.deepEqual((await one.marks()).marks.map(m => m.chat), ['Worker 12'])
    assert.equal((await one.server({ action: 'leave-filed', chat: 'Worker 12', word: 'w1' })).ok, true)
    assert.deepEqual((await one.marks()).marks[0].filed.id, 'w1')
    assert.equal((await one.person({ action: 'leave-undo', chat: 'Worker 12' })).ok, true)
    assert.deepEqual((await one.marks()).marks, [])
    assert.equal((await one.person({ action: 'leave-after', chat: 'Worker 12' })).ok, true)
    assert.equal((await one.server({ action: 'leave-end', chat: 'Worker 12', why: 'it has left' })).ok, true)
    assert.deepEqual((await one.marks()).marks, [])
    await writeFile(join(one.dir, 'leaving.json'), '{broken')
    assert.equal((await one.person({ action: 'leave-after', chat: 'Worker 12' })).status, 409)
    assert.equal(await readFile(join(one.dir, 'leaving.json'), 'utf8'), '{broken')
    assert.match((await readStore(one.dir)).problems.map(p => p.line).join('\n'), /leaving\.json is no JSON/)
    const given = await one.server({ action: 'advance', id: 'B1701', to: 'queued', for: 'Worker 1' })
    assert.equal(given.status, 409)
    assert.match(given.why, /no step is given until it is mended/)
  } finally {
    await cleanUp(one.dir)
  }
})

test('a broken leaving.json: no pin, no claim of a step nobody owns; a step already queued for the chat it still takes', async () => {
  const one = await garden(step('B1701', 'refined'), step('B1703', 'in progress'), step('B1704', 'queued', { Owner: 'Worker 1' }))
  try {
    await writeFile(join(one.dir, 'leaving.json'), '{broken')
    assert.equal((await one.person({ action: 'pin', id: 'B1701', for: 'Worker 1' })).status, 409)
    assert.equal((await one.as('Worker 1')({ action: 'take', id: 'B1703', minutes: 30 })).status, 409)
    assert.equal((await one.as('Worker 1')({ action: 'take', id: 'B1704', minutes: 30 })).ok, true)
  } finally {
    await cleanUp(one.dir)
  }
})
