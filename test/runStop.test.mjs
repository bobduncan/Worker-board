// What a stopped test run of a go-live means for the change (one check, 2026-11-30; src/runStop.mjs), and what tools/test.mjs keeps for
// it: the reporter's lines (GOLIVE_EVENTS), how long no file has ended, and `--stopped`, which reads both after the stop.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { awakeClock } from '../src/awakeClock.mjs'
import { nextStep, runResult } from '../src/compareWithMain.mjs'
import { dailyOf } from '../src/goliveDaily.mjs'
import { gatePassed, gateVerdict } from '../src/landing.mjs'
import { OWN_QUIET_MS, quietTime, stopKind } from '../src/runStop.mjs'
import { endings, ownFailures, readRun } from '../src/testEvents.mjs'
import { cliOf, openFiles, runTests, startedFiles, stoppedRun, writeOpen } from '../tools/test.mjs'

// As test/testRun.test.mjs: runTests is judged on its own here, never inside the fence of the run around it.
for (const name of ['HEAVY_RUN_PRIORITY', 'HEAVY_RUN_MASK', 'HEAVY_RUN_CORES']) delete process.env[name]

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const MIN = 60_000
const A = 'test/a.test.mjs'
const B = 'test/work/b.test.mjs'

/** A folder of its own for `work`, removed afterwards. */
async function inFolder(work) {
  const dir = mkdtempSync(join(os.tmpdir(), 'run-stop-'))
  try {
    return await work(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}

// Mutants: one own file is enough, no open file is own, an unread change is own, a stall asks for the quiet time, the limit needs none,
// the limit of the reruns too, over in place of at least, the case or the slashes of a path count.
test('a stop is could-not-check, and own-gate only when the change touches every file still open and the run hung: a stall, or the main run\'s limit after 5 minutes in which no test or file ended', () => {
  const kind = over => stopKind({ main: true, by: 'stall', open: [A, B], changed: [A, B, 'src/x.mjs'], ...over }).kind
  for (const main of [true, false]) {
    assert.equal(kind({ main }), 'own-gate', 'a stall, in the main run and in a rerun')
    assert.equal(kind({ main, quietMs: 0 }), 'own-gate', 'a stall needs no quiet time')
    assert.equal(kind({ main, changed: [A] }), 'could-not-check', 'one file is not the change\'s')
    assert.equal(kind({ main, open: [] }), 'could-not-check', 'no file named')
    assert.equal(kind({ main, changed: null }), 'could-not-check', 'the change could not be read')
    assert.equal(kind({ main, changed: [] }), 'could-not-check')
  }
  const limit = { by: 'limit' }
  assert.equal(kind({ ...limit, quietMs: OWN_QUIET_MS - 1 }), 'could-not-check', 'just under 5 minutes')
  assert.equal(kind({ ...limit, quietMs: OWN_QUIET_MS }), 'own-gate', '5 minutes')
  assert.equal(kind({ ...limit, quietMs: OWN_QUIET_MS, changed: [A] }), 'could-not-check')
  assert.equal(kind({ ...limit, quietMs: OWN_QUIET_MS, open: [] }), 'could-not-check')
  for (const quietMs of [null, undefined, NaN]) assert.equal(kind({ ...limit, quietMs }), 'could-not-check', 'the quiet time is not known')
  assert.equal(kind({ ...limit, main: false, quietMs: 20 * MIN }), 'could-not-check', 'the reruns share their time')
  assert.equal(OWN_QUIET_MS, 5 * MIN)
  assert.equal(kind({ open: [String.raw`.\test\A.test.mjs`], changed: [String.raw`TEST\a.test.mjs`] }), 'own-gate')
})

test('the words of a stop: the files still open, or that none could be named, and for the limit how long no test or file had ended', () => {
  const why = over => stopKind({ main: true, by: 'limit', open: [A, B], changed: [A, B], quietMs: 7 * MIN + 59_000, ...over }).why
  assert.equal(why({}), `a test of the change hung: the change touches every file still open (${A}, ${B}), and no test or test file had ended for 7 minutes`)
  assert.equal(why({ by: 'stall' }), `a test of the change hung: the change touches every file still open (${A}, ${B})`)
  assert.equal(why({ changed: [A] }), `could not check: the PC was slow or a test hung; files still open: ${A}, ${B}`)
  assert.equal(why({ open: [] }), 'could not check: the PC was slow or a test hung; files still open: none named')
})

// Mutants: the time of the sleep counted, the quiet time from the run's start, from the first file that ended.
test('both sides of the 5 minutes, awake: a main run stopped at its limit, its last file ended so long before, also with a sleep of the PC in between', () => {
  const beatMs = 30_000
  for (const sleepMs of [0, 8 * 60 * MIN]) {
    for (const [looks, kind] of [[9, 'could-not-check'], [10, 'own-gate']]) {
      let at = 0
      const clock = awakeClock({ beatMs, now: () => at })
      const quiet = quietTime()
      let ms = 0
      const look = (count, gap = beatMs) => {
        at += gap
        ms = quiet(count, clock.read())
      }
      // Fifteen minutes in which files end, the last at the look that the quiet time starts from.
      for (let count = 1; count <= 30; count += 1) look(count)
      assert.equal(ms, 0)
      // The sleep falls in the middle; the clock counts that gap as one look.
      for (let one = 1; one <= looks; one += 1) look(30, one === 5 ? beatMs + sleepMs : beatMs)
      assert.equal(ms, looks * beatMs, `${sleepMs} ms asleep`)
      assert.equal(clock.slept() > 0, sleepMs > 0)
      assert.equal(stopKind({ main: true, by: 'limit', open: [A], changed: [A], quietMs: ms }).kind, kind, `${looks} looks, ${sleepMs} ms asleep`)
    }
  }
})

// Mutants: only a file's end counts, a start, a failure or a late end counts too, a line cut off ends the reading.
test('what has ended, from the reporter\'s lines: the end of a file and of a test count; a late one, a start, a failure, a summary and a line cut off do not', () => {
  const line = one => JSON.stringify(one)
  assert.equal(endings(''), 0)
  assert.equal(endings(undefined), 0)
  assert.equal(endings([
    line({ at: 'start', file: 'a', test: null }), line({ at: 'start', file: 'a', test: 'one' }), line({ at: 'end', file: 'a', test: 'one' }),
    line({ at: 'end', file: 'a', test: 'two', late: true }), line({ at: 'fail', file: 'a', case: null }), line({ at: 'end', file: 'a', test: null, ms: 5 }), line({ at: 'start', file: 'b', test: null }),
    '{"at":"end","file":"c","te', 'null', line({ at: 'end', file: 'b', test: null }), line({ at: 'summary', tests: 3 }),
  ].join('\n')), 3)
})

// The core review of 2026-11-30: in b1595's go-live (replayed with the new limit) landScriptFull was the only file open and still finished
// its cases, but only whole files counted, so it came close to own-gate. Mutant: only a file's end counts.
test('at the main run\'s limit with only the change\'s own file open: could-not-check while its tests still end, own-gate when nothing ended for 5 awake minutes', () => {
  const beatMs = 30_000
  const line = one => JSON.stringify(one)
  for (const [own, kind] of [['its tests still end', 'could-not-check'], ['it hangs', 'own-gate']]) {
    let at = 0
    const clock = awakeClock({ beatMs, now: () => at })
    const quiet = quietTime()
    const lines = [line({ at: 'start', file: A, test: null }), line({ at: 'start', file: B, test: null })]
    let ms = 0
    // Twenty minutes of looks: the other file ends after ten, a test of the own one ends each minute, or none after ten minutes either.
    for (let look = 1; look <= 40; look += 1) {
      at += beatMs
      if (look === 20) lines.push(line({ at: 'end', file: B, test: null }))
      if (look % 2 === 0 && (look < 20 || own === 'its tests still end')) lines.push(line({ at: 'end', file: A, test: `case ${look}` }))
      ms = quiet(endings(lines.join('\n')), clock.read())
    }
    assert.equal(ms, own === 'its tests still end' ? 0 : 10 * MIN)
    assert.equal(stopKind({ main: true, by: 'limit', open: [A], changed: [A], quietMs: ms }).kind, kind, own)
  }
})

// The second check: a test that hangs ends at its own timeout all the same (10 minutes), and with a timer left its file stays open (the hang
// of 2026-11-21). Counted as progress, that end hid a real hang of the change's own file. Mutant: a late end counts.
test('at the main run\'s limit: an own test that ended only at its timeout is no progress, so its hanging file is own-gate; one that ended by itself is progress', () => {
  const beatMs = 30_000
  const line = one => JSON.stringify(one)
  for (const [late, kind, minutes] of [[true, 'own-gate', 11], [false, 'could-not-check', 3]]) {
    let at = 0
    const clock = awakeClock({ beatMs, now: () => at })
    const quiet = quietTime()
    const lines = []
    let ms = 0
    for (let look = 1; look <= 40; look += 1) {
      at += beatMs
      if (look === 14) lines.push(line({ at: 'start', file: A, test: null }), line({ at: 'start', file: A, test: 'hangs' }))
      if (look === 18) lines.push(line({ at: 'end', file: B, test: null }))
      if (look === 34) lines.push(line({ at: 'end', file: A, test: 'hangs', ...(late ? { late: true } : {}) }))
      ms = quiet(endings(lines.join('\n')), clock.read())
    }
    assert.equal(ms, minutes * MIN)
    assert.equal(stopKind({ main: true, by: 'limit', open: [A], changed: [A], quietMs: ms }).kind, kind)
  }
})

// Mutants: no mark, only for a timeout, for every failure.
test('the real run: the end of a test that its timeout or its parent cancelled is marked late, also while a timer keeps its file open; one that passed or failed by itself is not', { timeout: 60_000 }, () => inFolder(async (dir) => {
  mkdirSync(join(dir, 'test'))
  writeFileSync(join(dir, 'test', 'a.test.mjs'), [
    "import { existsSync } from 'node:fs'", "import test from 'node:test'",
    "test('passes', () => {})", "test('fails', () => { throw new Error('no') })", "test('hangs', () => new Promise(() => {}))",
    "test('parent', async t => { void t.test('child', () => new Promise(() => {})) })",
    "const keep = setInterval(() => { if (existsSync('go')) clearInterval(keep) }, 20)", '',
  ].join('\n'))
  const reporter = new URL('../tools/openFilesReporter.mjs', import.meta.url).href
  const { NODE_TEST_CONTEXT: _context, ...env } = process.env
  const run = spawn(process.execPath, ['--test', '--test-timeout=1500', `--test-reporter=${reporter}`, '--test-reporter-destination=lines.jsonl', 'test/a.test.mjs'], { cwd: dir, env, stdio: 'ignore', windowsHide: true })
  const ended = new Promise(done => run.on('exit', done))
  const read = () => (existsSync(join(dir, 'lines.jsonl')) ? readFileSync(join(dir, 'lines.jsonl'), 'utf8') : '')
  const ends = text => text.split('\n').filter(one => one.includes('"at":"end"')).map(one => JSON.parse(one))
  const has = (text, name) => ends(text).some(one => one.test === name)
  let seen = ''
  for (const end = Date.now() + 50_000; Date.now() < end && !(has(seen, 'hangs') && has(seen, 'child')); await new Promise(done => setTimeout(done, 30))) seen = read()
  writeFileSync(join(dir, 'go'), '')
  await ended
  const late = name => [...new Set(ends(seen).filter(one => one.test === name).map(one => one.late === true))]
  assert.deepEqual(['passes', 'fails', 'hangs', 'child'].map(late), [[false], [false], [true], [true]], seen)
  assert.equal(ends(seen).some(one => one.test === null), false, 'the file is still open, for its timer')
  assert.equal(endings(seen), ends(seen).filter(one => one.late !== true).length)
  assert.deepEqual(openFiles(seen).map(one => one.tests.includes('hangs')), [false], 'its own list of open tests still sees it end')
  // The readers of the other lines see every end, late or not.
  const whole = read()
  assert.equal(ends(whole).some(one => one.test === null), true)
  assert.deepEqual(openFiles(whole), [])
}))

test('the real run: the end of a test is told at once, while its own file and one before it are still open', { timeout: 60_000 }, () => inFolder(async (dir) => {
  mkdirSync(join(dir, 'test'))
  const wait = "const until = () => new Promise(done => { const look = setInterval(() => { if (existsSync('go')) { clearInterval(look); done() } }, 20) })\n"
  const head = "import { existsSync } from 'node:fs'\nimport test from 'node:test'\n" + wait
  writeFileSync(join(dir, 'test', 'a.test.mjs'), `${head}test('waits in a', until)\n`)
  writeFileSync(join(dir, 'test', 'b.test.mjs'), `${head}test('quick in b', () => {})\ntest('waits in b', until)\n`)
  const reporter = new URL('../tools/openFilesReporter.mjs', import.meta.url).href
  const { NODE_TEST_CONTEXT: _context, ...env } = process.env
  const run = spawn(process.execPath, ['--test', '--test-concurrency=2', `--test-reporter=${reporter}`, '--test-reporter-destination=lines.jsonl', 'test/a.test.mjs', 'test/b.test.mjs'], { cwd: dir, env, stdio: 'ignore', windowsHide: true })
  const ended = new Promise(done => run.on('exit', done))
  const lines = () => (existsSync(join(dir, 'lines.jsonl')) ? readFileSync(join(dir, 'lines.jsonl'), 'utf8') : '')
  let seen = ''
  for (const end = Date.now() + 50_000; Date.now() < end && endings(seen) === 0; await new Promise(done => setTimeout(done, 30))) seen = lines()
  writeFileSync(join(dir, 'go'), '')
  assert.equal(await ended, 0)
  const told = seen.split('\n').filter(one => one.includes('"at":"end"')).map(one => JSON.parse(one).test)
  assert.deepEqual(told, ['quick in b'], seen)
  assert.equal(endings(lines()), 5, 'the three tests and the two files')
}))

// Mutants: the quiet time never written, or with the sleep in it; a second read of the clock at a look; the lines kept in the temporary folder, or removed at the end.
test('runTests keeps the lines of its reporter where it is told, and beside them, at each look, how long awake no test or file has ended', { timeout: 30_000 }, () => inFolder(async (dir) => {
  const eventsFile = join(dir, 'events.jsonl')
  const child = new EventEmitter()
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  let args = null
  let reads = 0
  let time = Date.parse('2026-11-30T08:41:41Z')
  // One read is one look: a minute later each, and five hours later at the 9th. A file ends at the 4th, and only a test at the 6th.
  const now = () => {
    reads += 1
    time += MIN + (reads === 9 ? 5 * 60 * MIN : 0)
    if (reads === 4 || reads === 6) appendFileSync(eventsFile, `${JSON.stringify({ at: 'end', file: 'x', test: reads === 4 ? null : 'a case' })}\n`)
    if (reads === 13) setImmediate(() => child.emit('close', 0))
    return time
  }
  const out = new PassThrough().resume()
  const code = await runTests({ files: [A], cores: 2, start: (_node, given) => { args = given; return child }, setPriority: () => {}, watchMs: 5, now, out, err: out, cwd: dir, eventsFile })
  assert.equal(code, 0)
  assert.ok(args.includes(`--test-reporter-destination=${eventsFile}`))
  // Six looks of a minute since the 6th read, and the look after the sleep, which counts as one beat (5 ms).
  assert.equal(readFileSync(`${eventsFile}.quiet`, 'utf8'), String(6 * MIN + 5))
  assert.equal(endings(readFileSync(eventsFile, 'utf8')), 2, 'the lines are still there')
  // Read one look (5 ms) after what was written down, by a fixed time, so a slow PC cannot make that look old.
  const { at } = JSON.parse(readFileSync(`${eventsFile}.open`, 'utf8'))
  const { lookMs, ...stopped } = stoppedRun(eventsFile, dir, at + 5)
  assert.deepEqual([stopped, lookMs], [{ open: [], quietMs: 6 * MIN + 5 }, 5], `${lookMs}`)
}))

// Mutants: the paths not from the folder, the tests left out, a missing file that throws, an unread quiet time as 0.
test('node tools/test.mjs --stopped=<file> says which files were still open, as repository paths, and the quiet time; nothing can be read: none, and null', () => inFolder((dir) => {
  assert.equal(cliOf(['--stopped=C:\\x y\\e.jsonl']).stopped, 'C:\\x y\\e.jsonl')
  assert.equal(cliOf([A]).stopped, null)
  const file = join(dir, 'events.jsonl')
  writeFileSync(file, [
    { at: 'start', file: join(dir, 'test', 'a.test.mjs'), test: null }, { at: 'end', file: join(dir, 'test', 'a.test.mjs'), test: null },
    { at: 'start', file: join(dir, 'test', 'work', 'b.test.mjs'), test: null }, { at: 'start', file: join(dir, 'test', 'work', 'b.test.mjs'), test: 'hangs' },
  ].map(one => JSON.stringify(one)).join('\n'))
  const asked = (name) => {
    const ran = spawnSync(process.execPath, [join(ROOT, 'tools', 'test.mjs'), `--stopped=${name}`], { cwd: dir, encoding: 'utf8', windowsHide: true })
    assert.equal(ran.status, 0, ran.stderr)
    return JSON.parse(ran.stdout)
  }
  const open = [{ file: B, tests: ['hangs'] }]
  assert.deepEqual(asked(file), { open, quietMs: null, lookMs: null })
  writeFileSync(`${file}.quiet`, '300000')
  assert.deepEqual(asked(file), { open, quietMs: 300000, lookMs: null })
  // Cut off by the stop.
  for (const cut of ['', 'x']) {
    writeFileSync(`${file}.quiet`, cut)
    assert.equal(stoppedRun(file, dir).quietMs, null, `"${cut}"`)
  }
  assert.deepEqual(asked(join(dir, 'gone.jsonl')), { open: [], quietMs: null, lookMs: null })
}))

// Mutants: the variable ignored, or left in the environment of the tests.
test('the real case: GOLIVE_EVENTS names the file of the reporter\'s lines, which stays after the run, and no test sees the variable', { timeout: 60_000 }, () => inFolder((dir) => {
  mkdirSync(join(dir, 'test'))
  writeFileSync(join(dir, 'test', 'a.test.mjs'), "import assert from 'node:assert'\nimport test from 'node:test'\ntest('sees no variable', () => assert.equal(process.env.GOLIVE_EVENTS, undefined))\n")
  const file = join(dir, 'lines.jsonl')
  const { NODE_TEST_CONTEXT: _context, ...env } = process.env
  const ran = spawnSync(process.execPath, [join(ROOT, 'tools', 'test.mjs'), A], { cwd: dir, encoding: 'utf8', windowsHide: true, env: { ...env, GOLIVE_EVENTS: file } })
  assert.equal(ran.status, 0, ran.stdout + ran.stderr)
  assert.ok(existsSync(file))
  assert.equal(endings(readFileSync(file, 'utf8')), 2, 'its test and the file')
  assert.deepEqual(stoppedRun(file, dir).open, [])
}))

const WINDOWS = process.platform !== 'win32' && 'taskkill is Windows only'
/** A test file that hangs at its top level, and says its process id in `<name>.pid`. */
const hangs = name => `import { renameSync, writeFileSync } from 'node:fs'\nwriteFileSync('${name}.new', String(process.pid))\nrenameSync('${name}.new', '${name}.pid')\nsetInterval(() => {}, 1000)\nawait new Promise(() => {})\n`
/**
 * A real run of `files` (name -> text) that its watchdog stops, with the race of F135 made every time: the stop reaches only the process of the test file
 * `first`, so node's own runner sees that file end and goes on. It is ended by itself, or (`rest`) with what is left as soon as it has written that end.
 * The watchdog's clock stands still until every hanging file is there and `began(lines)` is true, so nothing here waits for a time.
 * `{ code, text, eventsFile }`, what the run printed and where its lines are.
 */
async function stoppedLate(dir, files, { first, rest = false, began = () => true, cores = 8 }) {
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body)
  const eventsFile = join(dir, 'events.jsonl')
  const linesSoFar = () => (existsSync(eventsFile) ? readFileSync(eventsFile, 'utf8') : '')
  const pidOf = name => Number(readFileSync(join(dir, `${name}.pid`), 'utf8'))
  const hanging = Object.keys(files).filter(name => files[name] === hangs(name))
  let time = 0
  const now = () => {
    if (hanging.every(name => existsSync(join(dir, `${name}.pid`))) && began(linesSoFar())) time += 100
    return time
  }
  const { NODE_TEST_CONTEXT: _context, ...env } = process.env
  let [text, own, watch] = ['', null, null]
  const start = (program, args, options) => {
    const child = spawn(program, args, { ...options, env })
    own = child.pid
    // Whom the stop ends (and with what it starts): only that file's process, once it is there.
    Object.defineProperty(child, 'pid', { get: () => (existsSync(join(dir, `${first}.pid`)) ? pidOf(first) : own) })
    // The rest of the stop, a moment later: once the runner has written that the first one ended.
    if (rest) watch = setInterval(() => {
      if (!linesSoFar().split('\n').some(line => line.includes('"at":"end"') && line.includes(first) && line.includes('"test":null'))) return
      clearInterval(watch)
      spawnSync('taskkill', ['/pid', String(own), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    }, 10)
    return child
  }
  const out = { write: (chunk) => { text += String(chunk) } }
  try {
    // No list of boards, so nothing but that is ended (stopInside).
    const code = await runTests({ files: Object.keys(files), cores, start, setPriority: () => {}, stallMs: 1000, watchMs: 20, now, out, err: out, cwd: dir, env: { WORKER_BOARD_HOME: join(dir, 'no-boards') }, eventsFile })
    return { code, text, eventsFile }
  } finally {
    clearInterval(watch)
    for (const name of hanging) {
      try {
        process.kill(pidOf(name))
      } catch {
        // ended already
      }
    }
  }
}

// F135 (B422's go-live, 2026-12-01): the stop ends a hanging file, and node's runner goes on to its summary before it is ended itself. Mutants: a run
// that stalled says which files failed as a whole, what was open is read after the stop again, nothing is written down right before the stop.
test("F135, the real run: node's runner still writes its whole summary after the watchdog's stop, and all that counts is the stop: no file failed as a whole, the file that hung was open, and its change's own hang is its fault", { timeout: 60_000, skip: WINDOWS }, () => inFolder(async (dir) => {
  // One file at a time: the third starts only after the stop, so it was never open.
  const [ENDED, HUNG, NEXT] = ['a-ended.test.mjs', 'b-hung.test.mjs', 'c-next.test.mjs']
  const { code, text, eventsFile } = await stoppedLate(dir, { [ENDED]: "import test from 'node:test'\ntest('a', () => { process.exit(3) })\n", [HUNG]: hangs(HUNG), [NEXT]: "import test from 'node:test'\ntest('next', () => {})\n" },
    { first: HUNG, began: lines => ownFailures(lines).length > 0, cores: 2 })
  const lines = readFileSync(eventsFile, 'utf8')
  const verdict = gateVerdict(text, 'board', code)
  // The race is there: its words come after the stop's, its lines are whole, and by them nothing is open.
  assert.match(text.slice(text.indexOf('\nstalled: ')), /^ℹ fail 2$/m)
  assert.deepEqual([readRun(lines).whole, openFiles(lines), ownFailures(lines).map(one => one.why)], [true, [], ['end']])
  assert.equal(startedFiles(lines).some(one => one.endsWith(NEXT)), true, 'it started, after the stop')
  assert.deepEqual([code, verdict.stop, verdict.files], [1, 'stall', undefined])
  assert.match(verdict.why, /files still open: b-hung\.test\.mjs \(at its top level\)/)
  assert.doesNotMatch(text, /failed as a whole/)
  const { open } = stoppedRun(eventsFile, dir)
  assert.deepEqual(open, [{ file: HUNG, tests: [] }])
  const kind = changed => stopKind({ main: true, by: 'stall', open: open.map(one => one.file), changed }).kind
  assert.deepEqual([kind([HUNG]), kind([ENDED])], ['own-gate', 'could-not-check'])
  // Nothing compares or excuses it, whole lines or not.
  const result = runResult({ verdict, events: lines, file: HUNG, open: [HUNG], changed: [] })
  assert.deepEqual([result.stop, result.cause, nextStep({ alone: result }).step], ['stall', 'pc', 'could-not-check'])
  assert.equal(nextStep({ alone: { ...result, stop: null, run: readRun('{"at":"fail","run":"r","file":"x","case":["a"],"late":true}\n{"at":"summary","run":"r","tests":1}\n') }, main: result }).why, "it could not be compared with main: main's run was stopped")
  assert.equal(dailyOf({ day: '2026-12-01', output: text, verdict, events: lines, open: open.map(one => one.file) }).result, 'none')
}))

// Mutants: as above.
test("F135, the real run: of two files that hung, the stop ends the other one first, and node's runner writes that before it is ended: both were open, so it is not the fault of the change that has only the second", { timeout: 60_000, skip: WINDOWS }, () => inFolder(async (dir) => {
  const [OTHER, OWN] = ['b-other.test.mjs', 'c-own.test.mjs']
  const { code, text, eventsFile } = await stoppedLate(dir, { [OTHER]: hangs(OTHER), [OWN]: hangs(OWN) }, { first: OTHER, rest: true })
  assert.deepEqual(openFiles(readFileSync(eventsFile, 'utf8')).map(one => one.file.split(/[\\/]/).at(-1)), [OWN], 'the race is there: by its lines only that one is open')
  assert.equal(gateVerdict(text, 'board', code).stop, 'stall')
  const open = stoppedRun(eventsFile, dir).open.map(one => one.file)
  assert.deepEqual(open, [OTHER, OWN])
  assert.equal(stopKind({ main: true, by: 'stall', open, changed: [OWN] }).kind, 'could-not-check')
}))

/** A reporter's line of `name` in `dir`, with its line end. */
const eventLine = (dir, at, name, test = null) => `${JSON.stringify({ at, file: join(dir, name), test })}\n`

// Mutants: each condition of a record that counts left out, a record beside the lines of another run, the one that was not moved into place read.
test('F135: --stopped goes by what was written down only when that can be read, is whole and is of these very lines; else by the lines, as before', () => inFolder((dir) => {
  const file = join(dir, 'events.jsonl')
  const line = (...args) => eventLine(dir, ...args)
  const before = line('start', 'a.mjs') + line('start', 'b.mjs') + line('start', 'b.mjs', 'hangs')
  writeFileSync(file, before + line('end', 'a.mjs'))
  const open = () => stoppedRun(file, dir).open
  const [byLines, byRecord] = [[{ file: 'b.mjs', tests: ['hangs'] }], [{ file: 'a.mjs', tests: [] }, { file: 'b.mjs', tests: ['hangs'] }]]
  assert.deepEqual(open(), byLines, 'nothing is written down')
  writeOpen(file, Buffer.from(before), { stopping: true, everyMs: 30_000 })
  assert.deepEqual(open(), byRecord)
  assert.equal(existsSync(`${file}.open.new`), false, 'it was moved into place')
  const text = readFileSync(`${file}.open`, 'utf8')
  const good = JSON.parse(text)
  const { at: _at, ...noTime } = good
  for (const broken of [
    '', text.slice(0, -30), 'null', '7', '[]', '{}', ...[
      noTime, { ...good, at: 'now' }, { ...good, at: null }, { ...good, everyMs: 0 }, { ...good, everyMs: -1 }, { ...good, everyMs: '30000' }, { ...good, everyMs: null }, { ...good, stopping: 1 }, { ...good, stopping: undefined },
      { ...good, bytes: 0, hash: createHash('sha256').digest('hex') }, { ...good, bytes: 1.5 }, { ...good, bytes: String(good.bytes) }, { ...good, bytes: good.bytes - 1 }, { ...good, bytes: good.bytes + 1 }, { ...good, hash: 'a'.repeat(64) }, { ...good, hash: undefined },
      { ...good, open: undefined }, { ...good, open: {} }, { ...good, open: [null] }, { ...good, open: [{ file: 7, tests: [] }] }, { ...good, open: [{ file: 'a' }] },
    ].map(one => JSON.stringify(one)),
  ]) {
    writeFileSync(`${file}.open`, broken)
    assert.deepEqual([open(), stoppedRun(file, dir).lookMs], [byLines, null], broken)
  }
  // Of an earlier run with the same name: other lines, or more of them than this run has.
  writeFileSync(`${file}.open`, text)
  assert.deepEqual(open(), byRecord)
  for (const lines of [line('start', 'b.mjs') + line('start', 'a.mjs') + line('start', 'c.mjs') + line('start', 'd.mjs'), line('start', 'a.mjs'), '']) {
    writeFileSync(file, lines)
    assert.deepEqual(open().map(one => one.file), openFiles(lines).map(one => one.file.split(/[\\/]/).at(-1)), lines)
  }
  // One that was never moved into place.
  writeFileSync(file, before + line('end', 'a.mjs'))
  rmSync(`${file}.open`)
  writeFileSync(`${file}.open.new`, text)
  assert.deepEqual(open(), byLines)
}))

// Mutants: what started since is left out, named twice, or also for the run's own stop; only the starts of tests; a look of any age, or of none, knows the
// quiet time; one look is already too old; a time that has yet to come; an own stop that was long ago knows it no more; half a line counts.
test('F135: at a look, what was open then counts, with every file that started since, whatever the lines say of their ends; right before its own stop exactly that; a look older than three looks knows no quiet time', () => inFolder((dir) => {
  const file = join(dir, 'events.jsonl')
  const line = (...args) => eventLine(dir, ...args)
  const before = line('start', 'a.mjs') + line('start', 'b.mjs') + line('start', 'b.mjs', 'hangs') + line('start', 'done.mjs') + line('end', 'done.mjs')
  // Several end between two looks, and others start and end: one by itself, one by the stop, nobody can tell which.
  const after = line('end', 'a.mjs') + line('start', 'c.mjs') + line('start', 'c.mjs', 'one') + line('end', 'b.mjs') + line('end', 'c.mjs') + line('start', 'd.mjs') + line('start', 'a.mjs', 'again') + line('start', 'b.mjs')
  writeFileSync(`${file}.quiet`, '300000')
  const keep = (stopping, at = 1_000_000, lines = before) => {
    writeFileSync(file, lines)
    writeOpen(file, readFileSync(file), { stopping, everyMs: 30_000, at })
    writeFileSync(file, before + after)
  }
  const names = now => stoppedRun(file, dir, now).open.map(one => `${one.file}${one.tests.map(name => ` ${name}`).join('')}`)
  keep(false)
  assert.deepEqual(names(1_000_000), ['a.mjs', 'b.mjs hangs', 'c.mjs', 'd.mjs'])
  for (const [now, quietMs] of [[1_000_000, 300_000], [1_030_001, 300_000], [1_090_000, 300_000], [1_090_001, null], [9_000_000, null], [999_999, null]]) {
    assert.deepEqual([stoppedRun(file, dir, now).quietMs, stoppedRun(file, dir, now).lookMs], [quietMs, now - 1_000_000], String(now))
    assert.equal(names(now).length, 4, 'what was open does not depend on its age')
  }
  keep(true)
  for (const now of [1_000_000, 9_000_000, 999_999]) assert.deepEqual([names(now), stoppedRun(file, dir, now).quietMs], [['a.mjs', 'b.mjs hangs'], 300_000], String(now))
  // A start that was only half written at the look is one that came after it.
  keep(false, 1_000_000, before + line('end', 'a.mjs') + line('start', 'c.mjs').slice(0, 15))
  assert.deepEqual(names(1_000_000), ['b.mjs hangs', 'c.mjs', 'd.mjs'])
  // Without a whole line there is nothing to write down.
  rmSync(`${file}.open`)
  for (const lines of ['', before.slice(0, 20)]) writeOpen(file, Buffer.from(lines), { stopping: true, everyMs: 30_000 })
  assert.deepEqual([existsSync(`${file}.open`), existsSync(`${file}.open.new`)], [false, false])
  assert.deepEqual(startedFiles(`${before}{"at":"st\nnull\n7\n{"at":"start","file":7,"test":null}\n{"at":"start","file":"x"}\n${line('end', 'only ended.mjs')}${line('start', 'only a test.mjs', 'one')}${after}`).map(one => one.split(/[\\/]/).at(-1)), ['a.mjs', 'b.mjs', 'done.mjs', 'x', 'c.mjs', 'd.mjs'])
  assert.deepEqual(startedFiles(undefined), [])
}))

// Mutants: what an earlier run left is kept, nothing is written at a look, the look says that the run stops itself, a fault ends the run, is said at
// every look or not at all; it is also done in the temporary folder.
test('F135: a run takes away what an earlier one of the same name left, writes down what is open at each look, and goes on when that cannot be done, which it says once', { timeout: 30_000 }, async () => {
  const play = (dir, at) => {
    const eventsFile = join(dir, 'events.jsonl')
    const child = new EventEmitter()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    let [reads, text] = [0, '']
    const now = () => {
      reads += 1
      at(reads, eventsFile)
      if (reads === 12) setImmediate(() => child.emit('close', 0))
      return reads * 1000
    }
    const out = { write: (chunk) => { text += String(chunk) } }
    return runTests({ files: [A], cores: 2, start: () => child, setPriority: () => {}, watchMs: 5, now, out, err: out, cwd: dir, eventsFile }).then(code => ({ code, text, eventsFile }))
  }
  await inFolder(async (dir) => {
    const seen = []
    for (const end of ['.open', '.open.new']) writeFileSync(join(dir, `events.jsonl${end}`), 'of an earlier run')
    const { code, text, eventsFile } = await play(dir, (reads, file) => {
      if (reads === 2) seen.push(existsSync(`${file}.open`), existsSync(`${file}.open.new`))
      if (reads === 4) writeFileSync(file, eventLine(dir, 'start', 'a.mjs'))
      if (reads === 7) seen.push(JSON.parse(readFileSync(`${file}.open`, 'utf8')))
      if (reads === 8) appendFileSync(file, eventLine(dir, 'start', 'b.mjs'))
    })
    const [left, leftNew, first] = seen
    const last = JSON.parse(readFileSync(`${eventsFile}.open`, 'utf8'))
    assert.deepEqual([left, leftNew], [false, false])
    assert.deepEqual([first, last].map(one => one.open.map(each => each.file)), [[join(dir, 'a.mjs')], [join(dir, 'a.mjs'), join(dir, 'b.mjs')]])
    assert.deepEqual([last.stopping, last.everyMs, Math.abs(Date.now() - last.at) < MIN], [false, 5, true])
    assert.deepEqual([code, text.includes('note:')], [0, false], text)
  })
  // Where it would be moved to, and where it is first written: a folder with something in it stands there.
  for (const end of ['.open', '.open.new']) {
    await inFolder(async (dir) => {
      const { code, text } = await play(dir, (reads, file) => {
        if (reads !== 4) return
        writeFileSync(file, eventLine(dir, 'start', 'a.mjs'))
        mkdirSync(join(`${file}${end}`, 'in it'), { recursive: true })
      })
      assert.equal(code, 0)
      assert.deepEqual(text.split('\n').filter(line => line.startsWith('note: ')).map(line => line.replace(/\(.*?\)/, '(why)')), ['note: the open files could not be written down (why): a stop of this run may go by its lines'], text)
    })
  }
  // And when what an earlier run left cannot be taken away.
  await inFolder(async (dir) => {
    mkdirSync(join(dir, 'events.jsonl.open', 'in it'), { recursive: true })
    const { code, text } = await play(dir, () => {})
    assert.deepEqual([code, text.split('note: the open files could not be written down').length - 1], [0, 1], text)
  })
})

// Mutants: the record of the last look decides for a run that was not stopped (the daily run's open files).
test('F135, the real run: in a run that ends by itself, what its last look wrote down changes nothing, though by that its file was still open', { timeout: 60_000 }, () => inFolder(async (dir) => {
  // It ends once a look has written down that it is open (or after 20 s: a tool that writes nothing down must not keep the file open for good).
  const name = 'x.test.mjs'
  writeFileSync(join(dir, name), "import { existsSync } from 'node:fs'\nimport test from 'node:test'\ntest('waits for a look', async () => { for (const end = Date.now() + 20000; !existsSync('events.jsonl.open') && Date.now() < end;) await new Promise(done => setTimeout(done, 10)); throw new Error('no') })\n")
  const eventsFile = join(dir, 'events.jsonl')
  const { NODE_TEST_CONTEXT: _context, ...env } = process.env
  let text = ''
  const out = { write: (chunk) => { text += String(chunk) } }
  // Looks so far apart that hardly ever one comes between the file's end and the run's.
  const code = await runTests({ files: [name], cores: 2, start: (program, args, options) => spawn(program, args, { ...options, env }), setPriority: () => {}, watchMs: 400, out, err: out, cwd: dir, eventsFile })
  const events = readFileSync(eventsFile, 'utf8')
  const verdict = gateVerdict(text, 'board', code)
  const result = runResult({ verdict, events, file: name, open: [name], changed: [name] })
  assert.deepEqual([code, verdict.stop, result.stop, result.cause, result.ownOpen, result.run.whole, nextStep({ alone: result }).step], [1, undefined, null, 'tests', false, true, 'run-main'], text)
  const daily = dailyOf({ day: '2026-12-01', output: text, verdict, events, open: [name] })
  assert.deepEqual([daily.result, daily.open, text.includes('note:')], ['red', [], false])
}))

// The board may set this harness's own class while it runs (Low: to idle, at its pass about every 10 s; its end: a heavy run's back to
// below normal). So a command counts only when that class was the same before and after it. Otherwise it goes again, at most 5 times.
// Mutants: never lowered, always lowered, raised from idle, the script's own priority left lower (the text: the harness takes that for
// the board's), a command whose class changed counts.
test('the real script: -BelowNormal starts a command below normal when the script runs at normal, never raises an idle one, and leaves the script as it was', { timeout: 60_000, skip: process.platform !== 'win32' }, t => inFolder((dir) => {
  const land = readFileSync(join(ROOT, 'tools', 'land.ps1'), 'utf8').replace(/\r\n/g, '\n')
  const from = land.indexOf('\nfunction Invoke-GateCommand(')
  assert.ok(from > 0)
  const command = land.slice(from + 1, land.indexOf('\n}\n', from) + 3)
  assert.match(command, /^ {2}try \{ \$process = \[System\.Diagnostics\.Process\]::Start\(\$psi\) \} finally \{ if \(\$lower\) \{ \$self\.PriorityClass = \$had \} \}$/m, 'its own class is put back')
  const harness = join(dir, 'priority.ps1')
  const path = name => `'${join(dir, name).replace(/'/g, "''")}'`
  writeFileSync(join(dir, 'say.mjs'), "import { getPriority } from 'node:os'\nconsole.log(getPriority())\n")
  writeFileSync(harness, [
    "$ErrorActionPreference = 'Stop'",
    'Set-StrictMode -Version 2.0',
    command,
    'function Get-SleepGapMs { return [double]1e12 }',
    'function Restore-HandOffPlace([string]$Dir) {}',
    "function Read-NewText($Path, $From) { return '' }",
    'function Get-OwnClass { return [string][System.Diagnostics.Process]::GetCurrentProcess().PriorityClass }',
    "function Set-OwnClass([string]$Class) { $own = [System.Diagnostics.Process]::GetCurrentProcess(); $own.PriorityClass = $Class }",
    // As the board would: the first command's harness is set to idle before it ends (the harness must see it and go again).
    '$script:boards = 1',
    "function Write-SleptNote($Stretches, $Ms) { if ($script:boards -gt 0) { $script:boards -= 1; Set-OwnClass 'Idle' } }",
    '$pollMs = 50; $lockBeatSeconds = 1e9; $gateMinutes = [double]20; $gateQueueMinutes = [double]120',
    "foreach ($class in 'Normal', 'Idle') {",
    '  foreach ($low in $true, $false) {',
    "    $said = 'the board changed the class of this test each time'",
    '    for ($try = 1; $try -le 5; $try += 1) {',
    '      Set-OwnClass $class',
    `      $log = Join-Path ${path('.')} "$class-$low-$try.log"`,
    '      $before = Get-OwnClass',
    `      $code = Invoke-GateCommand "\`"${process.execPath}\`" say.mjs" ${path('.')} $log -Limit 'x' -BelowNormal:$low`,
    '      if ($before -ne $class -or (Get-OwnClass) -ne $class) { continue }',
    '      $said = "code=$code said=$([System.IO.File]::ReadAllText($log).Trim()) try=$try"',
    '      break',
    '    }',
    '    "$class $low $said"',
    '  }',
    '}',
  ].join('\r\n'))
  const { NODE_TEST_CONTEXT: _context, ...env } = process.env
  const ran = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', harness], { encoding: 'utf8', windowsHide: true, env })
  const lines = ran.stdout.trim().split(/\r?\n/)
  assert.deepEqual([ran.status, lines.length], [0, 4], ran.stdout + ran.stderr)
  const moved = lines.filter(line => line.endsWith('the board changed the class of this test each time'))
  if (moved.length > 0) return t.skip(moved.join('; '))
  const tries = lines.map(line => Number(/ try=(\d)$/.exec(line)?.[1]))
  assert.ok(tries[0] >= 2, `a command whose class changed must not count: ${lines[0]}`)
  assert.deepEqual(lines.map(line => line.replace(/ try=\d$/, '')), [
    'Normal True code=0 said=10', 'Normal False code=0 said=0', 'Idle True code=0 said=19', 'Idle False code=0 said=19',
  ], ran.stdout + ran.stderr)
}))

// Mutants: each rerun gets the whole limit, or another one in a worktree that is not the gate's own (G), the time used not added or only
// the last one's, a rerun with nothing left started, the words
// of the limit, no look at the held place before a rerun.
test('the real script: the reruns alone share one limit: each gets what the ones before it left, and with nothing left the next does not start', { timeout: 60_000, skip: process.platform !== 'win32' }, () => inFolder((dir) => {
  const land = readFileSync(join(ROOT, 'tools', 'land.ps1'), 'utf8').replace(/\r\n/g, '\n')
  const fn = (name) => {
    const from = land.search(new RegExp(`^function ${name}[ ({]`, 'm'))
    assert.ok(from >= 0, `land.ps1 has ${name}`)
    const line = land.slice(from, land.indexOf('\n', from))
    return line.endsWith('}') ? line : land.slice(from, land.indexOf('\n}\n', from) + 3)
  }
  const harness = join(dir, 'reruns.ps1')
  writeFileSync(harness, [
    "$ErrorActionPreference = 'Stop'",
    'Set-StrictMode -Version 2.0',
    ...['Span-Words', 'Get-LimitWords', 'Invoke-RerunAlone'].map(fn),
    "$gateFileCommand = 'run {file}'; $rerunMinutes = [double]20; $script:gateCameAt = [long]5; $script:rerunUsed = [double]0; $script:gateUsed = [double]0; $script:gateTemp = 'G'",
    // B1791: the PC stays on Full here (test/lowGateLimit.test.mjs has Low).
    '$script:gateFactor = [double]1; function Update-GateLevel {}',
    'function Restore-HandOffPlace([string]$WorkDir) { "held $WorkDir" | Out-Host }',
    'function Invoke-GateCommand([string]$Command, [string]$WorkDir, [string]$Output, [long]$CameAt, [double]$Minutes, [double]$Spent, [string]$Note, [switch]$LevelLimit, [string]$Events, [string]$HoldDir) {',
    '  "$Command in $WorkDir at $CameAt for $($Minutes - $Spent) of $(Get-LimitWords $Minutes $Note) level $LevelLimit to $Events, held $HoldDir" | Out-Host',
    '  $script:gateUsed = $script:takes',
    '  return 7',
    '}',
    "foreach ($one in @(8, 'G'), @(9.5, 'W'), @(2.5, 'G'), @(1, 'W')) {",
    '  $takes = $one[0]; $script:takes = [double]$takes',
    "  \"code $(Invoke-RerunAlone \"f$takes\" $($one[1]) (Join-Path '" + dir.replace(/'/g, "''") + "' \"$takes.log\") 'E')\"",
    '}',
  ].join('\r\n'))
  const { NODE_TEST_CONTEXT: _context, ...env } = process.env
  const ran = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', harness], { encoding: 'utf8', windowsHide: true, env })
  assert.deepEqual(ran.stdout.trim().split(/\r?\n/), [
    'held G', 'run f8 in G at 5 for 20 of 20 minutes (all reruns together) level True to E, held G', 'code 7',
    'held G', 'run f9.5 in W at 5 for 12 of 20 minutes (all reruns together) level True to E, held G', 'code 7',
    'held G', 'run f2.5 in G at 5 for 2.5 of 20 minutes (all reruns together) level True to E, held G', 'code 7',
    'code -1',
  ], ran.stdout + ran.stderr)
  const words = readFileSync(join(dir, '1.log'), 'utf8').trim()
  assert.equal(words, 'the gate ran longer than 20 minutes (all reruns together) before this rerun could start and was stopped')
  assert.deepEqual(gatePassed(words, 'board', -1), { ok: false, why: words, stop: 'limit', cause: 'pc' })
}))

// The core review: rerun-step knows of the stop from the kept file, but the words of the call that judged the run may be lost. Mutants: they are
// needed all the same (it ends as an unexpected error), another kind, rerun-step's words left out.
test("land.ps1's own Deny-Stopped: without what judged the run, the refusal has rerun-step's own words and kind", { timeout: 60_000, skip: process.platform !== 'win32' }, () => inFolder((dir) => {
  const land = readFileSync(join(ROOT, 'tools', 'land.ps1'), 'utf8').replace(/\r\n/g, '\n')
  const from = land.indexOf('function Deny-Stopped(')
  const harness = join(dir, 'deny.ps1')
  writeFileSync(harness, [
    "$ErrorActionPreference = 'Stop'",
    'Set-StrictMode -Version 2.0',
    land.slice(from, land.indexOf('\n}\n', from) + 3),
    "$script:gateTemp = 'G'; $script:gateLog = 'the log'; $script:work = 'W'; $script:changedFile = 'C'; $script:stopFile = ''",
    'function Refuse([string]$Why, [string]$Stage) { "$Stage, $Why" | Out-Host; throw "refused" }',
    'function Save-Stopped([string]$Events, [string]$Folder) { "read" | Out-Host }',
    'function Invoke-Landing([string[]]$Ask) { "asked" | Out-Host; return @{ code = 2; json = $null; err = "" } }',
    "$next = New-Object PSObject -Property @{ why = \"main's run was stopped: the time for the reruns was up\"; kind = 'could-not-check' }",
    "try { Deny-Stopped 'the run of x on main abc was stopped' 'rerun' @{ json = $null; err = 'e' } 'E' 'x' 'M' $next } catch { \"ended: $($_.Exception.Message)\" | Out-Host }",
  ].join('\r\n'))
  const { NODE_TEST_CONTEXT: _context, ...env } = process.env
  const ran = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', harness], { encoding: 'utf8', windowsHide: true, env })
  assert.deepEqual(ran.stdout.trim().split(/\r?\n/), [
    "could-not-check, the run of x on main abc was stopped: main's run was stopped: the time for the reruns was up (see the log)", 'ended: refused',
  ], ran.stdout + ran.stderr)
}))

// Mutants: each number changed, at either place, and a number of its own in Initialize-Settings.
test('the real script: its limits are 20, 20, 10 and 20 minutes and 120 for the slot, each written once; only a test\'s -Config says another', { timeout: 60_000, skip: process.platform !== 'win32' }, () => inFolder((dir) => {
  const land = readFileSync(join(ROOT, 'tools', 'land.ps1'), 'utf8').replace(/\r\n/g, '\n')
  const names = ['gateMinutes', 'rerunMinutes', 'dailyMinutes', 'modMinutes', 'gateQueueMinutes']
  const first = land.split('\n').filter(line => /^\$\w+Minutes = /.test(line) && names.some(name => line.startsWith(`$${name} = `)))
  const used = land.split('\n').filter(line => names.some(name => line.startsWith(`  $script:${name} = `)))
  assert.deepEqual([first.length, used.length], [names.length, names.length], 'each is set once at the top and once from the settings')
  assert.deepEqual(used.filter(line => /\d/.test(line)), [], 'no number beside the settings')
  const setting = land.slice(land.indexOf('\nfunction Get-Setting') + 1, land.indexOf('\n}\n', land.indexOf('\nfunction Get-Setting')) + 3)
  const harness = join(dir, 'limits.ps1')
  const said = `"${names.map(name => `$${name}`).join(' ')}"`
  writeFileSync(harness, [
    "$ErrorActionPreference = 'Stop'", 'Set-StrictMode -Version 2.0', '$cfg = $null', setting, ...first,
    'function Set-Limits {', ...used, '}', 'Set-Limits', said, "$cfg = '{ \"gateMinutes\": 1, \"dailyMinutes\": 2 }' | ConvertFrom-Json", 'Set-Limits', said,
  ].join('\r\n'))
  const ran = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', harness], { encoding: 'utf8', windowsHide: true })
  assert.deepEqual(ran.stdout.trim().split(/\r?\n/), ['20 20 10 20 120', '1 20 2 20 120'], ran.stdout + ran.stderr)
}))

test('B1768: the last look\'s age is measured at the stop, not at the read; without a stop time it is measured at the read and said', () => inFolder((dir) => {
  const file = join(dir, 'events.jsonl')
  writeFileSync(file, eventLine(dir, 'start', 'a.mjs'))
  writeFileSync(`${file}.quiet`, '300000')
  writeOpen(file, readFileSync(file), { stopping: false, everyMs: 30_000, at: 1_000_000 })
  const read = (stopAt, now = 1_150_000) => {
    if (stopAt === null) rmSync(`${file}.stopat`, { force: true })
    else writeFileSync(`${file}.stopat`, String(stopAt))
    const { quietMs, lookMs, oldLook } = stoppedRun(file, dir, now)
    return [quietMs, lookMs, oldLook]
  }
  assert.deepEqual(read(1_030_000), [300_000, 30_000, undefined], 'a look 30 s before the stop, read 2 minutes after it')
  assert.deepEqual(read(1_090_001, 9_000_000), [null, 90_001, undefined], 'a look over 90 s before the stop is old')
  assert.deepEqual(read(999_000), [300_000, 0, undefined], 'a look written while the run was being stopped')
  assert.deepEqual(read(900_000), [null, -100_000, undefined], 'a stop long before the look is not of this run')
  assert.deepEqual(read(null), [null, 150_000, 'read'], 'no stop time: the age at the read, as before')
  assert.deepEqual(read(null, 1_030_000), [300_000, 30_000, undefined])
}))

test('B1768: stopKind says in its words when the age was measured at the read', () => {
  const given = { main: true, by: 'limit', open: ['test/a.test.mjs'], changed: ['test/a.test.mjs'], quietMs: null }
  assert.match(stopKind({ ...given, oldLook: 'read' }).why, /measured when it was read, as no time of the stop was given$/)
  assert.doesNotMatch(stopKind(given).why, /measured when/)
  assert.equal(stopKind({ ...given, quietMs: 6 * 60_000 }).kind, 'own-gate')
})

test('B1768: after a slow teardown and a sleep of the PC before the read, a run whose own test hung stays own-gate', () => inFolder((dir) => {
  const file = join(dir, 'events.jsonl')
  writeFileSync(file, eventLine(dir, 'start', 'a.mjs'))
  writeFileSync(`${file}.quiet`, String(6 * 60_000))
  writeOpen(file, readFileSync(file), { stopping: false, everyMs: 30_000, at: 1_000_000 })
  writeFileSync(`${file}.stopat`, '1020000')
  for (const [after, what] of [[2 * 60_000, 'a slow teardown'], [8 * 60 * 60_000, 'a sleep of the PC']]) {
    const { open, quietMs, oldLook } = stoppedRun(file, dir, 1_020_000 + after)
    assert.equal(stopKind({ main: true, by: 'limit', open: open.map(one => one.file), changed: ['a.mjs'], quietMs, oldLook }).kind, 'own-gate', what)
  }
}))
