// B1535 (X93): the rule board-slow names the cause of the slow calls (callTrace.mjs `slowCause`), so a full PC and a busy board read
// apart: where they waited, the board's own CPU over their time, the loop's longest hold, the PC's CPU and its busiest programs then,
// and where the state is built. The live case: the slow work calls of 2026-11-25 19:50 to 19:55 as the board's trace kept them.

import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { busiestOf, callTracer, partsOf, pcTop, slowCalls, slowCause, waitedOf } from '../src/callTrace.mjs'
import { withHolds } from '../src/rebuildMarks.mjs'
import { recordFindings } from '../src/supervisor/incidents.mjs'
import { WATCH_RULES } from '../src/supervisor/rules/watch.mjs'
import { buildView } from '../src/supervisor/view.mjs'
import { workApi } from '../src/work/api.mjs'
import { INCIDENT_EVIDENCE_CHARS } from '../src/work/item.mjs'
import { migrateBacklog } from '../src/work/migrate.mjs'
import { readStore, writeStore } from '../src/work/store.mjs'

/** The trace's lines of 19:50 to 19:55 (the session part of each request id left out). */
const LIVE = [
  { request: 's-1795632601376-120', attempt: 1, sent: 1795632601376, arrived: 1795632601388, action: 'turn-ended', chat: 'Worker 2', marks: { lock: 0, body: 0, known: 0, begin: 0, fresh: 0, ctx: 0, action: 2189, decide: 28039, handout: 28040, answered: 28041 }, total: 28053, beforeBoard: 12, loopMax: 14250, cpuMax: 97, boardCpuMs: 13327 },
  { request: 's-1795632871164-26', attempt: 1, sent: 1795632871164, arrived: 1795632871167, action: 'next', chat: 'Main', marks: { lock: 0, body: 0, known: 0, begin: 0, fresh: 0, ctx: 8971, action: 11146, answered: 11146 }, total: 11149, beforeBoard: 3, loopMax: 2601, cpuMax: 99, boardCpuMs: 7047 },
  { request: 's-1795632900220-28', attempt: 1, sent: 1795632900220, arrived: 1795632908203, action: 'turn-ended', chat: 'Main', marks: { lock: 264, body: 264, known: 265, begin: 265, fresh: 265, ctx: 265, action: 701, answered: 701 }, total: 8684, beforeBoard: 7983, loopMax: 14306, cpuMax: 100, boardCpuMs: 874 },
  { request: 's-1795632884145-165', attempt: 1, sent: 1795632884145, arrived: 1795632884920, action: 'turn-ended', chat: 'Worker 5', marks: { lock: 812, body: 812, known: 812, begin: 812, fresh: 812, ctx: 812, action: 2294, answered: 29349 }, total: 30124, beforeBoard: 775, loopMax: 14306, cpuMax: 100, boardCpuMs: 11516 },
  { request: 's-1795632871164-26', attempt: 2, sent: 1795632871164, arrived: 1795632885689, action: 'next', chat: 'Main', marks: { lock: 43, body: 43, known: 43, begin: 43, fresh: 43, ctx: 27362, action: 29070, answered: 29071 }, total: 43596, beforeBoard: 14525, loopMax: 14306, cpuMax: 100, boardCpuMs: 12782 },
  { request: 's-1795632871164-26', attempt: 3, sent: 1795632871164, arrived: 1795632908202, action: 'next', chat: 'Main', marks: { lock: 265, body: 265, known: 266, begin: 266, fresh: 266, ctx: 9679, action: 11722, answered: 11741 }, total: 48779, beforeBoard: 37038, loopMax: 14306, cpuMax: 100, boardCpuMs: 14843 },
  { request: 's-1795632871164-26', attempt: 4, sent: 1795632871164, arrived: 1795632910258, action: 'next', chat: 'Main', marks: { lock: 9, body: 9, known: 9, begin: 9, fresh: 9, ctx: 7624, action: 9811, answered: 9836 }, total: 48930, beforeBoard: 39094, loopMax: 14306, cpuMax: 100, boardCpuMs: 13609 },
  { request: 's-1795632924311-167', attempt: 1, sent: 1795632924311, arrived: 1795632924313, action: 'turn-ended', chat: 'Worker 5', marks: { lock: 0, body: 0, known: 0, begin: 0, fresh: 0, ctx: 0, action: 856, decide: 7686, handout: 7702, answered: 7703 }, total: 7705, beforeBoard: 2, loopMax: 1390, cpuMax: 100, boardCpuMs: 10750 },
  // A quick call beside them counts for nothing.
  { request: 's-1795632930000-1', attempt: 1, sent: 1795632930000, arrived: 1795632930010, action: 'note', chat: 'Worker 1', marks: { lock: 0, answered: 120 }, total: 130, beforeBoard: 10, loopMax: 0, cpuMax: 60, boardCpuMs: 90 },
]
const AT = 1795632940000
const pad = n => String(n).padStart(2, '0')
const clock = ms => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` }

test('the cause of the slow calls of 19:50 to 19:55: where they waited, the board\'s CPU, the loop, the PC', () => {
  const pc = { at: 1795632905000, top: [{ name: 'msedge.exe', cores: 6.1 }, { name: 'node.exe', cores: 2.3 }] }
  const cause = slowCause(LIVE, { from: AT - 10 * 60_000, pc })
  // One per request: the five calls the chats waited on (Main's next of four arrivals by the one that took longest, B1631).
  assert.equal(cause.calls, 5)
  assert.equal(cause.from, 1795632601388)
  assert.deepEqual(cause.parts.map(([part]) => part), ['decide', 'ctx', 'answered', 'beforeBoard'])
  assert.equal(cause.parts.reduce((a, [, pct]) => a + pct, 0) <= 100, true)
  // The board's own CPU over the calls' time: 52 s of 123 s, the board computed part of it.
  assert.equal(cause.boardShare, Math.round(((13327 + 874 + 11516 + 13609 + 10750) / (28053 + 8684 + 30124 + 48930 + 7705)) * 100))
  assert.deepEqual([cause.cpuMax, cause.loopMax], [100, 14306])
  assert.deepEqual(cause.pc, pc)
  // A reading of the PC long before the slow calls is not theirs.
  assert.equal(slowCause(LIVE, { from: AT - 10 * 60_000, pc: { at: 1795632601388 - 5 * 60_000, top: pc.top } }).pc, null)
  // No slow call, no cause.
  assert.equal(slowCause(LIVE.slice(-1)), null)
})

test('board-slow cites the cause: a full PC and a busy board read apart, and the state build\'s way', () => {
  const pc = { at: 1795632905000, top: [{ name: 'msedge.exe', cores: 6.1 }, { name: 'node.exe', cores: 2.3 }] }
  const cause = { ...slowCause(LIVE, { from: AT - 10 * 60_000, pc }), build: 'thread' }
  const state = { lateCalls: [{ at: 1795632920000, ms: 48_930 }, { at: 1795632914000, ms: 30_124 }], slowCause: cause }
  const rule = WATCH_RULES.find(one => one.id === 'board-slow')
  const found = rule.check(buildView({ state, items: new Map(), now: AT }), { seen: new Map(), observed: [] })
  assert.equal(found.length, 1)
  const words = found[0].evidence.split('. ').find(part => part.startsWith('cause: '))
  assert.equal(words, `cause: 5 slow calls since ${clock(1795632601388)} waited in the hand-over's decide ${cause.parts[0][1]}%, the state it read ${cause.parts[1][1]}%, the answer ${cause.parts[2][1]}%, before the board took it ${cause.parts[3][1]}%`
    + `; slow next: the state it read 94% of 1 call; slow turn-ended: the hand-over's decide ${cause.slow[1].pct}% of 2 calls`
    + `; slow turn-ended: the answer ${cause.slow[2].pct}% of 1 call; slow turn-ended: before the board took it ${cause.slow[3].pct}% of 1 call`
    + `; the board's own CPU (its build thread included) was ${cause.boardShare}% of their time (the board computed part of it); the loop held up to 14.3 s; the PC's CPU up to 100%`
    + `; busiest at ${clock(1795632905000)}: msedge.exe 6.1 cores, node.exe 2.3 cores; the state is built in its thread`)
  // The same calls with the board idle beside them read as the PC's, and a board whose thread is off says so.
  const waited = { ...cause, boardShare: 12, build: 'loop' }
  const other = rule.check(buildView({ state: { ...state, slowCause: waited }, items: new Map(), now: AT }), { seen: new Map(), observed: [] })[0].evidence
  assert.match(other, /the board's own CPU was 12% of their time \(the board waited for the PC or the disk\)/)
  assert.match(other, /the newest state was built in the loop \(its thread failed\)\. answered /)
  // Without a cause the evidence is as before.
  const before = rule.check(buildView({ state: { lateCalls: state.lateCalls }, items: new Map(), now: AT }), { seen: new Map(), observed: [] })[0].evidence
  assert.ok(!before.includes('cause:'), before)
})

/** B1598 (X93, its fifth return): the trace's turn ends of 2026-11-28 17:23:25 to 17:23:42 (Main's quick one beside them), as kept. */
const BURST = [
  { request: 's-1795883006524-3', attempt: 1, sent: 1795883006524, arrived: 1795883006535, action: 'turn-ended', chat: 'Main', stateWhy: 'kept', rebuilds: 0, status: 200, marks: { lock: 0, body: 0, known: 0, begin: 0, fresh: 0, ctx: 0, action: 44, answered: 45 }, total: 56, beforeBoard: 11, inFlight: 3, loopMax: null, cpuMax: null, boardCpuMs: 78 },
  { request: 's-1795883005804-325', attempt: 1, sent: 1795883005804, arrived: 1795883005807, action: 'turn-ended', chat: 'Worker 5', stateWhy: 'kept', rebuilds: 2, status: 200, marks: { lock: 0, body: 0, known: 0, begin: 0, fresh: 0, ctx: 0, action: 48, decide: 5747, handout: 5747, answered: 5747 }, total: 5750, beforeBoard: 3, inFlight: 1, loopMax: 55, cpuMax: 100, boardCpuMs: 8750 },
  { request: 's-1795883005985-110', attempt: 1, sent: 1795883005985, arrived: 1795883005987, action: 'turn-ended', chat: 'Worker 3', stateWhy: 'kept', rebuilds: 4, status: 200, marks: { lock: 0, body: 0, known: 0, begin: 0, fresh: 0, ctx: 0, action: 97, decide: 12818, handout: 12818, answered: 12819 }, total: 12821, beforeBoard: 2, inFlight: 2, loopMax: 188, cpuMax: 100, boardCpuMs: 16641 },
  { request: 's-1795883006637-236', attempt: 1, sent: 1795883006637, arrived: 1795883006640, action: 'turn-ended', chat: 'Worker 2', stateWhy: 'kept', rebuilds: 6, status: 200, marks: { lock: 0, body: 0, known: 0, begin: 0, fresh: 0, ctx: 0, action: 38, decide: 16397, handout: 16397, answered: 16398 }, total: 16401, beforeBoard: 3, inFlight: 3, loopMax: 273, cpuMax: 100, boardCpuMs: 21625 },
  { request: 's-1795883008163-16', attempt: 1, sent: 1795883008163, arrived: 1795883008166, action: 'turn-ended', chat: 'Worker 8', stateWhy: 'kept', rebuilds: 8, status: 200, marks: { lock: 0, body: 0, known: 0, begin: 0, fresh: 0, ctx: 0, action: 42, decide: 19361, handout: 19361, answered: 19374 }, total: 19377, beforeBoard: 3, inFlight: 5, loopMax: 535, cpuMax: 100, boardCpuMs: 25094 },
  { request: 's-1795883011259-182', attempt: 1, sent: 1795883011259, arrived: 1795883011289, action: 'turn-ended', chat: 'Worker 10', stateWhy: 'kept', rebuilds: 8, status: 200, marks: { lock: 0, body: 0, known: 1, begin: 1, fresh: 1, ctx: 1, action: 771, decide: 19763, handout: 19763, answered: 19763 }, total: 19793, beforeBoard: 30, inFlight: 6, loopMax: 535, cpuMax: 86, boardCpuMs: 24611 },
  { request: 's-1795883011960-45', attempt: 1, sent: 1795883011960, arrived: 1795883012039, action: 'turn-ended', chat: 'Worker 1', stateWhy: 'kept', rebuilds: 9, status: 200, marks: { lock: 23, body: 25, known: 25, begin: 25, fresh: 25, ctx: 25, action: 187, decide: 20654, handout: 20655, answered: 20656 }, total: 20735, beforeBoard: 79, inFlight: 5, loopMax: 535, cpuMax: 75, boardCpuMs: 26454 },
  { request: 's-1795883018596-45', attempt: 1, sent: 1795883018596, arrived: 1795883018598, action: 'turn-ended', chat: 'Worker 4', stateWhy: 'kept', rebuilds: 8, status: 200, marks: { lock: 0, body: 0, known: 0, begin: 0, fresh: 0, ctx: 0, action: 266, decide: 15400, handout: 15400, answered: 15401 }, total: 15403, beforeBoard: 2, inFlight: 6, loopMax: 535, cpuMax: 74, boardCpuMs: 20860 },
  { request: 's-1795883022359-26', attempt: 1, sent: 1795883022359, arrived: 1795883022360, action: 'turn-ended', chat: 'Worker 9', stateWhy: 'kept', rebuilds: 7, status: 200, marks: { lock: 1, body: 1, known: 1, begin: 1, fresh: 1, ctx: 1, action: 34, decide: 13699, handout: 13699, answered: 13707 }, total: 13708, beforeBoard: 1, inFlight: 6, loopMax: 537, cpuMax: 58, boardCpuMs: 17578 },
]
const BURST_AT = 1795883030000

test('B1598: the 17:23 burst names its cause by code: the slowest action, its largest part, the calls in flight, the rebuilds in one call', () => {
  const cause = slowCause(BURST, { from: BURST_AT - 10 * 60_000 })
  // Main's quick turn end is no slow call; the eight workers' are.
  assert.equal(cause.calls, 8)
  const decide = [5747 - 48, 12818 - 97, 16397 - 38, 19361 - 42, 19763 - 771, 20654 - 187, 15400 - 266, 13699 - 34].reduce((a, b) => a + b, 0)
  const whole = BURST.slice(1).reduce((a, line) => a + Object.values(partsOf(line)).reduce((x, y) => x + y, 0), 0)
  assert.deepEqual(cause.slow, [{ action: 'turn-ended', part: 'decide', pct: Math.round((decide / whole) * 100), calls: 8, inFlight: 6, rebuilds: 9, afterWrite: 0 }])
  assert.ok(cause.slow[0].pct >= 95, `decide ${cause.slow[0].pct}%`)
  // None of these lines names its decision's read (a board before B1598): none counted.
  assert.deepEqual(cause.decideWhys, [])
  // After B1598 a decision that read the state anew says why; the kept ones count for nothing.
  const after = slowCause(BURST.map((line, index) => ({ ...line, decideWhy: index === 2 ? 'old' : index === 3 ? 'unknown' : index === 4 ? 'old' : 'kept' })), { from: BURST_AT - 10 * 60_000 })
  assert.deepEqual(after.decideWhys, [['old', 2], ['unknown', 1]])
  // The rule's evidence reads it.
  const rule = WATCH_RULES.find(one => one.id === 'board-slow')
  const state = { lateCalls: [{ at: 1795883027000, ms: 20_735 }, { at: 1795883031000, ms: 19_793 }], slowCause: { ...after, build: 'thread' } }
  const found = rule.check(buildView({ state, items: new Map(), now: BURST_AT + 5000 }), { seen: new Map(), observed: [] })
  assert.equal(found.length, 1)
  const words = found[0].evidence.split('. ').find(part => part.startsWith('cause: '))
  assert.ok(words.includes(`; slow turn-ended: the hand-over's decide ${cause.slow[0].pct}% of 8 calls, 6 in flight at most, up to 9 state rebuilds in one call; hand-overs decided after a whole read: old 2, unknown 1;`), words)
  // Without in flight or rebuilds in the trace (an older board's lines), those words are left out, not guessed.
  const bare = slowCause(BURST.map(({ inFlight, rebuilds, ...rest }) => rest), { from: BURST_AT - 10 * 60_000 })
  assert.deepEqual(bare.slow.map(one => [one.inFlight, one.rebuilds]), [[null, null]])
})

/**
 * B1631 (X93, B1598's proof hour): the seven calls over 5 s of 2026-11-30 15:15 to 16:15, as the board's trace kept them (the session
 * part of each request id left out). The cause named only the slowest action, so Worker 3's take of 15:34:25 stood behind another in
 * every 10 minutes that held it and was never named, and the second pause-state stood behind the first one's part until 15:41:27.
 */
const HOUR = [
  { request: 's-1796048762473-69', attempt: 1, sent: 1796048762473, arrived: 1796048762513, action: 'block', chat: 'Worker 3', stateWhy: 'kept', rebuilds: 0, status: 200, marks: { lock: 4043, body: 4043, known: 4043, begin: 4043, fresh: 4043, ctx: 4046, action: 4974, answered: 4975 }, total: 5015, beforeBoard: 40, inFlight: 1, loopMax: 3550, cpuMax: 96, boardCpuMs: 1922 },
  { request: 's-1796049042358-41', attempt: 1, sent: 1796049042358, arrived: 1796049042371, action: 'pause-state', chat: 'Advisor', stateWhy: 'kept', rebuilds: 1, status: 200, marks: { lock: 6, body: 7, known: 17, begin: 17, fresh: 6101, ctx: 6299, action: 6984, answered: 6986 }, total: 6999, beforeBoard: 13, inFlight: 1, loopMax: 95, cpuMax: 98, boardCpuMs: 9891 },
  { request: 's-1796049051204-72', attempt: 1, sent: 1796049051204, arrived: 1796049051215, action: 'next', chat: 'Worker 3', stateWhy: 'dirty', rebuilds: 2, status: 200, marks: { lock: 0, body: 1, known: 1, begin: 1, fresh: 1, ctx: 3891, action: 5313, answered: 5313 }, total: 5324, beforeBoard: 11, inFlight: 1, loopMax: 326, cpuMax: 97, boardCpuMs: 13266 },
  { request: 's-1796049086768-1', attempt: 1, sent: 1796049086768, arrived: 1796049086774, action: 'next', chat: 'Advisor', stateWhy: 'dirty', rebuilds: 2, status: 200, marks: { lock: 0, body: 0, known: 0, begin: 0, fresh: 0, ctx: 5465, action: 5784, answered: 5784 }, total: 5790, beforeBoard: 6, inFlight: 1, loopMax: 14, cpuMax: 100, boardCpuMs: 8969 },
  { request: 's-1796049265267-7', attempt: 1, sent: 1796049265267, arrived: 1796049265270, action: 'take', chat: 'Worker 3', stateWhy: 'dirty', rebuilds: 2, status: 200, marks: { lock: 0, body: 0, known: 0, begin: 0, fresh: 0, ctx: 3543, action: 5195, answered: 5196 }, total: 5199, beforeBoard: 3, inFlight: 1, loopMax: 22, cpuMax: 100, boardCpuMs: 8407 },
  { request: 's-1796049283283-17', attempt: 1, sent: 1796049283283, arrived: 1796049283285, action: 'pause-state', chat: 'Advisor', stateWhy: 'dirty', rebuilds: 1, status: 200, marks: { lock: 0, body: 0, known: 0, begin: 0, fresh: 0, ctx: 4880, action: 5804, answered: 5832 }, total: 5834, beforeBoard: 2, inFlight: 1, loopMax: 72, cpuMax: 98, boardCpuMs: 9906 },
  { request: 's-1796049296084-20', attempt: 1, sent: 1796049296084, arrived: 1796049296087, action: 'next', chat: 'Advisor', stateWhy: 'dirty', rebuilds: 2, status: 200, marks: { lock: 10, body: 11, known: 11, begin: 11, fresh: 11, ctx: 3898, action: 4984, answered: 5001 }, total: 5004, beforeBoard: 3, inFlight: 1, loopMax: 20, cpuMax: 89, boardCpuMs: 7405 },
]
/** Each call's own cause: its action, its largest part with that part's share, the calls in flight and the rebuilds during it. */
// B1749: and whether it read the state anew after a write (its `stateWhy` dirty).
const OWN = [['block', 'lock', 81, 1, 0, 0], ['pause-state', 'fresh', 87, 1, 1, 0], ['next', 'ctx', 73, 1, 2, 1], ['next', 'ctx', 94, 1, 2, 1], ['take', 'ctx', 68, 1, 2, 1], ['pause-state', 'ctx', 84, 1, 1, 1], ['next', 'ctx', 78, 1, 2, 1]]
const answeredAt = line => line.arrived + line.marks.answered
/** The cause the board makes at `now`: the calls answered by then, in its 10 minutes (server.mjs). */
const causeAt = now => slowCause(HOUR.filter(line => answeredAt(line) <= now), { from: now - 10 * 60_000 })

test('B1631: every slow call of the proof hour is named from its answer for 10 minutes, by its own action and largest part', () => {
  for (const [index, call] of HOUR.entries()) {
    const [action, part, pct, inFlight, rebuilds, afterWrite] = OWN[index]
    // On its own, the cause is the call's own.
    assert.deepEqual(slowCause([call]).slow, [{ action, part, pct, calls: 1, inFlight, rebuilds, afterWrite }])
    // Beside the others, at every second it is in the window: one entry of its action and its own part, with its calls in flight and rebuilds.
    let looked = 0
    for (let now = answeredAt(call); now - 10 * 60_000 <= answeredAt(call); now += 1000) {
      const named = causeAt(now).slow.filter(one => one.action === action && one.part === part)
      assert.deepEqual(named.map(one => [one.inFlight, one.rebuilds]), [[inFlight, rebuilds]], `${call.action} ${call.request} at ${clock(now)}`)
      looked += 1
    }
    assert.equal(looked, 601, `${call.request}: ${looked} looks`)
  }
})

test('B1631: right after the last one the cause and the rule\'s words name all five, the longest waited first, each with its own calls', () => {
  const now = answeredAt(HOUR.at(-1)) + 1000
  const cause = causeAt(now)
  assert.equal(cause.calls, 7)
  assert.deepEqual(cause.slow, [
    { action: 'next', part: 'ctx', pct: 82, calls: 3, inFlight: 1, rebuilds: 2, afterWrite: 3 },
    { action: 'pause-state', part: 'fresh', pct: 87, calls: 1, inFlight: 1, rebuilds: 1, afterWrite: 0 },
    { action: 'pause-state', part: 'ctx', pct: 84, calls: 1, inFlight: 1, rebuilds: 1, afterWrite: 1 },
    { action: 'take', part: 'ctx', pct: 68, calls: 1, inFlight: 1, rebuilds: 2, afterWrite: 1 },
    { action: 'block', part: 'lock', pct: 81, calls: 1, inFlight: 1, rebuilds: 0, afterWrite: 0 },
  ])
  // Two late calls open the rule (none of the hour's did: they took 5 to 7 s); its evidence names every entry, none cut.
  const rule = WATCH_RULES.find(one => one.id === 'board-slow')
  const state = { lateCalls: [{ at: now - 60_000, ms: 12_000 }, { at: now - 30_000, ms: 11_000 }], slowCause: { ...cause, build: 'thread' } }
  const [found] = rule.check(buildView({ state, items: new Map(), now }), { seen: new Map(), observed: [] })
  const words = found.evidence.split('. ').find(part => part.startsWith('cause: '))
  // B1749: each says how many of its calls waited for a whole read after a write; none when none did.
  assert.ok(words.includes('; slow next: the state it read 82% of 3 calls, 3 after a write, 1 in flight at most, up to 2 state rebuilds in one call'
    + '; slow pause-state: the check of its chat 87% of 1 call, 1 in flight at most, up to 1 state rebuild in one call'
    + '; slow pause-state: the state it read 84% of 1 call, 1 after a write, 1 in flight at most, up to 1 state rebuild in one call'
    + '; slow take: the state it read 68% of 1 call, 1 after a write, 1 in flight at most, up to 2 state rebuilds in one call'
    + '; slow block: the loop lock 81% of 1 call, 1 in flight at most, no state rebuild; the board\'s own CPU'), words)
})

test('B1631: a slow call without marked parts or without an action is named too', () => {
  const cause = slowCause([
    { request: 's-1796049296084-1', sent: 1796049296084, arrived: 1796049296087, action: 'take', marks: {}, total: 6000 },
    { request: null, arrived: 1796049297000, marks: { answered: 5500 } },
  ])
  assert.deepEqual(cause.slow, [
    { action: 'take', part: null, pct: null, calls: 1, inFlight: null, rebuilds: null, afterWrite: 0 },
    { action: '?', part: 'answered', pct: 100, calls: 1, inFlight: null, rebuilds: null, afterWrite: 0 },
  ])
  const rule = WATCH_RULES.find(one => one.id === 'board-slow')
  const now = 1796049310000
  const state = { lateCalls: [{ at: now - 2000, ms: 12_000 }, { at: now - 1000, ms: 11_000 }], slowCause: { ...cause, build: 'thread' } }
  const [found] = rule.check(buildView({ state, items: new Map(), now }), { seen: new Map(), observed: [] })
  assert.match(found.evidence, /; slow take: no part marked of 1 call; slow \?: the answer 100% of 1 call; the state is built in its thread\. answered /)
})

test('B1631: a call its mod repeated is named by the arrival that did the work, with its wait from the first send and the rebuilds of all its arrivals', () => {
  const SENT = 1796050000000
  let now = SENT
  let rebuilds = 0
  const tracer = callTracer({ now: () => now, rebuildsNow: () => rebuilds })
  const request = `s-${SENT}-7`
  // A take: the state 8 s, the store 3 s, 3 rebuilds meanwhile, its answer at 11 s; its mod gave up at 10 s (the connection closed).
  const first = tracer.open({ request })
  first.set({ action: 'take', chat: 'Worker 3' })
  first.mark('fresh')
  now += 8000
  first.mark('ctx')
  rebuilds += 3
  now += 2000
  first.end({ isCut: true })
  // Its repeat 2 s later gets the kept answer.
  now += 2000
  const again = tracer.open({ request })
  again.set({ action: 'take', repeat: true })
  now += 5
  again.mark('known')
  again.end()
  const cause = slowCause(tracer.lines())
  assert.equal(cause.calls, 1)
  assert.equal(cause.from, SENT)
  assert.deepEqual(cause.slow, [{ action: 'take', part: 'ctx', pct: 80, calls: 1, inFlight: 1, rebuilds: 3, afterWrite: 0 }])
  // The wait is the chat's, from its first send to the answer it got.
  assert.equal(waitedOf(slowCalls(tracer.lines())[0]), 12_005)
})

test('B1631: the rebuilds of a finished call are its handler\'s, never one its answer starts after it (clearAfterStepBoard, the refused go-live of 17:44)', () => {
  const SENT = 1796050000000
  let now = SENT
  let rebuilds = 4
  const tracer = callTracer({ now: () => now, rebuildsNow: () => rebuilds })
  const trace = tracer.open({ request: `s-${SENT}-1` })
  trace.set({ action: 'next', rebuilds: 0 })
  // The answer is out; the read it started in the background begins before its connection closes.
  rebuilds += 1
  now += 20
  assert.equal(trace.end().rebuilds, 0)
  // A kept answer's repeat says none, as before.
  assert.equal(tracer.open({ request: `s-${SENT}-2` }).end().rebuilds, undefined)
  // Cut off once its handler had said them: the handler's too.
  const late = tracer.open({ request: `s-${SENT}-3` })
  late.set({ rebuilds: 2 })
  rebuilds += 3
  assert.equal(late.end({ isCut: true }).rebuilds, 2)
})

test('B1631: a call cut off before its answer is named by the part it was in, never "the answer" (the turn ends of 2026-11-30 14:22, cut at 30 s in their decision)', () => {
  const cutAt = (action, marks) => {
    const SENT = 1796050000000
    let now = SENT
    const trace = callTracer({ now: () => now }).open({ request: `s-${SENT}-1` })
    trace.set({ action })
    for (const [mark, at] of marks) {
      now = SENT + at
      trace.mark(mark)
    }
    now = SENT + 30_000
    return slowCause([trace.end({ isCut: true })]).slow[0].part
  }
  // As Worker 1's turn end of 14:22:51: the store's answer after 0.9 s, then the decision until its mod gave up.
  assert.equal(cutAt('turn-ended', [['ctx', 0], ['action', 928]]), 'decide')
  assert.equal(cutAt('next', [['begin', 1], ['fresh', 5]]), 'ctx')
  assert.equal(cutAt('take', [['fresh', 5], ['ctx', 900]]), 'action')
  assert.equal(cutAt('next', [['ctx', 5], ['action', 900]]), 'answered')
  assert.equal(cutAt('next', []), 'lock')
  // A call answered in full keeps its answer's time under "the answer".
  assert.equal(slowCause([{ request: null, arrived: 1, action: 'turn-ended', marks: { action: 100, answered: 9000 } }]).slow[0].part, 'answered')
})

test('B1631: two calls of one chat with one request id are two calls: the slow one is named (Worker 8\'s next and pause-state of 2026-11-30 14:22:29, as kept)', () => {
  const lines = [
    { request: 's-1796044949392-3', attempt: 1, sent: 1796044949392, arrived: 1796044949396, action: 'next', rebuilds: 2, status: 200, marks: { lock: 0, body: 1, known: 1, begin: 1, fresh: 1, ctx: 5425, action: 6127, answered: 6146 }, total: 6150, beforeBoard: 4, inFlight: 12 },
    { request: 's-1796044949392-3', attempt: 2, sent: 1796044949392, arrived: 1796044949397, action: 'pause-state', rebuilds: 2, status: 200, marks: { lock: 0, body: 0, known: 0, begin: 0, fresh: 0, ctx: 5425, action: 6518, answered: 6539 }, total: 6544, beforeBoard: 5, inFlight: 13 },
  ]
  // Each group says its own calls in flight, never the most of all.
  assert.deepEqual(slowCause(lines).slow, [
    { action: 'pause-state', part: 'ctx', pct: 83, calls: 1, inFlight: 13, rebuilds: 2, afterWrite: 0 },
    { action: 'next', part: 'ctx', pct: 88, calls: 1, inFlight: 12, rebuilds: 2, afterWrite: 0 },
  ])
  // An arrival the board refused before it knew the action (its restart) is that call's first try, no call of its own.
  const refused = { request: 's-1796044949392-3', attempt: 1, sent: 1796044949392, arrived: 1796044949393, marks: { answered: 1 }, total: 6000, beforeBoard: 3 }
  assert.deepEqual(slowCalls([refused, lines[0]]).map(one => [one.action, one.arrivals, one.arrived, one.beforeBoard]), [['next', 2, 1796044949393, 3]])
  assert.deepEqual(slowCalls([refused, ...lines]).map(one => [one.action, one.arrivals, one.arrived]), [['next', 2, 1796044949393], ['pause-state', 1, 1796044949397]])
})

test('B1631: a slow call is named for 10 minutes from its answer, however long it took', () => {
  const arrived = 1796050000000
  const call = { request: `s-${arrived}-1`, sent: arrived, arrived, action: 'take', marks: { ctx: 600_000, answered: 610_000 }, total: 610_000, beforeBoard: 0 }
  const at = now => slowCause([call], { from: now - 10 * 60_000 })?.slow.map(one => one.action) ?? null
  assert.deepEqual(at(arrived + 611_000), ['take'])
  assert.deepEqual(at(arrived + 610_000 + 600_000), ['take'])
  assert.equal(at(arrived + 610_000 + 600_001), null)
})

/** A work store of its own in a temporary folder, the board's own calls on it, and the record of an incident. */
async function store(t) {
  const dir = await mkdtemp(join(tmpdir(), 'slow-cause-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  const now = answeredAt(HOUR.at(-1)) + 1000
  await writeStore(dir, migrateBacklog('# Backlog\n\n## Work\n- [ ] B12 A step\n', { now }), undefined, { now })
  return {
    work: body => workApi(body, { dir, now, prefix: '', roleOf: () => null, as: 'server' }),
    evidence: async id => (await readStore(dir)).items.get(id).head.get('Evidence'),
  }
}
/** board-slow's finding at `now` with the cause of `lines`, beside six late calls and three long stalls (X93's stored evidence was cut in the stalls, at 300 characters). */
function slowFinding(lines, now) {
  const rule = WATCH_RULES.find(one => one.id === 'board-slow')
  const lateCalls = [60, 50, 40, 30, 20, 10].map(s => ({ at: now - s * 1000, ms: 12_000 + s }))
  const requests = ['POST /api/bridge/work', 'POST /api/bridge/hands', 'POST /api/bridge/report', 'POST /api/bridge/take']
  const stalls = [90, 80, 70].map(s => ({ at: now - s * 1000, ms: 5700, kind: 'loop', requests, jobs: ['state rebuild', 'state build (thread)', 'sync', 'self-update'] }))
  const state = { lateCalls, stalls, slowCause: { ...slowCause(lines, { from: now - 10 * 60_000, stalls }), build: 'thread' } }
  const found = rule.check(buildView({ state, items: new Map(), now }), { seen: new Map(), observed: [] })
  assert.equal(found.length, 1)
  return found[0]
}

test('B1631: the incident\'s stored evidence still names every slow call of the proof hour, the cause first (until now it was cut at 300 characters, before the cause)', async t => {
  const s = await store(t)
  const found = slowFinding(HOUR, answeredAt(HOUR.at(-1)) + 1000)
  assert.ok(found.evidence.length > 300, `${found.evidence.length} characters`)
  const [id] = (await recordFindings([found], { work: s.work })).opened
  const kept = await s.evidence(id)
  // The readers that cut it shorter (the judge word at 240, work health at 80) show the cause.
  assert.match(kept, /^cause: 7 slow calls since /)
  for (const [action, words] of [['next', 'the state it read 82% of 3 calls, 3 after a write'], ['pause-state', 'the check of its chat 87% of 1 call'], ['pause-state', 'the state it read 84% of 1 call, 1 after a write'], ['take', 'the state it read 68% of 1 call, 1 after a write'], ['block', 'the loop lock 81% of 1 call']]) {
    assert.ok(kept.includes(`; slow ${action}: ${words}, 1 in flight at most, `), `${action}: ${kept}`)
  }
  // Seen again it is counted, and its newest evidence is kept as long.
  assert.deepEqual((await recordFindings([found], { work: s.work })).counted, [id])
  assert.equal(await s.evidence(id), kept)
  assert.ok(kept.length <= INCIDENT_EVIDENCE_CHARS)
})

test('B1631: a burst of slow calls of every kind stays within the incident\'s evidence: the longest waited in full, the rest by action and part, none left out', async t => {
  const s = await store(t)
  const now = answeredAt(HOUR.at(-1)) + 1000
  // 24 kinds of call (the trace keeps 30 characters of an action's name; a real one is 4 to 16).
  const name = n => `some-action-${String(n).padStart(2, '0')}`
  const burstOf = (many, nameOf) => Array.from({ length: many }, (_, n) => ({
    request: `s-${now - 60_000 + n}-1`, sent: now - 60_000 + n, arrived: now - 60_000 + n + 5, action: nameOf(n), marks: n % 2 === 0 ? { ctx: 5500, answered: 6000 } : { lock: 5500, answered: 6000 }, total: 20_000 - n * 100, beforeBoard: 5, inFlight: 12, rebuilds: 14,
  }))
  const found = slowFinding(burstOf(24, name), now)
  const [id] = (await recordFindings([found], { work: s.work })).opened
  const kept = await s.evidence(id)
  assert.ok(kept.length <= INCIDENT_EVIDENCE_CHARS, `${kept.length} characters`)
  assert.ok(kept.includes(`; slow ${name(0)}: the state it read 92% of 1 call, 12 in flight at most, up to 14 state rebuilds in one call; slow ${name(1)}: the loop lock `), kept)
  for (let n = 0; n < 24; n += 1) assert.ok(kept.includes(name(n)), `${name(n)} is not named: ${kept}`)
  // The last ones are named short, with their part, and none is only counted; the cause's other words still fit.
  assert.match(kept, /; also slow: some-action-\d\d \((?:the loop lock|the state it read)\), .*some-action-23 \(the loop lock\); .*the state is built in its thread/)
  assert.ok(!/and \d+ more/.test(kept), kept)
  // So many that not even their short names fit (80, each of 30 characters): the rest is counted, never cut away unsaid.
  const many = slowFinding(burstOf(80, n => `some-action-${String(n).padStart(2, '0')}`.padEnd(30, 'x')), now)
  const [other] = (await recordFindings([{ ...many, key: 'board-slow other' }], { work: s.work })).opened
  const cut = await s.evidence(other)
  const [, more] = /, and (\d+) more; .*the state is built in its thread/.exec(cut) ?? []
  assert.equal(new Set(cut.match(/some-action-\d\dx+/g)).size + Number(more), 80, cut)
  assert.ok(cut.length <= INCIDENT_EVIDENCE_CHARS, `${cut.length} characters`)
})

test('the PC\'s busiest programs: two listings 3 s apart, by name, in cores; looked up at most every 2 min', async () => {
  const before = [{ pid: 1, name: 'msedge.exe', cpuMs: 1000, created: 5 }, { pid: 2, name: 'msedge.exe', cpuMs: 0, created: 5 }, { pid: 3, name: 'node.exe', cpuMs: 500, created: 5 }, { pid: 4, name: 'idle.exe', cpuMs: 0, created: 5 }]
  const after = [{ pid: 1, name: 'msedge.exe', cpuMs: 10_000, created: 5 }, { pid: 2, name: 'msedge.exe', cpuMs: 9_300, created: 5 }, { pid: 3, name: 'node.exe', cpuMs: 7_400, created: 5 }, { pid: 4, name: 'idle.exe', cpuMs: 100, created: 5 }, { pid: 9, name: 'new.exe', cpuMs: 9_000, created: 6 }]
  assert.deepEqual(busiestOf(before, after, 3000), [{ name: 'msedge.exe', cores: 6.1 }, { name: 'node.exe', cores: 2.3 }])
  let now = 0
  let lists = 0
  const keeper = pcTop({ list: async () => (++lists % 2 === 1 ? before : after), now: () => now, wait: async () => {} })
  await keeper.look()
  assert.deepEqual(keeper.latest(), { at: 0, top: [{ name: 'msedge.exe', cores: 6.1 }, { name: 'node.exe', cores: 2.3 }] })
  now = 60_000
  await keeper.look()
  assert.equal(lists, 2)
  now = 121_000
  await keeper.look()
  assert.equal(lists, 4)
  assert.equal(pcTop({ list: null }).latest(), null)
  // The verifier: a listing that takes 1.5 s on a full PC makes the gap 4.5 s, not the 3 s waited.
  let slowNow = 0
  let slowLists = 0
  const slow = pcTop({ list: async () => { slowNow += 1500; return ++slowLists === 1 ? before : after }, now: () => slowNow, wait: async ms => { slowNow += ms } })
  await slow.look()
  assert.deepEqual(slow.latest().top, busiestOf(before, after, 4500))
  assert.deepEqual(slow.latest().top[0], { name: 'msedge.exe', cores: 4.1 })
})

// B1579 (X93, the rest): the loop stalls beside the slow calls name who held the loop, by the rebuild marks: a part of the state rebuild,
// or another job. The live case of 2026-11-27 21:12:21: a loop stall of 11.2 s with a state rebuild in flight, while sync and the check of
// B1535 ran; the rebuild's blocks then held the loop under 100 ms each, so the stall reads as the job sync's, not the rebuild's.
test('B1579, the 21:12:21 case: a stall no rebuild part held reads as the other job\'s; one a part held names that part', () => {
  const at = new Date(2026, 10, 27, 21, 12, 21).getTime()
  const call = { request: 's-1-1', attempt: 1, sent: at - 6000, arrived: at - 5990, action: 'turn-ended', chat: 'Worker 2', marks: { decide: 5900, answered: 6000 }, total: 6000, beforeBoard: 10, loopMax: 11_200, cpuMax: 96, boardCpuMs: 5000 }
  const stall = { at, ms: 11_200, kind: 'loop', requests: [], jobs: ['state rebuild', 'state build (thread)', 'sync', 'check:B1535'] }
  // The rebuild's blocks then: the copy in and the copy back, each under 100 ms, the copy in before the stall began.
  const quiet = [{ part: 'copyIn', at: at - 12_000, ms: 30 }, { part: 'copyBack', at: at - 5000, ms: 60 }]
  const cause = slowCause([call], { from: at - 10 * 60_000, stalls: withHolds([stall], quiet) })
  assert.deepEqual(cause.holders, [['job:sync', 1]])
  // A copy back of 4.2 s inside both stalls held them (a state four times today's on a full PC).
  const big = [{ part: 'copyBack', at: at - 3000, ms: 4200 }]
  const held = slowCause([call], { from: at - 10 * 60_000, stalls: withHolds([stall, { ...stall, at: at + 1000, ms: 4300 }], big) })
  assert.deepEqual(held.holders, [['copyBack', 2]])
  const rule = WATCH_RULES.find(one => one.id === 'board-slow')
  const words = state => rule.check(buildView({ state, items: new Map(), now: at + 60_000 }), { seen: new Map(), observed: [] })[0].evidence
  const late = [{ at: at - 60_000, ms: 30_000 }, { at, ms: 28_000 }]
  assert.match(words({ lateCalls: late, slowCause: { ...cause, build: 'thread' } }), /; the loop stalls then were held by the job sync 1\. answered /)
  assert.match(words({ lateCalls: late, slowCause: { ...held, build: 'thread' } }), /; the loop stalls then were held by the state rebuild's copy back 2\. answered /)
  // The stall itself in the evidence names its holder too.
  assert.match(words({ lateCalls: late, stalls: withHolds([{ ...stall, at: at + 1000, ms: 4300 }], big), slowCause: null }), /held by the state rebuild's copy back 4\.2 s/)
})

test('B1718 (chat 1\'s short check R4): two slow groups of one action and part that waited for different things read apart in the short form too', async t => {
  const s = await store(t)
  const now = answeredAt(HOUR.at(-1)) + 1000
  const name = n => `some-action-${String(n).padStart(2, '0')}`
  const bulk = Array.from({ length: 24 }, (_, n) => ({
    request: `s-${now - 60_000 + n}-1`, sent: now - 60_000 + n, arrived: now - 60_000 + n + 5, action: name(n), marks: { ctx: 5500, answered: 6000 }, total: 20_000 - n * 100, beforeBoard: 5, inFlight: 12, rebuilds: 14,
  }))
  // Two takes that waited in the store's part, one for git and one for a flush: the shortest waited, so named short, last.
  const take = (n, wait) => ({
    request: `s-${now - 50_000 + n}-1`, sent: now - 50_000 + n, arrived: now - 50_000 + n + 5, action: 'take', marks: { ctx: 10, action: 5500, answered: 5600 }, total: 5610 - n, beforeBoard: 5,
    waits: { action: { [wait]: 5000, rest: 490 } },
  })
  const found = slowFinding([...bulk, take(1, 'git'), take(2, 'flush')], now)
  const [id] = (await recordFindings([found], { work: s.work })).opened
  const kept = await s.evidence(id)
  // Clean-up 2 (B1718 S3): the evidence as the rule made it is longer than the store keeps, so the two short forms below stand in the cut text.
  assert.ok(found.evidence.length > INCIDENT_EVIDENCE_CHARS && kept.length <= INCIDENT_EVIDENCE_CHARS, `${found.evidence.length} made, ${kept.length} kept`)
  assert.match(kept, /; also slow: .*take \(the store: git\)/, kept)
  assert.match(kept, /; also slow: .*take \(the store: flush\)/, kept)
})
