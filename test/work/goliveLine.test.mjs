// P3, the go-live line (chat 1's go, 2026-11-28): a reviewed board branch waits in one line that lands branches one at a time with
// tools/land.ps1, its worker free at once. The pure rules (src/work/goliveLine.mjs), the work actions (`line`, `line-hold`, `line-move`,
// `line-out`, the board's `line-landed` and `line-returned`), the hand-out (in line holds nobody; a returned step goes first, to its
// builder) and the runner (src/goliveRunner.mjs) replayed with a fake land command and a fake git. Made-up samples only.

import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { goliveRunner, LAND_SPAWN_OPTIONS, lineBy, mergeMain, modeLevel, startLand } from '../../src/goliveRunner.mjs'
import { ENDED_WITHOUT_LINE, GONE_MS, landingResult, lineFileOf, nextItem, parseLine, placeOf, readLine, returnedField, startHold, withHeld, withItem, withMoved } from '../../src/work/goliveLine.mjs'
import { holdingOf, holdsForGive } from '../../src/work/handover.mjs'
import { idleWorkers, match, readyList, RETURNED_RANK } from '../../src/work/handOut.mjs'
import { valueOf } from '../../src/work/item.mjs'
import { LAMP, NOW, fresh, item, items, remove } from '../qaKit.mjs'
import { queueFor } from '../queueFor.mjs'

const POINTS = ['pass: a lamp at every bench', 'pass: warm yellow light, never white']
const MISS = ['pass: a lamp at every bench', 'fail: warm yellow light, never white']
const history = one => one.sections.get('History') ?? []
const hex = n => String(n).repeat(40).slice(0, 40)
const GO = 'go for the lamps · 15:24'

/** A store, a data folder for the line, and the board's git as `line` reads it (`remote`: branch → head; `worktrees`: branch → paths). */
async function setUp() {
  const data = await mkdtemp(join(tmpdir(), 'golive-data-'))
  const remote = new Map()
  const worktrees = new Map()
  const lineGit = async ({ branch }) => ({ remoteHead: remote.get(branch) ?? null, worktrees: worktrees.get(branch) ?? [] })
  const store = await fresh({ lineFile: lineFileOf(data), lineGit })
  return { store, data, remote, worktrees, done: async () => { await remove(store.dir); await rm(data, { recursive: true, force: true }) } }
}

/** A lamp step made from the agreed how, given to `owner` and taken on `branch`. */
async function taken(store, branch, owner = 'Lamplighter', chat = 'lamplighter') {
  const made = await store.partner({ ...LAMP, title: `Light the lamps of ${branch}` })
  assert.equal(made.ok, true, made.why)
  const id = made.result.id
  assert.equal((await queueFor(store.dir, id, owner, { now: NOW + 60_000 })).ok, true)
  const take = await store[chat]({ action: 'take', minutes: 30, id, branch })
  assert.equal(take.ok, true, take.why)
  return id
}
const lineBody = (id, branch, head, more = {}) => ({ action: 'line', id, branch, head, go: GO, result: 'Every path has a warm lamp.', points: POINTS, ...more })

test('the line keeps its order: last in, a hold skips an item, a move puts one in front of another, one lands at a time', () => {
  let line = { items: [] }
  for (const step of ['B1', 'B2', 'B3']) line = withItem(line, { step, branch: `${step.toLowerCase()}-x`, head: hex(step.at(1)), by: 'Worker 1', at: NOW, go: GO })
  assert.deepEqual(line.items.map(one => one.step), ['B1', 'B2', 'B3'])
  assert.equal(nextItem(line).step, 'B1')
  assert.equal(nextItem(withHeld(line, 'B1', true)).step, 'B2', 'a held item is passed over')
  line = withMoved(line, 'B3', 'B1')
  assert.deepEqual(line.items.map(one => one.step), ['B3', 'B1', 'B2'])
  assert.equal(placeOf(line, 'B2'), 3)
  // One at a time: while one lands, nothing is next.
  const landing = { items: line.items.map((one, index) => (index === 1 ? { ...one, state: 'landing', pid: 7, startedAt: NOW } : one)) }
  assert.equal(nextItem(landing), null)
  // Its file's words read back; a broken item is left out.
  assert.deepEqual(parseLine(JSON.stringify({ items: [...line.items, { step: 'nope' }] })).items.map(one => one.step), ['B3', 'B1', 'B2'])
})

test('a landing is decided by its branch AND head at or after its start; "land after it" keeps it; a gone land.ps1 is returned after 20 minutes', () => {
  const item = { step: 'B1', branch: 'b1-x', head: hex(1), state: 'landing', pid: 9, startedAt: NOW }
  const at = NOW + 60_000
  // An older landing of the same branch, and a landing of another head, decide nothing.
  assert.equal(landingResult(item, [{ at: NOW - 1, branch: 'b1-x', head: hex(1), result: 'landed' }, { at, branch: 'b1-x', head: hex(2), result: 'landed' }], { now: at }), null)
  assert.equal(landingResult(item, [{ at, branch: 'B1-X', head: hex(1), result: 'landed', after: hex(3) }], { now: at }).kind, 'landed')
  assert.equal(landingResult(item, [{ at, branch: 'b1-x', head: hex(1), result: 'refused', why: 'Worker 2 lands b2-x since 10:42: land after it' }], { now: at }).kind, 'again')
  const own = landingResult(item, [{ at, branch: 'b1-x', head: hex(1), result: 'refused', why: 'the gate fails', gateLog: 'C:/b/data/landings/x.log' }], { now: at })
  assert.deepEqual([own.kind, own.why, own.gateLog], ['returned', 'refused: the gate fails', 'C:/b/data/landings/x.log'])
  assert.equal(landingResult(item, [{ at, branch: 'b1-x', head: hex(1), result: 'rolled-back', why: 'the canary did not come back' }], { now: at }).kind, 'returned')
  // No line: running is null; gone is said once, then returned 20 minutes later.
  assert.equal(landingResult(item, [], { now: at, runs: () => true }), null)
  assert.equal(landingResult(item, [], { now: at, runs: () => false }).kind, 'gone')
  assert.equal(landingResult({ ...item, goneAt: at }, [], { now: at + GONE_MS - 1, runs: () => false }), null)
  assert.deepEqual(landingResult({ ...item, goneAt: at }, [], { now: at + GONE_MS, runs: () => false }).why, ENDED_WITHOUT_LINE)
  // What holds a start.
  assert.equal(startHold({ paused: true }), 'Pause all is on')
  assert.match(startHold({ level: 'low' }), /not full/)
  assert.match(startHold({ lockBusy: 'Worker 2 lands b2-x' }), /a landing runs/)
  assert.equal(startHold({}), null)
  assert.equal(returnedField({ why: 'refused: the gate fails', gateLog: 'x.log', failing: ['test/a.test.mjs'] }), 'refused: the gate fails · x.log · failing: test/a.test.mjs')
})

test('line puts the owner\'s pushed branch in the line: in line, no Waits on, the review wait and the entry in History, the item last in the file', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const id = await taken(store, 'b-lamps')
    const wait = await store.lamplighter({ action: 'block', id, on: 'chat 1', why: 'its review and go to land' })
    assert.equal(wait.ok, true, wait.why)
    remote.set('b-lamps', hex('a'))
    const lined = await store.lamplighter(lineBody(id, 'b-lamps', hex('a').slice(0, 8)))
    assert.equal(lined.ok, true, lined.why)
    assert.match(lined.result.text, /place 1: you are free/)
    const step = await item(store.dir, id)
    assert.equal(valueOf(step, 'State'), 'in line')
    assert.equal(valueOf(step, 'Waits on'), null)
    assert.equal(valueOf(step, 'Owner'), 'Lamplighter')
    assert.ok(history(step).some(one => /Lamplighter: review running: waited \d+ min on chat 1 \(its review and go to land, since \d\d:\d\d\) before the go-live line/.test(one)), history(step).join('\n'))
    assert.ok(history(step).some(one => one.includes(`In the go-live line since`) && one.includes(`(go: ${GO}; place 1)`)))
    assert.ok(step.sections.get('Self-check').length > 0, 'the self-check is kept as a report keeps it')
    const line = await readLine(lineFileOf(data))
    assert.deepEqual(line.items.map(one => [one.step, one.branch, one.head, one.by, one.go, one.state]), [[id, 'b-lamps', hex('a'), 'Lamplighter', GO, 'waiting']])
  } finally {
    await done()
  }
})

test('line refuses a non-owner, an unpushed head, a live worktree, no go, and a failed self-check exactly as report does', async () => {
  const { store, data, remote, worktrees, done } = await setUp()
  try {
    const id = await taken(store, 'b-lamps')
    remote.set('b-lamps', hex('a'))
    // Not the owner: the report's own words.
    const other = await store.spare(lineBody(id, 'b-lamps', hex('a')))
    const otherReport = await store.spare({ action: 'report', id, result: 'Every path has a warm lamp.', points: POINTS })
    assert.deepEqual([other.ok, other.status, other.why], [false, 409, otherReport.why])
    // Not pushed: origin has no branch, or another head.
    remote.delete('b-lamps')
    assert.match((await store.lamplighter(lineBody(id, 'b-lamps', hex('a')))).why, /not on the board's origin: push it first/)
    remote.set('b-lamps', hex('b'))
    assert.match((await store.lamplighter(lineBody(id, 'b-lamps', hex('a')))).why, /origin has b-lamps at bbbbbbbb, not aaaaaaaa: push your last commit first/)
    remote.set('b-lamps', hex('a'))
    // A worktree of the branch left.
    worktrees.set('b-lamps', ['C:/Web/x/worker-board-b-lamps'])
    assert.match((await store.lamplighter(lineBody(id, 'b-lamps', hex('a')))).why, /a worktree of b-lamps is still there \(C:\/Web\/x\/worker-board-b-lamps\): remove it first/)
    worktrees.delete('b-lamps')
    // chat 1's go is quoted with its time.
    assert.match((await store.lamplighter(lineBody(id, 'b-lamps', hex('a'), { go: 'yes' }))).why, /Quote chat 1's go/)
    // No self-check: the report's refusal, word for word.
    const noSelf = await store.lamplighter(lineBody(id, 'b-lamps', hex('a'), { points: [] }))
    const noSelfReport = await store.lamplighter({ action: 'report', id, result: 'Every path has a warm lamp.', points: [] })
    assert.deepEqual([noSelf.status, noSelf.why], [noSelfReport.status, noSelfReport.why])
    // A first self-check miss: refused as report refuses it, and kept on the step; nothing in the line.
    const miss = await store.lamplighter(lineBody(id, 'b-lamps', hex('a'), { points: MISS }))
    assert.deepEqual([miss.ok, miss.status], [false, 409])
    assert.match(miss.why, /Fix it in this step now|fails|miss/i)
    assert.equal(valueOf(await item(store.dir, id), 'State'), 'in progress')
    assert.equal((await readLine(lineFileOf(data))).items.length, 0)
  } finally {
    await done()
  }
})

test('a report refuses the same first self-check miss with the same words (one shared check)', async () => {
  const one = await setUp()
  const two = await setUp()
  try {
    const a = await taken(one.store, 'b-lamps')
    const b = await taken(two.store, 'b-lamps')
    one.remote.set('b-lamps', hex('a'))
    const lined = await one.store.lamplighter(lineBody(a, 'b-lamps', hex('a'), { points: MISS }))
    const reported = await two.store.lamplighter({ action: 'report', id: b, result: 'Every path has a warm lamp.', points: MISS })
    assert.deepEqual([lined.status, lined.why.replaceAll(a, 'B?')], [reported.status, reported.why.replaceAll(b, 'B?')])
  } finally {
    await one.done()
    await two.done()
  }
})

test('in line is in no hold set: a worker whose only step is in line is idle for the hand-out', async () => {
  const { store, remote, done } = await setUp()
  try {
    const id = await taken(store, 'b-lamps')
    remote.set('b-lamps', hex('a'))
    assert.equal((await store.lamplighter(lineBody(id, 'b-lamps', hex('a')))).ok, true)
    const all = await items(store.dir)
    // The kit's B1 is queued for Lamplighter from its backlog: left out, so only the step in the line is Lamplighter's.
    all.delete('B1')
    assert.equal(holdsForGive(all, 'Lamplighter'), false)
    assert.equal(holdingOf(all, 'Lamplighter', ''), undefined)
    const lane = { name: 'Lamplighter', state: 'free', isRunning: true, report: { state: 'idle', since: 1 } }
    assert.deepEqual(idleWorkers([lane], { items: all }).map(one => one.name), ['Lamplighter'])
    // And it takes its next step at once.
    const next = await taken(store, 'b-more')
    assert.equal(valueOf(await item(store.dir, next), 'State'), 'in progress')
  } finally {
    await done()
  }
})

/** A fake git for the runner: every call recorded; `heads` the branches on origin, `conflicts` the branches whose merge conflicts. */
function fakeGit({ heads, conflicts = new Set(), merged = new Map(), calls }) {
  let cwdBranch = null
  return async (args, { cwd } = {}) => {
    calls.push({ args, cwd })
    const [verb] = args
    if (verb === 'fetch') return { code: 0, out: '', err: '' }
    if (verb === 'rev-parse' && args[1] === '--verify') {
      const branch = args[3].replace('refs/remotes/origin/', '').replace('^{commit}', '')
      return heads.has(branch) ? { code: 0, out: heads.get(branch), err: '' } : { code: 1, out: '', err: '' }
    }
    if (verb === 'worktree' && args[1] === 'add') {
      cwdBranch = [...heads].find(([, head]) => head === args.at(-1))?.[0] ?? null
      return { code: 0, out: '', err: '' }
    }
    if (verb === 'merge' && args[1] === '--no-edit') return conflicts.has(cwdBranch) ? { code: 1, out: '', err: 'CONFLICT' } : { code: 0, out: '', err: '' }
    if (verb === 'diff') return { code: 0, out: 'src/a.mjs\nsrc/b.mjs', err: '' }
    if (verb === 'rev-parse' && args[1] === 'HEAD') return { code: 0, out: merged.get(cwdBranch) ?? heads.get(cwdBranch), err: '' }
    return { code: 0, out: '', err: '' }
  }
}

/** A runner over the store with fakes, and the landings file that its fake land.ps1 runs write to. */
function runnerOf({ store, data, heads, conflicts, merged, clock, paused = false, level = 'full', started, calls, lands = new Map() }) {
  const landings = join(data, 'landings.jsonl')
  return goliveRunner({
    dataDir: data, boardDir: 'C:/fake/board', git: fakeGit({ heads, conflicts, merged, calls }), tempRoot: data,
    runLand: ({ branch, by }) => {
      started.push({ branch, by, at: clock.now })
      calls.push({ args: ['land.ps1', branch] })
      return 4000 + started.length
    },
    now: () => clock.now, paused: async () => paused, level: async () => level, lockBusy: () => null, runs: () => true,
    stepState: async id => valueOf(await item(store.dir, id), 'State'),
    apply: body => store.later(clock.now - NOW)(body),
    readLog: async path => (path.endsWith('b2.log') ? 'not ok 1 - lamps\n  location: \'C:/b/test/lamps.test.mjs:12:3\'\n' : null),
    readLandings: async () => (await readFile(landings, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(one => ({ ...JSON.parse(one), at: Date.parse(JSON.parse(one).at) })),
    lands,
  })
}
const landLine = async (data, line) => writeFile(join(data, 'landings.jsonl'), `${JSON.stringify(line)}\n`, { flag: 'a' })

test('the replay: three branches in the line, the second refused for its own reason; the first and third land in order without anyone', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const heads = new Map()
    const ids = []
    // One worker builds all three: each `line` frees it for the next step.
    for (const [index, branch] of ['b1-lamps', 'b2-lamps', 'b3-lamps'].entries()) {
      const id = await taken(store, branch)
      heads.set(branch, hex(index + 1))
      remote.set(branch, hex(index + 1))
      const lined = await store.lamplighter(lineBody(id, branch, hex(index + 1)))
      assert.equal(lined.ok, true, lined.why)
      ids.push(id)
    }
    const clock = { now: NOW + 10 * 60_000 }
    const started = []
    const calls = []
    const merged = new Map([['b1-lamps', hex(7)]])
    const runner = runnerOf({ store, data, heads, merged, clock, started, calls })
    // Pass 1: the first is merged with main (a new head, pushed) and land.ps1 started for it.
    assert.equal((await runner.pass()).did, 'started')
    assert.deepEqual(started.map(one => one.branch), ['b1-lamps'])
    assert.equal(started[0].by, `go-live line - ${ids[0]} - Lamplighter`)
    const order = calls.map(one => one.args.slice(0, 2).join(' '))
    assert.ok(order.indexOf('merge --no-edit') >= 0 && order.indexOf('merge --no-edit') < order.indexOf('land.ps1 b1-lamps'), 'merge before land')
    assert.ok(order.includes('push -q'), 'the merge is pushed')
    // While it lands, nothing else starts.
    assert.equal((await runner.pass()).did, 'landing')
    clock.now += 12 * 60_000
    await landLine(data, { at: new Date(clock.now).toISOString(), branch: 'b1-lamps', head: hex(7), result: 'landed', after: hex(7), by: started[0].by })
    assert.equal((await runner.pass()).did, 'landed')
    const first = await item(store.dir, ids[0])
    assert.equal(valueOf(first, 'State'), 'review')
    assert.ok(history(first).some(one => /server: Went live \S+ \S+ as 77777777 \(waited \d+ min in the line\)/.test(one)), history(first).join('\n'))
    assert.ok((first.sections.get('Context') ?? []).some(one => one.includes(`Reported by Lamplighter`) && one.includes(`(merged ${hex(7)})`)))
    assert.ok(history(first).some(one => one.endsWith('server: check pending')))
    // Pass: the second starts; its gate fails for its own reason.
    assert.equal((await runner.pass()).did, 'started')
    clock.now += 11 * 60_000
    await landLine(data, { at: new Date(clock.now).toISOString(), branch: 'b2-lamps', head: hex(2), result: 'refused', why: 'the gate fails on test/lamps.test.mjs', gateLog: 'C:/b/data/landings/b2.log' })
    assert.equal((await runner.pass()).did, 'returned')
    const second = await item(store.dir, ids[1])
    assert.equal(valueOf(second, 'State'), 'refined')
    assert.equal(valueOf(second, 'Owner'), null)
    assert.equal(valueOf(second, 'Branch'), 'b2-lamps', 'the Branch is kept')
    assert.equal(valueOf(second, 'Returned'), 'refused: the gate fails on test/lamps.test.mjs · C:/b/data/landings/b2.log · failing: C:/b/test/lamps.test.mjs')
    const words = [...(await items(store.dir)).values()].filter(one => valueOf(one, 'Kind') === 'note' && valueOf(one, 'To') === 'Lamplighter')
    assert.ok(words.some(one => String(valueOf(one, 'Text')).startsWith(`${ids[1]} came back from the go-live line`)), 'the builder gets a word')
    // The third lands next.
    assert.equal((await runner.pass()).did, 'started')
    clock.now += 10 * 60_000
    await landLine(data, { at: new Date(clock.now).toISOString(), branch: 'b3-lamps', head: hex(3), result: 'landed', after: hex(3) })
    assert.equal((await runner.pass()).did, 'landed')
    assert.equal(valueOf(await item(store.dir, ids[2]), 'State'), 'review')
    assert.deepEqual(started.map(one => one.branch), ['b1-lamps', 'b2-lamps', 'b3-lamps'])
    assert.deepEqual((await readLine(lineFileOf(data))).items, [])
    assert.equal((await runner.pass()).did, 'none')
  } finally {
    await done()
  }
})

test('"land after it" keeps the item first, waiting, and the next pass starts it again', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const heads = new Map([['b1-lamps', hex(1)], ['b2-lamps', hex(2)]])
    const ids = []
    for (const branch of heads.keys()) {
      const id = await taken(store, branch)
      remote.set(branch, heads.get(branch))
      assert.equal((await store.lamplighter(lineBody(id, branch, heads.get(branch)))).ok, true)
      ids.push(id)
    }
    const clock = { now: NOW + 10 * 60_000 }
    const started = []
    const runner = runnerOf({ store, data, heads, clock, started, calls: [] })
    await runner.pass()
    clock.now += 60_000
    await landLine(data, { at: new Date(clock.now).toISOString(), branch: 'b1-lamps', head: hex(1), result: 'refused', why: 'chat 3 lands b9-x since 10:42: land after it' })
    assert.equal((await runner.pass()).did, 'again')
    const line = await readLine(lineFileOf(data))
    assert.deepEqual(line.items.map(one => [one.step, one.state]), [[ids[0], 'waiting'], [ids[1], 'waiting']])
    assert.equal(valueOf(await item(store.dir, ids[0]), 'State'), 'in line')
    assert.equal((await runner.pass()).did, 'started')
    assert.deepEqual(started.map(one => one.branch), ['b1-lamps', 'b1-lamps'])
  } finally {
    await done()
  }
})

test('a merge conflict returns the step, its Branch kept; Pause all and a Low CPU mode start nothing', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const id = await taken(store, 'b1-lamps')
    remote.set('b1-lamps', hex(1))
    assert.equal((await store.lamplighter(lineBody(id, 'b1-lamps', hex(1)))).ok, true)
    const heads = new Map([['b1-lamps', hex(1)]])
    const clock = { now: NOW + 10 * 60_000 }
    for (const hold of [{ paused: true }, { level: 'low' }]) {
      const started = []
      const runner = runnerOf({ store, data, heads, clock, started, calls: [], ...hold })
      const look = await runner.pass()
      assert.equal(look.did, 'none')
      assert.deepEqual(started, [])
    }
    const started = []
    const calls = []
    const runner = runnerOf({ store, data, heads, conflicts: new Set(['b1-lamps']), clock, started, calls })
    const look = await runner.pass()
    assert.equal(look.did, 'returned')
    assert.deepEqual(started, [], 'no land.ps1 for a conflict')
    assert.ok(calls.some(one => one.args.join(' ') === 'merge --abort'))
    const step = await item(store.dir, id)
    assert.equal(valueOf(step, 'State'), 'refined')
    assert.equal(valueOf(step, 'Branch'), 'b1-lamps')
    assert.equal(valueOf(step, 'Returned'), 'merging origin/main into b1-lamps conflicts in src/a.mjs, src/b.mjs · no gate log · failing: none named')
    assert.deepEqual((await readLine(lineFileOf(data))).items, [])
  } finally {
    await done()
  }
})

test('a runner made anew mid-landing (the board restarted) reads the landing from the file and picks up its result', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const id = await taken(store, 'b1-lamps')
    remote.set('b1-lamps', hex(1))
    assert.equal((await store.lamplighter(lineBody(id, 'b1-lamps', hex(1)))).ok, true)
    const heads = new Map([['b1-lamps', hex(1)]])
    const clock = { now: NOW + 10 * 60_000 }
    const started = []
    assert.equal((await runnerOf({ store, data, heads, clock, started, calls: [] }).pass()).did, 'started')
    clock.now += 15 * 60_000
    await landLine(data, { at: new Date(clock.now).toISOString(), branch: 'b1-lamps', head: hex(1), result: 'landed', after: hex(1) })
    const again = runnerOf({ store, data, heads, clock, started, calls: [] })
    assert.equal((await again.pass()).did, 'landed')
    assert.equal(valueOf(await item(store.dir, id), 'State'), 'review')
    assert.equal(started.length, 1, 'never landed twice')
  } finally {
    await done()
  }
})

test('a step in the go-live line still holds its files: a step on the same files is not given until it is live', async () => {
  const { store, remote, done } = await setUp()
  try {
    const id = await taken(store, 'b1-lamps')
    remote.set('b1-lamps', hex(1))
    assert.equal((await store.lamplighter(lineBody(id, 'b1-lamps', hex(1)))).ok, true)
    const same = await store.partner({ ...LAMP, title: 'More lamps on the same files' })
    const all = await items(store.dir)
    all.get(id).sections.set('Touches', ['worker-board/src/lamps.mjs'])
    all.get(same.result.id).sections.set('Touches', ['worker-board/src/lamps.mjs'])
    assert.equal(valueOf(all.get(id), 'State'), 'in line')
    const { ready, held } = readyList(all, { now: NOW + 3_600_000 })
    assert.equal(ready.some(one => one.id === same.result.id), false)
    assert.ok(held.some(one => one.id === same.result.id))
  } finally {
    await done()
  }
})

test('a returned step comes first in the hand-out and to its builder when free, else to the next free worker', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const id = await taken(store, 'b1-lamps')
    remote.set('b1-lamps', hex(1))
    assert.equal((await store.lamplighter(lineBody(id, 'b1-lamps', hex(1)))).ok, true)
    assert.equal((await store.server({ action: 'line-returned', id, why: 'refused: the gate fails', gateLog: 'x.log', failing: ['test/a.test.mjs'] })).ok, true)
    // A fix and a plain step beside it.
    const fix = await store.partner({ ...LAMP, title: 'A fix of the lamps' })
    const other = await store.partner({ ...LAMP, title: 'More lamps' })
    const all = await items(store.dir)
    const fixItem = all.get(fix.result.id)
    fixItem.head.set('Priority', 'fix')
    const { ready } = readyList(all, { now: NOW + 3_600_000 })
    assert.equal(ready[0].id, id)
    assert.equal(ready[0].rank, RETURNED_RANK)
    assert.ok(ready.findIndex(one => one.id === fix.result.id) > 0 && ready.some(one => one.id === other.result.id))
    assert.equal(ready[0].prefers, 'Lamplighter')
    assert.equal(ready[0].keptFor, null, 'a preference, never a wait')
    const lamplighter = { name: 'Lamplighter', isRunning: true }
    const spare = { name: 'Spare', isRunning: true }
    assert.deepEqual(match({ ready, idle: [spare, lamplighter], items: all }).find(one => one.id === id).chat, 'Lamplighter')
    assert.deepEqual(match({ ready, idle: [spare], items: all }).find(one => one.id === id).chat, 'Spare')
    assert.ok(data)
  } finally {
    await done()
  }
})

test('line-out takes a step back to in progress for its worker; line-move and line-hold are the main chat\'s and the person\'s', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const ids = []
    for (const branch of ['b1-lamps', 'b2-lamps']) {
      const id = await taken(store, branch)
      remote.set(branch, branch === 'b1-lamps' ? hex(1) : hex(2))
      assert.equal((await store.lamplighter(lineBody(id, branch, remote.get(branch)))).ok, true)
      ids.push(id)
    }
    assert.equal((await store.lamplighter({ action: 'line-move', id: ids[1], before: ids[0] })).status, 403)
    assert.equal((await store.keeper({ action: 'line-move', id: ids[1], before: ids[0] })).ok, true)
    assert.deepEqual((await readLine(lineFileOf(data))).items.map(one => one.step), [ids[1], ids[0]])
    assert.equal((await store.person({ action: 'line-hold', id: ids[1], on: 'on' })).ok, true)
    assert.equal(nextItem(await readLine(lineFileOf(data))).step, ids[0])
    const out = await store.keeper({ action: 'line-out', id: ids[0] })
    assert.equal(out.ok, true, out.why)
    const step = await item(store.dir, ids[0])
    assert.deepEqual([valueOf(step, 'State'), valueOf(step, 'Owner')], ['in progress', 'Lamplighter'])
    assert.deepEqual((await readLine(lineFileOf(data))).items.map(one => one.step), [ids[1]])
  } finally {
    await done()
  }
})

test('land.ps1 is started detached and hidden with no pipes, and unref-ed, so it outlives the board and opens no window', () => {
  const seen = []
  const child = { pid: 321, on() {}, unref() { seen.push('unref') } }
  const pid = startLand({ boardDir: 'C:/b', branch: 'b1-lamps', by: lineBy({ step: 'B1', by: 'Worker 3' }), start: (command, args, options) => { seen.push({ command, args, options }); return child } })
  assert.equal(pid, 321)
  assert.equal(seen[0].command, 'powershell')
  assert.deepEqual(seen[0].args, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join('C:/b', 'tools', 'land.ps1'), 'b1-lamps', '-By', 'go-live line - B1 - Worker 3'])
  assert.equal(seen[0].options.detached, true)
  assert.equal(seen[0].options.windowsHide, true)
  assert.equal(seen[0].options.stdio, 'ignore')
  assert.deepEqual(LAND_SPAWN_OPTIONS, { detached: true, windowsHide: true, stdio: 'ignore' })
  assert.ok(seen.includes('unref'))
})

test('the merge leaves no worktree behind, and a branch that moved on origin after the entry is returned', async () => {
  const calls = []
  const heads = new Map([['b1-lamps', hex(5)]])
  const moved = await mergeMain({ step: 'B1', branch: 'b1-lamps', head: hex(1) }, { git: fakeGit({ heads, calls }), boardDir: 'C:/b', tempRoot: 'C:/t' })
  assert.equal(moved.conflict, true)
  assert.match(moved.why, /moved on origin after it went in the line/)
  const calls2 = []
  const ok = await mergeMain({ step: 'B1', branch: 'b1-lamps', head: hex(5) }, { git: fakeGit({ heads, calls: calls2 }), boardDir: 'C:/b', tempRoot: 'C:/t', id: () => 'x' })
  assert.deepEqual(ok, { ok: true, head: hex(5) })
  const words = calls2.map(one => one.args.join(' '))
  assert.ok(!words.some(one => one.startsWith('push')), 'nothing to push when main is in it already')
  assert.ok(words.includes(`update-ref refs/heads/b1-lamps ${hex(5)}`))
  assert.ok(words.includes(`worktree remove --force ${join('C:/t', 'golive-B1-x')}`))
})

test('the CPU mode: the mode file\'s level, else the board\'s own', async () => {
  assert.equal(await modeLevel({ modeFile: 'x', read: async () => JSON.stringify({ level: 'low' }) }), 'low')
  assert.equal(await modeLevel({ modeFile: 'x', read: async () => { throw new Error('none') }, fallback: () => 'full' }), 'full')
})
