// Signals change 1 (2026-10-31): the board tells the page the truth about itself. When the board ends it writes
// data/stop.json ({ at, why }); the next start reads it into the gap line it writes (src/history.mjs `startGap`), and the
// state carries `board`: the board's own clock, when its work loop last ran, whether it is about to leave, and why it was
// off (for 15 minutes after a start). The page's banner (public/board.js `bannerOf`) reads only this.

import { readFileSync, rmSync, writeFileSync } from 'node:fs'

import { START_HOWS } from './history.mjs'
import { START_ANEW } from './keeper.mjs'

/** The reasons a board ends, as the stop record and the gap line say them. */
export const STOP_WHYS = ['restart', 'stopped', 'crash']
/** How long after a start that found a gap the state says why the board was off. */
export const LAST_STOP_SHOWN_MS = 15 * 60_000

/**
 * Why the board ends, from the code it ends with: START_ANEW is a restart for a new version; 0 is a stop (the signals
 * SIGINT, SIGTERM and SIGHUP and the keeper's disconnect all end the board with `process.exit(0)`); any other code, also
 * the one an uncaught error ends with, is a crash.
 */
export function stopWhy({ code }) {
  if (code === START_ANEW) return 'restart'
  if (code === 0) return 'stopped'
  return 'crash'
}

/**
 * Gap 2 of the live proof: a restart with nothing running would end the board within milliseconds, and the page, asking every
 * `refreshSeconds`, almost never got an answer saying `leaving`. So the board keeps answering for this long after it
 * decided to leave (one refresh and a second over), then ends.
 */
export const leavingNoticeMs = refreshSeconds => (Number.isFinite(refreshSeconds) ? refreshSeconds : 30) * 1000 + 1000

/**
 * B1726: how long a planned restart or a shutdown waits in all, from the moment the board decided to leave, for what still
 * runs or is not on file (loops.mjs `restWork`). The page's notice (`leavingNoticeMs`) is over before the board ends in any case.
 */
export const REST_LIMIT_MS = 30_000

/**
 * B1726: what runs now that a restart waits for and that no other list holds: calls being answered and the runs after an
 * answer. `begin(name)` answers the end to call once; `names()` what is still open.
 */
export function openWork() {
  const open = new Map()
  let last = 0
  return {
    begin(name) {
      const key = ++last
      open.set(key, name)
      return () => { open.delete(key) }
    },
    names: () => [...open.values()],
  }
}

/** B1726: the one name of the kept words that are not on file yet, as long as the wait runs (`namedCut` says more of those cut). */
const KEPT_NAME = 'words not on file yet'

/** B1726: the cut names with the kept words' count and the chats they were for (`to`): never their text, never a session id. */
export function namedCut(cut, to) {
  return cut.map(name => (name === KEPT_NAME && to.length > 0 ? `${to.length} ${KEPT_NAME} (to ${[...new Set(to)].join(', to ')})` : name))
}

/**
 * B1726: `runLater` whose runs a restart waits for, by name (`open`, `openWork`), until they end. The kept words' write is
 * not named: `waitedWork` counts the words themselves.
 */
export function countedLater(launch, open) {
  return (name, run) => {
    const ended = name === 'kept-words' ? () => {} : open.begin(`the ${name} run`)
    launch(name, () => Promise.resolve().then(run).finally(ended))
  }
}

/**
 * B1726: the names of what a restart or a shutdown still waits for, asked anew at each look: the reconciler's pass, the
 * running checks (`checks()`: step ids), calls and runs after an answer (`open`, `openWork`), and kept words that are not
 * on file (`keptCount()`), which `writeKept()` is asked to write again at most once a second.
 */
export function waitedWork({ isReconciling, checks, open, keptCount, writeKept, now }) {
  let triedAt = -Infinity
  return () => {
    const names = []
    if (isReconciling()) names.push('the reconciler\'s pass')
    for (const id of checks()) names.push(`the check of ${id}`)
    names.push(...open.names())
    if (keptCount() > 0) {
      names.push(KEPT_NAME)
      if (now() - triedAt >= 1000) {
        triedAt = now()
        writeKept()
      }
    }
    return names
  }
}

/**
 * B1726: a goal guard run after a check or an answer (`what`), for `afterAnswer`: `run()` reads the goal and runs the guard,
 * `late()` is called when it is not done in time (`afterMs`). A failed or late run writes one line (`log`) naming it and its
 * goal; a failed one still throws, so its loop shows it as before.
 */
export function guardedRun({ what, id, goalOf, guard, log, afterMs }) {
  let goal = null
  return {
    async run() {
      try {
        goal = await goalOf(id)
        await guard(goal)
      } catch (error) {
        log(guardLine({ what, goal, why: `failed: ${String(error?.message ?? error).split('\n')[0].slice(0, 300)}` }))
        throw error
      }
    },
    late: () => log(guardLine({ what, goal, why: `is not done after ${afterMs / 60_000} min` })),
  }
}

/** B1726: at most ten names, then how many more. */
export function nameList(names) {
  const unique = [...new Set(names)]
  return `${unique.slice(0, 10).join(', ')}${unique.length > 10 ? ` and ${unique.length - 10} more` : ''}`
}

/** B1726: the one line each restart and shutdown writes to the board's log (DESIGN.md lists its fixed first words). */
export function restLine({ lead, ms, waited, cut }) {
  if (waited.length === 0) return `${lead}: nothing was open.`
  return `${lead}: waited ${(ms / 1000).toFixed(1)} s for ${nameList(waited)}; ${cut.length === 0 ? 'nothing cut' : `cut: ${nameList(cut)}`}.`
}

/**
 * B1726: the board's log line for a goal guard run after a check or an answer that failed, or is not done in time
 * (`what`: "the check of B12", "the answer to Q3"); `goal` null when it is not known.
 */
export function guardLine({ what, goal, why }) {
  return `The goal guard after ${what}${goal ? ` (goal ${goal})` : ''} ${why}`
}

/** The shape of the page's token and the chats' key: 32 random bytes as hex. */
export const KEPT_SHAPE = /^[0-9a-f]{64}$/

/**
 * Signals change 5 (2026-11-02): what a board's keeper handed it from the board before (`token`: WORKER_BOARD_TOKEN, `key`:
 * WORKER_BOARD_KEY, '' when not set): the page's token to go on with (null: a new one is made), and how this board was
 * started: `keeper` (started again by its keeper, after a restart or a crash: it hands on at least one of them) or `hand`
 * (a cold start: the Run pane, start-board.mjs, a command, a chat's Workers mod). Anything not of the shape is not kept.
 */
export function keptStart({ token = '', key = '' } = {}) {
  const kept = typeof token === 'string' && KEPT_SHAPE.test(token) ? token : null
  return { token: kept, start: kept !== null || (typeof key === 'string' && KEPT_SHAPE.test(key)) ? 'keeper' : 'hand' }
}

/** A stop record as the file holds it, or null when it is not one. */
export function parseStop(text) {
  try {
    const record = JSON.parse(text)
    if (!Number.isFinite(record?.at) || !STOP_WHYS.includes(record?.why)) return null
    // F10: `started` (the start the sign belongs to) and `by` ('command' for start-board.mjs --stop) ride along when there.
    return { at: record.at, why: record.why, ...(Number.isFinite(record.started) ? { started: record.started } : {}), ...(typeof record.by === 'string' ? { by: record.by } : {}) }
  } catch {
    return null
  }
}

/** Writes the stop record. Synchronous: it runs in an exit handler. A failed write is no reason to fail the exit. */
export function writeStop(file, record) {
  try {
    writeFileSync(file, JSON.stringify(record))
  } catch {
    // The next start then calls the gap "unknown".
  }
}

/** Reads the stop record at a start and removes the file at once, so a later start never blames an old stop. */
export function takeStop(file) {
  let text = ''
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return null
  }
  try {
    rmSync(file, { force: true })
  } catch {
    // Kept: the gap check on its `at` still keeps an old record from being blamed.
  }
  return parseStop(text)
}

/**
 * What a start that found a gap tells: `{ from, to, why, start }`, or null for a start without one. `start` (signals change
 * 5): how this board was started, `hand` or `keeper`, null for a gap line that does not say.
 */
export function lastStopOf(gap, startedAt) {
  if (gap === null || gap === undefined || !Number.isFinite(gap.at)) return null
  return { from: gap.at, to: startedAt, why: STOP_WHYS.includes(gap.why) ? gap.why : 'unknown', start: START_HOWS.includes(gap.start) ? gap.start : null }
}

/**
 * `board` in /api/state: `now` (the board's clock, ms), `loop.lastTickAt` (when the work loop last ran: alive.json's time,
 * never before the start; null where nothing ticks: the demo, a board that only shows), `restart` (`none`, `waiting` for a
 * safe moment to start the new version, `leaving` once it decided to end for it) and `lastStop` for 15 minutes after a start
 * that found a gap.
 */
export function boardView({ now, startedAt, aliveAt = null, leaving = null, waiting = null, lastStop = null }) {
  const restart = leaving !== null ? { state: 'leaving', at: leaving.at, why: leaving.why }
    : waiting !== null ? { state: 'waiting', at: Number.isFinite(waiting.since) ? waiting.since : null, why: 'new-version' }
      : { state: 'none', at: null, why: null }
  return {
    now,
    loop: { lastTickAt: Number.isFinite(aliveAt) ? Math.max(aliveAt, startedAt) : null },
    restart,
    lastStop: lastStop !== null && now - startedAt < LAST_STOP_SHOWN_MS ? lastStop : null,
  }
}
