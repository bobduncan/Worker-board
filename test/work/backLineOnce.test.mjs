// B1716 (F128): one "back to you" word for each failed check of a report. Its key names the failed check itself (step, minute, " #2" from
// that minute's second failure), and none goes while the check runs again. Each case at a turn's end and at a pass, and every look twice:
// a restart is the same files with the same outbox, so the second look is also a fresh board. Made-up names only.

import assert from 'node:assert/strict'
import test from 'node:test'

import { parseConfig } from '../../src/config.mjs'
import { HANDOVER_COMMAND, STATES, decide } from '../../src/work/handover.mjs'
import { factsOf } from '../../src/work/handoverBoard.mjs'
import { parseItem, valueOf } from '../../src/work/item.mjs'
import { stamp } from '../../src/work/migrate.mjs'
import { storeFromText } from '../../src/work/read.mjs'
import { share } from '../../src/work/store.mjs'
import { buildState } from '../withStore.mjs'

share.ms = 0

const MIN = 60_000
const NOW = new Date(2026, 10, 30, 12, 0).getTime()
const ago = minutes => NOW - minutes * MIN
const line = (minutes, who, words) => `- ${stamp(ago(minutes))} ${who}: ${words}`
const step = (id, state, history) => parseItem(`Id: ${id}\nKind: step\nTitle: Step ${id}\nState: ${state}\nOwner: Digger\nSince: ${stamp(ago(60))}\n\n## History\n${history.join('\n')}\n`)
const mapOf = (...items) => new Map(items.map(one => [valueOf(one, 'Id'), one]))
const PROJECT = 'C:\\garden'
const config = { ...parseConfig('{}', {}), project: PROJECT }
const app = name => JSON.stringify({ title: `Team - ${name}`, sessionId: `local_${name}`, cliSessionId: `cli-${name}`, cwd: PROJECT, isArchived: false, createdAt: name.length, lastActivityAt: ago(2), lastAssistantUuid: 'u-1' })
/** Digger's own report: its turn has ended, and its tests run on in the background for 20 minutes. */
const testing = { state: 'idle', since: ago(20), busyAt: ago(40), background: true, at: ago(0.1), session: 'cli-Digger', mod: '0.40.0' }
const READY = () => parseItem(`Id: B2\nKind: step\nTitle: Step B2\nState: refined\nRefined: ready\nPriority: fix\nSince: ${stamp(ago(90))}\n`)

/** Digger's lane, the words "stop it" due now, and what the hand-over decides at its turn's end, for these steps. */
function boardOf(items, sent = [], kind = 'turn-ended') {
  const work = storeFromText('## Board\n', { now: ago(200) })
  for (const item of items) work.items.set(valueOf(item, 'Id'), item)
  const raw = {
    listText: '{"prefix":"Team - ","main":"Lead","afterStep":"clear"}', appChatTexts: ['Lead', 'Digger'].map(app),
    tails: { 'cli-Lead': { text: '', isCut: false, modifiedAt: ago(1) }, 'cli-Digger': { text: '', isCut: false, modifiedAt: ago(20) } },
    planLineTexts: {}, work, adviceText: null, folders: null, askTexts: [], pictureLists: {}, appStartedAt: ago(300),
  }
  const state = buildState(raw, {
    lines: [], outbox: sent, runs: [], now: NOW, config, seen: { shown: { Lead: NOW - 5_000 }, other: {} },
    board: { startedAt: ago(200), offSince: null }, reports: new Map([['Digger', testing]]), mods: { Digger: testing.mod },
  })
  const lane = state.chats.find(chat => chat.name === 'Digger')
  // B2 is offered whatever this made-up board's ready list says: only the decision may hold it back.
  const ready = [{ id: 'B2', rank: 0, keptFor: null, keptUntil: null, pinned: null }]
  const facts = factsOf({ lane, state, items: work.items, pause: null, sent, config, now: NOW, event: kind === 'pass' ? { kind } : { kind, since: ago(40) } })
  return { state, lane, decision: decide({ ...facts, ready }) }
}
const base = [line(60, 'Digger', 'queued → taken'), line(60, 'Digger', 'taken → in progress'), line(30, 'Digger', 'in progress → review'), line(30, 'server', 'check pending')]
const failedAt = (minutes, why) => line(minutes, 'server', `check failed: work in garden; back: ${why}`)
const passedAt = minutes => line(minutes, 'server', 'check passed')
const again = minutes => [line(minutes, 'Digger', 'reported again'), line(minutes, 'server', 'check pending')]
const first = [...base, failedAt(29, 'the branch b1 is still there')]
const asked = [...first, line(10, 'person', 'check asked again'), line(10, 'server', 'check pending')]
const stuck = [...first, line(10, 'server', 'check run again: it stood on check pending for more than 2 minutes'), line(10, 'server', 'check pending')]
const own = [...first, line(10, 'server', 'check run again by the board (faults gone): the branch is gone')]
const K1 = `B1 ${stamp(ago(29)).slice(0, 16)}`
const KEY = minutes => `B1 ${stamp(ago(minutes)).slice(0, 16)}`

/** Looks one after another, each twice; a word that goes out is delivered before the next look. The keys sent. */
function play(looks, kind, sent = []) {
  const keys = []
  for (const history of looks) {
    for (let round = 0; round < 2; round++) {
      const { decision } = boardOf([step('B1', 'review', history), READY()], sent, kind)
      if (decision.envelope?.kind !== 'back') continue
      keys.push(decision.envelope.back)
      sent.push({ id: `e${sent.length + 1}`, at: ago(4), to: 'Digger', command: HANDOVER_COMMAND, state: 'delivered', outcome: { typed: true }, ...decision.envelope })
    }
  }
  return keys
}

const CASES = [
  ['told, Check again pending, then it passes', [first, asked, [...asked, passedAt(9)]], [K1]],
  ['told, Check again pending, then it fails a minute later', [first, asked, [...asked, failedAt(9, 'x')]], [K1, KEY(9)]],
  ['told, Check again pending, then it fails in that minute', [first, asked, [...asked, failedAt(10, 'x')]], [K1, KEY(10)]],
  ['never told, Check again pending, then it passes', [asked, [...asked, passedAt(9)]], []],
  ['never told, Check again pending, then it fails', [asked, [...asked, failedAt(9, 'x')]], [KEY(9)]],
  ['told, a stuck check run again, then it passes', [first, stuck, [...stuck, passedAt(9)]], [K1]],
  ['told, a stuck check run again, then it fails', [first, stuck, [...stuck, failedAt(9, 'x')]], [K1, KEY(9)]],
  ['told, the board\'s own re-run, then it passes', [first, own, [...own, passedAt(9)]], [K1]],
  ['told, the board\'s own re-run fails: the same failed check', [first, own, [...own, line(9, 'server', 'check run again by the board: failed: x')]], [K1]],
  ['B1071: told, reported again and failed again in that minute', [first, [...first, ...again(29)], [...first, ...again(29), failedAt(29, 'on origin')]], [K1, `${K1} #2`]],
  ['reported again and failed a minute later', [first, [...first, ...again(28), failedAt(28, 'x')]], [K1, KEY(28)]],
  ['three failed checks in one minute', [first, [...first, ...again(29), failedAt(29, 'x')], [...first, ...again(29), failedAt(29, 'x'), ...again(29), failedAt(29, 'y')]], [K1, `${K1} #2`, `${K1} #3`]],
  ['two failed before the first look: one word, for the newest', [[...first, ...again(29), failedAt(29, 'x')]], [`${K1} #2`]],
  ['a checkpoint that quotes a failed check is none', [first, [...first, line(29, 'Digger', 'checkpoint none · server: check failed')]], [K1]],
  ['landed from the go-live line, failed, run again, failed', [[...base.slice(0, 2), line(30, 'Digger', 'in progress → in line'), line(30, 'server', 'in line → review'), line(30, 'server', 'check pending'), failedAt(29, 'x')],
    [...base.slice(0, 2), line(30, 'Digger', 'in progress → in line'), line(30, 'server', 'in line → review'), line(30, 'server', 'check pending'), failedAt(29, 'x'), line(10, 'person', 'check asked again'), line(10, 'server', 'check pending'), failedAt(10, 'y')]], [K1, KEY(10)]],
]

for (const kind of ['turn-ended', 'pass']) {
  for (const [name, looks, wanted] of CASES) test(`${name} (${kind})`, () => assert.deepEqual(play(looks, kind), wanted))
}

// A word of before B1716: no `named`, the minute alone; its line is the failed check's own words, as the old board wrote them.
const wordsFor = history => boardOf([step('B1', 'review', history), READY()]).decision.envelope.line
const old = (history, more = {}) => ({ id: 'old', at: ago(4), to: 'Digger', command: HANDOVER_COMMAND, state: 'delivered', outcome: { typed: true }, kind: 'back', step: null, clear: null, restart: false, set: null, line: wordsFor(history), back: K1, ...more })
const second = [...first, ...again(29), failedAt(29, 'on origin')]
/** Written within the failed minute: only its words tell which check it told. */
const inMinute = ago(29) + 20_000

test('a word of before B1716 written after the second failure of its minute told that one: nothing more goes', () => {
  for (const at of [inMinute, ago(4)]) assert.deepEqual(play([second], 'turn-ended', [old(second, { at })]), [], 'told for the newest')
})
test('a word of before B1716 with other words, written after the minute of two failures, told the newest; within it, not', () => {
  assert.deepEqual(play([second], 'turn-ended', [old(second, { line: 'x', at: ago(4) })]), [])
  assert.deepEqual(play([second], 'turn-ended', [old(second, { line: 'x', at: inMinute })]), [`${K1} #2`])
})
test('a word of before B1716 with other words, written in the minute of a lone failure, told it: nothing more goes', () => {
  for (const at of [inMinute, ago(4)]) assert.deepEqual(play([first], 'turn-ended', [old(first, { line: 'x', at })]), [])
})
test('a word of before B1716 written between the two failures lets the second one get its own word', () => {
  assert.deepEqual(play([first], 'turn-ended', [old(first, { at: inMinute })]), [])
  assert.deepEqual(play([second], 'turn-ended', [old(first, { at: inMinute })]), [`${K1} #2`])
})
test('a word of this board is told by its key alone, also with the same words twice in a minute', () => {
  const same = [...first, ...again(29), failedAt(29, 'the branch b1 is still there')]
  assert.deepEqual(play([first, same], 'turn-ended'), [K1, `${K1} #2`])
})

const waitingWord = () => [{ ...old(first), id: 'w1', at: ago(0.5), state: 'waiting', outcome: null, named: true }]
const reported = [...first, ...again(10)]
for (const kind of ['turn-ended', 'pass']) {
  test(`a word still waiting is closed while the check runs again, after a report again or once a newer check failed (${kind})`, () => {
    for (const history of [asked, stuck, own, reported]) {
      const { decision } = boardOf([step('B1', 'review', history), READY()], waitingWord(), kind)
      assert.deepEqual([decision.state, decision.close, decision.envelope, decision.give], [STATES.CHECKING, 'w1', null, null], 'closed while pending')
    }
    const newer = boardOf([step('B1', 'review', second), READY()], waitingWord(), kind).decision
    assert.deepEqual([newer.close, newer.envelope, newer.give], ['w1', null, null], 'closed for the newer check')
    assert.equal(boardOf([step('B1', 'review', first), READY()], waitingWord(), kind).decision.close, null, 'the newest check\'s own word stays')
  })
  test(`closed during the re-run, the re-run fails: exactly one new word (${kind})`, () => {
    const closed = [{ ...waitingWord()[0], state: 'dropped' }]
    assert.deepEqual(play([own, [...own, line(9, 'server', 'check run again by the board: failed: x')]], kind, [...closed]), [K1])
    assert.deepEqual(play([reported, [...reported, failedAt(9, 'x')]], kind, [...closed]), [KEY(9)])
    assert.deepEqual(play([reported, [...reported, passedAt(9)]], kind, [...closed]), [])
  })
}

test('a word closed before it was typed out is told once more', () => assert.deepEqual(play([first], 'turn-ended', [old(first, { named: true, state: 'dropped', outcome: null })]), [K1]))
test('a word that was typed is not told again', () => assert.deepEqual(play([first], 'turn-ended', [old(first, { named: true })]), []))
test('a word the app failed to type is not told again', () => assert.deepEqual(play([first], 'turn-ended', [old(first, { named: true, state: 'failed', outcome: null })]), []))
