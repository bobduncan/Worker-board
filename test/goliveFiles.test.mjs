// One check of all tests for every go-live (2026-11-30, the person's yes): tools/test.mjs --gate runs every test file. Only
// landScriptFull.test.mjs, which tests the go-live code, is left out when that code did not change, but for its daily run
// (src/goliveFiles.mjs).
import '../src/gitEnv.mjs' // first (F125)
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { checkOf } from '../src/landing.mjs'
import { LAND_GLOBS, LAND_TEST, changedFiles, globToRegExp, goliveFiles, landTestWhy, pathsOf, testFiles } from '../src/goliveFiles.mjs'
import { removeDir } from './tempDir.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

test('a glob matches by folders: ** any folders (also none), * within one folder, ? one character; the case does not count', () => {
  const cases = [
    ['fixtures/land/**', 'fixtures/land/gate.mjs', true], ['fixtures/land/**', 'fixtures/land/a/b.mjs', true], ['fixtures/land/**', 'fixtures/landing.mjs', false],
    ['src/work/holder*.mjs', 'src/work/holderTimers.mjs', true], ['src/work/holder*.mjs', 'src/work/x/holder.mjs', false],
    ['test/**/x.mjs', 'test/x.mjs', true], ['test/**/x.mjs', 'test/a/b/x.mjs', true], ['src/plan?.mjs', 'src/plan1.mjs', true],
    ['tools/land.ps1', 'Tools/Land.ps1', true], ['tools/land.ps1', 'tools/landXps1', false], ['server.mjs', 'src/server.mjs', false],
  ]
  for (const [glob, file, want] of cases) assert.equal(globToRegExp(glob).test(file), want, `${glob} on ${file}`)
})

// Mutants: a file left out, landScriptFull always in, never in, its own path or a glob not looked at, a change nobody could read left
// out.
test('a go-live runs every test file; landScriptFull only when its own file or a glob changed, or when nobody can tell what changed', () => {
  const all = testFiles(ROOT)
  assert.ok(all.length > 600 && all.includes(LAND_TEST))
  const rest = all.filter(file => file !== LAND_TEST)
  const without = goliveFiles({ all, changed: ['src/wake.mjs', 'DESIGN.md'] })
  assert.deepEqual([...without.files].sort(), rest, 'every other file')
  assert.equal(without.why, null)
  assert.deepEqual(without.lines, [`go-live check: ${rest.length} of ${all.length} test files`, `go-live check: leaves out ${LAND_TEST} (it only tests the go-live code, which did not change)`])
  const runs = (changed) => {
    const picked = goliveFiles({ all, changed })
    assert.deepEqual([...picked.files].sort(), all)
    assert.equal(picked.lines[1], `go-live check: runs ${LAND_TEST} (${picked.why})`)
    return picked.why
  }
  assert.equal(landTestWhy({ changed: [] }), null)
  assert.equal(runs(null), 'the change could not be read')
  assert.equal(runs(['DESIGN.md', LAND_TEST]), `${LAND_TEST} changed`)
  for (const glob of LAND_GLOBS) {
    const one = glob.replace('**', 'deep/er.mjs')
    assert.equal(runs([one.replace(/\//g, '\\')]), `${one} changed`, glob)
  }
  // A repository without it (a copy a test made) says nothing about it.
  assert.deepEqual(goliveFiles({ all: ['test/a.test.mjs'], changed: null }).lines, ['go-live check: 1 of 1 test files'])
})

test('the list holds: each glob matches a file; every repository file landScriptFull imports is in its globs', () => {
  const tracked = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8', windowsHide: true }).stdout.split('\n').filter(Boolean)
  assert.deepEqual(LAND_GLOBS.filter(glob => !tracked.some(file => globToRegExp(glob).test(file))), [], 'a glob that matches nothing guards nothing')
  const guards = LAND_GLOBS.map(globToRegExp)
  const imported = [...readFileSync(join(ROOT, LAND_TEST), 'utf8').matchAll(/(?:from|import)\s*\(?\s*'(\.\.?\/[^']+)'/g)].map(match => join(dirname(LAND_TEST), match[1]).replace(/\\/g, '/'))
  assert.ok(imported.length > 0)
  assert.deepEqual(imported.filter(file => !guards.some(re => re.test(file))), [])
  // Every module the go-live's test runner loads at its start is in them too.
  const loaded = [...readFileSync(join(ROOT, 'tools', 'test.mjs'), 'utf8').matchAll(/^import .* from '(\.\.?\/[^']+)'$/gm)].map(match => join('tools', match[1]).replace(/\\/g, '/'))
  assert.ok(loaded.length > 0)
  assert.deepEqual(loaded.filter(file => !guards.some(re => re.test(file))), [])
})

test('the change is read against refs/heads/main with --no-renames (a renamed file names its old path too), else origin/main; null when git cannot tell', () => {
  const asked = []
  const git = args => { asked.push(args.join(' ')); return asked.length === 1 ? null : 'src/old.mjs\nsrc/new.mjs\n' }
  assert.deepEqual(changedFiles(git), ['src/old.mjs', 'src/new.mjs'])
  assert.deepEqual(asked, ['refs/heads/main', 'origin/main'].map(base => `-c core.quotepath=off diff --name-only --no-renames ${base}...HEAD`))
  assert.equal(changedFiles(() => null), null)
})

// The core review. Mutants: git's quotes left on, a path it still quotes taken as it is, or passed over.
test('real git: a name with another letter comes as it is, and a name git still quotes means that nobody can tell', async () => {
  const dir = mkdtempSync(join(os.tmpdir(), 'golive-quoted-'))
  try {
    const git = args => {
      const ran = spawnSync('git', ['-C', dir, '-c', 'user.name=T', '-c', 'user.email=t@t.invalid', ...args], { encoding: 'utf8', windowsHide: true })
      return ran.status === 0 ? ran.stdout : null
    }
    git(['init', '-q', '-b', 'main'])
    git(['commit', '-q', '--allow-empty', '-m', 'main'])
    git(['switch', '-q', '-c', 'feat'])
    mkdirSync(join(dir, 'fixtures'))
    writeFileSync(join(dir, 'fixtures', 'café.json'), '{}')
    git(['add', '-A'])
    assert.notEqual(git(['commit', '-q', '-m', 'feat']), null)
    assert.deepEqual(changedFiles(git), ['fixtures/café.json'])
    assert.match(git(['diff', '--name-only', 'main...HEAD']), /^"fixtures/, 'as git says it by itself')
  } finally {
    await removeDir(dir)
  }
  assert.deepEqual(pathsOf('a.mjs\r\n\n fixtures/é.json \n'), ['a.mjs', 'fixtures/é.json'])
  assert.equal(pathsOf('a.mjs\n"fixtures/a\\tb.json"\n'), null)
  assert.equal(changedFiles(() => 'a.mjs\n"fixtures/a\\tb.json"\n'), null)
})

// The old land.ps1 runs the very same call (`npm test -- --gate`) for this branch's own go-live.
test('the real case: node tools/test.mjs --gate in a branch runs every file but landScriptFull, and that one too for a change of the go-live code; an old probation file changes nothing', { timeout: 180_000 }, () => {
  const root = mkdtempSync(join(os.tmpdir(), 'golive-real-'))
  try {
    for (const file of ['tools/test.mjs', 'tools/one-at-a-time.mjs', 'tools/openFilesReporter.mjs', 'src/landing.mjs', 'src/goliveFiles.mjs', 'src/awakeClock.mjs', 'src/runStop.mjs', 'src/testEvents.mjs', 'src/failureMark.mjs', 'src/pcSpeed.mjs', 'src/gitEnv.mjs', 'src/testOrder.mjs', 'tools/orderedRun.mjs', 'src/heavyRoot.mjs', 'src/fencePriority.mjs', 'src/sleepPool.mjs', 'src/startedDirectly.mjs']) {
      mkdirSync(join(root, dirname(file)), { recursive: true })
      copyFileSync(join(ROOT, file), join(root, file))
    }
    mkdirSync(join(root, 'test'))
    writeFileSync(join(root, 'package.json'), '{ "type": "module" }\n')
    writeFileSync(join(root, 'tools', 'land.ps1'), '# the go-live script\n')
    const one = (name, more = '') => writeFileSync(join(root, 'test', `${name}.test.mjs`), `import { appendFileSync } from 'node:fs'\nimport test from 'node:test'\ntest('${name}', () => { appendFileSync('seen.txt', '${name}\\n')${more} })\n`)
    for (const name of ['first', 'startBoard', 'landScriptFull']) one(name)
    mkdirSync(join(root, '.no-hooks'))
    const git = (...args) => {
      const run = spawnSync('git', ['-c', 'commit.gpgsign=false', '-c', 'user.email=t@t', '-c', 'user.name=t', '-c', `core.hooksPath=${join(root, '.no-hooks')}`, ...args], { cwd: root, encoding: 'utf8', windowsHide: true })
      assert.equal(run.status, 0, `git ${args.join(' ')}: ${run.stderr}`)
    }
    writeFileSync(join(root, '.gitignore'), 'seen.txt\nheavy.lock*\nconfig.json\ndata/\n')
    git('init', '-q', '-b', 'main')
    git('add', '-A')
    git('commit', '-q', '-m', 'main')
    git('checkout', '-q', '-b', 'feature')
    const lock = join(root, 'heavy.lock')
    // The old light check's state: nothing reads it any more.
    writeFileSync(`${lock}.board-big-suite.json`, JSON.stringify({ last: { outcome: 'failed', commit: 'abcdef0', failed: ['test/landScriptFull.test.mjs'] }, probation: { 'test/landScriptFull.test.mjs': { greens: 0 } } }))
    const { NODE_TEST_CONTEXT: _context, HEAVY_RUN_HELD: _held, HEAVY_RUN_PID: _pid, HEAVY_RUN_PRIORITY: _priority, HEAVY_RUN_MASK: _mask, HEAVY_RUN_CORES: _cores, ...plain } = process.env
    const gate = (over = {}) => {
      rmSync(join(root, 'seen.txt'), { force: true })
      const ran = spawnSync(process.execPath, ['tools/test.mjs', '--gate'], { cwd: root, encoding: 'utf8', windowsHide: true, env: { ...plain, HEAVY_RUN_LOCK: lock, ...over } })
      assert.equal(ran.status, 0, ran.stdout + ran.stderr)
      assert.equal(existsSync(join(root, 'seen.txt')), true, ran.stdout)
      const order = readFileSync(join(root, 'seen.txt'), 'utf8').trim().split('\n')
      return { text: ran.stdout.replace(/\r\n/g, '\n'), seen: [...order].sort(), order }
    }
    const commit = (file, text, message) => {
      writeFileSync(join(root, file), text)
      git('add', '-A')
      git('commit', '-q', '-m', message)
    }
    commit('notes.md', 'a change elsewhere\n', 'elsewhere')
    const elsewhere = gate()
    assert.match(elsewhere.text, /^go-live check: 2 of 3 test files\ngo-live check: leaves out test\/landScriptFull\.test\.mjs \(it only tests the go-live code, which did not change\)\n/)
    assert.deepEqual(elsewhere.seen, ['first', 'startBoard'])
    // What land.ps1, the old one too, reads of it: the priority line, the summary, the files by time (P4), and the slow new files' line.
    assert.match(elsewhere.text, /^test run: priority [a-z ]+$/m)
    assert.match(elsewhere.text, /^ℹ fail 0$/m)
    // The PC's speed right before the tests, and the main run's time as the very last line (src/pcSpeed.mjs), as land.ps1 reads them.
    assert.ok(elsewhere.text.indexOf('\npc speed: 12 program starts, ') < elsewhere.text.indexOf('\ntest run: priority '), elsewhere.text)
    assert.match(elsewhere.text, /\nmain run: 0\.\d min awake\n$/)
    const { starts, ...rest } = checkOf(elsewhere.text)
    // Its form only: on a busy PC a start may fail or take too long, and this measure never refuses (test/pcSpeed.test.mjs has the rule).
    assert.ok(starts.of === 12 && starts.failed >= 0 && starts.failed <= 12 && (starts.failed === 12 ? starts.medianMs === null : starts.highestMs >= starts.medianMs), JSON.stringify(starts))
    assert.deepEqual([rest.level, rest.slow, rest.mainMin < 2], [null, false, true], 'no fence here')
    assert.equal(checkOf(gate({ HEAVY_RUN_PRIORITY: 'Idle' }).text).level, 'low')
    assert.match(elsewhere.text, /^test files by time \(seconds\), 2 files:\n(?: +\d+\.\d {2}test\/\w+\.test\.mjs\n){2}slow new or changed test files \(over 5 s\): none$/m)
    // F129: without the main checkout's config.json, today's order, and the line says why. With it (no key: on) and a landed go-live's log, the
    // longest first, through tools/orderedRun.mjs: the same files, green, and the gone file named; switched off or with a broken value, today's order again. One file at a time (as many runs
    // at once as there are cores), so the order they ran in shows. Mutants: the order's line not written; the order's files or `ordered` not run.
    const oneByOne = { HEAVY_RUN_AT_ONCE: '1000' }
    assert.match(elsewhere.text, /^go-live check: today's order \(config\.json could not be read\)$/m)
    assert.deepEqual(gate(oneByOne).order, ['first', 'startBoard'])
    mkdirSync(join(root, 'data', 'landings'), { recursive: true })
    const log = join(root, 'data', 'landings', 'one.log')
    // landScriptFull ran in that go-live; this one leaves it out, so it is not gone.
    writeFileSync(log, 'test files by time (seconds), 4 files:\n    0.1  test/first.test.mjs\n    9.0  test/startBoard.test.mjs\n    3.0  test/gone.test.mjs\n    7.0  test/landScriptFull.test.mjs\n')
    writeFileSync(join(root, 'data', 'landings.jsonl'), `${JSON.stringify({ result: 'landed', gateLog: log })}\n`)
    // Without the key: on (chat 1's second answer).
    writeFileSync(join(root, 'config.json'), '{}\n')
    const ordered = gate(oneByOne)
    assert.ok(ordered.text.split('\n').includes(`go-live check: the longest files first, by the times of ${log}`), ordered.text)
    assert.match(ordered.text, /^go-live check: 1 file of those times is gone, skipped: test\/gone\.test\.mjs$/m)
    assert.deepEqual(ordered.order, ['startBoard', 'first'])
    assert.match(ordered.text, /^ℹ fail 0$/m)
    assert.match(ordered.text, /\nmain run: \d+\.\d min awake\n$/)
    // The sleep pool's real case (chat 1's review of 2026-12-07, item 3). Outside the queue's fence none, and every ordered main run says the
    // CPU files' slowdown (startBoard's median of the landed log is 9 s; no flag without a pool). Inside a fence of 4 cores, alone (4 slots,
    // so K = 1), a one-entry list with the file's right hash and a band puts that file in the sleep pool: its time from the landed log (0.1 s)
    // fits before the CPU pool's end (9 s), and the merged run says when each pool ended. Mutant: the plan given no times (`times: null`):
    // the file's measured 20 s finds no room.
    const slowdown = /^sleep pool: CPU files at \d+\.\d\dx their median$/m
    assert.match(ordered.text, /^sleep pool: none \(the run is unfenced\)$/m)
    assert.match(ordered.text, slowdown)
    const list = join(root, 'test', 'sleep-bound.json')
    const hash = createHash('sha256').update(readFileSync(join(root, 'test', 'first.test.mjs'))).digest('hex')
    writeFileSync(list, `${JSON.stringify({ entries: [{ file: 'test/first.test.mjs', hash, wallS: 20, cpuS: 1, threads: 0.05, measured: '2026-12-07', measuredAt: '2026-12-07T08:00:00.000Z', band: [0.05, 0.5] }] })}\n`)
    const pooled = gate({ HEAVY_RUN_CORES: '4', HEAVY_RUN_AT_ONCE: '1' })
    assert.match(pooled.text, /^sleep pool: 1 at once, 1 file \(list of 2026-12-07\)$/m)
    assert.match(pooled.text, /^ℹ sleep pool ended at \d+ s, CPU pool at \d+ s$/m)
    assert.deepEqual(pooled.seen, ['first', 'startBoard'])
    assert.match(pooled.text, /^ℹ tests 2$/m)
    assert.match(pooled.text, /^ℹ fail 0$/m)
    assert.match(pooled.text, slowdown)
    // F169 (c): the main checkout's data list wins over the repo's (one release), and the line says so. Mutant: the plan reading the repo's
    // list first.
    const dataList = join(root, 'data', 'sleep-bound.json')
    writeFileSync(dataList, readFileSync(list, 'utf8').replace(/2026-12-07/g, '2026-12-08'))
    assert.match(gate({ HEAVY_RUN_CORES: '4', HEAVY_RUN_AT_ONCE: '1' }).text, /^sleep pool: 1 at once, 1 file \(list of 2026-12-08 in data\)$/m)
    rmSync(dataList)
    rmSync(list)
    writeFileSync(join(root, 'config.json'), '{ "longestFirst": false }\n')
    const off = gate(oneByOne)
    assert.match(off.text, /^go-live check: today's order \(switched off in config\.json \("longestFirst": false\)\)$/m)
    assert.deepEqual(off.order, ['first', 'startBoard'])
    writeFileSync(join(root, 'config.json'), '{ "longestFirst": "yes" }\n')
    assert.match(gate().text, /^go-live check: today's order \("longestFirst" in config\.json is neither true nor false\)$/m)
    // From a worktree, as a go-live's gate runs: the switch and the times are the main checkout's, never the worktree's own (it has none).
    // Mutants: the switch, or the landings, read in the folder the gate runs in (the mutants found the switch's untested here).
    const tree = join(mkdtempSync(join(os.tmpdir(), 'golive-tree-')), 'gate')
    git('worktree', 'add', '-q', '--detach', tree)
    try {
      const fromTree = () => {
        const ran = spawnSync(process.execPath, ['tools/test.mjs', '--gate'], { cwd: tree, encoding: 'utf8', windowsHide: true, env: { ...plain, HEAVY_RUN_LOCK: lock } })
        assert.equal(ran.status, 0, ran.stdout + ran.stderr)
        return ran.stdout.replace(/\r\n/g, '\n')
      }
      writeFileSync(join(root, 'config.json'), '{ "longestFirst": false }\n')
      assert.match(fromTree(), /^go-live check: today's order \(switched off in config\.json \("longestFirst": false\)\)$/m)
      writeFileSync(join(root, 'config.json'), '{}\n')
      const there = fromTree()
      assert.ok(there.split('\n').includes(`go-live check: the longest files first, by the times of ${log}`), there)
    } finally {
      rmSync(dirname(tree), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
      git('worktree', 'prune')
    }
    writeFileSync(join(root, 'config.json'), '{}\n')
    // P4: a new test file over the threshold (set low here: no five-second file in every go-live) is named; the run still passes.
    one('slowNew', '; return new Promise(done => setTimeout(done, 600))')
    git('add', '-A')
    git('commit', '-q', '-m', 'a slow new test')
    assert.match(gate({ TEST_SLOW_NEW_S: '0.3' }).text, /^slow new or changed test files \(over 0\.3 s\): test\/slowNew\.test\.mjs \(\d+\.\d s\)$/m)
    commit('tools/land.ps1', '# the go-live script, changed\n', 'the go-live code')
    const code = gate()
    assert.match(code.text, /^go-live check: runs test\/landScriptFull\.test\.mjs \(tools\/land\.ps1 changed\)$/m)
    assert.equal(code.seen.includes('landScriptFull'), true)
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
})

// Chat 1, 2026-11-30: no copy with one check in it may start the full run again or write its state files. This test covers the code of
// its own copy; copies of before are named in DESIGN.md ("Old copies and old files"), as no test here can change them.
// Mutants: a start put back in server.mjs, a state file written in src/ or tools/, a module of it put back, comments read too.
test('no code of this copy starts the old full run or names its state files, and its modules are gone', () => {
  const old = /big-?suite/i
  const codeOf = text => text.split('\n').filter(line => !/^\s*(?:\/\/|\/?\*)/.test(line)).join('\n')
  assert.match(codeOf("const run = 'tools/big-suite.mjs'"), old)
  assert.match(codeOf('const file = `${lock}.board-big-suite.json`'), old)
  assert.doesNotMatch(codeOf('// tools/big-suite.mjs\n/** bigSuite */\n * big-suite'), old)
  const below = dir => readdirSync(join(ROOT, dir), { recursive: true }).map(name => `${dir}/${String(name).replace(/\\/g, '/')}`)
  const code = [...['src', 'tools', 'public', 'mods'].flatMap(below), 'server.mjs', 'start-board.mjs', 'package.json']
    .filter(name => !name.includes('/node_modules/') && /\.(?:[cm]?js|tsx?|ps1|json)$/.test(name))
  for (const name of ['server.mjs', 'src/redStep.mjs', 'src/work/goliveLine.mjs', 'tools/land.ps1', 'tools/one-at-a-time.mjs']) assert.ok(code.includes(name), name)
  assert.deepEqual(code.filter(name => old.test(name)), [], 'its modules are gone')
  // Labels of other runs in tests and comments are no start; what is left is code.
  const named = code.filter(name => old.test(codeOf(readFileSync(join(ROOT, name), 'utf8').replace(/\r\n/g, '\n').replace(/^\s*#.*$/gm, ''))))
  assert.deepEqual(named, [])
})
