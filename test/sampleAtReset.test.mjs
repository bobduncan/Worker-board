// B1869 (F158, 2026-12-10): the 5-hour window reset at 13:20:00Z; the Claude app wrote one usage sample 434 ms later with the card's old
// figure (fh 100, sd 83), then nothing while idle. A sample names no reset, and the last reading named 13:20:00, 434 ms BEFORE the sample,
// so the sample's window ran to at + 5 h: the limit stood full, the board typed the stop word to five workers at 13:24:18 and stopped
// hand-outs, and without a later lookup it would have stood until 18:20. Now a figure that names no reset of its own, taken less than
// RESET_SETTLE_MS after a reset named by a reading of the same account, belongs to the window that ended at that reset (limits.mjs endOf).
// The same for the week. Made-up accounts and chats only.

import assert from 'node:assert/strict'
import test from 'node:test'

import { RESET_SETTLE_MS, SETTLE_MS, keptReadings, keptReadingsOf, limitsOf } from '../src/limits.mjs'
import { fiveHourStopDue, weekStopDue } from '../src/say.mjs'

const SEC = 1000
const MIN = 60 * SEC
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const R = Date.UTC(2026, 11, 10, 13, 20)
const WEEK_R = Date.UTC(2026, 11, 7, 8, 0)
// Accounts as the kept file holds them: short hex keys (keptReadingsOf drops anything else).
const A = 'a1b2c3d4e5f6'
const B = 'b6f5e4d3c2a1'

/** The board saw the app on account A from 3 h before the reset until `now`. */
const seenA = now => ({ app: A, from: R - 3 * HOUR, at: now })
/** The reading of 13:14:43 that named the 13:20 reset: full, on account A. */
const named = { at: R - (5 * MIN + 17 * SEC), fiveHour: { used: 100, resetsAt: R }, week: { used: 83, resetsAt: WEEK_R + 7 * DAY }, account: A }
/** The app's sample, 434 ms after the reset, with the card's old figures. */
const stale = { at: R + 434, fiveHour: 100, week: 83 }

const the1420Case = now => limitsOf({ samples: [stale], readings: [named], stops: [], seen: seenA(now), now })

test('the settle time after a reset is a few seconds, its own name beside the account settle of one minute', () => {
  assert.equal(RESET_SETTLE_MS, 5 * SEC)
  assert.equal(SETTLE_MS, MIN)
})

test('F158: a sample 434 ms after the reset counts for the window that ended there: at the stop word\'s time the limit is not full', () => {
  const limits = the1420Case(R + 258_331)
  assert.equal(limits.fiveHour.level, 'ok')
  assert.equal(limits.fiveHour.used, null)
  assert.equal(limits.fiveHour.resetAt, R)
})

test('F158 with no lookup at all: ten minutes after the reset the stale sample still keeps nothing full', () => {
  const limits = the1420Case(R + 10 * MIN)
  assert.equal(limits.fiveHour.level, 'ok')
  assert.equal(limits.fiveHour.resetAt, R)
})

test('F158: no 5-hour stop word for a working worker on an open step', () => {
  const now = R + 258_331
  const state = {
    restart: { main: 'Main' },
    chats: [{ name: 'Main', isMain: true, state: 'working' }, { name: 'Worker 1', isMain: false, isLeftover: false, state: 'working', isRunning: true, storeSteps: [{ id: 'B1', title: 'A step', state: 'in progress' }] }],
    limits: the1420Case(now),
    pause: { state: 'running', since: now - 5 * HOUR },
  }
  assert.deepEqual(fiveHourStopDue(state, []), [])
  // The control: the same board with the sample a minute later (a real full figure of the new window) says the word.
  assert.equal(fiveHourStopDue({ ...state, limits: limitsOf({ samples: [{ ...stale, at: R + MIN }], readings: [named], stops: [], seen: seenA(now), now }) }, []).length, 1)
})

test('the week: a 99% sample 434 ms after the week\'s reset counts for the week that ended there', () => {
  const now = WEEK_R + 10 * MIN
  const reading = { at: WEEK_R - HOUR, fiveHour: null, week: { used: 99, resetsAt: WEEK_R }, account: A }
  const seen = { app: A, from: WEEK_R - DAY, at: now }
  const limits = limitsOf({ samples: [{ at: WEEK_R + 434, fiveHour: null, week: 99 }], readings: [reading], stops: [], seen, now })
  assert.equal(limits.week.level, 'ok')
  assert.equal(limits.week.resetAt, WEEK_R)
  // The control: the same sample after the settle time is the new week's figure, full.
  assert.equal(limitsOf({ samples: [{ at: WEEK_R + RESET_SETTLE_MS, fiveHour: null, week: 99 }], readings: [reading], stops: [], seen, now }).week.level, 'full')
})

test('a sample of 100 taken after the settle time is a real full window and still counts full', () => {
  const now = R + 10 * MIN
  for (const after of [RESET_SETTLE_MS, RESET_SETTLE_MS + 1, MIN]) {
    const limits = limitsOf({ samples: [{ ...stale, at: R + after }], readings: [named], stops: [], seen: seenA(now), now })
    assert.equal(limits.fiveHour.level, 'full', `a sample ${after} ms after the reset`)
  }
  // Just inside the settle time it is the old window's.
  const inside = limitsOf({ samples: [{ ...stale, at: R + RESET_SETTLE_MS - 1 }], readings: [named], stops: [], seen: seenA(now), now })
  assert.equal(inside.fiveHour.level, 'ok')
})

test('only a reset named for the same account: one named by another account leaves the sample its own window', () => {
  const now = R + 10 * MIN
  const other = { ...named, account: B }
  const limits = limitsOf({ samples: [stale], readings: [other], stops: [], seen: seenA(now), now })
  assert.equal(limits.fiveHour.level, 'full')
})

/** A board with one working worker on an open step, at these limits. */
const boardAt = (limits, now) => ({
  restart: { main: 'Main' },
  chats: [{ name: 'Main', isMain: true, state: 'working' }, { name: 'Worker 1', isMain: false, isLeftover: false, state: 'working', isRunning: true, storeSteps: [{ id: 'B1', title: 'A step', state: 'in progress' }] }],
  limits,
  pause: { state: 'running', since: now - 5 * HOUR },
})

test('chat 1\'s review, finding 1: in the first minute after the reset the sample has no account yet; the account the board sees stands in', () => {
  for (const after of [2 * SEC, 30 * SEC, 59 * SEC]) {
    const now = R + after
    const limits = the1420Case(now)
    assert.equal(limits.fiveHour.level, 'ok', `5-hour at R+${after / SEC} s`)
    assert.deepEqual(fiveHourStopDue(boardAt(limits, now), []), [], `no 5-hour word at R+${after / SEC} s`)
    // A stale 97% (under 100, over the line) turns no warn into full either.
    const ninetySeven = limitsOf({ samples: [{ ...stale, fiveHour: 97 }], readings: [{ ...named, fiveHour: { used: 90, resetsAt: R } }], stops: [], seen: seenA(now), now })
    assert.notEqual(ninetySeven.fiveHour.level, 'full', `97% at R+${after / SEC} s`)
  }
  // The board saw the app on another account then: no match, the sample keeps its own window.
  const now = R + 30 * SEC
  const onB = limitsOf({ samples: [stale], readings: [named], stops: [], seen: { app: B, from: R - 3 * HOUR, at: now }, now })
  assert.equal(onB.fiveHour.level, 'full')
})

test('chat 1\'s review, finding 1: the week in its first minute, with no week stop word', () => {
  const seen = now => ({ app: A, from: WEEK_R - DAY, at: now })
  const reading = { at: WEEK_R - HOUR, fiveHour: null, week: { used: 99, resetsAt: WEEK_R }, account: A }
  for (const after of [2 * SEC, 30 * SEC, 59 * SEC]) {
    const now = WEEK_R + after
    const limits = limitsOf({ samples: [{ at: WEEK_R + 434, fiveHour: null, week: 99 }], readings: [reading], stops: [], seen: seen(now), now })
    assert.equal(limits.week.level, 'ok', `week at R+${after / SEC} s`)
    assert.deepEqual(weekStopDue(boardAt(limits, now), []), [], `no week word at R+${after / SEC} s`)
  }
})

/** The kept file written at `keptAt` and read back after a board restart (JSON, keptReadingsOf). */
const restart = keptAt => keptReadingsOf(JSON.parse(JSON.stringify(keptReadings({ readings: [named], samples: [stale], stops: [], seen: seenA(keptAt), now: keptAt }))))

test('a board restart: the kept file still holds the reading that named the reset, and the sample\'s window still ends there', () => {
  const kept = restart(R + 258_331)
  assert.ok(kept.some(one => one.fiveHour?.resetsAt === R && one.account === A), 'the reading that named the reset is kept with its account')
  // After the restart the board sees the app anew (from the restart); the app's file still holds the stale sample.
  const now = R + 2 * HOUR
  const seen = { app: A, from: now - 30 * SEC, at: now }
  const limits = limitsOf({ samples: [stale], readings: kept, stops: [], seen, now })
  assert.equal(limits.fiveHour.level, 'ok')
  assert.equal(limits.fiveHour.resetAt, R)
})

test('chat 1\'s review, finding 1: a board restart inside the first minute keeps the account the board saw with the sample', () => {
  const kept = restart(R + 20 * SEC)
  assert.ok(kept.some(one => one.bySample === true && one.seenAs === A), 'the sample is kept with the account the board saw')
  const now = R + 2 * HOUR
  const limits = limitsOf({ samples: [stale], readings: kept, stops: [], seen: { app: A, from: now - 30 * SEC, at: now }, now })
  assert.equal(limits.fiveHour.level, 'ok')
  assert.deepEqual(fiveHourStopDue(boardAt(limits, now), []), [])
})

test('chat 1\'s review, finding 3: the settle window\'s lower edge', () => {
  // A sample exactly at the reset belongs to the window that ended there.
  const now = R + 10 * MIN
  assert.equal(limitsOf({ samples: [{ ...stale, at: R }], readings: [named], stops: [], seen: seenA(now), now }).fiveHour.level, 'ok')
  // A reset named after the sample's own window (read 6 h later) never pulls the sample into it: the sample's window still ends 5 h after it.
  const S = R + 434
  const later = { at: S + 6 * HOUR, fiveHour: { used: 96, resetsAt: S + 6 * HOUR + 8 * MIN }, week: null, account: A }
  const atLater = S + 6 * HOUR + MIN
  const limits = limitsOf({ samples: [{ at: S, fiveHour: 100, week: null }], readings: [later], stops: [], seen: { app: A, from: R - 3 * HOUR, at: atLater }, now: atLater })
  assert.equal(limits.fiveHour.level, 'warn')
  assert.equal(limits.fiveHour.used, 96)
})

test('chat 1\'s delta check, finding 1: the account read may be a few seconds older than the sample (seen.at = R-1 s at R+2 s)', () => {
  const now = R + 2 * SEC
  const seen = { app: A, from: R - 3 * HOUR, at: R - SEC }
  const limits = limitsOf({ samples: [stale], readings: [named], stops: [], seen, now })
  assert.equal(limits.fiveHour.level, 'ok')
  assert.deepEqual(fiveHourStopDue(boardAt(limits, now), []), [])
  const ninetySeven = limitsOf({ samples: [{ ...stale, fiveHour: 97 }], readings: [{ ...named, fiveHour: { used: 90, resetsAt: R } }], stops: [], seen, now })
  assert.notEqual(ninetySeven.fiveHour.level, 'full')
  const weekSeen = { app: A, from: WEEK_R - DAY, at: WEEK_R - SEC }
  const week = limitsOf({ samples: [{ at: WEEK_R + 434, fiveHour: null, week: 99 }], readings: [{ at: WEEK_R - HOUR, fiveHour: null, week: { used: 99, resetsAt: WEEK_R }, account: A }], stops: [], seen: weekSeen, now: WEEK_R + 2 * SEC })
  assert.equal(week.week.level, 'ok')
  assert.deepEqual(weekStopDue(boardAt(week, WEEK_R + 2 * SEC), []), [])
  // A restart after such a first build's kept write: the kept file carries the account the board saw.
  const kept = keptReadingsOf(JSON.parse(JSON.stringify(keptReadings({ readings: [named], samples: [stale], stops: [], seen, now }))))
  assert.ok(kept.some(one => one.bySample === true && one.seenAs === A))
  const later = R + 2 * HOUR
  const after = limitsOf({ samples: [stale], readings: kept, stops: [], seen: { app: A, from: later - 30 * SEC, at: later }, now: later })
  assert.equal(after.fiveHour.level, 'ok')
})

test('chat 1\'s delta check, finding 3: the app seen on the account only after the sample is no stand-in (nothing kept, a gap before)', () => {
  // No kept account for the sample, and the board saw the app on A only from after it: whose it is is unknown, so the stop stays.
  const now = R + 10 * MIN
  const limits = limitsOf({ samples: [stale], readings: [named], stops: [], seen: { app: A, from: R + MIN, at: now }, now })
  assert.equal(limits.fiveHour.level, 'full')
  // Seen on A from exactly the sample's time: the stand-in holds.
  assert.equal(limitsOf({ samples: [stale], readings: [named], stops: [], seen: { app: A, from: R + 434, at: R + 434 }, now }).fiveHour.level, 'ok')
})

test('chat 1\'s delta check, finding 2 (accepted, pinned): a switch to B within 5 s after A\'s reset, before the board reads it, tags B\'s sample as A\'s', () => {
  // The board last read A at R+1 s; the app is on B from R+2 s and writes B's 100% at R+3 s. Until B's next figure it counts as A's old window.
  const now = R + 4 * SEC
  const limits = limitsOf({ samples: [{ at: R + 3 * SEC, fiveHour: 100, week: 10 }], readings: [named], stops: [], seen: { app: A, from: R - 3 * HOUR, at: R + SEC }, now })
  assert.equal(limits.fiveHour.level, 'ok')
})
