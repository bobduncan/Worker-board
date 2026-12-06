// B1727 (chat 1's point 2): the lines already written are read exactly as the old scattered readers read them. fixtures/board-lines.txt holds
// every real line of the store on 2026-12-06 that one of them took (stand-in names; the checkers' scores and words with their letters as x,
// digits, marks and length kept): 39 give-backs, 9 take-backs of a task not taken in its turn, 7 takes for a chat, 1,424 gives and 281
// failed result checks. Each new reader gives each line the old answer, also through the readers that use it; and a failed check names
// its fix as before, so its step is through when that fix is done and never while it is open.

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

import { WATCH_RULES } from '../../src/supervisor/rules/watch.mjs'
import { buildView } from '../../src/supervisor/view.mjs'
import { takenBackLine } from '../../src/work/handover.mjs'
import { takenAtOf } from '../../src/work/held.mjs'
import { continuationOf, givenBackLine, givenBackOf, isPutDownLine } from '../../src/work/holderTimers.mjs'
import { parseItem, sinceMs } from '../../src/work/item.mjs'
import { buildersOf } from '../../src/work/qaTask.mjs'
import { boardMoveOf, givenToOf, takenForOf } from '../../src/work/reportLines.mjs'
import { fixesThrough, reviewWaitOf } from '../../src/work/resultCheck.mjs'

/** The old readers, as main a48029f9 had them. */
const OLD = {
  givenBack: /^-\s+(\d{4}-\d\d-\d\d \d\d:\d\d(?::\d\d)?)\s+server: .*?\bgiven back by the board: (.+?) (?:did not resume it|left the list of chats|put it down)\b/,
  putDown: /\bput it down\b/,
  takenBack: /^-\s+(\d{4}-\d\d-\d\d \d\d:\d\d(?::\d\d)?)\s+server: queued → refined \(taken back from (.+?): did not take it in its turn\b/,
  takenFor: /→ taken \(for ([^)]+)\)/,
  given: /^-\s+(\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})?)\s+server: .*→ queued \(given by the board to /,
  fix: /; fix (B\d+) for\b/,
}

const real = (await readFile(new URL('../../fixtures/board-lines.txt', import.meta.url), 'utf8')).trim().split(/\r?\n/).map(one => {
  const [, id, kind, line] = /^(\S+) (.+?) \| (.*)$/.exec(one)
  return { id, kind, line }
})
const of = kind => real.filter(one => one.kind === kind)

test('the real lines: as many of each kind as the store had', () => {
  assert.deepEqual(['give-back', 'take-back', 'take for', 'give', 'failed check'].map(kind => of(kind).length), [39, 9, 7, 1424, 281])
})

test('every real give-back reads as before: its time, its chat, put down or not; through givenBackOf and continuationOf too', () => {
  let putDowns = 0
  for (const { line } of of('give-back')) {
    const old = OLD.givenBack.exec(line)
    assert.ok(old !== null, line)
    const now = givenBackLine(line)
    assert.deepEqual(now, { stamp: old[1], chat: old[2].trim(), putDown: OLD.putDown.test(line) }, line)
    assert.equal(isPutDownLine(line), OLD.putDown.test(line), line)
    putDowns += now.putDown ? 1 : 0
    const item = parseItem(`Id: B1\nKind: step\nState: refined\n\n## History\n- 2026-10-01 09:00 ${now.chat}: queued → taken\n${line}\n`)
    assert.deepEqual(givenBackOf(item), [{ at: sinceMs(old[1]), chat: old[2].trim(), putDown: now.putDown }])
    assert.deepEqual(continuationOf(item), givenBackOf(item)[0])
  }
  assert.equal(putDowns, 2)
})

test('every real take-back of a task not taken in its turn, take for a chat and give reads as before', () => {
  for (const { line } of of('take-back')) {
    const old = OLD.takenBack.exec(line)
    assert.deepEqual(takenBackLine(line), { stamp: old[1], chat: old[2] }, line)
  }
  for (const { line } of of('take for')) {
    assert.equal(takenForOf(line), OLD.takenFor.exec(line)[1], line)
    const item = parseItem(`Id: B1\nKind: step\nState: taken\nOwner: ${takenForOf(line)}\n\n## History\n${line}\n`)
    assert.equal(takenAtOf(item), sinceMs(boardMoveOf(line).at))
    assert.deepEqual(buildersOf(item), [takenForOf(line)])
  }
  for (const { line } of of('give')) {
    assert.equal(boardMoveOf(line)?.at, OLD.given.exec(line)[1], line)
    assert.equal(givenToOf(line), /given by the board to ([^)]+)\)$/.exec(line)[1], line)
  }
})

test('the five-hour rule counts the same real gives as before', () => {
  const sample = of('give').slice(-40)
  const lane = name => ({ name, isMain: name === 'Lead', isLeftover: false, state: 'working', isRunning: true, session: `s-${name}` })
  const first = Math.min(...sample.map(({ line }) => sinceMs(boardMoveOf(line).at)))
  const items = new Map(sample.map(({ id, line }, at) => [`B${at + 1}`, parseItem(`Id: B${at + 1}\nKind: step\nState: queued\n\n## History\n${line}\n`)]))
  const found = WATCH_RULES.find(one => one.id === 'five-hour-stop-ignored').check(buildView({
    state: { chats: [lane('Lead')], today: [], limits: { fiveHour: { level: 'full', used: 97, stopAt: 95, at: first - 10 * 60_000, resetsAt: first + 10 * 3_600_000 } }, pause: null, chatPrefix: '', readyList: null, wakeFailed: [], nobodyRuns: null },
    items, outbox: [], repairs: [], mods: null, settings: {}, now: first + 9 * 3_600_000,
  }), { seen: new Map(), observed: [] })
  const named = found[0].text.match(/gave or started: (.*)$/)[1].split(', ')
  assert.equal(named.length, sample.filter(({ line }) => OLD.given.test(line)).length)
})

test('every real failed check names its fix as before: the step is through once that fix is done, never while it (or any fix) is open', () => {
  let scored = 0
  for (const { id, line } of of('failed check')) {
    const fix = OLD.fix.exec(line)?.[1]
    assert.ok(fix !== undefined, line)
    scored += /, score [^;]*;[^;]*; fix B/.test(line) ? 1 : 0
    const step = more => parseItem([`Id: ${id}`, 'Kind: step', 'State: review', 'Owner: Gardener 1', '', '## What we build', '- a lamp', '',
      '## History', '- 2026-10-01 09:00 Gardener 1: in progress → review', '- 2026-10-01 09:01 server: check passed: work in garden', line, ...more, ''].join('\n'))
    const fixOf = (state, ownId = fix) => parseItem(`Id: ${ownId}\nKind: step\nState: ${state}\nFix of: ${id}\nSince: 2026-10-02 09:00\n\n## History\n- 2026-10-02 08:00 Gardener 2: in progress → review\n`)
    const item = step([])
    const done = new Map([[id, item], [fix, fixOf('done')]])
    assert.equal(fixesThrough(item, done), true, line)
    assert.deepEqual([reviewWaitOf(item, done)?.kind, reviewWaitOf(item, done)?.fix], ['check', fix], line)
    // The same line with its fix open: never through, and the step waits for that fix.
    const open = new Map([[id, item], [fix, fixOf('in progress')]])
    assert.equal(fixesThrough(item, open), false, line)
    assert.deepEqual([reviewWaitOf(item, open)?.kind, reviewWaitOf(item, open)?.fix], ['fix', fix], line)
    // Its fix dropped: the wait names that fix.
    const dropped = new Map([[id, item], [fix, fixOf('dropped')]])
    assert.equal(reviewWaitOf(item, dropped)?.text.includes(`its fix ${fix} was dropped`), true, line)
  }
  // Scores with their own ";" before the fix (a mutant that takes the shortest score still reads these right; one that reads past the
  // board's own words would not).
  assert.ok(scored >= 8, `${scored} scores with a ";"`)
})
