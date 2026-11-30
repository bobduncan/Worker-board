// One check of all tests for every go-live (2026-11-30, the person's yes): tools/test.mjs --gate runs every test file. Only
// landScriptFull.test.mjs, which tests the go-live code, is left out when that code did not change, but for its daily run
// (src/goliveFiles.mjs).
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { checkOf } from '../src/landing.mjs'
import { LAND_GLOBS, LAND_TEST, LONG_FIRST, changedFiles, globToRegExp, goliveFiles, landTestWhy, testFiles } from '../src/goliveFiles.mjs'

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

// Mutants: a file left out, landScriptFull always in, never in, its own path or a glob not looked at, the daily run not asked, a change
// nobody could read left out, a glob before the daily run in the line, the long files not first.
test('a go-live runs every test file; landScriptFull only when its own file or a glob changed, when nobody can tell what changed, or as the daily run; the long files first', () => {
  const all = testFiles(ROOT)
  assert.ok(all.length > 600 && all.includes(LAND_TEST))
  const rest = all.filter(file => file !== LAND_TEST)
  const without = goliveFiles({ all, changed: ['src/wake.mjs', 'DESIGN.md'] })
  assert.deepEqual([...without.files].sort(), rest, 'every other file')
  assert.equal(without.why, null)
  assert.deepEqual(without.lines, [`go-live check: ${rest.length} of ${all.length} test files`, `go-live check: leaves out ${LAND_TEST} (it only tests the go-live code, which did not change)`])
  const runs = (changed, daily) => {
    const picked = goliveFiles({ all, changed, daily })
    assert.deepEqual([...picked.files].sort(), all)
    assert.equal(picked.lines[1], `go-live check: runs ${LAND_TEST} (${picked.why})`)
    return picked.why
  }
  assert.equal(runs([], true), 'the daily run')
  assert.equal(runs(null, false), 'the change could not be read')
  assert.equal(runs(['DESIGN.md', LAND_TEST], false), `${LAND_TEST} changed`)
  for (const glob of LAND_GLOBS) {
    const one = glob.replace('**', 'deep/er.mjs')
    assert.equal(runs([one.replace(/\//g, '\\')], false), `${one} changed`, glob)
  }
  // A change of the go-live code says so also on the day's first go-live: a red one then counts as any other file's.
  assert.equal(landTestWhy({ changed: ['tools/land.ps1'], daily: true }), 'tools/land.ps1 changed')
  // In order: the long files that run, longest first, then the others.
  const long = LONG_FIRST.filter(file => file !== LAND_TEST)
  assert.deepEqual(without.files.slice(0, long.length), long)
  assert.deepEqual(without.files.slice(long.length), rest.filter(file => !LONG_FIRST.includes(file)))
  assert.equal(goliveFiles({ all, changed: [], daily: true }).files[0], LAND_TEST)
  // A repository without it (a copy a test made) says nothing about it.
  assert.deepEqual(goliveFiles({ all: ['test/a.test.mjs'], changed: [], daily: true }).lines, ['go-live check: 1 of 1 test files'])
})

test('the lists hold: every long file is a test file, once, with landScriptFull first; each glob matches a file; every repository file landScriptFull imports is in its globs', () => {
  const tracked = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8', windowsHide: true }).stdout.split('\n').filter(Boolean)
  const all = testFiles(ROOT)
  assert.deepEqual(LONG_FIRST.filter(file => !all.includes(file)), [])
  assert.equal(new Set(LONG_FIRST).size, LONG_FIRST.length)
  assert.equal(LONG_FIRST[0], LAND_TEST)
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
  assert.deepEqual(asked, ['diff --name-only --no-renames refs/heads/main...HEAD', 'diff --name-only --no-renames origin/main...HEAD'])
  assert.equal(changedFiles(() => null), null)
})

// The old land.ps1 runs the very same call (`npm test -- --gate`) for this branch's own go-live, with no daily variable.
test('the real case: node tools/test.mjs --gate in a branch runs every file but landScriptFull, and that one too for a change of the go-live code or the daily run; an old probation file changes nothing, and no test sees the daily variable', { timeout: 120_000 }, () => {
  const root = mkdtempSync(join(os.tmpdir(), 'golive-real-'))
  try {
    for (const file of ['tools/test.mjs', 'tools/one-at-a-time.mjs', 'tools/openFilesReporter.mjs', 'src/goliveFiles.mjs', 'src/awakeClock.mjs', 'src/runStop.mjs', 'src/testEvents.mjs', 'src/pcSpeed.mjs']) {
      mkdirSync(join(root, dirname(file)), { recursive: true })
      copyFileSync(join(ROOT, file), join(root, file))
    }
    mkdirSync(join(root, 'test'))
    writeFileSync(join(root, 'package.json'), '{ "type": "module" }\n')
    writeFileSync(join(root, 'tools', 'land.ps1'), '# the go-live script\n')
    const one = (name, more = '') => writeFileSync(join(root, 'test', `${name}.test.mjs`), `import { appendFileSync } from 'node:fs'\nimport test from 'node:test'\ntest('${name}', () => { appendFileSync('seen.txt', \`${name} \${process.env.GOLIVE_DAILY ?? 'none'}\\n\`)${more} })\n`)
    for (const name of ['first', 'startBoard', 'landScriptFull']) one(name)
    mkdirSync(join(root, '.no-hooks'))
    const git = (...args) => {
      const run = spawnSync('git', ['-c', 'commit.gpgsign=false', '-c', 'user.email=t@t', '-c', 'user.name=t', '-c', `core.hooksPath=${join(root, '.no-hooks')}`, ...args], { cwd: root, encoding: 'utf8', windowsHide: true })
      assert.equal(run.status, 0, `git ${args.join(' ')}: ${run.stderr}`)
    }
    writeFileSync(join(root, '.gitignore'), 'seen.txt\nheavy.lock*\n')
    git('init', '-q', '-b', 'main')
    git('add', '-A')
    git('commit', '-q', '-m', 'main')
    git('checkout', '-q', '-b', 'feature')
    const lock = join(root, 'heavy.lock')
    // The old light check's state: nothing reads it any more.
    writeFileSync(`${lock}.board-big-suite.json`, JSON.stringify({ last: { outcome: 'failed', commit: 'abcdef0', failed: ['test/landScriptFull.test.mjs'] }, probation: { 'test/landScriptFull.test.mjs': { greens: 0 } } }))
    const { NODE_TEST_CONTEXT: _context, HEAVY_RUN_HELD: _held, HEAVY_RUN_PID: _pid, HEAVY_RUN_PRIORITY: _priority, HEAVY_RUN_MASK: _mask, HEAVY_RUN_CORES: _cores, GOLIVE_DAILY: _daily, ...plain } = process.env
    const gate = (over = {}) => {
      rmSync(join(root, 'seen.txt'), { force: true })
      const ran = spawnSync(process.execPath, ['tools/test.mjs', '--gate'], { cwd: root, encoding: 'utf8', windowsHide: true, env: { ...plain, HEAVY_RUN_LOCK: lock, ...over } })
      assert.equal(ran.status, 0, ran.stdout + ran.stderr)
      assert.equal(existsSync(join(root, 'seen.txt')), true, ran.stdout)
      return { text: ran.stdout.replace(/\r\n/g, '\n'), seen: readFileSync(join(root, 'seen.txt'), 'utf8').trim().split('\n').sort() }
    }
    const commit = (file, text, message) => {
      writeFileSync(join(root, file), text)
      git('add', '-A')
      git('commit', '-q', '-m', message)
    }
    commit('notes.md', 'a change elsewhere\n', 'elsewhere')
    const elsewhere = gate()
    assert.match(elsewhere.text, /^go-live check: 2 of 3 test files\ngo-live check: leaves out test\/landScriptFull\.test\.mjs \(it only tests the go-live code, which did not change\)\n/)
    assert.deepEqual(elsewhere.seen, ['first none', 'startBoard none'])
    // What land.ps1, the old one too, reads of it: the priority line, the summary, the files by time (P4), and the slow new files' line.
    assert.match(elsewhere.text, /^test run: priority [a-z ]+$/m)
    assert.match(elsewhere.text, /^ℹ fail 0$/m)
    // The PC's speed right before the tests, and the main run's time as the very last line (src/pcSpeed.mjs), as land.ps1 reads them.
    assert.ok(elsewhere.text.indexOf('\npc speed: 12 program starts, ') < elsewhere.text.indexOf('\ntest run: priority '), elsewhere.text)
    assert.match(elsewhere.text, /\nmain run: 0\.\d min awake\n$/)
    const { starts, ...rest } = checkOf(elsewhere.text)
    assert.deepEqual([starts.of, starts.failed, starts.medianMs >= 0, starts.highestMs >= starts.medianMs], [12, 0, true, true])
    assert.deepEqual([rest.level, rest.slow, rest.mainMin < 2], [null, false, true], 'no fence here')
    assert.equal(checkOf(gate({ HEAVY_RUN_PRIORITY: 'Idle' }).text).level, 'low')
    assert.match(elsewhere.text, /^test files by time \(seconds\), 2 files:\n(?: +\d+\.\d {2}test\/\w+\.test\.mjs\n){2}slow new or changed test files \(over 5 s\): none$/m)
    const daily = gate({ GOLIVE_DAILY: '1' })
    assert.match(daily.text, /^go-live check: 3 of 3 test files\ngo-live check: runs test\/landScriptFull\.test\.mjs \(the daily run\)\n/)
    assert.deepEqual(daily.seen, ['first none', 'landScriptFull none', 'startBoard none'])
    assert.match(gate({ GOLIVE_DAILY: '0' }).text, /^go-live check: 2 of 3 test files$/m)
    // P4: a new test file over the threshold (set low here: no five-second file in every go-live) is named; the run still passes.
    one('slowNew', '; return new Promise(done => setTimeout(done, 600))')
    git('add', '-A')
    git('commit', '-q', '-m', 'a slow new test')
    assert.match(gate({ TEST_SLOW_NEW_S: '0.3' }).text, /^slow new or changed test files \(over 0\.3 s\): test\/slowNew\.test\.mjs \(\d+\.\d s\)$/m)
    commit('tools/land.ps1', '# the go-live script, changed\n', 'the go-live code')
    const code = gate()
    assert.match(code.text, /^go-live check: runs test\/landScriptFull\.test\.mjs \(tools\/land\.ps1 changed\)$/m)
    assert.equal(code.seen.includes('landScriptFull none'), true)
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
