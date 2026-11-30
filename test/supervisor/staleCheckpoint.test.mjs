// B572 (the fix of X24: B522 sat in progress 2 h 36 min, its last checkpoint "report B522" at 19:07 never followed by a
// report, and neither the health summary nor a rule showed it). The health summary's Steps under way shows each step in
// progress with its last checkpoint (age, commit, next action), and marks it "!" when it is stale; the watch rule
// stale-checkpoint names a step in progress over `checkpointMinutes` with no checkpoint within them while its worker works
// on it (signals change 3: its 'report' kind is gone, and a holder that stopped is the hand-over's timers'). Made-up
// samples only; no word names a project.

import assert from 'node:assert/strict'
import test from 'node:test'

import { SUPERVISOR_DEFAULTS } from '../../src/config.mjs'
import { healthSummary } from '../../src/supervisor/health.mjs'
import { createSupervisor } from '../../src/supervisor/index.mjs'
import { buildView } from '../../src/supervisor/view.mjs'
import { WATCH_RULES } from '../../src/supervisor/rules/watch.mjs'
import { stamp } from '../../src/work/migrate.mjs'

const MIN = 60_000
// X24: now 21:26; B522 in progress since 18:50, its checkpoint "report B522" at 19:07
const NOW = new Date(2026, 9, 24, 21, 26).getTime()
const at = (hours, minutes) => new Date(2026, 9, 24, hours, minutes).getTime()
const ago = minutes => NOW - minutes * MIN

const item = (head, sections = {}) => ({ head: new Map(Object.entries(head)), sections: new Map(Object.entries(sections)) })
const step = (id, state, more = {}) => item({ Id: id, Kind: 'step', Title: `Step ${id} of the orchard`, State: state, Since: stamp(at(18, 50)), Owner: 'Picker', ...more })
const items = (...all) => new Map(all.map(one => [one.head.get('Id'), one]))
const lane = (name, more = {}) => ({ name, isMain: false, isLeftover: false, state: 'working', isRunning: true, queue: [], compaction: null, task: null, ...more })
const checkpoint = (commit, next, ms) => `${commit} · ${next} · ${stamp(ms)}:00`

const view = (store, more = {}) => buildView({
  state: { chats: [lane('Lead', { isMain: true }), lane('Picker', more.lane ?? {})], chatPrefix: '', pause: more.pause ?? null, today: more.today ?? [], gaps: more.gaps ?? [], limits: more.limits ?? {} },
  items: store, settings: more.settings ?? {}, now: NOW,
})
const check = board => WATCH_RULES.find(one => one.id === 'stale-checkpoint').check(board, { seen: new Map(), observed: [] })
const lineOfStep = (text, id) => text.split('\n').find(one => one.startsWith(`- ${id} `) || one.startsWith(`- ! ${id} `)) ?? ''

const X24 = () => items(step('B522', 'in progress', { Checkpoint: checkpoint('36a6b6e', 'report B522', at(19, 7)) }))

test('the settings: a checkpoint is stale after 120 min, a "report" one after 30', () => {
  assert.equal(SUPERVISOR_DEFAULTS.checkpointMinutes, 120)
  assert.equal(SUPERVISOR_DEFAULTS.reportMinutes, 30)
})

test('X24: the summary shows B522\'s last checkpoint, its age, commit and next action, marked "!"', () => {
  const line = lineOfStep(healthSummary(view(X24()), NOW), 'B522')
  assert.match(line, /^- ! B522 in progress for 2 h 36 min, Picker/)
  assert.match(line, /last checkpoint 2 h 19 min ago \(36a6b6e\): report B522/)
})

test('X24: the rule names B522 to the main chat, once for that checkpoint', () => {
  const found = check(view(X24()))
  assert.deepEqual(found.map(one => [one.rule, one.subject]), [['stale-checkpoint', 'B522']])
  // Signals change 3: no 'report' kind any more; its worker works on it, and the checkpoint is over 2 h old ('old').
  assert.equal(found[0].text, 'B522 in progress for 2 h 36 min (Picker) with no checkpoint for 2 h 19 min')
  assert.match(found[0].evidence, /checkpoint 36a6b6e · report B522 at 19:07/)
  // the same checkpoint keeps its key (one incident that counts up); signals change 6 (Addendum 2, X75): so does a newer
  // stale one of the same step: the key is the rule and the step
  const later = check(view(items(step('B522', 'in progress', { Checkpoint: checkpoint('36a6b6e', 'report B522', at(19, 7)) }))))
  assert.equal(later[0].key, found[0].key)
  const other = check(view(items(step('B522', 'in progress', { Checkpoint: checkpoint('77aa001', 'report B522', at(19, 20)) }))))
  assert.equal(other[0].key, 'stale-checkpoint B522')
  assert.equal(other[0].key, found[0].key)
})

test('signals change 3: the \'report\' kind never files: a checkpoint that said to report 31 or 90 min ago is quiet while its worker works', () => {
  const report = (minutes, next = 'report B7') => check(view(items(step('B7', 'in progress', { Since: stamp(ago(100)), Checkpoint: checkpoint('abc1234', next, ago(minutes)) }))))
  assert.deepEqual(report(31), [])
  assert.deepEqual(report(90, 'Work report B7 with the merge'), [])
})

test('signals change 3: the \'old\' kind files only for a worker that works on it; a stopped, asleep, off or unknown holder is the hand-over\'s timers\'', () => {
  const store = () => items(step('B8', 'in progress', { Since: stamp(ago(150)) }))
  assert.equal(check(view(store())).length, 1, 'working (busy): the busy-no-checkpoint alarm')
  assert.equal(check(view(store(), { lane: { state: 'working', heldBy: 'background' } })).length, 1, 'working (background work)')
  for (const lane of [{ state: 'interrupted' }, { state: 'interrupted', isRunning: false, asleep: true }, { state: 'off', isRunning: false }, { state: 'unknown', isRunning: null }]) {
    assert.deepEqual(check(view(store(), { lane })), [], JSON.stringify(lane))
  }
})

test('hours with no checkpoint: over 2 h in progress with none within 2 h trips, with none at all too', () => {
  const old = check(view(items(step('B8', 'in progress', { Since: stamp(ago(150)), Checkpoint: checkpoint('none', 'Write the tests', ago(130)) }))))
  assert.equal(old.length, 1)
  assert.equal(old[0].text, 'B8 in progress for 2 h 30 min (Picker) with no checkpoint for 2 h 10 min')
  const none = check(view(items(step('B8', 'in progress', { Since: stamp(ago(150)) }))))
  assert.equal(none[0].text, 'B8 in progress for 2 h 30 min (Picker) with no checkpoint')
  assert.match(lineOfStep(healthSummary(view(items(step('B8', 'in progress', { Since: stamp(ago(150)) }))), NOW), 'B8'), /^- ! B8 .*no checkpoint/)
})

test('a fresh checkpoint is quiet, in the rule and the summary', () => {
  const board = view(items(step('B9', 'in progress', { Since: stamp(ago(150)), Checkpoint: checkpoint('fed4321', 'Build the shelf', ago(40)) })))
  assert.deepEqual(check(board), [])
  const line = lineOfStep(healthSummary(board, NOW), 'B9')
  assert.match(line, /^- B9 in progress .*last checkpoint 40 min ago \(fed4321\): Build the shelf/)
  // a young step with no checkpoint yet is quiet too
  assert.deepEqual(check(view(items(step('B9', 'in progress', { Since: stamp(ago(90)) })))), [])
})

test('a step waiting on you is quiet, and so is any state but in progress', () => {
  for (const state of ['waiting on you', 'review', 'taken', 'queued']) {
    const board = view(items(step('B5', state, { Checkpoint: checkpoint('36a6b6e', 'report B5', at(19, 7)) })))
    assert.deepEqual(check(board), [], state)
    assert.doesNotMatch(lineOfStep(healthSummary(board, NOW), 'B5'), /checkpoint/, state)
  }
})

test('the person\'s pause stands the chats still: quiet meanwhile, and the time before its end does not count', () => {
  assert.deepEqual(check(view(X24(), { pause: { state: 'pausing', since: ago(200) } })), [])
  // resumed 20 min ago: the report checkpoint counts from then, under 30 min
  assert.deepEqual(check(view(X24(), { pause: { state: 'running', since: ago(20) } })), [])
})

test('a worker paused for the limit stands still on purpose: quiet, and so while a limit is full', () => {
  assert.deepEqual(check(view(X24(), { lane: { state: 'suspended', suspended: { by: 'note', limit: 'fiveHour', since: ago(120) } } })), [])
  assert.deepEqual(check(view(X24(), { limits: { fiveHour: { used: 100, level: 'full', at: ago(1) } } })), [])
})

test('the time its worker stood suspended for the limit does not count: back at work, it has time for its next checkpoint', () => {
  // a checkpoint 180 min ago, then suspended from 170 to 10 min ago: 20 min of work since
  const store = () => items(step('B6', 'in progress', { Since: stamp(ago(200)), Checkpoint: checkpoint('abc1234', 'Build the gate', ago(180)) }))
  const today = [{ chat: 'Picker', spans: [{ from: ago(200), to: ago(170), state: 'working' }, { from: ago(170), to: ago(10), state: 'suspended' }, { from: ago(10), to: NOW, state: 'working' }] }]
  assert.deepEqual(check(view(store(), { today })), [])
  assert.equal(check(view(store())).length, 1)
})

test('a checkpoint from before the step\'s stretch in progress (it waited on you since) counts as none: the stretch counts', () => {
  const back = since => check(view(items(step('B5', 'in progress', { Since: stamp(ago(since)), Checkpoint: checkpoint('abc1234', 'report B5', ago(200)) }))))
  assert.deepEqual(back(10), [])
  assert.equal(back(130)[0].text, 'B5 in progress for 2 h 10 min (Picker) with no checkpoint for 2 h 10 min')
})

test('a checkpoint of the old form, with no time, still shows in the summary', () => {
  const line = lineOfStep(healthSummary(view(items(step('B4', 'in progress', { Since: stamp(ago(30)), Checkpoint: 'Sort the crates' }))), NOW), 'B4')
  assert.match(line, /\[last checkpoint at a time not known \(none\): Sort the crates\]/)
})

test('X80: the hours the board did not run (a PC sleep, by the history gap line) and the hours the chat was off do not count; a quiet stretch while it runs does', () => {
  // in progress 4 h 10 min ago, the PC slept from 4 h ago to 10 min ago: 10 min of running time since the take
  const store = () => items(step('B704', 'in progress', { Since: stamp(ago(250)) }))
  const slept = { gaps: [{ from: ago(240), to: ago(10) }] }
  assert.deepEqual(check(view(store(), slept)), [])
  assert.equal(check(view(store())).length, 1)
  // quiet 2 h 10 min while its chat runs the whole time: late, as before
  const running = [{ chat: 'Picker', spans: [{ from: ago(250), to: NOW, state: 'working' }] }]
  assert.equal(check(view(store(), { today: running })).length, 1)
  // the chat off for 4 h of it (the board running): its own off time does not count either
  const off = [{ chat: 'Picker', spans: [{ from: ago(250), to: ago(240), state: 'working' }, { from: ago(240), to: ago(10), state: 'off' }, { from: ago(10), to: NOW, state: 'working' }] }]
  assert.deepEqual(check(view(store(), { today: off })), [])
})

test('B710 (X80 on the live history): a sleep that began before the timeline window still does not count, at 21:12 and at the hour', () => {
  // B704 taken 17:00; the PC slept 17:06 to 21:08; the window (hoursBack) holds spans from 21:08 only
  const taken = new Date(2026, 9, 24, 17, 0).getTime()
  const store = () => items(step('B704', 'in progress', { Since: stamp(taken) }))
  const gaps = [{ from: new Date(2026, 9, 24, 17, 6).getTime(), to: new Date(2026, 9, 24, 21, 8).getTime() }]
  const spans = [{ chat: 'Picker', spans: [{ from: gaps[0].to, to: NOW, state: 'working' }] }]
  const board = (min, more = {}) => buildView({ state: { chats: [lane('Lead', { isMain: true }), lane('Picker')], chatPrefix: '', pause: null, today: spans, gaps, limits: {}, ...more }, items: store(), settings: {}, now: new Date(2026, 9, 24, 21, min).getTime() })
  assert.deepEqual(check(board(12)), [])
  // 21:59 and 22:00: the window moves past the hour, the answer does not (6 min + 51 min of running time: not late yet)
  assert.deepEqual(check(board(59)), [])
  assert.deepEqual(check(buildView({ state: { chats: [lane('Lead', { isMain: true }), lane('Picker')], chatPrefix: '', pause: null, today: spans, gaps, limits: {} }, items: store(), settings: {}, now: new Date(2026, 9, 24, 22, 0).getTime() })), [])
  // the same take without the gap line is late (the wall time counts)
  assert.equal(check(buildView({ state: { chats: [lane('Lead', { isMain: true }), lane('Picker')], chatPrefix: '', pause: null, today: spans, limits: {} }, items: store(), settings: {}, now: NOW })).length, 1)
  // a 2 h quiet stretch after the gap, the chat running: late as before
  const later = new Date(2026, 9, 24, 23, 20).getTime()
  assert.equal(check(buildView({ state: { chats: [lane('Lead', { isMain: true }), lane('Picker')], chatPrefix: '', pause: null, today: [{ chat: 'Picker', spans: [{ from: gaps[0].to, to: later, state: 'working' }] }], gaps, limits: {} }, items: store(), settings: {}, now: later })).length, 1)
})

// B714 (X80 again): the history's lines and alive.json to the state's gaps to the rule, end to end. The first read after a
// wake runs before the tick writes the gap line, so the open gap comes from alive.json's age.
test('B714: history lines to the rule: a read right after a wake, before and after the gap line, is not late; a quiet step still is', async () => {
  const { buildState } = await import('../withStore.mjs')
  const { parseConfig } = await import('../../src/config.mjs')
  const config = { ...parseConfig('{}', {}), project: 'C:\orchard' }
  const taken = at(17, 0)
  const history = [{ at: at(17, 2), chat: 'Picker', state: 'working', task: 'Pick', step: null, steps: null, leftMs: null, estimateAt: null, startedAt: null, source: 'chat', by: null }]
  const aliveAt = at(17, 6)
  const wake = new Date(2026, 9, 24, 21, 8, 31).getTime()
  const gapsAt = (lines, now, alive) => buildState({}, { lines, now, config, aliveAt: alive }).gaps
  const lateAt = (gaps, now, spanFrom) => check(buildView({
    state: { chats: [lane('Lead', { isMain: true }), lane('Picker')], chatPrefix: '', pause: null, today: [{ chat: 'Picker', spans: [{ from: spanFrom, to: now, state: 'working' }] }], gaps, limits: {} },
    items: items(step('B704', 'in progress', { Since: stamp(taken) })), settings: {}, now,
  })).length
  // before the tick: no gap line yet, alive.json is 4 h old
  const open = gapsAt(history, wake, aliveAt)
  assert.deepEqual(open, [{ from: aliveAt, to: wake }])
  assert.equal(lateAt(open, wake, wake), 0)
  // after the tick wrote the gap line: the same
  const written = [...history, { at: aliveAt, gap: true }, { ...history[0], at: wake }]
  const closed = gapsAt(written, wake + 60_000, wake)
  assert.deepEqual(closed, [{ from: aliveAt, to: wake }])
  assert.equal(lateAt(closed, wake + 60_000, wake), 0)
  // the guard: without the open gap the wall time counts and the first read is late (the old X80)
  assert.equal(lateAt(gapsAt(history, wake, null), wake, wake), 1)
  // a board that ran a minute ago has no open gap, and a step quiet 2 h while its chat runs is late as before
  assert.deepEqual(gapsAt(history, wake, wake - 60_000), [])
  const later = new Date(2026, 9, 24, 23, 20).getTime()
  assert.equal(lateAt(gapsAt(written, later, later - 60_000), later, wake), 1)
})

test('T9.1.1: a Quality Assurance task in progress, with no branch, is watched as any step in progress: a stale checkpoint is named', () => {
  const task = (more = {}) => step('B530', 'in progress', { Title: 'Quality Assurance: B522 Step B522 of the orchard', Checks: 'B522', 'Not by': 'Walker', ...more })
  // No branch, and 2 h 36 min without a checkpoint: the rule names it, the summary marks it.
  assert.deepEqual(check(view(items(task()))).map(one => [one.rule, one.subject]), [['stale-checkpoint', 'B530']])
  assert.match(lineOfStep(healthSummary(view(items(task())), NOW), 'B530'), /^- ! B530 in progress for 2 h 36 min, Picker/)
  // A checkpoint within the last 120 minutes keeps it quiet, as for any step.
  assert.deepEqual(check(view(items(task({ Checkpoint: checkpoint('none', 'compare the lamps with the points of B522', ago(30)) })))), [])
})

// B1175 (X196): B1151 was worked 10:16 to 13:03 with no checkpoint after 10:10, its lane stopped for one minute: the rule is right,
// and its evidence says how long the worker worked and how long it stood stopped. Only the time its lane worked counts.
test('B1175: the quiet time counts only the time the lane worked: a stop of 2 h then 20 min of work is quiet; the real case still files, with its working time', () => {
  const store = () => items(step('B9', 'in progress', { Since: stamp(ago(180)), Checkpoint: checkpoint('e14ee5f', 'go on', ago(170)) }))
  const spans = list => [{ chat: 'Picker', spans: list }]
  // the real case: working all but one minute
  const real = check(view(store(), { today: spans([{ from: ago(170), to: ago(60), state: 'working' }, { from: ago(60), to: ago(59), state: 'interrupted' }, { from: ago(59), to: NOW, state: 'working' }]) }))
  assert.equal(real.length, 1)
  assert.match(real[0].evidence, /worked 2 h 49 min since then, stopped 1 min meanwhile/)
  // stopped 2 h after the checkpoint, then working 20 min: not named, for each kind of stop
  for (const state of ['interrupted', 'unknown', 'waiting', 'free', 'suspended', 'off']) {
    const stopped = spans([{ from: ago(170), to: ago(20), state }, { from: ago(20), to: NOW, state: 'working' }])
    assert.deepEqual(check(view(store(), { today: stopped })), [], state)
  }
})

// B1593 (X268: closed at 14:15 as no fault, back at 14:17, as the finding carried no since): the finding's since is the checkpoint it
// stands on, or the stretch's start without one, so a close holds while that checkpoint stands (the incident API's old case).
test('X268: the finding names when its case began: the checkpoint\'s time, or the step\'s Since without one', () => {
  assert.equal(check(view(X24()))[0].since, at(19, 7))
  assert.equal(check(view(items(step('B522', 'in progress'))))[0].since, at(18, 50))
  const newer = check(view(items(step('B522', 'in progress', { Checkpoint: checkpoint('77aa001', 'report B522', at(19, 20)) }))))
  assert.equal(newer[0].since, at(19, 20))
})

// B1571 (X263): B421 waited on purpose for B1535 (its Blocked by), 39 h in progress, its checkpoint 2 h 4 min old, and the rule
// named it. A step blocked by a step not yet done or dropped is quiet; once its last blocker ended it has checkpointMinutes again.
test('B1571 (X263): a step blocked by an open step is quiet in the rule and the summary; a dropped or unknown blocker does not hold', () => {
  const blocked = (blocker, more = {}) => items(
    step('B421', 'in progress', { Since: stamp(ago(39 * 60)), 'Blocked by': 'B1535', Checkpoint: checkpoint('1ddad864', 'Waiting for the go (after B1535)', ago(124)), ...more }),
    ...(blocker === null ? [] : [blocker]))
  const blocker = (state, since = ago(60)) => step('B1535', state, { Since: stamp(since), Owner: 'Walker' })
  const board = view(blocked(blocker('in progress')))
  assert.deepEqual(check(board), [])
  assert.match(lineOfStep(healthSummary(board, NOW), 'B421'), /^- B421 in progress for 39 h, Picker \(waits as planned for B1535 \(in progress 1 h\)\)/)
  // a blocker in review still holds it
  assert.deepEqual(check(view(blocked(blocker('review')))), [])
  // the guard: the same step with no Blocked by is named
  assert.equal(check(view(blocked(blocker('in progress'), { 'Blocked by': '-' }))).length, 1)
  // a blocker dropped hours ago, or an id the store does not hold, holds nothing: named
  assert.equal(check(view(blocked(blocker('dropped', ago(300))))).length, 1)
  // dropped 60 min ago: the quiet time counts from the drop, not late yet
  assert.deepEqual(check(view(blocked(blocker('dropped')))), [])
  assert.equal(check(view(blocked(null))).length, 1)
})

test('B1571: once the last blocker ended, the quiet time counts from then: done 30 min ago is quiet, done 130 min ago with no newer checkpoint is old', () => {
  const store = (doneAgo, more = {}) => items(
    step('B421', 'in progress', { Since: stamp(ago(39 * 60)), 'Blocked by': 'B1535', Checkpoint: checkpoint('1ddad864', 'Waiting for the go', ago(300)), ...more }),
    step('B1535', 'done', { Since: stamp(ago(doneAgo)), Owner: 'Walker' }))
  assert.deepEqual(check(view(store(30))), [])
  const late = check(view(store(130)))
  assert.equal(late.length, 1)
  assert.equal(late[0].subject, 'B421')
  // B574: a done blocker leaves the Blocked by, with a "no longer blocked by" line in the step's History: the same
  const unblocked = minutes => ({ head: new Map([...store(minutes).get('B421').head, ['Blocked by', '-']]),
    sections: new Map([['History', [`- ${stamp(ago(minutes))} server: no longer blocked by B1535: done`]]]) })
  assert.deepEqual(check(view(items(unblocked(30)))), [])
  assert.equal(check(view(items(unblocked(130)))).length, 1)
})

// Chat 1's review of 3f04f410: the skip held a loop of blocks quiet for good. Only a chain that ends at a step blocked by
// nothing open is a planned wait; a loop (A on B, B on A) is named as before.
test('B1571 (review): two steps blocked on each other are named; a chain that ends at a free step is quiet; an unknown blocker reads as gone in the summary', () => {
  const quiet = more => step(more.Id, 'in progress', { Since: stamp(ago(300)), Checkpoint: checkpoint('abc1234', 'Waiting', ago(130)), ...more })
  const mutual = check(view(items(quiet({ Id: 'B1', 'Blocked by': 'B2' }), quiet({ Id: 'B2', 'Blocked by': 'B1' }))))
  assert.deepEqual(mutual.map(one => one.subject), ['B1', 'B2'])
  const ring = check(view(items(quiet({ Id: 'B1', 'Blocked by': 'B2' }), quiet({ Id: 'B2', 'Blocked by': 'B3' }), quiet({ Id: 'B3', 'Blocked by': 'B1' }))))
  assert.deepEqual(ring.map(one => one.subject), ['B1', 'B2', 'B3'])
  // B1 on B2 on B3, B3 blocked by nothing: B1 and B2 wait as planned, B3's own quiet checkpoint is named
  const chain = check(view(items(quiet({ Id: 'B1', 'Blocked by': 'B2' }), quiet({ Id: 'B2', 'Blocked by': 'B3' }), quiet({ Id: 'B3' }))))
  assert.deepEqual(chain.map(one => one.subject), ['B3'])
  // an id the store lacks holds nothing: no "waits for B999" beside a stale "!"
  assert.doesNotMatch(lineOfStep(healthSummary(view(items(quiet({ Id: 'B1', 'Blocked by': 'B999' }))), NOW), 'B1'), /B999/)
})

// B1601 (X271, 2026-11-28): B1577 (Worker 2) in progress since 10:54, its checkpoint 17:34 "waiting on chat 1 (N2610) and on B1582
// landing (background poll)", its own work block on B1582 at 17:35; its lane read working all along (the poll), and the rule named it
// 4 times from 19:35. A recorded wait (Blocked by an open step, or Waits on a chat within `waitOnMinutes`) is quiet; once it ended,
// the quiet time counts from its end, and the case names the wait it had.
const clock = ms => `${String(new Date(ms).getHours()).padStart(2, '0')}:${String(new Date(ms).getMinutes()).padStart(2, '0')}`
const waitsOn = (who, what, sinceMs) => `${who} · ${what} · ${stamp(sinceMs)}`
const X271 = (more = {}, blocker = 'in progress', blockerSince = ago(110)) => items(
  step('B1577', 'in progress', { Since: stamp(ago(10 * 60 + 32)), Owner: 'Picker', 'Blocked by': 'B1582', Checkpoint: checkpoint('f17fecde', 'waiting on chat 1 and on B1582 landing (background poll)', ago(122)), ...more }),
  step('B1582', blocker, { Since: stamp(blockerSince), Owner: 'Walker' }))

test('B1601 (X271): blocked by a step in progress, its lane working with a background poll, 2 h quiet: no case, and the summary agrees', () => {
  const board = view(X271(), { lane: { state: 'working', heldBy: 'background' } })
  assert.deepEqual(check(board), [])
  assert.doesNotMatch(lineOfStep(healthSummary(board, NOW), 'B1577'), /^- ! /)
})

test('B1601: the blocker done 2 h 10 min ago, no checkpoint since: a case that names the wait it had', () => {
  const old = { Checkpoint: checkpoint('f17fecde', 'waiting on B1582 landing', ago(300)) }
  const found = check(view(X271(old, 'done', ago(130))))
  assert.deepEqual(found.map(one => one.subject), ['B1577'])
  assert.match(found[0].evidence, new RegExp(`; blocked by B1582 until ${clock(ago(130))}$`))
  assert.match(lineOfStep(healthSummary(view(X271(old, 'done', ago(130))), NOW), 'B1577'), /^- ! B1577/)
  // done 100 min ago: the quiet time counts from then, not from the checkpoint 300 min ago
  assert.deepEqual(check(view(X271(old, 'done', ago(100)))), [])
})

// In progress 170 min with no checkpoint (under the summary's 3 h, so its "!" is the stale checkpoint's alone).
const onChat = (more = {}) => items(step('B1577', 'in progress', { Since: stamp(ago(170)), Owner: 'Picker', ...more }))

test('B1601: a Waits on chat 1 within its 90 min is quiet; the quiet time counts from the limit\'s end, so a case opens 120 min after it', () => {
  const standing = minutes => view(onChat({ 'Waits on': waitsOn('chat 1', 'its go to land', ago(minutes)) }))
  assert.deepEqual(check(standing(60)), [])
  assert.doesNotMatch(lineOfStep(healthSummary(standing(60), NOW), 'B1577'), /^- ! /)
  // past the limit 100 min ago: still within the checkpoint limit from the limit's end
  assert.deepEqual(check(standing(90 + 100)), [])
  // past the limit 130 min ago: a case, naming the wait
  const found = check(standing(90 + 130))
  assert.deepEqual(found.map(one => one.subject), ['B1577'])
  // chat 1's review: a wait still standing past its limit reads as standing, with when its limit passed
  assert.ok(found[0].evidence.endsWith(`; waits on chat 1 (its go to land) since ${clock(ago(220))}, past its limit at ${clock(ago(130))}`), found[0].evidence)
  assert.match(lineOfStep(healthSummary(standing(90 + 130), NOW), 'B1577'), /^- ! B1577/)
})

test('B1601: the limit is the board\'s waitOnMinutes when set', () => {
  const standing = minutes => view(onChat({ 'Waits on': waitsOn('chat 1', 'its go to land', ago(minutes)) }), { settings: { waitOnMinutes: 30 } })
  assert.deepEqual(check(standing(30 + 100)), [])
  assert.equal(check(standing(30 + 130)).length, 1)
})

// B1636 (B1576's check): a wait is a record with its time; a `Waits on` without one (hand-written, cut) is no wait, so it excuses nothing
// and the step reads as one with no wait at all: in progress 170 min, no checkpoint, a case. The same words with a time are quiet.
test('B1636: a Waits on without a time is no wait: no excuse, the case and the summary as without the field', () => {
  const bare = view(onChat({ 'Waits on': 'chat 1 · its go to land' }))
  const none = check(view(onChat()))
  assert.deepEqual(none.map(one => one.subject), ['B1577'])
  const found = check(bare)
  assert.deepEqual(found.map(one => one.subject), ['B1577'])
  assert.equal(found[0].evidence, none[0].evidence)
  assert.match(lineOfStep(healthSummary(bare, NOW), 'B1577'), /^- ! B1577/)
  assert.deepEqual(check(view(onChat({ 'Waits on': 'chat 1 · its go to land · not a time' }))).map(one => one.subject), ['B1577'])
  assert.deepEqual(check(view(onChat({ 'Waits on': waitsOn('chat 1', 'its go to land', ago(60)) }))), [])
})

test('B1601: a cleared wait counts from its clear, or from its limit when it ran past it; a landing\'s clear reads the same', () => {
  const cleared = (line, minutes, more = {}) => items(item(Object.fromEntries(onChat(more).get('B1577').head), { History: [`- ${stamp(ago(minutes))} ${line}`] }))
  const by = (since, minutes, more = {}) => cleared(`Picker: no longer waits on chat 1 (its go to land, since ${stamp(since)})`, minutes, more)
  assert.deepEqual(check(view(by(ago(150), 100))), [])
  const late = check(view(by(ago(200), 130)))
  assert.equal(late.length, 1)
  assert.ok(late[0].evidence.endsWith(`; waited on chat 1 (its go to land) until ${clock(ago(130))}`), late[0].evidence)
  // waited 340 min, cleared 60 min ago: its limit ended 310 min ago, so the clear gives no fresh 120 min
  const long = check(view(by(ago(400), 60, { Since: stamp(ago(600)), Checkpoint: checkpoint('f17fecde', 'waiting on chat 1', ago(330)) })))
  assert.equal(long.length, 1)
  assert.match(long[0].evidence, new RegExp(`until ${clock(ago(310))}$`))
  assert.deepEqual(check(view(cleared(`server: landed 4ba4f404 by Lava Tactics - Worker 7 at ${clock(ago(100))}: no longer waits on chat 1 (its go to land, since ${stamp(ago(150))})`, 100))), [])
  assert.deepEqual(check(view(cleared('Picker: no longer waits on chat 1 at its take', 100))), [])
})

// The board's `waitOnMinutes` reaches the rules through the supervisor's settings (the loop and the health summary), so a wait on a chat
// ends where the person's Late begins. B1577 in progress 170 min, no checkpoint, waiting on chat 1 for 160 min: with a 30 min limit it
// ended 130 min ago (a stale checkpoint), with the default 90 min only 70 min ago (quiet).
test('B1601: the supervisor hands the board\'s waitOnMinutes to the stale-checkpoint reading', async () => {
  const health = settings => createSupervisor({
    state: async () => ({ chats: [lane('Lead', { isMain: true }), lane('Picker')], chatPrefix: '' }),
    items: async () => onChat({ 'Waits on': waitsOn('chat 1', 'its go to land', ago(160)) }),
    outbox: () => [], refused: () => [], apply: async () => ({ ok: true }), wake: async () => null,
    noted: { load: async () => ({ noted: [], seen: {} }), save: async () => {} },
    memory: { load: async () => ({ repairs: [] }), save: async () => {} },
    now: () => NOW, loops: { run: async (_name, fn) => fn(), failed: () => {} }, settings,
  }).health()
  assert.match(await health({ waitOnMinutes: 30 }), /- ! B1577 in progress/)
  assert.match(await health({}), /- B1577 in progress/)
})

// Chat 1's review of b696f85a: a wait renewed again and again (unblocked and blocked anew, another chat, a new why) would restart its
// 90 min each time. Capped like the test queue: past 3 x checkpointMinutes (6 h) of running time from the last checkpoint, a wait on a
// chat excuses nothing, and the case names it.
test('B1601 (review): a wait on a chat excuses at most 6 h after the last checkpoint, also a fresh one; under that it holds', () => {
  const renewed = checkpointAgo => view(onChat({ Since: stamp(ago(600)), Checkpoint: checkpoint('f17fecde', 'waiting on chat 1', ago(checkpointAgo)), 'Waits on': waitsOn('chat 1', 'its go to land', ago(30)) }))
  assert.deepEqual(check(renewed(350)), [])
  const found = check(renewed(370))
  assert.deepEqual(found.map(one => one.subject), ['B1577'])
  assert.ok(found[0].evidence.endsWith(`; waits on chat 1 (its go to land) since ${clock(ago(30))} (a wait excuses at most 6 h after the last checkpoint)`), found[0].evidence)
  // a renewed wait that ended (cleared 10 min ago) gives no fresh 120 min past the cap either
  const cleared = checkpointAgo => view(items(item(Object.fromEntries(onChat({ Since: stamp(ago(600)), Checkpoint: checkpoint('f17fecde', 'waiting on chat 1', ago(checkpointAgo)) }).get('B1577').head),
    { History: [`- ${stamp(ago(10))} Picker: no longer waits on chat 1 (its go to land, since ${stamp(ago(40))})`] })))
  assert.deepEqual(check(cleared(350)), [])
  assert.equal(check(cleared(370)).length, 1)
})
