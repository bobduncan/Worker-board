// board-fast-answer (B1030 way A, 2026-11-11; X93, B934 → B978 → B1011 → B1030): a chat's work call used to wait for a whole state
// rebuild inside its answer (workCtx awaited readState(); the main chat's pull a second one), and awaited the goal guard and the wakes
// too; the stall log showed calls of 2 to 4 s every few minutes and 18 s on 11-04. Now the answer is built from the store write the
// call made and the kept state's slow facts; the rebuild and the side effects run after the answer. The server's shape is pinned here
// (the board is one script; test/boardSlowRead.test.mjs runs a copy with 5 s reads), and the day record's figures reach the
// Supervisor's health line through the state.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { KEPT_STATE_MS, buildsResumeList, keptStateWhy, pauseReadsLanes } from '../src/keptState.mjs'
import { pauseAnswer } from '../src/work/pause.mjs'
import { keptRows } from '../src/sources.mjs'
import { buildState } from '../src/state.mjs'
import { healthSummary } from '../src/supervisor/health.mjs'
import { buildView } from '../src/supervisor/view.mjs'
import { storeFromText } from '../src/work/read.mjs'
import { parseConfig } from '../src/config.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const server = readFileSync(join(ROOT, 'server.mjs'), 'utf8')
/** The text of one function of the server, from its head to the next top-level `const` or function at the same indent. */
const bodyOf = head => {
  const at = server.indexOf(head)
  assert.notEqual(at, -1, `server.mjs has ${head}`)
  const rest = server.slice(at)
  const end = rest.search(/\n  (?:const|let|async function|function|\/\*\*) /)
  return end === -1 ? rest : rest.slice(0, end)
}

test('workCtx answers from the kept state: no rebuild of its own, but for an unknown caller or a kept state gone old', () => {
  // B1502: the state comes with why (kept, or why it was read anew), which the call's trace keeps as `stateWhy`.
  const ctx = bodyOf('  const workCtx = async ({ kept = false, chat = null, action = null, of = null, forYou = false, trace = null } = {}) => {')
  assert.match(ctx, /const found = kept \? \{ state: readState\.last\(\) \?\? await readState\(\), why: 'kept' \} : await keptStateFor\(chat, action, of, forYou\)\n\s+trace\?\.set\(\{ stateWhy: found\.why \}\)\n\s+const state = found\.state\n/)
  // B1749: a next answered from the kept state reads the recap rows itself (the state build's rule); a recap that read has no rows for
  // keeps the kept state's rows (keptRows, below).
  assert.match(ctx, /const recapRows = action === 'next' && found\.why === 'kept'\n\s+\? keptRows\(await recapRowsNow\(config\), state\.recapRows\)\n\s+: state\.recapRows \?\? null\n/)
  assert.match(ctx, /\n\s+recapRows,\n/)
  assert.doesNotMatch(ctx, /recapRows: state\.recapRows/)
  assert.doesNotMatch(ctx.replace(/await keptStateFor\(chat, action, of, forYou\)/, '').replace(/readState\.last\(\) \?\? await readState\(\)/, ''), /await readState\(\)/, 'no other rebuild inside the context')
  // One rule, one place: the state build and the fresh read take the recaps by one function, and the rows by recaps.mjs recapVerdictsOf.
  const sources = readFileSync(join(ROOT, 'src', 'sources.mjs'), 'utf8')
  assert.equal((sources.match(/await readRecaps\(/g) ?? []).length, 1, 'one read of the recaps in sources.mjs')
  assert.equal((sources.match(/await readGoalRecap\(/g) ?? []).length, 1, 'one read of the focus goal\'s recap in sources.mjs')
  assert.match(sources, /const \{ goalRecap, recaps \} = await readShownRecaps\(config, goalsText\)\n/)
  assert.match(sources, /return recapVerdictsOf\(\(await readShownRecaps\(config, goalsText\)\)\.recaps\)/)
  assert.match(readFileSync(join(ROOT, 'src', 'state.mjs'), 'utf8'), /recapRows: recapVerdictsOf\(raw\.recaps\),/)
  // The decision is src/keptState.mjs's (pure, tested below); the server hands it the kept state, the clock, the dirty flag and laneRole.
  const kept = bodyOf('  const keptStateFor = async (chat, action, of = null, forYou = false) => {')
  assert.match(kept, /keptStateWhy\(\{ last, now: clock\(\), chat, action, of, forYou, dirty: readState\.readAt\(\) === -Infinity, roleOf: laneRole, maxMs: KEPT_STATE_MS, pause \}\)/)
  // B1139: the store's pause for pause-state is read from pause.json at the call (fresh); one that cannot be read is no "running".
  // The whole guard: only a pause-state call reads it (every other action hands null), and the read's state goes to keptStateWhy.
  assert.match(kept, /const pause = action !== 'pause-state' \|\| workDir === null \? null\n\s+: await readFile\(join\(workDir, PAUSE_FILE\), 'utf8'\)\.then\(text => parsePause\(text\)\?\.state \?\? null, error => \(error\?\.code === 'ENOENT' \? null : 'unreadable'\)\)\n/)
  assert.match(kept, /return \{ state: why === 'kept' \? last : await readState\(\), why \}/)
  // The work action gives the context the calling chat (a chat's call; the person's and the server's name none) and the action.
  assert.match(server, /workCtx\(\{ kept: kept \|\| body\?\.action === 'health', chat: as === undefined && typeof body\?\.chat === 'string' \? body\.chat : null, action: body\?\.action \?\? null, of: typeof body\?\.of === 'string' \? body\.of : null, forYou: \(Array\.isArray\(body\?\.forYou\) && body\.forYou\.length > 0\) \|\| \(typeof body\?\.forYouText === 'string' && body\.forYouText !== ''\), trace \}\)/)
  // The kept state's four refusals and the one yes, each on its own.
  const last = { readAt: 1000 }
  const roleOf = (state, chat) => (chat === 'Worker 5' ? 'worker' : null)
  assert.equal(keptStateWhy({ last, now: 2000, chat: 'Worker 5', action: 'ask', dirty: false, roleOf }), 'kept')
  assert.equal(keptStateWhy({ last: null, now: 2000, chat: 'Worker 5', action: 'step', roleOf }), 'none')
  assert.equal(keptStateWhy({ last, now: 1000 + KEPT_STATE_MS + 1, chat: 'Worker 5', action: 'step', roleOf }), 'old')
  assert.equal(keptStateWhy({ last, now: 1000 + KEPT_STATE_MS, chat: 'Worker 5', action: 'step', roleOf }), 'kept')
  assert.equal(keptStateWhy({ last: { readAt: Number.NaN }, now: 2000, chat: 'Worker 5', action: 'step', roleOf }), 'old')
  assert.equal(keptStateWhy({ last, now: 2000, chat: 'Worker 9', action: 'step', roleOf }), 'unknown')
  assert.equal(keptStateWhy({ last, now: 2000, chat: null, action: 'answer', dirty: false, roleOf }), 'kept', 'the person or the server, no chat to know')
  // A write since the last read: a checkpoint, a take, a report, a turn end, a pull, a read still answer from the kept state; an ask, a
  // new step, a note of a goal, a refine, the pause state wait for a fresh one (they read the goal map, the recaps, the ready list, the lanes).
  for (const action of ['step', 'report', 'turn-ended', 'pull', 'health', 'asset', 'list', 'block', 'unblock', 'next']) assert.equal(keptStateWhy({ last, now: 2000, chat: 'Worker 5', action, dirty: true, roleOf }), 'kept', action)
  // B1749 (X93): next too, as it reads the recap rows itself (below); but a kept state that is none, old, or doesn't know the chat still reads.
  assert.equal(keptStateWhy({ last: null, now: 2000, chat: 'Worker 5', action: 'next', dirty: true, roleOf }), 'none')
  assert.equal(keptStateWhy({ last, now: 1000 + KEPT_STATE_MS + 1, chat: 'Worker 5', action: 'next', dirty: true, roleOf }), 'old')
  assert.equal(keptStateWhy({ last, now: 2000, chat: 'Worker 9', action: 'next', dirty: true, roleOf }), 'unknown')
  // take carries the recap rows' words of the step (the verifier of 2026-11-11): a verdict just written must reach it.
  for (const action of ['take', 'ask', 'new', 'refine', 'refined', 'answer', 'resumed', 'withdraw', 'words', 'checked', 'drop', 'close', null]) assert.equal(keptStateWhy({ last, now: 2000, chat: 'Worker 5', action, dirty: true, roleOf }), 'dirty', String(action))
  // B1139, B1767: pause-state reads the pause from pause.json at the call and from the state only the lanes of the main chat's resume
  // list. So it answers from the kept state after a write in every pause state, but for the main chat while resuming (or while pause.json
  // can't be read): its resume list is never older than the last write.
  for (const pause of [null, 'running']) assert.equal(keptStateWhy({ last, now: 2000, chat: 'Worker 5', action: 'pause-state', dirty: true, roleOf, pause }), 'kept', String(pause))
  // B1767 (X93 after Resume all, 2026-12-05): only the main chat's answer reads lanes (its resume list, while resuming): a worker's, the
  // partner's, the person's and the server's pause-state answer from the kept state in every pause state, also after a write.
  const roles = (state, chat) => ({ Main: 'main', 'Worker 5': 'worker', Advisor: 'advisor', Supervisor: 'supervisor' })[chat] ?? null
  for (const chat of ['Worker 5', 'Advisor', 'Supervisor', null]) {
    for (const pause of [null, 'running', 'pausing', 'resuming', 'unreadable']) assert.equal(keptStateWhy({ last, now: 2000, chat, action: 'pause-state', dirty: true, roleOf: roles, pause }), 'kept', `${chat} ${pause}`)
  }
  // The main chat reads fresh after a write while resuming, or while pause.json can't be read (it may be resuming); never otherwise.
  for (const pause of ['resuming', 'unreadable']) assert.equal(keptStateWhy({ last, now: 2000, chat: 'Main', action: 'pause-state', dirty: true, roleOf: roles, pause }), 'dirty', pause)
  for (const pause of [null, 'running', 'pausing']) assert.equal(keptStateWhy({ last, now: 2000, chat: 'Main', action: 'pause-state', dirty: true, roleOf: roles, pause }), 'kept', String(pause))
  // Without a write since the last read the kept state serves a pause-state in every pause state.
  assert.equal(keptStateWhy({ last, now: 2000, chat: 'Main', action: 'pause-state', dirty: false, roleOf: roles, pause: 'resuming' }), 'kept')
  // One rule, one place: the only reader of lanes in pause-state's answer is the resume list, built for main while resuming alone.
  for (const role of ['main', 'worker', null]) for (const pause of [null, 'running', 'pausing', 'resuming', 'unreadable']) assert.equal(pauseReadsLanes(pause, role), role === 'main' && ['resuming', 'unreadable'].includes(pause), `${role} ${pause}`)
  // Chat 1's review, finding 3: the one rule of who gets a resume list (buildsResumeList), which pauseAnswer builds it by.
  const items = new Map([['B11', { head: new Map([['Id', 'B11'], ['Kind', 'step'], ['Title', 'Tend'], ['State', 'in progress'], ['Owner', 'Ash']]), sections: new Map() }]])
  for (const role of ['main', 'worker', null]) for (const state of ['running', 'pausing', 'resuming']) {
    assert.equal(buildsResumeList(state, role), role === 'main' && state === 'resuming', `${role} ${state}`)
    const answer = pauseAnswer({ pause: { state, since: 1000 }, items, lanes: [{ name: 'Ash', state: 'free' }], chat: 'Lead', role })
    assert.equal(answer.resumeList.length, buildsResumeList(state, role) ? 1 : 0, `${role} ${state}: ${JSON.stringify(answer.resumeList)}`)
  }
  // A turn-ended with a For you block files asks (the goal map, the recaps, the card's step): it waits for a fresh state too.
  assert.equal(keptStateWhy({ last, now: 2000, chat: 'Worker 5', action: 'turn-ended', forYou: true, dirty: true, roleOf }), 'dirty')
  assert.equal(keptStateWhy({ last, now: 2000, chat: 'Worker 5', action: 'turn-ended', forYou: true, dirty: false, roleOf }), 'kept')
  // A note to the main chat reads no fact of the state; a note of a goal reads the goal map.
  assert.equal(keptStateWhy({ last, now: 2000, chat: 'Worker 5', action: 'note', of: 'B1124', dirty: true, roleOf }), 'kept')
  assert.equal(keptStateWhy({ last, now: 2000, chat: 'Worker 5', action: 'note', of: null, dirty: true, roleOf }), 'kept')
  assert.equal(keptStateWhy({ last, now: 2000, chat: 'Worker 5', action: 'note', of: 'G66', dirty: true, roleOf }), 'dirty')
})

test('B1749 (chat 1\'s review): a recap the fresh read gives no rows for keeps the kept state\'s rows; one it reads is the fresh one', () => {
  const row = (path, key, verdict) => ({ goal: 'G6', path, key, title: key, steps: ['B12'], verdict, round: verdict === null ? null : 1, words: [] })
  const kept = [row('pictures/g6/demo.json', '1. Round shapes', null), row('pictures/g7/demo.json', '1. Walls', 'sent-back')]
  // G6's recap read now carries the person's new verdict; G7's file was held by Windows for a moment: its kept rows stay.
  const fresh = [row('pictures/g6/demo.json', '1. Round shapes', 'sent-back')]
  assert.deepEqual(keptRows(fresh, kept), [fresh[0], kept[1]])
  // The goal map could not be read now: nothing fresh, every kept row stays.
  assert.deepEqual(keptRows([], kept), kept)
  // No kept state's rows: the fresh ones alone.
  assert.deepEqual(keptRows(fresh, null), fresh)
  assert.deepEqual(keptRows(null, null), [])
})

test('the side effects run after the answer, in order: the guard, the supervisor\'s heard, the wake, the main chat\'s pull line', () => {
  const action = bodyOf('  const workAction = async (body, as, trace = null, { kept = false } = {}) => {')
  assert.equal((action.match(/\bguardAfter\(`/g) ?? []).length, 2)
  assert.match(server, /afterAnswer\(\(\) => loops\.run\('guard', guarded\.run\)/)
  assert.doesNotMatch(action, /await loops\.run\('guard'/)
  const once = bodyOf('  const bridgeWorkOnce = async (body, checked, trace = null) => {')
  assert.match(once, /afterAnswer\(\(\) => loops\.run\('supervisor-heard'/)
  assert.match(once, /afterAnswer\(\(\) => loops\.run\('wake-after-answer', \(\) => sendWakes\(done\)\), `the wake after/)
  assert.doesNotMatch(once, /await sendWakes\(done\)/)
  assert.doesNotMatch(once, /await supervisor\.heard/)
  // The pull: the answer carries no text and waits for no rebuild; pullFor runs after it with the state read anew.
  assert.match(once, /afterAnswer\(\(\) => loops\.run\('pull-after-answer', async \(\) => \{\n\s+readState\.reset\(\)\n\s+const answered = await pullFor\(/)
  assert.match(once, /return \{ ok: true, result: body\?\.action === 'pull' \? none : \{ \.\.\.done\.result, pull: none \} \}\n\s*\}\n/)
  const pullPart = once.slice(once.indexOf('const pulled = !done.ok'))
  // B736's fallback (`readState.last() ?? await readState()`) is the kept state; nothing else of the pull's answer rebuilds.
  assert.doesNotMatch(pullPart.replace(/afterAnswer\(\(\) => loops\.run\('pull-after-answer'[\s\S]*?\}\), 'the main chat/, '').replace(/readState\.last\(\) \?\? await readState\(\)/g, ''), /await readState\(\)/, 'no rebuild in the pull answer')
  // turn-ended keeps its decision in the answer (chat 1's review: the mod relies on the answer's handover).
  assert.match(once, /const decided = await decideFor\(checked\.chat, mod, \{ kind: 'turn-ended', since \}, trace, typeof body\?\.session === 'string' \? body\.session : null\)/)
  // afterAnswer: one queue, started on the next turn of the loop, each through loops.run, a failure never ends the queue.
  const after = bodyOf('  const afterAnswer = (run, what, onLate = () => {}) => {')
  assert.match(after, /setImmediate\(next\)/)
  assert.match(after, /\.then\(timedRun, timedRun\)\.catch\(error => loops\.failed\('after-answer', error\)\)/)
  // A run that hangs lets the queue go after AFTER_ANSWER_MS (the core review: one hung guard would hold every later wake).
  assert.match(after, /setTimeout\(\(\) => \{ onLate\(\); settle\(loops\.failed\('after-answer', new Error\(/)
  assert.match(server, /const AFTER_ANSWER_MS = 2 \* 60_000/)
  // The day record is flushed when the board stops for a new version.
  assert.match(server, /await reportsSave\?\.flush\(\)\n\s+\/\/[^\n]*\n\s+await workCalls\.flush\(\)/)
})

test('every work call is counted with the rebuilds that started during it, and the day\'s figures travel to the health line', () => {
  const stall = bodyOf('  const callStall = (action, session, request = null) => {')
  assert.match(stall, /const rebuildsBefore = rebuilds/)
  // B1139 (one clock): from the chat's send, by its request id (a repeat counts once).
  assert.match(stall, /const from = callFrom\(\{ sent: sentAtOf\(request\), begun, answered, startedAt \}\)/)
  assert.match(stall, /workCalls\.note\(\{ action, chat, ms: answered - from, rebuilds: rebuilds - rebuildsBefore, at: begun, request \}\)/)
  // B1579: the rebuild is its own function, marked part by part (src/rebuildMarks.mjs), and counted at its start.
  assert.match(server, /const rebuild = async \(built, mark\) => \{\n\s+rebuilds \+= 1/)
  assert.match(server, /const readState = cached\(\(\) => readAfterSleep\(built => trackJob\('state rebuild', async \(\) => \{\n\s+const mark = marks\.begin\(\)\n\s+try \{\n\s+return await rebuild\(built, mark\)/)
  assert.match(server, /workCalls: workCalls\.today\(clock\(\)\),/)
  assert.match(server, /await workCalls\.load\(\)/)
  // The state carries the figures; the view and the health summary say them in one line, odd once a call took over 5 s.
  const config = { ...parseConfig('{}', {}), project: 'C:\\garden' }
  const NOW = new Date(2026, 10, 11, 14, 0).getTime()
  const work = storeFromText('## Garden\n', { now: NOW - 60_000 })
  const raw = { listText: JSON.stringify({ prefix: 'Garden · ', main: 'Lead' }), appChatTexts: [], tails: {}, planLineTexts: {}, work, adviceText: null, folders: null, askTexts: [], pictureLists: {}, appStartedAt: NOW - 60_000 }
  const figures = { day: '2026-11-11', count: 412, median: 310, p95: 900, max: 1800, over: 0, rebuilds: 0, byAction: {} }
  const state = buildState(raw, { lines: [], outbox: [], runs: [], now: NOW, config, seen: { shown: {}, other: {} }, board: { startedAt: NOW - 60_000, offSince: null }, workCalls: figures })
  assert.deepEqual(state.workCalls, figures)
  const health = healthSummary(buildView({ state, items: new Map(), now: NOW }), NOW)
  assert.match(health, /\n- work calls today: 412 \(median 0\.3 s, slowest 1\.8 s, 0 over 5 s\)(\n|$)/)
  assert.doesNotMatch(health, /- ! work calls today/)
  const slow = buildState(raw, { lines: [], outbox: [], runs: [], now: NOW, config, seen: { shown: {}, other: {} }, board: { startedAt: NOW - 60_000, offSince: null }, workCalls: { ...figures, max: 6200, over: 1, rebuilds: 2 } })
  assert.match(healthSummary(buildView({ state: slow, items: new Map(), now: NOW }), NOW), /- ! work calls today: 412 \(median 0\.3 s, slowest 6\.2 s, 1 over 5 s, 2 rebuilds started during calls\)/)
  // Without the figures (the demo, an older state) the line is not there.
  const none = buildState(raw, { lines: [], outbox: [], runs: [], now: NOW, config, seen: { shown: {}, other: {} }, board: { startedAt: NOW - 60_000, offSince: null } })
  assert.equal(none.workCalls, null)
  assert.doesNotMatch(healthSummary(buildView({ state: none, items: new Map(), now: NOW }), NOW), /work calls today/)
})
