// S9 (the PC plan, the person's choice of 2026-11-25 21:2x): the light check with every go-live. land.ps1's gate leaves out the
// slowest test files (test/slow-files.json: every file over 60 s in the gates of 11-25, board-starting ones too), except a slow file
// whose area the change touches, by honest globs per file, or that a red big run put on probation. The big suite (tools/big-suite.mjs)
// runs every file when the PC is idle, at least every 4 hours and once each night.
// F90 (2026-11-30, part of F95): a light-check tool with the same code as before counts as unchanged. B1593's three-line header
// comment in tools/one-at-a-time.mjs made its gate run every slow file, and it passed the 60-minute clock.

import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import * as nodeModule from 'node:module'
import path from 'node:path'

/** The list of slow test files with their globs, beside the tests. */
export const SLOW_FILES = 'test/slow-files.json'
/**
 * The light check's own files: a change to one of them runs every slow file (a branch never judges itself by a list it changed).
 * F90: a tool with the same code as before is no change (sameCodeFiles).
 */
export const LIGHT_CHECK_FILES = [SLOW_FILES, 'src/lightCheck.mjs', 'tools/test.mjs', 'src/bigSuite.mjs', 'src/awakeClock.mjs', 'tools/one-at-a-time.mjs']
/** A file on probation leaves it after this many green big runs in a row (chat 1, 2026-11-25: "until 2 green big runs in a row"). */
export const PROBATION_GREENS = 2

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

/** The globs that guard a slow file: its own path, its globs, `@board` for the board's own (the list's `board`). PURE. */
export function guardsOf(spec, file) {
  const own = spec.files?.[file] ?? []
  return [file, ...own.flatMap(glob => (glob === '@board' ? spec.board ?? [] : [glob]))]
}

/**
 * F90: the code of an .mjs file's text without its comments and the space around it, as Node's own parser prints it, so two texts
 * with the same code differ only in those. It repairs some syntax errors (a missing `;` in a for header): loadsAsModule finds those.
 * null when it is not sure: another syntax error, anything read as a type (`f(a < b, c > (d))`
 * reads as one call: strip mode then changes the text), or a Node without this parser.
 */
export function codeOf(text, strip = nodeModule.stripTypeScriptTypes) {
  // It says it is experimental once a process: no line for a gate's log.
  const warn = process.emitWarning
  process.emitWarning = () => {}
  try {
    return strip(text, { mode: 'strip' }) === text ? strip(text, { mode: 'transform' }) : null
  } catch {
    return null
  } finally {
    process.emitWarning = warn
  }
}

/** F90 (chat 1's review): whether Node itself takes a text as a module (`node --check`, the text on stdin); false when that cannot run. */
export function loadsAsModule(text, run = spawnSync) {
  const { NODE_TEST_CONTEXT: _context, ...env } = process.env
  return run(process.execPath, ['--check', '--input-type=module', '-'], { input: text, stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true, timeout: 30_000, env }).status === 0
}

/**
 * F90: the light check's own tools among `changed` whose code the change left as it was (codeOf; chat 1, 2026-11-30: the code is
 * compared, not the text, so any comment or space around it may change): a file of LIGHT_CHECK_FILES that is an .mjs file and stands
 * on both sides, where Node takes both texts as a module (`loads`). `before(file)` and `after(file)` give its text there (null when
 * it is not there). When it is not sure, the file counts as changed, and every slow file runs.
 */
export function sameCodeFiles({ changed, before, after, loads = loadsAsModule }) {
  return (changed ?? []).filter((file) => {
    const name = asRepoPath(file)
    if (!name.endsWith('.mjs') || !LIGHT_CHECK_FILES.includes(name)) return false
    const [old, now] = [before(name), after(name)]
    if (old === null || now === null) return false
    if (!loads(old) || !loads(now)) return false
    const code = codeOf(old)
    return code !== null && code === codeOf(now)
  })
}

/**
 * Which slow files the light check still runs, each with why: `area` (the change touches one of its globs: the first path it
 * matched) or `probation` (a red big run put it there and it has not had its green runs since). `changed` is the change's files;
 * `null` when they could not be read, and then every slow file runs. PURE.
 */
export function slowFilesToRun({ spec, changed, probation = {} }) {
  const runs = []
  // Core review: a change to the light check itself (its list, its choice, the test runner) runs every slow file.
  const itself = changed === null ? undefined : changed.map(asRepoPath).find(one => LIGHT_CHECK_FILES.some(own => own.toLowerCase() === one.toLowerCase()))
  for (const file of Object.keys(spec.files ?? {})) {
    if (changed === null) {
      runs.push({ file, why: 'the change could not be read' })
      continue
    }
    if (itself !== undefined) {
      runs.push({ file, why: `the light check itself changed: ${itself}` })
      continue
    }
    const guards = guardsOf(spec, file).map(globToRegExp)
    const hit = changed.map(asRepoPath).find(one => guards.some(re => re.test(one)))
    if (hit !== undefined) runs.push({ file, why: `area: ${hit}` })
    else if (probation[file] !== undefined) runs.push({ file, why: 'probation' })
  }
  return runs
}

/**
 * The files of the light check: every test file but the slow ones that do not run (`all` the test files, as repository paths).
 * `{ files, runs, left }`: what runs, the slow files that run with why, the slow files left out. The slow files that run go first, in
 * the list's order (longest first: node --test starts files in the order given, so the long ones do not end the run alone). PURE.
 */
export function lightFiles({ all, spec, changed, probation = {} }) {
  const runs = slowFilesToRun({ spec, changed, probation })
  const slow = new Set(Object.keys(spec.files ?? {}))
  const running = new Set(runs.map(one => one.file))
  const left = [...slow].filter(file => !running.has(file)).sort()
  const first = runs.map(one => one.file).filter(file => all.includes(file))
  return { files: [...first, ...all.filter(file => !slow.has(file))], runs, left }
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

/** The list of slow files in `root` (test/slow-files.json); null when it cannot be read (then nothing is left out). */
export function readSlowFiles(root) {
  try {
    const spec = JSON.parse(readFileSync(path.join(root, SLOW_FILES), 'utf8'))
    return spec && typeof spec.files === 'object' ? spec : null
  } catch {
    return null
  }
}

/**
 * The files a light check's change touches: what the branch changed since it left main (`git diff --name-only --no-renames <base>...HEAD`,
 * the base main's head, else origin/main; a renamed file names its old path and its new one). null when git cannot tell, and then every
 * slow file runs. `git` runs git in `root`.
 */
export function changedFiles(git, bases = ['refs/heads/main', 'origin/main']) {
  for (const base of bases) {
    const out = git(['diff', '--name-only', '--no-renames', `${base}...HEAD`])
    if (out !== null) return out.split('\n').map(line => line.trim()).filter(Boolean)
  }
  return null
}

/**
 * F90: what the change is measured from, as changedFiles reads it: where the branch left the first base git knows; null when git
 * cannot tell.
 */
export function changeBase(git, bases = ['refs/heads/main', 'origin/main']) {
  for (const base of bases) {
    const out = git(['merge-base', base, 'HEAD'])
    if (out !== null && out.trim() !== '') return out.trim()
  }
  return null
}

/**
 * The light check's lines for the log: how many files run, the light-check tools that count as unchanged (`same`, F90), the slow
 * files that run and why, how many the big suite keeps. PURE.
 */
export function lightLines({ all, picked, same = [] }) {
  const lines = [`light check: ${picked.files.length} of ${all.length} test files; ${picked.left.length} slow file(s) left to the big suite`]
  for (const file of same) lines.push(`light check: ${file} counts as unchanged (only comments or the space around its code changed)`)
  for (const one of picked.runs) lines.push(`light check: runs ${one.file} (${one.why})`)
  return lines
}
