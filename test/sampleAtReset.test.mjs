// B1869 (F158, 2026-12-10): the 5-hour window reset at 13:20:00Z; the Claude app wrote one usage sample 434 ms later with the card's old
// figure (fh 100, sd 83), then nothing while idle. A sample names no reset, and the last reading named 13:20:00, 434 ms BEFORE the sample,
// so the sample's window ran to at + 5 h: the limit stood full, the board typed the stop word to five workers at 13:24:18 and stopped
// hand-outs, and without a later lookup it would have stood until 18:20. Now a figure that names no reset of its own, taken less than
// RESET_SETTLE_MS after a reset named by a reading of the same account, belongs to the window that ended at that reset (limits.mjs endOf).
// The same for the week. Made-up accounts and chats only.

import assert from 'node:assert/strict'
import test from 'node:test'

import { RESET_SETTLE_MS, SETTLE_MS, keptReadings, limitsOf } from '../src/limits.mjs'
import { fiveHourStopDue } from '../src/say.mjs'

const SEC = 1000
const MIN = 60 * SEC
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const R = Date.UTC(2026, 11, 10, 13, 20)
const WEEK_R = Date.UTC(2026, 11, 7, 8, 0)
const A = 'acct-a'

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
  const other = { ...named, account: 'acct-b' }
  const limits = limitsOf({ samples: [stale], readings: [other], stops: [], seen: seenA(now), now })
  assert.equal(limits.fiveHour.level, 'full')
})

test('a board restart: the kept readings still hold the reading that named the reset, and the sample\'s window still ends there', () => {
  const now = R + 258_331
  const kept = keptReadings({ readings: [named], samples: [stale], stops: [], seen: seenA(now), now })
  assert.ok(kept.some(one => one.fiveHour?.resetsAt === R && one.account === A), 'the reading that named the reset is kept')
  const limits = limitsOf({ readings: kept, stops: [], seen: seenA(now), now })
  assert.equal(limits.fiveHour.level, 'ok')
  assert.equal(limits.fiveHour.resetAt, R)
})
