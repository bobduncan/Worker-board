// B1299: a step that reported no change because another step built its work ("No change: B1279 built all of this") is
// checked by nobody who built that other step. Seen live on 2026-11-21: a fix reported no change, naming the step that had
// built it; its Quality Assurance task barred only the fix's own builder and went to the named step's builder, who passed it.
// The not-by rule (qaTask.mjs `barredFrom`, read by the hand-out, the give, the pin and the check's filing) now also bars the
// builders of the steps a no-change report names. Made-up words in the live shape.

import assert from 'node:assert/strict'
import test from 'node:test'

import { idleWorkers, match, readyList } from '../../src/work/handOut.mjs'
import { newestReportOf, valueOf } from '../../src/work/item.mjs'
import { barredFrom, checkBarredOf, namedBuildersOf } from '../../src/work/qaTask.mjs'
import { readItemFile, writeItem } from '../../src/work/store.mjs'
import { queueFor } from '../queueFor.mjs'
import { LAMP, NOW, fresh, item, items, qaOf, remove, reported } from '../qaKit.mjs'

const MIN = 60_000

/** A step of the store's shape: `head` its head fields, `context` its Context lines, `history` its History lines. */
const step = (head, { context = [], history = [] } = {}) => ({ head: new Map([['Kind', 'step'], ...Object.entries(head)]), sections: new Map([['Context', context], ['History', history]]) })
/** A report line as the work tool writes it into a step's Context. */
const reportLine = (who, at, result, again = false) => `  Reported ${again ? 'again ' : ''}by ${who} on 2026-11-21 at ${at}: ${result}`
const NO_CHANGE_REPORT = 'Context: A started worker could wait for hours. Change: No change: B1279 built all of this and is live (main 11b1944e, landed on the lead\'s go). The board now starts a free worker through its own wake. Details: the root B1270 asked for it.'

/** The live shape of 2026-11-21: B1271 and B1279 built by Worker 3; B1286 (a fix of B1271) by Worker 4, reported no change at 10:04; its check B1298. */
function liveShape({ report = NO_CHANGE_REPORT } = {}) {
  const took = who => [`- 2026-11-20 20:00 ${who}: queued → taken`, `- 2026-11-20 20:00 ${who}: taken → in progress`]
  return new Map([
    ['B1270', step({ Id: 'B1270', State: 'done', Owner: 'Worker 7' }, { history: took('Worker 7') })],
    ['B1271', step({ Id: 'B1271', State: 'review', Owner: 'Worker 3' }, { history: took('Worker 3') })],
    ['B1279', step({ Id: 'B1279', State: 'done', Owner: 'Worker 3' }, { history: took('Worker 3') })],
    ['B1286', step({ Id: 'B1286', State: 'review', Owner: 'Worker 4', 'Fix of': 'B1271' }, { context: ['  Fix of B1271: the result check by Worker 4 failed on 3 points.', reportLine('Worker 4', '10:04', report)],
      history: [...took('Worker 4'), '- 2026-11-21 10:04 Worker 4: in progress → review', '- 2026-11-21 10:04 server: owes a result check: 6 agreed points', '- 2026-11-21 10:04 server: check passed with warnings: result named | warnings: no change made'] })],
    ['B1298', step({ Id: 'B1298', State: 'refined', Checks: 'B1286', 'Not by': 'Worker 4', Refined: 'ready' })],
  ])
}

test('B1299 live case: the check of B1286 bars Worker 4 and Worker 3, whose B1279 its no-change report names', () => {
  const all = liveShape()
  assert.deepEqual(namedBuildersOf(all.get('B1286'), all), ['Worker 3'])
  assert.deepEqual(barredFrom(all.get('B1298'), all), ['Worker 4', 'Worker 3'])
  // The hand-out: the ready list's Not by, and the match never gives it to Worker 3.
  const ready = readyList(all, { now: NOW, focus: null, beyondFocus: true }).ready.find(one => one.id === 'B1298')
  assert.deepEqual(ready.notBy, ['Worker 4', 'Worker 3'])
  const lane = name => ({ name, state: 'free', isMain: false, isLeftover: false, isRunning: true, model: 'claude-sonnet-5-5', report: { state: 'idle', since: NOW, background: false, at: NOW } })
  const entry = { ...ready, notBy: ['Worker 4'] }
  const only3 = idleWorkers([lane('Worker 3')], { items: all })
  assert.deepEqual(match({ ready: [entry], idle: only3, items: all }), [], 'only Worker 3 is free: the check waits')
  const both = idleWorkers([lane('Worker 3'), lane('Worker 5')], { items: all })
  assert.deepEqual(match({ ready: [entry], idle: both, items: all }).map(one => one.chat), ['Worker 5'])
})

test('B1299: what a no-change report names and what it does not', () => {
  // A report with a change adds no one, even when it names the step.
  const changed = liveShape({ report: 'Context: A worker waited. Change: The wake now goes on after B1279\'s refusal. Details: tests.' })
  assert.deepEqual(namedBuildersOf(changed.get('B1286'), changed), [])
  assert.deepEqual(barredFrom(changed.get('B1298'), changed), ['Worker 4'])
  // A moot reason that names no step adds no one.
  const moot = liveShape({ report: 'Context: A worker waited. Change: No change: the person decided to keep the old wake. Details: none.' })
  assert.deepEqual(barredFrom(moot.get('B1298'), moot), ['Worker 4'])
  // Only the reason counts: an id in the report's Details (B1270, built by Worker 7) bars nobody.
  assert.equal(barredFrom(liveShape().get('B1298'), liveShape()).includes('Worker 7'), false)
  // The step itself and an id not in the store are skipped.
  const self = liveShape({ report: 'Change: No change: B1286 and B9999 hold all of this already. Details: none.' })
  assert.deepEqual(namedBuildersOf(self.get('B1286'), self), [])
  // The newest report counts, also one made again: an older no-change report is no longer read.
  const again = liveShape()
  again.get('B1286').sections.get('Context').push(`${reportLine('Worker 4', '11:00', 'Context: A worker waited. Change: The wake is mended here. Details: tests.', true)} (merged 9abc123)`)
  assert.deepEqual(newestReportOf(again.get('B1286')), { result: 'Context: A worker waited. Change: The wake is mended here. Details: tests.', merged: '9abc123' })
  assert.deepEqual(namedBuildersOf(again.get('B1286'), again), [])
  // A named step counts with its own fix chain.
  const chained = liveShape()
  chained.set('B1290', step({ Id: 'B1290', State: 'done', Owner: 'Worker 6', 'Fix of': 'B1279' }))
  assert.deepEqual(namedBuildersOf(chained.get('B1286'), chained), ['Worker 3', 'Worker 6'])
})

test('B1299: a fix chain step that reported no change counts; a named step\'s own no-change reason is not followed', () => {
  // The check of B1271 (the root, built by Worker 3): its fix B1286 reported no change naming B1279, built by Worker 8 here.
  const all = liveShape()
  all.set('B1279', step({ Id: 'B1279', State: 'done', Owner: 'Worker 8' }))
  assert.deepEqual(checkBarredOf(all.get('B1271'), all), ['Worker 3', 'Worker 4', 'Worker 8'])
  // One level only: B1279's own no-change report naming B1277 (Worker 9) does not bar Worker 9.
  all.set('B1277', step({ Id: 'B1277', State: 'done', Owner: 'Worker 9' }))
  all.get('B1279').sections.get('Context').push(reportLine('Worker 8', '09:00', 'Change: No change: B1277 built all of this already. Details: none.'))
  assert.deepEqual(checkBarredOf(all.get('B1286'), all), ['Worker 4', 'Worker 8'])
})

test('B1299 through the work API: a new QA task stores the named builder in its Not by; the give, the pin and the filing refuse it', async () => {
  const store = await fresh()
  try {
    // Lamplighter built the work (the live B1279); Spare's step reports that it changed nothing.
    const { id: built } = await reported(store)
    const made = await store.partner({ ...LAMP, title: 'Light the pond lamps' })
    assert.equal(made.ok, true, made.why)
    const id = made.result.id
    assert.equal((await queueFor(store.dir, id, 'Spare', { now: NOW + MIN })).ok, true)
    assert.equal((await store.spare({ action: 'take', minutes: 30, id, branch: 'none' })).ok, true)
    const result = `Context: The pond lamps were asked for. Change: No change: ${built} built all of this and it is live. Details: none.`
    const done = await store.spare({ action: 'report', id, result, merged: 'none', points: ['pass: a lamp at every bench', 'pass: warm yellow light, never white'] })
    assert.equal(done.ok, true, done.why)
    assert.equal((await store.server({ action: 'check', id, passed: true, lines: ['no change made'] })).ok, true)
    const qa = await qaOf(store, id)
    assert.equal(valueOf(await item(store.dir, qa), 'Not by'), 'Spare, Lamplighter')
    assert.deepEqual(barredFrom(await item(store.dir, qa), await items(store.dir)), ['Spare', 'Lamplighter'])
    // The give and the pin refuse Lamplighter; Checker gets it.
    const give = await store.server({ action: 'advance', id: qa, to: 'queued', for: 'Lamplighter' })
    assert.deepEqual([give.ok, give.status], [false, 409])
    const pin = await store.person({ action: 'pin', id: qa, for: 'Lamplighter' })
    assert.deepEqual([pin.ok, pin.status], [false, 409])
    // A task made before this rule (its stored Not by: Spare only) still bars Lamplighter: the rule reads the store now.
    const file = await readItemFile(store.dir, qa)
    assert.equal((await writeItem(store.dir, { ...file.item, head: new Map(file.item.head).set('Not by', 'Spare') }, undefined, { expected: file.text })).ok, true)
    assert.deepEqual(barredFrom(await item(store.dir, qa), await items(store.dir)), ['Spare', 'Lamplighter'])
    const again = await store.server({ action: 'advance', id: qa, to: 'queued', for: 'Lamplighter' })
    assert.deepEqual([again.ok, again.status], [false, 409])
    assert.match(again.why, /Lamplighter built B\d+ \(or a fix of it\), so it does not check it/)
    // Forced past the give (a hand-written store): Lamplighter may hold the task, but its filing is refused.
    assert.equal((await queueFor(store.dir, qa, 'Lamplighter', { now: NOW + 2 * MIN })).ok, true)
    assert.equal((await store.lamplighter({ action: 'take', minutes: 30, id: qa })).ok, true)
    const filed = await store.lamplighter({ action: 'checked', size: '30 min', id, evidence: 'none (test)', points: ['pass: a lamp at every bench', 'pass: warm yellow light, never white'] })
    assert.deepEqual([filed.ok, filed.status], [false, 403])
    assert.match(filed.why, /but Lamplighter built B\d+ or a fix of it: a builder never files its check/)
    assert.equal(valueOf(await item(store.dir, id), 'State'), 'review')
  } finally {
    await remove(store.dir)
  }
})
