// F131 (2026-12-01): a long `yield:` job that keeps its results. A go-live stops such a run, and its command starts over; with this its
// script starts over too, but the pieces that had ended are kept. A job is its own small script:
//   import { answerOf, caught, runPieces } from '<board>/tools/pieces.mjs'
//   // No output for 2 minutes (longer than its slowest test file takes): tools/test.mjs ends its whole process tree, and that is no answer.
//   const env = { ...process.env, TEST_STALL_MS: '120000' }
//   const tests = () => answerOf(spawnSync(process.execPath, ['tools/test.mjs', 'test/a.test.mjs'], { cwd: folder, env, encoding: 'utf8', windowsHide: true, maxBuffer: Infinity }), { cwd: folder })
//   const { code } = await runPieces({ folder, results, script: import.meta.filename, control: tests,
//     pieces: [{ name: 'no check', changes: [{ file: 'src/a.mjs', from: 'if (a)', to: 'if (true)' }], run: () => caught(tests()) }] })
//   process.exitCode = code
// folder: the worktree (its top); results: a folder outside it, on the same drive, of this job alone; script: its file, or a list with each
// other file it reads. A piece that must make a test fail (a mutant) uses caught(), never `ok: !got.ok`: that counts a test file that cannot load
// (a typing error) as a catch, and names no case. caught() is right only when a case failed by an assertion (or by its own named time limit) and
// its words name that case (with an async tests(): `caught(await tests())`, a promise is refused); answerOf gives no answer for a green run in which no case ran (a --test-name-pattern that no case has, or an empty describe() beside only skipped or todo cases: node's own pass and fail count 0; give it `{ cwd: folder }` so that the file is known by its path). Known limit: a case whose name has no space and ends like a file's path (`a.mjs`), or is the very name of a file in the folder the tests ran in ('package.json'), is read as a file: such a run has no answer (safe). A piece's run (and the control) gives `{ answer, ok, text, limit }`: whether it has an answer at all, whether that is
// right, its words, and whether a test's own time limit gave it (answerOf says when; never that of a subtest of a test()). Anything else, also an
// error, is no answer.
// - A result is saved only with an answer, whole (a new file, moved into place), and counts only for exactly the same commit, script texts,
//   list of pieces (names and changes, in their order) and version of the rule for what an answer is (ANSWER_RULE, B1806: the text of its
//   parts in this file and src/landing.mjs, and of what they call; a change elsewhere in the two files keeps the results), in a clean
//   worktree. Otherwise its piece runs again, and it says why.
// - B1806: under a `yield:` run of the board's tools/one-at-a-time.mjs, started as `node <script>`, it tells the queue each result it saved,
//   and gives way between two pieces when the queue asks: roles/protocol.md, the row "`<lock>.pieces-<pid>-<turn>`". One job per run.
// - The control runs first at every start, on the unchanged files. Unless it is right, nothing counts and nothing else runs.
// - `changes` are made before a piece runs and put back after it, to the byte. What a killed start left is put back first, only if the
//   commit is the same and every file is exactly as it was or as that start changed it; else it is left alone and nothing runs. With such
//   pieces a worktree that is not clean is refused; without them the job runs, but keeps and saves nothing.
// - A start after a kill has loaded its modules before it can put anything back. So with such pieces this file may not be in that worktree
//   (use the board's own), nor may a piece change a file in `script`: both are refused. Name each module of the worktree that the script imports.
//   A go-live lets jobs start again before it moves the board's checkout, so a job is refused when one of those two files changed after it began.
// - Commit, worktree, script and the files that pieces change must be as at the start, before each piece and before its result is saved. If
//   not, the job stops there. When putting back after a piece fails, it ends with an error, and the note of the changes stays for the next start.
// - Two starts at once in one worktree, or with one results folder: the second one stops. Windows frees the lock (a named pipe) by itself.
// It does not: queue itself, stop a piece that hangs, see what else a piece depends on (node, node_modules, the PC, other files), or put
// back what a piece itself writes. A piece's run must end its WHOLE PROCESS TREE itself when it hits a limit, or what it started may
// change the worktree during the next piece. spawnSync's timeout and maxBuffer end only the first process (tools/test.mjs, not the
// tests), so they are no limit for it. TEST_STALL_MS is; TEST_TIMEOUT_MS is not: it only fails a test, whose file may stay open.

import '../src/gitEnv.mjs' // first (F125)
import { execFile } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { appendFileSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { basename, join, relative, resolve } from 'node:path'
import { setTimeout as nap } from 'node:timers/promises'
import { promisify } from 'node:util'

import { failuresOf, gatePassed, stripAnsi } from '../src/landing.mjs'

const hash = text => createHash('sha256').update(text).digest('hex')
/** The files that hold the rule for what an answer is. src/landing.mjs imports only node's own modules; another import there must be added here as well (a test says when). */
const RULES = [import.meta.filename, join(import.meta.dirname, '..', 'src', 'landing.mjs')]
/** Where the rule starts in each of RULES: what an answer is (answerOf, caught, resultOf), how a saved one is read, and the gate's own rule. */
const RULE_ROOTS = [['answerOf', 'caught', 'resultOf', 'savedResult'], ['gatePassed', 'failuresOf', 'stripAnsi']]

/** B1806: where a top-level declaration, an import or an export starts (a comment is no such place: it may stand inside a body). */
const TOP = /^(?:export\s|export\{|import\s|import\{|async\s+function|function|const\s|let\s|var\s|class\s)/
/** A comment line, or an empty one: what the end of a part loses (the comment above the next declaration). */
const COMMENT = /^\s*(?:\/\/|\/\*|\*|$)/

/** Whether the first line of a `const`, `let` or `var` declaration names more than one (`let a, b`, `const a = 1, b = 2`): a comma at depth 0. */
function namesSeveral(line) {
  let depth = 0
  let quote = null
  for (let n = 0; n < line.length; n += 1) {
    const char = line[n]
    if (quote !== null) {
      if (char === '\\') n += 1
      else if (char === quote) quote = null
    } else if (`'"\``.includes(char)) quote = char
    else if (line.startsWith('//', n)) return false
    else if ('([{'.includes(char)) depth += 1
    else if (')]}'.includes(char)) depth -= 1
    else if (char === ',' && depth === 0) return true
  }
  return false
}

/**
 * B1806: the top-level declarations of a module's text, `name` → its text: from its first line to the next declaration, import or export, less
 * the comment lines at its end (the comment above the next one). A comment at the line's start inside a body stays in it. Throws on a declaration
 * whose name it cannot read (`const { a } = ...`) or that names several: a part of the rule could hide there. (Exported for its tests.)
 */
export function declarationsOf(text) {
  const found = new Map()
  let [name, lines] = [null, []]
  const close = () => {
    while (lines.length > 0 && COMMENT.test(lines.at(-1))) lines.pop()
    if (name !== null) found.set(name, lines.join('\n'))
  }
  for (const line of text.split(/\r?\n/)) {
    if (TOP.test(line)) {
      close()
      const declares = /^(?:export\s+(?:default\s+)?)?(?:async\s+)?(function\*?|const|let|var|class)\b/.exec(line)?.[1]
      name = declares === undefined ? null : /^(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:function\*?\s*|(?:const|let|var|class)\s+)([A-Za-z_$][\w$]*)(?![\w$])/.exec(line)?.[1] ?? null
      if (declares !== undefined && name === null) throw new Error(`a top-level declaration whose name cannot be read: ${line.trim()}`)
      if (['const', 'let', 'var'].includes(declares) && namesSeveral(line.replace(/^.*?\b(?:const|let|var)\s+/, ''))) throw new Error(`a top-level declaration that names several: ${line.trim()}`)
      lines = []
    }
    if (name !== null) lines.push(line)
  }
  close()
  return found
}

/** B1806: a module's imports, `local name` → `{ from, as }` (the specifier, and whether it is renamed, a default or a namespace). */
function importsOf(text) {
  const found = new Map()
  for (const [, what, from] of text.matchAll(/^import\s+([^'"]*?)\s+from\s+['"]([^'"]+)['"]/gm)) {
    const named = /\{([^}]*)\}/.exec(what)?.[1] ?? ''
    for (const one of named.split(',').map(part => part.trim()).filter(Boolean)) {
      const [, imported, local] = /^([\w$]+)(?:\s+as\s+([\w$]+))?$/.exec(one) ?? [null, one, null]
      found.set(local ?? imported, { from, as: local != null && local !== imported })
    }
    for (const local of what.replace(/\{[^}]*\}/, '').split(',').map(part => part.replace(/^\*\s+as\s+/, '').trim()).filter(Boolean)) found.set(local, { from, as: true })
  }
  return found
}

/**
 * B1806: the parts of the rule for what an answer is, `[file, name, text]`: each root, and each declaration whose name stands in the text of one
 * already in (its own file first, else the other of RULES), so a helper a part calls is in it by itself. Throws on a word of a part that is
 * imported from a module outside RULES (node's own aside), or renamed by its import: such a part of the rule would not be followed. (Exported
 * for its tests.)
 */
export function ruleParts(files = RULES, roots = RULE_ROOTS) {
  const modules = files.map(file => {
    const text = readFileSync(file, 'utf8')
    return { file: basename(file), path: file, parts: declarationsOf(text), imports: importsOf(text) }
  })
  const todo = roots.flatMap((names, n) => names.map(name => [modules[n], name]))
  const taken = new Map()
  while (todo.length > 0) {
    const [module, name] = todo.shift()
    const key = `${module.file} ${name}`
    if (taken.has(key)) continue
    const text = module.parts.get(name)
    if (text === undefined) throw new Error(`the rule's part ${name} is not in ${module.file}`)
    taken.set(key, [module.file, name, text])
    for (const word of new Set(text.match(/[A-Za-z_$][\w$]*/g))) {
      const imported = module.parts.has(word) ? undefined : module.imports.get(word)
      if (imported !== undefined && !imported.from.startsWith('node:')) {
        const inRules = files.some(one => resolve(one) === resolve(module.path, '..', imported.from))
        if (!inRules || imported.as) throw new Error(`${module.file}: ${name} uses ${word}, imported ${imported.as ? 'under another name ' : ''}from ${imported.from}: the rule's key cannot follow it`)
      }
      const home = [module, ...modules.filter(one => one !== module)].find(one => one.parts.has(word))
      if (home !== undefined && !(home === module && word === name)) todo.push([home, word])
    }
  }
  return [...taken.values()].sort(([a, b], [c, d]) => (a === c ? (b < d ? -1 : 1) : a < c ? -1 : 1))
}

/**
 * B1806: the version of the rule that judges an answer, which a saved result must have been judged by (its `helper`). Only the parts of that rule
 * count (ruleParts), not the whole text of this file and src/landing.mjs: a go-live that changes neither part keeps every saved result.
 */
export const ANSWER_RULE = hash(JSON.stringify(ruleParts())).slice(0, 32)
const HELPER = ANSWER_RULE
/** One that was written after this process began: it may have loaded the text of before it, and HELPER has the one of after. */
const CHANGED = RULES.find(one => statSync(one).mtimeMs >= performance.timeOrigin)
const DIFFERENT = { commit: 'another commit', script: 'another script', list: 'another list of pieces', helper: 'another version of the rule that judges an answer (in pieces.mjs or src/landing.mjs)' }

/**
 * B1806: the job's side of the signal with the queue (roles/protocol.md, the row "`<lock>.pieces-<pid>-<turn>`"). Only the job's own process
 * takes the file HEAVY_RUN_PIECES names (node started one of its scripts, and it is no test's child), by making it; a job that a piece or the
 * control starts finds it made. It adds `kept <piece>` for each result it saves, and before each piece it runs, once it saved one in this
 * start, it looks for `<file>.give-way`: then it adds `gave way` and ends with GAVE_WAY_CODE. `{ signal, why }`: why it took none.
 */
export const GAVE_WAY_CODE = 75
const GAVE_WAY = 'gave way to a gate: what it kept stays, and the rest runs at its next turn'
const BUSY = /^(?:EPERM|EACCES|EBUSY)$/
const pauseMs = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
function queueSignal(scripts, env) {
  const file = env.HEAVY_RUN_PIECES
  if (typeof file !== 'string' || file === '') return { signal: null, why: null }
  if (env.NODE_TEST_CONTEXT) return { signal: null, why: 'it runs inside a test' }
  const same = one => (process.platform === 'win32' ? realpathSync.native(resolve(one)).toLowerCase() : realpathSync.native(resolve(one)))
  try {
    const own = typeof process.argv[1] === 'string' ? same(process.argv[1]) : null
    if (!scripts.some(one => same(one) === own)) return { signal: null, why: 'node did not start one of its scripts' }
    closeSync(openSync(file, 'wx'))
  } catch (error) {
    return { signal: null, why: error.code === 'EEXIST' ? 'another job of this run took it' : `its file cannot be made (${error.code ?? error.message})` }
  }
  // A line the queue can no longer take (its turn ended) is lost; one that another program holds a moment is tried again, as putWhole does.
  const add = line => {
    for (let left = 20; ; left -= 1) {
      try {
        return appendFileSync(file, `${line}\n`)
      } catch (error) {
        if (left > 0 && BUSY.test(error.code)) pauseMs(50)
        else return undefined
      }
    }
  }
  return { signal: { kept: name => add(`kept ${name}`), asked: () => existsSync(`${file}.give-way`), gave: () => add('gave way') }, why: null }
}
const inside = (folder, file) => !/^(?:\.\.(?:[\\/]|$)|[a-z]:)/i.test(relative(folder, file))

/** Writes `bytes` in `results` and moves them to `file`: a kill leaves the old file or the new one, never half of one. `written`: a test's seam. */
async function putWhole(file, bytes, results, written = () => {}) {
  const temp = join(results, `${basename(file)}.${process.pid}-${randomBytes(4).toString('hex')}.new`)
  const made = openSync(temp, 'wx')
  try {
    writeFileSync(made, bytes)
    fsyncSync(made)
  } finally {
    closeSync(made)
  }
  written()
  for (let left = 20; ; left -= 1) {
    try {
      return renameSync(temp, file)
    } catch (error) {
      // Windows refuses it while another program (a virus scanner) has the file open.
      if (left > 0 && BUSY.test(error.code)) await nap(50)
      else {
        rmSync(temp, { force: true })
        throw error
      }
    }
  }
}

/** Takes `place` (as realpathSync.native gives it) for this process, or throws; resolves to what gives it back. */
async function take(how, place) {
  const key = hash(place).slice(0, 32)
  const server = createServer(socket => socket.destroy())
  try {
    await new Promise((done, failed) => server.once('error', failed).listen(process.platform === 'win32' ? `\\\\.\\pipe\\pieces-${key}` : `\0pieces-${key}`, done))
  } catch (error) {
    throw error.code === 'EADDRINUSE' ? new Error(`another start ${how} ${place}`) : error
  }
  server.unref()
  return () => new Promise(done => server.close(done))
}

const run = promisify(execFile)
/** It only reads, so it never takes the worktree's index lock. */
const git = async (folder, ...args) => (await run('git', ['--no-optional-locks', '-C', folder, ...args], { windowsHide: true, maxBuffer: 1 << 26 })).stdout

/** A file's bytes, or null when it is not there or no file. */
function bytesOf(file) {
  try {
    return readFileSync(file)
  } catch (error) {
    if (['ENOENT', 'EISDIR'].includes(error.code)) return null
    throw error
  }
}

/** The files a piece changes: `[{ file, path, was, now }]` (bytes). Throws when a change does not fit exactly once. */
function filesOf({ name, changes = [] }, folder) {
  const files = new Map()
  for (const { file, from, to } of changes) {
    const path = resolve(folder, file)
    const one = files.get(path) ?? { file, path, was: inside(folder, path) ? bytesOf(path) : null }
    if (one.was === null) throw new Error(`${name}: ${file} is not a file in the worktree`)
    // One character per byte, so every byte outside the change stays; a line break in `from` is either kind, and `to` gets the same.
    const [text, old, next] = [one.now ?? one.was, Buffer.from(from), Buffer.from(to)].map(bytes => bytes.toString('latin1'))
    const found = [...text.matchAll(new RegExp(old.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\r?\n/g, '\\r?\\n'), 'g'))]
    if (found.length !== 1 || from === to) throw new Error(`${name}: ${from === to ? 'a change that changes nothing' : `its text is ${found.length} times`} in ${file}: ${from}`)
    const [{ 0: part, index }] = found
    const eol = (part.includes('\n') ? part : text).includes('\r\n') ? '\r\n' : '\n'
    one.now = Buffer.from(text.slice(0, index) + next.replace(/\r?\n/g, eol) + text.slice(index + part.length), 'latin1')
    files.set(path, one)
  }
  return [...files.values()]
}

/** Puts back what `note` says was changed, and removes it; resolves to the files' names, or null without a note. Throws when it may not. */
async function putBack({ folder, results, note, commit, seam }) {
  if (!existsSync(note)) return null
  const refuse = why => new Error(`files were changed by a start, but ${why}: left alone. Look at them by hand, then remove ${note}`)
  let said
  try {
    said = JSON.parse(readFileSync(note, 'utf8'))
    said.files = said.files.map(({ file, was, now }) => ({ file, path: resolve(folder, file), was: Buffer.from(was, 'base64'), now: Buffer.from(now, 'base64') }))
  } catch (error) {
    throw refuse(`its note cannot be read (${error.message})`)
  }
  if (said.folder !== folder) throw refuse(`in another worktree (${said.folder})`)
  if (said.commit !== commit) throw refuse('the commit is another one now')
  for (const one of said.files) one.is = bytesOf(one.path)
  const odd = said.files.filter(({ is, was, now }) => is === null || !(is.equals(was) || is.equals(now)))
  if (odd.length > 0) throw refuse(`${odd.map(one => one.file).join(', ')} is neither as it was nor as that start changed it`)
  for (const [n, { path, is, was }] of said.files.entries()) {
    if (!is.equals(was)) await putWhole(path, was, results)
    seam('back', n + 1)
  }
  rmSync(note)
  seam('unnoted')
  return said.files.map(one => one.file)
}

/** What a piece or the control gives, as a whole result; anything that is no answer says so. (Exported for its tests.) */
export async function resultOf(piece) {
  try {
    const got = await piece()
    const whole = typeof got?.ok === 'boolean' && typeof got.text === 'string' && ['undefined', 'boolean'].includes(typeof got.limit)
    if (got?.answer === true && whole) return { answer: true, ok: got.ok, text: got.text, limit: got.limit === true }
    return { answer: false, ok: false, text: got?.answer === false && whole ? got.text : 'it gave no answer', limit: false }
  } catch (error) {
    return { answer: false, ok: false, text: `an error: ${error?.message ?? error}`, limit: false }
  }
}

/** Why the result saved in `file` does not count for piece `name` and the identity `of`, or the result itself; null when there is none. (Exported for its tests.) */
export function savedResult(file, name, of) {
  if (!existsSync(file)) return null
  try {
    const { piece, at, ok, text, limit, of: its } = JSON.parse(readFileSync(file, 'utf8'))
    const whole = piece === name && typeof ok === 'boolean' && typeof limit === 'boolean' && typeof text === 'string' && Number.isFinite(Date.parse(at))
    if (!whole || Object.keys(its).join() !== Object.keys(of).join()) return { why: 'not a whole result of its piece' }
    const different = Object.keys(of).filter(key => its[key] !== of[key])
    return different.length > 0 ? { why: different.map(key => DIFFERENT[key]).join(', ') } : { result: { answer: true, ok, text, limit, kept: at } }
  } catch {
    return { why: 'cannot be read' }
  }
}

/**
 * Runs the job (see the top): `{ code, control, pieces, stopped }`. code: 0 only when every piece has a right answer; pieces: each one's
 * `{ name, answer, ok, text, limit, kept }` (kept: since when, or null); stopped: why it stopped early, or null. `say` gets its lines. Throws,
 * before anything runs, when it may not start. `at`: the tests' seam, called at each point of a piece.
 */
export async function runPieces({ folder: given, results: saves, script, control, pieces, say = console.log, at = () => {}, env = process.env }) {
  if (CHANGED !== undefined) throw new Error(`${basename(CHANGED)} changed while this job started (a go-live): start it again`)
  const scripts = [script].flat()
  const names = pieces.map(one => one.name)
  if (names.length === 0 || names.some(name => typeof name !== 'string' || name === '') || new Set(names).size !== names.length) throw new Error('each piece needs a name of its own')
  if ([control, ...pieces.map(one => one.run)].some(run => typeof run !== 'function')) throw new Error('the control and each piece need a function to run')
  const folder = realpathSync.native(given)
  if (!existsSync(join(folder, '.git'))) throw new Error(`${folder} is not the top of a worktree`)
  const changer = pieces.find(one => one.changes?.length > 0)
  if (changer !== undefined && inside(folder, realpathSync.native(import.meta.filename))) throw new Error(`${changer.name} changes files, and pieces.mjs is in that worktree itself: use the board's own`)
  if (inside(folder, resolve(saves))) throw new Error('the results must be outside the worktree')
  mkdirSync(saves, { recursive: true })
  const results = realpathSync.native(saves)
  const note = join(results, 'changing.note')
  const fileOf = name => join(results, `${hash(name).slice(0, 32)}.json`)
  const taken = []
  try {
    taken.push(await take('works in', folder))
    taken.push(await take('saves in', results))
    /** What must stay as it is: the identity of the results, and what git calls changed. */
    const list = hash(JSON.stringify(pieces.map(({ name, changes }) => [name, changes ?? []])))
    const look = async () => {
      const lines = (await git(folder, 'status', '--porcelain=v2', '--branch', '--untracked-files=all')).split('\n').filter(Boolean)
      const commit = lines.find(line => line.startsWith('# branch.oid '))?.slice(13)
      const changed = lines.filter(line => !line.startsWith('#')).map(line => (line.startsWith('?') ? line.slice(2) : line.split(' ').slice(8).join(' ')))
      return { of: { commit, script: hash(JSON.stringify(scripts.map(one => readFileSync(one, 'utf8')))), list, helper: HELPER }, changed }
    }
    let first = await look()
    const back = await putBack({ folder, results, note, commit: first.of.commit, seam: () => {} })
    if (back !== null) {
      say(`put back what a start that was stopped had changed: ${back.join(', ')}`)
      first = await look()
    }
    const { of, changed } = first
    const clean = changed.length === 0
    const unclean = `the worktree is not clean (${changed.join(', ')})`
    if (!clean && changer !== undefined) throw new Error(`${unclean}, and a piece changes files: it could not tell its changes from others`)
    if (!clean) say(`${unclean}: nothing is kept or saved`)
    const files = new Map(pieces.map(piece => [piece.name, filesOf(piece, folder)]))
    const read = scripts.map(one => realpathSync.native(one))
    for (const [name, its] of files) {
      const own = its.find(({ path }) => read.includes(realpathSync.native(path)))
      if (own !== undefined) throw new Error(`${name}: ${own.file} is a file the script reads, and a start after a kill would read it changed`)
    }
    /** Why it is not as it was at the start, or null. */
    const moved = async () => {
      const now = await look()
      const different = Object.keys(of).find(key => now.of[key] !== of[key])
      if (different !== undefined) return `the ${different} is another one now`
      if (now.changed.join('\n') !== changed.join('\n')) return `the worktree is not as it was (${now.changed.join(', ') || 'clean'})`
      const odd = [...files.values()].flat().find(({ path, was }) => !bytesOf(path)?.equals(was))
      return odd === undefined ? null : `${odd.file} is not as it was`
    }

    // B1806: taken before the control, so that no job a piece or the control starts can take it.
    const { signal, why: untaken } = queueSignal(scripts, env)
    if (untaken !== null) say(`the queue's signal (HEAVY_RUN_PIECES) is not taken (${untaken}): in a turn the queue keeps, this job cannot give way to a gate`)
    const controlled = await resultOf(control)
    let stopped = await moved()
    if (!controlled.ok || stopped !== null) {
      say(`the control is ${controlled.answer ? (controlled.ok ? 'right' : 'wrong') : 'without an answer (no answer)'}: ${controlled.text}${stopped === null ? '' : `; ${stopped}`}: nothing counts, and nothing else runs`)
      return { code: 1, control: controlled, pieces: [], stopped }
    }
    say(`the control is right: ${controlled.text}`)
    at('control')
    const saved = new Map(clean ? names.map(name => [name, savedResult(fileOf(name), name, of)]) : [])
    const whys = [...saved.values()].flatMap(one => one?.why ?? [])
    if (whys.length > 0) say(`saved results that are not used: ${[...new Set(whys)].map(why => `${whys.filter(one => one === why).length} (${why})`).join(', ')}: those pieces run again`)

    const done = []
    /** B1806: the results this start saved. */
    let fresh = 0
    for (const piece of pieces) {
      const { name } = piece
      let result = saved.get(name)?.result
      if (result === undefined) {
        // B1806: it gives way here only, between pieces, once this start kept one; when the queue asks, and when it stops a running piece
        // itself: roles/protocol.md, the row "`<lock>.pieces-<pid>-<turn>`".
        if (fresh > 0 && signal?.asked()) {
          stopped = GAVE_WAY
          signal.gave()
          break
        }
        stopped = await moved()
        if (stopped !== null) break
        const mine = files.get(name)
        if (mine.length > 0) {
          const bytes = mine.map(({ file, was, now }) => ({ file, was: was.toString('base64'), now: now.toString('base64') }))
          await putWhole(note, JSON.stringify({ folder, commit: of.commit, files: bytes }), results)
          at('noted', name)
          for (const [n, { path, now }] of mine.entries()) {
            await putWhole(path, now, results)
            at('changed', name, n + 1)
          }
        }
        result = { ...await resultOf(piece.run), kept: null }
        at('ran', name)
        if (mine.length > 0) {
          try {
            const put = await putBack({ folder, results, note, commit: (await look()).of.commit, seam: (point, n) => at(point, name, n) })
            if (put === null) throw new Error(`the note of them is gone; look at ${mine.map(one => one.file).join(', ')} by hand`)
          } catch (error) {
            say(`${name}: its changes could not be put back (${error.message}): the job stops here${existsSync(note) ? ', and the note of them stays for the next start' : ''}`)
            throw error
          }
        }
        stopped = await moved()
        if (stopped !== null) {
          say(`${name}: its result does not count`)
          break
        }
        if (result.answer && clean) {
          const { ok, text, limit } = result
          try {
            await putWhole(fileOf(name), JSON.stringify({ piece: name, at: new Date().toISOString(), ok, text, limit, of }), results, () => at('written', name))
            at('saved', name)
            fresh += 1
            signal?.kept(name)
          } catch (error) {
            say(`${name}: not saved (${error.message})`)
          }
        }
      }
      done.push({ name, ...result })
      say(`${(result.answer ? (result.ok ? 'ok' : 'WRONG') : 'NO ANSWER').padEnd(10)}${name}: ${result.text}${result.limit ? ' (caught by a time limit)' : ''}${result.kept === null ? '' : ` (kept from ${result.kept})`}`)
    }
    if (stopped === GAVE_WAY) say(`GAVE WAY: ${stopped}`)
    else if (stopped !== null) say(`STOPPED: ${stopped}. The rest did not run`)
    const kept = done.flatMap(one => one.kept ?? []).sort()
    const count = test => done.filter(test).length
    say(`${done.length} pieces: ${done.length - kept.length} run now, ${kept.length} kept${kept.length > 0 ? ` (from ${kept[0]} to ${kept.at(-1)})` : ''}, ${count(one => !one.answer)} without an answer, `
      + `${count(one => one.limit)} caught by a time limit; ${count(one => one.answer && !one.ok)} wrong`)
    return { code: stopped === GAVE_WAY ? GAVE_WAY_CODE : stopped === null && done.every(one => one.answer && one.ok) ? 0 : 1, control: controlled, pieces: done, stopped }
  } finally {
    for (const giveBack of taken) await giveBack()
  }
}

/**
 * The name of the test in a failure's text that node's time limit ended, or undefined: node's sentence is the one line right after the name.
 * (A group whose hook timed out looks the same, so `limits` must name tests. They cannot name a subtest of a test(): node counts the parent as a
 * failed test, so its summary counts one.)
 */
const limitOf = block => /^test at .+\n✖ (.+) \([\d.]+ms\)\n {2}'test timed out after \d+ms'(?:\n\n|\n?$)/.exec(block)?.[1]

/** A path as one spelling, to compare what node prints (backslashes on Windows, doubled in tap's yaml) with another. */
const spelled = path => path.replace(/\\+/g, '/').replace(/^\.\//, '')
const samePlace = (one, other) => [spelled(one), spelled(other)].some((a, n, both) => a === both[1 - n] || a.endsWith(`/${both[1 - n]}`))
/** The file a failure's own text names: node's `test at <file>:L:C` (spec) or the `location: '<file>:L:C'` of tap's yaml. */
const placeOf = block => /^test at (.+?):\d+:\d+$/m.exec(block)?.[1] ?? /^\s*location: '(.+?):\d+:\d+'/m.exec(block)?.[1]
/**
 * Whether a listed name is a test file's path, not a case: with a name that no case has (--test-name-pattern), node lists the file itself as one
 * passed test. Known by its path, never by the shape of a name (a case may say "... src/a.mjs"): a file in the folder the tests ran in (`cwd`, the
 * process's own when the job gives none), or, without a space, anything that looks like one.
 */
const isFile = (name, cwd = process.cwd()) => {
  const at = resolve(cwd, name)
  return (existsSync(at) && statSync(at).isFile()) || /^\S+\.[cm]?[jt]sx?$/.test(name)
}
/** Whether the ok / not ok line at `n` of tap's list closes cases of its own: the plan line of nested ones (`1..N`, deeper) stands right before it. */
const tapParent = (lines, n, indent) => (/^(\s*)1\.\.\d+$/.exec(lines[n - 1] ?? '')?.[1].length ?? -1) > indent.length
/** Whether the ok / not ok line at `n` of tap's list closes a suite (its yaml says `type: 'suite'`), not a case. */
const tapSuite = (lines, n) => {
  for (const line of lines.slice(n + 1, n + 40)) {
    if (/^\s*type: 'suite'/.test(line)) return true
    if (/^\s*(?:\.\.\.|(?:not )?ok \d+ )/.test(line) || /^\s*# Subtest/.test(line)) return false
  }
  return false
}
/**
 * The names of the leaf cases a run lists, as passed or failed, in both reporters (spec's ✔ and ✖ lines, tap's ok and not ok lines). None of these
 * is one: a skipped or todo case (any mark after its duration or name), a suite or a test with cases of its own (spec: a name that a `▶` line opened; tap: `type: 'suite'`, or nested cases),
 * a test file.
 */
const casesOf = (output, cwd) => {
  const lines = output.split(/\r?\n/)
  const suites = new Set(lines.flatMap(line => /^(\s*)▶ (.+)$/.exec(line)?.slice(1).join('\0') ?? []))
  return lines.flatMap((line, n) => {
    const spec = /^(\s*)[✔✖] (.+?) \([\d.]+ms\)(?: # (.*))?$/.exec(line)
    const tap = spec === null ? /^(\s*)(?:not )?ok \d+ - (.+?)(?: # (.*))?$/.exec(line) : null
    const [, indent, name, note = ''] = spec ?? tap ?? []
    const suite = spec === null ? tap !== null && (tapSuite(lines, n) || tapParent(lines, n, indent)) : suites.has(`${indent}\0${name}`)
    return name === undefined || note !== '' || suite || isFile(name, cwd) ? [] : [name]
  })
}
/** One failure's case: its name and the first line of its error (spec: the line after the name; tap: the line of `error:`). */
const failureOfCase = (block) => {
  const lines = block.split('\n')
  const at = lines.findIndex(line => /^[✖⚠] /.test(line))
  // A todo case that fails shows as ⚠ (spec) or with a mark after its name (tap): it is no failure of the run, and no catch.
  if (at >= 0) return { name: /^[✖⚠] (.+?)(?: \([\d.]+ms\)(?: # .*)?)?$/.exec(lines[at])?.[1], error: lines[at + 1]?.trim() ?? '', todo: lines[at].startsWith('⚠') }
  const name = /^\s*not ok \d+ - (.+?)(?: # .*)?$/.exec(lines[0])?.[1]
  const todo = / # /.test(lines[0].replace(/^\s*not ok \d+ - /, ''))
  const from = lines.findIndex(line => /^\s*error:/.test(line))
  const error = from < 0 ? '' : [lines[from].replace(/^\s*error:\s*(?:[|>][-+]?)?/, ''), ...lines.slice(from + 1)].map(line => line.trim()).find(line => line !== '') ?? ''
  return { name, error: error.replace(/^'(.*)'$/, '$1'), todo }
}
/** Whether a failure is a test file's own (it cannot load, or throws outside a case): its name is the very file its own text names. */
const failedWhole = (block, name) => name !== undefined && placeOf(block) !== undefined && samePlace(name, placeOf(block))
/** The first case that failed by an assertion: `"<name>": <the error's first line>`; undefined when none did (a file that cannot load has none). */
const assertedBy = (output) => {
  for (const block of failuresOf(output)) {
    const { name, error, todo } = failureOfCase(block)
    if (/code: 'ERR_ASSERTION'/.test(block) && name !== undefined && !todo && !failedWhole(block, name)) return `"${name}": ${error}`
  }
  return undefined
}
/** The test files a run lists as failed whole, each with its reason, for the words of a run that was not caught: from node's own list, and from the lines tools/test.mjs adds after its summary. */
const filesFailed = (output) => {
  const files = new Map()
  for (const block of failuresOf(output)) {
    const { name, error } = failureOfCase(block)
    if (failedWhole(block, name)) files.set(spelled(name), `${name} (${error})`)
  }
  const lines = output.split(/\r?\n/)
  for (let n = lines.findIndex(line => /^test files that failed as a whole: \d+/.test(line)) + 1; n > 0 && n < lines.length; n += 1) {
    const name = /^✖ (.+)$/.exec(lines[n])?.[1]
    if (name !== undefined && /^test at /.test(lines[n - 1])) files.set(spelled(name), `${name} (${lines[n + 1]?.trim() ?? ''})`)
  }
  return [...files.values()]
}
/** What caught() needs of a failed run, only what there is: the first case that failed by an assertion, and the test files that failed whole. */
const extra = (output) => {
  const [by, files] = [assertedBy(output), filesFailed(output)]
  return { ...(by === undefined ? {} : { by }), ...(files.length === 0 ? {} : { files }) }
}

/**
 * For a piece that must make a test fail (a mutant, or new tests on the old code): right only when a case failed by an assertion
 * (`code: 'ERR_ASSERTION'`), or ran into its own named time limit (`limit`). Its words name that case. A test file that cannot load (a typing
 * error in the change) fails too, but then no test caught anything; a run without an answer stays without one. `!got.ok` is not enough.
 * With an async `tests()` write `caught(await tests())`: a promise is refused (it would count every mutant that is not caught as caught).
 */
export function caught(got) {
  if (typeof got?.then === 'function') throw new Error('caught() needs the answer, not a promise: write caught(await tests())')
  if (got?.answer !== true || typeof got.ok !== 'boolean' || typeof got.text !== 'string') return got?.answer === false && typeof got.text === 'string' ? got : { answer: false, ok: false, text: 'it gave no answer', limit: false }
  if (got.limit) return { ...got, ok: true }
  if (got.ok) return { ...got, ok: false, text: `${got.text}: no test failed` }
  if (got.by !== undefined) return { ...got, ok: true, text: `caught by a failed assertion in ${got.by}` }
  const files = got.files?.length > 0 ? `a test file failed whole: ${got.files.join(', ')}` : 'no case failed by an assertion'
  return { ...got, ok: false, text: `not caught: ${files} (${got.text})` }
}

/** B1768: node's own summary counts no case that passed or failed (an empty describe() counts as neither, but its line looks like a case). */
const ranNone = (output) => {
  const count = word => [...output.matchAll(new RegExp(`^(?:ℹ|#) ${word} (\\d+)\\s*$`, 'gm'))].at(-1)?.[1]
  const [pass, fail] = [count('pass'), count('fail')]
  return pass !== undefined && fail !== undefined && Number(pass) + Number(fail) === 0
}

/**
 * What a run of tests (spawnSync's result, as text) answers: `{ answer, ok, text, limit }`. gatePassed (src/landing.mjs) is the one rule: an answer
 * is a run that passed, or one whose own tests failed; all it calls the PC's is none, and neither is a run that was stopped. `limits`, for
 * pieces whose control is right: the names of the tests whose own time limit is an answer ("caught by a time limit"). Only when the run
 * ended by itself, its summary counts no failed test (a test that throws node's sentence is one), and every failure it lists is such a test's
 * own limit (never a cancelled one).
 * F132: `unsure` (each failure has words of a time limit) is no answer here, though for a go-live it is the tests' failure. KEEP THE TWO APART:
 * a go-live must never let a real failure through, so what nobody can tell counts against it, and it has the reporter's lines. A job has only text,
 * and must never keep a wrong result: a slow PC's failure that counts as an answer would say that a mutant was caught.
 * `cwd`: the folder the tests ran in, so that a test file node lists as a case (a name no case has) is known by its path.
 */
export function answerOf({ status, signal, error, stdout, stderr }, { limits = [], cwd } = {}) {
  const none = text => ({ answer: false, ok: false, text, limit: false })
  if (error) return none(`it was stopped or not read whole: ${error.message}`)
  if (signal || !Number.isInteger(status)) return none(`it was stopped (${signal ?? 'no exit code'})`)
  const output = stripAnsi(`${stdout}\n${stderr}`)
  const verdict = gatePassed(output, 'board', status)
  if (verdict.unsure) return none(`${verdict.why}, but each failure has words of a time limit, so text cannot tell whether it is a slow PC`)
  if (verdict.ok && (casesOf(output, cwd).length === 0 || ranNone(output))) return none('no case ran')
  if (verdict.ok || verdict.cause === 'tests') return { answer: true, ok: verdict.ok, text: verdict.why ?? 'green', limit: false, ...extra(output) }
  const failed = failuresOf(output).map(limitOf)
  const byLimit = verdict.code === 1 && verdict.stop === undefined && /^ℹ tests [1-9]\d*\s*$/m.test(output) && failed.length > 0 && failed.every(name => limits.includes(name))
  return byLimit ? { answer: true, ok: false, text: `caught by a time limit: ${failed.join(', ')}`, limit: true } : none(verdict.why)
}
