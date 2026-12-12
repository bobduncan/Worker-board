// F129 (2026-12-05): `node --test` with its test files in the order they are given. node's command line sorts the files it is given
// (its internal/test_runner createTestFileList); only run({ files }) keeps a list's order. tools/test.mjs runTests starts this script in
// place of `node --test`, with the very same words, for a go-live's main run only; everything else of the run stays runTests' own (its
// priority, the stall watchdog, the open files, the lines of whole files, the file times and the exit code).
// It does what node's command line does with the files it has (24.19.0, internal/main/test_runner): run(options), each reporter behind the
// stream as node puts it there, compose(stream, reporter).pipe(destination), and code 1 unless every summary is a success.
// What differs: no handler of Ctrl+C or SIGTERM (only node's --test has one; runTests stops a run's whole tree by force), and node passes
// its own options to each file's process (this script has none). Words it does not know end it with 1 before any test starts, as does a
// run without files: a run that ran nothing is never green.
// The sleep pool (src/sleepPool.mjs; brief .claude/overview/briefs/sleep-pool.md): with `--sleep-file=<file>` words and
// `--sleep-concurrency=<K>`, it starts node's run() twice, the files at their concurrency and the sleep files at K, and merges the two
// streams into the one stream the reporters read (mergedRuns): one plan, one set of summary lines and one summary, green only when both are.
import { createWriteStream } from 'node:fs'
import { compose, Readable } from 'node:stream'
import { run } from 'node:test'
import { spec } from 'node:test/reporters'
import { pathToFileURL } from 'node:url'
import { ranDirectly } from '../src/startedDirectly.mjs' // B1689: the one started-directly rule

/**
 * The words that runTests gives `node --test`, as this script takes them: `{ concurrency, timeout, reporters, files, sleep, sleepConcurrency }`,
 * `reporters` a list of `{ name, destination }` in their order, `sleep` the sleep pool's files. Any other word that starts with `--`, a reporter
 * without its destination, no file, sleep files without a sleep concurrency of 1 or more, or one without sleep files throws. PURE.
 */
export function optionsOf(words) {
  const options = { concurrency: null, timeout: null, reporters: [], files: [], sleep: [], sleepConcurrency: null, imports: [] }
  const number = (word, value) => {
    if (!/^\d+$/.test(value)) throw new Error(`${word}: not a whole number`)
    return Number(value)
  }
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i]
    const [key, value] = word.startsWith('--') && word.includes('=') ? [word.slice(0, word.indexOf('=')), word.slice(word.indexOf('=') + 1)] : [word, null]
    if (word === '--test') continue
    if (key === '--test-concurrency') options.concurrency = number(word, value)
    else if (key === '--test-timeout') options.timeout = number(word, value)
    else if (key === '--sleep-concurrency') options.sleepConcurrency = number(word, value)
    else if (key === '--sleep-file' && value !== '') options.sleep.push(value)
    // F149: a module node runs in each test file's process first (tools/fileTemp.mjs), as node's own --import does: run()'s execArgv.
    else if (key === '--import' && value !== '' && value !== null) options.imports.push(value)
    else if (key === '--test-reporter') {
      const next = words[i + 1] ?? ''
      if (!next.startsWith('--test-reporter-destination=')) throw new Error(`${word}: no --test-reporter-destination right after it`)
      options.reporters.push({ name: value, destination: next.slice('--test-reporter-destination='.length) })
      i += 1
    } else if (word.startsWith('-')) throw new Error(`${word}: a word this script does not know`)
    else options.files.push(word)
  }
  if (options.files.length === 0) throw new Error('no test files: a run of none is never green')
  if (options.reporters.length === 0) throw new Error('no reporter')
  if (options.sleep.length > 0 && !(options.sleepConcurrency >= 1)) throw new Error('sleep files without a --sleep-concurrency of 1 or more')
  if (options.sleep.length === 0 && options.sleepConcurrency !== null) throw new Error('--sleep-concurrency without a --sleep-file')
  const all = [...options.files, ...options.sleep]
  if (new Set(all).size !== all.length) throw new Error('a file given twice')
  return options
}

/** The summary lines node's runner writes at a run's end (test:diagnostic, nesting 0, no file), in its order. */
export const SUMMARY_WORDS = ['tests', 'suites', 'pass', 'fail', 'cancelled', 'skipped', 'todo', 'duration_ms']
const SUMMARY_LINE = new RegExp(`^(${SUMMARY_WORDS.join('|')}) (\\d+(?:\\.\\d+)?)$`)

/**
 * The events of `streams` (node's run() streams, CPU pool first) as one run's: every event passes, in the order it comes but for one rule,
 * and each run's end (its plan, its summary lines and its summary, none of a file) is held; once every stream ended comes one plan, one line
 * saying when each pool ended (`poolEnds(ends)`, ms since the start), the summary lines summed (duration_ms: the whole run's) and one summary,
 * a success only when every run's was. A stream that fails counts as a run that did not succeed (its error is told through `told`). `now` is
 * the clock in ms.
 * The rule (chat 1's review, 2026-12-07): node's spec reporter checks each pass or fail against the newest test:start it saw, so a test of one
 * pool must never report between a test:start of the other pool and that pool's next pass or fail (a CPU-pool and a sleep-pool test that
 * report at the same moment crashed it, and the gate ended with no summary). A pool whose test:start passed owns the stream: only its events
 * pass, the others wait in their pool's queue, until its next pass or fail, or its stream's end. Never longer: a describe holds no pool.
 */
export async function * mergedRuns(streams, { now = () => performance.now(), poolEnds = null, told = () => {} } = {}) {
  const began = now()
  const tails = streams.map(() => ({ plan: 0, words: {}, summary: null, endMs: null, failed: false }))
  const queues = streams.map(() => [])
  let arrived = 0
  let owner = null
  let wake = null
  let open = streams.length
  const nudge = () => {
    const resolve = wake
    wake = null
    resolve?.()
  }
  streams.forEach((stream, index) => {
    const tail = tails[index]
    ;(async () => {
      try {
        for await (const event of stream) {
          const data = event?.data ?? {}
          const rootEnd = data.file === undefined && (event.type === 'test:summary' || (data.nesting === 0 && (event.type === 'test:plan'
            || (event.type === 'test:diagnostic' && SUMMARY_LINE.test(String(data.message))))))
          if (!rootEnd) {
            queues[index].push({ event, at: arrived })
            arrived += 1
            nudge()
          } else if (event.type === 'test:plan') tail.plan += Number(data.count) || 0
          else if (event.type === 'test:diagnostic') {
            const [, word, value] = SUMMARY_LINE.exec(String(data.message))
            tail.words[word] = Number(value)
          } else tail.summary = data
        }
      } catch (error) {
        tail.failed = true
        told(error)
      }
      tail.endMs = now() - began
      open -= 1
      nudge()
    })()
  })
  // The next event to pass: the owner's, else the one that came first of any pool; null to wait for more.
  const next = () => {
    if (owner !== null && queues[owner].length === 0) {
      if (tails[owner].endMs === null) return null
      owner = null
    }
    let from = owner
    if (from === null) {
      for (let index = 0; index < queues.length; index += 1) {
        if (queues[index].length > 0 && (from === null || queues[index][0].at < queues[from][0].at)) from = index
      }
      if (from === null) return null
    }
    const { event } = queues[from].shift()
    if (event.type === 'test:start') owner = from
    else if (from === owner && (event.type === 'test:pass' || event.type === 'test:fail')) owner = null
    return event
  }
  for (;;) {
    const event = next()
    if (event !== null) {
      yield event
      continue
    }
    if (open === 0 && queues.every((queue) => queue.length === 0)) break
    await new Promise((resolve) => {
      wake = resolve
    })
  }
  const ms = now() - began
  const sum = (word) => tails.reduce((total, tail) => total + (tail.words[word] ?? 0), 0)
  yield { type: 'test:plan', data: { nesting: 0, count: tails.reduce((total, tail) => total + tail.plan, 0) } }
  if (poolEnds !== null) yield { type: 'test:diagnostic', data: { nesting: 0, message: poolEnds(tails.map((tail) => tail.endMs)) } }
  for (const word of SUMMARY_WORDS) yield { type: 'test:diagnostic', data: { nesting: 0, message: `${word} ${word === 'duration_ms' ? ms : sum(word)}` } }
  const counts = {}
  for (const tail of tails) for (const [key, value] of Object.entries(tail.summary?.counts ?? {})) counts[key] = (counts[key] ?? 0) + value
  const success = tails.every((tail) => !tail.failed && tail.summary?.success === true)
  yield { type: 'test:summary', data: { success, counts, duration_ms: ms, file: undefined } }
}

/** F149: run()'s option for the modules of `--import` words: `{ execArgv }`, none without them (run() as before). PURE. */
export const execArgvOf = (imports) => (imports.length === 0 ? {} : { execArgv: imports.flatMap((url) => ['--import', url]) })

/** The files a listed reporter is given: every file of both pools, so a sleep file that never started is named and red too. PURE. */
export const reportedFiles = ({ files, sleep }) => [...files, ...sleep]

/** The line of when each pool ended: the CPU pool's and the sleep pool's ends, in seconds since the start. PURE. */
export const poolEndsLine = ([cpu, sleep]) => `sleep pool ended at ${Math.round((sleep ?? 0) / 1000)} s, CPU pool at ${Math.round((cpu ?? 0) / 1000)} s`

/**
 * A reporter by its name as node's command line takes it: spec, or a module's URL or path (its default export). A module that exports
 * `listedReporter` gets the run's files from it (tools/openFilesReporter.mjs: a listed file that never started is named).
 */
async function reporterOf(name, files) {
  if (name === 'spec') return new spec()
  const url = /^[a-z][a-z0-9+.-]+:/i.test(name) && !/^[a-z]:[\\/]/i.test(name) ? name : pathToFileURL(name).href
  const module = await import(url)
  return typeof module.listedReporter === 'function' ? module.listedReporter(files) : module.default
}

if (ranDirectly(import.meta)) {
  delete process.env.NODE_TEST_CONTEXT
  let options
  try {
    options = optionsOf(process.argv.slice(2))
  } catch (error) {
    process.stderr.write(`tools/orderedRun.mjs: ${error.message}\n`)
    process.exit(1)
  }
  const { concurrency, timeout, reporters, files, sleep, sleepConcurrency, imports } = options
  // Every reporter is loaded before the run starts, so none misses the run's first events. A listed reporter gets every file of both pools.
  const loaded = await Promise.all(reporters.map(async ({ name, destination }) => ({ reporter: await reporterOf(name, reportedFiles(options)), destination })))
  const pool = (poolFiles, at) => run({ files: poolFiles, ...(at === null ? {} : { concurrency: at }), ...(timeout === null ? {} : { timeout }), ...execArgvOf(imports) })
  const stream = sleep.length === 0 ? pool(files, concurrency) : Readable.from(mergedRuns([pool(files, concurrency), pool(sleep, sleepConcurrency)], {
    poolEnds: poolEndsLine,
    told: (error) => process.stderr.write(`tools/orderedRun.mjs: a pool's run failed: ${error?.message ?? error}\n`),
  }), { objectMode: true })
  if (sleep.length === 0) {
    stream.on('test:summary', (data) => {
      if (!data.success) process.exitCode = 1
    })
  } else {
    stream.on('data', (event) => {
      if (event.type === 'test:summary' && event.data.file === undefined && !event.data.success) process.exitCode = 1
    })
  }
  for (const { reporter, destination } of loaded) {
    compose(stream, reporter).pipe(destination === 'stdout' ? process.stdout : destination === 'stderr' ? process.stderr : createWriteStream(destination))
  }
}
