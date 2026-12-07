// S6 (PC plan; chat 1's review, 2026-12-06): the one table of a heavy run's priority words (tools/one-at-a-time.mjs FENCE_PRIORITY gives
// them as HEAVY_RUN_PRIORITY). Each word's Win32 priority class (Win32_ProcessStartup.PriorityClass, for a keeper made through WMI:
// src/keeperStart.mjs) and its nice value (os.setPriority, for the test files tools/test.mjs starts). A word not in it is no fence's:
// test/fencePriority.test.mjs checks that every word the queue gives is here.
import os from 'node:os'

export const FENCE_PRIORITIES = Object.freeze({
  BelowNormal: Object.freeze({ win32Class: 16384, nice: os.constants.priority.PRIORITY_BELOW_NORMAL }),
  Idle: Object.freeze({ win32Class: 64, nice: os.constants.priority.PRIORITY_LOW }),
})

/** The table's entry for a priority word (`{ win32Class, nice }`), or null for any other value. PURE. */
export const fencePriority = word => (typeof word === 'string' && Object.hasOwn(FENCE_PRIORITIES, word) ? FENCE_PRIORITIES[word] : null)
