// B1707 (chat 1, 2026-12-01): a shortage of open files (EMFILE in this process, ENFILE on the PC) is tried again, and never
// empties a kept file. The real case: 14 November, 12:10:50 to 12:10:58, five such errors in board-errors.log. On Windows a
// failed open has made its file already ('wx': the same name then gives EEXIST), and a plain writeFile has emptied the file
// it should replace. So each try of a new file beside takes a new name, and no kept file is written plainly.
// Also writeFeedback (B1707 part 3) and the loop claim, which must answer a shortage with an error.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { appendFile, mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { writeFeedback } from '../src/pictures.mjs'
import { loopOwner } from '../src/supervisor/loop.mjs'
import { tempDir } from './tempDir.mjs'

const real = { open, writeFile, rename, rm, readFile, appendFile, readdir, stat, mkdir }
const busy = code => Object.assign(new Error(`${code}: made up`), { code })
const program = fileURLToPath(new URL('./shortageProgram.mjs', import.meta.url))

/** Runs the program in `mode` in a folder of its own: its JSON, and the files left beside in that folder. */
async function shortage(t, mode) {
  const dir = await tempDir(t, 'shortage-')
  const child = spawn(process.execPath, [program, dir, mode], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true })
  let text = ''
  child.stdout.on('data', part => { text += part })
  const code = await new Promise(done => child.on('close', done))
  assert.equal(code, 0, text)
  const beside = (await readdir(dir, { recursive: true })).filter(name => name.endsWith('.tmp'))
  return { ...JSON.parse(text), beside }
}
/** B1766: every shortage the program made stopped on EMFILE; one that stopped on anything else was never a shortage, and says so. */
const madeShortages = run => {
  assert.ok(run.fills.length >= 1, 'no shortage made at all')
  for (const one of run.fills) assert.equal(one.code, 'EMFILE', `no shortage made: ${one.code} after ${one.count} files (${one.stage})`)
}
/**
 * B1766 (chat 1's check of a9060cf9): each read that started a shortage is in the order. The app account's has a read after it
 * (config.json, then the record), which says what it came to; the project settings are read only once (codeJobs writeRules), so
 * project2 has no read after its own: its shortage made is what is there to see.
 */
const readsMarked = run => {
  assert.ok(run.order.some(line => line.startsWith('config.json read: the first read after it: ')), `config.json: no result of its first read in the order ${JSON.stringify(run.order)}`)
  assert.ok(run.order.some(line => line.startsWith('project2/.claude/settings.local.json read: shortage made (EMFILE ')), `project2: its read made no shortage: ${JSON.stringify(run.order)}`)
}
const onWindows = { skip: process.platform !== 'win32' && 'the count of open files is Windows\' own; elsewhere it can be very high' }

test('B1707: no file can be opened for good: each read and write gives up with its error after its tries, and every kept file is as it was', onWindows, async t => {
  const run = await shortage(t, 'good')
  madeShortages(run)
  assert.equal(run.code, 'EMFILE')
  readsMarked(run)
  for (const one of run.out.filter(one => one.name !== 'app account')) assert.notEqual(one.out, 'worked', `${one.name} met the shortage`)
  for (const one of run.out.filter(one => ['read', 'append', 'writeAtomic', 'store item', 'lag log', 'project settings, after their read', 'store item, after its read', 'lag log, after its read'].includes(one.name))) assert.equal(one.out, 'EMFILE', one.name)
  // B1707 (chat 1's review): the store's, the goal map's and the lag log's own write met the shortage too (their read came before it).
  assert.equal(run.out.find(one => one.name === 'goal map, after its read').out, 'write')
  assert.ok(run.out.find(one => one.name === 'read').ms >= 350, 'tried again (40 + 80 + 120 + 160 ms), not given up at once')
  assert.deepEqual(run.after, run.old, 'nothing emptied or torn')
  assert.deepEqual(run.beside, [], 'nothing left beside')
  // B1707 (chat 1's review of e9ed23bb): the write itself met the shortage, at its first new file beside the target.
  // B1766: the order holds the result of each write's first open beside (opened, or failed with its code), whatever it was.
  for (const name of ['store2/names.json', 'goals2.md', 'lag2.jsonl']) assert.ok(run.order.some(line => line.startsWith(`${name} write: the write's first open beside: `)), `${name}: no result of its first open in the order ${JSON.stringify(run.order)}`)
  for (const name of ['store2/names.json', 'goals2.md', 'lag2.jsonl']) assert.ok(run.shortAtWrite[name] >= 1, `${name}: its write met the shortage`)
})

test('B1707: a shortage that ends while they try again: every read and write works, once', onWindows, async t => {
  const run = await shortage(t, 'ends')
  madeShortages(run)
  assert.equal(run.code, 'EMFILE')
  assert.deepEqual(run.out.filter(one => one.out !== 'worked'), [])
  // B1766: the first stage's shortage ends on the first EMFILE one of the seven met: so at least one first try met it, and each says what it came to.
  assert.deepEqual(Object.keys(run.firstStage).sort(), ['append', 'goal map', 'lag log', 'project settings', 'read', 'store item', 'writeAtomic'])
  readsMarked(run)
  assert.ok(Object.values(run.firstStage).every(one => one.first !== null), `every one of the seven has a first try: ${JSON.stringify(run.firstStage)}`)
  // The first stage ended on an event (a run that met it), after that run's first try, never on a clock.
  const ended = run.order.findIndex(line => line.startsWith('first stage: shortage ended ('))
  const met = run.order.findIndex(line => /^first stage: [^:]+'s first try: failed EMFILE/.test(line))
  assert.ok(ended >= 0 && !run.order[ended].includes('(clock)') && met >= 0 && met < ended, `the first stage ends on an event, after a run met it: ${JSON.stringify(run.order)}`)
  assert.ok(Object.values(run.firstStage).some(one => one.met), `no first-stage run met the shortage; their first tries: ${JSON.stringify(run.firstStage)}; the order was ${JSON.stringify(run.order)}`)
  const { after } = run
  assert.equal(after['full.json'], '{"a":2}')
  assert.equal(after['log.jsonl'], '{"n":1}\n{"n":2}\n', 'appended once')
  assert.deepEqual(JSON.parse(after['store/names.json']), { names: { new: 1 } })
  assert.equal(after['goals.md'], '# Goals\n- [ ] G1 Old\n- [ ] G2 New\n')
  for (const name of ['project/.claude/settings.local.json', 'project2/.claude/settings.local.json']) assert.deepEqual(JSON.parse(after[name]).permissions.allow, ['Old', 'New'], name)
  assert.equal(after['lag.jsonl'].trim().split('\n').length, 1, 'the old line dropped')
  // B1707 (chat 1's review): their write met the shortage (the read came before it), and its result is there once.
  assert.deepEqual(JSON.parse(after['store2/names.json']), { names: { new: 1 } })
  assert.equal(after['goals2.md'], '# Goals\n- [ ] G1 Old\n- [ ] G2 New\n')
  assert.equal(after['lag2.jsonl'].trim().split('\n').length, 1)
  assert.deepEqual([JSON.parse(after['board/app-account.json']).by, JSON.parse(after['board/app-account.json']).kept], ['person', 'yes'], 'the record\'s other fields kept')
  assert.deepEqual(run.beside, [])
  // B1766: the order holds the result of each write's first open beside (opened, or failed with its code), whatever it was.
  for (const name of ['store2/names.json', 'goals2.md', 'lag2.jsonl']) assert.ok(run.order.some(line => line.startsWith(`${name} write: the write's first open beside: `)), `${name}: no result of its first open in the order ${JSON.stringify(run.order)}`)
  // The write's first open beside is marked before its shortage ends.
  for (const name of ['store2/names.json', 'goals2.md', 'lag2.jsonl']) {
    const result = run.order.findIndex(line => line.startsWith(`${name} write: the write's first open beside: failed EMFILE`))
    const over = run.order.findIndex(line => line.startsWith(`${name} write: shortage ended (the write met it)`))
    assert.ok(result >= 0 && over > result, `${name}: the result comes before the shortage ends: ${JSON.stringify(run.order)}`)
  }
  for (const name of ['store2/names.json', 'goals2.md', 'lag2.jsonl']) assert.ok(run.shortAtWrite[name] >= 1, `${name}: its write met the shortage, and tried again; the order was ${JSON.stringify(run.order)}`)
})

test('B1707: the board\'s kept files are never written plainly: the project\'s settings, the app\'s account record and the lag log go beside and in place', async () => {
  const source = name => readFile(new URL(`../src/${name}`, import.meta.url), 'utf8')
  assert.match(await source('codeJobs.mjs'), /await writeAtomic\(file, next\.text, fs\)/)
  assert.match(await source('appAccount.mjs'), /await writeAtomic\(record, `\$\{JSON\.stringify\(recorded, null, 2\)\}\\n`, fs\)/)
  assert.match(await source('lag.mjs'), /write = writeUnflushed \}\) \{/)
  assert.match(await source('lag.mjs'), /if \(kept\.dropped > 0\) await write\(file, kept\.text\)/)
  for (const name of ['codeJobs.mjs', 'appAccount.mjs', 'lag.mjs']) assert.doesNotMatch(await source(name), /(?<![\w.])writeFile\((file|record), /, name)
})

test('B1707: writeFeedback keeps the person\'s answers when a reader holds the file once: its rename is tried again', async t => {
  const dir = await tempDir(t)
  const demo = join(dir, 'demo.html')
  let refused = 0
  const once = { ...real, rename: async (from, to) => { if (refused++ === 0) throw busy('EPERM'); return rename(from, to) } }
  await writeFeedback(demo, { rounds: [{ n: 1 }] }, once)
  assert.ok(refused >= 2, `${refused} renames: the refused one, then one that worked (or more, held by a scanner)`)
  assert.deepEqual(JSON.parse(await readFile(join(dir, 'feedback.json'), 'utf8')), { rounds: [{ n: 1 }] })
  assert.deepEqual(await readdir(dir), ['feedback.json'])
})

test('B1707: the loop claim answers a shortage of open files with its error, never as another process\'s claim', async () => {
  const short = async () => { throw busy('EMFILE') }
  const taken = async () => { throw busy('EEXIST') }
  for (const claim of [{ create: short, read: async () => null, remove: async () => {} }, { create: taken, read: short, remove: async () => {} }]) {
    const ask = loopOwner({ read: async () => null, write: async () => {}, claim, alive: () => false, pid: process.pid, port: 4310, now: Date.now })
    await assert.rejects(ask(), { code: 'EMFILE' })
  }
})
