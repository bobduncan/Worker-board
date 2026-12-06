// B1725 (chat 1, 2026-12-01: "5-hour limit 0% used, reset at 14:40" of 27 November, still shown days later): a limit's figure counts only
// for its own window and its own account. Before its window ends, only a clear, newer, low reading of the account in use (or of the
// stop's own account) ends a stop; if in doubt, the stop stays. The real functions, with limit-readings.json written and read back
// (JSON) between two looks, as the server keeps it. Made-up account ids only.

import assert from 'node:assert/strict'
import test from 'node:test'

import { accountKey, seenNext, SEEN_GAP_MS } from '../src/appAccount.mjs'
import { usageDue, USAGE_AGAIN_MS, USAGE_EVERY_MS } from '../src/hands.mjs'
import { KEEP_MS, keptReadings, keptReadingsOf, limitsOf, newestPerWindow, pauseLifted, readingAccount, readingOfAnswer, SETTLE_MS, usageSamples } from '../src/limits.mjs'

const MIN = 60_000
const H = 60 * MIN
const DAY = 24 * H
const T0 = Date.UTC(2026, 10, 27, 10, 0)
const at = minutes => T0 + minutes * MIN
const ID = { A: '0aaaaaaa-0000-4000-8000-00000000000a', B: '0bbbbbbb-0000-4000-8000-00000000000b' }
const KEY = { A: accountKey(ID.A), B: accountKey(ID.B) }

/** One answer of the app's tool for the limits, as its text (the 5-hour window, the week, and more windows as given). */
const answerText = ({ five = undefined, week = { used: 20, resetsAt: null }, more = [] } = {}) => JSON.stringify({
  plan: {
    windows: [
      ...(five === undefined ? [] : [{ label: '5-hour limit', percentUsed: five?.used, resetsAt: five?.resetsAt === null || five?.resetsAt === undefined ? null : new Date(five.resetsAt).toISOString() }]),
      ...(week === null ? [] : [{ label: 'Weekly · all models', percentUsed: week.used, resetsAt: week.resetsAt === null ? null : new Date(week.resetsAt).toISOString() }]),
      ...more,
    ],
  },
})
const five = (when, used, resetsAt = null) => readingOfAnswer(answerText({ five: { used, resetsAt } }), when)
const none = when => readingOfAnswer(answerText({}), when)

/**
 * The board over time, as the server keeps it: each look reads the app's account (`app`: 'A', 'B' or null when it cannot be read; `off`
 * a board stopped meanwhile), takes the answers given since, builds the limits, and writes the kept readings back (through JSON). The
 * board reads the account at least every minute: a look a few minutes after the last first looks at each minute between, on the
 * same account, unless `gap` (nothing was read meanwhile).
 */
function board({ stopAt = {} } = {}) {
  let kept = []
  let seen = null
  let last = null
  return {
    look(minute, { app = 'A', answers = [], samples = [], stops = [], off = false, gap = false } = {}) {
      if (!gap && !off && last !== null) for (let m = last + 1; m < minute; m += 1) this.look(m, { app, samples, stops, gap: true })
      last = minute
      const now = at(minute)
      if (off) {
        seen = null
        return null
      }
      seen = seenNext(seen, app === null ? null : ID[app], now)
      const readings = [...keptReadingsOf(JSON.parse(JSON.stringify(kept))), ...answers]
      const limits = limitsOf({ readings, samples, stops, seen, now, ...stopAt })
      kept = keptReadings({ readings, samples, stops, seen, now })
      return limits
    },
    restart() {
      seen = null
      last = null
    },
    file: () => JSON.stringify(kept),
    get seen() {
      return seen
    },
  }
}
/** Plays looks minute by minute from `from` to `to`; answers and the app's account by minute. Answers the minutes at which the 5-hour stop changes. */
function play(b, from, to, { app = () => 'A', answers = () => [], off = () => false, kind = 'fiveHour' } = {}) {
  const changes = []
  let last = null
  for (let m = from; m <= to; m += 1) {
    const limits = b.look(m, { app: app(m), answers: answers(m), off: off(m) })
    if (limits === null) continue
    const full = limits[kind]?.level === 'full'
    if (full !== last) changes.push(`${m}:${full ? 'stop' : 'go'}`)
    last = full
  }
  return changes
}
const every10 = (from, to, what) => m => (m >= from && m <= to && m % 10 === 0 ? [what(m)] : [])
const join = (...parts) => m => parts.flatMap(part => part(m))

// The readings themselves

test('an answer names no 5-hour limit only when it gives the week\'s figure and every window it names is a weekly one', () => {
  assert.equal(none(at(0)).isNone, true)
  assert.equal(readingOfAnswer(answerText({ more: [{ label: 'Weekly · Fable', percentUsed: 3, resetsAt: null }] }), at(0)).isNone, true)
  // A 5-hour window without a figure says nothing of it; so does a window the board does not know, or one with no name.
  assert.equal(readingOfAnswer(answerText({ five: { used: undefined } }), at(0)).isNone, undefined)
  assert.equal(readingOfAnswer(answerText({ more: [{ label: 'Daily · all models', percentUsed: 3 }] }), at(0)).isNone, undefined)
  assert.equal(readingOfAnswer(answerText({ more: [{ percentUsed: 3 }] }), at(0)).isNone, undefined)
  // Without the week's figure: no answer about the 5-hour limit at all.
  assert.equal(readingOfAnswer(answerText({ week: { used: undefined, resetsAt: null } }), at(0)), null)
  assert.equal(readingOfAnswer(answerText({ week: null }), at(0)), null)
  // An answer cut off is no reading.
  assert.equal(readingOfAnswer(answerText({}).slice(0, 40), at(0)), null)
  // A 5-hour figure is no "none".
  assert.equal(five(at(0), 40).isNone, undefined)
})

test('a sample of the app\'s file gives what it names, also only the week; it never says a limit is not there', () => {
  const text = '{"version":2,"samples":[{"t":100,"org":"o","u":{"fh":53,"sd":70}},{"t":200,"org":"o","u":{"sd":99}},{"t":300,"org":"o","u":{"fh":null,"sd":12}}]}'
  assert.deepEqual(usageSamples(text), [{ at: 100, fiveHour: 53, week: 70 }, { at: 200, fiveHour: null, week: 99 }, { at: 300, fiveHour: null, week: 12 }])
  const limits = limitsOf({ samples: usageSamples(text), now: 400 })
  assert.equal(limits.week.used, 12)
  assert.equal(limits.fiveHour.used, 53)
  assert.equal(limits.fiveHour.noneAt, undefined)
})

test('whose reading it is: the app on one account from a minute before it until a minute after, without a gap', () => {
  let seen = seenNext(null, ID.A, at(0))
  assert.equal(readingAccount(at(1), null, seen), null, 'not yet seen a minute after')
  seen = seenNext(seen, ID.A, at(1))
  seen = seenNext(seen, ID.A, at(2))
  assert.equal(readingAccount(at(1), null, seen), KEY.A)
  assert.equal(readingAccount(at(0) + SETTLE_MS - 1, null, seen), null, 'less than a minute after the board first saw the account')
  assert.equal(readingAccount(at(1) + 1, null, seen), null, 'less than a minute before the last read')
  // A kept account stays.
  assert.equal(readingAccount(at(1), KEY.B, seen), KEY.B)
  // A gap of over a minute, another account or a board start begin anew.
  assert.deepEqual(seenNext(seen, ID.A, at(2) + SEEN_GAP_MS + 1).from, at(2) + SEEN_GAP_MS + 1)
  assert.deepEqual(seenNext(seen, ID.A, at(2) + SEEN_GAP_MS).from, at(0))
  assert.deepEqual(seenNext(seen, ID.B, at(3)), { app: KEY.B, from: at(3), at: at(3), ever: true })
  assert.deepEqual(seenNext(null, ID.A, at(3)), { app: KEY.A, from: at(3), at: at(3), ever: true })
  // Finding 3: a read that finds none keeps the last account, unread, its last read time unmoved; before any account it knows nothing.
  assert.deepEqual(seenNext(seen, null, at(3)), { ...seen, unread: true })
  assert.deepEqual(seenNext(seenNext(seen, null, at(2) + 20_000), ID.A, at(2) + 50_000), { app: KEY.A, from: at(0), at: at(2) + 50_000, ever: true })
  assert.equal(seenNext(seenNext(seen, null, at(2) + 20_000), ID.A, at(3) + 30_000).from, at(3) + 30_000, 'failures for over a minute: a gap')
  assert.deepEqual(seenNext(null, null, at(3)), { app: null, from: null, at: null, ever: false })
  // The key is no id.
  assert.match(KEY.A, /^[0-9a-f]{12}$/)
  assert.notEqual(KEY.A, KEY.B)
})

// Point 1: a figure counts for its own window

test('a figure without a known reset counts for one window\'s length after it was read, then there is no reading', () => {
  for (const [kind, span] of [['fiveHour', 5 * H], ['week', 7 * DAY]]) {
    const reading = { at: at(0), fiveHour: kind === 'fiveHour' ? { used: 97, resetsAt: null } : null, week: kind === 'week' ? { used: 100, resetsAt: null } : null }
    const lookAt = now => limitsOf({ readings: [reading], now })[kind]
    assert.equal(lookAt(at(0) + span - MIN).level, 'full', `${kind}: a minute before its window can end`)
    const after = lookAt(at(0) + span + MIN)
    assert.deepEqual([after.level, after.used, after.resetAt, after.at], ['ok', null, at(0) + span, at(0) + span], `${kind}: a minute after`)
    assert.equal(lookAt(at(0) + 4 * DAY + 8 * DAY).level, 'ok')
  }
})

test('a known reset ends the figure; a reset older than the newest figure says nothing of it', () => {
  const lookAt = now => limitsOf({ readings: [five(at(0), 97, at(120))], now }).fiveHour
  assert.equal(lookAt(at(109)).level, 'full')
  assert.equal(lookAt(at(119)).level, 'warn', 'B758: under 10 minutes before its reset')
  assert.deepEqual([lookAt(at(121)).used, lookAt(at(121)).resetAt], [null, at(120)])
  // A figure after a reset that passed: its own window, reset not known (a window's length).
  const later = limitsOf({ readings: [five(at(0), 40, at(120)), { at: at(130), fiveHour: { used: 97, resetsAt: null }, week: null }], now: at(131) }).fiveHour
  assert.deepEqual([later.level, later.resetsAt], ['full', null])
  assert.equal(limitsOf({ readings: [five(at(0), 40, at(120)), { at: at(130), fiveHour: { used: 97, resetsAt: null }, week: null }], now: at(130) + 5 * H + MIN }).fiveHour.used, null)
  // A sample in a window whose reset a lookup named: that reset ends it (one account).
  const sampled = limitsOf({ readings: [five(at(0), 50, at(120))], samples: [{ at: at(100), fiveHour: 97, week: 10 }], now: at(101) }).fiveHour
  assert.deepEqual([sampled.level, sampled.resetsAt], ['full', at(120)])
})

test('the 5-hour stop at a known reset under 10 minutes away holds only at 100 (B758 stays)', () => {
  assert.equal(limitsOf({ readings: [five(at(0), 97, at(60))], now: at(51) }).fiveHour.level, 'warn')
  assert.equal(limitsOf({ readings: [five(at(0), 97, at(60))], now: at(49) }).fiveHour.level, 'full')
  assert.equal(limitsOf({ readings: [five(at(0), 100, at(60))], now: at(55) }).fiveHour.level, 'full')
  // Unknown reset: far, so it holds.
  assert.equal(limitsOf({ readings: [five(at(0), 96)], now: at(290) }).fiveHour.level, 'full')
})

// Chat 1's cases (logs/old-limit-trial/oldlimit.mjs), each a minute before and after its end

test('97% whose reset nobody read: the work stops for one window, not for good; answers that name only the week end it sooner', () => {
  const lookAt = (now, more = []) => limitsOf({ samples: [{ at: at(0), fiveHour: 97, week: 40 }], readings: more, now }).fiveHour.level
  assert.equal(lookAt(at(299)), 'full')
  assert.equal(lookAt(at(301)), 'ok')
  assert.equal(lookAt(at(4 * 24 * 60)), 'ok')
  // No account known on this PC: every reading is the one account's, so an answer without the limit ends it at once.
  assert.equal(lookAt(at(31), [none(at(30))]), 'ok')
  // A chat the app stopped without naming a time: the same.
  const stopped = now => limitsOf({ stops: [{ at: at(0), limit: 'fiveHour', resetsAt: null }], now }).fiveHour.level
  assert.deepEqual([stopped(at(299)), stopped(at(301))], ['full', 'ok'])
})

test('after days without a 5-hour figure, one answer at 96% stops the work at once (the stop works again)', () => {
  const b = board()
  for (let m = 0; m <= 3 * 24 * 60; m += 10) b.look(m, { answers: [none(at(m))] })
  const back = b.look(3 * 24 * 60 + 11, { answers: [five(at(3 * 24 * 60 + 10), 96, at(3 * 24 * 60 + 200))] })
  assert.deepEqual([back.fiveHour.level, back.fiveHour.used], ['full', 96])
})

test('point 5: a day of answers without the limit, every 10 minutes: the limit\'s end stays at the FIRST one', () => {
  const b = board()
  b.look(0, { answers: [five(at(0), 53, at(200))] })
  const ends = new Set()
  for (let m = 10; m <= 24 * 60; m += 10) {
    const limits = b.look(m, { answers: [none(at(m))] })
    assert.equal(limits.fiveHour.used, null)
    ends.add(limits.fiveHour.resetAt)
  }
  // The first look (minute 10) knows the account only from minute 11 on: that answer is nobody's, but still the first such answer.
  assert.deepEqual([...ends], [at(10)])
  // Kept: A's newest answer without the limit, with the first one's time, and the one just taken (nobody's until a minute after it).
  const file = JSON.parse(b.file())
  assert.deepEqual(file.filter(one => one.isNone).map(one => [one.since, one.at, one.account ?? null]), [[at(10), at(24 * 60 - 10), KEY.A], [at(24 * 60), at(24 * 60), null]])
  assert.ok(file.length <= 6, b.file())
})

// Points 2 and 3: by account

test('the 11 stories (logs/old-limit-trial/byaccount.mjs), minute by minute', () => {
  const A97 = () => five(undefined, 97, at(180))
  const at97 = m => ({ ...A97(), at: at(m) })
  const answersOf = list => m => list(m).map(one => ({ ...one, at: one.at ?? at(m) }))
  const n = m => ({ ...none(at(m)) })
  const stories = {
    '1. A at 97%; at 60 to B, which has no such limit': [{ app: m => (m < 60 ? 'A' : 'B'), answers: answersOf(join(every10(5, 59, at97), every10(60, 240, n))) }, 240, ['0:go', '10:stop', '71:go']],
    '2. the same, and back to A at 100': [{ app: m => (m < 60 || m >= 100 ? 'A' : 'B'), answers: answersOf(join(every10(5, 59, at97), every10(60, 99, n), every10(105, 240, m => (m < 180 ? at97(m) : five(at(m), 3, at(480)))))) }, 240, ['0:go', '10:stop', '71:go', '100:stop', '170:go']],
    '3. one stray answer of B (5%) while the app writes the switch late': [{ app: m => (m === 31 ? 'B' : 'A'), answers: answersOf(join(every10(5, 29, at97), m => (m === 30 ? [five(at(30), 5, at(300))] : []))) }, 60, ['0:go', '10:stop']],
    '4. a late answer: asked at 20 (40%), handed in at 45, after 97% at 30': [{ app: () => 'A', answers: m => (m === 30 ? [at97(30)] : m === 45 ? [five(at(20), 40, at(180))] : []) }, 90, ['0:go', '30:stop']],
    '5. the board starts anew at 60; no lookups after': [{ app: () => 'A', answers: answersOf(every10(5, 49, at97)), off: m => m >= 50 && m < 60 }, 240, ['0:go', '10:stop', '170:go']],
    '6. the board off from 50 to 70, a switch to B meanwhile': [{ app: m => (m < 60 ? 'A' : 'B'), answers: answersOf(join(every10(5, 49, at97), every10(70, 240, n))), off: m => m >= 50 && m < 70 }, 240, ['0:go', '10:stop', '81:go']],
    '7. B named no limit long ago, then A at 97%, then B again without an answer': [{ app: m => (m < 25 || m >= 60 ? 'B' : 'A'), answers: answersOf(join(every10(0, 20, n), every10(30, 59, at97))) }, 240, ['0:go', '30:stop', '170:go']],
    '8. no account can ever be read: 97%, then 5%': [{ app: () => null, answers: m => (m === 10 ? [at97(10)] : m === 40 ? [five(at(40), 5, at(300))] : []) }, 120, ['0:go', '10:stop', '40:go']],
    '9. the account read until 30, then never: 97% at 10, 5% at 40': [{ app: m => (m < 30 ? 'A' : null), answers: m => (m === 10 ? [at97(10)] : m === 40 ? [five(at(40), 5, at(300))] : []) }, 240, ['0:go', '10:stop', '170:go']],
    '10. 5 November: 100% on A (reset not known), 91 min later B at 0%': [{ app: m => (m < 60 ? 'A' : 'B'), answers: m => (m === 10 ? [five(at(10), 100)] : m === 101 ? [five(at(101), 0)] : []) }, 240, ['0:go', '10:stop', '102:go']],
    '11. 27 November with 97%: A, then B without the limit, in the same minute': [{ app: m => (m < 60 ? 'A' : 'B'), answers: join(m => (m === 59 ? [at97(59), none(at(59) + 30_000)] : []), answersOf(every10(64, 120, n))) }, 120, ['0:go', '59:stop', '71:go']],
  }
  for (const [name, [story, minutes, expected]] of Object.entries(stories)) assert.deepEqual(play(board(), 0, minutes, story), expected, name)
})

test('each account keeps its own stop: back on A before its reset, the stop counts again at once, and A\'s reset counts only for A', () => {
  const b = board()
  for (let m = 0; m <= 5; m += 1) b.look(m)
  b.look(6, { answers: [five(at(5) - 30_000, 97, at(180))] })
  for (let m = 7; m <= 60; m += 1) b.look(m)
  assert.equal(b.look(61).fiveHour.level, 'full', 'A\'s figure became A\'s')
  for (let m = 62; m <= 70; m += 1) b.look(m, { app: 'B' })
  const onB = b.look(72, { app: 'B', answers: [five(at(72) - 10_000, 30)] })
  assert.equal(onB.fiveHour.level, 'full', 'B\'s answer is nobody\'s until a minute after it')
  const later = b.look(73, { app: 'B' })
  assert.deepEqual([later.fiveHour.level, later.fiveHour.used], ['ok', 30])
  // Back on A at 100: A's stop counts again at once; it ends at A's reset.
  assert.equal(b.look(100, { app: 'A' }).fiveHour.level, 'full')
  assert.equal(b.look(181, { app: 'A' }).fiveHour.level, 'ok')
  // B's 30% has no reset: A's reset (180) is not B's, so B's figure counts its own window's length.
  assert.equal(b.look(200, { app: 'B' }).fiveHour.used, 30)
})

test('the six real switches, in their real order (samples and answers in the same minute, the old one first), each way', () => {
  // 20 and 27 November: A's sample and B's answer without the limit in one minute, A first, at 97% (not 15 or 53%): it stops until B is read.
  for (const [first, second] of [['A', 'B'], ['B', 'A']]) {
    const b = board()
    for (let m = 0; m <= 30; m += 1) b.look(m, { app: first })
    b.look(31, { app: first, samples: [{ at: at(30), fiveHour: 97, week: 50 }] })
    assert.equal(b.look(32, { app: first, samples: [{ at: at(30), fiveHour: 97, week: 50 }] }).fiveHour.level, 'full')
    b.look(33, { app: second, answers: [none(at(33) + 1000)], samples: [{ at: at(30), fiveHour: 97, week: 50 }, { at: at(33) - 1000, fiveHour: 97, week: 50 }] })
    let m = 34
    for (; m < 60 && b.look(m, { app: second, answers: m % 2 === 0 ? [none(at(m))] : [] }).fiveHour.level === 'full'; m += 1);
    assert.ok(m >= 35 && m <= 36, `${first}→${second}: the stop ends a minute after the first answer of ${second} (${m})`)
    // Back: the stop is the first account's again.
    assert.equal(b.look(70, { app: first }).fiveHour.level, 'full', `back on ${first}`)
  }
  // 4 November: the week from 100% to 17% on the other account; 5 November: the 5 hours from 100% to 0% 91 min later, the week at 100%.
  const week = board()
  for (let m = 0; m <= 10; m += 1) week.look(m)
  week.look(11, { answers: [{ at: at(5), fiveHour: null, week: { used: 100, resetsAt: null } }] })
  assert.equal(week.look(12).week.level, 'full')
  for (let m = 13; m <= 20; m += 1) week.look(m, { app: 'B' })
  week.look(21, { app: 'B', answers: [{ at: at(21), fiveHour: null, week: { used: 17, resetsAt: null } }] })
  assert.equal(week.look(23, { app: 'B' }).week.level, 'ok')
  assert.equal(week.look(24, { app: 'A' }).week.level, 'full', 'A\'s week stays full')
  const nov5 = board()
  for (let m = 0; m <= 10; m += 1) nov5.look(m)
  nov5.look(11, { answers: [{ at: at(5), fiveHour: { used: 100, resetsAt: null }, week: { used: 60, resetsAt: null } }] })
  for (let m = 12; m <= 101; m += 1) nov5.look(m, { app: m < 60 ? 'A' : 'B', answers: m === 101 ? [{ at: at(101), fiveHour: { used: 0, resetsAt: null }, week: { used: 100, resetsAt: null } }] : [] })
  const after = nov5.look(103, { app: 'B' })
  assert.deepEqual([after.fiveHour.level, after.week.level], ['ok', 'full'], 'B\'s 5 hours are free, its week is full')
})

// Chat 1's guarantee: if in doubt, the stop stays

test('in doubt the stop stays: a failed, late, cut or partial answer, a new window name, a restart, a gap, an unreadable account', () => {
  const stopped = () => {
    const b = board()
    for (let m = 0; m <= 10; m += 1) b.look(m)
    b.look(11, { answers: [five(at(5), 97, at(280))] })
    for (let m = 12; m <= 20; m += 1) b.look(m)
    assert.equal(b.look(21).fiveHour.level, 'full')
    return b
  }
  const lateLow = stopped()
  assert.equal(lateLow.look(23, { answers: [five(at(4), 5, at(280))] }).fiveHour.level, 'full', 'asked before the stop')
  assert.equal(lateLow.look(25).fiveHour.level, 'full')
  for (const answer of [readingOfAnswer('{"plan":{"windows":[', at(22)), readingOfAnswer(answerText({ five: { used: undefined } }), at(22)), readingOfAnswer(answerText({ more: [{ label: 'Daily', percentUsed: 1 }] }), at(22))]) {
    const b = stopped()
    b.look(22, { answers: answer === null ? [] : [answer] })
    assert.equal(b.look(25).fiveHour.level, 'full', JSON.stringify(answer))
  }
  // A board restart, a gap and an account that cannot be read: a low answer meanwhile is nobody's.
  const restarted = stopped()
  restarted.restart()
  assert.equal(restarted.look(22, { answers: [five(at(22), 5, at(280))] }).fiveHour.level, 'full')
  assert.equal(restarted.look(23).fiveHour.level, 'full', 'seen only from 22: the answer at 22 is nobody\'s')
  const gap = stopped()
  gap.look(23, { answers: [five(at(22) + 30_000, 5, at(280))], gap: true })
  assert.equal(gap.look(25).fiveHour.level, 'full', 'no read between 21 and 23: a gap')
  const unread = stopped()
  for (let m = 22; m <= 30; m += 1) unread.look(m, { app: null, answers: m === 25 ? [five(at(25), 5, at(280))] : [] })
  assert.equal(unread.look(31, { app: null }).fiveHour.level, 'full')
  assert.equal(unread.look(281, { app: null }).fiveHour.level, 'ok', 'until the window\'s end')
  // A clear low answer of the account in use ends it, a minute after it.
  const clear = stopped()
  clear.look(22, { answers: [five(at(22), 5, at(280))] })
  assert.equal(clear.look(23).fiveHour.level, 'ok')
})

test('the person\'s own reset of the week ends its stop with the next clear reading', () => {
  const b = board()
  for (let m = 0; m <= 10; m += 1) b.look(m)
  b.look(11, { answers: [{ at: at(5), fiveHour: null, week: { used: 100, resetsAt: at(3 * 24 * 60) } }] })
  assert.equal(b.look(12).week.level, 'full')
  b.look(20, { answers: [{ at: at(20), fiveHour: null, week: { used: 0, resetsAt: at(7 * 24 * 60) } }] })
  assert.equal(b.look(21).week.level, 'ok')
  // The week never ends by an answer without the 5-hour limit.
  const c = board()
  for (let m = 0; m <= 10; m += 1) c.look(m)
  c.look(11, { answers: [{ at: at(5), fiveHour: null, week: { used: 100, resetsAt: null } }] })
  c.look(20, { answers: [{ ...none(at(20)), week: null }] })
  assert.equal(c.look(25).week.level, 'full')
})

// Point 7, point 8: the app's stop of a chat and a worker's own pause

test('the app\'s stop of a chat: a clear figure over the line keeps it, a clear low one ends it, another account\'s only while in use', () => {
  const seenA = { app: KEY.A, from: at(0), at: at(100) }
  const stop = { at: at(10), limit: 'fiveHour', resetsAt: null }
  const lifted = (readings, seen = seenA, now = at(100)) => {
    const limits = limitsOf({ readings, stops: [stop], seen, now })
    return pauseLifted({ limit: 'fiveHour', since: stop.at, percent: limits.fiveHour.stopAt }, limits)
  }
  assert.equal(lifted([five(at(20), 96)]), false, 'at the line')
  assert.equal(lifted([five(at(20), 94)]), true, 'below the line')
  assert.equal(lifted([{ ...five(at(20), 5), account: KEY.B }]), false, 'B\'s, while A is in use')
  assert.equal(lifted([{ ...five(at(20), 5), account: KEY.B }], { app: KEY.B, from: at(0), at: at(100) }), true, 'B\'s, while B is in use')
  assert.equal(lifted([five(at(99) + 30_000, 5)]), false, 'nobody\'s (less than a minute ago)')
  assert.equal(lifted([five(at(5), 5)]), false, 'from before the stop')
  // And the limit stays full by the app's stop until then.
  assert.equal(limitsOf({ readings: [five(at(20), 96)], stops: [stop], seen: seenA, now: at(100) }).fiveHour.level, 'full')
})

test('a worker\'s own pause for the 5-hour limit ends when the account in use first names no such limit after it, never by nobody\'s', () => {
  const pause = { limit: 'fiveHour', since: at(30), percent: 97 }
  const b = board()
  for (let m = 0; m <= 10; m += 1) b.look(m)
  b.look(11, { answers: [five(at(5), 97, at(280))] })
  assert.equal(pauseLifted(pause, b.look(40)), false, 'before the switch')
  // The switch to B: B's answer without the limit, nobody's at first.
  assert.equal(pauseLifted(pause, b.look(41, { app: 'B', answers: [none(at(41) + 1000)] })), false)
  assert.equal(pauseLifted(pause, b.look(42, { app: 'B' })), false, 'B seen only from 41: its answer at 41 is nobody\'s')
  b.look(43, { app: 'B', answers: [none(at(43))] })
  assert.equal(pauseLifted(pause, b.look(44, { app: 'B' })), true, 'a minute after B\'s answer')
  // A pause from after that answer stands; the week's pause ends by B's week figure (20%), never by the missing 5-hour limit.
  assert.equal(pauseLifted({ ...pause, since: at(44) }, b.look(45, { app: 'B' })), false)
  assert.equal(pauseLifted({ limit: 'week', since: at(30), percent: 99 }, b.look(46, { app: 'B' })), true)
  assert.equal(pauseLifted({ limit: 'week', since: at(30), percent: 10 }, b.look(47, { app: 'B' })), false)
})

// Point 6: what is kept

test('limit-readings.json keeps per account and for nobody\'s: the newest figure, the newest at the line, the newest reset; never an id; 8 days', () => {
  const b = board()
  for (let m = 0; m <= 5; m += 1) b.look(m)
  b.look(6, { answers: [five(at(1), 30, at(200))] })
  b.look(7, { answers: [five(at(2), 97)] })
  b.look(8, { answers: [five(at(3), 40)] })
  const file = b.file()
  assert.doesNotMatch(file, new RegExp(`${ID.A}|${ID.B}|0aaaaaaa|0bbbbbbb`))
  const kept = JSON.parse(file).filter(one => one.fiveHour !== null)
  assert.deepEqual(kept.map(one => [one.at, one.fiveHour.used, one.account ?? null]), [[at(1), 30, KEY.A], [at(2), 97, KEY.A], [at(3), 40, KEY.A]])
  // A board before B1725 (newest per window, no account) still finds a figure in it.
  assert.equal(newestPerWindow(JSON.parse(file).map(one => ({ at: one.at, fiveHour: one.fiveHour, week: one.week }))).length, 2)
  // Read back as this board reads it: the stop of 97% is kept (its window by A's reset at 200).
  const back = limitsOf({ readings: keptReadingsOf(JSON.parse(file)), seen: b.seen, now: at(150) }).fiveHour
  assert.deepEqual([back.level, back.used, back.resetsAt], ['ok', 40, at(200)], 'A\'s newer 40% ends the stop; A\'s reset counts for it')
  // Eight days later every entry goes.
  assert.deepEqual(keptReadings({ readings: keptReadingsOf(JSON.parse(file)), now: at(3) + KEEP_MS + MIN }), [])
  // A file of a board before B1725 reads as nobody's figures.
  assert.deepEqual(keptReadingsOf([{ at: 5, fiveHour: { used: 97, resetsAt: null }, week: null }, { at: 6, account: ID.A, fiveHour: { used: 1, resetsAt: null }, week: null }]),
    [{ at: 5, fiveHour: { used: 97, resetsAt: null }, week: null }, { at: 6, fiveHour: { used: 1, resetsAt: null }, week: null }])
})

test('a rollback to a board before B1725 keeps a stop it can see: the newest at the line is the newest figure of the window', () => {
  // What the older board does with the file: newest per window. A's stop (97%, newest) survives; B's older low figure does not end it.
  const kept = keptReadings({ readings: [{ ...five(at(1), 5), account: KEY.B }, { ...five(at(2), 97, at(200)), account: KEY.A }], now: at(3) })
  const older = newestPerWindow(kept.map(one => ({ at: one.at, fiveHour: one.fiveHour, week: one.week })))
  assert.deepEqual(older.find(one => one.fiveHour !== null).fiveHour, { used: 97, resetsAt: at(200) })
})

// Point 9: a lookup soon after a switch

test('a lookup is due a minute after a switch until the account in use has a reading of its own, at most every 2 minutes', () => {
  const now = at(100)
  const fresh = [{ at: at(95), fiveHour: { used: 40, resetsAt: null }, week: null, account: KEY.A }]
  const onB = { app: KEY.B, from: at(98), at: now }
  assert.equal(usageDue({ readings: fresh, now }), false, 'a fresh reading, no account known')
  assert.equal(usageDue({ readings: fresh, now, seen: { app: KEY.A, from: at(0), at: now } }), false, 'A has its own since it came')
  assert.equal(usageDue({ readings: fresh, now, seen: { app: KEY.B, from: at(99) + 30_000, at: now } }), false, 'B for less than a minute')
  assert.equal(usageDue({ readings: fresh, now, seen: onB }), true, 'B for two minutes, no reading of B')
  assert.equal(usageDue({ readings: fresh, now, seen: onB, givenAt: now - USAGE_AGAIN_MS + 1 }), false, 'asked under 2 minutes ago')
  assert.equal(usageDue({ readings: [...fresh, { at: at(99) + 1, fiveHour: { used: 5, resetsAt: null }, week: null, account: KEY.B }], now, seen: onB }), false, 'B has its own 5-hour figure now')
  assert.equal(usageDue({ readings: [...fresh, { at: at(99) + 1, fiveHour: null, week: null, isNone: true, account: KEY.B }], now, seen: onB }), false, 'B named no 5-hour limit')
  assert.equal(usageDue({ readings: [{ at: now - USAGE_EVERY_MS }], now }), true, 'old as before')
})

test('finding 4: the app\'s samples and kept app stops never count as a lookup, and after a switch only a 5-hour answer does', () => {
  const now = at(100)
  const onB = { app: KEY.B, from: at(98), at: now }
  const old = [{ at: now - USAGE_EVERY_MS - MIN, fiveHour: { used: 40, resetsAt: null }, week: null }]
  // A sample (week only) of B since the switch: still due.
  const sample = { at: at(99) + 1, fiveHour: null, week: { used: 30, resetsAt: null }, bySample: true, account: KEY.B }
  assert.equal(usageDue({ readings: [...old, sample], now, seen: onB }), true, 'a week-only sample of B calls nothing off')
  // Even a fresh sample with a 5-hour figure is no lookup: the 10-minute rule counts lookups and chats' answers.
  assert.equal(usageDue({ readings: [...old, { ...sample, fiveHour: { used: 30, resetsAt: null } }], now }), true, 'a sample is no lookup')
  assert.equal(usageDue({ readings: [...old, { at: at(99), fiveHour: { used: 100, resetsAt: null }, week: null, isAppStop: true }], now }), true, 'a kept stop is no lookup')
  // A lookup of B that names only the week is no answer about the 5-hour limit.
  assert.equal(usageDue({ readings: [...old, { at: at(99) + 1, fiveHour: null, week: { used: 30, resetsAt: null }, account: KEY.B }], now, seen: onB }), true, 'B\'s week alone')
  // The kept file marks samples, so the board's own list carries the mark.
  const kept = keptReadings({ samples: [{ at: at(99), fiveHour: null, week: 30 }], now })
  assert.deepEqual(kept.map(one => one.bySample), [true])
  assert.deepEqual(keptReadingsOf(JSON.parse(JSON.stringify(kept))).map(one => one.bySample), [true])
})

// Chat 1's review of 652ad5b6

test('finding 1: a late lookup (stamped t, arrives t+72 s, the switch at t+65 s, seen at t+75 s) stays nobody\'s; A\'s stop stands back on A', () => {
  const b = board()
  for (let m = 0; m <= 10; m += 1) b.look(m)
  b.look(11, { answers: [five(at(5), 97, at(280))] })
  assert.equal(b.look(30).fiveHour.level, 'full')
  // The hand-out at t = minute 31; the lookup runs late: the person switches to B at t+65 s, the answer (B's: 5%) arrives at t+72 s.
  const t = at(31)
  const late = { ...five(t, 5, at(300)), gotAt: t + 72_000 }
  // The board's look at t+71 s still sees A; the answer arrives at t+72 s; the next read, t+75 s, sees B.
  let seen = b.seen
  for (const when of [t, t + 30_000, t + 60_000, t + 71_000]) seen = seenNext(seen, ID.A, when)
  assert.equal(readingAccount(late.at, null, seen, late.gotAt), null, 'at t+72 s: not seen on A a minute after it arrived')
  assert.equal(readingAccount(late.at, null, seen), KEY.A, 'without its arrival time it would have been A\'s')
  seen = seenNext(seen, ID.B, t + 75_000)
  for (let when = t + 80_000; when <= t + 300_000; when += 20_000) seen = seenNext(seen, ID.B, when)
  assert.equal(readingAccount(late.at, null, seen, late.gotAt), null, 'nor B\'s: B was seen only from t+75 s')
  // Kept through the file with its arrival time, it never ends A's stop: back on A the stop stands.
  const kept = keptReadings({ readings: [...keptReadingsOf(JSON.parse(b.file())), late], seen, now: t + 300_000 })
  const back = keptReadingsOf(JSON.parse(JSON.stringify(kept)))
  assert.deepEqual(back.filter(one => one.fiveHour?.used === 5).map(one => [one.gotAt, one.account ?? null]), [[t + 72_000, null]])
  let onA = seenNext(null, ID.A, at(40))
  for (let m = 41; m <= 45; m += 1) onA = seenNext(onA, ID.A, at(m))
  assert.equal(limitsOf({ readings: back, seen: onA, now: at(45) }).fiveHour.level, 'full')
})

test('finding 2: the app\'s stop of a chat is kept per account: the chat works again on B, and back on A the stop stands at once', () => {
  const b = board()
  const stop = { at: at(5), limit: 'fiveHour', resetsAt: at(200) }
  for (let m = 0; m <= 10; m += 1) b.look(m, { stops: m >= 5 ? [stop] : [] })
  assert.equal(b.look(11, { stops: [stop] }).fiveHour.level, 'full')
  assert.match(b.file(), /"isAppStop":true/)
  // The switch to B; B's lookup (20%) ends the stop there; the chat works again on B: its stop line is gone (no stops any more).
  for (let m = 12; m <= 20; m += 1) b.look(m, { app: 'B' })
  b.look(21, { app: 'B', answers: [five(at(21), 20, at(300))] })
  assert.equal(b.look(23, { app: 'B' }).fiveHour.level, 'ok')
  // Back on A: no stop entry in any transcript, but the kept one stands at once.
  const back = b.look(24, { app: 'A' })
  assert.deepEqual([back.fiveHour.level, back.fiveHour.used], ['full', 100])
  assert.equal(b.look(201, { app: 'A' }).fiveHour.level, 'ok', 'until its reset')
  // A board before B1725 reads the kept stop as a figure of 100%.
  assert.equal(newestPerWindow(JSON.parse(b.file()).filter(one => one.isAppStop).map(one => ({ at: one.at, fiveHour: one.fiveHour, week: one.week })))[0]?.fiveHour.used, 100, 'the kept stop keeps its mark, read by an older board as 100%')
})

test('finding 3: one failed read of the account after B ended A\'s stop sends no stop word, and the stop does not come back', async () => {
  const { fiveHourStopDue } = await import('../src/say.mjs')
  const b = board()
  for (let m = 0; m <= 10; m += 1) b.look(m)
  b.look(11, { answers: [five(at(5), 97, at(280))] })
  for (let m = 12; m <= 20; m += 1) b.look(m, { app: 'B' })
  b.look(21, { app: 'B', answers: [five(at(21), 20, at(300))] })
  assert.equal(b.look(23, { app: 'B' }).fiveHour.level, 'ok')
  const failed = b.look(24, { app: null })
  assert.equal(failed.fiveHour.level, 'ok', 'the last account (B) still counts')
  assert.equal(b.seen.unread, true)
  // A build whose limit stands full while the account was not read: no stop word.
  const working = { name: 'Worker 2', state: 'working', isRunning: true, isMain: false, storeSteps: [{ id: 'B1', state: 'in progress' }] }
  const state = account => ({ pause: null, account, limits: { fiveHour: { used: 97, level: 'full', stopAt: 95, resetsAt: null } }, chats: [working] })
  assert.deepEqual(fiveHourStopDue(state({ seen: { ...b.seen } }), []), [], 'unread: no word')
  assert.deepEqual(fiveHourStopDue(state({ seen: { ...b.seen, unread: undefined } }), []).map(one => one.to), ['Worker 2'], 'read: the word')
  assert.deepEqual(fiveHourStopDue(state(null), []).map(one => one.to), ['Worker 2'], 'no account watch: the word as before')
})

test('finding 3: a file without accounts yet, a known app, one failed read and a nobody\'s low reading after the stop: the stop stays', () => {
  const b = board()
  // The file of a board before B1725: a nobody's 97%.
  b.look(0, { answers: [{ at: at(-1), fiveHour: { used: 97, resetsAt: at(200) }, week: null }] })
  for (let m = 1; m <= 5; m += 1) assert.equal(b.look(m).fiveHour.level, 'full')
  // One failed read, and a low answer then (nobody's: the account was not read around it).
  const failed = b.look(6, { app: null, answers: [five(at(6), 5, at(200))] })
  assert.equal(failed.fiveHour.level, 'full', 'no "all count as one" once an account was seen')
  assert.equal(b.look(7, { app: null }).fiveHour.level, 'full')
})

// Point 11: the words, and what the limits say without a reading

test('without a reading `used` is null, with the end in resetAt; the answer without the limit says noneAt; a stop of another account says so', () => {
  const b = board()
  for (let m = 0; m <= 10; m += 1) b.look(m)
  b.look(11, { answers: [five(at(5), 97, at(280))] })
  const onB = b.look(12, { app: 'B' })
  assert.deepEqual([onB.fiveHour.level, onB.fiveHour.byOther], ['full', true])
  b.look(13, { app: 'B', answers: [none(at(13))] })
  const after = b.look(15, { app: 'B' })
  assert.deepEqual([after.fiveHour.used, after.fiveHour.noneAt, after.fiveHour.resetAt, after.fiveHour.level, after.fiveHour.byOther], [null, at(13), at(13), 'ok', undefined])
  assert.deepEqual(after.fiveHour.clear, { at: at(13), used: null, resetsAt: null, isNone: true })
})

test('the health summary says "no reading" with no percent and no time, and when a stop stands by another account\'s reading', async () => {
  const { healthSummary } = await import('../src/supervisor/health.mjs')
  const { buildView } = await import('../src/supervisor/view.mjs')
  const lineOf = limits => /5-hour limit[^\n]*/.exec(healthSummary(buildView({ state: { chats: [] }, limits, pause: null, now: at(100) })))?.[0]
  const words = lineOf({ fiveHour: { used: null, at: at(13), resetsAt: null, resetAt: at(13), level: 'ok', stopAt: 95, noneAt: at(13) }, week: { used: null, at: at(20), resetsAt: null, resetAt: at(20), level: 'ok', stopAt: 98 } })
  assert.equal(words, '5-hour limit: no reading (the account in use names no such limit); weekly limit: no reading')
  const other = lineOf({ fiveHour: { used: 97, at: at(90), resetsAt: null, resetAt: null, level: 'full', stopAt: 95, byOther: true }, week: null })
  assert.match(other, /97% used \(full\).*a lookup on the account in use ends it/)
})

test('finding 5: the write-back reads the file again and merges it: a lookup written beside the build is never written over', async () => {
  const { writeBackReadings } = await import('../src/limitReadings.mjs')
  const X = { at: at(1), fiveHour: { used: 40, resetsAt: null }, week: null, account: KEY.A }
  const R = { at: at(5), fiveHour: { used: 97, resetsAt: at(200) }, week: null, gotAt: at(5) + 20_000 }
  const S = { at: at(4), fiveHour: null, week: { used: 30, resetsAt: null }, bySample: true, account: KEY.A }
  // The build looked at [X]; the hand wrote R meanwhile; the build's own list is [X, S].
  let disk = JSON.stringify([X, R])
  const merge = list => keptReadings({ readings: list, now: at(6) })
  await writeBackReadings({ look: { readings: [X], error: null }, now: [X, S], write: async text => { disk = text }, reread: async () => keptReadingsOf(JSON.parse(disk)), merge })
  const written = JSON.parse(disk)
  assert.ok(written.some(one => one.fiveHour?.used === 97 && one.gotAt === R.gotAt), 'R is kept')
  assert.ok(written.some(one => one.bySample === true), 'the build\'s sample is kept')
  // A read that fails throws, and writes nothing.
  await assert.rejects(writeBackReadings({ look: { readings: [X], error: null }, now: [X], write: async () => assert.fail('written'), reread: async () => { throw new Error('EBUSY') }, merge }), /EBUSY/)
  // Nothing new: no write.
  let writes = 0
  await writeBackReadings({ look: { readings: [], error: null }, now: [], write: async () => { writes += 1 }, reread: async () => keptReadingsOf(JSON.parse(disk)), merge })
  assert.equal(writes, 0)
})

test('finding 3: once an account was seen, readings never count as one account\'s again, whatever the seen account says now', () => {
  // A seen that knows no account now but did before (\`ever\`): a nobody's low reading after a nobody's stop ends nothing.
  const readings = [five(at(0), 97, at(200)), five(at(10), 5, at(200))]
  assert.equal(limitsOf({ readings, seen: { app: null, from: null, at: null, ever: true }, now: at(20) }).fiveHour.level, 'full')
  // Never seen: as before, the newest decides.
  assert.equal(limitsOf({ readings, seen: { app: null, from: null, at: null, ever: false }, now: at(20) }).fiveHour.level, 'ok')
  assert.equal(limitsOf({ readings, seen: null, now: at(20) }).fiveHour.level, 'ok')
})

// Chat 1's check of f8947897

test('check 1: a late answer through keptReadings and limitsOf: stamped t, arrives t+72 s, the app still seen on A at t+71 s: no account, A\'s stop stands', () => {
  const b = board()
  for (let m = 0; m <= 10; m += 1) b.look(m)
  b.look(11, { answers: [five(at(5), 97, at(280))] })
  assert.equal(b.look(30).fiveHour.level, 'full')
  const t = at(31)
  let seen = b.seen
  for (const when of [t, t + 30_000, t + 60_000, t + 71_000]) seen = seenNext(seen, ID.A, when)
  // The hand's write at arrival (server.mjs keptNow), then the next builds while the app still shows A.
  const late = { ...five(t, 5, at(300)), gotAt: t + 72_000 }
  const written = keptReadings({ readings: [...keptReadingsOf(JSON.parse(b.file())), late], seen, now: t + 72_000 })
  assert.deepEqual(written.filter(one => one.fiveHour?.used === 5).map(one => one.account ?? null), [null], 'no account at its arrival')
  const limits = limitsOf({ readings: keptReadingsOf(JSON.parse(JSON.stringify(written))), seen, now: t + 72_000 })
  assert.equal(limits.fiveHour.level, 'full', 'A\'s stop stands: the late 5% is nobody\'s')
})

test('check 3.1: no week stop word on a build in which the account was not read', async () => {
  const { weekStopDue } = await import('../src/say.mjs')
  const working = { name: 'Worker 2', state: 'working', isRunning: true, isMain: false, storeSteps: [{ id: 'B1', state: 'in progress' }] }
  const state = account => ({ pause: null, account, limits: { week: { used: 99, level: 'full', stopAt: 98, resetsAt: null } }, chats: [working] })
  const seen = { app: KEY.B, from: at(0), at: at(10), ever: true }
  assert.deepEqual(weekStopDue(state({ seen: { ...seen, unread: true } }), []), [], 'unread: no word')
  assert.deepEqual(weekStopDue(state({ seen }), []).map(one => one.to), ['Worker 2'], 'read: the word')
  assert.deepEqual(weekStopDue(state(null), []).map(one => one.to), ['Worker 2'], 'no account watch: the word as before')
})

test('check 3.2: failed reads for over a minute: no account is in use, every stop stands and its words go out; a switch meanwhile counts once read', async () => {
  const { fiveHourStopDue } = await import('../src/say.mjs')
  const b = board()
  for (let m = 0; m <= 10; m += 1) b.look(m)
  b.look(11, { answers: [five(at(5), 97, at(280))] })
  for (let m = 12; m <= 20; m += 1) b.look(m, { app: 'B' })
  b.look(21, { app: 'B', answers: [five(at(21), 20, at(300))] })
  assert.equal(b.look(23, { app: 'B' }).fiveHour.level, 'ok', 'B ended A\'s stop')
  // The reads fail from minute 24; the person switches back to A meanwhile (unseen).
  assert.deepEqual([b.look(24, { app: null }).fiveHour.level, b.seen.unread, b.seen.app], ['ok', true, KEY.B], 'within the minute: B, unread')
  const spell = b.look(25, { app: null })
  assert.deepEqual([spell.fiveHour.level, b.seen.app, b.seen.ever, b.seen.unread], ['full', null, true, undefined], 'after a minute: no account, A\'s stop stands')
  const working = { name: 'Worker 2', state: 'working', isRunning: true, isMain: false, storeSteps: [{ id: 'B1', state: 'in progress' }] }
  assert.deepEqual(fiveHourStopDue({ pause: null, account: { seen: b.seen }, limits: spell, chats: [working] }, []).map(one => one.to), ['Worker 2'], 'its word goes out')
  for (let m = 26; m <= 30; m += 1) assert.equal(b.look(m, { app: null }).fiveHour.level, 'full')
  // A read finds A again: A's stop stands (it is A's own); B's low reading ends nothing on A.
  assert.equal(b.look(31, { app: 'A' }).fiveHour.level, 'full')
  assert.equal(b.look(33, { app: 'A' }).fiveHour.level, 'full')
})

test('check 5.1 and 1: the server writes the hand\'s lookup with its arrival time, and the build\'s write-back reads the file again and merges', async () => {
  const { readFile } = await import('node:fs/promises')
  const server = await readFile(new URL('../server.mjs', import.meta.url), 'utf8')
  // The one direct write of a lookup's answer: through keptNow, the answer stamped with when it arrived.
  assert.match(server, /keptNow\(\[\.\.\.\(await readingsOnDisk\(\)\), \{ \.\.\.reading, gotAt: Math\.max\(reading\.at, clock\(\)\) \}\]\)/, 'the lookup\'s arrival time')
  // The write-back after a build: the file read again (reread) and merged (keptNow) in the same loop run.
  assert.match(server, /loops\.run\('limit-readings', \(\) => writeBackReadings\(\{ look: readingsLook, now: state\.limitReadings, write: text => writeAtomic\(READINGS_FILE, text\), reread: readingsOnDisk, merge: keptNow \}\)\)/, 'the merged write-back')
  // keptNow is the kept readings by the app's account as last read.
  assert.match(server, /const keptNow = list => keptLimitReadings\(\{ readings: list, seen: account\?\.now\(\)\?\.seen \?\? null,/)
})
