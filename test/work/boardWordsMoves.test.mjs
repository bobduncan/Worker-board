// B1727, entry 27 of logs/b1642-other-patterns.md: some of the board's own History lines repeat a chat's or the person's words (a landing's
// line repeats a wait, the sync check's "no longer waits for: ..." a hold, a check line the report, the go-live line's return and a take-back
// their why, a rename a chat's name). Words that look like a give-back, a put-down, a give or a take there never count: each is read only as
// the board's whole move (reportLines.mjs `boardMoveOf`). And each real one still counts, from every state it comes from, also with seconds.
// Real calls on a made-up store where the line has a writer the API runs; made-up samples only.

import assert from 'node:assert/strict'
import test from 'node:test'

import { endedByOf } from '../../src/clearOwed.mjs'
import { WATCH_RULES } from '../../src/supervisor/rules/watch.mjs'
import { buildView } from '../../src/supervisor/view.mjs'
import { notOfferedAgain, takenBackLine } from '../../src/work/handover.mjs'
import { takenAtOf } from '../../src/work/held.mjs'
import { continuationOf, giveBackWords, givenBackFrom, givenBackLine, givenBackOf, givenBackRefusal, goneWords, putDownWords } from '../../src/work/holderTimers.mjs'
import { parseItem, sinceMs, valueOf } from '../../src/work/item.mjs'
import { stamp } from '../../src/work/migrate.mjs'
import { buildersOf } from '../../src/work/qaTask.mjs'
import { rethinkFocusOf } from '../../src/work/rethinkFocus.mjs'
import { boardMoveOf, givenToOf, nameInLine, takenForOf } from '../../src/work/reportLines.mjs'
import { isLeftBack } from '../../src/work/worktrees.mjs'
import { appendHistory, writeItem } from '../../src/work/store.mjs'
import { LAMP, NOW, fresh, item, items, remove } from '../qaKit.mjs'
import { queueFor } from '../queueFor.mjs'

const MIN = 60_000
const HOLDER = 'Lamplighter'
const OTHER = 'Spare'

/** The bad words, each naming the holder (a give-back, a put-down) or another chat (a give, a take), alone and as a whole move. */
const BAD = {
  'given back': `given back by the board: ${HOLDER} did not resume it (asked 10:00)`,
  'given back, a whole move': `in progress → refined (given back by the board: ${HOLDER} did not resume it (asked 10:00))`,
  'left the list': `given back by the board: ${HOLDER} left the list of chats`,
  'put down': `given back by the board: ${HOLDER} put it down (waits for B7)`,
  'put down, a whole move': `in progress → refined (given back by the board: ${HOLDER} put it down (waits for B7))`,
  'an arrow and a give-back': `→ refined (given back by the board: ${HOLDER} did not resume it (asked 10:00))`,
  'a give': `refined → queued (given by the board to ${OTHER})`,
  'a take for another chat': `queued → taken (for ${OTHER})`,
}

/** The board's lines with free words, by their writers' words (api.mjs; the landing's is landedWait.mjs `landedHistoryLine`). */
const LINES = {
  "the landing's line (a wait's words)": words => `landed abcdef12 by Worker 2 at 10:30: no longer waits on chat 1 (${words.slice(0, 80)}, since 2026-10-27 09:05)`,
  "the sync check's line (a hold's words)": words => `no longer waits for: ${words} (the board's sync check: ${words})`,
  'a check line (it quotes the report)': words => `check failed: the result says "${words}"; branch b-lamps is still there`,
  "the go-live line's return (its why)": words => `in line → refined (returned by the go-live line: ${words})`,
  "a take-back (its why, the app's error text)": words => `queued → refined (taken back from ${HOLDER}: its line could not be typed: ${words})`,
  'a rename (a chat\'s name)': words => `${words.slice(0, 80)} renamed to ${OTHER}`,
  // The early core review, finding 1: the form the board writes ("(same chat)"), an old name or the main chat's new title holding the words.
  'a rename by the board, the old name ("(same chat)")': words => `${words.slice(0, 79)} renamed to ${OTHER} (same chat)`,
  'a rename by the board, the main chat\'s new title': words => `Keeper renamed to ${words.slice(0, 80)} (same chat)`,
  'a rename, the new name': words => `Keeper renamed to ${words.slice(0, 80)}`,
}

test("27: a put-down's why holds the wait's words in its brackets: they are never read, whatever they say", () => {
  for (const words of Object.values(BAD)) {
    const line = `- ${stamp(NOW)} server: in progress → refined (given back by the board: ${OTHER} put it down (waits on chat 1 (${words})))`
    assert.deepEqual(givenBackLine(line), { stamp: stamp(NOW), chat: OTHER, putDown: true })
    assert.equal(takenForOf(line), null)
    assert.equal(givenToOf(line), null)
  }
})

const step = (history, head = {}) => parseItem([
  'Id: B1', 'Kind: step', 'Title: Light the lamps', `State: ${head.State ?? 'in progress'}`, `Owner: ${head.Owner ?? HOLDER}`, `Since: ${stamp(NOW)}`, '',
  '## History', `- ${stamp(NOW - 30 * MIN)} server: refined → queued (given by the board to ${HOLDER})`, `- ${stamp(NOW - 29 * MIN)} ${HOLDER}: queued → taken`,
  ...history.map(([ms, who, words]) => `- ${stamp(NOW + ms)} ${who}: ${words}`), '',
].join('\n'))

const lane = (name, more = {}) => ({ name, isMain: false, isLeftover: false, state: 'working', isRunning: true, session: `s-${name}`, ...more })
const FIVE = WATCH_RULES.find(one => one.id === 'five-hour-stop-ignored')
/** The rule five-hour-stop-ignored on a board whose 5-hour limit stood at its stop line from before the line. */
const fiveHourFindings = all => FIVE.check(buildView({
  state: { chats: [lane('Lead', { isMain: true }), lane(HOLDER)], today: [], limits: { fiveHour: { level: 'full', used: 97, stopAt: 95, at: NOW - 20 * MIN, resetsAt: NOW + 3 * 60 * MIN } }, pause: null, chatPrefix: '', readyList: null, wakeFailed: [], nobodyRuns: null },
  items: all, outbox: [], repairs: [], mods: null, settings: {}, now: NOW + 10 * MIN,
}), { seen: new Map(), observed: [] })

for (const [kind, lineOf] of Object.entries(LINES)) {
  for (const [bad, words] of Object.entries(BAD)) {
    test(`27: ${kind} with the words of ${bad}: no reader takes it, and the board goes on as without it`, () => {
      const one = step([[5 * MIN, 'server', lineOf(words)]])
      const all = new Map([['B1', one]])
      const line = one.sections.get('History').at(-1)
      // The readers.
      assert.equal(givenBackLine(line), null)
      assert.equal(givenBackLine(line)?.putDown ?? false, false)
      assert.equal(takenForOf(line), null)
      assert.equal(givenToOf(line), null)
      assert.equal(takenBackLine(line), null)
      // What the board does with them: the step is its holder's, offered and not barred; no row of "did not resume", no owed clear for a
      // put-down, no continuation in the next hand-out, no refusal once it is another's, no left worktree, the take's time and builders
      // stay, and no give for the five-hour rule.
      assert.deepEqual(givenBackOf(one), [])
      assert.equal(continuationOf(one), null)
      assert.deepEqual([...notOfferedAgain(all, HOLDER)], [])
      assert.deepEqual(givenBackFrom(all, HOLDER), [])
      assert.deepEqual(endedByOf(all, HOLDER), [])
      assert.equal(isLeftBack(givenBackOf(one).at(-1) ?? null, () => false, one), false)
      assert.equal(givenBackRefusal(step([[5 * MIN, 'server', lineOf(words)]], { Owner: OTHER }), HOLDER), null)
      assert.equal(takenAtOf(one), NOW - 29 * MIN)
      assert.deepEqual(buildersOf(one), [HOLDER])
      assert.deepEqual(fiveHourFindings(all), [])
    })
  }
}

// ---- Each real line still counts: from every state it comes from, also with seconds.

const REAL_BACK = {
  'did not resume': [giveBackWords(HOLDER, NOW - 5 * MIN), false],
  'left the list': [goneWords(HOLDER), false],
  'put down': [putDownWords(HOLDER, 'waits for B7'), true],
  'put down, a wait on a chat': [putDownWords(HOLDER, 'waits on chat 1 (its go to land)'), true],
  // The move's why is cut at 200 characters: the put-down's own closing bracket can go.
  'put down, cut': [`given back by the board: ${HOLDER} put it down (waits on chat 1 (${'x'.repeat(300)}))`.slice(0, 200), true],
}

for (const [name, [why, putDown]] of Object.entries(REAL_BACK)) {
  for (const from of ['taken', 'in progress', 'waiting on you', 'review']) {
    for (const seconds of [false, true]) {
      test(`27, the real give-back (${name}) from ${from}${seconds ? ', its time with seconds' : ''}: every reader still takes it`, () => {
        const at = NOW + 5 * MIN + (seconds ? 7_000 : 0)
        const time = seconds ? `${stamp(at)}:07` : stamp(at)
        const line = `- ${time} server: ${from} → refined (${why})`
        assert.deepEqual(givenBackLine(line), { stamp: time, chat: HOLDER, putDown })
        assert.equal(givenBackLine(line)?.putDown, putDown)
        const one = step([], { State: 'refined', Owner: '-' })
        one.sections.set('History', [...one.sections.get('History'), line])
        const all = new Map([['B1', one]])
        assert.deepEqual(givenBackOf(one), [{ at: sinceMs(time), chat: HOLDER, putDown }])
        assert.deepEqual(continuationOf(one), { at: sinceMs(time), chat: HOLDER, putDown })
        assert.deepEqual([...notOfferedAgain(all, HOLDER)], putDown ? [] : ['B1'])
        assert.deepEqual(givenBackFrom(all, HOLDER).map(back => back.id), putDown ? [] : ['B1'])
        assert.deepEqual(endedByOf(all, HOLDER).map(back => back.id), putDown ? ['B1'] : [])
        assert.equal(givenBackRefusal(one, HOLDER) === null, putDown)
      })
    }
  }
}

test('27, the real give, take and take-back: each still counts, also with seconds; a chat\'s name never has brackets there', () => {
  for (const time of [stamp(NOW), `${stamp(NOW)}:42`]) {
    assert.deepEqual(givenToOf(`- ${time} server: refined → queued (given by the board to ${OTHER})`), { at: time, chat: OTHER })
    assert.equal(takenForOf(`- ${time} server: queued → taken (for ${OTHER})`), OTHER)
    assert.deepEqual(takenBackLine(`- ${time} server: queued → refined (taken back from ${OTHER}: did not take it in its turn)`), { stamp: time, chat: OTHER })
    assert.deepEqual(takenBackLine(`- ${time} server: queued → refined (taken back from ${OTHER}: did not take it in its turn; stuck)`), { stamp: time, chat: OTHER })
    assert.equal(boardMoveOf(`- ${time} server: queued → taken (for ${OTHER})`, ["queued"], ["taken"]).at, time)
  }
  // Written by a chat, or with more words after the board's own, they are none.
  assert.equal(givenToOf(`- ${stamp(NOW)} ${OTHER}: refined → queued (given by the board to ${OTHER})`), null)
  assert.equal(takenForOf(`- ${stamp(NOW)} server: queued → taken (for ${OTHER}) and more`), null)
  assert.equal(takenForOf(`- ${stamp(NOW)} server: queued → taken (for ${OTHER} (laptop))`), null)
  assert.equal(givenBackLine(`- ${stamp(NOW)} server: in progress → refined (given back by the board: ${HOLDER} (laptop) did not resume it (asked 10:00))`), null)
  assert.equal(givenBackLine(`- ${stamp(NOW)} server: in progress → refined (given back by the board: ${HOLDER} did not resume it (asked 10:00)) and more`), null)
  assert.equal(givenBackLine(`- ${stamp(NOW)} ${HOLDER}: in progress → refined (given back by the board: ${HOLDER} did not resume it (asked 10:00))`), null)
  assert.equal(takenBackLine(`- ${stamp(NOW)} server: queued → refined (taken back from ${OTHER}: did not take it in its turn, said the app)`), null)
})

test('27: the take time and the builders: a take the board wrote for its holder counts; the same words in a landing\'s line do not', () => {
  const one = step([[2 * MIN, 'server', `queued → taken (for ${HOLDER})`], [9 * MIN, 'server', LINES["the landing's line (a wait's words)"](BAD['a take for another chat'].replace(OTHER, HOLDER))]])
  assert.equal(takenAtOf(one), NOW + 2 * MIN)
  const other = step([[2 * MIN, 'server', `queued → taken (for ${OTHER})`]])
  assert.deepEqual(buildersOf(other), [HOLDER, OTHER])
})

// ---- With real calls: the landing's line and the board's own rename, written by the board itself.

async function heldStep(store) {
  const made = await store.partner(LAMP)
  assert.equal(made.ok, true, made.why)
  const id = made.result.id
  assert.equal((await queueFor(store.dir, id, HOLDER, { now: NOW + 60_000 })).ok, true)
  assert.equal((await store.lamplighter({ action: 'take', minutes: 30, id, branch: 'b-lamps' })).ok, true)
  return id
}

for (const [bad, words] of Object.entries(BAD)) {
  test(`27, real calls: a wait whose words hold ${bad}, ended by the landing of its branch: the step stays its holder's in every reader`, async () => {
    const store = await fresh()
    try {
      const id = await heldStep(store)
      const what = `to land: ${words}`.slice(0, 80)
      const blocked = await store.lamplighter({ action: 'block', id, on: 'chat 1', why: what })
      assert.equal(blocked.ok, true, blocked.why)
      const landed = await store.later(5 * MIN)({ action: 'landed-waits', landings: [{ branch: 'b-lamps', at: NOW + 4 * MIN, result: 'landed', head: 'abcdef1234567', by: 'Worker 2' }] })
      assert.equal(landed.ok, true, landed.why)
      assert.deepEqual(landed.result.cleared, [id])
      const all = await items(store.dir)
      const one = all.get(id)
      const line = one.sections.get('History').at(-1)
      assert.match(line, /^- \S+ \S+ server: landed abcdef12 by Worker 2 at \d\d:\d\d: no longer waits on chat 1 \(to land: /)
      assert.deepEqual(givenBackOf(one), [])
      assert.equal(continuationOf(one), null)
      assert.deepEqual([...notOfferedAgain(all, HOLDER)], [])
      assert.deepEqual(givenBackFrom(all, HOLDER), [])
      assert.deepEqual(endedByOf(all, HOLDER), [])
      assert.deepEqual(buildersOf(one), [HOLDER])
      // Its holder's calls on it are never refused as "given back".
      const stepped = await store.lamplighter({ action: 'step', id, commit: 'none', next: 'go on', minutes: 20 })
      assert.equal(stepped.ok, true, stepped.why)
    } finally {
      await remove(store.dir)
    }
  })
}

/** The old reader of a give-back (main a48029f9), to show that a rename line once passed as one. */
const OLD_GIVEN_BACK = /^-\s+(\d{4}-\d\d-\d\d \d\d:\d\d(?::\d\d)?)\s+server: .*?\bgiven back by the board: (.+?) (?:did not resume it|left the list of chats|put it down)\b/
const RENAMES = {
  // The early core review, finding 4: a name under 80 characters that the old reader took, as the board writes it now.
  'a worker\'s title that reads as a give-back': [`given back by the board: ${HOLDER} did not resume it (asked 10:00)`, `${HOLDER} (laptop)`],
  // Finding 1, route A: a worker's title holding " → " and "(" renamed by the board ("(same chat)").
  'a worker\'s title with an arrow and a put-down': [`in progress → refined (given back by the board: ${HOLDER} put it down (w`, `${OTHER} (laptop)`],
  // Finding 1, route B: the main chat's new title holds the move.
  'the main chat\'s new title': ['Keeper', `→ refined (given back by the board: ${HOLDER} put it down (x)`],
}
for (const [name, [from, to]] of Object.entries(RENAMES)) {
  test(`27, real calls, the early core review (findings 1 and 4): the board renames ${name} ("(same chat)"): its names have no move marks, and no reader takes the line`, async () => {
    assert.ok(from.length < 80 && to.length < 80)
    const store = await fresh()
    try {
      const id = await heldStep(store)
      // The step names the old name (its Owner), so the rename writes its line there.
      const file = await item(store.dir, id)
      const named = { ...file, head: new Map([...file.head, ['Owner', from]]), sections: new Map(file.sections) }
      assert.equal((await writeItem(store.dir, appendHistory(named, 'server', 'owner set for the test', NOW + 2 * MIN))).ok, true)
      const renamed = await store.server({ action: 'rename', from, to, same: true })
      assert.equal(renamed.ok, true, renamed.why)
      const one = await item(store.dir, id)
      const line = one.sections.get('History').at(-1)
      const [, time] = /^- (\S+ \S+) /.exec(line)
      assert.equal(line, `- ${time} server: ${nameInLine(from)} renamed to ${nameInLine(to)} (same chat)`)
      assert.doesNotMatch(line.slice(line.indexOf('server: ')), /→|\(.*\(same chat\)/)
      // As the board wrote it before, the old reader took it for a give-back; the new one never does, not even that old form.
      const before = `- ${time} server: ${from} renamed to ${to} (same chat)`
      assert.match(before, OLD_GIVEN_BACK)
      if (name === 'a worker\'s title that reads as a give-back') assert.match(line, OLD_GIVEN_BACK)
      assert.equal(givenBackLine(line), null)
      assert.equal(givenBackLine(before), null)
      assert.deepEqual(givenBackOf(one), [])
      assert.equal(continuationOf(one), null)
    } finally {
      await remove(store.dir)
    }
  })
}

test('27: the Focus page\'s former worker of a stopped step: the board\'s take counts, the same words in a landing\'s line do not', () => {
  const node = { id: 'G1', evaluationAsked: '2026-10-27 09:00', parts: [] }
  const held = history => {
    const one = step(history)
    one.head.set('Waits for', 'the rethink of G1 "Part A" (2026-10-27 09:00)')
    return one
  }
  // B1715 (entry 14): the stop only as the board's own give-back with its why, as api.mjs `giveBackStopped` writes it.
  const STOP = [20 * MIN, 'server', 'in progress → refined (stopped for the rethink of G1 "Part A" (2026-10-27 09:00): its stop checkpoint is in)']
  const landing = held([[2 * MIN, 'server', `queued → taken (for ${HOLDER})`], [9 * MIN, 'server', LINES["the landing's line (a wait's words)"](BAD['a take for another chat'])], STOP])
  assert.deepEqual(rethinkFocusOf({ node, items: [landing] }).freed.map(one => one.worker), [HOLDER])
  const real = held([[2 * MIN, 'server', `queued → taken (for ${HOLDER})`], [9 * MIN, 'server', `queued → taken (for ${OTHER})`], STOP])
  assert.deepEqual(rethinkFocusOf({ node, items: [real] }).freed.map(one => one.worker), [OTHER])
})

test('27: the five-hour rule still sees the board\'s real give after its stop line (the control of the bad words above)', () => {
  const one = step([[5 * MIN, 'server', `refined → queued (given by the board to ${OTHER})`]])
  const found = fiveHourFindings(new Map([['B1', one]]))
  assert.equal(found.length, 1)
  assert.match(found[0].text, /the board still gave or started: B1 at /)
})
