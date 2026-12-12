// B1726: the wait before a planned restart or a shutdown, played with made-up time: each kind of open work alone and all
// together, the 30 s, the page's notice, the flushes and the log lines.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

import { REST_LIMIT_MS, countedLater, guardLine, namedCut, guardedRun, leavingNoticeMs, nameList, openWork, restLine, waitedWork } from '../src/boardSelf.mjs'
import { restBeforeEnd, restWork } from '../src/loops.mjs'

/** A made-up clock: `sleep` moves on only when nothing else can. */
function world() {
  let now = 0
  const timers = []
  const at = (ms, work) => timers.push({ at: now + Math.max(1, ms), work })
  return {
    now: () => now,
    at,
    sleep: ms => new Promise(done => at(ms, done)),
    async play(promise) {
      let isDone = false
      let result
      promise.then(value => { isDone = true; result = value })
      for (;;) {
        for (let n = 0; n < 40; n += 1) await null
        if (isDone) return result
        assert.ok(timers.length > 0, 'the wait ended')
        timers.sort((a, b) => a.at - b.at)
        const next = timers.shift()
        now = next.at
        assert.ok(now < 200_000, 'the wait ends in time')
        next.work()
      }
    },
  }
}

/** A world with an open list: `start(name, ms, then)` opens a name for `ms`. */
function board() {
  const w = world()
  const open = openWork()
  w.start = (name, ms, then = () => {}) => {
    const end = open.begin(name)
    if (ms !== Infinity) w.at(ms, () => { end(); then() })
  }
  w.open = open
  return w
}

/** The wait as the server runs it: ends at `result.end`. */
async function rest(w, { flush = async () => {}, refresh = 10, pending = () => w.open.names(), before } = {}) {
  const found = await w.play(restBeforeEnd({ pending, flush, before, from: 0, notBefore: leavingNoticeMs(refresh), limitMs: REST_LIMIT_MS, now: w.now, sleep: w.sleep }))
  return { ...found, end: w.now() }
}

test('nothing open: the board ends when the page\'s notice is over, as before, and says nothing was open', async () => {
  const w = board()
  const done = await rest(w)
  assert.equal(done.end, 11_000)
  assert.deepEqual([done.waited, done.cut, done.ms], [[], [], 0])
  assert.equal(restLine({ lead: 'Restart', ...done }), 'Restart: nothing was open.')
  assert.equal(leavingNoticeMs(10), 11_000)
  assert.equal(leavingNoticeMs(undefined), 31_000, 'the default refresh is 30 s')
  assert.equal(leavingNoticeMs(0), 1_000, 'a refresh of 0 still gives the second')
})

test('a run of 14 s is waited for, and the line says how long', async () => {
  const w = board()
  w.start('the guard after the check of B12', 14_000)
  const done = await rest(w)
  assert.equal(done.end, 14_000)
  assert.deepEqual(done.cut, [])
  assert.equal(restLine({ lead: 'Restart', ...done }), 'Restart: waited 14.0 s for the guard after the check of B12; nothing cut.')
})

test('it asks anew: a call that starts a run, and a run that keeps a word, are both waited for', async () => {
  for (const [first, second, end] of [[9_000, 9_000, 18_000], [8_000, 9_000, 17_000]]) {
    const w = board()
    w.start('the call /api/work', first, () => w.start('words not on file yet', second))
    const done = await rest(w)
    assert.equal(done.end, end)
    assert.deepEqual(done.cut, [])
    assert.deepEqual(done.waited, ['the call /api/work', 'words not on file yet'])
  }
})

test('a call that starts while only the page\'s notice runs is waited for', async () => {
  const w = board()
  w.at(10_500, () => w.start('the call /api/goals', 3_000))
  const done = await rest(w)
  assert.equal(done.end, 13_500)
  assert.deepEqual(done.cut, [])
})

test('30 s at most: just before is waited for, just after and a run that never ends are cut', async () => {
  const before = board()
  before.start('a', 29_900)
  assert.deepEqual([(await rest(before)).end, before.now()], [29_900, 29_900])
  for (const ms of [30_100, 45_000, Infinity]) {
    const w = board()
    w.start('the guard after the answer to Q4', ms)
    const done = await rest(w)
    assert.equal(done.end, 30_000)
    assert.deepEqual(done.cut, ['the guard after the answer to Q4'])
    assert.equal(restLine({ lead: 'Shut down', ...done }), 'Shut down: waited 30.0 s for the guard after the answer to Q4; cut: the guard after the answer to Q4.')
  }
})

test('a page\'s notice longer than 30 s still decides the end', async () => {
  const w = board()
  const done = await rest(w, { refresh: 60 })
  assert.equal(done.end, 61_000)
})

test('the flushes come after the wait, and what starts during a flush is waited for and flushed again', async () => {
  const w = board()
  const seen = []
  w.start('a', 15_000)
  let isFirst = true
  const done = await rest(w, {
    flush: async () => {
      seen.push([w.now(), w.open.names().length])
      if (isFirst) {
        isFirst = false
        w.start('the call /api/say', 2_000)
      }
    },
  })
  assert.deepEqual(seen, [[15_000, 0], [17_000, 0]])
  assert.equal(done.end, 17_000)
  assert.deepEqual(done.waited, ['a', 'the call /api/say'])
  assert.deepEqual(done.cut, [])
})

test('past the 30 s, what starts during the flush is cut and named, not waited for', async () => {
  const w = board()
  w.start('a', Infinity)
  const done = await rest(w, { flush: async () => w.start('the call /api/say', 1_000) })
  assert.equal(done.end, 30_000)
  assert.deepEqual(done.cut, ['a', 'the call /api/say'])
})

test('restWork: an ended work is not waited for again, and its time is not the notice', async () => {
  const w = board()
  w.start('a', 5_000)
  const done = await w.play(restWork({ pending: () => w.open.names(), from: 0, notBefore: 11_000, limitMs: 30_000, now: w.now, sleep: w.sleep }))
  assert.deepEqual([done.ms, done.cut, w.now()], [5_000, [], 11_000])
})

test('every kind of open work is named: the pass, each check, calls and runs, and kept words, asked to be written once a second', () => {
  const open = openWork()
  const w = { now: 0, pass: false, checks: [], kept: 0, writes: 0 }
  const pending = waitedWork({ isReconciling: () => w.pass, checks: () => w.checks, open, keptCount: () => w.kept, writeKept: () => { w.writes += 1 }, now: () => w.now })
  assert.deepEqual(pending(), [])
  w.pass = true
  assert.deepEqual(pending(), ['the reconciler\'s pass'])
  w.pass = false
  w.checks = ['B12', 'B13']
  assert.deepEqual(pending(), ['the check of B12', 'the check of B13'])
  w.checks = []
  const end = open.begin('the call /api/work')
  assert.deepEqual(pending(), ['the call /api/work'])
  end()
  assert.deepEqual(pending(), [])
  w.kept = 2
  for (const at of [0, 100, 999, 1_000, 1_100, 2_000]) {
    w.now = at
    assert.deepEqual(pending(), ['words not on file yet'])
  }
  assert.equal(w.writes, 3)
})

test('at most ten names, then how many more', () => {
  const names = Array.from({ length: 11 }, (_, n) => `n${n + 1}`)
  assert.equal(nameList(names), 'n1, n2, n3, n4, n5, n6, n7, n8, n9, n10 and 1 more')
  assert.equal(nameList(names.slice(0, 10)), 'n1, n2, n3, n4, n5, n6, n7, n8, n9, n10')
  assert.equal(nameList(['a', 'a']), 'a')
})

test('a guard run that fails or is not done writes its line, with the check or answer and the goal', async () => {
  const lines = []
  const run = (goalOf, guard) => guardedRun({ what: 'the check of B12', id: 'B12', goalOf, guard, log: line => lines.push(line), afterMs: 120_000 })
  await assert.rejects(run(async () => 'G3', async () => { throw new Error('no read\nmore') }).run(), /no read/)
  await assert.rejects(run(async () => { throw new Error('gone') }, async () => {}).run())
  const fine = run(async () => 'G3', async () => {})
  await fine.run()
  fine.late()
  assert.deepEqual(lines, [
    'The goal guard after the check of B12 (goal G3) failed: no read',
    'The goal guard after the check of B12 failed: gone',
    'The goal guard after the check of B12 (goal G3) is not done after 2 min',
  ])
  assert.equal(guardLine({ what: 'the answer to Q3', goal: null, why: 'failed: x' }), 'The goal guard after the answer to Q3 failed: x')
})

test('the server hands each kind of open work to the wait: the pass, the checks, the calls and the runs', async () => {
  const server = (await readFile(new URL('../server.mjs', import.meta.url), 'utf8')).replaceAll('\r\n', '\n')
  assert.match(server, /isReconciling: \(\) => reconciling !== null, checks: \(\) => \[\.\.\.runningChecks\.keys\(\)\], open: restOpen, now: clock,\n/)
  assert.match(server, /keptCount: \(\) => store\.keptCount\(\), writeKept: \(\) => runLater\('kept-words', \(\) => store\.writeKept\(\)\),/)
  assert.match(server, /openCall: name => restOpen\.begin\(name\),/)
  // The shutdown's look starts after its own call's answer, so it does not wait for that call.
  assert.match(server, /setImmediate\(\(\) => void shutdownLook\(\)\)/)
  assert.match(server, /const ended = restOpen\.begin\(what\)/)
  assert.match(server, /pending: pendingWork, before, from: leaving\.at, notBefore: leavingNoticeMs\(config\.refreshSeconds\), limitMs: REST_LIMIT_MS, now: clock,/)
  assert.match(server, /cut: namedCut\(rest\.cut, store\.keptTo\(\)\)/)
  assert.match(server, /const runLater = countedLater\(runLaterOf\(loops\), restOpen\)/)
  assert.match(server, /const lookAtAssets = [^\n]*\n[^\n]*\n\s+if \(isClosing \|\| assetsQueue === null/, 'a closing board starts no asset try')
})

test('a shutdown\'s before: started as the board decides to leave, once, ended before the first flush, also when the wait is cut', async () => {
  for (const [ms, open, end] of [[6_000, 0, 11_000], [14_000, 0, 14_000], [5_000, Infinity, 30_000]]) {
    const w = board()
    const seen = []
    let isEnded = false
    if (open) w.start('a', open)
    const done = await rest(w, {
      before: () => { seen.push(['before', w.now()]); return w.sleep(ms).then(() => { isEnded = true }) },
      flush: async () => { seen.push(['flush', isEnded]) },
    })
    assert.deepEqual(seen, [['before', 0], ['flush', true]])
    assert.equal(done.end, end)
  }
})

test('the cut kept words say how many and whom they were for, with no text', () => {
  assert.deepEqual(namedCut(['a', 'words not on file yet'], ['Main', 'Digger', 'Main']), ['a', '3 words not on file yet (to Main, to Digger)'])
  assert.deepEqual(namedCut(['words not on file yet'], []), ['words not on file yet'])
})

test('a run nobody awaits is named until it ends, also when it fails; the kept words\' write is not named', async () => {
  const open = openWork()
  const ran = []
  const later = countedLater((name, run) => { ran.push(run().catch(() => 'failed')) }, open)
  let release
  later('golive-line', () => new Promise(done => { release = done }))
  later('guard', async () => { throw new Error('no') })
  later('kept-words', () => new Promise(() => {}))
  assert.deepEqual(open.names(), ['the golive-line run', 'the guard run'])
  await new Promise(done => setImmediate(done))
  release()
  await ran[0]
  await ran[1]
  assert.deepEqual(open.names(), [])
})
