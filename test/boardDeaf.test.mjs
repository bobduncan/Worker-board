// B736 (X73, X87, X89 on 2026-10-27): from 21:12 to 21:21 the board heard no chat while every chat worked; each lane read
// unknown, then off, and working-not-running opened for chats that were fine; work health timed out twice. A stretch in
// which the board hears no chat is the board's own: the lanes keep their state, the age rules leave it out, and past 10
// minutes one incident says the board is stuck. Made-up names; the times are that evening's.

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, open as openFile, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { step, typed } from '../fixtures/lines.mjs'
import { parseConfig } from '../src/config.mjs'
import { DEAF_KEEP_MS, deafNotOffMs, deafSpans, hearingLog, seedHeldCalls, sentAtOf } from '../src/hearing.mjs'
import { WATCH_RULES } from '../src/supervisor/rules/watch.mjs'
import { buildView } from '../src/supervisor/view.mjs'
import { workApi } from '../src/work/api.mjs'
import { parseItem } from '../src/work/item.mjs'
import { migrateBacklog, stamp } from '../src/work/migrate.mjs'
import { storeFromText } from '../src/work/read.mjs'
import { writeStore } from '../src/work/store.mjs'
import { buildState } from './withStore.mjs'

const MIN = 60_000
const at = (h, m, s = 0) => new Date(2026, 9, 27, h, m, s).getTime()
const PROJECT = 'C:\\garden'
const config = { ...parseConfig('{}', {}), project: PROJECT }
const NAMES = ['Lead', 'Digger', 'Weeder', 'Partner', 'Watcher']
/** The last moment the board heard any chat that evening, and when it heard them again. */
const DEAF_FROM = at(21, 12, 44)
const HEARD_AGAIN = at(21, 21, 20)

const app = (name, now) => JSON.stringify({
  title: `Garden · ${name}`, sessionId: `local_${name}`, cliSessionId: `cli-${name}`, cwd: PROJECT, isArchived: false,
  createdAt: name.length, lastActivityAt: now - 2 * MIN, lastAssistantUuid: 'u-1',
})
const report = (name, state, { since, heard, ...more }) => [name, { state, since, background: false, at: heard, session: `cli-${name}`, mod: '0.19.0', ...more }]
const stepItem = (id, owner, state, now) => parseItem(`Id: ${id}\nKind: step\nTitle: Step ${id}\nState: ${state}\nOwner: ${owner}\nSince: ${stamp(now - 40 * MIN)}\n`)

/** The board's state at `now`: every chat's conversation written at `written`, the reports and the board's hearing given. */
/**
 * Signals change 4: the wake record as the server hands it to the state (src/wake.mjs), from `{ since, at }` by chat: one
 * message sent at `at` in the spell `since` (state.mjs `wokenAtOf` reads its `sentAt`).
 */
const wakesOf = sent => (sent === null ? null : {
  record: { wakes: new Map([...sent].map(([chat, one]) => [chat, [{ spell: one.since, attempts: [{ path: 'message', at: one.at, by: 'Lead', jobId: `wake:${one.since}:${chat}`, sentAt: one.at, runBefore: null, verdict: null, verdictAt: null, why: null }], turnEndedAt: null, told: { failed: false, nobody: false } }]])) },
  senderClaims: true, canLaunch: false,
})
function build({ now, reports = [], hearing = null, items = [], written = now - 20_000, appStartedAt = at(9, 0), startedAt = at(20, 59), asleepWakes = null, lines = [], aliveAt = null }) {
  const work = storeFromText('## Garden\n', { now: now - 60 * MIN })
  for (const item of items) work.items.set(item.head.get('Id'), item)
  const raw = {
    listText: '{"prefix":"Garden · ","main":"Lead","advisor":"Partner","supervisor":"Watcher"}',
    appChatTexts: NAMES.map(name => app(name, now)),
    tails: Object.fromEntries(NAMES.map(name => [`cli-${name}`, { text: [typed(now - 30 * MIN, 'Go on.'), step(written, 'Build')].join('\n'), isCut: false, modifiedAt: written }])),
    planLineTexts: {}, work, adviceText: null, folders: null, askTexts: [], pictureLists: {}, appStartedAt,
  }
  return buildState(raw, {
    lines, aliveAt, outbox: [], runs: [], now, config, seen: { shown: {}, other: {} },
    board: { startedAt, offSince: null }, reports: new Map(reports), hearing, wakes: wakesOf(asleepWakes),
  })
}
const lane = (state, name) => state.chats.find(chat => chat.name === name)
const rule = id => WATCH_RULES.find(one => one.id === id)
const check = (id, state, now, seen = [], items = []) => rule(id).check(buildView({ state, items: new Map(items.map(item => [item.head.get('Id'), item])), now }), { seen: new Map(seen), observed: [] })
const subjects = findings => findings.map(one => one.subject).sort()

/** That evening's reports as the board kept them when it last heard the chats (the lead idle, both workers busy). */
const EVENING = [
  report('Lead', 'idle', { since: at(21, 9, 53), heard: DEAF_FROM }),
  report('Digger', 'busy', { since: at(21, 9, 53), heard: DEAF_FROM - 2_000 }),
  report('Weeder', 'busy', { since: at(21, 6, 49), heard: DEAF_FROM - 4_000 }),
]

test('the real case (21:09 to 21:25): while the board hears no chat, no worker is read off and no working-not-running opens; the lead reads as before', () => {
  const now = at(21, 20)
  const deaf = { deaf: [], open: { from: DEAF_FROM }, lateCalls: [] }
  const kept = build({ now, reports: EVENING, hearing: deaf })
  assert.deepEqual(['Lead', 'Digger', 'Weeder'].map(name => lane(kept, name).state), ['free', 'working', 'working'])
  assert.deepEqual(['Digger', 'Weeder'].map(name => lane(kept, name).isRunning), [true, true])
  assert.deepEqual(check('working-not-running', kept, now), [])
  // Before B736 (no hearing): both workers read off since the board's last report of them, and both opened the incident.
  const before = build({ now, reports: EVENING })
  assert.deepEqual(['Digger', 'Weeder'].map(name => lane(before, name).state), ['off', 'off'])
  assert.deepEqual(subjects(check('working-not-running', before, now)), ['Digger', 'Weeder'])
  // 21:22: the board heard them again at 21:21:20; the 8 minutes it heard nobody count for no rule.
  const later = at(21, 22)
  const again = EVENING.map(([name, entry]) => [name, { ...entry, at: later - 3_000 }])
  const heard = build({ now: later, reports: again, hearing: { deaf: [{ from: DEAF_FROM, to: HEARD_AGAIN }], open: null, lateCalls: [] } })
  assert.deepEqual(check('working-not-running', heard, later, [['working-not-running Weeder', at(21, 13)]]), [])
})

test('one chat silent alone (the board hears the others) is read off and opens working-not-running after 5 min of running time', () => {
  const now = at(21, 40)
  const log = hearingLog({ startedAt: at(20, 59), quietMs: 30_000 })
  for (let t = at(21, 0); t <= now - 3_000; t += 5_000) log.heard(t)
  const reports = [
    report('Lead', 'idle', { since: at(21, 9), heard: now - 3_000 }),
    report('Digger', 'busy', { since: at(21, 9), heard: now - 4_000 }),
    report('Weeder', 'busy', { since: at(21, 9), heard: at(21, 31) }),
  ]
  const state = build({ now, reports, hearing: log.view(now) })
  assert.deepEqual([lane(state, 'Digger').state, lane(state, 'Weeder').state], ['working', 'off'])
  assert.deepEqual(subjects(check('working-not-running', state, now)), ['Weeder'])
})

test('a chat still silent after the board heard the others again opens it 5 min later, not counting the time the board heard nobody', () => {
  const deafFrom = at(21, 26)
  const heardAgain = at(21, 34)
  const hearing = { deaf: [{ from: deafFrom, to: heardAgain }], open: null, lateCalls: [] }
  const reports = now => [
    report('Lead', 'idle', { since: at(21, 9), heard: now - 3_000 }),
    report('Digger', 'busy', { since: at(21, 9), heard: now - 4_000 }),
    report('Weeder', 'busy', { since: at(21, 9), heard: deafFrom }),
  ]
  const early = at(21, 38)
  const shown = build({ now: early, reports: reports(early), hearing })
  assert.equal(lane(shown, 'Weeder').state, 'off')
  assert.deepEqual(check('working-not-running', shown, early), [])
  const late = at(21, 39, 30)
  assert.deepEqual(subjects(check('working-not-running', build({ now: late, reports: reports(late), hearing }), late)), ['Weeder'])
})

test('handover-held leaves the time the board heard nobody out too (signals change 3: holder-not-running, which did too, is retired)', () => {
  const now = at(22, 10)
  // T8.5 step 6 (in place of not-cleared): held 14 min after its clear failed: over 10; 6 of them the board heard nobody: 8 remain.
  const failed = { id: 'e1', at: now - 15 * MIN, to: 'Digger', command: 'handover', kind: 'clear', step: null, clear: { step: 'B11', reportedAt: now - 16 * MIN }, state: 'failed', failedAt: now - 14 * MIN, settledAt: now - 14 * MIN, outcome: { cleared: false, set: null, typed: null, restarted: null, background: true, why: 'background work runs' } }
  const digger = { name: 'Digger', state: 'free', onSequence: true, handover: { state: 'held', why: 'its clear did not run: background work runs', step: null }, clearOwed: { step: 'B11', reportedAt: now - 16 * MIN, canClear: true } }
  const heldFor = deaf => rule('handover-held').check(buildView({ state: { chats: [{ name: 'Lead', isMain: true }, digger], deaf }, items: new Map(), outbox: [failed], now }), { seen: new Map(), observed: [] })
  assert.deepEqual(subjects(heldFor([])), ['Digger'])
  assert.deepEqual(heldFor([{ from: now - 12 * MIN, to: now - 6 * MIN }]), [])
})

test('a pause counts as today: the time is counted from the pause\'s end, and the board\'s deaf time after it is left out', () => {
  const now = at(21, 50)
  const reports = [report('Lead', 'idle', { since: at(21, 9), heard: now - 3_000 }), report('Digger', 'busy', { since: at(21, 9), heard: at(21, 20) })]
  const ended = { state: 'running', since: at(21, 44), pausedAt: at(21, 30) }
  const state = deaf => ({ ...build({ now, reports, hearing: { deaf, open: null, lateCalls: [] } }), pause: ended })
  // 6 min since the pause ended: over 5.
  assert.deepEqual(subjects(check('working-not-running', state([]), now)), ['Digger'])
  // 2 of them the board heard nobody: 4 remain.
  assert.deepEqual(check('working-not-running', state([{ from: at(21, 46), to: at(21, 48) }]), now), [])
})

test('the limit: past 10 minutes of hearing nobody the lanes read as before, and one board-deaf incident says the board is stuck', () => {
  const short = at(21, 20)
  const deaf = now => build({ now, reports: EVENING, hearing: { deaf: [], open: { from: DEAF_FROM }, lateCalls: [] } })
  assert.deepEqual(check('board-deaf', deaf(short), short), [])
  const long = DEAF_FROM + DEAF_KEEP_MS + MIN
  const stuck = deaf(long)
  assert.equal(lane(stuck, 'Digger').state, 'off')
  const found = check('board-deaf', stuck, long)
  assert.equal(found.length, 1)
  assert.equal(found[0].key, 'board-deaf board')
  assert.match(found[0].text, /^the board heard no chat for 11 min \(since 21:12\)/)
  // Every chat closed (no conversation written since): no fault of the board, the lanes read off as before.
  const closed = build({ now: short, reports: EVENING, hearing: { deaf: [], open: { from: DEAF_FROM }, lateCalls: [] }, written: DEAF_FROM - MIN })
  assert.equal(lane(closed, 'Digger').state, 'off')
  assert.deepEqual(check('board-deaf', closed, short), [])
})

// B1617 (X258 on 2026-11-30: "the board heard no chat for 535 min (since 00:02)"): the PC slept from 00:01:45 to 08:57:37, as the
// history's gap line says, and the last chat was heard at 00:02:20, after the board's last look.
const night = (h, m, s = 0) => new Date(2026, 10, 30, h, m, s).getTime()
const SLEPT = night(0, 1, 45)
const WOKE = night(8, 57, 37)
const LAST_HEARD = night(0, 2, 20)
const look = (when, state) => ({ at: when, chat: 'Digger', state, task: null })
const GAP_WRITTEN = { lines: [look(SLEPT - 6 * MIN, 'working'), { at: SLEPT, gap: true }, look(WOKE, 'free')] }
const GAP_OPEN = { lines: [look(SLEPT - 6 * MIN, 'working')], aliveAt: SLEPT }
const nightState = (now, gap) => build({ now, hearing: { deaf: [], open: { from: LAST_HEARD }, lateCalls: [] }, ...gap })

test('B1617 (X258): a PC sleep is no time the board heard no chat, with the gap line written and with the gap still open', () => {
  for (const [name, gap, now] of [['written', GAP_WRITTEN, WOKE + 23_000], ['open', GAP_OPEN, WOKE - 1000]]) {
    const state = nightState(now, gap)
    assert.deepEqual([state.deafNow?.from, state.gaps.length, state.gaps[0]?.from], [LAST_HEARD, 1, SLEPT], `${name}: the stretch is open and the sleep is read`)
    assert.deepEqual(check('board-deaf', state, now), [], `${name}: no board-deaf`)
  }
})

test('B1617: past 10 running minutes of hearing nobody after the wake board-deaf fires, naming the running time only', () => {
  const ten = WOKE + DEAF_KEEP_MS
  assert.deepEqual(check('board-deaf', nightState(ten, GAP_WRITTEN), ten), [], 'ten running minutes are not past the limit')
  const now = WOKE + 11 * MIN
  const found = check('board-deaf', nightState(now, GAP_WRITTEN), now)
  assert.equal(found.length, 1)
  assert.match(found[0].text, /^the board heard no chat for 11 min \(since 00:02\)/)
  assert.match(found[0].evidence, /; the 535 min the board itself was off are left out$/)
})

test('B1617: a sleep inside a deaf stretch is taken off once: a chat quiet since before the night is raised on time after it', () => {
  // Off since 23:59:00: 2 min 45 s until the sleep; from the wake to 08:58:20 the board heard nobody yet (43 s left out).
  const state = {
    chats: [{ name: 'Lead', isMain: true, state: 'free' }, { name: 'Digger', state: 'off', offSince: SLEPT - 165_000, isRunning: false }],
    gaps: [{ from: SLEPT, to: WOKE }], deaf: [{ from: LAST_HEARD, to: night(8, 58, 20) }],
  }
  assert.deepEqual(check('working-not-running', state, night(9, 0)), [], '4 min 25 s of running time the board heard chats')
  const found = check('working-not-running', state, night(9, 1))
  assert.deepEqual(subjects(found), ['Digger'])
  assert.match(found[0].text, /for 5 min$/)
})

test('B1617: only the part of a gap inside the deaf stretch is off time: a gap before or after it, or past its end, takes off no more', () => {
  // Without the floor at 0 every old gap adds its distance to the deaf time, which hides a quiet chat again.
  assert.equal(deafNotOffMs([{ from: 100, to: 120 }], [{ from: 0, to: 50 }, { from: 130, to: 140 }], 90, 150), 20, 'gaps outside the stretch change nothing')
  assert.equal(deafNotOffMs([{ from: 100, to: 120 }], [{ from: 110, to: 140 }], 90, 150), 10, 'a gap past its end takes off the overlap alone')
})

test('the hearing log: the start up to the first report and a quiet stretch between two are deaf; one in which the app started is not', () => {
  const log = hearingLog({ startedAt: at(21, 0), quietMs: 30_000 })
  log.heard(at(21, 2))
  log.heard(at(21, 2, 5))
  log.heard(at(21, 9))
  assert.deepEqual(log.view(at(21, 9, 10)), { deaf: [{ from: at(21, 0), to: at(21, 2) }, { from: at(21, 2, 5), to: at(21, 9) }], open: null, lateCalls: [], heldCalls: [] })
  assert.deepEqual(log.view(at(21, 10)).open, { from: at(21, 9) })
  const view = log.view(at(21, 10))
  assert.deepEqual(deafSpans(view, { now: at(21, 10) }).map(one => one.to), [at(21, 2), at(21, 9), at(21, 10)])
  assert.deepEqual(deafSpans(view, { now: at(21, 10), appStartedAt: at(21, 5) }).map(one => one.from), [at(21, 0), at(21, 9)])
  assert.deepEqual(deafSpans(view, { now: at(21, 10), ranSince: () => false }).length, 2)
  // A board that heard a chat within 30 s of its start has no deaf start.
  const quick = hearingLog({ startedAt: at(21, 0), quietMs: 30_000 })
  quick.heard(at(21, 0, 20))
  assert.deepEqual(quick.view(at(21, 0, 25)).deaf, [])
})

test('board-slow: two work calls within 2 min answered after the chat gave up are one finding; one, or two far apart, are none', () => {
  assert.equal(sentAtOf(`cli-Digger-${at(21, 11, 4)}-17`), at(21, 11, 4))
  assert.equal(sentAtOf('no id'), null)
  const log = hearingLog({ startedAt: at(21, 0), quietMs: 30_000 })
  log.answered(`cli-Watcher-${at(21, 27, 30)}-1`, at(21, 27, 35))
  log.answered(`cli-Watcher-${at(21, 27, 50)}-2`, at(21, 28, 10))
  const now = at(21, 30)
  const slow = calls => check('board-slow', { ...build({ now }), lateCalls: calls }, now)
  assert.deepEqual(log.view(now).lateCalls, [{ at: at(21, 28, 10), ms: 20_000 }])
  assert.deepEqual(slow(log.view(now).lateCalls), [])
  log.answered(`cli-Partner-${at(21, 28, 30)}-3`, at(21, 29, 15))
  const found = slow(log.view(now).lateCalls)
  assert.equal(found.length, 1)
  assert.deepEqual([found[0].key, found[0].text], ['board-slow board', 'the board did not answer for 45 s: 2 work calls in 10 min answered after the chat gave up'])
  assert.deepEqual(slow([{ at: at(21, 22), ms: 15_000 }, { at: at(21, 25), ms: 15_000 }]), [])
})

test('board-slow cites the board\'s newest stalls in its 10 minutes, or says the stall log names none', () => {
  // B934 (X93): the stalls of 2 Nov 16:48 to 16:50, Worker 2's hand-over to B930.
  const day = (h, m, s = 0) => new Date(2026, 10, 2, h, m, s).getTime()
  const now = day(16, 51)
  const state = { ...build({ now }), lateCalls: [{ at: day(16, 49, 51), ms: 10_700 }, { at: day(16, 50, 21), ms: 16_000 }] }
  const slow = stalls => check('board-slow', { ...state, stalls }, now)
  assert.match(slow([])[0].evidence, /^answered 16:49 after 11 s; answered 16:50 after 16 s\. the stall log names no stall in 10 min$/)
  const old = { at: day(16, 30), ms: 9000, kind: 'loop', requests: [], jobs: ['state rebuild'] }
  const newest = [
    { at: day(16, 48, 47), ms: 5200, kind: 'call', call: 'work next by Worker 4', requests: [], jobs: ['chat log of Worker 2 (text)'] },
    { at: day(16, 49, 2), ms: 7700, kind: 'loop', requests: ['work save-log by Worker 4'], jobs: ['chat log of Worker 2 (text)', 'state rebuild'] },
    { at: day(16, 49, 51), ms: 10_700, kind: 'call', call: 'work take by Worker 2', requests: [], jobs: ['hand-over Worker 2 (turn-ended)'] },
    { at: day(16, 50, 21), ms: 6000, kind: 'loop', requests: [], jobs: [] },
  ]
  const evidence = slow([old, ...newest])[0].evidence
  assert.ok(!evidence.includes('16:30'), 'a stall older than 10 min is not cited')
  assert.ok(!evidence.includes('16:48:47'), 'only the newest three are cited')
  assert.equal(evidence, 'answered 16:49 after 11 s; answered 16:50 after 16 s. stalls: '
    + '16:49:02 7.7 s the loop blocked (requests: work save-log by Worker 4; jobs: chat log of Worker 2 (text), state rebuild); '
    + '16:49:51 10.7 s a call waited (call work take by Worker 2; jobs: hand-over Worker 2 (turn-ended)); '
    + '16:50:21 6.0 s the loop blocked, nothing named')
})

test('work health answers while a change waits in the store\'s queue', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'deaf-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  const now = at(21, 28)
  await writeStore(dir, migrateBacklog('# Backlog\n\n## Work\n- [ ] B12 Plant the beds (for Digger; about 1 h)\n', { now }), undefined, { now })
  const roles = { Lead: 'main', Digger: 'worker', Watcher: 'supervisor' }
  let open = () => {}
  const held = new Promise(done => { open = done })
  // A change whose read of the store waits until it is let go holds the store's queue (as a slow check did that evening).
  const fs = { readFile, writeFile, rename, rm, mkdir, open: openFile, readdir: async (...args) => { await held; return readdir(...args) } }
  const slow = workApi({ chat: 'Digger', action: 'note', to: 'main', text: 'hello' }, { dir, fs, now, prefix: '', roleOf: chat => roles[chat] ?? null })
  const health = workApi({ chat: 'Watcher', action: 'health' }, { dir, now, prefix: '', roleOf: chat => roles[chat] ?? null, health: async () => 'The board\'s health at 21:28.' })
  const first = await Promise.race([health.then(answer => answer.result?.text), new Promise(done => setTimeout(() => done('still waiting'), 1000))])
  open()
  assert.equal((await slow).ok, true)
  assert.equal(first, 'The board\'s health at 21:28.')
})

test('B1767: a call held in its chat\'s own process is no late answer; the board\'s late one still is', () => {
  const log = hearingLog({ startedAt: 0, quietMs: 30_000 })
  const sent = 1_796_463_843_386
  log.answered(`Worker_5-${sent}-1`, sent + 27_067, { held: 'first' })
  log.answered(`Worker_6-${sent}-4`, sent + 15_000, { held: 'chat' })
  log.answered(`Main-${sent}-56`, sent + 19_464, { held: null })
  log.answered(`Main-${sent}-57`, sent + 12_000)
  assert.deepEqual(log.view(sent + 30_000).lateCalls.map(one => one.ms), [19_464, 12_000])
  // B1891: the held ones stand apart, each with its verdict; a held call answered within the mod's 10 s is no late call of either kind.
  log.answered(`Worker_7-${sent}-2`, sent + 4_000, { held: 'chat' })
  log.answered(`Worker_8-${sent}-3`, sent + 21_000, { held: 'chat', chat: 'Worker 8' })
  assert.deepEqual(log.view(sent + 30_000).heldCalls, [
    { at: sent + 27_067, ms: 27_067, held: 'first', sent, chat: null }, { at: sent + 15_000, ms: 15_000, held: 'chat', sent, chat: null },
    { at: sent + 21_000, ms: 21_000, held: 'chat', sent, chat: 'Worker 8' },
  ])
})

test('B1891: a popup ask its chat filed for a call held in its own process is that call\'s, never the board\'s; a held call of another chat, or one that cannot be its call, takes none away', () => {
  // The case of the result check of B1767: a held call waits over a minute, the chat's Workers mod files a popup ask for it; once the held call
  // no longer counts late, nothing took the popup away, so it counted as the board's slow call again. Chat 1's review: tied to its own call
  // (the same chat, sent by the popup's minute, still waiting at the filing), at most one popup per held call, every edge pinned.
  const now = at(21, 30)
  const filed = at(21, 27)
  const popup = (id = 'Q901', when = filed, chat = 'Ash') => ({ at: when, ms: 60_000, popup: id, chat })
  // The board's own late call 90 s before the filing (from a minute before it on, a late answer would be the popup's call: F9's review).
  const other = { at: at(21, 25, 30), ms: 15_000 }
  const held = ({ chat = 'Ash', sent = filed - 60_000, answered = filed + 20_000 } = {}) => ({ at: answered, ms: answered - sent, sent, chat })
  const slow = (lateCalls, heldCalls) => check('board-slow', { ...build({ now }), lateCalls, heldCalls }, now)
  const sounds = (lateCalls, heldCalls) => slow(lateCalls, heldCalls).length === 1
  // The control: the popup and the board's late call 90 s apart are two slow calls; its own held call takes the popup away.
  assert.equal(sounds([popup(), other], []), true)
  assert.deepEqual(slow([popup(), other], [held()]), [])
  // The send: by the popup's minute, give or take 5 s.
  assert.equal(sounds([popup(), other], [held({ sent: filed - 60_000 + 5_000 })]), false, 'sent 55 s before the filing: its call')
  assert.equal(sounds([popup(), other], [held({ sent: filed - 60_000 + 5_001 })]), true, 'sent under 55 s before: another call')
  assert.equal(sounds([popup(), other], [held({ sent: filed + 1_000, answered: filed + 70_000 })]), true, 'sent after the filing: another call')
  // The answer: no earlier than 5 s before the filing, no later than 10 min after it.
  assert.equal(sounds([popup(), other], [held({ sent: filed - 70_000, answered: filed - 5_000 })]), false)
  assert.equal(sounds([popup(), other], [held({ sent: filed - 70_000, answered: filed - 5_001 })]), true, 'answered before the filing: another call')
  assert.equal(sounds([popup(), other], [held({ answered: filed + 10 * 60_000 })]), false)
  assert.equal(sounds([popup(), other], [held({ answered: filed + 10 * 60_000 + 1 })]), true, 'answered past 10 min: another call')
  // Another chat's held call, or a popup that names no chat, takes nothing away.
  assert.equal(sounds([popup(), other], [held({ chat: 'Birch' })]), true)
  assert.equal(sounds([{ at: filed, ms: 60_000, popup: 'Q901' }, other], [held()]), true)
  // Chat 1's probe: two chats' popups 30 s apart and no answer (a board that hangs), and a third chat's held call: still the board's.
  assert.equal(sounds([popup('Q901', filed, 'Ash'), popup('Q902', filed + 30_000, 'Birch')], [held({ chat: 'Cedar' })]), true)
  // One held call takes away at most one popup: two of its chat's popups it fits, one stays and pairs with the board's late call.
  const both = [popup('Q901', filed), popup('Q902', filed + 30_000), other]
  const fitsBoth = held({ sent: filed - 60_000, answered: filed + 40_000 })
  assert.equal(sounds(both, [fitsBoth]), true)
  assert.deepEqual(slow(both, [fitsBoth, held({ sent: filed - 40_000, answered: filed + 50_000 })]), [], 'two held calls, two popups')
  // Held calls alone never sound the rule, however many.
  assert.deepEqual(slow([], [held({ answered: at(21, 28) }), held({ answered: at(21, 28, 30) })]), [])
})

test('B1891: at its start the board takes the held calls of the call trace\'s last 10 minutes, so a popup ask for one stays its chat\'s', () => {
  const now = at(21, 30)
  const log = hearingLog({ startedAt: now, quietMs: 30_000 })
  const line = (request, sent, total, held, chat = 'Ash') => JSON.stringify({ request, sent, total, held, chat, action: 'next' })
  const text = [
    line(`ash-id-${now - 3 * 60_000}-4`, now - 3 * 60_000, 80_000, 'chat'),
    line(`birch-id-${now - 2 * 60_000}-1`, now - 2 * 60_000, 15_000, 'first', 'Birch'),
    line(`cedar-id-${now - 2 * 60_000}-9`, now - 2 * 60_000, 15_000, null, 'Cedar'),
    line(`dale-id-${now - 20 * 60_000}-3`, now - 20 * 60_000, 30_000, 'chat', 'Dale'),
    'not a line',
    '',
  ].join('\n')
  assert.equal(seedHeldCalls(log, text, now), 2)
  assert.deepEqual(log.view(now).heldCalls, [
    { at: now - 3 * 60_000 + 80_000, ms: 80_000, held: 'chat', sent: now - 3 * 60_000, chat: 'Ash' },
    { at: now - 2 * 60_000 + 15_000, ms: 15_000, held: 'first', sent: now - 2 * 60_000, chat: 'Birch' },
  ])
  assert.deepEqual(log.view(now).lateCalls, [], 'the board\'s own calls of before its start are not its late calls now')
})
