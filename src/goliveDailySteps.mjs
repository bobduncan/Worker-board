// The board's pass that files the fix step of a go-live's daily run (one check, 2026-11-30; src/goliveDaily.mjs says what is owed). It reads
// the landings lines, so a board that restarts in a go-live loses nothing.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { dailyOwed } from './goliveDaily.mjs'
import { fileRedSteps } from './redStep.mjs'

/** How often the board looks. */
export const DAILY_LOOK_MS = 10 * 60 * 1000
/** A pass that runs longer than this is hung (loops.single): above the look, so two passes never run side by side. */
export const DAILY_STALE_MS = 30 * 60 * 1000
/** The title of every step of the daily run (dailyOwed's), so an open one is found again. */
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
  return fileRedSteps({
    owed: dailyOwed(text, now), filed, title: TITLE, by: 'Filed by the board itself (the daily check of the go-live script), not by the person.', read, make, now, say,
  })
}

/**
 * The board's part: looks every DAILY_LOOK_MS, one pass at a time (`loops.single`: a slow store must never let two file the same step) and
 * only where the board's loops run (`ownsLoops`). `runs` is whether this is the person's board (server.mjs `lineRuns`, as for the go-live
 * line: never a trial copy, a demo or a show-only board). On any other it starts nothing. `dataDir` is the board's own data folder,
 * `changed()` follows a pass that made a step, `isClosing()` ends the looks, and `every` is setInterval. Gives back the look, or null.
 */
export function startDailySteps({ runs, dataDir, loops, ownsLoops, read, make, now, say, changed = () => {}, isClosing = () => false, every = setInterval }) {
  if (!runs) return null
  const look = () => {
    if (isClosing()) return Promise.resolve()
    return loops.single('golive-daily', async () => {
      if (!(await ownsLoops())) return
      const made = await dailyStepsPass({ landings: join(dataDir, 'landings.jsonl'), filed: join(dataDir, 'golive-daily-filed.json'), read, make, now: now(), say })
      if (made.length > 0) changed()
    }, { staleMs: DAILY_STALE_MS })
  }
  every(look, DAILY_LOOK_MS)
  return look
}
