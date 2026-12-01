// B1629 with the go-live line (P3), by the real calls (`work line`, the board's refresh, `line-landed`, `line-returned`, `line-out`):
// the record of the owed result check stands once per hand-in and holds whatever the step's text says at the landing; a step in the
// line is not refined, and one that comes back with its round open wakes the partner (chat 1's review, points 5 to 7: the holder is
// shown every point its self-check asks for). Made-up samples only.

import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { lineApply } from '../../src/goliveRunner.mjs'
import { WAKES_AFTER } from '../../src/work/api.mjs'
import { DEFAULT_FLOW } from '../../src/work/flow.mjs'
import { lineFileOf, readLine } from '../../src/work/goliveLine.mjs'
import { isReady } from '../../src/work/guards.mjs'
import { valueOf } from '../../src/work/item.mjs'
import { reconcile } from '../../src/work/reconcile.mjs'
import { owesResultCheck } from '../../src/work/resultCheck.mjs'
import { readStore, share } from '../../src/work/store.mjs'
import { workLineWhy } from '../../src/work/workLines.mjs'
import { LAMP, NOW, ROLES, fresh, item, items, openQa, remove } from '../qaKit.mjs'
import { queueFor } from '../queueFor.mjs'

// B917: these tests edit store files by hand and read at once; on the board a hand edit shows within share.ms.
share.ms = 0

const MIN = 60_000
const HEAD = '1'.repeat(40)
const LAMP_NONE = { ...LAMP, standard: 'none (a rule of the board, no look)' }
const TICKED = ['pass: a lamp at every bench', 'pass: warm yellow light, never white']
const OWES = 'server: owes a result check: 2 agreed points'
const STILL = 'server: owes a result check: the one owed since its last report has not passed'
const ok = done => {
  assert.equal(done.ok, true, done.why)
  return done
}
const said = async (store, id) => ((await item(store.dir, id)).sections.get('History') ?? []).map(one => one.replace(/^- \S+ \S+ /, ''))
const records = async (store, id) => (await said(store, id)).filter(one => /: owes (?:a|no) result check\b/.test(one))
const state = async (store, id) => valueOf(await item(store.dir, id), 'State')
const owes = async (store, id) => owesResultCheck(await item(store.dir, id), await items(store.dir))

async function withLine(work) {
  const data = await mkdtemp(join(tmpdir(), 'owed-line-'))
  const store = await fresh({ lineFile: lineFileOf(data), lineGit: async () => ({ remoteHead: HEAD, worktrees: [] }), chats: Object.keys(ROLES) })
  // Part B (chat 1's re-check): the line is on only where the person's own flow.json says so; no file at all keeps it off.
  await writeFile(join(store.dir, 'flow.json'), JSON.stringify(DEFAULT_FLOW))
  try {
    await work(store)
  } finally {
    await remove(store.dir)
    await rm(data, { recursive: true, force: true })
  }
}
async function byHand(store, id, change) {
  const file = join(store.dir, `${id}.md`)
  const text = await readFile(file, 'utf8')
  const next = change(text)
  assert.notEqual(next, text, 'the hand edit changes the file')
  await writeFile(file, next)
}
/** The step's points gone from its file, its Standard none. */
const emptied = text => text.replace(/\n## What we build\n[\s\S]*?(?=\n## |$)/, '').replace(/\n {2}What we build:\n(?: {2}- .*\n)+/, '\n')

/** The moves the board's refresh names. */
async function refresh(store) {
  const read = await readStore(store.dir)
  return reconcile({ store: read, flow: read.flow, lanes: [], now: NOW + 10 * MIN, times: { graceMs: 10 * MIN, askMs: 60 * MIN, idleMs: 30 * MIN }, prefix: '' }).moves
}
async function give(store, id) {
  await queueFor(store.dir, id, 'Lamplighter', { now: NOW + MIN })
  ok(await store.lamplighter({ action: 'take', minutes: 30, id, branch: 'b2-x' }))
}
async function atWork(store, lamp = LAMP_NONE) {
  const { result: { id } } = ok(await store.partner(lamp))
  await give(store, id)
  return id
}
const lineUp = (store, id, points = TICKED) => store.lamplighter({ action: 'line', id, branch: 'b2-x', head: HEAD, go: 'go for the lamps · 15:24', result: 'Every path has a warm lamp.', points })
const landed = (store, id) => store.server({ action: 'line-landed', id, merged: HEAD.slice(0, 8), result: 'Every path has a warm lamp.' })
/** The line gives the step back as its runner does: the call, then its item taken out of the line's file. */
async function returned(store, id) {
  const done = ok(await store.server({ action: 'line-returned', id, why: 'the gate failed' }))
  await writeFile(store.ctx.lineFile, JSON.stringify({ ...(await readLine(store.ctx.lineFile)), items: [] }))
  return done
}

test('in the line: one record, no move by a refresh, no refine; the owed check holds when its points are gone at the landing', () => withLine(async store => {
  const id = await atWork(store)
  ok(await lineUp(store, id))
  assert.equal(await state(store, id), 'in line')
  assert.deepEqual(await records(store, id), [OWES])
  assert.equal(await owes(store, id), true)
  assert.deepEqual(await refresh(store), [], 'a refresh moves nothing in the line')
  const file = join(store.dir, `${id}.md`)
  const before = await readFile(file, 'utf8')
  for (const body of [{ action: 'refine', id, summary: 'Another way.' }, { action: 'refined', id, what: ['a lamp at the gate'], size: '1 h' }]) {
    const refused = await store.partner(body)
    assert.deepEqual([refused.ok, refused.status], [false, 409], body.action)
    assert.match(refused.why, /is in line: a reported step is not refined.* If the line gives it back, call refined then\.$/)
  }
  assert.equal(await readFile(file, 'utf8'), before)
  await byHand(store, id, emptied)
  assert.equal(await owes(store, id), true, 'its points gone in the line')
  ok(await landed(store, id))
  assert.deepEqual(await records(store, id), [OWES], 'the landing writes no second record')
  assert.ok((await said(store, id)).at(-1).endsWith('server: check pending'))
  assert.equal(await owes(store, id), true)
  ok(await store.server({ action: 'check', id, passed: true, lines: ['work in garden'] }))
  assert.equal(await state(store, id), 'review')
  assert.notEqual(await openQa(store.dir, id), null)
  assert.deepEqual(await refresh(store), [])
}))

test('a return and a second hand-in: each hand-in has its own record, right in both', () => withLine(async store => {
  const id = await atWork(store)
  ok(await lineUp(store, id))
  await returned(store, id)
  assert.equal(await state(store, id), 'refined')
  assert.deepEqual((await item(store.dir, id)).sections.get('What we build'), ['- a lamp at every bench', '- warm yellow light, never white', '- Not in it: new paths'])
  assert.deepEqual([await records(store, id), await owes(store, id)], [[OWES], true])
  // Its points are emptied before the second hand-in: the check owed since the first one stays owed.
  await give(store, id)
  await byHand(store, id, emptied)
  ok(await lineUp(store, id))
  assert.deepEqual(await records(store, id), [OWES, STILL])
  ok(await landed(store, id))
  ok(await store.server({ action: 'check', id, passed: true, lines: ['work in garden'] }))
  assert.deepEqual([await state(store, id), await records(store, id)], ['review', [OWES, STILL]])
  assert.notEqual(await openQa(store.dir, id), null)

  // Refined again between the two: the second record counts the new points.
  const other = await atWork(store, { ...LAMP_NONE, title: 'Light the porch' })
  ok(await lineUp(store, other))
  await returned(store, other)
  ok(await store.partner({ action: 'refine', id: other, summary: 'The gate only.' }))
  ok(await store.partner({ action: 'refined', id: other, what: ['a lamp at the gate'], size: '1 h' }))
  await give(store, other)
  ok(await lineUp(store, other, ['pass: a lamp at the gate']))
  assert.deepEqual(await records(store, other), [OWES, 'server: owes a result check: 1 agreed point'])
}))

test('a step that went in the line before the record gets one as it lands', () => withLine(async store => {
  const id = await atWork(store)
  ok(await lineUp(store, id))
  await byHand(store, id, text => text.replace(/^- .* server: owes a result check.*\n/m, ''))
  ok(await landed(store, id))
  assert.deepEqual((await said(store, id)).slice(-2), [OWES, 'server: check pending'])
}))

test('back from the line with its round open: the partner is woken to call refined, and the step is ready after it', () => withLine(async store => {
  for (const way of ['line-returned', 'line-out']) {
    const id = await atWork(store, { ...LAMP_NONE, title: `Light the lamps (${way})` })
    ok(await store.partner({ action: 'refine', id, summary: 'The gate too.' }))
    ok(await lineUp(store, id))
    assert.equal((await store.partner({ action: 'refined', id, what: ['a lamp at the gate'], size: '1 h' })).status, 409)
    const back = way === 'line-returned' ? await returned(store, id) : ok(await store.keeper({ action: 'line-out', id }))
    assert.deepEqual(back.result.wake, { to: 'Partner', id, kind: 'round-back', line: `${id} is back from the line and its round 2 is open: call refined` }, way)
    const ready = async () => isReady(await item(store.dir, id), { store: { items: await items(store.dir) } })
    assert.deepEqual([await state(store, id), await ready()], ['refined', false])
    // The word matters until the round is ready (the outbox's judge).
    const word = { command: 'work', kind: 'round-back', to: 'Partner', about: id, at: NOW }
    assert.equal(workLineWhy(word, await items(store.dir)), null)
    ok(await store.partner({ action: 'refined', id, what: ['a lamp at the gate'], size: '1 h' }))
    assert.equal(await ready(), true, way)
    assert.equal(workLineWhy(word, await items(store.dir)), `${id}'s round is ready`)
    await give(store, id)
    assert.equal(workLineWhy(word, await items(store.dir)), `${id} is in progress now, not back on the list`)
    assert.equal(workLineWhy(word, new Map()), `${id} is gone`)
  }
  // No round open: nobody is woken.
  const plain = await atWork(store, { ...LAMP_NONE, title: 'Light the gate' })
  ok(await lineUp(store, plain))
  assert.equal((await returned(store, plain)).result.wake, null)
}))

test('the word goes out: the line\'s runner sends its wakes after a call that went through, the main chat\'s line-out after its answer', async () => {
  const calls = []
  const apply = answer => lineApply({ workAction: async (body, as) => { calls.push([body.action, as]); return answer }, reset: () => calls.push('reset'), wake: async done => calls.push(['wake', done.result.wake]) })
  const done = { ok: true, result: { wake: { to: 'Partner' } } }
  assert.equal(await apply(done)({ action: 'line-returned' }), done)
  assert.deepEqual(calls.splice(0), [['line-returned', 'server'], 'reset', ['wake', { to: 'Partner' }]])
  const refused = { ok: false, why: 'not in the go-live line' }
  assert.equal(await apply(refused)({ action: 'line-returned' }), refused)
  assert.deepEqual(calls, [['line-returned', 'server']])
  assert.deepEqual([...WAKES_AFTER].sort(), ['escalate', 'line-out', 'partner-answer', 'words'])
  const server = await readFile(new URL('../../server.mjs', import.meta.url), 'utf8')
  assert.match(server, /if \(WAKES_AFTER\.has\(body\?\.action\)\) afterAnswer\(.*sendWakes\(done\)/)
  assert.match(server, /apply: lineApply\(\{[\s\S]{0,300}wake: done => loops\.run\('golive-wake', \(\) => sendWakes\(done\)\)/)
})

test('a round open on a long step: "work next shows them all" is true, its holder sees every point it must tick', () => withLine(async store => {
  const long = Array.from({ length: 17 }, (_, n) => `point ${n + 1}: ${'a lamp that shines warm on every bench of the garden path and never blinds a guest; '.repeat(3)}end ${n + 1}`)
  const id = await atWork(store, { ...LAMP_NONE, what: long })
  ok(await store.partner({ action: 'refine', id, summary: 'The gate too.' }))
  const points = (await item(store.dir, id)).sections.get('What we build')
  assert.equal(points.length, 17)
  const next = ok(await store.lamplighter({ action: 'next' })).result.text
  for (const refused of [await store.lamplighter({ action: 'report', id, result: 'Done.', merged: 'c0ffee1' }), await lineUp(store, id), await lineUp(store, id, [])]) {
    assert.equal(refused.status, 400)
    assert.match(refused.why, /… and \d+ more \(work next shows them all\)/)
    assert.match(refused.why, /- point 1: /)
  }
  for (const point of points) assert.ok(next.includes(`${point}\n`), point)
  assert.match(next, /## Agreed points from the last round \(round 2 is open;/)
  ok(await lineUp(store, id, points.map(one => `pass: ${one.slice(2)}`)))
  assert.deepEqual(await records(store, id), ['server: owes a result check: 17 agreed points'])
}))
