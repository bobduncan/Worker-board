// B1619: the readers of a free worker beyond the hand-out itself go by the one leaving rule (src/work/leaving.mjs): the board's places
// and starts (handOut.mjs placesOf, startFor), the hand-over's peers (handoverBoard.mjs peersOf), the Supervisor's ready-while-free,
// stability's minute, the wake (wake.mjs wakeNeeds), the status words and `work next`. Each test bites its reader. Made-up samples.

import assert from 'node:assert/strict'
import test from 'node:test'

import { workerStart } from '../src/work/handOut.mjs'
import { peersOf } from '../src/work/handoverBoard.mjs'
import { parseItem } from '../src/work/item.mjs'
import { stamp } from '../src/work/migrate.mjs'
import { buildView } from '../src/supervisor/view.mjs'
import { WATCH_RULES } from '../src/supervisor/rules/watch.mjs'
import { minuteOf } from '../src/stability.mjs'
import { wakeNeeds } from '../src/wake.mjs'
import { statusOf } from '../src/chatStatus.mjs'

const MIN = 60_000
const NOW = new Date(2026, 10, 30, 15, 0).getTime()
const ago = minutes => NOW - minutes * MIN
const step = (id, state, more = '') => parseItem(`Id: ${id}\nKind: step\nTitle: Step ${id}\nState: ${state}\n${state === 'refined' ? 'Refined: ready\n' : ''}Since: ${stamp(ago(60))}\n${more}`)
const mark = (chat, lastStep) => ({ chat, lastStep, at: ago(20), by: 'person', origin: 'limit', appSession: null, filed: null })
const lane = (name, more = {}) => ({ name, isMain: false, isLeftover: false, state: 'free', isRunning: true, onSequence: true, mod: '0.40.0', session: `s-${name}`, report: { state: 'idle', since: ago(40), background: false, at: ago(0) }, handover: { state: 'free', why: null, step: null }, ...more })
const entry = (id, more = {}) => ({ id, rank: 2, keptFor: null, keptUntil: null, pinned: null, ...more })

test('placesOf and startFor: an off leaving worker holds its place (no spawn at the limit) and is never started for new work', () => {
  const items = new Map([['B1700', step('B1700', 'refined')]])
  const leaving = { marks: [mark('Worker 9', 'B1601')], broken: null }
  const busy = name => lane(name, { report: { state: 'busy', since: ago(5), at: ago(0) } })
  const off = lane('Worker 9', { state: 'off', isRunning: false })
  // Limit 3: two busy and Worker 9 off but leaving: three places taken, no spawn.
  assert.equal(workerStart({ ready: [entry('B1700')], lanes: [busy('Worker 1'), busy('Worker 2'), off], maxWorkers: 3, items, now: NOW, leaving }), null)
  // Limit 4: room for one more, but not Worker 9 (it leaves): a new worker is asked for.
  assert.deepEqual(workerStart({ ready: [entry('B1700')], lanes: [busy('Worker 1'), busy('Worker 2'), off], maxWorkers: 4, items, now: NOW, leaving }), { spawn: 1 })
  // The control: not marked, the off worker is started for the step.
  assert.deepEqual(workerStart({ ready: [entry('B1700')], lanes: [busy('Worker 1'), busy('Worker 2'), off], maxWorkers: 4, items, now: NOW }), { start: 'Worker 9' })
})

test('peersOf: a leaving worker, or one whose removal is open, is never a peer of the hand-over', () => {
  const config = { handover: 'sequence' }
  const me = lane('Worker 1')
  const state = { chatPrefix: '', chats: [me, lane('Worker 2'), lane('Worker 9'), lane('Worker 3', { removal: { isOpen: true } })] }
  assert.deepEqual(peersOf(state, me, config, { leaving: { marks: [mark('Worker 9', 'B1601')] } }).map(one => one.name), ['Worker 2'])
  assert.deepEqual(peersOf(state, me, config).map(one => one.name), ['Worker 2', 'Worker 9'], 'the control')
})

test('ready-while-free: a leaving worker free beside a new ready step is no finding; beside its own kept step it is', () => {
  const items = new Map([['B5', step('B5', 'refined')], ['B1601', step('B1601', 'refined', 'Returned: refused: the gate fails\n\n## History\n- 2026-11-30 14:00 Worker 9: in progress → in line\n')]])
  const view = ready => buildView({
    state: { chats: [lane('Lead', { isMain: true, onSequence: false }), lane('Worker 9', { leaving: { chat: 'Worker 9', lastStep: 'B1601' } })], today: [], limits: {}, pause: null, chatPrefix: '', readyList: { ready, held: [] }, gaps: [], wakes: {} },
    items, outbox: [], settings: {}, now: NOW,
  })
  const check = board => WATCH_RULES.find(one => one.id === 'ready-while-free').check(board, { seen: new Map([['ready-while-free Worker 9', ago(30)]]), observed: [] })
  assert.deepEqual(check(view([entry('B5')])), [])
  assert.equal(check(view([entry('B1601', { keptFor: 'Worker 9', leaving: true })])).length, 1)
})

test('stability\'s minute: a leaving worker could take only its own step', () => {
  const items = new Map([['B5', step('B5', 'refined')], ['B1601', step('B1601', 'refined', 'Returned: refused: the gate fails\n\n## History\n- 2026-11-30 14:00 Worker 9: in progress → in line\n')]])
  const w9 = lane('Worker 9', { leaving: { chat: 'Worker 9', lastStep: 'B1601' } })
  assert.deepEqual(minuteOf({ chats: [w9], readyList: { ready: [entry('B5'), entry('B1601')] } }, items, '', NOW).free, [{ chat: 'Worker 9', could: ['B1601'] }])
})

test('wakeNeeds: a chat whose removal is open is woken for nothing', () => {
  const asleep = more => lane('Worker 9', { isRunning: false, onSequence: false, queue: [{ id: 'B1700' }], ...more })
  const state = chats => ({ chatPrefix: '', chats, pause: null })
  assert.equal(wakeNeeds(state([asleep()])).length, 1, 'the control: a queued step wakes it')
  assert.deepEqual(wakeNeeds(state([asleep({ removal: { isOpen: true } })])), [])
})

test('statusOf: a free leaving worker says "leaves after B<n>"', () => {
  const free = statusOf({ lane: { ...lane('Worker 9'), leaving: { lastStep: 'B1601' } }, handover: { state: 'free', why: null }, now: NOW })
  assert.deepEqual([free.status, free.why], ['Free', 'leaves after B1601'])
})
