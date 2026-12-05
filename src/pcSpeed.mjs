// How fast the PC is during a go-live's check (One check, 2026-11-30). Right before its main run, in its slot, tools/test.mjs --gate times
// small program starts and says how they went, with the CPU level. After the run it says how long that took, awake, and whether it was
// slow. land.ps1 puts both in the landing line (src/landing.mjs checkOf). These are measures and a warning: they never refuse.
// Why: the checks got slower for days without anyone knowing that the PC itself was slow (F93).

import { spawnSync } from 'node:child_process'

/** How many small programs are started, one after the other, and how long one may take before it counts as failed. */
export const STARTS = 12
const START_MAX_MS = 5000
/**
 * A main run's normal time, in minutes awake: fixed, changed only by hand. The 8 go-lives of 2026-11-30 14:33-15:31, after the PC's
 * restart, took 5.0-6.4 (median 5.7) with 653-662 files. Over SLOW_TIMES that is slow.
 */
export const NORMAL_MIN = 6
export const SLOW_TIMES = 1.5

/** Starts a small program and waits for it: whether that worked. */
const startOne = () => {
  const [program, args] = process.platform === 'win32' ? ['cmd.exe', ['/d', '/c', 'exit 0']] : ['sh', ['-c', 'exit 0']]
  return spawnSync(program, args, { stdio: 'ignore', windowsHide: true, timeout: START_MAX_MS }).status === 0
}

/**
 * Times `count` starts of a small program: `{ of, failed, medianMs, highestMs }`, in whole milliseconds over the starts that worked
 * (null when none did). `start` starts one and says whether it worked (one that throws failed); `clock` is in milliseconds.
 */
export function timeStarts({ count = STARTS, start = startOne, clock = () => performance.now() } = {}) {
  const took = []
  for (let n = 0; n < count; n += 1) {
    const from = clock()
    let worked = false
    try {
      worked = start()
    } catch {
      // it could not even be started: a failed one
    }
    if (worked) took.push(clock() - from)
  }
  took.sort((a, b) => a - b)
  const half = took.length / 2
  const median = took.length === 0 ? null : (took[Math.ceil(half) - 1] + took[Math.floor(half)]) / 2
  return { of: count, failed: count - took.length, medianMs: median === null ? null : Math.round(median), highestMs: median === null ? null : Math.round(took.at(-1)) }
}

/** The CPU level a heavy run was given, from its fence's priority (S5, tools/one-at-a-time.mjs): `full`, `low`, or null when unfenced. PURE. */
export const levelOf = env => ({ BelowNormal: 'full', Idle: 'low' })[env.HEAVY_RUN_PRIORITY] ?? null

/** The log's line on the starts and the level. PURE. */
export function startsLine({ of, failed, medianMs, highestMs }, level) {
  const times = medianMs === null ? 'none worked' : `median ${medianMs} ms, highest ${highestMs} ms`
  return `pc speed: ${of} program starts, ${times}, ${failed} failed; CPU level ${level ?? 'unknown'}`
}

/** The log's line on how long the main run took (`awakeMs`), with the warning when it was slow. PURE. */
export function mainRunLine(awakeMs) {
  const minutes = awakeMs / 60_000
  const most = NORMAL_MIN * SLOW_TIMES
  return `main run: ${minutes.toFixed(1)} min awake${minutes > most ? `, slow: over ${most} min (${SLOW_TIMES} times the normal ${NORMAL_MIN})` : ''}`
}
