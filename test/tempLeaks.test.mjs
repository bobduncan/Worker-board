// F142 (2026-12-07): test folders that were never removed. Temp held 109k entries, 74k of them folders the board's tests made
// (kinds-, fable-, work-ask-title-, ...): a store helper made a folder per test with mkdtemp and nothing removed it.
// 1. Every folder a test file makes with mkdtemp is removed: the name it is kept under is named in an after hook or a finally
//    (after, afterEach, t.after, finally, .finally), and a call kept under no name has a removing hook of its own. The
//    helpers of test/tempDir.mjs (tempDir(t, prefix), testDir(prefix)) remove theirs; a call to them excuses no raw mkdtemp.
//    It is a floor read from the code: the proof is the count per prefix before and after a run
//    (.claude/overview/briefs/f142-temp-leak.md).
// 2. testDir() removes its folder when the test that called it ends, also when it fails, and keeps it with KEEP_TEST_TEMP=1;
//    never call it in before/beforeEach (the folder goes when that hook ends).
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { closeOf, codeOf, stringsOf } from './boardStarts.mjs'

const TEST = dirname(fileURLToPath(import.meta.url))

/** Files whose folders this reader cannot see removed, with how many raw mkdtemp calls that is and why. Only shrinks: more fails, fewer fails too. */
const KEEPS = new Map([
  ['supervisor/sleepBoard.mjs', { calls: 1, why: 'a board kit: the close() it hands its caller removes the folder, and clearOld() removes those a stopped run left' }],
  ['gitFixture.mjs', { calls: 1, why: 'F147: a template made once per process and shared by every test of the file; its process exit hook removes it, as no single test may' }],
  ['work/worktrees.test.mjs', { calls: 1, why: 'world() makes the folder and every test removes it with done(w) in its finally; a text reader cannot follow w to root (F149 counts it per file at run time)' }],
  ['work/worktreeSweep.test.mjs', { calls: 1, why: 'the same world()/done(w) pair as worktrees.test.mjs' }],
])

/** Every .mjs file under test/, as a path from test/ with forward slashes. */
function testFiles(dir = TEST) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) return []
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return testFiles(path)
    return entry.name.endsWith('.mjs') ? [relative(TEST, path).split('\\').join('/')] : []
  })
}

/** The code of a file without its comments and with the inside of every string blanked (same length): a word there is no call. */
export function bareOf(text) {
  const code = codeOf(text).split('')
  for (const [from, to] of stringsOf(code.join(''))) for (let at = from + 1; at < to - 1; at++) if (code[at] !== '\n') code[at] = ' '
  return code.join('')
}

const HOOKS = /\b(?:after|afterEach)\s*\(|\.after\s*\(|\bfinally\s*\{|\.finally\s*\(/g
const BEFORE = /\b(?:before|beforeEach)\s*\(/g
const MAKE = /\bmkdtemp(?:Sync)?\s*\(/g
// A call that removes something; the listener removers (removeListener, removeAllListeners, removeEventListener) remove no folder.
// A remover passed on as a value counts too (`dirs.map(removeDir)`).
const REMOVAL = /\b(?:rm|rmSync|rmdir|rmdirSync|removeDir|cleanUp|cleanup|remove(?!(?:All)?Listeners?\b|EventListener\b)\w*)\s*\(|\b(?:removeDir|cleanUp|cleanup)\s*[),]/

/** The spans [from, to) of the calls or blocks the pattern opens, from the opening word to the closing bracket. */
const spansOf = (code, pattern) => [...code.matchAll(pattern)].map(found => [found.index, closeOf(code, found.index + found[0].length)])

/** The name the folder made at `at` is kept under: `dir` of `const dir = await mkdtemp(`, `root` of `root = realpathSync.native(mkdtempSync(`, `dirs` of `dirs.push(await mkdtemp(`; null for none. */
export function nameAt(code, at) {
  const line = code.slice(code.lastIndexOf('\n', at - 1) + 1, at)
  const pushed = /([\w$]+(?:\.[\w$]+)*)\.push\([^=;]*$/.exec(line)
  if (pushed) return pushed[1]
  const assigned = /([\w$]+(?:\.[\w$]+)*)\s*=(?![=>])[^=;]*$/.exec(line)
  return assigned ? assigned[1] : null
}

/** True when the hook names the folder: as itself (`dir`), or as the same key of what a helper returned (`store.dir`, `board.folder`). */
const named = (name, text) => new RegExp(`(?<![\\w$])${name.replace(/[.$]/g, '\\$&')}(?![\\w$])`).test(text)

/** A pattern for a call of the function `name` (`close(`, `one.close(`), never of a longer name. */
const callOf = name => new RegExp(`(?<![\\w$])${name.replace(/\$/g, '\\$')}\\s*\\(`)

/** The removers a helper hands out for a folder: `close` of `close: () => rm(dir, …)`, `const close = () => …`, `g.close = () => …`. */
function removersOf(code, name) {
  return [...code.matchAll(/([\w$]+)\s*[:=]\s*(?:async\s*)?\(\s*\)\s*=>/g)].filter(found => {
    const end = code.indexOf('\n', found.index)
    const body = code.slice(found.index + found[0].length, end === -1 ? code.length : end)
    return REMOVAL.test(body) && named(name, body)
  }).map(found => found[1])
}

/** How a file's raw mkdtemp folders are removed: `leaks` the calls this reader sees removed nowhere; `inBefore` the testDir calls in before/beforeEach. */
export function leaksOf(text) {
  const code = bareOf(text)
  const hooks = spansOf(code, HOOKS).map(([from, to]) => code.slice(from, to))
  const made = [...code.matchAll(MAKE)].map(found => ({
    name: nameAt(code, found.index),
    pushed: /\.push\([^=;]*$/.test(code.slice(code.lastIndexOf('\n', found.index - 1) + 1, found.index)),
    args: code.slice(found.index, closeOf(code, found.index + found[0].length)),
  }))
  const names = made.map(one => one.name).filter(name => name !== null)
  // A folder made inside another one of this file goes with it (`mkdtemp(join(scratch, 'try-'))`).
  const calls = made.filter(one => !names.some(name => name !== one.name && named(name, one.args)))
  // Each hook removes once. A name needs a removing hook per call kept under it (a list that calls push into needs one): a hook
  // that names it and removes something, or that calls a remover a helper made for it (`finally { await one.close() }`). A hook
  // that only names the folder (`after(() => console.log(dir))`) removes nothing. A call kept under no name: a removing hook of
  // its own among those left.
  // A removal is REMOVAL, or a call of a remover this file defines (`const done = dir => rm(dir, …)`, `finally { await done(dir) }`).
  const own = [...code.matchAll(/(?:const|let|var)\s+([\w$]+)\s*=\s*(?:async\s*)?(?:\([^()]*\)|[\w$]+)\s*=>([^\n]*)/g)].filter(found => REMOVAL.test(found[2])).map(found => callOf(found[1]))
  const removal = hook => REMOVAL.test(hook) || own.some(call => call.test(hook))
  // A hook removes each name once (one finally may remove `dir` and `scratch`); a call kept under no name takes a hook no name used.
  const used = new Set()
  const take = (key, removes) => {
    const at = hooks.findIndex((hook, index) => !used.has(`${index} ${key}`) && !used.has(`${index} `) && removes(hook))
    if (at === -1) return false
    used.add(`${at} ${key}`)
    return true
  }
  let lost = 0
  for (const name of new Set(calls.map(one => one.name).filter(name => name !== null))) {
    const under = calls.filter(one => one.name === name)
    const needs = under.some(one => one.pushed) ? 1 : under.length
    const removers = removersOf(code, name).map(callOf)
    const removes = hook => (named(name, hook) && removal(hook)) || removers.some(remover => remover.test(hook))
    for (let one = 0; one < needs; one++) if (!take(name, removes)) lost++
  }
  for (const one of calls.filter(call => call.name === null)) {
    const at = hooks.findIndex((hook, index) => ![...used].some(key => key.startsWith(`${index} `)) && removal(hook))
    if (at === -1) lost++
    else used.add(`${at} `)
  }
  const inBefore = spansOf(code, BEFORE).filter(([from, to]) => /\btestDir\s*\(/.test(code.slice(from, to))).length
  return { calls: calls.length, leaks: lost, inBefore }
}

/** The files whose leaks no KEEPS line excuses, and the KEEPS lines whose count is now too high (the list only shrinks). */
export function judge(leaks, keeps) {
  return {
    unexcused: [...leaks].filter(([file, n]) => n > (keeps.get(file)?.calls ?? 0)).map(([file, n]) => `${file} (${n})`),
    passing: [...keeps].filter(([file, keep]) => (leaks.get(file) ?? 0) < keep.calls).map(([file]) => file),
  }
}

const read = file => readFileSync(join(TEST, file), 'utf8')

test('every folder a test file makes with mkdtemp is removed in an after hook or a finally, and testDir is never called in before (F142)', () => {
  const files = testFiles().filter(file => file !== 'tempLeaks.test.mjs' && file !== 'tempDir.mjs')
  const found = files.map(file => [file, leaksOf(read(file))])
  assert.ok(found.filter(([, one]) => one.calls > 0).length > 100, 'the reader finds the files that make folders')
  const { unexcused, passing } = judge(new Map(found.filter(([, one]) => one.leaks > 0).map(([file, one]) => [file, one.leaks])), KEEPS)
  assert.deepEqual(unexcused, [], 'these test files make a folder with mkdtemp that no after hook or finally removes: use testDir(prefix) or tempDir(t, prefix) from test/tempDir.mjs, or remove it in t.after')
  assert.deepEqual(passing, [], 'these KEEPS lines count more calls than the file leaks now: lower the count, or take the line off')
  const inBefore = found.filter(([, one]) => one.inBefore > 0).map(([file]) => file)
  assert.deepEqual(inBefore, [], 'testDir() in before/beforeEach removes the folder as soon as that hook ends: call tempDir(t) inside the test, or make one folder at the top of the file and remove it in a file-level after')
})

test('the reader: each raw mkdtemp call needs its own removal; a testDir or tempDir call elsewhere excuses none', () => {
  const one = text => leaksOf(text).leaks
  assert.equal(one("const dir = await mkdtemp(join(tmpdir(), 'kinds-'))\nawait writeStore(dir)"), 1)
  assert.equal(one("const dir = await mkdtemp(p)\nawait rm(dir, { recursive: true })"), 1, 'a removal at the end of the body is skipped by a failure')
  assert.equal(one("const dir = await mkdtemp(p)\ntry { await go(dir) } finally { await rm(dir, { recursive: true }) }"), 0)
  assert.equal(one("const dir = await mkdtemp(p)\nt.after(() => rmSync(dir, { recursive: true }))"), 0)
  assert.equal(one("const root = realpathSync.native(mkdtempSync(p))\nafter(() => removeDir(root))"), 0)
  assert.equal(one("const dirs = []\ndirs.push(await mkdtemp(p))\ndirs.push(await mkdtemp(q))\nafter(() => Promise.all(dirs.map(removeDir)))"), 0)
  assert.equal(one("let dir\nbefore(async () => { dir = await mkdtemp(p) })\nafter(() => rm(dir, { recursive: true }))"), 0)
  assert.equal(one("const dir = await mkdtemp(p)\nconst pictures = await testDir('kinds-pictures-')"), 1, 'testDir elsewhere excuses no raw call')
  assert.equal(one("const a = await mkdtemp(p)\nt.after(() => rm(a))\nconst b = await mkdtemp(q)"), 1, 'one removed, one not')
  assert.equal(one("go(await mkdtemp(p))\nt.after(() => rm(x))"), 0, 'a call kept under no name: a removing hook of its own')
  assert.equal(one("go(await mkdtemp(p))\ngo(await mkdtemp(q))\nt.after(() => rm(x))"), 1, 'two such calls need two')
  assert.equal(one("// const dir = await mkdtemp(p)\nconst text = 'mkdtemp(x)'"), 0, 'a comment or a string makes no folder')
  assert.equal(one("const store = await fresh()\ntry { go() } finally { await rm(store.dir) }\nasync function fresh() { const dir = await mkdtemp(p); return { dir } }"), 0, 'the same key of what a helper returned')
  assert.equal(one("const scratch = await mkdtemp(p)\nafter(() => rm(scratch))\nconst copy = await mkdtemp(join(scratch, 'try-'))"), 0, 'a folder inside another goes with it')
  assert.equal(one("const copy = await mkdtemp(join(scratch, 'try-'))"), 1, 'inside a folder this file does not make: its own')
  assert.equal(one("async function fresh() { const dir = await mkdtemp(p)\n  return { dir, close: () => rm(dir, { recursive: true }) } }\ntry { go() } finally { await one.close() }"), 0, 'a remover the helper hands out, called in a finally')
  assert.equal(one("async function fresh() { const dir = await mkdtemp(p)\n  return { dir, close: () => rm(dir, { recursive: true }) } }\ntry { go() } finally { await one.stop() }"), 1, 'a remover nobody calls in a hook')
  assert.equal(one("const dir = await mkdtemp(p)\nconst dir2 = 1\nfunction b() { const dir = mkdtempSync(q) }\nt.after(() => rm(dir))"), 1, 'the same name twice with one removing hook')
  assert.equal(one("const dir = await mkdtemp(p)\nt.after(() => console.log(dir))"), 1, 'a hook that only names the folder removes nothing')
  assert.equal(one("const dir = await mkdtemp(p)\nt.after(() => emitter.removeListener('x', dir))\nafter(() => bus.removeAllListeners(dir))\nfinally { el.removeEventListener('x', dir) }"), 1, 'a listener remover removes no folder')
  assert.equal(one("const dir = await mkdtemp(p)\nconst done = dir => rm(dir, { recursive: true })\ntry { go(dir) } finally { await done(dir) }"), 0, 'a remover the file defines, called in a finally')
  assert.equal(one("const dir = await mkdtemp(p)\nconst scratch = await mkdtemp(q)\ntry { go() } finally { for (const one of [dir, scratch]) await rm(one) }"), 0, 'one finally may remove two names')
  assert.equal(leaksOf("before(async () => { dir = await testDir('x-') })").inBefore, 1)
  assert.equal(leaksOf("test('t', async () => { const dir = await testDir('x-') })").inBefore, 0)
})

test('the reader on real files: deleting waitsOnReview\'s t.after, or kinds\' fresh() back to mkdtemp beside its testDir, is a leak', () => {
  const waits = read('waitsOnReview.test.mjs')
  const gone = waits.replace('  t.after(() => cleanUp(data))\n', '')
  assert.notEqual(gone, waits, 'the hook is where the review found it')
  assert.equal(leaksOf(waits).leaks, 0)
  assert.equal(leaksOf(gone).leaks, 1)
  const kinds = read('kinds.test.mjs')
  const back = kinds.replace("const dir = await testDir('kinds-')", "const dir = await mkdtemp(join(tmpdir(), 'kinds-'))")
  assert.notEqual(back, kinds, 'fresh() is where it was')
  assert.match(back, /testDir\('kinds-pictures-'\)/, 'the other testDir stays')
  assert.equal(leaksOf(back).leaks, 1)
})

test('the KEEPS list excuses its own files up to their count, and a line whose file leaks less must come down', () => {
  const keeps = new Map([['kit.mjs', { calls: 1, why: 'why' }]])
  assert.deepEqual(judge(new Map([['kit.mjs', 1]]), keeps), { unexcused: [], passing: [] })
  assert.deepEqual(judge(new Map([['kit.mjs', 2]]), keeps), { unexcused: ['kit.mjs (2)'], passing: [] })
  assert.deepEqual(judge(new Map([['kit.mjs', 1], ['new.test.mjs', 1]]), keeps), { unexcused: ['new.test.mjs (1)'], passing: [] })
  assert.deepEqual(judge(new Map(), keeps), { unexcused: [], passing: ['kit.mjs'] })
})

/** Runs one test file in a node --test of its own; TOLD in its lines is a file it may write. Returns { status, told }. */
function child(lines, env = {}, { plain = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'temp-leaks-'))
  try {
    const told = join(root, 'told.txt')
    const file = join(root, 'one.test.mjs')
    const helper = pathToFileURL(join(TEST, 'tempDir.mjs')).href
    writeFileSync(file, [
      "import test, { before } from 'node:test'",
      "import { existsSync, readFileSync, writeFileSync } from 'node:fs'",
      `import { tempDir, testDir } from ${JSON.stringify(helper)}`,
      `const TOLD = ${JSON.stringify(told)}`,
      ...lines,
      '',
    ].join('\n'))
    // A run of its own: not a child of this run's test runner (NODE_TEST_CONTEXT), and KEEP_TEST_TEMP only when the case sets it.
    const run = spawnSync(process.execPath, plain ? [file] : ['--test', file], { encoding: 'utf8', windowsHide: true, timeout: 60_000, env: { ...process.env, NODE_TEST_CONTEXT: undefined, KEEP_TEST_TEMP: undefined, ...env } })
    assert.ok(existsSync(told), `the test ran: ${run.stdout}${run.stderr}`.slice(0, 2000))
    return { status: run.status, told: readFileSync(told, 'utf8') }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}

const fresh = "const fresh = async () => ({ dir: await testDir('temp-leaks-one-') })"
const gone = dir => { try { return !existsSync(dir) } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } }

test('testDir() removes its folder when the test ends, also when it fails, and keeps it with KEEP_TEST_TEMP=1', () => {
  const body = end => [fresh, `test('one', async () => { const { dir } = await fresh(); writeFileSync(TOLD, dir); writeFileSync(dir + '/store.md', 'x'); ${end} })`]
  const passed = child(body(''))
  assert.equal(passed.status, 0)
  assert.equal(gone(passed.told), true, 'removed after a passing test')
  const failed = child(body("throw new Error('boom')"))
  assert.equal(failed.status, 1)
  assert.equal(gone(failed.told), true, 'removed after a failing test')
  const kept = child(body(''), { KEEP_TEST_TEMP: '1' })
  assert.equal(kept.status, 0)
  assert.equal(gone(kept.told), false, 'kept with KEEP_TEST_TEMP=1')
})

test('testDir() removes the folder when the test that made it ends, before the next test starts', () => {
  const run = child([fresh,
    "let first = null",
    "test('one', async () => { first = (await fresh()).dir })",
    "test('two', () => { writeFileSync(TOLD, JSON.stringify([first, existsSync(first)])) })"])
  assert.equal(run.status, 0)
  const [dir, there] = JSON.parse(run.told)
  assert.equal(there, false, 'the second test sees the first one\'s folder gone')
  gone(dir)
})

test('testDir() in before() belongs to that hook: the folder is gone before the tests run (so never call it there)', () => {
  const run = child([
    "let dir = null",
    "before(async () => { dir = await testDir('temp-leaks-before-') })",
    "test('one', () => { writeFileSync(TOLD, JSON.stringify([dir, existsSync(dir)])) })"])
  assert.equal(run.status, 0)
  const [dir, there] = JSON.parse(run.told)
  assert.equal(there, false)
  gone(dir)
})

test('tempDir(t) removes its folder when the test ends, and keeps it with KEEP_TEST_TEMP=1', () => {
  const body = ["test('one', async t => { const dir = await tempDir(t, 'temp-leaks-t-'); writeFileSync(TOLD, dir) })"]
  const removed = child(body)
  assert.equal(removed.status, 0)
  assert.equal(gone(removed.told), true)
  const kept = child(body, { KEEP_TEST_TEMP: '1' })
  assert.equal(kept.status, 0)
  assert.equal(gone(kept.told), false)
})

test('B1833: a folder testDir made outside any test\'s chain is removed when the process exits, and kept with KEEP_TEST_TEMP=1', () => {
  const lines = ["const dir = await testDir('temp-leaks-plain-')", "writeFileSync(dir + '/store.md', 'x')", 'writeFileSync(TOLD, dir)', 'process.exit(0)']
  const removed = child(lines, {}, { plain: true })
  assert.equal(removed.status, 0)
  assert.equal(gone(removed.told), true, 'the exit backstop removed it')
  const kept = child(lines, { KEEP_TEST_TEMP: '1' }, { plain: true })
  assert.equal(kept.status, 0)
  assert.equal(gone(kept.told), false, 'kept with KEEP_TEST_TEMP=1')
})
