// B1295, the fix of X209 (it fired 15 times, closed once as no fault and came back): a step in review (B1159) behind its fix
// (B1288, the focus goal's), which the partner held in words on purpose ("waits for: the person's pick on the rethink ...", then
// "the smaller, leaner Bat landing first ..."), read as stuck every hour. A hold in words on a fix of the focus goal (or a goal
// under it) is a wait on purpose: the rule none-ready already takes it to the partner and Main whenever a worker is free, so
// review-held says nothing. Outside the focus, and for any other hold (a block, ...), review-held fires as before. The health
// summary still counts the chain as held. The live shape, with made-up words; no word names a project.
// B1693 (X274) changed two of B1295's rules: a hold in words with its "held:" line is a wait on purpose in EVERY goal (outside the focus
// it was a case) and for ANY time (past 12 h in the focus it was a case); the repair old-hold asks its setter every 48 running hours. A
// hold in words without its "held:" line still is a case. The cases below now carry the real "Waits for" and "held:" line.

import assert from 'node:assert/strict'
import test from 'node:test'

import { buildView } from '../../src/supervisor/view.mjs'
import { healthSummary } from '../../src/supervisor/health.mjs'
import { WATCH_RULES, reviewLateOf } from '../../src/supervisor/rules/watch.mjs'
import { reviewWaitOf } from '../../src/work/resultCheck.mjs'
import { stamp } from '../../src/work/migrate.mjs'

const MIN = 60_000
const NOW = new Date(2026, 10, 21, 10, 0).getTime()
const ago = minutes => NOW - minutes * MIN

const item = (head, sections = {}) => ({ head: new Map(Object.entries(head)), sections: new Map(Object.entries(sections)) })
const items = (...all) => new Map(all.map(one => [one.head.get('Id'), one]))
const passed = minutes => `- ${stamp(ago(minutes))} server: check passed: merged`
const failed = (minutes, fix) => `- ${stamp(ago(minutes))} Checker: result check failed: 5 of 7 points pass; fix ${fix} for Painter`

/** The partner's words, as `work block on=` writes them into "Waits for". */
const SAID = 'the smaller, leaner unit landing first, then the family look'
/**
 * B1159 in review, its result check failed and made B1288; B1288 refined and ready, of `goal`. B1693: held in words as `work block` writes
 * it, "Waits for" and its "held:" line `heldAgo` minutes ago (null: the "Waits for" alone, with no line).
 */
const store = (goal, heldAgo = 85) => items(
  item({ Id: 'B1159', Kind: 'step', Title: 'Step B1159', State: 'review', Owner: 'Painter', Since: stamp(ago(600)), Goal: goal },
    { 'What we build': ['- a family of units'], History: [passed(600), failed(590, 'B1288')] }),
  item({ Id: 'B1288', Kind: 'step', Title: 'Fix: the family', State: 'refined', Refined: 'ready', Since: stamp(ago(590)), 'Fix of': 'B1159', Goal: goal, 'Waits for': SAID },
    { History: heldAgo === null ? [] : [`- ${stamp(ago(heldAgo))} Advisor: held: waits for ${SAID}`] }),
)
/** The partner's hold in words, as the ready list carries it (guards.mjs `readyHold`). */
const WORDS = `waits for: ${SAID}`
const BLOCKED = 'blocked by B5 (not in the store)'
/** G95 the focus, G96 a goal under it, G12 outside. */
const GOALS = [{ id: 'G95', children: ['G96'] }, { id: 'G96', children: [] }, { id: 'G12', children: [] }]

const LEAD = { name: 'Lead', isMain: true, isLeftover: false, state: 'working', isRunning: true }
const PAINTER = { name: 'Painter', isMain: false, isLeftover: false, state: 'working', isRunning: true }
const view = (goal, why, { focus = 'G95', seen = null, heldAgo = 85 } = {}) => buildView({
  state: {
    chats: [LEAD, PAINTER], today: [], limits: {}, pause: null, chatPrefix: '', focus: focus === null ? null : { id: focus }, goals: { nodes: GOALS },
    readyList: { ready: [], held: [{ id: 'B1288', why }] },
  },
  items: store(goal, heldAgo), outbox: [], settings: {}, seen, now: NOW,
})
/** The watch has seen the hold for 83 minutes, as live (held since 22:36, review-held at 23:39). */
const seenFor = why => new Map([[`review-held B1288 ${why.slice(0, 80)}`, ago(83)]])
const watch = (board, why) => WATCH_RULES.find(one => one.id === 'review-held').check(board, { seen: seenFor(why), observed: [] })

test('X209: a fix of the focus goal held in words for 83 min is no review-held case', () => {
  const board = view('G95', WORDS)
  assert.deepEqual(watch(board, WORDS), [])
  const wait = reviewWaitOf(board.items.get('B1159'), board.items, board.held, NOW, board.recaps)
  assert.equal(reviewLateOf(board, board.items.get('B1159'), wait, () => ago(83)).late, false)
})

test('X209: a goal under the focus goal reads the same', () => {
  assert.deepEqual(watch(view('G96', WORDS), WORDS), [])
})

test('B1693 (an old rule changes): the same hold in words on a fix outside the focus goal is no case either; before B1693 it was', () => {
  assert.deepEqual(watch(view('G12', WORDS), WORDS), [])
  // With no focus goal at all: no case either.
  assert.deepEqual(watch(view('G95', WORDS, { focus: null }), WORDS), [])
})

test('B1693: a hold in words without its "held:" line is still a case at 60 min, in the focus goal or outside it', () => {
  for (const goal of ['G95', 'G12']) {
    const found = watch(view(goal, WORDS, { heldAgo: null }), WORDS)
    assert.deepEqual(found.map(one => [one.rule, one.key]), [['review-held', 'review-held B1159']], goal)
    assert.match(found[0].text, /B1159 in review behind its fix B1288, held 83 min: waits for: the smaller/)
  }
})

test('X209: a block on a fix of the focus goal stays a case: only the hold in words is a wait on purpose', () => {
  assert.equal(watch(view('G95', BLOCKED), BLOCKED).length, 1)
})

test('X209: under 60 min a hold in words without its line is no case yet', () => {
  const board = view('G12', WORDS, { heldAgo: null })
  const found = WATCH_RULES.find(one => one.id === 'review-held').check(board, { seen: new Map([[`review-held B1288 ${WORDS.slice(0, 80)}`, ago(30)]]), observed: [] })
  assert.deepEqual(found, [])
})

test('X209: the health summary still counts the chain as held, and does not call it late', () => {
  const lines = board => healthSummary(board, NOW).split('\n').filter(line => /B1159 review|in review:/.test(line))
  const quiet = lines(view('G95', WORDS, { seen: seenFor(WORDS) }))
  assert.equal(quiet.length, 2, quiet.join('\n'))
  assert.match(quiet.join('\n'), /1 behind a fix the ready list holds/)
  for (const line of quiet) assert.doesNotMatch(line, /^- !/, line)
  // B1693: outside the focus the same (before B1693 both lines carried the "!" there).
  for (const line of lines(view('G12', WORDS, { seen: seenFor(WORDS) }))) assert.doesNotMatch(line, /^- !/, line)
  // The control: without its "held:" line both lines carry the "!".
  for (const line of lines(view('G12', WORDS, { seen: seenFor(WORDS), heldAgo: null }))) assert.match(line, /^- ! /, line)
})

test('B1693 (an old rule changes): the hold in words stays quiet past 12 h, in or outside the focus; before B1693 it was a case again', () => {
  const seenAt = minutes => new Map([[`review-held B1288 ${WORDS.slice(0, 80)}`, ago(minutes)]])
  const check = (minutes, goal = 'G95') => WATCH_RULES.find(one => one.id === 'review-held').check(view(goal, WORDS, { heldAgo: minutes + 2 }), { seen: seenAt(minutes), observed: [] })
  for (const goal of ['G95', 'G12']) {
    assert.deepEqual(check(12 * 60, goal), [])
    assert.deepEqual(check(12 * 60 + 1, goal), [])
    assert.deepEqual(check(13 * 60, goal), [])
    assert.deepEqual(check(200 * 60, goal), [])
  }
  // With no cap nothing times it: reviewLateOf keeps no key for it (before B1693 it kept one, to count on to the 12 h).
  const board = view('G12', WORDS, { heldAgo: 2000 })
  const wait = reviewWaitOf(board.items.get('B1159'), board.items, board.held, NOW, board.recaps)
  assert.deepEqual(reviewLateOf(board, board.items.get('B1159'), wait, () => ago(1990)), { late: false, key: null, ms: 0, words: [] })
})
