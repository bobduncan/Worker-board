// B1767 (X93 after Resume all, 2026-12-05): two of the burst's slow calls (Worker 5's first `next` 27 s, Worker 6's 5.5 s) waited all
// their time before the board took them, while the board took Main's calls at once and its loop ran free: held in the chat's own process.
// board-slow counted them as the board's (the 62% "before the board took it" in X93's cause). One test (callTrace.mjs `heldInChat`) now
// names them: server.mjs hands no held call to the hearing log (no late call for board-slow), slowCause counts them apart, and board-slow's
// cause words name them. A blocked loop, or no quick arrival meanwhile, is still the board's. The two saved days (session ids taken out)
// are the fixtures.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { FREE_LOOP_MS, HELD_OWN_MS, QUICK_TAKE_MS, callTracer, countOf, heldInChat, heldOfLine, sessionOf, slowCalls, slowCause } from '../src/callTrace.mjs'
import { WATCH_RULES as RULES } from '../src/supervisor/rules/watch.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const day = name => readFileSync(join(ROOT, 'test', 'fixtures', 'x93-resume', `calls-${name}.jsonl`), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
const short = request => request.replace(/-\d{12,14}-/, '#')

test('the saved Resume all of 5 December: Worker 5\'s and Worker 6\'s first calls were held in their own process; Main\'s 19.5 s pause-state is the board\'s', () => {
  const lines = day('2026-12-05')
  // Before: every call over 5 s from its send counted as the board's slow call, the two first calls among them.
  const before = slowCalls(lines).map(one => short(one.request))
  assert.deepEqual(before, ['Main#56', 'Worker_5#1', 'Worker_6#1'])
  // After: named as held (each its chat's first call after its start), and out of the board's slow calls; Main's still counts.
  const held = Object.fromEntries(slowCalls(lines).map(one => [short(one.request), heldOfLine(one, lines)]))
  assert.equal(held['Worker_5#1'], 'first')
  assert.equal(held['Worker_6#1'], 'first')
  assert.equal(held['Main#56'], null)
  const cause = slowCause(lines)
  assert.deepEqual(cause.held, { calls: 2, first: 2 })
  assert.equal(cause.calls, before.length - 2)
  assert.deepEqual(cause.slow.map(one => one.action), ['pause-state'])
  assert.ok((cause.parts.find(([part]) => part === 'beforeBoard')?.[1] ?? 0) <= 1, `next to no share before the board took it: ${JSON.stringify(cause.parts)}`)
})

test('the saved Resume all of 3 December: no call was held in its chat; every slow call stays the board\'s', () => {
  const lines = day('2026-12-03')
  const cause = slowCause(lines)
  assert.deepEqual(cause.held, { calls: 0, first: 0 })
  assert.equal(cause.calls, slowCalls(lines).length)
})

test('heldInChat: held only with all its time before the board took it, another chat\'s quick arrival meanwhile and a free loop', () => {
  const SENT = 1_796_463_843_386
  const own = count => `Worker_5-${SENT}-${count}`
  const other = (arrived, beforeBoard, chat = 'Main') => ({ arrived, beforeBoard, request: `${chat}-${arrived - beforeBoard}-57` })
  const quick = [other(SENT + 10_000, 2)]
  const base = { request: own(1), sent: SENT, arrived: SENT + 27_000, answered: SENT + 27_090, loopMax: 61, arrivals: quick }
  assert.equal(heldInChat(base), 'first')
  assert.equal(heldInChat({ ...base, request: own(4) }), 'chat')
  // A blocked loop meanwhile: the board's.
  assert.equal(heldInChat({ ...base, loopMax: FREE_LOOP_MS }), null)
  assert.equal(heldInChat({ ...base, loopMax: FREE_LOOP_MS - 1 }), 'first')
  assert.equal(heldInChat({ ...base, loopMax: null }), null, 'no loop reading: not known free')
  // No quick arrival meanwhile (the board took nothing, or only slowly): the board's.
  assert.equal(heldInChat({ ...base, arrivals: [] }), null)
  assert.equal(heldInChat({ ...base, arrivals: [other(SENT + 10_000, QUICK_TAKE_MS + 1)] }), null)
  assert.equal(heldInChat({ ...base, arrivals: [other(SENT + 10_000, QUICK_TAKE_MS)] }), 'first')
  // Chat 1's condition (a): the same chat's quick call proves nothing of the board (its own next call right after it, or a repeat).
  assert.equal(heldInChat({ ...base, arrivals: [other(SENT + 10_000, 2, 'Worker_5')] }), null)
  assert.equal(heldInChat({ ...base, arrivals: [{ arrived: SENT + 10_000, beforeBoard: 2, request: null }] }), null, 'a call of no known chat proves nothing')
  // A quick arrival before its send or after its arrival says nothing of that time.
  assert.equal(heldInChat({ ...base, arrivals: [other(SENT - 5, 1), other(SENT + 27_001, 1)] }), null)
  // Its own part over HELD_OWN_MS, or not under its time before the board: the board's.
  assert.equal(heldInChat({ ...base, answered: base.arrived + HELD_OWN_MS + 1 }), null)
  assert.equal(heldInChat({ ...base, arrived: SENT + 500, answered: SENT + 1000, arrivals: [other(SENT + 200, 1)] }), null)
  // No request id: no session, no send time to judge by.
  assert.equal(heldInChat({ ...base, request: null }), null)
  assert.equal(countOf(own(1)), 1)
  assert.equal(sessionOf(own(1)), 'Worker_5')
  assert.equal(countOf('no id'), null)
})

test('the tracer names a held call at its answer and on its line; a call held while the loop was blocked is the board\'s', () => {
  let clock = 1_796_463_800_000
  /** The probes run every PROBE_MS while the clock goes on (the loop free), or once after a hold of `blockMs`. */
  const runFor = (tracer, ms, blockMs = 0) => {
    if (blockMs > 0) {
      clock += blockMs
      tracer.probe()
      return
    }
    for (let left = ms; left > 0; left -= 500) {
      clock += Math.min(500, left)
      tracer.probe()
    }
  }
  const tracer = callTracer({ now: () => clock })
  tracer.probe()
  const sent = clock
  // Main's call arrives and is taken at once while the chat's call is still on its way, the loop free all along.
  runFor(tracer, 5_000)
  const other = tracer.open({ request: `Main-${clock - 2}-57`, arrived: clock })
  other.end()
  runFor(tracer, 22_000)
  const held = tracer.open({ request: `Worker_5-${sent}-1`, arrived: clock })
  clock += 90
  assert.equal(held.held(), 'first')
  assert.equal(held.end().held, 'first')
  // The same, but the loop held 2 s meanwhile: the board's.
  const blocked = callTracer({ now: () => clock })
  blocked.probe()
  const sent2 = clock
  runFor(blocked, 1_000)
  const quick = blocked.open({ request: `Main-${clock - 2}-58`, arrived: clock })
  quick.end()
  runFor(blocked, 0, 2_500)
  runFor(blocked, 3_000)
  const late = blocked.open({ request: `Worker_6-${sent2}-1`, arrived: clock })
  clock += 80
  assert.equal(late.held(), null)
  assert.equal(late.end().held, undefined)
})

test('the server hands no held call to the hearing log: board-slow never counts it as a late answer', () => {
  const server = readFileSync(join(ROOT, 'server.mjs'), 'utf8')
  assert.match(server, /if \(\(trace\?\.held\?\.\(\) \?\? null\) === null\) hearing\?\.answered\(request, clock\(\)\)\n/)
  assert.equal((server.match(/hearing\?\.answered\(/g) ?? []).length, 1, 'one place hands late calls to the hearing log')
})

test('board-slow\'s evidence names the held calls apart, and a cause with only held calls says no slow call was the board\'s', () => {
  const rule = RULES.find(one => one.id === 'board-slow')
  const now = 1_796_464_000_000
  const view = cause => ({ now, stalls: [], lateCalls: [{ at: now - 60_000, ms: 19_500 }, { at: now - 30_000, ms: 12_000 }], slowCause: cause })
  const mixed = rule.check(view({ calls: 1, from: now - 70_000, parts: [['ctx', 93]], boardShare: 50, cpuMax: 73, loopMax: 61, pc: null, holders: [], slow: [], decideWhys: [], fsWhys: { threads: 0, disk: 0 }, held: { calls: 2, first: 2 } }))
  assert.equal(mixed.length, 1)
  assert.match(mixed[0].evidence, /2 more slow calls held in the chat's own process \(2 its first call after its start\), not the board's/)
  const onlyHeld = rule.check(view({ calls: 0, from: now - 70_000, parts: [], boardShare: null, cpuMax: null, loopMax: null, pc: null, holders: [], slow: [], decideWhys: [], fsWhys: { threads: 0, disk: 0 }, held: { calls: 1, first: 1 } }))
  assert.match(onlyHeld[0].evidence, /^cause: no slow call of the board's since \d\d:\d\d:\d\d; 1 slow call held in the chat's own process \(its first call after its start\), not the board's/)
})
