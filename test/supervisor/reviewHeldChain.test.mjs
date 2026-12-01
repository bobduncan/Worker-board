// B1693 (X274, seen 114 times since 2026-11-29): a step in review (B1) behind its fix (B2), "Blocked by" B3, which the partner held in
// words for the person's word on purpose. B1615 read a refined blocker as a wait only when it was ready, at work or waiting for the
// person's ask, and B1295 read a hold in words as one only on the fix itself, in the focus goal and for 12 h; so review-held fired every
// sweep. Now a hold in words with its "held:" line is a wait on purpose anywhere in the chain, in every goal and for any time (the repair
// old-hold asks its setter every 48 running hours). Through buildView and the hand-out's real ready list. Made-up steps and words.

import assert from 'node:assert/strict'
import test from 'node:test'

import { healthSummary } from '../../src/supervisor/health.mjs'
import { WATCH_RULES } from '../../src/supervisor/rules/watch.mjs'
import { buildView } from '../../src/supervisor/view.mjs'
import { readyList } from '../../src/work/handOut.mjs'
import { stamp } from '../../src/work/migrate.mjs'

const MIN = 60_000
const H = 60 * MIN
const NOW = new Date(2026, 11, 1, 10, 30).getTime()
const ago = ms => stamp(NOW - ms)
const W = 'the person\'s word on whether it\'s still needed'
const LEAD = { name: 'Main', isMain: true, isLeftover: false, state: 'working', isRunning: true }
const BUILDER = { name: 'Worker 5', isMain: false, isLeftover: false, state: 'working', isRunning: true }
const GOALS = [{ id: 'G1', children: ['G2'] }, { id: 'G2', children: [] }, { id: 'G9', children: [] }]
const rule = WATCH_RULES.find(one => one.id === 'review-held')

const item = (head, sections = {}) => ({ head: new Map(Object.entries(head)), sections: new Map(Object.entries(sections)) })
const line = (ms, words = W, who = 'Advisor') => `- ${ago(ms)} ${who}: held: waits for ${words}`
const B4 = (head = {}) => item({ Id: 'B4', Kind: 'step', Title: 'Another trial', State: 'new', Goal: 'G1', Since: ago(H), ...head })

/** B1 in review, its check failed and made B2; B2 "Blocked by" B3 (or held itself); B3 held in words for an hour. */
function made(goal, changes = {}) {
  const all = [
    item({ Id: 'B1', Kind: 'step', Title: 'A map', State: 'review', Owner: 'Worker 5', Since: ago(60 * H), Goal: goal, Refined: 'ready' },
      { 'What we build': ['- a map'], History: [`- ${ago(60 * H)} server: check passed: merged`, `- ${ago(59 * H)} Checker: result check failed: 5 of 7 points pass; fix B2 for Worker 5`] }),
    item({ Id: 'B2', Kind: 'step', Title: 'Fix: a map', State: 'refined', Refined: 'ready', Since: ago(59 * H), 'Fix of': 'B1', Goal: goal, ...(changes.fixHold ? { 'Waits for': W } : { 'Blocked by': changes.blockedBy ?? 'B3' }) },
      { History: changes.fixHold ? [line(changes.fixHold)] : [] }),
    item({ Id: 'B3', Kind: 'step', Title: 'A trial', State: changes.state ?? 'refined', Refined: changes.refined ?? 'ready', Since: ago(59 * H), Goal: goal, ...(changes.words === null ? {} : { 'Waits for': changes.words ?? W }), ...(changes.also ? { 'Blocked by': changes.also } : {}) },
      { History: changes.lines ?? [line(H)] }),
    ...(changes.more ?? []),
  ]
  return new Map(all.map(one => [one.head.get('Id'), one]))
}

const viewOf = (items, { focus = 'G1', gaps = [], seen = null } = {}) => {
  const list = readyList(items, { now: NOW, focus, focusGoals: GOALS.find(one => one.id === focus)?.children ?? [] })
  const state = { chats: [LEAD, BUILDER], today: [], limits: {}, pause: null, chatPrefix: '', focus: focus === null ? null : { id: focus }, goals: { nodes: GOALS }, readyList: list, gaps }
  return buildView({ state, items, outbox: [], settings: {}, seen, now: NOW })
}
/** The watch has seen every key for `seenMs` (past reviewMinutes). */
const check = (items, { seenMs = 65 * MIN, ...more } = {}) => rule.check(viewOf(items, more), { seen: { get: () => NOW - seenMs }, observed: [] })
const cases = (items, more) => check(items, more).map(one => one.key)

test('X274, the real case: the fix\'s blocker held in words for an hour is no case, in the focus goal and outside it', () => {
  assert.deepEqual(cases(made('G1')), [])
  assert.deepEqual(cases(made('G2')), [])
  assert.deepEqual(cases(made('G9')), [])
  assert.deepEqual(cases(made('G9'), { focus: null }), [])
})

test('X209: the fix itself held in words is no case, for 13 h and for 200 h, in the focus goal and outside it', () => {
  for (const goal of ['G1', 'G9']) {
    assert.deepEqual(cases(made(goal, { fixHold: 13 * H }), { seenMs: 13 * H }), [], goal)
    assert.deepEqual(cases(made(goal, { fixHold: 200 * H }), { seenMs: 200 * H }), [], goal)
  }
})

test('a blocker held for 72 h and more is still no case (no limit: old-hold asks its setter instead)', () => {
  assert.deepEqual(cases(made('G1', { lines: [line(72 * H + MIN)] }), { seenMs: 72 * H }), [])
  assert.deepEqual(cases(made('G1', { lines: [line(300 * H)] }), { seenMs: 300 * H }), [])
  assert.deepEqual(cases(made('G1', { lines: [line(90 * H), `- ${ago(80 * H)} Main: no longer waits for: ${W}`, line(H)] })), [])
})

test('a new blocker held in words is no case; one without a hold stands still', () => {
  assert.deepEqual(cases(made('G1', { state: 'new', refined: 'open' })), [])
  assert.deepEqual(cases(made('G1', { state: 'new', refined: 'open', words: null })), ['review-held B1'])
})

test('a rethink hold with other words beside it is still the person\'s wait', () => {
  assert.deepEqual(cases(made('G1', { words: `the rethink of G1 "maps" (2026-11-30 10:00); ${W}` })), [])
})

test('these stay cases: a hold without its "held:" line; a blocker whose round is open, also held in words', () => {
  assert.deepEqual(cases(made('G1', { lines: [] })), ['review-held B1'])
  assert.deepEqual(cases(made('G1', { refined: 'open' })), ['review-held B1'])
  assert.deepEqual(cases(made('G1', { refined: 'open', lines: [line(H)] })), ['review-held B1'])
})

test('these stay cases: two blockers, one held in words, one that stands still; a held blocker also blocked by one that stands still; a loop', () => {
  assert.deepEqual(cases(made('G1', { blockedBy: 'B3, B4', more: [B4()] })), ['review-held B1'])
  assert.deepEqual(cases(made('G1', { also: 'B4', more: [B4()] })), ['review-held B1'])
  assert.deepEqual(cases(made('G1', { words: null, also: 'B2' })), ['review-held B1'])
  // Both blockers held in words: no case.
  assert.deepEqual(cases(made('G1', { blockedBy: 'B3, B4', more: [B4({ 'Waits for': 'a date' }, )].map(one => { one.sections.set('History', [line(H, 'a date')]); return one }) })), [])
})

test('part 4: a case names what holds each blocker, its own held why or its state', () => {
  const [found] = check(made('G1', { blockedBy: 'B3, B4', more: [B4()] }))
  assert.match(found.evidence, /blocked by B3 \(refined\), B4 \(new\); B3 held: waits for: the person's word on whether it's still needed; B4: new$/)
  // A new blocker with words but no "held:" line: its state and its words.
  const [other] = check(made('G1', { blockedBy: 'B3, B4', more: [B4({ 'Waits for': 'a date' })] }))
  assert.match(other.evidence, /; B4: new, waits for: a date$/)
  // A blocker whose round is open: its own held why from the ready list.
  const [open] = check(made('G1', { refined: 'open' }))
  assert.match(open.evidence, /; B3 held: its refine is not ready$/)
  // The key stays as it was.
  assert.equal(found.key, 'review-held B1')
})

test('the health summary counts such a chain as held, and does not call it late', () => {
  // The supervisor's memory has seen the hold for 2 h.
  const seen = new Map([['review-held B2 blocked by B3 (refined)', NOW - 2 * H]])
  const lines = items => healthSummary(viewOf(items, { seen }), NOW).split('\n').filter(one => /B1 review|in review:/.test(one))
  const quiet = lines(made('G9'))
  assert.equal(quiet.length, 2, quiet.join('\n'))
  assert.match(quiet.join('\n'), /1 behind a fix the ready list holds/)
  for (const one of quiet) assert.doesNotMatch(one, /^- !/, one)
  // The control: without its "held:" line both lines carry the "!".
  for (const one of lines(made('G9', { lines: [] }))) assert.match(one, /^- ! /, one)
})

test('chat 1\'s review, point 3: a new blocker held in words does not hide its own block by a step that stands still, nor a loop', () => {
  const held = { state: 'new', refined: 'open' }
  // B3 new and held in words, also blocked by B4: new without a hold (stands still), or held in words too (moves), or a loop with B2.
  assert.deepEqual(cases(made('G1', { ...held, also: 'B4', more: [B4()] })), ['review-held B1'])
  const moving = B4({ 'Waits for': 'a date' })
  moving.sections.set('History', [line(H, 'a date')])
  assert.deepEqual(cases(made('G1', { ...held, also: 'B4', more: [moving] })), [])
  assert.deepEqual(cases(made('G1', { ...held, also: 'B2' })), ['review-held B1'])
  // A blocker done or dropped no longer counts.
  assert.deepEqual(cases(made('G1', { ...held, also: 'B4', more: [B4({ State: 'done' })] })), [])
})
