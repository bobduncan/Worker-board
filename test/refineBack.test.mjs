// B1659: the refine gate asks for every step on the ready list that waits for the partner, however it came back: with its round
// open, or ready with an answer not folded in. Until then a step that kept its Branch, or that a card still named, read as "in
// progress" and got no word: B1533 (put down 2026-11-30 21:22, its blocking decide answered that minute) and B1149 (given back
// 2026-11-16 10:52, its decide answered at 10:30, refined only at 12:44). One word per block as it stands, one more once an ask under
// the step closed or a word was dropped; by the real calls on a store and buildState. Made-up samples only.
//
// B1699: the store's files are in memory (test/memoryFiles.mjs) and a day of looks reads the store once, as nothing writes to it
// between them: reading it from disk at each of some 17,000 looks was most of this file's time (the disk's own part of the store
// is tested elsewhere). What failing looks like: a day ends with "the looks of a day leave the store as it was" (a look wrote to
// the store, or changed what it was given), or a case ends with "nothing of the store is on disk" (a write went past the helper).

import assert from 'node:assert/strict'
import { mkdtemp, readdir as onDisk, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { answer, typed } from '../fixtures/lines.mjs'
import { refinedKey } from '../src/backlog.mjs'
import { parseConfig } from '../src/config.mjs'
import { JUST_WRITTEN_MS, isWrittenDrop, justWrittenUntil, refineQueue, refineStop, refineWhenDue } from '../src/refineGate.mjs'
import { checkSay } from '../src/say.mjs'
import { buildState } from '../src/state.mjs'
import { fileStore, memoryStore } from '../src/store.mjs'
import { workApi } from '../src/work/api.mjs'
import { DEFAULT_FLOW } from '../src/work/flow.mjs'
import { lineFileOf, readLine } from '../src/work/goliveLine.mjs'
import { giveBackWords } from '../src/work/holderTimers.mjs'
import { migrateBacklog } from '../src/work/migrate.mjs'
import { sweepOutbox, takeFor, whyClosed } from '../src/work/outboxSweep.mjs'
import { refinedOfItem, refineWaitOf } from '../src/work/refineWait.mjs'
import { readStore, share, writeStore } from '../src/work/store.mjs'
import { storeFromText } from '../src/work/read.mjs'
import { memoryFiles } from './memoryFiles.mjs'
import { queueFor } from './queueFor.mjs'

// B917: these tests edit store files by hand and read at once; on the board a hand edit shows within share.ms.
share.ms = 0

// B1699: one for the whole file; store.mjs keeps what it read by folder, and each case has a folder of its own.
const files = memoryFiles()
const { readFile, writeFile } = files

const SEC = 1000
const MIN = 60 * SEC
const HOUR = 60 * MIN
const START = new Date(2026, 10, 30, 9, 0).getTime()
const PROJECT = 'C:\\garden'
const config = { ...parseConfig('{}', {}), project: PROJECT }
const HEAD = '1'.repeat(40)
const COMMIT = 'a1b2c3d4'
const ROLES = { Lead: 'main', 'Worker 1': 'worker', 'Worker 2': 'worker', Advisor: 'advisor' }
/** A partner's second chat: it may write rounds, but is none of the board's lanes here. */
const roleOf = chat => (chat === 'Advisor 2' ? 'advisor' : ROLES[chat] ?? null)
const ok = done => {
  assert.equal(done.ok, true, done.why)
  return done.result
}

/** The board's chats at rest; `cards` gives a chat's own card its task, `closed` the chats that ended. */
function rawOf(work, at, { cards = {}, closed = [], chats = Object.keys(ROLES) } = {}) {
  const app = name => JSON.stringify({
    title: `Garden - ${name}`, sessionId: `local_${name}`, cliSessionId: `cli-${name}`, cwd: PROJECT, isArchived: false,
    createdAt: START - 2 * HOUR, lastActivityAt: at - 5 * MIN, lastAssistantUuid: 'u-1',
  })
  const rested = { text: [typed(at - 30 * MIN, 'Lamps'), answer(at - 29 * MIN, 'Done.')].join('\n'), isCut: false, modifiedAt: at - 29 * MIN }
  return {
    listText: '{"prefix":"Garden - ","main":"Lead"}', appChatTexts: chats.map(app),
    tails: Object.fromEntries(chats.map(name => [`cli-${name}`, rested])),
    planLineTexts: Object.fromEntries(Object.entries(cards).map(([name, text]) => [`cli-${name}`,
      JSON.stringify({ name, role: ROLES[name] === 'main' ? 'main' : 'worker', state: closed.includes(name) ? 'ended' : 'waiting', task: { text, since: at - HOUR, isReported: false }, at: at - 20 * MIN })])),
    work, adviceText: null, folders: null, askTexts: [], pictureLists: {},
  }
}

/**
 * A board over a real store: its calls as each chat, its looks (as server.mjs's loop makes them) and the words they send.
 * B1699: the store's files are `files`, in memory; only the go-live line's file (`data`) is on disk, as it takes no such helper.
 */
async function garden(work) {
  const dir = await mkdtemp(join(tmpdir(), 'refine-back-'))
  const data = await mkdtemp(join(tmpdir(), 'refine-back-data-'))
  await assert.rejects(files.readdir(dir), { code: 'ENOENT' }, 'the helper holds nothing of an earlier case here')
  await writeStore(dir, migrateBacklog('## Lamps\n- [ ] B1 Trim the wicks\n- [ ] B2 Sweep the paths\n', { now: START }), files, { now: START })
  // The person's own flow.json, with the line (part B, chat 1's re-check: a board without the file keeps no go-live line).
  await writeFile(join(dir, 'flow.json'), JSON.stringify(DEFAULT_FLOW))
  const g = {
    dir, now: START + MIN, outbox: [], cards: {}, closed: [], chats: Object.keys(ROLES), kept: { since: 2, queuedBefore: [], waiting: [] },
    call: (chat, body, more = {}) => workApi(chat === 'server' || chat === 'person' ? body : { chat, ...body }, {
      dir, fs: files, now: g.now, prefix: 'Garden - ', roleOf, freeChats: new Set(['Worker 1', 'Worker 2']), chats: Object.keys(ROLES),
      lineFile: lineFileOf(data), lineGit: async () => ({ remoteHead: HEAD, worktrees: [] }), isPushed: async () => true, kinds: [],
      ...(chat === 'server' || chat === 'person' ? { as: chat } : {}), ...more,
    }),
    do: async (...args) => ok(await g.call(...args)),
    /** The clock goes on. */
    pass: ms => { g.now += ms },
    read: () => readStore(dir, files),
    item: async id => (await readStore(dir, files)).items.get(id),
    /** The board's state; from the store as it is now, or from `work`, an earlier read of it (a day's). */
    state: async (work = null) => buildState(rawOf({ ok: true, dir, ...(work ?? await readStore(dir, files)) }, g.now, g), {
      lines: [], outbox: g.outbox, runs: [], board: { startedAt: START - 10 * MIN, offSince: null },
      seen: { shown: Object.fromEntries(g.chats.map(name => [name, g.now - 5 * SEC])), other: {} }, now: g.now, config,
    }),
    step: async id => stepOf(await g.state(), id),
    /** One look of the gate: its word goes into the outbox; null for none. B1691: it is the first of the gate's line while no refine is open. */
    look: async (work = null) => {
      const state = await g.state(work)
      const due = refineWhenDue(state, g.outbox, g.kept, g.now).refine
      const isOpen = state.backlog.some(activity => activity.steps.some(step => step.refineAsk?.isOpen === true))
      assert.equal(due?.about, isOpen ? undefined : refineQueue(state, g.outbox, g.kept, g.now)[0]?.step.id, 'the line and the word agree')
      if (due === null) return null
      const word = { id: `w${g.outbox.length + 1}`, at: g.now, ...due, state: 'waiting' }
      g.outbox.push(word)
      return word
    },
    /** The partner's chat takes the word and it is typed there. */
    typed: word => Object.assign(word, { state: 'delivered', takenAt: g.now, deliveredAt: g.now }),
    /** A look, with its word typed; the id of the step it is about, or null. */
    lookTyped: async (work = null) => {
      const word = await g.look(work)
      if (word !== null) g.typed(word)
      return word?.about ?? null
    },
    /**
     * The steps the next looks of a day would ask for, each word typed at once and none answered. B1699: nothing writes to the
     * store during a day, so it is read once for all its looks; the read at the end shows that this stayed so.
     */
    day: async () => {
      const asked = []
      const work = await readStore(dir, files)
      for (let minute = 0; minute < 24 * 60; minute += 10) {
        const about = await g.lookTyped(work)
        if (about !== null) asked.push(about)
        g.pass(10 * MIN)
      }
      assert.deepEqual(await readStore(dir, files), work, 'the looks of a day leave the store as it was')
      return asked
    },
    /** A ready step (round 1), made by the partner's calls; its id. */
    make: async (title = 'Light the garden lamps', { fixOf = null } = {}) => {
      const { id } = await g.do('Lead', { action: 'new', title, activity: 'Lamps', text: 'Warm light on every path.' })
      if (fixOf !== null) await byHand(id, text => text.replace(/^(Since: .*)$/m, `$1\nFix of: ${fixOf}`))
      await g.do('Advisor', { action: 'refine', id, summary: 'A lamp at every bench.', size: '1 h' })
      await g.do('Advisor', { action: 'refined', id, what: ['a lamp at every bench'], standard: 'none (no look)' })
      g.kept = { ...g.kept, since: Math.max(g.kept.since, Number(id.slice(1))) }
      return id
    },
    /** The step with Worker 1, on its branch. */
    take: async id => {
      await queueFor(dir, id, 'Worker 1', { now: g.now, fs: files })
      await g.do('Worker 1', { action: 'take', id, minutes: 30, branch: 'b9-lamps' })
    },
    open: id => g.do('Advisor', { action: 'refine', id, summary: 'The gate too.', size: '1 h' }),
    ready: (id, what = ['a lamp at the gate']) => g.do('Advisor', { action: 'refined', id, what }),
    ask: async (chat, id, more = {}) => (await g.do(chat, { action: 'ask', of: id, kind: 'decide', blocking: false, title: 'Thin or thick glass?', text: `Each has a drawback (${more.title ?? 'glass'}).`, ...more })).ask ?? newestAsk((await readStore(dir, files)).items, id),
    byHand: (id, change) => byHand(id, change),
  }
  async function byHand(id, change) {
    const file = join(dir, `${id}.md`)
    const text = await readFile(file, 'utf8')
    const next = change(text)
    assert.notEqual(next, text, 'the hand edit changes the file')
    await writeFile(file, next)
  }
  try {
    await work(g)
    assert.deepEqual(await onDisk(dir), [], 'nothing of the store is on disk')
  } finally {
    for (const one of [dir, data]) await rm(one, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}
const stepOf = (state, id) => state.backlog.flatMap(activity => activity.steps).find(step => step.id === id)
const newestAsk = (items, of) => [...items.values()].filter(one => one.head.get('Kind') === 'ask' && one.head.get('Of') === of).map(one => one.head.get('Id')).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1))).at(-1)

/** Each way a step in progress comes back to the ready list, by its real call. */
const WAYS = {
  'line-returned': async (g, id) => {
    await lineUp(g, id)
    await g.do('server', { action: 'line-returned', id, why: 'the gate failed' })
  },
  'line-out': async (g, id) => {
    await lineUp(g, id)
    await g.do('Lead', { action: 'line-out', id })
  },
  'a give-back': (g, id) => g.do('server', { action: 'advance', id, to: 'refined', giveBack: { chat: 'Worker 1', why: giveBackWords('Worker 1', g.now - 15 * MIN) } }),
  'a put-down': async (g, id) => {
    await g.do('Worker 1', { action: 'block', id, on: 'B1' })
    g.pass(SEC)
    await g.do('Worker 1', { action: 'step', id, commit: COMMIT, next: 'Go on once the wicks are trimmed', minutes: 30 })
  },
}
const lineUp = (g, id) => g.do('Worker 1', { action: 'line', id, branch: 'b9-lamps', head: HEAD, go: 'go for the lamps · 15:24', result: 'Every path has a warm lamp.', points: ['pass: a lamp at every bench'] })

/** What may still name a step that came back: its Branch (every way keeps it), and a card that was never cleared. */
const CARDS = {
  'its Branch': () => {},
  'its Branch and a stopped worker\'s card': (g, id) => { g.cards = { 'Worker 1': `Lamps, ${id}` } },
  'its Branch and a closed worker\'s card': (g, id) => { g.cards = { 'Worker 1': `Lamps, ${id}` }; g.closed = ['Worker 1'] },
  'its Branch and the main chat\'s card': (g, id) => { g.cards = { Lead: `Lamps, ${id}` } },
}

for (const [way, comesBack] of Object.entries(WAYS)) {
  for (const [named, set] of Object.entries(CARDS)) {
    test(`back by ${way} with its round open (${named}): one word that names the open round, and none after it is ready`, () => garden(async g => {
      const id = await g.make()
      await g.take(id)
      g.pass(5 * MIN)
      await g.open(id)
      set(g, id)
      assert.equal(await g.look(), null, 'no word while it is worked on')
      assert.equal((await g.step(id)).status, 'progress')
      await comesBack(g, id)
      assert.deepEqual([(await g.item(id)).head.get('State'), (await g.item(id)).head.get('Branch'), (await g.step(id)).status], ['refined', 'b9-lamps', 'open'])
      const word = await g.look()
      assert.deepEqual([word?.about, word?.why, word?.round, word?.board, word?.to], [id, 'back', 3, true, 'Advisor'])
      assert.equal(word.text, `refine step\nStep: ${id} Light the garden lamps\nRound: 3\nRound 2 is open: call refined; write a new round only if something changed.`)
      // It counts as open: no other step's word goes beside it, and none of its own again.
      assert.equal((await g.step(id)).refineAsk.isOpen, true)
      g.typed(word)
      assert.deepEqual(await g.day(), [], 'later looks send none')
      await g.ready(id)
      assert.equal((await g.step(id)).refineAsk.isOpen, false)
      assert.deepEqual(await g.day(), [])
    }))

    test(`back by ${way} ready, with an answer not folded in (${named}): one word that names the answer`, () => garden(async g => {
      const id = await g.make()
      await g.take(id)
      g.pass(5 * MIN)
      const ask = await g.ask('Worker 1', id)
      g.pass(MIN)
      await g.do('person', { action: 'answer', id: ask, text: 'B Thick' })
      set(g, id)
      assert.equal(await g.look(), null, 'no word while it is worked on')
      await comesBack(g, id)
      const word = await g.look()
      assert.deepEqual([word?.about, word?.round], [id, 2])
      assert.equal(word.text, `refine step\nStep: ${id} Light the garden lamps\nRound: 2\nThe person answered ${ask} under the step: fold the answers in.`)
      g.typed(word)
      assert.deepEqual(await g.day(), [])
      await g.open(id)
      await g.ready(id)
      assert.deepEqual(await g.day(), [])
    }))
  }
}

test('back with nothing new to say: no word; nor for a step the person holds, one in any other state, or a finished one', () => garden(async g => {
  const id = await g.make()
  await g.take(id)
  await WAYS['a give-back'](g, id)
  assert.equal(await g.look(), null, 'ready, nothing new')
  const other = await g.make('Light the gate')
  await g.take(other)
  await g.open(other)
  for (const state of ['taken', 'in progress', 'waiting on you', 'review', 'done', 'dropped']) {
    await g.byHand(other, text => text.replace(/^State: .*$/m, `State: ${state} `))
    assert.equal(await g.look(), null, state)
    const step = await g.step(other)
    assert.equal(step.status, ['done', 'dropped'].includes(state) ? 'done' : 'progress', state)
  }
}))

for (const state of ['queued', 'taken', 'in progress', 'waiting on you', 'review', 'in line']) {
  test(`a step that is ${state} in the store, without a Branch or a card, with an answered decide not folded in: no word`, () => garden(async g => {
    const id = await g.make()
    const ask = await g.ask('Lead', id)
    await g.do('person', { action: 'answer', id: ask, text: 'B Thick' })
    await g.byHand(id, text => text.replace(/^State: .*$/m, `State: ${state}\nOwner: Worker 9`))
    const step = await g.step(id)
    assert.deepEqual([step.item.state, step.branch, step.refined.asks.map(one => one.id)], [state, null, [ask]])
    // Its owner is no chat of the board's, so no lane names it. Also as a new step, and as a fix: no row of the gate's table asks for it.
    const asked = async since => refineQueue(await g.state(), [], { since, queuedBefore: [], waiting: [] }, g.now).filter(one => one.step.id === id).map(one => one.why)
    for (const since of [0, 293]) assert.deepEqual(await asked(since), [], `${since}`)
    await g.byHand(id, text => text.replace(/^(Since: .*)$/m, '$1\nFix of: B2'))
    assert.deepEqual(await asked(293), [], 'a fix')
    assert.deepEqual(await g.day(), [])
  }))
}

test('a step that is new or refined in the store is never in progress; the person\'s, finished ones, other states and a board without a store stay', () => {
  const build = (text, change = () => {}, cards = {}) => {
    const work = storeFromText(text, { now: START })
    change(work.items)
    return buildState(rawOf(work, START + HOUR, { cards }), { lines: [], outbox: [], runs: [], now: START + HOUR, config })
  }
  const TEXT = '## Lamps\n- [ ] B3 Light the lamps (branch b3-lamps)\n- [ ] B4 Light the gate\n- [x] B5 Light the pond (branch b5-pond)\n- [ ] B6 Verify: Look at the lamps @you\n'
  const statuses = (state, cards = {}) => {
    const built = build(TEXT, items => {
      for (const id of ['B3', 'B4']) items.get(id).head.set('State', state)
    }, cards)
    return ['B3', 'B4', 'B5', 'B6'].map(id => stepOf(built, id).status)
  }
  for (const state of ['new', 'refined']) {
    assert.deepEqual(statuses(state), ['open', 'open', 'done', 'you'], state)
    assert.deepEqual(statuses(state, { 'Worker 1': 'Lamps, B4' }), ['open', 'open', 'done', 'you'], `${state}, a card names it`)
  }
  for (const state of ['taken', 'in progress', 'waiting on you', 'review']) {
    assert.deepEqual(statuses(state).slice(0, 1), ['progress'], state)
    assert.equal(statuses(state, { 'Worker 1': 'Lamps, B4' })[1], 'progress', `${state}, a card names it`)
  }
})

// The two real cases, with made-up names and their real History lines

/** A ready step as the store held it, kept branch and all, with a decide ask answered at `said`. */
const realCase = (g, id, { head, history, ask }) => Promise.all([
  writeFile(join(g.dir, `${id}.md`), [
    `Id: ${id}`, 'Kind: step', 'Title: Light the pond', 'State: refined', 'Activity: Lamps', ...head, 'Refined: ready', '',
    '## Context', '(the refine block stands under ## Refined)', '', '## What we build', '- a lamp at the pond', '', '## Refined', ...history.block, '', '## History', ...history.lines, '',
  ].join('\n')),
  writeFile(join(g.dir, `${ask.id}.md`), [
    `Id: ${ask.id}`, 'Kind: ask', 'Title: Accept it, or redraw first?', 'State: answered', `Owner: ${ask.owner}`, 'Activity: Lamps', `Since: ${ask.since}`,
    'Asks: decide', ...(ask.blocking ? ['Blocking: yes'] : []), `Of: ${id}`, '', '## Text', 'It scored 71 of 75.', '', '## Answer', ask.words, '', '## History', `- ${ask.since} person: answered: ${ask.words}`, '',
  ].join('\n')),
])
const readyBlock = at => [`  Refined (round 1, by Advisor, ${at}; ready):`, '  Summary: A lamp at the pond.', '  Size: about 1 h', '  What we build:', '  - a lamp at the pond']

/** B1533 as it was at 21:22: a fix, its blocking decide answered, put down in the same minute on its blocker. */
const asB1533 = g => realCase(g, 'B70', {
  head: ['Blocked by: B1', 'Put down: Worker 2 · 2026-11-30 21:22', 'Since: 2026-11-30 21:22', 'Branch: b70-pond', `Checkpoint: ${COMMIT} · After B1 is live: merge main · 2026-11-30 21:22:43`, 'Fix of: B2'],
  history: { block: readyBlock('2026-11-25 19:47'), lines: [
    '- 2026-11-25 19:47 Worker 1: made by the result check of B2',
    '- 2026-11-30 20:57 server: refined → queued (given by the board to Worker 2)',
    '- 2026-11-30 20:57 Worker 2: queued → taken',
    '- 2026-11-30 20:57 Worker 2: taken → in progress',
    '- 2026-11-30 21:07 Worker 2: asked Q70',
    '- 2026-11-30 21:07 Worker 2: in progress → waiting on you',
    '- 2026-11-30 21:22 person: Q70 answered',
    '- 2026-11-30 21:22 server: waiting on you → in progress (Q70 answered)',
    '- 2026-11-30 21:22 Worker 2: blocked by B1',
    '- 2026-11-30 21:22 server: in progress → refined (given back by the board: Worker 2 put it down (waits for B1))',
  ] },
  ask: { id: 'Q70', owner: 'Worker 2', blocking: true, since: '2026-11-30 21:22', words: 'B First add the frames, then judge again' },
})
/** B1149 as it was at 10:52: its decide answered in the worker's chat at 10:30, given back 22 minutes later, the worker's card left. */
const asB1149 = g => realCase(g, 'B80', {
  head: ['Goal: G9', 'Since: 2026-11-16 10:52', 'Branch: b80', 'Checkpoint: none · Merge as it is · 2026-11-16 10:31:40'],
  history: { block: readyBlock('2026-11-13 23:11'), lines: [
    '- 2026-11-13 23:11 Advisor: refined, round 3',
    '- 2026-11-13 23:12 Advisor: refined is ready',
    '- 2026-11-14 12:43 server: refined → queued (given by the board to Worker 2)',
    '- 2026-11-14 12:45 Worker 2: queued → taken',
    '- 2026-11-14 12:45 Worker 2: taken → in progress',
    '- 2026-11-14 13:45 Worker 2: asked Q80',
    '- 2026-11-16 10:30 Worker 2: Q80 answered',
    '- 2026-11-16 10:37 server: the board asked Worker 2 to go on (stopped since 10:32)',
    '- 2026-11-16 10:52 server: in progress → refined (given back by the board: Worker 2 did not resume it (asked 10:37))',
  ] },
  ask: { id: 'Q80', owner: 'Worker 2', blocking: false, since: '2026-11-16 10:30', words: 'Q80 B' },
})
/** The step on its activity's list, as the board reads it. */
const listed = async (g, id) => {
  const file = join(g.dir, 'activities.json')
  const text = await readFile(file, 'utf8')
  const all = JSON.parse(text)
  const list = Array.isArray(all) ? all : all.activities
  list[0].steps.push(id)
  await writeFile(file, JSON.stringify(all, null, 2))
}

for (const [name, put, id, ask, at] of [
  ['B1533 (put down 2026-11-30 21:22)', asB1533, 'B70', 'Q70', [2026, 10, 30, 21, 23]],
  ['B1149 (given back 2026-11-16 10:52)', asB1149, 'B80', 'Q80', [2026, 10, 16, 10, 53]],
]) {
  test(`the real case ${name}: its answer gets its word at the next look, once, also with the stopped worker's card on it`, () => garden(async g => {
    g.now = new Date(...at).getTime()
    g.kept = { since: 293, queuedBefore: [], waiting: [] }
    await put(g)
    await listed(g, id)
    g.cards = { 'Worker 2': `Lamps, ${id}` }
    const word = await g.look()
    assert.deepEqual([word?.about, word?.round], [id, 2])
    assert.match(word.text, new RegExp(`The person answered ${ask} under the step: fold the answers in\\.$`))
    assert.equal((await g.step(id)).refineAsk.isOpen, true)
    g.typed(word)
    g.pass(MIN)
    assert.equal(await g.look(), null)
    await g.open(id)
    await g.ready(id)
    assert.deepEqual(await g.day(), [])
  }))
}

// One more word once an ask under the step closed

/** How an ask under a step closes, by its real call: `kind` what it asks, `answered` whether its answer is folded in. */
const CLOSINGS = {
  'answered by the person': { close: (g, ask) => g.do('person', { action: 'answer', id: ask, text: 'B Thick' }), answered: true },
  'answered in a chat': { close: (g, ask, owner) => g.do(owner, { action: 'answered-in-chat', id: ask, text: 'The person, 2026-11-30: thick' }), answered: true },
  'answered by the partner': {
    close: async (g, ask) => {
      await g.byHand(ask, text => text.replace(/^(Of: .*)$/m, '$1\nRoute: partner'))
      await g.do('Advisor', { action: 'partner-answer', id: ask, text: 'B Thick', why: 'it lasts longer' })
    },
    answered: true,
  },
  withdrawn: { close: (g, ask, owner) => g.do(owner, { action: 'withdraw', id: ask, why: 'no longer needed' }), answered: false },
  'a do, answered B': { close: (g, ask) => g.do('person', { action: 'answer', id: ask, text: 'B' }), answered: false, kind: 'do' },
}
const ROUND_OPEN = 'Round 2 is open: call refined; write a new round only if something changed.'

for (const [how, { close, answered, kind = 'decide' }] of Object.entries(CLOSINGS)) {
  for (const owner of ['Worker 1', 'Advisor']) {
    test(`an ask of ${owner}'s open as the step comes back, ${how}: no word while it is open, one once it closed`, () => garden(async g => {
      const id = await g.make()
      await g.take(id)
      await g.open(id)
      const ask = await g.ask(owner, id, { kind })
      await WAYS['line-returned'](g, id)
      assert.deepEqual(await g.day(), [], 'none while it is open')
      await close(g, ask, owner)
      const word = await g.look()
      assert.equal(word?.about, id)
      assert.equal(word.text.includes(`The person answered ${ask} under the step`), answered)
      assert.ok(word.text.endsWith(`\n${ROUND_OPEN}`), word.text)
      assert.equal(word.text.includes('The answers and feedback are written'), false)
      g.typed(word)
      assert.deepEqual(await g.day(), [])
    }))

    test(`an ask of ${owner}'s opened after the word, ${how}: none while it is open, one more once it closed`, () => garden(async g => {
      const id = await g.make()
      await g.take(id)
      await g.open(id)
      await WAYS['line-returned'](g, id)
      assert.equal(await g.lookTyped(), id)
      g.pass(5 * MIN)
      const ask = await g.ask(owner, id, { kind })
      assert.deepEqual(await g.day(), [], 'none while it is open')
      await close(g, ask, owner)
      assert.equal(await g.lookTyped(), id)
      assert.deepEqual(await g.day(), [])
    }))
  }
}

test('two asks closed in one minute: no word after the first, one after the second, one for both closed between two looks', () => garden(async g => {
  const id = await g.make()
  await g.take(id)
  await g.open(id)
  const [first, second] = [await g.ask('Worker 1', id), await g.ask('Worker 1', id, { title: 'Round or square lamps?' })]
  await WAYS['a give-back'](g, id)
  g.now = START + 2 * HOUR
  await g.do('Worker 1', { action: 'withdraw', id: first, why: 'settled' })
  assert.equal(await g.look(), null, 'the second is still open')
  g.pass(20 * SEC)
  await g.do('Worker 1', { action: 'withdraw', id: second, why: 'settled' })
  g.pass(5 * SEC)
  assert.equal(await g.lookTyped(), id)
  g.pass(5 * SEC)
  assert.equal(await g.look(), null)
  // Two more, opened and closed within one minute, with no look between.
  const [third, fourth] = [await g.ask('Worker 1', id, { title: 'Brass or iron?' }), await g.ask('Worker 1', id, { title: 'High or low?' })]
  await g.do('Worker 1', { action: 'withdraw', id: third, why: 'settled' })
  await g.do('Worker 1', { action: 'withdraw', id: fourth, why: 'settled' })
  assert.equal(await g.lookTyped(), id)
  assert.deepEqual(await g.day(), [])
}))

test('an ask closed in the minute of the word gives one more; one closed in the minute of the return gives none of its own', () => garden(async g => {
  const id = await g.make()
  await g.take(id)
  await g.open(id)
  const early = await g.ask('Worker 1', id)
  g.now = START + 2 * HOUR
  await g.do('Worker 1', { action: 'withdraw', id: early, why: 'settled' })
  g.pass(5 * SEC)
  await WAYS['a give-back'](g, id)
  g.pass(5 * SEC)
  assert.equal(await g.lookTyped(), id)
  g.pass(5 * SEC)
  const late = await g.ask('Worker 1', id, { title: 'Round or square lamps?' })
  g.pass(5 * SEC)
  await g.do('Worker 1', { action: 'withdraw', id: late, why: 'settled' })
  g.pass(5 * SEC)
  assert.equal(await g.lookTyped(), id, 'closed in the minute of the word')
  assert.deepEqual(await g.day(), [])
}))

test('the refine\'s own questions are no closed asks, nor the decisions of an agreed how', () => garden(async g => {
  const id = await g.make()
  await g.take(id)
  await g.do('Advisor', { action: 'refine', id, summary: 'The gate too.', size: '1 h', questions: ['Thin or thick glass? Advised: yes'] })
  await g.do('Advisor', { action: 'refine', id, summary: 'The gate as well.', size: '1 h' })
  const items = (await g.read()).items
  assert.equal([...items.values()].find(one => one.head.get('Via') === 'refine').head.get('State'), 'withdrawn')
  assert.equal('closed' in refinedOfItem(items, items.get(id)), false)
  const how = await g.make('Light the gate')
  await g.byHand(how, text => text.replace(/Refined \((.*); ready\):/, 'Refined ($1; ready; from the how of G1 by Advisor):'))
  const ask = await g.ask('Advisor', how)
  await g.do('person', { action: 'answer', id: ask, text: 'B Thick' })
  const after = (await g.read()).items
  assert.equal(after.get(ask).head.get('State'), 'answered')
  assert.equal('closed' in refinedOfItem(after, after.get(how)), false)
}))

test('the block\'s key: the closed asks, each with its id and the minute it closed; the same in every reading; without one, today\'s', () => garden(async g => {
  const id = await g.make()
  const readings = async () => {
    const state = await g.state()
    const items = (await g.read()).items
    const lane = state.chats.find(chat => chat.name === 'Worker 1')
    return [stepOf(state, id).refined, refinedOfItem(items, items.get(id)), lane.queue.find(one => one.id === id)?.refined]
  }
  await g.byHand(id, text => text.replace(/^(Since: .*)$/m, 'Pinned: Worker 1\n$1'))
  const before = await readings()
  assert.equal('closed' in before[0], false)
  assert.equal(new Set(before.map(refinedKey)).size, 1)
  const plain = refinedKey(before[0])
  g.now = START + 2 * HOUR
  const ask = await g.ask('Lead', id, { kind: 'do' })
  await g.do('Lead', { action: 'withdraw', id: ask, why: 'settled' })
  const after = await readings()
  assert.deepEqual(after.map(one => one.closed), Array(3).fill([{ id: ask, since: '2026-11-30 11:00' }]))
  assert.deepEqual([new Set(after.map(refinedKey)).size, refinedKey(after[0]) === plain], [1, false])
  const { closed, ...rest } = after[0]
  assert.equal(refinedKey(rest), plain)
}))

// A word that was dropped

test('a dropped word goes again after 15 min, and counts with the tries that did not arrive', () => garden(async g => {
  const id = await g.make()
  await g.take(id)
  await g.open(id)
  await WAYS['a give-back'](g, id)
  for (let tries = 1; tries <= 3; tries += 1) {
    const word = await g.look()
    assert.equal(word?.about, id, `try ${tries}`)
    Object.assign(word, { state: 'dropped', why: 'the step is gone', closedAt: g.now })
    g.pass(14 * MIN)
    assert.equal(await g.look(), null, 'not before 15 min')
    g.pass(2 * MIN)
  }
  assert.equal(await g.look(), null, 'three did not arrive')
  assert.equal(refineStop(await g.step(id), g.outbox)?.rounds, 3)
}))

test('a word that the sweep drops as its step moved on goes again once the step is back', () => garden(async g => {
  const id = await g.make()
  await g.take(id)
  await g.open(id)
  await WAYS['a give-back'](g, id)
  const word = await g.look()
  const sweep = async () => whyClosed(word, { all: g.outbox, items: (await g.read()).items, runs: new Map(), goals: [], now: g.now, keep: { messageMs: 10 * MIN, answerMs: 48 * HOUR }, closing: new Set(), lanes: [], onBoard: new Set(), prefix: '' })
  assert.equal(await sweep(), null, 'it matters while the step is on the list')
  await g.take(id)
  const closed = await sweep()
  assert.match(closed?.why ?? '', /^the step is in progress now/)
  Object.assign(word, closed, { closedAt: g.now })
  g.pass(20 * MIN)
  assert.equal(await g.look(), null, 'worked on')
  await WAYS['a give-back'](g, id)
  assert.equal(await g.lookTyped(), id)
  assert.deepEqual(await g.day(), [])
}))

const KEEP = { messageMs: 10 * MIN, answerMs: 48 * HOUR }
/** What the sweep makes of a waiting word now: why it closes it, or null. */
const swept = async (g, word) => whyClosed(word, { all: [word], items: (await g.read()).items, runs: new Map(), goals: [], now: g.now, keep: KEEP, closing: new Set(), lanes: [], onBoard: new Set(), prefix: '' })?.why ?? null
/** What the partner's chat is handed to type now, by the board's own take: the ids; `outbox` then holds each word's state. */
const handed = async (g, words) => {
  const outbox = memoryStore()
  for (const word of words) await outbox.say({ ...word })
  const taken = await takeFor({ fs: files, dir: g.dir, outbox, state: await g.state(), now: g.now, keep: KEEP, chat: 'Advisor' })
  return { ids: taken.map(one => one.id), states: outbox.outbox().map(one => one.state) }
}

test('a waiting word of the board\'s is dropped once its step is ready with nothing to fold in, at the sweep and as the chat takes its words; it stays while the round is open', () => garden(async g => {
  const id = await g.make()
  await g.take(id)
  await g.open(id)
  await WAYS['line-returned'](g, id)
  const word = await g.look()
  assert.equal(await swept(g, word), null, 'its round is open')
  assert.deepEqual(await handed(g, [word]), { ids: [word.id], states: ['taken'] })
  await g.ready(id)
  assert.equal(await swept(g, word), `${id} is ready now, with nothing to fold in`)
  assert.deepEqual(await handed(g, [word]), { ids: [], states: ['dropped'] })
  // Dropped, it is never asked again: the step is ready.
  Object.assign(word, { state: 'dropped', closedAt: g.now })
  assert.deepEqual(await g.day(), [])
}))

test('a word about an answer stays until it is folded in, and the person\'s own Refine of a ready step stays', () => garden(async g => {
  const id = await g.make()
  await g.take(id)
  const ask = await g.ask('Worker 1', id)
  await g.do('person', { action: 'answer', id: ask, text: 'B Thick' })
  await WAYS['a give-back'](g, id)
  const word = await g.look()
  assert.equal(await swept(g, word), null, 'ready, with an answer to fold in')
  assert.deepEqual((await handed(g, [word])).ids, [word.id])
  g.pass(MIN)
  await g.open(id)
  await g.ready(id)
  assert.equal(await swept(g, word), `${id} is ready now, with nothing to fold in`)
  const { board, ...mine } = { ...word, id: 'w-mine' }
  assert.equal(board, true)
  assert.equal(await swept(g, mine), null)
  assert.deepEqual(await handed(g, [mine]), { ids: ['w-mine'], states: ['taken'] })
}))

test('a word that a newer one replaced never goes again beside it, and goes once that one is gone too', () => garden(async g => {
  const id = await g.make()
  await g.take(id)
  await g.open(id)
  await WAYS['a give-back'](g, id)
  const old = await g.look()
  Object.assign(old, { state: 'dropped', why: 'superseded by a newer word of the same kind (2026-11-30 10:00)' })
  g.pass(40 * MIN)
  // The newer word is about another reading of the block: it stands all the same.
  const newer = { ...old, id: 'w-newer', at: g.now, before: 'another', state: 'waiting', why: undefined }
  g.outbox.push(newer)
  for (const state of ['waiting', 'taken', 'delivered']) {
    newer.state = state
    g.pass(31 * MIN)
    assert.equal(await g.look(), null, state)
  }
  newer.state = 'failed'
  assert.equal((await g.look())?.about, id)
}))

test('a fix\'s word that a newer one replaced goes again an hour after the newer one', () => garden(async g => {
  const id = await g.make('Fix the lamps', { fixOf: 'B2' })
  await g.take(id)
  await g.open(id)
  await WAYS['a give-back'](g, id)
  const old = await g.look()
  Object.assign(old, { state: 'dropped', why: 'superseded by a newer word of the same kind (2026-11-30 10:00)' })
  g.pass(40 * MIN)
  // About another reading of the block: only the word it replaced is about the block as it stands.
  g.outbox.push({ ...old, id: 'w-newer', at: g.now, before: 'another', state: 'delivered', deliveredAt: g.now })
  g.pass(59 * MIN)
  assert.equal(await g.look(), null)
  g.pass(MIN)
  assert.equal((await g.look())?.about, id)
}))

// The cap, and a fix's word

test('the cap counts from the last answer, the last return or the last closed ask, whichever is newest (B1619: its three were used)', () => garden(async g => {
  const id = await g.make()
  const word = at => ({ id: `old${at}`, to: 'Advisor', command: 'refine', about: id, round: 2, board: true, before: `x${at}`, state: 'delivered', at, deliveredAt: at })
  const threeNow = () => { g.outbox = [0, 1, 2].map(n => word(g.now - (3 - n) * SEC)) }
  await g.take(id)
  await g.open(id)
  threeNow()
  g.pass(5 * MIN)
  await WAYS['a give-back'](g, id)
  g.pass(40 * MIN)
  assert.equal(await g.lookTyped(), id, 'since the return')
  // Three more since the return: stopped, until an ask under it closes.
  threeNow()
  g.pass(40 * MIN)
  assert.notEqual(refineStop(await g.step(id), g.outbox), null)
  assert.equal(await g.look(), null)
  const ask = await g.ask('Worker 1', id, { kind: 'do' })
  await g.do('Worker 1', { action: 'withdraw', id: ask, why: 'settled' })
  g.pass(MIN)
  assert.equal(refineStop(await g.step(id), g.outbox), null)
  assert.equal(await g.lookTyped(), id, 'since the closed ask')
  // A hand-out that was taken back, or its first time on the list, is no return.
  g.pass(5 * MIN)
  threeNow()
  g.pass(5 * MIN)
  assert.notEqual(refineStop(await g.step(id), g.outbox), null)
  for (const line of ['server: queued → refined (taken back from Worker 1: could not wake it)', 'Advisor: new → refined']) {
    await g.byHand(id, text => text.replace(/(\n## History\n(?:- .*\n)+)/, `$1- 2026-11-30 23:00 ${line}\n`))
    assert.ok((await g.step(id)).item.history.at(-1).endsWith(line))
    assert.notEqual(refineStop(await g.step(id), g.outbox), null, line)
  }
  await g.byHand(id, text => text.replace(/(\n## History\n(?:- .*\n)+)/, '$1- 2026-11-30 23:10 Lead: in line → refined (taken out of the line by Lead)\n'))
  assert.equal(refineStop(await g.step(id), g.outbox), null)
}))

test('the cap is the same wherever it is read: the gate, the page\'s row, the step\'s status and the partner\'s list', () => garden(async g => {
  const id = await g.make()
  await g.byHand(id, text => text.replace(/^State: .*$/m, 'State: new').replace(/^Refined: ready$/m, 'Refined: open').replace('; ready):', '):'))
  g.pass(50 * MIN)
  const seen = async (state = 'delivered') => {
    // The newest word is about the block as it stands, so the partner still has it.
    const before = refinedKey((await g.step(id)).refined)
    g.outbox = [1, 2, 3].map(n => ({ id: `t${n}`, to: 'Advisor', command: 'refine', about: id, round: 9, board: true, before, state, at: START + n * MIN, ...(state === 'delivered' ? { deliveredAt: START + n * MIN } : {}) }))
    const items = (await g.read()).items
    const step = await g.step(id)
    return [refineStop(step, g.outbox) !== null, step.refineState === 'stopped', step.refineStopped !== null, step.stepStatus.where === 'stopped', refineWaitOf(items, items.get(id), g.outbox) === null]
  }
  assert.deepEqual(await seen(), [true, true, true, true, true])
  // Words that failed: none is in flight, so the status says the cap itself, also after the close; the partner's list holds none.
  assert.deepEqual(await seen('failed'), [true, true, true, true, true])
  const ask = await g.ask('Lead', id, { kind: 'do' })
  await g.do('Lead', { action: 'withdraw', id: ask, why: 'settled' })
  assert.deepEqual(await seen(), [false, false, false, false, false])
  assert.deepEqual(await seen('failed'), [false, false, false, false, true])
}))

test('a fix\'s word goes again after an hour, three times at most, also when its return or a closed ask fell in the minute of its first', () => garden(async g => {
  for (const [name, fixOf, event] of [['the return', 'B1', async () => {}], ['a closed ask', 'B2', async id => {
    const ask = await g.ask('Worker 1', id, { kind: 'do' })
    await g.do('Worker 1', { action: 'withdraw', id: ask, why: 'settled' })
  }]]) {
    const id = await g.make(`Fix the lamps after ${name}`, { fixOf })
    await g.take(id)
    await g.open(id)
    g.now = Math.ceil(g.now / HOUR) * HOUR
    await WAYS['a give-back'](g, id)
    await event(id)
    g.pass(10 * SEC)
    const asked = []
    for (let minute = 0; minute < 8 * 60; minute += 5) {
      if (await g.lookTyped() === id) asked.push(minute)
      g.pass(5 * MIN)
    }
    assert.deepEqual(asked, [0, 60, 120], name)
    await g.ready(id)
  }
}))

test('a word sent in the minute an ask closed, but before it, is none of its three', () => garden(async g => {
  const id = await g.make('Fix the lamps', { fixOf: 'B2' })
  await g.take(id)
  await g.open(id)
  await WAYS['a give-back'](g, id)
  g.now = Math.ceil(g.now / HOUR) * HOUR
  assert.equal(await g.lookTyped(), id)
  g.pass(10 * SEC)
  const ask = await g.ask('Worker 1', id, { kind: 'do' })
  await g.do('Worker 1', { action: 'withdraw', id: ask, why: 'settled' })
  g.pass(10 * SEC)
  const asked = []
  for (let minute = 0; minute < 8 * 60; minute += 5) {
    if (await g.lookTyped() === id) asked.push(minute)
    g.pass(5 * MIN)
  }
  assert.deepEqual(asked, [0, 60, 120])
}))

// The order, and one word at a time

test('the gate\'s table: queued, fix, answer, then back (whatever its number), then new', () => {
  const block = (more = {}) => ({ round: 2, ready: false, accepted: null, questions: [], feedback: [], at: null, ...more })
  const step = (id, more = {}) => ({ id, title: `Step ${id}`, status: 'open', refined: null, item: {}, ...more })
  const answered = { state: 'refined', history: ['2026-11-30 09:00 Advisor: refined is ready', '2026-11-30 09:10 person: Q1 answered'] }
  const state = { advisor: { name: 'Advisor' }, backlog: [{ steps: [
    step('B400'),
    step('B12', { refined: block(), item: { state: 'refined' } }),
    step('B401', { refined: block(), item: { state: 'refined' } }),
    step('B13', { refined: block({ ready: true, asks: [{ id: 'Q1', title: 'Which?', answer: 'A' }] }), item: answered }),
    step('B402', { item: { fixOf: 'B5' } }),
    step('B14', { status: 'queued' }),
    // Ready with nothing new, worked on, the person's, finished, and an old new step: none.
    step('B15', { refined: block({ ready: true }), item: { state: 'refined' } }),
    step('B16', { status: 'progress', refined: block(), item: { state: 'in progress' } }),
    step('B17', { status: 'you', refined: block(), item: { state: 'refined' } }),
    step('B18', { item: { state: 'new' } }),
    step('B19', { status: 'done', refined: block(), item: { state: 'refined' } }),
  ] }] }
  const kept = { since: 293, queuedBefore: [], waiting: [] }
  assert.deepEqual(refineQueue(state, [], kept, START).map(one => [one.step.id, one.why]),
    [['B14', 'queued'], ['B402', 'fix'], ['B13', 'answer'], ['B12', 'back'], ['B401', 'back'], ['B400', 'new']])
})

test('while a step\'s word is open no other refine word goes; after 30 min the next does', () => garden(async g => {
  const id = await g.make()
  await g.take(id)
  await g.open(id)
  await WAYS['line-returned'](g, id)
  const { id: fresh } = await g.do('Lead', { action: 'new', title: 'Light the pond', activity: 'Lamps', text: 'A lamp at the pond.' })
  g.kept = { ...g.kept, since: Number(fresh.slice(1)) - 1 }
  // The step that came back goes before the new one, as finished work waits behind it.
  assert.equal(await g.lookTyped(), id)
  g.pass(29 * MIN)
  assert.equal(await g.look(), null)
  g.pass(2 * MIN)
  assert.equal(await g.lookTyped(), fresh)
}))

test('the word names the open round, keeps the line about answers and feedback that are there, and stays as it was for other steps', () => garden(async g => {
  const id = await g.make()
  await g.take(id)
  await g.open(id)
  await g.byHand(id, text => text.replace(/^( {2}Summary: The gate too\.)$/m, '$1\n  Feedback:\n  - Brass, please.'))
  await WAYS['line-returned'](g, id)
  assert.equal((await g.look()).text, `refine step\nStep: ${id} Light the garden lamps\nRound: 3\nThe answers and feedback are written in the step's refine block.\n${ROUND_OPEN}`)
  // A step not refined yet: its word is the same as before.
  const { id: fresh } = await g.do('Lead', { action: 'new', title: 'Light the pond', activity: 'Lamps', text: 'A lamp at the pond.' })
  await g.open(fresh)
  // B1691: its round was just written: no word for it yet.
  g.pass(6 * MIN)
  g.outbox = []
  await g.byHand(id, text => text.replace(/^State: .*$/m, 'State: done'))
  g.kept = { ...g.kept, since: 2 }
  assert.equal((await g.look()).text, `refine step\nStep: ${fresh} Light the pond\nRound: 2\nThe answers and feedback are written in the step's refine block.`)
}))

// B1691: no word for a round that was only just written
// The partner writes a round with two calls, refine and refined, some seconds apart. A look between them (or after them, from a
// state read between them) found the round open and sent a word for it: 28 of the 38 words for round 2 or later from 20 November
// to 1 December 2026. What failing looks like: a word between the two calls or after them, none (or two) for a round left open,
// or an answer, a return or a closed ask after the round that waits too.

/** The clock goes on to second `second` of the next whole minute. */
const toSecond = (g, second) => { g.now = (Math.floor(g.now / MIN) + 1) * MIN + second * SEC }
/** Looks every 10 s for 10 minutes, then a day of them, each word typed at once: `[about, seconds since the start]` of each word. */
async function leftOpen(g) {
  const from = g.now
  const sent = []
  while (g.now - from < 10 * MIN) {
    const about = await g.lookTyped()
    if (about !== null) sent.push([about, (g.now - from) / SEC])
    g.pass(10 * SEC)
  }
  return [...sent, ...(await g.day()).map(about => [about, 'later'])]
}
/** The step's round is written by `by`, with looks before and after `refined`, also from a state read between the two: no word. */
async function roundWithLooks(g, id, { by = 'Advisor', second = 30 } = {}) {
  const sent = g.outbox.length
  toSecond(g, second)
  await g.do(by, { action: 'refine', id, summary: 'The gate as well.', size: '1 h' })
  assert.equal(await g.look(), null, 'at once')
  const between = await g.state()
  g.pass(58 * SEC)
  assert.equal(await g.look(), null, 'between the two calls')
  await g.do(by, { action: 'refined', id, what: ['a lamp at the gate'], standard: 'none (no look)' })
  assert.equal(await g.look(), null, 'after refined')
  for (const later of [0, 6, 30]) {
    assert.equal(refineWhenDue(between, g.outbox, g.kept, g.now + later * SEC).refine, null, `${later} s after refined, from a state read between the two calls`)
    assert.deepEqual(refineQueue(between, g.outbox, g.kept, g.now + later * SEC), [])
  }
  assert.equal(g.outbox.length, sent)
}
/** A new step, above the gate's first look, with its first word typed. */
async function newStep(g) {
  const { id } = await g.do('Lead', { action: 'new', title: 'Light the pond', activity: 'Lamps', text: 'Warm light.' })
  const word = await g.look()
  assert.deepEqual([word?.about, word?.round, word?.why], [id, 1, 'new'])
  g.typed(word)
  return id
}

for (const [way, comesBack] of Object.entries(WAYS)) {
  /** Back with its round open, and its word typed. */
  const back = async g => {
    const id = await g.make()
    await g.take(id)
    g.pass(5 * MIN)
    await g.open(id)
    await comesBack(g, id)
    // The return came after the round, in its own minute or the next: its word goes at once.
    assert.equal(await g.lookTyped(), id)
    g.pass(20 * MIN)
    return id
  }
  test(`just written, back by ${way}: no word between the two calls and none after them`, () => garden(async g => {
    const id = await back(g)
    await roundWithLooks(g, id)
    assert.deepEqual(await g.day(), [])
  }))

  test(`just written, back by ${way}: a round left open gets exactly one word, after the 5 minutes`, () => garden(async g => {
    const id = await back(g)
    toSecond(g, 0)
    await g.open(id)
    assert.deepEqual(await leftOpen(g), [[id, 360]])
  }))
}

// The 5 minutes count from the end of the round's minute; a look comes every 10 s.
for (const [second, at] of [[0, 360], [30, 330], [59, 310]]) {
  test(`just written, a new step at second ${second}: none around the two calls; left open, one word after ${at} s`, () => garden(async g => {
    const id = await newStep(g)
    toSecond(g, second)
    await g.open(id)
    assert.deepEqual(await leftOpen(g), [[id, at]])
    await roundWithLooks(g, id, { second })
    assert.deepEqual(await g.day(), [])
  }))
}

test('the wait starts at the newest round, not where it is made ready; without one, none', () => {
  const until = (...history) => justWrittenUntil({ refined: {}, item: { history } })
  const end = at => Date.parse(at) + MIN - 1 + JUST_WRITTEN_MS
  assert.equal(until('2026-11-30 09:00 Advisor: refined, round 1', '2026-11-30 09:20 Advisor: refined is ready'), end('2026-11-30T09:00'))
  assert.equal(until('2026-11-30 09:00 Advisor: refined, round 1', '2026-11-30 09:20 Advisor: refined, round 2'), end('2026-11-30T09:20'))
  assert.equal(until('2026-11-30 09:00 Worker 1: made by the result check of B2', '2026-11-30 09:20 Advisor: refined is ready'), null)
})

test('a round stamped an hour ahead (the PC\'s clock was set back) holds no word: it goes at once, once; at the start of its own minute it waits', () => garden(async g => {
  const id = await newStep(g)
  toSecond(g, 0)
  const now = g.now
  g.now = now + HOUR
  await g.open(id)
  g.now = now
  assert.deepEqual(await leftOpen(g), [[id, 0]], 'at once, and none as the clock passes the round\'s minute')
  const other = await newStep(g)
  toSecond(g, 0)
  await g.open(other)
  assert.equal(new Date(g.now).getSeconds() + new Date(g.now).getMilliseconds(), 0, 'the very start of the minute')
  assert.equal(await g.look(), null)
}))

test('just written by another chat than the partner: it waits too', () => garden(async g => {
  for (const by of ['Advisor 2', 'Lead']) {
    // Ready once by the partner: only its first time on the ready list is the partner's alone (flow.json).
    const id = await g.make()
    await roundWithLooks(g, id, { by })
    toSecond(g, 0)
    await g.do(by, { action: 'refine', id, summary: 'The gate too.', size: '1 h' })
    assert.deepEqual(await leftOpen(g), [[id, 360]], by)
    await g.byHand(id, text => text.replace(/^State: .*$/m, 'State: done'))
  }
}))

test('just written, then an answer: its word goes at once, also in the round\'s own minute', () => garden(async g => {
  for (const pass of [5 * SEC, 2 * MIN]) {
    const id = await newStep(g)
    toSecond(g, 10)
    await g.open(id)
    assert.equal(await g.look(), null, 'just written')
    const ask = await g.ask('Lead', id)
    g.pass(pass)
    assert.equal(await g.look(), null, 'its ask is open')
    await g.do('person', { action: 'answer', id: ask, text: 'B Thick' })
    assert.equal(await g.lookTyped(), id, `${pass / SEC} s later`)
    assert.deepEqual(await g.day(), [])
    await g.byHand(id, text => text.replace(/^State: .*$/m, 'State: done'))
  }
}))

test('just written with a question, then its answer: the word goes at once', () => garden(async g => {
  const id = await newStep(g)
  toSecond(g, 10)
  await g.do('Advisor', { action: 'refine', id, summary: 'The gate?', size: '1 h', questions: ['Thin or thick glass? Advised: yes, thick'] })
  assert.equal(await g.look(), null, 'its question is open')
  g.pass(5 * SEC)
  await g.do('person', { action: 'answer', id: newestAsk((await g.read()).items, id), text: 'yes' })
  assert.equal(await g.lookTyped(), id)
  assert.deepEqual(await g.day(), [])
}))

test('just written, then back on the ready list: its word goes at once, also in the round\'s own minute', () => garden(async g => {
  for (const pass of [5 * SEC, 2 * MIN]) {
    const id = await g.make()
    await g.take(id)
    toSecond(g, 10)
    await g.open(id)
    g.pass(pass)
    assert.equal(await g.look(), null, 'worked on')
    await WAYS['a give-back'](g, id)
    assert.equal(await g.lookTyped(), id, `${pass / SEC} s later`)
    assert.deepEqual(await g.day(), [])
    await g.byHand(id, text => text.replace(/^State: .*$/m, 'State: done'))
  }
}))

test('just written, then an ask under it withdrawn: at once in a later minute; one withdrawn in the round\'s own minute counts as before it', () => garden(async g => {
  const withdrawn = async pass => {
    const id = await newStep(g)
    toSecond(g, 0)
    await g.open(id)
    const ask = await g.ask('Lead', id, { kind: 'do' })
    g.pass(pass)
    await g.do('Lead', { action: 'withdraw', id: ask, why: 'settled' })
    return id
  }
  const later = await withdrawn(MIN)
  assert.equal(await g.lookTyped(), later, 'in the next minute')
  assert.deepEqual(await g.day(), [])
  await g.byHand(later, text => text.replace(/^State: .*$/m, 'State: done'))
  const same = await withdrawn(50 * SEC)
  assert.deepEqual(await leftOpen(g), [[same, 310]], 'in the same minute: the round\'s 6 minutes, 50 s of them gone')
}))

test('just written, and the round withdraws its own earlier question: nothing happened after it', () => garden(async g => {
  const id = await newStep(g)
  await g.do('Advisor', { action: 'refine', id, summary: 'The gate?', size: '1 h', questions: ['Thin or thick glass? Advised: yes, thick'] })
  assert.equal(await g.look(), null, 'its question is open')
  g.pass(3 * MIN)
  await roundWithLooks(g, id)
  assert.deepEqual(await g.day(), [])
}))

test('a fix the board made open gets its first word at once and its hourly ones after; its own round waits like any other', () => garden(async g => {
  const { id } = await g.do('Lead', { action: 'new', title: 'Fix the lamps', activity: 'Lamps', text: 'They flicker.' })
  toSecond(g, 0)
  // As a failed check writes a third try: a block, but no line in the History that says a round was written.
  const stampNow = '2026-11-30 09:02'
  await g.byHand(id, text => text.replace(/^(Since: .*)$/m, '$1\nFix of: B2\nRefined: open')
    .replace('\n## History\n', `\n## Refined\n  Refined (${stampNow}; open; from the result check of B2 by Worker 2):\n  Summary: Fix what the check found.\n  What we build:\n  - the lamps stay on\n\n## History\n`))
  assert.equal(g.now, Date.parse(stampNow.replace(' ', 'T')), 'the block is of this minute')
  const word = await g.look()
  assert.deepEqual([word?.about, word?.why], [id, 'fix'])
  g.typed(word)
  g.pass(59 * MIN)
  assert.equal(await g.look(), null)
  g.pass(MIN)
  assert.equal(await g.lookTyped(), id, 'an hour later')
  g.pass(20 * MIN)
  await g.open(id)
  assert.equal(await g.look(), null, 'its own round, just written')
  g.pass(6 * MIN)
  assert.equal(await g.lookTyped(), id)
}))

test('while a round is just written, another step\'s word goes, and the person\'s own Refine of the step too', () => garden(async g => {
  const id = await newStep(g)
  await g.open(id)
  assert.equal(await g.look(), null)
  const { id: other } = await g.do('Lead', { action: 'new', title: 'Light the gate', activity: 'Lamps', text: 'Warm light.' })
  const word = await g.look()
  assert.deepEqual([word?.about, word?.why], [other, 'new'])
  const mine = checkSay({ to: 'Advisor', command: 'refine', step: id }, await g.state(), 4000)
  assert.deepEqual([mine.ok, mine.message?.about, mine.message?.round], [true, id, 2])
  // Their word stands as any word about the block: the board sends none beside it, also after the 5 minutes.
  g.outbox = [g.outbox[0], { ...mine.message, id: 'w-mine', at: g.now, state: 'delivered', deliveredAt: g.now }]
  await g.byHand(other, text => text.replace(/^State: .*$/m, 'State: done'))
  assert.deepEqual(await g.day(), [])
}))

test('rounds that were made ready use up none of the three tries', () => garden(async g => {
  const id = await newStep(g)
  for (let n = 0; n < 4; n += 1) await roundWithLooks(g, id)
  assert.deepEqual([g.outbox.length, refineStop(await g.step(id), g.outbox)], [1, null])
  toSecond(g, 0)
  await g.open(id)
  assert.deepEqual(await leftOpen(g), [[id, 360]])
}))


// B1885 (B1687's remark 9): Autopilot's "took the advice" after a round ends B1691's wait, as the person's answer does; ANSWERED stays the
// person's own. What failing looks like: the gate's word 5 minutes after Autopilot answered, when Autopilot's own word did not go.
/** A new step whose round 1 asks an advised question; Autopilot takes the advice `after` the round. Seconds from the round to each word. */
async function advised(g, { after = 70 * SEC, ownWord = false } = {}) {
  const { id } = await g.do('Lead', { action: 'new', title: 'Light the pond', activity: 'Lamps', text: 'Warm light.' })
  g.typed(await g.look())
  toSecond(g, 5)
  const from = g.now
  await g.do('Advisor', { action: 'refine', id, summary: 'The gate?', size: '1 h', questions: ['Thin or thick glass? Advised: yes, thick'] })
  g.pass(after)
  const pass = await g.do('server', { action: 'autopilot', on: true })
  assert.deepEqual(pass.refines.map(one => [one.step, one.back]), [[id, false]], 'Autopilot took the advice')
  assert.ok((await g.item(id)).sections.get('History').some(one => /server: autopilot: took the advice: Q\d+$/.test(one)))
  // Its own refine word, as the board types it after the pass (when it goes).
  if (ownWord) g.outbox.push({ id: `own-${id}`, command: 'refine', about: id, to: 'Advisor', at: g.now, state: 'delivered', takenAt: g.now, deliveredAt: g.now, round: 2, text: 'refine step' })
  const words = []
  while (g.now - from < 20 * MIN) {
    const word = await g.lookTyped()
    if (word !== null) words.push(Math.round((g.now - from) / SEC))
    g.pass(10 * SEC)
  }
  return { id, words, all: g.outbox.filter(one => one.command === 'refine' && one.about === id && one.round !== 1) }
}

test('B1885: Autopilot takes the advice 70 s after the round and its own word does not go: the gate\'s word goes at once, once', () => garden(async g => {
  const { words } = await advised(g)
  assert.deepEqual(words, [70], 'at once after the answer, not after the 5 minutes')
}))

test('B1885: Autopilot takes the advice and its own word goes: one word in all', () => garden(async g => {
  const { words, all } = await advised(g, { ownWord: true })
  assert.deepEqual(words, [], 'the gate sends none beside it')
  assert.equal(all.length, 1)
}))

test('B1885: a "took the advice" line from before the round ends no wait; a send-back is not this rule', () => {
  const until = (...history) => justWrittenUntil({ refined: {}, item: { history } })
  const end = at => Date.parse(at) + MIN - 1 + JUST_WRITTEN_MS
  assert.equal(until('2026-11-30 09:00 server: autopilot: took the advice: Q1', '2026-11-30 09:05 Advisor: refined, round 2'), end('2026-11-30T09:05'), 'an older one holds the wait')
  assert.equal(until('2026-11-30 09:05 Advisor: refined, round 2', '2026-11-30 09:06 server: autopilot: took the advice: Q1'), null, 'a later one ends it')
  assert.equal(until('2026-11-30 09:05 Advisor: refined, round 2', '2026-11-30 09:06 Worker 1: checkpoint · autopilot: took the advice: Q1'), end('2026-11-30T09:05'), 'only the line\'s own words')
  // The cap of three board words counts from the person's answers only: Autopilot's advice is none of them (ANSWERED unchanged).
  const step = { id: 'B9', refined: {}, item: { history: ['2026-11-30 09:00 Advisor: refined, round 1', '2026-11-30 11:00 server: autopilot: took the advice: Q1'] } }
  const board = [1, 2, 3].map(n => ({ command: 'refine', about: 'B9', board: true, at: Date.parse('2026-11-30T09:00') + n * 20 * MIN, state: 'delivered', takenAt: 1 }))
  assert.notEqual(refineStop(step, board), null, 'still stopped after Autopilot\'s advice')
})

// B1885 (B1687's remark 2; B1659's review 4 and 8): the person's own Refine says "Done: refined" only once a round was written or made
// ready after their word, by the count of those lines in the step's History that the word keeps (`roundsBefore`). The block's key also
// changes with an ask that opens, is answered or withdrawn, and with an answer to the refine's own question. What failing looks like:
// "Done: refined" on the person's Refine line with no new "refined, round N" or "refined is ready" line after their click.
const { refineDone } = await import('../src/waitLine.mjs')
const DONE_CASES = {
  'an ask opens': [false, async (g, id) => { await g.ask('Lead', id) }],
  'an ask opens and is withdrawn': [false, async (g, id) => { const ask = await g.ask('Lead', id); await g.do('Lead', { action: 'withdraw', id: ask, why: 'not needed' }) }],
  'an ask opens and is answered': [false, async (g, id) => { const ask = await g.ask('Lead', id); await g.do('person', { action: 'answer', id: ask, text: 'B Thick' }) }],
  'a question of the refine itself is answered': [false, async (g, id, q) => { await g.do('person', { action: 'answer', id: q, text: 'yes' }) }],
  'refined makes the open round ready': [true, async (g, id) => { await g.ready(id) }],
  'a new round is written': [true, async (g, id) => { await g.open(id) }],
}
/** A ready step with an open round (or one whose question waits), then the person's Refine through the real check: the step's id, its question, the word. */
async function personsRefine(g, name) {
  const id = await g.make()
  let q = null
  if (name.startsWith('a question')) {
    await g.do('Advisor', { action: 'refine', id, summary: 'The gate?', size: '1 h', questions: ['Thin or thick glass? Advised: yes, thick'] })
    q = newestAsk((await g.read()).items, id)
  } else if (!name.startsWith('a new round')) await g.open(id)
  g.pass(10 * MIN)
  const said = checkSay({ to: 'Advisor', command: 'refine', step: id }, await g.state(), g.now)
  assert.equal(said.ok, true, said.why)
  return { id, q, word: { ...said.message, id: 'w-mine', at: g.now, state: 'delivered', deliveredAt: g.now } }
}
/** The board's saving pass: the first "Done" it sees is kept on the word (`doneAt`), as the server keeps it. */
const savingPass = async (g, word, id) => {
  const done = refineDone(word, await g.step(id))
  if (done !== null && word.doneAt === undefined) word.doneAt = done.at
  return done
}
for (const [name, [isDone, act]] of Object.entries(DONE_CASES)) {
  for (const saving of [false, true]) {
    test(`B1885: the person's Refine, then ${name}${saving ? ', with a saving pass in between' : ''}: ${isDone ? 'Done' : 'not done'}`, () => garden(async g => {
      const { id, q, word } = await personsRefine(g, name)
      assert.equal(Number.isInteger(word.roundsBefore), true, 'the word keeps the count')
      if (saving) assert.equal(await savingPass(g, word, id), null, 'nothing new yet')
      g.pass(2 * MIN)
      await act(g, id, q)
      if (saving) await savingPass(g, word, id)
      assert.equal(refineDone(word, await g.step(id))?.words ?? 'not done', isDone ? 'refined' : 'not done')
      assert.equal(word.doneAt !== undefined, saving && isDone, 'kept only once a round was written')
    }))
  }
}

test('B1885: refine and refined in the click\'s own minute count only when written after it; a copy of the word keeps the count', () => garden(async g => {
  const id = await g.make()
  toSecond(g, 10)
  await g.open(id)
  g.pass(20 * SEC)
  const said = checkSay({ to: 'Advisor', command: 'refine', step: id }, await g.state(), g.now)
  const word = { ...said.message, id: 'w-mine', at: g.now, state: 'delivered' }
  assert.equal(refineDone(word, await g.step(id)), null, 'the round written before the click, in its minute, is none of it')
  // A retry of a word the chat could not type is a copy made by the store (retryFailed): the count goes with it.
  const outbox = memoryStore()
  await outbox.say({ ...word, state: 'waiting' })
  const keep = { messageMs: 1e12, answerMs: 1e12, pause: null }
  await outbox.take('Advisor', g.now, keep)
  await outbox.settle('Advisor', { failed: ['w-mine'], why: { 'w-mine': 'busy' } }, g.now, { newId: () => 'x' })
  assert.deepEqual(await outbox.retryFailed(g.now + HOUR, keep, { newId: () => 'w-copy' }), ['w-copy'])
  const copy = outbox.outbox().find(one => one.id === 'w-copy')
  assert.equal(copy.roundsBefore, word.roundsBefore)
  g.pass(20 * SEC)
  await g.ready(id)
  for (const one of [word, copy]) assert.equal(refineDone(one, await g.step(id))?.words, 'refined', `${one.id}: made ready after the click, in its minute`)
}))

test('B1885: a word from before this change (no count) is judged as before: the block\'s key decides', () => garden(async g => {
  const { id, word } = await personsRefine(g, 'an ask opens')
  const { roundsBefore, ...old } = word
  g.pass(2 * MIN)
  await g.ask('Lead', id)
  assert.equal(refineDone(old, await g.step(id))?.words, 'refined', 'as before: the key changed')
  assert.equal(refineDone(word, await g.step(id)), null)
}))

// B1885 (B1687's remark 8): a board refine word still waiting once its round was written since is dropped by the sweep, marked
// `written`; it is no try and starts no RETRY_MS. What failing looks like: two words for one round left open, a round left open whose
// word comes after 15 minutes, or a round that gets none after three such drops.
async function sweepWords(g) {
  const store = await g.read()
  for (const word of g.outbox.filter(one => one.state === 'waiting')) {
    const closed = whyClosed(word, { all: g.outbox, items: store.items, runs: new Map(), goals: [], now: g.now, keep: 10 * MIN, closing: new Map(), prefix: 'Garden - ' })
    if (closed !== null) Object.assign(word, closed, { closedAt: g.now })
  }
}
/** Looks every 10 s for `ms`, the sweep before each; from `takeAt` s on the Advisor takes all that waits. Seconds from the start of each word. */
async function playSweep(g, ms, takeAt, events = {}) {
  const from = g.now
  while (g.now - from < ms) {
    const s = Math.round((g.now - from) / SEC)
    if (events[s] !== undefined) await events[s]()
    await sweepWords(g)
    await g.look()
    if (s >= takeAt) for (const word of g.outbox.filter(one => one.state === 'waiting')) g.typed(word)
    g.pass(10 * SEC)
  }
  return g.outbox.map(one => ({ at: Math.round((one.at - from) / SEC), state: one.state, written: one.written === true }))
}
const freshNew = async g => {
  const { id } = await g.do('Lead', { action: 'new', title: 'Light the pond', activity: 'Lamps', text: 'Warm light.' })
  g.now = Math.ceil(g.now / MIN) * MIN + SEC
  return id
}
for (const take of [60, 270]) {
  test(`B1885: the round written at 30 s while its word waits, left open, taken from ${take} s: one word typed, at 6 minutes`, () => garden(async g => {
    const id = await freshNew(g)
    const words = await playSweep(g, 60 * MIN, take, { 30: () => g.open(id) })
    assert.deepEqual(words, [{ at: 0, state: 'dropped', written: true }, { at: 360, state: 'delivered', written: false }])
  }))
}

test('B1885: the round written and made ready while its word waits: the word goes, and none after it', () => garden(async g => {
  const id = await freshNew(g)
  const words = await playSweep(g, 60 * MIN, 99999, { 30: () => g.open(id), 50: () => g.ready(id) })
  assert.deepEqual(words, [{ at: 0, state: 'dropped', written: true }])
}))

test('B1885: five rounds left open, none taken: each round gets its word, and the board never stops on them', () => garden(async g => {
  const id = await freshNew(g)
  const events = {}
  for (let n = 0; n < 5; n += 1) events[30 + n * 1800] = () => g.open(id)
  const words = await playSweep(g, 5 * 30 * MIN, 99999, events)
  for (let n = 0; n < 5; n += 1) assert.ok(words.some(one => one.at > 30 + n * 1800 && one.at <= 30 + n * 1800 + 7 * 60), `round ${n + 1} got its word`)
  assert.equal(refineStop(await g.step(id), g.outbox), null)
  assert.deepEqual(words.map(one => one.written), [true, true, true, true, true, false], 'the first word and each round\'s, but the last, dropped as a round was written')
}))

for (const end of ['withdrawn', 'left open']) {
  test(`B1885: a block is there, its word waits, an ask comes and is ${end}: ${end === 'withdrawn' ? 'one new word at once' : 'none'}`, () => garden(async g => {
    const id = await freshNew(g)
    await g.open(id)
    g.pass(6 * MIN)
    let ask
    const events = { 30: async () => { ask = await g.ask('Lead', id) } }
    if (end === 'withdrawn') events[300] = () => g.do('Lead', { action: 'withdraw', id: ask, why: 'not needed' })
    const words = await playSweep(g, 60 * MIN, 99999, events)
    const after = words.filter(one => one.at >= 300)
    assert.deepEqual(after.map(one => one.at), end === 'withdrawn' ? [300] : [])
  }))
}

test('B1885: the person\'s own Refine is never dropped as written; a board word whose block is not written stays', () => garden(async g => {
  const id = await g.make()
  g.pass(10 * MIN)
  const said = checkSay({ to: 'Advisor', command: 'refine', step: id }, await g.state(), g.now)
  const mine = { ...said.message, id: 'w-mine', at: g.now, state: 'waiting' }
  g.outbox.push(mine)
  g.pass(MIN)
  await g.open(id)
  await sweepWords(g)
  assert.equal(mine.state, 'waiting', 'the person\'s word stays')
  const other = await freshNew(g)
  const word = await g.look()
  assert.equal(word?.about, other)
  g.pass(MIN)
  await sweepWords(g)
  assert.equal(word.state, 'waiting', 'nothing written: it stays')
}))

test('B1885: the sweep writes the mark, and a board restart reads it: still no try and no wait', async t => {
  const outDir = await mkdtemp(join(tmpdir(), 'refine-written-'))
  t.after(() => rm(outDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  await garden(async g => {
    const id = await freshNew(g)
    const outbox = await fileStore(outDir, g.now)
    const word = await g.look()
    await outbox.say({ ...word })
    g.pass(30 * SEC)
    await g.open(id)
    const closed = await sweepOutbox({ dir: g.dir, outbox, state: {}, now: g.now, keep: { messageMs: 1e12, answerMs: 1e12, pause: null }, fs: files })
    assert.deepEqual(closed.map(one => [one.id, one.state, one.written]), [[word.id, 'dropped', true]])
    const again = (await fileStore(outDir, g.now)).outbox().find(one => one.id === word.id)
    assert.deepEqual([again.state, again.written], ['dropped', true], 'kept on file')
    assert.equal(isWrittenDrop(again), true)
  })
})

// B1885 (chat 1's review, 1): refineGate.mjs reads TOOK_ADVICE from reportLines.mjs, never autopilot.mjs: that import closed refineGate →
// autopilot → recapRound → stepStatus → refineGate, and an entry that loads recapRound or stepStatus first threw at autopilot.mjs's top level.
test('B1885: every module of that circle loads first in a fresh process', async () => {
  const { spawnSync } = await import('node:child_process')
  const root = new URL('..', import.meta.url)
  for (const file of ['src/recapRound.mjs', 'src/stepStatus.mjs', 'src/refineGate.mjs', 'src/work/autopilot.mjs']) {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')))
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(new URL(file, root).href)})`], { encoding: 'utf8', windowsHide: true, env, timeout: 60_000 })
    assert.equal(run.status, 0, `${file} first: ${run.stderr.split('\n').find(line => /Error/.test(line)) ?? run.stderr.slice(0, 300)}`)
  }
})

test('B1885: a round written by hand, with no History line of the refine call, is Done by its round number; an ask that opens beside it is not', () => garden(async g => {
  const { id } = await g.do('Lead', { action: 'new', title: 'Light the pond', activity: 'Lamps', text: 'Warm light.' })
  const said = checkSay({ to: 'Advisor', command: 'refine', step: id }, await g.state(), g.now)
  const word = { ...said.message, id: 'w-mine', at: g.now, state: 'delivered' }
  g.pass(2 * MIN)
  await g.ask('Lead', id)
  assert.equal(refineDone(word, await g.step(id)), null, 'an ask alone is no round')
  const at = new Date(g.now + MIN)
  const stampOf = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  await g.byHand(id, text => text.replace('## History', `## Refined\n  Refined (round 1, by Advisor, ${stampOf(at)}):\n  Summary: A lamp by the pond.\n  Size: about 1 hour\n\n## History`))
  assert.equal(refineDone(word, await g.step(id))?.words, 'refined', 'its round number reached the round asked for')
}))
