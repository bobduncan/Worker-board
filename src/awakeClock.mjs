// F95 (2026-11-30): a clock that counts only the time the PC is awake, for every limit on a test run. The real cases: the full run of
// 2026-11-28 23:00Z and the one of 2026-11-30 08:41Z were ended as "stalled" seconds after the PC woke, and three go-lives hit their
// 60-minute clock within 10 s of a wake. The threshold is the test queue's own (tools/one-at-a-time.mjs sleepGapOf, S3): a gap between
// two looks well over the look's beat is a sleep, never a hang (whoever looks only waits, so its own timers are never held up by
// work). No timer alone: on this PC libuv's timers count the time asleep. tools/land.ps1 is PowerShell and asks
// `tools/landing.mjs awake-gap` for the threshold.

import { sleepGapOf } from '../tools/one-at-a-time.mjs'

/**
 * A clock of the awake time since it was made. Read it at every look (at least once every `beatMs`) and at every event whose moment
 * counts (an output of the run): a moment taken without a read, between a wake and the first look, would lie a whole sleep ahead, and
 * hide a real stall that long. `read()` gives the awake milliseconds, `slept()` the time asleep it left out so far. `now` is the wall clock.
 */
export function awakeClock({ beatMs, now = Date.now }) {
  const gapMs = sleepGapOf(beatMs)
  const began = now()
  let last = began
  let slept = 0
  return {
    read() {
      const at = now()
      if (at - last > gapMs) slept += at - last - beatMs
      last = at
      return at - began - slept
    },
    slept: () => slept,
  }
}
