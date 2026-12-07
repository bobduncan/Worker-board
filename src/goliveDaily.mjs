// The daily run of LAND_TEST (one check, 2026-11-30). It only tests the go-live code, so a go-live that changes none of that leaves it
// out of its main run. Once a day it runs all the same: by itself, after the main run and the reruns passed and before the mod check, with
// a limit of its own (land.ps1 Invoke-DailyRun). It never refuses a go-live (the core review of 2026-11-30: in the main run a slow or
// hanging one refused good changes). What it found stands in that go-live's landings line (`daily`). src/goliveDailySteps.mjs files
// its fix step. A go-live that changes the go-live code has the file in its main run, where it counts like any other (`own`).
// Node's own modules only, and the three files beside it (goliveFiles, testEvents, branchKey): land.ps1 copies them aside (tools/landing.mjs reads them).

import { branchKey } from './branchKey.mjs'
import { LAND_TEST, landTestWhy } from './goliveFiles.mjs'
import { WHOLE_WHY, ownFailures, readRun } from './testEvents.mjs'

/** After this many tries in one day without a verdict the go-lives of that day try no more, and a fix step is filed. */
export const DAILY_TRIES = 3
/** What a daily run found: it passed, it failed, or it gave no verdict (it was stopped, or it counted no failed test). */
export const DAILY_RESULTS = ['green', 'red', 'none']

const pad = number => String(number).padStart(2, '0')
/** The local day of a moment (ms), `YYYY-MM-DD`. */
const dayOf = (ms) => {
  const at = new Date(ms)
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`
}

/** The landings lines (the text of data/landings.jsonl), as they are; a line nobody can read is passed over. PURE. */
export function landingsOf(text) {
  const found = []
  for (const line of String(text ?? '').split('\n')) {
    try {
      const one = JSON.parse(line)
      if (typeof one === 'object' && one !== null) found.push(one)
    } catch {
      // a line that is still being written, or an empty one
    }
  }
  return found
}

/** The landings lines that have a daily run. PURE. */
export const dailyLines = text => landingsOf(text).filter(one => typeof one.daily?.day === 'string' && DAILY_RESULTS.includes(one.daily.result))

/**
 * Whether a landings line with a daily run says something of main. An `own` result does only when its go-live landed: else it is no
 * verdict of the day and no try. What is due and what is owed go by the same rule.
 */
const counts = one => one.daily.own !== true || one.result === 'landed'

/**
 * Whether a go-live whose gate has passed so far makes the daily run now: `{ day, file, due, tries, own }`. It is due until a go-live
 * of the same local day has its verdict (green or red), and no more after DAILY_TRIES of them without one (of those that count).
 * `own`: this change (`changed`, its paths) touches what
 * LAND_TEST tests, so the file was in the main run and no run of its own is made. PURE.
 */
export function dailyDue({ text, changed, now = Date.now() }) {
  const day = dayOf(now)
  const today = dailyLines(text).filter(one => one.daily.day === day && counts(one))
  const tries = today.filter(one => one.daily.result === 'none').length
  return { day, file: LAND_TEST, due: tries === today.length && tries < DAILY_TRIES, tries, own: landTestWhy({ changed }) !== null }
}

/**
 * The daily result of a go-live whose own change touches what LAND_TEST tests and whose gate passed: green, as the file was in that gate
 * and passed. null when it did not: the main run did not run it after all (its log, `output`, has no such line), or it failed and was
 * excused as it fails on main too (`excused`, rerun-step's notes; its fix step comes from there). The day is still without a verdict
 * then, so the next go-live runs it by itself. PURE.
 */
export function ownDaily({ day, output, excused = [] }) {
  if (excused.some(one => one?.file === LAND_TEST)) return null
  if (!String(output).split(/\r?\n/).some(line => line.startsWith(`go-live check: runs ${LAND_TEST} (`))) return null
  return { day, file: LAND_TEST, own: true, result: 'green', why: null, cases: [], open: [], log: null }
}

/**
 * What the daily run by itself found, for the landings line: `{ day, file, own, result, why, cases, open, log }`. `output` is its log
 * (kept at `log`), `verdict` what src/landing.mjs gateVerdict made of it, `events` its reporter's lines and `open` the files still open
 * when it was stopped. Red only when its own summary counts failed tests, when the file failed as a whole (F117: `whole` says why, in
 * words), or (F132) when the lines of one whole run have a failure that node did not time out or cancel itself: the summary counts no failed
 * hook of a group. `cases` are then those it names, and `hooks` the hooks that failed, in words. PURE.
 */
export function dailyOf({ day, output, verdict, events = '', open = [], log = null }) {
  // F135: what is said to be open is of a stop alone.
  const daily = { day, file: LAND_TEST, own: false, result: 'none', why: verdict.why, cases: [], open: verdict.stop === undefined ? [] : open, log }
  if (verdict.ok) return { ...daily, result: 'green', why: null, open: [] }
  const failed = [...String(output).matchAll(/^(?:ℹ|#) fail (\d+)\s*$/gm)].some(one => Number(one[1]) > 0)
  const whole = verdict.cause === 'tests' ? ownFailures(events).map(one => WHOLE_WHY[one.why] ?? one.why) : []
  const run = readRun(events)
  const real = run.whole ? run.cases.flatMap((parts, at) => (run.late[at] ? [] : [{ hook: run.hooks[at], name: caseLine(parts) }])) : []
  const wordsOf = ({ hook, name }) => (hook === null ? name : `the ${hook} hook of ${name}`)
  const hooks = real.filter(one => one.hook !== null).map(wordsOf)
  const counted = failed || whole.length > 0
  // `code`: its log has a summary without a failed test, and only its code says that something failed.
  if (verdict.stop !== undefined || (!counted && (verdict.code === undefined || real.length === 0))) return daily
  const all = names => [names.slice(0, -1).join(', '), names.at(-1)].filter(Boolean).join(' and ')
  const why = !counted ? `the log counts no failed test, but ${all(real.map(wordsOf))} failed` : hooks.length > 0 ? `${verdict.why}; ${all(hooks)} failed` : verdict.why
  return { ...daily, result: 'red', why, cases: run.cases, open: [], ...(whole.length > 0 ? { whole } : {}), ...(hooks.length > 0 ? { hooks } : {}) }
}

/** A go-live further back than this files no step any more (a lost record would otherwise file old ones again). */
export const OWED_MS = 7 * 24 * 60 * 60 * 1000
/** A case's longest name in a step: the work API keeps 4000 characters of a line. */
const NAME_CHARS = 1000
/** A failed case in a step's text, on one line: its full name in quotes. An open step that has these words already says it. */
export const caseLine = parts => `'${[parts].flat().join(' > ').replace(/\s+/g, ' ').trim().slice(0, NAME_CHARS)}'`

/** The titles of the red steps: the daily run's, but never of one that gave no verdict, and those of the tests that also fail on main. */
const RED_TITLE = /^(?:Daily check: \S+ failed$|Also fails on main: )/
/**
 * Which open steps already say a red (src/redStep.mjs `covers`): a red step of either kind that names its file and each of its failed
 * cases (`names`, as caseLine writes them), so one fault gets one step. One in review never does, except for a red from before its fix
 * went live (`live`, B1670: its Branch landed after the red); a red after that shows that the fix did not hold. The daily run and the tests that also fail on main (src/goliveExcused.mjs) go by this rule.
 */
export const redCovers = (names, live = null) => ({ title: RED_TITLE, names, closed: ['review'], ...(live === null ? {} : { live }) })

/**
 * B1670, remark 3: when each Branch last went live: a Map of branch to the time (ms) of the newest landings line of it that landed
 * (a refused or rolled back go-live changed nothing); the branch by its key (src/branchKey.mjs). PURE.
 */
export function newestLanded(text) {
  const landed = new Map()
  for (const one of landingsOf(text)) {
    const branch = branchKey(one.branch)
    if (one.result !== 'landed' || branch === null) continue
    const at = Date.parse(one.at)
    if (Number.isFinite(at) && !(landed.get(branch) >= at)) landed.set(branch, at)
  }
  return landed
}
/**
 * The `live` of redCovers for the red of the landings line `one`: a red step in review or done also covers it when the step's Branch
 * landed after it (its fix was live by then, and this red came from before). The newest landing counts, not the oldest, and the report's
 * time not at all: a red between the go-live and the report shows that the fix did not hold.
 */
export const liveOf = (landed, one) => ({ landed, at: Date.parse(one.at) })
/** A go-live in the words of a step, from its landings line. */
export const goliveOf = one => `the go-live of ${one.branch} (${String(one.head ?? '').slice(0, 8)}) at ${one.at}`

/**
 * What the daily runs owe a fix step, as src/redStep.mjs fileRedSteps takes it: a red one the change is not to blame for (`own`
 * false), and a day with DAILY_TRIES tries and no verdict.
 * Which open steps already say a red: redCovers, and only a red step, never one that gave no verdict. Any open step of the daily check
 * says a day without a verdict. PURE.
 */
export function dailyOwed(text, now = Date.now()) {
  const lines = dailyLines(text).filter(one => now - Date.parse(one.at) < OWED_MS)
  const landed = newestLanded(text)
  const of = goliveOf
  const owed = lines.filter(one => one.daily.result === 'red' && one.daily.own !== true).map((one) => {
    const cases = (Array.isArray(one.daily.cases) ? one.daily.cases : []).map(caseLine)
    // F117: why the file failed as a whole is one of the words that an open step must have, as a case is.
    const whole = (Array.isArray(one.daily.whole) ? one.daily.whole : []).filter(why => typeof why === 'string')
    const hooks = (Array.isArray(one.daily.hooks) ? one.daily.hooks : []).filter(hook => typeof hook === 'string')
    return {
      key: `red ${one.daily.day}`, files: [LAND_TEST], covers: redCovers([...cases, ...whole], liveOf(landed, one)),
      step: () => ({
        title: `Daily check: ${LAND_TEST} failed`,
        text: [
          `Description: ${LAND_TEST} failed in its daily run of ${one.daily.day}, in ${of(one)}. That change touches nothing it tests, so it was not refused for it.`,
          cases.length === 0 ? 'Failed cases: none named.' : 'Failed cases:', ...cases.map(name => `- ${name}`),
          ...whole.map(why => `The file failed as a whole: ${why}.`),
          ...hooks.map(hook => `A hook failed: ${hook}.`),
          `Log: ${one.daily.log ?? one.gateLog}.`,
        ],
      }),
    }
  })
  for (const day of new Set(lines.map(one => one.daily.day))) {
    const tries = lines.filter(one => one.daily.day === day && counts(one))
    if (tries.length < DAILY_TRIES || tries.some(one => one.daily.result !== 'none')) continue
    const open = [...new Set(tries.flatMap(one => (Array.isArray(one.daily.open) ? one.daily.open : [])))]
    owed.push({
      key: `none ${day}`, files: [LAND_TEST],
      step: () => ({
        title: `Daily check: ${LAND_TEST} gave no verdict`,
        text: [
          `Description: the daily run of ${LAND_TEST} gave no verdict on ${day}, in ${tries.length} tries: ${tries.map(one => `${of(one)} (${one.daily.why})`).join('; ')}.`,
          `Files still open when a run was stopped: ${open.length === 0 ? 'none named' : open.join(', ')}.`,
          `Logs: ${tries.map(one => one.daily.log ?? one.gateLog).join(', ')}.`,
        ],
      }),
    })
  }
  return owed
}
