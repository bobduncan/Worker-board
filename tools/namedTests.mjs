// Named tests (F154, chat 2, 2026-12-10; chat 1's review .claude/plans/review-f154-2026-12-10.md): the test files that reach a file this
// branch changed, for the builder's one queue run before a head goes to chat 1 (roles/worker.md: "ONE queue run").
//   node tools/namedTests.mjs [--base <ref>]          the list, one file per line (stdout), and a summary (stderr)
//   node tools/namedTests.mjs [--base <ref>] --run    runs that list with tools/test.mjs (inside the step's one queue run)
// Changed: what the go-live sees changed (src/goliveFiles.mjs changedFiles: since the branch left main, a rename as both paths), and
// what is not committed yet. A test file is listed when
// - it is a changed test file itself;
// - its text names a changed file by its path tail (tailOf: the shortest end of the path that no other file shares), at a word start;
// - it names a test helper (a .mjs/.js file under test/ or fixtures/ that is no test file) that names a changed file: one level;
// - it reads every test file (READS_TESTS) and a file under test/ changed;
// - for a changed file that none of these reach: it names the file's folder (two folders deep or more, no hub), as test/landWorld.mjs
//   names fixtures/land. A changed file that still no test reaches is said.
// A changed file that more than HUB_MOST test files name is a hub: its namers are left out (the go-live's full run covers them) and
// said, but for those that hold a rare word of its changed lines (RARE_MOST). Changes under mods/workers are said: the mod's own tests
// run in the plugin test kit (MODS.md). Why: of the 15 own-gate refusals from 2026-12-05 to 2026-12-10, 11 failed alone on a test that
// the builder had not run and that this tool lists (test/namedTests.test.mjs replays them).
import '../src/gitEnv.mjs' // first (F125)
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { changedFiles, pathsOf, testFiles } from '../src/goliveFiles.mjs'
import { ranDirectly } from '../src/startedDirectly.mjs' // B1689: the one started-directly rule

/**
 * The hub cutoff, in this one place. A changed file named by more test files than this is left out. On 2026-12-10 (by path tail)
 * that was 22 of the 614 other tracked files, each named by 61 to 271 of the 790 test files: src/work/migrate.mjs 271,
 * src/work/item.mjs 253, src/work/store.mjs 219, server.mjs 216, public/board.js 200, src/config.mjs 197, src/work/api.mjs 176,
 * fixtures/lines.mjs 145, src/state.mjs 112, src/work/read.mjs 109, test/withStore.mjs 101, down to public/index.html 61. The 15
 * replayed refusals' lists were 48 to 257 files (6% to 34% of the suite).
 */
export const HUB_MOST = 60

/**
 * A rare word: an identifier of six letters or more on a hub's changed lines that at most this many test files hold. A namer of the hub
 * that holds one is listed after all (chat 1's review, 5: it lists B1670's failing file for +0 to +66 files a refusal).
 */
export const RARE_MOST = 15

/** Words too plain to tell a test that reads the change from one that only imports the hub. */
const STOP = new Set(
  'const await async return function import export from true false null undefined assert equal deepEqual match ok throw new Error this that with what when keep text words state store config clock join path file files test tests readFile writeFile string number length slice index indexOf split filter push includes'.split(' '),
)

/**
 * A test file that reads every test file for a rule (such as tempLeaks: every mkdtemp is removed): it names no changed file, so it is
 * listed whenever the branch adds or changes a file under test/ (chat 1's case of 2026-12-10: B1736's go-live was refused by
 * tempLeaks). Its code walks the test folder: join(ROOT, 'test'), a walk of 'src', 'tools' and 'test', a testFiles( reader, or a
 * readdir or walk of HERE or TEST. On 2026-12-10 this found 8: compareWithMain, gitEnvGuard, goliveFiles, guardFiles, tempLeaks,
 * testApps, testOwner, and namedTests itself (its made-up files hold the same words: a few more files run, never fewer).
 */
export const READS_TESTS = /join\(\s*(?:ROOT|HERE|REPO|root)\s*,\s*'test'\s*\)|\[\s*'src',\s*'tools',\s*'test'|\btestFiles\(|\b(?:readdirSync|walk)\(\s*(?:HERE|TEST)\b/

const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** A character that continues a name: no word starts after it (chat 1's review, 2: "." too, or "test.mjs" is in every x.test.mjs). */
const NAME_CHAR = /[A-Za-z0-9_$.-]/
const WORD_CHAR = /[A-Za-z0-9_$]/
const endsAt = (paths, end) => paths.some((one) => one === end || one.endsWith(`/${end}`))

/** The shortest end of `file`, in whole folders, that no other of `paths` ends with; the whole path when there is none. PURE. */
export function tailOf(file, paths) {
  const others = paths.filter((one) => one !== file)
  const parts = file.split('/')
  for (let take = 1; take < parts.length; take += 1) {
    const end = parts.slice(-take).join('/')
    if (!endsAt(others, end)) return end
  }
  return file
}

/** The folder name right before `at` in `text` when a "/" comes there (`land` in "fixtures/land/server.mjs"), else null. */
const folderBefore = (text, at) => {
  if (text[at - 1] !== '/') return null
  let from = at - 1
  while (from > 0 && NAME_CHAR.test(text[from - 1])) from -= 1
  return text.slice(from, at - 1)
}

/**
 * Whether `text` (of the file `from`) names `file`: its tail at a word start that no folder before it turns into another file's path,
 * the tail's folders as separate quoted words (join(ROOT, 'src', 'work', 'view.mjs')), or its path from `from`'s folder ("./world.mjs").
 * PURE.
 */
export function namesFile(text, { file, tail, others, from }) {
  const own = (folder) => folder === null || folder === '.' || folder === '..' || !endsAt(others, `${folder}/${tail}`)
  for (let at = text.indexOf(tail); at >= 0; at = text.indexOf(tail, at + 1)) {
    if (at > 0 && NAME_CHAR.test(text[at - 1])) continue
    if (WORD_CHAR.test(text[at + tail.length] ?? '')) continue
    if (own(folderBefore(text, at))) return true
  }
  const parts = tail.split('/')
  if (parts.length > 1) {
    const quoted = new RegExp(`(['"\`])${parts.map(escaped).join(`['"\`]\\s*,\\s*['"\`]`)}['"\`]`, 'g')
    for (const found of text.matchAll(quoted)) {
      const before = /['"`]([A-Za-z0-9_$.-]+)['"`]\s*,\s*$/.exec(text.slice(Math.max(0, found.index - 200), found.index))
      if (own(before === null ? null : before[1])) return true
    }
  }
  let near = path.posix.relative(path.posix.dirname(from), file)
  if (!near.startsWith('.')) near = `./${near}`
  for (let at = text.indexOf(near); at >= 0; at = text.indexOf(near, at + 1)) {
    if (at > 0 && /[A-Za-z0-9_$./-]/.test(text[at - 1])) continue
    if (!WORD_CHAR.test(text[at + near.length] ?? '')) return true
  }
  return false
}

/** The identifiers of six letters or more in `text`, as a Set. PURE. */
const wordsOf = (text) => new Set(text.match(/[A-Za-z_$][A-Za-z0-9_$]{5,}/g) ?? [])

/** The words of the changed lines of a diff (its "+" and "-" lines, not its file headers) that are no STOP word. PURE. */
const changedWords = (diff) => {
  const words = new Set()
  for (const line of diff.split('\n')) {
    if (!/^[+-]/.test(line) || /^(\+\+\+|---) /.test(line)) continue
    for (const word of wordsOf(line.slice(1))) if (!STOP.has(word)) words.add(word)
  }
  return words
}

/**
 * From the changed files (repository paths) and the test folder (`tests` and `helpers`, Maps of path to text), every tracked path
 * (`tracked`, for the tails) and a file's changed lines (`lines`, a diff, for a hub's rare words): `{ files, hubs, readers, viaHelper,
 * byFolder, unnamed, mods }`. `files` the listed test files, sorted; `hubs` each hub as `{ file, count, kept }` in the order of `changed`, `kept` its namers
 * listed by a rare word; `readers` the READS_TESTS files listed (none when no file under test/ changed); `viaHelper` the files listed
 * only through a helper; `byFolder` those listed only by the folder of a changed file no test reaches; `unnamed` the changed files
 * that no rule reaches (no hub), in the order of `changed`; `mods` whether a file under mods/workers changed. PURE.
 */
export function namedTests({ changed, tests, helpers = new Map(), tracked = [], lines = () => '' }) {
  const paths = [...new Set([...tracked, ...changed, ...tests.keys(), ...helpers.keys()])]
  const files = new Set()
  const direct = new Set()
  const hubs = []
  const viaHelper = new Set()
  const readers = changed.some((file) => file.startsWith('test/')) ? [...tests].filter(([, text]) => READS_TESTS.test(text)).map(([test]) => test).sort() : []
  for (const test of readers) direct.add(test)
  const namersIn = (map, file) => {
    const others = paths.filter((one) => one !== file)
    const tail = tailOf(file, paths)
    return [...map].filter(([from, text]) => from !== file && namesFile(text, { file, tail, others, from })).map(([from]) => from)
  }
  // The tests that name `name` (a file, or a folder: `asFolder`), and `through()`: those that name a helper that does, one level; a hub
  // helper is not followed. A helper's users are read once.
  const usersOf = new Map()
  const reaching = (name, asFolder) => {
    const tail = asFolder ? name : tailOf(name, paths)
    const others = asFolder ? [] : paths.filter((one) => one !== name)
    const naming = (map) => [...map].filter(([from, text]) => from !== name && namesFile(text, { file: name, tail, others, from })).map(([from]) => from)
    const through = () => {
      const found = new Set()
      for (const helper of naming(helpers)) {
        if (!usersOf.has(helper)) usersOf.set(helper, namersIn(tests, helper))
        const users = usersOf.get(helper)
        if (users.length <= HUB_MOST) for (const test of users) found.add(test)
      }
      return found
    }
    return { namers: naming(tests), through }
  }
  const byFolder = new Set()
  const unnamed = []
  let testWords = null
  for (const file of changed) {
    if (tests.has(file)) direct.add(file)
    const { namers, through: helped } = reaching(file, false)
    if (namers.length <= HUB_MOST) {
      const through = helped()
      for (const test of namers) direct.add(test)
      for (const test of through) viaHelper.add(test)
      if (namers.length > 0 || through.size > 0 || tests.has(file)) continue
      // No test reaches it (chat 1's delta check, 2: test/landWorld.mjs builds fixtures/land's paths from the folder): the tests that
      // name its folder, two folders deep or more and no hub; else it is said.
      const folder = path.posix.dirname(file)
      const inFolder = folder.split('/').length < 2 ? null : reaching(folder, true)
      const found = inFolder === null ? [] : [...new Set([...inFolder.namers, ...inFolder.through()])]
      if (found.length === 0 || found.length > HUB_MOST) unnamed.push(file)
      else for (const test of found) byFolder.add(test)
      continue
    }
    testWords ??= new Map([...tests].map(([test, text]) => [test, wordsOf(text)]))
    const rare = [...changedWords(lines(file))].filter((word) => {
      let holders = 0
      for (const words of testWords.values()) if (words.has(word) && (holders += 1) > RARE_MOST) return false
      return holders > 0
    })
    const kept = namers.filter((test) => rare.some((word) => testWords.get(test).has(word))).sort()
    for (const test of kept) direct.add(test)
    hubs.push({ file, count: namers.length, kept })
  }
  for (const test of [...direct, ...viaHelper, ...byFolder]) files.add(test)
  return {
    files: [...files].sort(),
    hubs,
    readers,
    viaHelper: [...viaHelper].filter((test) => !direct.has(test)).sort(),
    byFolder: [...byFolder].filter((test) => !direct.has(test) && !viaHelper.has(test)).sort(),
    unnamed,
    mods: changed.some((file) => file.startsWith('mods/workers/')),
  }
}

/** The arguments of the run of `files` (node's, after its own path): this repository's tools/test.mjs, or null for none. PURE. */
export const runArgs = (files) => (files.length === 0 ? null : [path.join(import.meta.dirname, 'test.mjs'), ...files])

const gitOut = (cwd, ...args) => {
  const ran = spawnSync('git', ['-C', cwd, '-c', 'core.quotepath=off', ...args], { encoding: 'utf8', windowsHide: true, maxBuffer: 256 * 1024 * 1024 })
  return ran.status === 0 ? ran.stdout : null
}

/** The test files of the checkout at `root` (src/goliveFiles.mjs testFiles), as a Map of path to text. */
export function testsHere(root) {
  return new Map(testFiles(root).map((file) => [file, readFileSync(path.join(root, file), 'utf8')]))
}

/**
 * The test helpers of the checkout at `root`: the .mjs, .js and .cjs files under test/ and fixtures/ that are no test file of test/
 * (chat 1's delta check, 1: fixtures/demo.mjs is one), as a Map of path to text.
 */
export function helpersHere(root) {
  const helpers = new Map()
  for (const top of ['test', 'fixtures']) {
    if (!existsSync(path.join(root, top))) continue
    for (const entry of readdirSync(path.join(root, top), { recursive: true })) {
      const file = `${top}/${String(entry).replace(/\\/g, '/')}`
      if (/\.(mjs|js|cjs)$/.test(file) && !(top === 'test' && file.endsWith('.test.mjs'))) helpers.set(file, readFileSync(path.join(root, file), 'utf8'))
    }
  }
  return helpers
}

async function main(words) {
  const run = words.includes('--run')
  const at = words.indexOf('--base')
  const root = (gitOut(process.cwd(), 'rev-parse', '--show-toplevel') ?? '').trim()
  if (root === '') {
    console.error('tools/namedTests.mjs: not inside a git checkout')
    return 2
  }
  // The go-live's own rule for what changed; `range` is the one it compared ("<base>...HEAD"), for a hub's changed lines.
  let range = null
  const committed = changedFiles((args) => {
    const out = gitOut(root, ...args)
    if (out !== null) range = args.at(-1)
    return out
  }, ...(at >= 0 ? [[words[at + 1]]] : []))
  const open = gitOut(root, 'diff', '--name-only', '--no-renames', 'HEAD')
  const added = gitOut(root, 'ls-files', '--others', '--exclude-standard')
  const notCommitted = open === null || added === null ? null : pathsOf(`${open}\n${added}`)
  if (committed === null || notCommitted === null) {
    console.error(`tools/namedTests.mjs: cannot tell what this branch changed (${committed === null ? `no base to compare with${at >= 0 ? `: ${words[at + 1]}` : ''}: pass --base <ref>` : 'a path git puts in quotes'})`)
    return 2
  }
  const changed = [...new Set([...committed, ...notCommitted])]
  const tracked = (gitOut(root, 'ls-files') ?? '').split('\n').filter(Boolean)
  const lines = (file) => `${gitOut(root, 'diff', '-U0', '--no-renames', range, '--', file) ?? ''}${gitOut(root, 'diff', '-U0', '--no-renames', 'HEAD', '--', file) ?? ''}`
  const { files, hubs, readers, viaHelper, byFolder, unnamed, mods } = namedTests({ changed, tests: testsHere(root), helpers: helpersHere(root), tracked, lines })
  const base = range.replace(/\.\.\.HEAD$/, '')
  console.error(`${files.length} named test files (${changed.length} changed files, base ${/^[0-9a-f]{40}$/.test(base) ? base.slice(0, 8) : base})`)
  if (readers.length > 0) console.error(`of them, read every test file (a file under test/ changed): ${readers.join(', ')}`)
  if (viaHelper.length > 0) console.error(`of them, through a test helper only: ${viaHelper.join(', ')}`)
  if (byFolder.length > 0) console.error(`of them, by the folder of a changed file no test names: ${byFolder.join(', ')}`)
  if (unnamed.length > 0) console.error(`no test names these changed files (pick their tests by hand, or the go-live's full run has them): ${unnamed.join(', ')}`)
  if (hubs.length > 0) console.error(`left out as hubs (named by more than ${HUB_MOST} test files; the go-live's full run has them): ${hubs.map(({ file, count, kept }) => `${file} (${count}${kept.length > 0 ? `, ${kept.length} kept by a rare changed word` : ''})`).join(', ')}`)
  if (mods) console.error('mods/workers changed: its own tests (mods/workers/hooks/*.test.ts) run in the plugin test kit, not here (MODS.md)')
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

if (ranDirectly(import.meta)) process.exitCode = await main(process.argv.slice(2))
