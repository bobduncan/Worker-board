// B49: the main chat corrects a step's Touches line, so a line written too wide stops holding another step. Made-up samples only.

import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { workApi } from '../../src/work/api.mjs'
import { DEFAULT_FLOW, mayMove } from '../../src/work/flow.mjs'
import { overlapIn, touchesOf } from '../../src/work/guards.mjs'
import { parseItem, valueOf } from '../../src/work/item.mjs'
import { readStore, share, writeItem } from '../../src/work/store.mjs'

share.ms = 0
const NOW = new Date(2026, 10, 22, 23, 0).getTime()
const ROLES = { Main: 'main', Units: 'worker', Advisor: 'advisor' }
const step = (id, state, body, extra = [], more = []) => parseItem([`Id: ${id}`, 'Kind: step', `Title: Step ${id}`, `State: ${state}`, 'Since: 2026-11-22 22:00', ...extra, '', '## Context', ...body, '', ...more, '## History', '- 2026-11-22 22:00 Main: made', ''].join('\n'))

async function board(items) {
  const dir = await mkdtemp(join(tmpdir(), 'work-touches-'))
  for (const item of items) assert.equal((await writeItem(dir, item, undefined, { expected: null })).ok, true)
  const ctx = { dir, now: NOW, prefix: 'Team - ', roleOf: chat => ROLES[chat] ?? null, overlapsOfStore: true }
  return {
    dir,
    as: chat => body => workApi({ chat, action: 'touches', ...body }, ctx),
    person: body => workApi({ action: 'touches', ...body }, { ...ctx, as: 'person' }),
    read: async id => (await readStore(dir)).items.get(id),
  }
}

const WIDE = '  Touches: src/content/arenas/, docs/game-design.md'

test('B49: the main chat replaces the line in place; History has old, new and why; nothing else changes', async () => {
  const b = await board([step('B1', 'in progress', ['  What it does.', WIDE, '  More words.', '  Touches: tools/old.mjs'], ['Owner: Units'])])
  try {
    const before = await b.read('B1')
    const done = await b.as('Main')({ id: 'B1', text: 'src/content/layouts/world2/, docs/game-design.md', why: 'it only adds world2' })
    assert.equal(done.ok, true, done.why)
    const after = await b.read('B1')
    assert.deepEqual(after.sections.get('Context').filter(one => one.trim() !== ''), ['  What it does.', '  Touches: src/content/layouts/world2/, docs/game-design.md', '  More words.'])
    assert.deepEqual(touchesOf(after).map(one => one.path), ['src/content/layouts/world2', 'docs/game-design.md'])
    const last = after.sections.get('History').at(-1)
    assert.ok(last.includes('"src/content/arenas/, docs/game-design.md; tools/old.mjs" → "src/content/layouts/world2/, docs/game-design.md" (it only adds world2)'), last)
    for (const key of ['State', 'Owner', 'Title']) assert.equal(valueOf(after, key), valueOf(before, key))
  } finally { await rm(b.dir, { recursive: true, force: true }) }
})

test('B49: a Touches section and a step without a line become the one line in Context', async () => {
  const b = await board([step('B1', 'refined', ['  Words.'], [], ['## Touches', 'src/wide/', '']), step('B2', 'new', ['  Words.'])])
  try {
    assert.deepEqual(touchesOf(await b.read('B1')).map(one => one.path), ['src/wide'])
    const done = await b.as('Main')({ id: 'B1', text: 'Touches: src/narrow.mjs', why: 'narrower' })
    assert.equal(done.ok, true, done.why)
    const one = await b.read('B1')
    assert.equal(one.sections.has('Touches'), false)
    assert.deepEqual(touchesOf(one).map(two => two.path), ['src/narrow.mjs'])
    assert.equal((await b.as('Main')({ id: 'B2', text: 'src/first.mjs', why: 'it had none' })).ok, true)
    assert.ok((await b.read('B2')).sections.get('History').at(-1).includes('"(none)" → "src/first.mjs"'))
  } finally { await rm(b.dir, { recursive: true, force: true }) }
})

test('B49: refused for a done or dropped step, any chat but main, the person, no why and a line with no path', async () => {
  const b = await board([step('B1', 'done', [WIDE]), step('B2', 'dropped', [WIDE]), step('B3', 'in progress', [WIDE], ['Owner: Units'])])
  try {
    const ok = { text: 'src/narrow.mjs', why: 'narrower' }
    assert.equal((await b.as('Main')({ id: 'B1', ...ok })).status, 409)
    assert.equal((await b.as('Main')({ id: 'B2', ...ok })).status, 409)
    for (const other of [b.as('Units'), b.as('Advisor'), b.person]) assert.equal((await other({ id: 'B3', ...ok })).status, 403)
    assert.equal((await b.as('Main')({ id: 'B3', text: 'src/narrow.mjs' })).status, 400)
    for (const text of ['', '   ', 'tests/', 'test', 'Touches:', 'the words of nothing here']) {
      assert.equal((await b.as('Main')({ id: 'B3', text, why: 'x' })).status, 400, text)
    }
    assert.ok((await b.read('B3')).sections.get('Context').includes(WIDE))
  } finally { await rm(b.dir, { recursive: true, force: true }) }
})

test('B49: the step that waited on the false overlap may go out at the next hand-out', async () => {
  const b = await board([
    step('B41', 'in progress', ['  Touches: src/content/arenas/, src/content/worldMaps.ts'], ['Owner: Units']),
    step('B10', 'refined', ['  Touches: src/content/arenas/warmup.json'], ['Refined: ready']),
  ])
  const give = async () => {
    const { items } = await readStore(b.dir)
    return mayMove(DEFAULT_FLOW, items.get('B10'), 'queued', 'server', { store: { items } })
  }
  try {
    const held = await give()
    assert.equal(held.ok, false)
    assert.ok(held.why.includes('B41 is in progress'), held.why)
    assert.equal((await b.as('Main')({ id: 'B41', text: 'src/content/layouts/world2/, src/content/worldMaps.ts', why: 'it only adds world2' })).ok, true)
    const free = await give()
    assert.equal(free.ok, true, free.why)
  } finally { await rm(b.dir, { recursive: true, force: true }) }
})

// B1887: the docs every board step edits don't hold a hand-out.
const touching = (id, state, said) => step(id, state, [`  Touches: ${said}`], state === 'refined' ? ['Refined: ready'] : ['Owner: Units'])
const held = (taken, ready) => overlapIn(new Map([['B1', touching('B1', 'in progress', taken)], ['B2', touching('B2', 'refined', ready)]]), touching('B2', 'refined', ready))

test('B1887: steps that share only the shared docs do not hold each other', () => {
  const docs = ['worker-board/DESIGN.md', 'worker-board DESIGN.md', 'DESIGN.md', 'worker-board/roles/partner.md', 'worker-board roles/worker.md', 'roles/partner.md', 'worker-board worker-board/DESIGN.md']
  for (const doc of docs) assert.equal(held(`worker-board/src/a.mjs, ${doc}`, `worker-board/src/b.mjs, ${doc}`), null, doc)
  // Only one side names the doc, the other the whole repository; and a step left with only docs.
  assert.equal(held('worker-board', 'worker-board DESIGN.md'), null)
  assert.equal(held('worker-board DESIGN.md', 'worker-board'), null)
  assert.equal(held('DESIGN.md', 'DESIGN.md'), null)
})

test('B1887: a shared code file still holds, and the words name it', () => {
  const found = held('worker-board DESIGN.md, server.mjs', 'worker-board DESIGN.md, server.mjs')
  assert.equal(found?.theirs, 'worker-board server.mjs')
  assert.equal(found.mine, 'worker-board server.mjs')
  assert.equal(held('worker-board', 'worker-board/server.mjs')?.id, 'B1')
})

test('B1887: other docs still hold', () => {
  for (const doc of ['worker-board/README.md', 'worker-board/ANY-PROJECT-PLAN.md', 'worker-board/docs/DESIGN.md', 'worker-board/roles', 'my-game/DESIGN.md', 'my-game roles/partner.md', 'worker-board/docs/roles/x.md', 'worker-board/roles/sub/x.md', 'worker-board/roles/x.md.bak', 'worker-board/DESIGN.md.orig']) {
    assert.equal(held(doc, doc)?.id, 'B1', doc)
  }
})

test('B1887: the hand-out gives the step, and a Touches line of only DESIGN.md is still accepted', async () => {
  const b = await board([touching('B1', 'in progress', 'worker-board DESIGN.md, src/a.mjs'), touching('B2', 'refined', 'worker-board DESIGN.md, src/b.mjs')])
  try {
    const { items } = await readStore(b.dir)
    const free = mayMove(DEFAULT_FLOW, items.get('B2'), 'queued', 'server', { store: { items } })
    assert.equal(free.ok, true, free.why)
    const done = await b.as('Main')({ id: 'B2', text: 'worker-board DESIGN.md', why: 'docs only' })
    assert.equal(done.ok, true, done.why)
  } finally { await rm(b.dir, { recursive: true, force: true }) }
})
