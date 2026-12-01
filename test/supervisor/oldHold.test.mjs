// B1693 (X274), part 3: the repair old-hold. review-held reads a hold in words as a wait on purpose anywhere in a chain, with no time
// limit, so the board itself follows up an old one: for every 48 h of its running time since the newest "held:" line, whoever set the
// hold is asked once whether it still counts (the partner a word, any other chat a note to Main, the person's own hold nothing). Only
// the board's off time is left out, never a pause that ended. Made-up steps and names; no word names a project.

import assert from 'node:assert/strict'
import test from 'node:test'

import { syncRunner } from '../../src/supervisor/loop.mjs'
import { OLD_HOLD_MS, REPAIR_RULES } from '../../src/supervisor/rules/repair.mjs'
import { buildView } from '../../src/supervisor/view.mjs'
import { stamp } from '../../src/work/migrate.mjs'

const MIN = 60_000
const H = 60 * MIN
const T0 = new Date(2026, 11, 1, 10, 30).getTime()
const MAIN = { name: 'Lava - Main', isMain: true, isLeftover: false, state: 'free', isRunning: true }
const PARTNER = { name: 'Lava - Advisor', state: 'free', isRunning: true }
const rule = REPAIR_RULES.find(one => one.id === 'old-hold')

const item = (head, sections = {}) => ({ head: new Map(Object.entries(head)), sections: new Map(Object.entries(sections)) })
const line = (ms, words = 'a date', by = 'Advisor') => `- ${stamp(ms)} ${by}: held: waits for ${words}`
/** B1, held in words `hours` ago by `by` (its "held:" line), in `state`; `lines` replace its History. */
const held = (hours, { by = 'Advisor', words = 'a date', state = 'refined', lines = null } = {}) => new Map([['B1', item(
  { Id: 'B1', Kind: 'step', Title: 'A trial', State: state, Refined: 'ready', ...(words === null ? {} : { 'Waits for': words }) },
  { History: lines ?? [line(T0 - hours * H, words, by)] },
)]])
const viewOf = (items, now, { gaps = [], outbox = [], partner = PARTNER, pause = null, limits = {} } = {}) => buildView({
  state: { chats: [MAIN], advisor: partner, today: [], limits, pause, chatPrefix: 'Lava - ', focus: null, goals: { nodes: [] }, readyList: { ready: [], held: [] }, gaps },
  items, outbox, settings: {}, seen: null, now,
})
/** What the rule does: `[key, do, chat]` per finding. */
const run = (items, now = T0, more = {}) => rule.check(viewOf(items, now, more)).map(one => [one.key, one.fix.do, one.fix.chat ?? null])
const key = (hours, times = 1) => `old-hold B1 ${stamp(T0 - hours * H)} ${times}`

test('48 h is the limit, of the board\'s running time', () => {
  assert.equal(OLD_HOLD_MS, 48 * H)
})

test('nothing a minute before 48 h; one word to the partner a minute after, for its own hold', () => {
  assert.deepEqual(run(held(48 - 1 / 60)), [])
  assert.deepEqual(run(held(48 + 1 / 60)), [[key(48 + 1 / 60), 'wake', 'Lava - Advisor']])
  // The words say what to do, who set it, since when and its words.
  const [found] = rule.check(viewOf(held(49, { words: 'the person\'s word on the lamps' }), T0))
  assert.equal(found.fix.text, `B1 has been held in words for 48 h of the board's running time (Advisor, since ${stamp(T0 - 49 * H)}): the person's word on the lamps. Still right? work block B1 on="<new words>" (today's date is enough); if not, work unblock B1`)
  assert.equal(found.subject, 'B1')
})

test('one word per 48 h: none while it is in the outbox, the second just after 96 h, none in between', () => {
  const sent = [{ syncKey: key(49), at: T0 - H, state: 'delivered', to: 'Lava - Advisor' }]
  assert.deepEqual(run(held(49), T0, { outbox: sent }), [])
  for (const hours of [60, 80, 96 - 1 / 60]) assert.deepEqual(run(held(hours), T0, { outbox: [{ ...sent[0], syncKey: key(hours) }] }), [], `${hours} h`)
  assert.deepEqual(run(held(97), T0, { outbox: [{ ...sent[0], syncKey: key(97) }] }), [[key(97, 2), 'wake', 'Lava - Advisor']])
})

test('the board\'s off time is left out: 60 h with 15 h off is 45 h', () => {
  assert.deepEqual(run(held(60), T0, { gaps: [{ from: T0 - 30 * H, to: T0 - 15 * H }] }), [])
  assert.deepEqual(run(held(60), T0, { gaps: [{ from: T0 - 30 * H, to: T0 - 19 * H }] }), [[key(60), 'wake', 'Lava - Advisor']])
})

test('a pause that ended does not start the 48 h again', () => {
  assert.deepEqual(run(held(50), T0, { pause: { state: 'running', since: T0 - H } }), [[key(50), 'wake', 'Lava - Advisor']])
})

test('new words start the 48 h again (the newest "held:" line counts), and so does a hold lifted and set again', () => {
  const newer = [line(T0 - 60 * H), line(T0 - 2 * H, 'a date (checked 2026-12-01)')]
  assert.deepEqual(run(held(60, { lines: newer })), [])
  const again = [line(T0 - 90 * H), `- ${stamp(T0 - 80 * H)} Main: no longer waits for: a date`, line(T0 - H)]
  assert.deepEqual(run(held(90, { lines: again })), [])
  // The newest line past 48 h: its own key.
  assert.deepEqual(run(held(60, { lines: [line(T0 - 120 * H), line(T0 - 50 * H)] })), [[key(50), 'wake', 'Lava - Advisor']])
})

test('Main\'s or another chat\'s hold: a note to Main; the person\'s own hold: nothing', () => {
  assert.deepEqual(run(held(49, { by: 'Main' })), [[key(49), 'send', null]])
  assert.deepEqual(run(held(49, { by: 'Lava - Worker 3' })), [[key(49), 'send', null]])
  assert.deepEqual(run(held(49, { by: 'person' })), [])
  // The partner's name with the list's prefix is the partner too.
  assert.deepEqual(run(held(49, { by: 'Lava - Advisor' })), [[key(49), 'wake', 'Lava - Advisor']])
})

test('B1682: a partner listed as "Maps: 2" whose "held:" line says "Maps 2" (History\'s cleaned name) is the partner: a word', () => {
  const partner = { ...PARTNER, name: 'Lava - Maps: 2' }
  assert.deepEqual(run(held(49, { by: 'Maps 2' }), T0, { partner }), [[key(49), 'wake', 'Lava - Maps: 2']])
  // Another chat's hold is still a note.
  assert.deepEqual(run(held(49, { by: 'Maps 3' }), T0, { partner }), [[key(49), 'send', null]])
})

test('the partner\'s own hold with its chat missing, or its Workers mod unloaded: a note to Main', () => {
  assert.deepEqual(run(held(49), T0, { partner: null }), [[key(49), 'send', null]])
  assert.deepEqual(run(held(49), T0, { partner: { ...PARTNER, modGone: { since: T0 - H } } }), [[key(49), 'send', null]])
})

test('no hold in words: a rethink hold, words that name an id, no "held:" line', () => {
  assert.deepEqual(run(held(60, { words: 'the rethink of G1 "maps" (2026-11-28 10:00)' })), [])
  assert.deepEqual(run(held(60, { words: 'B5' })), [])
  assert.deepEqual(run(held(60, { lines: [] })), [])
})

test('only a new, refined or queued step: in progress, in review or dropped is none', () => {
  for (const state of ['new', 'refined', 'queued']) assert.equal(run(held(60, { state })).length, 1, state)
  for (const state of ['in progress', 'review', 'dropped', 'done']) assert.deepEqual(run(held(60, { state })), [], state)
})

test('nothing while a limit is full or the person pauses', () => {
  assert.deepEqual(run(held(60), T0, { limits: { fiveHour: { level: 'full' } } }), [])
  assert.deepEqual(run(held(60), T0, { limits: { week: { level: 'full' } } }), [])
  assert.deepEqual(run(held(60), T0, { pause: { state: 'pausing', at: T0 - H } }), [])
})

test('through the real loop: one note to Main, and none at the next look', async () => {
  const items = held(49, { by: 'Main' })
  const notes = []
  let noted = { noted: [], seen: {} }
  let clock = T0
  const runner = syncRunner({
    state: async () => ({ chats: [MAIN], advisor: PARTNER, hasPartner: true, chatPrefix: 'Lava - ', limits: {}, pause: null, today: [], gaps: [] }),
    items: async () => items, outbox: () => [], refused: () => [], now: () => clock,
    apply: async body => { if (body.action === 'note') notes.push(body); return { ok: true } },
    wake: async () => null,
    noted: { load: async () => noted, save: async kept => { noted = kept } },
  }, REPAIR_RULES, [])
  await runner.run()
  const told = notes.flatMap(one => one.text).filter(text => /B1 has been held in words/.test(text))
  assert.equal(told.length, 1, JSON.stringify(notes))
  assert.match(told[0], /Main, since .*: a date\. Still right\?/)
  clock += 5 * MIN
  await runner.run()
  clock += H
  await runner.run()
  assert.equal(notes.flatMap(one => one.text).filter(text => /B1 has been held in words/.test(text)).length, 1)
})
