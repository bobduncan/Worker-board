// The board's pass that files the fix steps of the go-lives (2026-11-30): of a daily run (src/goliveDaily.mjs says what is owed) and of a
// test that also fails on main (src/goliveExcused.mjs). It reads the landings lines, so a board that restarts in a go-live loses nothing.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { dailyOwed } from './goliveDaily.mjs'
import { excusedOwed } from './goliveExcused.mjs'
import { fileRedSteps } from './redStep.mjs'

/**
 * The first look comes this long after the board starts, and then one every DAILY_LOOK_MS. Each go-live restarts the board, and a step
 * in review covers nothing (redCovers), except a red from before its fix went live (`live`, B1670). So a red must be looked at while its step is still open, also in a row of go-lives (the core
 * review: with a first look after ten minutes, one fault got a second step once its fix was live). A look reads one small file, and the
 * store only when something new is owed.
 */
export const DAILY_FIRST_MS = 60 * 1000
export const DAILY_LOOK_MS = 2 * 60 * 1000
/** A pass that runs longer than this is hung (loops.single): above the look, so two passes never run side by side. */
export const DAILY_STALE_MS = 30 * 60 * 1000
/** The title of every step of the daily run (dailyOwed's), so an open one is found again. (An excused test's owes its own: redCovers.) */
const TITLE = /^Daily check: /

/**
 * One pass: `landings` is data/landings.jsonl, `filed` the board's own record of what it filed; `read`, `make`, `now` and `say` as
 * fileRedSteps takes them. Resolves to the ids of the steps made.
 */
export async function dailyStepsPass({ landings, filed, read, make, now = Date.now(), say }) {
  let text = ''
  try {
    text = readFileSync(landings, 'utf8')
  } catch {
    // no go-live has landed or been refused here
  }
  const file = (owed, why, title) => fileRedSteps({ owed, filed, title, by: `Filed by the board itself (${why}), not by the person.`, read, make, now, say })
  const daily = await file(dailyOwed(text, now), 'the daily check of the go-live script', TITLE)
  return [...daily, ...await file(excusedOwed(text, now), 'a go-live ran the failed test on main')]
}

/**
 * The board's part: looks after DAILY_FIRST_MS and then every DAILY_LOOK_MS, one pass at a time (`loops.single`: a slow store must never let two file the same step) and
 * only where the board's loops run (`ownsLoops`). `runs` is whether this is the person's board (server.mjs `lineRuns`, as for the go-live
 * line: never a trial copy, a demo or a show-only board). On any other it starts nothing. `dataDir` is the board's own data folder,
 * `changed()` follows a pass that made a step, `isClosing()` ends the looks, `after` is setTimeout and `every` setInterval. Gives back the look, or null.
 */
export function startDailySteps({ runs, dataDir, loops, ownsLoops, read, make, now, say, changed = () => {}, isClosing = () => false, after = setTimeout, every = setInterval }) {
  if (!runs) return null
  const look = () => {
    if (isClosing()) return Promise.resolve()
    return loops.single('golive-daily', async () => {
      if (!(await ownsLoops())) return
      const made = await dailyStepsPass({ landings: join(dataDir, 'landings.jsonl'), filed: join(dataDir, 'golive-daily-filed.json'), read, make, now: now(), say })
      if (made.length > 0) changed()
    }, { staleMs: DAILY_STALE_MS })
  }
  after(() => {
    every(look, DAILY_LOOK_MS)
    return look()
  }, DAILY_FIRST_MS)
  return look
}
