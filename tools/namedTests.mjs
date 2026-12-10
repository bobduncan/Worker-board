// Named tests (F154, chat 2, 2026-12-10): the test files that name a file this branch changed, for the builder's proof before a head
// goes to chat 1, beside the related files and the guards (roles/worker.md, the self-check's "named tests run" point).
//   node tools/namedTests.mjs [--base <ref>]          the list, one file per line (stdout), and a summary (stderr)
//   node tools/namedTests.mjs [--base <ref>] --run    runs that list with tools/test.mjs, through the queue:
//   node tools/one-at-a-time.mjs yield:named-<step> -- node tools/namedTests.mjs --run
// Changed: every file that differs from the base (its merge base with origin/main, else with main), committed or not, and the new
// files not committed yet. A test file names a changed file when its text holds the file's name (its last part, such as worker.md)
// at a word start; a changed test file is listed itself; and when a file under test/ changed, every test that reads every test file
// (READS_TESTS). A changed file that more than HUB_MOST test files name is a hub: left out and said, for the go-live's full run covers
// it. Why: of 10 go-lives refused from 2026-12-05 to 2026-12-10, 6 failed on such a test that the builder had not run
// (test/namedTests.test.mjs replays them).
import '../src/gitEnv.mjs' // first (F125)
import { spawn, spawnSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

/**
 * The hub cutoff, in this one place. A changed file named by more test files than this is left out. On 2026-12-10 that was 33 of the
 * 613 other tracked files, each named by 61 to 271 of the 790 test files: the store's code (src/work/migrate.mjs 271, src/store.mjs
 * and src/work/store.mjs 266, src/work/item.mjs 253), public/board.js 248, server.mjs 216, src/config.mjs 197, src/work/api.mjs 178,
 * tools/test.mjs 122, src/state.mjs 112, src/supervisor/rules/watch.mjs 90, start-board.mjs 83, package.json 75, test/'s shared
 * helpers (test/withStore.mjs 101, test/partnerState.mjs 71, test/pageHarness.mjs 68) and fixtures of the same names. The 9 replayed
 * refusals' lists were 68 to 114 files.
 */
export const HUB_MOST = 60

/**
 * A test file that reads every test file for a rule (such as tempLeaks: every mkdtemp is removed): it names no changed file, so it is
 * listed whenever the branch adds or changes a file under test/ (chat 1's case of 2026-12-10: B1736's go-live was refused by
 * tempLeaks). Its code walks the test folder: join(ROOT, 'test'), a walk of 'src', 'tools' and 'test', a testFiles( reader, or a
 * readdir or walk of HERE or TEST. On 2026-12-10 this found 8: compareWithMain, gitEnvGuard, goliveFiles, guardFiles, tempLeaks,
 * testApps, testOwner, and namedTests itself (its made-up files hold the same words: a few more files run, never fewer).
 */
export const READS_TESTS = /join\(\s*(?:ROOT|HERE|REPO|root)\s*,\s*'test'\s*\)|\[\s*'src',\s*'tools',\s*'test'|\btestFiles\(|\b(?:readdirSync|walk)\(\s*(?:HERE|TEST)\b/

/** A test file of the go-live's main run (tools/test.mjs: test/**\/*.test.mjs). PURE. */
export const isTestFile = (file) => /^test\/.+\.test\.mjs$/.test(file)

const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * From the changed files (repository paths) and the test files (a Map of path to text): `{ files, hubs, readers }`, the listed test
 * files sorted, each hub left out as `{ file, count }` in the order of `changed`, and the test files listed as READS_TESTS readers
 * (sorted; none when no file under test/ changed). PURE.
 */
export function namedTests({ changed, tests }) {
  const files = new Set()
  const hubs = []
  const readers = changed.some((file) => file.startsWith('test/')) ? [...tests].filter(([, text]) => READS_TESTS.test(text)).map(([test]) => test).sort() : []
  for (const test of readers) files.add(test)
  for (const file of changed) {
    if (isTestFile(file)) {
      if (tests.has(file)) files.add(file)
      continue
    }
    const pattern = new RegExp(`(^|[^A-Za-z0-9_$-])${escaped(path.posix.basename(file))}`)
    const namers = [...tests].filter(([, text]) => pattern.test(text)).map(([test]) => test)
    if (namers.length > HUB_MOST) hubs.push({ file, count: namers.length })
    else for (const test of namers) files.add(test)
  }
  return { files: [...files].sort(), hubs, readers }
}

/** The arguments of the run of `files` (node's, after its own path): this repository's tools/test.mjs, or null for none. PURE. */
export const runArgs = (files) => (files.length === 0 ? null : [path.join(import.meta.dirname, 'test.mjs'), ...files])

const gitOut = (cwd, ...args) => {
  const ran = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 })
  return ran.status === 0 ? ran.stdout : null
}

/** The test files of the checkout at `root`, as a Map of path to text. */
export function testsHere(root) {
  const tests = new Map()
  for (const entry of readdirSync(path.join(root, 'test'), { recursive: true })) {
    const file = `test/${String(entry).replace(/\\/g, '/')}`
    if (isTestFile(file)) tests.set(file, readFileSync(path.join(root, file), 'utf8'))
  }
  return tests
}

async function main(words) {
  const run = words.includes('--run')
  const at = words.indexOf('--base')
  const root = (gitOut(process.cwd(), 'rev-parse', '--show-toplevel') ?? '').trim()
  if (root === '') {
    console.error('tools/namedTests.mjs: not inside a git checkout')
    return 2
  }
  const base = at >= 0 ? words[at + 1] : (gitOut(root, 'merge-base', 'HEAD', 'origin/main') ?? gitOut(root, 'merge-base', 'HEAD', 'main') ?? '').trim()
  const diff = base ? gitOut(root, 'diff', '--name-only', base) : null
  const added = gitOut(root, 'ls-files', '--others', '--exclude-standard')
  if (!base || diff === null || added === null) {
    console.error(`tools/namedTests.mjs: no base to compare with (${base || 'no merge base with origin/main or main'}): pass --base <ref>`)
    return 2
  }
  const changed = [...new Set([...diff.split('\n'), ...added.split('\n')].map((file) => file.trim()).filter(Boolean))]
  const { files, hubs, readers } = namedTests({ changed, tests: testsHere(root) })
  console.error(`${files.length} named test files (${changed.length} changed files, base ${base.slice(0, 8)})`)
  if (readers.length > 0) console.error(`of them, read every test file (a file under test/ changed): ${readers.join(', ')}`)
  if (hubs.length > 0) console.error(`left out as hubs (named by more than ${HUB_MOST} test files): ${hubs.map(({ file, count }) => `${file} (${count})`).join(', ')}`)
  if (!run) {
    if (files.length > 0) console.log(files.join('\n'))
    return 0
  }
  const args = runArgs(files)
  if (args === null) {
    console.error('no named test files: nothing to run')
    return 0
  }
  return await new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd: root, stdio: 'inherit', windowsHide: true })
    child.on('error', (error) => {
      console.error(`tools/namedTests.mjs: tools/test.mjs did not start: ${error.message}`)
      resolve(1)
    })
    child.on('close', (code) => resolve(code ?? 1))
  })
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2))
