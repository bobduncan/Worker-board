// F154 (chat 2, 2026-12-10; brief .claude/overview/briefs/f154-first-checks.md; chat 1's review .claude/plans/review-f154-2026-12-10.md):
// tools/namedTests.mjs lists the test files that name a file a branch changed (by its path tail), those that reach it through one test
// helper, and the tests that read every test file when a file under test/ changed; a hub file (named by more than HUB_MOST test files)
// is left out, but for its namers that hold a rare word of its changed lines. The real cases are the 15 own-gate refusals of
// 2026-12-05 to 2026-12-10 (REFUSED), replayed on their own commits.
import '../src/gitEnv.mjs' // first (F125)
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { HUB_MOST, RARE_MOST, helpersHere, namedTests, runArgs, tailOf, testsHere } from '../tools/namedTests.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const TOOL = join(ROOT, 'tools', 'namedTests.mjs')
const git = (cwd, ...args) => {
  const ran = spawnSync('git', ['-C', cwd, '-c', 'user.name=T', '-c', 'user.email=t@t.invalid', '-c', 'core.quotepath=off', ...args], { encoding: 'utf8', windowsHide: true, maxBuffer: 256 * 1024 * 1024 })
  assert.equal(ran.status, 0, `git ${args.join(' ')}: ${ran.stderr}`)
  return ran.stdout
}

// The files under test/ and fixtures/ of a commit, as two Maps of path to text (test files, and helpers: the other .mjs/.js files),
// with one git cat-file for the blobs not read yet (the cases share most of them).
const blobs = new Map()
const testFolderAt = (commit) => {
  const entries = git(ROOT, 'ls-tree', '-r', commit, '--', 'test', 'fixtures').split('\n').filter(Boolean)
    .map((line) => { const [meta, path] = line.split('\t'); return { sha: meta.split(' ')[2], path } })
    .filter(({ path }) => /\.(mjs|js|cjs)$/.test(path))
  const unread = [...new Set(entries.map(({ sha }) => sha).filter((sha) => !blobs.has(sha)))]
  if (unread.length > 0) {
    const ran = spawnSync('git', ['-C', ROOT, 'cat-file', '--batch'], { input: `${unread.join('\n')}\n`, windowsHide: true, maxBuffer: 1024 * 1024 * 1024 })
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
  const tests = new Map()
  const helpers = new Map()
  for (const { sha, path } of entries) (path.startsWith('test/') && path.endsWith('.test.mjs') ? tests : helpers).set(path, blobs.get(sha))
  return { tests, helpers }
}

// A refused go-live as the tool sees it on its branch: the changes since main (no renames), the test folder and every tracked path at
// the head, and the changed lines of a file.
const replay = ({ before, head }) => {
  const range = `${before}...${head}`
  const changed = git(ROOT, 'diff', '--name-only', '--no-renames', range).split('\n').filter(Boolean)
  const tracked = git(ROOT, 'ls-tree', '-r', '--name-only', head).split('\n').filter(Boolean)
  const lines = (file) => git(ROOT, 'diff', '-U0', '--no-renames', range, '--', file)
  return { changed, tracked, lines, ...testFolderAt(head) }
}

// landings.jsonl's 15 own-gate refusals from 2026-12-05 to 2026-12-10 (before: main at the landing; head: the branch, main merged
// in), each with the file that failed again alone. `named`: listed by the tool (11 of 15: B1703 and B1670 by a rare word of a hub's
// changed lines). `hub`: its failing file names only hubs. `most`: the one list larger than a third of the suite, pinned at its size.
const REFUSED = [
  { step: 'B1703', before: '61f8ffbe', head: '4b1f24e9', failed: 'test/assetWordJudge.test.mjs', named: true, hub: true },
  { step: 'B1705', before: '258216b9d30f7a31cffb4d1d90be00957cb28c07', head: 'cf60239f9769b0354e8f93d96c4e611f3d5a2503', failed: 'test/restartKeepsToken.test.mjs', named: false, hub: true },
  { step: 'B1657', before: '2c5de94d', head: '8c8628fa', failed: 'test/work/notMerged.test.mjs', named: true, most: 260 },
  { step: 'B1718', before: 'c9232aa98f6efabba3c4f5d700fac60826a56c55', head: 'd677bb49eb10ea7bc365dac00cc71fbc5f9d2cae', failed: 'test/appChatsKept.test.mjs', named: true },
  { step: 'B1725', before: '5b38c7b59cb9b165ff64c0509d5e931be313e258', head: 'd8faaf5dac5ea4a5416b326afcaaacec70bf73e2', failed: 'test/readBeforeWrite.test.mjs', named: true },
  { step: 'B1727', before: 'f00c422f454a1d07a50253337489fd90cea1b59e', head: '9a2702385f89ce06bf16a446b21b10bf5812cf44', failed: 'test/work/setRefusedReview.test.mjs', named: true },
  { step: 'B1727 (2nd)', before: 'f00c422f454a1d07a50253337489fd90cea1b59e', head: '636fd7ec1eceaabdc8389e2d1dbe6e5bdfd3ac6b', failed: 'test/awayBackCard.test.mjs', named: false },
  { step: 'B1791', before: 'f00c422f454a1d07a50253337489fd90cea1b59e', head: '66e1d87b66a755b9936a4f6886dfe9a9399cd42f', failed: 'test/awayBackCard.test.mjs', named: false },
  { step: 'B1670', before: 'de317a93d1d277403d2945a5361f1c76c70f8d25', head: '412ee861e4a082c490f259f8c659e1b8dae01b9a', failed: 'test/redrawKeys.test.mjs', named: true, hub: true },
  { step: 'defender-folder', before: 'de317a93', head: '11cea206', failed: 'test/carryGit.test.mjs', named: false },
  { step: 'B1692', before: '03adb1b33c894da101c32b8586712230c58b6b2d', head: '1c16ac1529a5c9761dfee58531ba44aa6ce4e25f', failed: 'test/firstCheckRoles.test.mjs', named: true },
  { step: 'B1640', before: 'ba9ec2ebf197d541e647239923c58eb71a941ac5', head: 'd6c4e683699cb4310e54b23345284422241bd3f8', failed: 'test/work/check.test.mjs', named: true },
  // Chat 1's live case of 2026-12-10 02:42: tempLeaks names no changed file, it reads every test file (READS_TESTS).
  { step: 'B1736', before: 'fd7b645f98f59751266b70efe2051ea6758a86b5', head: 'b3ba913e8d0858c6d86f6ff119718b9953c93b1b', failed: 'test/tempLeaks.test.mjs', named: true },
  { step: 'B1721', before: '5e1db62e', head: '9d93cd81', failed: 'test/write.test.mjs', named: true },
  { step: 'B1715', before: '5e1db62e', head: '74c95758', failed: 'test/work/putDown.test.mjs', named: true },
]

test('the 15 own-gate refusals, replayed: the file that failed alone is listed where a test reaches the change, and the hub cases are said', () => {
  for (const one of REFUSED) {
    const seen = replay(one)
    const { files, hubs } = namedTests(seen)
    assert.equal(files.includes(one.failed), one.named, `${one.step}: ${one.failed} ${one.named ? 'listed' : 'not listed'}`)
    // A hub case: a file the failing test names was left out as a hub.
    if (one.hub) assert.ok(hubs.length > 0 && hubs.every(({ count }) => count > HUB_MOST), `${one.step}: its hubs said`)
    // The lists were 6% to 27% of the suite; the one larger list is pinned to its size.
    if (one.most === undefined) assert.ok(files.length <= seen.tests.size / 3, `${one.step}: ${files.length} of ${seen.tests.size} files`)
    else assert.ok(files.length <= one.most, `${one.step}: ${files.length} files, pinned at ${one.most}`)
  }
})

test('a file is named by its path tail, at a word start that is no letter, digit, "_", "$", "-" or "."', () => {
  const paths = ['src/watch.mjs', 'tools/stopwatch.mjs', 'tools/test.mjs', 'src/view.mjs', 'src/work/view.mjs', 'app.mjs', 'fixtures/land/app.mjs', 'roles/worker.md']
  assert.equal(tailOf('src/work/view.mjs', paths), 'work/view.mjs')
  assert.equal(tailOf('app.mjs', paths), 'app.mjs', 'no shorter tail: the whole path')
  assert.equal(tailOf('roles/worker.md', paths), 'worker.md')
  const tests = new Map([
    ['test/a.test.mjs', "import { x } from '../src/watch.mjs'"],
    ['test/b.test.mjs', "const tool = 'tools/stopwatch.mjs'; run('test/a.test.mjs')"],
    ['test/c.test.mjs', "join(ROOT, 'roles', 'worker.md')"],
    ['test/d.test.mjs', 'nothing'],
    ['test/e.test.mjs', "import { view } from '../src/view.mjs'"],
    ['test/f.test.mjs', "import { view } from '../src/work/view.mjs'"],
    ['test/g.test.mjs', "readFileSync(join(ROOT, 'src', 'work', 'view.mjs'))"],
    ['test/h.test.mjs', "copy('fixtures/land/app.mjs')"],
    ['test/i.test.mjs', "spawn(node, [join(ROOT, 'app.mjs')])"],
    ['test/work/j.test.mjs', "import '../../app.mjs'"],
  ])
  const listed = (file) => namedTests({ changed: [file], tests, tracked: paths }).files
  assert.deepEqual(listed('src/watch.mjs'), ['test/a.test.mjs'], 'stopwatch.mjs is no watch.mjs')
  assert.deepEqual(listed('roles/worker.md'), ['test/c.test.mjs'])
  assert.deepEqual(listed('tools/test.mjs'), [], 'every x.test.mjs holds "test.mjs" after a ".": no word start')
  assert.deepEqual(listed('src/work/view.mjs'), ['test/f.test.mjs', 'test/g.test.mjs'], 'src/view.mjs is another file')
  assert.deepEqual(listed('app.mjs'), ['test/i.test.mjs', 'test/work/j.test.mjs'], 'fixtures/land/app.mjs is another file')
  assert.deepEqual(listed('fixtures/land/app.mjs'), ['test/h.test.mjs'])
})

test('a test helper\'s own folder decides what "./name" means; a changed test file is listed itself, a deleted one only through its namers', () => {
  const paths = ['test/world.mjs', 'test/work/world.mjs', 'test/guard-files.json']
  const tests = new Map([
    ['test/a.test.mjs', "import { world } from './world.mjs'"],
    ['test/work/b.test.mjs', "import { world } from './world.mjs'"],
    ['test/work/c.test.mjs', "import { world } from '../world.mjs'"],
    ['test/guards.test.mjs', "const listed = ['test/gone.test.mjs']"],
    ['test/d.test.mjs', 'nothing'],
  ])
  const listed = (file) => namedTests({ changed: [file], tests, tracked: paths }).files
  assert.deepEqual(listed('test/world.mjs'), ['test/a.test.mjs', 'test/work/c.test.mjs'])
  assert.deepEqual(listed('test/work/world.mjs'), ['test/work/b.test.mjs'])
  assert.deepEqual(listed('test/d.test.mjs'), ['test/d.test.mjs'])
  assert.deepEqual(listed('test/gone.test.mjs'), ['test/guards.test.mjs'], 'a deleted test file is not run; a test that names it is')
})

test('a test that reaches the change through one test helper is listed; two helpers deep, or through a hub helper, it is not', () => {
  const many = Array.from({ length: HUB_MOST + 1 }, (_, i) => [`test/m${i}.test.mjs`, "import './withBig.mjs'"])
  const tests = new Map([
    ['test/u.test.mjs', "import { withA } from './withA.mjs'"],
    ['test/v.test.mjs', "import { deep } from './deep.mjs'"],
    ['test/w.test.mjs', "import '../src/a.mjs'"],
    ...many,
  ])
  const helpers = new Map([
    ['test/withA.mjs', "export { a } from '../src/a.mjs'"],
    ['test/deep.mjs', "export * from './withA.mjs'"],
    ['test/withBig.mjs', "import '../src/a.mjs'"],
  ])
  const found = namedTests({ changed: ['src/a.mjs'], tests, helpers, tracked: ['src/a.mjs', ...helpers.keys()] })
  assert.deepEqual(found.files, ['test/u.test.mjs', 'test/w.test.mjs'])
  assert.deepEqual(found.viaHelper, ['test/u.test.mjs'])
  // A helper under fixtures/ counts too (chat 1's delta check, 1: fixtures/demo.mjs imports src/folders.mjs and src/pictures.mjs).
  const demo = namedTests({
    changed: ['src/pictures.mjs'],
    tests: new Map([['test/state.test.mjs', "import { demo } from '../fixtures/demo.mjs'"]]),
    helpers: new Map([['fixtures/demo.mjs', "import { pictures } from '../src/pictures.mjs'"]]),
  })
  assert.deepEqual(demo.viaHelper, ['test/state.test.mjs'])
  assert.ok(helpersHere(ROOT).has('fixtures/demo.mjs'), 'the checkout\'s helpers are read from fixtures/ too')
})

test('a changed file that no test reaches: the tests that name its folder (two folders deep or more) are listed; else it is said', () => {
  // As test/landWorld.mjs builds fixtures/land's paths from the folder (chat 1's delta check, 2), with made-up names: this file names
  // none of the real ones, or it would be their namer and hide the rule.
  const tests = new Map([
    ['test/yardScript.test.mjs', "import { yardWorld } from './yardWorld.mjs'"],
    ['test/other.test.mjs', "import '../src/b.mjs'; readdirSync(join(ROOT, 'src'))"],
    ...Array.from({ length: HUB_MOST + 1 }, (_, i) => [`test/n${i}.test.mjs`, "const dir = 'fixtures/many'"]),
  ])
  const helpers = new Map([['test/yardWorld.mjs', "export const YARD = join(ROOT, 'fixtures', 'yard')\ncp(join(YARD, 'run.mjs'))"]])
  const tracked = ['run.mjs', 'fixtures/yard/run.mjs', 'fixtures/yard/gate.mjs', 'fixtures/many/x.mjs', 'src/a.mjs', 'src/b.mjs', 'docs/x.md']
  const found = namedTests({ changed: ['fixtures/yard/run.mjs', 'src/a.mjs', 'fixtures/many/x.mjs', 'docs/x.md'], tests, helpers, tracked })
  assert.deepEqual(found.files, ['test/yardScript.test.mjs'])
  assert.deepEqual(found.byFolder, ['test/yardScript.test.mjs'])
  assert.deepEqual(found.unnamed, ['src/a.mjs', 'fixtures/many/x.mjs', 'docs/x.md'], 'src is too wide a folder; a folder named by more than HUB_MOST is a hub; docs/x.md no test names')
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
  const plain = namedTests({ changed: ['src/a.mjs'], tests })
  assert.deepEqual([plain.files, plain.readers], [['test/plain.test.mjs'], []])
  // Today's tree: the kind chat 1 named.
  const here = testsHere(ROOT)
  const found = namedTests({ changed: ['test/x.mjs'], tests: here }).readers
  for (const one of ['test/tempLeaks.test.mjs', 'test/testApps.test.mjs', 'test/testOwner.test.mjs']) assert.ok(found.includes(one), `${one} reads every test file`)
  assert.ok(found.length <= 20, `${found.length} readers: the pattern stays narrow`)
})

test('a changed file named by more than HUB_MOST test files is a hub: left out and said with its count, but for its namers that hold a rare word of its changed lines', () => {
  const many = new Map(Array.from({ length: HUB_MOST + 1 }, (_, i) => [`test/t${i}.test.mjs`, "import '../src/core.mjs'; import '../mods/workers/hooks/kept.ts'"]))
  many.set('test/only.test.mjs', "import '../mods/workers/hooks/kept.ts'")
  const { files, hubs, mods } = namedTests({ changed: ['src/core.mjs', 'mods/workers/hooks/kept.ts'], tests: many })
  assert.deepEqual(hubs, [{ file: 'src/core.mjs', count: HUB_MOST + 1, kept: [] }, { file: 'mods/workers/hooks/kept.ts', count: HUB_MOST + 2, kept: [] }])
  assert.deepEqual(files, [])
  assert.equal(mods, true, 'the mod changed: its own tests are said')
  const fewer = new Map([...many].slice(1))
  assert.equal(namedTests({ changed: ['src/core.mjs'], tests: fewer }).hubs.length, 0, `${HUB_MOST} namers is no hub`)
  assert.equal(namedTests({ changed: ['src/core.mjs'], tests: fewer }).mods, false)

  // Rare words: t0 holds the changed line's rare word, t1..t3 a word that too many test files hold, t4 a stop word.
  const worded = new Map(many)
  worded.set('test/t0.test.mjs', "import '../src/core.mjs'; outboxWorkDir()")
  for (let i = 1; i <= RARE_MOST + 1; i += 1) worded.set(`test/t${i}.test.mjs`, "import '../src/core.mjs'; commonHelper()")
  worded.set('test/t40.test.mjs', "import '../src/core.mjs'; deepEqual()")
  worded.set('test/other.test.mjs', 'outboxWorkDir() but no core')
  const lines = (file) => (file === 'src/core.mjs' ? '@@ -1 +1 @@\n-const dir = outboxWorkDir()\n+const dir = outboxWorkDir(commonHelper(), deepEqual)\n' : '')
  const rare = namedTests({ changed: ['src/core.mjs'], tests: worded, lines })
  assert.deepEqual(rare.hubs, [{ file: 'src/core.mjs', count: HUB_MOST + 1, kept: ['test/t0.test.mjs'] }])
  assert.deepEqual(rare.files, ['test/t0.test.mjs'], 'only a namer of the hub that holds a word held by at most RARE_MOST test files')
})

test('the command: changes since the base, renames as both paths, and the files not yet committed; --run passes the list to tools/test.mjs', (t) => {
  const repo = mkdtempSync(join(os.tmpdir(), 'named-tests-'))
  t.after(() => rmSync(repo, { recursive: true, force: true }))
  mkdirSync(join(repo, 'src'))
  mkdirSync(join(repo, 'test'))
  writeFileSync(join(repo, 'src', 'a.mjs'), 'export const a = 1\n')
  writeFileSync(join(repo, 'src', 'b.mjs'), 'export const b = 1\n')
  writeFileSync(join(repo, 'src', 'old.mjs'), 'export const moved = "a file long enough for git to call its move a rename"\n')
  writeFileSync(join(repo, 'test', 'a.test.mjs'), "import '../src/a.mjs'\n")
  writeFileSync(join(repo, 'test', 'b.test.mjs'), "import '../src/b.mjs'\n")
  writeFileSync(join(repo, 'test', 'c.test.mjs'), "import '../src/c.mjs'\n")
  writeFileSync(join(repo, 'test', 'old.test.mjs'), "import '../src/old.mjs'\n")
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'add', '.')
  git(repo, 'commit', '-q', '-m', 'base')
  const base = git(repo, 'rev-parse', 'HEAD').trim()
  writeFileSync(join(repo, 'src', 'a.mjs'), 'export const a = 2\n')
  git(repo, 'mv', 'src/old.mjs', 'src/new.mjs')
  git(repo, 'commit', '-q', '-am', 'change a, move old')
  writeFileSync(join(repo, 'src', 'c.mjs'), 'export const c = 1\n') // new, not committed
  const ran = spawnSync(process.execPath, [TOOL, '--base', base], { cwd: repo, encoding: 'utf8', windowsHide: true })
  assert.equal(ran.status, 0, ran.stderr)
  assert.deepEqual(ran.stdout.split('\n').filter(Boolean), ['test/a.test.mjs', 'test/c.test.mjs', 'test/old.test.mjs'], 'a test that still names the old path is listed')
  assert.match(ran.stderr, /3 named test files \(4 changed files/)
  assert.deepEqual(runArgs(['test/a.test.mjs']), [join(ROOT, 'tools', 'test.mjs'), 'test/a.test.mjs'])
  assert.equal(runArgs([]), null, 'nothing to run: no run at all, never the whole suite')
})
