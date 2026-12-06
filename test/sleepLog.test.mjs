// Away part 6, the sleep rule (src/sleepLog.mjs): what Windows' own log says of an Away's window, read by event id, source and time only.
// A fake reader and a clock of their own: a sleep, a restart, the 14 November crash (never a sleep), a hang, a log that does not reach
// back, modern standby, a sleep without its wake, a log that does not answer, two Aways in one day. No test calls PowerShell.

import assert from 'node:assert/strict'
import test from 'node:test'

import { EVENT_LOG, KERNEL_GENERAL, KERNEL_POWER, READ_BEFORE_MS, TROUBLESHOOTER, WANTED, parseSleepLog, pcOf, readSleepLog, sleepScript } from '../src/sleepLog.mjs'

const MIN = 60_000
const at = (d, h, m = 0, s = 0) => new Date(2026, 10, d, h, m, s).getTime()
const e = (provider, id, ms, more = {}) => ({ provider, id, at: ms, sleepAt: null, wakeAt: null, ...more })
const goes = ms => e(KERNEL_POWER, 42, ms)
const woke = (ms, sleepAt = null, wakeAt = null) => e(TROUBLESHOOTER, 1, ms, { sleepAt, wakeAt })
const start = ms => e(KERNEL_GENERAL, 12, ms)
const stop = ms => e(KERNEL_GENERAL, 13, ms)
const crash = ms => e(KERNEL_POWER, 41, ms)
const dirty = ms => e(EVENT_LOG, 6008, ms)
const log = (events, oldest = at(1, 0)) => ({ ok: true, oldest, events })

test('a sleep: "slept from-to", from the 42 and the wake time of the 1; no "no sleep seen"', () => {
  const pc = pcOf(log([goes(at(14, 3, 30, 7)), woke(at(14, 8, 8, 30), at(14, 3, 30, 9), at(14, 8, 7, 59))]), { from: at(14, 1), to: at(14, 12), readAt: 5 })
  assert.deepEqual(pc, { lines: [{ kind: 'sleep', from: at(14, 3, 30, 7), to: at(14, 8, 7, 59) }], noSleepSeen: false, notKnown: null, readAt: 5 })
})

test('a wake whose own data lacks the times: its 42 and its own time; one with neither a 42 nor a sleep time is not known', () => {
  const pc = pcOf(log([goes(at(14, 3)), woke(at(14, 8))]), { from: at(14, 1), to: at(14, 12) })
  assert.deepEqual(pc.lines, [{ kind: 'sleep', from: at(14, 3), to: at(14, 8) }])
  const only = pcOf(log([woke(at(14, 8), at(14, 3), at(14, 7, 59))]), { from: at(14, 1), to: at(14, 12) })
  assert.deepEqual(only.lines, [{ kind: 'sleep', from: at(14, 3), to: at(14, 7, 59) }], 'the 1 alone carries both times')
  const none = pcOf(log([woke(at(14, 8))]), { from: at(14, 1), to: at(14, 12) })
  assert.deepEqual([none.lines, none.noSleepSeen, none.notKnown], [[], false, 'a wake without its sleep time'])
})

test('a restart is its own line, never a sleep: clean (13 then 12) with its stop time', () => {
  const pc = pcOf(log([stop(at(30, 14, 5)), start(at(30, 14, 7))]), { from: at(30, 9), to: at(30, 18) })
  assert.deepEqual(pc, { lines: [{ kind: 'restart', at: at(30, 14, 7), unexpected: false, stoppedAt: at(30, 14, 5) }], noSleepSeen: true, notKnown: null, readAt: null })
})

test('the 14 November crash (PC crashed 08:09:00-08:12:14; unexpected end, start 08:09:46): "the PC restarted", unexpected, never a sleep', () => {
  // The night's sleep before it (03:30-08:08) is outside this Away's window; the crash is in it.
  const events = [goes(at(14, 3, 30, 7)), woke(at(14, 8, 8, 30), at(14, 3, 30, 9), at(14, 8, 7, 59)), start(at(14, 8, 9, 46)), crash(at(14, 8, 9, 57)), dirty(at(14, 8, 10, 5))]
  const pc = pcOf(log(events), { from: at(14, 8, 9), to: at(14, 8, 12, 14) })
  assert.deepEqual(pc.lines, [{ kind: 'restart', at: at(14, 8, 9, 46), unexpected: true, stoppedAt: null }])
  assert.equal(pc.lines.some(line => line.kind === 'sleep'), false)
  assert.equal(pc.notKnown, null)
  // Seen over the whole morning: the sleep and the crash, each its own line, in time order.
  const morning = pcOf(log(events), { from: at(14, 1), to: at(14, 12) })
  assert.deepEqual(morning.lines.map(line => line.kind), ['sleep', 'restart'])
  assert.equal(morning.lines[1].unexpected, true)
})

test('an unexpected end written with no start near it still stands for a restart; a 41 and a 6008 at one start make one line', () => {
  const pc = pcOf(log([crash(at(20, 10))]), { from: at(20, 9), to: at(20, 12) })
  assert.deepEqual(pc.lines, [{ kind: 'restart', at: at(20, 10), unexpected: true, stoppedAt: null }])
  const both = pcOf(log([start(at(20, 10)), crash(at(20, 10, 0, 20)), dirty(at(20, 10, 0, 40))]), { from: at(20, 9), to: at(20, 12) })
  assert.equal(both.lines.length, 1)
})

test('a hang (nothing in the log): "no sleep seen" only when the log reaches back to the start; else not known', () => {
  const covered = pcOf(log([], at(1, 0)), { from: at(20, 9), to: at(20, 12) })
  assert.deepEqual([covered.lines, covered.noSleepSeen, covered.notKnown], [[], true, null])
  const short = pcOf(log([], at(20, 10)), { from: at(20, 9), to: at(20, 12) })
  assert.deepEqual([short.noSleepSeen, short.notKnown], [false, "Windows' log does not reach back to when Away went on"])
  const unknownOldest = pcOf(log([], null), { from: at(20, 9), to: at(20, 12) })
  assert.equal(unknownOldest.noSleepSeen, false)
})

test('a sleep without its wake (the log ends, or the PC started anew) is not known; the sleeps that are whole still show', () => {
  const open = pcOf(log([goes(at(20, 10)), woke(at(20, 11), at(20, 10), at(20, 10, 59)), goes(at(20, 11, 30))]), { from: at(20, 9), to: at(20, 12) })
  assert.deepEqual([open.lines.length, open.noSleepSeen, open.notKnown], [1, false, 'a sleep without its wake'])
  const reborn = pcOf(log([goes(at(20, 10)), start(at(20, 11))]), { from: at(20, 9), to: at(20, 12) })
  assert.deepEqual(reborn.lines, [{ kind: 'restart', at: at(20, 11), unexpected: false, stoppedAt: null }])
  assert.equal(reborn.notKnown, 'a sleep without its wake (the PC started anew)')
})

test('modern standby ids in the window: not known', () => {
  const pc = pcOf(log([e(KERNEL_POWER, 506, at(20, 10)), e(KERNEL_POWER, 507, at(20, 11))]), { from: at(20, 9), to: at(20, 12) })
  assert.deepEqual([pc.noSleepSeen, pc.notKnown], [false, 'this PC used modern standby, which the rule cannot read'])
})

test('Away ended by its time while the PC slept: the wake comes after the window, the sleep still shows', () => {
  const pc = pcOf(log([goes(at(20, 23)), woke(at(21, 8, 0, 30), at(20, 23), at(21, 8))]), { from: at(20, 18), to: at(21, 6) })
  assert.deepEqual(pc.lines, [{ kind: 'sleep', from: at(20, 23), to: at(21, 8) }])
})

test('two Aways in one day: each sees only the sleeps that overlap its own window', () => {
  const events = [goes(at(15, 2, 48)), woke(at(15, 3, 45, 10), at(15, 2, 48), at(15, 3, 45)), goes(at(15, 7, 45)), woke(at(15, 23, 11, 5), at(15, 7, 45), at(15, 23, 11))]
  assert.deepEqual(pcOf(log(events), { from: at(15, 1), to: at(15, 5) }).lines, [{ kind: 'sleep', from: at(15, 2, 48), to: at(15, 3, 45) }])
  assert.deepEqual(pcOf(log(events), { from: at(15, 6), to: at(15, 23, 30) }).lines, [{ kind: 'sleep', from: at(15, 7, 45), to: at(15, 23, 11) }])
  assert.deepEqual(pcOf(log(events), { from: at(15, 4), to: at(15, 7) }).lines, [])
})

test('a log that does not answer: not known, with the reason; the reader never throws', async () => {
  const failed = await readSleepLog({ from: at(20, 9), run: async () => { throw new Error('PowerShell did not answer in 20 s') } })
  assert.deepEqual(failed, { ok: false, why: "Windows' log did not answer (PowerShell did not answer in 20 s)" })
  assert.deepEqual(pcOf(failed, { from: at(20, 9), to: at(20, 12), readAt: 9 }), { lines: [], noSleepSeen: false, notKnown: "Windows' log did not answer (PowerShell did not answer in 20 s)", readAt: 9 })
  for (const text of ['', 'not json', '42', '"x"']) assert.equal((await readSleepLog({ from: 1, run: async () => text })).ok, false, text)
  assert.equal(pcOf(undefined, { from: 1, to: 2 }).noSleepSeen, false)
})

test('the reader: the script it runs reads from an hour before the window, with the time limit; its answer parsed (one event, none, a mark)', async () => {
  const calls = []
  const answer = JSON.stringify({ oldest: 100, events: { id: 42, provider: KERNEL_POWER, at: 500, sleepAt: null, wakeAt: null } })
  const read = await readSleepLog({ from: at(20, 9), timeoutMs: 1234, run: async (script, ms) => { calls.push([script, ms]); return `﻿${answer}` } })
  assert.deepEqual(read, { ok: true, oldest: 100, events: [{ id: 42, provider: KERNEL_POWER, at: 500, sleepAt: null, wakeAt: null }] })
  assert.equal(calls[0][1], 1234)
  assert.ok(calls[0][0].includes(`FromUnixTimeMilliseconds(${at(20, 9) - READ_BEFORE_MS})`))
  assert.deepEqual(parseSleepLog('{"oldest":null,"events":null}'), { oldest: null, events: [] })
  assert.deepEqual(parseSleepLog('{"oldest":1,"events":[{"id":1,"provider":"x","at":9},{"id":42,"provider":"y","at":3},{"id":"x"}]}').events.map(one => one.at), [3, 9])
})

test('the script reads ids, sources and times only: never a message, read-only, every wanted id named', () => {
  const script = sleepScript(at(20, 9))
  assert.doesNotMatch(script, /\.Message\b|FormatDescription|Clear-EventLog|Remove-|Set-|Limit-EventLog|wevtutil/)
  assert.match(script, /Get-WinEvent -FilterHashtable/)
  assert.match(script, /NoMatchingEventsFound/)
  for (const [provider, ids] of Object.entries(WANTED)) assert.ok(script.includes(`P = '${provider}'; I = @(${ids.join(', ')})`), provider)
})
