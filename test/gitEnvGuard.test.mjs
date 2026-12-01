// F125 (2026-12-01): a test that starts git with a GIT_DIR of another repository in its environment writes there. So every file of
// test/ that starts git has test/noGitEnv.mjs as its first import. What counts is a start, not the word: a call whose first argument
// is 'git', a shell line that starts with "git ", git named as the program of a runner, or src/carry/git.mjs's runner. It does not
// see git behind another program (PowerShell, a board): those take their environment from the test, so from the file that starts them.

import './noGitEnv.mjs'

import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const TEST = dirname(fileURLToPath(import.meta.url))
const HELPER = join(TEST, 'noGitEnv.mjs')
const STARTS = [
  /\(\s*(['"`])git\1\s*[,)]/, // execFile('git', ...), spawn("git"), a runner of its own: run('git', ...)
  /\bexec(?:Sync)?\(\s*['"`]git\s/, // a shell line
  /\b(?:program|executable|command|file)\s*[:=]\s*(['"`])git\1/, // a runner that is told its program
  /\bgitRunner\(/, // src/carry/git.mjs: git unless told otherwise
]

/** Without its comments (a whole line of `//`, a block): a mention is no start. */
const codeOf = text => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
export const startsGit = text => STARTS.some(start => start.test(codeOf(text)))
/** What the first import (or re-export) of `text` names, or null: imports run before all other code, in their order. */
export const firstImport = text => /^\s*(?:import|export)\b(?:[^'"`;]*?\bfrom)?\s*(['"])([^'"]+)\1/m.exec(codeOf(text))?.[2] ?? null

/** The files in `files` (`{ name, text, helper }`: helper as that file would name it) that start git without the helper first. */
export const withoutHelper = files => files.filter(({ text, helper }) => startsGit(text) && firstImport(text) !== helper).map(one => one.name)

const walk = dir => readdirSync(dir, { withFileTypes: true }).flatMap(one => (one.isDirectory() ? walk(join(dir, one.name)) : /\.m?js$/.test(one.name) ? [join(dir, one.name)] : []))
const helperFrom = file => {
  const way = relative(dirname(file), HELPER).replaceAll('\\', '/')
  return way.startsWith('.') ? way : `./${way}`
}

test('every file of test/ that starts git imports noGitEnv.mjs first', () => {
  const files = walk(TEST).filter(file => file !== HELPER).map(file => ({ name: relative(TEST, file).replaceAll('\\', '/'), text: readFileSync(file, 'utf8'), helper: helperFrom(file) }))
  const starting = files.filter(one => startsGit(one.text)).map(one => one.name)
  // The check finds something: the files of the incident are among them.
  for (const one of ['boardSelfBoard.test.mjs', 'landWorld.mjs', 'newProject.test.mjs', 'work/worktrees.test.mjs', 'work/worktreeSweep.test.mjs', 'carryGit.test.mjs']) assert.ok(starting.includes(one), `${one} starts git`)
  assert.deepEqual(withoutHelper(files), [], 'these files start git without `import \'.../noGitEnv.mjs\'` as their first import')
})

test('the check: each kind of start counts, a mention does not; only the helper as the first import will do', () => {
  for (const line of ["execFileSync('git', ['init'])", 'spawn("git")', "promisify(execFile)('git', args)", "await run('git', ['status'])", "execSync('git status')", 'exec(`git -C ${dir} log`)', "const runner = { program: 'git' }", "runner({ executable:'git', args })", 'const git = gitRunner({ env })', "spawn(\n  'git',\n  ['x'])"]) assert.equal(startsGit(line), true, line)
  for (const line of ["// execFileSync('git', ['init'])", "/** spawn('git') */", "test('git stays out of it', () => {})", "assert.deepEqual(asked[0], ['git', ['status']])", "const name = 'git'", "copy('.git')"]) assert.equal(startsGit(line), false, line)
  const start = "execFileSync('git', ['init'])\n"
  const file = text => [{ name: 'x', text, helper: './noGitEnv.mjs' }]
  assert.deepEqual(withoutHelper(file(`// about it\n\nimport './noGitEnv.mjs'\nimport test from 'node:test'\n${start}`)), [])
  assert.deepEqual(withoutHelper(file("import test from 'node:test'\n")), [], 'a file that starts no git needs none')
  for (const text of [`import test from 'node:test'\n${start}`, `import test from 'node:test'\nimport './noGitEnv.mjs'\n${start}`, `import {\n  a,\n} from './landWorld.mjs'\nimport './noGitEnv.mjs'\n${start}`, `export { a } from './a.mjs'\nimport './noGitEnv.mjs'\n${start}`, `// import './noGitEnv.mjs'\n${start}`, `import '../noGitEnv.mjs'\n${start}`, start]) assert.deepEqual(withoutHelper(file(text)), ['x'], text)
})
