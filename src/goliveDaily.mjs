// The daily run of LAND_TEST (one check, 2026-11-30): it only tests the go-live code, so a go-live that changes none of that leaves it
// out, but the first go-live of each local day runs it too (land.ps1 sets GOLIVE_DAILY=1). What it found stands in that go-live's
// landings line (`daily`), also when the go-live was refused. src/goliveDailySteps.mjs files its fix step.
// Node's own modules only, and the two files beside it: land.ps1 copies them aside (tools/landing.mjs reads them).

import { LAND_TEST, asRepoPath, landTestWhy } from './goliveFiles.mjs'
import { readRun } from './testEvents.mjs'

/** After this many tries in one day without a verdict the go-lives of that day try no more, and a fix step is filed. */
export const DAILY_TRIES = 3
/** What a daily run found: it passed, it failed again alone, or it gave no verdict (a stop, no summary, or never run again alone). */
export const DAILY_RESULTS = ['green', 'red', 'none']

const pad = number => String(number).padStart(2, '0')
/** The local day of a moment (ms), `YYYY-MM-DD`. */
const dayOf = (ms) => {
  const at = new Date(ms)
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`
}

/** The landings lines (the text of data/landings.jsonl) that have a daily run, as they are; a line nobody can read is passed over. PURE. */
export function dailyLines(text) {
  const found = []
  for (const line of String(text ?? '').split('\n')) {
    try {
      const one = JSON.parse(line)
      if (typeof one?.daily?.day === 'string' && DAILY_RESULTS.includes(one.daily.result)) found.push(one)
    } catch {
      // a line that is still being written, or an empty one
    }
  }
  return found
}

/**
 * Whether a go-live that starts now makes the daily run: `{ day, due, tries }`. It is due until a go-live of the same local day has its
 * verdict (green or red, whatever became of that go-live), and no more after DAILY_TRIES of them without one. PURE.
 */
export function dailyDue(text, now = Date.now()) {
  const day = dayOf(now)
  const today = dailyLines(text).filter(one => one.daily.day === day)
  const tries = today.filter(one => one.daily.result === 'none').length
  return { day, due: tries === today.length && tries < DAILY_TRIES, tries }
}

/** Whether a run's output counts its failed tests (its own summary line), with at least `least` of them. */
const failed = (output, least) => [...String(output).matchAll(/^(?:ℹ|#) fail (\d+)\s*$/gm)].some(one => Number(one[1]) >= least)

/**
 * The daily run after the main run: `{ day, file, own, result, why, cases, open }`, or null when that run did not start it (its log has
 * no such line). `own`: the change touches what LAND_TEST tests, so it counts like any other file. `output` the main run's log,
 * `verdict` what src/landing.mjs gateVerdict made of it, `changed` the change's paths, `open` the files still open when it was
 * stopped. A file that failed there has no verdict until its rerun alone (dailyOfRerun). PURE.
 */
export function dailyOfMain({ day, changed, output, verdict, open = [] }) {
  if (!String(output).split(/\r?\n/).some(line => line.startsWith(`go-live check: runs ${LAND_TEST} (`))) return null
  const daily = { day, file: LAND_TEST, own: landTestWhy({ changed }) !== null, result: 'none', why: verdict.why, cases: [], open: [] }
  if (verdict.stop !== undefined) return { ...daily, open }
  const green = { ...daily, result: 'green', why: null }
  if (verdict.ok) return green
  const red = (verdict.files ?? []).some(file => `/${asRepoPath(file).toLowerCase()}`.endsWith(`/${LAND_TEST.toLowerCase()}`))
  if (red) return { ...daily, why: 'it failed in the main run, and was not run again alone' }
  return failed(output, 0) ? green : daily
}

/**
 * The daily run (`daily`, dailyOfMain's) after its file ran again alone: green, red when it failed again (with the cases its reporter
 * named, `events`), else no verdict: it was stopped (`open`: the files still open) or counted no failed test. PURE.
 */
export function dailyOfRerun({ daily, output, verdict, events = '', open = [] }) {
  if (verdict.ok) return { ...daily, result: 'green', why: null, cases: [], open: [] }
  if (verdict.stop !== undefined || !failed(output, 1)) return { ...daily, result: 'none', why: verdict.why, cases: [], open }
  return { ...daily, result: 'red', why: 'it failed again alone', cases: readRun(events, LAND_TEST).cases, open: [] }
}

/** A go-live further back than this files no step any more (a lost record would otherwise file old ones again). */
export const OWED_MS = 7 * 24 * 60 * 60 * 1000

/**
 * What the daily runs owe a fix step, as src/redStep.mjs fileRedSteps takes it: a red one the change is not to blame for (`own`
 * false), and a day with DAILY_TRIES tries and no verdict. PURE.
 */
export function dailyOwed(text, now = Date.now()) {
  const lines = dailyLines(text).filter(one => now - Date.parse(one.at) < OWED_MS)
  const of = one => `the go-live of ${one.branch} (${String(one.head ?? '').slice(0, 8)}) at ${one.at}`
  const owed = lines.filter(one => one.daily.result === 'red' && one.daily.own !== true).map((one) => {
    const cases = (Array.isArray(one.daily.cases) ? one.daily.cases : []).map(parts => `'${[parts].flat().join(' > ')}'`)
    return {
      key: `red ${one.daily.day}`, files: [LAND_TEST],
      step: () => ({
        title: `Daily check: ${LAND_TEST} failed`,
        text: [
          `Description: ${LAND_TEST} failed in its daily run of ${one.daily.day} and again alone, in ${of(one)}. That change touches nothing it tests, so it was not refused for it.`,
          `Failed cases: ${cases.length === 0 ? 'none named' : cases.join(', ')}.`,
          `Log: ${one.gateLog}.`,
        ],
      }),
    }
  })
  for (const day of new Set(lines.map(one => one.daily.day))) {
    const tries = lines.filter(one => one.daily.day === day)
    if (tries.length < DAILY_TRIES || tries.some(one => one.daily.result !== 'none')) continue
    const open = [...new Set(tries.flatMap(one => (Array.isArray(one.daily.open) ? one.daily.open : [])))]
    owed.push({
      key: `none ${day}`, files: [LAND_TEST],
      step: () => ({
        title: `Daily check: ${LAND_TEST} gave no verdict`,
        text: [
          `Description: the daily run of ${LAND_TEST} gave no verdict on ${day}, in ${tries.length} tries: ${tries.map(one => `${of(one)} (${one.daily.why})`).join('; ')}.`,
          `Files still open when a run was stopped: ${open.length === 0 ? 'none named' : open.join(', ')}.`,
          `Logs: ${tries.map(one => one.gateLog).join(', ')}.`,
        ],
      }),
    })
  }
  return owed
}
