// F148: the mode-writer board holds the PC awake on its own while work is in flight. The PC idle-slept 10:03-13:20 on 2026-12-08 in the
// middle of a go-live (fix list 1187, 958 before it): the hooks hold the PC only while a chat's turn runs, and Away needs the person's
// click. Work in flight: the landing lock (data/landing.lock) exists, or the test queue (tools/one-at-a-time.mjs, read by
// src/testQueue.mjs) holds a slot or has a ticket in its queue or settle room. A run that waits for an idle PC is no work: it waits for
// the PC to have nothing to do. The pair is Away's own machinery (src/away.mjs `keepers`) under its own names (`-Name work`, and `work2` at each renewal, F172): its own
// locks, its own stop file and its own log, so it never ends the person's pair, Away's pair or a chat's. Away stays as it is.

import { WORK_PAIR_NAME } from './away.mjs'
import { goLiveNow } from './landing.mjs'

/**
 * F148 review round 2: whether a landing runs by the lock in the data folder `dir`: the board's one rule (src/landing.mjs `goLiveNow`:
 * a fresh beat and a live pid), never the lock file alone, which a cut-off land.ps1 leaves behind (the PC would never sleep).
 */
export const landingInFlight = (dir, now = Date.now()) => goLiveNow(dir, now) !== null

/** The pair is stopped this long after the last work ended (ms). */
export const WORK_QUIET_MS = 15 * 60_000
/** The guard is asked for this long at a start (ms): a board that dies never holds the PC awake longer; while work goes on a pair that ended is started again at its end (F172: the keepers' renewal timer). */
export const WORK_ASK_MS = 2 * 60 * 60_000

/** Whether work is in flight: the landing lock exists, or the queue holds a run that is not waiting for an idle PC. PURE. */
export function workInFlight({ landing = false, queue = [] } = {}) {
  return landing === true || (Array.isArray(queue) && queue.some(run => run?.idle !== true))
}

/**
 * The work pair. `pair` is a `keepers({ name: WORK_PAIR_NAME, ... })` of src/away.mjs; `inFlight()` reads whether work is in flight now
 * (a failing read counts as none). `wanted()` on every pass of the CPU limiter: whether it needs a listing (the pair is wanted, or its
 * keepers want one). `hear(listing)` on every listing: the pair is started (once: the keepers start again at the pair's end by their
 * renewal timer, F172, or when no listing shows it, never within 2 minutes) while work is in flight and for WORK_QUIET_MS after it ended, then stopped by its stop file. Without work seen
 * in this run the pair is not wanted. `log(line)` hears each start and end of the wish.
 */
export function workAwake({ pair, inFlight, now = Date.now, quietMs = WORK_QUIET_MS, askMs = WORK_ASK_MS, log = () => {} }) {
  let lastWorkAt = -Infinity
  let isOn = false
  const look = () => {
    let busy = false
    try { busy = inFlight() === true } catch {}
    if (busy) lastWorkAt = now()
    const on = now() - lastWorkAt < quietMs
    if (on !== isOn) {
      isOn = on
      log(on ? 'Work in flight: the board holds the PC awake (keep-awake pair "work").' : `No work for ${Math.round(quietMs / 60_000)} minutes: the board lets the PC sleep again (keep-awake pair "work" stops).`)
      // Off: the keepers hear it at once, so they ask for listings until the stop file is written.
      if (!on) pair.sync(null, null)
    }
    return on
  }
  return {
    wanted: () => look() || pair.wantsListing(),
    hear(listing) {
      const on = look()
      // F172: a wish without an until (asked for askMs at each start), so the keepers renew the pair at its end, never at the next look.
      return pair.sync(on ? { ask: askMs } : null, listing)
    },
    isOn: () => isOn,
    pair: WORK_PAIR_NAME,
  }
}
