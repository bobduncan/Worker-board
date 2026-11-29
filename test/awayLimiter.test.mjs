// Away switch, review round 1: where Away may run, what a kept Away may be, one chain of writes, the restore from Low, the quiet listing,
// the route's two shapes, the server's wiring and the page's rules.

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

import { cpuLimiter, parseAway } from '../src/cpu.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const HOUR = 3_600_000
const NOW = 6_000_000
const A = 'aaaaaaaa-1111-2222-3333-444444444444'
const CLI = 'C:\\Users\\sam\\AppData\\Local\\SomeApp\\claude-code\\2.1.0\\claude.exe --output-format stream-json'
const temp = () => mkdtemp(join(tmpdir(), 'away2-'))

function make(dir, { clock = { now: NOW }, fallback = 'full', awayHere = true, processes = null, heard = [], spare = [] } = {}) {
  return cpuLimiter({
    file: join(dir, 'cpu.json'), fallback, platform: 'win32', cores: 8, sessions: async () => [A], now: () => clock.now, awayHere, spare,
    processes: processes ?? { list: async () => [], set: async changes => changes.map(one => one.pid) },
    onLevel: state => heard.push(state),
  })
}

test('Away on is refused on a board without keepers, with the reason; Away off still works; the view says whether Away is available', async () => {
  const dir = await temp()
  try {
    const there = make(dir, { awayHere: false })
    const refused = await there.away({ on: true }, 'x')
    assert.deepEqual([refused.ok, refused.status, refused.why], [false, 409, "Away runs on the PC's first board: switch it there."])
    assert.equal(there.view().away, null)
    assert.equal(there.view().awayAvailable, false)
    assert.equal((await there.away({ on: false }, 'x')).ok, true)
    assert.equal(make(dir).view().awayAvailable, true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a kept Away is normalized when read: Low drops it, a past until drops it (and the file), more than 7 days drops it, a bad weekStopAt is dropped', async () => {
  const dir = await temp()
  try {
    const file = join(dir, 'cpu.json')
    const keep = (level, away) => writeFile(file, JSON.stringify({ level, at: 5, away }))
    const read = async clock => { const limiter = make(dir, { clock }); await limiter.ready(); return limiter.view().away }
    const fine = { since: 1, who: 'x', until: NOW + HOUR, weekStopAt: 80 }
    await keep('low', fine)
    assert.equal(await read({ now: NOW }), null, 'level low')
    await keep('full', fine)
    assert.deepEqual(await read({ now: NOW }), fine)
    assert.equal(await read({ now: NOW + HOUR }), null, 'until reached')
    assert.equal(JSON.parse(await readFile(file, 'utf8')).away, undefined, 'and the file says so')
    await keep('full', { ...fine, until: NOW + 7 * 24 * HOUR + 2 * 60_000 })
    assert.equal(await read({ now: NOW }), null, 'until more than 7 days ahead')
    await keep('full', { ...fine, until: null, weekStopAt: 200 })
    assert.deepEqual(await read({ now: NOW }), { since: 1, who: 'x', until: null, weekStopAt: null }, 'weekStopAt out of range dropped, Away stays')
    await keep('full', { since: 1, who: 'x', until: null, weekStopAt: 50 })
    assert.equal((await read({ now: NOW })).weekStopAt, 50)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('an until is rounded up to the next whole minute; exactly 7 days is allowed, a minute more is refused', () => {
  assert.equal(parseAway({ on: true, until: NOW + HOUR + 5_000 }, NOW).until, NOW + HOUR + 60_000)
  assert.equal(parseAway({ on: true, until: NOW + HOUR }, NOW).until, NOW + HOUR, 'a whole minute stays')
  assert.equal(parseAway({ on: true, until: NOW + 7 * 24 * HOUR }, NOW).ok, true)
  assert.equal(parseAway({ on: true, until: NOW + 7 * 24 * HOUR + 60_000 }, NOW).ok, false)
})

test('the until expiry tells the listeners even when its save throws, so the mode file never keeps a stale Away', async () => {
  const dir = await temp()
  try {
    const clock = { now: NOW }
    const heard = []
    const limiter = make(dir, { clock, heard })
    await limiter.away({ on: true, until: NOW + HOUR }, 'x')
    // The file's place becomes a folder: the next write fails.
    await rm(join(dir, 'cpu.json'))
    await mkdir(join(dir, 'cpu.json'))
    await writeFile(join(dir, 'cpu.json', 'in.txt'), 'x')
    clock.now += HOUR
    await limiter.apply().catch(() => {})
    assert.equal(heard.at(-1).away, null)
    assert.equal(limiter.view().away, null)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('writes of cpu.json go down one chain: calls made together end with the file as the last state', async () => {
  const dir = await temp()
  try {
    const limiter = make(dir)
    await limiter.ready()
    await Promise.all([limiter.set('low', 'a'), limiter.away({ on: true }, 'b'), limiter.set('full', 'c')])
    const saved = JSON.parse(await readFile(join(dir, 'cpu.json'), 'utf8'))
    assert.equal(saved.level, limiter.view().level)
    assert.deepEqual(saved.away ?? null, limiter.view().away)
    assert.equal(saved.who, limiter.view().who)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Away from Low runs the Full restore: what Low limited is set back to Normal', async () => {
  const dir = await temp()
  try {
    const state = new Map([
      [200, { pid: 200, parent: 1, name: 'claude.exe', commandLine: `${CLI} --resume=${A} --allowedTools=x`, priority: 8, created: 20 }],
      [201, { pid: 201, parent: 200, name: 'node.exe', commandLine: 'node run.js', priority: 8, created: 21 }],
    ])
    const sets = []
    const processes = {
      list: async () => [...state.values()],
      set: async changes => {
        sets.push(changes)
        for (const change of changes) if (state.has(change.pid) && change.priority) state.get(change.pid).priority = { Idle: 4, BelowNormal: 6, Normal: 8 }[change.priority]
        return changes.map(one => one.pid)
      },
    }
    const limiter = make(dir, { fallback: 'low', processes })
    await limiter.apply()
    assert.equal(state.get(201).priority, 4, 'Low limited the child')
    sets.length = 0
    await limiter.away({ on: true }, 'x')
    const after = sets.flat()
    assert.ok(after.some(one => one.pid === 201 && one.priority === 'Normal' && one.affinity === String(2 ** 8 - 1)), 'the child is back at Normal on all cores')
    assert.equal(state.get(201).priority, 8)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Away on a PC with no core map: the listing runs once per 30 s and nothing is ever set', async () => {
  const dir = await temp()
  try {
    const clock = { now: NOW }
    let lists = 0
    let sets = 0
    const processes = { list: async () => { lists += 1; return [] }, set: async changes => { sets += 1; return changes.map(one => one.pid) } }
    const limiter = make(dir, { clock, processes })
    await limiter.away({ on: true }, 'x')
    assert.equal(lists, 1)
    for (let at = 0; at < 3; at += 1) await limiter.apply()
    assert.equal(lists, 1, 'inside the 30 s: no new listing')
    clock.now += 29_999
    await limiter.apply()
    assert.equal(lists, 1)
    clock.now += 1
    await limiter.apply()
    assert.equal(lists, 2, 'after 30 s: one more')
    assert.equal(sets, 0, 'no priority is touched')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('the server: keepers only on the mode-writer board, synced on every listing and every level change; /api/cpu takes level or away, never both', async () => {
  const server = await readFile(join(HERE, '..', 'server.mjs'), 'utf8')
  assert.match(server, /const awayKeepers = heavyMode === null \? null : keepers\(/)
  assert.match(server, /awayHere: awayKeepers !== null/)
  assert.match(server, /onLevel: state => \{\s*heavyMode\?\.level\(state\)\s*awayKeepers\?\.sync\(state\.away, null\)/)
  assert.match(server, /onList: listing => \{\s*lag\?\.hear\(listing\)\s*awayKeepers\?\.sync\(listing\.away, listing\)/)
  assert.match(server, /owned: ownedFile\(join\(HERE, 'data', 'away-keepers\.json'\)\)/)
  // The route: who comes from levelWho, both shapes reach the limiter, both together are refused.
  assert.match(server, /cpu\(\{ \.\.\.parsed, who: levelWho\(req\.headers, parsed\) \}\)/)
  assert.match(server, /body\?\.away !== undefined && body\?\.level !== undefined \? \{ ok: false, status: 400, why: 'Send level or away, not both\.' \}/)
  assert.match(server, /cpu\.away\(\{ on: body\.away, until: body\.until, weekStopAt: body\.weekStopAt \}, body\?\.who \?\? null\) : cpu\.set\(body\?\.level, body\?\.who \?\? null\)/)
})

test('the page: Away hidden where it cannot run, the until box cleared when its time has passed, and a rule for it in the CSS', async () => {
  const [script, css] = await Promise.all([readFile(join(HERE, '..', 'public', 'board.js'), 'utf8'), readFile(join(HERE, '..', 'public', 'board.css'), 'utf8')])
  const page = {}
  vm.runInNewContext(`${script.slice(script.indexOf('// cpu:start'), script.indexOf('// cpu:end'))}\nthis.cpuView = cpuView; this.awayUntilValue = awayUntilValue`, page)
  const cpu = { available: true, level: 'full', count: 0, fault: null, cores: 24, lowCores: 2, away: null }
  assert.equal(page.cpuView(cpu).awayAvailable, false)
  assert.equal(page.cpuView({ ...cpu, awayAvailable: true }).awayAvailable, true)
  assert.match(script, /button\.dataset\.cpu === 'away' && shown\.awayAvailable !== true/)
  const now = new Date(2026, 10, 29, 12, 0).getTime()
  assert.equal(page.awayUntilValue(false, null, '2026-11-29T09:00', now), '', 'a past time is cleared')
  assert.equal(page.awayUntilValue(false, null, '2026-11-29T18:00', now), '2026-11-29T18:00', 'a time ahead stays')
  assert.equal(page.awayUntilValue(false, null, '', now), '')
  assert.equal(page.awayUntilValue(true, new Date(2026, 10, 29, 18, 5).getTime(), '', now), '2026-11-29T18:05', 'while on it shows the running time')
  const rule = css.match(/\.cpu-until \{[^}]*\}/)[0]
  for (const part of ['border: 1px solid var(--line)', 'border-radius: 7px', 'font: inherit', 'margin-left: 8px']) assert.ok(rule.includes(part), part)
  assert.doesNotMatch(rule, /amber|orange|red|#f/i)
})
