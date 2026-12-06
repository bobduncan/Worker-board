// B1708: the sync check goes on when one of its two files (sync.json, supervisor.json) can't be saved or read. The real supervisor, its
// rules, loop record, syncPorts, readKept, writeAtomic, file store and sendOnce, with made-up chats; a look every 3 minutes; a failed save
// is a made-up EPERM. Made from logs/sync-files-trial/keep-trial.mjs.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { fileStore } from '../src/store.mjs'
import { sendOnce } from '../src/work/deliver.mjs'
import { createSupervisor, syncPorts } from '../src/supervisor/index.mjs'
import { loopRecord } from '../src/loops.mjs'
import { rebuildMarks } from '../src/rebuildMarks.mjs'
import { readKept, writeAtomic } from '../src/write.mjs'
import { writeStore } from '../src/work/store.mjs'
import { workWords } from '../src/say.mjs'
import { syncRunner } from '../src/supervisor/loop.mjs'

const MIN = 60_000
const START = new Date(2026, 10, 30, 10, 0).getTime()
const KEEP = { messageMs: 600_000, answerMs: 172_800_000, pause: null }
const LEAD = { name: 'Lead', isMain: true, isLeftover: false, state: 'working', isRunning: true, session: 's-Lead' }
const item = head => ({ head: new Map(Object.entries(head)), sections: new Map() })
// Painter was paused for the limit and doesn't go on: a word to it at once, a note to Main after 12 minutes.
// Mason's card says it works, but its chat makes no call (no time of its own): an incident once the board has seen that for 10 minutes.
const STATE = { chatPrefix: '', limits: {}, pause: null, today: [], advisor: null, advisorHelper: null, chats: [
  LEAD,
  { name: 'Painter', isMain: false, isLeftover: false, state: 'suspended', isRunning: true, suspended: { isBack: true, since: START - 90 * MIN, until: START - MIN } },
  { name: 'Mason', isMain: false, isLeftover: false, state: 'working', isRunning: false, session: 's-Mason' },
] }
const ITEMS = new Map([['B5', item({ Id: 'B5', Kind: 'step', Title: 'Step B5', State: 'in progress', Owner: 'Painter', Since: '2026-11-30 09:00' })],
  // Ghost is gone from the list: its step goes back on the list once the board has missed it for 30 minutes.
  ['B7', item({ Id: 'B7', Kind: 'step', Title: 'Step B7', State: 'in progress', Owner: 'Ghost', Since: '2026-11-30 09:00' })]])

/** `saves` and `reads`: per file (sync, supervisor), the looks at which it can't be saved or read. `other`: another board writes sync.json. */
async function play({ saves = {}, reads = {}, restarts = [], looks = 14, other = [], checkAt = [] }) {
  const root = await mkdtemp(join(tmpdir(), 'keep-'))
  const dir = join(root, 'work')
  const files = { sync: join(root, 'sync.json'), syncBefore: join(root, 'none.json'), supervisor: join(root, 'supervisor.json') }
  const nameOf = file => Object.keys(files).find(key => files[key] === file)
  await writeStore(dir, { items: new Map(), activities: [] }, undefined, { now: START })
  let clock = START
  let look = 0
  let n = 0
  const out = []
  let store
  let loops
  let tick
  let saved = 0
  let supervisor
  const fails = []
  const tries = []
  const checks = []
  const start = async () => {
    store = await fileStore(join(root, 'data'), clock)
    loops = loopRecord({ now: () => clock, write: () => {} })
    const marks = rebuildMarks()
    supervisor = createSupervisor({
      ...syncPorts({
        marks, keeper: async () => null, readFresh: async () => ({ items: ITEMS }), repos: () => [], leftoverRules: () => ({}), listsProcesses: false, files,
        kept: async (file, parse) => {
          if ((reads[nameOf(file)] ?? []).includes(look)) return null // what the server's `kept` answers for a file that can't be read
          return (await readKept(file, clock, undefined, { parse })).value
        },
        write: async (file, text) => {
          tries.push([look, nameOf(file)])
          if ((saves[nameOf(file)] ?? []).includes(look)) throw new Error(`EPERM: operation not permitted, rename '${nameOf(file)}.json.1.00000000.tmp' -> '${nameOf(file)}.json'`)
          saved += 1
          return writeAtomic(file, text)
        },
        thread: () => ({ run: async () => ({ code: 0, out: '' }), block: () => {} }),
      }),
      items: async () => ITEMS, bases: async () => [], branches: async () => [], leftovers: async () => [],
      state: async () => STATE, outbox: () => store.outbox(), refused: () => [], keep: KEEP,
      apply: async body => {
        if (body.action === 'note' && body.to === 'main') for (const line of body.text.slice(1)) out.push(`look ${look}: to Main: ${line.slice(2)}`)
        if (body.action === 'advance') out.push(`look ${look}: ${body.id} goes back on the list`)
        if (body.action === 'incident') { out.push(`look ${look}: incident ${body.key}`); return { ok: true, result: { id: 'X1' } } }
        return { ok: true, result: {} }
      },
      wake: async ({ chat, id, text, key }) => sendOnce({ dir, key: `sync ${key}`, words: { ...workWords(chat, id, text), kind: 'sync', syncKey: key }, outbox: store, now: clock, newId: () => `w${(n += 1)}`, keep: KEEP }),
      clean: async () => ({ ok: true }), now: () => clock, loops, settings: {},
      timers: { setInterval: (fn, ms) => { if (tick === undefined || ms > MIN) tick = fn; return 1 }, clearInterval: () => {} },
    })
    tick = undefined
    supervisor.start()
  }
  await start()
  for (look = 1; look <= looks; look += 1) {
    if (restarts.includes(look)) { await start(); out.push(`look ${look}: (the board restarted)`) }
    if (other.includes(look)) {
      const now = JSON.parse(await readFile(files.sync, 'utf8').catch(() => '{"noted":[],"seen":{}}'))
      await writeFile(files.sync, JSON.stringify({ ...now, noted: [...now.noted, 'written by another board'] }))
    }
    await tick()
    if (checkAt.includes(look)) checks.push((await supervisor.checkNow()).run !== null)
    const failing = loops.failing().map(one => `${one.name}: "${one.words}" (${String(one.error).slice(0, 60)})`).join(' + ')
    out.push(`look ${look}: failing: ${failing || 'nothing'}`)
    fails.push(loops.failing().map(one => one.name))
    clock += 3 * MIN
  }
  const sync = JSON.parse(await readFile(files.sync, 'utf8').catch(() => 'null'))
  const memory = JSON.parse(await readFile(files.supervisor, 'utf8').catch(() => 'null'))
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  return { out, tries, fails, checks, sync: sync?.noted ?? null, seen: memory === null ? null : Object.keys(memory.seen ?? {}), words: store.outbox().length, saved }
}


const lookOf = (done, pattern) => done.out.flatMap(line => { const hit = /^look (\d+): (.*)$/.exec(line); return hit !== null && pattern.test(hit[2]) ? [Number(hit[1])] : [] })
/** What the people get: Main's notes, the incidents and the step put back, each with its looks. */
const gets = done => ({
  note: lookOf(done, /^to Main: Painter did not go on/), mason: lookOf(done, /^incident working-not-running Mason/), painter: lookOf(done, /^incident stale-suspended Painter/),
  undelivered: lookOf(done, /^incident undelivered Painter/), back: lookOf(done, /^B7 goes back on the list/), repeats: lookOf(done, /^incident repair-repeats/),
})
const span = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i)
const all = span(1, 14)
const from = first => span(first, 14)
const CONTROL = { note: [5], mason: span(3, 14), painter: span(5, 14), undelivered: span(5, 10), back: span(11, 14), repeats: [13, 14] }
const rows = (done, names) => done.fails.map((one, index) => (one.join('+') === names.join('+') ? index + 1 : null)).filter(look => look !== null)
const without = (...keys) => Object.fromEntries(Object.entries(CONTROL).filter(([key]) => !keys.includes(key)))

test('B1708 control: nothing fails: one note, the incidents and the step at their looks, no row, both files hold what they should', async () => {
  const done = await play({})
  assert.deepEqual(gets(done), CONTROL)
  assert.deepEqual(done.fails.flat(), [])
  assert.deepEqual(done.sync, ['limit-back Painter 1796023800000'])
  assert.deepEqual(done.seen, ['stale-suspended Painter', 'working-not-running Mason'])
  assert.equal(done.words, 1)
})

for (const [name, other, rowName] of [['sync.json', 'sync', 'sync-file'], ['supervisor.json', 'supervisor', 'supervisor-file']]) {
  const looksOf = (first, last) => span(first, last)
  test(`B1708 ${name}: a save that fails once (at the look of the note) never ends the run: nobody is told twice, the row shows at that look and goes at the next good save`, async () => {
    const done = await play({ saves: { [other]: [5] } })
    assert.deepEqual(gets(done), CONTROL)
    assert.deepEqual(rows(done, [rowName]), [5])
    assert.deepEqual(done.fails.flat().filter(one => one !== rowName), [])
    assert.deepEqual(done.sync, ['limit-back Painter 1796023800000'], 'the file holds everything after the first good save')
    assert.deepEqual(done.seen, ['stale-suspended Painter', 'working-not-running Mason'])
  })
  test(`B1708 ${name}: no save from look 5 to 8, then it works: the same notes and incidents, the row for looks 5 to 8 only`, async () => {
    const done = await play({ saves: { [other]: looksOf(5, 8) } })
    assert.deepEqual(gets(done), CONTROL)
    assert.deepEqual(rows(done, [rowName]), looksOf(5, 8))
    assert.deepEqual(done.sync, ['limit-back Painter 1796023800000'])
    assert.deepEqual(done.seen, ['stale-suspended Painter', 'working-not-running Mason'])
  })
  test(`B1708 ${name}: no save works from look 5 on (and at every look): the same notes and incidents, each note once; an owed save goes again at each look with nothing new`, async () => {
    for (const first of [1, 5]) {
      const done = await play({ saves: { [other]: from(first) } })
      assert.deepEqual(gets(done), CONTROL, `from look ${first}`)
      assert.deepEqual(rows(done, [rowName]), from(first), `from look ${first}`)
    }
    const failing = await play({ saves: { [other]: from(5) } })
    assert.deepEqual(failing.tries.filter(([look, file]) => file === other && look >= 5).map(([look]) => look), from(5), 'one try at every look, also with nothing new')
  })
}

test('B1708 the two files have a row each: one failing never shows or clears the other', async () => {
  const both = await play({ saves: { sync: all, supervisor: all } })
  assert.deepEqual(gets(both), CONTROL)
  assert.deepEqual(rows(both, ['sync-file', 'supervisor-file']), all)
  const one = await play({ saves: { sync: all, supervisor: [2, 3] } })
  assert.deepEqual(rows(one, ['sync-file']), [1, ...span(4, 14)])
  assert.deepEqual(rows(one, ['sync-file', 'supervisor-file']), [2, 3], 'the supervisor row goes at its next good save, the sync row stays')
  assert.equal(both.sync, null)
  assert.equal(both.seen, null)
})

test('B1708 a restart while saves fail: each note may go once more (sync.json) and what the rules watch starts anew (supervisor.json)', async () => {
  const sync = await play({ saves: { sync: from(5) }, restarts: [8] })
  assert.deepEqual(gets(sync), { ...CONTROL, note: [5, 8] })
  const supervisor = await play({ saves: { supervisor: all }, restarts: [8] })
  assert.deepEqual(gets(supervisor), { ...CONTROL, mason: [...span(3, 7), ...span(10, 14)] })
})

test('B1708 a file that can not be read at one look changes nothing: memory counts, nobody is told twice, no incident is late', async () => {
  for (const [file, look] of [['sync', 8], ['supervisor', 3]]) {
    const done = await play({ reads: { [file]: [look] } })
    assert.deepEqual(gets(done), CONTROL, `${file} at look ${look}`)
    assert.deepEqual(done.fails.flat(), [])
  }
  const both = await play({ saves: { sync: from(5) }, reads: { sync: [8] } })
  assert.deepEqual(gets(both), CONTROL, 'a save owed and a read failing')
})

test('B1708 the keys another board wrote to sync.json count while a save is owed, and memory counts for the rest', async () => {
  const done = await play({ saves: { sync: from(5) }, other: [7] })
  assert.deepEqual(gets(done), CONTROL)
  assert.deepEqual(done.sync, ['written by another board'])
})

test('B1708 "Check now" gets its answer while a save fails', async () => {
  const done = await play({ saves: { sync: all, supervisor: all }, checkAt: [4, 9] })
  assert.deepEqual(done.checks, [true, true])
})

test('B1708 a process\'s first run starts empty when a file is not there, as before', async () => {
  const done = await play({ looks: 5 })
  assert.deepEqual(gets(done).note, [5])
})

test('B1708 a save port that throws at once (not a rejected promise) ends nothing either', async () => {
  const marks = rebuildMarks()
  const told = []
  const shown = []
  const runner = syncRunner({
    state: async () => ({ chats: [], chatPrefix: '' }), items: async () => new Map(), outbox: () => [], refused: () => [],
    apply: async body => { told.push(body.action); return { ok: true, result: {} } }, wake: async () => null, now: () => 1_000_000, marks: marks.job('sync'),
    noted: { load: async () => ({ noted: [], seen: {} }), save: () => { throw new Error('EPERM at once') } },
    memory: { load: async () => null, save: () => { throw new Error('EPERM at once') } },
    saved: (name, error) => shown.push([name, error?.message ?? null]),
  }, [{ id: 'sees', kind: 'repair', says: 'x', check: (view, ctx) => { ctx.observed.push('a thing'); return [] } }],
    [{ id: 'watches', kind: 'watch', says: 'y', check: (view, ctx) => { ctx.observed.push('another thing'); return [] } }])
  await runner.run()
  await runner.run()
  assert.deepEqual(shown, [['sync', 'EPERM at once'], ['supervisor', 'EPERM at once'], ['sync', 'EPERM at once'], ['supervisor', 'EPERM at once']], 'both throw at once: the run goes on, each is shown, and each is owed and tried again at the next run')
})

test('B1708 real files (Windows): an ordinary read handle on a file refuses its save; the row shows, and once the handle is closed the next save clears it', { skip: process.platform !== 'win32' }, async () => {
  const { open } = await import('node:fs/promises')
  const root = await mkdtemp(join(tmpdir(), 'keep-real-'))
  const file = join(root, 'supervisor.json')
  try {
    await writeFile(file, '{}')
    const handle = await open(file, 'r')
    let failure = null
    try { await writeAtomic(file, '{"a":1}') } catch (error) { failure = error }
    await handle.close()
    if (failure === null) return // this PC lets a rename over an open file: nothing to show here
    assert.match(String(failure.code ?? failure.message), /EPERM|EBUSY|EACCES/)
    await writeAtomic(file, '{"a":2}')
    assert.equal(await readFile(file, 'utf8'), '{"a":2}')
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('B1708 while a save is owed the keys in the file count too: after the good save the file holds its own and another board\'s keys', async () => {
  const done = await play({ saves: { sync: [5, 6, 7, 8] }, other: [7] })
  assert.deepEqual(gets(done), CONTROL)
  assert.deepEqual([...done.sync].sort(), ['limit-back Painter 1796023800000', 'written by another board'])
})
