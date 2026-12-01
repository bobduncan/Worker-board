// B1598 (X93, its fifth return; B1496's way): a worker's hand-over is decided from the KEPT state (the board's last whole read) with
// what a write since changes read anew: the ready list and the owed clear made from a fresh read of the store and the outbox, the
// chats' reports as the board holds them now. The same decision as from a whole rebuild: a step made ready since the kept read is
// given; one given to another chat since is not given twice; a report since owes its clear; a pause started since holds; a chat the
// kept state does not know is decided after a whole read. Made-up samples: each case builds the kept state from the store as it was
// and the fresh one from the store as it is now (src/state.mjs `buildState`), and both decisions must agree.

import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { parseConfig } from '../src/config.mjs'
import { buildState } from '../src/state.mjs'
import { decide } from '../src/work/handover.mjs'
import { factsOf, handOver, heldPause } from '../src/work/handoverBoard.mjs'
import { parseItem } from '../src/work/item.mjs'
import { keptDecideWhy, keptFacts, pausedTold, reportNow } from '../src/work/keptDecide.mjs'
import { stamp } from '../src/work/migrate.mjs'
import { PAUSE_FILE } from '../src/work/pause.mjs'
import { storeFromText } from '../src/work/read.mjs'
import { writeStore } from '../src/work/store.mjs'

const AT = new Date(2026, 10, 28, 17, 23).getTime()
const MIN = 60_000
const MOD = '0.37.1'
const NAMES = ['Lead', 'Worker 1', 'Worker 2']
const config = { ...parseConfig('{}', {}), project: 'C:\\garden', handover: 'sequence', handOutBeyondFocus: true }

const app = name => JSON.stringify({ title: `Garden - ${name}`, sessionId: `local_${name}`, cliSessionId: `cli-${name}`, cwd: 'C:\\garden', isArchived: false, createdAt: 1, lastActivityAt: AT - MIN, lastAssistantUuid: 'u' })
const step = (id, { state = 'refined', owner = '', history = [] } = {}) => parseItem([`Id: ${id}`, 'Kind: step', `Title: Step ${id}`, `State: ${state}`, ...(owner === '' ? [] : [`Owner: ${owner}`]), 'Refined: ready', `Since: ${stamp(AT - 60 * MIN)}`, '', '## History', ...history, ''].join('\n'))
/** A store of the given steps. */
function workOf(...steps) {
  const work = storeFromText('## Garden\n', { now: AT - 60 * MIN })
  for (const item of steps) {
    work.items.set(item.head.get('Id'), item)
    work.activities[0].steps.push(item.head.get('Id'))
  }
  return work
}
/** The board's record of the chats' reports: each idle since `since` (the time of its last turn's end). */
const reportsOf = (since, more = {}) => new Map(NAMES.map(name => [name, { state: 'idle', since, at: since, background: false, session: `cli-${name}`, mod: MOD, run: 1, ...(more[name] ?? {}) }]))
const mods = Object.fromEntries(NAMES.map(name => [name, MOD]))
/** A whole read of the board at `now` (the kept state when it is older than the store's last write). */
const stateOf = (work, { now, reports, outbox = [] }) => ({ ...buildState({ listText: '{"prefix":"Garden - ","main":"Lead","afterStep":"clear"}', appChatTexts: NAMES.map(app), tails: {}, planLineTexts: {}, adviceText: null, folders: null, askTexts: [], pictureLists: {}, work, goalsText: null },
  { lines: [], outbox, runs: [], now, config, reports, mods }), readAt: now })
const laneOf = (state, name) => state.chats.find(one => one.name === name && !one.isLeftover)

/** One decision both ways: from the fresh whole read, and from the kept state made fresh by keptFacts. */
function bothWays({ before, after, chat = 'Worker 1', sent = [], reports }) {
  const now = AT
  const event = { kind: 'turn-ended', since: now - 1000 }
  const kept = stateOf(before, { now: now - 20_000, reports: reportsOf(now - 30_000), outbox: sent })
  const fresh = stateOf(after, { now, reports, outbox: sent })
  const decideBy = (state, lane) => decide(factsOf({ lane: { ...lane, mod: MOD }, state, items: after.items, pause: heldPause(after, state), sent, config, now, event }))
  const madeFresh = keptFacts({ state: kept, lane: laneOf(kept, chat), items: after.items, sent, event, mod: MOD, reports, now })
  return { fromFresh: decideBy(fresh, laneOf(fresh, chat)), fromKept: decideBy(madeFresh.state, madeFresh.lane), kept, fresh, madeFresh }
}
const TURN = { kind: 'turn-ended', since: AT - 1000 }
const gist = decision => ({ state: decision.state, give: decision.give, step: decision.step, clear: decision.envelope?.clear ?? null, line: decision.envelope?.line ?? null })

test('a step made ready since the kept read is given, as from a whole read; the kept ready list alone would give nothing', () => {
  const before = workOf(step('B1', { state: 'new' }))
  const after = workOf(step('B1'))
  const { fromFresh, fromKept, kept } = bothWays({ before, after, reports: reportsOf(AT - 1000) })
  assert.deepEqual(kept.readyList.ready, [])
  assert.equal(fromFresh.give, 'B1')
  assert.deepEqual(gist(fromKept), gist(fromFresh))
  // The mutant "the ready list from the kept state": nothing to give.
  const stale = decide(factsOf({ lane: { ...laneOf(kept, 'Worker 1'), mod: MOD }, state: kept, items: after.items, pause: null, sent: [], config, now: AT, event: { kind: 'turn-ended', since: AT - 1000 } }))
  assert.equal(stale.give, null)
})

test('a step given to another chat since the kept read is not given twice: the next ready step goes', () => {
  const before = workOf(step('B1'), step('B2'))
  const after = workOf(step('B1', { state: 'queued', owner: 'Worker 2', history: [`- ${stamp(AT - 5000)} server: refined → queued (given by the board to Worker 2)`] }), step('B2'))
  const { fromFresh, fromKept, kept } = bothWays({ before, after, reports: reportsOf(AT - 1000) })
  assert.deepEqual(kept.readyList.ready.map(one => one.id), ['B1', 'B2'])
  assert.equal(fromFresh.give, 'B2')
  assert.deepEqual(gist(fromKept), gist(fromFresh))
})

test('a report since the kept read owes its clear: the envelope carries it, as from a whole read', () => {
  const reported = [`- ${stamp(AT - 3 * MIN)} Worker 1: in progress → review`, `- ${stamp(AT - 3 * MIN)} server: check passed`]
  const before = workOf(step('B1'), step('B7', { state: 'in progress', owner: 'Worker 1' }))
  const after = workOf(step('B1'), step('B7', { state: 'review', owner: 'Worker 1', history: reported }))
  const { fromFresh, fromKept, kept, madeFresh } = bothWays({ before, after, reports: reportsOf(AT - 1000) })
  assert.equal(laneOf(kept, 'Worker 1').clearOwed, null)
  assert.equal(fromFresh.give, 'B1')
  assert.equal(fromFresh.envelope.clear?.step, 'B7')
  assert.deepEqual(gist(fromKept), gist(fromFresh))
  assert.deepEqual(madeFresh.lane.clearOwed, laneOf(stateOf(after, { now: AT, reports: reportsOf(AT - 1000) }), 'Worker 1').clearOwed)
  // The mutant "the lane from the kept state": its owed clear as the kept state had it, no clear.
  const stale = decide(factsOf({ lane: { ...madeFresh.lane, clearOwed: laneOf(kept, 'Worker 1').clearOwed }, state: madeFresh.state, items: after.items, pause: null, sent: [], config, now: AT, event: { kind: 'turn-ended', since: AT - 1000 } }))
  assert.equal(stale.envelope?.clear ?? null, null)
})

test('the chats\' reports as the board holds them now: a newer report of the lane\'s own session counts, another session\'s or an older one does not', () => {
  const lane = { name: 'Worker 2', session: 'cli-Worker 2', report: { state: 'idle', since: AT - 30_000, at: AT - 30_000, background: false } }
  const busy = new Map([['Worker 2', { state: 'busy', since: AT - 2000, at: AT - 2000, background: false, session: 'cli-Worker 2', mod: MOD }]])
  assert.equal(reportNow(lane, busy).state, 'busy')
  assert.equal(reportNow(lane, new Map([['Worker 2', { ...busy.get('Worker 2'), session: 'cli-other' }]])).state, 'idle')
  assert.equal(reportNow(lane, new Map([['Worker 2', { ...busy.get('Worker 2'), at: AT - 60_000 }]])).state, 'idle')
  assert.equal(reportNow(lane, null), lane.report)
  // Made from the newer entry alone: the kept report's heardAt and work spell do not outlive it (the core review, finding 2).
  const heard = reportNow({ ...lane, report: { ...lane.report, heardAt: AT - 90 * MIN, workFrom: AT - 80 * MIN } }, busy)
  assert.deepEqual(heard, { state: 'busy', since: AT - 2000, background: false, at: AT - 2000, mod: MOD })
  // B1612: what its background work is, as state.mjs has it on the lane.
  const work2 = agents => reportNow(lane, new Map([['Worker 2', { ...busy.get('Worker 2'), state: 'idle', background: true, ...(agents === undefined ? {} : { agents }) }]]))
  assert.deepEqual([work2(false).agents, work2(true).agents, 'agents' in work2()], [false, true, false])
  // In the facts: a peer whose turn began since the kept read is no free peer beside the deciding worker.
  const work = workOf(step('B1'))
  const kept = stateOf(work, { now: AT - 20_000, reports: reportsOf(AT - 30_000) })
  const made = keptFacts({ state: kept, lane: laneOf(kept, 'Worker 1'), items: work.items, sent: [], event: { kind: 'turn-ended', since: AT - 1000 }, mod: MOD, reports: reportsOf(AT - 1000, { 'Worker 2': { state: 'busy', since: AT - 2000, at: AT - 2000 } }), now: AT })
  assert.equal(laneOf(made.state, 'Worker 2').report.state, 'busy')
  assert.equal(laneOf(made.state, 'Worker 1').isRunning, true)
  // A peer whose hand-over is on its way in the outbox (here a restart envelope written since the kept read) is no free peer.
  assert.equal(laneOf(made.state, 'Worker 2').handover?.state ?? 'free', 'free')
  const restart = { id: 'r1', at: AT - 3000, to: 'Garden - Worker 2', command: 'handover', state: 'waiting', kind: 'restart', step: null, restart: true }
  const busyPeer = keptFacts({ state: kept, lane: laneOf(kept, 'Worker 1'), items: work.items, sent: [restart], event: { kind: 'turn-ended', since: AT - 1000 }, mod: MOD, reports: reportsOf(AT - 1000), now: AT })
  assert.equal(laneOf(busyPeer.state, 'Worker 2').handover.state, 'handing')
  assert.equal(laneOf(busyPeer.state, 'Worker 1').handover?.state ?? 'free', laneOf(kept, 'Worker 1').handover?.state ?? 'free')
})

test('a whole read only where the kept state cannot serve: none, older than a minute, a chat it does not know, no ready inputs', () => {
  const work = workOf(step('B1'))
  const kept = stateOf(work, { now: AT - 20_000, reports: reportsOf(AT - 30_000) })
  const roleOf = (state, chat) => (state.chats.some(one => one.name === chat && !one.isLeftover) ? 'worker' : null)
  assert.equal(keptDecideWhy({ event: TURN, last: kept, now: AT, chat: 'Worker 1', roleOf }), 'kept')
  assert.equal(keptDecideWhy({ event: TURN, last: undefined, now: AT, chat: 'Worker 1', roleOf }), 'none')
  assert.equal(keptDecideWhy({ event: TURN, last: kept, now: AT + 2 * MIN, chat: 'Worker 1', roleOf }), 'old')
  // A worker just added, or cleared into a session the kept state does not know under its name.
  assert.equal(keptDecideWhy({ event: TURN, last: kept, now: AT, chat: 'Worker 6', roleOf }), 'unknown')
  assert.equal(keptDecideWhy({ event: TURN, last: { ...kept, readyInputs: undefined }, now: AT, chat: 'Worker 1', roleOf }), 'no ready inputs')
  assert.equal(keptDecideWhy({ event: TURN, last: { ...kept, readyList: null }, now: AT, chat: 'Worker 1', roleOf }), 'no ready inputs')
  // The core review: only a turn end goes by the kept state (a pass reads the lane's running and stopped facts); a call from another
  // session than the kept lane's (cleared since) reads anew; so does a "paused for the limit" line in the chat's own transcript tail.
  assert.equal(keptDecideWhy({ event: { kind: 'pass' }, last: kept, now: AT, chat: 'Worker 1', roleOf }), 'pass')
  assert.equal(keptDecideWhy({ event: TURN, last: kept, now: AT, chat: 'Worker 1', roleOf, session: 'cli-Worker 1' }), 'kept')
  assert.equal(keptDecideWhy({ event: TURN, last: kept, now: AT, chat: 'Worker 1', roleOf, session: 'cli-new' }), 'unknown')
  assert.equal(keptDecideWhy({ event: TURN, last: kept, now: AT, chat: 'Worker 1', roleOf, paused: true }), 'pause note')
  // Whether the chat told the main chat it paused, as the state's build reads it (limits.mjs toldPause): its message to the main chat
  // or its note to it in the store; a later word to the main chat that says something else, or work of its own after the note, ends it.
  const mains = ['Garden - Lead']
  const use = (at, name, input) => ({ type: 'assistant', at, stopReason: 'tool_use', blocks: [{ type: 'tool_use', name, input }] })
  const message = (at, text, to = 'Garden - Lead') => use(at, 'SendMessage', { to, message: text })
  const PAUSE = 'Note from Garden - Worker 1: paused for the limit until 18:00'
  assert.equal(pausedTold({ entries: [use(AT - 9000, 'Read', { file_path: 'CLAUDE.md' }), message(AT - 5000, PAUSE)], mains }), true)
  assert.equal(pausedTold({ entries: [message(AT - 5000, 'Paused for the 5-hour limit until the reset')], mains }), true)
  // Chat 1's case: a pause note to the main chat, then a word to another chat, still pauses; a later word to the main chat that says something else does not.
  assert.equal(pausedTold({ entries: [message(AT - 5000, PAUSE), message(AT - 4000, 'The worker board holds something for you.', 'local_other')], mains }), true)
  assert.equal(pausedTold({ entries: [message(AT - 5000, PAUSE), message(AT - 4000, 'Report from Garden - Worker 1: done')], mains }), false)
  // The work note form: its note to the main chat in the store; work of its own a minute after it ends it.
  const filed = [{ at: AT - 2 * MIN, text: PAUSE }]
  assert.equal(pausedTold({ entries: [], notes: filed, mains }), true)
  assert.equal(pausedTold({ entries: [use(AT, 'Bash', { command: 'npm test' })], notes: filed, mains }), false)
  // The rule's words in a page the chat read are no note.
  assert.equal(pausedTold({ entries: [{ type: 'user', at: AT, blocks: [{ type: 'text', text: 'Note from <your title>: paused for the limit until HH:MM' }] }], mains }), false)
  assert.equal(pausedTold({ entries: [], mains }), false)
  // A write since the kept read is no reason: the decision reads the store and the outbox itself.
  assert.ok(kept.readyInputs !== null && typeof kept.readyInputs === 'object')
})

test('through the hand-over: a pause started since the kept read holds, and with none the kept state gives the step made ready since', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'kept-decide-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const before = workOf(step('B1', { state: 'new' }))
  const after = workOf(step('B1'))
  await writeStore(dir, after, undefined, { now: AT })
  const kept = stateOf(before, { now: AT - 20_000, reports: reportsOf(AT - 30_000) })
  const said = []
  const outbox = { outbox: () => said, say: async one => said.push(one), sayKept: async list => said.push(...list), update: async () => true, close: async () => true }
  const applied = []
  const apply = async body => {
    applied.push(body)
    return { ok: true }
  }
  const event = { kind: 'turn-ended', since: AT - 1000 }
  const reports = reportsOf(AT - 1000)
  const freshen = ({ state, lane, items, sent }) => keptFacts({ state, lane, items, sent, event, mod: MOD, reports, now: AT })
  let ids = 0
  const run = () => handOver({ lane: { ...laneOf(kept, 'Worker 1'), mod: MOD }, state: kept, dir, outbox, apply, config, now: AT, newId: () => `id-${++ids}`, event, freshen })
  const given = await run()
  assert.equal(given.decision.give, 'B1')
  assert.deepEqual(applied.map(one => [one.action, one.id, one.to, one.for]), [['advance', 'B1', 'queued', 'Worker 1']])
  assert.equal(given.envelope?.step, 'B1')
  // The person pauses after the kept read: the store's pause holds the decision.
  applied.length = 0
  said.length = 0
  await writeFile(join(dir, PAUSE_FILE), JSON.stringify({ state: 'pausing', since: AT - 2000, by: 'person' }))
  const held = await run()
  assert.equal(held.decision.give, null)
  assert.equal(held.envelope, null)
  assert.deepEqual(applied, [])
})
