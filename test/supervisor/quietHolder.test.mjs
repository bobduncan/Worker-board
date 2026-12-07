// B1785 (the fix of X279: B1685's worker waited over 4 h for the game's slow tests on main, which wait for an idle PC with no cap, with no
// checkpoint and no recorded wait; the Supervisor closed the incident as a wait on purpose and nothing told the worker). The repair rule
// quiet-holder types the holder of a step the stale-checkpoint rule names (watch.mjs `checkpointLate`) one word per case: write a
// checkpoint, and hold no step for a wait the board can't see. Views built as in staleCheckpoint.test.mjs; made-up chats and steps.
// repair.mjs is imported FIRST and alone (before watch.mjs): the two modules import each other, safe only while neither reads the other at load.

import assert from 'node:assert/strict'
import test from 'node:test'

import { REPAIR_RULES, quietHolderWords } from '../../src/supervisor/rules/repair.mjs'
import { applySync } from '../../src/supervisor/loop.mjs'
import { WATCH_RULES, checkpointLate } from '../../src/supervisor/rules/watch.mjs'
import { buildView } from '../../src/supervisor/view.mjs'
import { SUPERVISOR_DEFAULTS } from '../../src/config.mjs'
import { folderKey } from '../../src/testQueue.mjs'
import { stamp } from '../../src/work/migrate.mjs'

const MIN = 60_000
// B1685's case, X279: since 2026-12-03 19:49, its last checkpoint 2026-12-05 15:03, Worker 5 working on it
const CHECKPOINT_AT = new Date(2026, 11, 5, 15, 3).getTime()
const SINCE = new Date(2026, 11, 3, 19, 49).getTime()
const NOW = CHECKPOINT_AT + 4 * 60 * MIN
const ago = minutes => NOW - minutes * MIN

const item = (head, sections = {}) => ({ head: new Map(Object.entries(head)), sections: new Map(Object.entries(sections)) })
const step = (id, state, more = {}) => item({ Id: id, Kind: 'step', Title: `Step ${id} of the orchard`, State: state, Since: stamp(SINCE), Owner: 'Worker 5', ...more })
const items = (...all) => new Map(all.map(one => [one.head.get('Id'), one]))
const lane = (name, more = {}) => ({ name, isMain: false, isLeftover: false, state: 'working', isRunning: true, queue: [], compaction: null, task: null, ...more })
const checkpoint = (commit, next, ms) => `${commit} · ${next} · ${stamp(ms)}:00`

const B1685 = (more = {}, checkpointMs = CHECKPOINT_AT) => step('B1685', 'in progress', { Checkpoint: checkpoint('d70a20dc', 'wait for the game\'s slow tier to name d70a20dc', checkpointMs), ...more })

const view = (store, more = {}) => buildView({
  state: {
    chats: [lane('Lead', { isMain: true }), lane('Worker 5', more.lane ?? {}), ...(more.others ?? [])], chatPrefix: more.prefix ?? '',
    pause: more.pause ?? null, today: more.today ?? [], gaps: more.gaps ?? [], limits: more.limits ?? {},
  },
  items: store, outbox: more.outbox ?? [], settings: more.settings ?? {}, testQueue: more.testQueue ?? null, now: more.now ?? NOW,
})
const rule = REPAIR_RULES.find(one => one.id === 'quiet-holder')
const check = board => rule.check(board, { seen: new Map(), observed: [] })
/** The word the board has typed for a finding (its outbox record, as the loop's wake leaves it). */
const sent = (finding, at) => ({ id: 'w1', command: 'wake', to: 'Worker 5', about: finding.fix.id, syncKey: finding.key, at, state: 'delivered' })

test('the rule is in the repair table, and the module loads alone (repair.mjs imports watch.mjs, watch.mjs imports repair.mjs)', () => {
  assert.equal(rule?.kind, 'repair')
  assert.equal(rule.countsBy, undefined, 'counted by its step: three words in a day to one step are a repeat the Supervisor should see')
  assert.equal(typeof checkpointLate, 'function')
})

test('X279: B1685, 4 h after its checkpoint, Worker 5 working: one word to Worker 5 with B1685\'s words, key with the case\'s checkpoint', () => {
  const found = check(view(items(B1685())))
  assert.equal(found.length, 1)
  assert.equal(found[0].rule, 'quiet-holder')
  assert.equal(found[0].subject, 'B1685')
  assert.equal(found[0].key, `quiet-holder B1685 ${stamp(CHECKPOINT_AT)}`)
  assert.deepEqual(found[0].fix, { do: 'wake', chat: 'Worker 5', id: 'B1685', text: quietHolderWords('B1685', { quiet: 4 * 60 * MIN, since: CHECKPOINT_AT, checkpoint: {}, waited: null, queueSeen: null }, NOW), quiet: true })
  assert.match(found[0].fix.text, /^B1685: no checkpoint for 4 h 0 min while you work on this step\. Write one now \(work step\) with what you do\./)
  assert.match(found[0].fix.text, /Don't hold the step for a wait the board can't see \(a run you didn't start, a time\): start that run yourself with B1685 in its label, or report what you have and say what is pending\. A wait on a chat or a step: work block\.$/)
})

test('the words: one function, the step\'s id in both forms, the "yet" form with no checkpoint at all', () => {
  const late = (more = {}) => ({ quiet: 125 * MIN, since: NOW - 125 * MIN, checkpoint: {}, waited: null, queueSeen: null, ...more })
  assert.match(quietHolderWords('B7', late(), NOW), /^B7: no checkpoint for 2 h 5 min while you work on this step\. Write one now/)
  assert.match(quietHolderWords('B7', late({ checkpoint: null }), NOW), /^B7: no checkpoint yet after 2 h 5 min at work\. Write one now/)
  assert.match(quietHolderWords('B7', late(), NOW), /with B7 in its label/)
})

test('no checkpoint at all: the "yet" words, and one word', () => {
  const store = items(step('B1685', 'in progress', { Since: stamp(ago(150)) }))
  const found = check(view(store))
  assert.equal(found.length, 1)
  assert.equal(found[0].key, `quiet-holder B1685 ${stamp(ago(150))}`)
  assert.match(found[0].fix.text, /^B1685: no checkpoint yet after 2 h 30 min at work\./)
})

test('B1685\'s real case from its records: just over 2 h of work after the checkpoint wakes Worker 5, just under does not', () => {
  const at = minutes => view(items(B1685()), { now: CHECKPOINT_AT + minutes * MIN })
  assert.deepEqual(check(at(119)), [], '119 min')
  const over = check(at(121))
  assert.equal(over.length, 1, '121 min')
  assert.equal(over[0].fix.chat, 'Worker 5')
  assert.match(over[0].fix.text, /^B1685: no checkpoint for 2 h 1 min while you work on this step/)
})

test('a second pass within 10 min says "woken"; later, nothing more (no other way)', () => {
  const [first] = check(view(items(B1685())))
  const wokeAt = NOW - 4 * MIN
  const soon = check(view(items(B1685()), { outbox: [sent(first, wokeAt)] }))
  assert.equal(soon.length, 1)
  assert.deepEqual(soon[0].fix, { do: 'woken', at: wokeAt })
  const later = check(view(items(B1685()), { outbox: [sent(first, NOW - 11 * MIN)] }))
  assert.deepEqual(later, [], 'past 10 min the word is not typed again: no note to Main either')
})

test('a newer checkpoint that went quiet is a new case: one new word with a key of its own', () => {
  const [first] = check(view(items(B1685())))
  const newer = ago(130)
  const again = check(view(items(B1685({}, newer)), { outbox: [sent(first, ago(150))] }))
  assert.equal(again.length, 1)
  assert.equal(again[0].fix.do, 'wake')
  assert.equal(again[0].key, `quiet-holder B1685 ${stamp(newer)}`)
  assert.notEqual(again[0].key, first.key)
})

test('a QA task\'s holder is woken like any step\'s', () => {
  const qa = step('B1700', 'in progress', { Title: 'Quality Assurance: B1685 a step', Checks: 'B1685', Checkpoint: checkpoint('none', 'check B1685', ago(130)) })
  const found = check(view(items(qa)))
  assert.deepEqual(found.map(one => [one.subject, one.fix.chat]), [['B1700', 'Worker 5']])
})

test('the chat is named as the list names it (with its prefix)', () => {
  const board = buildView({
    state: { chats: [lane('Game - Main', { isMain: true }), lane('Game - Worker 5')], chatPrefix: 'Game - ', pause: null, today: [], gaps: [], limits: {} },
    items: items(B1685()), settings: {}, now: NOW,
  })
  assert.equal(check(board)[0].fix.chat, 'Game - Worker 5')
})

// Every excuse of the stale-checkpoint rule holds: no word where the Supervisor's rule names nothing.
test('no word while the person pauses, and none while a limit is full', () => {
  assert.equal(check(view(items(B1685()))).length, 1, 'the guard: this view names it')
  assert.deepEqual(check(view(items(B1685()), { pause: { state: 'pausing', since: ago(200) } })), [])
  assert.deepEqual(check(view(items(B1685()), { limits: { fiveHour: { used: 100, level: 'full', at: ago(1) } } })), [])
  assert.deepEqual(check(view(items(B1685()), { limits: { week: { used: 100, level: 'full', at: ago(1) } } })), [])
})

test('no word to a holder that does not work: suspended for the limit, stopped, off', () => {
  for (const holder of [{ state: 'suspended', suspended: { by: 'note', limit: 'fiveHour', since: ago(120) } }, { state: 'interrupted' }, { state: 'off', isRunning: false }, { state: 'free' }]) {
    assert.deepEqual(check(view(items(B1685()), { lane: holder })), [], JSON.stringify(holder))
  }
})

test('no word while the holder\'s own run waits or runs in the test queue (its folder), and one for another folder\'s', () => {
  const ticket = cwd => ({ testQueue: { runs: [{ cwd, label: 'test', state: 'waiting', since: ago(100), ahead: 1 }], seen: new Map() } })
  assert.deepEqual(check(view(items(B1685()), ticket('C:\\Work\\project-b1685'))), [])
  assert.equal(check(view(items(B1685()), ticket('C:\\Work\\project-b1999'))).length, 1)
})

test('no word while a recorded wait on a chat stands; a field without its time is no wait', () => {
  const waits = minutes => `chat 1 · its go to land · ${stamp(ago(minutes))}`
  assert.deepEqual(check(view(items(B1685({ 'Waits on': waits(30) })))), [])
  assert.equal(check(view(items(B1685({ 'Waits on': 'chat 1 · its go to land · not a time' })))).length, 1, 'a field without its time is no wait')
})

test('no word while the step is blocked by a step not done or dropped', () => {
  const blocker = state => step('B1535', state, { Owner: 'Worker 6' })
  assert.deepEqual(check(view(items(B1685({ 'Blocked by': 'B1535' }), blocker('in progress')))), [])
  assert.deepEqual(check(view(items(B1685({ 'Blocked by': '-' }), blocker('in progress')))).map(one => one.subject), ['B1685'])
})

test('no word to a chat whose Workers mod is gone (wakeOr)', () => {
  assert.deepEqual(check(view(items(B1685()), { lane: { modGone: { at: ago(30) } } })), [])
})

test('a step not in progress, a main chat\'s step with no worker lane, and a young step are quiet', () => {
  for (const state of ['review', 'taken', 'queued', 'waiting on you', 'done']) assert.deepEqual(check(view(items(B1685({ State: state })))), [], state)
  assert.deepEqual(check(view(items(B1685({ Owner: 'Nobody' })))), [])
  assert.deepEqual(check(view(items(step('B1685', 'in progress', { Since: stamp(ago(60)) })))), [])
})

test('the incident stays the Supervisor\'s: the rule files no note to Main, and the stale-checkpoint rule\'s finding is unchanged', async () => {
  const board = view(items(B1685()))
  const found = check(board)
  assert.equal(found[0].fix.do, 'wake')
  assert.notEqual(found[0].fix.do, 'send')
  assert.notEqual(found[0].fix.do, 'main')
  const stale = WATCH_RULES.find(one => one.id === 'stale-checkpoint').check(board, { seen: new Map(), observed: [] })
  assert.deepEqual(stale.map(one => [one.rule, one.key, one.subject]), [['stale-checkpoint', 'stale-checkpoint B1685', 'B1685']], 'the incident is still filed as before')
  // the loop: the wake that went is a "Woke" row; a wake that could not be written files no note (quiet)
  const woken = []
  const done = await applySync(found, { wake: async word => { woken.push(word); return { id: 'w1' } } })
  assert.deepEqual(done.rows.map(one => one.status), ['Woke'])
  assert.deepEqual(woken.map(word => [word.chat, word.id, word.key]), [['Worker 5', 'B1685', found[0].key]])
  assert.deepEqual(done.note, [])
  const failed = await applySync(found, { wake: async () => { throw new Error('EBUSY') } })
  assert.deepEqual(failed.note, [], 'a write that failed is no note to Main: the next look sends the word again')
  assert.equal(failed.rows[0].status, 'For Main')
})

// Chat 1's review of 942fce2c.
test('review 2: a word that closed as dropped, expired or failed never arrived: it goes once more under "<key> again", then no more', () => {
  const [first] = check(view(items(B1685())))
  for (const state of ['dropped', 'expired', 'failed']) {
    const again = check(view(items(B1685()), { outbox: [{ ...sent(first, NOW - 40 * MIN), state }] }))
    assert.equal(again.length, 1, state)
    assert.equal(again[0].fix.do, 'wake', state)
    assert.equal(again[0].key, `${first.key} again`, state)
    const twice = check(view(items(B1685()), { outbox: [{ ...sent(first, NOW - 40 * MIN), state }, { ...sent(again[0], NOW - 20 * MIN), state }] }))
    assert.deepEqual(twice, [], `${state}: two tries at most`)
  }
  // the second word waits or arrived: the 10 minutes of wakeOr apply to it
  const second = { ...sent({ key: `${first.key} again`, fix: { id: 'B1685' } }, NOW - 4 * MIN), state: 'waiting' }
  const soon = check(view(items(B1685()), { outbox: [{ ...sent(first, NOW - 40 * MIN), state: 'dropped' }, second] }))
  assert.deepEqual(soon.map(one => one.fix.do), ['woken'])
  // a word that arrived (delivered) or waits is no lost word
  assert.deepEqual(check(view(items(B1685()), { outbox: [{ ...sent(first, NOW - 40 * MIN), state: 'delivered' }] })), [])
  // a failed word that went again as a copy: the copy stands for it, under the same key
  const copy = { ...sent(first, NOW - 3 * MIN), id: 'w2', state: 'waiting' }
  assert.deepEqual(check(view(items(B1685()), { outbox: [{ ...sent(first, NOW - 40 * MIN), state: 'failed', retriedAs: 'w2' }, copy] })).map(one => one.fix.do), ['woken'])
})

test('review 3: after a wait ran out the words name it and the checkpoint own age, and ask for a checkpoint or a report, never a block', () => {
  // a wait on chat 1 recorded 3 h 30 min ago, past its 90 min limit: the quiet time counts from the limit's end
  const onChat = view(items(B1685({ 'Waits on': `chat 1 · its go to land · ${stamp(ago(210))}` })), { now: NOW + 10 * MIN })
  const found = check(onChat)
  assert.equal(found.length, 1)
  assert.match(found[0].fix.text, /^B1685: waits on chat 1 \(its go to land\) since \d\d:\d\d, past its limit at \d\d:\d\d, and its last checkpoint is 4 h 10 min old\. Write a checkpoint now \(work step\) with what you do, or report what you have and say what is pending\.$/)
  assert.doesNotMatch(found[0].fix.text, /work block/)
  // the worker's own test run that left the test queue 130 min ago
  const left = view(items(B1685()), { testQueue: { runs: [], seen: new Map([[folderKey('C:\\Work\\project-b1685'), ago(130)]]) } })
  const gone = check(left)
  assert.equal(gone.length, 1)
  assert.match(gone[0].fix.text, /^B1685: its test run left the test queue at \d\d:\d\d, and its last checkpoint is 4 h 0 min old\. Write a checkpoint now/)
  // the plain words stay for a case with no wait behind it
  assert.match(check(view(items(B1685())))[0].fix.text, /work block\.$/)
})

test('review 4: no word while the holder card names another step; one when it names this step or none', () => {
  assert.deepEqual(check(view(items(B1685()), { lane: { task: { stepId: 'B1700' } } })), [])
  assert.equal(check(view(items(B1685()), { lane: { task: { stepId: 'B1685' } } })).length, 1)
  assert.equal(check(view(items(B1685()), { lane: { task: null } })).length, 1)
})

test('review 7: the description of the rule takes its time from the settings', () => {
  assert.match(rule.says, new RegExp(`${SUPERVISOR_DEFAULTS.checkpointMinutes} minutes`))
  assert.doesNotMatch(rule.says, /2 hours/)
})

test('clean-up 2 (B1785 point 6): the docs quote quietHolderWords as it is: DESIGN.md the whole line, roles/worker.md its opening', async () => {
  const { readFile } = await import('node:fs/promises')
  const flat = text => text.replace(/\s+/g, ' ')
  const doc = async path => flat(await readFile(new URL(path, import.meta.url), 'utf8'))
  // The words with the docs' place-holders for the id and the time.
  const wordsOf = (id, checkpoint) => quietHolderWords(id, { checkpoint, quiet: 3 * 60 * MIN, since: SINCE, waited: null, queueSeen: null }, NOW)
    .replace(/ for 3 h 0 min | after 3 h 0 min /, found => found.replace('3 h 0 min', '<time>'))
  const quiet = wordsOf('<id>', 'a checkpoint')
  assert.match(quiet, /^<id>: no checkpoint for <time> while you work on this step\. .*work block\.$/)
  const design = await doc('../../DESIGN.md')
  assert.ok(design.includes(`"${quiet}"`), quiet)
  const first = wordsOf('<id>', null)
  assert.ok(design.includes(`"${first.slice(0, first.indexOf(' Write one now'))}"`), first)
  const worker = await doc('../../roles/worker.md')
  const line = wordsOf('B<n>', 'a checkpoint')
  const opening = line.slice(0, line.indexOf(' (a run'))
  assert.ok(worker.includes(`"${opening} ..."`), opening)
})
