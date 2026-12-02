// Pause and resume from the store (spec 2026-10-18-pause-resume-design.md, part 1): the banner says from facts alone
// who still works, who holds a step with no checkpoint since the pause, then "Safe to restart"; after "Resume all" it
// names who has not started a turn yet, and opens the main chat when it does not run. Made-up samples only.

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

import { answer, line, step, typed } from '../fixtures/lines.mjs'
import { BODIES } from '../mods/workers/hooks/bodies.ts'
import { noteReport } from '../src/bridge.mjs'
import { parseConfig } from '../src/config.mjs'
import { savedEntry } from '../src/reportsKept.mjs'
import { rawOf } from '../src/stateBuild.mjs'
import { parseItem } from '../src/work/item.mjs'
import { storeFromText } from '../src/work/read.mjs'
import { memoryStore } from '../src/store.mjs'
import { isShutdownDue } from '../src/shutdown.mjs'
import { isHolding } from '../src/work/pause.mjs'
import { buildState } from './withStore.mjs'

const MIN = 60_000
const NOW = new Date(2026, 9, 18, 21, 10).getTime()
const PAUSED = NOW - 9 * MIN
const PROJECT = 'C:\\game'
const config = { ...parseConfig('{}', {}), project: PROJECT }
const two = n => String(n).padStart(2, '0')
const stampOf = (at, seconds = false) => {
  const date = new Date(at)
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}${seconds ? `:${two(date.getSeconds())}` : ''}`
}
const held = (id, owner, checkpointAt = null) => parseItem(`Id: ${id}\nKind: step\nTitle: Step ${id}\nState: in progress\nOwner: ${owner}\nSince: ${stampOf(NOW - 90 * MIN)}\n${checkpointAt === null ? '' : `Checkpoint: a1b2c3d · go on with the strip · ${stampOf(checkpointAt, true)}\n`}`)
const app = name => JSON.stringify({
  title: `Game - ${name}`, sessionId: `local_${name}`, cliSessionId: `cli-${name}`, cwd: PROJECT, isArchived: false,
  createdAt: name.length, lastActivityAt: NOW - 40 * MIN, lastAssistantUuid: 'u-1',
})
/** A turn that ended `ago` minutes before now. */
const ended = ago => ({ lines: [typed(NOW - (ago + 10) * MIN, 'Go on.'), step(NOW - (ago + 5) * MIN, 'Build'), answer(NOW - ago * MIN, 'Done for now.')], at: NOW - ago * MIN })
/** A turn that runs: started `ago` minutes before now, a tool call a moment ago. */
const running = ago => ({ lines: [typed(NOW - ago * MIN, 'Go on with your step.'), step(NOW - 10_000, 'Build')], at: NOW - 10_000 })

/** A background task started in a turn and not finished: a Bash call run in the background, with its id. */
const assistantRun = at => [
  line({ type: 'assistant', timestamp: new Date(at).toISOString(), message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'bg-1', name: 'Bash', input: { command: 'npm run dev', run_in_background: true } }] } }),
  line({ type: 'user', timestamp: new Date(at + 1_000).toISOString(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'bg-1', content: 'Command running in background with ID: b1abc. Output is being written to: x' }] } }),
].join('\n')

const NAMES = ['Main', 'Board', 'Support']
/** Every chat's mod asked the board a moment ago: they run. */
const ALL_RUN = { shown: { Main: NOW - 5_000, Board: NOW - 5_000, Support: NOW - 5_000 }, other: {} }
const BOARD = { startedAt: NOW - 60 * MIN, offSince: null }

/** B1639: `supervisor` names a Supervisor's chat in the list (its mod asked a moment ago, its turn ended 20 minutes ago). */
function build({ pause = null, steps = [held('B269', 'Board'), held('B280', 'Support')], tails = {}, outbox = [], seen = ALL_RUN, board = BOARD, restartNote = null, reports = null, goLive = null, hearing = null, mods = {}, supervisor = null } = {}) {
  const work = storeFromText('## Board\n', { now: NOW - 120 * MIN })
  for (const item of steps) work.items.set(item.head.get('Id'), item)
  work.pause = pause
  const names = supervisor === null ? NAMES : [...NAMES, supervisor]
  const turns = { Main: ended(30), Board: ended(20), Support: ended(20), ...(supervisor === null ? {} : { [supervisor]: ended(20) }), ...tails }
  const heard = supervisor === null || seen !== ALL_RUN ? seen : { ...ALL_RUN, shown: { ...ALL_RUN.shown, [supervisor]: NOW - 5_000 } }
  const raw = {
    listText: supervisor === null ? '{"prefix":"Game - ","main":"Main"}' : `{"prefix":"Game - ","main":"Main","supervisor":"${supervisor}"}`,
    appChatTexts: names.map(app),
    tails: Object.fromEntries(names.map(name => [`cli-${name}`, { text: turns[name].lines.join('\n'), isCut: false, modifiedAt: turns[name].at, ...(mods[name] === undefined ? {} : { mods: mods[name] }) }])),
    planLineTexts: {},
    work, adviceText: null, folders: null, askTexts: [], pictureLists: {},
    appStartedAt: NOW - 3 * 60 * MIN, restartNote, goLive,
  }
  return buildState(raw, { lines: [], outbox, runs: [], now: NOW, config, seen: heard, board, reports, hearing })
}
const MAIN = { name: 'Main', title: 'Game - Main', session: 'local_Main', isRunning: true, hasActed: false }

test('pausing: the banner names who still runs a turn and who holds a step with no checkpoint since the pause', () => {
  const state = build({ pause: { state: 'pausing', since: PAUSED, by: 'person' }, tails: { Board: running(15) }, steps: [held('B269', 'Board'), held('B280', 'Support', PAUSED + 2 * MIN)] })
  assert.deepEqual(state.pause, { state: 'pausing', since: PAUSED, working: ['Board'], asking: [], typing: [], unsaved: [{ chat: 'Board', id: 'B269' }], offBoard: [], isSafe: false, chats: [{ name: 'Main', state: 'still' }, { name: 'Board', state: 'working' }, { name: 'Support', state: 'still' }], main: MAIN, typedAt: null })
})

test('pausing: safe to restart once no chat runs a turn; a step held with no checkpoint since the pause is named, and blocks nothing (the review of Pause 2)', () => {
  const state = build({ pause: { state: 'pausing', since: PAUSED, by: 'person' }, steps: [held('B269', 'Board', PAUSED + MIN), held('B280', 'Support', PAUSED + 2 * MIN)] })
  assert.equal(state.pause.isSafe, true)
  assert.deepEqual([state.pause.working, state.pause.unsaved], [[], []])
  // One written before the pause is no checkpoint for it: named, and safe all the same.
  const old = build({ pause: { state: 'pausing', since: PAUSED, by: 'person' }, steps: [held('B269', 'Board', PAUSED - MIN)] }).pause
  assert.deepEqual([old.unsaved, old.isSafe], [[{ chat: 'Board', id: 'B269' }], true])
})

test('Pause 2: the old reading of a restart is gone: an old "prepare restart" word and restart.md show nothing, with pause.json or without', () => {
  const outbox = [{ id: 'p1', at: PAUSED - MIN, to: 'Main', ask: null, command: 'prepare restart', text: 'prepare restart', state: 'delivered' }]
  const old = build({ outbox, restartNote: { at: PAUSED - 30_000 } })
  for (const key of ['preparing', 'prepared', 'resuming']) assert.equal(key in old.restart, false, key)
  assert.equal(old.pause, null)
  const now = build({ outbox, restartNote: { at: PAUSED - 30_000 }, pause: { state: 'pausing', since: PAUSED, by: 'person' } })
  assert.equal(now.pause.state, 'pausing')
  // Running again: nothing of the pause shows.
  const done = build({ outbox, restartNote: { at: PAUSED - 30_000 }, pause: { state: 'running', since: NOW - MIN, by: 'server' } })
  assert.deepEqual(done.pause, { state: 'running', since: NOW - MIN, main: MAIN, typedAt: null })
})

test('resuming with the main chat not running: who has not started a turn yet, and the main chat\'s title and session for the open link', () => {
  const nobody = { shown: {}, other: {} }
  const state = build({ pause: { state: 'resuming', since: NOW - 2 * MIN, by: 'person' }, seen: nobody, board: { startedAt: NOW - 5 * MIN, offSince: NOW - 20 * MIN } })
  assert.deepEqual(state.pause, {
    state: 'resuming', since: NOW - 2 * MIN, waiting: [{ chat: 'Board', ids: ['B269'] }, { chat: 'Support', ids: ['B280'] }], isResumed: false, until: NOW + 18 * MIN,
    main: { ...MAIN, isRunning: null }, typedAt: null,
  })
})

test('resuming: done once every holder has started a turn since the resume; the board typed "resume" to a main chat that runs', () => {
  const since = NOW - 4 * MIN
  const outbox = [{ id: 'r1', at: since + 1_000, to: 'Main', ask: null, command: 'resume', text: 'resume', state: 'delivered' }]
  const half = build({ pause: { state: 'resuming', since, by: 'person' }, outbox, tails: { Board: running(2) } })
  assert.deepEqual([half.pause.waiting, half.pause.isResumed, half.pause.typedAt], [[{ chat: 'Support', ids: ['B280'] }], false, since + 1_000])
  const back = build({ pause: { state: 'resuming', since, by: 'person' }, outbox, tails: { Board: running(2), Support: { lines: [typed(NOW - 3 * MIN, 'resume your step B280 from your checkpoint'), answer(NOW - MIN, 'Back on it.')], at: NOW - MIN } } })
  assert.deepEqual([back.pause.waiting, back.pause.isResumed], [[], true])
})

const script = await readFile(join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'board.js'), 'utf8')
const html = await readFile(join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'index.html'), 'utf8')
const page = { clock: ms => { const at = new Date(ms); return `${two(at.getHours())}:${two(at.getMinutes())}` } }
// F9: the link into the main chat is built by the waitline region's `openChatHref` (every link into a chat is built there).
const chatLink = `${script.match(/^const APP_SESSION_PATTERN = .*$/m)[0]}\n${script.match(/^function openChatHref\([\s\S]*?^}$/m)[0]}`
vm.runInNewContext(`${chatLink}\n${script.slice(script.indexOf('// pause:start'), script.indexOf('// pause:end'))}\nObject.assign(this, { pauseLines, pauseRing })`, page)
/** The page's lines, as plain objects of this realm. */
const pauseLinesOf = pause => JSON.parse(JSON.stringify(page.pauseLines(pause)))

/** The page's ring of a pause, as a plain object of this realm. */
const pauseRingOf = pause => JSON.parse(JSON.stringify(page.pauseRing(pause)))

test('B364, the user\'s pick B: while pausing the panel is one ring, a slice per chat, the count of still chats in its middle, the names beside by state', () => {
  const since = new Date(2026, 9, 18, 21, 1).getTime()
  const chats = [
    { name: 'Main', state: 'still' }, { name: 'Worker 1', state: 'working' }, { name: 'Worker 2', state: 'still' },
    { name: 'Worker 3', state: 'still' }, { name: 'Worker 5', state: 'off' }, { name: 'Advisor', state: 'typing' },
  ]
  const pausing = { state: 'pausing', since, working: ['Worker 1'], asking: [], typing: ['Advisor'], unsaved: [{ chat: 'Worker 1', id: 'B09' }], offBoard: [], isSafe: false, chats, main: MAIN, typedAt: null }
  const ring = pauseRingOf(pausing)
  assert.deepEqual([ring.head, ring.tone, ring.still, ring.of], ['Pausing…', '', 3, 5])
  assert.deepEqual(ring.slices, ['still', 'working', 'still', 'still', 'off', 'typing'])
  assert.deepEqual(ring.groups, [
    { state: 'working', text: 'Worker 1' }, { state: 'typing', text: 'Advisor' },
    { state: 'still', text: 'Main, Worker 2, Worker 3' }, { state: 'off', text: 'Worker 5 (not running)' },
  ])
  // The details, one click away: since when, and each step with no checkpoint.
  assert.deepEqual(ring.notes, ['Paused since 21:01.', 'A line is being typed into Advisor.', 'B09 (Worker 1) has no checkpoint; it resumes from its branch and History.'])
  // Nobody works any more: all still, safe to restart.
  const still = chats.map(chat => ({ ...chat, state: chat.state === 'off' ? 'off' : 'still' }))
  const safe = pauseRingOf({ ...pausing, working: [], typing: [], unsaved: [], isSafe: true, chats: still })
  assert.deepEqual([safe.head, safe.tone, safe.still, safe.of, safe.isDone], ['All still: safe to restart', 'ready', 5, 5, true])
  assert.deepEqual(safe.groups, [{ state: 'still', text: 'Main, Worker 1, Worker 2, Worker 3, Advisor' }, { state: 'off', text: 'Worker 5 (not running)' }])
  assert.deepEqual(safe.notes, ['Paused since 21:01.'])
  // B442: lines the pause holds back are named beside Safe and keep nothing from it.
  const waits = pauseRingOf({ ...pausing, working: [], typing: [], unsaved: [], isSafe: true, chats: still, held: [{ chat: 'Advisor', step: 'B441' }, { chat: 'Worker 2', step: null }] })
  assert.deepEqual([waits.head, waits.notes.at(-1)], ['All still: safe to restart', '2 lines wait for the resume (Advisor: B441, Worker 2).'])
  // A chat in the app's question form waits for the person.
  assert.deepEqual(pauseRingOf({ ...pausing, chats: [{ name: 'Advisor', state: 'asking' }] }).groups, [{ state: 'asking', text: 'Advisor (waiting for you)' }])
  // The review: a server from before B364 names no chats; the ring is drawn from who still works, asks or is typed into.
  const { chats: _none, ...older } = pausing
  const old = pauseRingOf(older)
  assert.deepEqual([old.still, old.of, old.slices], [0, 2, ['working', 'typing']])
  // No ring outside a pause; the pause's lines are only those of a resume now.
  assert.equal(page.pauseRing({ state: 'resuming', since, waiting: [] }), null)
  assert.equal(page.pauseRing(null), null)
  assert.deepEqual(pauseLinesOf(pausing), [])
  assert.deepEqual(pauseLinesOf({ state: 'running', since }), [])
  assert.deepEqual(pauseLinesOf(null), [])
})

const SESSION = 'local_84e3310d-5c34-43b7-a5f4-d59006c1d556'

test('the page after Resume all: who has not started yet; "Open <main>" by its session when the main chat does not run', () => {
  const since = new Date(2026, 9, 18, 21, 30).getTime()
  const resuming = { state: 'resuming', since, waiting: [{ chat: 'Board', ids: ['B269'] }], isResumed: false, main: { ...MAIN, session: SESSION, isRunning: false }, typedAt: null }
  assert.deepEqual(pauseLinesOf(resuming), [
    { tone: '', text: 'Resuming since 21:30: not started yet: Board (B269).' },
    { tone: 'alert', text: 'Game - Main is not running: open it; its Workers mod tells it whom to wake.', link: { label: 'Open Game - Main', href: `claude://claude.ai/epitaxy/${SESSION}` } },
  ])
  // Review 5: whether it runs is not known yet (no mod has asked the board since it started): said so, with the link.
  assert.deepEqual(pauseLinesOf({ ...resuming, main: { ...resuming.main, isRunning: null } })[1].text, 'Whether Game - Main runs is not known yet: open it; its Workers mod tells it whom to wake.')
  // Review 5: a session id that is no app id (local_ and a uuid) builds no link.
  assert.equal(pauseLinesOf({ ...resuming, main: { ...resuming.main, session: 'local_Main' } })[1].link, undefined)
  assert.equal(pauseLinesOf({ ...resuming, main: { ...resuming.main, session: 'local_84e3310d"><script>' } })[1].link, undefined)
  // The main chat runs: the board typed "resume" into it, as before.
  assert.deepEqual(pauseLinesOf({ ...resuming, main: MAIN, typedAt: since + 1_000 }), [
    { tone: '', text: 'Resuming since 21:30: not started yet: Board (B269).' },
    { tone: 'muted', text: 'Typed "resume" into Main at 21:30: it wakes each chat that holds a step.' },
  ])
  // No session known for the main chat: no link, only the words.
  assert.deepEqual(pauseLinesOf({ ...resuming, main: { ...MAIN, isRunning: false, session: null } })[1], { tone: 'alert', text: 'Game - Main is not running: open it; its Workers mod tells it whom to wake.' })
})

test('review 2: the page names a held step whose chat is not on the board, by its title (beside Safe, the review of Pause 2)', () => {
  const since = new Date(2026, 9, 18, 21, 1).getTime()
  const pausing = { state: 'pausing', since, working: [], asking: [], typing: [], unsaved: [], offBoard: [{ chat: 'Ghost', id: 'B2', title: 'Game - Ghost' }], isSafe: true, chats: [], main: MAIN, typedAt: null }
  const ring = pauseRingOf(pausing)
  assert.equal(ring.head, 'All still: safe to restart')
  assert.deepEqual(ring.notes, ['Paused since 21:01.', 'B2 (Game - Ghost, not on the board) has no checkpoint; it resumes from its branch and History.'])
})

test('review 2 and 3: the state names an off-board holder, and background work the board cannot tell apart (B1612: never as working)', () => {
  const ghost = build({ pause: { state: 'pausing', since: PAUSED, by: 'person' }, steps: [held('B9', 'Ghost')] })
  assert.deepEqual([ghost.pause.offBoard, ghost.pause.isSafe], [[{ chat: 'Ghost', id: 'B9', title: 'Game - Ghost' }], true])
  const background = { lines: [typed(NOW - 30 * MIN, 'Go on.'), assistantRun(NOW - 25 * MIN), answer(NOW - 20 * MIN, 'Started the server.')], at: NOW - 20 * MIN }
  const state = build({ pause: { state: 'pausing', since: PAUSED, by: 'person' }, steps: [], tails: { Board: background } })
  assert.equal(state.chats.find(chat => chat.name === 'Board').heldBy, 'background')
  assert.deepEqual([state.pause.working, state.pause.isSafe], [[], false])
  assert.deepEqual(state.pause.chats.find(chat => chat.name === 'Board'), { name: 'Board', state: 'background', background: 'unknown' })
})

// B1612: the whole way, from the Workers mod's report through the board's kept report and its lanes to the card's words.
test('B1612: the card, from the reports: a command alone leaves its chat still and is said; a helper holds Safe and is named', () => {
  const pause = { state: 'pausing', since: PAUSED, by: 'person' }
  const ringWith = agents => {
    const reports = new Map()
    const said = { state: 'idle', since: PAUSED - 60 * MIN, background: true, run: 1, seq: 1, ...(agents === undefined ? {} : { agents }) }
    assert.equal(noteReport(reports, { report: said, session: 'cli-Board', mod: '0.39.0' }, { ok: true, chat: 'Board' }, NOW - 5_000), true)
    // Over a restart of the board (data/reports.json) it is the same.
    const kept = savedEntry(JSON.parse(JSON.stringify(reports.get('Board'))), NOW)
    assert.equal(kept.agents, agents)
    return pauseRingOf(build({ pause, reports: new Map([['Board', kept]]) }).pause)
  }
  const command = ringWith(false)
  assert.deepEqual([command.head, command.isDone, command.still, command.of], ['All still: safe to restart', true, 3, 3])
  assert.deepEqual(command.groups, [{ state: 'still', text: 'Main, Support' }, { state: 'still', text: 'Board (background command runs)' }])
  assert.ok(command.notes.includes('A background command still runs (Board): its end starts a turn; an app restart ends it.'))
  const helper = ringWith(true)
  assert.deepEqual([helper.head, helper.isDone, helper.still, helper.of], ['Pausing…', false, 2, 3])
  assert.deepEqual(helper.groups, [{ state: 'background', text: 'Board (background helper runs)' }, { state: 'still', text: 'Main, Support' }])
  assert.deepEqual(helper.slices, ['still', 'background', 'still'])
  assert.deepEqual(ringWith(undefined).groups[0], { state: 'background', text: 'Board (background work)' })
})

// B1648: the same with the very bodies the Workers mod sends (bodies.ts, one copy: the mod's own tests check that it sends exactly
// these), one after the other as a chat tells them.
test('B1648: the card, from the bodies the mod sends: a command alone is safe, a helper and what may be one hold Safe, a helper that ends frees it', () => {
  const reports = new Map()
  const since = PAUSED - 60 * MIN
  let seq = 0
  const say = body => {
    seq += 1
    assert.equal(noteReport(reports, { report: { ...body, since, run: since, seq, word: null, turn: since }, session: 'cli-Board', mod: '0.41.0' }, { ok: true, chat: 'Board' }, NOW - 5_000), true)
    const kept = savedEntry(JSON.parse(JSON.stringify(reports.get('Board'))), NOW)
    assert.deepEqual([kept.since, 'agents' in kept, kept.agents], [since, 'agents' in body, body.agents])
    const state = build({ pause: { state: 'pausing', since: PAUSED, by: 'person' }, reports: new Map([['Board', kept]]) })
    return [state.pause.isSafe, pauseRingOf(state.pause).groups.find(group => group.text.includes('Board')).text]
  }
  assert.deepEqual(say(BODIES.busy), [false, 'Board'])
  assert.deepEqual(say(BODIES.helper), [false, 'Board (background helper runs)'])
  assert.deepEqual(say(BODIES.command), [true, 'Board (background command runs)'])
  assert.deepEqual(say(BODIES.notKnown), [false, 'Board (background work)'])
  assert.deepEqual(say(BODIES.command), [true, 'Board (background command runs)'])
  assert.deepEqual(say(BODIES.nothing), [true, 'Main, Board, Support'])
  assert.equal(say(BODIES.asking)[0], false)
})

// B1612, chat 1's review: the row of the same chat, from the same reading as the card; the review's old reports through the whole state.
test('B1612: under the pause the row of a chat with only a command reads Paused as the card counts it; a helper, an unknown and no pause read as before', () => {
  const pause = { state: 'pausing', since: PAUSED, by: 'person' }
  const rowOf = (report, options = { pause }) => {
    const board = build({ ...options, reports: new Map([['Board', { state: 'idle', since: PAUSED - 60 * MIN, background: true, at: NOW - 5_000, session: 'cli-Board', mod: '0.40.0', ...report }]]) }).chats.find(chat => chat.name === 'Board')
    return [board.status, board.why]
  }
  assert.deepEqual(rowOf({ agents: false }), ['Paused', 'background command runs'])
  assert.deepEqual(rowOf({ agents: true }), ['Working', 'background'])
  assert.deepEqual(rowOf({}), ['Working', 'background'])
  assert.deepEqual(rowOf({ agents: false }, {}), ['Working', 'background'])
})

// B1639 (chat 1's review of B1612, built on 0f5c425a and fcfda01d): the Supervisor's chat was not among the chats a pause reads, so a
// Supervisor with a busy report 4 s old and an open turn gave working [] and Safe, and Shut down could stop the board in its turn.
const PAUSING = { state: 'pausing', since: PAUSED, by: 'person' }
const watchSays = (state, more = {}) => new Map([['Watch', { state, since: NOW - 2 * MIN, background: false, at: NOW - 4_000, session: 'cli-Watch', mod: '0.40.0', ...more }]])
const watchOf = state => state.pause.chats.filter(chat => chat.name === 'Watch')

test('B1639, the real case: a Supervisor in a turn holds Safe, is named working and counted once; Shut down waits for it', () => {
  const state = build({ pause: PAUSING, supervisor: 'Watch', tails: { Watch: running(2) }, reports: watchSays('busy'), steps: [] })
  assert.deepEqual([state.pause.working, state.pause.isSafe], [['Watch'], false])
  assert.deepEqual(watchOf(state), [{ name: 'Watch', state: 'working' }])
  assert.equal(isShutdownDue({ shutdown: { at: NOW - MIN }, pause: state.pause, now: NOW }), false, 'Shut down goes by isSafe')
  // A line handed to it and not typed yet: typing, still once in the chats.
  const typed = build({ pause: PAUSING, supervisor: 'Watch', reports: watchSays('idle'), steps: [], outbox: [{ id: 'w9', to: 'Watch', state: 'taken', at: NOW - 3_000, takenAt: NOW - 3_000, command: 'work', text: 'work: B300 is yours' }] })
  assert.deepEqual([typed.pause.typing, watchOf(typed), typed.pause.isSafe], [['Watch'], [{ name: 'Watch', state: 'typing' }], false])
})

test('B1639: the Supervisor in its question form is asking; a helper holds Safe and is named; a command alone, idle, asleep and off are safe', () => {
  const of = (reports, more = {}) => build({ pause: PAUSING, supervisor: 'Watch', reports, steps: [], ...more })
  const asking = of(watchSays('asking'))
  assert.deepEqual([asking.pause.asking, asking.pause.isSafe], [['Watch'], false])
  const helper = of(watchSays('idle', { background: true, agents: true }))
  assert.deepEqual([watchOf(helper), helper.pause.isSafe], [[{ name: 'Watch', state: 'background', background: 'agent' }], false])
  const command = of(watchSays('idle', { background: true, agents: false }))
  assert.deepEqual([watchOf(command), command.pause.isSafe], [[{ name: 'Watch', state: 'still', background: 'command' }], true])
  const idle = of(watchSays('idle'))
  assert.deepEqual([watchOf(idle), idle.pause.isSafe], [[{ name: 'Watch', state: 'still' }], true])
  // Asleep: its busy report is from before the app's start, so its process (and its turn) ended with the app.
  const asleep = build({ pause: PAUSING, supervisor: 'Watch', reports: watchSays('busy', { at: NOW - 4 * 60 * MIN }), steps: [] })
  assert.deepEqual([watchOf(asleep), asleep.supervisorChat.asleep, asleep.pause.isSafe], [[{ name: 'Watch', state: 'still' }], true, true])
  // Off: a turn left open by a quit app (its last line hours ago), the app does not run it and nothing heard it.
  const off = of(null, { seen: { shown: { Main: NOW - 5_000, Board: NOW - 5_000, Support: NOW - 5_000 }, other: {} }, tails: { Watch: { lines: [typed(NOW - 240 * MIN, 'Go on.'), step(NOW - 230 * MIN, 'Build')], at: NOW - 230 * MIN } } })
  assert.deepEqual([watchOf(off), off.pause.isSafe], [[{ name: 'Watch', state: 'off' }], true])
})

test('B1639: the Supervisor is read only while pausing: resuming and running give the same facts as without it, also when it owns a step', () => {
  const steps = [held('B269', 'Board'), held('B300', 'Watch')]
  const busy = { tails: { Watch: running(2) }, reports: watchSays('busy') }
  for (const pause of [{ state: 'resuming', since: PAUSED, by: 'person' }, { state: 'running', since: PAUSED, by: 'server', pausedSince: PAUSED - 30 * MIN, resumedSince: PAUSED - 10 * MIN, notStarted: [{ chat: 'Watch', ids: ['B300'] }] }]) {
    const facts = state => (({ main, typedAt, ...rest }) => rest)(state.pause)
    assert.deepEqual(facts(build({ pause, steps, supervisor: 'Watch', ...busy })), facts(build({ pause, steps })), pause.state)
  }
  // No Supervisor in the list: pausing reads as before.
  assert.deepEqual(build({ pause: PAUSING }).pause.chats.map(chat => chat.name), ['Main', 'Board', 'Support'])
})

test('B1612: with a turn the board does not hear, an old report of a command is not believed: link gone, silent, kept over a start, no chat heard', () => {
  const pause = { state: 'pausing', since: PAUSED, by: 'person' }
  const stood = (at, { report = {}, ...options } = {}) => {
    const entry = { state: 'idle', since: NOW - 60 * MIN, background: true, agents: false, at, session: 'cli-Board', mod: '0.40.0', ...report }
    const state = build({ pause, tails: { Board: running(1) }, reports: new Map([['Board', entry]]), ...options })
    return [state.chats.find(chat => chat.name === 'Board').state, state.pause.chats.find(chat => chat.name === 'Board').background, state.pause.isSafe, isShutdownDue({ shutdown: { at: NOW - 1_000 }, pause: state.pause, now: NOW })]
  }
  const HELD = ['unknown', false, false]
  const lost = new Date(NOW - 25 * MIN).toISOString()
  const unloaded = [
    JSON.stringify({ type: 'attachment', timestamp: lost, attachment: { type: 'deferred_tools_delta', retractedTools: [{ name: 'mcp__workers__work', cause: 'not_configured' }] } }),
    JSON.stringify({ type: 'attachment', timestamp: lost, attachment: { type: 'mcp_instructions_delta', removedNames: ['workers'] } }),
  ].join('\n')
  const gone = stood(NOW - 26 * MIN, { mods: { Board: unloaded } })
  assert.deepEqual([gone[0], gone.slice(1)], ['unknown', HELD], 'link gone')
  const silent = stood(NOW - 2 * MIN)
  assert.deepEqual([silent[0], silent.slice(1)], ['unknown', HELD], 'silent for 2 minutes')
  const kept = stood(NOW - 10_000, { report: { heardAt: NOW - 20 * MIN }, board: { startedAt: NOW - 10_000, offSince: null } })
  assert.deepEqual([kept[0], kept.slice(1)], ['working', HELD], 'a board started 10 s ago')
  // The verifier's fourth case: the board hears no chat (B736), so the lane stands as it was, with its report 4 minutes old.
  const deaf = stood(NOW - 4 * MIN, { hearing: { deaf: [], open: { from: NOW - 4 * MIN }, lateCalls: [] } })
  assert.deepEqual([deaf[0], deaf.slice(1)], ['working', HELD], 'no chat heard for 4 minutes')
})

test('B1612: many background commands are one note and read as many; a background chat is quiet blue, never the blinking amber of a working one', async () => {
  const names = Array.from({ length: 10 }, (_, i) => `Worker ${i + 1}`)
  const ringOf = (count, kind) => pauseRingOf({ state: 'pausing', since: PAUSED, isSafe: false, chats: names.slice(0, count).map(name => ({ name, state: kind === 'command' ? 'still' : 'background', background: kind })) })
  const many = ringOf(10, 'command')
  assert.deepEqual(many.groups, [{ state: 'still', text: `${names.join(', ')} (background commands run)` }])
  assert.deepEqual(many.notes.slice(1), [`Background commands still run (${names.join(', ')}): the end of each starts a turn; an app restart ends them.`])
  assert.equal(ringOf(2, 'agent').groups[0].text, 'Worker 1, Worker 2 (background helpers run)')
  assert.equal(ringOf(1, 'agent').groups[0].text, 'Worker 1 (background helper runs)')
  const css = await readFile(join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'board.css'), 'utf8')
  const rules = css.split(/\r?\n/).filter(one => /\.pause-(slice|key)\.is-background/.test(one))
  assert.deepEqual(rules, ['.pause-slice.is-background { stroke: var(--free); }', '.pause-key.is-background { background: var(--free); }'])
})

// B1612 (chat 1): the go-live goes by its lock, not by the chats, so it holds whatever their mods say.
test('B1612: the card names a go-live that runs and is not safe until it ends; the server hands its lock to the state', async () => {
  const pause = { state: 'pausing', since: PAUSED, by: 'person' }
  const raw = await rawOf({ config, sources: {}, goLive: { branch: 'b1612-pause', phase: 'gate' } }, async () => undefined)
  assert.deepEqual(raw.goLive, { branch: 'b1612-pause', phase: 'gate' })
  const ring = pauseRingOf(build({ pause, goLive: raw.goLive }).pause)
  assert.deepEqual([ring.head, ring.isDone, ring.still, ring.of], ['Pausing…', false, 3, 3])
  assert.deepEqual(ring.groups, [{ state: 'background', text: 'A go-live of b1612-pause runs' }, { state: 'still', text: 'Main, Board, Support' }])
  assert.deepEqual(pauseRingOf(build({ pause, goLive: { branch: null, phase: 'land' } }).pause).groups[0], { state: 'background', text: 'A go-live runs' })
  assert.equal(pauseRingOf(build({ pause }).pause).isDone, true)
  const server = await readFile(join(dirname(fileURLToPath(import.meta.url)), '..', 'server.mjs'), 'utf8')
  assert.match(server, /const withAssets = async sources => \(\{ \.\.\.sources, goLive: goLiveNow\(join\(HERE, 'data'\), clock\(\)\),/)
})

test('review 4: after a cycle (pause.json says running) "Resume all" for chats cut off shows again; review 5: End resume while resuming', () => {
  assert.match(script, /\(pause === null \|\| pause\.state === 'running'\) && restart\.interrupted\.length > 0/)
  assert.match(script, /button\('End resume', 'is-quiet', 'end-resume'\)/)
  assert.match(script, /sendWork\(\{ action: 'end-resume' \}, 'restart'\)/)
})

test('the page: "Pause all" replaces "Prepare restart"; both switches write pause.json through the page\'s work API', () => {
  assert.match(html, /id="pause-all"[^>]*>Pause all</)
  assert.doesNotMatch(html, /Prepare restart/)
  assert.match(script, /sendWork\(\{ action: 'pause-all' \}, 'restart'\)/)
  assert.match(script, /sendWork\(\{ action: 'resume-all' \}, 'restart'\)/)
})

test('B442: a line the pause holds back is not typing: safe to restart, the line named; a line already being typed still blocks; after the resume it is typed once', async () => {
  const pause = { state: 'pausing', since: PAUSED, by: 'person' }
  const refine = { id: 'h1', at: PAUSED + MIN, to: 'Support', ask: null, command: 'work', step: 'B441', text: 'work: B441 is yours; run work next', state: 'waiting' }
  const state = build({ pause, outbox: [refine] })
  assert.deepEqual([state.pause.isSafe, state.pause.typing], [true, []])
  assert.deepEqual(state.pause.held, [{ chat: 'Support', step: 'B441' }])
  assert.deepEqual(state.pause.chats.find(chat => chat.name === 'Support'), { name: 'Support', state: 'still' })
  // Handed before the pause and typed (taken): it starts a turn, so it blocks, as before.
  const taken = build({ pause, outbox: [{ ...refine, at: PAUSED - MIN, state: 'taken', takenAt: NOW - MIN }] })
  assert.deepEqual([taken.pause.isSafe, taken.pause.typing, 'held' in taken.pause], [false, ['Support'], false])
  // The second half: the pause hands nothing out; at the resume the line is typed once, and a second take finds none.
  const keep = { messageMs: 10 * MIN, answerMs: 48 * 60 * MIN }
  const resuming = { state: 'resuming', since: NOW, by: 'person', pausedSince: PAUSED }
  const outbox = memoryStore()
  await outbox.say({ ...refine })
  assert.deepEqual(await outbox.take('Support', NOW - MIN, { ...keep, pause }, message => message.command === 'resume'), [])
  const once = await outbox.take('Support', NOW + MIN, { ...keep, pause: resuming }, isHolding(resuming) ? () => false : undefined)
  assert.deepEqual(once.map(one => one.id), ['h1'])
  assert.deepEqual(await outbox.take('Support', NOW + 2 * MIN, { ...keep, pause: resuming }, isHolding(resuming) ? () => false : undefined), [])
})

// The person, 2026-10-28 ("adisor seems finished, why is that one still showing as running?"): a word the chat took started
// a turn; once the chat's own report says that turn ended after the take, it no longer counts as typing.
test('pausing: a word a chat took counts as typing until the chat reports its turn ended after it', () => {
  const pause = { state: 'pausing', since: PAUSED, by: 'person' }
  const word = { id: 'w1', at: NOW - 4 * MIN, takenAt: NOW - 3 * MIN, to: 'Support', command: 'work', text: 'work: Q1 is yours', state: 'taken' }
  assert.deepEqual(build({ pause, outbox: [word] }).pause.typing, ['Support'])
  const idleAfter = new Map([['Support', { state: 'idle', since: NOW - MIN, at: NOW - MIN, background: false, session: 'cli-Support' }]])
  assert.deepEqual(build({ pause, outbox: [word], reports: idleAfter }).pause.typing, [])
  // Idle since before the take: the word's turn may still run.
  const idleBefore = new Map([['Support', { state: 'idle', since: NOW - 5 * MIN, at: NOW - MIN, background: false, session: 'cli-Support' }]])
  assert.deepEqual(build({ pause, outbox: [word], reports: idleBefore }).pause.typing, ['Support'])
})

// The person, 2026-10-28 ("i expect red mean unexpected ... pausing is better to have it purple, suspended").
test('the page: while pausing, a chat stopped with its task open at its checkpoint shows suspended by the pause; one with no checkpoint stays interrupted', async () => {
  const script = await readFile(join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'board.js'), 'utf8')
  const source = name => script.match(new RegExp(`^function ${name}\\([\\s\\S]*?^}$`, 'm'))[0]
  const ctx = { LIMIT_NAMES: {}, clock: () => '' }
  vm.runInNewContext(`${source('pausedLanes')}\n${source('heldText')}\nthis.pausedLanes = pausedLanes; this.heldText = heldText`, ctx)
  const chats = [{ name: 'Worker 1', state: 'interrupted' }, { name: 'Worker 2', state: 'interrupted' }, { name: 'Worker 3', state: 'working' }]
  const pausing = { state: 'pausing', since: PAUSED, unsaved: [{ chat: 'Worker 2', id: 'B2' }] }
  const shown = ctx.pausedLanes(chats, pausing)
  assert.deepEqual(shown.map(lane => lane.state), ['suspended', 'interrupted', 'working'])
  assert.equal(shown[0].suspended.by, 'pause')
  assert.equal(ctx.heldText(shown[0].suspended), 'Paused by you · stopped at its checkpoint; goes on at Resume all')
  // Not pausing: nothing changes.
  assert.deepEqual(ctx.pausedLanes(chats, { state: 'running' }).map(lane => lane.state), ['interrupted', 'interrupted', 'working'])
  // Its own step decides: another step of the chat with no checkpoint (one in review) does not keep it red.
  const own = [{ name: 'Worker 3', state: 'interrupted', task: { stepId: 'B757' } }]
  assert.equal(ctx.pausedLanes(own, { state: 'pausing', unsaved: [{ chat: 'Worker 3', id: 'B736' }] })[0].state, 'suspended')
  assert.equal(ctx.pausedLanes(own, { state: 'pausing', unsaved: [{ chat: 'Worker 3', id: 'B757' }] })[0].state, 'interrupted')
})

