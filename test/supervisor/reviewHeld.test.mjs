// B656, the fix of X8 when it came back: 16 steps in review, most of them links of chains of fixes at work (by design),
// one behind a fix the board did not hand out (its step waited in review behind a refined fix the ready list held) while
// its line said only "waits for its fix". A step in review whose chain of fixes ends in a held fix says so and why; the
// watch rule `review-held` names one such chain once; a chain whose fix is at work is no case, however deep; the health
// summary counts chains, not steps. Made-up items; no word names a project.

import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { parseGoals } from '../../src/goals.mjs'
import { buildView } from '../../src/supervisor/view.mjs'
import { healthSummary } from '../../src/supervisor/health.mjs'
import { WATCH_RULES } from '../../src/supervisor/rules/watch.mjs'
import { CHOICE_WHY } from '../../src/work/handOut.mjs'
import { openFixChain, reviewWaitOf } from '../../src/work/resultCheck.mjs'
import { stamp } from '../../src/work/migrate.mjs'
import { workApi } from '../../src/work/api.mjs'
import { reviewWaitOfStep } from '../../src/work/read.mjs'
import { writeStore } from '../../src/work/store.mjs'

const MIN = 60_000
const NOW = new Date(2026, 9, 25, 20, 30).getTime()
const ago = minutes => NOW - minutes * MIN

const item = (head, sections = {}) => ({ head: new Map(Object.entries(head)), sections: new Map(Object.entries(sections)) })
const items = (...all) => new Map(all.map(one => [one.head.get('Id'), one]))
const passed = minutes => `- ${stamp(ago(minutes))} server: check passed: merged`
const failed = (minutes, fix) => `- ${stamp(ago(minutes))} Checker: result check failed: 5 of 7 points pass; fix ${fix} for Painter`
/** A step in review whose board check passed and whose result check failed and made the fix `fix`. */
const reviewed = (id, minutes, fix, head = {}) => item(
  { Id: id, Kind: 'step', Title: `Step ${id}`, State: 'review', Owner: 'Painter', Since: stamp(ago(minutes)), ...head },
  { 'What we build': ['- a lamp at every bench'], History: [passed(minutes), ...(fix === null ? [] : [failed(minutes - 5, fix)])] },
)
const fixStep = (id, of, state, minutes, head = {}) => item({ Id: id, Kind: 'step', Title: `Fix: ${of}`, State: state, Owner: 'Painter', Since: stamp(ago(minutes)), 'Fix of': of, ...head })

/** B603 behind its fix B614: refined 80 min ago, outside the focus goal, so the ready list holds it. */
const HELD_STORE = items(reviewed('B603', 120, 'B614'), fixStep('B614', 'B603', 'refined', 80, { Refined: 'ready' }))
const HELD = [{ id: 'B614', why: CHOICE_WHY, choice: true }]
/** B617 to B655: each check failed and made the next its fix; the last is in progress. A chain at work. */
const AT_WORK = items(
  reviewed('B617', 250, 'B631'),
  reviewed('B631', 200, 'B641', { 'Fix of': 'B617' }),
  reviewed('B641', 150, 'B655', { 'Fix of': 'B631' }),
  fixStep('B655', 'B641', 'in progress', 100),
)

const LEAD = { name: 'Lead', isMain: true, isLeftover: false, state: 'working', isRunning: true }
const PAINTER = { name: 'Painter', isMain: false, isLeftover: false, state: 'working', isRunning: true }
const view = (store, held, more = {}) => buildView({
  state: { chats: [LEAD, PAINTER], today: [], limits: {}, pause: more.pause ?? null, chatPrefix: '', ...(held === undefined ? {} : { readyList: { ready: [], held } }) },
  items: store, outbox: [], settings: more.settings ?? {}, seen: more.seen ?? null, now: NOW,
})
const watch = (board, seen = new Map()) => WATCH_RULES.find(one => one.id === 'review-held').check(board, { seen, observed: [] })

test('reviewWaitOf: a fix the ready list holds says so and why; without the list, as before', () => {
  const wait = reviewWaitOf(HELD_STORE.get('B603'), HELD_STORE, HELD)
  assert.equal(wait.text, 'waits for its fix B614, held: outside the focus goal')
  assert.deepEqual([wait.kind, wait.fix, wait.end, wait.chain, wait.held], ['fix', 'B614', 'B614', ['B614'], CHOICE_WHY])
  // The list as a Map reads the same; a why of another kind stands whole.
  assert.equal(reviewWaitOf(HELD_STORE.get('B603'), HELD_STORE, new Map([['B614', 'waits for the answer to Q408']])).text, 'waits for its fix B614, held: waits for the answer to Q408')
  // No list, or the list does not hold it: the line of B543.
  assert.equal(reviewWaitOf(HELD_STORE.get('B603'), HELD_STORE).text, 'waits for its fix B614')
  assert.equal(reviewWaitOf(HELD_STORE.get('B603'), HELD_STORE, []).held, null)
  // A fix at work is never held, whatever a stale list says.
  const queued = items(reviewed('B603', 120, 'B614'), fixStep('B614', 'B603', 'queued', 80))
  assert.equal(reviewWaitOf(queued.get('B603'), queued, HELD).text, 'waits for its fix B614')
})

test('openFixChain: the open fixes followed down; a held fix at the end of a deep chain names the chain', () => {
  assert.deepEqual(openFixChain('B617', AT_WORK), ['B631', 'B641', 'B655'])
  assert.deepEqual(openFixChain('B655', AT_WORK), [])
  assert.deepEqual(['B617', 'B631', 'B641'].map(id => reviewWaitOf(AT_WORK.get(id), AT_WORK, HELD).text),
    ['waits for its fix B631', 'waits for its fix B641', 'waits for its fix B655'])
  const deep = items(reviewed('B7', 200, 'B8'), reviewed('B8', 150, 'B9', { 'Fix of': 'B7' }), fixStep('B9', 'B8', 'refined', 90, { Refined: 'ready' }))
  const why = [{ id: 'B9', why: 'blocked by B5 (in progress)' }]
  assert.equal(reviewWaitOf(deep.get('B7'), deep, why).text, 'waits for its fix B8, whose fix B9 is held: blocked by B5 (in progress)')
  assert.equal(reviewWaitOf(deep.get('B8'), deep, why).text, 'waits for its fix B9, held: blocked by B5 (in progress)')
  // A loop of fixes ends the chain.
  const loop = items(reviewed('B1', 90, 'B2'), reviewed('B2', 60, 'B1', { 'Fix of': 'B1' }))
  assert.deepEqual(openFixChain('B1', loop), ['B2'])
})

test('review-held: a chain behind a held fix for over the review minutes is one case; a chain at work is none', () => {
  // The board has seen the hold for 80 min (its why in the key): one case, however long ago the fix moved to refined.
  const key = `review-held B614 ${CHOICE_WHY}`
  const found = watch(view(HELD_STORE, HELD), new Map([[key, ago(80)]]))
  // Signals change 6 (Addendum 2): the incident's key is the rule and the chain's first step; the why stays in the watch's key.
  assert.deepEqual(found.map(one => [one.rule, one.key, one.subject]), [['review-held', 'review-held B603', 'B603']])
  assert.equal(found[0].text, `B603 in review behind its fix B614, held 80 min: ${CHOICE_WHY}`)
  assert.match(found[0].evidence, /^the chain B603 → B614; the ready list has held B614 since \d\d:\d\d: outside the focus goal/)
  // Under the review minutes, no ready list in the view, the person's pause: nothing.
  assert.deepEqual(watch(view(HELD_STORE, HELD, { settings: { reviewMinutes: 90 } }), new Map([[key, ago(80)]])), [])
  assert.deepEqual(watch(view(HELD_STORE, undefined), new Map([[key, ago(80)]])), [])
  assert.deepEqual(watch(view(HELD_STORE, HELD, { pause: { state: 'pausing', since: stamp(ago(5)) } }), new Map([[key, ago(80)]])), [])
  // B617 to B655, the fix in progress: none, however deep.
  assert.deepEqual(watch(view(AT_WORK, HELD)), [])
  // A deep chain behind one held fix: one case, named by its first step.
  const deep = items(reviewed('B7', 200, 'B8'), reviewed('B8', 150, 'B9', { 'Fix of': 'B7' }), fixStep('B9', 'B8', 'refined', 90, { Refined: 'ready' }))
  const why = 'blocked by B5 (in progress)'
  const deepFound = watch(view(deep, [{ id: 'B9', why }]), new Map([[`review-held B9 ${why}`, ago(90)]]))
  assert.deepEqual(deepFound.map(one => [one.key, one.subject]), [['review-held B7', 'B7']])
  assert.match(deepFound[0].evidence, /^the chain B7 → B8 → B9;/)
})

test('review-held (B660, X59): an open ask of the person is no case; the time counts from this hold, not from the Since of the fix', () => {
  // B603 behind B614, held for the answer to Q408 for 234 min: the ask is the person's already, so no case.
  const ASK = [{ id: 'B614', why: 'waits for the answer to Q408' }]
  assert.deepEqual(watch(view(HELD_STORE, ASK), new Map([['review-held B614 waits for the answer to Q408', ago(234)]])), [])
  assert.deepEqual(watch(view(HELD_STORE, [{ id: 'B614', why: 'waits for the answer to Q408, Q409' }]), new Map()), [])
  // The partner's part of a refine question (the answer is in, not folded in) is not the person's: a case.
  const FOLD = 'waits for the partner to fold in the answer to Q408'
  assert.equal(watch(view(HELD_STORE, [{ id: 'B614', why: FOLD }]), new Map([[`review-held B614 ${FOLD}`, ago(70)]])).length, 1)
  // Held outside the focus goal for over the review minutes: a case (the fix refined 80 min ago, seen for 70).
  assert.equal(watch(view(HELD_STORE, HELD), new Map([[`review-held B614 ${CHOICE_WHY}`, ago(70)]])).length, 1)
  // The fix moved to refined 80 min ago (the Since), but the board saw this hold 5 min ago (a blocker cleared before):
  // not held long enough. A rule that counts from the Since reads 80 min and is red here.
  assert.deepEqual(watch(view(HELD_STORE, HELD), new Map([[`review-held B614 ${CHOICE_WHY}`, ago(5)]])), [])
  assert.deepEqual(watch(view(HELD_STORE, HELD)), [])
  // A hold whose why changed counts from the change: seen 234 min under another why, 10 min under this one.
  const BLOCKED = 'blocked by B623 (in progress)'
  const changed = new Map([['review-held B614 waits for the answer to Q408', ago(234)], [`review-held B614 ${BLOCKED}`, ago(10)]])
  assert.deepEqual(watch(view(HELD_STORE, [{ id: 'B614', why: BLOCKED }]), changed), [])
  changed.set(`review-held B614 ${BLOCKED}`, ago(75))
  assert.equal(watch(view(HELD_STORE, [{ id: 'B614', why: BLOCKED }]), changed)[0].text, `B603 in review behind its fix B614, held 75 min: ${BLOCKED}`)
})

test('the health summary counts chains, not steps: one line per chain with its newest link', () => {
  const store = new Map([...HELD_STORE, ...AT_WORK])
  // B664: the hold counts from when the watch first saw it, as the rule review-held counts it (70 min ago here).
  const text = healthSummary(view(store, HELD, { seen: new Map([[`review-held B614 ${CHOICE_WHY.slice(0, 80)}`, ago(70)]]) }), NOW)
  assert.match(text, /- ! in review: 4 steps in 2 chains of fixes, 1 behind a fix the ready list holds/)
  assert.match(text, /- B617 review for 4 h 10 min, Painter \(waits for its fix B631; one chain, 3 in review: B617 → B631 → B641; newest link B655 in progress, Painter\)/)
  assert.match(text, /- ! B603 review for 2 h, Painter \(waits for its fix B614, held: outside the focus goal \(refined, Painter\)\)/)
  // The links of the chain have no line of their own.
  assert.doesNotMatch(text, /- B631 review/)
  assert.doesNotMatch(text, /- B641 review/)
  // B660: a fix held for the person's open ask is named, but not marked odd, however long it waits.
  const asked = items(reviewed('B603', 300, 'B614'), fixStep('B614', 'B603', 'refined', 280, { Refined: 'ready' }))
  const askedText = healthSummary(view(asked, [{ id: 'B614', why: 'waits for the answer to Q408' }]), NOW)
  assert.match(askedText, /- B603 review for 5 h, Painter \(waits for its fix B614, held: waits for the answer to Q408/)
  assert.doesNotMatch(askedText, /- ! B603/)
  // A chain whose newest link is in review itself says what that one waits for. 2026-10-31 (B689): the wait's own words say it
  // now ("which waits for its first check"), so the newest link's part of the line no longer says it a second time.
  const checking = items(reviewed('B622', 120, 'B638'), reviewed('B638', 60, null, { 'Fix of': 'B622' }))
  assert.match(healthSummary(view(checking, []), NOW), /- B622 review for 2 h, Painter \(waits for its fix B638, which waits for its first check; one chain, 2 in review: B622 → B638; newest link B638 review, Painter\)/)
})

test('the Backlog line and the work tool name the held fix', async t => {
  const work = { ok: true, items: HELD_STORE, activities: [{ name: 'Work', steps: ['B603', 'B614'] }] }
  assert.equal(reviewWaitOfStep(work, 'B603', HELD), 'waits for its fix B614, held: outside the focus goal')
  assert.equal(reviewWaitOfStep(work, 'B603'), 'waits for its fix B614')
  const dir = await mkdtemp(join(tmpdir(), 'b656-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeStore(dir, { items: HELD_STORE, activities: [{ name: 'Work', steps: ['B603', 'B614'] }] }, undefined, { now: NOW })
  const mine = await workApi({ action: 'next', chat: 'Painter' }, { dir, now: NOW, roleOf: () => 'person', readyHeld: HELD })
  assert.equal(mine.ok, true, mine.why)
  assert.match(mine.result.text, /- B603 review \(waits for its fix B614, held: outside the focus goal\): Step B603/)
  const listed = await workApi({ action: 'list', chat: 'Lead' }, { dir, now: NOW, roleOf: () => 'main', readyHeld: HELD })
  assert.match(listed.result.text, /^B603 · step · review \(waits for its fix B614, held: outside the focus goal\) · Painter/m)
})

// B1021 (X148): B923 → B953 → B972 → B991 → B1018, the ready list holds B1018 "blocked by B1014 (review)"; B1014 waits for its own
// fix B1020 (ready) while the 5-hour limit is full and nothing is handed out. A wait the board plans is no case; a chain that stands still is.
const BLOCKED = 'blocked by B1014 (review)'
const BLOCKED_KEY = `review-held B1018 ${BLOCKED}`
/** B923 behind B1018 (blocked by B1014), B1014 behind its fix B1020, in the state `fix` is in. */
const chainStore = (fixState, head = {}) => items(
  reviewed('B923', 300, 'B953'),
  reviewed('B953', 260, 'B1018', { 'Fix of': 'B923' }),
  reviewed('B1014', 200, 'B1020', { 'Fix of': 'B953' }),
  fixStep('B1018', 'B953', 'refined', 150, { Refined: 'ready', 'Blocked by': 'B1014' }),
  fixStep('B1020', 'B1014', fixState, 100, { Refined: 'ready', ...head }),
)
const BLOCK_HELD = [{ id: 'B1018', why: BLOCKED }]
const OVER_LONG = { fiveHour: { used: 0, at: ago(150), resetsAt: null, resetAt: ago(150), level: 'ok', stopAt: 95 } }
const FULL = { fiveHour: { used: 100, at: ago(100), resetsAt: ago(-50), resetAt: null, level: 'full', stopAt: 95 } }
const LIMIT_OVER = { fiveHour: { used: 0, at: ago(30), resetsAt: null, resetAt: ago(30), level: 'ok', stopAt: 95 } }
/** B1615: B1020 ready and not held stands in the ready list, as handOut.mjs `readyList` puts every refined step on one of its lists. */
const B1020_READY = [{ id: 'B1020', rank: 0 }]
const watchWith = (store, held, limits, seen, ready = []) => WATCH_RULES.find(one => one.id === 'review-held').check(
  buildView({ state: { chats: [LEAD, PAINTER], today: [], limits, pause: null, chatPrefix: '', readyList: { ready, held } }, items: store, outbox: [], settings: {}, seen: null, now: NOW }),
  { seen, observed: [] })

test('review-held (B1021, X148): a blocker whose own chain moves is a wait; a full limit is no time', () => {
  const seen = new Map([[BLOCKED_KEY, ago(240)]])
  // X148's shape with the limit full: no case, however long the board has seen the block.
  assert.deepEqual(watchWith(chainStore('refined'), BLOCK_HELD, FULL, seen), [])
  // The same after the reset, B1020 ready and not held: a moving chain, no case.
  assert.deepEqual(watchWith(chainStore('refined'), BLOCK_HELD, OVER_LONG, seen, B1020_READY), [])
  // B1020 itself held by the ready list for over the review minutes: the chain stands still, B923 fires (the limit's time left out).
  const stillHeld = [...BLOCK_HELD, { id: 'B1020', why: CHOICE_WHY }]
  assert.deepEqual(watchWith(chainStore('refined'), stillHeld, LIMIT_OVER, seen), []) // only 30 min since the reset
  const stillFound = watchWith(chainStore('refined'), stillHeld, OVER_LONG, seen)
  assert.deepEqual(stillFound.map(one => [one.key, one.subject]), [['review-held B923', 'B923']])
  // A blocker in progress is a wait; so is one queued for a worker.
  const working = items(reviewed('B923', 300, 'B953'), fixStep('B953', 'B923', 'refined', 150, { Refined: 'ready' }), fixStep('B1014', 'B953', 'in progress', 100))
  assert.deepEqual(watchWith(working, [{ id: 'B953', why: 'blocked by B1014 (in progress)' }], OVER_LONG, new Map([['review-held B953 blocked by B1014 (in progress)', ago(240)]])), [])
  // A blocker with no open fix and no worker (in review for its check) keeps the case.
  const checking = items(reviewed('B923', 300, 'B953'), fixStep('B953', 'B923', 'refined', 150, { Refined: 'ready' }), reviewed('B1014', 100, null))
  assert.equal(watchWith(checking, [{ id: 'B953', why: 'blocked by B1014 (review)' }], OVER_LONG, new Map([['review-held B953 blocked by B1014 (review)', ago(240)]])).length, 1)
  // A blocker whose last fix is not refined yet, late by open-fix (100 min old, no refine word), stands still too.
  const unrefined = chainStore('new')
  assert.equal(watchWith(unrefined, BLOCK_HELD, OVER_LONG, seen).length, 1)
})

test('review-held (B1779, X280): a chain ending in a fix not refined yet moves while open-fix finds that fix not late', () => {
  const seen = new Map([[BLOCKED_KEY, ago(240)]])
  const fresh = chainStore('new', { Since: stamp(ago(30)) })
  assert.deepEqual(watchWith(fresh, BLOCK_HELD, OVER_LONG, seen), [])
  // 100 min old, a refine word typed 10 min ago: not late yet.
  const board = buildView({ state: { chats: [LEAD, PAINTER], today: [], limits: OVER_LONG, pause: null, chatPrefix: '', readyList: { ready: [], held: BLOCK_HELD } }, items: chainStore('new'), outbox: [{ about: 'B1020', command: 'refine', at: ago(10), state: 'delivered' }], settings: {}, seen: null, now: NOW })
  assert.deepEqual(WATCH_RULES.find(one => one.id === 'review-held').check(board, { seen, observed: [] }), [])
})

// B1779, X280's real case: B400 behind its fix B1533, held "blocked by B1664 (review)"; B1664 behind B1765 behind the new fix
// B1775, which waits for the partner's refine and, through it, for the person's pick on G41's rebuild (Q986).
const x280Goals = parseGoals(['# Goals', 'Last id: G41', 'Focus: G41', '', '- [~] G41 Units at a glance', '  Done when: each unit reads', '  Part: Frames · 2 h · steps B1664', '  How agreed: 2026-10-24 08:00', ''].join(String.fromCharCode(10))).nodes
const x280Store = (ask, closedMinutes = null) => items(
  reviewed('B400', 400, 'B1533'),
  fixStep('B1533', 'B400', 'refined', 300, { Refined: 'ready', 'Blocked by': 'B1664' }),
  reviewed('B1664', 300, 'B1765', { Goal: 'G41' }),
  reviewed('B1765', 250, 'B1775', { 'Fix of': 'B1664' }),
  item({ Id: 'B1775', Kind: 'step', Title: 'Fix: the frames', State: 'new', Since: stamp(ago(200)), 'Fix of': 'B1765', Refined: 'open' }, { History: [`- ${stamp(ago(200))} Checker: made by the result check of B1765`] }),
  item({ Id: 'Q986', Kind: 'ask', Title: 'Rebuild G41: pick a way', State: ask, Of: 'G41' }, { History: closedMinutes === null ? [] : [`- ${stamp(ago(closedMinutes))} person: ${ask}`] }),
)
const X280_HELD = [{ id: 'B1533', why: 'blocked by B1664 (review)' }]
const x280View = (store, seen) => buildView({ state: { chats: [LEAD, PAINTER], today: [], limits: {}, pause: null, chatPrefix: '', readyList: { ready: [], held: X280_HELD }, goals: { nodes: x280Goals } }, items: store, outbox: [], settings: {}, seen, now: NOW })
const x280Seen = () => new Map([['review-held B1533 blocked by B1664 (review)', ago(240)]])

test('review-held (B1779, X280): while the rebuild ask is open no case and no "!"; answered 3 h ago with no refine, a case', () => {
  const rule = WATCH_RULES.find(one => one.id === 'review-held')
  const open = x280View(x280Store('open'), x280Seen())
  assert.deepEqual(rule.check(open, { seen: x280Seen(), observed: [] }), [])
  assert.doesNotMatch(healthSummary(open, NOW), /- ! in review/)
  const closed = x280View(x280Store('answered', 180), x280Seen())
  assert.deepEqual(rule.check(closed, { seen: x280Seen(), observed: [] }).map(one => one.key), ['review-held B400'])
  assert.match(healthSummary(closed, NOW), /- ! in review/)
})

test('review-held (B1021): a hold counts from the end of a full limit; the rule is skipped while one is full', () => {
  const rule = WATCH_RULES.find(one => one.id === 'review-held')
  const full = buildView({ state: { chats: [LEAD, PAINTER], today: [], limits: FULL, pause: null, chatPrefix: '', readyList: { ready: [], held: HELD } }, items: HELD_STORE, outbox: [], settings: {}, seen: null, now: NOW })
  assert.equal(rule.skips(full), 'a limit is full')
  // Seen 180 min ago, the limit over 60 min ago: 60 min count, under the review minutes (90): no case; the same hold with no limit: 180 min.
  const key = new Map([[`review-held B614 ${CHOICE_WHY}`, ago(180)]])
  const over = { fiveHour: { used: 0, at: ago(60), resetsAt: null, resetAt: ago(60), level: 'ok', stopAt: 95 } }
  assert.deepEqual(watchWith(HELD_STORE, HELD, over, key), [])
  assert.equal(watchWith(HELD_STORE, HELD, {}, key).length, 1)
  // The hold's text counts the minutes since the limit's end.
  const long = { fiveHour: { used: 0, at: ago(100), resetsAt: null, resetAt: ago(100), level: 'ok', stopAt: 95 } }
  assert.match(watchWith(HELD_STORE, HELD, long, key)[0].text, /held 100 min/)
})

test('the health summary reads X148 as waiting, not odd, while the limit is full or the chain moves; odd once it stands still', () => {
  const board = (store, held, limits, ready = []) => buildView({ state: { chats: [LEAD, PAINTER], today: [], limits, pause: null, chatPrefix: '', readyList: { ready, held } }, items: store, outbox: [], settings: {}, seen: new Map([[BLOCKED_KEY, ago(240)]]), now: NOW })
  const OVER_LONG = { fiveHour: { used: 0, at: ago(150), resetsAt: null, resetAt: ago(150), level: 'ok', stopAt: 95 } }
  const STILL = [...BLOCK_HELD, { id: 'B1020', why: CHOICE_WHY }]
  const full = healthSummary(board(chainStore('refined'), STILL, FULL), NOW)
  assert.match(full, /in review: \d+ steps? in \d+ chains? of fixes/)
  assert.doesNotMatch(full, /- ! in review/)
  assert.doesNotMatch(healthSummary(board(chainStore('refined'), BLOCK_HELD, OVER_LONG, B1020_READY), NOW), /- ! in review/)
  assert.match(healthSummary(board(chainStore('refined'), [...BLOCK_HELD, { id: 'B1020', why: CHOICE_WHY }], OVER_LONG), NOW), /- ! in review/)
})

// B1615 (X274, 2026-11-29 22:16-22:28, 5 times): B1583 in review behind its fix B1614, held "blocked by B1607 (refined)" on purpose
// (one repaint of a level at a time); B1607 is ready and waits only for a free worker while every worker holds a step. A refined
// blocker the ready list lists moves; one it holds moves only if its own why moves; one not ready stands still.
const X274_WHY = 'blocked by B1607 (refined)'
const X274_KEY = new Map([[`review-held B1614 ${X274_WHY}`, ago(120)]])
const x274Store = (head = {}) => items(
  reviewed('B1583', 300, 'B1614'),
  fixStep('B1614', 'B1583', 'refined', 200, { Refined: 'ready', 'Blocked by': 'B1607' }),
  item({ Id: 'B1607', Kind: 'step', Title: 'Repaint the mesas', State: 'refined', Since: stamp(ago(180)), Refined: 'ready', ...head }),
)
const watchReady = (store, ready, held, seen) => WATCH_RULES.find(one => one.id === 'review-held').check(
  buildView({ state: { chats: [LEAD, PAINTER], today: [], limits: {}, pause: null, chatPrefix: '', readyList: { ready, held } }, items: store, outbox: [], settings: {}, seen: null, now: NOW }),
  { seen, observed: [] })
const X274_HELD = [{ id: 'B1614', why: X274_WHY }]
const B1607_READY = [{ id: 'B1607', rank: 2, keptFor: null, keptUntil: null, pinned: null, prefers: null }]

test('review-held (B1615, X274): a fix blocked on purpose by a step the ready list lists is a wait, no case', () => {
  assert.deepEqual(watchReady(x274Store(), B1607_READY, X274_HELD, X274_KEY), [])
  // The health summary reads reviewLateOf too: waiting, not odd.
  const board = buildView({ state: { chats: [LEAD, PAINTER], today: [], limits: {}, pause: null, chatPrefix: '', readyList: { ready: B1607_READY, held: X274_HELD } }, items: x274Store(), outbox: [], settings: {}, seen: X274_KEY, now: NOW })
  assert.doesNotMatch(healthSummary(board, NOW), /- ! in review/)
})

test('review-held (B1615): a refined blocker the ready list holds moves only if its own why moves (the person\'s open ask does)', () => {
  // Held for the person's answer to an ask: the person's own hold (B660; the Advisor's note N2706 on B1615), already on their list: no case.
  assert.deepEqual(watchReady(x274Store(), [], [...X274_HELD, { id: 'B1607', why: 'waits for the answer to Q900' }], X274_KEY), [])
  // Held for a standard: the blocker stands still, B1583 is a case.
  const standard = 'B1607 is a painting step, and the painting standard (B1 Paint) is not confirmed yet: it goes into a queue once it is confirmed on the Vision tab, step Standards.'
  assert.equal(watchReady(x274Store(), [], [...X274_HELD, { id: 'B1607', why: standard }], X274_KEY).length, 1)
  // Held by its own block on a step in progress: that moves, so the whole wait moves.
  const moving = items(...x274Store({ 'Blocked by': 'B1600' }).values(), item({ Id: 'B1600', Kind: 'step', Title: 'Paint the first mesa', State: 'in progress', Owner: 'Painter', Since: stamp(ago(30)) }))
  assert.deepEqual(watchReady(moving, [], [...X274_HELD, { id: 'B1607', why: 'blocked by B1600 (in progress)' }], X274_KEY), [])
  // A refined blocker whose refine is open stands still, listed or not by a stale list.
  const open = x274Store({ Refined: 'open' })
  assert.equal(watchReady(open, [], [...X274_HELD, { id: 'B1607', why: 'its refine is not ready' }], X274_KEY).length, 1)
  // Neither listed nor held (no ready list for it): stands still.
  assert.equal(watchReady(x274Store(), [], X274_HELD, X274_KEY).length, 1)
})

// Chat 1's last check of the combo (2026-11-30): `visited` is each blocker's own copy, so a step two blockers lead to (B9, behind B11 and
// B13, or beside B11) moves for both; a loop of blocks (B11 ↔ B13, B12 ↔ B11) still ends, with a finding.
const lastStore = (...more) => items(
  reviewed('B10', 300, 'B12'),
  fixStep('B12', 'B10', 'refined', 200, { Refined: 'ready', 'Blocked by': 'B9 B11' }),
  item({ Id: 'B9', Kind: 'step', Title: 'The posts', State: 'in progress', Owner: 'Painter', Since: stamp(ago(60)) }),
  item({ Id: 'B11', Kind: 'step', Title: 'The lamps, put down', State: 'refined', Since: stamp(ago(180)), Refined: 'ready', 'Put down': `Painter · ${stamp(ago(90))}`, 'Blocked by': 'B9' }),
  ...more,
)
const LAST_KEY = new Map([['review-held B12 blocked by B9 (in progress), B11 (refined)', ago(180)]])
const lastHeld = [{ id: 'B12', why: 'blocked by B9 (in progress), B11 (refined)' }, { id: 'B11', why: 'blocked by B9 (in progress)' }]

test('review-held (last check): a fix blocked by B9 and by B11, B11 put down behind B9: a wait, no case; both blockers behind B9 too', () => {
  assert.deepEqual(watchReady(lastStore(), [], lastHeld, LAST_KEY), [])
  const two = lastStore(item({ Id: 'B13', Kind: 'step', Title: 'More lamps', State: 'refined', Since: stamp(ago(170)), Refined: 'ready', 'Blocked by': 'B9' }))
  two.get('B12').head.set('Blocked by', 'B11 B13')
  const held = [{ id: 'B12', why: 'blocked by B11 (refined), B13 (refined)' }, { id: 'B11', why: 'blocked by B9 (in progress)' }, { id: 'B13', why: 'blocked by B9 (in progress)' }]
  assert.deepEqual(watchReady(two, [], held, new Map([['review-held B12 blocked by B11 (refined), B13 (refined)', ago(180)]])), [])
  // Loops still end, with the finding: B11 ↔ B13, and B12 ↔ B11.
  const loop = lastStore(item({ Id: 'B13', Kind: 'step', Title: 'More lamps', State: 'refined', Since: stamp(ago(170)), Refined: 'ready', 'Blocked by': 'B11' }))
  loop.get('B11').head.set('Blocked by', 'B13'); loop.get('B12').head.set('Blocked by', 'B11 B13')
  const loopHeld = [{ id: 'B12', why: 'blocked by B11 (refined), B13 (refined)' }, { id: 'B11', why: 'blocked by B13 (refined)' }, { id: 'B13', why: 'blocked by B11 (refined)' }]
  assert.equal(watchReady(loop, [], loopHeld, new Map([['review-held B12 blocked by B11 (refined), B13 (refined)', ago(180)]])).length, 1)
  const back = lastStore(); back.get('B11').head.set('Blocked by', 'B12'); back.get('B12').head.set('Blocked by', 'B11')
  assert.equal(watchReady(back, [], [{ id: 'B12', why: 'blocked by B11 (refined)' }, { id: 'B11', why: 'blocked by B12 (refined)' }], new Map([['review-held B12 blocked by B11 (refined)', ago(180)]])).length, 1)
})

test('review-held (re-check 2a, through the rule): a put-down fix blocked by a step in review for its check is a wait while the check is not late', () => {
  const store = items(
    reviewed('B10', 300, 'B12'),
    fixStep('B12', 'B10', 'refined', 200, { Refined: 'ready', 'Put down': `Painter · ${stamp(ago(90))}`, 'Blocked by': 'B9' }),
    reviewed('B9', 20, null),
  )
  const held = [{ id: 'B12', why: 'blocked by B9 (review)' }]
  const key = new Map([['review-held B12 blocked by B9 (review)', ago(180)]])
  assert.deepEqual(watchReady(store, [], held, key), [], 'the check of B9 is 20 min old: not late, a planned wait')
  const late = items(...store.values()); late.set('B9', reviewed('B9', 300, null))
  assert.equal(watchReady(late, [], held, key).length, 1, 'the check is late: review-stuck\'s case, and the fix stands still')
  const nobody = items(...store.values()); nobody.get('B12').head.delete('Put down')
  assert.equal(watchReady(nobody, [], held, key).length, 1, 'a fix nobody put down: as before')
})
