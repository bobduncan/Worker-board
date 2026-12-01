// B1666, by the real calls (chat 1's review of 2026-12-01): an open ask that stops holding a step (held for the person's words,
// rule 15, or kept for the goal's recap) frees the refine gate, `refined`, the ready list and the hand-out at once, and is an event
// of its own for the refine gate (stepAsks.mjs `freedAsksOf`, the block's `freed`), as B1659 made a closed ask one: one word per
// event, also when the block's one word went before the ask was filed. Every ask, hold, release, hand-over and answer here is the
// work API's own call on a real store, the gate is refineWhenDue on the real buildState, the hand-out is state.readyList and the
// server's move to queued, and the page's group is the Advisor tab's Refine part. Made-up garden project in a temporary folder.

import assert from 'node:assert/strict'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

import { answer, typed } from '../fixtures/lines.mjs'
import { refinedKey } from '../src/backlog.mjs'
import { parseConfig } from '../src/config.mjs'
import { refineWhenDue } from '../src/refineGate.mjs'
import { buildState } from '../src/state.mjs'
import { workApi } from '../src/work/api.mjs'
import { GUARDS } from '../src/work/guards.mjs'
import { migrateBacklog } from '../src/work/migrate.mjs'
import { readStore, share, writeStore } from '../src/work/store.mjs'

// B917: these tests edit store files by hand and read at once; on the board a hand edit shows within share.ms.
share.ms = 0

const SEC = 1000
const MIN = 60 * SEC
const HOUR = 60 * MIN
const START = new Date(2026, 10, 30, 9, 0).getTime()
// No focus goal in the board's settings here: the hand-out may give beyond it.
const config = { ...parseConfig('{}', {}), project: 'C:\\garden', handOutBeyondFocus: true }
const ROLES = { Lead: 'main', 'Worker 1': 'worker', 'Worker 2': 'worker', Advisor: 'advisor' }
const BLOCKING_OPEN = 'an ask with Blocking yes is open'

// The Advisor tab's Refine part, out of the page's script (as refineList.test.mjs reads it).
const script = await readFile(join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'board.js'), 'utf8')
const page = {}
vm.runInNewContext(`${script.slice(script.indexOf('// refinelist:start'), script.indexOf('// refinelist:end'))}\nObject.assign(this, { refineGroups })`, page)

/** The board's chats, at rest. */
const app = name => JSON.stringify({ title: `Garden - ${name}`, sessionId: `local_${name}`, cliSessionId: `cli-${name}`, cwd: 'C:\\garden', isArchived: false, createdAt: START - 2 * HOUR, lastActivityAt: START - 5 * MIN, lastAssistantUuid: 'u-1' })
const rested = at => ({ text: [typed(at - 30 * MIN, 'Lamps'), answer(at - 29 * MIN, 'Done.')].join('\n'), isCut: false, modifiedAt: at - 29 * MIN })

/** A board over a real store, its focus goal G29 with Autopilot on (unless `autopilot` is false). */
async function garden(work, { autopilot = true } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'ask-holds-'))
  const scratch = await mkdtemp(join(tmpdir(), 'ask-holds-try-'))
  await writeStore(dir, migrateBacklog('## Lamps\n- [ ] B1 Trim the wicks\n', { now: START }), undefined, { now: START })
  const ctxOf = (at, chat, more = {}) => ({
    dir: at, now: g.now, prefix: 'Garden - ', roleOf: one => ROLES[one] ?? null, freeChats: new Set(['Worker 1', 'Worker 2']), chats: Object.keys(ROLES),
    kinds: [], autopilot, focusGoal: 'G29', focusHasDemo: true, recaps: [], pictureProblem: async () => null, hasGoal: () => true,
    ...(['server', 'person'].includes(chat) ? { as: chat } : {}), ...more,
  })
  const g = {
    dir, now: START + MIN, outbox: [], kept: { since: 1, queuedBefore: [], waiting: [] },
    call: (chat, body, more = {}) => workApi(['server', 'person'].includes(chat) ? body : { chat, ...body }, ctxOf(dir, chat, more)),
    do: async (...args) => {
      const done = await g.call(...args)
      assert.equal(done.ok, true, done.why)
      return done.result
    },
    pass: ms => { g.now += ms },
    item: async id => (await readStore(dir)).items.get(id),
    /** The board as it stands: read from the store anew each time, as after a restart; only the outbox is kept. */
    state: async () => buildState({
      listText: '{"prefix":"Garden - ","main":"Lead"}', appChatTexts: Object.keys(ROLES).map(app), tails: Object.fromEntries(Object.keys(ROLES).map(name => [`cli-${name}`, rested(g.now)])), planLineTexts: {},
      work: { ok: true, dir, ...(await readStore(dir)) }, adviceText: null, folders: null, askTexts: [], pictureLists: {},
    }, { lines: [], outbox: g.outbox, runs: [], board: { startedAt: START, offSince: null }, seen: { shown: Object.fromEntries(Object.keys(ROLES).map(name => [name, g.now - 5 * SEC])), other: {} }, now: g.now, config }),
    step: async id => (await g.state()).backlog.flatMap(activity => activity.steps).find(step => step.id === id),
    /** One look of the gate, its word typed in the Advisor's chat at once: the step it is about, or null. */
    look: async () => {
      const due = refineWhenDue(await g.state(), g.outbox, g.kept, g.now).refine
      if (due === null) return null
      g.outbox.push({ id: `w${g.outbox.length + 1}`, at: g.now, ...due, state: 'delivered', takenAt: g.now, deliveredAt: g.now })
      return due.about
    },
    /** The looks of the next hour, ten minutes apart: the steps they asked about. */
    hour: async () => {
      const asked = []
      for (let minute = 0; minute < 60; minute += 10) {
        const about = await g.look()
        if (about !== null) asked.push(about)
        g.pass(10 * MIN)
      }
      return asked
    },
    /** What the board shows of the step now: its Refine group, whether it is on the ready list (or why not), the blocking guard. */
    seen: async id => {
      const state = await g.state()
      const group = JSON.parse(JSON.stringify(page.refineGroups(state.backlog))).find(one => one.steps.some(step => step.id === id))?.state ?? null
      const ready = state.readyList.ready.some(one => one.id === id)
      const held = state.readyList.held.find(one => one.id === id)?.why ?? null
      const items = (await readStore(dir)).items
      return { group, ready, held, blocking: GUARDS[BLOCKING_OPEN](items.get(id), { store: { items } }) }
    },
    /** The Advisor's `refined` tried on a copy of the store, so the sequence goes on as it was: `{ ok, why }`. */
    tryRefined: async id => {
      const copy = await mkdtemp(join(scratch, 'try-'))
      await cp(dir, copy, { recursive: true })
      const done = await workApi({ chat: 'Advisor', action: 'refined', id, what: ['a lamp at every bench'] }, ctxOf(copy, 'Advisor'))
      return { ok: done.ok, why: done.why ?? null }
    },
    /** The board's give: the server's move to queued for a free worker. */
    give: id => g.call('server', { action: 'advance', id, to: 'queued', for: 'Worker 2' }),
    /** A ready step of the focus goal, made by the partner's calls; its id. With `open`, its round 2 stands open. */
    make: async ({ open = false } = {}) => {
      const { id } = await g.do('Lead', { action: 'new', title: 'Light the garden lamps', activity: 'Lamps', text: 'Warm light on every path.', goal: 'G29' })
      await g.do('Advisor', { action: 'refine', id, summary: 'A lamp at every bench.', size: '1 h' })
      await g.do('Advisor', { action: 'refined', id, what: ['a lamp at every bench'], standard: 'none (no look)' })
      g.kept = { ...g.kept, since: Number(id.slice(1)) }
      if (open) await g.do('Advisor', { action: 'refine', id, summary: 'The gate too.', size: '1 h' })
      g.pass(MIN)
      return id
    },
    ask: async (id, body, chat = 'Worker 1') => (await g.do(chat, { action: 'ask', of: id, blocking: false, ...body })).id,
    decide: (id, more = {}) => g.ask(id, { kind: 'decide', title: 'Thin or thick glass?', text: 'Each has a drawback.', ...more }),
    words: id => g.do('Lead', { action: 'words', id, text: ['The lamps are brass now.'], where: 'chat 2' }),
    stillStands: (ask, chat = 'Worker 1') => g.do(chat, { action: 'note', to: 'main', of: ask, text: 'still stands: the brass changes nothing here' }),
    answer: (ask, words = 'Thin.') => g.do('person', { action: 'answer', id: ask, text: words }),
    byHand: async (id, change) => {
      const file = join(dir, `${id}.md`)
      const text = await readFile(file, 'utf8')
      assert.notEqual(change(text), text, 'the hand edit changes the file')
      await writeFile(file, change(text))
    },
  }
  try {
    await work(g)
  } finally {
    for (const one of [dir, scratch]) await rm(one, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// A round open whose one word went before the ask was filed (the review's case): the ask stopping to hold is the next word.

test('round open, its word gone; an ask filed, `refined` refused; the ask held for the person\'s words: one word, `refined` goes; released, it holds again; answered, one more word', () => garden(async g => {
  const id = await g.make({ open: true })
  assert.deepEqual(await g.hour(), [id], 'the open round gets its word, after B1691\'s wait')
  g.pass(MIN)
  const ask = await g.decide(id)
  assert.deepEqual([await g.look(), (await g.tryRefined(id)).ok, (await g.seen(id)).group], [null, false, 'answers'])
  assert.match((await g.tryRefined(id)).why, new RegExp(`${ask} .* still open`))
  g.pass(MIN)
  assert.deepEqual((await g.words(id)).held, [ask])
  const held = await g.seen(id)
  assert.notEqual(held.group, 'answers')
  assert.equal((await g.tryRefined(id)).ok, true, 'nothing holds the step: `refined` goes through')
  assert.deepEqual(await g.hour(), [id], 'exactly one word for the hold')
  // Its chat says it still stands: it holds again, and no word goes while it is open.
  await g.stillStands(ask)
  assert.deepEqual([(await g.seen(id)).group, (await g.tryRefined(id)).ok], ['answers', false])
  assert.deepEqual(await g.hour(), [])
  // Answered: its answer waits for the fold, and one word goes.
  await g.answer(ask)
  assert.deepEqual(await g.hour(), [id])
  assert.equal((await g.tryRefined(id)).ok, true)
}))

test('round open, its word gone; a look the partner hands over, kept for the recap: one word, `refined` goes; no longer kept, it holds again and the old key never comes back', () => garden(async g => {
  const id = await g.make({ open: true })
  assert.deepEqual(await g.hour(), [id])
  g.pass(MIN)
  const ask = await g.ask(id, { kind: 'look', title: 'Warm or cold light?', text: 'Each looks different.' })
  const before = refinedKey((await g.step(id)).refined)
  assert.deepEqual([await g.look(), (await g.tryRefined(id)).ok], [null, false])
  g.pass(MIN)
  await g.do('Advisor', { action: 'escalate', id: ask, why: 'a new look of the lamps is yours' })
  assert.equal((await g.item(ask)).head.get('Route'), 'recap')
  assert.notEqual((await g.seen(id)).group, 'answers')
  assert.equal((await g.tryRefined(id)).ok, true)
  assert.deepEqual(await g.hour(), [id], 'exactly one word for the keep')
  const kept = refinedKey((await g.step(id)).refined)
  // No longer kept (its kept line still in its Route section): it holds again at the next refresh.
  await g.byHand(ask, text => text.replace(/^Route: recap$/m, 'Route: person'))
  assert.deepEqual([(await g.seen(id)).group, (await g.tryRefined(id)).ok], ['answers', false])
  const after = refinedKey((await g.step(id)).refined)
  assert.notEqual(after, before, 'the key the first word carried does not come back')
  assert.notEqual(after, kept)
  assert.deepEqual(await g.hour(), [])
}))

test('round open, its word gone; a do the main chat hands on, kept for the recap: one word', () => garden(async g => {
  const id = await g.make({ open: true })
  assert.deepEqual(await g.hour(), [id])
  g.pass(MIN)
  const ask = await g.ask(id, { kind: 'do', title: 'After the lamps are lit, reopen the lamp play link.', text: 'After the lamps are lit, reopen the lamp play link.' })
  assert.equal((await g.item(ask)).head.get('Route'), 'main')
  assert.deepEqual([await g.look(), (await g.tryRefined(id)).ok], [null, false])
  g.pass(MIN)
  await g.do('Lead', { action: 'escalate', id: ask, why: 'Opening a play link is the person\'s own action; no chat can do it.' })
  assert.equal((await g.item(ask)).head.get('Route'), 'recap')
  assert.equal((await g.tryRefined(id)).ok, true)
  assert.deepEqual(await g.hour(), [id])
}))

test('a look kept for the recap at its filing never held: it changes no key and sends no word, and holds back nothing', () => garden(async g => {
  const id = await g.make({ open: true })
  assert.deepEqual(await g.hour(), [id])
  const before = refinedKey((await g.step(id)).refined)
  g.pass(MIN)
  const ask = await g.ask(id, {
    kind: 'look', title: 'Brass or iron frame?', pictures: [`pictures/${id}/frame.png`], play: 'main',
    text: `Context: ${id} the garden lamps\nProblem: The frame looks plain.\nApprove: keep the brass frame\nSend back: a later step changes it`,
  })
  assert.equal((await g.item(ask)).head.get('Route'), 'recap')
  // With options and advice too: the filing writes the route's line right after its "asked" line, nothing between.
  const chosen = await g.ask(id, {
    kind: 'look', title: 'Round or square lamp?', pictures: [`pictures/${id}/shape.png`], play: 'main', options: ['A round', 'B square'], advice: 'A',
    text: `Context: ${id} the garden lamps
Problem: The lamp shape is plain.
Approve: keep the round lamp
Send back: a later step changes it`,
  }, 'Worker 2')
  assert.equal((await g.item(chosen)).head.get('Route'), 'recap')
  assert.equal(refinedKey((await g.step(id)).refined), before)
  assert.deepEqual(await g.hour(), [])
  assert.equal((await g.tryRefined(id)).ok, true)
}))

// ---------------------------------------------------------------------------------------------------------------------
// A ready step: the hand-out.

test('ready, a blocking ask held, then each end of the hold: the hand-out and the blocking guard follow it; given once nothing holds', () => garden(async g => {
  const id = await g.make()
  const ask = await g.decide(id, { blocking: true })
  assert.deepEqual(await g.seen(id), { group: 'answers', ready: false, held: `waits for the answer to ${ask}`, blocking: true })
  g.pass(MIN)
  await g.words(id)
  assert.deepEqual(await g.seen(id), { group: 'ready', ready: true, held: null, blocking: false })
  assert.deepEqual(await g.hour(), [], 'a ready block with nothing to fold in gets no word')
  // The hold ends by itself after 60 minutes of the board's running time: it holds again.
  g.pass(MIN)
  assert.deepEqual((await g.do('server', { action: 'holds-ended', gaps: [] })).released, [ask])
  assert.deepEqual(await g.seen(id), { group: 'answers', ready: false, held: `waits for the answer to ${ask}`, blocking: true })
  assert.equal((await g.give(id)).ok, false)
  // Withdrawn and asked again: the new ask holds.
  await g.do('Worker 1', { action: 'withdraw', id: ask, why: 'asked again below' })
  g.pass(MIN)
  const again = await g.decide(id, { blocking: true, title: 'Thin or thick brass glass?' })
  assert.deepEqual((await g.seen(id)).held, `waits for the answer to ${again}`)
  // Held again by new words: given.
  g.pass(MIN)
  await g.words(id)
  assert.equal((await g.seen(id)).ready, true)
  const given = await g.give(id)
  assert.equal(given.ok, true, given.why)
  assert.equal((await g.item(id)).head.get('State'), 'queued')
}))

test('ready, an answer folded in by one word; then an ask filed and held: one more word', () => garden(async g => {
  const id = await g.make()
  const first = await g.decide(id)
  g.pass(MIN)
  await g.answer(first)
  assert.deepEqual(await g.hour(), [id], 'the answer gets its fold word')
  const ask = await g.decide(id, { title: 'Brass or iron hooks?' })
  assert.deepEqual(await g.hour(), [])
  g.pass(MIN)
  await g.words(id)
  assert.deepEqual(await g.hour(), [id], 'the hold is an event: one word')
  assert.equal((await g.item(ask)).head.get('Route'), 'asker')
}))

test('two asks held by the same words: one event, one word; a held ask beside an ordinary one: the ordinary one holds everything', () => garden(async g => {
  const id = await g.make({ open: true })
  assert.deepEqual(await g.hour(), [id])
  g.pass(MIN)
  const one = await g.decide(id)
  const two = await g.ask(id, { kind: 'provide', title: 'Which brass do you have?', text: 'The shade of the brass.' })
  g.pass(MIN)
  assert.deepEqual((await g.words(id)).held, [one, two])
  assert.deepEqual(await g.hour(), [id])
  // Filed after the words: an ordinary ask beside the held ones.
  const plain = await g.ask(id, { kind: 'do', title: 'Polish one lamp?', text: 'Polish one lamp so we see the shine.' }, 'Worker 2')
  const seen = await g.seen(id)
  assert.equal(seen.group, 'answers')
  const tried = await g.tryRefined(id)
  assert.equal(tried.ok, false)
  assert.match(tried.why, new RegExp(`^${id}: ${plain} `))
  assert.deepEqual(await g.hour(), [])
}))

test('the person\'s own Refine open when an ask stops holding: one more word goes (B1659\'s list, B1666)', () => garden(async g => {
  const id = await g.make({ open: true })
  assert.deepEqual(await g.hour(), [id])
  g.pass(MIN)
  await g.decide(id)
  g.pass(MIN)
  // The person clicks Refine: the word carries the block as it stands, its ask open.
  const key = refinedKey((await g.step(id)).refined)
  g.outbox.push({ id: 'person-1', at: g.now, to: 'Advisor', command: 'refine', about: id, round: 3, before: key, text: `refine step\nStep: ${id}\nRound: 3`, state: 'delivered', deliveredAt: g.now, ask: null, step: null, title: null, version: null, verdict: null })
  assert.deepEqual(await g.hour(), [])
  await g.words(id)
  assert.deepEqual(await g.hour(), [id], 'one more word, then none')
  assert.deepEqual(await g.hour(), [])
}))

// ---------------------------------------------------------------------------------------------------------------------
// A how's decision (Focus 2): never a refine question; marked blocking, it holds the hand-out only (chat 1's decision, 2026-12-01).

for (const blocking of [false, true]) {
  test(`a how's decision${blocking ? ' marked blocking' : ''}: \`refined\` goes, no Refine group of answers; the hand-out ${blocking ? 'waits for it' : 'goes'}`, () => garden(async g => {
    const { id } = await g.do('Advisor', { action: 'new', title: 'Hang the lanterns', activity: 'Lamps', goal: 'G29', text: 'Lanterns.', summary: 'Lanterns on hooks.', size: '1 h', what: ['a lantern on each hook'] })
    g.kept = { ...g.kept, since: Number(id.slice(1)) }
    const ask = (await g.do('Advisor', { action: 'ask', of: id, kind: 'decide', blocking, text: 'Iron or brass hooks?', options: ['A iron', 'B brass'], advice: 'A' })).id
    const seen = await g.seen(id)
    assert.notEqual(seen.group, 'answers')
    assert.deepEqual([seen.ready, seen.held], blocking ? [false, `waits for the answer to ${ask}`] : [true, null])
    assert.equal((await g.tryRefined(id)).ok, true)
    assert.deepEqual(await g.hour(), [])
  }, { autopilot: false }))
}

test('the board stopped on a step (its own words used up): an ask that stops holding counts as a new start, so one word goes', () => garden(async g => {
  const id = await g.make({ open: true })
  // Three of the board's own words arrived about the block as it stood, and the gate stopped on it.
  for (const n of [1, 2, 3]) g.outbox.push({ id: `old${n}`, at: g.now, to: 'Advisor', command: 'refine', about: id, round: 3, board: true, before: `old-key-${n}`, text: `refine step\nStep: ${id}\nRound: 3`, state: 'delivered', deliveredAt: g.now, ask: null, step: null, title: null, version: null, verdict: null })
  g.pass(MIN)
  assert.deepEqual(await g.hour(), [], 'stopped')
  await g.decide(id)
  g.pass(MIN)
  await g.words(id)
  assert.deepEqual(await g.hour(), [id], 'the hold starts the count again: one word')
}))

// ---------------------------------------------------------------------------------------------------------------------
// With B1691 (no board word for 5 minutes after a round is written): an ask that stops holding never ends that wait; a closed one does.

/** The looks of the next `minutes`, one a minute: the words that went, `{ about, after }`, `after` the minutes since `from`. */
async function minuteLooks(g, minutes, from) {
  const went = []
  for (let n = 0; n < minutes; n += 1) {
    const about = await g.look()
    if (about !== null) went.push({ about, after: Math.round((g.now - from) / MIN) })
    g.pass(MIN)
  }
  return went
}

test('B1691 and B1666: an ask held within the five minutes after a round is written: one word, after the wait', () => garden(async g => {
  const id = await g.make({ open: true })
  const written = g.now - MIN
  await g.decide(id)
  g.pass(MIN)
  await g.words(id)
  const went = await minuteLooks(g, 30, written)
  assert.equal(went.length, 1, JSON.stringify(went))
  assert.equal(went[0].about, id)
  assert.ok(went[0].after >= 5, `the word waits for B1691's five minutes (it went ${went[0].after} min after the round)`)
}))

test('B1691 and B1666: an ask kept for the recap within the five minutes: one word, after the wait', () => garden(async g => {
  const id = await g.make({ open: true })
  const written = g.now - MIN
  const ask = await g.ask(id, { kind: 'look', title: 'Warm or cold light?', text: 'Each looks different.' })
  await g.do('Advisor', { action: 'escalate', id: ask, why: 'a new look of the lamps is yours' })
  const went = await minuteLooks(g, 30, written)
  assert.deepEqual(went.map(one => one.about), [id])
  assert.ok(went[0].after >= 5, `it went ${went[0].after} min after the round`)
}))

test('B1691 and B1666: an ask held before the round is written: the round\'s one word, after the wait', () => garden(async g => {
  const id = await g.make()
  await g.decide(id)
  g.pass(MIN)
  await g.words(id)
  g.pass(MIN)
  await g.do('Advisor', { action: 'refine', id, summary: 'The gate too.', size: '1 h' })
  const written = g.now
  const went = await minuteLooks(g, 30, written)
  assert.deepEqual(went.map(one => one.about), [id])
  assert.ok(went[0].after >= 5, `it went ${went[0].after} min after the round`)
}))

test('B1691 and B1666: a freed and a closed ask in the same wait: the closed one ends it, one word', () => garden(async g => {
  const id = await g.make({ open: true })
  const written = g.now - MIN
  await g.decide(id)
  g.pass(MIN)
  await g.words(id)
  const other = await g.ask(id, { kind: 'decide', title: 'Brass or iron hooks?', text: 'The hooks hold the lamps.' }, 'Worker 2')
  g.pass(MIN)
  await g.answer(other, 'Brass.')
  const went = await minuteLooks(g, 30, written)
  assert.deepEqual(went.map(one => one.about), [id])
  assert.ok(went[0].after < 5, `the answer ends the wait: it went ${went[0].after} min after the round`)
}))

// ---------------------------------------------------------------------------------------------------------------------
// Chat 1's checks of 18326622: a writer's name with ": ", a later pass's keep, an ask put under the step as it is kept, the ready step.

/** A look of the lamps with its picture and Play link of the focus goal's step: the board keeps it for the recap where Autopilot rules it. */
const lampLook = (id, title = 'Brass or iron frame?') => ({
  kind: 'look', title, pictures: [`pictures/${id}/frame.png`], play: 'main',
  text: `Context: ${id} the garden lamps\nProblem: The frame looks plain.\nApprove: keep the brass frame\nSend back: a later step changes it`,
})
const pass = (g, more = {}) => g.do('server', { action: 'autopilot', on: true }, more)

test('words from a chat whose name holds ": " hold the ask, its hold ends by itself after 60 minutes, and the event has the minute of the hold', () => garden(async g => {
  const id = await g.make({ open: true })
  assert.deepEqual(await g.hour(), [id])
  const ask = await g.decide(id)
  g.pass(MIN)
  const heldAt = g.now
  const said = await g.call('Review: lamp colours', { action: 'words', id, text: ['The lamps are brass now.'], where: 'Review: lamp colours, 10:00' }, { as: 'side' })
  assert.equal(said.ok, true, said.why)
  assert.deepEqual(said.result.held, [ask])
  assert.match((await g.item(ask)).sections.get('History').at(-1), /Review: lamp colours: held: the person's words at/)
  const freed = (await g.step(id)).refined.freed
  assert.deepEqual(freed.map(one => one.id), [ask])
  assert.equal(Date.parse(freed[0].since.replace(' ', 'T')), heldAt - (heldAt % MIN))
  g.pass(61 * MIN)
  assert.deepEqual((await g.do('server', { action: 'holds-ended', gaps: [] })).released, [ask])
  assert.equal((await g.item(ask)).head.get('Route'), 'person')
}))

for (const [kind, setUp] of Object.entries({
  'an open round': async g => {
    const id = await g.make({ open: true })
    assert.deepEqual(await g.hour(), [id])
    return id
  },
  'an answer to fold in': async g => {
    const id = await g.make()
    await g.answer(await g.decide(id))
    assert.deepEqual(await g.hour(), [id])
    return id
  },
})) {
  test(`${kind}, its word gone; a look filed while Autopilot was off, kept by a later Autopilot pass: one word`, () => garden(async g => {
    const id = await setUp(g)
    const ask = (await g.do('Worker 1', { action: 'ask', of: id, blocking: false, ...lampLook(id) }, { autopilot: false })).id
    assert.notEqual((await g.item(ask)).head.get('Route'), 'recap')
    assert.deepEqual(await g.hour(), [])
    await pass(g)
    assert.equal((await g.item(ask)).head.get('Route'), 'recap')
    assert.deepEqual(await g.hour(), [id], 'the keep is an event: exactly one word')
    assert.deepEqual(await g.hour(), [])
  }))
}

test('an ask under no step, put under this step only as Autopilot keeps it: it never held the step, so its key stays and no word goes', () => garden(async g => {
  const id = await g.make({ open: true })
  assert.deepEqual(await g.hour(), [id])
  const key = refinedKey((await g.step(id)).refined)
  // Filed under no step while Autopilot was off; its picture names the step.
  const { of: _, ...look } = { ...lampLook(id), of: null }
  const ask = (await g.do('Worker 1', { action: 'ask', blocking: false, ...look }, { autopilot: false })).id
  assert.equal((await g.item(ask)).head.get('Of') ?? null, null)
  g.pass(MIN)
  await pass(g)
  assert.deepEqual([(await g.item(ask)).head.get('Of'), (await g.item(ask)).head.get('Route')], [id, 'recap'])
  assert.match((await g.item(ask)).sections.get('History').at(-1), new RegExp(`autopilot: put under ${id}, `))
  assert.equal(refinedKey((await g.step(id)).refined), key)
  assert.deepEqual(await g.hour(), [])
}))

for (const [how, keep] of Object.entries({
  'kept at its filing': async (g, id) => g.ask(id, lampLook(id)),
  'blocking, then kept by the partner\'s escalate': async (g, id) => {
    const ask = await g.ask(id, { kind: 'look', title: 'Warm or cold light?', text: 'Each looks different.', blocking: true })
    assert.deepEqual([(await g.seen(id)).ready, (await g.seen(id)).blocking], [false, true])
    await g.do('Advisor', { action: 'escalate', id: ask, why: 'a new look of the lamps is yours' })
    return ask
  },
  'blocking, then kept by the main chat\'s escalate': async (g, id) => {
    const ask = await g.ask(id, { kind: 'do', title: 'After the lamps are lit, reopen the lamp play link.', text: 'After the lamps are lit, reopen the lamp play link.', blocking: true })
    assert.deepEqual([(await g.seen(id)).ready, (await g.seen(id)).blocking], [false, true])
    await g.do('Lead', { action: 'escalate', id: ask, why: 'Opening a play link is the person\'s own action; no chat can do it.' })
    return ask
  },
})) {
  test(`a ready step and a look ${how}: on the ready list, no blocking guard, no word, given; another focus goal undoes the keep and it holds again`, () => garden(async g => {
    const id = await g.make()
    assert.equal((await g.seen(id)).ready, true, 'on the ready list before any hand-over')
    const ask = await keep(g, id)
    assert.equal((await g.item(ask)).head.get('Route'), 'recap')
    assert.deepEqual(await g.seen(id), { group: 'ready', ready: true, held: null, blocking: false })
    assert.deepEqual(await g.hour(), [])
    // The focus moves to another goal: the next Autopilot pass hands the look to the person, and it holds the step again.
    await pass(g, { focusGoal: 'G30' })
    assert.equal((await g.item(ask)).head.get('Route'), 'person')
    assert.equal((await g.seen(id)).ready, false)
    assert.equal((await g.give(id)).ok, false)
  }))

  test(`a ready step and a look ${how}: the real give reaches queued`, () => garden(async g => {
    const id = await g.make()
    await keep(g, id)
    const given = await g.give(id)
    assert.equal(given.ok, true, given.why)
    assert.equal((await g.item(id)).head.get('State'), 'queued')
  }))
}
