// B1708: the sync check goes on when one of its two files (sync.json, supervisor.json) can't be saved or read. The real supervisor, its
// rules, loop record, syncPorts, readKept, writeAtomic, file store and sendOnce, with made-up chats; a look every 3 minutes; a failed save
// is a made-up EPERM. Made from logs/sync-files-trial/keep-trial.mjs.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises'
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
import { loopGate, loopOwner, syncRunner } from '../src/supervisor/loop.mjs'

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
async function play({ saves = {}, reads = {}, restarts = [], looks = 14, other = [], checkAt = [], ghostUntil = 0, painterOn = Infinity, painterAgain = Infinity, otherKeys = [], ownerAnswer = () => true, deletes = {}, rewriteSeen = [], old = false, hold = null }) {
  const root = await mkdtemp(join(tmpdir(), 'keep-'))
  const dir = join(root, 'work')
  const files = { sync: join(root, 'sync.json'), syncBefore: join(root, old ? 'old.json' : 'none.json'), supervisor: join(root, 'supervisor.json') }
  const nameOf = file => Object.keys(files).find(key => files[key] === file)
  if (old) await writeFile(files.syncBefore, JSON.stringify({ noted: ['an old key'], seen: {} }))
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
  let held = null
  const start = async () => {
    store = await fileStore(join(root, 'data'), clock)
    loops = loopRecord({ now: () => clock, write: () => {} })
    const marks = rebuildMarks()
    // The board's own gate over a made-up check, wired as server.mjs wires it: its `owns` and `heldByOther`.
    const gate = loopGate({ owner: async () => ownerAnswer(look), now: () => clock })
    supervisor = createSupervisor({
      ...syncPorts({
        marks, keeper: async () => null, readFresh: async () => ({ items: ITEMS }), repos: () => [], leftoverRules: () => ({}), listsProcesses: false, files,
        kept: async (file, parse, report) => {
          if ((reads[nameOf(file)] ?? []).includes(look)) { report?.({ missing: false }); return null } // what the server's `kept` answers for a file that can't be read
          const read = await readKept(file, clock, undefined, { parse })
          report?.({ missing: read.missing === true }) // the server's own line: server.mjs `kept`
          return read.value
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
      state: async () => ({ ...STATE, chats: [...STATE.chats.map(chat => (chat.name === 'Painter' && look >= painterOn && look < painterAgain ? { name: 'Painter', isMain: false, isLeftover: false, state: 'working', isRunning: true, session: 's-Painter', lastCall: clock } : chat)),
        ...(look < ghostUntil ? [{ name: 'Ghost', isMain: false, isLeftover: false, state: 'working', isRunning: true, session: 's-Ghost', lastCall: clock }] : [])] }), outbox: () => store.outbox(), refused: () => [], keep: KEEP,
      apply: async body => {
        if (body.action === 'note' && body.to === 'main') for (const line of body.text.slice(1)) out.push(`look ${look}: to Main: ${line.slice(2)}`)
        if (body.action === 'advance') out.push(`look ${look}: ${body.id} goes back on the list`)
        if (body.action === 'incident') { out.push(`look ${look}: incident ${body.key}`); return { ok: true, result: { id: 'X1' } } }
        return { ok: true, result: {} }
      },
      wake: async ({ chat, id, text, key }) => sendOnce({ dir, key: `sync ${key}`, words: { ...workWords(chat, id, text), kind: 'sync', syncKey: key }, outbox: store, now: clock, newId: () => `w${(n += 1)}`, keep: KEEP }),
      clean: async () => ({ ok: true }), now: () => clock, loops, settings: {}, owns: gate, heldByOther: gate.heldByOther,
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
      await writeFile(files.sync, JSON.stringify({ ...now, noted: [...now.noted, 'written by another board', ...otherKeys] }))
    }
    for (const [name, at] of Object.entries(deletes)) if (at.includes(look)) await rm(files[name], { force: true })
    if (rewriteSeen.includes(look)) {
      // Another board process wrote sync.json: every wait it saw, it saw two hours before this run began.
      const now = JSON.parse(await readFile(files.sync, 'utf8'))
      await writeFile(files.sync, JSON.stringify({ ...now, noted: [...now.noted, 'written by another board'], seen: Object.fromEntries(Object.keys(now.seen).map(key => [key, START - 120 * MIN])) }))
    }
    if (hold !== null && look === hold.at) held = await open(files.supervisor, 'r')
    if (hold !== null && look === hold.until) { await held.close(); held = null }
    await tick()
    if (checkAt.includes(look)) checks.push((await supervisor.checkNow()).run !== null)
    const failing = loops.failing().map(one => `${one.name}: "${one.words}" (${String(one.error).slice(0, 60)})`).join(' + ')
    out.push(`look ${look}: failing: ${failing || 'nothing'}`)
    fails.push(loops.failing().map(one => one.name))
    clock += 3 * MIN
  }
  await held?.close()
  const sync = JSON.parse(await readFile(files.sync, 'utf8').catch(() => 'null'))
  const memory = JSON.parse(await readFile(files.supervisor, 'utf8').catch(() => 'null'))
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  return { files: { sync, supervisor: memory }, out, tries, fails, checks, sync: sync?.noted ?? null, seen: memory === null ? null : Object.keys(memory.seen ?? {}), words: store.outbox().length, saved }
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

test('B1708 while a save is owed the keys in the file count too: after the good save the file holds its own and another board\'s keys', async () => {
  const done = await play({ saves: { sync: [5, 6, 7, 8] }, other: [7] })
  assert.deepEqual(gets(done), CONTROL)
  assert.deepEqual([...done.sync].sort(), ['limit-back Painter 1796023800000', 'written by another board'])
})

// Chat 1's review round (4f2f0410).
/** The files after the last look, without what only the look's clock changes. */
const FILES = done => done.files

test('B1708 (review 1) while sync.json is owed, `seen` comes from memory: a wait first seen after the last good save still counts its 30 minutes', async () => {
  // Ghost is on the list until look 6; sync.json holds the note of look 5 and fails from look 6, so the file never holds Ghost's wait (first seen at look 6).
  const control = await play({ ghostUntil: 6, looks: 20 })
  const owed = await play({ ghostUntil: 6, looks: 20, saves: { sync: from(6) } })
  assert.deepEqual(gets(control).back, span(16, 20), 'in the control, B7 goes back 30 minutes after look 6')
  assert.deepEqual(gets(owed), gets(control))
})

test('B1708 (review 2) real files (Windows): a read handle on supervisor.json refuses its save: the row shows at that look and is gone at the next', async t => {
  if (process.platform !== 'win32') return t.skip('a rename over an open file is refused on Windows only')
  const done = await play({ hold: { at: 3, until: 4 } })
  if (done.fails.flat().length === 0) return t.skip('this PC lets a rename go over a file with an open read handle')
  assert.deepEqual(rows(done, ['supervisor-file']), [3])
  assert.deepEqual(gets(done), CONTROL)
  assert.deepEqual(done.fails.flat(), ['supervisor-file'])
})

// 12 minutes (looks 5 to 8) stand for 3 hours: nothing in a run depends on how long a save has failed, only on whether it works; what is kept
// by day (repairs, trips) is cut by the run's own clock. One test below runs a real 3-hour window (looks 5 to 64) to show it.
const GROUPS = [['sync.json', { sync: [] }], ['supervisor.json', { supervisor: [] }], ['both', { sync: [], supervisor: [] }]]
const failing = (group, looks) => Object.fromEntries(Object.keys(group).map(name => [name, looks]))
const rowsOf = group => Object.keys(group).map(name => `${name}-file`)
const same = (done, control) => assert.deepEqual(done.files, control.files, 'the files hold what a run with no failure holds')

for (const [name, group] of GROUPS) {
  for (const [what, looks] of [['fails once (look 5)', [5]], ['fails for a window (look 5 to 8)', span(5, 8)], ['fails at every look', all]]) {
    test(`B1708 (review 3) ${name} ${what}: the control's notes, incidents and step; the rows at those looks only; the files end as the control's`, async () => {
      const control = await play({})
      const done = await play({ saves: failing(group, looks) })
      assert.deepEqual(gets(done), CONTROL)
      assert.deepEqual(rows(done, rowsOf(group)), looks)
      if (looks !== all) same(done, control)
      else for (const file of ['sync', 'supervisor']) if (group[file] === undefined) assert.deepEqual(done.files[file], control.files[file], `${file}.json, which never fails`)
    })
    test(`B1708 (review 3) ${name} ${what}, and the board restarts at look 7: the rows of the failing saves, B7 back, the files, and at most the agreed limits`, async () => {
      const control = await play({})
      const done = await play({ saves: failing(group, looks), restarts: [7] })
      const got = gets(done)
      assert.deepEqual(rows(done, rowsOf(group)), looks, 'the rows are the failing looks (a restart starts a new record)')
      if (looks.length === 1) {
        // The save of look 5 failed once; the owed save at look 6 works: the restarted process reads complete files.
        assert.deepEqual(got, CONTROL)
        same(done, control)
      } else {
        // B7 both ways: it goes back at the control's looks, except where sync.json never holds the wait (it fails at every look): then the restart starts the wait anew.
        assert.deepEqual(got.back, group.sync !== undefined && looks === all ? [] : CONTROL.back)
        assert.ok(got.note.length <= 2 && got.note.every(look => look === 5 || look === 7), `notes at ${got.note}`)
        assert.deepEqual(CONTROL.mason.filter(look => !got.mason.includes(look)).filter(look => look !== 7 && look !== 8), [])
        // The file that never fails holds what the control's holds.
        // At every look the restart starts a wait anew where sync.json never holds it, so supervisor.json (its repairs) differs from the control's then: that one file is left out.
        for (const file of ['sync', 'supervisor']) if (group[file] === undefined && !(looks === all && file === 'supervisor')) assert.deepEqual(done.files[file], control.files[file], `${file}.json, which never fails`)
      }
    })
  }
}

test('B1708 (review 3) a real 3-hour window: no save of sync.json or supervisor.json from look 5 to look 64: the same notes and incidents as with no failure', async () => {
  const control = await play({ looks: 70 })
  const done = await play({ looks: 70, saves: { sync: span(5, 64), supervisor: span(5, 64) } })
  assert.deepEqual(gets(done), gets(control))
  assert.deepEqual(rows(done, ['sync-file', 'supervisor-file']), span(5, 64))
  same(done, control)
})

test('B1708 (review 4) a sync.json that is set aside or deleted while the board runs is written again at that look: a restart after it tells nobody twice', async () => {
  const done = await play({ deletes: { sync: [8] }, restarts: [10] })
  assert.deepEqual(gets(done), CONTROL)
  const supervisor = await play({ deletes: { supervisor: [8] }, restarts: [10] })
  assert.deepEqual(gets(supervisor), CONTROL)
})

test('B1708 (review 5) losing the loop while a save is owed clears the rows; regaining it reads the files the other board process wrote', async () => {
  const done = await play({ saves: { sync: span(5, 7), supervisor: span(5, 7) }, ownerAnswer: look => !(look === 6 || look === 7), rewriteSeen: [7] })
  assert.deepEqual(rows(done, ['sync-file', 'supervisor-file']), [5])
  assert.deepEqual(done.fails.slice(5, 7), [[], []], 'the rows are gone while another process holds the loop')
  // The told key was only in this process's memory, so regaining the loop may tell it once more (the agreed limit).
  assert.deepEqual(gets(done).note, [5, 8])
  // The other board saw Ghost's wait two hours ago: at look 8 B7 goes back at once (old memory would have waited until look 11).
  assert.deepEqual(gets(done).back.slice(0, 1), [8])
  assert.ok(done.files.sync.noted.includes('written by another board'))
})

test('B1708 (review 7) the old data/sync.json is read at the first read only: never when sync.json can not be read at a later look', async () => {
  const done = await play({ old: true, reads: { sync: [8] } })
  assert.deepEqual(gets(done), CONTROL)
  assert.ok(done.files.sync.noted.includes('an old key'), 'at the first read, the old file still counts')
})

test('B1708 (review 8) the first run of a process: a file that exists but can not be read is an empty start, as documented (sync.json: the note goes once more; supervisor.json: the watch starts anew)', async () => {
  const sync = await play({ restarts: [8], reads: { sync: [8] } })
  assert.deepEqual(gets(sync).note, [5, 8])
  const supervisor = await play({ restarts: [8], reads: { supervisor: [8] } })
  assert.deepEqual(gets(supervisor).note, [5])
  assert.deepEqual(CONTROL.mason.filter(look => !gets(supervisor).mason.includes(look)), [8, 9])
})

// Chat 1's second round (e4b7e901).
test('B1708 (R1) a failed lock check is no loss: the loop is still this process\'s, so what is owed stays and nobody is told twice', async () => {
  const done = await play({ saves: { sync: from(5) }, ownerAnswer: look => (look === 6 ? null : true) })
  // Look 6 is skipped (its check failed), as before the round: no incident is filed at that look, and nothing else changes.
  const skipped = Object.fromEntries(Object.entries(CONTROL).map(([key, looks]) => [key, key === 'note' ? looks : looks.filter(look => look !== 6)]))
  assert.deepEqual(gets(done), skipped)
  assert.deepEqual(rows(done, ['sync-file']), from(5), 'the row stays through the failed check')
  // The same check, but another board process holds the loop at look 6: the process lets go (the takeover test above).
  const taken = await play({ saves: { sync: from(5) }, ownerAnswer: look => look !== 6 })
  assert.deepEqual(gets(taken).note, [5, 7], 'a real loss forgets the told key')
})

test('B1708 (R1) loopGate says whether a no was another process\'s: a failed or busy check is not', async () => {
  let at = 0
  const run = async step => {
    const gate = loopGate({ owner: step, now: () => (at += 5000) })
    const answer = await gate()
    return [answer, gate.heldByOther()]
  }
  assert.deepEqual(await run(async () => true), [true, false])
  assert.deepEqual(await run(async () => false), [false, true], 'the check answered no: another process holds the loop')
  assert.deepEqual(await run(async () => { throw new Error('EPERM on the lock') }), [false, false], 'the check failed')
})

test('B1708 (R2) the old data/sync.json is read only when sync.json is not there: at the first read of a restart it can not be read: an empty start', async () => {
  const done = await play({ old: true, restarts: [8], reads: { sync: [8] } })
  assert.deepEqual(gets(done).note, [5, 8])
  assert.ok(!done.files.sync.noted.includes('an old key'), 'the old file did not come back')
  const missing = await play({ old: true })
  assert.ok(missing.files.sync.noted.includes('an old key'), 'sync.json not there at the first read: the old file counts')
})

test('B1708 (R3) losing the loop forgets what was seen: a regain whose read gives null starts the waits anew, not from the old first-seen times', async () => {
  // Ghost leaves at look 6 (first seen), the saves fail from look 6, another process holds the loop at looks 7 and 8, sync.json can't be read at look 9.
  const kept = await play({ ghostUntil: 6, looks: 24, saves: { sync: span(6, 8) } })
  const lost = await play({ ghostUntil: 6, looks: 24, saves: { sync: span(6, 8) }, ownerAnswer: look => !(look === 7 || look === 8), reads: { sync: [9] } })
  assert.deepEqual(gets(kept).back.slice(0, 1), [16])
  assert.deepEqual(gets(lost).back.slice(0, 1), [19], 'the wait starts anew at look 9, 30 minutes before look 19')
})

test('B1708 (R4) a file that can not be read in a run with the same time as the one before is owed: its save goes again (the supervisor.json half)', async () => {
  const saved = []
  const runner = syncRunner({
    state: async () => ({ chats: [], chatPrefix: '' }), items: async () => new Map(), outbox: () => [], refused: () => [],
    apply: async () => ({ ok: true, result: {} }), wake: async () => null, now: () => 1_000_000, marks: rebuildMarks().job('sync'),
    noted: { load: async () => ({ noted: [], seen: {} }), save: async () => {} },
    memory: { load: async () => null, save: async value => { saved.push(value) } },
  }, [], [])
  await runner.run()
  const first = saved.length
  await runner.run()
  assert.equal(saved.length, first + 1, 'the second run changes nothing (the same time), yet the file that answered null is written again')
})

test('B1708 (R1) the real loopOwner under the gate: a busy or abandoned claim is no answer (no loss); only another process live lock or claim is a no', async () => {
  const ME = 100
  const OTHER = 200
  const NOW = 10_000_000
  const ask = async ({ lock = { pid: ME, port: 1, at: 0 }, create = async () => {}, claimText = null, alive = () => true }) => {
    let claimed = claimText
    const gate = loopGate({
      owner: loopOwner({
        read: async () => (lock === null ? Promise.reject(Object.assign(new Error('none'), { code: 'ENOENT' })) : JSON.stringify(lock)),
        write: async () => {},
        claim: { create: async text => { await create(text); claimed = text }, read: async () => claimed ?? Promise.reject(Object.assign(new Error('none'), { code: 'ENOENT' })), remove: async () => { claimed = null } },
        alive, pid: ME, port: 1, now: () => NOW,
      }),
      now: () => NOW,
    })
    const owns = await gate()
    return [owns, gate.heldByOther()]
  }
  const eexist = async () => { throw Object.assign(new Error('exists'), { code: 'EEXIST' }) }
  assert.deepEqual(await ask({}), [true, false], 'the own lock, old: the claim is made')
  assert.deepEqual(await ask({ create: async () => { throw Object.assign(new Error('busy'), { code: 'EPERM' }) } }), [false, false], '(a) a claim busy for the moment')
  assert.deepEqual(await ask({ create: eexist, claimText: JSON.stringify({ pid: ME, at: NOW }) }), [false, false], '(b) a claim of its own pid is abandoned: taken away, no answer')
  assert.deepEqual(await ask({ create: eexist, claimText: JSON.stringify({ pid: OTHER, at: NOW }) }), [false, true], '(c) the claim of another live process')
  assert.deepEqual(await ask({ lock: { pid: OTHER, port: 2, at: NOW } }), [false, true], 'another process fresh lock')
})

test('B1708 (R1) on one board whose saves fail, a busy claim at one look is no loss: the note goes once and the row keeps failing (wired as server.mjs wires it)', async () => {
  const done = await play({ saves: { sync: from(5) }, ownerAnswer: look => (look === 6 ? null : true) })
  assert.deepEqual(gets(done).note, [5])
  assert.deepEqual(rows(done, ['sync-file']), from(5))
})

test('B1708 (R2) readKept says `missing` only for a file that is not there, and the sync port reads the old file only then (a real unreadable sync.json)', async () => {
  const root = await mkdtemp(join(tmpdir(), 'keep-old-'))
  try {
    await writeFile(join(root, 'old.json'), JSON.stringify({ noted: ['an old key'], seen: {} }))
    await mkdir(join(root, 'unreadable.json')) // a directory: reading it fails with EISDIR, the file is there but can't be read
    // The same adapter as server.mjs's `kept` (its line is checked below).
    const kept = async (file, parse, report) => {
      const read = await readKept(file, 0, undefined, { parse })
      report?.({ missing: read.missing === true })
      return read.value
    }
    const portsFor = sync => syncPorts({
      marks: rebuildMarks(), keeper: async () => null, readFresh: async () => ({ items: new Map() }), repos: () => [], leftoverRules: () => ({}), listsProcesses: false,
      files: { sync: join(root, sync), syncBefore: join(root, 'old.json'), supervisor: join(root, 'supervisor.json') }, kept, write: async () => {},
    })
    assert.deepEqual(await portsFor('unreadable.json').noted.load(), null, 'there but unreadable at the first read: an empty start, not the old file')
    assert.deepEqual(await portsFor('none.json').noted.load(), { noted: ['an old key'], seen: {} }, 'not there at the first read: the old file counts')
    // A `kept` that does not say whether the file is missing (no report) never reads the old file: the default is "not missing".
    const silent = syncPorts({
      marks: rebuildMarks(), keeper: async () => null, readFresh: async () => ({ items: new Map() }), repos: () => [], leftoverRules: () => ({}), listsProcesses: false,
      files: { sync: join(root, 'none.json'), syncBefore: join(root, 'old.json'), supervisor: join(root, 'supervisor.json') },
      kept: async (file, parse) => (await readKept(file, 0, undefined, { parse })).value, write: async () => {},
    })
    assert.deepEqual(await silent.noted.load(), null)
    const later = portsFor('none.json')
    await later.noted.load()
    assert.deepEqual(await later.noted.load(), null, 'and never at a later read')
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
  assert.match(await readFile(new URL('../server.mjs', import.meta.url), 'utf8'), /report\?\.\(\{ missing: read\.missing === true \}\)/, 'server.mjs hands the missing of readKept on')
})

test('B1708 (mutant 5) a quiet regain whose sync.json read is null: what was owed before the loss is gone, so nothing empty is saved over the file of the other process', async () => {
  // Saves fail from look 5 (the note at 5 stays in memory only); another process holds the loop at 7 and 8 and writes sync.json; Painter goes on at 8
  // and Ghost is there, so nothing is found at the regain (look 9), where sync.json can't be read.
  const done = await play({ ghostUntil: 99, painterOn: 8, saves: { sync: span(5, 8) }, ownerAnswer: look => !(look === 7 || look === 8), other: [7], reads: { sync: [9] } })
  assert.deepEqual(gets(done).note, [5])
  assert.deepEqual(done.files.sync.noted, ['written by another board'], 'the file of the other process is as it wrote it')
})

test('B1708 (mutant 5) the same, and the key stands again after the regain: Main is told once, not twice', async () => {
  // Another process (B) wrote K, the key A told at look 5, into sync.json at look 7. Painter goes on at 8 and is stuck again from 10 (K stands again).
  // At the regain (look 9) A can't read sync.json. An owed save of an empty file at look 9 would erase K from B's file, and look 10 would tell Main again.
  const K = 'limit-back Painter 1796023800000'
  const done = await play({ ghostUntil: 99, painterOn: 8, painterAgain: 10, saves: { sync: span(5, 8) }, ownerAnswer: look => !(look === 7 || look === 8), other: [7], otherKeys: [K], reads: { sync: [9] } })
  assert.deepEqual(gets(done).note, [5])
  assert.ok(done.files.sync.noted.includes(K) && done.files.sync.noted.includes('written by another board'))
})
