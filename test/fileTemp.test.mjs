// F149 (2026-12-09): each test file of a tools/test.mjs run gets a temporary folder of its own (tools/fileTemp.mjs), and the run
// ends with one line of what each file left there (brief .claude/overview/briefs/f149-temp-per-file.md).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { NAME_END, ROOT_ENV, folderNameOf, insideOf, takeOwn, takesOwn } from '../tools/fileTemp.mjs'
import { HOLD_MAX_MS } from '../tools/one-at-a-time.mjs'
import { FILE_TEMP_ENV, OLD_ROOT_MS, finishedRoots, leftCounts, leftLine, runTests, sweepOldRoots, sweptWords } from '../tools/test.mjs'
import { execArgvOf, optionsOf } from '../tools/orderedRun.mjs'
import { tempDir } from './tempDir.mjs'

// As test/testRun.test.mjs: runTests judged on its own, never inside the fence of the run around it.
for (const name of ['HEAVY_RUN_PRIORITY', 'HEAVY_RUN_MASK', 'HEAVY_RUN_CORES', 'HEAVY_RUN_AT_ONCE']) delete process.env[name]

test('F149: the run names its root under the one name the preload reads', () => {
  assert.equal(FILE_TEMP_ENV, ROOT_ENV)
})

test('F149: a test file\'s folder is short, kept apart from a file of the same base name, and the same each time', () => {
  const kinds = folderNameOf('test/work/kinds.test.mjs')
  assert.match(kinds, /^kinds-[0-9a-f]{6}$/)
  assert.equal(folderNameOf('test\\work\\kinds.test.mjs'), kinds, 'either slash')
  assert.notEqual(folderNameOf('test/kinds.test.mjs'), kinds, 'another folder, another name')
  const long = folderNameOf('test/supervisor/aVeryLongTestFileNameIndeed.test.mjs')
  assert.equal(long.length, 12 + 1 + 6, 'the base name cut to 12 (chat 1: Windows tools break near 260 characters)')
  assert.equal(folderNameOf('test/a b(c).test.mjs').slice(0, 6), 'a_b_c_')
})

test('F149: only a test file\'s process of a run that named its root takes a folder, and only once', () => {
  const root = 'C:/h/files-ab12cd'
  const file = 'C:/b/test/a.test.mjs'
  assert.equal(takesOwn({ env: { [ROOT_ENV]: root, NODE_TEST_CONTEXT: 'child-v8', TMP: 'C:/h' }, argv1: file }), true)
  assert.equal(takesOwn({ env: { NODE_TEST_CONTEXT: 'child-v8', TMP: 'C:/h' }, argv1: file }), false, 'a plain node --test: as before')
  assert.equal(takesOwn({ env: { [ROOT_ENV]: root, TMP: 'C:/h' }, argv1: file }), false, 'the runner itself, or a process a test starts')
  assert.equal(takesOwn({ env: { [ROOT_ENV]: root, NODE_TEST_CONTEXT: 'child-v8', TMP: `${root}/a-123456` }, argv1: file }), false, 'already inside: a nested start keeps its file\'s folder')
  assert.equal(takesOwn({ env: { [ROOT_ENV]: root, NODE_TEST_CONTEXT: 'child-v8', TMP: 'C:/H/FILES-AB12CD/a-123456' }, argv1: file }), false, 'letter case aside')
  assert.equal(insideOf('C:/h/files-ab12cdX', root), false, 'a name that only starts like the root')
  assert.equal(insideOf('D:/h/files-ab12cd', root), false, 'another drive')
})

test('F149: taking the folder sets TMP, TEMP and TMPDIR and writes the file\'s path beside it', async t => {
  const root = await tempDir(t, 'f149-root-')
  const env = { [ROOT_ENV]: root, NODE_TEST_CONTEXT: 'child-v8', TMP: 'C:/elsewhere', TEMP: 'C:/elsewhere' }
  const dir = takeOwn({ env, argv1: 'test/work/kinds.test.mjs', cwd: 'C:/b' })
  const name = folderNameOf('test/work/kinds.test.mjs')
  assert.equal(dir, join(root, name))
  assert.deepEqual([env.TMP, env.TEMP, env.TMPDIR], [dir, dir, dir])
  assert.equal(readFileSync(join(root, `${name}${NAME_END}`), 'utf8'), 'test/work/kinds.test.mjs')
  assert.equal(takeOwn({ env, argv1: 'test/other.test.mjs', cwd: 'C:/b' }), null, 'once: a second look inside it changes nothing')
})

test('F149: the counts read from the root, and the line the run ends with', async t => {
  const root = await tempDir(t, 'f149-count-')
  const make = (file, entries) => {
    const name = folderNameOf(file)
    writeFileSync(join(root, `${name}${NAME_END}`), `${file}\n`)
    if (entries === null) return
    mkdirSync(join(root, name))
    for (let i = 0; i < entries; i += 1) mkdirSync(join(root, name, `left-${i}`))
  }
  make('test/b.test.mjs', 2)
  make('test/a.test.mjs', 2)
  make('test/clean.test.mjs', 0)
  make('test/gone.test.mjs', null)
  make('test/most.test.mjs', 3)
  const counts = leftCounts(root).sort((x, y) => x.file.localeCompare(y.file))
  assert.deepEqual(counts, [
    { file: 'test/a.test.mjs', n: 2 }, { file: 'test/b.test.mjs', n: 2 }, { file: 'test/clean.test.mjs', n: 0 },
    { file: 'test/gone.test.mjs', n: 0 }, { file: 'test/most.test.mjs', n: 3 },
  ])
  assert.equal(leftLine(counts), 'temp left by test files: 7 entries in 3 files: test/most.test.mjs 3, test/a.test.mjs 2, test/b.test.mjs 2')
  assert.equal(leftLine([{ file: 'test/x.test.mjs', n: 1 }]), 'temp left by test files: 1 entry in 1 file: test/x.test.mjs 1')
  assert.equal(leftLine([{ file: 'test/x.test.mjs', n: 0 }]), 'temp left by test files: 0')
  assert.equal(leftLine([]), 'temp left by test files: 0')
})

test('F149: the ordered runner takes --import and gives it to run() as its execArgv', () => {
  const options = optionsOf(['--test', '--test-reporter=spec', '--test-reporter-destination=stdout', '--import=file:///C:/b/tools/fileTemp.mjs', 'test/a.test.mjs'])
  assert.deepEqual(options.imports, ['file:///C:/b/tools/fileTemp.mjs'])
  assert.deepEqual(options.files, ['test/a.test.mjs'])
  assert.deepEqual(execArgvOf(options.imports), { execArgv: ['--import', 'file:///C:/b/tools/fileTemp.mjs'] })
  assert.deepEqual(execArgvOf([]), {}, 'none: run() as before')
})

// The real runs: three test files in a folder of their own; one leaves a folder, one leaves one through a process it starts, one
// cleans up.
const sink = () => {
  const seen = { text: '' }
  return { seen, stream: { write: (chunk) => { seen.text += String(chunk) } } }
}
// The real spawn with runTests' own env, without this run's NODE_TEST_CONTEXT (a nested node --test that has it reports to us).
const realStart = () => (program, args, options) => spawn(program, args, { ...options, env: { ...options.env, NODE_TEST_CONTEXT: undefined } })
const FIXTURE = {
  'leaks.test.mjs': "import { test } from 'node:test'\nimport { mkdtempSync } from 'node:fs'\nimport { tmpdir } from 'node:os'\nimport { join } from 'node:path'\ntest('leaves a folder', () => { mkdtempSync(join(tmpdir(), 'left-')) })\n",
  'child.test.mjs': "import { test } from 'node:test'\nimport { execFileSync } from 'node:child_process'\ntest('a process it starts leaves a folder', () => { execFileSync(process.execPath, ['-e', \"require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'child-'))\"]) })\n",
  'clean.test.mjs': "import { test } from 'node:test'\nimport { mkdtempSync, rmSync } from 'node:fs'\nimport { tmpdir } from 'node:os'\nimport { join } from 'node:path'\ntest('cleans up', () => { rmSync(mkdtempSync(join(tmpdir(), 'gone-')), { recursive: true }) })\n",
}
const fixture = async (t) => {
  const folder = await tempDir(t, 'f149-run-')
  const temp = join(folder, 'temp')
  mkdirSync(temp)
  for (const [name, body] of Object.entries(FIXTURE)) writeFileSync(join(folder, name), body)
  return { folder, temp, files: Object.keys(FIXTURE) }
}
const roots = (temp) => readdirSync(temp).filter((name) => name.startsWith('files-'))
const LINE = 'temp left by test files: 2 entries in 2 files: child.test.mjs 1, leaks.test.mjs 1'

for (const ordered of [false, true]) {
  test(`F149, a real run${ordered ? ' through the ordered runner' : ''}: the line names each file that left something, with what a process it started left, and the root goes`, { timeout: 120_000 }, async t => {
    const { folder, temp, files } = await fixture(t)
    const { seen, stream } = sink()
    const code = await runTests({ files, cores: 2, start: realStart(), setPriority: () => {}, out: stream, err: stream, cwd: folder, temp, ordered, env: { ...process.env, KEEP_TEST_TEMP: undefined } })
    assert.equal(code, 0, seen.text)
    assert.ok(seen.text.includes(`${LINE}\n`), seen.text)
    assert.deepEqual(roots(temp), [], 'the run\'s root is gone')
    assert.deepEqual(readdirSync(temp).filter((name) => /^(left|child|gone)-/.test(name)), [], 'nothing landed in the run\'s own temp')
  })
}

test('F149: with KEEP_TEST_TEMP=1 the root stays and the run says where; the longest path it made is short', { timeout: 120_000 }, async t => {
  const { folder, temp, files } = await fixture(t)
  const { seen, stream } = sink()
  const code = await runTests({ files, cores: 2, start: realStart(), setPriority: () => {}, out: stream, err: stream, cwd: folder, temp, env: { ...process.env, KEEP_TEST_TEMP: '1' } })
  assert.equal(code, 0, seen.text)
  const [root] = roots(temp)
  assert.ok(root, seen.text)
  assert.ok(seen.text.includes(`temp of the test files kept (KEEP_TEST_TEMP=1): ${join(temp, root)}\n`), seen.text)
  const leftIn = (file) => readdirSync(join(temp, root, folderNameOf(file)))
  assert.equal(leftIn('leaks.test.mjs').length, 1)
  assert.equal(leftIn('child.test.mjs').length, 1)
  assert.deepEqual(leftIn('clean.test.mjs'), [])
  // The part a run adds to its temp: `files-XXXXXX/<12>-<6>/`, at most 32 characters.
  assert.ok(join(root, folderNameOf('child.test.mjs')).length <= 32)
})

test('F149: a root that cannot be removed is one line; the run\'s code stays the tests\'', { timeout: 120_000 }, async t => {
  const { folder, temp, files } = await fixture(t)
  const { seen, stream } = sink()
  const removeFiles = () => {
    throw Object.assign(new Error('busy'), { code: 'EBUSY' })
  }
  const code = await runTests({ files: ['clean.test.mjs'], cores: 2, start: realStart(), setPriority: () => {}, out: stream, err: stream, cwd: folder, temp, removeFiles, env: { ...process.env, KEEP_TEST_TEMP: undefined } })
  assert.equal(code, 0, seen.text)
  assert.match(seen.text, /note: the test files' temp could not be removed \(EBUSY\): .*files-/)
  assert.ok(seen.text.includes('temp left by test files: 0\n'))
})

test('F149: without the preload (a copy of the tool without it) the run is as before: no word, no root, no line', async t => {
  const { folder, temp } = await fixture(t)
  const calls = []
  const start = (program, args, options) => {
    calls.push({ args, options })
    const child = new EventEmitter()
    setImmediate(() => child.emit('exit', 0))
    return child
  }
  const { seen, stream } = sink()
  // As inside a run of tools/test.mjs: the outer run's root is in this process's env, and must not pass through.
  const outer = process.env[ROOT_ENV]
  process.env[ROOT_ENV] = join(folder, 'files-outer')
  t.after(() => {
    if (outer === undefined) delete process.env[ROOT_ENV]
    else process.env[ROOT_ENV] = outer
  })
  await runTests({ files: ['clean.test.mjs'], cores: 2, start, setPriority: () => {}, out: stream, err: stream, cwd: folder, temp, fileTemp: join(folder, 'no-such.mjs') })
  assert.equal(calls[0].args.some((arg) => arg.startsWith('--import')), false)
  assert.equal(calls[0].options.env[ROOT_ENV], undefined, 'the outer run\'s root does not pass through')
  assert.deepEqual(roots(temp), [])
  assert.equal(seen.text.includes('temp left by test files'), false)
})

test('F149: a run whose start is a stand-in gets the word and its root, writes no line (no file took a folder) and takes the root away', async t => {
  const { folder, temp } = await fixture(t)
  const calls = []
  const start = (program, args, options) => {
    calls.push({ args, options })
    const child = new EventEmitter()
    setImmediate(() => child.emit('exit', 0))
    return child
  }
  const { seen, stream } = sink()
  await runTests({ files: ['clean.test.mjs'], cores: 2, start, setPriority: () => {}, out: stream, err: stream, cwd: folder, temp })
  const word = calls[0].args.at(-2)
  assert.match(word, /^--import=file:.*\/tools\/fileTemp\.mjs$/, 'right before the files')
  assert.match(calls[0].options.env[ROOT_ENV], /files-/)
  assert.equal(seen.text.includes('temp left by test files'), false)
  assert.deepEqual(roots(temp), [])
})

// Review 1 and 3: a killed run left its whole root (a leaked Edge's profile with it); the next run's start sweeps those of runs that are over.
const oldRoot = (temp, name, { pid = null, ageMs = 2 * OLD_ROOT_MS } = {}) => {
  const path = join(temp, name)
  mkdirSync(join(path, 'kinds-1a2b3c', 'left-x'), { recursive: true })
  if (pid !== null) writeFileSync(join(path, 'run.json'), JSON.stringify({ pid, at: 'then' }))
  const then = new Date(Date.now() - ageMs)
  utimesSync(path, then, then)
  return path
}

test('F149, review 1: a run\'s start sweeps the roots of runs that are over: old, and their process gone or not named', async t => {
  const temp = await tempDir(t, 'f149-sweep-')
  const dead = oldRoot(temp, 'files-dEAd01', { pid: 2_000_000_001 })
  const unnamed = oldRoot(temp, 'files-noNam1', { ageMs: 3 * OLD_ROOT_MS })
  const young = oldRoot(temp, 'files-yOung1', { pid: 2_000_000_001, ageMs: 60_000 })
  const live = oldRoot(temp, 'files-aLive1', { pid: process.pid })
  const other = oldRoot(temp, 'files-abc', { pid: 2_000_000_001 })
  const notOurs = oldRoot(temp, 'kinds-aBcDeF')
  const alive = (pid) => pid === process.pid
  assert.deepEqual(sweepOldRoots(temp, { alive }), { removed: 2, held: [] })
  assert.deepEqual([dead, unnamed, young, live, other, notOurs].map((path) => existsSync(path)), [false, false, true, true, true, true])
  assert.deepEqual(sweepOldRoots(join(temp, 'not-there')), { removed: 0, held: [] }, 'no temp folder: nothing')
})

test('F149 round 2: the sweep\'s own liveness probe keeps a live run\'s root, and a KEEP_TEST_TEMP=1 root stays for good', async t => {
  const temp = await tempDir(t, 'f149-probe-')
  const live = oldRoot(temp, 'files-aLive2', { pid: process.pid })
  const dead = oldRoot(temp, 'files-dEAd02', { pid: 2_000_000_001 })
  const kept = oldRoot(temp, 'files-kEPt02', { pid: 2_000_000_001 })
  writeFileSync(join(kept, 'run.json'), JSON.stringify({ pid: 2_000_000_001, at: 'then', kept: true }))
  utimesSync(kept, new Date(Date.now() - 2 * OLD_ROOT_MS), new Date(Date.now() - 2 * OLD_ROOT_MS))
  assert.deepEqual(sweepOldRoots(temp), { removed: 1, held: [] }, 'no alive given: the real probe')
  assert.deepEqual([live, dead, kept].map((path) => existsSync(path)), [true, false, true])
  assert.deepEqual(finishedRoots(temp, { own: live }), [], 'own, live and kept: none is over')
})

test('F149, review 1: a root a process still holds stays, named once, for the next run', async t => {
  const temp = await tempDir(t, 'f149-held-')
  const held = oldRoot(temp, 'files-hELd01', { pid: 2_000_000_001 })
  const remove = () => {
    throw Object.assign(new Error('busy'), { code: 'EBUSY' })
  }
  assert.deepEqual(sweepOldRoots(temp, { remove, alive: () => false }), { removed: 0, held: [held] })
  assert.equal(sweptWords(0), '')
  assert.equal(sweptWords(2), '; old run roots swept: 2')
})

test('F149, review 1, a real run: its start sweeps a killed run\'s root, its line says so, and its own root names its process', { timeout: 120_000 }, async t => {
  const { folder, temp, files } = await fixture(t)
  const killed = oldRoot(temp, 'files-kILLd1', { pid: 2_000_000_001 })
  const { seen, stream } = sink()
  let own = null
  const start = (program, args, options) => {
    own = options.env[ROOT_ENV]
    return realStart()(program, args, options)
  }
  const code = await runTests({ files, cores: 2, start, setPriority: () => {}, out: stream, err: stream, cwd: folder, temp, env: { ...process.env, KEEP_TEST_TEMP: '1' } })
  assert.equal(code, 0, seen.text)
  assert.equal(existsSync(killed), false)
  assert.ok(seen.text.includes(`${LINE}; old run roots swept: 1\n`), seen.text)
  assert.deepEqual((({ pid, kept }) => ({ pid, kept }))(JSON.parse(readFileSync(join(own, 'run.json'), 'utf8'))), { pid: process.pid, kept: true }, 'KEEP_TEST_TEMP=1 marks it kept')
})

test('F149: a plain node --test of the same files (no tools/test.mjs) is as before: the folders land in its TMP', { timeout: 120_000 }, async t => {
  const { folder, temp } = await fixture(t)
  const { NODE_TEST_CONTEXT: _context, [ROOT_ENV]: _root, ...env } = process.env
  const run = spawnSync(process.execPath, ['--test', 'leaks.test.mjs'], { cwd: folder, env: { ...env, TMP: temp, TEMP: temp }, encoding: 'utf8', windowsHide: true })
  assert.equal(run.status, 0, run.stdout + run.stderr)
  assert.equal(readdirSync(temp).filter((name) => name.startsWith('left-')).length, 1)
  assert.equal(existsSync(join(temp, 'files-')), false)
})

test('F149b: which roots are over: this run\'s own never; a run.json missing, held or half written only past any run\'s hold', async t => {
  const temp = await tempDir(t, 'f149b-over-')
  const dead = { pid: 2_000_000_001 }
  const own = oldRoot(temp, 'files-oWnDd1', { pid: dead.pid })
  const other = oldRoot(temp, 'files-dEAd03', { pid: dead.pid })
  const within = { pid: dead.pid, ageMs: HOLD_MAX_MS - 60_000 }
  const past = { pid: dead.pid, ageMs: HOLD_MAX_MS + 60_000 }
  const locked = oldRoot(temp, 'files-lOckd1', within)
  const lockedOld = oldRoot(temp, 'files-lOckd2', past)
  const half = oldRoot(temp, 'files-hALf02', within)
  const halfOld = oldRoot(temp, 'files-hALf03', past)
  for (const path of [half, halfOld]) writeFileSync(join(path, 'run.json'), '{"pid": 20')
  for (const [path, age] of [[half, within.ageMs], [halfOld, past.ageMs]]) utimesSync(path, new Date(Date.now() - age), new Date(Date.now() - age))
  const young = oldRoot(temp, 'files-yOung2', { ageMs: 60_000 })
  const held = oldRoot(temp, 'files-hELd02', { ageMs: HOLD_MAX_MS - 60_000 })
  const old = oldRoot(temp, 'files-oLd002', { ageMs: HOLD_MAX_MS + 60_000 })
  const read = (path, encoding) => {
    if (path.startsWith(locked) || path.startsWith(lockedOld)) throw Object.assign(new Error('locked'), { code: 'EACCES' })
    return readFileSync(path, encoding)
  }
  const over = finishedRoots(temp, { read, alive: () => false, own })
  assert.deepEqual(over.sort(), [other, lockedOld, halfOld, old].sort(), 'not own (its pid dead too); held, half written or none: only past a hold')
  for (const path of [own, locked, half, young, held]) assert.equal(over.includes(path), false, path)
  const stat = () => {
    throw Object.assign(new Error('gone'), { code: 'ENOENT' })
  }
  assert.deepEqual(finishedRoots(temp, { read, stat, alive: () => false, own }), [other], 'no run.json to go by and no age: not over')
  // The real probe (one-at-a-time.mjs pidRuns): this process counts as alive.
  const live = oldRoot(temp, 'files-aLive3', { pid: process.pid })
  assert.equal(finishedRoots(temp, { own }).includes(live), false)
})
