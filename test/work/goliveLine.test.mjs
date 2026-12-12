// P3, the go-live line (chat 1's go, 2026-11-28): a reviewed board branch waits in one line that lands branches one at a time with
// tools/land.ps1, its worker free at once. The pure rules (src/work/goliveLine.mjs), the work actions (`line`, `line-hold`, `line-move`,
// `line-out`, `line-go`, the board's `line-landed`, `line-returned` and `line-stopped`), the hand-out (in line holds nobody; a returned
// step goes first, to its builder) and the runner (src/goliveRunner.mjs) replayed with a fake land command and a fake git. Chat 1's core
// review (2026-11-28): the line file is the truth, only the change's own refusal returns a step, faults back off and stop the line, a
// refusal without a head counts by branch, a branch gone from origin returns only its item, a hold during the merge stops the start.
// Made-up samples only.

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

import { handedBackOf, lastReportOf } from '../../src/clearOwed.mjs'
import { landingKind } from '../../src/landing.mjs'
import { goliveRunner, LAND_SPAWN_OPTIONS, landedOnMain, lineApply, lineBy, lineReads, lockPidFor, mergeMain, modeLevel, startLand } from '../../src/goliveRunner.mjs'
import { leftOutWhy, stepStatusOf } from '../../src/stepStatus.mjs'
import { buildView } from '../../src/supervisor/view.mjs'
import { WATCH_RULES } from '../../src/supervisor/rules/watch.mjs'
import { lineIsOn, lineSwitchOf } from '../../src/work/api.mjs'
import { DEFAULT_FLOW } from '../../src/work/flow.mjs'
import { goAt, goFileOf, goFor, readGos, withGo, withWithdrawn, writeGos } from '../../src/work/goliveGo.mjs'
import { LOCK_FILES, lockGos, recordGo } from '../../tools/go.mjs'
import { lockPidOf, STALE_LOCK_MS } from '../../src/landing.mjs'
import { ENDED_WITHOUT_LINE, FAULT_BACKOFF_MS, GONE_MS, LANDING_CAP_MS, LINE_FILES, REASON_CHARS, START_GRACE_MS, awakeMsOf, awakeRecordOf, goWaitedMs, itemFor, landingResult, landingsOf, leftLineByHistory, lineFileOf, nextItem, parseLine, placeOf, readLine, returnedField, shortWhy, startHold, updateLine, withFault, withHeld, withItem, withMoved, withSettled } from '../../src/work/goliveLine.mjs'
import { overlapIn } from '../../src/work/guards.mjs'
import { holdingOf, holdsForGive } from '../../src/work/handover.mjs'
import { idleWorkers, match, readyList, RETURNED_RANK } from '../../src/work/handOut.mjs'
import { reconcile } from '../../src/work/reconcile.mjs'
import { valueOf } from '../../src/work/item.mjs'
import { stamp } from '../../src/work/migrate.mjs'
import { LAMP, NOW, fresh, item, items, remove } from '../qaKit.mjs'
import { queueFor } from '../queueFor.mjs'

const POINTS = ['pass: a lamp at every bench', 'pass: warm yellow light, never white']
const MISS = ['pass: a lamp at every bench', 'fail: warm yellow light, never white']
const history = one => one.sections.get('History') ?? []
const hex = n => String(n).repeat(40).slice(0, 40)
const GO = 'go for the lamps · 15:24'
/** land.ps1's words for the change's own refusal: a test file that failed again alone. */
const OWN = 'the gate failed on 22222222: the summary says fail 1; rerun alone 1/1: test/lamps.test.mjs failed again (the summary says fail 1) (see C:/b/data/landings/b2.log)'

/** A store, a data folder for the line, and the board's git as `line` reads it (`remote`: branch → head; `worktrees`: branch → paths). */
async function setUp(more = {}) {
  const data = await mkdtemp(join(tmpdir(), 'golive-data-'))
  const remote = new Map()
  const worktrees = new Map()
  const lineGit = async ({ branch }) => ({ remoteHead: remote.get(branch) ?? null, worktrees: worktrees.get(branch) ?? [] })
  const store = await fresh({ lineFile: lineFileOf(data), goFile: goFileOf(data), lineGit, ...more })
  // The person's own flow.json, with the line (chat 1's re-check: no file at all keeps the line off).
  await writeFile(join(store.dir, 'flow.json'), JSON.stringify(DEFAULT_FLOW))
  // Chat 1's go kept on the board: the harness records one (`goFor`) so a lined item is not held; the go tests leave it out.
  store.goFile = goFileOf(data)
  store.recordGo = async (branch, head, more = {}) => writeGos(store.goFile, withGo(await readGos(store.goFile), { branch, head, by: 'chat 1', at: NOW, ...more }))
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
/** Steps lined in order by the one builder: their ids. */
async function lined(store, remote, branches) {
  const ids = []
  for (const [branch, head] of branches) {
    const id = await taken(store, branch)
    remote.set(branch, head)
    await store.recordGo(branch, head)
    const done = await store.lamplighter(lineBody(id, branch, head))
    assert.equal(done.ok, true, done.why)
    ids.push(id)
  }
  return ids
}

test('the line keeps its order: last in, a hold skips an item, a move puts one in front of another, one lands at a time', () => {
  let line = parseLine('')
  for (const step of ['B1', 'B2', 'B3']) line = withItem(line, { step, branch: `${step.toLowerCase()}-x`, head: hex(step.at(1)), by: 'Worker 1', at: NOW, go: GO })
  assert.deepEqual(line.items.map(one => one.step), ['B1', 'B2', 'B3'])
  assert.equal(nextItem(line).step, 'B1')
  assert.equal(nextItem(withHeld(line, 'B1', true)).step, 'B2', 'a held item is passed over')
  line = withMoved(line, 'B3', 'B1')
  assert.deepEqual(line.items.map(one => one.step), ['B3', 'B1', 'B2'])
  assert.equal(placeOf(line, 'B2'), 3)
  const landing = { ...line, items: line.items.map((one, index) => (index === 1 ? { ...one, state: 'landing', pid: 7, startedAt: NOW } : one)) }
  assert.equal(nextItem(landing), null)
  assert.deepEqual(parseLine(JSON.stringify({ items: [...line.items, { step: 'nope' }] })).items.map(one => one.step), ['B3', 'B1', 'B2'])
})

test('a landing: branch AND head in its window; a refusal before land.ps1 read the head counts by branch; its kind alone decides', () => {
  const item = { step: 'B1', branch: 'b1-x', head: hex(1), state: 'landing', pid: 9, startedAt: NOW }
  const at = NOW + 60_000
  assert.deepEqual(landingResult(item, [{ at: NOW - 1, branch: 'b1-x', head: hex(1), result: 'landed', kind: 'landed' }, { at, branch: 'b1-x', head: hex(2), result: 'landed', kind: 'landed' }], { now: at }), { kind: 'running' })
  assert.equal(landingResult(item, [{ at, branch: 'B1-X', head: hex(1), result: 'landed', kind: 'landed', after: hex(3) }], { now: at }).kind, 'landed')
  assert.equal(landingResult(item, [{ at, branch: 'b1-x', head: hex(1), result: 'refused', kind: 'slot-busy', why: 'Worker 2 lands b2-x since 10:42: land after it' }], { now: at }).kind, 'again')
  assert.equal(landingResult(item, [{ at, branch: 'b1-x', head: hex(1), result: 'refused', kind: 'own-merge', why: 'main moved during the gate: merge and land again' }], { now: at }).kind, 'fault', 'third check (5): own-merge counts toward the stop')
  // Review 3: a refusal logged before land.ps1 read the head (head null) is the item's by its branch, in its window only.
  assert.equal(landingResult(item, [{ at, branch: 'b1-x', head: null, result: 'refused', kind: 'pc-fault', why: 'the main checkout is not clean: x' }], { now: at }).kind, 'fault')
  assert.deepEqual(landingResult(item, [{ at: NOW - 1, branch: 'b1-x', head: null, result: 'refused', kind: 'pc-fault', why: 'x' }], { now: at, runs: () => true }), { kind: 'running' })
  // Third look (B): the kind decides, never the words. own-gate returns; the same words as a pc-fault (a stall wrapped as "failed again") are a fault.
  const own = landingResult(item, [{ at, branch: 'b1-x', head: hex(1), result: 'refused', kind: 'own-gate', why: OWN, gateLog: 'C:/b/data/landings/x.log' }], { now: at })
  assert.deepEqual([own.kind, own.gateLog], ['returned', 'C:/b/data/landings/x.log'])
  assert.equal(landingResult(item, [{ at, branch: 'b1-x', head: hex(1), result: 'refused', kind: 'pc-fault', why: OWN }], { now: at }).kind, 'fault')
  assert.equal(landingResult(item, [{ at, branch: 'b1-x', head: hex(1), result: 'refused', why: OWN }], { now: at }).kind, 'fault', 'an old line without a kind is a fault')
  // Third look (A): a rollback returns the step, "rolled back: <why>".
  const back = landingResult(item, [{ at, branch: 'b1-x', head: hex(1), result: 'rolled-back', kind: 'rolled-back', why: 'the canary did not come back' }], { now: at })
  assert.deepEqual([back.kind, back.why], ['returned', 'rolled back: the canary did not come back'])
  // No line: running is null; gone is said once, then a fault GONE_MS later.
  assert.deepEqual(landingResult(item, [], { now: at, runs: () => true }), { kind: 'running' })
  assert.equal(landingResult(item, [], { now: at, runs: () => false }).kind, 'gone')
  assert.equal(landingResult({ ...item, goneAt: at }, [], { now: at + GONE_MS - 1, runs: () => false }), null)
  assert.deepEqual([landingResult({ ...item, goneAt: at }, [], { now: at + GONE_MS, runs: () => false }).kind, landingResult({ ...item, goneAt: at }, [], { now: at + GONE_MS, runs: () => false }).why], ['fault', ENDED_WITHOUT_LINE])
  assert.equal(startHold({ paused: true }), 'Pause all is on')
  assert.match(startHold({ level: 'low' }), /not full/)
  assert.match(startHold({ lockBusy: 'Worker 2 lands b2-x' }), /a landing runs/)
  assert.match(startHold({ stopped: { why: 'x', at: NOW } }), /the line is stopped after 3 faults/)
  assert.equal(startHold({}), null)
  assert.equal(returnedField({ why: 'refused: the gate fails', gateLog: 'x.log', failing: ['test/a.test.mjs'] }), 'refused: the gate fails · x.log · failing: test/a.test.mjs')
})

test('faults back off 2, 5 and 10 minutes and the third in a row stops the line; a landed or own result counts from none again', () => {
  let line = withItem(parseLine(''), { step: 'B1', branch: 'b1-x', head: hex(1), by: 'Worker 1', at: NOW, go: GO })
  line = withFault(line, 'B1', 'the lock', NOW)
  assert.deepEqual([line.faults, line.items[0].retryAt - NOW, line.stopped], [1, FAULT_BACKOFF_MS[0], null])
  line = withFault(line, 'B1', 'the lock', NOW)
  assert.equal(line.items[0].retryAt - NOW, FAULT_BACKOFF_MS[1])
  line = withFault(line, 'B1', 'the lock again', NOW)
  assert.deepEqual([line.faults, line.stopped?.why], [3, 'the lock again'])
  assert.equal(withSettled(withFault(parseLine(''), 'B9', 'x', NOW)).faults, 0)
})

test('line puts the owner\'s pushed branch in the line: in line, no Waits on, the review wait and the entry in History, the item last in the file', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const id = await taken(store, 'b-lamps')
    const wait = await store.lamplighter({ action: 'block', id, on: 'chat 1', why: 'its review and go to land' })
    assert.equal(wait.ok, true, wait.why)
    remote.set('b-lamps', hex('a'))
    const lined_ = await store.lamplighter(lineBody(id, 'b-lamps', hex('a').slice(0, 8)))
    assert.equal(lined_.ok, true, lined_.why)
    assert.match(lined_.result.text, /place 1: you are free/)
    const step = await item(store.dir, id)
    assert.equal(valueOf(step, 'State'), 'in line')
    assert.equal(valueOf(step, 'Waits on'), null)
    assert.equal(valueOf(step, 'Owner'), 'Lamplighter')
    assert.ok(history(step).some(one => /Lamplighter: review running: waited \d+ min on chat 1 \(its review and go to land, since \d\d:\d\d\) before the go-live line/.test(one)), history(step).join('\n'))
    assert.ok(history(step).some(one => one.includes('In the go-live line since') && one.includes(`(go: ${GO}; place 1)`)))
    assert.ok(step.sections.get('Self-check').length > 0, 'the self-check is kept as a report keeps it')
    const line = await readLine(lineFileOf(data))
    assert.deepEqual(line.items.map(one => [one.step, one.branch, one.head, one.by, one.go, one.state]), [[id, 'b-lamps', hex('a'), 'Lamplighter', GO, 'waiting']])
  } finally {
    await done()
  }
})

test('line on a flow without the go-live line answers the fallback words first', async () => {
  const { store, done } = await setUp()
  try {
    const id = await taken(store, 'b-lamps')
    const old = { step: { ...DEFAULT_FLOW.step, moves: DEFAULT_FLOW.step.moves.filter(one => one.to !== 'in line' && one.from !== 'in line') } }
    await writeFile(join(store.dir, 'flow.json'), JSON.stringify(old))
    const refused = await store.spare(lineBody(id, 'b-lamps', hex('a')))
    assert.equal(refused.status, 409)
    assert.match(refused.why, /keeps no go-live line: land with tools\/land\.ps1 and report as before/)
  } finally {
    await done()
  }
})

test('chat 1\'s core review (finding 4): the line stays off while flow.json is broken or holds only part of the line', async () => {
  const { store, remote, done } = await setUp()
  try {
    const id = await taken(store, 'b-lamps')
    remote.set('b-lamps', hex('a'))
    const flowFile = join(store.dir, 'flow.json')
    // A fresh store has no flow.json (the default flow): the person's own file is made here and removed again at the end.
    const kept = await readFile(flowFile, 'utf8').catch(() => null)
    // A broken file: the default flow stands in for it, but the person's own file has no line, so `line` is refused, nothing written.
    await writeFile(flowFile, '{ "step": { "states": [ broken')
    const broken = await store.spare(lineBody(id, 'b-lamps', hex('a')))
    assert.deepEqual([broken.status, /keeps no go-live line/.test(broken.why)], [409, true])
    assert.equal(valueOf(await item(store.dir, id), 'State'), 'in progress')
    // One move of the three missing (setup adds them together): off as well.
    for (const left of [['in progress', 'in line'], ['in line', 'review'], ['in line', 'refined']]) {
      const part = { step: { ...DEFAULT_FLOW.step, moves: DEFAULT_FLOW.step.moves.filter(one => !(one.from === left[0] && one.to === left[1])) } }
      await writeFile(flowFile, JSON.stringify(part))
      const refused = await store.spare(lineBody(id, 'b-lamps', hex('a')))
      assert.deepEqual([refused.status, /keeps no go-live line/.test(refused.why)], [409, true], left.join(' → '))
    }
    // No flow.json at all (a store on the default flow): off too, until the person's own file says so.
    await rm(flowFile)
    const none = await store.spare(lineBody(id, 'b-lamps', hex('a')))
    assert.deepEqual([none.status, /keeps no go-live line/.test(none.why)], [409, true], 'no flow.json')
    assert.equal(lineIsOn({ flow: DEFAULT_FLOW, problems: [], flowFile: false }), false)
    assert.equal(lineIsOn({ flow: DEFAULT_FLOW, problems: [], flowFile: true }), true)
    // The whole line back: on.
    if (kept === null) await rm(flowFile)
    else await writeFile(flowFile, kept)
    const lined = await store.lamplighter(lineBody(id, 'b-lamps', hex('a')))
    assert.equal(lined.ok, true, lined.why)
    assert.equal(valueOf(await item(store.dir, id), 'State'), 'in line')
  } finally {
    await done()
  }
  // The rule itself, on a store as read: a recorded flow.json problem, or a missing move, keeps the line off.
  const all = { flow: DEFAULT_FLOW, problems: [] }
  assert.equal(lineIsOn(all), true)
  assert.equal(lineIsOn({ ...all, problems: [{ file: 'flow.json', line: 'flow.json: not JSON' }] }), false)
  assert.equal(lineIsOn({ ...all, problems: [{ file: 'B7.md', line: 'B7.md: a broken head' }] }), true, 'another file\'s problem is not the flow\'s')
  assert.equal(lineIsOn({ flow: { step: { ...DEFAULT_FLOW.step, moves: DEFAULT_FLOW.step.moves.filter(one => one.to !== 'refined' || one.from !== 'in line') } }, problems: [] }), false)
  assert.equal(lineIsOn(null), false)
})

test('line refuses a non-owner, an unpushed head, a live worktree, no go, and a failed self-check exactly as report does', async () => {
  const { store, data, remote, worktrees, done } = await setUp()
  try {
    const id = await taken(store, 'b-lamps')
    remote.set('b-lamps', hex('a'))
    const other = await store.spare(lineBody(id, 'b-lamps', hex('a')))
    const otherReport = await store.spare({ action: 'report', id, result: 'Every path has a warm lamp.', points: POINTS })
    assert.deepEqual([other.ok, other.status, other.why], [false, 409, otherReport.why])
    remote.delete('b-lamps')
    assert.match((await store.lamplighter(lineBody(id, 'b-lamps', hex('a')))).why, /not on the board's origin: push it first/)
    remote.set('b-lamps', hex('b'))
    assert.match((await store.lamplighter(lineBody(id, 'b-lamps', hex('a')))).why, /origin has b-lamps at bbbbbbbb, not aaaaaaaa: push your last commit first/)
    remote.set('b-lamps', hex('a'))
    worktrees.set('b-lamps', ['D:/boards/worker-board-b-lamps'])
    assert.match((await store.lamplighter(lineBody(id, 'b-lamps', hex('a')))).why, /a worktree of b-lamps is still there \(D:\/boards\/worker-board-b-lamps\): remove it first/)
    worktrees.delete('b-lamps')
    assert.match((await store.lamplighter(lineBody(id, 'b-lamps', hex('a'), { go: 'yes' }))).why, /"go" quotes chat 1's go with its time .*, or is left out/)
    const noSelf = await store.lamplighter(lineBody(id, 'b-lamps', hex('a'), { points: [] }))
    const noSelfReport = await store.lamplighter({ action: 'report', id, result: 'Every path has a warm lamp.', points: [] })
    assert.deepEqual([noSelf.status, noSelf.why], [noSelfReport.status, noSelfReport.why])
    const miss = await store.lamplighter(lineBody(id, 'b-lamps', hex('a'), { points: MISS }))
    assert.deepEqual([miss.ok, miss.status], [false, 409])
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
    const lined_ = await one.store.lamplighter(lineBody(a, 'b-lamps', hex('a'), { points: MISS }))
    const reported = await two.store.lamplighter({ action: 'report', id: b, result: 'Every path has a warm lamp.', points: MISS })
    assert.deepEqual([lined_.status, lined_.why.replaceAll(a, 'B?')], [reported.status, reported.why.replaceAll(b, 'B?')])
  } finally {
    await one.done()
    await two.done()
  }
})

test('in line is in no hold set: a worker whose only step is in line is idle for the hand-out', async () => {
  const { store, remote, done } = await setUp()
  try {
    const [id] = await lined(store, remote, [['b-lamps', hex('a')]])
    const all = await items(store.dir)
    // The kit's B1 is queued for Lamplighter from its backlog: left out, so only the step in the line is Lamplighter's.
    all.delete('B1')
    assert.equal(holdsForGive(all, 'Lamplighter'), false)
    assert.equal(holdingOf(all, 'Lamplighter', ''), undefined)
    const lane = { name: 'Lamplighter', state: 'free', isRunning: true, report: { state: 'idle', since: 1 } }
    assert.deepEqual(idleWorkers([lane], { items: all }).map(one => one.name), ['Lamplighter'])
    const next = await taken(store, 'b-more')
    assert.equal(valueOf(await item(store.dir, next), 'State'), 'in progress')
    assert.ok(id)
  } finally {
    await done()
  }
})

test('review 6: the line call is the builder\'s report (its clear owed); a board check that fails after the landing goes back to the builder', async () => {
  const { store, remote, done } = await setUp()
  try {
    const [id] = await lined(store, remote, [['b-lamps', hex('a')]])
    assert.equal(lastReportOf(await items(store.dir), 'Lamplighter')?.id, id)
    assert.equal((await store.server({ action: 'line-landed', id, merged: hex('a'), at: NOW + 120_000 })).ok, true)
    assert.equal((await store.server({ action: 'check', id, passed: false, lines: ['the branch b-lamps is still there'] })).ok, true)
    assert.equal(handedBackOf(await items(store.dir), 'Lamplighter')?.id, id)
  } finally {
    await done()
  }
})

/** A fake git for the runner: every call recorded; `heads` the branches on origin, `conflicts` the branches whose merge conflicts. */
function fakeGit({ heads, conflicts = new Set(), merged = new Map(), calls, onMerge = async () => {}, onFetch = async () => {}, mainHolds = new Set(), fails = new Set(), mainLog = '', sameTree = new Set(), since = new Map(), remerge = new Map(), unknown = new Set() }) {
  let cwdBranch = null
  return async (args, { cwd } = {}) => {
    calls.push({ args, cwd })
    const [verb] = args
    if (fails.has(args.slice(0, 3).join(' '))) return { code: 1, out: '', err: 'could not' }
    // The one fact: one ls-remote names every waiting item's branch; a branch origin does not have is absent from the answer.
    if (verb === 'ls-remote') {
      const names = args.slice(2).map(ref => ref.replace('refs/heads/', ''))
      // main is in every answer (the runner asks for it: an answer without it is no answer), unless `heads` says it is not (`noMain`).
      const rows = names.filter(branch => heads.has(branch)).map(branch => `${heads.get(branch)}\trefs/heads/${branch}`)
      if (names.includes('main') && !heads.has('main') && heads.get('noMain') !== true) rows.unshift(`${mainOf('e')}\trefs/heads/main`)
      return { code: 0, out: rows.join('\n'), err: '' }
    }
    if (verb === 'fetch') { await onFetch(args[3] ?? null); return { code: 0, out: '', err: '' } }
    // Chat 1's go: the commits since a go (`since`: 'from..to' → lines 'sha parent parent'), and what a re-merge names (`remerge`: sha → files).
    if (verb === 'rev-list') return { code: 0, out: (since.get(args[2]) ?? []).join('\n'), err: '' }
    // The re-merge as git prints it: --name-status -z (status NUL path NUL ...), and the plain output with a diff line per file.
    if (verb === 'show' && args[1] === '--remerge-diff' && args.includes('--name-status')) return { code: 0, out: (remerge.get(args.at(-1)) ?? []).map(file => `M\0${file}\0`).join(''), err: '' }
    if (verb === 'show' && args[1] === '--remerge-diff') return { code: 0, out: (remerge.get(args.at(-1)) ?? []).map(file => `diff --git a/${file} b/${file}`).join('\n'), err: '' }
    if (verb === 'worktree' && args[1] === 'add') {
      cwdBranch = [...heads].find(([, head]) => head === args.at(-1))?.[0] ?? null
      return { code: 0, out: '', err: '' }
    }
    if (verb === 'merge' && args[1] === '--no-edit') {
      await onMerge(cwdBranch)
      return conflicts.has(cwdBranch) ? { code: 1, out: '', err: 'CONFLICT' } : { code: 0, out: '', err: '' }
    }
    // A push from the merge worktree moves origin's branch to the merge (as the real origin does): the one fact reads it at the next look.
    if (verb === 'push') { if (cwdBranch !== null && merged.has(cwdBranch)) heads.set(cwdBranch, merged.get(cwdBranch)); return { code: 0, out: '', err: '' } }
    if (verb === 'diff') return { code: 0, out: 'src/a.mjs\nsrc/b.mjs', err: '' }
    if (verb === 'rev-parse' && args[1] === 'HEAD') return { code: 0, out: merged.get(cwdBranch) ?? heads.get(cwdBranch), err: '' }
    // origin/main's head as the checkout knows it after the look's one fetch (chat 1's read, 4): one made-up commit of main.
    if (verb === 'rev-parse' && args[1] === 'refs/remotes/origin/main') return { code: 0, out: mainOf('e'), err: '' }
    // A head the checkout holds (no fetch of its branch): every head the fake knows.
    if (verb === 'cat-file') return { code: 0, out: '', err: '' }
    // The board's own branch: the branch's head as the fake knows it (fault 2: the runner never moves it; land.ps1 gets the head itself).
    if (verb === 'rev-parse' && String(args[1]).startsWith('refs/heads/')) { const b = args[1].slice('refs/heads/'.length); return { code: 0, out: merged.get(b) ?? heads.get(b) ?? '', err: '' } }
    // A head the checkout does not hold (`unknown`, until its branch is fetched) is no commit git can compare: 128, as the real git.
    if (verb === 'merge-base' && unknown.has(args[2])) return { code: 128, out: '', err: `fatal: Not a valid commit name ${args[2]}` }
    if (verb === 'merge-base' && args[3] === 'refs/remotes/origin/main') return { code: mainHolds.has(args[2]) ? 0 : 1, out: '', err: '' }
    if (verb === 'merge-base') return { code: 0, out: '', err: '' }
    if (verb === 'log') return { code: 0, out: mainLog, err: '' }
    if (verb === 'rev-parse' && String(args[1]).endsWith('^{tree}')) return { code: 0, out: args[1].startsWith('refs/remotes/origin/main') || sameTree.has(cwdBranch) ? 'tree-main' : `tree-${args[1].slice(0, 8)}`, err: '' }
    return { code: 0, out: '', err: '' }
  }
}

/** A runner over the store with fakes, and the landings file that its fake land.ps1 runs write to. */
function runnerOf({ store, data, heads, conflicts, merged, clock, paused = false, level = 'full', started, calls, onMerge, onFetch, mainHolds, runs = () => true, stepState = null, fails, mainLog, sameTree, apply = null, gaps = [], lockPid = undefined, lockHolder = () => null, readLog = null, since, remerge, warn = () => {}, lineFs = undefined, lineOn = undefined }) {
  const landings = join(data, 'landings.jsonl')
  return goliveRunner({
    dataDir: data, boardDir: 'C:/fake/board', git: fakeGit({ heads, conflicts, merged, calls, onMerge, onFetch, mainHolds, fails, mainLog, sameTree, since, remerge }), tempRoot: data, ...(lockPid === undefined ? {} : { lockPid }), lockHolder, warn, ...(lineFs === undefined ? {} : { lineFs }), ...(lineOn === undefined ? {} : { lineOn }),
    runLand: ({ branch, by }) => {
      started.push({ branch, by, at: clock.now })
      calls.push({ args: ['land.ps1', branch] })
      return 4000 + started.length
    },
    now: () => clock.now, gaps: () => gaps, paused: async () => (typeof paused === 'function' ? paused() : paused), level: async () => (typeof level === 'function' ? level() : level), lockBusy: () => null, runs,
    stepState: stepState ?? (async id => valueOf(await item(store.dir, id), 'State')),
    // The step's own History, as the board reads it (lineReads stepLeftLine): a stubbed stepState leaves it unread (null), as the real seam when the file is unreadable.
    stepLeftLine: stepState !== null ? async () => null : async id => leftLineByHistory(history(await item(store.dir, id))),
    apply: apply ?? (body => store.later(clock.now - NOW)(body)),
    readLog: readLog ?? (async path => (path.endsWith('b2.log') ? 'not ok 1 - lamps\n  location: \'C:/b/test/lamps.test.mjs:12:3\'\n' : null)),
    readLandings: async () => (await readFile(landings, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(one => ({ head: null, ...JSON.parse(one), at: Date.parse(JSON.parse(one).at) })),
  })
}
const landLine = async (data, { stage = null, ...line }) => writeFile(join(data, 'landings.jsonl'), `${JSON.stringify({ ...line, kind: line.kind ?? landingKind({ result: line.result, stage }) })}\n`, { flag: 'a' })
const notesTo = async (store, to) => [...(await items(store.dir)).values()].filter(one => valueOf(one, 'Kind') === 'note' && valueOf(one, 'To') === to).map(one => String(valueOf(one, 'Text')))

test('the replay: three branches in the line, the second refused for its own reason; the first and third land in order without anyone', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const heads = new Map([['b1-lamps', hex(1)], ['b2-lamps', hex(2)], ['b3-lamps', hex(3)]])
    const ids = await lined(store, remote, [...heads])
    const clock = { now: NOW + 10 * 60_000 }
    const started = []
    const calls = []
    const merged = new Map([['b1-lamps', hex(7)]])
    const runner = runnerOf({ store, data, heads, merged, clock, started, calls })
    assert.equal((await runner.pass()).did, 'started')
    assert.deepEqual(started.map(one => one.branch), ['b1-lamps'])
    assert.equal(started[0].by, `go-live line - ${ids[0]} - Lamplighter`)
    const order = calls.map(one => one.args.slice(0, 2).join(' '))
    assert.ok(order.indexOf('merge --no-edit') >= 0 && order.indexOf('merge --no-edit') < order.indexOf('land.ps1 b1-lamps'), 'merge before land')
    assert.ok(order.indexOf('ls-remote origin') < calls.findIndex(one => one.args[0] === 'fetch' && one.args.includes('b1-lamps')), 'the branch is looked at before it is fetched')
    assert.ok(order.includes('push -q'), 'the merge is pushed')
    assert.deepEqual((await readLine(lineFileOf(data))).items[0].pushed, [hex(7)], 'the head the runner pushed is kept as the item\'s own (review 8)')
    assert.equal((await runner.pass()).did, 'landing')
    clock.now += 12 * 60_000
    await landLine(data, { at: new Date(clock.now).toISOString(), branch: 'b1-lamps', head: hex(7), result: 'landed', after: hex(7), by: started[0].by })
    assert.equal((await runner.pass()).did, 'landed')
    const first = await item(store.dir, ids[0])
    assert.equal(valueOf(first, 'State'), 'review')
    assert.ok(history(first).some(one => /server: Went live \S+ \S+ as 77777777 \(waited \d+ min in the line\)/.test(one)), history(first).join('\n'))
    assert.ok((first.sections.get('Context') ?? []).some(one => one.includes('Reported by Lamplighter') && one.includes(`(merged ${hex(7)})`)))
    assert.ok(history(first).some(one => one.endsWith('server: check pending')))
    assert.equal((await runner.pass()).did, 'started')
    clock.now += 11 * 60_000
    await landLine(data, { at: new Date(clock.now).toISOString(), branch: 'b2-lamps', head: hex(2), result: 'refused', stage: 'own-gate', why: OWN, gateLog: 'C:/b/data/landings/b2.log' })
    assert.equal((await runner.pass()).did, 'returned')
    const second = await item(store.dir, ids[1])
    assert.equal(valueOf(second, 'State'), 'refined')
    assert.equal(valueOf(second, 'Owner'), null)
    assert.equal(valueOf(second, 'Branch'), 'b2-lamps', 'the Branch is kept')
    assert.equal(valueOf(second, 'Returned'), `refused: ${OWN.replace(/ · /g, ', ')} · C:/b/data/landings/b2.log · failing: C:/b/test/lamps.test.mjs`)
    assert.ok((await notesTo(store, 'Lamplighter')).some(one => one.startsWith(`${ids[1]} came back from the go-live line`)), 'the builder gets a word')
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
    const ids = await lined(store, remote, [...heads])
    const clock = { now: NOW + 10 * 60_000 }
    const started = []
    const runner = runnerOf({ store, data, heads, clock, started, calls: [] })
    await runner.pass()
    clock.now += 60_000
    await landLine(data, { at: new Date(clock.now).toISOString(), branch: 'b1-lamps', head: hex(1), result: 'refused', stage: 'slot-busy', why: 'chat 3 lands b9-x since 10:42: land after it' })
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

test('B1659: while the board\'s state read hangs, a returned step\'s pass ends, its item is out of the line, and the next landing starts a pass later', { timeout: 30_000 }, async () => {
  const { store, data, remote, done } = await setUp({ chats: ['Partner'] })
  try {
    const heads = new Map([['b1-lamps', hex(1)], ['b2-lamps', hex(2)]])
    const ids = await lined(store, remote, [...heads])
    // Its round is open: a word to the partner is due. (Opened by hand: a step in the line is not refined.)
    const file = join(store.dir, `${ids[0]}.md`)
    await writeFile(file, (await readFile(file, 'utf8')).replace(/^Refined: ready$/m, 'Refined: open').replace('; ready', ''))
    const clock = { now: NOW + 10 * 60_000 }
    const started = []
    const never = () => new Promise(() => {})
    // As server.mjs wires it, on a board whose every send and state read hangs.
    const apply = lineApply({ workAction: body => store.later(clock.now - NOW)(body), reset: never, wake: never })
    const runner = runnerOf({ store, data, heads, clock, started, calls: [], apply })
    assert.equal((await runner.pass()).did, 'started')
    clock.now += 60_000
    await landLine(data, { at: new Date(clock.now).toISOString(), branch: 'b1-lamps', head: hex(1), result: 'refused', stage: 'own-gate', why: OWN, gateLog: 'C:/b/data/landings/b2.log' })
    const ended = await Promise.race([runner.pass(), new Promise(late => setTimeout(() => late({ did: 'hangs' }), 10_000).unref())])
    assert.equal(ended.did, 'returned')
    assert.deepEqual([valueOf(await item(store.dir, ids[0]), 'State'), valueOf(await item(store.dir, ids[0]), 'Refined')], ['refined', 'open'])
    assert.deepEqual((await readLine(lineFileOf(data))).items.map(one => one.step), [ids[1]])
    assert.deepEqual([(await runner.pass()).did, started.map(one => one.branch)], ['started', ['b1-lamps', 'b2-lamps']])
  } finally {
    await done()
  }
})

test('review 2: a fault keeps the item first and backs off; three in a row stop the line and tell Main; line-go lets it go on', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const heads = new Map([['b1-lamps', hex(1)], ['b2-lamps', hex(2)]])
    const ids = await lined(store, remote, [...heads])
    const clock = { now: NOW + 10 * 60_000 }
    const started = []
    const runner = runnerOf({ store, data, heads, clock, started, calls: [] })
    const fault = async () => {
      assert.equal((await runner.pass()).did, 'started')
      clock.now += 60_000
      await landLine(data, { at: new Date(clock.now).toISOString(), branch: 'b1-lamps', head: null, result: 'refused', why: 'the landing lock could not be taken: busy' })
      return runner.pass()
    }
    assert.equal((await fault()).did, 'fault')
    let line = await readLine(lineFileOf(data))
    assert.deepEqual([line.items[0].step, line.items[0].state, line.faults], [ids[0], 'waiting', 1])
    assert.equal(valueOf(await item(store.dir, ids[0]), 'State'), 'in line', 'never returned for a fault')
    // Within its wait nothing starts, also not the second item.
    assert.equal((await runner.pass()).did, 'none')
    clock.now += FAULT_BACKOFF_MS[0]
    assert.equal((await fault()).did, 'fault')
    clock.now += FAULT_BACKOFF_MS[1]
    assert.equal((await fault()).did, 'stopped')
    line = await readLine(lineFileOf(data))
    assert.ok(line.stopped !== null)
    assert.ok((await notesTo(store, 'main')).some(one => one.startsWith('The go-live line stopped after 3 faults in a row: refused: the landing lock could not be taken')))
    clock.now += 60 * 60_000
    assert.match((await runner.pass()).why, /the line is stopped/)
    assert.equal(started.length, 3)
    assert.equal((await store.lamplighter({ action: 'line-go' })).status, 403)
    assert.equal((await store.keeper({ action: 'line-go' })).ok, true)
    assert.equal((await runner.pass()).did, 'started')
    clock.now += 60_000
    await landLine(data, { at: new Date(clock.now).toISOString(), branch: 'b1-lamps', head: hex(1), result: 'landed', after: hex(1) })
    assert.equal((await runner.pass()).did, 'landed')
    assert.equal((await readLine(lineFileOf(data))).faults, 0)
  } finally {
    await done()
  }
})

test('review 2: a landing after a fault counts the faults from none again', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const heads = new Map([['b1-lamps', hex(1)], ['b2-lamps', hex(2)]])
    await lined(store, remote, [...heads])
    const clock = { now: NOW + 10 * 60_000 }
    const runner = runnerOf({ store, data, heads, clock, started: [], calls: [] })
    assert.equal((await runner.pass()).did, 'started')
    clock.now += 60_000
    await landLine(data, { at: new Date(clock.now).toISOString(), branch: 'b1-lamps', head: null, result: 'refused', why: 'the gate cannot start: git worktree add failed: x' })
    assert.equal((await runner.pass()).did, 'fault')
    assert.equal((await readLine(lineFileOf(data))).faults, 1)
    clock.now += FAULT_BACKOFF_MS[0]
    assert.equal((await runner.pass()).did, 'started')
    clock.now += 60_000
    await landLine(data, { at: new Date(clock.now).toISOString(), branch: 'b1-lamps', head: hex(1), result: 'landed', after: hex(1) })
    assert.equal((await runner.pass()).did, 'landed')
    assert.equal((await readLine(lineFileOf(data))).faults, 0)
  } finally {
    await done()
  }
})

test('review 1: a stale store read never deletes an item; only the step\'s own file saying done or dropped does', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const heads = new Map([['b1-lamps', hex(1)]])
    const [id] = await lined(store, remote, [...heads])
    const clock = { now: NOW + 10 * 60_000 }
    const started = []
    // A read from before the line (in progress) passes it over and keeps its item.
    const stale = runnerOf({ store, data, heads, clock, started, calls: [], stepState: async () => 'in progress' })
    assert.equal((await stale.pass()).did, 'none')
    assert.deepEqual((await readLine(lineFileOf(data))).items.map(one => one.step), [id])
    assert.deepEqual(started, [])
    const dropped = runnerOf({ store, data, heads, clock, started, calls: [], stepState: async () => 'dropped' })
    await dropped.pass()
    assert.deepEqual((await readLine(lineFileOf(data))).items, [])
  } finally {
    await done()
  }
})

test('review 1: the watch rule line-lost names a step in line that the line holds no item for, after 5 minutes', () => {
  const at = NOW + 60 * 60_000
  const step = { head: new Map([['Id', 'B7'], ['Kind', 'step'], ['Title', 'Lamps'], ['State', 'in line'], ['Since', stamp(at - 30 * 60_000)]]), sections: new Map() }
  const rule = WATCH_RULES.find(one => one.id === 'line-lost')
  const run = (line, seenAgo) => rule.check(buildView({ state: { chats: [], goliveLine: line }, items: new Map([['B7', step]]), now: at }), { seen: new Map([['line-lost B7', at - seenAgo]]), observed: [] })
  assert.deepEqual(run({ items: [] }, 10 * 60_000).map(one => [one.rule, one.key, one.subject]), [['line-lost', 'line-lost B7', 'B7']])
  assert.deepEqual(run({ items: [] }, 2 * 60_000), [])
  assert.deepEqual(run({ items: [{ step: 'B7' }] }, 10 * 60_000), [])
  assert.deepEqual(run(null, 10 * 60_000), [], 'a board that runs no line')
})

test('review 4: a branch gone from origin returns only its item; the next one lands', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const heads = new Map([['b1-lamps', hex(1)], ['b2-lamps', hex(2)]])
    const ids = await lined(store, remote, [...heads])
    heads.delete('b1-lamps')
    const clock = { now: NOW + 10 * 60_000 }
    const started = []
    const calls = []
    const runner = runnerOf({ store, data, heads, clock, started, calls })
    // The one fact: the look reads origin's heads first. Gone in ONE look marks the item (chat 1's read of the one-fact head, 1: a half
    // answer must never give a step back) and the look goes on; gone in two looks in a row gives it back (the look's one event).
    const first = await runner.pass()
    assert.deepEqual([first.did, started.map(one => one.branch)], ['started', ['b2-lamps']], first.why)
    assert.equal((await readLine(lineFileOf(data))).items[0].goneOrigin, true, 'marked, and the look went on to the next item')
    assert.equal(valueOf(await item(store.dir, ids[0]), 'State'), 'in line', 'not given back at the first look')
    await landLine(data, { at: new Date(clock.now).toISOString(), branch: 'b2-lamps', head: hex(2), result: 'landed', after: hex(2), by: started[0].by })
    assert.equal((await runner.pass()).did, 'landed')
    const look = await runner.pass()
    assert.deepEqual([look.did, look.why], ['returned', 'b1-lamps is gone from origin (two looks in a row)'])
    assert.equal(valueOf(await item(store.dir, ids[0]), 'State'), 'refined')
  } finally {
    await done()
  }
})

test('review 5: a hold or a take-out while the branch merges stops the start of land.ps1', async () => {
  for (const how of ['hold', 'out']) {
    const { store, data, remote, done } = await setUp()
    try {
      const heads = new Map([['b1-lamps', hex(1)]])
      const [id] = await lined(store, remote, [...heads])
      const clock = { now: NOW + 10 * 60_000 }
      const started = []
      const onMerge = async () => {
        const answer = how === 'hold' ? await store.keeper({ action: 'line-hold', id, on: 'on' }) : await store.keeper({ action: 'line-out', id })
        assert.equal(answer.ok, true, answer.why)
      }
      const runner = runnerOf({ store, data, heads, clock, started, calls: [], onMerge })
      assert.equal((await runner.pass()).did, 'none')
      assert.deepEqual(started, [], how)
    } finally {
      await done()
    }
  }
})

test('a landing gone without a line whose head origin/main holds already landed; a merge conflict returns the step, its Branch kept; Pause and Low start nothing', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const heads = new Map([['b1-lamps', hex(1)], ['b2-lamps', hex(2)]])
    const ids = await lined(store, remote, [...heads])
    const clock = { now: NOW + 10 * 60_000 }
    for (const hold of [{ paused: true }, { level: 'low' }]) {
      const started = []
      const look = await runnerOf({ store, data, heads, clock, started, calls: [], ...hold }).pass()
      assert.equal(look.did, 'none')
      assert.deepEqual(started, [])
    }
    let alive = true
    const started = []
    const mainHolds = new Set()
    const runner = runnerOf({ store, data, heads, clock, started, calls: [], runs: () => alive, mainHolds })
    assert.equal((await runner.pass()).did, 'started')
    alive = false
    assert.equal((await runner.pass()).did, 'gone')
    // Its land.ps1 landed it and died before its line: main holds the head now.
    mainHolds.add(hex(1))
    clock.now += GONE_MS
    assert.equal((await runner.pass()).did, 'landed')
    assert.equal(valueOf(await item(store.dir, ids[0]), 'State'), 'review')
    const calls = []
    const conflicting = runnerOf({ store, data, heads, conflicts: new Set(['b2-lamps']), clock, started, calls })
    assert.equal((await conflicting.pass()).did, 'returned')
    assert.ok(calls.some(one => one.args.join(' ') === 'merge --abort'))
    const step = await item(store.dir, ids[1])
    assert.equal(valueOf(step, 'State'), 'refined')
    assert.equal(valueOf(step, 'Branch'), 'b2-lamps')
    assert.equal(valueOf(step, 'Returned'), 'merging origin/main into b2-lamps conflicts in src/a.mjs, src/b.mjs · no gate log · failing: none named')
    assert.deepEqual((await readLine(lineFileOf(data))).items, [])
  } finally {
    await done()
  }
})

test('a runner made anew mid-landing (the board restarted) reads the landing from the file and picks up its result', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const heads = new Map([['b1-lamps', hex(1)]])
    const [id] = await lined(store, remote, [...heads])
    const clock = { now: NOW + 10 * 60_000 }
    const started = []
    assert.equal((await runnerOf({ store, data, heads, clock, started, calls: [] }).pass()).did, 'started')
    clock.now += 15 * 60_000
    await landLine(data, { at: new Date(clock.now).toISOString(), branch: 'b1-lamps', head: hex(1), result: 'landed', after: hex(1) })
    assert.equal((await runnerOf({ store, data, heads, clock, started, calls: [] }).pass()).did, 'landed')
    assert.equal(valueOf(await item(store.dir, id), 'State'), 'review')
    assert.equal(started.length, 1, 'never landed twice')
  } finally {
    await done()
  }
})

test('a returned step comes first in the hand-out and to its builder when free, else to the next free worker', async () => {
  const { store, remote, done } = await setUp()
  try {
    const [id] = await lined(store, remote, [['b1-lamps', hex(1)]])
    assert.equal((await store.server({ action: 'line-returned', id, why: 'refused: the gate fails', gateLog: 'x.log', failing: ['test/a.test.mjs'] })).ok, true)
    const fix = await store.partner({ ...LAMP, title: 'A fix of the lamps' })
    const other = await store.partner({ ...LAMP, title: 'More lamps' })
    const all = await items(store.dir)
    all.get(fix.result.id).head.set('Priority', 'fix')
    const { ready } = readyList(all, { now: NOW + 3_600_000 })
    assert.equal(ready[0].id, id)
    assert.equal(ready[0].rank, RETURNED_RANK)
    assert.ok(ready.findIndex(one => one.id === fix.result.id) > 0 && ready.some(one => one.id === other.result.id))
    assert.equal(ready[0].prefers, 'Lamplighter')
    assert.equal(ready[0].keptFor, null, 'a preference, never a wait')
    assert.equal(match({ ready, idle: [{ name: 'Spare', isRunning: true }, { name: 'Lamplighter', isRunning: true }], items: all }).find(one => one.id === id).chat, 'Lamplighter')
    assert.equal(match({ ready, idle: [{ name: 'Spare', isRunning: true }], items: all }).find(one => one.id === id).chat, 'Spare')
    // Never held for the person's pick: it was started already.
    assert.equal(readyList(all, { now: NOW + 3_600_000, beyondFocus: false }).ready[0].id, id)
  } finally {
    await done()
  }
})

test('line-out gives the step back to refined as returned (its builder first); line-move and line-hold are the main chat\'s and the person\'s', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const ids = await lined(store, remote, [['b1-lamps', hex(1)], ['b2-lamps', hex(2)]])
    assert.equal((await store.lamplighter({ action: 'line-move', id: ids[1], before: ids[0] })).status, 403)
    assert.equal((await store.keeper({ action: 'line-move', id: ids[1], before: ids[0] })).ok, true)
    assert.deepEqual((await readLine(lineFileOf(data))).items.map(one => one.step), [ids[1], ids[0]])
    assert.equal((await store.person({ action: 'line-hold', id: ids[1], on: 'on' })).ok, true)
    assert.equal(nextItem(await readLine(lineFileOf(data))).step, ids[0])
    const out = await store.keeper({ action: 'line-out', id: ids[0] })
    assert.equal(out.ok, true, out.why)
    const step = await item(store.dir, ids[0])
    assert.deepEqual([valueOf(step, 'State'), valueOf(step, 'Owner'), valueOf(step, 'Branch')], ['refined', null, 'b1-lamps'])
    assert.equal(valueOf(step, 'Returned'), 'taken out of the line by Keeper · no gate log · failing: none named')
    assert.equal(readyList(await items(store.dir), { now: NOW + 3_600_000 }).ready.find(one => one.id === ids[0]).prefers, 'Lamplighter')
    assert.deepEqual((await readLine(lineFileOf(data))).items.map(one => one.step), [ids[1]])
  } finally {
    await done()
  }
})

test('a step in the go-live line still holds its files: a step on the same files is not given until it is live', async () => {
  const { store, remote, done } = await setUp()
  try {
    const [id] = await lined(store, remote, [['b1-lamps', hex(1)]])
    const same = await store.partner({ ...LAMP, title: 'More lamps on the same files' })
    const all = await items(store.dir)
    all.get(id).sections.set('Touches', ['worker-board/src/lamps.mjs'])
    all.get(same.result.id).sections.set('Touches', ['worker-board/src/lamps.mjs'])
    const { ready, held } = readyList(all, { now: NOW + 3_600_000 })
    assert.equal(ready.some(one => one.id === same.result.id), false)
    const hold = held.find(one => one.id === same.result.id)
    assert.match(hold.why, /in the go-live line/)
    // Review 7: the free signal knows it: the held step's files belong to a step someone has.
    assert.match(leftOutWhy({ id: same.result.id, kind: 'held', why: hold.why }, { items: all, skip: new Map() }) ?? '', /is at work/)
  } finally {
    await done()
  }
})

test('review 7: the Supervisor\'s ready-while-free rule waits like the hand-out for a step in the go-live line', () => {
  const at = NOW
  const head = (id, state, more = {}) => ({ head: new Map(Object.entries({ Id: id, Kind: 'step', Title: id, State: state, Since: stamp(at - 3_600_000), ...more })), sections: new Map([['Context', ['  Touches: src/a.mjs']]]) })
  const store = new Map([['B5', head('B5', 'refined', { Refined: 'ready' })], ['B6', head('B6', 'in line', { Owner: 'Mason' })]])
  const painter = { name: 'Painter', isMain: false, isLeftover: false, state: 'free', isRunning: true, onSequence: true, handover: { state: 'free', why: null, step: null }, report: { state: 'idle', since: at - 40 * 60_000, background: false, at } }
  const view = buildView({ state: { chats: [painter], readyList: { ready: [{ id: 'B5', rank: 2, keptFor: null, keptUntil: null, pinned: null }], held: [] } }, items: store, now: at })
  const rule = WATCH_RULES.find(one => one.id === 'ready-while-free')
  assert.deepEqual(rule.check(view, { seen: new Map([['ready-while-free Painter', at - 30 * 60_000]]), observed: [] }), [])
})

test('third look A: a rolled-back landing returns the step "rolled back: <why>" and is never merged with main again', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const heads = new Map([['b1-lamps', hex(1)]])
    const [id] = await lined(store, remote, [...heads])
    const clock = { now: NOW + 10 * 60_000 }
    const started = []
    const calls = []
    const runner = runnerOf({ store, data, heads, clock, started, calls })
    assert.equal((await runner.pass()).did, 'started')
    const merges = calls.filter(one => one.args[0] === 'merge').length
    clock.now += 60_000
    await landLine(data, { at: new Date(clock.now).toISOString(), branch: 'b1-lamps', head: hex(1), result: 'rolled-back', why: 'the canary did not come back' })
    assert.equal((await runner.pass()).did, 'returned')
    const step = await item(store.dir, id)
    assert.equal(valueOf(step, 'State'), 'refined')
    assert.match(valueOf(step, 'Returned'), /^rolled back: the canary did not come back · /)
    assert.equal(calls.filter(one => one.args[0] === 'merge').length, merges, 'no merge of main after the rollback')
    assert.ok(!calls.slice(1).some(one => one.args[0] === 'push' && calls.indexOf(one) > calls.findIndex(c => c.args[0] === 'land.ps1')), 'nothing pushed after it')
  } finally {
    await done()
  }
})

test('third look A: a merge whose tree is main\'s (main reverted the change) is never pushed: the step is returned', async () => {
  const calls = []
  const heads = new Map([['b1-lamps', hex(1)]])
  const merged = new Map([['b1-lamps', hex(9)]])
  const answer = await mergeMain({ step: 'B1', branch: 'b1-lamps', head: hex(1) }, { git: fakeGit({ heads, merged, calls, sameTree: new Set(['b1-lamps']) }), boardDir: 'C:/b', tempRoot: 'C:/t' })
  assert.equal(answer.conflict, true)
  assert.match(answer.why, /leaves none of its own changes/)
  assert.ok(!calls.some(one => one.args[0] === 'push'), 'not pushed')
  assert.ok(!calls.some(one => one.args[0] === 'update-ref'), 'the branch is not moved')
})

test('third look C: a head origin/main already holds, with no landing revert after it, counts as landed before any merge or return', async () => {
  const heads = new Map([['b1-lamps', hex(1)]])
  const kept = await landedOnMain({ step: 'B1', branch: 'b1-lamps', head: hex(1) }, { git: fakeGit({ heads, calls: [], mainHolds: new Set([hex(1)]), mainLog: `${hex(8)}\tB9: something else\n${hex(9)}\tB10: more` }), boardDir: 'C:/b' })
  assert.deepEqual(kept, { landed: true, merged: hex(1) })
  const reverted = await landedOnMain({ step: 'B1', branch: 'b1-lamps', head: hex(1) }, { git: fakeGit({ heads, calls: [], mainHolds: new Set([hex(1)]), mainLog: `${hex('c')}\tRevert the landing of b1-lamps (aaaaaaa..1111111): the canary did not come back` }), boardDir: 'C:/b' })
  assert.deepEqual(reverted, { landed: false, reverted: hex('c') })
  // Third check (4): a newer revert of that revert makes the landing live again.
  const again = await landedOnMain({ step: 'B1', branch: 'b1-lamps', head: hex(1) }, { git: fakeGit({ heads, calls: [], mainHolds: new Set([hex(1)]), mainLog: `${hex('d')}\tRevert "Revert the landing of b1-lamps (aaaaaaa..1111111): x"\n${hex('c')}\tRevert the landing of b1-lamps (aaaaaaa..1111111): x` }), boardDir: 'C:/b' })
  assert.deepEqual(again, { landed: true, merged: hex(1) })
  // Fault 3: the item's CURRENT head alone counts. An older head the line pushed for it (kept in `pushed`) on main says nothing about
  // the fix approved on top of it: not landed, so the line lands the new head next.
  const older = await landedOnMain({ step: 'B1', branch: 'b1-lamps', head: hex(2), pushed: [hex(1), hex(2)] }, { git: fakeGit({ heads, calls: [], mainHolds: new Set([hex(1)]), mainLog: '' }), boardDir: 'C:/b' })
  assert.deepEqual(older, { landed: false })
  // The one fact: a head the checkout does not hold yet (pushed after the entry) is fetched by its branch, once, and then compared: a
  // revert on main after it is still found (without the fetch the head would be skipped as unknown and the revert missed).
  const unknown = new Set([hex(1)])
  const fetches = []
  const late = await landedOnMain({ step: 'B1', branch: 'b1-lamps', head: hex(1) }, { git: fakeGit({ heads, calls: [], mainHolds: new Set([hex(1)]), unknown, onFetch: branch => { fetches.push(branch); if (branch === 'b1-lamps') unknown.delete(hex(1)) }, mainLog: `${hex('c')}\tRevert the landing of b1-lamps (aaaaaaa..1111111): the canary did not come back` }), boardDir: 'C:/b' })
  assert.deepEqual(late, { landed: false, reverted: hex('c') })
  assert.deepEqual(fetches, ['main', 'b1-lamps'], 'main first, then the branch once')
  assert.equal((await landedOnMain({ step: 'B1', branch: 'b1-lamps', head: hex(1) }, { git: fakeGit({ heads, calls: [] }), boardDir: 'C:/b' })).landed, false)
  // In the runner: landed at once, its branch gone from origin (land.ps1 removed it) or not, and no merge, no land.ps1 (the one fact: the
  // look's one ls-remote reads origin's heads first, and finds the branch gone).
  const { store, data, remote, done } = await setUp()
  try {
    const [id] = await lined(store, remote, [...heads])
    const calls = []
    const started = []
    const runner = runnerOf({ store, data, heads: new Map(), clock: { now: NOW + 10 * 60_000 }, started, calls, mainHolds: new Set([hex(1)]) })
    assert.equal((await runner.pass()).did, 'landed')
    assert.equal(valueOf(await item(store.dir, id), 'State'), 'review')
    assert.ok(!calls.some(one => ['merge', 'land.ps1'].includes(one.args[0])), calls.map(one => one.args.join(' ')).join('\n'))
    assert.ok((await item(store.dir, id)).sections.get('Context').some(one => one.includes(`(merged ${hex(1)})`)))
  } finally {
    await done()
  }
})

test('third look D: a stopped line is a Supervisor finding until line-go, and an amber note on top of the board', async () => {
  const rule = WATCH_RULES.find(one => one.id === 'line-stopped')
  const at = NOW
  const run = line => rule.check(buildView({ state: { chats: [], goliveLine: line }, items: new Map(), now: at }), { seen: new Map(), observed: [] })
  const found = run({ items: [{ step: 'B7' }], stopped: { why: 'refused: the landing lock could not be taken', at } })
  assert.deepEqual(found.map(one => [one.rule, one.key]), [['line-stopped', 'line-stopped board']])
  assert.match(found[0].text, /work line-go/)
  assert.deepEqual(run({ items: [], stopped: null }), [])
  // The page's note (public/board.js lineStoppedNote) and its place on top, amber (is-problem: the board's attention colour).
  const script = await readFile(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'public', 'board.js'), 'utf8')
  const html = await readFile(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'public', 'index.html'), 'utf8')
  const page = {}
  vm.runInNewContext(`${script.slice(script.indexOf('// golive:start'), script.indexOf('// golive:end'))}\nObject.assign(this, { lineStoppedNote })`, page)
  assert.equal(page.lineStoppedNote({ items: [], stopped: { why: 'refused: the lock', at } }), 'Go-live line stopped: refused: the lock — Main: line-go')
  assert.equal(page.lineStoppedNote({ items: [], stopped: null }), null)
  assert.equal(page.lineStoppedNote(null), null)
  assert.match(html, /<p class="app-note is-problem" id="line-note" role="status" hidden><\/p>/)
  assert.match(script, /\n {2}drawLineNote\(state\)\n/)
})

test('third look E: line-out takes a step in line whose line lost its item; line-lost names exactly that action', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const [id] = await lined(store, remote, [['b1-lamps', hex(1)]])
    await writeFile(lineFileOf(data), JSON.stringify({ items: [] }))
    const rule = WATCH_RULES.find(one => one.id === 'line-lost')
    const found = rule.check(buildView({ state: { chats: [], goliveLine: { items: [] } }, items: await items(store.dir), now: NOW + 3_600_000 }), { seen: new Map([[`line-lost ${id}`, NOW]]), observed: [] })
    assert.match(found[0].text, new RegExp(`Main: work line-out ${id}\\b`))
    const out = await store.keeper({ action: 'line-out', id })
    assert.equal(out.ok, true, out.why)
    const step = await item(store.dir, id)
    assert.deepEqual([valueOf(step, 'State'), valueOf(step, 'Returned')], ['refined', 'taken out of the line by Keeper · no gate log · failing: none named'])
    // A step neither in line nor in the line is refused as before.
    assert.equal((await store.keeper({ action: 'line-out', id })).status, 409)
  } finally {
    await done()
  }
})

// The core review of the comparison with main. Mutants: the log's files whatever the line says, none where the line has none of its own, the field
// lost in landingsOf.
test('a step that comes back names only the files that refused it, as the landing line says; a line where nothing was run again has those of the gate log', async () => {
  const line = failing => JSON.stringify({ at: new Date(NOW).toISOString(), branch: 'b1-lamps', result: 'refused', ...(failing === undefined ? {} : { failing }) })
  assert.deepEqual([['test/a.test.mjs'], [], null, undefined, 'x'].map(failing => landingsOf(line(failing))[0].failing), [['test/a.test.mjs'], [], null, null, null])
  for (const [failing, named] of [[['test/b.test.mjs'], 'test/b.test.mjs'], [[], 'none named'], [null, 'C:/b/test/lamps.test.mjs']]) {
    const { store, data, remote, done } = await setUp()
    try {
      const heads = new Map([['b2-lamps', hex(2)]])
      const [id] = await lined(store, remote, [...heads])
      const clock = { now: NOW + 10 * 60_000 }
      const runner = runnerOf({ store, data, heads, merged: new Map(), clock, started: [], calls: [] })
      assert.equal((await runner.pass()).did, 'started')
      clock.now += 11 * 60_000
      await landLine(data, { at: new Date(clock.now).toISOString(), branch: 'b2-lamps', head: hex(2), result: 'refused', stage: 'own-gate', why: OWN, gateLog: 'C:/b/data/landings/b2.log', failing })
      assert.equal((await runner.pass()).did, 'returned')
      assert.ok(valueOf(await item(store.dir, id), 'Returned').endsWith(` · failing: ${named}`), valueOf(await item(store.dir, id), 'Returned'))
    } finally {
      await done()
    }
  }
})

test('third check 3: a rollback returns the step without its failing files, counts toward the stop and tells Main; a failed rollback stops the line at once', async () => {
  for (const [result, stops] of [['rolled-back', false], ['rollback-failed', true]]) {
    const { store, data, remote, done } = await setUp()
    try {
      const heads = new Map([['b1-lamps', hex(1)], ['b2-lamps', hex(2)]])
      const ids = await lined(store, remote, [...heads])
      const clock = { now: NOW + 10 * 60_000 }
      const runner = runnerOf({ store, data, heads, clock, started: [], calls: [] })
      assert.equal((await runner.pass()).did, 'started')
      clock.now += 60_000
      await landLine(data, { at: new Date(clock.now).toISOString(), branch: 'b1-lamps', head: hex(1), result, why: 'the canary did not come back', gateLog: 'C:/b/data/landings/b2.log' })
      assert.equal((await runner.pass()).did, stops ? 'stopped' : 'returned', result)
      const step = await item(store.dir, ids[0])
      assert.equal(valueOf(step, 'State'), 'refined')
      assert.match(valueOf(step, 'Returned'), / · failing: none named$/, 'a rollback names no failing files')
      const line = await readLine(lineFileOf(data))
      assert.equal(line.faults, 1, result)
      assert.equal(line.stopped !== null, stops, result)
      const notes = await notesTo(store, 'main')
      assert.ok(notes.some(one => (stops ? /main or a board may be broken/ : new RegExp(`rolled ${ids[0]} back`)).test(one)), notes.join('\n'))
      // Final fix 3: a failed rollback's stop says its own reason, never "after 3 faults".
      if (stops) {
        assert.ok(!notes.some(one => /after 3 faults/.test(one)), notes.join('\n'))
        assert.equal(line.stopped.why, 'the rollback failed: main or a board may be broken')
        assert.match((await runner.pass()).why, /the line is stopped after a failed rollback/)
      }
    } finally {
      await done()
    }
  }
})

test('third check 3: a rollback after a fault is the second fault in a row, never a fresh start', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const heads = new Map([['b1-lamps', hex(1)]])
    await lined(store, remote, [...heads])
    const clock = { now: NOW + 10 * 60_000 }
    const runner = runnerOf({ store, data, heads, clock, started: [], calls: [] })
    assert.equal((await runner.pass()).did, 'started')
    clock.now += 60_000
    await landLine(data, { at: new Date(clock.now).toISOString(), branch: 'b1-lamps', head: null, result: 'refused', why: 'the landing lock could not be taken: busy' })
    assert.equal((await runner.pass()).did, 'fault')
    clock.now += FAULT_BACKOFF_MS[0]
    assert.equal((await runner.pass()).did, 'started')
    clock.now += 60_000
    await landLine(data, { at: new Date(clock.now).toISOString(), branch: 'b1-lamps', head: hex(1), result: 'rolled-back', why: 'the canary did not come back' })
    assert.equal((await runner.pass()).did, 'returned')
    assert.equal((await readLine(lineFileOf(data))).faults, 2)
  } finally {
    await done()
  }
})

test('final fix 2: a rollback whose give-back the store refuses is counted and told once per landing, not on every pass', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const heads = new Map([['b1-lamps', hex(1)]])
    const [id] = await lined(store, remote, [...heads])
    const clock = { now: NOW + 10 * 60_000 }
    let refusals = 2
    const apply = body => (body.action === 'line-returned' && refusals-- > 0 ? { ok: false, status: 500, why: 'the file could not be written' } : store.later(clock.now - NOW)(body))
    const runner = runnerOf({ store, data, heads, clock, started: [], calls: [], apply })
    assert.equal((await runner.pass()).did, 'started')
    clock.now += 60_000
    await landLine(data, { at: new Date(clock.now).toISOString(), branch: 'b1-lamps', head: hex(1), result: 'rolled-back', why: 'the canary did not come back' })
    assert.equal((await runner.pass()).did, 'error')
    clock.now += 30_000
    assert.equal((await runner.pass()).did, 'error')
    assert.equal((await readLine(lineFileOf(data))).faults, 1, 'one fault for the one landing')
    assert.equal((await readLine(lineFileOf(data))).stopped, null)
    clock.now += 30_000
    assert.equal((await runner.pass()).did, 'returned')
    assert.equal(valueOf(await item(store.dir, id), 'State'), 'refined')
    assert.equal((await readLine(lineFileOf(data))).faults, 1)
    assert.equal((await notesTo(store, 'main')).filter(one => one.includes(`rolled ${id} back`)).length, 1, 'Main told once')
  } finally {
    await done()
  }
})

test('third check 4: main holds a revert of the branch\'s earlier landing: never merged, the step is returned to revert that revert', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const heads = new Map([['b1-lamps', hex(1)]])
    const [id] = await lined(store, remote, [...heads])
    const calls = []
    const runner = runnerOf({ store, data, heads, clock: { now: NOW + 10 * 60_000 }, started: [], calls, mainLog: `${hex('e')}\tRevert the landing of b1-lamps (aaaaaaa..bbbbbbb): the canary did not come back` })
    const look = await runner.pass()
    assert.equal(look.did, 'returned')
    assert.equal(look.why, `main reverted your earlier landing (${hex('e').slice(0, 8)}): revert that revert on your branch first`)
    assert.ok(!calls.some(one => one.args[0] === 'merge' || one.args[0] === 'push'), 'never merged, never pushed')
    assert.equal(valueOf(await item(store.dir, id), 'State'), 'refined')
  } finally {
    await done()
  }
})

test('third check 5: own-merge is tried again with the backoff and counts toward the stop', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const heads = new Map([['b1-lamps', hex(1)]])
    await lined(store, remote, [...heads])
    const clock = { now: NOW + 10 * 60_000 }
    const runner = runnerOf({ store, data, heads, clock, started: [], calls: [] })
    for (let round = 1; round <= 3; round += 1) {
      assert.equal((await runner.pass()).did, 'started')
      clock.now += 60_000
      await landLine(data, { at: new Date(clock.now).toISOString(), branch: 'b1-lamps', head: hex(1), result: 'refused', stage: 'own-merge', why: 'merge main into b1-lamps first' })
      assert.equal((await runner.pass()).did, round === 3 ? 'stopped' : 'fault')
      if (round < 3) assert.equal((await runner.pass()).did, 'none', 'within its wait')
      clock.now += FAULT_BACKOFF_MS[round - 1]
    }
  } finally {
    await done()
  }
})

test('land.ps1 is started detached and hidden with no pipes, and unref-ed, so it outlives the board and opens no window', () => {
  const seen = []
  const child = { pid: 321, on() {}, unref() { seen.push('unref') } }
  assert.throws(() => startLand({ boardDir: 'C:/b', branch: 'b1-lamps', by: 'x', start: () => ({ pid: 1 }) }), /only with the full head it lands/, 'fault 2: never without the head')
  assert.throws(() => startLand({ boardDir: 'C:/b', branch: 'b1-lamps', by: 'x', head: hex(1).slice(0, 8), start: () => ({ pid: 1 }) }), /only with the full head it lands/)
  const pid = startLand({ boardDir: 'C:/b', branch: 'b1-lamps', by: lineBy({ step: 'B1', by: 'Worker 3' }), head: hex(1).toUpperCase(), start: (command, args, options) => { seen.push({ command, args, options }); return child } })
  assert.equal(pid, 321)
  assert.equal(seen[0].command, 'powershell')
  assert.deepEqual(seen[0].args, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join('C:/b', 'tools', 'land.ps1'), 'b1-lamps', '-By', 'go-live line - B1 - Worker 3', '-Head', hex(1)], 'fault 2: land.ps1 gets the head it lands')
  assert.equal(seen[0].options.detached, true)
  assert.equal(seen[0].options.windowsHide, true)
  assert.equal(seen[0].options.stdio, 'ignore')
  assert.deepEqual(LAND_SPAWN_OPTIONS, { detached: true, windowsHide: true, stdio: 'ignore' })
  assert.ok(seen.includes('unref'))
})

test('the merge leaves no worktree behind; an item whose head is not origin\'s any more (a move during the look) is looked at again, never merged', async () => {
  const heads = new Map([['b1-lamps', hex(5)]])
  // The one fact: the item's head is origin's as the look read it; origin elsewhere now means a move during the look: `again`, no merge.
  const moved = await mergeMain({ step: 'B1', branch: 'b1-lamps', head: hex(1) }, { git: fakeGit({ heads, calls: [] }), boardDir: 'C:/b', tempRoot: 'C:/t' })
  assert.deepEqual([moved.again, moved.conflict, moved.ok], [true, undefined, undefined])
  assert.match(moved.why, /moved on origin during the look .*: looked at again/)
  const calls = []
  const ok = await mergeMain({ step: 'B1', branch: 'b1-lamps', head: hex(5) }, { git: fakeGit({ heads, calls }), boardDir: 'C:/b', tempRoot: 'C:/t', id: () => 'x' })
  assert.deepEqual(ok, { ok: true, head: hex(5) })
  const words = calls.map(one => one.args.join(' '))
  assert.ok(!words.some(one => one.startsWith('push')), 'nothing to push when main is in it already')
  assert.ok(!words.some(one => one.startsWith('update-ref')), 'fault 2: the board\'s local branch is never moved; land.ps1 gets the head')
  assert.ok(words.includes(`worktree remove --force ${join('C:/t', 'golive-B1-x')}`))
})

test('the CPU mode: the mode file\'s level, else the board\'s own; updateLine keeps the line\'s faults', async () => {
  assert.equal(await modeLevel({ modeFile: 'x', read: async () => JSON.stringify({ level: 'low' }) }), 'low')
  assert.equal(await modeLevel({ modeFile: 'x', read: async () => { throw new Error('none') }, fallback: () => 'full' }), 'full')
  const data = await mkdtemp(join(tmpdir(), 'golive-file-'))
  try {
    const file = lineFileOf(data)
    await updateLine(file, line => withFault(withItem(line, { step: 'B1', branch: 'b', head: hex(1) }), 'B1', 'x', NOW))
    await updateLine(file, line => withHeld(line, 'B1', true))
    assert.equal((await readLine(file)).faults, 1)
  } finally {
    await rm(data, { recursive: true, force: true })
  }
})

// Chat 1's core review of the combo of P3, F74 and P1 (2026-11-30), part B: before the line is switched on.

test('review B: a landings line of another chat\'s land.ps1 for the same branch and head is not the item\'s: the line\'s own landing goes on', () => {
  const item = { step: 'B1', branch: 'b1-x', head: hex(1), by: 'Lamplighter', state: 'landing', pid: 9, startedAt: NOW }
  const at = NOW + 60_000
  const foreign = { at, by: 'Lava Tactics - Worker 6', branch: 'b1-x', head: hex(1), result: 'refused', kind: 'slot-busy', why: 'go-live line - B1 - Lamplighter lands b1-x since 10:42: land after it' }
  assert.deepEqual(landingResult(item, [foreign], { now: at, runs: () => true }), { kind: 'running' }, 'a retry loop\'s slot-busy line detaches nothing')
  assert.equal(lineBy(item), 'go-live line - B1 - Lamplighter')
  assert.equal(landingResult(item, [{ ...foreign, by: lineBy(item) }], { now: at, runs: () => true }).kind, 'again')
  assert.equal(landingResult(item, [{ ...foreign, by: 'GO-LIVE LINE - B1 - lamplighter' }], { now: at }).kind, 'again', 'any case')
  assert.equal(landingResult(item, [{ ...foreign, by: undefined }], { now: at }).kind, 'again', 'a line without by (older) counts as before')
  assert.equal(landingResult(item, [{ ...foreign, by: lineBy(item), result: 'landed', kind: 'landed', after: hex(3) }], { now: at }).kind, 'landed')
})

test('review B: a landing runs only while its pid also holds the landing lock once the start grace is over, and never past the cap', () => {
  const item = { step: 'B1', branch: 'b1-x', head: hex(1), state: 'landing', pid: 9, startedAt: NOW }
  const runs = () => true
  assert.deepEqual(landingResult(item, [], { now: NOW + 60_000, runs, lockPid: null }), { kind: 'running' }, 'within the grace the pid is enough (land.ps1 takes the lock first)')
  assert.deepEqual(landingResult(item, [], { now: NOW + START_GRACE_MS + 1, runs, lockPid: 9 }), { kind: 'running' })
  assert.deepEqual(landingResult(item, [], { now: NOW + START_GRACE_MS + 1, runs, lockPid: null }), { kind: 'gone' }, 'the pid runs (another program\'s after a restart), no lock: gone')
  assert.deepEqual(landingResult(item, [], { now: NOW + START_GRACE_MS + 1, runs, lockPid: 4242 }), { kind: 'gone' }, 'another landing holds the lock')
  assert.deepEqual(landingResult(item, [], { now: NOW + 3 * 60 * 60_000, runs }), { kind: 'running' }, 'the lock not known: the pid alone, as before')
  assert.deepEqual(landingResult(item, [], { now: NOW + LANDING_CAP_MS, runs, lockPid: 9 }), { kind: 'gone' }, 'past the cap even with the lock')
  const gone = { ...item, goneAt: NOW + START_GRACE_MS + 1 }
  assert.equal(landingResult(gone, [], { now: NOW + START_GRACE_MS + 2, runs, lockPid: null }), null, 'gone and marked, the 20 minutes not over: nothing changes (fault 1: never "running")')
  assert.equal(landingResult(gone, [], { now: NOW + START_GRACE_MS + 1 + GONE_MS, runs, lockPid: null }).kind, 'fault', 'then the usual fault, and the step goes back')
})

test('part B: the landing\'s age against the cap is AWAKE time: a PC asleep for hours ends no landing; wall time without a clock, as before', () => {
  const runs = pid => pid === 9
  const item = { step: 'B1', branch: 'b1-x', head: hex(1), state: 'landing', pid: 9, startedAt: NOW }
  // A clock that saw one awake hour between the start and now (the rest was a sleep).
  const awakeMs = (since, now) => Math.min(now - since, 60 * 60_000)
  assert.deepEqual(landingResult(item, [], { now: NOW + LANDING_CAP_MS + 60_000, runs, lockPid: 9, awakeMs }), { kind: 'running' }, 'an hour awake: it runs')
  assert.deepEqual(landingResult(item, [], { now: NOW + LANDING_CAP_MS + 60_000, runs, lockPid: 9 }), { kind: 'gone' }, 'wall time by default: past the cap')
  assert.deepEqual(landingResult(item, [], { now: NOW + 60_000, runs, lockPid: 9, awakeMs: (since, now) => now - since + LANDING_CAP_MS }), { kind: 'gone' }, 'the cap holds in awake time too')
})

test('part B, review 6: the record of sleeps comes from the board\'s own off stretches (the history\'s gap lines), one record for the runner and the state; wall time without', () => {
  const t0 = NOW
  const gaps = [{ from: t0 + 30_000, to: t0 + 30_000 + 3 * 60 * 60_000 }]
  const record = awakeRecordOf(gaps)
  assert.deepEqual(record, { beatMs: 0, sleeps: [{ from: t0 + 30_000, to: t0 + 30_000 + 3 * 60 * 60_000, lost: 3 * 60 * 60_000 }] })
  const clock = awakeMsOf(record)
  assert.equal(clock(t0 - 10 * 60_000, t0), 10 * 60_000, 'before the gap: wall time')
  assert.equal(clock(t0, t0 + 30_000), 30_000)
  assert.equal(clock(t0, t0 + 30_000 + 3 * 60 * 60_000), 30_000, 'the three hours off count nothing')
  assert.equal(clock(t0 + 30_000 + 60 * 60_000, t0 + 30_000 + 3 * 60 * 60_000), 0, 'a moment inside the gap: nothing awake since')
  assert.equal(clock(t0, t0 + 30_000 + 3 * 60 * 60_000 + 20_000), 50_000, 'after the gap: awake again')
  assert.deepEqual(awakeRecordOf([]), { beatMs: 0, sleeps: [] })
  assert.deepEqual(awakeRecordOf([{ from: 5, to: 5 }, { from: 'x' }, null]), { beatMs: 0, sleeps: [] }, 'an empty or torn gap is none')
  assert.equal(awakeMsOf(awakeRecordOf([]))(t0, t0 + 60_000), 60_000, 'no gaps: wall time')
  assert.equal(awakeMsOf(null)(t0, t0 + 60_000), 60_000, 'no record: wall time')
})

test('part B, review 6: the landing\'s age and the go wait are the same over a board restart and a night: a runner made anew reads the same gaps', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const heads = new Map([['b1-lamps', hex(1)]])
    await lined(store, remote, [...heads])
    const clock = { now: NOW + 10 * 60_000 }
    const started = []
    const calls = []
    const gaps = []
    const runner = runnerOf({ store, data, heads, merged: new Map([['b1-lamps', hex(7)]]), clock, started, calls, gaps })
    assert.equal((await runner.pass()).did, 'started')
    assert.equal((await runner.pass()).did, 'landing')
    assert.deepEqual(runner.awake(), { beatMs: 0, sleeps: [] }, 'the record the state shows: no gap yet')
    // The PC sleeps five hours (longer than the cap): the board's history has the gap. The board restarts: a runner made anew.
    gaps.push({ from: clock.now + 60_000, to: clock.now + 5 * 60 * 60_000 })
    clock.now += 5 * 60 * 60_000 + 30_000
    const anew = runnerOf({ store, data, heads, merged: new Map([['b1-lamps', hex(7)]]), clock, started, calls, gaps })
    assert.equal((await anew.pass()).did, 'landing', 'a night ends no landing, also after a restart')
    const [kept] = (await readLine(lineFileOf(data))).items
    assert.deepEqual([kept.state, kept.goneAt], ['landing', undefined])
    assert.equal(runner.awakeMs(NOW + 10 * 60_000, clock.now), anew.awakeMs(NOW + 10 * 60_000, clock.now), 'the same clock before and after the restart')
    assert.equal(anew.awakeMs(NOW + 10 * 60_000, clock.now), 90_000, 'a minute and a half awake of the five hours')
  } finally {
    await done()
  }
})

test('review B, and the last check of 2026-12-05 (1): Main asks a step out of a landing the runner found gone (the line settles it); a landing still running is refused as before', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const [id] = await lined(store, remote, [['b1-lamps', hex(1)]])
    const landing = { items: [{ step: id, branch: 'b1-lamps', head: hex(1), state: 'landing', pid: 9, startedAt: NOW, held: false }], stopped: null }
    await writeFile(lineFileOf(data), JSON.stringify(landing))
    const refused = await store.keeper({ action: 'line-out', id })
    assert.equal(refused.status, 409)
    assert.match(refused.why, /lands now/)
    await writeFile(lineFileOf(data), JSON.stringify({ ...landing, items: [{ ...landing.items[0], goneAt: NOW + 60_000 }] }))
    const out = await store.keeper({ action: 'line-out', id })
    assert.equal(out.ok, true, out.why)
    // Asked, not done: the step stays in line and the item stays landing with the ask; the runner settles it (its test below).
    assert.equal(valueOf(await item(store.dir, id), 'State'), 'in line')
    const kept = itemFor(await readLine(lineFileOf(data)), id)
    assert.deepEqual([kept.state, kept.outAsked.by, kept.goneAt], ['landing', 'Keeper', NOW + 60_000])
    assert.ok(history(await item(store.dir, id)).some(one => /asked out of the go-live line by Keeper/.test(one)))
  } finally {
    await done()
  }
})

test('review B: a returned step is held by no ready put-down step and holds the put-down and new steps on its files; of two returned steps the lower id holds', async () => {
  const { store, remote, done } = await setUp()
  try {
    const [id10] = await lined(store, remote, [['b1-lamps', hex(1)]])
    assert.equal((await store.server({ action: 'line-returned', id: id10, why: 'refused: the gate fails', gateLog: 'x.log', failing: ['test/a.test.mjs'] })).ok, true)
    const made = async title => (await store.partner({ ...LAMP, title })).result.id
    const id9 = await made('The posts first')
    const id11 = await made('More lamps, put down')
    const id12 = await made('New lamps')
    const id13 = await made('Other lamps, returned too')
    const all = await items(store.dir)
    for (const id of [id10, id11, id12, id13]) all.get(id).sections.set('Touches', ['src/work/api.mjs'])
    all.get(id9).head.set('State', 'done')
    all.get(id11).head.set('Put down', `Worker 2 · ${stamp(NOW)}`)
    all.get(id11).head.set('Blocked by', id9)
    all.get(id12).head.set('Pinned', 'the person')
    all.get(id13).head.set('Returned', 'refused · y.log · failing: none named')
    const at = NOW + 3_600_000
    const sub = ids => new Map([...all].filter(([id]) => ids.includes(id)))
    const first = readyList(sub([id9, id10, id11, id12]), { now: at })
    assert.deepEqual(first.ready.map(one => [one.id, one.rank]), [[id10, RETURNED_RANK]])
    const why = `waits: same files as ${id10}, returned by the go-live line (nearly finished: it comes first)`
    assert.deepEqual(first.held.map(one => [one.id, one.why]).sort(), [[id11, why], [id12, why]].sort())
    assert.equal(overlapIn(all, all.get(id10)), null, 'the ready put-down step holds the returned one no more')
    assert.equal(overlapIn(sub([id9, id10, id11]), all.get(id11))?.state, 'returned')
    // Without the returned step the put-down one holds the new step, as F74 says.
    const without = readyList(sub([id9, id11, id12]), { now: at })
    assert.deepEqual(without.ready.map(one => one.id), [id11])
    assert.deepEqual(without.held.map(one => [one.id, one.why]), [[id12, `waits: same files as ${id11}, put down (nearly finished: it comes first)`]])
    // Two returned steps on the same files: one order, the lower id first, never both held.
    const two = readyList(sub([id10, id13]), { now: at })
    assert.deepEqual([two.ready.map(one => one.id), two.held.map(one => one.id)], [[id10], [id13]])
  } finally {
    await done()
  }
})

test('review B: Pause all that comes while the runner merges starts no landing; the merged head is kept for the next look', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const heads = new Map([['b1-lamps', hex(1)]])
    const [id] = await lined(store, remote, [...heads])
    const clock = { now: NOW + 10 * 60_000 }
    const started = []
    let paused = false
    let flips = 1
    const runner = runnerOf({ store, data, heads, merged: new Map([['b1-lamps', hex(7)]]), clock, started, calls: [], paused: () => paused, onMerge: async () => { if (started.length === 0 && !paused && flips-- > 0) paused = true } })
    const pass = await runner.pass()
    assert.deepEqual([pass.did, started.length], ['none', 0])
    assert.equal(pass.why, `Pause all is on (after the merge: ${id} waits with its merged head ${hex(7).slice(0, 8)})`)
    const line = await readLine(lineFileOf(data))
    assert.deepEqual([line.items[0].state, line.items[0].pushing, line.items[0].pushed], ['waiting', undefined, [hex(7)]], 'the pushed merge kept for the next look')
    paused = false
    assert.equal((await runner.pass()).did, 'started')
    assert.equal(started.length, 1)
  } finally {
    await done()
  }
})

test('review B: a step the F89 guard tests returned names the failing files from the guard output beside the gate log, and that log', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const heads = new Map([['b1-lamps', hex(1)]])
    const [id] = await lined(store, remote, [...heads])
    const clock = { now: NOW + 10 * 60_000 }
    const gateLog = 'C:/b/data/landings/g.log'
    const logs = new Map([
      [gateLog, `guards: 1 file(s) red in 12 s: test/silentCatches.test.mjs (their output: ${gateLog}.guards.log)\n`],
      [`${gateLog}.guards.log`, 'not ok 1 - B467\n  location: \'C:/b/test/silentCatches.test.mjs:55:1\'\n'],
    ])
    const runner = runnerOf({ store, data, heads, clock, started: [], calls: [], readLog: async path => logs.get(path) ?? null })
    assert.equal((await runner.pass()).did, 'started')
    clock.now += 60_000
    await landLine(data, { at: new Date(clock.now).toISOString(), branch: 'b1-lamps', head: hex(1), result: 'refused', stage: 'own-gate', why: 'the guard tests failed on 1111111 in 12 s, before the test slot: test/silentCatches.test.mjs', gateLog })
    assert.equal((await runner.pass()).did, 'returned')
    const returned = valueOf(await item(store.dir, id), 'Returned')
    assert.match(returned, /^refused: the guard tests failed on 1111111 .* · C:\/b\/data\/landings\/g\.log\.guards\.log · failing: .*silentCatches\.test\.mjs$/)
  } finally {
    await done()
  }
})

test('review B: line refuses a step still blocked, and lands it once its blockers are closed', async () => {
  const { store, remote, done } = await setUp()
  try {
    const blocker = await store.partner({ ...LAMP, title: 'The posts first' })
    const id = await taken(store, 'b-lamps')
    remote.set('b-lamps', hex('a'))
    assert.equal((await store.lamplighter({ action: 'block', id, on: blocker.result.id })).ok, true)
    const refused = await store.lamplighter(lineBody(id, 'b-lamps', hex('a')))
    assert.equal(refused.status, 409)
    assert.match(refused.why, new RegExp(`^${id} is still blocked by ${blocker.result.id}: the line lands a step only after its blockers are done`))
    assert.equal(valueOf(await item(store.dir, id), 'State'), 'in progress')
    assert.equal((await store.person({ action: 'drop', id: blocker.result.id, why: 'not needed after all' })).ok, true)
    const lined = await store.lamplighter(lineBody(id, 'b-lamps', hex('a')))
    assert.equal(lined.ok, true, lined.why)
    assert.equal(valueOf(await item(store.dir, id), 'State'), 'in line')
  } finally {
    await done()
  }
})

test('review B: the board\'s git answer is a value asked before the store\'s queue, for the step\'s branch only (the tests\' seam stays a function)', async () => {
  const wrong = await setUp({ lineGit: { branch: 'other-lamps', remoteHead: hex('a'), worktrees: [] } })
  try {
    const id = await taken(wrong.store, 'b-lamps')
    const refused = await wrong.store.lamplighter(lineBody(id, 'b-lamps', hex('a')))
    assert.equal(refused.status, 503)
    assert.match(refused.why, /asked git about other-lamps, not b-lamps: name the branch/)
  } finally {
    await wrong.done()
  }
  const right = await setUp({ lineGit: { branch: 'B-Lamps', remoteHead: hex('a'), worktrees: [] } })
  try {
    const id = await taken(right.store, 'b-lamps')
    const lined = await right.store.lamplighter(lineBody(id, 'b-lamps', hex('a')))
    assert.equal(lined.ok, true, lined.why)
  } finally {
    await right.done()
  }
  const none = await setUp({ lineGit: null })
  try {
    const id = await taken(none.store, 'b-lamps')
    assert.equal((await none.store.lamplighter(lineBody(id, 'b-lamps', hex('a')))).status, 503)
  } finally {
    await none.done()
  }
})

// Chat 1's go kept on the board (its core review of the combo, part B, 2026-11-30): tools/go.mjs records it, the line holds an item
// until a go covers its head, and the hold ends by itself.

const mainOf = n => String(n).repeat(40).slice(0, 40)

test('the one rule (part B\'s review): an item without a go is not held, it waits and says so; Main\'s hold off lands nothing; a go ends no hold by Main; after Main\'s own release the line lands it, also by a runner made anew', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const id = await taken(store, 'b-lamps')
    remote.set('b-lamps', hex('a'))
    const lined = await store.lamplighter(lineBody(id, 'b-lamps', hex('a'), { go: undefined }))
    assert.equal(lined.ok, true, lined.why)
    let line = await readLine(lineFileOf(data))
    assert.deepEqual([line.items[0].held, line.items[0].waitsGo, line.items[0].goHead], [false, true, undefined], 'a go is no hold: the item is not held, it waits for the go')
    const step = await item(store.dir, id)
    assert.ok(history(step).some(one => one.endsWith(`waits for chat 1's go on ${hex('a').slice(0, 8)}`)), history(step).join('\n'))
    assert.match(stepStatusOf(step, { items: await items(store.dir), now: NOW + 35 * 60_000, golive: line }).words, /^in the go-live line, place 1 \(waits for chat 1's go on aaaaaaaa, 3[45] min\)$/)
    assert.ok(Number.isFinite(line.items[0].waitsGoSince), 'the wait for the go is timed from the entry')
    // The one function for the times: wall time by default, the awake clock when given; a line-move counts as the item's last move.
    assert.equal(goWaitedMs({ waitsGo: true, waitsGoSince: NOW }, NOW + 90 * 60_000), 90 * 60_000)
    assert.equal(goWaitedMs({ waitsGo: true, waitsGoSince: NOW }, NOW + 90 * 60_000, (since, now) => (now - since) / 3), 30 * 60_000)
    assert.equal(goWaitedMs({ waitsGo: true, at: NOW }, NOW + 60_000), 60_000, 'the entry when no wait time is kept')
    assert.equal(goWaitedMs({ held: true }, NOW), null, 'no wait for a go: none')
    const other = await taken(store, 'b-other')
    remote.set('b-other', hex('b'))
    assert.equal((await store.lamplighter(lineBody(other, 'b-other', hex('b'), { go: undefined }))).ok, true)
    const moved = await store.later(50 * 60_000, 'Keeper')({ action: 'line-move', id })
    assert.equal(moved.ok, true, moved.why)
    const after = itemFor(await readLine(lineFileOf(data)), id)
    assert.ok(after.waitsGoSince > line.items[0].waitsGoSince, 'the move restarted the wait')
    assert.equal((await store.later(51 * 60_000, 'Keeper')({ action: 'line-move', id, before: other })).ok, true, 'first again')
    const heads = new Map([['b-lamps', hex('a')], ['b-other', hex('b')]])
    const clock = { now: NOW + 10 * 60_000 }
    const started = []
    const calls = []
    assert.deepEqual((await runnerOf({ store, data, heads, clock, started, calls }).pass()).did, 'none', 'nothing lands without the go')
    // Without a go the item may not land: no merge of main, no push, no land.ps1 (the runner's own merge comes only after `mayLand`).
    assert.deepEqual(calls.filter(one => ['merge', 'push', 'worktree', 'land.ps1'].includes(one.args[0])), [], 'without a go nothing is merged, pushed or started')
    // Review 2: Main's "line-hold off" (the end of its own hold, or an answer to an item that stands still) lands nothing: no go, no landing.
    const off = await store.later(52 * 60_000, 'Keeper')({ action: 'line-hold', id, on: 'off' })
    assert.equal(off.ok, true, off.why)
    assert.match(off.result.text, /no longer held by you in the go-live line\. It still waits for chat 1's go \(waits for chat 1's go on aaaaaaaa\)/)
    assert.deepEqual((await runnerOf({ store, data, heads, clock, started, calls }).pass()).did, 'none', 'land.ps1 never starts without a go')
    assert.deepEqual(calls.filter(one => ['merge', 'push', 'worktree', 'land.ps1'].includes(one.args[0])), [], 'still nothing merged, pushed or started')
    assert.equal(started.length, 0)
    // Review 3: Main holds the item on purpose; chat 1's go then ends only the wait for the go, never Main's hold.
    assert.equal((await store.later(53 * 60_000, 'Keeper')({ action: 'line-hold', id, on: 'on', why: 'not today' })).ok, true)
    await store.recordGo('b-lamps', hex('a'), { at: clock.now })
    clock.now += 30_000
    const heldPass = await runnerOf({ store, data, heads, clock, started, calls: [] }).pass()
    assert.deepEqual([heldPass.did, started.length], ['none', 0], 'held by Main: the go is no release')
    line = await readLine(lineFileOf(data))
    assert.deepEqual([line.items[0].held, line.items[0].waitsGo, line.items[0].goHead], [true, undefined, hex('a')], 'the go shows, the hold stands')
    assert.ok(history(await item(store.dir, id)).some(one => /chat 1's go on aaaaaaaa, recorded \d\d:\d\d by chat 1: the line lands it/.test(one)))
    // Main's own release: the next look, by a runner made anew (a restart), lands it.
    assert.equal((await store.later(54 * 60_000, 'Keeper')({ action: 'line-hold', id, on: 'off' })).ok, true)
    clock.now += 30_000
    const pass = await runnerOf({ store, data, heads, clock, started, calls: [] }).pass()
    assert.deepEqual([pass.did, started.length], ['started', 1])
    line = await readLine(lineFileOf(data))
    assert.deepEqual([line.items[0].held, line.items[0].waitsGo, line.items[0].goHead, line.items[0].state], [false, undefined, hex('a'), 'landing'])
  } finally {
    await done()
  }
})

test('go: a go at an older head covers the head plus clean merges of main; a new commit, a merge of something else or a merge resolved by hand (DESIGN.md apart) keeps the item waiting with its why, never held', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const id = await taken(store, 'b-lamps')
    remote.set('b-lamps', hex(2))
    await store.recordGo('b-lamps', hex(1))
    assert.equal((await store.lamplighter(lineBody(id, 'b-lamps', hex(2)))).ok, true)
    assert.deepEqual([(await readLine(lineFileOf(data))).items[0].held, (await readLine(lineFileOf(data))).items[0].waitsGo], [false, true], 'the go names an older head: it waits until git says the new head is clean merges of main on it')
    const heads = new Map([['b-lamps', hex(2)]])
    const clock = { now: NOW + 10 * 60_000 }
    const look = ({ since, remerge, mainHolds }) => runnerOf({ store, data, heads, clock, started: [], calls: [], since, remerge, mainHolds }).pass()
    // A new commit (one parent) after the go: it waits, and the why names it.
    let pass = await look({ since: new Map([[`${hex(1)}..${hex(2)}`, [`${hex(2)} ${hex(1)}`]]]) })
    assert.equal(pass.did, 'none', pass.why)
    let kept = (await readLine(lineFileOf(data))).items[0]
    assert.equal(kept.goWhy?.includes('cannot tell') ?? false, false, `git must answer: ${pass.why}`)
    assert.deepEqual([kept.held, kept.waitsGo, kept.goWhy], [false, true, `waits for chat 1's go on 22222222: 22222222 is a new commit after the go on 11111111, not a merge of main`])
    assert.equal(history(await item(store.dir, id)).some(one => /the line lands it/.test(one)), false, 'never let go, not even for a moment')
    // A merge of something that is not main: waits.
    pass = await look({ since: new Map([[`${hex(1)}..${hex(2)}`, [`${hex(2)} ${hex(1)} ${mainOf('f')}`]]]), mainHolds: new Set() })
    assert.match((await readLine(lineFileOf(data))).items[0].goWhy, /merges something other than main/)
    // A merge of main resolved by hand in a code file: waits.
    pass = await look({ since: new Map([[`${hex(1)}..${hex(2)}`, [`${hex(2)} ${hex(1)} ${mainOf('f')}`]]]), mainHolds: new Set([mainOf('f')]), remerge: new Map([[hex(2), ['DESIGN.md', 'src/work/api.mjs']]]) })
    assert.match((await readLine(lineFileOf(data))).items[0].goWhy, /resolved by hand in src\/work\/api\.mjs$/)
    // A clean merge of main (DESIGN.md's appended sections apart): covered; the item goes on and lands.
    pass = await look({ since: new Map([[`${hex(1)}..${hex(2)}`, [`${hex(2)} ${hex(1)} ${mainOf('f')}`]]]), mainHolds: new Set([mainOf('f')]), remerge: new Map([[hex(2), ['DESIGN.md']]]) })
    assert.equal(pass.did, 'started', pass.why)
    kept = (await readLine(lineFileOf(data))).items[0]
    assert.deepEqual([kept.held, kept.goHead, kept.goWhy, kept.waitsGo], [false, hex(1), undefined, undefined])
    assert.ok(history(await item(store.dir, id)).some(one => one.includes("chat 1's go on 11111111 covers 22222222 (clean merges of main)")))
  } finally {
    await done()
  }
})

test('go taken back: while the item waits it waits again and says so, never held; while it lands the landing goes on and Main is told once; a landing that ends slot-busy goes on with a new go', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const [id, other] = await lined(store, remote, [['b1-lamps', hex(1)], ['b2-lamps', hex(2)]])
    assert.deepEqual((await readLine(lineFileOf(data))).items.map(one => [one.held, one.goHead]), [[false, hex(1)], [false, hex(2)]], 'a go recorded before the item is in line: it shows')
    const heads = new Map([['b1-lamps', hex(1)], ['b2-lamps', hex(2)]])
    const clock = { now: NOW + 10 * 60_000 }
    const started = []
    const runner = runnerOf({ store, data, heads, clock, started, calls: [] })
    assert.equal((await runner.pass()).did, 'started')
    // The second item's go taken back while the first lands: a running landing is settled first and nothing else looks at git or the gos
    // (chat 1's read, 4), so what the second shows changes only once the landing ended.
    const gos = await readGos(store.goFile)
    await writeGos(store.goFile, withWithdrawn(gos, { branch: 'b2-lamps', head: hex(2), by: 'chat 1', at: clock.now }).gos)
    assert.equal((await runner.pass()).did, 'landing')
    let second = (await readLine(lineFileOf(data))).items.find(one => one.step === other)
    assert.deepEqual([second.held, second.waitsGo, second.goHead], [false, undefined, hex(2)], 'while the first lands: unchanged')
    // The first item's go taken back while it lands: the landing goes on; the History tells Main once; the hold is untouched.
    await writeGos(store.goFile, withWithdrawn(await readGos(store.goFile), { branch: 'b1-lamps', head: hex(1), by: 'chat 1', at: clock.now }).gos)
    assert.equal((await runner.pass()).did, 'landing')
    const first = (await readLine(lineFileOf(data))).items.find(one => one.step === id)
    assert.deepEqual([first.state, first.goBackTold, first.held], ['landing', true, false])
    assert.ok(history(await item(store.dir, id)).some(one => /chat 1 took the go on 11111111 back .* while it lands: the landing goes on; Main, tell chat 1/.test(one)))
    assert.equal((await runner.pass()).did, 'landing', 'told once')
    // Review 3 (b): the landing ends slot-busy: the item waits again, not held; a new go lets it land, and the first look after the start says the taken-back go again if it is.
    clock.now += 60_000
    await landLine(data, { at: new Date(clock.now).toISOString(), by: lineBy(first), branch: 'b1-lamps', head: hex(1), result: 'refused', kind: 'slot-busy', why: 'the slot was busy' })
    assert.equal((await runner.pass()).did, 'again')
    let back = (await readLine(lineFileOf(data))).items.find(one => one.step === id)
    assert.deepEqual([back.state, back.held], ['waiting', false], 'slot-busy: waiting, not held')
    assert.equal((await runner.pass()).did, 'none', 'its go was taken back: nothing lands')
    back = (await readLine(lineFileOf(data))).items.find(one => one.step === id)
    assert.deepEqual([back.held, back.waitsGo, back.goHead], [false, true, undefined])
    // Now the second's display caught up too: it waits for a go, not held, and its History says so.
    second = (await readLine(lineFileOf(data))).items.find(one => one.step === other)
    assert.deepEqual([second.held, second.waitsGo, second.goHead], [false, true, undefined], 'not held: it waits for a go')
    assert.ok(history(await item(store.dir, other)).some(one => /^.*waits for chat 1's go on 22222222$/.test(one)))
    await store.recordGo('b1-lamps', hex(1), { at: clock.now })
    assert.equal((await runner.pass()).did, 'started', 'a new go after the taken-back one: the line lands it')
    assert.equal((await readLine(lineFileOf(data))).items.find(one => one.step === id).goBackTold, undefined, 'cleared at the start')
    clock.now += 60_000
    await landLine(data, { at: new Date(clock.now).toISOString(), by: lineBy(first), branch: 'b1-lamps', head: hex(1), result: 'landed', after: hex(1) })
    assert.equal((await runner.pass()).did, 'landed')
    assert.equal(valueOf(await item(store.dir, id), 'State'), 'review')
    // A new go for the second lets it go on.
    await store.recordGo('b2-lamps', hex(2), { at: clock.now })
    assert.equal((await runner.pass()).did, 'started')
  } finally {
    await done()
  }
})

test('go: the merged head is checked against the go again just before land.ps1, the git work first; a merge git cannot vouch for keeps the item waiting, not held', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const [id] = await lined(store, remote, [['b1-lamps', hex(1)]])
    const heads = new Map([['b1-lamps', hex(1)]])
    const clock = { now: NOW + 10 * 60_000 }
    const started = []
    // The runner's own merge gives hex(7); the fake history says that merge was resolved by hand.
    const since = new Map([[`${hex(1)}..${hex(7)}`, [`${hex(7)} ${hex(1)} ${mainOf('f')}`]]])
    const held = await runnerOf({ store, data, heads, merged: new Map([['b1-lamps', hex(7)]]), clock, started, calls: [], since, mainHolds: new Set([mainOf('f')]), remerge: new Map([[hex(7), ['src/a.mjs']]]) }).pass()
    assert.deepEqual([held.did, started.length], ['none', 0])
    assert.match(held.why, /waits: waits for chat 1's go on 77777777: the merge 77777777 was resolved by hand in src\/a\.mjs/)
    const kept = (await readLine(lineFileOf(data))).items[0]
    assert.deepEqual([kept.held, kept.waitsGo, kept.goHead, kept.pushed], [false, true, undefined, [hex(7)]])
    // The same merge, clean: the next look finds the go on 11111111 covers the pushed merge 77777777 and lands it.
    const clean = await runnerOf({ store, data, heads, merged: new Map([['b1-lamps', hex(7)]]), clock, started, calls: [], since, mainHolds: new Set([mainOf('f')]), remerge: new Map() }).pass()
    assert.deepEqual([clean.did, started.length], ['started', 1], clean.why)
    const freed = (await readLine(lineFileOf(data))).items[0]
    assert.deepEqual([freed.held, freed.goHead, freed.state], [false, hex(1), 'landing'])
    assert.ok(history(await item(store.dir, id)).some(one => one.includes("chat 1's go on 11111111 covers 77777777 (clean merges of main)")))
  } finally {
    await done()
  }
})

test('review 5 and chat 1\'s read 2: a pause, Low, a hold, a take-out or a withdrawal that comes during the look\'s one fetch of main is read before land.ps1; nothing is awaited between the last look and the start (the History line comes after it)', async () => {
  for (const change of ['pause', 'hold', 'out', 'withdraw', 'low']) {
    const { store, data, remote, done } = await setUp()
    try {
      const [id] = await lined(store, remote, [['b1-lamps', hex(1)]])
      const heads = new Map([['b1-lamps', hex(1)]])
      const clock = { now: NOW + 10 * 60_000 }
      const started = []
      let paused = false
      let level = 'full'
      let acted = false
      const since = new Map([[`${hex(1)}..${hex(7)}`, [`${hex(7)} ${hex(1)} ${mainOf('f')}`]]])
      // The go on hex 1 covers hex 1 with no git: the look fetches nothing for it. The change comes during the merge's own fetch of the
      // branch (mergeMain), the one network call of this pass before the last look.
      const onFetch = async what => {
        if (acted || what !== 'b1-lamps') return
        acted = true
        if (change === 'pause') paused = true
        if (change === 'low') level = 'low'
        if (change === 'hold') assert.equal((await store.later(11 * 60_000, 'Keeper')({ action: 'line-hold', id, on: 'on', why: 'not now' })).ok, true)
        if (change === 'out') assert.equal((await store.later(11 * 60_000, 'Keeper')({ action: 'line-out', id })).ok, true)
        if (change === 'withdraw') await writeGos(store.goFile, withWithdrawn(await readGos(store.goFile), { branch: 'b1-lamps', head: hex(1), by: 'chat 1', at: clock.now }).gos)
      }
      const pass = await runnerOf({ store, data, heads, merged: new Map([['b1-lamps', hex(7)]]), clock, started, calls: [], since, mainHolds: new Set([mainOf('f')]), paused: () => paused, level: () => level, onFetch }).pass()
      assert.equal(acted, true, `${change}: the change came during the fetch`)
      assert.deepEqual([pass.did, started.length], ['none', 0], `${change}: ${pass.why}`)
      const line = await readLine(lineFileOf(data))
      if (change === 'out') assert.deepEqual(line.items, [], 'taken out: no item, no landing')
      else assert.equal(line.items[0].state, 'waiting', `${change}: nothing started`)
      if (change === 'withdraw') assert.deepEqual([line.items[0].waitsGo, line.items[0].held], [true, false], 'taken back: waits, not held')
    } finally {
      await done()
    }
  }
  // Chat 1's read, 2: the History line of the start goes through the store's queue AFTER land.ps1 started, never between the last look and it.
  const { store, data, remote, done } = await setUp()
  try {
    const [id] = await lined(store, remote, [['b1-lamps', hex(1)]])
    const started = []
    let startedWhenSaid = null
    const slowSaid = async body => {
      if (body.action === 'line-said' && /lands it now/.test(body.why)) {
        startedWhenSaid = started.length
        await new Promise(wait => setTimeout(wait, 50))
      }
      return store.later(NOW + 10 * 60_000 - NOW)(body)
    }
    const pass = await runnerOf({ store, data, heads: new Map([['b1-lamps', hex(1)]]), clock: { now: NOW + 10 * 60_000 }, started, calls: [], apply: slowSaid }).pass()
    assert.deepEqual([pass.did, started.length, startedWhenSaid], ['started', 1, 1], 'land.ps1 had started when the History line was written')
    void id
  } finally {
    await done()
  }
})

test('chat 1\'s read 3: when git or the gos file give no answer, nothing shown changes and nothing lands; the loop fails after four looks in a row without an answer; a real answer sets things right', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const id = await taken(store, 'b-lamps')
    remote.set('b-lamps', hex(2))
    await store.recordGo('b-lamps', hex(1))
    assert.equal((await store.lamplighter(lineBody(id, 'b-lamps', hex(2)))).ok, true)
    const before = itemFor(await readLine(lineFileOf(data)), id)
    const lines = history(await item(store.dir, id)).length
    const heads = new Map([['b-lamps', hex(2)]])
    const clock = { now: NOW + 10 * 60_000 }
    // Origin cannot be read: the look's fetch of main fails.
    const failing = runnerOf({ store, data, heads, clock, started: [], calls: [], fails: new Set(['fetch -q origin']) })
    for (let look = 1; look <= 3; look += 1) {
      const pass = await failing.pass()
      assert.deepEqual([pass.did, pass.why], ['none', 'no item may land now'], `look ${look}: nothing lands, no error yet`)
    }
    const after = itemFor(await readLine(lineFileOf(data)), id)
    assert.deepEqual([after.waitsGo, after.waitsGoSince, after.goWhy, after.goHead], [before.waitsGo, before.waitsGoSince, before.goWhy, before.goHead], 'nothing shown changed')
    assert.equal(history(await item(store.dir, id)).length, lines, 'no History line')
    const fourth = await failing.pass()
    assert.equal(fourth.did, 'error', 'four looks without an answer: the loop shows a failure')
    assert.match(fourth.why, /the fetch of main failed for several looks in a row/)
    // A real answer (origin back): the wait's why is set, once; the counter starts again.
    const since = new Map([[`${hex(1)}..${hex(2)}`, [`${hex(2)} ${hex(1)}`]]])
    const answering = runnerOf({ store, data, heads, clock, started: [], calls: [], since })
    assert.equal((await answering.pass()).did, 'none')
    assert.match(itemFor(await readLine(lineFileOf(data)), id).goWhy, /is a new commit after the go/)
    assert.equal(history(await item(store.dir, id)).length, lines + 1)
    // The gos file torn: the same, nothing shown changes, nothing lands, an error after four looks; fixed, it goes on.
    const kept = await readFile(store.goFile, 'utf8')
    await writeFile(store.goFile, '{"gos": [')
    const torn = runnerOf({ store, data, heads, clock, started: [], calls: [], since })
    for (let look = 1; look <= 3; look += 1) assert.match((await torn.pass()).why, /torn/, `look ${look}`)
    assert.equal((await torn.pass()).did, 'error')
    assert.equal(history(await item(store.dir, id)).length, lines + 1, 'no History line while the file is torn')
    await writeFile(store.goFile, kept)
    assert.equal((await torn.pass()).did, 'none')
    assert.equal(itemFor(await readLine(lineFileOf(data)), id).waitsGo, true)
  } finally {
    await done()
  }
})

test('chat 1\'s read 4: main is fetched once per look for every item, a known head needs no fetch of its branch, an item nothing changed for asks git nothing at the next look, and a running landing is settled before any network call', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    // Two items whose gos name older heads: both need git's answer.
    const a = await taken(store, 'b1-lamps')
    const b = await taken(store, 'b2-lamps', 'Checker', 'checker')
    remote.set('b1-lamps', hex(2))
    remote.set('b2-lamps', hex(4))
    await store.recordGo('b1-lamps', hex(1))
    await store.recordGo('b2-lamps', hex(3))
    assert.equal((await store.lamplighter(lineBody(a, 'b1-lamps', hex(2)))).ok, true)
    assert.equal((await store.checker(lineBody(b, 'b2-lamps', hex(4)))).ok, true)
    const heads = new Map([['b1-lamps', hex(2)], ['b2-lamps', hex(4)]])
    const clock = { now: NOW + 10 * 60_000 }
    const calls = []
    const since = new Map([[`${hex(1)}..${hex(2)}`, [`${hex(2)} ${hex(1)}`]], [`${hex(3)}..${hex(4)}`, [`${hex(4)} ${hex(3)}`]]])
    const runner = runnerOf({ store, data, heads, clock, started: [], calls, since })
    const fetches = () => calls.filter(one => one.args[0] === 'fetch').map(one => one.args[3])
    const listings = () => calls.filter(one => one.args[0] === 'rev-list').length
    assert.equal((await runner.pass()).did, 'none')
    assert.deepEqual(fetches(), ['main'], 'one fetch of main for both items, no fetch of a branch whose head the checkout holds')
    assert.equal(listings(), 2, 'each item asked once')
    calls.length = 0
    assert.equal((await runner.pass()).did, 'none')
    assert.deepEqual([fetches(), listings()], [['main'], 0], 'the next look: main once, and no question for an item nothing changed for')
    // A new go for the first: that item is asked again, the other not.
    await store.recordGo('b1-lamps', hex(2), { at: clock.now })
    calls.length = 0
    assert.equal((await runner.pass()).did, 'started', 'the go at the very head: no git for it')
    assert.equal(listings(), 0)
    // A landing runs: the pass settles it first and asks the network nothing.
    calls.length = 0
    assert.equal((await runner.pass()).did, 'landing')
    assert.deepEqual(fetches(), [], 'no network while a landing is settled')
  } finally {
    await done()
  }
})

test('review 8: the merge M1 pushed and then held by a pause, main moves, the push of M2 fails: the next pass goes on from M1, the step never returned as moved on origin', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const [id] = await lined(store, remote, [['b1-lamps', hex(1)]])
    const heads = new Map([['b1-lamps', hex(1)]])
    const clock = { now: NOW + 10 * 60_000 }
    const started = []
    let paused = false
    const since = new Map([[`${hex(1)}..${hex(7)}`, [`${hex(7)} ${hex(1)} ${mainOf('f')}`]], [`${hex(1)}..${hex(8)}`, [`${hex(8)} ${hex(7)} ${mainOf('g')}`, `${hex(7)} ${hex(1)} ${mainOf('f')}`]]])
    const mainHolds = new Set([mainOf('f'), mainOf('g')])
    // Pass 1: M1 (hex 7) merged and pushed; the pause comes right after.
    const merged = new Map([['b1-lamps', hex(7)]])
    const pass1 = await runnerOf({ store, data, heads, merged, clock, started, calls: [], since, mainHolds, paused: () => paused, onMerge: async () => { paused = true } }).pass()
    assert.deepEqual([pass1.did, started.length], ['none', 0], pass1.why)
    assert.deepEqual((await readLine(lineFileOf(data))).items[0].pushed, [hex(7)])
    // Origin now has M1 (the runner pushed it). Pass 2: main moved, the merge M2 (hex 8) is made, its push fails on the network.
    heads.set('b1-lamps', hex(7))
    paused = false
    merged.set('b1-lamps', hex(8))
    const pass2 = await runnerOf({ store, data, heads, merged, clock, started, calls: [], since, mainHolds, fails: new Set(['push -q origin']) }).pass()
    assert.equal(pass2.did, 'fault', pass2.why)
    assert.match(pass2.why, /could not be pushed/)
    const kept = (await readLine(lineFileOf(data))).items[0]
    assert.deepEqual([kept.state, kept.pushed, kept.pushing], ['waiting', [hex(7)], hex(8)], 'M1 stays known; M2 is the push under way that failed')
    // Pass 3 (after the fault's wait): origin still at M1, which the item knows: the merge goes on from it, nothing is returned.
    clock.now += 3 * 60_000
    const pass3 = await runnerOf({ store, data, heads, merged, clock, started, calls: [], since, mainHolds }).pass()
    assert.deepEqual([pass3.did, started.length], ['started', 1], pass3.why)
    assert.equal(valueOf(await item(store.dir, id), 'State'), 'in line')
  } finally {
    await done()
  }
})

test('go: tools/go.mjs records a go for a head that is on origin, refuses one that is not, and takes a go back', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'golive-gos-'))
  try {
    const lsRemote = async branch => ({ code: 0, out: branch === 'b1-lamps' ? `${hex(1)}\trefs/heads/b1-lamps` : '', err: '' })
    const run = more => recordGo({ by: 'chat 1', now: NOW, dataDir, lsRemote, ...more })
    assert.deepEqual((await run({ branch: 'b1-lamps', head: hex(2) })).code, 1, 'a head not on origin')
    assert.match((await run({ branch: 'b1-lamps', head: hex(2) })).line, /origin has b1-lamps at 11111111, not 22222222/)
    assert.match((await run({ branch: 'b9-none', head: hex(1) })).line, /is not on origin: push it first/)
    assert.equal((await run({ branch: 'b1-lamps', head: 'nope' })).code, 2)
    assert.equal((await run({ branch: 'b1-lamps', head: hex(1), by: '' })).code, 2)
    const recorded = await run({ branch: 'b1-lamps', head: hex(1).slice(0, 8), step: 'B7' })
    assert.deepEqual([recorded.code, /go recorded: b1-lamps at 11111111 by chat 1 for B7/.test(recorded.line)], [0, true])
    const gos = await readGos(goFileOf(dataDir))
    assert.deepEqual(gos.gos.map(one => [one.branch, one.head, one.by, one.at, one.step, one.withdrawn]), [['b1-lamps', hex(1), 'chat 1', NOW, 'B7', null]])
    assert.deepEqual(goFor(gos, 'B1-Lamps')?.head, hex(1))
    assert.equal((await run({ branch: 'b1-lamps', head: hex(3), withdraw: true })).code, 1, 'nothing to take back')
    const back = await run({ branch: 'b1-lamps', head: hex(1).slice(0, 10), withdraw: true, now: NOW + 60_000 })
    assert.deepEqual([back.code, /is taken back by chat 1/.test(back.line)], [0, true])
    const after = await readGos(goFileOf(dataDir))
    assert.deepEqual(after.gos[0].withdrawn, { by: 'chat 1', at: NOW + 60_000 })
    assert.equal(goFor(after, 'b1-lamps'), null)
    assert.equal(goAt(after, 'b1-lamps', hex(1))?.withdrawn?.by, 'chat 1')
    // Recorded again at the same head: it stands anew.
    assert.equal((await run({ branch: 'b1-lamps', head: hex(1) })).code, 0)
    assert.equal(goFor(await readGos(goFileOf(dataDir)), 'b1-lamps')?.withdrawn, null)
  } finally {
    await rm(dataDir, { recursive: true, force: true })
  }
})

test('review 7: tools/go.mjs does the ls-remote first and changes the file under a lock: two gos at once both stand, a withdrawal that ends during a go\'s ls-remote stands, a torn file is refused and left', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'golive-gos-'))
  try {
    const slow = ms => async branch => { await new Promise(done => setTimeout(done, ms)); return { code: 0, out: `${hex(branch === 'x' ? 1 : 2)}\trefs/heads/${branch}`, err: '' } }
    // (a) Two gos recorded at the same time: both in the file.
    const both = await Promise.all([recordGo({ branch: 'x', head: hex(1), by: 'chat 1', now: NOW, dataDir, lsRemote: slow(150) }), recordGo({ branch: 'y', head: hex(2), by: 'chat 1', now: NOW + 1, dataDir, lsRemote: slow(50) })])
    assert.deepEqual(both.map(one => one.code), [0, 0], both.map(one => one.line).join(' | '))
    assert.deepEqual((await readGos(goFileOf(dataDir))).gos.map(one => one.branch).sort(), ['x', 'y'])
    // (b) A withdrawal of x that ends while y's ls-remote still runs: x stays taken back after y's write.
    const [back, go] = await Promise.all([recordGo({ branch: 'x', head: hex(1), by: 'chat 1', withdraw: true, now: NOW + 2, dataDir }), recordGo({ branch: 'y', head: hex(2), by: 'chat 1', now: NOW + 3, dataDir, lsRemote: slow(200) })])
    assert.deepEqual([back.code, go.code], [0, 0], `${back.line} | ${go.line}`)
    const after = await readGos(goFileOf(dataDir))
    assert.equal(goFor(after, 'x'), null, 'x stays taken back')
    assert.equal(goFor(after, 'y')?.at, NOW + 3)
    // (c) A torn file: refused with its words, left as it is.
    await writeFile(goFileOf(dataDir), '{"gos": [')
    const torn = await recordGo({ branch: 'y', head: hex(2), by: 'chat 1', now: NOW + 4, dataDir, lsRemote: slow(1) })
    assert.deepEqual([torn.code, /torn .*nothing was changed/.test(torn.line)], [1, true], torn.line)
    assert.equal(await readFile(goFileOf(dataDir), 'utf8'), '{"gos": [', 'left as it is')
    // A file of another shape: refused too. A missing file alone is empty.
    await writeFile(goFileOf(dataDir), '{"go": 1}')
    assert.equal((await recordGo({ branch: 'y', head: hex(2), by: 'chat 1', now: NOW + 5, dataDir, lsRemote: slow(1) })).code, 1)
    await rm(goFileOf(dataDir))
    assert.equal((await recordGo({ branch: 'y', head: hex(2), by: 'chat 1', now: NOW + 6, dataDir, lsRemote: slow(1) })).code, 0)
    // The lock: a second taker waits; a stale lock (a run that died) is taken over; the lock is given back.
    const first = await lockGos(goFileOf(dataDir))
    assert.equal(typeof first.release, 'function')
    const waited = await lockGos(goFileOf(dataDir), { tries: 3, waitMs: 10 })
    assert.match(waited.error, /another run of go\.mjs holds the gos file/)
    const stale = await lockGos(goFileOf(dataDir), { now: () => Date.now() + 60_000, tries: 2, waitMs: 1 })
    assert.equal(typeof stale.release, 'function', 'a lock older than LOCK_STALE_MS is taken over')
    await stale.release()
    await first.release().catch(() => {})
  } finally {
    await rm(dataDir, { recursive: true, force: true })
  }
})

test('review 9: a landing lock not refreshed for STALE_LOCK_MS stands for no pid (a dead landing\'s pid may be another program\'s after a restart), so the line never waits 4 hours on it', () => {
  const runs = pid => pid === 4242
  const item = { step: 'B1', branch: 'b1-x', head: hex(1), state: 'landing', pid: 4242, startedAt: NOW }
  const fresh = { by: 'x', branch: 'b1-x', pid: 4242, ageMs: 60_000 }
  const old = { ...fresh, ageMs: STALE_LOCK_MS }
  assert.equal(lockPidOf(fresh), 4242)
  assert.equal(lockPidOf(old), null, 'the same rule as lockBusy: stale is nobody\'s')
  assert.equal(lockPidOf(null), null)
  assert.equal(lockPidOf({ ...fresh, pid: null }), null)
  assert.deepEqual(landingResult(item, [], { now: NOW + START_GRACE_MS + 1, runs, lockPid: lockPidOf(fresh) }), { kind: 'running' }, 'a live lock with the pid: landing')
  assert.deepEqual(landingResult(item, [], { now: NOW + START_GRACE_MS + 1, runs, lockPid: lockPidOf(old) }), { kind: 'gone' }, 'an old lock with the reused pid: gone, not landing')
})

test('could-not-check (one-check): the item goes back once, first, with no fault counted; the second time it is held, Main is told once with the open files, and the others go on', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const heads = new Map([['b1-lamps', hex(1)], ['b2-lamps', hex(2)]])
    const [first, second] = await lined(store, remote, [...heads])
    const clock = { now: NOW + 10 * 60_000 }
    const started = []
    const runner = runnerOf({ store, data, heads, clock, started, calls: [] })
    assert.equal((await runner.pass()).did, 'started')
    const stall = async () => {
      clock.now += 60_000
      await landLine(data, { at: new Date(clock.now).toISOString(), by: lineBy((await readLine(lineFileOf(data))).items[0]), branch: 'b1-lamps', head: hex(1), result: 'refused', kind: 'could-not-check', why: 'the run reached its 20-minute limit', open: ['test/wakeCarryBoard.test.mjs'], gateLog: 'C:/b/data/landings/u.log' })
    }
    await stall()
    const once = await runner.pass()
    assert.deepEqual([once.did, once.why], ['unchecked', 'could not be checked: the run reached its 20-minute limit (open: test/wakeCarryBoard.test.mjs): tried once more, first in the line'])
    let line = await readLine(lineFileOf(data))
    assert.deepEqual([line.items.map(one => one.step), line.items[0].state, line.items[0].held, line.items[0].unchecked, line.faults], [[first, second], 'waiting', false, 1, 0], 'first again, waiting, no fault')
    assert.equal((await runner.pass()).did, 'started')
    assert.deepEqual(started.map(one => one.branch), ['b1-lamps', 'b1-lamps'])
    await stall()
    const twice = await runner.pass()
    assert.equal(twice.did, 'unchecked-held')
    line = await readLine(lineFileOf(data))
    assert.deepEqual([line.items[0].step, line.items[0].state, line.items[0].held, line.items[0].unchecked, line.items[0].uncheckedTold, line.faults], [first, 'waiting', true, 2, true, 0])
    assert.ok(history(await item(store.dir, first)).some(one => /held in the go-live line \(could not be checked: the run reached its 20-minute limit twice \(open: test\/wakeCarryBoard\.test\.mjs\): held; Main, tell chat 1\)/.test(one)))
    const notes = await notesTo(store, 'main')
    assert.equal(notes.filter(one => one.includes(`could not check ${first} (b1-lamps) twice`)).length, 1)
    assert.match(notes.find(one => one.includes('could not check')), /open: test\/wakeCarryBoard\.test\.mjs \(see C:\/b\/data\/landings\/u\.log\)\. It is held; the other items go on\. Tell chat 1; line-hold off lets it try again\./)
    // The others go on: the second item lands next.
    assert.equal((await runner.pass()).did, 'started')
    assert.equal(started.at(-1).branch, 'b2-lamps')
    clock.now += 60_000
    await landLine(data, { at: new Date(clock.now).toISOString(), by: lineBy((await readLine(lineFileOf(data))).items[1]), branch: 'b2-lamps', head: hex(2), result: 'landed', after: hex(2) })
    assert.equal((await runner.pass()).did, 'landed')
    assert.equal(valueOf(await item(store.dir, second), 'State'), 'review')
    // Main lets the held one try again; a third stall holds it again, and Main is not told twice.
    assert.equal((await store.keeper({ action: 'line-hold', id: first, on: 'off' })).ok, true)
    assert.equal((await runner.pass()).did, 'started')
    await stall()
    assert.equal((await runner.pass()).did, 'unchecked-held')
    assert.equal((await notesTo(store, 'main')).filter(one => one.includes('could not check')).length, 1, 'told once')
    assert.equal((await readLine(lineFileOf(data))).faults, 0, 'never a fault of the line')
  } finally {
    await done()
  }
})

test('could-not-check: the landings line is read by its kind alone, with the files the check left open', () => {
  const item = { step: 'B1', branch: 'b1-x', head: hex(1), state: 'landing', pid: 9, startedAt: NOW }
  const at = NOW + 60_000
  const read = landingResult(item, [{ at, branch: 'b1-x', head: hex(1), result: 'refused', kind: 'could-not-check', why: 'stalled for 10 min', open: ['test/a.test.mjs', 'test/b.test.mjs'], gateLog: 'x.log' }], { now: at })
  assert.deepEqual([read.kind, read.why, read.open, read.gateLog], ['unchecked', 'could not be checked: stalled for 10 min', ['test/a.test.mjs', 'test/b.test.mjs'], 'x.log'])
  assert.deepEqual(landingResult(item, [{ at, branch: 'b1-x', head: hex(1), result: 'refused', kind: 'could-not-check', why: '' }], { now: at }).open, [])
  // The file's line, as one-check writes it (chat 2, 472ae65a): the open files in `stop.open`; `stop` null when unreadable; an own-gate
  // line with `stop` set is still read by its kind.
  const iso = new Date(at).toISOString()
  const lines = landingsOf([JSON.stringify({ at: iso, branch: 'b1-x', head: hex(1), result: 'refused', kind: 'could-not-check', stop: { run: 'rerun', by: 'stall', file: 'test/c.test.mjs', open: ['test/c.test.mjs'], quietMin: 15 } }), JSON.stringify({ at: iso, branch: 'b1-x', result: 'refused', kind: 'could-not-check', stop: null }), JSON.stringify({ at: iso, branch: 'b1-x', result: 'refused', kind: 'own-gate', why: 'the main run hung', stop: { run: 'main', by: 'limit', file: null, open: ['test/d.test.mjs'], quietMin: 6 } }), JSON.stringify({ at: iso, branch: 'b1-x', result: 'landed' })].join('\n'))
  assert.deepEqual(lines.map(one => one.open), [['test/c.test.mjs'], [], ['test/d.test.mjs'], []])
  assert.equal(landingResult(item, [lines[2]], { now: at }).kind, 'returned', 'own-gate with a stop still goes back to the builder')
})

test('the review of B1629 (chat 1): a refresh after work line names no move for the step, and the board advance refuses to move it; only the line does', async () => {
  const { store, remote, done } = await setUp()
  try {
    const [id] = await lined(store, remote, [['b1-lamps', hex(1)]])
    const all = await items(store.dir)
    const refresh = reconcile({ store: { items: all, flow: DEFAULT_FLOW, problems: [] }, lanes: [{ name: 'Lamplighter', state: 'free', isMain: false, isLeftover: false, isRunning: true, lastActivityAt: NOW, task: null }], now: NOW + 60_000, times: { graceMs: 600_000, askMs: 3_600_000, idleMs: 600_000 }, prefix: '' })
    assert.deepEqual(refresh.moves.filter(one => one.id === id), [])
    const pushed = await store.server({ action: 'advance', id, to: 'review' })
    assert.deepEqual([pushed.status, pushed.why], [409, `${id} is in the go-live line: only the line moves it (line-landed, line-returned, line-out).`])
    assert.equal(valueOf(await item(store.dir, id), 'State'), 'in line')
    // The line's own move still works.
    assert.equal((await store.server({ action: 'line-landed', id, merged: hex(1), at: NOW + 120_000 })).ok, true)
    assert.equal(valueOf(await item(store.dir, id), 'State'), 'review')
  } finally {
    await done()
  }
})

// ---- Chat 1's read of the one-fact head (2026-12-01): an empty answer never gives every step back; a landing without its pid; a fault's wait.

test('one fact, read 1: an ls-remote answer with no lines, or without main, is no answer: nothing is given back, nothing marked, nothing starts', async () => {
  for (const [name, heads] of [['no lines', new Map([['noMain', true]])], ['without main', new Map([['b1-lamps', hex(1)], ['noMain', true]])]]) {
    const { store, data, remote, done } = await setUp()
    try {
      const [id] = await lined(store, remote, [['b1-lamps', hex(1)]])
      const clock = { now: NOW + 10 * 60_000 }
      const started = []
      const runner = runnerOf({ store, data, heads, clock, started, calls: [] })
      for (let look = 0; look < 3; look += 1) {
        const pass = await runner.pass()
        assert.deepEqual([pass.did, started.length], ['none', 0], `${name}: ${pass.why}`)
        assert.match(pass.why, /named no main .*not read/)
      }
      const kept = (await readLine(lineFileOf(data))).items[0]
      assert.deepEqual([kept.state, kept.goneOrigin, valueOf(await item(store.dir, id), 'State')], ['waiting', undefined, 'in line'], name)
      // The fourth look in a row is the line's error (the loop shows it), still with nothing given back.
      const fourth = await runner.pass()
      assert.equal(fourth.did, 'error', name)
      assert.equal(valueOf(await item(store.dir, id), 'State'), 'in line', name)
    } finally {
      await done()
    }
  }
})

test('one fact, read 1: a branch gone at one look and back at the next is never given back; its mark goes and it lands', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const [id] = await lined(store, remote, [['b1-lamps', hex(1)]])
    const heads = new Map()
    const clock = { now: NOW + 10 * 60_000 }
    const started = []
    const runner = runnerOf({ store, data, heads, clock, started, calls: [] })
    assert.equal((await runner.pass()).did, 'none')
    assert.equal((await readLine(lineFileOf(data))).items[0].goneOrigin, true, 'marked at the first look')
    heads.set('b1-lamps', hex(1))
    const back = await runner.pass()
    assert.deepEqual([back.did, started.map(one => one.branch)], ['started', ['b1-lamps']], back.why)
    assert.equal((await readLine(lineFileOf(data))).items[0].goneOrigin, undefined, 'the mark goes')
    assert.equal(valueOf(await item(store.dir, id), 'State'), 'in line')
  } finally {
    await done()
  }
})

test('one fact, read 1: gone while held, paused or stopped goes back never; held and already on main is landed all the same', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const [id] = await lined(store, remote, [['b1-lamps', hex(1)]])
    assert.equal((await store.keeper({ action: 'line-hold', id, on: 'on', why: 'not today' })).ok, true)
    const heads = new Map()
    const clock = { now: NOW + 10 * 60_000 }
    const started = []
    let paused = false
    const runner = runnerOf({ store, data, heads, clock, started, calls: [], paused: () => paused })
    for (let look = 0; look < 3; look += 1) assert.equal((await runner.pass()).did, 'none')
    assert.deepEqual([(await readLine(lineFileOf(data))).items[0].goneOrigin, valueOf(await item(store.dir, id), 'State')], [undefined, 'in line'], 'held: not even marked')
    assert.equal((await store.keeper({ action: 'line-hold', id, on: 'off' })).ok, true)
    paused = true
    for (let look = 0; look < 3; look += 1) assert.equal((await runner.pass()).did, 'none')
    assert.deepEqual([(await readLine(lineFileOf(data))).items[0].goneOrigin, valueOf(await item(store.dir, id), 'State')], [undefined, 'in line'], 'paused: not marked')
    paused = false
    await updateLine(lineFileOf(data), line => ({ ...line, stopped: { why: 'three faults', at: clock.now, reason: 'faults' } }))
    for (let look = 0; look < 3; look += 1) assert.equal((await runner.pass()).did, 'none')
    assert.equal(valueOf(await item(store.dir, id), 'State'), 'in line', 'stopped: not given back')
    await updateLine(lineFileOf(data), line => ({ ...line, stopped: null }))
    // Held again, and main holds its head meanwhile (land.ps1 removed the branch): landed, hold or not.
    assert.equal((await store.keeper({ action: 'line-hold', id, on: 'on', why: 'not today' })).ok, true)
    const landed = await runnerOf({ store, data, heads, clock, started, calls: [], mainHolds: new Set([hex(1)]) }).pass()
    assert.equal(landed.did, 'landed', landed.why)
    assert.equal(valueOf(await item(store.dir, id), 'State'), 'review')
  } finally {
    await done()
  }
})

test('one fact, read 2: lockPidFor: a fresh lock whose -By is the item\'s lineBy gives its pid; another chat\'s, a stale one, none or no pid give null', () => {
  const one = { step: 'B7', branch: 'b7-x', head: hex(1), by: 'Lamplighter' }
  const mine = { by: lineBy(one), branch: 'b7-x', pid: 4242, ageMs: 60_000 }
  assert.equal(lockPidFor(one, mine), 4242)
  assert.equal(lockPidFor(one, { ...mine, by: ` ${lineBy(one)} ` }), 4242, 'the words trimmed')
  assert.equal(lockPidFor(one, { ...mine, by: 'chat 1' }), null, 'another chat\'s landing')
  assert.equal(lockPidFor(one, { ...mine, by: lineBy({ ...one, step: 'B8' }) }), null, 'another step\'s')
  assert.equal(lockPidFor(one, { ...mine, ageMs: STALE_LOCK_MS }), null, 'stale')
  assert.equal(lockPidFor(one, { ...mine, pid: null }), null)
  assert.equal(lockPidFor(one, null), null)
  assert.equal(lockPidFor(one, undefined), null)
})

/** A line-file writer that fails once for the write whose text `when` names (`what`: the error's code). */
const failingWrites = (when, { what = 'EPERM', times = 1 } = {}) => {
  let failed = 0
  const fs = { ...LINE_FILES, writeFile: async (path, text) => { if (failed < times && when(text)) { failed += 1; throw Object.assign(new Error(what), { code: what }) } return writeFile(path, text) } }
  return { fs, failed: () => failed }
}

test("a give-back whose line write failed leaves nothing behind: the step is refined, its item goes at the next look with no History line (the driver's left-behind, seeds 77 and 119)", async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const heads = new Map([['b1-lamps', hex(1)], ['b2-lamps', hex(2)]])
    const ids = await lined(store, remote, [...heads])
    const clock = { now: NOW + 10 * 60_000 }
    const started = []
    // b1 is held; b2's merge conflicts: given back (its step refined), and the line's write without its item fails (EIO).
    assert.equal((await store.person({ action: 'line-hold', id: ids[0], on: 'on' })).ok, true)
    const { fs, failed } = failingWrites(text => !text.includes(ids[1]), { what: 'EIO' })
    const calls = []
    await assert.rejects(runnerOf({ store, data, heads, conflicts: new Set(['b2-lamps']), clock, started, calls, lineFs: fs }).pass(), /EIO/)
    assert.equal(failed(), 1)
    assert.equal(valueOf(await item(store.dir, ids[1]), 'State'), 'refined')
    assert.deepEqual((await readLine(lineFileOf(data))).items.map(one => [one.step, one.state]), [[ids[0], 'waiting'], [ids[1], 'waiting']], 'the item is left behind')
    const lines = history(await item(store.dir, ids[1])).length
    // The next look: the item of the refined step goes, nothing merges for it, and no History line is written; the held item stays.
    const after = []
    const look = await runnerOf({ store, data, heads, conflicts: new Set(['b2-lamps']), clock, started, calls: after }).pass()
    assert.equal(look.did, 'none', look.why)
    assert.deepEqual((await readLine(lineFileOf(data))).items.map(one => one.step), [ids[0]])
    assert.ok(!after.some(one => one.args[0] === 'merge'), 'nothing merges for a step that left the line')
    assert.equal(history(await item(store.dir, ids[1])).length, lines, 'no History line')
    assert.equal(valueOf(await item(store.dir, ids[1]), 'State'), 'refined')
    assert.deepEqual(started, [])
  } finally {
    await done()
  }
})

test('one fact, read 2: a landing whose pid write failed, and one the board stopped right after land.ps1 started, are found by the lock\'s -By and never marked gone; another chat\'s lock is not it', async () => {
  for (const how of ['pid write failed', 'board stopped', 'another chat']) {
    const { store, data, remote, done } = await setUp()
    try {
      const [id] = await lined(store, remote, [['b1-lamps', hex(1)]])
      const heads = new Map([['b1-lamps', hex(1)]])
      const clock = { now: NOW + 10 * 60_000 }
      const started = []
      const writes = failingWrites(text => /"pid": 4001/.test(text))
      // The start: the pid write fails (how 1), or the board stops before any write of the pid could come (how 2 and 3: the same look).
      const first = await runnerOf({ store, data, heads, clock, started, calls: [], lineFs: writes.fs }).pass()
      assert.deepEqual([first.did, started.length, writes.failed()], ['started', 1, 1], `${how}: ${first.why}`)
      const kept = (await readLine(lineFileOf(data))).items[0]
      assert.deepEqual([kept.state, kept.pid], ['landing', null], how)
      // Then: the lock as land.ps1 holds it (its -By is lineBy), read by this runner (how 1) or a new one over the same files (how 2).
      const holder = () => ({ by: how === 'another chat' ? 'chat 1' : lineBy(kept), branch: how === 'another chat' ? 'other-branch' : 'b1-lamps', pid: 4001, ageMs: 30_000, phase: 'gate' })
      clock.now += START_GRACE_MS + 60_000
      const runner = runnerOf({ store, data, heads, clock, started, calls: [], lockHolder: holder, runs: pid => pid === 4001 })
      const second = await runner.pass()
      const after = (await readLine(lineFileOf(data))).items[0]
      if (how === 'another chat') {
        assert.deepEqual([second.did, after.pid, Number.isFinite(after.goneAt)], ['gone', null, true], `${how}: ${second.why}`)
        clock.now += GONE_MS
        const third = await runner.pass()
        assert.deepEqual([third.did, (await readLine(lineFileOf(data))).items[0].state], ['fault', 'waiting'], `${how}: ${third.why}`)
      } else {
        assert.deepEqual([second.did, after.pid, after.goneAt], ['landing', 4001, undefined], `${how}: ${second.why}`)
        // Its own line ends it as usual.
        await landLine(data, { at: new Date(clock.now).toISOString(), branch: 'b1-lamps', head: hex(1), result: 'landed', after: hex(1), by: lineBy(kept) })
        assert.equal((await runner.pass()).did, 'landed', how)
        assert.equal(valueOf(await item(store.dir, id), 'State'), 'review', how)
      }
    } finally {
      await done()
    }
  }
})

// ---- Chat 1's small check, 2: a failed write of the line at each point.

test('small check 2: the start write fails ("landing" before the last look): nothing starts, the item waits as before, no temp file is left', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const [id] = await lined(store, remote, [['b1-lamps', hex(1)]])
    const heads = new Map([['b1-lamps', hex(1)]])
    const clock = { now: NOW + 10 * 60_000 }
    const started = []
    const writes = failingWrites(text => /"state": "landing"/.test(text))
    await assert.rejects(runnerOf({ store, data, heads, clock, started, calls: [], lineFs: writes.fs }).pass(), /EPERM/)
    const kept = (await readLine(lineFileOf(data))).items[0]
    assert.deepEqual([started.length, kept.state, kept.pid, writes.failed()], [0, 'waiting', undefined, 1])
    assert.deepEqual((await readdir(dirname(lineFileOf(data)))).filter(one => one.endsWith('.tmp')), [], 'no temp file left')
    assert.equal(valueOf(await item(store.dir, id), 'State'), 'in line')
    // The next look starts it.
    assert.equal((await runnerOf({ store, data, heads, clock, started, calls: [] }).pass()).did, 'started')
  } finally {
    await done()
  }
})

test('small check 2: the last look says no and the write back to "waiting" fails: the item is "landing" without a pid, found gone and tried again after the usual wait, never lost', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const [id] = await lined(store, remote, [['b1-lamps', hex(1)]])
    const heads = new Map([['b1-lamps', hex(1)]])
    const clock = { now: NOW + 10 * 60_000 }
    const started = []
    let landingWritten = false
    let reads = 0
    const fs = { ...LINE_FILES, writeFile: async (path, text) => {
      if (/"state": "landing"/.test(text)) landingWritten = true
      else if (landingWritten && /"state": "waiting"/.test(text)) throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
      return writeFile(path, text)
    } }
    // The last look's read of the step's state (the look's third: pick, mayLand, then the last look) says the step left the line.
    const stepState = async one => { reads += 1; return reads === 3 ? 'refined' : valueOf(await item(store.dir, one), 'State') }
    // Fault 5: the failed write back is caught too (the look says the item was not started); the item is still 'landing' without a pid.
    const failedBack = await runnerOf({ store, data, heads, clock, started, calls: [], lineFs: fs, stepState }).pass()
    assert.deepEqual([failedBack.did, started.length], ['none', 0], failedBack.why)
    assert.match(failedBack.why, /was not started \(EPERM\)/)
    const kept = (await readLine(lineFileOf(data))).items[0]
    assert.deepEqual([kept.state, kept.pid], ['landing', null])
    assert.deepEqual((await readdir(dirname(lineFileOf(data)))).filter(one => one.endsWith('.tmp')), [], 'no temp file left')
    // No lock names it: gone, then the 20-minute rule, then waiting again with a fault's wait; the look after that starts it.
    const runner = runnerOf({ store, data, heads, clock, started, calls: [], runs: () => false })
    assert.equal((await runner.pass()).did, 'gone')
    clock.now += GONE_MS
    assert.equal((await runner.pass()).did, 'fault')
    const back = (await readLine(lineFileOf(data))).items[0]
    assert.deepEqual([back.state, Number.isFinite(back.retryAt)], ['waiting', true])
    clock.now = back.retryAt + 1
    assert.equal((await runner.pass()).did, 'started')
    assert.equal(valueOf(await item(store.dir, id), 'State'), 'in line')
  } finally {
    await done()
  }
})

test('small check 2: writeLine moves the file in place and leaves no temp file when the move fails; the line as it was stands', async () => {
  const data = await mkdtemp(join(tmpdir(), 'golive-write-'))
  try {
    const file = lineFileOf(data)
    await updateLine(file, line => withItem(line, { step: 'B1', branch: 'b1', head: hex(1), by: 'x', at: NOW }))
    const fs = { ...LINE_FILES, rename: async () => { throw Object.assign(new Error('EPERM'), { code: 'EPERM' }) } }
    await assert.rejects(updateLine(file, line => withItem(line, { step: 'B2', branch: 'b2', head: hex(2), by: 'x', at: NOW }), fs), /EPERM/)
    assert.deepEqual((await readdir(dirname(file))).filter(one => one.endsWith('.tmp')), [], 'no temp file left')
    assert.deepEqual((await readLine(file)).items.map(one => one.step), ['B1'], 'the line as it was')
  } finally {
    await rm(data, { recursive: true, force: true })
  }
})

// ---- Chat 1's small check, 3: one item git cannot judge never stops the others.

test('small check 3: an item whose coverage git cannot answer is counted by itself and shown with its id after four looks; the item beside it lands meanwhile', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    // b2 first in the line: its go is on hex 2, origin has hex 3 (a merge of main), and git cannot list the commits between.
    const ids = await lined(store, remote, [['b2-lamps', hex(2)], ['b1-lamps', hex(1)]])
    const heads = new Map([['b2-lamps', hex(3)], ['b1-lamps', hex(1)]])
    const clock = { now: NOW + 10 * 60_000 }
    const started = []
    const warned = []
    const runner = runnerOf({ store, data, heads, clock, started, calls: [], fails: new Set([`rev-list --parents ${hex(2)}..${hex(3)}`]), warn: (step, why) => warned.push([step, why]) })
    const first = await runner.pass()
    assert.deepEqual([first.did, started.map(one => one.branch)], ['started', ['b1-lamps']], first.why)
    const warnedSteps = () => warned.filter(([step]) => step !== null)
    assert.deepEqual(warnedSteps(), [], 'one look without an answer is nothing')
    await landLine(data, { at: new Date(clock.now).toISOString(), branch: 'b1-lamps', head: hex(1), result: 'landed', after: hex(1), by: started[0].by })
    assert.equal((await runner.pass()).did, 'landed', 'a look that settles a landing asks nothing else')
    for (let look = 0; look < 4; look += 1) assert.equal((await runner.pass()).did, 'none')
    assert.equal(warnedSteps().length, 2, 'from the fourth look without an answer, at every look')
    assert.deepEqual(warnedSteps()[0][0], ids[0])
    assert.match(warnedSteps()[0][1], new RegExp(`^${ids[0]}: git gave the go-live line no answer for several looks in a row: .*could not be listed`))
    const kept = (await readLine(lineFileOf(data))).items[0]
    assert.deepEqual([kept.step, kept.state, kept.held, kept.goHead], [ids[0], 'waiting', false, undefined], 'nothing shown changed for it')
    assert.equal(valueOf(await item(store.dir, ids[0]), 'State'), 'in line')
    // Git answers again: the all-clear, and the item goes on by what git says.
    const clear = runnerOf({ store, data, heads, clock, started, calls: [], since: new Map([[`${hex(2)}..${hex(3)}`, [`${hex(3)} ${hex(2)} ${mainOf('e')}`]]]), mainHolds: new Set([mainOf('e')]), warn: (step, why) => warned.push([step, why]) })
    const next = await clear.pass()
    assert.equal(next.did, 'started', next.why)
    assert.deepEqual(warned.at(-1), [null, undefined], 'the all-clear')
  } finally {
    await done()
  }
})

// ---- Chat 1's small check, 5: a reason over 300 characters is cut to one form before it is compared or saved.

test('small check 5: a merge resolved by hand in six files is said once, naming three and "and 3 more", under 300 characters; three looks write one History line', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const [id] = await lined(store, remote, [['b1-lamps', hex(1)]])
    const heads = new Map([['b1-lamps', hex(1)]])
    const clock = { now: NOW + 10 * 60_000 }
    const started = []
    const files = ['src/work/aVeryLongFileNameOfTheBoard-1.mjs', 'src/work/aVeryLongFileNameOfTheBoard-2.mjs', 'src/work/aVeryLongFileNameOfTheBoard-3.mjs', 'src/work/aVeryLongFileNameOfTheBoard-4.mjs', 'src/work/aVeryLongFileNameOfTheBoard-5.mjs', 'src/work/aVeryLongFileNameOfTheBoard-6.mjs']
    const since = new Map([[`${hex(1)}..${hex(7)}`, [`${hex(7)} ${hex(1)} ${mainOf('e')}`]]])
    const runner = runnerOf({ store, data, heads, merged: new Map([['b1-lamps', hex(7)]]), clock, started, calls: [], since, mainHolds: new Set([mainOf('e')]), remerge: new Map([[hex(7), files]]), onMerge: async () => heads.set('b1-lamps', hex(7)) })
    for (let look = 0; look < 3; look += 1) {
      const pass = await runner.pass()
      assert.deepEqual([pass.did, started.length], ['none', 0], pass.why)
      clock.now += 30_000
    }
    const said = history(await item(store.dir, id)).filter(one => /resolved by hand/.test(one))
    assert.equal(said.length, 1, history(await item(store.dir, id)).join('\n'))
    assert.match(said[0], /resolved by hand in src\/work\/aVeryLongFileNameOfTheBoard-1\.mjs, src\/work\/aVeryLongFileNameOfTheBoard-2\.mjs, src\/work\/aVeryLongFileNameOfTheBoard-3\.mjs and 3 more/)
    const kept = (await readLine(lineFileOf(data))).items[0]
    assert.ok(kept.goWhy.length <= 300 && kept.waitsGo === true, kept.goWhy)
    // The one form of a reason: cut to REASON_CHARS (300), a short one as it is, none for nothing.
    assert.equal(shortWhy('x'.repeat(REASON_CHARS + 50)), 'x'.repeat(REASON_CHARS))
    assert.deepEqual([shortWhy('short'), shortWhy(null), shortWhy(undefined)], ['short', '', ''])
  } finally {
    await done()
  }
})

// ---- Chat 1's small check, 6 and 7: the gos file's lock and its writes.

test('small check 6: lockGos: EPERM, EACCES and EBUSY are busy, not errors; a stale lock is checked again before the takeover; a run removes only its own lock; a failed release still answers recorded', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'golive-lock-'))
  try {
    const file = goFileOf(dataDir)
    // (a) Busy codes: the folder is there for a moment under another name; the third try takes it.
    let refused = 0
    const busy = { ...LOCK_FILES, mkdir: async path => { if (refused < 3) { refused += 1; throw Object.assign(new Error('busy'), { code: ['EPERM', 'EACCES', 'EBUSY'][refused - 1] }) } return mkdir(path) } }
    const taken = await lockGos(file, { fs: busy, tries: 5, waitMs: 1 })
    assert.equal(typeof taken.release, 'function', taken.error)
    assert.equal(refused, 3)
    assert.equal(await taken.release(), true)
    // (b) The fresh check: the first stat says stale, the one right before the takeover says fresh (renewed meanwhile): not removed.
    const first = await lockGos(file)
    let stats = 0
    const removed = []
    const renewed = { ...LOCK_FILES, stat: async path => { stats += 1; const real = await LOCK_FILES.stat(path); return { ...real, mtimeMs: stats % 2 === 1 ? real.mtimeMs - 60_000 : real.mtimeMs } }, rm: async (path, more) => { removed.push(path); return rm(path, more) } }
    const waited = await lockGos(file, { fs: renewed, tries: 2, waitMs: 1 })
    assert.match(waited.error, /another run of go\.mjs holds/)
    assert.deepEqual(removed, [], 'a lock fresh at the second look is never removed')
    // (c) A stale lock whose owner changed between the two looks is another run's takeover: left to it.
    let reads = 0
    const changing = { ...LOCK_FILES, stat: async path => ({ ...(await LOCK_FILES.stat(path)), mtimeMs: Date.now() - 60_000 }), readFile: async (path, enc) => { reads += 1; return reads % 2 === 0 ? 'someone-else' : LOCK_FILES.readFile(path, enc) }, rm: async (path, more) => { removed.push(path); return rm(path, more) } }
    assert.match((await lockGos(file, { fs: changing, tries: 2, waitMs: 1 })).error, /another run/)
    assert.deepEqual(removed, [])
    // (d) Stale and the same owner at both looks: taken over, with its own mark; the old holder's release removes nothing (not its own any more).
    const stale = await lockGos(file, { now: () => Date.now() + 60_000, tries: 2, waitMs: 1 })
    assert.equal(typeof stale.release, 'function', stale.error)
    assert.equal(await first.release(), false, 'not its own any more')
    assert.equal(await readFile(join(`${file}.lock`, 'owner'), 'utf8'), stale.owner)
    assert.equal(await stale.release(), true)
    // (e) A release that fails: the go is recorded all the same.
    const lsRemote = async branch => ({ code: 0, out: `${hex(1)}\trefs/heads/${branch}`, err: '' })
    const lock = async path => { const got = await lockGos(path); return { ...got, release: async () => { await got.release(); throw Object.assign(new Error('EPERM'), { code: 'EPERM' }) } } }
    const recorded = await recordGo({ branch: 'b', head: hex(1), by: 'chat 1', now: NOW, dataDir, lsRemote, lock })
    assert.deepEqual([recorded.code, /go recorded/.test(recorded.line)], [0, true], recorded.line)
    assert.equal(goFor(await readGos(file), 'b')?.head, hex(1))
    // (f) A lock that cannot be marked is given back with an error, nothing left behind.
    const unmarkable = { ...LOCK_FILES, writeFile: async () => { throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }) } }
    assert.match((await lockGos(file, { fs: unmarkable })).error, /could not be marked/)
    assert.equal((await lockGos(file)).error, undefined, 'free again')
  } finally {
    await rm(dataDir, { recursive: true, force: true })
  }
})

test('small check 7: writeGos refuses a missing path, and leaves no temp file when the move fails', async () => {
  await assert.rejects(writeGos('', { gos: [] }), /needs the gos file's path/)
  await assert.rejects(writeGos(undefined, { gos: [] }), /needs the gos file's path/)
  const dataDir = await mkdtemp(join(tmpdir(), 'golive-gos-'))
  try {
    await mkdir(goFileOf(dataDir), { recursive: true })
    await assert.rejects(writeGos(goFileOf(dataDir), { gos: [] }))
    assert.deepEqual((await readdir(dataDir)).filter(one => one.endsWith('.tmp')), [])
  } finally {
    await rm(dataDir, { recursive: true, force: true })
  }
})

// ---- Part B's last check (chat 1's review of 7e4d78a4, 2026-12-01): five faults in the order of events, each red first on 7e4d78a4.

test('last check, fault 1: a landing whose land.ps1 died is ONE gone mark and a fault after 20 minutes at 30-second looks, with a pid and without; then it starts again after its wait', async () => {
  for (const how of ['with a pid', 'without a pid']) {
    const { store, data, remote, done } = await setUp()
    try {
      const [id] = await lined(store, remote, [['b1-lamps', hex(1)]])
      const heads = new Map([['b1-lamps', hex(1)]])
      const clock = { now: NOW + 10 * 60_000 }
      const started = []
      const writes = failingWrites(text => /"pid": 4001/.test(text))
      // runs: the process is gone right after the start (a PC restart, a kill); no lock names it.
      const runner = runnerOf({ store, data, heads, clock, started, calls: [], runs: () => false, ...(how === 'without a pid' ? { lineFs: writes.fs } : {}) })
      assert.equal((await runner.pass()).did, 'started', how)
      assert.equal((await readLine(lineFileOf(data))).items[0].pid, how === 'with a pid' ? 4001 : null, how)
      const marks = new Set()
      const dids = []
      for (let look = 0; look < 44; look += 1) {
        clock.now += 30_000
        const pass = await runner.pass()
        dids.push(pass.did)
        const kept = (await readLine(lineFileOf(data))).items[0]
        if (kept.state === 'landing') marks.add(kept.goneAt)
        if (pass.did === 'fault') break
      }
      assert.equal(marks.size, 1, `${how}: one gone mark, never cleared and set again (${[...marks].join(', ')})`)
      assert.equal(dids.at(-1), 'fault', `${how}: the 20-minute rule fired (${dids.join(' ')})`)
      assert.equal(dids.length, 41, `${how}: at the look after 20 minutes`)
      const back = (await readLine(lineFileOf(data))).items[0]
      assert.deepEqual([back.state, back.pid, Number.isFinite(back.retryAt)], ['waiting', undefined, true], how)
      assert.equal(valueOf(await item(store.dir, id), 'State'), 'in line', how)
      clock.now = back.retryAt + 1
      assert.equal((await runnerOf({ store, data, heads, clock, started, calls: [], runs: () => true }).pass()).did, 'started', `${how}: a start after the fault's wait`)
    } finally {
      await done()
    }
  }
})

test('last check, fault 1: a landing seen running again loses its gone mark once; a lock that appears only at the third look gives a pid-less landing its pid and clears the mark', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    await lined(store, remote, [['b1-lamps', hex(1)]])
    const heads = new Map([['b1-lamps', hex(1)]])
    const clock = { now: NOW + 10 * 60_000 }
    const started = []
    let runs = true
    const runner = runnerOf({ store, data, heads, clock, started, calls: [], runs: () => runs })
    assert.equal((await runner.pass()).did, 'started')
    runs = false
    clock.now += 30_000
    assert.equal((await runner.pass()).did, 'gone')
    const marked = (await readLine(lineFileOf(data))).items[0].goneAt
    assert.ok(Number.isFinite(marked))
    runs = true
    clock.now += 30_000
    assert.equal((await runner.pass()).did, 'landing', 'seen running again')
    assert.equal((await readLine(lineFileOf(data))).items[0].goneAt, undefined, 'the mark goes')
    // Without a pid: the lock appears at the third look (land.ps1 sweeps branches first), and the mark goes with the pid written.
    const { store: store2, data: data2, remote: remote2, done: done2 } = await setUp()
    try {
      await lined(store2, remote2, [['b1-lamps', hex(1)]])
      const writes = failingWrites(text => /"pid": 4001/.test(text))
      let looks = 0
      let by = null
      const kept = () => readLine(lineFileOf(data2)).then(line => line.items[0])
      const holderBy = () => (looks >= 3 && by !== null ? { by, branch: 'b1-lamps', pid: 4001, ageMs: 1000 } : null)
      const late2 = runnerOf({ store: store2, data: data2, heads: new Map([['b1-lamps', hex(1)]]), clock, started: [], calls: [], lineFs: writes.fs, runs: pid => pid === 4001, lockHolder: holderBy })
      assert.equal((await late2.pass()).did, 'started')
      by = lineBy(await kept())
      assert.equal((await kept()).pid, null, 'the pid write failed')
      for (looks = 1; looks <= 2; looks += 1) { clock.now += 30_000; assert.equal((await late2.pass()).did, 'gone', `look ${looks}: no lock yet`) }
      const marked2 = (await kept()).goneAt
      assert.ok(Number.isFinite(marked2))
      clock.now += 30_000
      assert.equal((await late2.pass()).did, 'landing', 'the lock names it now')
      assert.deepEqual([(await kept()).pid, (await kept()).goneAt], [4001, undefined], 'the pid written and the mark cleared together')
    } finally {
      await done2()
    }
  } finally {
    await done()
  }
})

test('last check, fault 4: a could-not-check on H0 does not count for a builder\'s new head (one more try, not held); the line\'s own merge keeps the count', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const [id] = await lined(store, remote, [['b1-lamps', hex(1)]])
    const heads = new Map([['b1-lamps', hex(1)]])
    const clock = { now: NOW + 10 * 60_000 }
    const started = []
    const runner = runnerOf({ store, data, heads, clock, started, calls: [] })
    assert.equal((await runner.pass()).did, 'started')
    const stalled = async head => landLine(data, { at: new Date(clock.now).toISOString(), branch: 'b1-lamps', head, result: 'refused', kind: 'could-not-check', why: 'the run stalled', open: [] })
    await stalled(hex(1))
    clock.now += 60_000
    assert.equal((await runner.pass()).did, 'unchecked')
    assert.deepEqual([(await readLine(lineFileOf(data))).items[0].unchecked, (await readLine(lineFileOf(data))).items[0].held], [1, false])
    // The builder pushes H2 and chat 1 records a go on it: the look takes H2 over and starts it; its first could-not-check is one more try.
    heads.set('b1-lamps', hex(2))
    await store.recordGo('b1-lamps', hex(2), { at: clock.now })
    clock.now += 60_000
    assert.equal((await runner.pass()).did, 'started')
    assert.deepEqual([(await readLine(lineFileOf(data))).items[0].head, (await readLine(lineFileOf(data))).items[0].unchecked], [hex(2), undefined], 'a new head of the builder clears the marks')
    await stalled(hex(2))
    clock.now += 60_000
    const once = await runner.pass()
    assert.equal(once.did, 'unchecked', once.why)
    assert.deepEqual([(await readLine(lineFileOf(data))).items[0].unchecked, (await readLine(lineFileOf(data))).items[0].held], [1, false], 'not held, Main not told')
    assert.deepEqual(await notesTo(store, 'main'), [])
    assert.equal(valueOf(await item(store.dir, id), 'State'), 'in line')
    // The line's own merge (main moved; the merge M is pushed and taken as the head) is the same change: the count goes on, and the second hold tells Main.
    const own = runnerOf({ store, data, heads, merged: new Map([['b1-lamps', hex(7)]]), clock, started, calls: [], since: new Map([[`${hex(2)}..${hex(7)}`, [`${hex(7)} ${hex(2)} ${mainOf('e')}`]]]), mainHolds: new Set([mainOf('e')]), onMerge: async () => heads.set('b1-lamps', hex(7)) })
    clock.now += 60_000
    assert.equal((await own.pass()).did, 'started')
    assert.deepEqual([(await readLine(lineFileOf(data))).items[0].head, (await readLine(lineFileOf(data))).items[0].unchecked], [hex(7), 1], 'the own merge keeps the count')
    await stalled(hex(7))
    clock.now += 60_000
    assert.equal((await own.pass()).did, 'unchecked-held')
    assert.equal((await readLine(lineFileOf(data))).items[0].held, true)
    assert.equal((await notesTo(store, 'main')).length, 1, 'Main told once')
  } finally {
    await done()
  }
})

test('last check, fault 5: a read of the line that fails in the last look is a no: the item waits again, no fault, nothing started, and the next good look starts it; a read that fails once is read again', async () => {
  for (const how of ['every time', 'once']) {
    const { store, data, remote, done } = await setUp()
    try {
      const [id] = await lined(store, remote, [['b1-lamps', hex(1)]])
      const heads = new Map([['b1-lamps', hex(1)]])
      const clock = { now: NOW + 10 * 60_000 }
      const started = []
      let landingWritten = false
      let failed = 0
      // The read right after the start was written is the last look's; it fails (EBUSY) every time, or once.
      const fs = { ...LINE_FILES,
        writeFile: async (path, text) => { if (/"state": "landing"/.test(text)) landingWritten = true; return writeFile(path, text) },
        readFile: async (path, enc) => { if (landingWritten && (how === 'every time' || failed === 0)) { failed += 1; throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }) } return readFile(path, enc) } }
      const runner = runnerOf({ store, data, heads, clock, started, calls: [], lineFs: fs })
      const first = await runner.pass()
      if (how === 'once') {
        assert.deepEqual([first.did, started.length], ['started', 1], `${how}: ${first.why}`)
        assert.ok(failed >= 1)
        continue
      }
      assert.deepEqual([first.did, started.length], ['none', 0], `${how}: ${first.why}`)
      assert.match(first.why, /was not started \(EBUSY\)/)
      landingWritten = false
      const kept = (await readLine(lineFileOf(data))).items[0]
      assert.deepEqual([kept.state, kept.pid, kept.retryAt, (await readLine(lineFileOf(data))).faults ?? 0], ['waiting', undefined, undefined, 0], 'waiting again, no fault counted')
      assert.equal(valueOf(await item(store.dir, id), 'State'), 'in line')
      clock.now += 30_000
      const next = await runnerOf({ store, data, heads, clock, started, calls: [] }).pass()
      assert.deepEqual([next.did, started.length], ['started', 1], next.why)
    } finally {
      await done()
    }
  }
})

test('last check, fault 5: a runLand that throws at once did not start: the item waits again and the next look starts it', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    await lined(store, remote, [['b1-lamps', hex(1)]])
    const heads = new Map([['b1-lamps', hex(1)]])
    const clock = { now: NOW + 10 * 60_000 }
    const started = []
    const runner = goliveRunner({
      dataDir: data, boardDir: 'C:/fake/board', git: fakeGit({ heads, calls: [] }), tempRoot: data, runLand: () => { throw new Error('powershell is not on the PATH') },
      now: () => clock.now, paused: async () => false, level: async () => 'full', lockBusy: () => null, stepState: async one => valueOf(await item(store.dir, one), 'State'), apply: body => store.later(clock.now - NOW)(body),
    })
    const first = await runner.pass()
    assert.deepEqual([first.did, started.length], ['none', 0], first.why)
    assert.match(first.why, /was not started \(powershell is not on the PATH\)/)
    assert.deepEqual([(await readLine(lineFileOf(data))).items[0].state, (await readLine(lineFileOf(data))).items[0].pid], ['waiting', undefined])
    assert.equal((await runnerOf({ store, data, heads, clock, started, calls: [] }).pass()).did, 'started')
  } finally {
    await done()
  }
})

test('last check, 6a: the golive-coverage warning clears when its step leaves the line, is held or takes a new head, and when no step is at four looks any more; a step that left hides no other step\'s all-clear', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const ids = await lined(store, remote, [['b1-lamps', hex(3)], ['b2-lamps', hex(5)]])
    // Both heads are merges of main whose commits git cannot list: no coverage answer for either.
    const heads = new Map([['b1-lamps', hex(3)], ['b2-lamps', hex(5)]])
    await store.recordGo('b1-lamps', hex(1))
    await store.recordGo('b2-lamps', hex(2))
    const clock = { now: NOW + 10 * 60_000 }
    const warned = []
    const fails = new Set([`rev-list --parents ${hex(1)}..${hex(3)}`, `rev-list --parents ${hex(2)}..${hex(5)}`])
    const runner = runnerOf({ store, data, heads, clock, started: [], calls: [], fails, warn: (step, why) => warned.push(step === null ? 'clear' : step) })
    for (let look = 0; look < 4; look += 1) assert.equal((await runner.pass()).did, 'none')
    assert.deepEqual(warned.slice(-2), [ids[0], ids[1]], 'both warned from the fourth look')
    // Main takes b1 out: at the next look only b2 stands, and the warning for b1 is gone with it (b2 still warns).
    warned.length = 0
    assert.equal((await store.keeper({ action: 'line-out', id: ids[0] })).ok, true)
    assert.equal((await runner.pass()).did, 'none')
    assert.deepEqual(warned, [ids[1]], 'only b2 warns now')
    // b2 held: no count for a held item: the all-clear.
    warned.length = 0
    assert.equal((await store.keeper({ action: 'line-hold', id: ids[1], on: 'on', why: 'not today' })).ok, true)
    assert.equal((await runner.pass()).did, 'none')
    assert.deepEqual(warned, ['clear'])
    // Released: it counts again from one (four looks to the warning), and a new head clears the count too.
    warned.length = 0
    assert.equal((await store.keeper({ action: 'line-hold', id: ids[1], on: 'off' })).ok, true)
    for (let look = 0; look < 3; look += 1) assert.equal((await runner.pass()).did, 'none')
    assert.deepEqual(warned, ['clear', 'clear', 'clear'], 'three looks: not yet')
    heads.set('b2-lamps', hex(6))
    fails.add(`rev-list --parents ${hex(2)}..${hex(6)}`)
    warned.length = 0
    for (let look = 0; look < 3; look += 1) assert.equal((await runner.pass()).did, 'none')
    assert.deepEqual(warned, ['clear', 'clear', 'clear'], 'the new head started the count again')
    assert.equal((await runner.pass()).did, 'none')
    assert.deepEqual(warned.at(-1), ids[1], 'the fourth look on the new head warns')
    // Git answers again (the fake lists no commit between the go and the head: covered): the item starts, and the all-clear comes with the same runner.
    fails.clear()
    warned.length = 0
    assert.equal((await runner.pass()).did, 'started')
    assert.deepEqual(warned.at(-1), 'clear')
  } finally {
    await done()
  }
})

test('last check, 6b: a loop error without a step has no "undefined:" and no look count in its words (one log line per cause)', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    await lined(store, remote, [['b1-lamps', hex(1)]])
    const clock = { now: NOW + 10 * 60_000 }
    const runner = runnerOf({ store, data, heads: new Map([['noMain', true]]), clock, started: [], calls: [] })
    for (let look = 0; look < 3; look += 1) assert.equal((await runner.pass()).did, 'none')
    const fourth = await runner.pass()
    const fifth = await runner.pass()
    assert.equal(fourth.did, 'error')
    assert.equal(fourth.step, undefined)
    assert.equal(fourth.why, fifth.why, 'the same words at every look: one log line')
    assert.doesNotMatch(fourth.why, /\d+ looks/)
    // The server's words for the loop: the step first only when there is one.
    const words = done => (typeof done.step === 'string' ? `${done.step}: ${done.why}` : String(done.why))
    assert.doesNotMatch(words(fourth), /^undefined/)
    assert.equal(words({ did: 'error', step: 'B7', why: 'x' }), 'B7: x')
  } finally {
    await done()
  }
})


// ---- Part B's last check at 4459fe26 (chat 1, 2026-12-05): five findings, one round ----

test('last check 2026-12-05, 1 (big): line-out on a landing found gone only ASKS: the step stays in line while its land.ps1 still runs (a slow sweep before the lock), and ends landed', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const [id] = await lined(store, remote, [['b1-lamps', hex(1)]])
    const heads = new Map([['b1-lamps', hex(1)]])
    const clock = { now: NOW + 10 * 60_000 }
    const started = []
    let holder = null
    const runner = runnerOf({ store, data, heads, clock, started, calls: [], runs: () => true, lockHolder: () => holder })
    assert.equal((await runner.pass()).did, 'started')
    const kept = (await readLine(lineFileOf(data))).items[0]
    // Minute 5.5: land.ps1 runs (its branch sweep waits on GitHub) and holds no lock yet: the look marks it gone.
    clock.now += START_GRACE_MS + 30_000
    assert.equal((await runner.pass()).did, 'gone')
    assert.ok(Number.isFinite(itemFor(await readLine(lineFileOf(data)), id).goneAt))
    const lines = history(await item(store.dir, id)).length
    // Main takes it out: asked, not done. The step stays in line, the item stays landing, and the answer says the line settles it.
    const out = await store.keeper({ action: 'line-out', id })
    assert.equal(out.ok, true, out.why)
    assert.match(out.result.text, /settles it at its next look/)
    assert.equal(valueOf(await item(store.dir, id), 'State'), 'in line')
    const asked = itemFor(await readLine(lineFileOf(data)), id)
    assert.deepEqual([asked.state, asked.outAsked?.by], ['landing', 'Keeper'])
    assert.equal(history(await item(store.dir, id)).length, lines + 1, 'one History line says Main asked')
    // Still running, no lock: the look waits for the process, nothing is given back.
    const waiting = await runner.pass()
    assert.equal(waiting.did, 'gone', waiting.why)
    assert.match(waiting.why, /still runs/)
    assert.equal(valueOf(await item(store.dir, id), 'State'), 'in line')
    // Minute 6: land.ps1 takes its lock: running again, the gone mark goes. Then it lands: the step is in review, never returned.
    holder = { by: lineBy(kept), branch: 'b1-lamps', pid: kept.pid, ageMs: 1000, phase: 'gate' }
    assert.equal((await runner.pass()).did, 'landing')
    await landLine(data, { at: new Date(clock.now).toISOString(), by: lineBy(kept), branch: 'b1-lamps', head: hex(1), result: 'landed', after: hex(7) })
    heads.delete('b1-lamps')
    assert.equal((await runner.pass()).did, 'landed')
    assert.equal(valueOf(await item(store.dir, id), 'State'), 'review')
    assert.ok(history(await item(store.dir, id)).some(one => /Went live/.test(one)))
    assert.equal(valueOf(await item(store.dir, id), 'Returned'), null)
    assert.deepEqual((await readLine(lineFileOf(data))).items, [])
    // A landing still running (within the grace) is refused as before.
    const [id2] = await lined(store, remote, [['b2-lamps', hex(2)]])
    heads.set('b2-lamps', hex(2))
    const second = runnerOf({ store, data, heads, clock, started, calls: [], runs: () => true, lockHolder: () => null })
    assert.equal((await second.pass()).did, 'started')
    const refused = await store.keeper({ action: 'line-out', id: id2 })
    assert.deepEqual([refused.status, /lands now/.test(refused.why)], [409, true])
  } finally {
    await done()
  }
})

test('last check 2026-12-05, 1 (big): a dead landing taken out is settled by the line: its head on main is recorded as landed; not on main, the step goes back at once as taken out', async () => {
  for (const onMain of [true, false]) {
    const { store, data, remote, done } = await setUp()
    try {
      const [id] = await lined(store, remote, [['b1-lamps', hex(1)]])
      const heads = new Map([['b1-lamps', hex(1)]])
      const clock = { now: NOW + 10 * 60_000 }
      const mainHolds = new Set()
      const runner = runnerOf({ store, data, heads, clock, started: [], calls: [], runs: () => false, mainHolds })
      assert.equal((await runner.pass()).did, 'started')
      // land.ps1 died (the PC restarted right after its push, or before it): gone.
      if (onMain) mainHolds.add(hex(1))
      assert.equal((await runner.pass()).did, 'gone')
      const out = await store.keeper({ action: 'line-out', id })
      assert.equal(out.ok, true, out.why)
      assert.equal(valueOf(await item(store.dir, id), 'State'), 'in line', 'asked, not moved')
      const look = await runner.pass()
      if (onMain) {
        assert.equal(look.did, 'landed', look.why)
        assert.equal(valueOf(await item(store.dir, id), 'State'), 'review')
        assert.ok(history(await item(store.dir, id)).some(one => /Went live/.test(one)))
      } else {
        assert.equal(look.did, 'returned', look.why)
        const step = await item(store.dir, id)
        assert.equal(valueOf(step, 'State'), 'refined')
        assert.equal(valueOf(step, 'Returned'), 'taken out of the line by Keeper · no gate log · failing: none named')
        assert.ok((await notesTo(store, 'Lamplighter')).some(one => one.includes(id) && /taken out of the line by Keeper/.test(one)), 'the builder is told')
      }
      assert.deepEqual((await readLine(lineFileOf(data))).items, [])
    } finally {
      await done()
    }
  }
})

test('last check 2026-12-05, 2: a returned step the hand-out moved on (queued, taken, in progress) loses its leftover item at the next look with no History line; line-said refuses a step not in line', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const heads = new Map([['b1-lamps', hex(1)], ['b2-lamps', hex(2)]])
    const ids = await lined(store, remote, [...heads])
    const clock = { now: NOW + 10 * 60_000 }
    assert.equal((await store.person({ action: 'line-hold', id: ids[0], on: 'on' })).ok, true)
    const { fs } = failingWrites(text => !text.includes(ids[1]), { what: 'EIO' })
    await assert.rejects(runnerOf({ store, data, heads, conflicts: new Set(['b2-lamps']), clock, started: [], calls: [], lineFs: fs }).pass(), /EIO/)
    assert.equal(valueOf(await item(store.dir, ids[1]), 'State'), 'refined')
    // The hand-out takes the returned step first, its builder takes it and starts: in progress again, before the line's next look.
    assert.equal((await queueFor(store.dir, ids[1], 'Lamplighter', { now: clock.now })).ok, true)
    const take = await store.lamplighter({ action: 'take', minutes: 30, id: ids[1], branch: 'b2-lamps' })
    assert.equal(take.ok, true, take.why)
    assert.equal(valueOf(await item(store.dir, ids[1]), 'State'), 'in progress')
    const lines = history(await item(store.dir, ids[1])).length
    // The board's line-said on it is refused: the step is not in line (the item alone is no proof).
    const said = await store.later(0)({ action: 'line-said', id: ids[1], why: 'takes the head origin has for b2-lamps now' })
    assert.deepEqual([said.status, /not in the go-live line/.test(said.why)], [409, true])
    // The next look, with a new head on b2 (the builder's push): the item goes, nothing is said, nothing merges.
    heads.set('b2-lamps', hex(3))
    const calls = []
    const look = await runnerOf({ store, data, heads, clock, started: [], calls }).pass()
    assert.equal(look.did, 'none', look.why)
    assert.deepEqual((await readLine(lineFileOf(data))).items.map(one => one.step), [ids[0]])
    assert.equal(history(await item(store.dir, ids[1])).length, lines, 'no History line')
    assert.ok(!calls.some(one => one.args[0] === 'merge'))
  } finally {
    await done()
  }
})

test('last check 2026-12-05, 2: a landed step whose line write failed, with a fix pushed before the next look, stays in review: no "stays in the line" line, its item goes', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const [id] = await lined(store, remote, [['b1-lamps', hex(1)]])
    const heads = new Map([['b1-lamps', hex(1)]])
    const clock = { now: NOW + 10 * 60_000 }
    const started = []
    assert.equal((await runnerOf({ store, data, heads, clock, started, calls: [] }).pass()).did, 'started')
    const kept = (await readLine(lineFileOf(data))).items[0]
    await landLine(data, { at: new Date(clock.now).toISOString(), by: lineBy(kept), branch: 'b1-lamps', head: hex(1), result: 'landed', after: hex(7) })
    heads.delete('b1-lamps')
    const { fs, failed } = failingWrites(text => !text.includes(id), { what: 'EIO' })
    await assert.rejects(runnerOf({ store, data, heads, clock, started, calls: [], lineFs: fs }).pass(), /EIO/)
    assert.equal(failed(), 1)
    assert.equal(valueOf(await item(store.dir, id), 'State'), 'review')
    assert.equal(itemFor(await readLine(lineFileOf(data)), id)?.state, 'landing', 'the item is left behind')
    const lines = history(await item(store.dir, id)).length
    // The builder pushes a fix C to b1 (the branch is on origin again) before the next look.
    heads.set('b1-lamps', hex(3))
    const look = await runnerOf({ store, data, heads, clock, started, calls: [] }).pass()
    assert.notEqual(look.did, 'next', look.why)
    assert.notEqual(look.did, 'error', look.why)
    assert.equal(valueOf(await item(store.dir, id), 'State'), 'review')
    assert.equal(history(await item(store.dir, id)).length, lines, 'no History line on a step that left')
    assert.deepEqual((await readLine(lineFileOf(data))).items, [])
  } finally {
    await done()
  }
})

test('last check 2026-12-05, 3: while the line is off nothing new starts (no merge, no push); a landing already running still ends in review, whatever flow.json says', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const ids = await lined(store, remote, [['b1-lamps', hex(1)], ['b2-lamps', hex(2)]])
    const heads = new Map([['b1-lamps', hex(1)], ['b2-lamps', hex(2)]])
    const clock = { now: NOW + 10 * 60_000 }
    const started = []
    const calls = []
    const lines = history(await item(store.dir, ids[0])).length
    const off = runnerOf({ store, data, heads, clock, started, calls, lineOn: async () => false })
    const look = await off.pass()
    assert.equal(look.did, 'none', look.why)
    assert.match(look.why, /go-live line is off/)
    assert.deepEqual(started, [])
    assert.ok(!calls.some(one => ['merge', 'push', 'worktree'].includes(one.args[0])), 'no merge, no push')
    assert.equal(history(await item(store.dir, ids[0])).length, lines, 'nothing said while off')
    // A landing started while the line was on; then the person's flow.json lost the line's moves (off): its result is still recorded.
    const on = runnerOf({ store, data, heads, clock, started, calls: [] })
    assert.equal((await on.pass()).did, 'started')
    const kept = (await readLine(lineFileOf(data))).items[0]
    await writeFile(join(store.dir, 'flow.json'), JSON.stringify({ step: { ...DEFAULT_FLOW.step, moves: DEFAULT_FLOW.step.moves.filter(one => one.to !== 'in line' && one.from !== 'in line') } }))
    await landLine(data, { at: new Date(clock.now).toISOString(), by: lineBy(kept), branch: 'b1-lamps', head: hex(1), result: 'landed', after: hex(7) })
    heads.delete('b1-lamps')
    const after = await runnerOf({ store, data, heads, clock, started, calls: [], lineOn: async () => false }).pass()
    assert.equal(after.did, 'landed', after.why)
    assert.equal(valueOf(await item(store.dir, ids[0]), 'State'), 'review')
    assert.deepEqual((await readLine(lineFileOf(data))).items.map(one => one.step), [ids[1]])
    // And b2 waits: off, nothing starts.
    assert.equal((await runnerOf({ store, data, heads, clock, started, calls: [], lineOn: async () => false }).pass()).did, 'none')
    assert.equal(started.length, 1)
    // A return while off is recorded too (the line's own moves).
    await writeFile(lineFileOf(data), JSON.stringify({ items: [{ ...kept, step: ids[1], branch: 'b2-lamps', head: hex(2), state: 'landing', pid: 4002, startedAt: clock.now }], stopped: null, faults: 0 }))
    await landLine(data, { at: new Date(clock.now).toISOString(), by: lineBy({ ...kept, step: ids[1] }), branch: 'b2-lamps', head: hex(2), result: 'refused', kind: 'own-gate', why: OWN, gateLog: 'C:/b/data/landings/b2.log' })
    const back = await runnerOf({ store, data, heads, clock, started, calls: [], lineOn: async () => false }).pass()
    assert.equal(back.did, 'returned', back.why)
    assert.equal(valueOf(await item(store.dir, ids[1]), 'State'), 'refined')
    assert.deepEqual((await readLine(lineFileOf(data))).items, [])
  } finally {
    await done()
  }
})

test('last check 2026-12-05, 4: a step dropped while it lands: its Went live line is written, Main is told, and the item goes', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const [id] = await lined(store, remote, [['b1-lamps', hex(1)]])
    const heads = new Map([['b1-lamps', hex(1)]])
    const clock = { now: NOW + 10 * 60_000 }
    const runner = runnerOf({ store, data, heads, clock, started: [], calls: [] })
    assert.equal((await runner.pass()).did, 'started')
    const kept = (await readLine(lineFileOf(data))).items[0]
    // Main drops it as bookkeeping while land.ps1 is in its gate.
    const dropped = await store.keeper({ action: 'drop', id, why: 'no longer wanted' })
    assert.equal(dropped.ok, true, dropped.why)
    await landLine(data, { at: new Date(clock.now).toISOString(), by: lineBy(kept), branch: 'b1-lamps', head: hex(1), result: 'landed', after: hex(7) })
    heads.delete('b1-lamps')
    const look = await runner.pass()
    assert.equal(look.did, 'landed', look.why)
    const step = await item(store.dir, id)
    assert.equal(valueOf(step, 'State'), 'dropped')
    assert.ok(history(step).some(one => /Went live/.test(one) && /dropped while it landed/.test(one)), history(step).join('\n'))
    const notes = await notesTo(store, 'main')
    assert.ok(notes.some(one => one.includes(id) && /dropped while it landed/.test(one) && one.includes(hex(7).slice(0, 8))), notes.join('\n'))
    assert.deepEqual((await readLine(lineFileOf(data))).items, [])
  } finally {
    await done()
  }
})

// B1885 (B1788's remark 1): Main's note of a landing while dropped failed once: the next look makes it, once; a third makes none.
test('B1885: a step dropped while it lands whose note to Main fails: the item stays, the next look makes the note once, a third none', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const [id] = await lined(store, remote, [['b1-lamps', hex(1)]])
    const heads = new Map([['b1-lamps', hex(1)]])
    const clock = { now: NOW + 10 * 60_000 }
    const runner = runnerOf({ store, data, heads, clock, started: [], calls: [] })
    assert.equal((await runner.pass()).did, 'started')
    const kept = (await readLine(lineFileOf(data))).items[0]
    assert.equal((await store.keeper({ action: 'drop', id, why: 'no longer wanted' })).ok, true)
    await landLine(data, { at: new Date(clock.now).toISOString(), by: lineBy(kept), branch: 'b1-lamps', head: hex(1), result: 'landed', after: hex(7) })
    heads.delete('b1-lamps')
    // Every note file's move into place fails while `failing` stands (a held file, a full disk).
    let failing = true
    const real = await import('node:fs/promises')
    store.ctx.fs = { ...real, rename: async (from, to) => { if (failing && /[\\/]N\d+\.md$/.test(String(to))) throw Object.assign(new Error('held'), { code: 'EBUSY' }); return real.rename(from, to) } }
    const told = async () => (await notesTo(store, 'main')).filter(one => one.includes(id) && /dropped while it landed/.test(one) && one.includes(hex(7).slice(0, 8)))
    const first = await runner.pass()
    assert.notEqual(first.did, 'landed', 'no note: the look is not done')
    assert.ok(history(await item(store.dir, id)).some(one => /Went live/.test(one) && /dropped while it landed/.test(one)), 'the line is on the step')
    assert.deepEqual(await told(), [])
    assert.equal((await readLine(lineFileOf(data))).items.length, 1, 'the item stays for the next look')
    failing = false
    delete store.ctx.fs
    assert.equal((await runner.pass()).did, 'landed')
    assert.equal((await told()).length, 1, 'the next look makes the note')
    assert.equal(history(await item(store.dir, id)).filter(one => /Went live/.test(one)).length, 1, 'the line once')
    assert.deepEqual((await readLine(lineFileOf(data))).items, [])
    // A third look (a leftover item: the line's write failed after the record) says nothing again.
    const again = await store.server({ action: 'line-landed', id, merged: hex(7), at: clock.now })
    assert.equal(again.ok, true, again.why)
    assert.equal(again.result.changed, false)
    assert.equal((await told()).length, 1, 'a third makes none')
  } finally {
    await done()
  }
})

// B1885 (chat 1's review, 4): the note's maker throws (no id could be claimed): a 503, the item stays, the next look makes the note.
test('B1885: a dropped step\'s note to Main whose maker throws: the answer is a 503, the item stays, and the next look makes the note once', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const [id] = await lined(store, remote, [['b1-lamps', hex(1)]])
    const heads = new Map([['b1-lamps', hex(1)]])
    const clock = { now: NOW + 10 * 60_000 }
    const runner = runnerOf({ store, data, heads, clock, started: [], calls: [] })
    assert.equal((await runner.pass()).did, 'started')
    const kept = (await readLine(lineFileOf(data))).items[0]
    assert.equal((await store.keeper({ action: 'drop', id, why: 'no longer wanted' })).ok, true)
    await landLine(data, { at: new Date(clock.now).toISOString(), by: lineBy(kept), branch: 'b1-lamps', head: hex(1), result: 'landed', after: hex(7) })
    // A note's id claim fails with a fault that is no clash (EACCES): nextId throws.
    const real = await import('node:fs/promises')
    store.ctx.fs = { ...real, writeFile: async (path, ...rest) => { if (/[\\/]N\d+\.claim$/.test(String(path))) throw Object.assign(new Error('denied'), { code: 'EACCES' }); return real.writeFile(path, ...rest) } }
    const answer = await store.server({ action: 'line-landed', id, merged: hex(7), at: clock.now }).catch(error => ({ ok: false, status: 'threw', why: String(error) }))
    assert.deepEqual([answer.ok, answer.status], [false, 503], answer.why)
    assert.match(answer.why, /note of its landing could not be made/)
    delete store.ctx.fs
    assert.equal((await readLine(lineFileOf(data))).items.length, 1, 'the item stays')
    assert.equal(history(await item(store.dir, id)).filter(one => /Went live/.test(one)).length, 1, 'the line once')
    const told = async () => (await notesTo(store, 'main')).filter(one => one.includes(id) && /dropped while it landed/.test(one))
    assert.deepEqual(await told(), [])
    heads.delete('b1-lamps')
    assert.equal((await runner.pass()).did, 'landed')
    assert.equal((await told()).length, 1, 'the next look makes it, once')
  } finally {
    await done()
  }
})

test('last check 2026-12-05, 5: three looks without an origin answer after a landing, then the landing recorded, then one failed look: no loop error', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const ids = await lined(store, remote, [['b1-lamps', hex(1)], ['b2-lamps', hex(2)]])
    const heads = new Map([['b1-lamps', hex(1)], ['b2-lamps', hex(2)]])
    const clock = { now: NOW + 10 * 60_000 }
    const fails = new Set()
    const runner = runnerOf({ store, data, heads, clock, started: [], calls: [], fails })
    assert.equal((await runner.pass()).did, 'started')
    const kept = (await readLine(lineFileOf(data))).items[0]
    await landLine(data, { at: new Date(clock.now).toISOString(), by: lineBy(kept), branch: 'b1-lamps', head: hex(1), result: 'landed', after: hex(7) })
    heads.delete('b1-lamps')
    fails.add('ls-remote origin refs/heads/main')
    for (let look = 1; look <= 3; look += 1) assert.equal((await runner.pass()).did, 'none', `look ${look}`)
    fails.delete('ls-remote origin refs/heads/main')
    assert.equal((await runner.pass()).did, 'landed')
    assert.equal(valueOf(await item(store.dir, ids[0]), 'State'), 'review')
    // One failed look after (origin unreadable once): the count started again at the recorded landing, so no loop error.
    fails.add('ls-remote origin refs/heads/main')
    const one = await runner.pass()
    assert.equal(one.did, 'none', one.why)
    assert.match(one.why, /tried again at the next look/)
  } finally {
    await done()
  }
})

// ---- The short check of the round (chat 1, 2026-12-05 19:45): three new faults and the small gaps ----

test('short check 2026-12-05, 1: an asked-out landing is settled on every result (slot-busy, own-merge, pc-fault, could-not-check): returned, or landed when its head is on main, never waiting', async () => {
  const kinds = [['slot-busy', 'Worker 2 lands b2-x since 10:42: land after it'], ['own-merge', 'main moved during the gate: merge and land again'], ['pc-fault', 'the main checkout is not clean: x'], ['could-not-check', 'the run reached its 20-minute limit']]
  for (const [kind, why] of kinds) {
    for (const onMain of [false, true]) {
      const { store, data, remote, done } = await setUp()
      try {
        const [id] = await lined(store, remote, [['b1-lamps', hex(1)]])
        const heads = new Map([['b1-lamps', hex(1)]])
        const clock = { now: NOW + 10 * 60_000 }
        const mainHolds = new Set()
        const runner = runnerOf({ store, data, heads, clock, started: [], calls: [], runs: () => true, lockHolder: () => null, mainHolds })
        assert.equal((await runner.pass()).did, 'started')
        const kept = (await readLine(lineFileOf(data))).items[0]
        clock.now += START_GRACE_MS + 30_000
        assert.equal((await runner.pass()).did, 'gone', `${kind}: gone first`)
        assert.equal((await store.keeper({ action: 'line-out', id })).ok, true)
        // land.ps1 then writes its line (it ran on, without the lock the look saw): the ask is settled on it, whatever it says.
        if (onMain) mainHolds.add(hex(1))
        await landLine(data, { at: new Date(clock.now).toISOString(), by: lineBy(kept), branch: 'b1-lamps', head: hex(1), result: 'refused', kind, why, ...(kind === 'could-not-check' ? { open: ['test/x.test.mjs'], gateLog: 'C:/b/data/landings/u.log' } : {}) })
        const look = await runner.pass()
        const step = await item(store.dir, id)
        if (onMain) {
          assert.equal(look.did, 'landed', `${kind} on main: ${look.why}`)
          assert.equal(valueOf(step, 'State'), 'review', kind)
        } else {
          assert.equal(look.did, 'returned', `${kind}: ${look.why}`)
          assert.equal(valueOf(step, 'State'), 'refined', kind)
          assert.equal(valueOf(step, 'Returned'), 'taken out of the line by Keeper · no gate log · failing: none named', kind)
        }
        assert.deepEqual((await readLine(lineFileOf(data))).items, [], `${kind}: nothing waits with the ask lost`)
      } finally {
        await done()
      }
    }
  }
})

test('short check 2026-12-05, 1: the 20-minute answer with a reused pid settles the ask (the pid alone is no proof); origin failing defers it to the next look, counted, the item still landing', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const [id] = await lined(store, remote, [['b1-lamps', hex(1)]])
    const heads = new Map([['b1-lamps', hex(1)]])
    const clock = { now: NOW + 10 * 60_000 }
    const fails = new Set()
    // The pid "runs" throughout (another program got the number after a restart); no lock ever carries the item's -By.
    const runner = runnerOf({ store, data, heads, clock, started: [], calls: [], runs: () => true, lockHolder: () => null, fails })
    assert.equal((await runner.pass()).did, 'started')
    clock.now += START_GRACE_MS + 30_000
    assert.equal((await runner.pass()).did, 'gone')
    assert.equal((await store.keeper({ action: 'line-out', id })).ok, true)
    // Within the 20 minutes the running pid without a lock keeps the item (land.ps1 may still be in its sweep).
    assert.match((await runner.pass()).why, /still runs/)
    clock.now += GONE_MS
    // The 20-minute answer: no line, the pid runs but holds no lock past the grace: not a landing any more. Origin failing: deferred.
    fails.add('fetch -q origin')
    for (let look = 1; look <= 3; look += 1) {
      const deferred = await runner.pass()
      assert.equal(deferred.did, 'none', `look ${look}: ${deferred.why}`)
      assert.match(deferred.why, /asked out, is settled at the next look/)
    }
    // Round 3: the looks without an answer are counted here too: the loop error at the fourth, no silent stall.
    const fourth = await runner.pass()
    assert.equal(fourth.did, 'error', fourth.why)
    assert.equal(itemFor(await readLine(lineFileOf(data)), id)?.state, 'landing', 'still landing, the ask kept')
    assert.equal(valueOf(await item(store.dir, id), 'State'), 'in line')
    fails.delete('fetch -q origin')
    const look = await runner.pass()
    assert.equal(look.did, 'returned', look.why)
    assert.equal(valueOf(await item(store.dir, id), 'State'), 'refined')
    assert.deepEqual((await readLine(lineFileOf(data))).items, [])
  } finally {
    await done()
  }
})

test("short check 2026-12-05, 1: a landed line after the ask, with a fix pushed meanwhile, records M as landed and keeps nothing in the line (no 'next')", async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const [id] = await lined(store, remote, [['b1-lamps', hex(1)]])
    const heads = new Map([['b1-lamps', hex(1)]])
    const clock = { now: NOW + 10 * 60_000 }
    const runner = runnerOf({ store, data, heads, clock, started: [], calls: [], runs: () => true, lockHolder: () => null })
    assert.equal((await runner.pass()).did, 'started')
    const kept = (await readLine(lineFileOf(data))).items[0]
    clock.now += START_GRACE_MS + 30_000
    assert.equal((await runner.pass()).did, 'gone')
    assert.equal((await store.keeper({ action: 'line-out', id })).ok, true)
    await landLine(data, { at: new Date(clock.now).toISOString(), by: lineBy(kept), branch: 'b1-lamps', head: hex(1), result: 'landed', after: hex(7) })
    heads.set('b1-lamps', hex(3))
    const look = await runner.pass()
    assert.equal(look.did, 'landed', look.why)
    assert.equal(valueOf(await item(store.dir, id), 'State'), 'review')
    assert.ok(history(await item(store.dir, id)).some(one => /Went live/.test(one) && one.includes(hex(7).slice(0, 8))))
    assert.deepEqual((await readLine(lineFileOf(data))).items, [])
  } finally {
    await done()
  }
})

test("short check 2026-12-05, 2: the server's line switch reads the WORK store's own flow.json fresh: on with the line's moves, off without one or with no file; off during the merge starts nothing", async () => {
  const dir = await mkdtemp(join(tmpdir(), 'golive-switch-'))
  try {
    const on = lineSwitchOf(dir)
    assert.equal(await on(), false, 'no flow.json: off')
    await writeFile(join(dir, 'flow.json'), JSON.stringify(DEFAULT_FLOW))
    assert.equal(await on(), true, 'the whole line: on')
    await writeFile(join(dir, 'flow.json'), JSON.stringify({ step: { ...DEFAULT_FLOW.step, moves: DEFAULT_FLOW.step.moves.filter(one => !(one.from === 'in line' && one.to === 'refined')) } }))
    assert.equal(await on(), false, 'one move missing: off, read fresh')
    await writeFile(join(dir, 'flow.json'), '{ "step": { broken')
    assert.equal(await on(), false, 'a broken file: off')
    // The seam is the read itself: a store with the flow answers on; main()'s history store (no flow) would answer off.
    assert.equal(await lineSwitchOf(dir, async () => ({ flow: DEFAULT_FLOW, flowFile: true, problems: [] }))(), true)
    assert.equal(await lineSwitchOf(dir, async () => ({ items: new Map() }))(), false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
  const { store, data, remote, done } = await setUp()
  try {
    const [id] = await lined(store, remote, [['b1-lamps', hex(1)]])
    const heads = new Map([['b1-lamps', hex(1)]])
    const clock = { now: NOW + 10 * 60_000 }
    const started = []
    let on = true
    const look = await runnerOf({ store, data, heads, clock, started, calls: [], lineOn: async () => on, onMerge: async () => { on = false } }).pass()
    assert.equal(look.did, 'none', look.why)
    assert.match(look.why, /go-live line is off \(switched off during the merge/)
    assert.deepEqual(started, [])
    const kept = itemFor(await readLine(lineFileOf(data)), id)
    assert.deepEqual([kept.state, kept.pid], ['waiting', undefined])
  } finally {
    await done()
  }
})

test("short check 2026-12-05, 3: a fetch of main that keeps failing after a builder's push (the landing recorded, origin at C) comes to the loop error after four looks, no silent stall", async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const [id] = await lined(store, remote, [['b1-lamps', hex(1)]])
    const heads = new Map([['b1-lamps', hex(1)]])
    const clock = { now: NOW + 10 * 60_000 }
    const fails = new Set()
    const runner = runnerOf({ store, data, heads, clock, started: [], calls: [], fails })
    assert.equal((await runner.pass()).did, 'started')
    const kept = (await readLine(lineFileOf(data))).items[0]
    await landLine(data, { at: new Date(clock.now).toISOString(), by: lineBy(kept), branch: 'b1-lamps', head: hex(1), result: 'landed', after: hex(7) })
    heads.set('b1-lamps', hex(3))
    fails.add('fetch -q origin')
    for (let look = 1; look <= 3; look += 1) {
      const pass = await runner.pass()
      assert.equal(pass.did, 'none', `look ${look}: ${pass.why}`)
      assert.match(pass.why, /recorded at the next look/)
    }
    const fourth = await runner.pass()
    assert.equal(fourth.did, 'error', fourth.why)
    assert.match(fourth.why, /not recorded yet, for several looks in a row/)
    assert.equal(itemFor(await readLine(lineFileOf(data)), id)?.state, 'landing')
    // main back: recorded ('next'), and the count starts again (round 3's pin): one failed look after is no loop error.
    fails.delete('fetch -q origin')
    assert.equal((await runner.pass()).did, 'next')
    fails.add('ls-remote origin refs/heads/main')
    const after = await runner.pass()
    assert.equal(after.did, 'none', after.why)
  } finally {
    await done()
  }
})

test('short check 2026-12-05, 4: the Went live line of a dropped or closed step is written once per landed head: a failed line write repeats nothing, and a step closed after its landing is never told it closed while landing', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const [id] = await lined(store, remote, [['b1-lamps', hex(1)]])
    const heads = new Map([['b1-lamps', hex(1)]])
    const clock = { now: NOW + 10 * 60_000 }
    assert.equal((await runnerOf({ store, data, heads, clock, started: [], calls: [] }).pass()).did, 'started')
    const kept = (await readLine(lineFileOf(data))).items[0]
    assert.equal((await store.keeper({ action: 'drop', id, why: 'no longer wanted' })).ok, true)
    await landLine(data, { at: new Date(clock.now).toISOString(), by: lineBy(kept), branch: 'b1-lamps', head: hex(1), result: 'landed', after: hex(7) })
    heads.delete('b1-lamps')
    // The line's write without the item fails: the record on the step and the note to Main are made; the next look repeats neither.
    const { fs } = failingWrites(text => !text.includes(id), { what: 'EIO' })
    await assert.rejects(runnerOf({ store, data, heads, clock, started: [], calls: [], lineFs: fs }).pass(), /EIO/)
    const lines = () => item(store.dir, id).then(step => history(step).filter(one => /Went live/.test(one)).length)
    assert.equal(await lines(), 1)
    assert.equal((await notesTo(store, 'main')).filter(one => one.includes(id)).length, 1)
    const again = await runnerOf({ store, data, heads, clock, started: [], calls: [] }).pass()
    assert.equal(again.did, 'landed', again.why)
    assert.equal(await lines(), 1, 'said once')
    assert.equal((await notesTo(store, 'main')).filter(one => one.includes(id)).length, 1, 'told once')
    assert.deepEqual((await readLine(lineFileOf(data))).items, [])
  } finally {
    await done()
  }
  // A step landed in review (its line write failed) that the person closes as done before the next look: nothing false is said.
  const second = await setUp()
  try {
    const { store, data, remote } = second
    const [id] = await lined(store, remote, [['b1-lamps', hex(1)]])
    const heads = new Map([['b1-lamps', hex(1)]])
    const clock = { now: NOW + 10 * 60_000 }
    assert.equal((await runnerOf({ store, data, heads, clock, started: [], calls: [] }).pass()).did, 'started')
    const kept = (await readLine(lineFileOf(data))).items[0]
    await landLine(data, { at: new Date(clock.now).toISOString(), by: lineBy(kept), branch: 'b1-lamps', head: hex(1), result: 'landed', after: hex(7) })
    heads.delete('b1-lamps')
    const { fs } = failingWrites(text => !text.includes(id), { what: 'EIO' })
    await assert.rejects(runnerOf({ store, data, heads, clock, started: [], calls: [], lineFs: fs }).pass(), /EIO/)
    assert.equal(valueOf(await item(store.dir, id), 'State'), 'review')
    const closed = await store.person({ action: 'tick', id, line: 'Closed by you on the worker board.' })
    assert.equal(closed.ok, true, closed.why)
    const look = await runnerOf({ store, data, heads, clock, started: [], calls: [] }).pass()
    assert.equal(look.did, 'landed', look.why)
    const step = await item(store.dir, id)
    assert.equal(history(step).filter(one => /Went live/.test(one)).length, 1)
    assert.ok(!history(step).some(one => /while it landed/.test(one)), history(step).join('\n'))
    // The landing's own report note stands (the done-path); no note says it closed while it landed.
    assert.deepEqual((await notesTo(store, 'main')).filter(one => one.includes(id) && /while it landed/.test(one)), [])
    assert.deepEqual((await readLine(lineFileOf(data))).items, [])
  } finally {
    await second.done()
  }
})

test("short check 2026-12-05, 4: the pins: pick's History check alone drops a leftover whose step is in progress again at the same head; afterLanding's state check alone decides (a stubbed 'review' lands M; a null read goes on as before)", async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const heads = new Map([['b1-lamps', hex(1)], ['b2-lamps', hex(2)]])
    const ids = await lined(store, remote, [...heads])
    const clock = { now: NOW + 10 * 60_000 }
    assert.equal((await store.person({ action: 'line-hold', id: ids[0], on: 'on' })).ok, true)
    const { fs } = failingWrites(text => !text.includes(ids[1]), { what: 'EIO' })
    await assert.rejects(runnerOf({ store, data, heads, conflicts: new Set(['b2-lamps']), clock, started: [], calls: [], lineFs: fs }).pass(), /EIO/)
    assert.equal((await queueFor(store.dir, ids[1], 'Lamplighter', { now: clock.now })).ok, true)
    assert.equal((await store.lamplighter({ action: 'take', minutes: 30, id: ids[1], branch: 'b2-lamps' })).ok, true)
    assert.equal(valueOf(await item(store.dir, ids[1]), 'State'), 'in progress')
    const lines = history(await item(store.dir, ids[1])).length
    // The head on origin is the item's: nothing is said about it before pick, so pick's own check must drop the leftover.
    const calls = []
    const look = await runnerOf({ store, data, heads, clock, started: [], calls }).pass()
    assert.equal(look.did, 'none', look.why)
    assert.deepEqual((await readLine(lineFileOf(data))).items.map(one => one.step), [ids[0]])
    assert.equal(history(await item(store.dir, ids[1])).length, lines)
    assert.ok(!calls.some(one => one.args[0] === 'merge'))
  } finally {
    await done()
  }
  for (const read of ['review', null]) {
    const { store, data, remote, done } = await setUp()
    try {
      const [id] = await lined(store, remote, [['b1-lamps', hex(1)]])
      const heads = new Map([['b1-lamps', hex(1)]])
      const clock = { now: NOW + 10 * 60_000 }
      assert.equal((await runnerOf({ store, data, heads, clock, started: [], calls: [] }).pass()).did, 'started')
      const kept = (await readLine(lineFileOf(data))).items[0]
      await landLine(data, { at: new Date(clock.now).toISOString(), by: lineBy(kept), branch: 'b1-lamps', head: hex(1), result: 'landed', after: hex(7) })
      heads.set('b1-lamps', hex(3))
      // The step's own file says 'in line' throughout; only the stubbed read differs.
      const look = await runnerOf({ store, data, heads, clock, started: [], calls: [], stepState: async () => read }).pass()
      if (read === 'review') {
        assert.equal(look.did, 'landed', `read 'review': ${look.why}`)
        assert.equal(valueOf(await item(store.dir, id), 'State'), 'review')
        assert.deepEqual((await readLine(lineFileOf(data))).items, [])
      } else {
        assert.equal(look.did, 'next', `read null: ${look.why}`)
        assert.deepEqual([itemFor(await readLine(lineFileOf(data)), id)?.state, itemFor(await readLine(lineFileOf(data)), id)?.head], ['waiting', hex(3)])
      }
    } finally {
      await done()
    }
  }
})

// ---- Round 3 (chat 1, 2026-12-05 20:12): the ask's failed origin read counts; record() on the state path; two pins ----

test("round 3 2026-12-05, 1: an asked-out landing whose origin read keeps failing (after a pc-fault line) is no silent stall: 'none' three times, the loop error at look 4, settled when main is back", async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const [id] = await lined(store, remote, [['b1-lamps', hex(1)]])
    const heads = new Map([['b1-lamps', hex(1)]])
    const clock = { now: NOW + 10 * 60_000 }
    const fails = new Set()
    const runner = runnerOf({ store, data, heads, clock, started: [], calls: [], runs: () => true, lockHolder: () => null, fails })
    assert.equal((await runner.pass()).did, 'started')
    const kept = (await readLine(lineFileOf(data))).items[0]
    clock.now += START_GRACE_MS + 30_000
    assert.equal((await runner.pass()).did, 'gone')
    assert.equal((await store.keeper({ action: 'line-out', id })).ok, true)
    await landLine(data, { at: new Date(clock.now).toISOString(), by: lineBy(kept), branch: 'b1-lamps', head: hex(1), result: 'refused', kind: 'pc-fault', why: 'the main checkout is not clean: x' })
    fails.add('fetch -q origin')
    for (let look = 1; look <= 3; look += 1) {
      const pass = await runner.pass()
      assert.equal(pass.did, 'none', `look ${look}: ${pass.why}`)
      assert.match(pass.why, /asked out, is settled at the next look/)
    }
    const fourth = await runner.pass()
    assert.equal(fourth.did, 'error', fourth.why)
    assert.match(fourth.why, /several looks in a row/)
    assert.equal(itemFor(await readLine(lineFileOf(data)), id)?.state, 'landing', 'the item waits for the answer, the ask kept')
    fails.delete('fetch -q origin')
    assert.equal((await runner.pass()).did, 'returned')
    assert.equal(valueOf(await item(store.dir, id), 'State'), 'refined')
  } finally {
    await done()
  }
})

test('round 3 2026-12-05, 2: three looks without an origin answer after a landing, then the step dropped, then one failed look: the record on the state path started the count again, no loop error', async () => {
  const { store, data, remote, done } = await setUp()
  try {
    const ids = await lined(store, remote, [['b1-lamps', hex(1)], ['b2-lamps', hex(2)]])
    const heads = new Map([['b1-lamps', hex(1)], ['b2-lamps', hex(2)]])
    const clock = { now: NOW + 10 * 60_000 }
    const fails = new Set()
    const runner = runnerOf({ store, data, heads, clock, started: [], calls: [], fails })
    assert.equal((await runner.pass()).did, 'started')
    const kept = (await readLine(lineFileOf(data))).items[0]
    await landLine(data, { at: new Date(clock.now).toISOString(), by: lineBy(kept), branch: 'b1-lamps', head: hex(1), result: 'landed', after: hex(7) })
    heads.delete('b1-lamps')
    fails.add('ls-remote origin refs/heads/main')
    for (let look = 1; look <= 3; look += 1) assert.equal((await runner.pass()).did, 'none', `look ${look}`)
    // Main drops the step meanwhile: the state path records the landing without asking origin, and the count starts again.
    assert.equal((await store.keeper({ action: 'drop', id: ids[0], why: 'no longer wanted' })).ok, true)
    const recorded = await runner.pass()
    assert.equal(recorded.did, 'landed', recorded.why)
    assert.ok(history(await item(store.dir, ids[0])).some(one => /Went live/.test(one) && /dropped while it landed/.test(one)))
    // One failed look after, for the item that waits: no loop error.
    const one = await runner.pass()
    assert.equal(one.did, 'none', one.why)
    assert.match(one.why, /tried again at the next look/)
  } finally {
    await done()
  }
})

test("round 3 2026-12-05, 4: server.mjs wires the runner's lineOn to lineSwitchOf(workDir), the work store's own flow read fresh, and to nothing else", async () => {
  const source = await readFile(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'server.mjs'), 'utf8')
  const wired = source.match(/^\s*lineOn: (.+),\s*$/m)
  assert.ok(wired !== null, 'the runner gets a lineOn')
  assert.equal(wired[1], 'lineSwitchOf(workDir)')
  assert.ok(!/lineIsOn\(store\)/.test(source), "never main()'s history store, which has no flow")
  assert.match(source, /import \{[^}]*\blineSwitchOf\b[^}]*\} from '\.\/src\/work\/api\.mjs'/)
})
