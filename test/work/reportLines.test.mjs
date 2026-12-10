// B1642: a worker's checkpoint is its own words. Ten readers looked for "→ review" anywhere in a History line, so such a checkpoint
// counted as a report: a step the board's check had handed back read as reported anew, with "Checking", no "back to you" line and no
// step in its worker's row. All ten now ask src/work/reportLines.mjs, which reads only the board's own words after the writer's name.
// First the whole chain, through the board's reading to the hand-over's decision; then each reader, with each kind of free words;
// then every real report line of the store on 2026-12-01 (fixtures/report-lines.txt: the names are stand-ins). Made-up names only.

import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { clearOwed, endedByAll, endedByOf, endedOfChat, handedBackOf, lastReportOf } from '../../src/clearOwed.mjs'
import { putDownWords } from '../../src/work/holderTimers.mjs'
import { parseConfig } from '../../src/config.mjs'
import { reportedBackgroundDue } from '../../src/say.mjs'
import { reportedNotLogged } from '../../src/selfUpdate.mjs'
import { healthSummary } from '../../src/supervisor/health.mjs'
import { findStuck } from '../../src/supervisor/rules/repair.mjs'
import { buildView } from '../../src/supervisor/view.mjs'
import { STUCK_RETRIES, stuckChecks, workApi } from '../../src/work/api.mjs'
import { HANDOVER_COMMAND, STATES, checkPendingOf, decide } from '../../src/work/handover.mjs'
import { factsOf } from '../../src/work/handoverBoard.mjs'
import { heldOf, lastReportedOf } from '../../src/work/held.mjs'
import { parseItem, serializeItem, valueOf } from '../../src/work/item.mjs'
import { migrateBacklog, stamp } from '../../src/work/migrate.mjs'
import { storeFromText } from '../../src/work/read.mjs'
import { recapMadeSince } from '../../src/work/recap.mjs'
import { boardCheckOf, isHandedIn, isMoveToReview, isReport, isReportOrAsked } from '../../src/work/reportLines.mjs'
import { owesResultCheck, reportCheckFailedOf, resultCheckOf } from '../../src/work/resultCheck.mjs'
import { share, writeStore } from '../../src/work/store.mjs'
import { buildState } from '../withStore.mjs'

// B917: these tests edit store files by hand and read at once; on the board a hand edit shows within share.ms.
share.ms = 0

const MIN = 60_000
const NOW = new Date(2026, 10, 30, 12, 0).getTime()
const ago = minutes => NOW - minutes * MIN
const line = (minutes, who, words) => `- ${stamp(ago(minutes))} ${who}: ${words}`
const step = (id, state, history) => parseItem(`Id: ${id}\nKind: step\nTitle: Step ${id}\nState: ${state}\nOwner: Digger\nSince: ${stamp(ago(60))}\n\n## History\n${history.join('\n')}\n`)
const mapOf = (...items) => new Map(items.map(one => [valueOf(one, 'Id'), one]))
const FAILED = 'check failed: the branch b1-beds is still there'

/** What free words may say that the board says too: a report, the line, a person's "Check again" and the board's own check lines. */
const PHRASES = [
  'in progress → review', '→ review', 'in progress → in line', '→ in line', 'reported again', 'check asked again',
  'Digger: in progress → review', 'Digger: reported again', 'person: check asked again', 'server: check failed', 'server: check passed',
]
/** Each phrase alone, at the start, in the middle and at the end of the free words. */
const TEXTS = PHRASES.flatMap(phrase => [phrase, `${phrase} (the last part)`, `${phrase}, then wait`, `mend it, ${phrase}, then wait`, `mend it ${phrase} then wait`, `mend it: ${phrase}`, `mend it ${phrase}`])
/** Every kind of line with free words in it, as api.mjs writes them: a checkpoint, a plan, a wait, a hold, the why of another move. */
const FREE = [
  ['a checkpoint with a commit', text => `checkpoint 1a2b3c4d · ${text}`],
  ['a checkpoint with none', text => `checkpoint none · ${text}`],
  ['a step of a plan', text => `step 2/4, ${text}, about 30 min left`],
  ['the last words of a step of a plan', text => `step 2, ${text}`],
  ['a new plan', text => `a new plan, ${text}`],
  ['a wait on a chat', text => `waits on Lead · ${text}`],
  ['a wait that is over', text => `no longer waits on Lead (${text}, since 2026-11-30 11:00)`],
  ['a hold', text => `held: waits for ${text}`],
  ['a hold that is over', text => `no longer waits for: ${text}`],
  ['a block', text => `blocked by B9 (${text})`],
  ['the why of a move to waiting', text => `in progress → waiting on you (${text})`],
  ['the why of a take-back', text => `queued → refined (taken back from Digger: ${text})`],
  ['the why of a return from the line', text => `in line → refined (returned by the go-live line: ${text})`],
]
/** Every free line `minutes` ago, with its kind: each kind with each text. */
const freeLines = (minutes, who = 'Digger') => FREE.flatMap(([kind, words]) => TEXTS.map(text => ({ kind, text, line: line(minutes, who, words(text)) })))

test('the one rule: only the board\'s own words right after the writer\'s name count, whatever free words say', () => {
  const all = [
    line(5, 'Digger', 'in progress → review'), line(5, 'server', 'in progress → review (its worker reported it)'), line(5, 'Digger', 'reported again'),
    line(5, 'person', 'check asked again'), line(5, 'Digger', 'in progress → in line'), line(5, 'server', 'in line → review'),
  ]
  assert.deepEqual(all.map(one => isReport(one)), [true, true, true, false, false, true])
  assert.deepEqual(all.map(one => isHandedIn(one)), [true, true, true, false, true, false])
  assert.deepEqual(all.map(one => isMoveToReview(one)), [true, true, false, false, false, true])
  assert.deepEqual(all.map(one => isReportOrAsked(one)), [true, true, true, true, false, true])
  // A writer's name of several words, and a state of a project's own flow (letters, up to four words).
  for (const own of [line(5, 'far Digger 12', 'in progress → review'), line(5, 'Digger', 'waiting on you → review'), line(5, 'Digger', 'à-revoir → review')]) assert.equal(isReport(own), true, own)
  const rules = { isReport, isHandedIn, isMoveToReview, isReportOrAsked }
  for (const { kind, line: free } of [...freeLines(5), ...freeLines(5, 'server')]) {
    for (const [name, rule] of Object.entries(rules)) assert.equal(rule(free), false, `${name}, ${kind}: ${free}`)
  }
  // The board's own words end there: words that only start with them, and another state's name, are none.
  for (const words of ['reported again and again', 'check asked again by nobody', 'in progress → reviewed', 'in progress → review → done', 'in progress → in lines']) {
    for (const [name, rule] of Object.entries(rules)) assert.equal(rule(line(5, 'Digger', words)), false, `${name}: ${words}`)
  }
})

test('the board\'s check line: only the board\'s own, never one that a chat quotes', () => {
  assert.equal(boardCheckOf(line(5, 'server', FAILED)), 'failed')
  assert.equal(boardCheckOf(line(5, 'server', 'check passed with warnings: a | warnings: b')), 'passed')
  for (const own of ['check pending', 'check run again by the board: failed: x', 'result check passed: 2 of 2 points pass']) assert.equal(boardCheckOf(line(5, 'server', own)), null, own)
  for (const { kind, line: free } of [...freeLines(5), ...freeLines(5, 'server')]) assert.equal(boardCheckOf(free), null, `${kind}: ${free}`)
})

// ---- The whole chain: the board's reading (buildState) to the hand-over's decision ----

const PROJECT = 'C:\\garden'
const config = { ...parseConfig('{}', {}), project: PROJECT }
const app = name => JSON.stringify({ title: `Team - ${name}`, sessionId: `local_${name}`, cliSessionId: `cli-${name}`, cwd: PROJECT, isArchived: false, createdAt: name.length, lastActivityAt: ago(2), lastAssistantUuid: 'u-1' })
/** Digger's own report: its turn has ended, and its tests run on in the background for 20 minutes. */
const testing = { state: 'idle', since: ago(20), busyAt: ago(40), background: true, at: ago(0.1), session: 'cli-Digger', mod: '0.40.0' }
const READY = () => parseItem(`Id: B2\nKind: step\nTitle: Step B2\nState: refined\nRefined: ready\nPriority: fix\nSince: ${stamp(ago(90))}\n`)

/** Digger's lane, the words "stop it" due now, and what the hand-over decides at its turn's end, for these steps. */
function boardOf(items, sent = []) {
  const work = storeFromText('## Board\n', { now: ago(200) })
  for (const item of items) work.items.set(valueOf(item, 'Id'), item)
  const raw = {
    listText: '{"prefix":"Team - ","main":"Lead","afterStep":"clear"}', appChatTexts: ['Lead', 'Digger'].map(app),
    tails: { 'cli-Lead': { text: '', isCut: false, modifiedAt: ago(1) }, 'cli-Digger': { text: '', isCut: false, modifiedAt: ago(20) } },
    planLineTexts: {}, work, adviceText: null, folders: null, askTexts: [], pictureLists: {}, appStartedAt: ago(300),
  }
  const state = buildState(raw, {
    lines: [], outbox: sent, runs: [], now: NOW, config, seen: { shown: { Lead: NOW - 5_000 }, other: {} },
    board: { startedAt: ago(200), offSince: null }, reports: new Map([['Digger', testing]]), mods: { Digger: testing.mod },
  })
  const lane = state.chats.find(chat => chat.name === 'Digger')
  // B2 is offered whatever this made-up board's ready list says: only the decision may hold it back.
  const ready = [{ id: 'B2', rank: 0, keptFor: null, keptUntil: null, pinned: null }]
  const facts = factsOf({ lane, state, items: work.items, pause: null, sent, config, now: NOW, event: { kind: 'turn-ended', since: ago(40) } })
  return { state, lane, stop: reportedBackgroundDue(state, sent, NOW), decision: decide({ ...facts, ready }) }
}
/** The free lines of the chain: each kind of line, with three texts that the old readers took for a report. */
const CHAIN = freeLines(5).filter(one => ['in progress → review', '→ in line', 'Digger: reported again'].includes(one.text))

test('the whole chain, in progress: a checkpoint with "→ review" is no report: the step stays its worker\'s, no clear, no new step, no "stop it" line', () => {
  for (const { kind, line: free } of CHAIN) {
    const where = `${kind}: ${free}`
    const { lane, stop, decision } = boardOf([step('B1', 'in progress', [line(60, 'Digger', 'queued → taken'), line(60, 'Digger', 'taken → in progress'), free]), READY()])
    assert.equal(lane.clearOwed, null, where)
    assert.equal(lane.held?.id, 'B1', where)
    assert.deepEqual(stop, [], where)
    assert.deepEqual([decision.state, decision.step, decision.give, decision.envelope?.clear ?? null], [STATES.WORKING, 'B1', null, null], where)
  }
})

test('the whole chain, handed back after a failed check: the worker that mends it keeps it: "back to you" once, its row shows it, no "Checking", no clear, no new step, no "stop it" line', () => {
  const back = more => [step('B1', 'review', [
    line(60, 'Digger', 'queued → taken'), line(60, 'Digger', 'taken → in progress'), line(30, 'Digger', 'in progress → review'),
    line(30, 'server', 'check pending'), line(29, 'server', FAILED), ...more,
  ]), READY()]
  for (const { kind, line: free } of CHAIN) {
    const where = `${kind}: ${free}`
    const first = boardOf(back([free]))
    assert.equal(first.lane.held?.id, 'B1', where)
    assert.deepEqual(first.state.reconciled.handedBack, ['Digger'], where)
    assert.equal(first.lane.clearOwed, null, where)
    assert.deepEqual(first.stop, [], where)
    assert.equal(first.lane.handover?.state, STATES.WORKING, where)
    assert.deepEqual([first.decision.state, first.decision.step, first.decision.give], [STATES.WORKING, 'B1', null], where)
    assert.deepEqual([first.decision.envelope?.kind, first.decision.envelope?.clear], ['back', null], where)
    assert.match(first.decision.envelope.line, /^work: B1's report check failed at 11:31 /, where)
    // Told once: the next turn's end says nothing more, with one more such checkpoint too.
    const told = { id: 'e1', at: ago(4), to: 'Digger', command: HANDOVER_COMMAND, state: 'delivered', outcome: { typed: true }, ...first.decision.envelope }
    const second = boardOf(back([free, line(1, 'Digger', 'checkpoint none · wait for the tests, then → review')]), [told])
    assert.deepEqual([second.decision.state, second.decision.step, second.decision.give, second.decision.envelope], [STATES.WORKING, 'B1', null, null], where)
    assert.deepEqual(second.stop, [], where)
    assert.equal(second.lane.held?.id, 'B1', where)
  }
  // The worker really reports again: its check runs, so it holds nothing and gets nothing; a quoted check line does not end that check.
  const reported = [line(5, 'Digger', 'checkpoint none · → review'), line(3, 'Digger', 'reported again'), line(3, 'server', 'check pending')]
  const again = boardOf(back([...reported, line(2, 'Digger', 'checkpoint none · before: server: check failed')]))
  assert.deepEqual([again.lane.held, again.decision.state, again.decision.step, again.decision.give, again.decision.envelope], [null, STATES.CHECKING, 'B1', null, null])
  // That check passed: its clear is owed, as of that report, and goes with B2; and it is told of its background work.
  const passed = boardOf(back([...reported, line(2, 'server', 'check passed'), line(1, 'Digger', 'checkpoint none · → review')]))
  assert.deepEqual([passed.lane.clearOwed?.step, passed.lane.clearOwed?.reportedAt, passed.decision.give, passed.decision.envelope?.clear?.step], ['B1', ago(3), 'B2', 'B1'])
  assert.deepEqual(passed.stop.map(one => one.about), ['B1'])
})

// ---- Each of the ten readers, with each kind of free words, before and after a real report ----

const REAL = line(30, 'Digger', 'in progress → review')
const AGAIN = line(10, 'Digger', 'reported again')
/**
 * One reader: `read(history)` gives its answer for a step with that History. With free words before or after the real lines (`base`)
 * it answers as without them (`alone`); a real report after the free words (`more`) still counts (`later`).
 */
function sameWithFreeWords(read, { alone, later, base = [REAL], more = [AGAIN] }) {
  assert.deepEqual(read(base), alone, 'alone')
  assert.deepEqual(read([...base, ...more]), later, 'a real one later')
  assert.notDeepEqual(alone, later, 'the real one later shows')
  for (const { kind, line: after } of freeLines(20)) {
    assert.deepEqual(read([...base, after]), alone, `after it, ${kind}: ${after}`)
    assert.deepEqual(read([...base, after, ...more]), later, `between two, ${kind}: ${after}`)
  }
  for (const { kind, line: before } of freeLines(40)) assert.deepEqual(read([before, ...base]), alone, `before it, ${kind}: ${before}`)
}

test('reader 1, recap.mjs: a recap made since the last report', () => {
  const recap = parseItem(`Id: N1\nKind: note\nRecap: open\nState: unread\n\n## About\nB1\n\n## History\n${line(25, 'server', 'made')}\n`)
  sameWithFreeWords(history => recapMadeSince(mapOf(recap), step('B1', 'review', history)), { alone: true, later: false })
})

test('reader 2, clearOwed.mjs: the chat\'s last report, the step handed back, the clear owed', () => {
  const lane = { name: 'Digger', isMain: false, isLeftover: false, compaction: null }
  sameWithFreeWords(history => {
    const items = mapOf(step('B1', 'review', history))
    return [lastReportOf(items, 'Digger'), clearOwed({ lane, items, afterStep: 'clear' })?.reportedAt]
  }, { alone: [{ id: 'B1', at: ago(30) }, ago(30)], later: [{ id: 'B1', at: ago(10) }, ago(10)] })
  sameWithFreeWords(history => { const back = handedBackOf(mapOf(step('B1', 'review', history)), 'Digger'); return back === null ? null : { id: back.id, at: back.at } }, { base: [REAL, line(29, 'server', FAILED)], alone: { id: 'B1', at: ago(30) }, later: null })
  // The move into the go-live line is its worker's report; the landing's own move to review is the board's, and no second one.
  const inLine = [line(30, 'Digger', 'in progress → in line')]
  assert.deepEqual(lastReportOf(mapOf(step('B1', 'in line', inLine)), 'Digger'), { id: 'B1', at: ago(30) })
  const landed = [...inLine, line(20, 'server', 'in line → review'), line(20, 'server', 'check pending'), line(19, 'server', FAILED)]
  assert.deepEqual(handedBackOf(mapOf(step('B1', 'review', landed)), 'Digger')?.id, 'B1')
})

test('reader 3, handover.mjs: the report whose check runs, and the board\'s check line that ends it', () => {
  sameWithFreeWords(history => checkPendingOf(mapOf(step('B1', 'review', history)), 'Digger'), { base: [REAL, line(29, 'server', FAILED)], alone: null, later: { id: 'B1' } })
  const pending = [REAL, line(30, 'server', 'check pending')]
  for (const { kind, line: free } of freeLines(20)) {
    // A chat that quotes the board's check line ends no running check.
    assert.deepEqual(checkPendingOf(mapOf(step('B1', 'review', [...pending, free])), 'Digger'), { id: 'B1' }, `${kind}: ${free}`)
    // Free words on an older step of the worker never make that one its newest report.
    const older = step('B0', 'done', [line(90, 'Digger', 'in progress → review'), line(89, 'server', 'check passed'), free])
    assert.deepEqual(checkPendingOf(mapOf(older, step('B1', 'review', pending)), 'Digger'), { id: 'B1' }, `on B0, ${kind}: ${free}`)
  }
  // The board's own line ends it.
  for (const words of [FAILED, 'check passed']) assert.equal(checkPendingOf(mapOf(step('B1', 'review', [...pending, line(29, 'server', words)])), 'Digger'), null, words)
  // The go-live line: its worker's move into it is its report; the landing's own move to review is none, whoever wrote it.
  assert.deepEqual(checkPendingOf(mapOf(step('B1', 'review', [line(30, 'Digger', 'in progress → in line'), line(20, 'server', 'in line → review')])), 'Digger'), { id: 'B1' })
  assert.equal(checkPendingOf(mapOf(step('B1', 'review', [line(20, 'Digger', 'in line → review')])), 'Digger'), null)
})

test('reader 4, health.mjs (through clearOwed.mjs endedByOf): when a worker\'s step ended for it', () => {
  const reports = history => endedByOf(mapOf(step('B1', 'review', history)), 'Digger')
  sameWithFreeWords(reports, { alone: [{ id: 'B1', at: ago(30) }], later: [{ id: 'B1', at: ago(10) }, { id: 'B1', at: ago(30) }] })
  // The move into the go-live line ends it; the landing's own move to review does not, whoever wrote it.
  assert.deepEqual(reports([line(30, 'Digger', 'in progress → in line'), line(20, 'server', 'in line → review'), line(20, 'Digger', 'in line → review')]), [{ id: 'B1', at: ago(30) }])
  const digger = { name: 'Digger', isMain: false, isLeftover: false, state: 'free', isRunning: true, model: 'claude-sonnet-5-5', effort: 'medium', queue: [], compaction: null, task: null }
  const summary = history => /\bDigger\b.*?last report (B\d+ at \d\d:\d\d)/.exec(healthSummary(buildView({ state: { chats: [digger], chatPrefix: '' }, items: mapOf(step('B1', 'review', history)), now: NOW }), NOW))?.[1]
  assert.equal(summary([REAL]), 'B1 at 11:30')
  assert.equal(summary([REAL, line(20, 'Digger', 'checkpoint none · → review')]), 'B1 at 11:30')
  assert.equal(summary([REAL, line(20, 'Digger', 'checkpoint none · → review'), AGAIN]), 'B1 at 11:50')
})

test('B1640 (remark 5): one pass over the steps gives each chat what endedByOf gave it, with reports, put-downs and a step that had two holders', () => {
  const putDown = who => line(40, 'server', `review → refined (${putDownWords(who, 'waits for B7')})`)
  const all = mapOf(
    step('B1', 'review', [line(50, 'Digger', 'in progress → review'), putDown('Digger'), line(30, 'Game - Spade', 'in progress → review')]),
    step('B2', 'review', [line(20, 'Spade', 'in progress → review'), line(15, 'Spade', 'checkpoint none · → review')]),
  )
  const expected = { Digger: [{ id: 'B1', at: ago(40) }, { id: 'B1', at: ago(50) }], Spade: [{ id: 'B2', at: ago(20) }, { id: 'B1', at: ago(30) }], Rake: [] }
  const byChat = endedByAll(all, 'Game - ')
  for (const [who, list] of Object.entries(expected)) {
    assert.deepEqual(endedByOf(all, who, 'Game - '), list, who)
    assert.deepEqual(endedOfChat(byChat, `Game - ${who}`, 'Game - '), list, who)
  }
  // The health summary names each worker's own last report, never the other holder's of the same step.
  const chat = name => ({ name, isMain: false, isLeftover: false, state: 'free', isRunning: true, model: 'claude-sonnet-5-5', effort: 'medium', queue: [], compaction: null, task: null })
  const text = healthSummary(buildView({ state: { chats: [chat('Digger'), chat('Spade')], chatPrefix: '' }, items: all, now: NOW }), NOW)
  assert.deepEqual(['Digger', 'Spade'].map(who => new RegExp(`\\b${who}\\b.*?last report (B\\d+ at \\d\\d:\\d\\d)`).exec(text)?.[1]), ['B1 at 11:20', 'B2 at 11:40'])
})

test('reader 5, held.mjs: the step a free worker reported last (the move to review alone), and the row of one handed back', () => {
  sameWithFreeWords(history => lastReportedOf(mapOf(step('B1', 'review', history)), 'Digger')?.at ?? null, { alone: ago(30), later: ago(10), more: [line(10, 'Digger', 'in progress → review')] })
  // As before: neither "reported again" nor the move into the go-live line is its time.
  assert.equal(lastReportedOf(mapOf(step('B1', 'review', [REAL, AGAIN])), 'Digger').at, ago(30))
  assert.equal(lastReportedOf(mapOf(step('B1', 'in line', [line(30, 'Digger', 'in progress → in line')])), 'Digger'), null)
  for (const { line: free } of freeLines(20)) assert.equal(heldOf(mapOf(step('B1', 'review', [REAL, line(29, 'server', FAILED), free])), 'Digger')?.id, 'B1', free)
})

test('reader 6, selfUpdate.mjs: a worker that reported just now keeps the board up', () => {
  sameWithFreeWords(history => reportedNotLogged({ items: [step('B1', 'review', history)], now: ago(9) }), { alone: [], later: ['Digger'] })
  // Free words of this minute keep it up no more than older ones.
  for (const { kind, line: free } of freeLines(10)) assert.deepEqual(reportedNotLogged({ items: [step('B1', 'review', [REAL, free])], now: ago(9) }), [], `${kind}: ${free}`)
})

test('reader 7, repair.mjs faults-gone: a step whose faults are gone is checked again, unless a report or a "Check again" came since', () => {
  const branches = [{ name: 'garden', base: 'main', heads: ['main'], remotes: ['origin/main'], remoteUnmerged: [], worktrees: [] }]
  const found = history => findStuck({ items: mapOf(step('B1', 'review', history)), lanes: [], now: NOW, branches }).filter(one => one.check === 'faults-gone').length
  const base = [REAL, line(29, 'server', FAILED)]
  sameWithFreeWords(found, { base, alone: 1, later: 0 })
  sameWithFreeWords(found, { base, alone: 1, later: 0, more: [line(10, 'person', 'check asked again')] })
})

/** The free lines of the two readers that need a store on disk: each kind, with three texts that the old pattern took for a report. */
const ON_DISK = freeLines(20).filter(one => ['in progress → review', 'Digger: reported again', 'mend it → review'].includes(one.text))
async function storeDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'report-lines-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  await writeStore(dir, migrateBacklog('## Garden\n', { now: ago(200) }), undefined, { now: ago(200) })
  return dir
}

test('reader 8, api.mjs work next: the warnings of the chat\'s newest report', async t => {
  const dir = await storeDir(t)
  // B3 was reported after B1, with no warnings: B1's are over, whatever free words of B1 say later.
  await writeFile(join(dir, 'B3.md'), serializeItem(step('B3', 'review', [line(25, 'Digger', 'in progress → review'), line(24, 'server', 'check passed')])))
  const warned = async (...more) => {
    await writeFile(join(dir, 'B1.md'), serializeItem(step('B1', 'review', [REAL, ...more, line(9, 'server', 'check passed with warnings: a | warnings: no Context')])))
    const answer = await workApi({ action: 'next', chat: 'Digger' }, { dir, now: NOW, prefix: '', roleOf: () => 'worker', as: 'Digger' })
    assert.equal(answer.ok, true, answer.why)
    return answer.result.text.includes('Your last report (B1) passed the board\'s check with warnings: no Context')
  }
  assert.equal(await warned(), false)
  assert.equal(await warned(AGAIN), true)
  for (const { kind, line: free } of ON_DISK) {
    assert.equal(await warned(free), false, `${kind}: ${free}`)
    assert.equal(await warned(free, AGAIN), true, `${kind}: ${free}`)
  }
})

test('reader 9, api.mjs cutField: how long the last report was before it was cut', async t => {
  const dir = await storeDir(t)
  const cut = async (...more) => {
    await writeFile(join(dir, 'B1.md'), serializeItem(step('B1', 'review', [REAL, line(30, 'server', 'result cut: 2400 characters, the first 2000 kept'), line(29, 'server', FAILED), ...more])))
    const answer = await workApi({ action: 'recheck', id: 'B1' }, { dir, now: NOW, prefix: '', roleOf: () => 'worker', as: 'person' })
    assert.equal(answer.ok, true, answer.why)
    return answer.result.check.cut
  }
  assert.equal(await cut(), 2400)
  assert.equal(await cut(AGAIN), undefined)
  for (const { kind, line: free } of ON_DISK) {
    assert.equal(await cut(free), 2400, `${kind}: ${free}`)
    assert.equal(await cut(free, AGAIN), undefined, `${kind}: ${free}`)
  }
})

test('reader 10, api.mjs stuckChecks: three runs again after one report or "Check again", then it waits for the person', () => {
  const run = line(27, 'server', 'check run again: it stood on check pending for more than 2 minutes')
  const base = [REAL, ...Array(STUCK_RETRIES).fill(run), line(26, 'server', 'check pending')]
  const stuck = history => stuckChecks([step('B1', 'review', history)], NOW)
  sameWithFreeWords(stuck, { base, alone: [], later: ['B1'] })
  sameWithFreeWords(stuck, { base, alone: [], later: ['B1'], more: [line(10, 'person', 'check asked again')] })
})

test('the owed result check (B1629) and the failed check of a report (reportCheckFailedOf) read the same rule', () => {
  const checked = [REAL, line(29, 'server', 'owes a result check: 2 agreed points'), line(28, 'server', 'check passed'), line(27, 'Weeder', 'result check passed: 2 of 2 points pass')]
  sameWithFreeWords(history => {
    const one = step('B1', 'review', history)
    return [owesResultCheck(one, mapOf(one)), resultCheckOf(one)]
  }, { base: checked, alone: [true, 'passed'], later: [false, null] })
  sameWithFreeWords(history => reportCheckFailedOf(step('B1', 'review', history))?.clock ?? null, { base: [REAL, line(29, 'server', FAILED)], alone: '11:31', later: null })
})

// ---- The real data ----

/** The readers' patterns before B1642 (5f3dec97), each on the whole line: what a real line counted as then. */
const BEFORE = [
  [isReport, / → review\b|: reported again\b/], [isHandedIn, /(?<!in line) → review\b|: reported again\b| → in line\b/],
  [isMoveToReview, /→ review\b/], [isReportOrAsked, / → review\b|: reported again\b|: check asked again\b/],
]

test('every real report line of 2026-12-01 counts for each reader as before', async () => {
  const text = await readFile(new URL('../../fixtures/report-lines.txt', import.meta.url), 'utf8')
  const real = text.trim().split(/\r?\n/).map(one => ({ id: one.slice(0, one.indexOf(' ')), line: one.slice(one.indexOf(' ') + 1) }))
  // 1,277 moves to review, 105 "reported again" and 9 "check asked again"; none had been in the go-live line.
  assert.equal(real.length, 1391)
  assert.deepEqual(BEFORE.map(([rule]) => real.filter(one => rule(one.line)).length), [1382, 1382, 1277, 1391])
  for (const { line: one } of real) for (const [rule, before] of BEFORE) assert.equal(rule(one), before.test(one), one)
  // Through the readers themselves, one step per line (the two of api.mjs that need a store on disk ask isReport, as recap.mjs does).
  const counts = { recap: 0, clearOwed: 0, handover: 0, health: 0, held: 0, selfUpdate: 0, faultsGone: 0, stuckChecks: 0 }
  const branches = [{ name: 'garden', base: 'main', heads: ['main'], remotes: ['origin/main'], remoteUnmerged: [], worktrees: [] }]
  for (const { id, line: one } of real) {
    const [, time, who] = /^- (\S+ \S+) ([^:]+): /.exec(one)
    const at = new Date(time.replace(' ', 'T')).getTime()
    const of = (...history) => {
      const item = step(id, 'review', history)
      item.head.set('Owner', who)
      return item
    }
    const items = mapOf(of(one))
    const recap = parseItem(`Id: N1\nKind: note\nRecap: open\nState: unread\n\n## About\n${id}\n\n## History\n- ${stamp(at - MIN)} server: made\n`)
    const run = `- ${stamp(at - MIN)} server: check run again: it stood on check pending for more than 2 minutes`
    counts.recap += recapMadeSince(mapOf(recap), of(one)) ? 0 : 1
    counts.clearOwed += lastReportOf(items, who)?.at === at ? 1 : 0
    counts.handover += checkPendingOf(items, who)?.id === id ? 1 : 0
    counts.health += endedByOf(items, who).length
    counts.held += lastReportedOf(items, who)?.at === at ? 1 : 0
    counts.selfUpdate += reportedNotLogged({ items: [of(one)], now: at }).length
    counts.faultsGone += findStuck({ items: mapOf(of(`- ${stamp(at - MIN)} server: ${FAILED}`, one)), lanes: [], now: at + MIN, branches }).some(found => found.check === 'faults-gone') ? 0 : 1
    counts.stuckChecks += stuckChecks([of(...Array(STUCK_RETRIES).fill(run), one, `- ${stamp(at)} server: check pending`)], at + 5 * MIN).length
  }
  assert.deepEqual(counts, { recap: 1382, clearOwed: 1382, handover: 1382, health: 1382, held: 1277, selfUpdate: 1382, faultsGone: 1391, stuckChecks: 1391 })
})
