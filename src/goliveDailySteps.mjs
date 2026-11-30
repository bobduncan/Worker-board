// The board's pass that files the fix step of a go-live's daily run (one check, 2026-11-30; src/goliveDaily.mjs says what is owed). It reads
// the landings lines, so a board that restarts in a go-live loses nothing. Only the board whose data folder has them files one.

import { readFileSync } from 'node:fs'

import { dailyOwed } from './goliveDaily.mjs'
import { fileRedSteps } from './redStep.mjs'

/** How often the board looks. */
export const DAILY_LOOK_MS = 10 * 60 * 1000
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
