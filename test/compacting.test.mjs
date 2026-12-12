// B1653 (F103 part 2): a chat that compacts shows Compacting, not Free, from its start to its end, and the board types nothing in
// (the mod's side: mods/workers/hooks/board.test.ts). The real case first: the Advisor compacted from 19:05:09 to 19:10:48 on
// 2026-11-30 and the board showed it as Free. Made-up names only.

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

import { noteReport } from '../src/bridge.mjs'
import { COMPACT_MOST_MS, hasCompactingMoved, laneFromReport, parseReport } from '../src/chatReport.mjs'
import { STATUSES, STATUS_FACTS, countsOf, isBusyStatus, statusOf, statusesOf, toneOf } from '../src/chatStatus.mjs'
import { parseConfig } from '../src/config.mjs'
import { reportsOfFile, savedEntry, textOfReports } from '../src/reportsKept.mjs'
import { buildState } from '../src/state.mjs'
import { storeFromText } from '../src/work/read.mjs'
import { pauseFacts } from '../src/work/pause.mjs'

const SEC = 1000
const MIN = 60 * SEC
const day = (h, m, s) => new Date(2026, 10, 30, h, m, s).getTime()
const BEGAN = day(19, 5, 9)
const ENDED = day(19, 10, 48)
const NAMES = ['Lead', 'Worker 1', 'Advisor']
const config = { ...parseConfig('{"advisor":"Advisor"}', {}), project: 'C:\\game' }
const app = (name, now) => JSON.stringify({
  title: `Studio · ${name}`, sessionId: `local_${name}`, cliSessionId: `cli-${name}`, cwd: 'C:\\game', isArchived: false, createdAt: name.length, lastActivityAt: now - 2 * MIN, lastAssistantUuid: 'u-1',
})

/** The state at `now` with the server's kept reports (`reports`, a Map as noteReport keeps it). */
function build(reports, now, { pause = null } = {}) {
  const work = storeFromText('## Work\n', { now: now - 60 * MIN })
  if (pause !== null) work.pause = pause
  const raw = { listText: '{"prefix":"Studio · ","main":"Lead"}', appChatTexts: NAMES.map(name => app(name, now)), tails: {}, planLineTexts: {}, work, adviceText: null, folders: null, askTexts: [], pictureLists: {}, appStartedAt: now - 5 * 60 * MIN }
  return buildState(raw, {
    lines: [], outbox: [], runs: [], now, config, seen: { shown: Object.fromEntries(NAMES.map(name => [name, now - 5 * SEC])), other: {} }, board: { startedAt: now - 60 * MIN, offSince: null },
    reports, mods: { Lead: '0.43.0', Advisor: '0.43.0' },
  })
}

/** The mod's report as it sends it (hooks/board.ts `reportBody`), through the board's own bridge into `reports`. */
function send(reports, name, now, report) {
  return noteReport(reports, { session: `cli-${name}`, mod: '0.43.0', report }, { ok: true, chat: name }, now)
}

test('the real case: the Advisor compacting from 19:05:09 to 19:10:48 reads Compacting since 19:05 for the whole 5 min 39 s, then Free', () => {
  const reports = new Map()
  const restSince = day(19, 4, 50)
  let seq = 0
  // Its turn ended at 19:04:50; it rests, then the mod's compaction runs; the mod's 5-second ping carries the field all along.
  send(reports, 'Advisor', day(19, 5, 0), { state: 'idle', since: restSince, background: false, run: 1, seq: (seq += 1) })
  assert.equal(build(reports, day(19, 5, 0)).advisor.status, STATUSES.FREE, 'before: Free')
  for (let now = BEGAN; now < ENDED; now += 5 * SEC) {
    send(reports, 'Advisor', now, { state: 'idle', since: restSince, background: false, run: 1, seq: (seq += 1), compacting: BEGAN })
    const advisor = build(reports, now).advisor
    assert.deepEqual([advisor.status, advisor.since, advisor.statusBeneath], [STATUSES.COMPACTING, BEGAN, STATUSES.FREE], `at +${(now - BEGAN) / SEC} s`)
    // Display only: the decisions read the same state as before.
    assert.deepEqual([advisor.state, advisor.isRunning], ['free', true])
  }
  send(reports, 'Advisor', ENDED, { state: 'idle', since: restSince, background: false, run: 1, seq: (seq += 1) })
  assert.equal(build(reports, ENDED).advisor.status, STATUSES.FREE, 'after: Free')
  assert.equal(Object.hasOwn(build(reports, ENDED).advisor, 'statusBeneath'), false, 'only a compacting lane carries it')
  // Its since and the rest's time did not move while only the field came and went.
  assert.deepEqual([reports.get('Advisor').since, reports.get('Advisor').restAt], [restSince, day(19, 5, 0)])
})

test('the page and the Workers pane get it: one of the statuses, quiet, never busy, counted under its own key', () => {
  const reports = new Map()
  send(reports, 'Advisor', BEGAN + 30 * SEC, { state: 'idle', since: BEGAN - MIN, background: false, run: 1, seq: 1, compacting: BEGAN })
  const state = build(reports, BEGAN + 30 * SEC)
  const entry = statusesOf(state, BEGAN + 30 * SEC).find(one => one.name === 'Advisor')
  assert.deepEqual([entry.status, entry.tone, entry.since], [STATUSES.COMPACTING, 'quiet', BEGAN])
  assert.equal(STATUS_FACTS[STATUSES.COMPACTING].key, 'compacting')
  assert.equal(toneOf(STATUSES.COMPACTING), 'quiet')
  assert.equal(isBusyStatus(STATUSES.COMPACTING), false)
  assert.equal(countsOf([{ status: STATUSES.COMPACTING }]).compacting, 1)
})

const NOW = day(19, 7, 0)
const report = (state, more = {}) => ({ state, since: NOW - 3 * MIN, at: NOW - 2 * SEC, background: false, mod: '0.43.0', compacting: BEGAN, ...more })
const lane = (state, more = {}) => ({ name: 'Worker', state, isRunning: true, asleep: false, report: report('idle'), suspended: null, ...more })
const status = (input, more = {}) => statusOf({ lane: input, now: NOW, ...more })
const handover = (state, why = null, step = null) => ({ state, why, step })

test('the one rule: an idle chat with the field is Compacting, before Paused, Restarting, Stopped and Free', () => {
  assert.deepEqual([status(lane('free')).status, status(lane('free')).since, status(lane('free')).why], [STATUSES.COMPACTING, BEGAN, null])
  // Paused: a limit's pause, a parked step, the hand-over's suspended (a full limit).
  assert.equal(status(lane('suspended', { suspended: { by: 'note', limit: 'fiveHour', since: NOW - MIN, until: null } })).status, STATUSES.COMPACTING)
  assert.equal(status(lane('free'), { handover: handover('suspended', 'the weekly limit is full') }).status, STATUSES.COMPACTING)
  // Restarting: a mod rollout asked of it, a new conversation.
  assert.equal(status(lane('free'), { modRun: { status: 'asked' } }).status, STATUSES.COMPACTING)
  // A new conversation (a clear a minute ago that has not reported since): Restarting without the field, Compacting with it.
  const cleared = { clearedAt: NOW - MIN, unknownAfterMs: 2 * MIN }
  assert.equal(status(lane('free', { report: report('idle', { at: NOW - 70 * SEC, compacting: undefined }) }), cleared).status, STATUSES.RESTARTING)
  assert.equal(status(lane('free', { report: report('idle', { at: NOW - 70 * SEC, compacting: NOW - 70 * SEC }) }), cleared).status, STATUSES.COMPACTING)
  // Stopped: idle while holding a step.
  assert.equal(status(lane('interrupted')).status, STATUSES.COMPACTING)
  // A worker on the hand-over that reads FREE.
  assert.equal(status(lane('free'), { handover: handover('free') }).status, STATUSES.COMPACTING)
})

test('chat 1\'s review c: the status beneath a compaction is the same rules without the Compacting one', () => {
  const beneath = (input, more = {}) => status(input, { isCompactingShown: false, ...more })
  assert.equal(beneath(lane('free')).status, STATUSES.FREE)
  assert.equal(beneath(lane('interrupted')).status, STATUSES.STOPPED)
  assert.equal(beneath(lane('interrupted', { heldAsk: 'Q7' })).status, STATUSES.PAUSED)
  assert.equal(beneath(lane('free'), { handover: handover('suspended', 'the weekly limit is full') }).status, STATUSES.PAUSED)
})

test('Waiting for you, Link gone and the hand-over\'s own statuses still come first', () => {
  assert.equal(status(lane('waiting', { report: report('asking') })).status, STATUSES.WAITING)
  assert.equal(status(lane('waiting')).status, STATUSES.WAITING, 'a blocking ask open')
  assert.equal(status(lane('free', { modGone: { at: NOW - MIN } })).status, STATUSES.LINK_GONE)
  for (const [state, expected] of [['checking', STATUSES.CHECKING], ['handing', STATUSES.HANDING], ['offered', STATUSES.OFFERED], ['held', STATUSES.HELD]]) {
    assert.equal(status(lane('free'), { handover: handover(state, 'x', 'B12') }).status, expected, state)
  }
})

test('a chat in a turn (the app\'s own compaction) stays Working, saying "compacting"; also beside its background work', () => {
  const busy = status(lane('working', { report: report('busy') }))
  assert.deepEqual([busy.status, busy.why], [STATUSES.WORKING, 'compacting'])
  const background = status(lane('working', { heldBy: 'background' }))
  assert.deepEqual([background.status, background.why], [STATUSES.WORKING, 'compacting'])
  // Without the field it is today's Working.
  assert.equal(status(lane('working', { report: report('busy', { compacting: undefined }) })).why, null)
})

test('in the person\'s pause an idle chat that compacts reads Paused, saying "compacting", since its start', () => {
  const paused = status(lane('free'), { isPersonPause: true, handover: handover('suspended', 'the person pauses the chats') })
  assert.deepEqual([paused.status, paused.why, paused.since], [STATUSES.PAUSED, 'compacting', BEGAN])
  assert.deepEqual([status(lane('free'), { isPersonPause: true }).status, status(lane('free'), { isPersonPause: true }).why], [STATUSES.PAUSED, 'compacting'])
})

test('the field is trusted only in a fresh report and for 10 minutes at most; an asleep chat ignores it', () => {
  assert.notEqual(status(lane('free', { report: report('idle', { at: NOW - 31 * SEC }) })).status, STATUSES.COMPACTING, 'an old report')
  assert.equal(status(lane('free', { report: report('idle', { compacting: NOW - COMPACT_MOST_MS - SEC }) })).status, STATUSES.FREE, 'past 10 min')
  assert.equal(status(lane('free', { report: report('idle', { compacting: NOW - COMPACT_MOST_MS }) })).status, STATUSES.COMPACTING, 'at 10 min')
  assert.equal(status(lane('free', { asleep: true, isRunning: false, asleepSince: NOW - MIN })).status, STATUSES.ASLEEP)
})

test('the report keeps the field only as a time not after now; an older mod\'s report has none and reads as today', () => {
  assert.equal(parseReport({ state: 'idle', since: 1, compacting: BEGAN }, NOW).compacting, BEGAN)
  assert.equal(Object.hasOwn(parseReport({ state: 'idle', since: 1 }, NOW), 'compacting'), false)
  for (const wrong of [NOW + SEC, 'soon', null, Number.NaN]) assert.equal(Object.hasOwn(parseReport({ state: 'idle', since: 1, compacting: wrong }, NOW), 'compacting'), false, String(wrong))
  // The lane's state is the same with and without it: nothing decides on it.
  const decide = entry => laneFromReport(entry, { now: NOW, unknownAfterMs: 30 * SEC, holdsTask: false, hasBlockingAsk: false, appRuns: true })
  assert.deepEqual(decide({ ...report('idle') }), decide({ ...report('idle', { compacting: undefined }) }))
})

test('after the board\'s own restart the field is trusted only from the chat\'s next report: it is never saved', () => {
  const reports = new Map()
  send(reports, 'Advisor', BEGAN + 10 * SEC, { state: 'idle', since: BEGAN - MIN, background: false, run: 1, seq: 1, compacting: BEGAN })
  assert.equal(reports.get('Advisor').compacting, BEGAN)
  const again = reportsOfFile(JSON.parse(textOfReports(reports)), BEGAN + 20 * SEC)
  assert.equal(Object.hasOwn(again.get('Advisor'), 'compacting'), false)
  assert.equal(Object.hasOwn(savedEntry({ ...reports.get('Advisor') }, BEGAN + 20 * SEC), 'compacting'), false)
})

test('a change of the field alone is a move the page is built anew for; a ping that repeats it is none', () => {
  assert.equal(hasCompactingMoved({ state: 'idle' }, { state: 'idle', compacting: BEGAN }), true, 'came')
  assert.equal(hasCompactingMoved({ state: 'idle', compacting: BEGAN }, { state: 'idle' }), true, 'went')
  assert.equal(hasCompactingMoved({ state: 'idle', compacting: BEGAN }, { state: 'idle', compacting: BEGAN }), false, 'the ping')
  assert.equal(hasCompactingMoved(undefined, { state: 'idle' }), false)
})

test('in a turn the board\'s receipt of the turn start and the work spell do not move when only the field changes', () => {
  const reports = new Map()
  send(reports, 'Advisor', BEGAN - 20 * SEC, { state: 'busy', since: BEGAN - 20 * SEC, background: false, run: 1, seq: 1 })
  const before = reports.get('Advisor')
  send(reports, 'Advisor', BEGAN + 5 * SEC, { state: 'busy', since: BEGAN - 20 * SEC, background: false, run: 1, seq: 2, compacting: BEGAN })
  const during = reports.get('Advisor')
  assert.deepEqual([during.since, during.busyAt, during.workFrom], [before.since, before.busyAt, before.workFrom])
})

test('chat 1\'s review, 3: Pause all counts a chat that compacts as in flight (no Safe) until its compaction ends or its cap; then still', () => {
  const pause = { state: 'pausing', since: NOW - MIN }
  const facts = lanes => pauseFacts({ pause, items: new Map(), lanes, now: NOW, unknownAfterMs: 30 * SEC })
  const idle = (more = {}) => ({ name: 'Advisor', state: 'free', isRunning: true, report: report('idle', more) })
  const compacting = facts([idle()])
  assert.equal(compacting.isSafe, false)
  assert.deepEqual(compacting.chats, [{ name: 'Advisor', state: 'background', background: 'compacting' }])
  assert.equal(facts([idle({ compacting: undefined })]).isSafe, true, 'none runs')
  assert.equal(facts([idle({ compacting: NOW - COMPACT_MOST_MS - SEC })]).isSafe, true, 'past its cap')
  assert.equal(facts([idle({ at: NOW - 31 * SEC })]).isSafe, true, 'an old report')
})

// The page's own functions, cut out of public/board.js by its marks and by name (as test/removePage.test.mjs does).
const pageScript = await readFile(new URL('../public/board.js', import.meta.url), 'utf8')
const cutPart = name => pageScript.slice(pageScript.indexOf(`// ${name}:start`), pageScript.indexOf(`// ${name}:end`))
const cutFunction = name => {
  const from = pageScript.indexOf(`\nfunction ${name}(`)
  return from < 0 ? '' : pageScript.slice(from, pageScript.indexOf('\n}\n', from) + 3)
}
const pageFns = {}
const pageParts = ['times', 'chatstatus', 'remove', 'lanetime'].map(cutPart).join('\n')
const pageExtra = ['laneWindowChip', 'isHeldRow', 'asleepWords'].filter(name => !pageParts.includes(`function ${name}(`)).map(cutFunction).join('\n')
vm.runInNewContext(`const MIN = 60000\nconst HOUR = 60 * MIN\n${pageParts}\n${pageExtra}\nObject.assign(this, { removalView, laneWindowChip, timeOf })`, pageFns)

test('chat 1\'s review, 4: a compacting worker that holds a step keeps its remove warning, its lane window and its "Goes on" time', () => {
  const { removalView, laneWindowChip, timeOf } = pageFns
  const base = { name: 'Worker 2', isRunning: true, status: STATUSES.COMPACTING, why: null, since: BEGAN, reportAt: NOW - 2 * SEC, age: 2 * SEC, task: { text: 'Fix the bridge', step: 2, steps: 4 }, queue: [], held: null }
  const stopped = { ...base, state: 'interrupted', suspended: null, statusBeneath: STATUSES.STOPPED }
  assert.match(removalView(stopped, 'Lead', NOW).reasons.join(' '), /stopped in the middle of "Fix the bridge"/)
  assert.equal(laneWindowChip(stopped), 'Stopped')
  const limited = { ...base, state: 'suspended', suspended: { by: 'note', limit: 'fiveHour', since: NOW - MIN, until: NOW + 30 * MIN, isBack: false }, statusBeneath: STATUSES.PAUSED }
  assert.match(removalView(limited, 'Lead', NOW).reasons.join(' '), /paused for the limit until/)
  assert.equal(laneWindowChip(limited), 'Paused')
  assert.equal(timeOf(limited, NOW).label, 'Goes on')
  // Chat 1's review c: one idle with its step open whose own ask waits for its re-check is Paused beneath, never Stopped (the server's word).
  const reCheck = { ...base, state: 'interrupted', suspended: null, heldAsk: 'Q7', statusBeneath: STATUSES.PAUSED }
  assert.match(removalView(reCheck, 'Lead', NOW).reasons.join(' '), /re-check of Q7/)
  assert.doesNotMatch(removalView(reCheck, 'Lead', NOW).reasons.join(' '), /stopped in the middle/)
  // A free one that compacts holds nothing: no warning, no window.
  const free = { ...base, state: 'free', suspended: null, task: null }
  assert.equal(removalView(free, 'Lead', NOW).reasons.length, 0)
  assert.equal(laneWindowChip(free), undefined)
})

test('chat 1\'s review, 6: the server builds the page anew when only the field changes, and a held take hands nothing out', async () => {
  const server = await readFile(new URL('../server.mjs', import.meta.url), 'utf8')
  const route = server.slice(server.indexOf('const keepReport = '), server.indexOf('// The supervisor\'s Part 2: the version of each chat\'s Workers mod'))
  assert.match(route, /\} else if \(checked\?\.ok === true && hasCompactingMoved\(entryBefore, entryAfter\)\) \{\s+(\/\/[^\n]*\n\s+)*readState\.reset\(\)\s+\}/)
  const take = server.slice(server.indexOf('    take: counted(async body => {'), server.indexOf('    hands: counted(async body => {'))
  // B1643: with the caller's mod version (`mod`), so a held take's pane gets the test statuses only on a mod that knows them.
  assert.match(take, /if \(body\?\.hold === true\) \{\s+const \{ statuses \} = await handedWithStatuses\(\{ hand: async \(\) => null, readState, now: clock\(\), mod: body\?\.mod \?\? null \}\)\s+return \{ ok: true, result: \{ messages: \[\], startedAt, /)
  // The held answer comes before anything is taken from the outbox or handed out.
  assert.ok(take.indexOf('body?.hold === true') < take.indexOf('takeFor('))
  // Chat 1's review b: the held take's report is kept first (keepReport before the held answer), so its `compacting` reaches the state.
  assert.ok(take.indexOf('keepReport(body, checked') >= 0 && take.indexOf('keepReport(body, checked') < take.indexOf('body?.hold === true'))
})
