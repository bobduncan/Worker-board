// F129 (2026-12-05): `node --test` with its test files in the order they are given. node's command line sorts the files it is given
// (its internal/test_runner createTestFileList); only run({ files }) keeps a list's order. tools/test.mjs runTests starts this script in
// place of `node --test`, with the very same words, for a go-live's main run only; everything else of the run stays runTests' own (its
// priority, the stall watchdog, the open files, the lines of whole files, the file times and the exit code).
// It does what node's command line does with the files it has (24.19.0, internal/main/test_runner): run(options), each reporter behind the
// stream as node puts it there, compose(stream, reporter).pipe(destination), and code 1 unless every summary is a success.
// What differs: no handler of Ctrl+C or SIGTERM (only node's --test has one; runTests stops a run's whole tree by force), and node passes
// its own options to each file's process (this script has none). Words it does not know end it with 1 before any test starts, as does a
// run without files: a run that ran nothing is never green.
import { createWriteStream } from 'node:fs'
import { compose } from 'node:stream'
import { run } from 'node:test'
import { spec } from 'node:test/reporters'
import { pathToFileURL } from 'node:url'

/**
 * The words that runTests gives `node --test`, as this script takes them: `{ concurrency, timeout, reporters, files }`, `reporters` a list
 * of `{ name, destination }` in their order. Any other word that starts with `--`, a reporter without its destination, or no file throws. PURE.
 */
export function optionsOf(words) {
  const options = { concurrency: null, timeout: null, reporters: [], files: [] }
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
  return options
}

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

if (import.meta.main) {
  delete process.env.NODE_TEST_CONTEXT
  let options
  try {
    options = optionsOf(process.argv.slice(2))
  } catch (error) {
    process.stderr.write(`tools/orderedRun.mjs: ${error.message}\n`)
    process.exit(1)
  }
  const { concurrency, timeout, reporters, files } = options
  // Every reporter is loaded before the run starts, so none misses the run's first events.
  const loaded = await Promise.all(reporters.map(async ({ name, destination }) => ({ reporter: await reporterOf(name, files), destination })))
  const stream = run({ files, ...(concurrency === null ? {} : { concurrency }), ...(timeout === null ? {} : { timeout }) })
  stream.on('test:summary', (data) => {
    if (!data.success) process.exitCode = 1
  })
  for (const { reporter, destination } of loaded) {
    compose(stream, reporter).pipe(destination === 'stdout' ? process.stdout : destination === 'stderr' ? process.stderr : createWriteStream(destination))
  }
}
