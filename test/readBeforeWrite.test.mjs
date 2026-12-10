// B1707 (chat 1's review of 98b6031b): a read whose result is written back over the same file. Its write now tries a shortage of
// open files again for about 0.45 s, so a read that took every error as "empty" could let a shortage that ended in between replace
// the kept file, with "ok" as the answer (the PC's list of boards went from [4310, 4330] to [4350]). Now such a read is tried again,
// only a file that is not there is empty (or one that does not parse, where the code took that before), and any other error
// stops the write. Each case: the read meets the shortage for all its tries, the write would work, and the kept file keeps its text.
// Made-up EMFILE at the read only (real files otherwise); the mutants put back each read's old form.

import assert from 'node:assert/strict'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'

import { accountWatch } from '../src/appAccount.mjs'
import { PROVIDER_ASKS_FILE, assetQueue } from '../src/assetQueue.mjs'
import { newAsset } from '../src/assets.mjs'
import { rewrite, files as goalFiles } from '../src/goalsWrite.mjs'
import { keptReadingsForWrite, readingsKeeper, writeBackReadings } from '../src/limitReadings.mjs'
import { readFeedback } from '../src/pictures.mjs'
import { noteBoardWrite } from '../src/planWrite.mjs'
import { registerHome, unregisterHome } from '../src/ports.mjs'
import { startSetup } from '../src/providers/setup.mjs'
import { writeView } from '../src/work/view.mjs'
import { tempDir } from './tempDir.mjs'

const short = () => Object.assign(new Error('EMFILE: too many open files, open'), { code: 'EMFILE' })
/** readFile that meets a shortage for every read of `file` (each of again's five tries), and reads every other file. */
const shortFor = file => {
  const seen = { reads: 0 }
  const read = async (path, ...rest) => {
    if (path === file) { seen.reads += 1; throw short() }
    return readFile(path, ...rest)
  }
  return { read, seen }
}

test('B1707: the PC\'s list of boards: register and unregister write nothing over a list they could not read', async t => {
  const dir = await tempDir(t)
  const file = join(dir, 'boards.json')
  const [a, b] = [join(dir, 'a'), join(dir, 'b')]
  await mkdir(a)
  await mkdir(b)
  const list = `${JSON.stringify({ boards: [{ project: a, folder: a, port: 4310 }, { project: b, folder: b, port: 4330 }] }, null, 2)}\n`
  await writeFile(file, list)
  const { read, seen } = shortFor(file)
  await assert.rejects(registerHome(file, { project: join(dir, 'c'), folder: join(dir, 'c'), port: 4350 }, { read }), { code: 'EMFILE' })
  assert.equal(seen.reads, 5, 'tried again first')
  await assert.rejects(unregisterHome(file, a, { read }), { code: 'EMFILE' })
  assert.equal(await readFile(file, 'utf8'), list)
  // Not there: an empty list, as before.
  const fresh = join(dir, 'fresh.json')
  assert.deepEqual((await registerHome(fresh, { project: a, folder: a, port: 4310 })).map(one => one.port), [4310])
})

test('B1707: the providers\' setup: a finished setup.json that could not be read is never written over with an empty one', async t => {
  const dir = await tempDir(t)
  const file = join(dir, 'setup.json')
  const done = `${JSON.stringify({ done: ['visual'], finished: true })}\n`
  await writeFile(file, done)
  await assert.rejects(startSetup(file, { hasProvidersKey: false, read: shortFor(file).read }), { code: 'EMFILE' })
  assert.equal(await readFile(file, 'utf8'), done)
  // Not there: the setup starts, as before.
  assert.equal(await startSetup(join(dir, 'new', 'setup.json'), { hasProvidersKey: false }), true)
})

test('B1707: the backlog view: a hand-edited view that could not be read is never written over without its copy (either read)', async t => {
  const dir = await tempDir(t)
  const file = join(dir, 'backlog.md')
  const hand = '<!-- generated -->\nmy own words\n'
  await writeFile(file, hand)
  const store = { dir: join(dir, 'work'), items: new Map(), activities: [], preamble: [] }
  await mkdir(store.dir)
  await writeFile(join(store.dir, 'view.json'), `${JSON.stringify({ hash: 'not the hand edit' })}\n`)
  const fs = { readFile: shortFor(file).read, writeFile, rename, rm, mkdir, copyFile: async () => assert.fail('no copy') }
  const done = await writeView(store, file, fs)
  assert.equal(done.ok, false)
  assert.match(done.why, /EMFILE/)
  assert.equal(await readFile(file, 'utf8'), hand)
  const record = join(store.dir, 'view.json')
  const recordShort = await writeView(store, file, { ...fs, readFile: shortFor(record).read })
  assert.equal(recordShort.ok, false, 'the record that tells a hand edit apart could not be read either')
  assert.equal(await readFile(file, 'utf8'), hand)
})

test('B1707: the kept limit readings: a file that could not be read throws; not there or not JSON is none', async t => {
  const dir = await tempDir(t)
  const file = join(dir, 'limit-readings.json')
  await writeFile(file, JSON.stringify([{ at: 1, fiveHour: { used: 40, resetsAt: 2 }, week: null }]))
  await assert.rejects(keptReadingsForWrite(file, shortFor(file).read), { code: 'EMFILE' })
  assert.equal((await keptReadingsForWrite(file)).length, 1)
  assert.deepEqual(await keptReadingsForWrite(join(dir, 'none.json')), [])
  await writeFile(file, '[{"at":')
  assert.deepEqual(await keptReadingsForWrite(file), [])
})

test('B1707 (chat 1\'s review of 8929fb65): after a read that failed, the state keeps the last readings read, and nothing is written over the file', async t => {
  const dir = await tempDir(t)
  const file = join(dir, 'limit-readings.json')
  const kept = [{ at: 1, fiveHour: { used: 97, resetsAt: 2 }, week: null }]
  await writeFile(file, JSON.stringify(kept))
  let isShort = false
  const keeper = readingsKeeper(() => keptReadingsForWrite(file, (path, ...rest) => (isShort ? Promise.reject(short()) : readFile(path, ...rest))))
  const writes = []
  const write = async text => { writes.push(text) }
  const first = await keeper.look()
  assert.deepEqual([first.error, first.readings.map(one => one.fiveHour?.used)], [null, [97]])
  await writeBackReadings({ look: first, now: first.readings, write })
  assert.deepEqual(writes, [], 'nothing changed: no write, and it counts as working')
  isShort = true
  const failed = await keeper.look()
  assert.equal(failed.error.code, 'EMFILE')
  assert.deepEqual(failed.readings.map(one => one.fiveHour?.used), [97], 'the 5-hour stop stays: the last readings read')
  // The build adds a newer reading: still nothing is written while the read failed, and the failure is thrown (shown by its loop).
  await assert.rejects(writeBackReadings({ look: failed, now: [...failed.readings, { at: 3, fiveHour: null, week: { used: 10, resetsAt: 4 } }], write }), { code: 'EMFILE' })
  assert.deepEqual(writes, [])
  assert.equal(await readFile(file, 'utf8'), JSON.stringify(kept))
  // Before the first read that worked: none.
  assert.deepEqual((await readingsKeeper(() => Promise.reject(short())).look()).readings, [])
  isShort = false
  const back = await keeper.look()
  await writeBackReadings({ look: back, now: [{ at: 5, fiveHour: { used: 20, resetsAt: 6 }, week: null }], write })
  assert.equal(writes.length, 1, 'a read that worked: a change is written')
})

test('B1707: the server builds the state from the kept readings and writes them back in one loop run each', async () => {
  const server = await readFile(new URL('../server.mjs', import.meta.url), 'utf8')
  assert.match(server, /const readingsOnDisk = async \(\) => \(READINGS_FILE === null \? \[\] : keptReadingsForWrite\(READINGS_FILE\)\)/)
  assert.match(server, /const readingsKept = readingsKeeper\(readingsOnDisk\)/)
  assert.match(server, /const keptReadings = readingsLook\.readings/)
  // B1725: the write-back reads the file again and merges in the same run; both writes keep per account (keptNow).
  assert.match(server, /await loops\.run\('limit-readings', \(\) => writeBackReadings\(\{ look: readingsLook, now: state\.limitReadings, write: text => writeAtomic\(READINGS_FILE, text\), reread: readingsOnDisk, merge: keptNow \}\)\)/)
  assert.match(server, /await loops\.run\('limit-readings', async \(\) => writeAtomic\(READINGS_FILE, JSON\.stringify\(keptNow\(\[\.\.\.\(await readingsOnDisk\(\)\), \{ \.\.\.reading, gotAt: Math\.max\(reading\.at, clock\(\)\) \}\]\)\)\)\)/)
})

test('B1707: the plan\'s record of the board\'s writes: a record that could not be read is never replaced by one file\'s line', async t => {
  const dir = await tempDir(t)
  const log = join(dir, 'plan-writes.json')
  const plan = join(dir, 'product-plan.md')
  await writeFile(plan, '# Plan\n')
  const kept = JSON.stringify({ 'other.md': { mtime: 1, partnerAt: null, ids: ['P1'], at: 1 } }, null, 1)
  await writeFile(log, kept)
  await noteBoardWrite(log, plan, null, [{ id: 'P2' }], 5, { ...goalFiles, readFile: shortFor(log).read })
  assert.equal(await readFile(log, 'utf8'), kept)
  await noteBoardWrite(log, plan, null, [{ id: 'P2' }], 5, goalFiles)
  assert.deepEqual(Object.keys(JSON.parse(await readFile(log, 'utf8'))), ['other.md', plan], 'read, it keeps the other lines')
})

test('B1707: the asset queue\'s asks: asks it could not read are never written over by this pass\'s one', async t => {
  const dir = join(await tempDir(t), 'assets')
  await mkdir(dir, { recursive: true })
  const asksFile = join(dir, PROVIDER_ASKS_FILE)
  const kept = `${JSON.stringify({ elevenlabs: { ask: 'Q1', kind: 'sound effect', at: 1 } }, null, 2)}\n`
  await writeFile(asksFile, kept)
  await newAsset(dir, { who: 'Worker 1', of: 'B1', kind: 'visual', provider: 'codex', mode: 'auto', text: 'a shield' }, 1)
  const broken = { name: 'codex', mode: 'auto', kinds: ['visual'], card: { title: 'Codex' }, check: () => ({ ok: false, state: 'broken', why: 'not signed in' }), provide: async () => ({ failed: 'no' }) }
  const queue = assetQueue({ dir, providers: { codex: broken }, fileAsk: async () => 'Q2', read: shortFor(asksFile).read })
  await assert.rejects(queue.pass(), { code: 'EMFILE' })
  assert.equal(await readFile(asksFile, 'utf8'), kept)
})

test('B1707: the app\'s account record: one that could not be read is not remembered as empty, and nothing is written over it', async t => {
  const dir = await tempDir(t)
  const sessions = join(dir, 'claude-code-sessions')
  await mkdir(sessions)
  await writeFile(join(dir, 'config.json'), JSON.stringify({ lastKnownAccountUuid: '7b36a87b-0000-4000-8000-0000000000b2' }))
  const record = join(dir, 'app-account.json')
  const kept = `${JSON.stringify({ account: '26b81206-0000-4000-8000-0000000000a1', by: 'main chat', at: 1, kept: 'yes' })}\n`
  await writeFile(record, kept)
  const { read, seen } = shortFor(record)
  let isShort = true
  const fs = { ...goalFiles, readFile: (path, ...rest) => (isShort ? read(path, ...rest) : readFile(path, ...rest)) }
  const watch = accountWatch({ appSessions: () => sessions, setting: '26b81206-0000-4000-8000-0000000000a1', record, chatHome: dir, folders: async () => [], list: async () => ({ prefix: 'P - ', main: 'Main' }), fs })
  await watch.take()
  assert.ok(seen.reads >= 5)
  assert.equal(await readFile(record, 'utf8'), kept)
  // The shortage over: the record is read anew (not remembered as empty), and its other fields stay.
  isShort = false
  await watch.take()
  assert.deepEqual([JSON.parse(await readFile(record, 'utf8')).by, JSON.parse(await readFile(record, 'utf8')).kept], ['person', 'yes'])
})

test('B1707: the person\'s demo feedback: one that could not be read throws (the Send then writes nothing); not there is none', async t => {
  const dir = await tempDir(t)
  const demo = join(dir, 'demo.json')
  const file = join(dir, 'feedback.json')
  await writeFile(file, JSON.stringify({ rounds: [{ n: 1 }] }))
  await assert.rejects(readFeedback(demo, { stat, readFile: shortFor(file).read }), { code: 'EMFILE' })
  assert.deepEqual(await readFeedback(demo), { rounds: [{ n: 1 }] })
  await writeFile(file, '{"rounds":')
  assert.equal(await readFeedback(demo), null, 'not JSON: none, as before')
  assert.equal(await readFeedback(join(dir, 'gone', 'demo.json')), null)
})

test('B1707: the goal map\'s rewrite says "gone" only for a map that is not there; one it could not read is a failed write', async t => {
  const dir = await tempDir(t)
  const file = join(dir, 'goals.md')
  await writeFile(file, '# Goals\n')
  const change = before => ({ ok: true, text: `${before}- [ ] G1 New\n` })
  assert.deepEqual(await rewrite(file, change, { ...goalFiles, readFile: shortFor(file).read }), { ok: false, why: 'write' })
  assert.equal(await readFile(file, 'utf8'), '# Goals\n')
  assert.deepEqual(await rewrite(join(dir, 'none.md'), change, goalFiles), { ok: false, why: 'gone' })
})

test('B1707: the backup load reads this PC\'s config.json and the person\'s settings strictly before it writes them', async () => {
  const load = await readFile(new URL('../src/carry/load.mjs', import.meta.url), 'utf8')
  assert.match(load, /await again\(\(\) => fs\.readFile\(join\(roots\.boardDir, 'config\.json'\), 'utf8'\)\)[^\n]*\.catch\(error => \{ if \(error\?\.code === 'ENOENT' \|\| error instanceof SyntaxError\) return roots\.config \?\? \{\}; throw error \}\)/)
  // F156 clean-up: the person's settings are read (theirsRaw) before the first write, and read again (nowRaw) just before
  // their own write, so a change made meanwhile is merged, never overwritten. Both reads go through again().
  const first = load.search(/const theirsRaw = await again\(\(\) => fs\.readFile\(roots\.userSettingsFile, 'utf8'\)\)\.catch\(absentAs\(null\)\)/)
  // The first thing load makes on disk is the backup folder (fs.mkdir), then the backup's files, then the writes.
  const firstWrite = Math.min(...['await fs.mkdir(', 'await fs.writeFile(', 'await writeAtomic('].map(call => load.indexOf(call)).filter(at => at >= 0))
  assert.ok(first > 0, 'the person\'s settings are read with again()')
  assert.ok(Number.isFinite(firstWrite) && first < firstWrite, 'the person\'s settings are read before the backup and every write')
  const reRead = load.search(/const nowRaw = await again\(\(\) => fs\.readFile\(roots\.userSettingsFile, 'utf8'\)\)\.catch\(absentAs\(null\)\)/)
  const ownWrite = load.indexOf('await writeAtomic(roots.userSettingsFile')
  assert.ok(reRead > 0 && ownWrite > reRead, 'the person\'s settings are read again just before their own write')
})
