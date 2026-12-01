// F125 (2026-12-01): a git that finds a GIT_DIR of another repository in its environment works there. src/gitEnv.mjs takes such
// variables out of the process that imports it, so every file that starts git imports it first. What counts is a start, not the
// word: a call whose first argument is 'git', a shell line that starts with "git ", and git named as the program of a runner. A
// call of one of the board's own runners (gitRunner, gitCall) needs nothing more: the file that has the runner clears first.
// - src, tools, the files at the top and the helpers of test/: their own first import. So also server.mjs and start-board.mjs,
//   which start no git by name, but the boards and all that those start. tools/one-at-a-time.mjs starts none; what it starts
//   is in test/gitEnv.test.mjs.
// - a test file: some import reaches it (an import runs before the test's own code, so before any git that code starts).
// - a PowerShell script (tools/*.ps1) that starts git: the line that takes them out, before anything else it does.
// It cannot see: a program name in a variable, git behind another program (a board, a script, PowerShell in a string), a dynamic
// import, code in a string, a program of fixtures/ (the made-up board of landWorld.mjs: its environment is the test's), a script
// elsewhere (.claude, a chat's own), or a process that sets such a variable after its imports.

import '../src/gitEnv.mjs' // first (F125)
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { GIT_PLACE } from '../src/gitEnv.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const CLEARS = join(ROOT, 'src', 'gitEnv.mjs')
const STARTS = [
  /\(\s*(['"`])git(?:\.exe)?\1\s*[,)]/, // execFile('git', ...), spawn("git"), a runner of its own: run('git', ...)
  /\bexec(?:Sync)?\(\s*['"`]git\s/, // a shell line
  /\b(?:program|executable|command|file)\s*[:=]\s*(['"`])git(?:\.exe)?\1/, // a runner that is told its program
]
/** The files that need it whatever they start. */
const ALWAYS = ['server.mjs', 'start-board.mjs']

/**
 * Without its comments: a mention is no start. Only whole lines of `//` (first) and blocks that start a line: a "/*" in a line
 * comment or a string (a path with stars) would hide all code up to the next block's end.
 */
const codeOf = text => text.replace(/^[ \t]*\/\/.*$/gm, '').replace(/^[ \t]*\/\*[\s\S]*?\*\//gm, '')
export const startsGit = text => STARTS.some(start => start.test(codeOf(text)))
const IMPORT = /^\s*(?:import|export)\b(?:[^'"`;()]*?\bfrom)?\s*(['"])([^'"]+)\1/gm
/** What the imports (and re-exports) of `text` name, in their order. */
export const importsOf = text => [...codeOf(text).matchAll(IMPORT)].map(one => one[2])

/** The line of a PowerShell script that takes them out, and whether a script that starts git has it before any other command. */
export const clearLine = `Get-ChildItem Env: | Where-Object { $_.Name -match '^(?:${GIT_PLACE.join('|')}|GIT_CONFIG_(?:KEY|VALUE)_\\d+)$' } | ForEach-Object { Remove-Item -LiteralPath "Env:\\$($_.Name)" }`
const psCode = text => text.replace(/<#[\s\S]*?#>/g, '').split(/\r?\n/).filter(line => !/^\s*(?:#|$)/.test(line))
export const psStartsGit = text => psCode(text).some(line => /(?:&|=|\||\(|^)\s*git(?:\.exe)?\s+[\w"'$-]/.test(line) || /\b(?:Invoke-\w+|Start-Process)\s+(?:-FilePath\s+)?['"]git(?:\.exe)?['"]/.test(line))
export const psClearsFirst = text => {
  const lines = psCode(text)
  // Before it only a param block, the script's own scope and its two settings.
  const params = lines[0] === 'param(' ? lines.indexOf(')') + 1 : 0
  const first = lines.slice(params).find(line => !/^& \{$|^\s*\$ErrorActionPreference = '\w+'$|^\s*Set-StrictMode -Version [\d.]+$/.test(line))
  return first?.trim() === clearLine
}

const walk = dir => readdirSync(dir, { withFileTypes: true }).flatMap(one => (one.isDirectory() ? (one.name === 'node_modules' ? [] : walk(join(dir, one.name))) : [join(dir, one.name)]))
const named = file => relative(ROOT, file).replaceAll('\\', '/')

/**
 * The files that start git and do not keep the rule. `files`: a Map of path to text; `clears`: the path of src/gitEnv.mjs. Only
 * `isTest` files may reach it through another import.
 */
export function breaking(files, clears, isTest = file => /\.test\.mjs$/.test(file)) {
  const next = (file, name) => (name.startsWith('.') ? resolve(dirname(file), name) : null)
  const reaches = file => {
    const seen = new Set([file])
    for (const one of seen) for (const name of importsOf(files.get(one) ?? '')) if (next(one, name) !== null) seen.add(next(one, name))
    return seen.has(clears)
  }
  return [...files].filter(([file, text]) => file !== clears && (startsGit(text) || ALWAYS.includes(named(file))) && !(isTest(file) ? reaches(file) : next(file, importsOf(text)[0] ?? '') === clears)).map(([file]) => file)
}

const scripts = [...['src', 'tools', 'test'].flatMap(dir => walk(join(ROOT, dir))), ...readdirSync(ROOT, { withFileTypes: true }).filter(one => one.isFile()).map(one => join(ROOT, one.name))]
const modules = new Map(scripts.filter(file => /\.m?js$/.test(file)).map(file => [resolve(file), readFileSync(file, 'utf8')]))

test('every file that starts git imports src/gitEnv.mjs first; a test file at least reaches it', () => {
  assert.ok(existsSync(CLEARS))
  assert.match(codeOf(readFileSync(CLEARS, 'utf8')), /^clearGitPlace\(\)$/m, 'an import clears the process')
  const starting = [...modules].filter(([, text]) => startsGit(text)).map(([file]) => named(file))
  // The check finds something: the board's own starts, the incident's tests and their helper.
  for (const one of ALWAYS) assert.ok(modules.has(resolve(ROOT, one)), one)
  for (const one of ['src/folders.mjs', 'src/goliveRunner.mjs', 'src/newProject.mjs', 'src/carry/git.mjs', 'src/work/worktrees.mjs', 'src/work/routing/integration.mjs', 'tools/remove-task-folder.mjs', 'tools/test.mjs', 'test/landWorld.mjs', 'test/boardSelfBoard.test.mjs', 'test/work/worktreeSweep.test.mjs']) assert.ok(starting.includes(one), `${one} starts git`)
  assert.deepEqual(breaking(modules, resolve(CLEARS)).map(named), [], "these start git without `import '.../src/gitEnv.mjs'` first (a test file: without reaching it)")
})

test('every PowerShell script that starts git takes the variables out before anything else', () => {
  const all = scripts.filter(file => /\.ps1$/.test(file) && named(file).startsWith('tools/'))
  const starting = all.filter(file => psStartsGit(readFileSync(file, 'utf8')))
  assert.deepEqual(starting.map(named).sort(), ['tools/install.ps1', 'tools/land.ps1'])
  assert.deepEqual(starting.filter(file => !psClearsFirst(readFileSync(file, 'utf8'))).map(named), [], clearLine)
})

test('the check: each kind of start counts, a mention does not; the order of imports and how a test may reach it', () => {
  for (const line of ["execFileSync('git', ['init'])", 'spawn("git")', "promisify(execFile)('git', args)", "await run('git', ['status'])", "execSync('git status')", 'exec(`git -C ${dir} log`)', "const runner = { program: 'git' }", "runner({ executable:'git', args })", "function runner({ program = 'git' } = {}) {}", "spawn(\n  'git',\n  ['x'])", "spawn('git.exe', [])"]) assert.equal(startsGit(line), true, line)
  for (const line of ["// execFileSync('git', ['init'])", "/** spawn('git') */", "test('git stays out of it', () => {})", "assert.deepEqual(asked[0], ['git', ['status']])", "const name = 'git'", "copy('.git')", 'const git = gitRunner()', '/**\n * execFile(\'git\', [])\n */']) assert.equal(startsGit(line), false, line)
  // A star path in a comment or a string hides nothing (both hid the rest of a file in the check's first form).
  for (const text of ["// all of src/*.mjs\nimport './a.mjs'\nspawn('git', [])\n/** x */", "const all = 'src/**'\nspawn('git', [])\n/** x */"]) assert.equal(startsGit(text), true, text)
  assert.deepEqual(importsOf("// all of src/*.mjs\nimport './a.mjs'\n/** x */\nimport './b.mjs'"), ['./a.mjs', './b.mjs'])
  assert.deepEqual(importsOf("// import 'x'\nimport './a.mjs' // first\nimport b, { c } from \"./b.mjs\"\nimport {\n  d,\n} from './d.mjs'\nexport { e } from './e.mjs'\nconst f = await import('./f.mjs')\n"), ['./a.mjs', './b.mjs', './d.mjs', './e.mjs'])

  const at = name => resolve(ROOT, name)
  const git = "\nexecFileSync('git', [])\n"
  const broken = files => breaking(new Map(Object.entries(files).map(([name, text]) => [at(name), text])), at('src/gitEnv.mjs')).map(named)
  const env = { 'src/gitEnv.mjs': 'clearGitPlace()' }
  assert.deepEqual(broken({ ...env, 'src/a.mjs': `import './gitEnv.mjs'\nimport 'node:fs'${git}`, 'tools/b.mjs': `import '../src/gitEnv.mjs'${git}`, 'src/no-git.mjs': "import 'node:fs'" }), [])
  assert.deepEqual(broken({ ...env, 'src/a.mjs': `import 'node:fs'\nimport './gitEnv.mjs'${git}` }), ['src/a.mjs'], 'not first')
  assert.deepEqual(broken({ ...env, 'src/a.mjs': `import './b.mjs'${git}`, 'src/b.mjs': "import './gitEnv.mjs'" }), ['src/a.mjs'], 'only through another file')
  assert.deepEqual(broken({ ...env, 'test/kit.mjs': `import 'node:fs'${git}` }), ['test/kit.mjs'], 'a helper')
  assert.deepEqual(broken({ ...env, 'test/work/a.test.mjs': `import 'node:fs'\nimport '../kit.mjs'${git}`, 'test/kit.mjs': "export { x } from '../src/b.mjs'", 'src/b.mjs': `import './gitEnv.mjs'${git}` }), [], 'a test reaches it')
  assert.deepEqual(broken({ ...env, 'test/work/a.test.mjs': `import 'node:fs'\n// import '../../src/gitEnv.mjs'\nawait import('../../src/gitEnv.mjs')${git}` }), ['test/work/a.test.mjs'], 'a comment or a dynamic import does not count')
  assert.deepEqual(broken({ ...env, 'server.mjs': "import './src/b.mjs'", 'src/b.mjs': `import './gitEnv.mjs'${git}` }), ['server.mjs'], 'always, and first')

  for (const line of ['& git clone --quiet $repo', '$out = git status', "Invoke-Native 'git' @('-C', $Dir)", 'Start-Process -FilePath "git.exe" -ArgumentList x', 'git -C $Dir log']) assert.equal(psStartsGit(line), true, line)
  for (const line of ['# git clone', "Test-Command 'git'", "Write-Line 'ok' 'git'", "'to bring it up to date: git -C folder pull'"]) assert.equal(psStartsGit(line), false, line)
  const script = (...lines) => lines.join('\r\n')
  assert.equal(psClearsFirst(script('# about', 'param(', '  [string]$Branch', ')', "$ErrorActionPreference = 'Stop'", 'Set-StrictMode -Version 2.0', '# F125', clearLine, 'function Go { git status }')), true)
  assert.equal(psClearsFirst(script('& {', "  $ErrorActionPreference = 'Stop'", `  ${clearLine}`, '  git status', '}')), true)
  assert.equal(psClearsFirst(script("$ErrorActionPreference = 'Stop'", '$head = git rev-parse HEAD', clearLine)), false, 'after a git')
  assert.equal(psClearsFirst(script('. $PSScriptRoot\\other.ps1', clearLine)), false, 'after another script')
  assert.equal(psClearsFirst(script('param(', '  [string]$Branch', ')', 'Get-Head', clearLine)), false, 'after a command behind the param block')
  assert.equal(psClearsFirst(script("$ErrorActionPreference = 'Stop'", clearLine.replace('GIT_DIR|', ''))), false, 'another list')
})
