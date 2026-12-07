// F142 (2026-12-07): test folders that were never removed. Temp held 109k entries, 74k of them folders the board's tests made
// (kinds-, fable-, work-ask-title-, ...): a store helper made a folder per test with mkdtemp and nothing removed it.
// 1. Every test file that makes a folder with mkdtemp also removes one: an after hook, a finally, or the helpers of
//    test/tempDir.mjs (tempDir(t, prefix), testDir(prefix)). It is a floor, not a proof per folder: the proof is the count per
//    prefix in Temp before and after a gate (.claude/overview/briefs/f142-temp-leak.md).
// 2. testDir() removes its folder when the test ends, also when it fails, and keeps it with KEEP_TEST_TEMP=1.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const TEST = dirname(fileURLToPath(import.meta.url))

/** Files that make a folder and have no removal today, with why. The list only shrinks: a file here that passes fails this test. */
const KEEPS = new Map([
  ['supervisor/sleepBoard.mjs', 'a board kit: the close() it hands its caller removes the folder, and clearOld() removes those a stopped run left'],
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

/** True when the text makes a folder of its own with mkdtemp or mkdtempSync (a word in a comment or a string does not count). */
export const makesFolder = text => /\bmkdtemp(?:Sync)?\s*\(/.test(text)

/** True when the text removes what it makes: tempDir/testDir, or a removal (rm, rmSync, rmdir, removeDir) in a hook or a finally. */
export function removes(text) {
  if (/\b(?:tempDir|testDir)\s*\(/.test(text)) return true
  const removal = /\b(?:rm|rmSync|rmdir|rmdirSync|removeDir)\s*\(/.test(text)
  const when = /\b(?:after|afterEach)\s*\(|\bt\.after\s*\(|\bfinally\s*\{|\.finally\s*\(/.test(text)
  return removal && when
}

/** The leaking files no KEEPS line excuses, and the KEEPS lines whose file no longer leaks (the list only shrinks). */
export function judge(leaking, keeps) {
  return { unexcused: leaking.filter(file => !keeps.has(file)), passing: [...keeps.keys()].filter(file => !leaking.includes(file)) }
}

test('every test file that makes a folder with mkdtemp also removes it (F142)', () => {
  const files = testFiles().filter(file => file !== 'tempLeaks.test.mjs' && file !== 'tempDir.mjs')
  const makers = files.filter(file => makesFolder(readFileSync(join(TEST, file), 'utf8')))
  assert.ok(makers.length > 100, `the reader finds the files that make folders (${makers.length})`)
  const leaking = makers.filter(file => !removes(readFileSync(join(TEST, file), 'utf8')))
  const { unexcused, passing } = judge(leaking, KEEPS)
  assert.deepEqual(unexcused, [], `these test files make a folder with mkdtemp and never remove it: use testDir(prefix) or tempDir(t, prefix) from test/tempDir.mjs`)
  assert.deepEqual(passing, [], 'these KEEPS files remove their folders now: take them off the list')
})

test('the KEEPS list excuses only its own files, and a file on it that no longer leaks must come off', () => {
  const keeps = new Map([['kit.mjs', 'why']])
  assert.deepEqual(judge(['kit.mjs'], keeps), { unexcused: [], passing: [] })
  assert.deepEqual(judge(['kit.mjs', 'new.test.mjs'], keeps), { unexcused: ['new.test.mjs'], passing: [] })
  assert.deepEqual(judge([], keeps), { unexcused: [], passing: ['kit.mjs'] })
})

test('the reader: a folder made and removed in a hook or a finally passes; made alone, or removed in the test body only, fails', () => {
  assert.equal(makesFolder("const dir = await mkdtemp(join(tmpdir(), 'kinds-'))"), true)
  assert.equal(makesFolder("const dir = mkdtempSync(join(tmpdir(), 'kinds-'))"), true)
  assert.equal(makesFolder("const dir = await testDir('kinds-')"), false)
  assert.equal(removes("const dir = await mkdtemp(p)\nawait writeStore(dir)"), false)
  assert.equal(removes("const dir = await mkdtemp(p)\nawait rm(dir, { recursive: true })"), false, 'a removal at the end of the body is skipped by a failure')
  assert.equal(removes("const dir = await mkdtemp(p)\ntry { await go(dir) } finally { await rm(dir, { recursive: true }) }"), true)
  assert.equal(removes("const dir = await mkdtemp(p)\nt.after(() => rmSync(dir, { recursive: true }))"), true)
  assert.equal(removes("const root = mkdtempSync(p)\nafter(() => removeDir(root))"), true)
  assert.equal(removes("const dir = await testDir('kinds-')"), true)
  assert.equal(removes("const dir = await tempDir(t, 'kinds-')"), true)
})

/** Runs a test file that makes one folder with testDir() and writes its path to `told`; returns { status, dir }. */
function runOne(body, env = {}) {
  const root = mkdtempSync(join(tmpdir(), 'temp-leaks-'))
  try {
    const told = join(root, 'dir.txt')
    const file = join(root, 'one.test.mjs')
    const helper = pathToFileURL(join(TEST, 'tempDir.mjs')).href
    writeFileSync(file, [
      "import test from 'node:test'",
      "import { writeFileSync } from 'node:fs'",
      `import { testDir } from ${JSON.stringify(helper)}`,
      'const fresh = async () => ({ dir: await testDir(\'temp-leaks-one-\') })',
      `test('one', async () => { const { dir } = await fresh(); writeFileSync(${JSON.stringify(told)}, dir); writeFileSync(dir + '/store.md', 'x'); ${body} })`,
      '',
    ].join('\n'))
    // A run of its own: not a child of this run's test runner (NODE_TEST_CONTEXT), and KEEP_TEST_TEMP only when the case sets it.
    const env2 = { ...process.env, NODE_TEST_CONTEXT: undefined, KEEP_TEST_TEMP: undefined, ...env }
    const run = spawnSync(process.execPath, ['--test', file], { encoding: 'utf8', windowsHide: true, timeout: 60_000, env: env2 })
    assert.ok(existsSync(told), `the one test ran: ${run.stdout}${run.stderr}`.slice(0, 2000))
    return { status: run.status, dir: readFileSync(told, 'utf8') }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}

test('testDir() removes its folder when the test ends, also when it fails, and keeps it with KEEP_TEST_TEMP=1', () => {
  const passed = runOne('')
  assert.equal(passed.status, 0)
  assert.equal(existsSync(passed.dir), false, 'removed after a passing test')
  const failed = runOne("throw new Error('boom')")
  assert.equal(failed.status, 1)
  assert.equal(existsSync(failed.dir), false, 'removed after a failing test')
  const kept = runOne('', { KEEP_TEST_TEMP: '1' })
  assert.equal(kept.status, 0)
  try {
    assert.equal(existsSync(kept.dir), true, 'kept with KEEP_TEST_TEMP=1')
  } finally {
    rmSync(kept.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
