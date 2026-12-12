// One check of all tests for every go-live (2026-11-30, the person: "Yes, one check"; their rule: "the point of tests is to run them
// all quickly and stably"). land.ps1's gate (tools/test.mjs --gate) runs every test file. It replaced the light check (S9), which
// left out 0-11 of about 663 files, and the separate full run, which ran nearly all of them again. The one exception is LAND_TEST, which
// only tests the go-live code: it runs here when the branch changes one of LAND_GLOBS (also when git cannot tell what changed). Its
// daily run goes by itself, after the rest (src/goliveDaily.mjs).

import { readdirSync } from 'node:fs'
import path from 'node:path'

/**
 * What runs or judges the tests of a go-live, with every module these load (test/compareWithMain.test.mjs follows their imports).
 * package.json has the go-live's command (its `test` script), and test/guard-files.json says which tests are guards. A change that
 * touches one of these excuses no test in its go-live (src/compareWithMain.mjs neverCompared: F39's broken test runner is why), and
 * its go-live runs LAND_TEST.
 */
export const RUNNER_FILES = [
  'package.json', 'test/guard-files.json', 'tools/land.ps1', 'tools/landing.mjs', 'src/landing.mjs', 'tools/test.mjs',
  'tools/openFilesReporter.mjs', 'tools/one-at-a-time.mjs', 'src/goliveFiles.mjs', 'src/testEvents.mjs', 'src/failureMark.mjs', 'src/compareWithMain.mjs',
  'src/awakeClock.mjs', 'src/pcSpeed.mjs', 'src/guardFiles.mjs', 'src/runStop.mjs', 'src/goliveDaily.mjs', 'src/branchKey.mjs', 'src/gitEnv.mjs',
  'tools/orderedRun.mjs', 'src/testOrder.mjs', 'src/heavyRoot.mjs', 'src/fencePriority.mjs', 'src/sleepPool.mjs',
  // F149: the preload runTests gives each test file's process.
  'tools/fileTemp.mjs',
  // B1791: landing.mjs gate-limit reads the PC's level with src/cpu.mjs, and what that loads.
  'src/cpu.mjs', 'src/spawnThread.mjs', 'src/psText.mjs', 'src/write.mjs', 'src/callTrace.mjs',
  // B1833: branchKey asks the one no-branch rule.
  'src/work/noBranch.mjs',
  // B1689: tools/landing.mjs asks the one started-directly rule; land.ps1 copies it aside with landing.mjs.
  'src/startedDirectly.mjs',
]
/** The one test file that not every go-live runs, and the files that could make it fail (its own always counts). */
export const LAND_TEST = 'test/landScriptFull.test.mjs'
export const LAND_GLOBS = [
  ...RUNNER_FILES, 'fixtures/land/**', 'test/landWorld.mjs', 'test/runTree.mjs', 'tools/remove-task-folder.mjs', 'src/goliveExcused.mjs',
]
/**
 * A glob as a regular expression over a path with "/": `**` any folders (also none), `*` within one folder, `?` one character. PURE.
 */
export function globToRegExp(glob) {
  let out = ''
  for (let i = 0; i < glob.length; i += 1) {
    const char = glob[i]
    if (char === '*' && glob[i + 1] === '*') {
      i += 1
      if (glob[i + 1] === '/') {
        i += 1
        out += '(?:.*/)?'
      } else out += '.*'
    } else if (char === '*') out += '[^/]*'
    else if (char === '?') out += '[^/]'
    else out += char.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${out}$`, 'i')
}

/** A path as git and the globs write it: "/" between folders, no "./" in front. PURE. */
export const asRepoPath = file => String(file).replace(/\\/g, '/').replace(/^\.\//, '')

/**
 * Why a go-live runs LAND_TEST, or null when it leaves it out: `the change could not be read` (`changed` null), the first changed path
 * that its globs match (`<path> changed`). PURE.
 */
export function landTestWhy({ changed }) {
  if (changed === null) return 'the change could not be read'
  const guards = [LAND_TEST, ...LAND_GLOBS].map(globToRegExp)
  const hit = changed.map(asRepoPath).find(one => guards.some(re => re.test(one)))
  return hit === undefined ? null : `${hit} changed`
}

/**
 * A go-live's test files from `all` (repository paths), and the log's line on LAND_TEST: `{ files, why, lines }`,
 * `why` as landTestWhy. PURE.
 */
export function goliveFiles({ all, changed }) {
  const why = landTestWhy({ changed })
  const files = all.filter(file => file !== LAND_TEST || why !== null)
  const lines = [`go-live check: ${files.length} of ${all.length} test files`]
  if (all.includes(LAND_TEST)) lines.push(why === null ? `go-live check: leaves out ${LAND_TEST} (it only tests the go-live code, which did not change)` : `go-live check: runs ${LAND_TEST} (${why})`)
  return { files, why, lines }
}

/** Every test file under `root`'s test folder (`*.test.mjs`), as repository paths, sorted. */
export function testFiles(root) {
  const found = []
  const walk = (dir) => {
    for (const entry of readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = `${dir}/${entry.name}`
      if (entry.isDirectory()) walk(rel)
      else if (entry.name.endsWith('.test.mjs')) found.push(rel)
    }
  }
  walk('test')
  return found.sort()
}

/**
 * The paths `git diff --name-only` printed, one a line. null when git put one in quotes: land.ps1 and changedFiles turn those off for
 * other letters (core.quotepath), so the name has a special character, and nobody can tell which file it is. PURE.
 */
export function pathsOf(text) {
  const paths = text.split('\n').map(line => line.trim()).filter(Boolean)
  return paths.some(one => one.startsWith('"')) ? null : paths
}

/**
 * The files a go-live's change touches: what the branch changed since it left main (`git diff --name-only --no-renames <base>...HEAD`,
 * the base main's head, else origin/main; a renamed file names its old path and its new one). null when git, or its answer, cannot tell.
 * `git` runs git in the worktree (stdout, or null when it fails).
 */
export function changedFiles(git, bases = ['refs/heads/main', 'origin/main']) {
  for (const base of bases) {
    const out = git(['-c', 'core.quotepath=off', 'diff', '--name-only', '--no-renames', `${base}...HEAD`])
    if (out !== null) return pathsOf(out)
  }
  return null
}
