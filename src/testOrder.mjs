// F129 (2026-12-05, chat 1: "B decided: faster in both pairs"): a go-live's main run starts its longest test files first. Measured on one
// commit, all 739 files: 393 s against 505 s in one pair, 344 s against 374 s in the other, with no lag cost
// (.claude/overview/chat2/scripts/f129-results). The times are those of the newest landed go-live's main run, as its gate log lists them.
// Files without a time (new ones) go first, as they may be long. Whatever cannot be read gives today's order, and the log's line says why:
// the order never fails a run.
import { readFileSync } from 'node:fs'
import path from 'node:path'

/** A gate log's list of file times: its head line, then one `<seconds>  <file>` line per file (tools/test.mjs timeLines). */
const HEAD = /^test files by time \(seconds\), (\d+) files:$/
const ROW = /^\s*(\d+(?:\.\d+)?) {2}(\S.*)$/

/** A path as the logs and goliveFiles write it, for comparing: "/" between folders, any case. PURE. */
const keyOf = (file) => String(file).replace(/\\/g, '/').toLowerCase()

/**
 * The file times of a gate log's main run, `{ times }` (a Map of path to seconds, in the log's order), or `{ why }`. The main run's list is
 * the log's longest one: the guards, the reruns alone and the daily run list fewer files. PURE.
 */
export function logTimes(text) {
  const lines = String(text).split(/\r?\n/)
  let at = -1
  for (let i = 0; i < lines.length; i += 1) {
    const count = HEAD.exec(lines[i])?.[1]
    if (count !== undefined && (at < 0 || Number(count) > Number(HEAD.exec(lines[at])[1]))) at = i
  }
  if (at < 0) return { why: 'its log has no list of file times' }
  const count = Number(HEAD.exec(lines[at])[1])
  const times = new Map()
  for (let n = 1; n <= count; n += 1) {
    const row = ROW.exec(lines[at + n] ?? '')
    if (row === null) return { why: `its list of file times is torn at line ${n} of ${count}` }
    if (times.has(row[2])) return { why: `its list of file times names ${row[2]} twice` }
    times.set(row[2], Number(row[1]))
  }
  return { times }
}

/**
 * The newest landed go-live whose gate log lists file times: `{ log, times }`, or `{ why }`. `landings` is data/landings.jsonl's text;
 * `readLog(path)` gives a log's text, or null when it is gone. A line that is no JSON, a refused go-live, one without a log, a log that is
 * gone and one without a list are passed over. A torn list is not: it gives today's order, never an older go-live's times. PURE.
 */
export function newestTimes(landings, readLog) {
  const logs = String(landings).split('\n').flatMap((line) => {
    try {
      const one = JSON.parse(line)
      return one?.result === 'landed' && typeof one.gateLog === 'string' ? [one.gateLog] : []
    } catch {
      return []
    }
  }).reverse()
  for (const log of logs) {
    const text = readLog(log)
    if (text === null) continue
    const found = logTimes(text)
    if (found.times) return { log, times: found.times }
    if (found.why !== 'its log has no list of file times') return { why: `${log}: ${found.why}` }
  }
  return { why: 'no landed go-live has a log with file times' }
}

/**
 * `files` (today's order) with the longest first by `times`: those without a time first, in today's order, then by seconds, the most first;
 * equal times keep today's order. PURE.
 */
export function longestFirst(files, times) {
  const seconds = new Map([...times].map(([file, value]) => [keyOf(file), value]))
  const known = (file) => seconds.has(keyOf(file))
  const timed = files.filter(known).map((file, place) => ({ file, place, value: seconds.get(keyOf(file)) }))
  timed.sort((a, b) => b.value - a.value || a.place - b.place)
  return [...files.filter((file) => !known(file)), ...timed.map((one) => one.file)]
}

/** Whether `order` holds the very same files as `files`, each once. PURE. */
const sameFiles = (files, order) => order.length === files.length && new Set(order).size === order.length && order.every((file) => files.includes(file))

/**
 * The order of a go-live's main run: `{ files, ordered, lines }`, `lines` the log's line that says which order and why, and one that names
 * the files of those times that are gone (`all`, every test file there is, has none of that name: deleted or renamed; chat 1: skipped and
 * named). A file this run only leaves out (landScriptFull) is in `all`, so it is not named. `landings` is data/landings.jsonl's text (null
 * when it could not be read), `readLog` as newestTimes; `orderOf` is the tests' seam. Anything that cannot be read, or an order that is not
 * the very same files, gives `files` as they came. PURE but for what readLog does.
 */
export function gateOrder({ files, all = files, landings, readLog, orderOf = longestFirst }) {
  const today = (why) => ({ files, ordered: false, lines: [`go-live check: today's order (${why})`] })
  if (landings === null) return today('data/landings.jsonl could not be read')
  let found
  try {
    found = newestTimes(landings, readLog)
  } catch (error) {
    return today(`the times could not be read: ${error.message}`)
  }
  if (found.why) return today(found.why)
  const order = orderOf(files, found.times)
  if (!sameFiles(files, order)) return today('the new order was not the same files, each once')
  const timed = new Set([...found.times.keys()].map(keyOf))
  const without = files.filter((file) => !timed.has(keyOf(file))).length
  const first = without === 0 ? '' : without === 1 ? ' (1 file without one goes first)' : ` (${without} files without one go first)`
  const here = new Set(all.map(keyOf))
  const gone = [...found.times.keys()].filter((file) => !here.has(keyOf(file)))
  const named = gone.length === 0 ? [] : [`go-live check: ${gone.length === 1 ? '1 file of those times is' : `${gone.length} files of those times are`} gone, skipped: ${gone.join(', ')}`]
  // The sleep pool (src/sleepPool.mjs sleepPlan) reads the same times: its drift check and the CPU pool's expected end.
  return { files: order, ordered: true, times: found.times, lines: [`go-live check: the longest files first, by the times of ${found.log}${first}`, ...named] }
}

/**
 * The main checkout's folder, where the board keeps its config.json and data: the folder above git's common folder, which is the same from
 * every worktree. null when git cannot tell. `git` runs git in the go-live's folder (stdout, or null when it fails). PURE.
 */
export function mainCheckout(git) {
  const common = git(['rev-parse', '--path-format=absolute', '--git-common-dir'])?.trim()
  return common ? path.posix.dirname(common.replace(/\\/g, '/')) : null
}

/**
 * The switch, in the main checkout's config.json (`text`, null when it cannot be read): on unless `"longestFirst": false` (chat 1,
 * 2026-12-05: on without the key, so nobody edits the live config.json), so `false` takes the next go-live back to today's order with no
 * change of code. Off, with why, when the file cannot be read or the value is no true or false. PURE.
 */
export function switchOf(text) {
  if (text === null) return { on: false, why: 'config.json could not be read' }
  let config
  try {
    // A leading byte-order mark is no fault, as for the board's own reading of it (src/config.mjs parseConfig).
    config = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    return { on: false, why: 'config.json is not JSON' }
  }
  if (config === null || typeof config !== 'object' || Array.isArray(config)) return { on: false, why: 'config.json is not JSON' }
  const value = config.longestFirst
  if (value === undefined || value === true) return { on: true }
  if (value === false) return { on: false, why: 'switched off in config.json ("longestFirst": false)' }
  return { on: false, why: '"longestFirst" in config.json is neither true nor false' }
}

/** A file's text, or null when it cannot be read. */
const readOrNull = (file) => {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

/**
 * The go-live's order of `files` (gateOrder's answer), from what the main checkout keeps: its switch, its data/landings.jsonl and the gate
 * logs these name. `all` as gateOrder's; `git` as mainCheckout's; `read` reads a file (null when it cannot).
 */
export function orderHere({ files, all = files, git, read = readOrNull }) {
  const today = (why) => ({ files, ordered: false, lines: [`go-live check: today's order (${why})`] })
  const main = mainCheckout(git)
  if (main === null) return today('git could not tell where the main checkout is')
  const setting = switchOf(read(path.join(main, 'config.json')))
  if (!setting.on) return today(setting.why)
  return gateOrder({ files, all, landings: read(path.join(main, 'data', 'landings.jsonl')), readLog: read })
}
