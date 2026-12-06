// B1703 (chat 1's B1668 review, 2026-12-01): the hand-over's safety net takes a given task back whatever fails. The parts one by one:
// the net goes by the step (decide), the envelope ends in ONE line that is undone when its write fails (the outbox's endHandover), and
// the look runs the pass after a failed delivery and shows the pass's failures (deliverAndPass). The played cases with the real
// parts are in handoverNetPlayed.test.mjs. Made-up names and times only.

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rename, rm, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { loopRecord } from '../../src/loops.mjs'
import { fileStore, memoryStore } from '../../src/store.mjs'
import { HANDOVER_COMMAND, HANDOVER_MOD, LIMIT_WHY, LOST_WHY, NET_MS, NOT_TAKEN_WHY, PAUSED_WHY, STATES, UNANSWERED_WHY, decide, lineFor } from '../../src/work/handover.mjs'
import { deliverAndPass, handOver } from '../../src/work/handoverBoard.mjs'
import { workApi } from '../../src/work/api.mjs'
import { forgetTold } from '../../src/work/giveBack.mjs'
import { parseItem, valueOf } from '../../src/work/item.mjs'
import { stamp } from '../../src/work/migrate.mjs'
import { checkpointLine } from '../../src/work/pause.mjs'
import { readStore, writeStore } from '../../src/work/store.mjs'

const MIN = 60_000
const at = (h, m, s = 0) => new Date(2026, 10, 3, h, m, s).getTime()
const file = head => parseItem(`${Object.entries(head).map(([key, value]) => `${key}: ${value}`).join('\n')}\n`)
const step = (id, state, more = {}) => file({ Id: id, Kind: 'step', Title: `Task ${id}`, State: state, Since: '2026-11-03 10:00', ...(state === 'refined' ? { Refined: 'ready' } : {}), ...more })
const mapOf = items => new Map(items.map(item => [item.head.get('Id'), item]))
const ready = (...ids) => ids.map(id => ({ id, rank: 2, keptFor: null, keptUntil: null, pinned: null }))
const W1 = { name: 'W1', state: 'free', isMain: false, isLeftover: false, isRunning: true, mod: HANDOVER_MOD, model: 'claude-sonnet-5-5', report: { state: 'idle', since: at(9, 0), background: false, at: at(9, 0) } }
const heard = now => ({ ...W1, report: { ...W1.report, at: now } })
/** B1 given to W1 at 10:00 (its Since), B2 ready on the list. */
const given = (since = '2026-11-03 10:00') => mapOf([step('B1', 'queued', { Owner: 'W1', Since: since }), step('B2', 'refined')])
const envelope = (more = {}) => ({ id: 'e1', at: at(10, 0), to: 'W1', command: HANDOVER_COMMAND, kind: 'task', step: 'B1', clear: null, restart: false, set: null, line: lineFor('B1'), state: 'waiting', ...more })

test('the net goes by the step: an envelope whose net fired while its step is still queued for the worker takes it back again at each pass, with no second mark (mutant: netAt ends the retries)', () => {
  const marked = envelope({ state: 'dropped', netAt: at(10, 10) })
  for (const now of [at(10, 11), at(10, 40), at(14, 0)]) {
    const again = decide({ worker: heard(now), items: given(), ready: ready('B2'), envelopes: [marked], now })
    assert.deepEqual(again.takeBack, { id: 'B1', why: UNANSWERED_WHY }, `at ${new Date(now).toTimeString().slice(0, 5)}`)
    assert.equal(again.net, null, 'no second mark')
    assert.equal(again.close, null, 'it is closed already')
    assert.equal(again.give, null, 'nothing else meanwhile')
  }
  // Once the step is back, the envelope's net is over: the worker reads as it did before this change.
  const back = decide({ worker: heard(at(10, 12)), items: mapOf([step('B1', 'refined'), step('B2', 'refined')]), ready: ready('B1', 'B2'), envelopes: [marked], now: at(10, 12) })
  assert.equal(back.takeBack, null)
})

test('the net as before for a waiting envelope: the take-back, the close and the one mark in the same decision at 10 minutes', () => {
  const early = decide({ worker: heard(at(10, 9, 59)), items: given(), ready: ready('B2'), envelopes: [envelope()], now: at(10, 9, 59) })
  assert.deepEqual([early.takeBack, early.net, early.give], [null, null, null])
  const due = decide({ worker: heard(at(10, 10)), items: given(), ready: ready('B2'), envelopes: [envelope()], now: at(10, 10) })
  assert.deepEqual([due.takeBack, due.net, due.close], [{ id: 'B1', why: UNANSWERED_WHY }, 'e1', 'e1'])
})

test('a give whose envelope was lost (the board ended before it was on file): handing for 10 minutes of running time from its Since, then back with its own words, no mark (mutants: no net without an envelope; 9 or 11 minutes; the off time counted; a lost envelope marked)', () => {
  const items = given()
  const at9 = decide({ worker: heard(at(10, 9, 59)), items, ready: ready('B2'), envelopes: [], now: at(10, 9, 59) })
  assert.deepEqual([at9.state, at9.give, at9.takeBack, at9.envelope], [STATES.HANDING, null, null, null], 'handing: nothing else meanwhile')
  const at10 = decide({ worker: heard(at(10, 10)), items, ready: ready('B2'), envelopes: [], now: at(10, 10) })
  assert.deepEqual(at10.takeBack, { id: 'B1', why: LOST_WHY })
  assert.equal(LOST_WHY, 'its hand-over was lost')
  assert.deepEqual([at10.net, at10.close, at10.give], [null, null, null], 'no mark, nothing to close, no give in the same decision')
  const at11 = decide({ worker: heard(at(10, 11)), items, ready: ready('B2'), envelopes: [], now: at(10, 11) })
  assert.deepEqual(at11.takeBack, { id: 'B1', why: LOST_WHY })
  // The time the board was off is left out: 12 clock minutes with 5 off are 7 of running time.
  const off = decide({ worker: heard(at(10, 12)), items, ready: ready('B2'), envelopes: [], now: at(10, 12), runningMs: from => at(10, 12) - from - 5 * MIN })
  assert.deepEqual([off.state, off.takeBack], [STATES.HANDING, null])
  assert.equal(NET_MS, 10 * MIN)
  // Once it is back, the worker is free and gets the next step at once: the lost envelope was not its fault.
  const after = decide({ worker: heard(at(10, 11)), items: mapOf([step('B1', 'refined'), step('B2', 'refined')]), ready: ready('B2', 'B1'), envelopes: [], now: at(10, 11) })
  assert.equal(after.takeBack, null)
  assert.equal(after.give?.id ?? after.give, 'B2')
})

test('a lost give goes back at once in a pause and with a full limit, like any other', () => {
  for (const [more, why] of [[{ paused: true }, PAUSED_WHY], [{ limitFull: true }, LIMIT_WHY]]) {
    const now = at(10, 2)
    const held = decide({ worker: heard(now), items: given(), ready: ready('B2'), envelopes: [], now, ...more })
    assert.equal(held.state, STATES.SUSPENDED)
    assert.equal(held.takeBack?.id, 'B1', why)
    assert.equal(held.close, null)
  }
})

test('an older envelope of the same step never counts for a new give whose own envelope was lost: the new give goes by its Since (mutant: an old envelope counts for a new give)', () => {
  // B1 was given at 09:00 (its net fired at 09:10, back), given again at 10:30 and that envelope was lost.
  const old = envelope({ id: 'e0', at: at(9, 0), state: 'dropped', netAt: at(9, 10) })
  const items = given('2026-11-03 10:30')
  const soon = decide({ worker: heard(at(10, 35)), items, ready: ready('B2'), envelopes: [old], now: at(10, 35) })
  assert.deepEqual([soon.state, soon.takeBack], [STATES.HANDING, null], 'not taken back at once as unanswered')
  const due = decide({ worker: heard(at(10, 40)), items, ready: ready('B2'), envelopes: [old], now: at(10, 40) })
  assert.deepEqual(due.takeBack, { id: 'B1', why: LOST_WHY })
  // A new give with its own envelope: only that one counts (made in the minute before its Since: the rounding).
  const own = envelope({ id: 'e2', at: at(10, 29, 59) })
  const fresh = decide({ worker: heard(at(10, 35)), items, ready: ready('B2'), envelopes: [old, own], now: at(10, 35) })
  assert.deepEqual([fresh.state, fresh.takeBack], [STATES.HANDING, null])
  const net = decide({ worker: heard(at(10, 40)), items, ready: ready('B2'), envelopes: [old, own], now: at(10, 40) })
  assert.deepEqual([net.takeBack, net.net], [{ id: 'B1', why: UNANSWERED_WHY }, 'e2'])
})

// Chat 1's early core review of B1703 (2026-12-03, .claude/plans/review-b1703-2026-12-03.md): findings 1+5, 3, 2 and the newer word.

test('review 1+5: an envelope is tied to its give by the give\'s own Since: a give stamped 2 minutes after its pass began keeps its envelope, its HELD and its net (mutant: the envelope judged by the pass\'s time)', () => {
  // The pass began at 10:00:00 (the envelope's `at`); the give reached the work API at 10:02:10 (its Since 10:02).
  const items = given('2026-11-03 10:02')
  const own = envelope({ givenSince: '2026-11-03 10:02' })
  const failed = { ...own, state: 'failed', settledAt: at(10, 3), failedAt: at(10, 3), outcome: { cleared: null, set: false, typed: false, restarted: null, background: false, why: 'the set did not run' } }
  const held = decide({ worker: heard(at(10, 4)), items, ready: ready('B2'), envelopes: [failed], now: at(10, 4) })
  assert.equal(held.state, STATES.HELD, 'HELD at once, not handing as a lost give')
  assert.equal(held.takeBack?.id, 'B1')
  const due = decide({ worker: heard(at(10, 10)), items, ready: ready('B2'), envelopes: [own], now: at(10, 10) })
  assert.deepEqual([due.takeBack, due.net], [{ id: 'B1', why: UNANSWERED_WHY }, 'e1'], 'its own net, with the mark')
  // An envelope written before B1703 (no givenSince) keeps the minute's slack.
  const older = decide({ worker: heard(at(10, 10)), items: given('2026-11-03 10:00'), ready: ready('B2'), envelopes: [envelope()], now: at(10, 10) })
  assert.equal(older.net, 'e1')
})

test('review 3: an envelope of an older give a minute before a re-give never counts for it: the re-give whose envelope was lost is a lost give, no mark (mutant: a time window in place of the give\'s Since)', () => {
  // B1 given at 10:00:20, taken back by a pause at 10:00:40 (E1 closed), given again at 10:01:15; that envelope lost at a restart.
  const e1 = envelope({ at: at(10, 0, 20), state: 'dropped', why: PAUSED_WHY, closedAt: at(10, 0, 40), givenSince: '2026-11-03 10:00' })
  const items = given('2026-11-03 10:01')
  const soon = decide({ worker: heard(at(10, 5)), items, ready: ready('B2'), envelopes: [e1], now: at(10, 5) })
  assert.deepEqual([soon.state, soon.takeBack, soon.net], [STATES.HANDING, null, null])
  const due = decide({ worker: heard(at(10, 11)), items, ready: ready('B2'), envelopes: [e1], now: at(10, 11) })
  assert.deepEqual([due.takeBack, due.net], [{ id: 'B1', why: LOST_WHY }, null])
})

test('review: a give whose own envelope stands behind a newer word to the worker keeps its net by the step: back at 10 minutes, never queued past it (mutant: only the newest envelope counts)', () => {
  const own = envelope({ givenSince: '2026-11-03 10:00' })
  const word = envelope({ id: 'e2', at: at(10, 1), step: null, line: 'back to you' })
  const early = decide({ worker: heard(at(10, 9, 59)), items: given(), ready: ready('B2'), envelopes: [own, word], now: at(10, 9, 59) })
  assert.deepEqual([early.takeBack, early.give], [null, null])
  const due = decide({ worker: heard(at(10, 10)), items: given(), ready: ready('B2'), envelopes: [own, word], now: at(10, 10) })
  assert.deepEqual([due.takeBack, due.net], [{ id: 'B1', why: UNANSWERED_WHY }, 'e1'])
})

test('review 2: a closed envelope with no answer and no net while its step is still queued (a pause\'s close whose take-back failed) goes back at once with its own why: no net, no mark (mutant: it waits for the net)', () => {
  const closed = envelope({ state: 'dropped', why: PAUSED_WHY, closedAt: at(10, 3), givenSince: '2026-11-03 10:00' })
  const now = at(10, 4)
  const again = decide({ worker: heard(now), items: given(), ready: ready('B2'), envelopes: [closed], now })
  assert.deepEqual([again.takeBack, again.net, again.close, again.give], [{ id: 'B1', why: PAUSED_WHY }, null, null, null])
})

// Chat 1's check of the fixes (2026-12-05): two gives of the same step in the same minute, the wake hold, by the give's number.
const gives = (n, since = '2026-11-03 10:00') => mapOf([parseItem(`Id: B1\nKind: step\nTitle: Task B1\nState: queued\nOwner: W1\nSince: ${since}\n\n## History\n${Array.from({ length: n }, (_, i) => `- ${since} server: refined → queued (given by the board to W1)${i === 0 ? '' : ''}`).join('\n')}\n`), step('B2', 'refined')])

test('check: a pause take-back and a re-give of the same step in the SAME minute, the new envelope lost: the old envelope never counts (its give number), a lost give, no mark (mutant: the give\'s Since, to the minute, in place of its number)', () => {
  // E1 was the first give (its number 1), taken by W1; the pause took B1 back; the re-give in the same minute (number 2) lost its envelope.
  const e1 = envelope({ state: 'taken', takenAt: at(10, 0, 10), giveNo: 1, givenSince: '2026-11-03 10:00' })
  const items = gives(2)
  const soon = decide({ worker: heard(at(10, 5)), items, ready: ready('B2'), envelopes: [e1], now: at(10, 5) })
  assert.deepEqual([soon.state, soon.takeBack, soon.net], [STATES.HANDING, null, null])
  const due = decide({ worker: heard(at(10, 10)), items, ready: ready('B2'), envelopes: [e1], now: at(10, 10) })
  assert.deepEqual([due.takeBack, due.net], [{ id: 'B1', why: LOST_WHY }, null])
  // The re-give's own envelope (number 2) counts.
  const e2 = envelope({ id: 'e2', at: at(10, 0, 40), giveNo: 2, givenSince: '2026-11-03 10:00' })
  const own = decide({ worker: heard(at(10, 11)), items, ready: ready('B2'), envelopes: [e1, e2], now: at(10, 11) })
  assert.deepEqual([own.takeBack, own.net], [{ id: 'B1', why: UNANSWERED_WHY }, 'e2'])
})

test('check (d): the wake hold for a give stamped 2 minutes after its pass began: no take-back while the asleep worker is being woken (mutant: the envelope judged by the pass\'s time)', () => {
  const asleep = now => ({ ...heard(now), isRunning: false, asleep: true })
  const own = envelope({ giveNo: 1, givenSince: '2026-11-03 10:02' })
  const held = decide({ worker: asleep(at(10, 15)), items: gives(1, '2026-11-03 10:02'), ready: ready('B2'), envelopes: [own], now: at(10, 15), wake: { state: 'on-its-way' } })
  assert.deepEqual([held.state, held.takeBack, held.net], [STATES.HANDING, null, null])
})

test('check (a): the B1160 resend of a set-refused envelope carries its give\'s tie, so it stays this give\'s envelope (mutant: the resend without the tie)', () => {
  const refused = envelope({ refused: true, state: 'failed', set: { model: 'claude-opus-5-5', effort: 'high' }, giveNo: 1, givenSince: '2026-11-03 10:00' })
  const now = at(10, 2)
  const again = decide({ worker: heard(now), items: gives(1), ready: ready('B2'), envelopes: [refused], now })
  assert.equal(again.envelope?.step, 'B1')
  assert.deepEqual([again.envelope?.giveNo, again.envelope?.givenSince], [1, '2026-11-03 10:00'])
})

test('check (b): a turn end that did not take its task, with a later rule deciding the worker (an older mod: its restart), still takes the task back at once (mutant: rules 3-5 drop the take-back)', () => {
  const typed = envelope({ state: 'delivered', deliveredAt: at(10, 1), settledAt: at(10, 1), giveNo: 1, outcome: { cleared: null, set: null, typed: true, restarted: null, background: false, why: null } })
  const now = at(10, 3)
  const older = { ...heard(now), mod: '0.27.0' }
  const ended = decide({ worker: older, items: gives(1), ready: ready('B2'), envelopes: [typed], now, installed: '0.40.0', event: { kind: 'turn-ended', since: at(10, 2) } })
  assert.equal(ended.state, STATES.RESTARTING)
  assert.deepEqual(ended.takeBack, { id: 'B1', why: NOT_TAKEN_WHY })
})

// The outbox's one line.

async function outboxOn(t) {
  const dir = await mkdtemp(join(tmpdir(), 'handover-net-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  const store = await fileStore(dir, at(10, 0))
  const path = join(dir, 'outbox.jsonl')
  return {
    // B1717: each line says who wrote it (`w`); these checks read the change alone.
    dir, store, lines: async () => (await readFile(path, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(line => {
      const { w, ...change } = JSON.parse(line)
      return change
    }),
    block: async () => { await rename(path, `${path}.aside`); await mkdir(path) },
    free: async () => { await rmdir(path); await rename(`${path}.aside`, path) },
  }
}

test('endHandover: the close and netAt go in one line; a taken envelope gets its mark and stays taken (mutants: two writes; a taken envelope closed)', async t => {
  const one = await outboxOn(t)
  await one.store.say(envelope())
  const before = (await one.lines()).length
  assert.equal(await one.store.endHandover('e1', { why: UNANSWERED_WHY, netAt: at(10, 10) }, at(10, 10)), true)
  const lines = await one.lines()
  assert.equal(lines.length, before + 1, 'one line')
  assert.deepEqual(lines.at(-1), { id: 'e1', state: 'dropped', why: UNANSWERED_WHY, closedAt: at(10, 10), netAt: at(10, 10) })
  // A taken one: the close is for a waiting one only.
  await one.store.say(envelope({ id: 'e2' }))
  await one.store.update('e2', { state: 'taken', takenAt: at(10, 1) })
  await one.store.endHandover('e2', { why: UNANSWERED_WHY, netAt: at(10, 11) }, at(10, 11))
  const taken = one.store.outbox().find(message => message.id === 'e2')
  assert.deepEqual([taken.state, taken.netAt, taken.why], ['taken', at(10, 11), undefined])
  assert.deepEqual((await one.lines()).at(-1), { id: 'e2', netAt: at(10, 11) })
  // Its mark alone, without a close.
  await one.store.say(envelope({ id: 'e3' }))
  await one.store.endHandover('e3', { netAt: at(10, 12) }, at(10, 12))
  assert.equal(one.store.outbox().find(message => message.id === 'e3').state, 'waiting')
})

test('endHandover: when its write fails nothing of it stands, in memory or on file, and the error comes back (mutants: its close stands; its netAt stands)', async t => {
  const one = await outboxOn(t)
  await one.store.say(envelope())
  const before = await one.lines()
  await one.block()
  await assert.rejects(one.store.endHandover('e1', { why: UNANSWERED_WHY, netAt: at(10, 10) }, at(10, 10)))
  await one.free()
  const message = one.store.outbox().find(each => each.id === 'e1')
  assert.deepEqual([message.state, message.netAt, message.why, message.closedAt], ['waiting', undefined, undefined, undefined])
  assert.equal('netAt' in message, false)
  assert.deepEqual(await one.lines(), before)
  // The next pass decides anew, and this time it is written.
  await one.store.endHandover('e1', { why: UNANSWERED_WHY, netAt: at(10, 11) }, at(10, 11))
  assert.deepEqual([message.state, message.netAt], ['dropped', at(10, 11)])
  // On file it is closed, with its mark: a restart never hands it out.
  const folded = Object.assign({}, ...(await one.lines()).filter(line => line.id === 'e1'))
  assert.deepEqual([folded.state, folded.netAt, folded.command], ['dropped', at(10, 11), HANDOVER_COMMAND])
})

test('endHandover: an answer of the chat that came during a write that failed stays; only what the call set goes back, and only while it still says so (mutant: the chat\'s answer undone too)', async () => {
  const store = memoryStore()
  await store.say(envelope())
  const message = store.outbox().find(each => each.id === 'e1')
  store.failWrites(true)
  // The write is under way (it fails later): in memory the envelope is closed at once, so nobody can take it meanwhile.
  const ending = store.endHandover('e1', { why: UNANSWERED_WHY, netAt: at(10, 10) }, at(10, 10))
  assert.equal(message.state, 'dropped')
  // The chat's answer during that write: delivered.
  Object.assign(message, { state: 'delivered', deliveredAt: at(10, 10) })
  await assert.rejects(ending)
  assert.equal(message.state, 'delivered', 'the answer stays')
  assert.equal(message.deliveredAt, at(10, 10))
  assert.equal('netAt' in message, false, 'the mark goes back')
  assert.equal('closedAt' in message, false)
})

// The look: the delivery, then the pass.

test('deliverAndPass: a delivery that always fails no longer keeps the pass from running, and still fails the look (mutant: the delivery\'s failure stops the pass)', async () => {
  const loops = loopRecord({ now: () => at(10, 0) })
  let passes = 0
  const look = () => deliverAndPass({
    deliver: async () => { throw new Error('the delivery failed') }, reset: () => {}, runPass: fn => loops.run('handover', fn),
    pass: async () => { passes += 1; return { decided: [], wrote: 0, failed: [] } },
  })
  await assert.rejects(look(), /the delivery failed/)
  await assert.rejects(look(), /the delivery failed/)
  assert.equal(passes, 2)
  // Off the sequence: no pass, the delivery's failure as before.
  await assert.rejects(deliverAndPass({ deliver: async () => { throw new Error('the delivery failed') }, reset: () => {}, runPass: null, pass: async () => { passes += 1 } }), /the delivery failed/)
  assert.equal(passes, 2)
})

test('deliverAndPass: the pass\'s failures fail the loop "handover" after the reads are reset, and clear at the next pass that works (mutants: the failure not shown; the reads not reset)', async () => {
  const loops = loopRecord({ now: () => at(10, 0) })
  const order = []
  const outcomes = [{ decided: [], wrote: 0, failed: ['B1 could not be taken back from W1: B1.md could not be written'] }, { decided: [], wrote: 1, failed: [] }, { decided: [], wrote: 0, failed: [] }]
  const look = () => deliverAndPass({
    deliver: async () => ({ moved: [], sent: [], withdrawn: [], closed: [] }), reset: () => order.push('reset'),
    runPass: fn => loops.run('handover', async () => { await fn(); order.push('passed') }), pass: async () => outcomes.shift(),
  })
  await look()
  const shown = () => JSON.stringify(loops.failing())
  assert.match(shown(), /B1 could not be taken back from W1: B1\.md could not be written/)
  assert.deepEqual(order, ['reset'], 'reset before the throw; the loop did not pass')
  await look()
  assert.deepEqual(order, ['reset', 'reset', 'passed'], 'a write resets too')
  await look()
  assert.deepEqual(order, ['reset', 'reset', 'passed', 'passed'], 'nothing written, nothing failed: no reset')
  assert.equal(shown(), '[]', 'the failure clears')
})

test('deliverAndPass: a delivery that moved or sent something resets the reads as before', async () => {
  let resets = 0
  await deliverAndPass({ deliver: async () => ({ moved: [1], sent: [], withdrawn: [], closed: [] }), reset: () => { resets += 1 }, runPass: null, pass: null })
  assert.equal(resets, 1)
})

// The holder's give-back (handOver's first branch).

test('a give-back whose "go on" line can\'t be closed: the answer still says the step went back, and the failure shows (mutant: the close\'s failure hides the give-back)', async t => {
  forgetTold()
  const T0 = at(10, 0)
  const dir = await mkdtemp(join(tmpdir(), 'handover-net-give-back-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  const held = { head: new Map(Object.entries({ Id: 'B12', Kind: 'step', Title: 'Hang the gate', State: 'in progress', Owner: 'Worker 1', Since: stamp(T0 - 30 * MIN), Branch: 'b12-gate', Checkpoint: checkpointLine({ commit: 'abc1234', next: 'write the tests', now: T0 - 10 * MIN }) })), sections: new Map([['History', [`- ${stamp(T0 - 30 * MIN)} Worker 1: queued → taken`, `- ${stamp(T0 - 30 * MIN)} Worker 1: taken → in progress`]]]), problem: null }
  await writeStore(dir, { items: new Map([['B12', held]]), activities: [{ name: 'Garden', isFocus: false, steps: ['B12'], notes: [], loose: [] }] }, undefined, { now: T0 - 60 * MIN })
  const roles = { Lead: 'main', 'Worker 1': 'worker' }
  const outbox = memoryStore()
  let n = 0
  const lane = now => ({ name: 'Worker 1', isMain: false, isLeftover: false, isRunning: true, state: 'interrupted', mod: HANDOVER_MOD, onSequence: true, report: { state: 'idle', since: T0, background: false, at: now } })
  const pass = now => handOver({
    lane: lane(now), state: { chats: [lane(now)], chatPrefix: '', readyList: { ready: [] }, limits: {}, gaps: [], restart: { main: 'Lead' } }, dir, outbox,
    apply: body => workApi(body, { dir, now, prefix: '', roleOf: chat => roles[chat] ?? null, chats: Object.keys(roles), as: 'server' }), config: { handover: 'sequence' }, now, newId: () => `e${(n += 1)}`, event: { kind: 'pass' }, log: () => {},
  })
  const line = await pass(T0 + 5 * MIN)
  assert.equal(line.envelope?.state, 'waiting')
  outbox.failWrites(true)
  const due = await pass(T0 + 20 * MIN).catch(error => ({ decision: {}, threw: String(error?.message ?? error) }))
  assert.equal(due.threw, undefined, 'the close\'s failure is in the answer, not thrown')
  assert.equal(due.decision.givenBack, true)
  assert.equal(due.failed, `B12's go-on line could not be closed for Worker 1: The outbox could not be written.`)
  assert.equal(valueOf((await readStore(dir)).items.get('B12'), 'State'), 'refined')
})
