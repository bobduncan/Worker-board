// Away part 6 ("I'm back"): the end of Away is kept. Every way Away ends records `ended = { since, who, until, at, how, by }` in cpu.json
// beside the level, and the limiter's listener hears it; the until passing while the board was down ends it at the until; a broken
// `ended` reads null; a later Away leaves the last `ended` until it ends itself. Design: .claude/plans/away-part46-design.md, "Part 6".

import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { endAwayAtShutdown } from '../src/away.mjs'
import { cpuLimiter, endedOf, endOfAway, readKept } from '../src/cpu.mjs'

const MIN = 60_000
const HOUR = 60 * MIN
const NOW = 1_800_000_000_000
const temp = () => mkdtemp(join(tmpdir(), 'away-ended-'))

function make(dir, { clock, heard = [], awayHere = true, save } = {}) {
  return cpuLimiter({
    file: join(dir, 'cpu.json'), platform: 'win32', cores: 8, sessions: async () => [], now: () => clock.now, awayHere,
    processes: { list: async () => [], set: async changes => changes.map(one => one.pid) },
    onLevel: state => heard.push(state),
    ...(save ? { save } : {}),
  })
}

const kept = async dir => JSON.parse(await readFile(join(dir, 'cpu.json'), 'utf8'))

async function within(fn) {
  const dir = await temp()
  try {
    await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('a click off records the end: since, who and until of that Away, at now, how off, by the clicker; kept and heard', () => within(async dir => {
  const clock = { now: NOW }
  const heard = []
  const limiter = make(dir, { clock, heard })
  await limiter.away({ on: true, until: NOW + 3 * HOUR }, 'the board page')
  clock.now = NOW + HOUR
  assert.equal((await limiter.away({ on: false }, 'chat Main')).ok, true)
  const ended = { since: NOW, who: 'the board page', until: NOW + 3 * HOUR, at: NOW + HOUR, how: 'off', by: 'chat Main' }
  assert.deepEqual((await kept(dir)).ended, ended)
  assert.equal((await kept(dir)).away, undefined)
  assert.deepEqual(heard.at(-1).ended, ended)
  assert.equal(heard.at(-1).away, null)
  assert.deepEqual((await readKept(join(dir, 'cpu.json'))).ended, ended)
}))

test('a click off while Away is off changes no ended', () => within(async dir => {
  const clock = { now: NOW }
  const heard = []
  const limiter = make(dir, { clock, heard })
  await limiter.away({ on: false }, 'x')
  assert.equal(heard.at(-1).ended, null)
  assert.equal((await kept(dir)).ended, undefined)
}))

test('Low ends Away: how low, by who switched; Full keeps Away and records nothing', () => within(async dir => {
  const clock = { now: NOW }
  const heard = []
  const limiter = make(dir, { clock, heard })
  await limiter.away({ on: true }, 'p')
  clock.now = NOW + MIN
  await limiter.set('full', 'q')
  assert.equal(heard.at(-1).ended, null)
  clock.now = NOW + 2 * MIN
  await limiter.set('low', 'chat Worker 2')
  assert.deepEqual(heard.at(-1).ended, { since: NOW, who: 'p', until: null, at: NOW + 2 * MIN, how: 'low', by: 'chat Worker 2' })
  assert.deepEqual((await kept(dir)).ended.how, 'low')
}))

test('its until passing ends it at the until itself, by nobody, also when the pass comes late', () => within(async dir => {
  const clock = { now: NOW }
  const heard = []
  const limiter = make(dir, { clock, heard })
  await limiter.away({ on: true, until: NOW + HOUR }, 'p')
  clock.now = NOW + HOUR + 7 * MIN
  await limiter.apply()
  const ended = { since: NOW, who: 'p', until: NOW + HOUR, at: NOW + HOUR, how: 'until', by: null }
  assert.deepEqual(heard.at(-1).ended, ended)
  assert.deepEqual((await kept(dir)).ended, ended)
}))

test('a click off after the until passed but before the pass saw it: it ended by its time, at the until', () => within(async dir => {
  const clock = { now: NOW }
  const limiter = make(dir, { clock })
  await limiter.away({ on: true, until: NOW + HOUR }, 'p')
  clock.now = NOW + HOUR + 5_000
  await limiter.away({ on: false }, 'q')
  assert.deepEqual((await kept(dir)).ended, { since: NOW, who: 'p', until: NOW + HOUR, at: NOW + HOUR, how: 'until', by: null })
}))

test('the until passing while the board was down: the next board records it at the until, how until', () => within(async dir => {
  await writeFile(join(dir, 'cpu.json'), JSON.stringify({ level: 'full', at: 5, away: { since: NOW, who: 'p', until: NOW + HOUR, weekStopAt: null } }))
  const heard = []
  const limiter = make(dir, { clock: { now: NOW + 9 * HOUR }, heard })
  await limiter.ready()
  const ended = { since: NOW, who: 'p', until: NOW + HOUR, at: NOW + HOUR, how: 'until', by: null }
  assert.deepEqual(heard.at(-1).ended, ended)
  assert.equal(heard.at(-1).away, null)
  assert.deepEqual((await kept(dir)).ended, ended)
}))

test('a kept Away dropped at the start (Low, or a board without keepers) is recorded as dropped, at the start', () => within(async dir => {
  const away = { since: NOW, who: 'p', until: null, weekStopAt: null }
  await writeFile(join(dir, 'cpu.json'), JSON.stringify({ level: 'low', at: 5, away }))
  const heard = []
  await make(dir, { clock: { now: NOW + HOUR }, heard }).ready()
  assert.deepEqual(heard.at(-1).ended, { since: NOW, who: 'p', until: null, at: NOW + HOUR, how: 'dropped', by: null })
  await writeFile(join(dir, 'cpu.json'), JSON.stringify({ level: 'full', at: 5, away }))
  const other = []
  await make(dir, { clock: { now: NOW + 2 * HOUR }, heard: other, awayHere: false }).ready()
  assert.deepEqual(other.at(-1).ended, { since: NOW, who: 'p', until: null, at: NOW + 2 * HOUR, how: 'dropped', by: null })
}))

test('a kept ended is read with the level and heard at the start; a broken one reads null, and so does a broken file', () => within(async dir => {
  const file = join(dir, 'cpu.json')
  const ended = { since: NOW, who: null, until: null, at: NOW + HOUR, how: 'off', by: 'x' }
  await writeFile(file, JSON.stringify({ level: 'full', at: 5, ended }))
  const heard = []
  await make(dir, { clock: { now: NOW + 2 * HOUR }, heard }).ready()
  assert.deepEqual(heard, [{ level: 'full', since: 5, who: null, away: null, ended }])
  for (const broken of [{ ...ended, at: 'soon' }, { ...ended, how: 'gone' }, 'yes', null, [], { since: NOW }]) {
    await writeFile(file, JSON.stringify({ level: 'full', at: 5, ended: broken }))
    assert.equal((await readKept(file)).ended, null, JSON.stringify(broken))
  }
  await writeFile(file, '{ broken')
  assert.equal((await readKept(file)).ended, null)
  assert.deepEqual(endedOf({ ...ended, who: '', since: 'x', until: undefined }), { ...ended, who: null, since: null, until: null })
}))

test('a later Away leaves the last ended as it is until it ends itself; then its own end replaces it (two Aways in one day)', () => within(async dir => {
  const clock = { now: NOW }
  const heard = []
  const limiter = make(dir, { clock, heard })
  await limiter.away({ on: true }, 'p')
  clock.now = NOW + HOUR
  await limiter.away({ on: false }, 'p')
  const first = (await kept(dir)).ended
  clock.now = NOW + 2 * HOUR
  await limiter.away({ on: true, until: NOW + 5 * HOUR }, 'q')
  assert.deepEqual((await kept(dir)).ended, first, 'kept beside the new Away')
  assert.deepEqual(heard.at(-1).ended, first)
  assert.ok((await kept(dir)).away !== undefined)
  await limiter.apply()
  assert.deepEqual((await kept(dir)).ended, first, 'a pass changes nothing')
  clock.now = NOW + 3 * HOUR
  await limiter.away({ on: false }, 'r')
  assert.deepEqual((await kept(dir)).ended, { since: NOW + 2 * HOUR, who: 'q', until: NOW + 5 * HOUR, at: NOW + 3 * HOUR, how: 'off', by: 'r' })
  // A level change after it keeps the last ended too.
  await limiter.set('full', 's')
  assert.equal((await kept(dir)).ended.by, 'r')
}))

test('Shut down ends Away by "Shut down" (src/away.mjs endAwayAtShutdown)', () => within(async dir => {
  const clock = { now: NOW }
  const limiter = make(dir, { clock })
  await limiter.away({ on: true }, 'p')
  clock.now = NOW + HOUR
  const pair = { sync: async () => true, stopRefused: () => false }
  const settle = async (jobs, ms) => { await Promise.race([Promise.all(jobs), new Promise(done => setTimeout(done, ms))]); return true }
  await endAwayAtShutdown({ cpu: limiter, keepers: pair, settle, ms: 3000 })
  assert.deepEqual((await kept(dir)).ended, { since: NOW, who: 'p', until: null, at: NOW + HOUR, how: 'off', by: 'Shut down' })
}))

test('told first, then saved: the listener hears the end while the save still hangs, and one chain writes it', () => within(async dir => {
  const clock = { now: NOW }
  const heard = []
  const saves = []
  let hang = false
  const save = async (...args) => {
    saves.push(args)
    if (hang) await new Promise(() => {})
  }
  const limiter = make(dir, { clock, heard, save })
  await limiter.away({ on: true }, 'p')
  hang = true
  clock.now = NOW + MIN
  void limiter.away({ on: false }, 'q')
  for (let turn = 0; turn < 20 && heard.at(-1)?.ended === null; turn += 1) await new Promise(done => setImmediate(done))
  assert.equal(heard.at(-1).ended.how, 'off')
  assert.deepEqual(saves.at(-1).slice(4), [null, { since: NOW, who: 'p', until: null, at: NOW + MIN, how: 'off', by: 'q' }])
}))

test('endOfAway: now when the until is ahead or none; the until and how until when it has passed', () => {
  const away = { since: 1, who: 'w', until: 100, weekStopAt: null }
  assert.deepEqual(endOfAway(away, 'off', 'b', 50), { since: 1, who: 'w', until: 100, at: 50, how: 'off', by: 'b' })
  assert.deepEqual(endOfAway(away, 'low', 'b', 100), { since: 1, who: 'w', until: 100, at: 100, how: 'until', by: null })
  assert.deepEqual(endOfAway({ ...away, until: null }, 'dropped', undefined, 7), { since: 1, who: 'w', until: null, at: 7, how: 'dropped', by: null })
})
