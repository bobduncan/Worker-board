// B1657 (chat 1's F106, 2026-11-30; its design answer of 2026-12-05): a worker whose step the board's check sent back, and that stopped,
// read "Unknown · no report for 3 s" and nothing followed it up. The real case first (B1615: Worker 6 reported at 19:53, the check sent
// it back at 19:53, told at 19:53:26, idle since 19:54:25), names replaced; then the one rule per step, the hand-over's moments (told,
// asked to go on, given back, the next worker's line), the wait, the readers chat 1's review named, and today's cases that stay.
// Made-up names and times only.

import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { STATUSES, countsOf, statusOf } from '../src/chatStatus.mjs'
import { backStepsOf, checkingStepsOf, handedBackOf } from '../src/clearOwed.mjs'
import { parseConfig } from '../src/config.mjs'
import { buildState } from '../src/state.mjs'
import { healthSummary } from '../src/supervisor/health.mjs'
import { findStuck } from '../src/supervisor/rules/repair.mjs'
import { buildView } from '../src/supervisor/view.mjs'
import { wakeNeeds } from '../src/wake.mjs'
import { workApi } from '../src/work/api.mjs'
import { DEFAULT_FLOW } from '../src/work/flow.mjs'
import { HANDOVER_COMMAND, HANDOVER_MOD, STATES, backGoOnLine, decide } from '../src/work/handover.mjs'
import { heldOf } from '../src/work/held.mjs'
import { GIVE_BACK_MINUTES, RESUME_KIND, RESUME_MINUTES, continuationLine, giveBackWords, resumeMarker } from '../src/work/holderTimers.mjs'
import { parseItem } from '../src/work/item.mjs'
import { stamp } from '../src/work/migrate.mjs'
import { whyClosed } from '../src/work/outboxSweep.mjs'
import { AGAIN_FAILED, AGAIN_START, reportCheckFailedOf, reviewWaitOf } from '../src/work/resultCheck.mjs'
import { storeFromText } from '../src/work/read.mjs'
import { readStore, writeStore } from '../src/work/store.mjs'

const MIN = 60_000
const SEC = 1000
/** 19:53 on 2026-11-30: the report and its failed check (B1615's minute). */
const T0 = new Date(2026, 10, 30, 19, 53).getTime()
const at = minutes => T0 + minutes * MIN
const NOW = at(9)
const FAILED = 'check failed: work in worker-board; back: the branch b15-gate is still on origin: delete it there (git push origin --delete b15-gate)'

/** B15, Worker 2's, reported at 19:53 and sent back at 19:53 (the real case's lines, names replaced). */
function back15({ owner = 'Worker 2', state = 'review', more = [], head = '' } = {}) {
  return parseItem([
    `Id: B15`, 'Kind: step', 'Title: Hang the gate', `State: ${state}`, `Owner: ${owner}`, `Since: ${stamp(at(0))}`, 'Branch: b15-gate',
    `Checkpoint: abc1234 · delete the branch on origin, report again · ${stamp(at(-1))}:10`, head, '', '## History',
    `- ${stamp(at(-60))} server: refined → queued (given by the board to Worker 2)`,
    `- ${stamp(at(-60))} Worker 2: queued → taken`,
    `- ${stamp(at(-60))} Worker 2: taken → in progress`,
    `- ${stamp(at(0))} Worker 2: in progress → review`,
    `- ${stamp(at(0))} server: check pending`,
    `- ${stamp(at(0))} server: ${FAILED}`,
    ...more,
  ].filter(line => line !== '').join('\n'))
}
const mapOf = (...all) => new Map(all.map(one => [one.head.get('Id'), one]))
const KEY = `B15 ${stamp(at(0))}`
/** The "back to you" word the board typed at 19:53:26 (delivered, typed). */
const told = (more = {}) => ({ id: 'w1', at: at(0) + 26 * SEC, to: 'Worker 2', command: HANDOVER_COMMAND, kind: 'back', step: null, back: KEY, line: 'work: …', state: 'delivered', deliveredAt: at(0) + 27 * SEC, outcome: { typed: true }, ...more })

// ---- The real case through the whole state: the row, the head's counts, the restart box, the Supervisor's lists.

const app = name => JSON.stringify({ title: `Studio · ${name}`, sessionId: `local_${name}`, cliSessionId: `cli-${name}`, cwd: 'C:\\game', isArchived: false, createdAt: name.length, lastActivityAt: NOW - 2 * MIN, lastAssistantUuid: 'u-1' })
const NAMES = ['Lead', 'Worker 1', 'Worker 2', 'Advisor']
const report = (name, state, more = {}) => [name, { state, since: at(1) + 25 * SEC, background: false, at: NOW - 2 * SEC, session: `cli-${name}`, mod: HANDOVER_MOD, ...more }]
const config = { ...parseConfig('{"advisor":"Advisor"}', {}), project: 'C:\\game' }

function build({ items = [back15()], reports = [report('Lead', 'idle'), report('Worker 2', 'idle')], outbox = [told()], now = NOW, board = { startedAt: at(-60), offSince: null } } = {}) {
  const work = storeFromText('## Work\n', { now: at(-120) })
  for (const item of items) work.items.set(item.head.get('Id'), item)
  const raw = { listText: '{"prefix":"Studio · ","main":"Lead"}', appChatTexts: NAMES.map(app), tails: {}, planLineTexts: {}, work, adviceText: null, folders: null, askTexts: [], pictureLists: {}, appStartedAt: at(-300) }
  return buildState(raw, {
    lines: [], outbox, runs: [], now, config, seen: { shown: Object.fromEntries(NAMES.map(name => [name, now - 5 * SEC])), other: {} }, board,
    reports: new Map(reports), mods: { Lead: HANDOVER_MOD, 'Worker 2': HANDOVER_MOD },
  })
}
const lane = (state, name = 'Worker 2') => state.chats.find(chat => chat.name === name)

test('the real case (B1615, 2026-11-30): idle on a step sent back reads Stopped, "B15 is back with it since 19:53", never Unknown; not busy, not in the restart box', () => {
  const state = build()
  const worker = lane(state)
  assert.deepEqual([worker.status, worker.why, worker.since], [STATUSES.STOPPED, 'B15 is back with it since 19:53', at(0)])
  assert.equal(worker.state, 'interrupted', 'its lane holds the step: never free, so the hand-out gives it nothing')
  assert.deepEqual([worker.held?.id, worker.held?.state, worker.held?.back?.checkAt], ['B15', 'review', at(0)])
  assert.equal(worker.handover?.state, STATES.WORKING)
  assert.ok(state.chats.filter(chat => chat.status === STATUSES.STOPPED).map(chat => chat.name).includes('Worker 2'))
  assert.ok(!(state.restart?.interrupted ?? []).includes('Worker 2'), 'Resume all cannot help it: the hand-over\'s timers do (advice B)')
})

test('its background work reads Working, as for any held step; a step with no failed check (a passed one) stays as today', () => {
  assert.equal(lane(build({ reports: [report('Lead', 'idle'), report('Worker 2', 'idle', { background: true })] })).status, STATUSES.WORKING)
  const passed = back15({ more: [`- ${stamp(at(5))} Worker 2: reported again`, `- ${stamp(at(5))} server: check pending`, `- ${stamp(at(6))} server: check passed: work in worker-board`] })
  const free = lane(build({ items: [passed], outbox: [] }))
  assert.notEqual(free.status, STATUSES.STOPPED)
  assert.equal(free.held, null)
})

test('a recorded wait on a chat parks it: Paused with the wait\'s words; a Blocked by carried through the report never does (must 5)', () => {
  const waiting = back15({ head: `Waits on: chat 1 · its go to land · ${stamp(at(2))}` })
  const paused = lane(build({ items: [waiting] }))
  assert.equal(paused.status, STATUSES.PAUSED)
  assert.match(paused.why, /chat 1/)
  const blocked = back15({ head: 'Blocked by: B99' })
  const b99 = parseItem(`Id: B99\nKind: step\nTitle: Other\nState: in progress\nOwner: Worker 1\nSince: ${stamp(at(-5))}\n`)
  assert.deepEqual([lane(build({ items: [blocked, b99] })).status, lane(build({ items: [blocked, b99] })).why], [STATUSES.STOPPED, 'B15 is back with it since 19:53'])
})

test('the Supervisor\'s health line names the step it is on and counts it as the timers\' (no rule-less stop)', () => {
  const state = build()
  const text = healthSummary(buildView({ state, items: mapOf(back15()), now: NOW }), NOW)
  assert.match(text, /Worker 2[^\n]*on B15 "Hang the gate" \(review, back with it since/)
  assert.doesNotMatch(text, /Worker 2[^\n]*on no step/)
})

// ---- The one rule, per step (chat 1's must 1).

test('one rule per step: in review, its Owner, its check failed with no report since; another worker\'s step never', () => {
  assert.deepEqual(handedBackOf(mapOf(back15()), 'Worker 2'), { id: 'B15', at: at(0), checkAt: at(0), failed: reportCheckFailedOf(back15()) })
  assert.equal(handedBackOf(mapOf(back15()), 'Worker 1'), null, 'the owner only')
  assert.equal(handedBackOf(mapOf(back15({ owner: 'Worker 1' })), 'Worker 2'), null, 'its report, another Owner: not back with it')
  assert.equal(handedBackOf(mapOf(back15({ state: 'refined', owner: '' })), 'Worker 2'), null, 'given back: no longer')
  assert.equal(handedBackOf(mapOf(back15({ state: 'dropped' })), 'Worker 2'), null)
})

test('the chat\'s NEWEST report no longer decides: a step back while its worker reported another one stays back (the line case)', () => {
  const lined = parseItem([
    'Id: B15', 'Kind: step', 'Title: Hang the gate', 'State: review', 'Owner: Worker 2', `Since: ${stamp(at(45))}`, '', '## History',
    `- ${stamp(at(0))} Worker 2: in progress → in line`, `- ${stamp(at(45))} server: in line → review`, `- ${stamp(at(45))} server: check pending`, `- ${stamp(at(46))} server: ${FAILED}`,
  ].join('\n'))
  const other = parseItem(['Id: B17', 'Kind: step', 'Title: Paint it', 'State: done', 'Owner: Worker 2', `Since: ${stamp(at(31))}`, '', '## History',
    `- ${stamp(at(30))} Worker 2: in progress → review`, `- ${stamp(at(30))} server: check pending`, `- ${stamp(at(31))} server: check passed: work in worker-board`].join('\n'))
  assert.equal(handedBackOf(mapOf(lined, other), 'Worker 2')?.id, 'B15')
})

test('two steps back: the oldest failed check first, for every reader (heldOf too)', () => {
  const older = back15()
  const b16 = parseItem(['Id: B16', 'Kind: step', 'Title: Oil the hinge', 'State: review', 'Owner: Worker 2', `Since: ${stamp(at(4))}`, '', '## History',
    `- ${stamp(at(4))} Worker 2: in progress → review`, `- ${stamp(at(4))} server: check pending`, `- ${stamp(at(4))} server: ${FAILED}`].join('\n'))
  assert.deepEqual(backStepsOf(mapOf(b16, older), 'Worker 2').map(one => one.id), ['B15', 'B16'])
  assert.equal(heldOf(mapOf(b16, older), 'Worker 2').id, 'B15')
})

test('Check again and the board\'s own re-run (AGAIN_START) count as pending: not back; its re-run failing (AGAIN_FAILED) is back again', () => {
  const asked = back15({ more: [`- ${stamp(at(3))} person: check asked again`, `- ${stamp(at(3))} server: check pending`] })
  assert.equal(handedBackOf(mapOf(asked), 'Worker 2'), null)
  const rerun = back15({ more: [`- ${stamp(at(3))} server: ${AGAIN_START}: the branch is gone`] })
  assert.equal(handedBackOf(mapOf(rerun), 'Worker 2'), null)
  const failedAgain = back15({ more: [`- ${stamp(at(3))} server: ${AGAIN_START}: the branch is gone`, `- ${stamp(at(4))} server: ${AGAIN_FAILED}: back: still there`] })
  assert.equal(handedBackOf(mapOf(failedAgain), 'Worker 2')?.id, 'B15')
})

// ---- The hand-over: told, asked to go on, given back (rule 3 with the holder timers).

/** Worker 2's lane: stopped on B15, idle since 19:54:25, heard now. */
const stopped = (now, more = {}) => ({ name: 'Worker 2', isMain: false, isLeftover: false, isRunning: true, state: 'interrupted', mod: HANDOVER_MOD, onSequence: true, report: { state: 'idle', since: at(1) + 25 * SEC, background: false, at: now }, ...more })
const decideAt = (minutes, { items = mapOf(back15()), envelopes = [told()], worker = stopped(at(minutes)), ...more } = {}) => decide({ worker, items, envelopes, now: at(minutes), ...more })
const GO_ON = backGoOnLine('B15', reportCheckFailedOf(back15()))

test('told at 19:53:26: no "go on" before resumeAfterMinutes; then one line with what the check found and "report it again"', () => {
  assert.deepEqual([decideAt(RESUME_MINUTES - 1).envelope, decideAt(RESUME_MINUTES - 1).state], [null, STATES.WORKING])
  const due = decideAt(RESUME_MINUTES + 2)
  assert.equal(due.envelope?.kind, RESUME_KIND)
  assert.equal(due.envelope.line, GO_ON)
  assert.match(GO_ON, /^go on with B15: the board's check sent B15 back to you at 19:53: the branch b15-gate is still on origin/)
  assert.match(GO_ON, /report B15 again$/)
  assert.deepEqual(due.goOn, { step: 'B15', chat: 'Worker 2', since: due.goOn.since })
  assert.ok(due.goOn.since >= at(0) + 26 * SEC, 'its spell starts no earlier than the told word')
})

test('asked to go on, no progress: given back giveBackAfterMinutes after the line; the row says when it was asked', () => {
  const line = { id: 'g1', at: at(7), to: 'Worker 2', command: HANDOVER_COMMAND, kind: RESUME_KIND, state: 'delivered', resume: resumeMarker('B15', at(1) + 25 * SEC), line: GO_ON, step: null }
  const waiting = decideAt(7 + GIVE_BACK_MINUTES - 1, { envelopes: [told(), line] })
  assert.deepEqual([waiting.giveBack, waiting.asked], [null, at(7)])
  const over = decideAt(7 + GIVE_BACK_MINUTES + 1, { envelopes: [told(), line] })
  assert.deepEqual(over.giveBack, { step: 'B15', chat: 'Worker 2', askedAt: at(7) })
  const status = statusOf({ lane: { state: 'interrupted', report: { state: 'idle', at: at(23), since: at(1) }, held: { id: 'B15', state: 'review', back: { checkAt: at(0) } } }, handover: over, now: at(23) })
  assert.equal(status.why, 'B15 is back with it since 19:53; asked to go on at 20:00')
})

test('the "go on" lines from its build, before the check failed, never count (not toward the most, not as asked)', () => {
  const lines = [-40, -30].map((minutes, n) => ({ id: `g${n}`, at: at(minutes), to: 'Worker 2', command: HANDOVER_COMMAND, kind: RESUME_KIND, state: 'delivered', resume: resumeMarker('B15', at(minutes - 5)), line: 'go on with B15 from your checkpoint', step: null }))
  const history = lines.map(one => `- ${stamp(one.at)} server: the board asked Worker 2 to go on (stopped since ${String(new Date(one.at - 5 * MIN).getHours()).padStart(2, '0')}:${String(new Date(one.at - 5 * MIN).getMinutes()).padStart(2, '0')})`)
  const items = mapOf(back15({ more: history }))
  const due = decideAt(RESUME_MINUTES + 2, { envelopes: [...lines, told()], items })
  assert.equal(due.envelope?.kind, RESUME_KIND, 'a fresh line: the two old ones are not of this spell')
  assert.equal(due.giveBack, null, 'and no give-back counted from an old line')
})

test('no give-back while its branch lands (the landing lock)', () => {
  const line = { id: 'g1', at: at(7), to: 'Worker 2', command: HANDOVER_COMMAND, kind: RESUME_KIND, state: 'delivered', resume: resumeMarker('B15', at(1) + 25 * SEC), line: GO_ON, step: null }
  assert.equal(decideAt(40, { envelopes: [told(), line], landing: 'b15-gate' }).giveBack, null)
})

test('not told yet: an idle worker gets the back word once; a chat that cannot be told (off) counts from the failed check (must 6)', () => {
  const first = decideAt(1, { envelopes: [] })
  assert.equal(first.envelope?.kind, 'back')
  assert.equal(first.envelope.back, KEY)
  const off = stopped(at(RESUME_MINUTES + 1), { state: 'off', isRunning: false, report: { state: 'busy', since: at(-2), background: false, at: at(-1) } })
  const goOn = decideAt(RESUME_MINUTES + 1, { envelopes: [], worker: off })
  assert.equal(goOn.envelope?.kind, RESUME_KIND, 'its "go on" line wakes it (wake case 1)')
})

test('a wait recorded on it holds back the "go on", the give-back and a new step, whatever its lane reads', () => {
  const items = mapOf(back15({ head: `Waits on: chat 1 · its go to land · ${stamp(at(2))}` }))
  const off = stopped(at(80), { state: 'off', isRunning: false, report: { state: 'busy', since: at(-2), background: false, at: at(-1) } })
  const late = decideAt(80, { items, worker: off })
  assert.deepEqual([late.envelope, late.giveBack], [null, null])
  const parked = decide({ worker: stopped(at(3), { state: 'suspended' }), items, envelopes: [told()], now: at(3), ready: [{ id: 'B20' }] })
  assert.equal(parked.give, null)
})

test('a wait recorded on it past its limit: the Late, as for any wait', () => {
  const waiting = back15({ head: `Waits on: Lead · its go · ${stamp(at(2))}` })
  const state = build({ items: [waiting], now: at(100) })
  assert.equal(state.forYou.filter(one => one.kind === 'wait late').length, 1, JSON.stringify(state.forYou.map(one => [one.kind, one.title])))
})

test('a wait recorded on it: rule 1 closes a waiting back word and a waiting "go on"; after the wait the back word goes exactly once (must 4)', () => {
  const waitingWord = told({ state: 'waiting', deliveredAt: undefined, outcome: null })
  const parked = stopped(at(2), { state: 'suspended' })
  const items = mapOf(back15({ head: `Waits on: chat 1 · its go to land · ${stamp(at(2))}` }))
  assert.equal(decide({ worker: parked, items, envelopes: [waitingWord], now: at(2) }).close, 'w1')
  const goOn = { id: 'g1', at: at(6), to: 'Worker 2', command: HANDOVER_COMMAND, kind: RESUME_KIND, state: 'waiting', resume: resumeMarker('B15', at(1)), line: GO_ON, step: null }
  assert.equal(decide({ worker: parked, items, envelopes: [told(), goOn], now: at(7) }).close, 'g1')
  // The wait ends: the dropped, untyped word is no telling; the word goes once, then not again.
  const dropped = { ...waitingWord, state: 'dropped' }
  const after = decideAt(20, { envelopes: [dropped] })
  assert.equal(after.envelope?.kind, 'back')
  assert.equal(decideAt(21, { envelopes: [dropped, told({ id: 'w2', at: at(20) })] }).envelope, null)
})

// ---- The store's moves: the give-back, the "go on" note, the wait (the work API as the server and the worker).

async function store(t, items) {
  const dir = await mkdtemp(join(tmpdir(), 'back-with-worker-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  await writeStore(dir, { items, activities: [{ name: 'Gate', isFocus: false, steps: [...items.keys()], notes: [], loose: [] }] }, undefined, { now: at(-60) })
  const roles = { Lead: 'main', 'Worker 1': 'worker', 'Worker 2': 'worker' }
  const ctx = (now, more = {}) => ({ dir, now, prefix: '', roleOf: chat => roles[chat] ?? null, chats: Object.keys(roles), ...more })
  return {
    server: (body, now, more = {}) => workApi(body, { ...ctx(now, more), as: 'server' }),
    as: (chat, body, now) => workApi({ chat, ...body }, ctx(now)),
    read: async id => (await readStore(dir)).items.get(id),
  }
}

test('the give-back: review → refined by the server move only for a step back with that chat; its checkpoint, branch and owed check stay', async t => {
  assert.ok(DEFAULT_FLOW.step.moves.some(move => move.from === 'review' && move.to === 'refined' && move.by === 'server'))
  const one = await store(t, mapOf(back15()))
  const wrong = await one.server({ action: 'advance', id: 'B15', to: 'refined', giveBack: { chat: 'Worker 1', why: giveBackWords('Worker 1', at(7)) } }, at(23))
  assert.equal(wrong.ok, false)
  const landing = await one.server({ action: 'advance', id: 'B15', to: 'refined', giveBack: { chat: 'Worker 2', why: giveBackWords('Worker 2', at(7)) } }, at(23), { landingNow: () => 'b15-gate' })
  assert.equal(landing.ok, false, 'never while its branch lands')
  const done = await one.server({ action: 'advance', id: 'B15', to: 'refined', giveBack: { chat: 'Worker 2', why: giveBackWords('Worker 2', at(7)) } }, at(23))
  assert.equal(done.ok, true, done.why)
  const after = await one.read('B15')
  assert.deepEqual([after.head.get('State'), after.head.get('Owner') ?? null, after.head.get('Branch')], ['refined', null, 'b15-gate'])
  assert.match(after.head.get('Checkpoint'), /^abc1234/)
  assert.equal(handedBackOf(new Map([['B15', after]]), 'Worker 2'), null)
})

test('a step in review that is NOT back (its check passed, or another check waits) is never given back', async t => {
  const pending = back15({ more: [`- ${stamp(at(3))} Worker 2: reported again`, `- ${stamp(at(3))} server: check pending`] })
  const one = await store(t, mapOf(pending))
  assert.equal((await one.server({ action: 'advance', id: 'B15', to: 'refined', giveBack: { chat: 'Worker 2', why: giveBackWords('Worker 2', at(7)) } }, at(23))).ok, false)
})

test('the wait: its own worker records a wait on a chat on a step back with it; another worker may not', async t => {
  const one = await store(t, mapOf(back15()))
  const other = await one.as('Worker 1', { action: 'block', id: 'B15', on: 'chat 1', why: 'its go' }, at(2))
  assert.equal(other.ok, false)
  const own = await one.as('Worker 2', { action: 'block', id: 'B15', on: 'chat 1', why: 'its go to land' }, at(2))
  assert.equal(own.ok, true, own.why)
  assert.match((await one.read('B15')).head.get('Waits on'), /^chat 1 · its go to land/)
})

test('the "go on" note: the board writes it on a step back with its worker', async t => {
  const one = await store(t, mapOf(back15()))
  const noted = await one.server({ action: 'advance', id: 'B15', to: 'review', goOn: { chat: 'Worker 2', since: at(1) } }, at(7))
  assert.equal(noted.ok, true, noted.why)
})

// ---- The next worker's line (advice F), the sweep (must 3), the wake (must 2), owner-gone.

test('the next worker\'s line says what the check found and to report it again; after a landing: live on main, no "(local only)"', () => {
  const given = back15({ state: 'refined', owner: '', more: [`- ${stamp(at(25))} server: review → refined (${giveBackWords('Worker 2', at(7))})`] })
  const line = continuationLine(given, { localOnly: true })
  assert.match(line, /its report check failed at 19:53 \(the branch b15-gate is still on origin\): fix that and report B15 again; its work may be live already$/)
  const live = back15({ state: 'refined', owner: '', more: [`- ${stamp(at(2))} server: Went live ${stamp(at(2))} as abc1234 (waited 3 min in the line)`] })
  const liveLine = continuationLine(live, { localOnly: true })
  assert.match(liveLine, /its work is live on main since 19:55: start from main/)
  assert.doesNotMatch(liveLine, /local only|fetch the branch/)
  // Finding 9: a checkpoint made after the landing is on the branch alone: the branch wording, and "may be live already".
  const later = back15({ state: 'refined', owner: '', more: [`- ${stamp(at(-30))} server: Went live ${stamp(at(-30))} as abc1234 (waited 3 min in the line)`] })
  const laterLine = continuationLine(later, { localOnly: false })
  assert.match(laterLine, /from its checkpoint: branch b15-gate, commit abc1234,/)
  assert.match(laterLine, /its work may be live already$/)
})

test('the outbox sweep keeps a "go on" line while its step is back with that chat, and drops it once it is not', () => {
  const sent = { id: 'g1', at: at(7), to: 'Worker 2', command: HANDOVER_COMMAND, kind: RESUME_KIND, state: 'waiting', resume: resumeMarker('B15', at(1)), line: GO_ON, step: null }
  const keep = { messageMs: 10 * MIN, answerMs: 48 * 60 * MIN, pause: null }
  const ctx = items => ({ all: [sent], items, now: at(8), keep, prefix: '', runs: new Map(), closing: new Set(), lanes: [] })
  assert.equal(whyClosed(sent, ctx(mapOf(back15()))), null)
  assert.deepEqual(whyClosed(sent, ctx(mapOf(back15({ owner: 'Worker 1' })))), { state: 'dropped', why: 'Worker 2 no longer holds B15' })
})

test('the wake: an asleep holder of a step back with it is not woken at once with the generic line (case 3)', () => {
  const asleep = { name: 'Worker 2', isMain: false, isLeftover: false, isRunning: false, state: 'interrupted', asleep: true, asleepSince: at(2), appSession: 'local_0123456789abcdef0123456789abcdef', onSequence: true, storeSteps: [{ id: 'B15', state: 'review' }], held: { id: 'B15', title: 'Hang the gate', state: 'review', back: { checkAt: at(0) } } }
  assert.deepEqual(wakeNeeds({ chats: [asleep] }, []), [])
})

test('owner-gone gives back a step back with a gone owner; never another step in review', () => {
  const lanes = [{ name: 'Lead', isMain: true, isLeftover: false, state: 'working', isRunning: true }, { name: 'Worker 1', isMain: false, isLeftover: false, state: 'free', isRunning: true }]
  const ghost = back15({ owner: 'Ghost' })
  const checking = parseItem(['Id: B18', 'Kind: step', 'Title: Paint', 'State: review', 'Owner: Ghost', `Since: ${stamp(at(0))}`, '', '## History', `- ${stamp(at(0))} Ghost: in progress → review`, `- ${stamp(at(0))} server: check pending`].join('\n'))
  const found = findStuck({ items: mapOf(ghost, checking), lanes, now: at(60), seen: new Map([['missing ghost', at(0)]]) }).filter(one => one.check === 'owner-gone')
  assert.deepEqual(found.map(one => one.fix?.id ?? one.id), ['B15'])
})

// ---- Chat 1's early core review of 263397c9 (findings 1-10), each as its case.

const REREAD = [`- ${stamp(at(3))} person: check asked again`, `- ${stamp(at(3))} server: check pending`]
const RERUN = [`- ${stamp(at(3))} server: ${AGAIN_START}: the branch is gone`]

test('finding 1: Check again or the board\'s re-run on a step back with it: Checking, nothing new given, never Free; failed again, back', () => {
  for (const [kind, more] of [['Check again', REREAD], ['re-run', RERUN]]) {
    const items = mapOf(back15({ more }))
    assert.deepEqual(checkingStepsOf(items, 'Worker 2').map(one => one.id), ['B15'], kind)
    const decided = decide({ worker: stopped(at(4)), items, envelopes: [told()], now: at(4), ready: [{ id: 'B20' }] })
    assert.deepEqual([decided.state, decided.step, decided.give, decided.envelope], [STATES.CHECKING, 'B15', null, null], kind)
    const row = lane(build({ items: [back15({ more })], now: at(4) }))
    assert.equal(row.status, STATUSES.CHECKING, kind)
    assert.equal(row.state, 'interrupted', `${kind}: the lane holds it`)
  }
  const failedAgain = mapOf(back15({ more: [...RERUN, `- ${stamp(at(4))} server: ${AGAIN_FAILED}: back: still there`] }))
  assert.equal(handedBackOf(failedAgain, 'Worker 2')?.id, 'B15')
  assert.deepEqual(checkingStepsOf(failedAgain, 'Worker 2'), [])
})

test('finding 2: a recorded wait holds the back word also while its lane reads Working (background) and at a turn end from the kept state', () => {
  const items = mapOf(back15({ head: `Waits on: chat 1 · its go to land · ${stamp(at(1))}` }))
  const background = stopped(at(2), { state: 'working', report: { state: 'idle', since: at(1), background: true, at: at(2) } })
  const first = decide({ worker: background, items, envelopes: [], now: at(2) })
  assert.deepEqual([first.envelope, first.giveBack, first.goOn], [null, null, null])
  const turnEnd = decide({ worker: stopped(at(2), { state: 'working', report: { state: 'busy', since: at(1), background: false, at: at(2) } }), items, envelopes: [], now: at(2), event: { kind: 'turn-ended', since: at(1) } })
  assert.equal(turnEnd.envelope, null)
  // A word that waited from before the wait is closed now, and goes once after it.
  const waiting = told({ state: 'waiting', deliveredAt: undefined, outcome: null })
  assert.equal(decide({ worker: background, items, envelopes: [waiting], now: at(3) }).close, 'w1')
})

test('finding 3: a failure written after the re-run with a checkpoint between, in the same minute, is back (by line order); check() writes AGAIN_FAILED', async t => {
  const between = back15({ more: [...RERUN, `- ${stamp(at(3))} Worker 2: checkpoint def5678 · deleted the branch`, `- ${stamp(at(3))} server: check failed: work in worker-board; back: still there`] })
  assert.equal(handedBackOf(mapOf(between), 'Worker 2')?.id, 'B15')
  const one = await store(t, mapOf(back15({ more: [...RERUN, `- ${stamp(at(3))} Worker 2: checkpoint def5678 · deleted the branch`] })))
  assert.equal((await one.server({ action: 'check', id: 'B15', passed: false, lines: ['work in worker-board', 'back: still there'] }, at(3))).ok, true)
  const after = await one.read('B15')
  assert.match(after.sections.get('History').at(-1), new RegExp(`server: ${AGAIN_FAILED}`))
  assert.equal(handedBackOf(new Map([['B15', after]]), 'Worker 2')?.id, 'B15')
})

test('finding 4: asleep, its wake failed for good: no second back word after the net; its timers run and give it back', () => {
  const asleep = stopped(at(12), { isRunning: false, asleep: true, asleepSince: at(1) })
  const netted = told({ state: 'dropped', deliveredAt: undefined, outcome: null, netAt: at(10) })
  const wake = { state: 'failed', final: true }
  const again = decide({ worker: asleep, items: mapOf(back15()), envelopes: [netted], now: at(12), wake })
  assert.notEqual(again.envelope?.kind, 'back')
  const fresh = decide({ worker: { ...asleep }, items: mapOf(back15()), envelopes: [], now: at(RESUME_MINUTES + 3), wake })
  assert.equal(fresh.envelope?.kind, RESUME_KIND, 'no wake reaches it: counted from the failed check')
})

test('finding 5: a go-on line waiting when the re-run starts stays in the outbox; one the sweep dropped untyped is no line sent', () => {
  const sent = { id: 'g1', at: at(7), to: 'Worker 2', command: HANDOVER_COMMAND, kind: RESUME_KIND, state: 'waiting', resume: resumeMarker('B15', at(1)), line: GO_ON, step: null }
  const keep = { messageMs: 10 * MIN, answerMs: 48 * 60 * MIN, pause: null }
  assert.equal(whyClosed(sent, { all: [sent], items: mapOf(back15({ more: RERUN })), now: at(8), keep, prefix: '', runs: new Map(), closing: new Set(), lanes: [] }), null)
  // Dropped before it was typed: after the re-run failed, a new line goes before any give-back.
  const items = mapOf(back15({ more: [...RERUN, `- ${stamp(at(8))} server: ${AGAIN_FAILED}: back: still there`] }))
  const dropped = { ...sent, state: 'dropped' }
  const later = decideAt(30, { items, envelopes: [told(), dropped] })
  assert.deepEqual([later.envelope?.kind, later.giveBack], [RESUME_KIND, null])
})

test('finding 6: the step\'s card says its check runs again during the re-run, never "back with"', () => {
  const wait = reviewWaitOf(back15({ more: RERUN }), mapOf(back15({ more: RERUN })))
  assert.match(wait.text, /^its check runs again/)
  assert.match(reviewWaitOf(back15(), mapOf(back15())).text, /^back with Worker 2/)
})

test('finding 8: once a "go on" line of this check went in, no back word after it; its floor stays the failed check', () => {
  const goOn = { id: 'g1', at: at(6), to: 'Worker 2', command: HANDOVER_COMMAND, kind: RESUME_KIND, state: 'delivered', deliveredAt: at(6), resume: resumeMarker('B15', at(0)), line: GO_ON, step: null }
  const back = decideAt(8, { envelopes: [goOn] })
  assert.notEqual(back.envelope?.kind, 'back')
  assert.equal(back.state, STATES.WORKING)
})

test('finding 10: the real case from the report handler: report, failed check, then the row, the head\'s counts and the health line', async t => {
  const building = parseItem(['Id: B15', 'Kind: step', 'Title: Hang the gate', 'State: in progress', 'Owner: Worker 2', `Since: ${stamp(at(-60))}`, 'Branch: b15-gate', '', '## History',
    `- ${stamp(at(-60))} Worker 2: queued → taken`, `- ${stamp(at(-60))} Worker 2: taken → in progress`].join('\n'))
  const one = await store(t, mapOf(building))
  const reported = await one.as('Worker 2', { action: 'report', id: 'B15', result: 'Context: the gate. Change: it hangs. Details: none', merged: 'abc1234' }, at(0))
  assert.equal(reported.ok, true, reported.why)
  assert.equal((await one.server({ action: 'check', id: 'B15', passed: false, lines: ['work in worker-board', 'back: the branch b15-gate is still on origin: delete it there'] }, at(0))).ok, true)
  const stored = await one.read('B15')
  const state = build({ items: [stored] })
  const row = lane(state)
  assert.deepEqual([row.status, row.why], [STATUSES.STOPPED, 'B15 is back with it since 19:53'])
  const counts = countsOf(state.chats)
  assert.deepEqual([counts.stopped, counts.working], [1, 0])
  assert.notEqual(row.status, STATUSES.UNKNOWN)
  const text = healthSummary(buildView({ state, items: new Map([['B15', stored]]), now: NOW }), NOW)
  assert.match(text, /Worker 2[^\n]*on B15 "Hang the gate" \(review, back with it since/)
})

test('a report again after the failed check, before its check line: not back (the report ends it)', () => {
  assert.equal(handedBackOf(mapOf(back15({ more: [`- ${stamp(at(5))} Worker 2: reported again`] })), 'Worker 2'), null)
})

test('finding 4: a back word the net closed counts as told also when a wake may still come: no second word, its timers run from it', () => {
  const asleep = stopped(at(12), { isRunning: false, asleep: true, asleepSince: at(1) })
  const netted = told({ state: 'dropped', deliveredAt: undefined, outcome: null, netAt: at(10) })
  const again = decide({ worker: asleep, items: mapOf(back15()), envelopes: [netted], now: at(12) })
  assert.notEqual(again.envelope?.kind, 'back')
})

// ---- Chat 1's decision (2) on the round at 285eb2b1.

test('decision 2, point 1: a go-on line waiting when its worker records a wait and the re-run starts is closed, never typed', () => {
  const g1 = { id: 'g1', at: at(7), to: 'Worker 2', command: HANDOVER_COMMAND, kind: RESUME_KIND, state: 'waiting', resume: resumeMarker('B15', at(1)), line: GO_ON, step: null }
  const waitingRerun = back15({ head: `Waits on: chat 1 · its go to land · ${stamp(at(8))}`, more: RERUN })
  const keep = { messageMs: 10 * MIN, answerMs: 48 * 60 * MIN, pause: null }
  assert.deepEqual(whyClosed(g1, { all: [g1], items: mapOf(waitingRerun), now: at(9), keep, prefix: '', runs: new Map(), closing: new Set(), lanes: [] })?.state, 'dropped')
  const turnEnd = decide({ worker: stopped(at(9), { state: 'working', report: { state: 'busy', since: at(8), background: false, at: at(9) } }), items: mapOf(waitingRerun), envelopes: [told(), g1], now: at(9), event: { kind: 'turn-ended', since: at(8) } })
  assert.deepEqual([turnEnd.state, turnEnd.close, turnEnd.envelope], [STATES.CHECKING, 'g1', null])
})

test('decision 2, point 2: a go-on line still on its way counts as told: no back word beside it, no new spell', () => {
  const g1 = { id: 'g1', at: at(6), to: 'Worker 2', command: HANDOVER_COMMAND, kind: RESUME_KIND, state: 'waiting', resume: resumeMarker('B15', at(0)), line: GO_ON, step: null }
  const back = decideAt(8, { envelopes: [g1] })
  assert.notEqual(back.envelope?.kind, 'back')
  assert.notEqual(back.envelope?.kind, RESUME_KIND)
})

test('decision 2, pins: heldOf holds a step checked again (marked checking); its row is never "back with it"; rule 3 closes a waiting go-on during a wait', () => {
  const held = heldOf(mapOf(back15({ more: REREAD })), 'Worker 2')
  assert.deepEqual([held?.id, held?.back?.checking], ['B15', true])
  const status = statusOf({ lane: { state: 'interrupted', report: { state: 'idle', at: at(4), since: at(1) }, held }, handover: null, now: at(4) })
  assert.doesNotMatch(status.why ?? '', /is back with it/)
  const g1 = { id: 'g1', at: at(6), to: 'Worker 2', command: HANDOVER_COMMAND, kind: RESUME_KIND, state: 'waiting', resume: resumeMarker('B15', at(0)), line: GO_ON, step: null }
  const waiting = mapOf(back15({ head: `Waits on: chat 1 · its go to land · ${stamp(at(7))}` }))
  const background = stopped(at(8), { state: 'working', report: { state: 'idle', since: at(7), background: true, at: at(8) } })
  assert.equal(decide({ worker: background, items: waiting, envelopes: [told(), g1], now: at(8) }).close, 'g1')
})

// ---- B1804 (the result check of B1657): the 'Also' cases no test named: another step held too, the person's pause, a limit alone, a
// board restart. And how long a step back while its worker holds another one waits to be told (DESIGN.md, B1657, "Another step held").

/** B17, Worker 2's other step: taken a minute after B15 came back (a step the go-live line landed while its builder worked on the next). */
function b17(state, more = []) {
  const owner = state === 'refined' ? '' : 'Worker 2'
  return parseItem([
    'Id: B17', 'Kind: step', 'Title: Paint it', `State: ${state}`, ...(owner === '' ? [] : [`Owner: ${owner}`]), `Since: ${stamp(at(1))}`, 'Branch: b17-paint', '', '## History',
    `- ${stamp(at(1))} server: refined → queued (given by the board to Worker 2)`, `- ${stamp(at(1))} Worker 2: queued → taken`, `- ${stamp(at(1))} Worker 2: taken → in progress`,
    ...more,
  ].join('\n'))
}
const B17_DONE = [`- ${stamp(at(30))} Worker 2: in progress → review`, `- ${stamp(at(30))} server: check pending`, `- ${stamp(at(30))} server: check passed: work in worker-board`, `- ${stamp(at(31))} server: review → done`]

test('another step held too: the hand-over and the row go by that step; B15 is not told and its timers do not run while it is held', () => {
  const items = mapOf(back15(), b17('in progress'))
  assert.equal(heldOf(items, 'Worker 2').id, 'B17')
  // Busy on B17 long past both of B15's times: nothing about B15.
  const busy = decide({ worker: stopped(at(90), { state: 'working', report: { state: 'busy', since: at(1), background: false, at: at(90) } }), items, envelopes: [], now: at(90) })
  assert.deepEqual([busy.step, busy.envelope, busy.giveBack], ['B17', null, null])
  const row = lane(build({ items: [back15(), b17('in progress')], outbox: [], reports: [report('Lead', 'idle'), report('Worker 2', 'busy')] }))
  assert.deepEqual([row.status, row.held?.id], [STATUSES.WORKING, 'B17'])
  assert.doesNotMatch(row.why ?? '', /B15 is back/)
})

test('another step held too, and it stops: B17\'s own timers run (its "go on", then its give-back), never B15\'s; B15 is told once B17 is gone', () => {
  const idleSince = at(2)
  const idle = minutes => stopped(at(minutes), { report: { state: 'idle', since: idleSince, background: false, at: at(minutes) } })
  const items = mapOf(back15(), b17('in progress'))
  const due = decide({ worker: idle(2 + RESUME_MINUTES + 1), items, envelopes: [], now: at(2 + RESUME_MINUTES + 1) })
  assert.equal(due.envelope?.kind, RESUME_KIND)
  assert.match(due.envelope.resume, /^resume B17 /, 'the "go on" line is B17\'s')
  assert.doesNotMatch(due.envelope.line, /B15/)
  const askedAt = at(2 + RESUME_MINUTES + 1)
  const line = { id: 'g1', at: askedAt, to: 'Worker 2', command: HANDOVER_COMMAND, kind: RESUME_KIND, state: 'delivered', deliveredAt: askedAt, resume: due.envelope.resume, line: due.envelope.line, step: null }
  const over = decide({ worker: idle(2 + RESUME_MINUTES + 1 + GIVE_BACK_MINUTES + 1), items, envelopes: [line], now: at(2 + RESUME_MINUTES + 1 + GIVE_BACK_MINUTES + 1) })
  assert.deepEqual(over.giveBack, { step: 'B17', chat: 'Worker 2', askedAt })
  // B17 given back (refined, no Owner): B15 is all it holds now, and the back word goes.
  const later = at(2 + RESUME_MINUTES + GIVE_BACK_MINUTES + 3)
  const after = decide({ worker: stopped(later, { report: { state: 'idle', since: idleSince, background: false, at: later } }), items: mapOf(back15(), b17('refined')), envelopes: [line], now: later })
  assert.deepEqual([after.step, after.envelope?.kind, after.envelope?.back], ['B15', 'back', KEY])
})

test('another step held too, reported and done: then B15 is told, and its times start from that word, not from the failed check', () => {
  const items = mapOf(back15(), b17('done', B17_DONE))
  const idle = minutes => stopped(at(minutes), { report: { state: 'idle', since: at(31), background: false, at: at(minutes) } })
  // Its failed check is 31 minutes old by now: still no "go on" line, the back word first.
  const first = decide({ worker: idle(31), items, envelopes: [], now: at(31) })
  assert.deepEqual([first.envelope?.kind, first.envelope?.back], ['back', KEY])
  // The word went in at 20:29, a few minutes after (its line waited in the mod): the times count from it, not from the stop at 20:24.
  const word = told({ at: at(36), deliveredAt: at(36) })
  const early = decide({ worker: idle(36 + RESUME_MINUTES - 1), items, envelopes: [word], now: at(36 + RESUME_MINUTES - 1) })
  assert.deepEqual([early.envelope, early.giveBack], [null, null], 'no "go on" line before resumeAfterMinutes from the told word')
  const due = decide({ worker: idle(36 + RESUME_MINUTES + 1), items, envelopes: [word], now: at(36 + RESUME_MINUTES + 1) })
  assert.deepEqual([due.envelope?.kind, due.envelope?.line], [RESUME_KIND, GO_ON])
  // And the row reads by B15 again, since the failed check's time.
  const row = lane(build({ items: [back15(), b17('done', B17_DONE)], outbox: [], now: at(32) }))
  assert.deepEqual([row.status, row.why], [STATUSES.STOPPED, 'B15 is back with it since 19:53'])
})

test('the person\'s pause: Suspended, nothing typed or given back; a back word still waiting is closed and goes once after the resume', () => {
  const waiting = told({ state: 'waiting', deliveredAt: undefined, outcome: null })
  const during = decideAt(60, { paused: true, pause: { state: 'pausing', since: at(1) }, envelopes: [waiting] })
  assert.deepEqual([during.state, during.envelope, during.giveBack, during.close], [STATES.SUSPENDED, null, null, 'w1'])
  // A told step: nothing during the pause, however long.
  const toldDuring = decideAt(200, { paused: true, pause: { state: 'pausing', since: at(1) } })
  assert.deepEqual([toldDuring.state, toldDuring.envelope, toldDuring.giveBack], [STATES.SUSPENDED, null, null])
  // After the resume the dropped word was never typed: the word goes once.
  const after = decideAt(61, { pause: { state: 'running', since: at(60) }, envelopes: [{ ...waiting, state: 'dropped' }] })
  assert.deepEqual([after.envelope?.kind, after.envelope?.back], ['back', KEY])
})

test('the person\'s pause: the times of a told step leave the pause out and count again from its end', () => {
  // Told at 19:53:26; paused 19:55 to 20:40 (`running` since its end): resumeAfterMinutes counts from 20:40.
  const pause = { state: 'running', since: at(47) }
  assert.equal(decideAt(47 + RESUME_MINUTES - 1, { pause }).envelope, null)
  assert.deepEqual([decideAt(47 + RESUME_MINUTES + 1, { pause }).envelope?.kind, decideAt(47 + RESUME_MINUTES + 1, { pause }).envelope?.line], [RESUME_KIND, GO_ON])
  // While the resume runs, nothing either (it wakes the holders itself).
  assert.equal(decideAt(90, { pause: { state: 'resuming', since: at(47) } }).envelope, null)
})

test('a full limit alone (no wait recorded): Suspended, nothing typed or given back; a waiting back word is closed and goes once after it', () => {
  const line = { id: 'g1', at: at(7), to: 'Worker 2', command: HANDOVER_COMMAND, kind: RESUME_KIND, state: 'delivered', deliveredAt: at(7), resume: resumeMarker('B15', at(1) + 25 * SEC), line: GO_ON, step: null }
  const full = decideAt(7 + GIVE_BACK_MINUTES + 30, { limitFull: true, envelopes: [told(), line] })
  assert.deepEqual([full.state, full.envelope, full.giveBack], [STATES.SUSPENDED, null, null], 'no give-back while the limit is full, however long')
  // The lane the limit suspended (state suspended), the limit itself gone from the facts: the same.
  const parked = decide({ worker: stopped(at(60), { state: 'suspended' }), items: mapOf(back15()), envelopes: [told(), line], now: at(60) })
  assert.deepEqual([parked.state, parked.envelope, parked.giveBack], [STATES.SUSPENDED, null, null])
  const waiting = told({ state: 'waiting', deliveredAt: undefined, outcome: null })
  assert.equal(decideAt(3, { limitFull: true, envelopes: [waiting] }).close, 'w1')
  const after = decideAt(40, { envelopes: [{ ...waiting, state: 'dropped' }] })
  assert.deepEqual([after.envelope?.kind, after.envelope?.back], ['back', KEY])
})

test('a board restart: the told word is kept (no second word), the time the board was off does not count, and the row stays Stopped', () => {
  // The board was off from 19:56 to 20:26; its outbox kept the word typed at 19:53:26.
  const off = now => from => now - from - Math.max(0, Math.min(at(33), now) - Math.max(at(3), from))
  const justAfter = decideAt(33, { runningMs: off(at(33)), boardStartedAt: at(33) })
  assert.deepEqual([justAfter.state, justAfter.envelope], [STATES.WORKING, null], 'no second back word and no "go on" line yet: 3 minutes ran')
  // Stopped since 19:54:25: resumeAfterMinutes of running time are over at 20:24:25 plus the 30 minutes off.
  assert.equal(decideAt(31 + RESUME_MINUTES, { runningMs: off(at(31 + RESUME_MINUTES)), boardStartedAt: at(33) }).envelope, null)
  const due = decideAt(33 + RESUME_MINUTES, { runningMs: off(at(33 + RESUME_MINUTES)), boardStartedAt: at(33) })
  assert.deepEqual([due.envelope?.kind, due.envelope?.line], [RESUME_KIND, GO_ON])
  // The row right after the restart: its report kept from before (heard 19:55, counted as heard at the start) still reads Stopped since
  // 19:53; and so does its first report after the restart.
  const restarted = { startedAt: at(33), offSince: at(3) }
  for (const [kind, saved, now] of [['kept', at(2), at(33) + 5 * SEC], ['fresh', at(36) - 2 * SEC, at(36)]]) {
    const row = lane(build({ outbox: [told()], now, reports: [report('Lead', 'idle', { at: now - 2 * SEC }), report('Worker 2', 'idle', { at: saved })], board: restarted }))
    assert.deepEqual([row.status, row.why, row.state], [STATUSES.STOPPED, 'B15 is back with it since 19:53', 'interrupted'], kind)
  }
})

test('decision 2, pin: finding 4 end to end: the net closes the word, a go-on line follows, then the give-back', () => {
  const asleep = minutes => stopped(at(minutes), { isRunning: false, asleep: true, asleepSince: at(1) })
  const wake = { state: 'failed', final: true }
  const netted = told({ state: 'dropped', deliveredAt: undefined, outcome: null, netAt: at(10) })
  const first = decide({ worker: asleep(12), items: mapOf(back15()), envelopes: [netted], now: at(12), wake })
  assert.equal(first.envelope?.kind, RESUME_KIND, 'its go-on line, counted from the told word')
  const g1 = { id: 'g1', at: at(12), to: 'Worker 2', command: HANDOVER_COMMAND, state: 'waiting', ...first.envelope }
  const before = decide({ worker: asleep(12 + GIVE_BACK_MINUTES - 1), items: mapOf(back15()), envelopes: [netted, g1], now: at(12 + GIVE_BACK_MINUTES - 1), wake })
  assert.deepEqual([before.envelope, before.giveBack], [null, null])
  const over = decide({ worker: asleep(12 + GIVE_BACK_MINUTES + 1), items: mapOf(back15()), envelopes: [netted, g1], now: at(12 + GIVE_BACK_MINUTES + 1), wake })
  assert.deepEqual(over.giveBack, { step: 'B15', chat: 'Worker 2', askedAt: at(12) })
})
