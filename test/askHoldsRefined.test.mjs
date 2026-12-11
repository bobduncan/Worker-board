// B1666: one rule says which open asks under a step hold back its refine and its hand-out (src/work/stepAsks.mjs `holdsRefined`).
// Found by the Advisor on 2026-11-30 while it worked on B1659 (no live case then): two kinds of open asks hold back nothing, an ask
// held for the person's words (rule 15, Route asker) and a look kept for the goal's recap (Autopilot), and `refined` already
// left them out (`openAsksOf`), but the refine gate, the ready list (`readyHold`) and the Advisor tab's Refine part counted them
// (`refineAsksOf`), so with one open the gate sent no refine word and a ready step was not handed out. A how's decision (Focus 2)
// already held back none of them; it stays so. Made-up samples only.

import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

import { answer, typed } from '../fixtures/lines.mjs'
import { refinedKey } from '../src/backlog.mjs'
import { parseConfig } from '../src/config.mjs'
import { isRefined, refineQueue } from '../src/refineGate.mjs'
import { buildState } from '../src/state.mjs'
import { HOLD_ROUTE, heldAtMs, holdLine, stillStandsLine } from '../src/work/askHold.mjs'
import { GIVE_GUARD, GUARDS, readyHold } from '../src/work/guards.mjs'
import { HANDED_KEPT_WORDS, KEPT_LOOK_WORDS, handedOnKeptWords } from '../src/work/keptLook.mjs'
import { parseItem } from '../src/work/item.mjs'
import { workApi } from '../src/work/api.mjs'
import { storeFromText } from '../src/work/read.mjs'
// The module as a whole, so on the code before B1666 (no holdsBack, no holdsRefined) each test fails for its own reason, not at the import.
import * as stepAsks from '../src/work/stepAsks.mjs'
import { share } from '../src/work/store.mjs'

share.ms = 0

const MIN = 60_000
const HOUR = 60 * MIN
const NOW = new Date(2026, 9, 17, 10, 30).getTime()
const PROJECT = 'C:\\game'
const config = { ...parseConfig('{}', {}), project: PROJECT }
const LIST = '{"prefix":"Studio · ","main":"Lead"}'
const CHATS = ['Lead', 'Worker 1', 'Advisor']

// B20 its round open, B21 ready; B22 and B23 the same, made from an agreed how (Focus 2).
const BACKLOG = [
  '## Work',
  '- [ ] B20 Build the tower',
  '  Refined (round 1, by Advisor, 2026-10-17 09:00):',
  '  Summary: A tower to watch the herd from.',
  '  Size: about 2 hours',
  '- [ ] B21 Paint the bridge',
  '  Refined (round 2, by Advisor, 2026-10-17 09:00; ready):',
  '  Summary: The bridge in the herd\'s colours.',
  '  What we build:',
  '  - One coat of paint.',
  '- [ ] B22 Fence the field',
  '  Refined (round 1, by Advisor, 2026-10-17 09:00; from the how of G5 by Advisor):',
  '  Summary: A fence around the field.',
  '- [ ] B23 Dig the well',
  '  Refined (2026-10-17 09:00; ready; from the how of G5 by Advisor):',
  '  Summary: A well by the barn.',
  '  What we build:',
  '  - One well.',
  '',
].join('\n')
const ROUND = { B20: ['- 2026-10-17 09:00 Advisor: refined, round 1'], B21: ['- 2026-10-17 09:00 Advisor: refined is ready'], B22: ['- 2026-10-17 09:00 Advisor: refined, round 1'], B23: ['- 2026-10-17 09:00 Advisor: refined is ready'] }

/** An ask item under a step, as the work API writes one. */
const ask = (id, of, { state = 'open', asks = 'decide', blocking = 'no', route = null, routeLines = [], owner = 'Worker 1', via = 'chat', since = '2026-10-17 09:30', words = null } = {}) => parseItem([
  `Id: ${id}`, 'Kind: ask', `Title: Question ${id}?`, `State: ${state}`, `Owner: ${owner}`, 'Activity: Work', `Since: ${since}`,
  `Asks: ${asks}`, `Blocking: ${blocking}`, `Of: ${of}`, `Via: ${via}`, ...(route === null ? [] : [`Route: ${route}`]),
  '', '## Text', `Question ${id}?`,
  ...(routeLines.length === 0 ? [] : ['', '## Route', ...routeLines]),
  ...(words === null ? [] : ['', '## Answer', words]),
  '', '## History', `- ${since} ${owner}: asked (${asks})`, '',
].join('\n'))

// The kinds that hold back nothing (open), and those that still hold.
const HELD = { route: HOLD_ROUTE, routeLines: [holdLine('person', '09:40', 'Lead')] }
const FREE = {
  'an ask held for the person\'s words': HELD,
  'a blocking ask held for the person\'s words': { ...HELD, blocking: 'yes' },
  'a look the partner handed over, kept for the recap': { asks: 'look', route: 'recap', routeLines: [HANDED_KEPT_WORDS] },
  'a look kept for the recap at filing': { asks: 'look', route: 'recap', routeLines: [KEPT_LOOK_WORDS] },
  'a do the main chat handed on, kept for the recap': { asks: 'do', route: 'recap', routeLines: [handedOnKeptWords('main')] },
}
const HOLDING = {
  'an open decide': { asks: 'decide' },
  'an open blocking decide': { asks: 'decide', blocking: 'yes' },
  'an open look': { asks: 'look' },
  'an open blocking look': { asks: 'look', blocking: 'yes' },
  'an open provide': { asks: 'provide' },
  'an open blocking provide': { asks: 'provide', blocking: 'yes' },
  'an open do': { asks: 'do' },
  'an open blocking do': { asks: 'do', blocking: 'yes' },
  'an ask routed to the partner': { route: 'partner' },
  'an ask routed to the main chat': { asks: 'do', route: 'main' },
  'a blocking look with the recap route': { asks: 'look', route: 'recap', blocking: 'yes', routeLines: [HANDED_KEPT_WORDS] },
  // As releaseHold leaves it: the hold line stays, the release line follows it.
  'a held ask released by its chat': { route: 'person', routeLines: [holdLine('person', '09:40', 'Lead'), stillStandsLine('09:50', 'nothing changed')] },
}

/** The store of this backlog, with these asks and History lines added to the steps (`history[id]`). */
function storeWith(asks = [], history = ROUND) {
  const work = storeFromText(BACKLOG, { now: NOW - 2 * HOUR })
  for (const one of asks) work.items.set(one.head.get('Id'), one)
  for (const [id, lines] of Object.entries(history)) {
    const step = work.items.get(id)
    step.sections.set('History', [...(step.sections.get('History') ?? []), ...lines])
  }
  return work
}

const app = name => JSON.stringify({
  title: `Studio · ${name}`, sessionId: `local_${name}`, cliSessionId: `cli-${name}`, cwd: PROJECT, isArchived: false,
  createdAt: NOW - 2 * HOUR, lastActivityAt: NOW - 5 * MIN, lastAssistantUuid: 'u-1',
})
const rested = { text: [typed(NOW - 30 * MIN, 'Tower'), answer(NOW - 29 * MIN, 'Done.')].join('\n'), isCut: false, modifiedAt: NOW }
function build(work, outbox = []) {
  const raw = {
    listText: LIST, appChatTexts: CHATS.map(app), tails: Object.fromEntries(CHATS.map(name => [`cli-${name}`, rested])),
    planLineTexts: {}, work, adviceText: null, folders: null, askTexts: [], pictureLists: {},
  }
  const seen = { shown: Object.fromEntries(CHATS.map(name => [name, NOW - 5000])), other: {} }
  return buildState(raw, { lines: [], outbox, runs: [], board: { startedAt: NOW - 10 * MIN, offSince: null }, seen, now: NOW, config })
}
const stepOf = (state, id) => state.backlog.flatMap(activity => activity.steps).find(step => step.id === id)
/** Every step here is new to the board (above `since`). */
const KEPT = { since: 19, queuedBefore: [], waiting: [] }
const refineSent = (at, about, before) => ({ id: `r${at}${about}`, at, ask: null, step: null, title: null, version: null, verdict: null, to: 'Advisor', command: 'refine', about, round: 2, board: true, before, text: `refine step\nStep: ${about}\nRound: 2`, state: 'delivered', deliveredAt: at + 5000 })

// The Advisor tab's Refine part, out of the page's script (as refineList.test.mjs reads it).
const here = dirname(fileURLToPath(import.meta.url))
const script = await readFile(join(here, '..', 'public', 'board.js'), 'utf8')
const page = {}
vm.runInNewContext(`${script.slice(script.indexOf('// refinelist:start'), script.indexOf('// refinelist:end'))}\nObject.assign(this, { refineGroups })`, page)
const groupOf = (state, id) => JSON.parse(JSON.stringify(page.refineGroups(state.backlog))).find(group => group.steps.some(one => one.id === id))?.state ?? null

/** The refine gate's word for this step: whether it stands in the gate's queue (`refineQueue`, which `refineWhenDue` asks the first of). */
const wordFor = (state, outbox, id) => (refineQueue(state, outbox, KEPT, NOW).some(one => one.step.id === id) ? id : null)

/** The gate (its word, for a step whose round is open), the ready list and the hand-out (for a ready one), and the page. */
function seen(work, id, outbox = []) {
  const state = build(work, outbox)
  const ctx = { store: { items: work.items } }
  return {
    refineState: stepOf(state, id).refineState,
    group: groupOf(state, id),
    word: wordFor(state, outbox, id),
    hold: readyHold(work.items.get(id), ctx),
    given: GUARDS[GIVE_GUARD](work.items.get(id), ctx),
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The work API's `refined`, in a temporary store.

const ROLES = { Lead: 'main', Advisor: 'advisor', 'Worker 1': 'worker' }
const fileText = (head, sections = {}) => {
  const lines = Object.entries(head).filter(([, value]) => value !== null && value !== undefined).map(([key, value]) => `${key}: ${value}`)
  for (const [name, body] of Object.entries(sections)) lines.push('', `## ${name}`, ...body)
  return `${lines.join('\n')}\n`
}
async function apiStore(askItem) {
  const dir = await mkdtemp(join(tmpdir(), 'ask-holds-refined-'))
  await writeFile(join(dir, 'B80.md'), fileText({ Id: 'B80', Kind: 'step', Title: 'Plant the hedge', State: 'new', Activity: 'Garden', Since: '2026-10-17 08:00' }, { Summary: ['Plant the hedge.'], History: ['- 2026-10-17 08:00 Lead: made'] }))
  if (askItem !== null) await writeFile(join(dir, `${askItem.head.get('Id')}.md`), `${[...askItem.head].map(([key, value]) => `${key}: ${value}`).join('\n')}\n${[...askItem.sections].map(([name, body]) => `\n## ${name}\n${body.join('\n')}`).join('\n')}\n`)
  await writeFile(join(dir, 'activities.json'), `${JSON.stringify({ preamble: [], activities: [{ name: 'Garden', steps: ['B80'] }] }, null, 1)}\n`)
  return dir
}
const chat = (dir, who, body) => workApi({ ...body, chat: who }, { dir, now: NOW, prefix: '', roleOf: name => ROLES[name] ?? null, chats: Object.keys(ROLES), pictureProblem: async () => null })
async function refinedWith(t, kind) {
  const dir = await apiStore(kind === null ? null : ask('Q9', 'B80', kind))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const round = await chat(dir, 'Advisor', { action: 'refine', id: 'B80', summary: 'Plant the hedge.' })
  assert.equal(round.ok, true, round.why)
  return chat(dir, 'Advisor', { action: 'refined', id: 'B80', size: '30 min', what: ['a hedge along the wall'] })
}

// ---------------------------------------------------------------------------------------------------------------------

test('nothing under the steps: the round-open step gets its word, the ready step is handed out (the baseline)', () => {
  assert.deepEqual(seen(storeWith(), 'B20'), { refineState: 'answered', group: 'answered', word: 'B20', hold: 'its refine is not ready', given: false })
  const ready = seen(storeWith(), 'B21')
  assert.deepEqual([ready.refineState, ready.hold, ready.given], ['ready', null, true])
})

for (const [name, kind] of Object.entries(FREE)) {
  test(`${name} holds back nothing: the gate's word goes, the ready step is handed out, the page lists no answers waiting`, () => {
    const open = seen(storeWith([ask('Q1', 'B20', kind)]), 'B20')
    assert.equal(open.refineState, 'answered')
    assert.notEqual(open.group, 'answers')
    assert.equal(open.word, 'B20', 'the Advisor gets its refine word')
    const ready = seen(storeWith([ask('Q1', 'B21', kind)]), 'B21')
    assert.equal(ready.refineState, 'ready')
    assert.notEqual(ready.group, 'answers')
    assert.equal(ready.hold, null)
    assert.equal(ready.given, true, 'a free worker gets it')
  })

  test(`${name}: \`refined\` goes through`, async t => {
    const done = await refinedWith(t, kind)
    assert.equal(done.ok, true, done.why)
  })
}

test('a how\'s decision holds back nothing, with the round open and ready; marked blocking, it still holds the hand-out but not `refined` (as before)', async t => {
  const decision = { asks: 'decide', owner: 'Advisor' }
  assert.equal(seen(storeWith([ask('Q1', 'B22', decision)]), 'B22').word, 'B22')
  const ready = seen(storeWith([ask('Q1', 'B23', decision)]), 'B23')
  assert.deepEqual([ready.refineState, ready.hold, ready.given], ['ready', null, true])
  const blocking = seen(storeWith([ask('Q1', 'B23', { ...decision, blocking: 'yes' })]), 'B23')
  assert.deepEqual([blocking.hold, blocking.given], ['waits for the answer to Q1', false])
  // Pure, the one rule: not a refine question of its step, but an open ask that holds back its step otherwise.
  const work = storeWith([ask('Q1', 'B23', decision)])
  const q1 = work.items.get('Q1')
  assert.deepEqual([stepAsks.holdsBack?.(q1), stepAsks.holdsRefined?.(q1, work.items.get('B23'))], [true, false])
  assert.deepEqual(stepAsks.openAsksOf(work.items, 'B23', work.items.get('B23')), [])
  // The same decide on a step not made from a how is an ordinary question.
  assert.equal(stepAsks.holdsRefined?.(q1, work.items.get('B21')), true)
})

for (const [name, kind] of Object.entries(HOLDING)) {
  test(`${name} still holds: no gate word, the ready step is not handed out, the page lists its answers waiting, \`refined\` refuses`, async t => {
    const open = seen(storeWith([ask('Q1', 'B20', kind)]), 'B20')
    assert.deepEqual([open.refineState, open.group, open.word], ['answers', 'answers', null])
    const ready = seen(storeWith([ask('Q1', 'B21', kind)]), 'B21')
    assert.equal(ready.refineState, 'answers')
    assert.equal(ready.hold, 'waits for the answer to Q1')
    assert.equal(ready.given, false)
    const refused = await refinedWith(t, kind)
    assert.equal(refused.ok, false)
    assert.match(refused.why, /Q9 .* still open/)
  })
}

test('a held ask beside an ordinary one: the ordinary one holds, and only it is named', () => {
  const both = [ask('Q1', 'B21', HELD), ask('Q2', 'B21')]
  const ready = seen(storeWith(both), 'B21')
  assert.deepEqual([ready.hold, ready.given], ['waits for the answer to Q2', false])
  const blocking = seen(storeWith([ask('Q1', 'B21', { ...HELD, blocking: 'yes' }), ask('Q2', 'B21', { blocking: 'yes' })]), 'B21')
  assert.equal(blocking.hold, 'waits for the answer to Q2')
  assert.equal(seen(storeWith([ask('Q1', 'B20', HELD), ask('Q2', 'B20')]), 'B20').word, null)
})

test('over time: a held ask released holds again; one withdrawn and asked again, the new ask holds', () => {
  const held = storeWith([ask('Q1', 'B21', { ...HELD, blocking: 'yes' })])
  assert.equal(seen(held, 'B21').given, true)
  // Its chat says it still stands (or the hour runs out): the ask is the person's again, at the next refresh.
  const released = storeWith([ask('Q1', 'B21', { route: 'person', blocking: 'yes', routeLines: [holdLine('person', '09:40', 'Lead'), stillStandsLine('09:50', 'nothing changed')] })])
  assert.deepEqual([seen(released, 'B21').hold, seen(released, 'B21').given], ['waits for the answer to Q1', false])
  // Re-asked: the held one withdrawn, a new one open.
  const reasked = storeWith([ask('Q1', 'B21', { ...HELD, state: 'withdrawn' }), ask('Q2', 'B21', { since: '2026-10-17 09:50' })])
  assert.deepEqual([seen(reasked, 'B21').hold, seen(reasked, 'B21').given], ['waits for the answer to Q2', false])
})

test('answers stay as before: a kept look and a held ask answered after the block must be folded in, and one word goes', () => {
  for (const kind of [FREE['a look the partner handed over, kept for the recap'], HELD]) {
    const work = storeWith([ask('Q1', 'B21', { ...kind, state: 'answered', since: '2026-10-17 10:00', words: 'Yes.' })], {
      B21: ['- 2026-10-17 09:00 Advisor: refined is ready', '- 2026-10-17 10:00 person: Q1 answered'],
    })
    const ready = seen(work, 'B21')
    assert.deepEqual([ready.refineState, ready.hold, ready.given], ['answered', 'waits for the partner to fold in the answer to Q1', false])
    assert.equal(ready.word, 'B21')
    const state = build(work)
    const sent = [refineSent(NOW - MIN, 'B21', refinedKey(stepOf(state, 'B21').refined))]
    assert.equal(wordFor(build(work, sent), sent, 'B21'), null, 'one word, no second')
  }
  // A do answered with a no holds too, held before or not.
  const no = storeWith([ask('Q1', 'B21', { ...FREE['a do the main chat handed on, kept for the recap'], state: 'answered', since: '2026-10-17 10:00', words: 'No, not now.' })], {
    B21: ['- 2026-10-17 09:00 Advisor: refined is ready', '- 2026-10-17 10:00 person: Q1 answered'],
  })
  assert.equal(seen(no, 'B21').given, false)
})

test('a free ask changes no block\'s key: the gate asks about the block as it stands once, not again', () => {
  const plain = build(storeWith())
  const kept = build(storeWith([ask('Q1', 'B20', FREE['a look kept for the recap at filing']), ask('Q2', 'B20', HELD)]))
  assert.equal(refinedKey(stepOf(kept, 'B20').refined), refinedKey(stepOf(plain, 'B20').refined))
  const sent = [refineSent(NOW - MIN, 'B20', refinedKey(stepOf(kept, 'B20').refined))]
  assert.equal(wordFor(kept, sent, 'B20'), null)
  assert.equal(isRefined(stepOf(kept, 'B20').refined), false)
})

test('one rule: openAsksOf and refineAsksOf name the same open asks', () => {
  const work = storeWith([ask('Q1', 'B21', HELD), ask('Q2', 'B21', FREE['a look kept for the recap at filing']), ask('Q3', 'B21'), ask('Q4', 'B21', { asks: 'look', route: 'recap', blocking: 'yes' })])
  const step = work.items.get('B21')
  const open = stepAsks.openAsksOf(work.items, 'B21', step).map(one => one.head.get('Id'))
  assert.deepEqual(open, ['Q3', 'Q4'])
  assert.deepEqual(stepAsks.refineAsksOf(work.items, step).filter(one => one.answer === null).map(one => one.id), open)
})

test('the guard "an ask with Blocking yes is open": false for a blocking ask held for the person\'s words, true again once it is released', () => {
  const guard = GUARDS['an ask with Blocking yes is open']
  const of = work => guard(work.items.get('B21'), { store: { items: work.items } })
  assert.equal(of(storeWith([ask('Q1', 'B21', { ...HELD, blocking: 'yes' })])), false)
  assert.equal(of(storeWith([ask('Q1', 'B21', HOLDING['a held ask released by its chat'])])), false, 'released but not blocking')
  assert.equal(of(storeWith([ask('Q1', 'B21', { ...HOLDING['a held ask released by its chat'], blocking: 'yes' })])), true)
  assert.equal(of(storeWith([ask('Q1', 'B21', { asks: 'look', route: 'recap', blocking: 'yes', routeLines: [HANDED_KEPT_WORDS] })])), true, 'a blocking look with the recap route')
})

test('a hold counts only by its own whole History line, whatever its writer\'s name: free words that quote it never do', () => {
  const quoted = ask('Q1', 'B20', { route: 'person' })
  quoted.sections.set('History', [...quoted.sections.get('History'), '- 2026-10-17 09:41 Worker 1: noted: held: the person\'s words at 09:40 may change this', '- 2026-10-17 09:42 Lead: said "held: the person\'s words at 09:40" in a note', '- 2026-10-17 09:43 Lead: held: the person\'s words at 09:40 on B20 may change this, I wrote in my note'])
  const real = ask('Q2', 'B20', HELD)
  real.sections.set('History', [...real.sections.get('History'), '- 2026-10-17 09:40 laptop Main: held: the person\'s words at 09:40 on B20 may change this'])
  const work = storeWith([quoted, real])
  assert.deepEqual(stepAsks.freedAsksOf?.(work.items, work.items.get('B20')), [{ id: 'Q2', since: '2026-10-17 09:40' }])
  assert.equal(Number.isNaN(heldAtMs(quoted)), true)
  assert.equal(heldAtMs(real), new Date(2026, 9, 17, 9, 40).getTime())
})

test('B1720: a look put under ANOTHER step as it was kept counts as freed, with the minute of its routed line; one put under this step never held it', () => {
  // The routed line (api.mjs `routeAsk`) is followed by "put under <step>" only for an ask that was under no step, and the ask's `Of` becomes
  // that very step: so no real call leaves an open ask under this step whose "put under" line names another one. The case is made
  // up, as the mutant of `isPutUnder` without the step's id needs it (the real "put under this step" case is askHoldsRefinedReal's).
  const kept = (under, id = 'Q1') => {
    const look = ask(id, 'B20', { asks: 'look', route: 'recap', routeLines: [KEPT_LOOK_WORDS] })
    look.sections.set('History', [...look.sections.get('History'), '- 2026-10-17 09:50 server: autopilot: routed to recap', `- 2026-10-17 09:50 server: autopilot: put under ${under}, the step its picture names`])
    return storeWith([look])
  }
  const freed = work => stepAsks.freedAsksOf(work.items, work.items.get('B20'))
  // Ids that begin alike: the line's comma ends the id, so "B2" and "B200" are other steps than B20, and B21 is one.
  for (const other of ['B2', 'B200', 'B21']) assert.deepEqual(freed(kept(other)), [{ id: 'Q1', since: '2026-10-17 09:50' }], `put under ${other}`)
  assert.deepEqual(freed(kept('B20')), [], 'put under this step')
  // The same line after a routed line of a look kept at its filing (same minute as its "asked" line) changes nothing: it held nothing either way.
  const atFiling = ask('Q2', 'B20', { asks: 'look', route: 'recap', routeLines: [KEPT_LOOK_WORDS] })
  atFiling.sections.set('History', [atFiling.sections.get('History')[0], '- 2026-10-17 09:30 server: autopilot: routed to recap', '- 2026-10-17 09:30 server: autopilot: put under B2, the step its picture names'])
  assert.deepEqual(freed(storeWith([atFiling])), [])
})
