// B1715 (entries 11 to 24 and 28 to 30 of logs/b1642-other-patterns.md): the readers of takes, waits, hand-outs, finished times, refines
// and hand-backs looked for their words anywhere in a line, so a chat's free words (a checkpoint, a plan, a wait, a hold, a block, the why
// of a move, a check line that quotes, Touches) could count as the board's own line. Each now asks src/work/reportLines.mjs (`moveOf`,
// `ownWordsOf`, `isTakeLine`, `boardMoveOf`, `givenToOf`, `roundOf`) or a rule of its file built on them. For each reader: its real
// line counts, free words at the start, in the middle and at the end do not, and what the reader then answers. The board's own lines
// come from the words the real calls write (parked.mjs `parkWords`, goliveLine.mjs `inLineWords`, autopilot.mjs's sent-back words,
// api.mjs's estimate and stop words). Made-up names only.

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

import { isRound, isReturned, isWritten, justWrittenUntil } from '../../src/refineGate.mjs'
import { isReopenedSince } from '../../src/recapCard.mjs'
import { doneTimes, finishedAtMs } from '../../src/state.mjs'
import { doneAtOf, inLineSince } from '../../src/work/api.mjs'
import { REFINE_BACK_WORDS, SENT_BACK, sentBackAt } from '../../src/work/autopilot.mjs'
import { doneSteps } from '../../src/work/doneDays.mjs'
import { refinedAtOf } from '../../src/work/effort.mjs'
import { inLineWords, leftLineByHistory } from '../../src/work/goliveLine.mjs'
import { followUpOf, giveCountOf, isNearlyFinished, isPlacedBefore, strandedGives } from '../../src/work/handOut.mjs'
import { notOfferedAgain } from '../../src/work/handover.mjs'
import { askedForOf, takenAtOf } from '../../src/work/held.mjs'
import { givenBackLine, lastTakenAt } from '../../src/work/holderTimers.mjs'
import { sinceMs } from '../../src/work/item.mjs'
import { parkWords, parkedAfter } from '../../src/work/parked.mjs'
import { buildersOf } from '../../src/work/qaTask.mjs'
import { doneMoveAt, isRoundWritten, isTakeLine, ownWordsOf, queuedTakeOf, roundOf } from '../../src/work/reportLines.mjs'
import { AGAIN_START, backStandOf, boardCheckPending, boardWarningsOf, endsRerun, failedCheckOf, gitCheckAtMs, gitCheckPassed, isOwesRecorded, leftAtMs, unblockedOf } from '../../src/work/resultCheck.mjs'
import { rethinkFocusOf } from '../../src/work/rethinkFocus.mjs'
import { carried } from '../../src/work/store.mjs'
import { fixedAtOf } from '../../src/supervisor/rules/watch.mjs'
import { MIN, ago, freeLines, item, line, mapOf, step } from './historyLines.mjs'

const minuteMs = minutes => sinceMs(line(minutes, 'x', 'y').slice(2, 18))
const every = (lines, check) => { for (const { kind, line: free } of lines) check(free, `${kind}: ${free}`) }

// ---- The shared rules ----

test('ownWordsOf: the board\'s words from the start of a line\'s words, to their end where the rule says, by the writer given', () => {
  assert.equal(ownWordsOf(line(5, 'server', 'parked (resumes after B7)'), /^parked \(resumes after (B\d+)\)$/, 'server')[1], 'B7')
  assert.equal(ownWordsOf(line(5, 'Digger', 'parked (resumes after B7)'), /^parked \(resumes after (B\d+)\)$/, 'server'), null, 'another writer')
  assert.equal(ownWordsOf(line(5, 'server', 'parked (resumes after B7), then more'), /^parked \(resumes after (B\d+)\)$/), null, 'more after the end')
  every(freeLines(['parked (resumes after B7)'], 5, 'server'), (free, why) => assert.equal(ownWordsOf(free, /^parked \(resumes after (B\d+)\)$/, 'server'), null, why))
})

test('isTakeLine: a move to taken, from taken to in progress, or the whole claim; never the words in free text', () => {
  for (const words of ['queued → taken', 'refined → taken', 'taken → in progress', 'claimed (in progress)', 'queued → taken (for Digger)']) assert.equal(isTakeLine(line(5, 'Digger', words)), true, words)
  for (const words of ['waiting on you → in progress', 'claimed (in progress) and more', 'claimed', 'taken → review']) assert.equal(isTakeLine(line(5, 'Digger', words)), false, words)
  every(freeLines(['queued → taken', 'taken → in progress', 'claimed (in progress)', '→ taken'], 5), (free, why) => assert.equal(isTakeLine(free), false, why))
})

// ---- 11 to 14: takes ----

test('11. a row\'s "since" is its owner\'s own take: a move or the claim, never "→ taken" in its checkpoint or plan', () => {
  const held = (...history) => takenAtOf(step('B1', 'in progress', { Owner: 'Digger' }, history))
  assert.equal(held(line(60, 'Digger', 'queued → taken')), ago(60))
  assert.equal(held(line(60, 'Digger', 'queued → taken'), line(50, 'Digger', 'taken → in progress')), ago(50))
  assert.equal(held(line(40, 'Digger', 'claimed (in progress)')), ago(40))
  assert.equal(held(line(60, 'Other', 'queued → taken')), null, 'another chat\'s take is not the owner\'s')
  every(freeLines(['queued → taken', '→ taken', 'taken → in progress', 'claimed (in progress)'], 30, 'Digger', ['the why of a move']), (free, why) => assert.equal(held(line(60, 'Digger', 'queued → taken'), free), ago(60), why))
})

test('12. who built a step: a chat\'s own move to taken or in progress or its claim; the words in its free text never make it a builder', () => {
  const builders = (...history) => buildersOf(step('B1', 'review', {}, history))
  assert.deepEqual(builders(line(60, 'Digger', 'queued → taken'), line(50, 'Lead', 'waiting on you → in progress'), line(40, 'Other', 'claimed (in progress)')), ['Digger', 'Lead', 'Other'])
  every(freeLines(['queued → taken', '→ in progress', 'claimed (in progress)'], 30, 'Lead', ['the why of a move']), (free, why) => assert.deepEqual(builders(line(60, 'Digger', 'queued → taken'), free), ['Digger'], why))
})

test('13. a task taken back from a worker is not offered to it again until its own next take; a quoted take in another step is none', () => {
  const back = step('B1', 'refined', {}, [line(60, 'server', 'queued → refined (taken back from Digger: did not take it in its turn)')])
  const barred = other => [...notOfferedAgain(mapOf(back, step('B2', 'in progress', { Owner: 'Digger' }, other)), 'Digger')]
  assert.deepEqual(barred([]), ['B1'])
  assert.deepEqual(barred([line(30, 'Digger', 'queued → taken')]), [], 'its own next take')
  every(freeLines(['queued → taken', ': queued → taken'], 30, 'Digger'), (free, why) => assert.deepEqual(barred([free]), ['B1'], why))
})

const RETHINK = { id: 'G1', evaluationAsked: '2026-12-09 10:00' }
const STOP_WHY = 'stopped for the rethink of G1 "Part A" (2026-12-09 10:00): its stop checkpoint is in'
const rethinkFreed = history => rethinkFocusOf({ node: RETHINK, items: [step('B1', 'refined', { 'Waits for': 'the rethink of G1 "Part A" (2026-12-09 10:00)' }, history)] })?.freed ?? null

test('14. the Focus page\'s stopped step: only the board\'s give-back with the stop in its why; its former worker only by a real take', () => {
  const stop = line(20, 'server', `in progress → refined (${STOP_WHY})`)
  assert.deepEqual(rethinkFreed([line(60, 'Digger', 'queued → taken'), stop]), [{ id: 'B1', worker: 'Digger', isFree: false }])
  assert.deepEqual(rethinkFreed([line(60, 'server', 'queued → taken (for Digger)'), line(21, 'server', `waiting on you → refined (${STOP_WHY})`)]), [{ id: 'B1', worker: 'Digger', isFree: false }])
  assert.deepEqual(rethinkFreed([line(60, 'Digger', 'queued → taken')]), [], 'not stopped')
  // The stop's words anywhere else: a chat's own move with that why, a checkpoint, a hold, another line of the board's.
  assert.deepEqual(rethinkFreed([line(60, 'Digger', 'queued → taken'), line(20, 'Digger', `in progress → refined (${STOP_WHY})`)]), [], 'a chat\'s own move')
  assert.deepEqual(rethinkFreed([line(60, 'Digger', 'queued → taken'), line(20, 'server', `no longer waits for: x (${STOP_WHY})`)]), [], 'the board\'s other line')
  every([...freeLines([STOP_WHY, 'stopped for the rethink of G1'], 20, 'Digger'), ...freeLines([STOP_WHY], 20, 'server')], (free, why) => assert.deepEqual(rethinkFreed([line(60, 'Digger', 'queued → taken'), free]), [], why))
  // Its former worker: the newest real take before the stop; "→ taken" in another chat's free words is none.
  every(freeLines(['queued → taken', '→ taken'], 40, 'Other', ['the why of a move']), (free, why) => assert.deepEqual(rethinkFreed([line(60, 'Digger', 'queued → taken'), free, stop]).map(one => one.worker), ['Digger'], why))
})

// ---- 15 to 18: waits, gives, the go-live line, an estimate ----

test('15. a parked step goes on after its blocker: the board\'s park line, unless a real move to waiting on you came after it', () => {
  const parked = (...history) => parkedAfter(step('B1', 'waiting on you', { Owner: 'Digger' }, [line(90, 'Digger', 'in progress → waiting on you'), ...history]))
  assert.equal(parked(line(60, 'server', parkWords('B7'))), 'B7')
  assert.equal(parked(line(60, 'server', parkWords('B7')), line(30, 'Digger', 'in progress → waiting on you (Q4)')), null, 'it waits again')
  every(freeLines(['in progress → waiting on you', '→ waiting on you'], 30, 'Digger', ['the why of a move']), (free, why) => assert.equal(parked(line(60, 'server', parkWords('B7')), free), 'B7', why))
  assert.equal(parked(line(60, 'Digger', parkWords('B7'))), null, 'the words by a chat')
  every([...freeLines([parkWords('B8')], 30, 'Digger'), ...freeLines([parkWords('B8')], 30, 'server')], (free, why) => assert.equal(parked(free), null, why))
})

test('16 and 29. the board\'s give, whole: it counts once, a quoted give is no newer placement, and a give nobody took goes back', () => {
  const give = line(30, 'server', 'refined → queued (given by the board to Digger)')
  const quotes = freeLines(['refined → queued (given by the board to Other)', '→ queued (given by the board to Other)', 'queued for Digger → queued'], 20, 'Digger', ['the why of a move'])
  assert.equal(giveCountOf(step('B1', 'queued', {}, [give, line(10, 'server', 'queued → refined (taken back from Digger: did not take it in its turn)'), give])), 2)
  every(quotes, (free, why) => assert.equal(giveCountOf(step('B1', 'queued', {}, [give, free])), 1, why))
  // An old placement stays the newest one: a quoted give after it is no give (retire-queue still puts it back).
  every(quotes, (free, why) => assert.equal(isPlacedBefore(step('B1', 'queued', { Owner: 'Digger' }, [line(90, 'Lead', 'queued for Digger'), free])), true, why))
  assert.equal(isPlacedBefore(step('B1', 'queued', { Owner: 'Digger' }, [line(90, 'Lead', 'queued for Digger'), give])), false)
  // A give to a worker off the sequence goes back; a quoted move to queued after it does not hide the give.
  const stranded = history => strandedGives({ items: mapOf(step('B1', 'queued', { Owner: 'Digger', Since: '2026-12-09 11:30' }, history)), lanes: [{ name: 'Digger', onSequence: false, mod: '0.0.1' }], now: ago(0), waitMs: 0 }).map(one => one.id)
  assert.deepEqual(stranded([give]), ['B1'])
  every(freeLines(['in progress → queued', '→ queued (later)', '→ queued'], 10, 'Digger', ['the why of a move']), (free, why) => assert.deepEqual(stranded([give, free]), ['B1'], why))
})

test('17. how long a step waited in the go-live line: its own entry line, never a quoted one', () => {
  const entry = line(60, 'Digger', inLineWords('2026-12-09 11:00', 'go for B1 · 10:59', 1))
  assert.equal(inLineSince(step('B1', 'in line', {}, [entry])), sinceMs('2026-12-09 11:00'))
  assert.equal(inLineSince(step('B1', 'in line', {}, [line(60, 'Digger', inLineWords('2026-12-09 11:00', 'go for B1 (In the go-live line since 2026-12-09 11:40) · 10:59', 1))])), sinceMs('2026-12-09 11:00'), 'go words that quote it')
  every(freeLines(['In the go-live line since 2026-12-09 11:40', inLineWords('2026-12-09 11:40', 'x', 2)], 20, 'Digger'), (free, why) => assert.equal(inLineSince(step('B1', 'in line', {}, [entry, free])), sinceMs('2026-12-09 11:00'), why))
})

test('18. the estimate the board asked for: its own line, never a quote or the same words by a chat', () => {
  const asked = (...history) => askedForOf(step('B1', 'in progress', { Owner: 'Digger' }, history))
  const words = 'asked a fresh estimate (estimated 2026-12-09 11:30:00)'
  assert.equal(asked(line(30, 'server', words)), sinceMs('2026-12-09 11:30:00'))
  assert.equal(asked(line(30, 'Digger', words)), null)
  every(freeLines([words], 20, 'Digger'), (free, why) => assert.equal(asked(free), null, why))
  every(freeLines(['asked a fresh estimate (estimated 2026-12-09 11:45:00)'], 20, 'server'), (free, why) => assert.equal(asked(line(30, 'server', words), free), sinceMs('2026-12-09 11:30:00'), why))
})

// ---- 19 to 24: ends, reopens, refines, the nearly finished, unblocks, a refine sent back ----

test('19. a finished step\'s finish time: its own move to done (or dropped, closed); free words after it never make it later', () => {
  const done = line(60, 'Lead', 'review → done')
  const after = freeLines(['review → done', '→ done', 'in progress → dropped', '→ closed'], 30, 'Digger', ['the why of a move'])
  const one = (...history) => step('B1', 'done', { Owner: 'Digger' }, [done, ...history])
  assert.equal(doneAtOf(one()), ago(60))
  assert.equal(doneTimes({ ok: true, items: mapOf(one()) }, '').get('B1').at, ago(60))
  assert.equal(finishedAtMs(one()), ago(60))
  assert.equal(leftAtMs(one()), ago(60))
  assert.equal(finishedAtMs(step('B1', 'closed', {}, [line(50, 'Lead', 'open → closed')])), ago(50))
  every(after, (free, why) => {
    assert.equal(doneAtOf(one(free)), ago(60), `doneAtOf: ${why}`)
    assert.equal(doneTimes({ ok: true, items: mapOf(one(free)) }, '').get('B1').at, ago(60), `doneTimes: ${why}`)
    assert.equal(finishedAtMs(one(free)), ago(60), `finishedAtMs: ${why}`)
    assert.equal(leftAtMs(one(free)), ago(60), `leftAtMs: ${why}`)
  })
})

test('20. a step reopened since a Send: its own move out of a finished state; "tests done → review" in a checkpoint is none', () => {
  const reopened = (...history) => isReopenedSince(step('B1', 'in progress', {}, [line(90, 'Lead', 'review → done'), ...history]), ago(60))
  assert.equal(reopened(line(30, 'Lead', 'done → in progress')), true)
  assert.equal(reopened(line(30, 'Lead', 'dropped → refined (the person\'s word)')), true)
  assert.equal(reopened(line(30, 'Lead', 'done → dropped')), false, 'still finished')
  every(freeLines(['done → in progress', 'tests done → review', 'dropped → refined'], 30, 'Digger', ['the why of a move']), (free, why) => assert.equal(reopened(free), false, why))
})

test('21. the clock of a changed model or effort starts at the newest refine: its round words or a move to refined, never a quote', () => {
  const refined = (...history) => refinedAtOf(step('B1', 'refined', {}, [line(120, 'Advisor', 'refined, round 1'), ...history]), ago(200))
  assert.equal(refined(), ago(120))
  assert.equal(refined(line(60, 'Advisor', 'refined is ready (from the how of G1)')), ago(60))
  assert.equal(refined(line(50, 'server', 'review → refined (given back by the board: Digger did not resume it (asked 11:00))')), ago(50))
  every(freeLines(['refined, round 2', 'refined is ready', '→ refined', 'review → refined'], 30, 'Digger', ['the why of a move']), (free, why) => assert.equal(refined(free), ago(120), why))
})

test('22. a fix round is nearly finished by its root\'s failed check that made it, or by a Send back; never a quote of either', () => {
  const fix = (history = []) => step('B2', 'refined', { 'Fix of': 'B1' }, history)
  const near = (rootHistory, fixHistory = []) => isNearlyFinished(fix(fixHistory), mapOf(step('B1', 'review', { Owner: 'Digger' }, rootHistory), fix(fixHistory)))
  const failed = 'result check failed: 1 of 2 points pass; fix B2 for Digger'
  const sendBack = 'made by your Send back in Q5, open: the partner refines it from your words'
  assert.equal(near([line(60, 'Checker', failed)]), true)
  assert.equal(near([line(60, 'Checker', 'result check failed: 1 of 2 points pass, score 60 of 75; fix B2 for Digger')]), true)
  assert.equal(near([line(60, 'Checker', 'result check failed: 1 of 2 points pass; fix B3 for Digger')]), false, 'another fix')
  assert.equal(near([], [line(60, 'person', sendBack)]), true)
  assert.equal(near([], [line(60, 'person', "made by your partner's Send back in Q5, open: the partner refines it from the words")]), true)
  every(freeLines([failed, 'result check failed: x; fix B2'], 30, 'Digger'), (free, why) => assert.equal(near([free]), false, why))
  every(freeLines([sendBack, 'made by Lead after the Send back'], 30, 'Digger'), (free, why) => assert.equal(near([], [free]), false, why))
})

test('23. the steps a step follows: its own unblock lines (a chat\'s, the board\'s), never one quoted', () => {
  const blocker = step('B1', 'review', { Owner: 'Lead' }, [line(10, 'Lead', 'in progress → review')])
  const follow = (...history) => followUpOf(step('B2', 'refined', {}, history), mapOf(blocker), { now: ago(0), followUpMs: 60 * MIN })?.worker ?? null
  assert.equal(follow(line(30, 'server', 'no longer blocked by B1: done')), 'Lead')
  assert.equal(follow(line(30, 'Digger', 'no longer blocked by B1')), 'Lead')
  assert.deepEqual(unblockedOf(step('B2', 'refined', {}, [line(30, 'server', 'no longer blocked by B1: done')])), { id: 'B1', at: ago(30) })
  every(freeLines(['no longer blocked by B1', ': no longer blocked by B1', 'no longer waits for: B1'], 30, 'Digger', ['a hold that is over']), (free, why) => {
    assert.equal(follow(free), null, `followUpOf: ${why}`)
    assert.equal(unblockedOf(step('B2', 'refined', {}, [free])), undefined, `unblockedOf: ${why}`)
  })
})

test('24. a refine sent back to the Advisor: the board\'s own line, never a quote or the same words by a chat', () => {
  const words = `${SENT_BACK}: ${REFINE_BACK_WORDS}`
  assert.equal(sentBackAt(step('B1', 'refined', {}, [line(30, 'server', words)])), ago(30))
  assert.equal(sentBackAt(step('B1', 'refined', {}, [line(30, 'Advisor', words)])), Number.NaN)
  every(freeLines([words, SENT_BACK], 20, 'Digger'), (free, why) => assert.equal(sentBackAt(step('B1', 'refined', {}, [free])), Number.NaN, why))
})

// ---- 28: the page's status line, 30: the migration's line ----

const PUBLIC = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'public')
const script = await readFile(join(PUBLIC, 'board.js'), 'utf8')
const cut = name => script.slice(script.indexOf(`// ${name}:start`), script.indexOf(`// ${name}:end`))
const page = {}
vm.runInNewContext(`${cut('item')}\n${cut('story')}\nObject.assign(this, { stepStatus })`, page)

test('28. the page says "given back" exactly for the lines holderTimers.mjs reads as a give-back (not a put-down)', () => {
  const lines = [
    ...['taken', 'in progress', 'waiting on you', 'review'].flatMap(from => [
      line(30, 'server', `${from} → refined (given back by the board: Digger did not resume it (asked 11:00))`),
      line(30, 'server', `${from} → refined (given back by the board: Digger left the list of chats)`),
      line(30, 'server', `${from} → refined (given back by the board: Digger put it down (waits for B4))`),
    ]),
    line(30, 'server', 'queued → refined (given back by the board: Digger did not resume it (asked 11:00))'),
    line(30, 'Digger', 'in progress → refined (given back by the board: Digger did not resume it (asked 11:00))'),
    line(30, 'server', 'landed abcdef12 by Lead at 10:30: no longer waits on chat 1 (given back by the board: Digger did not resume it, since 2026-12-09 09:05)'),
    line(30, 'server', 'Digger renamed to Lead (same chat)'),
    ...freeLines(['given back by the board: Digger did not resume it (asked 11:00)', 'given back by the board: Digger left the list of chats'], 30, 'Digger').map(one => one.line),
  ]
  for (const one of lines) {
    const back = givenBackLine(one)
    const says = page.stepStatus({ history: [one.replace(/^-\s+/, '')], owner: null, state: 'refined' }).includes('given back')
    assert.equal(says, back !== null && back.putDown !== true, one)
  }
})

test('30. the migration\'s own line is carried once, at the top; a checkpoint that ends in its words is a line like any other', () => {
  const real = line(300, 'server', 'migrated from the backlog')
  const free = line(30, 'Digger', 'checkpoint none · back to it, server: migrated from the backlog')
  const before = `Id: B1\nKind: step\nTitle: Step B1\nState: refined\nSince: 2026-12-09 07:00\n\n## History\n${line(200, 'Lead', 'new → refined')}\n`
  const got = carried(step('B1', 'refined', {}, [real, free]), before, ago(0)).sections.get('History')
  assert.deepEqual(got, [real, line(200, 'Lead', 'new → refined'), free])
})

// ---- refineGate.mjs: the one round rule, and a return to the ready list ----

test('refineGate asks the one round rule: a round written, a round with its number and a return answer as reportLines.mjs does', () => {
  const lines = [
    line(5, 'Advisor', 'refined, round 2'), line(5, 'Advisor', 'refined is ready'), line(5, 'Advisor', 'refined is ready (from the how of G1)'),
    line(5, 'Advisor', 'refined, round 2 '), line(5, 'server', 'review → refined (given back by the board: x)'), line(5, 'server', 'new → refined'),
    line(5, 'server', 'queued → refined (taken back from Digger: did not take it in its turn)'), line(5, 'Digger', 'in progress → refined, then x'),
    ...freeLines(['refined, round 2', 'refined is ready', 'in progress → refined'], 5).map(one => one.line),
  ]
  for (const one of lines) {
    const bare = one.replace(/^-\s+/, '')
    assert.equal(isWritten(bare), isRoundWritten(one), `written: ${one}`)
    assert.equal(isRound(bare), roundOf(one)?.why === null && roundOf(one)?.round !== null, `round: ${one}`)
    assert.equal(isWritten(one), isWritten(bare), `with or without the dash: ${one}`)
  }
  assert.equal(isReturned('2026-12-09 10:00 server: review → refined (given back by the board: x)'), true)
  for (const words of ['new → refined', 'queued → refined (taken back from x)', 'in progress → refined, then x', 'checkpoint none · in progress → refined']) assert.equal(isReturned(`2026-12-09 10:00 Digger: ${words}`), false, words)
})

test('refineGate: a round only just written holds the word; a checkpoint that ends in the round\'s words does not', () => {
  const until = (...history) => justWrittenUntil({ item: { history: history.map(one => one.replace(/^-\s+/, '')) } })
  assert.equal(until(line(2, 'Advisor', 'refined, round 2')), minuteMs(2) + MIN - 1 + 5 * MIN)
  every(freeLines(['refined, round 2'], 2, 'Advisor'), (free, why) => assert.equal(until(free), null, why))
  // A return after the round ends the wait; a quoted one does not.
  assert.equal(until(line(3, 'Advisor', 'refined, round 2'), line(2, 'server', 'review → refined (given back by the board: Digger did not resume it (asked 11:00))')), null)
  every(freeLines(['review → refined'], 2, 'Digger', ['the why of a move']), (free, why) => assert.notEqual(until(line(3, 'Advisor', 'refined, round 2'), free), null, why))
})

// ---- resultCheck.mjs: the board's own check lines by their writer ----

test('the board\'s own check of a report counts only by "server": a person\'s verdict or a chat\'s rename that starts so is none', () => {
  const review = (...history) => step('B1', 'review', { Owner: 'Digger' }, [line(60, 'Digger', 'in progress → review'), ...history])
  assert.equal(failedCheckOf(review(line(50, 'server', 'check failed: back: the branch b1 is still there')))?.back !== undefined, true)
  for (const who of ['person', 'Lead', 'Digger']) {
    assert.equal(failedCheckOf(review(line(50, who, 'check failed: back: the branch b1 is still there renamed to Other'))), null, who)
    assert.equal(gitCheckPassed(review(line(50, 'server', 'check failed: x'), line(40, who, 'check passed: merged'))), false, who)
  }
  assert.equal(gitCheckPassed(review(line(50, 'server', 'check failed: x'), line(40, 'server', 'check passed: merged'))), true)
})

// Chat 1's early core review, 3: each reader of the board's own check lines has its own case (a line by another writer that starts so).
const inReview = (...history) => step('B1', 'review', { Owner: 'Digger' }, [line(70, 'Digger', 'in progress → review'), ...history])
for (const who of ['person', 'Lead']) {
  test(`board-check readers, ${who}: boardCheckPending reads only the board's "check pending"`, () => {
    assert.equal(boardCheckPending(inReview(line(60, 'server', 'check pending'))), true)
    assert.equal(boardCheckPending(inReview(line(60, 'server', 'check passed: merged'), line(50, who, 'check pending'))), false)
  })
  test(`board-check readers, ${who}: boardWarningsOf reads only the board's "check passed with warnings"`, () => {
    assert.equal(boardWarningsOf(inReview(line(60, 'server', 'check passed with warnings: merged | warnings: w'))), 'w')
    assert.equal(boardWarningsOf(inReview(line(60, 'server', 'check passed: merged'), line(50, who, 'check passed with warnings: merged | warnings: w'))), null)
  })
  test(`board-check readers, ${who}: gitCheckAtMs reads only the board's "check passed"`, () => {
    assert.equal(gitCheckAtMs(inReview(line(60, 'server', 'check passed: merged'), line(50, who, 'check passed: merged'))), ago(60))
  })
  test(`board-check readers, ${who}: backStandOf reads only the board's check lines`, () => {
    assert.equal(backStandOf(inReview(line(60, 'server', 'check failed: back: the branch b1 is still there'), line(50, who, 'check pending')))?.kind, 'back')
  })
  test(`board-check readers, ${who}: endsRerun counts from the board's newest check line`, () => {
    assert.equal(endsRerun(inReview(line(60, 'server', 'check failed: back: x'), line(55, 'server', AGAIN_START), line(50, who, 'check pending'))), true)
  })
  test(`board-check readers, ${who}: the owed record is only the board's "owes a result check"`, () => {
    assert.equal(isOwesRecorded(inReview(line(60, 'server', 'owes a result check: 3 agreed points'))), true)
    assert.equal(isOwesRecorded(inReview(line(60, who, 'owes a result check: 3 agreed points'))), false)
  })
}

test('the line\'s leftover check: a move out of the line after the newest move into it, never a go\'s words or a why that quote one', () => {
  const into = line(60, 'Digger', 'review → in line')
  assert.equal(leftLineByHistory([into]), false)
  assert.equal(leftLineByHistory([into, line(30, 'server', 'in line → refined (returned: the gate failed)')]), true)
  assert.equal(leftLineByHistory([into, line(30, 'server', 'in line → review (landed abc)')]), true)
  assert.equal(leftLineByHistory([into, line(30, 'Digger', inLineWords('2026-12-09 11:00', 'go for B12: in line → review', 1))]), false, 'a go text')
  every(freeLines(['in line → review', 'in line → refined'], 30, 'Digger', ['the why of a move']), (free, why) => assert.equal(leftLineByHistory([into, free]), false, why))
  every(freeLines(['review → in line'], 20, 'Digger', ['the why of a move']), (free, why) => assert.equal(leftLineByHistory([into, line(30, 'server', 'in line → refined (x)'), free]), true, why))
})

test('one rule for a take from the queue and for a move to done: queuedTakeOf and doneMoveAt, also from states of several words', () => {
  assert.deepEqual(queuedTakeOf(line(30, 'Digger', 'queued → taken')), { at: line(30, 'x', 'y').slice(2, 18), who: 'Digger' })
  assert.deepEqual(queuedTakeOf(line(30, 'server', 'queued → taken (for Digger)'))?.who, 'Digger')
  assert.equal(queuedTakeOf(line(30, 'Digger', 'queued → taken, then more')), null)
  assert.equal(queuedTakeOf(line(30, 'Digger', 'refined → taken')), null)
  every(freeLines(['queued → taken', ': queued → in progress'], 30, 'Digger'), (free, why) => assert.equal(queuedTakeOf(free), null, why))
  assert.equal(doneMoveAt(line(30, 'Lead', 'in progress → done')), line(30, 'x', 'y').slice(2, 18))
  assert.equal(doneMoveAt(line(30, 'Lead', 'review → done (its fix B3 passed)')), line(30, 'x', 'y').slice(2, 18))
  every(freeLines(['review → done', '→ done'], 30, 'Digger', ['the why of a move']), (free, why) => assert.equal(doneMoveAt(free), null, why))
})

test('the readers of a take from the queue and of a move to done: the holder timers, the finished steps and an incident\'s fix', () => {
  const taken = step('B1', 'in progress', { Owner: 'Digger' }, [line(60, 'Digger', 'queued → taken')])
  assert.equal(lastTakenAt(taken), ago(60))
  // The old copy (TAKE_LINE) read the take's words from their start but took any words after the new state.
  assert.equal(lastTakenAt(step('B1', 'in progress', { Owner: 'Digger' }, [line(60, 'Digger', 'queued → taken'), line(30, 'Digger', 'queued → taken, then a plan')])), ago(60))
  every(freeLines(['queued → taken'], 30, 'Digger'), (free, why) => assert.equal(lastTakenAt(step('B1', 'in progress', { Owner: 'Digger' }, [line(60, 'Digger', 'queued → taken'), free])), ago(60), why))
  const done = (...more) => step('B1', 'done', { Owner: 'Digger' }, [line(60, 'Lead', 'in progress → done'), ...more])
  assert.deepEqual(doneSteps([done()]).map(one => one.at), [ago(60)])
  every(freeLines(['review → done', '→ done'], 30, 'Digger', ['the why of a move']), (free, why) => assert.deepEqual(doneSteps([done(free)]).map(one => one.at), [ago(60)], why))
})

test('an incident\'s fix went done by its own move to done, also from a state of several words; never by free words after it', () => {
  const incident = item({ Id: 'X1', Kind: 'incident', Title: 'x', State: 'open', Key: 'k', Fix: 'B2', Since: '2026-12-09 07:00' })
  const fixedAt = (...history) => fixedAtOf({ items: mapOf(incident, step('B2', 'done', { Owner: 'Digger' }, history)) }, 'k')
  assert.equal(fixedAt(line(60, 'Lead', 'in progress → done')), ago(60) + MIN - 1)
  every(freeLines(['review → done', '→ done'], 30, 'Digger', ['the why of a move']), (free, why) => assert.equal(fixedAt(line(60, 'Lead', 'in progress → done'), free), ago(60) + MIN - 1, why))
})
