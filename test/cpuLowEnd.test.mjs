// A test run that is going when Low ends (chat 4's find, chat 1's word, 2026-11-30): Full's restore passes gave its whole tree Normal
// priority on ALL cores, the person's too, because a heavy run sets its fence itself and only at its start (S5). Now it gets back what
// its own Full fence gives; everything else gets what it got before. The person: more test runs at once only if it never lags.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { cpuLimiter, FULL_FENCE_MS, heavyTrees, RESTORE_PASSES } from '../src/cpu.mjs'
import { FENCE_PRIORITY } from '../tools/one-at-a-time.mjs'

const A = 'aaaaaaaa-1111-2222-3333-444444444444'
const ALL = String(0xFFFFFF)
/** A heavy run's own fence (the work cores), what helpers get (the work cores without Low's), and Low's cores. */
const WORK = String(0xFFFFF0)
const HELPERS = String(0x3FFFF0)
const LOW = String(0xC00000)
const CLASS = { Idle: 4, BelowNormal: 6, Normal: 8 }
const NAME = Object.fromEntries(Object.entries(CLASS).map(([name, base]) => [base, name]))
const PROJECT = 'D:\\Projects\\game'

const chat = { pid: 200, parent: 100, name: 'claude.exe', commandLine: `D:\\Apps\\claude-code\\2.1.0\\claude.exe --output-format stream-json --resume=${A}`, priority: CLASS.Normal, created: 20 }
const helper = { pid: 290, parent: 200, name: 'node.exe', commandLine: 'node build.mjs', priority: CLASS.Normal, created: 29 }
const board = { pid: 400, parent: 1, name: 'node.exe', commandLine: 'node server.mjs', priority: CLASS.Normal, created: 40 }
const game = { pid: 500, parent: 1, name: 'game.exe', commandLine: null, priority: CLASS.Normal, created: 50 }

/**
 * Run `n` as Windows has it in Full: the chat's shell, the launcher (Normal, it fenced its own cores), the command's shell, node --test
 * and a test file (below normal, on the work cores), and a run the test file started in turn (a launcher under the run).
 */
function runTree(n, parent = chat.pid) {
  const at = 1000 * n
  const line = (offset, name, commandLine, priority, under = offset - 1) => ({ pid: at + offset, parent: under === 0 ? parent : at + under, name, commandLine, priority, created: at + offset })
  return [
    { ...line(1, 'bash.exe', null, CLASS.Normal, 0), mask: HELPERS },
    { ...line(2, 'node.exe', `node D:/Projects/game/tools/one-at-a-time.mjs test -- node tools/test.mjs`, CLASS.Normal), mask: WORK },
    { ...line(3, 'cmd.exe', 'cmd /d /s /c "node tools/test.mjs"', CLASS.BelowNormal), mask: WORK },
    { ...line(4, 'node.exe', 'node --test a.test.mjs', CLASS.BelowNormal), mask: WORK },
    { ...line(5, 'node.exe', 'node a.test.mjs', CLASS.BelowNormal), mask: WORK },
    { ...line(6, 'node.exe', 'node tools/one-at-a-time.mjs inner -- node b.mjs', CLASS.BelowNormal), mask: WORK },
  ]
}
const treeOf = (view, n) => [1, 2, 3, 4, 5, 6].map(offset => view(1000 * n + offset))
/** What each process of a run has in Full, also once Low has ended (the chat's shell is no part of the run). */
const FULL_TREE = [[HELPERS, 'Normal', false], [WORK, 'Normal', false], ...Array(4).fill([WORK, 'BelowNormal', false])]
const LOW_TREE = Array(6).fill([LOW, 'Idle', true])

/** A fake Windows: each process's priority, cores and efficiency mode, set as Windows would. `refuse`: pids the next call cannot set. */
function fake(list) {
  const state = new Map(list.map(one => [one.pid, { mask: ALL, eco: false, ...one }]))
  const world = {
    state,
    refuse: new Set(),
    sets: [],
    view: pid => { const one = state.get(pid); return [one.mask, NAME[one.priority], one.eco] },
    /** A process born now, with what its parent has. */
    born(one) {
      const from = state.get(one.parent)
      state.set(one.pid, { eco: from.eco, mask: from.mask, priority: from.priority, ...one })
    },
    processes: {
      list: async () => [...state.values()].map(({ mask: _mask, eco: _eco, ...one }) => ({ ...one })),
      masks: async pids => new Map(pids.filter(pid => state.has(pid)).map(pid => [pid, state.get(pid).mask])),
      set: async changes => {
        world.sets.push(changes)
        const done = []
        for (const change of changes) {
          const one = state.get(change.pid)
          if (!one || world.refuse.has(change.pid)) continue
          if (change.priority) one.priority = CLASS[change.priority]
          one.mask = change.affinity
          one.eco = change.eco === true
          done.push(change.pid)
        }
        return done
      },
    },
  }
  return world
}

async function world(t, list, { level = 'full', heavy = WORK, fence = HELPERS, more = {} } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'cpu-low-end-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  const windows = fake(list)
  const clock = { now: 1_000_000 }
  /** The limiter of a board that starts now; a second one is the board after a restart (it reads the kept level). */
  const boardStarts = () => cpuLimiter({
    file: join(dir, 'cpu.json'), fallback: level, platform: 'win32', cores: 24, sessions: async () => [A], processes: windows.processes, now: () => clock.now,
    spare: [board.pid], fence: () => fence, heavyFence: () => heavy, project: PROJECT, ...more,
  })
  /** The passes after a switch, and one more of Full's own. */
  const passes = async cpu => {
    for (let n = 0; n < RESTORE_PASSES + 1; n += 1) {
      clock.now += FULL_FENCE_MS
      await cpu.apply()
    }
  }
  return { windows, clock, boardStarts, passes, view: windows.view }
}

for (const count of [1, 2, 3]) {
  test(`${count} test run${count === 1 ? '' : 's'} going when Low starts and ends: all in Low's limits, then each back to its own Full fence, never on the person's cores; all else as before`, async t => {
    const numbers = [1, 2, 3].slice(0, count)
    const { windows, boardStarts, passes, view } = await world(t, [chat, helper, board, game, ...numbers.flatMap(n => runTree(n))])
    const cpu = boardStarts()
    await passes(cpu)
    for (const n of numbers) assert.deepEqual(treeOf(view, n), FULL_TREE, `run ${n} in Full: left to its own fence`)
    await cpu.set('low')
    for (const n of numbers) assert.deepEqual(treeOf(view, n), LOW_TREE, `run ${n} in Low`)
    assert.deepEqual(view(chat.pid), [ALL, 'BelowNormal', false])
    const before = windows.sets.length
    await cpu.set('full')
    for (const n of numbers) assert.deepEqual(treeOf(view, n), FULL_TREE, `run ${n}, the pass at once`)
    await passes(cpu)
    for (const n of numbers) assert.deepEqual(treeOf(view, n), FULL_TREE, `run ${n}, every pass after`)
    const runs = new Set(numbers.flatMap(n => [2, 3, 4, 5, 6].map(offset => 1000 * n + offset)))
    for (const change of windows.sets.slice(before).flat().filter(one => runs.has(one.pid))) assert.equal(change.affinity, WORK, `${change.pid} is never given the person's cores, not for one pass`)
    assert.deepEqual([view(chat.pid), view(helper.pid), view(board.pid), view(game.pid)], [[ALL, 'Normal', false], [HELPERS, 'Normal', false], [ALL, 'Normal', false], [ALL, 'Normal', false]])
  })
}

for (const count of [1, 3]) {
  for (const ends of ['stays on', 'is switched off during the passes', 'reaches its until time during the passes']) {
    test(`Away from Low with ${count} test run${count === 1 ? '' : 's'} going gives each its own Full fence, as Full does, also when Away ${ends}; Low ends Away and limits them all again`, async t => {
      const numbers = [1, 2, 3].slice(0, count)
      const { windows, clock, boardStarts, passes, view } = await world(t, [chat, helper, board, game, ...numbers.flatMap(n => runTree(n))], { more: { awayHere: true } })
      const cpu = boardStarts()
      await passes(cpu)
      await cpu.set('low')
      for (const n of numbers) assert.deepEqual(treeOf(view, n), LOW_TREE, `run ${n} in Low`)
      const before = windows.sets.length
      const until = ends.startsWith('reaches') ? clock.now + FULL_FENCE_MS : null
      assert.equal((await cpu.away({ on: true, until })).ok, true)
      assert.deepEqual([cpu.view().level, cpu.view().away !== null], ['full', true])
      for (const n of numbers) assert.deepEqual(treeOf(view, n), FULL_TREE, `run ${n}, the pass at once`)
      if (ends.startsWith('is switched off')) assert.equal((await cpu.away({ on: false })).ok, true)
      await passes(cpu)
      assert.deepEqual([cpu.view().level, cpu.view().away !== null], ['full', ends === 'stays on'])
      for (const n of numbers) assert.deepEqual(treeOf(view, n), FULL_TREE, `run ${n}, every pass after`)
      const runs = new Set(numbers.flatMap(n => [2, 3, 4, 5, 6].map(offset => 1000 * n + offset)))
      for (const change of windows.sets.slice(before).flat().filter(one => runs.has(one.pid))) assert.equal(change.affinity, WORK, `${change.pid} is never given the person's cores, not for one pass`)
      assert.deepEqual([view(chat.pid), view(helper.pid), view(board.pid), view(game.pid)], [[ALL, 'Normal', false], [HELPERS, 'Normal', false], [ALL, 'Normal', false], [ALL, 'Normal', false]])
      await cpu.set('low')
      assert.equal(cpu.view().away, null)
      for (const n of numbers) assert.deepEqual(treeOf(view, n), LOW_TREE, `run ${n} in Low again`)
    })
  }
}

test('a test run that started in Low (its own fence put it at Idle on Low\'s cores) gets the Full fence when Low ends', async t => {
  const { windows, boardStarts, passes, view } = await world(t, [chat, board], { level: 'low' })
  const cpu = boardStarts()
  await cpu.apply()
  for (const one of runTree(1)) windows.state.set(one.pid, { ...one, mask: LOW, priority: CLASS.Idle, eco: false })
  await cpu.apply()
  assert.deepEqual(treeOf(view, 1), LOW_TREE)
  await cpu.set('full')
  await passes(cpu)
  assert.deepEqual(treeOf(view, 1), FULL_TREE)
})

test('the board restarts while Low is on: the new board gives the run its Full fence when Low ends, with nothing in memory', async t => {
  const { boardStarts, passes, view } = await world(t, [chat, helper, board, ...runTree(1), ...runTree(2)])
  await boardStarts().set('low')
  const cpu = boardStarts()
  await cpu.apply()
  assert.deepEqual([treeOf(view, 1), treeOf(view, 2)], [LOW_TREE, LOW_TREE])
  await cpu.set('full')
  await passes(cpu)
  assert.deepEqual([treeOf(view, 1), treeOf(view, 2)], [FULL_TREE, FULL_TREE])
  assert.deepEqual(view(helper.pid), [HELPERS, 'Normal', false])
})

test('a run that starts in Full during the restore passes keeps what it set itself; a file born at Low\'s level while a pass runs, and one Windows refused, come with a later pass', async t => {
  const { windows, clock, boardStarts, passes, view } = await world(t, [chat, board, ...runTree(1)])
  const cpu = boardStarts()
  await cpu.set('low')
  windows.refuse.add(1004)
  await cpu.set('full')
  assert.deepEqual(view(1004), [LOW, 'Idle', true], 'refused')
  windows.refuse.clear()
  // Started by the refused one, so it has Low's priority and cores.
  windows.born({ pid: 1007, parent: 1004, name: 'node.exe', commandLine: 'node c.test.mjs', created: 1007 })
  // A new run, and a file of it that its test put on two cores itself.
  for (const one of runTree(2)) windows.state.set(one.pid, { eco: false, ...one })
  windows.state.get(2005).mask = '48'
  clock.now += 1000
  await cpu.apply()
  assert.deepEqual([view(1004), view(1007)], [[WORK, 'BelowNormal', false], [WORK, 'BelowNormal', false]])
  assert.deepEqual(view(2005), ['48', 'BelowNormal', false], 'never touched')
  await passes(cpu)
  assert.deepEqual([view(2002), view(2004), view(2005)], [[WORK, 'Normal', false], [WORK, 'BelowNormal', false], ['48', 'BelowNormal', false]])
})

test('a test run whose starter is gone (outside every chat\'s tree) that Low limited gets its Full fence too; another such helper gets Normal on all cores as before', async t => {
  const [, ...alone] = runTree(1, 9999)
  const left = { pid: 700, parent: 9999, name: 'node.exe', commandLine: 'node watch.mjs', priority: CLASS.Idle, created: 700, mask: LOW, eco: true }
  // Low left them behind: at Idle on its cores, with a starter that is gone.
  const { boardStarts, passes, view } = await world(t, [chat, board, left, ...alone.map(one => ({ ...one, priority: CLASS.Idle, mask: LOW, eco: true }))], { level: 'low' })
  const cpu = boardStarts()
  await cpu.set('full')
  await passes(cpu)
  assert.deepEqual([2, 3, 4, 5, 6].map(offset => view(1000 + offset)), FULL_TREE.slice(1))
  assert.deepEqual(view(left.pid), [ALL, 'Normal', false])
})

test('F87 beside it: a test run the board adopted (its shell and its chat\'s tree are gone) is left to its own fence in Full, is in Low\'s limits, and gets its own fence back, never all cores, not for one pass; another adopted helper gets the helper cores', async t => {
  const [, ...run] = runTree(1, 9999)
  const adopted = { pid: 710, parent: 9999, name: 'node.exe', commandLine: 'node D:/Projects/game/tools/watch.mjs', priority: CLASS.Normal, created: 710 }
  const { windows, boardStarts, passes, view } = await world(t, [chat, board, game, adopted, ...run])
  const tree = () => [2, 3, 4, 5, 6].map(offset => view(1000 + offset))
  const cpu = boardStarts()
  await passes(cpu)
  assert.deepEqual([tree(), view(adopted.pid)], [FULL_TREE.slice(1), [HELPERS, 'Normal', false]])
  await cpu.set('low')
  assert.deepEqual([tree(), view(adopted.pid)], [LOW_TREE.slice(1), [LOW, 'Idle', true]])
  const before = windows.sets.length
  await cpu.set('full')
  await passes(cpu)
  assert.deepEqual([tree(), view(adopted.pid), view(game.pid)], [FULL_TREE.slice(1), [HELPERS, 'Normal', false], [ALL, 'Normal', false]])
  const pids = new Set([2, 3, 4, 5, 6].map(offset => 1000 + offset))
  assert.deepEqual([...new Set(windows.sets.slice(before).flat().filter(one => pids.has(one.pid)).map(one => one.affinity))], [WORK])
})

test('without a core map there is no fence to give back: a run gets what it got before, Normal on all cores', async t => {
  const { boardStarts, passes, view } = await world(t, [chat, board, ...runTree(1)], { heavy: null, fence: null })
  const cpu = boardStarts()
  await cpu.set('low')
  await cpu.set('full')
  await passes(cpu)
  assert.deepEqual(treeOf(view, 1), Array(6).fill([ALL, 'Normal', false]))
})

test('heavyTrees: a launcher, all it started however deep (a launcher under it too), and no process whose parent\'s number was given out again', () => {
  const list = [chat, helper, ...runTree(1), { pid: 800, parent: 1004, name: 'node.exe', commandLine: 'node older.mjs', priority: CLASS.Normal, created: 5 }]
  assert.deepEqual([...heavyTrees(list)].sort((a, b) => a[0] - b[0]), [[1002, 'run'], [1003, 'under'], [1004, 'under'], [1005, 'under'], [1006, 'under']])
  // A ring of parents (numbers given out again) ends.
  assert.equal(heavyTrees([{ ...helper, pid: 1, parent: 2 }, { ...helper, pid: 2, parent: 1 }]).size, 0)
})

test('the server gives the limiter the cores of a heavy run\'s own fence, and the priority is the one that fence starts its command at', async () => {
  const server = await readFile(new URL('../server.mjs', import.meta.url), 'utf8')
  assert.match(server, /heavyFence: \(\) => heavyMask,/)
  assert.match(server, /heavyMask = masks === null \? null : BigInt\.asIntN\(64, masks\.work\)\.toString\(\)/)
  assert.equal(FENCE_PRIORITY.full, FULL_TREE[2][1])
})
