// B1669: the goals whose guard waits for the partner's chat, kept in a small file (src/guardWaiting.mjs): once per goal, over a
// restart, gone only after a run that worked, and a file that can't be read is never an empty one. guardWaitingBoard.test.mjs has
// the whole way on a running board. Also the guard itself with two runs at once: one evaluation, one word. Made-up names only.

import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { guardGoal, guardTrips } from '../src/focus.mjs'
import { evaluationsDue } from '../src/goalGuard.mjs'
import { FILE_WAIT_MS, guardWaiting as realGuardWaiting, keepTripped, lookAtWaiting, runWaiting } from '../src/guardWaiting.mjs'
import { loopRecord } from '../src/loops.mjs'
import { coalesce } from '../src/work/again.mjs'

async function folder(t) {
  const dir = await mkdtemp(join(tmpdir(), 'guard-waiting-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  return join(dir, 'guard-waiting.json')
}
const onFile = async file => JSON.parse(await readFile(file, 'utf8')).goals
const ids = found => found.list.map(one => one.id)
/** Nothing here may wait for ever: a hang fails its test with these words. Node's test runner never ends on one by itself. */
const HANGS_MS = 15_000
function within(call, words) {
  let timer = null
  const limit = new Promise((_, fail) => { timer = setTimeout(() => fail(new Error(words)), HANGS_MS) })
  return Promise.race([call, limit]).finally(() => clearTimeout(timer))
}
/** The real store of goals, each of its calls with that limit. */
const guardWaiting = options => Object.fromEntries(Object.entries(realGuardWaiting(options))
  .map(([name, call]) => [name, (...args) => within(call(...args), `${name}() waits for ever`)]))
const until = async look => {
  for (let n = 0; n < 2000 && !look(); n += 1) await new Promise(done => setTimeout(done, 2))
  assert.ok(look(), String(look))
}
const disk = () => Object.assign(new Error('the disk is full'), { code: 'ENOSPC' })

test('a goal is kept once, also by calls at once and over a restart; no file is none, and what is no goal is not kept', async t => {
  const file = await folder(t)
  const goals = guardWaiting({ file })
  assert.deepEqual(await goals.waiting(), { list: [], error: null })
  await Promise.all(['G1', 'G2', 'G1', 'G12', 'G1'].map(goals.keep))
  for (const none of [null, undefined, 'B3', 'G', '']) await goals.keep(none)
  assert.deepEqual(await onFile(file), ['G1', 'G2', 'G12'])
  const again = guardWaiting({ file })
  await again.keep('G2')
  assert.deepEqual([ids(await again.waiting()), await onFile(file)], [['G1', 'G2', 'G12'], ['G1', 'G2', 'G12']])
})

test('a goal leaves the file only after a run that answered true, and one goal\'s failure stops no other', async t => {
  const file = await folder(t)
  const goals = guardWaiting({ file })
  for (const id of ['G1', 'G2', 'G3', 'G4']) await goals.keep(id)
  const seen = []
  const answers = { G1: undefined, G2: true, G3: false, G4: true }
  await runWaiting(goals, async id => {
    seen.push([id, (await onFile(file)).includes(id)])
    return answers[id]
  })
  assert.deepEqual(seen, ['G1', 'G2', 'G3', 'G4'].map(id => [id, true]), 'each is still on file while it runs')
  assert.deepEqual(await onFile(file), ['G1', 'G3'])
  await runWaiting(guardWaiting({ file }), async () => true)
  assert.deepEqual(await onFile(file), [])
})

test('a goal kept again while its guard runs (the chat went missing anew) stays for the next look', async t => {
  const file = await folder(t)
  const goals = guardWaiting({ file })
  await goals.keep('G1')
  let runs = 0
  const run = async id => {
    runs += 1
    if (runs === 1) await goals.keep(id)
    return true
  }
  await runWaiting(goals, run)
  assert.deepEqual(await onFile(file), ['G1'])
  await runWaiting(goals, run)
  assert.deepEqual([runs, await onFile(file)], [2, []])
})

/** A write (or read) that waits until it is let go; `open` the ones that began, `most` how many ran at once. */
function held(run) {
  const self = {
    open: [], began: 0, most: 0, isHeld: true,
    run: async (...args) => {
      self.began += 1
      if (self.isHeld) {
        await new Promise((go, fail) => {
          self.open.push({ go, fail })
          self.most = Math.max(self.most, self.open.length)
        })
        self.open.shift()
      }
      return run(...args)
    },
  }
  return self
}
/** A clock a test moves on by hand. */
function handClock() {
  const self = {
    at: new Date(2026, 11, 1, 12, 40).getTime(), timers: [],
    now: () => self.at,
    after: (ms, run) => {
      const timer = { at: self.at + ms, run }
      self.timers.push(timer)
      return () => { self.timers = self.timers.filter(one => one !== timer) }
    },
    /** `ms` later: the timers due by then run, and what waits on them goes on. */
    pass: async ms => {
      self.at += ms
      const due = self.timers.filter(one => one.at <= self.at)
      self.timers = self.timers.filter(one => one.at > self.at)
      for (const one of due) one.run()
      await turns()
    },
  }
  return self
}
/** The late update ended (it takes real time, while the test's clock says it is late), and so did the one after it. */
async function settled(goals) {
  for (let n = 0; n < 1000 && (await goals.waiting()).error !== null; n += 1) await new Promise(done => setTimeout(done, 2))
}
/** What became of a call: 'waits', its value, or its error's words. */
function seen(call) {
  const self = { now: 'waits' }
  call.then(value => { self.now = value ?? 'done' }, error => { self.now = error.message })
  return self
}
const turns = async () => { for (let n = 0; n < 20; n += 1) await new Promise(setImmediate) }

test('a goal kept while another\'s write runs is written too, also when a look made that write', async t => {
  for (const by of ['keep', 'waiting']) {
    const file = await folder(t)
    const write = held(text => writeFile(file, text))
    write.isHeld = false
    let isFull = by === 'waiting'
    const goals = guardWaiting({ file, write: async text => {
      if (isFull) throw disk()
      return write.run(text)
    } })
    // For the look's write, G1's own failed first.
    if (by === 'waiting') await assert.rejects(goals.keep('G1'), /the disk is full/)
    isFull = false
    write.isHeld = true
    const first = by === 'keep' ? goals.keep('G1') : goals.waiting()
    await until(() => write.open.length === 1)
    const second = goals.keep('G2')
    await turns()
    write.isHeld = false
    write.open[0].go()
    await Promise.all([first, second])
    assert.deepEqual([await onFile(file), ids(await guardWaiting({ file }).waiting()), write.most], [['G1', 'G2'], ['G1', 'G2'], 1], by)
  }
})

test('a goal whose guard ran during the write of another is taken out too', async t => {
  const file = await folder(t)
  const write = held(text => writeFile(file, text))
  write.isHeld = false
  const goals = guardWaiting({ file, write: write.run })
  await goals.keep('G1')
  const [{ mark }] = (await goals.waiting()).list
  write.isHeld = true
  const second = goals.keep('G2')
  await until(() => write.open.length === 1)
  const out = goals.done({ id: 'G1', mark })
  await turns()
  write.isHeld = false
  write.open[0].go()
  await Promise.all([second, out])
  assert.deepEqual([await onFile(file), ids(await goals.waiting()), write.most], [['G2'], ['G2'], 1])
})

for (const what of ['read', 'write']) {
  const still = `guard-waiting.json: still ${what === 'read' ? 'reading' : 'writing'} since 12:40`
  test(`a ${what} that never ends: every call ends with its error, no second ${what} starts beside it, and once it ends nothing is lost or written twice`, async t => {
    const file = await folder(t)
    await writeFile(file, '{ "goals": ["G9"] }')
    const clock = handClock()
    const slow = held(what === 'read' ? () => readFile(file, 'utf8') : text => writeFile(file, text))
    const writes = []
    const goals = guardWaiting({
      file, clock,
      read: what === 'read' ? slow.run : () => readFile(file, 'utf8'),
      write: async text => {
        writes.push(text.trim())
        return what === 'write' ? slow.run(text) : writeFile(file, text)
      },
    })
    const first = seen(goals.keep('G1'))
    await until(() => slow.open.length === 1)
    await clock.pass(1000)
    const second = seen(goals.keep('G2'))
    const look = seen(goals.waiting())
    await clock.pass(FILE_WAIT_MS - 1001)
    assert.deepEqual([first.now, second.now], ['waits', 'waits'])
    await clock.pass(1)
    assert.deepEqual([first.now, second.now], [still, 'waits'])
    await clock.pass(1000)
    assert.equal(second.now, still)
    assert.deepEqual([ids(look.now), look.now.error.message], [['G1', 'G2'], still], 'the goals this board knows still run')
    // From now on every call ends at once, with nothing to wait for, however many there are.
    for (let n = 0; n < 50; n += 1) {
      await assert.rejects(goals.write(), { message: still })
      await assert.rejects(goals.keep('G3'), { message: still })
      assert.equal((await goals.waiting()).error.message, still)
      await clock.pass(10_000)
    }
    await assert.rejects(goals.done({ id: 'G2', mark: 1 }), { message: still })
    assert.deepEqual([slow.began, slow.most, clock.timers.length], [1, 1, 0])
    // It ends after all: what came meanwhile is written once, after it.
    slow.isHeld = false
    slow.open[0].go()
    await settled(goals)
    assert.deepEqual([ids(await goals.waiting()).toSorted(), (await onFile(file)).toSorted()], [['G1', 'G3', 'G9'], ['G1', 'G3', 'G9']])
    await goals.write()
    assert.deepEqual([slow.most, writes.map(text => JSON.parse(text).goals)], [1, what === 'read' ? [['G9', 'G1', 'G3']] : [['G9', 'G1'], ['G9', 'G1', 'G3']]])
    assert.deepEqual(ids(await guardWaiting({ file }).waiting()).toSorted(), ['G1', 'G3', 'G9'], 'a restart')
  })
}

test('a write that takes 6 s: its call ends after 5 s with the error, and the write counts when it ends', async t => {
  const file = await folder(t)
  const clock = handClock()
  const slow = held(text => writeFile(file, text))
  const goals = guardWaiting({ file, clock, write: slow.run })
  const kept = seen(goals.keep('G1'))
  await until(() => slow.open.length === 1)
  await clock.pass(FILE_WAIT_MS)
  assert.match(kept.now, /still writing since 12:40/)
  await clock.pass(1000)
  slow.isHeld = false
  slow.open[0].go()
  await settled(goals)
  await goals.write()
  assert.deepEqual([ids(await goals.waiting()), await onFile(file), slow.began], [['G1'], ['G1'], 1])
})

test('a look never holds the board\'s pass, whatever hangs: the file, or a guard; one look at a time, and it shows as failing', async t => {
  const MIN = 60_000
  for (const what of ['write', 'guard']) {
    const file = await folder(t)
    const clock = handClock()
    const loops = loopRecord({ now: clock.now })
    const slow = held(text => writeFile(file, text))
    slow.isHeld = what === 'write'
    const goals = guardWaiting({ file, clock, write: slow.run })
    const ran = []
    const kept = seen(goals.keep('G1'))
    if (what === 'write') await until(() => slow.open.length === 1)
    else await until(() => kept.now === 'done')
    let passes = 0
    const pass = coalesce(async () => {
      await lookAtWaiting({ goals, loops, canRun: true, run: id => {
        ran.push(id)
        return what === 'guard' ? new Promise(() => {}) : Promise.resolve(undefined)
      } })
      passes += 1
    })
    for (let n = 1; n <= 3; n += 1) {
      await within(pass(), `the pass waits for the look (${what})`)
      assert.equal(passes, n, what)
      // The disk's own reads take real time: they end before the clock moves on.
      if (what === 'guard') await until(() => ran.length === 1)
      await clock.pass(FILE_WAIT_MS)
      await new Promise(done => setTimeout(done, 20))
    }
    if (what === 'write') {
      assert.deepEqual(loops.failing().map(one => [one.name, one.error]), [['guard-waiting', 'guard-waiting.json: still writing since 12:40']])
      assert.ok(ran.includes('G1'), 'its goal runs all the same')
    } else {
      assert.deepEqual([ran, loops.failing()], [['G1'], []], 'no second look beside it')
      await clock.pass(10 * MIN)
      await within(pass(), 'the pass waits for the look after 10 min')
      assert.deepEqual([passes, loops.failing().map(one => one.name)], [4, ['guard-waiting']])
    }
  }
})

test('while its guards can\'t run, a look writes what is not on file yet and runs none; with nothing to write it reads nothing', async t => {
  const file = await folder(t)
  const record = loopRecord({})
  let ended = null
  const loops = { ...record, single: (...args) => { ended = record.single(...args) } }
  let isFull = true
  let reads = 0
  const goals = guardWaiting({
    file,
    read: () => {
      reads += 1
      return readFile(file, 'utf8')
    },
    write: async text => {
      if (isFull) throw disk()
      await writeFile(file, text)
    },
  })
  const look = async () => {
    lookAtWaiting({ goals, loops, canRun: false, run: () => assert.fail('no guard runs') })
    await within(ended, 'the look waits for ever')
  }
  await look()
  assert.equal(reads, 0)
  await assert.rejects(goals.keep('G1'), /the disk is full/)
  await look()
  assert.deepEqual(loops.failing().map(one => one.error), ['the disk is full'])
  isFull = false
  await look()
  assert.deepEqual([loops.failing(), await onFile(file), ids(await guardWaiting({ file }).waiting())], [[], ['G1'], ['G1']], 'and over a restart')
  const before = reads
  await look()
  assert.equal(reads, before)
})

test('an evaluation asked just now is never asked again by an older one\'s word', () => {
  const now = new Date(2026, 11, 1, 12, 40).getTime()
  const asked = [{ id: 'G1', state: 'open', evaluationAsked: '2026-12-01 12:40' }]
  const old = { command: 'evaluate', about: 'G1', at: now - 5 * 24 * 60 * 60_000 }
  const due = (minutes, outbox) => evaluationsDue(asked, outbox, now + minutes * 60_000, []).map(one => one.id)
  assert.deepEqual([due(0, [old]), due(29, [old]), due(31, [old])], [[], [], ['G1']])
  // With its own word it counts from that, as before.
  const own = { ...old, at: now + 10 * 60_000 }
  assert.deepEqual([due(31, [old, own]), due(41, [old, own])], [[], ['G1']])
})

test('a file that can\'t be read is never an empty one: it stays as it is, and the goals this board knows still run', async t => {
  for (const broken of ['', '{ "goals": ["G1"', '[]', 'null', '{}', '{ "goals": "G1" }', '{ "goals": ["G1", 3] }']) {
    const file = await folder(t)
    await writeFile(file, broken)
    const goals = guardWaiting({ file })
    await assert.rejects(goals.keep('G2'), /guard-waiting\.json can't be read/, broken)
    const ran = []
    const look = () => runWaiting(goals, async id => {
      ran.push(id)
      return true
    })
    await assert.rejects(look(), /can't be read/, broken)
    await assert.rejects(look(), /can't be read/, broken)
    assert.deepEqual([ran, await readFile(file, 'utf8')], [['G2'], broken], 'run once, the file as it was')
    // Once the file can be read again, its goals run.
    await writeFile(file, '{ "goals": ["G1"] }')
    await look()
    assert.deepEqual([ran, await onFile(file)], [['G2', 'G1'], []])
  }
  // Nor one the disk refuses to read.
  const goals = guardWaiting({ file: 'guard-waiting.json', read: async () => { throw Object.assign(new Error('EBUSY: busy'), { code: 'EBUSY' }) }, write: async () => assert.fail('nothing is written') })
  await assert.rejects(goals.keep('G1'), /EBUSY/)
  const found = await goals.waiting()
  assert.deepEqual([ids(found), found.error.code], [['G1'], 'EBUSY'])
})

test('a goal that could not be written is written at the next look, and one that could not be taken out is taken out later, without running again', async t => {
  const file = await folder(t)
  let isFull = true
  const goals = guardWaiting({ file, write: async text => {
    if (isFull) throw disk()
    await writeFile(file, text)
  } })
  for (const id of ['G1', 'G2']) await assert.rejects(goals.keep(id), /the disk is full/)
  const ran = []
  const run = answer => async id => {
    ran.push(id)
    return answer
  }
  await assert.rejects(runWaiting(goals, run(undefined)), /the disk is full/)
  isFull = false
  await runWaiting(goals, run(undefined))
  assert.deepEqual([ran.splice(0), await onFile(file)], [['G1', 'G2', 'G1', 'G2'], ['G1', 'G2']], 'a restart keeps them from now on')
  isFull = true
  await assert.rejects(runWaiting(goals, run(true)), /the disk is full/)
  assert.deepEqual([ran.splice(0), await onFile(file)], [['G1', 'G2'], ['G1', 'G2']], 'the first failure stops no other')
  isFull = false
  await runWaiting(goals, run(true))
  assert.deepEqual([ran, await onFile(file)], [[], []])
})

test('a goal is kept when it trips the guard, and when its map or store can\'t be read; that error is thrown', async t => {
  const file = await folder(t)
  const goals = guardWaiting({ file })
  const goalsFile = `${file}.md`
  const failed = ['10:00', '11:00'].map(at => `    Rechecked (2026-10-19 ${at}, Partner): failed · 1 of 2 points pass · gap: nobody came · evidence none`)
  const goal = (id, lines, state = '~') => [`- [${state}] ${id} Lamps`, '    Done when: ten visitors', '    How agreed: 2026-10-18 11:00', ...lines]
  await writeFile(goalsFile, ['# Goals', 'Last id: G9', '', ...goal('G1', failed), ...goal('G2', failed.slice(1)), ...goal('G3', failed, 'x'), ...goal('G4', [...failed, '    Evaluation asked: 2026-10-19 12:00']), ''].join('\n'))
  const keep = (id, more = {}) => keepTripped(goals, id, () => guardTrips(id, { goalsFile, items: async () => [], ...more }))
  for (const id of ['G1', 'G2', 'G3', 'G4', 'G5']) await keep(id)
  assert.deepEqual(await onFile(file), ['G1'], 'not one that does not trip, is done, has its evaluation or is not in the map')
  await assert.rejects(keep('G2', { items: async () => { throw new Error('the store can\'t be read') } }), /the store can't be read/)
  await assert.rejects(keep('G5', { fs: { readFile: async () => { throw Object.assign(new Error('EBUSY: the map'), { code: 'EBUSY' }) } } }), /EBUSY: the map/)
  assert.deepEqual(await onFile(file), ['G1', 'G2', 'G5'])
})

test('the guard run twice at once for one goal: one evaluation and one word', async t => {
  const goalsFile = `${await folder(t)}.md`
  await writeFile(goalsFile, [
    '# Goals', 'Last id: G1', '', '- [~] G1 Lamps on every path', '    Done when: ten visitors walk every path', '    Goal definition: lamps', '    Goal definition agreed: 2026-10-18 10:00',
    '    Part: Paths · about 1 h', '    How agreed: 2026-10-18 11:00',
    ...['10:00', '11:00'].map(at => `    Rechecked (2026-10-19 ${at}, Partner): failed · 1 of 2 points pass · gap: nobody came · evidence none`), '',
  ].join('\n'))
  const ctx = { canWrite: true, goalsFile, historyDir: `${goalsFile}-history`, now: Date.now(), partner: { name: 'Partner' }, job: 'partner.md', items: async () => [], maxChars: 3000 }
  const done = await Promise.all([guardGoal('G1', ctx), guardGoal('G1', ctx)])
  assert.deepEqual(done.map(one => one.ok), [true, true])
  assert.deepEqual(done.filter(one => one.words !== null).map(one => one.words.command), ['evaluate'])
  assert.equal((await readFile(goalsFile, 'utf8')).match(/Evaluation asked/g).length, 1)
})
