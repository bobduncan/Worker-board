// test-slots (2026-11-30): how many runs go before mine, with any mix of unread tickets (tools/one-at-a-time.mjs aheadOf). An unread
// ticket may be a gate's, an ordinary run's or a settling run's. Until now aheadOf counted all of them as gates, then all as ordinary,
// and took the larger count. With one slot that was never too low; with two or more it was, so a run could start too early.
// The truth here is the largest count over every mix, each in queueOrder's own order. It must be equal to aheadOf's count: lower
// starts a run too early, higher makes it wait for nothing. The lines are random from a fixed seed, so a red line comes back.
import assert from 'node:assert/strict'
import test from 'node:test'

import { FIRST_LEAD_MS, aheadOf, orderEntry, queueOrder } from '../tools/one-at-a-time.mjs'

const MIN = 60_000
const GATE = { first: true, fair: true, settles: false }
const ORDINARY = { first: false, fair: true, settles: false }
const SETTLING = { first: false, fair: true, settles: true }
// From a copy of before F39: its ordinary and settling runs go last.
const OLD = { first: false, fair: false, settles: false }
const OLD_SETTLING = { first: false, fair: false, settles: true }
const KINDS = [GATE, ORDINARY, SETTLING, OLD, OLD_SETTLING]

const nameOf = (at, pid) => `${String(at).padStart(15, '0')}-${pid}.json`
const place = (tickets, name) => queueOrder(tickets).findIndex((one) => one.name === name)

/** The same numbers from 0 to 1 at every run, for one `seed` (mulberry32). */
function randomOf(seed) {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * A random line: `tickets` in no order, `unread` of them unread, and `mine`, the name of a read one. The tickets came on a grid of ten
 * minutes, some a millisecond beside it: equal moments, and exactly the 30 minutes a gate counts earlier, come often.
 */
function lineOf(random, unread) {
  const int = (n) => Math.floor(random() * n)
  const known = 1 + int(5)
  const tickets = Array.from({ length: known + unread }, (_, n) => {
    const name = nameOf(1_800_000_000_000 + int(10) * 10 * MIN + (int(7) === 0 ? int(3) - 1 : 0), 1000 + int(900) * 10 + n)
    return n < known ? { name, ...KINDS[int(KINDS.length)] } : orderEntry(name, null)
  })
  const mine = tickets[0].name
  for (let n = tickets.length - 1; n > 0; n -= 1) {
    const other = int(n + 1)
    ;[tickets[n], tickets[other]] = [tickets[other], tickets[n]]
  }
  return { tickets, mine }
}

/** The largest count over every mix of `kinds` for the unread tickets. */
function most({ tickets, mine }, kinds) {
  const unread = tickets.flatMap((one, at) => (one.unknown ? [{ at, as: kinds.map((kind) => ({ name: one.name, ...kind })) }] : []))
  const all = [...tickets]
  let largest = -1
  for (let mix = 0; mix < kinds.length ** unread.length; mix += 1) {
    let left = mix
    for (const { at, as } of unread) {
      all[at] = as[left % kinds.length]
      left = Math.floor(left / kinds.length)
    }
    largest = Math.max(largest, place(all, mine))
  }
  return largest
}

/** Compares `lines` random lines with the truth, and the decision to start at 1, 2 and 3 free slots: `{ several, starts }`. */
function compare({ seed, lines, unreadOf, kinds }) {
  const random = randomOf(seed)
  const seen = { several: 0, starts: [0, 0, 0] }
  for (let n = 0; n < lines; n += 1) {
    const unread = unreadOf(random())
    const line = lineOf(random, unread)
    const truth = most(line, kinds)
    const ahead = aheadOf(line.tickets, line.mine, false)
    const which = () => `line ${n} of seed ${seed}: ${JSON.stringify(line)}`
    if (ahead !== truth) assert.equal(ahead, truth, which())
    for (const slots of [1, 2, 3]) {
      // As takeTurn decides: start when fewer go before than there is room, and only when every mix says so.
      if (ahead < slots !== truth < slots) assert.fail(`at ${slots} slots: ${which()}`)
      if (ahead < slots) seen.starts[slots - 1] += 1
    }
    if (unread > 1) seen.several += 1
  }
  return seen
}

// Mutants: today's two orders, one order left out (none a gate, all gates, one between), the earlier ones ordinary and the later ones
// gates, the unread ones not sorted, the smallest count.
test('100,000 random lines with up to 6 unread tickets: the count is the largest over every mix of gates, ordinary and settling runs, never lower or higher, and so is the decision at 1, 2 and 3 slots', () => {
  const unreadOf = (at) => [0.05, 0.2, 0.85, 0.97, 0.993, 0.999].findIndex((to) => at < to)
  const seen = compare({ seed: 20261130, lines: 100_000, unreadOf: (at) => (unreadOf(at) < 0 ? 6 : unreadOf(at)), kinds: [GATE, ORDINARY, SETTLING] })
  assert.ok(seen.several > 70_000, `${seen.several} lines with two or more`)
  for (const [at, count] of seen.starts.entries()) assert.ok(count > 5000 && count < 95_000, `${at + 1} slots: ${count} of the lines start, the others wait`)
})

test('an unread ticket can also be one of an old copy (ordinary or settling): still the largest count over every mix', () => {
  compare({ seed: 7, lines: 5000, unreadOf: (at) => Math.floor(at * 4), kinds: KINDS })
})

test('the smallest line of the fault: with two slots a run started although a settling run and a gate could go before it', () => {
  const at = (minutes) => 1_800_000_000_000 + minutes * MIN
  const settling = { name: nameOf(at(0), 1), ...SETTLING }
  const mine = { name: nameOf(at(30), 2), ...ORDINARY }
  const [gate, later] = [orderEntry(nameOf(at(50), 3), null), orderEntry(nameOf(at(70), 4), null)]
  const line = [settling, mine, gate, later]
  assert.equal(FIRST_LEAD_MS, 30 * MIN)
  assert.equal(place(line, mine.name), 1, 'both gates: the later one moves the settling run behind mine, so only the other goes first')
  assert.equal(place(line.map((one) => (one.unknown ? { ...one, first: false } : one)), mine.name), 1, 'both ordinary: only the settling run goes first')
  assert.equal(place([settling, mine, gate, { ...later, first: false }], mine.name), 2, 'a gate and an ordinary run: both go first')
  assert.equal(aheadOf(line, mine.name, false), 2, 'so at two slots it waits')
})

test('without an unread ticket the count is the place in the order, and a run whose ticket is not in the line gets the place it would have', () => {
  const tickets = KINDS.map((kind, n) => ({ name: nameOf(1_800_000_000_000 + n * 20 * MIN, n + 1), ...kind }))
  for (const [n, one] of queueOrder(tickets).entries()) assert.equal(aheadOf(tickets, one.name, one.first), n)
  const name = nameOf(1_800_000_000_000 + 70 * MIN, 9)
  for (const first of [true, false]) assert.equal(aheadOf(tickets, name, first), place([...tickets, { name, first, fair: true }], name))
  assert.notEqual(aheadOf(tickets, name, true), aheadOf(tickets, name, false))
})
