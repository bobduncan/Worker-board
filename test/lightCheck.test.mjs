// S9 (the PC plan, the person's choice of 2026-11-25 21:2x): the light check with every go-live (src/lightCheck.mjs, tools/test.mjs
// --gate) leaves the slowest test files out, except a slow file whose area the change touches or that a red big run put on probation.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { LIGHT_CHECK_FILES, changeBase, changedFiles, codeOf, globToRegExp, guardsOf, lightFiles, loadsAsModule, readSlowFiles, sameCodeFiles, slowFilesToRun, testFiles } from '../src/lightCheck.mjs'
import { gateFiles } from '../tools/test.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

test('S9: a glob matches by folders: ** any folders (also none), * within one folder, ? one character; the case does not count', () => {
  const cases = [
    ['src/carry/**', 'src/carry/git.mjs', true], ['src/carry/**', 'src/carry/a/b.mjs', true], ['src/carry/**', 'src/carryOn.mjs', false],
    ['src/work/holder*.mjs', 'src/work/holderTimers.mjs', true], ['src/work/holder*.mjs', 'src/work/x/holder.mjs', false],
    ['fixtures/demo*', 'fixtures/demo.mjs', true], ['test/**/x.mjs', 'test/x.mjs', true], ['test/**/x.mjs', 'test/a/b/x.mjs', true],
    ['server.mjs', 'server.mjs', true], ['server.mjs', 'src/server.mjs', false], ['src/plan?.mjs', 'src/plan1.mjs', true],
    ['tools/land.ps1', 'Tools/Land.ps1', true], ['src/a.b.mjs', 'src/aXb.mjs', false],
  ]
  for (const [glob, file, want] of cases) assert.equal(globToRegExp(glob).test(file), want, `${glob} on ${file}`)
})

const SPEC = {
  board: ['server.mjs', 'src/state.mjs'],
  files: {
    'test/slowBoard.test.mjs': ['@board', 'src/wake.mjs'],
    'test/slowTool.test.mjs': ['tools/land.ps1', 'src/carry/**'],
  },
}
const ALL = ['test/a.test.mjs', 'test/slowBoard.test.mjs', 'test/slowTool.test.mjs', 'test/z.test.mjs']

test('S9: a slow file runs when the change touches its area (its own file, its globs, the board\'s for @board) or it is on probation; else the big suite keeps it', () => {
  assert.deepEqual(guardsOf(SPEC, 'test/slowBoard.test.mjs'), ['test/slowBoard.test.mjs', 'server.mjs', 'src/state.mjs', 'src/wake.mjs'])
  const none = lightFiles({ all: ALL, spec: SPEC, changed: ['DESIGN.md', 'src/other.mjs'] })
  assert.deepEqual(none.files, ['test/a.test.mjs', 'test/z.test.mjs'])
  assert.deepEqual(none.left, ['test/slowBoard.test.mjs', 'test/slowTool.test.mjs'])
  assert.deepEqual(slowFilesToRun({ spec: SPEC, changed: ['src\\state.mjs'] }), [{ file: 'test/slowBoard.test.mjs', why: 'area: src/state.mjs' }])
  assert.deepEqual(slowFilesToRun({ spec: SPEC, changed: ['src/carry/save.mjs'] }), [{ file: 'test/slowTool.test.mjs', why: 'area: src/carry/save.mjs' }])
  assert.deepEqual(slowFilesToRun({ spec: SPEC, changed: ['test/slowTool.test.mjs'] }), [{ file: 'test/slowTool.test.mjs', why: 'area: test/slowTool.test.mjs' }])
  assert.deepEqual(slowFilesToRun({ spec: SPEC, changed: [], probation: { 'test/slowBoard.test.mjs': { greens: 1 } } }), [{ file: 'test/slowBoard.test.mjs', why: 'probation' }])
  // a change git could not read: every slow file runs, the slow ones first in the list's order (longest first, core review)
  assert.deepEqual(lightFiles({ all: ALL, spec: SPEC, changed: null }).files, ['test/slowBoard.test.mjs', 'test/slowTool.test.mjs', 'test/a.test.mjs', 'test/z.test.mjs'])
  assert.deepEqual(lightFiles({ all: ALL, spec: SPEC, changed: ['tools/land.ps1'] }).files, ['test/slowTool.test.mjs', 'test/a.test.mjs', 'test/z.test.mjs'])
})

test('S9: the board\'s own list: every slow file is a test file here, every glob matches a file of the repository, and no file is listed twice', () => {
  const spec = readSlowFiles(ROOT)
  assert.ok(spec !== null, 'test/slow-files.json reads')
  const tracked = spawnSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8', windowsHide: true }).stdout.split('\n').filter(Boolean)
  const tests = testFiles(ROOT)
  const unmatched = []
  for (const glob of spec.board) if (!tracked.some(file => globToRegExp(glob).test(file))) unmatched.push(`board: ${glob}`)
  for (const [file, globs] of Object.entries(spec.files)) {
    assert.ok(tests.includes(file), `${file} is a test file`)
    for (const glob of globs) if (glob !== '@board' && !tracked.some(one => globToRegExp(glob).test(one))) unmatched.push(`${file}: ${glob}`)
  }
  assert.deepEqual(unmatched, [], 'a glob that matches nothing guards nothing')
  // the files over 60 s on a quiet PC (the quiet gates of 11-25; core review: the loaded one made ten fast files look slow)
  // B1595: test/landScript.test.mjs left the list (its core runs in every go-live) and test/landScriptFull.test.mjs took its place.
  assert.equal(Object.keys(spec.files).length, 15)
  assert.equal(Object.keys(spec.files)[0], 'test/landScriptFull.test.mjs', 'longest first')
})

// B1595 (2026-11-28): the landing test in two tiers. Its core (test/landScript.test.mjs) is no slow file: every go-live runs it. Its
// other real runs (test/landScriptFull.test.mjs) are: a change to the script, its fixtures or the made-up world runs them; a change
// elsewhere leaves them to the big suite.
test('B1595: the landing core runs in every go-live; the full landing file runs when the change touches the script, its fixtures or the world', () => {
  const spec = readSlowFiles(ROOT)
  const all = testFiles(ROOT)
  assert.ok(all.includes('test/landScript.test.mjs') && all.includes('test/landScriptFull.test.mjs'))
  assert.equal(spec.files['test/landScript.test.mjs'], undefined, 'the core is no slow file')
  const full = 'test/landScriptFull.test.mjs'
  for (const changed of [['tools/land.ps1'], ['fixtures/land/server.mjs'], ['test/landWorld.mjs'], ['test/runTree.mjs'], ['src/landing.mjs']]) {
    const picked = lightFiles({ all, spec, changed })
    assert.ok(picked.files.includes(full), `${changed} runs the full landing file`)
    assert.ok(picked.files.includes('test/landScript.test.mjs'), `${changed} runs the core`)
  }
  const elsewhere = lightFiles({ all, spec, changed: ['src/state.mjs'] })
  assert.ok(elsewhere.files.includes('test/landScript.test.mjs'), 'a change elsewhere still runs the core')
  assert.ok(!elsewhere.files.includes(full) && elsewhere.left.includes(full), 'and leaves the full landing file to the big suite')
})

test('S9: without test/slow-files.json every test file runs, and the log says so', () => {
  const root = mkdtempSync(join(os.tmpdir(), 'light-none-'))
  try {
    mkdirSync(join(root, 'test'))
    writeFileSync(join(root, 'test', 'a.test.mjs'), '')
    const picked = gateFiles({ root, git: () => '' })
    assert.deepEqual(picked.files, ['test/a.test.mjs'])
    assert.match(picked.lines[0], /no test\/slow-files\.json here: every test file runs/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('S9, the real case: node tools/test.mjs --gate in a branch leaves a slow file out, runs it once the branch touches its area, and says why', { timeout: 120_000 }, () => {
  const root = mkdtempSync(join(os.tmpdir(), 'light-real-'))
  try {
    for (const file of ['tools/test.mjs', 'tools/one-at-a-time.mjs', 'tools/openFilesReporter.mjs', 'src/lightCheck.mjs', 'src/bigSuite.mjs', 'src/awakeClock.mjs']) {
      mkdirSync(join(root, dirname(file)), { recursive: true })
      copyFileSync(join(ROOT, file), join(root, file))
    }
    mkdirSync(join(root, 'test'))
    mkdirSync(join(root, 'src', 'carry'), { recursive: true })
    writeFileSync(join(root, 'package.json'), '{ "type": "module" }\n')
    writeFileSync(join(root, 'test', 'fast.test.mjs'), "import test from 'node:test'\ntest('fast', () => {})\n")
    writeFileSync(join(root, 'test', 'slow.test.mjs'), "import test from 'node:test'\ntest('slow', () => {})\n")
    writeFileSync(join(root, 'test', 'slow-files.json'), JSON.stringify({ board: [], files: { 'test/slow.test.mjs': ['src/carry/**'] } }))
    writeFileSync(join(root, 'src', 'carry', 'git.mjs'), 'export const a = 1\n')
    // Core review: each git call must work (no signing, no hooks of this PC's), or the test says which failed.
    mkdirSync(join(root, '.no-hooks'))
    const git = (...args) => {
      const run = spawnSync('git', ['-c', 'commit.gpgsign=false', '-c', `core.hooksPath=${join(root, '.no-hooks')}`, ...args], { cwd: root, encoding: 'utf8', windowsHide: true })
      assert.equal(run.status, 0, `git ${args.join(' ')}: ${run.stderr}`)
      return run
    }
    git('init', '-q', '-b', 'main')
    git('-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '-A')
    git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'main')
    git('checkout', '-q', '-b', 'feature')
    writeFileSync(join(root, 'notes.md'), 'a change outside the area\n')
    git('add', '-A')
    git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'outside')
    const lock = join(root, 'heavy.lock')
    // No NODE_TEST_CONTEXT (node --test would report to this run instead of printing) and no held slot of the run around this one.
    const { NODE_TEST_CONTEXT: _context, HEAVY_RUN_HELD: _held, HEAVY_RUN_PID: _pid, HEAVY_RUN_PRIORITY: _priority, HEAVY_RUN_MASK: _mask, HEAVY_RUN_CORES: _cores, ...plain } = process.env
    const gate = () => spawnSync(process.execPath, ['tools/test.mjs', '--gate'], { cwd: root, encoding: 'utf8', windowsHide: true, env: { ...plain, HEAVY_RUN_LOCK: lock } })
    const outside = gate()
    assert.equal(outside.status, 0, outside.stdout + outside.stderr)
    assert.match(outside.stdout, /^light check: 1 of 2 test files; 1 slow file\(s\) left to the big suite$/m)
    assert.match(outside.stdout, /✔ fast/)
    assert.doesNotMatch(outside.stdout, /✔ slow/)
    // P4: the run ends with every test file's seconds, and names no slow new or changed test file here
    assert.match(outside.stdout, /^test files by time \(seconds\), 1 files:\n +\d+\.\d  test\/fast\.test\.mjs$/m)
    assert.match(outside.stdout, /^slow new or changed test files \(over 5 s\): none$/m)
    writeFileSync(join(root, 'src', 'carry', 'git.mjs'), 'export const a = 2\n')
    git('add', '-A')
    git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'inside')
    const inside = gate()
    assert.equal(inside.status, 0, inside.stdout + inside.stderr)
    assert.match(inside.stdout, /^light check: runs test\/slow\.test\.mjs \(area: src\/carry\/git\.mjs\)$/m)
    assert.match(inside.stdout, /✔ slow/)
    // a red big run's probation: back on main's commit, the slow file runs for it
    git('checkout', '-q', 'main')
    writeFileSync(`${lock}.board-big-suite.json`, JSON.stringify({ probation: { 'test/slow.test.mjs': { greens: 0 } } }))
    const held = gate()
    assert.match(held.stdout, /^light check: runs test\/slow\.test\.mjs \(probation\)$/m)
    // P4: a new test file of the branch that takes over the threshold is named; the run still passes (a report, not a gate). The
    // threshold is set low here (TEST_SLOW_NEW_S), so the case adds no five-second file to every go-live (core review, nit).
    git('checkout', '-q', 'feature')
    writeFileSync(join(root, 'test', 'new.test.mjs'), "import test from 'node:test'\ntest('new and slow', () => new Promise(done => setTimeout(done, 600)))\n")
    git('add', '-A')
    git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'a slow new test')
    const slowNew = spawnSync(process.execPath, ['tools/test.mjs', '--gate'], { cwd: root, encoding: 'utf8', windowsHide: true, env: { ...plain, HEAVY_RUN_LOCK: lock, TEST_SLOW_NEW_S: '0.3' } })
    assert.equal(slowNew.status, 0, slowNew.stdout + slowNew.stderr)
    assert.match(slowNew.stdout, /^slow new or changed test files \(over 0\.3 s\): test\/new\.test\.mjs \(\d+\.\d s\)$/m)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// The second core review (2026-11-26).
test('S9, core review: a change to the light check itself (its list, its choice, the test runner) runs every slow file', () => {
  assert.deepEqual(LIGHT_CHECK_FILES, ['test/slow-files.json', 'src/lightCheck.mjs', 'tools/test.mjs', 'src/bigSuite.mjs', 'src/awakeClock.mjs', 'tools/one-at-a-time.mjs'])
  for (const own of LIGHT_CHECK_FILES) {
    const runs = slowFilesToRun({ spec: SPEC, changed: ['DESIGN.md', own] })
    assert.deepEqual(runs.map(one => one.file), ['test/slowBoard.test.mjs', 'test/slowTool.test.mjs'], own)
    assert.match(runs[0].why, /^the light check itself changed: /)
  }
})

// F90, the real case: B1593's three-line header comment in tools/one-at-a-time.mjs made its gate run every slow file (2026-11-29).
// Mutants: every change counts (today), the strip check left out, a missing side or an unsure text counts as the same code,
// the code is not compared, the globs still see the file, a list file compared too.
test('F90: two texts have the same code only when comments or the space around the code changed; anything unsure is not the same', () => {
  const same = (one, two) => codeOf(one) !== null && codeOf(one) === codeOf(two)
  assert.ok(same('// a\nx()\n', '// b\n// c\n\nx() // d\n'), 'line comments, also after code, and empty lines')
  assert.ok(same('/** a */\nfunction f() {}\n', '/**\n * b\n * c\n */\nfunction f() {}\n'), 'block comments')
  for (const [one, two, why] of [
    ['/*\nrun()\n*/\n', 'run()\n', 'code that was a comment'],
    ['const t = `\n// a\n`\n', 'const t = `\n// b\n`\n', 'a template that looks like a comment'],
    ['const t = `\n\n`\n', 'const t = `\n`\n', 'an empty line in a template'],
    ["const u = 'http://a'\n", "const u = 'http://b'\n", 'a string with //'],
    ['const r = /a\\/\\/b/\n', 'const r = /a\\/\\/c/\n', 'a regular expression with //'],
    ['function f() { return /*\n*/ 1 }\n', 'function f() { return /* */ 1 }\n', 'a comment whose line end ends a return'],
    ["import { a } from './a.mjs'\nx()\n", 'x()\n', 'an import nobody uses (it still loads)'],
    ["'use strict'\nx()\n", 'x()\n', 'a directive'],
    // Chat 1 (2026-11-30): a line break that changes the meaning is a change of code.
    ['function f() { return 1 }\n', 'function f() { return\n1 }\n', 'a line break after return'],
    ['const a = b\n(c)\n', 'const a = b;\n(c)\n', 'a line that starts with ( after one without a semicolon'],
    ['const a = b\n[0].f()\n', 'const a = b;\n[0].f()\n', 'a line that starts with [ after one without a semicolon'],
    ['x++\ny\n', 'x\n++y\n', 'a line break before ++'],
    ['async function f() {}\n', 'async\nfunction f() {}\n', 'a line break after async'],
    ['for (;;) { if (x) break\n}\n', 'a: for (;;) { if (x) break a\n}\n', 'a label'],
    ['const r = /[/]"a/g\n', 'const r = /[/]"a/\n', 'the flags of a regular expression with a quote and a slash'],
    ['const t = `a ${b /* c */} // d`\n', 'const t = `a ${b} // e`\n', 'the text of a template after its code'],
  ]) assert.equal(same(one, two), false, why)
  // The same breaks where they change nothing, and a comment inside a template's code.
  assert.ok(same('const a = b // x\n(c)\n', 'const a = b /* y */\n\n(c)\n'), 'still one call')
  assert.ok(same('const t = `a ${b /* c */}`\n', 'const t = `a ${b}`\n'), 'a comment in the code of a template')
  // Read as types, one call with two arguments loses its `< b, c >`: not sure, so never the same.
  assert.equal(codeOf('f(a < b, c > (d))\n'), null)
  assert.equal(same('f(a < b, c > (d))\n', 'f(a < e, c > (d))\n'), false)
  assert.equal(codeOf('x(\n'), null, 'a syntax error')
  assert.equal(codeOf('x()\n', undefined), codeOf('x()\n'))
  assert.equal(codeOf('x()\n', null), null, 'a Node without its parser')
  // The tools themselves can be read, or the rule would never say anything.
  for (const own of LIGHT_CHECK_FILES.filter(file => file.endsWith('.mjs'))) assert.notEqual(codeOf(readFileSync(join(ROOT, own), 'utf8')), null, own)
})

test('F90: a light-check tool with the same code counts as unchanged; another file, the slow list, a new or deleted tool and one that cannot be read never do', () => {
  const queue = readFileSync(join(ROOT, 'tools', 'one-at-a-time.mjs'), 'utf8')
  const commented = `// B1593: a run counts as a step's by its folder or by a label naming it (b1582-mutant2), so a run\n//   started from the project folder needs the step in its label.\n${queue}`
  const sides = (old, now) => ({ changed: ['tools/one-at-a-time.mjs'], before: () => old, after: () => now })
  assert.deepEqual(sameCodeFiles(sides(queue, commented)), ['tools/one-at-a-time.mjs'], 'B1593\'s comment')
  assert.deepEqual(sameCodeFiles(sides(queue, commented.replace('export const FIRST_LEAD_MS = 30', 'export const FIRST_LEAD_MS = 31'))), [], 'a comment and a number')
  for (const [now, why] of [['x() // b\n', 'a comment after code'], ['\nx() // a\n', 'an empty line'], ['/** b */\nx() // a\n', 'a block comment']]) assert.deepEqual(sameCodeFiles(sides('x() // a\n', now)), ['tools/one-at-a-time.mjs'], why)
  assert.deepEqual(sameCodeFiles(sides('const t = `\n// a\n`\n', 'const t = `\n// b\n`\n')), [], 'a // line in a template is text')
  assert.deepEqual(sameCodeFiles(sides('x(\n// a\n)\n', 'x(\n// b\n// c\n)\n')), ['tools/one-at-a-time.mjs'], 'a // line in the middle of code')
  // Chat 1's review: the parser repairs a missing ; in a for header, so Node itself must take both texts.
  const [whole, broken] = ['for (let i = 0; i < 3; i += 1) {}\n', 'for (let i = 0; i < 3 i += 1) {}\n']
  assert.equal(codeOf(whole), codeOf(broken), 'the same code to the parser')
  assert.deepEqual([loadsAsModule(whole), loadsAsModule(broken), loadsAsModule('export const a = await 1\n')], [true, false, true])
  assert.deepEqual(sameCodeFiles(sides(whole, broken)), [])
  assert.deepEqual(sameCodeFiles(sides(broken, whole)), [])
  assert.equal(loadsAsModule('x()\n', () => ({ status: null })), false, 'a check that could not run')
  assert.deepEqual(sameCodeFiles(sides(null, queue)), [], 'a new tool')
  assert.deepEqual(sameCodeFiles(sides(queue, null)), [], 'a deleted tool')
  assert.deepEqual(sameCodeFiles(sides('x(\n', 'x(\n')), [], 'a text that cannot be read')
  assert.deepEqual(sameCodeFiles({ changed: ['test/slow-files.json', 'src/wake.mjs', 'test/lightCheck.test.mjs'], before: () => 'x()', after: () => 'x() // a' }), [], 'only the tools, never the list')
  assert.deepEqual(sameCodeFiles({ changed: null, before: () => 'x()', after: () => 'x()' }), [], 'a change nobody could read')
})

test('F90, the real case: node tools/test.mjs --gate runs no slow file for a comment in its tools (by its own rule or a glob), says so, and runs them for a change of code', { timeout: 120_000 }, () => {
  const root = mkdtempSync(join(os.tmpdir(), 'light-comment-'))
  try {
    for (const file of ['tools/test.mjs', 'tools/one-at-a-time.mjs', 'tools/openFilesReporter.mjs', 'src/lightCheck.mjs', 'src/bigSuite.mjs', 'src/awakeClock.mjs']) {
      mkdirSync(join(root, dirname(file)), { recursive: true })
      copyFileSync(join(ROOT, file), join(root, file))
    }
    mkdirSync(join(root, 'test'))
    writeFileSync(join(root, 'package.json'), '{ "type": "module" }\n')
    for (const name of ['fast', 'slow', 'queue']) writeFileSync(join(root, 'test', `${name}.test.mjs`), `import test from 'node:test'\ntest('${name}', () => {})\n`)
    // slow runs only when a tool of the light check itself changed; queue's area holds one of them too.
    writeFileSync(join(root, 'test', 'slow-files.json'), JSON.stringify({ board: [], files: { 'test/slow.test.mjs': [], 'test/queue.test.mjs': ['tools/one-at-a-time.mjs'] } }))
    mkdirSync(join(root, '.no-hooks'))
    const git = (...args) => {
      const run = spawnSync('git', ['-c', 'commit.gpgsign=false', '-c', 'user.email=t@t', '-c', 'user.name=t', '-c', `core.hooksPath=${join(root, '.no-hooks')}`, ...args], { cwd: root, encoding: 'utf8', windowsHide: true })
      assert.equal(run.status, 0, `git ${args.join(' ')}: ${run.stderr}`)
    }
    git('init', '-q', '-b', 'main')
    git('add', '-A')
    git('commit', '-q', '-m', 'main')
    git('checkout', '-q', '-b', 'feature')
    const { NODE_TEST_CONTEXT: _context, HEAVY_RUN_HELD: _held, HEAVY_RUN_PID: _pid, HEAVY_RUN_PRIORITY: _priority, HEAVY_RUN_MASK: _mask, HEAVY_RUN_CORES: _cores, ...plain } = process.env
    const gate = () => spawnSync(process.execPath, ['tools/test.mjs', '--gate'], { cwd: root, encoding: 'utf8', windowsHide: true, env: { ...plain, HEAVY_RUN_LOCK: join(root, 'heavy.lock') } })
    const tool = join(root, 'tools', 'one-at-a-time.mjs')
    const before = readFileSync(tool, 'utf8')
    writeFileSync(tool, `// one\n// two\n// three\n${before}`)
    git('commit', '-q', '-a', '-m', 'three lines of comment')
    const comment = gate()
    assert.equal(comment.status, 0, comment.stdout + comment.stderr)
    assert.match(comment.stdout, /^light check: 1 of 3 test files; 2 slow file\(s\) left to the big suite$/m)
    assert.match(comment.stdout, /^light check: tools\/one-at-a-time\.mjs counts as unchanged \(only comments or the space around its code changed\)$/m)
    assert.doesNotMatch(comment.stdout, /^light check: runs /m)
    assert.doesNotMatch(comment.stdout + comment.stderr, /ExperimentalWarning/)
    writeFileSync(tool, `// one\n${before}\nexport const ADDED = 1\n`)
    git('commit', '-q', '-a', '-m', 'and code')
    const code = gate()
    assert.equal(code.status, 0, code.stdout + code.stderr)
    for (const file of ['slow', 'queue']) assert.match(code.stdout, new RegExp(`^light check: runs test/${file}\\.test\\.mjs \\(the light check itself changed: tools/one-at-a-time\\.mjs\\)$`, 'm'))
    assert.doesNotMatch(code.stdout, /counts as unchanged/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('F90: the code before is read where the branch left main (the base the change is read from), else where it left origin/main', () => {
  const asked = []
  assert.equal(changeBase(args => { asked.push(args.join(' ')); return asked.length === 1 ? null : 'abc123\n' }), 'abc123')
  assert.deepEqual(asked, ['merge-base refs/heads/main HEAD', 'merge-base origin/main HEAD'])
  assert.equal(changeBase(() => null), null)
})

test('S9, core review: the change is read against refs/heads/main with --no-renames (a renamed file names its old path too), else origin/main', () => {
  const asked = []
  const git = args => { asked.push(args.join(' ')); return asked.length === 1 ? null : 'src/old.mjs\nsrc/new.mjs\n' }
  assert.deepEqual(changedFiles(git), ['src/old.mjs', 'src/new.mjs'])
  assert.deepEqual(asked, ['diff --name-only --no-renames refs/heads/main...HEAD', 'diff --name-only --no-renames origin/main...HEAD'])
  assert.equal(changedFiles(() => null), null)
})

test('S9, core review: every repository file a slow test file imports directly is in its area', () => {
  const spec = readSlowFiles(ROOT)
  const missing = []
  for (const file of Object.keys(spec.files)) {
    const text = readFileSync(join(ROOT, file), 'utf8')
    const guards = guardsOf(spec, file).map(globToRegExp)
    for (const match of text.matchAll(/(?:from|import)\s*\(?\s*'(\.\.?\/[^']+)'/g)) {
      const target = join(dirname(file), match[1]).replace(/\\/g, '/')
      if (!guards.some(re => re.test(target))) missing.push(`${file}: ${target}`)
    }
  }
  assert.deepEqual(missing, [])
})
