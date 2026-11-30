// Test-slots, point 4 (chat 1's reviewer, 2026-11-30): the count for unread tickets tried all of them as gates and then all as ordinary
// ones, never a mix. With two or more slots it was too low in 211 of 127,928 random lines, so a run could start too early. linesOf
// now gives n + 1 lines for n unread tickets; here they are compared with EVERY mix of what those tickets can be.
import assert from 'node:assert/strict'
import test from 'node:test'

import { FIRST_LEAD_MS, LANES_MARK, ORDER_MARK, aheadOf, besideOf, linesOf, mayStart, orderEntry, queueOrder } from '../tools/one-at-a-time.mjs'

/** A seeded generator (mulberry32), so a red line can be made again. */
function randomOf(seed) {
  let at = seed >>> 0
  const next = () => {
    at = (at + 0x6D2B79F5) >>> 0
    let x = at
    x = Math.imul(x ^ (x >>> 15), x | 1)
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61)
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296
  }
  return { below: n => Math.floor(next() * n), chance: p => next() < p }
}

const MINUTE = 60_000
const nameOf = (minutes, n) => `${String(1_000_000_000 + minutes * MINUTE).padStart(15, '0')}-${String(n).padStart(8, '0')}.json`

/** What an unread ticket can be, as its own run wrote it: a gate's, an ordinary one, one that settles, an old copy's. */
const KINDS = [
  { first: true, order: ORDER_MARK },
  { order: ORDER_MARK },
  { order: ORDER_MARK, gaveWay: 1 },
  {},
]
/** The line with its unread tickets as `kinds` says. An unread ticket is always one that must be alone, whatever it turns out to be. */
const asMix = (line, kinds) => {
  let n = 0
  return line.map(one => (one.unknown ? { ...orderEntry(one.name, KINDS[kinds[n++]]), beside: 0 } : one))
}
/** Every mix for `count` unread tickets. */
const mixesOf = count => Array.from({ length: KINDS.length ** count }, (_, at) => Array.from({ length: count }, (_, n) => Math.floor(at / KINDS.length ** n) % KINDS.length))

/** The rule itself, for one line without unread tickets, written out here once more and apart from the tool's code. */
function plainRule(line, mine, { slots, own, holders }) {
  const sorted = queueOrder(line)
  const ahead = sorted.slice(0, sorted.findIndex(one => one.name === mine.name))
  const limit = [...holders.map(one => 1 + besideOf(one)), ...ahead.map(one => 1 + one.beside), 1 + own].reduce((least, one) => Math.min(least, one), slots)
  return { ahead: ahead.length, may: ahead.length < limit - holders.length }
}

/** A random line: this run, up to five others, and up to `unread` unread ones, within two hours. */
function randomLine(random, unread) {
  let n = 0
  const at = () => nameOf(random.below(25) * 5, ++n)
  const known = () => orderEntry(at(), {
    label: random.chance(0.1) ? 'perf-x' : 'check', lanes: random.chance(0.85) ? LANES_MARK : undefined,
    order: random.chance(0.9) ? ORDER_MARK : undefined, ...(random.chance(0.25) ? { first: true } : random.chance(0.35) ? { gaveWay: 1 } : {}),
  })
  const mine = { ...known() }
  const line = [mine, ...Array.from({ length: random.below(6) }, known), ...Array.from({ length: unread }, () => orderEntry(at(), null))]
  // The order of the folder's listing must not matter.
  return { mine, line: line.map(one => [random.below(1000), one]).sort((a, b) => a[0] - b[0]).map(([, one]) => one) }
}

/** Compares `lines` random lines with every mix; gives how many times each number could differ. */
function compare(seed, lines, count = { ahead: aheadOf, may: mayStart }) {
  const random = randomOf(seed)
  const wrong = { aheadLow: 0, aheadHigh: 0, early: [0, 0, 0], late: [0, 0, 0] }
  let first = null
  for (let at = 0; at < lines; at += 1) {
    // Mostly one to three unread ones; four are 256 mixes.
    const unread = random.chance(0.02) ? 4 : 1 + random.below(3)
    const { mine, line } = randomLine(random, unread)
    const holders = Array.from({ length: random.below(3) }, () => (random.chance(0.8) ? { label: 'check', lanes: LANES_MARK } : { label: 'test', first: true, lanes: LANES_MARK }))
    const own = mine.beside
    const mixes = mixesOf(unread).map(kinds => asMix(line, kinds))
    const truth = [1, 2, 3].map(slots => mixes.map(mix => plainRule(mix, mine, { slots, own, holders })))
    const ahead = Math.max(...truth[0].map(one => one.ahead))
    const got = count.ahead(line, mine.name, mine.first)
    if (got < ahead) wrong.aheadLow += 1
    if (got > ahead) wrong.aheadHigh += 1
    for (const slots of [1, 2, 3]) {
      const may = truth[slots - 1].every(one => one.may)
      const gotMay = count.may(line, mine.name, mine.first, { slots, own, holders })
      if (gotMay && !may) wrong.early[slots - 1] += 1
      if (!gotMay && may) wrong.late[slots - 1] += 1
    }
    if (first === null && (wrong.aheadLow > 0 || wrong.early.some(one => one > 0))) first = JSON.stringify({ seed, at, mine: mine.name, line, holders })
  }
  return { ...wrong, first }
}
const RIGHT = { aheadLow: 0, aheadHigh: 0, early: [0, 0, 0], late: [0, 0, 0], first: null }

test('the n + 1 lines against every mix of what the unread tickets can be: the count, and start or wait with 1, 2 and 3 slots, are exactly the strictest mix in random lines', { timeout: 300000 }, () => {
  // 130,000 lines were compared once (50 s, 2026-11-30); TEST_SLOTS_LINES=130000 does it again.
  assert.deepEqual(compare(20261130, Math.max(20_000, Number(process.env.TEST_SLOTS_LINES) || 0)), RIGHT)
})

test('the comparison finds the fault of before: all unread as gates, then all as ordinary ones, is too low in some lines', { timeout: 120000 }, () => {
  const twoLines = order => [order, order.map(one => (one.unknown ? { ...one, first: false } : one))]
  const aheadIn = (line, name) => queueOrder(line).findIndex(one => one.name === name)
  const before = {
    ahead: (order, name) => Math.max(...twoLines(order).map(line => aheadIn(line, name))),
    may: (order, name, first, rest) => twoLines(order).every(line => plainRule(line, { name }, rest).may),
  }
  const found = compare(20261130, 5_000, before)
  assert.ok(found.aheadLow > 0, `the count too low: ${found.aheadLow}`)
  assert.equal(found.aheadHigh, 0)
})

test('one such line: of two unread tickets only the older may be a gate, which keeps a settling run ahead and puts the older before this run', () => {
  const lead = FIRST_LEAD_MS / MINUTE
  const at = (minutes, n, info) => orderEntry(nameOf(minutes, n), info === null ? null : { order: ORDER_MARK, lanes: LANES_MARK, ...info })
  // This run came at 100, and S, which gave way, at 90. The older unread one came at 110, the later one at 135: as gates they count
  // as 80 and 105.
  const mine = at(100, 1, {})
  const settling = at(90, 2, { gaveWay: 1 })
  const line = [mine, settling, at(110, 3, null), at(135, 4, null)]
  assert.equal(lead, 30)
  assert.equal(linesOf(line).length, 3)
  const aheadIn = kinds => plainRule(asMix(line, kinds), mine, { slots: 3, own: Infinity, holders: [] }).ahead
  assert.deepEqual([aheadIn([0, 0]), aheadIn([1, 1]), aheadIn([0, 1])], [1, 1, 2], "both gates: S goes behind the later one, so behind this run; both ordinary: S alone; only the older a gate: it and S")
  assert.equal(aheadOf(line, mine.name, false), 2)
  // With no unread ticket there is one line, the line itself.
  assert.deepEqual(linesOf([mine, settling]), [[mine, settling]])
})
