// F154 (chat 2, 2026-12-10; brief .claude/overview/briefs/f154-first-checks.md): tools/namedTests.mjs lists the test files that name
// a file a branch changed, leaving out hub files (named by more than HUB_MOST test files), and the tests that read every test file
// when a file under test/ changed. The real cases are the 10 go-lives refused between 2026-12-05 and 2026-12-10, replayed on their own
// commits: the tool lists the file that failed alone in the 5 cases where a test named a changed file that is no hub and in B1736's
// (tempLeaks reads every test file), and by design not in the 2 where the test named only a hub (the board's server and page code) nor in
// the 2 where awayBackCard failed while naming nothing the change touched.
import '../src/gitEnv.mjs' // first (F125)
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { HUB_MOST, isTestFile, namedTests, runArgs, testsHere } from '../tools/namedTests.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const TOOL = join(ROOT, 'tools', 'namedTests.mjs')
const git = (cwd, ...args) => {
  const ran = spawnSync('git', ['-C', cwd, '-c', 'user.name=T', '-c', 'user.email=t@t.invalid', ...args], { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 })
  assert.equal(ran.status, 0, `git ${args.join(' ')}: ${ran.stderr}`)
  return ran.stdout
}

// The test files of a commit, as a Map of path to text: one git cat-file for the blobs not read yet (the cases share most of them).
const blobs = new Map()
const testsAt = (commit) => {
  const entries = git(ROOT, 'ls-tree', '-r', commit, '--', 'test').split('\n').filter(Boolean)
    .map((line) => { const [meta, path] = line.split('\t'); return { sha: meta.split(' ')[2], path } })
    .filter(({ path }) => isTestFile(path))
  const unread = [...new Set(entries.map(({ sha }) => sha).filter((sha) => !blobs.has(sha)))]
  if (unread.length > 0) {
    const ran = spawnSync('git', ['-C', ROOT, 'cat-file', '--batch'], { input: `${unread.join('\n')}\n`, windowsHide: true, maxBuffer: 512 * 1024 * 1024 })
    assert.equal(ran.status, 0, String(ran.stderr))
    const out = ran.stdout
    let at = 0
    for (const sha of unread) {
      const end = out.indexOf(10, at)
      const size = Number(out.subarray(at, end).toString('latin1').split(' ')[2])
      blobs.set(sha, out.subarray(end + 1, end + 1 + size).toString('utf8'))
      at = end + 1 + size + 1
    }
  }
  return new Map(entries.map(({ sha, path }) => [path, blobs.get(sha)]))
}

// landings.jsonl's refused go-lives (before: main at the landing; head: the branch, main merged in) and the file that failed alone.
const REFUSED = [
  { step: 'B1705', before: '258216b9d30f7a31cffb4d1d90be00957cb28c07', head: 'cf60239f9769b0354e8f93d96c4e611f3d5a2503', failed: 'test/restartKeepsToken.test.mjs', named: false, hub: true },
  { step: 'B1718', before: 'c9232aa98f6efabba3c4f5d700fac60826a56c55', head: 'd677bb49eb10ea7bc365dac00cc71fbc5f9d2cae', failed: 'test/appChatsKept.test.mjs', named: true },
  { step: 'B1725', before: '5b38c7b59cb9b165ff64c0509d5e931be313e258', head: 'd8faaf5dac5ea4a5416b326afcaaacec70bf73e2', failed: 'test/readBeforeWrite.test.mjs', named: true },
  { step: 'B1791', before: 'f00c422f454a1d07a50253337489fd90cea1b59e', head: '66e1d87b66a755b9936a4f6886dfe9a9399cd42f', failed: 'test/awayBackCard.test.mjs', named: false },
  { step: 'B1727', before: 'f00c422f454a1d07a50253337489fd90cea1b59e', head: '9a2702385f89ce06bf16a446b21b10bf5812cf44', failed: 'test/work/setRefusedReview.test.mjs', named: true },
  { step: 'B1727 (2nd)', before: 'f00c422f454a1d07a50253337489fd90cea1b59e', head: '636fd7ec1eceaabdc8389e2d1dbe6e5bdfd3ac6b', failed: 'test/awayBackCard.test.mjs', named: false },
  { step: 'B1670', before: 'de317a93d1d277403d2945a5361f1c76c70f8d25', head: '412ee861e4a082c490f259f8c659e1b8dae01b9a', failed: 'test/redrawKeys.test.mjs', named: false, hub: true },
  { step: 'B1692', before: '03adb1b33c894da101c32b8586712230c58b6b2d', head: '1c16ac1529a5c9761dfee58531ba44aa6ce4e25f', failed: 'test/firstCheckRoles.test.mjs', named: true },
  { step: 'B1640', before: 'ba9ec2ebf197d541e647239923c58eb71a941ac5', head: 'd6c4e683699cb4310e54b23345284422241bd3f8', failed: 'test/work/check.test.mjs', named: true },
  // Chat 1's live case of 2026-12-10 02:42: tempLeaks names no changed file, it reads every test file (READS_TESTS).
  { step: 'B1736', before: 'fd7b645f98f59751266b70efe2051ea6758a86b5', head: 'b3ba913e8d0858c6d86f6ff119718b9953c93b1b', failed: 'test/tempLeaks.test.mjs', named: true },
]

test('the 10 refused go-lives, replayed: the failing file is listed in the 6 non-hub cases, not in the 2 hub ones nor the 2 unrelated ones', () => {
  for (const one of REFUSED) {
    const changed = git(ROOT, 'diff', '--name-only', one.before, one.head).split('\n').filter(Boolean)
    const tests = testsAt(one.head)
    const { files, hubs } = namedTests({ changed, tests })
    assert.equal(files.includes(one.failed), one.named, `${one.step}: ${one.failed} ${one.named ? 'named' : 'not named'}`)
    // A hub case: a file the failing test names was left out as a hub (the board's server or page code).
    if (one.hub) assert.ok(hubs.some(({ file }) => tests.get(one.failed).includes(file.split('/').pop())), `${one.step}: a file ${one.failed} names left out as a hub`)
    // What the brief measured: a list of a tenth or so of the suite, never most of it.
    assert.ok(files.length <= tests.size / 4, `${one.step}: ${files.length} of ${tests.size} files`)
  }
})

test('a test names a changed file by its file name, at a word start; a changed test file is listed itself', () => {
  const tests = new Map([
    ['test/a.test.mjs', "import { x } from '../src/watch.mjs'"],
    ['test/b.test.mjs', "const tool = 'tools/stopwatch.mjs'"],
    ['test/c.test.mjs', 'roles/worker.md says so'],
    ['test/d.test.mjs', 'nothing'],
  ])
  assert.deepEqual(namedTests({ changed: ['src/watch.mjs'], tests }).files, ['test/a.test.mjs'])
  assert.deepEqual(namedTests({ changed: ['roles/worker.md'], tests }).files, ['test/c.test.mjs'])
  assert.deepEqual(namedTests({ changed: ['test/d.test.mjs'], tests }).files, ['test/d.test.mjs'])
  assert.deepEqual(namedTests({ changed: ['test/gone.test.mjs'], tests }).files, [], 'a deleted test file is not run')
  assert.deepEqual(namedTests({ changed: ['src/other.mjs'], tests }).files, [])
})

test('a test that reads every test file is listed when the branch adds or changes a file under test/, and only then', () => {
  const tests = new Map([
    ['test/leaks.test.mjs', "const TEST = here\nfunction testFiles(dir = TEST) { return readdirSync(dir) }"],
    ['test/apps.test.mjs', "const starts = walk(join(ROOT, 'test'))"],
    ['test/guard.test.mjs', "const scripts = ['src', 'tools', 'test'].flatMap(dir => walk(join(ROOT, dir)))"],
    ['test/plain.test.mjs', "import '../src/a.mjs'"],
  ])
  const readers = ['test/apps.test.mjs', 'test/guard.test.mjs', 'test/leaks.test.mjs']
  assert.deepEqual(namedTests({ changed: ['test/plain.test.mjs'], tests }).files, [...readers, 'test/plain.test.mjs'])
  assert.deepEqual(namedTests({ changed: ['test/helper.mjs'], tests }).readers, readers, 'a helper under test/ counts too')
  assert.deepEqual(namedTests({ changed: ['src/a.mjs'], tests }), { files: ['test/plain.test.mjs'], hubs: [], readers: [] })
  // Today's tree: the kind chat 1 named.
  const here = testsHere(ROOT)
  const found = namedTests({ changed: ['test/x.mjs'], tests: here }).readers
  for (const one of ['test/tempLeaks.test.mjs', 'test/testApps.test.mjs', 'test/testOwner.test.mjs']) assert.ok(found.includes(one), `${one} reads every test file`)
  assert.ok(found.length <= 20, `${found.length} readers: the pattern stays narrow`)
})

test('a changed file named by more than HUB_MOST test files is a hub: left out, and said with its count', () => {
  const many = new Map(Array.from({ length: HUB_MOST + 1 }, (_, i) => [`test/t${i}.test.mjs`, 'core.mjs and kept.ts']))
  many.set('test/only.test.mjs', 'kept.ts only')
  const { files, hubs } = namedTests({ changed: ['src/core.mjs', 'mods/workers/hooks/kept.ts'], tests: many })
  assert.deepEqual(hubs, [{ file: 'src/core.mjs', count: HUB_MOST + 1 }, { file: 'mods/workers/hooks/kept.ts', count: HUB_MOST + 2 }])
  assert.deepEqual(files, [])
  const fewer = new Map([...many].slice(1))
  assert.equal(namedTests({ changed: ['src/core.mjs'], tests: fewer }).hubs.length, 0, `${HUB_MOST} namers is no hub`)
})

test('the command: changes since the base and the files not yet committed, the list one per line; --run passes it to tools/test.mjs', (t) => {
  const repo = mkdtempSync(join(os.tmpdir(), 'named-tests-'))
  t.after(() => rmSync(repo, { recursive: true, force: true }))
  mkdirSync(join(repo, 'src'))
  mkdirSync(join(repo, 'test'))
  writeFileSync(join(repo, 'src', 'a.mjs'), 'export const a = 1\n')
  writeFileSync(join(repo, 'src', 'b.mjs'), 'export const b = 1\n')
  writeFileSync(join(repo, 'test', 'a.test.mjs'), "import '../src/a.mjs'\n")
  writeFileSync(join(repo, 'test', 'b.test.mjs'), "import '../src/b.mjs'\n")
  writeFileSync(join(repo, 'test', 'c.test.mjs'), "import '../src/c.mjs'\n")
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'add', '.')
  git(repo, 'commit', '-q', '-m', 'base')
  const base = git(repo, 'rev-parse', 'HEAD').trim()
  writeFileSync(join(repo, 'src', 'a.mjs'), 'export const a = 2\n')
  git(repo, 'commit', '-q', '-am', 'change a')
  writeFileSync(join(repo, 'src', 'c.mjs'), 'export const c = 1\n') // new, not committed
  const ran = spawnSync(process.execPath, [TOOL, '--base', base], { cwd: repo, encoding: 'utf8', windowsHide: true })
  assert.equal(ran.status, 0, ran.stderr)
  assert.deepEqual(ran.stdout.split('\n').filter(Boolean), ['test/a.test.mjs', 'test/c.test.mjs'])
  assert.match(ran.stderr, /2 named test files \(2 changed files/)
  assert.deepEqual(runArgs(['test/a.test.mjs']), [join(ROOT, 'tools', 'test.mjs'), 'test/a.test.mjs'])
  assert.equal(runArgs([]), null, 'nothing to run: no run at all, never the whole suite')
})
