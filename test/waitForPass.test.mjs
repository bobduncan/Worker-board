// B1907: the state's counts of a loop's runs (src/loops.mjs `passes`) and the test helper that waits for one whole pass after a mark
// (test/waitFor.mjs `markPass`, `waitForPass`). A run is counted when it begins, so the wait must go by the run that ENDED ok:
// the real cases are a run that began before the mark and ends after it, a run that fails, and two runs that overlap.
import assert from 'node:assert/strict'
import test from 'node:test'

import { loopRecord } from '../src/loops.mjs'
import { markPass, waitForPass } from './waitFor.mjs'

/** A run of loop `name` that ends when `end()` is called (ok), or `end(new Error(..))`. */
function held(loops, name) {
  let finish
  const gate = new Promise((done, fail) => { finish = error => (error ? fail(error) : done()) })
  const run = loops.run(name, () => gate)
  return { end: finish, run }
}

test('B1907: the passes count a run ended only when it ended, ok only when it did not throw, and a late older run never lowers the newest ok one', async () => {
  const loops = loopRecord({ now: () => 0 })
  assert.deepEqual(loops.passes(), {})
  const first = held(loops, 'look')
  assert.deepEqual(loops.passes().look, { started: 1, ended: 0, okRun: 0, lastOk: null, lastError: null }, 'a run that has begun is started, not ended, not ok')
  const second = held(loops, 'look')
  second.end()
  await second.run
  assert.equal(loops.passes().look.okRun, 2)
  first.end()
  await first.run
  assert.deepEqual([loops.passes().look.started, loops.passes().look.ended, loops.passes().look.okRun], [2, 2, 2], 'run 1 ending after run 2 does not lower okRun')
  const third = held(loops, 'look')
  third.end(new Error('EBUSY: the file'))
  await third.run
  assert.deepEqual([loops.passes().look.started, loops.passes().look.ended, loops.passes().look.okRun, loops.passes().look.lastError], [3, 3, 2, 'EBUSY: the file'], 'a failed run is ended, never ok')
})

test('B1907: pass(name) counts a pass that keeps its own health: ok moves okRun, not ok does not, and no failure is recorded', () => {
  const loops = loopRecord({ now: () => 0 })
  loops.pass('reconcile')(true)
  const quit = loops.pass('reconcile')
  quit(false)
  assert.deepEqual([loops.passes().reconcile.started, loops.passes().reconcile.ended, loops.passes().reconcile.okRun], [2, 2, 1])
  assert.deepEqual(loops.failing(), [])
})

test('B1907: the check of a step (one loop per step) is not in the passes', async () => {
  const loops = loopRecord({ now: () => 0 })
  await loops.run('check:B7', async () => 'ok')
  await loops.run('look', async () => 'ok')
  assert.deepEqual(Object.keys(loops.passes()), ['look'])
})

const stateOf = loops => async () => ({ loops: { passes: loops.passes() } })

test('B1907: waitForPass ends at a run that began after the mark and ended ok, and at none before', async () => {
  const loops = loopRecord({ now: () => 0 })
  await loops.run('look', async () => 'ok')
  const read = stateOf(loops)
  const mark = await markPass(read, 'look')
  assert.deepEqual(mark, [{ loop: 'look', started: 1, since: null }])
  await assert.rejects(waitForPass(read, mark, 250), /Not within 0\.25 s: a run of the loop look that began after the mark ended ok/)
  await loops.run('look', async () => 'ok')
  await waitForPass(read, mark, 250)
})

test('B1907: a run that began before the mark and ends after it does not end the wait, nor does a failed run', async () => {
  const loops = loopRecord({ now: () => 0 })
  const read = stateOf(loops)
  const early = held(loops, 'look')
  const mark = await markPass(read, 'look')
  early.end()
  await early.run
  await assert.rejects(waitForPass(read, mark, 250), /Not within/, 'the run of the mark ended after it, but it began before it')
  const failing = held(loops, 'look')
  failing.end(new Error('the state did not read'))
  await failing.run
  await assert.rejects(waitForPass(read, mark, 250), /last error: the state did not read/, 'the timeout names the loop and its last error')
  await loops.run('look', async () => 'ok')
  await waitForPass(read, mark, 250)
})

test('B1907: a wait on a loop the state does not have fails with the loop named, and starts counting only from the mark', async () => {
  const read = async () => ({ loops: { passes: {} } })
  const mark = await markPass(read, 'reconcile')
  assert.deepEqual(mark, [{ loop: 'reconcile', started: 0, since: null }])
  await assert.rejects(waitForPass(read, mark, 250), /the loop reconcile.*last error: none/)
})

test('B1907: with two loops marked, the wait ends only when each has had its own run after the mark', async () => {
  const loops = loopRecord({ now: () => 0 })
  const read = stateOf(loops)
  await loops.run('look', async () => 'ok')
  await loops.run('reconcile', async () => 'ok')
  const marks = await markPass(read, 'look', 'reconcile')
  await loops.run('look', async () => 'ok')
  await assert.rejects(waitForPass(read, marks, 250), /the loop reconcile/)
  await loops.run('reconcile', async () => 'ok')
  await waitForPass(read, marks, 250)
})

test('B1907: a restart between the mark and the wait (another process) counts any ok run of the new one, and the same process still needs a run after the mark', async () => {
  const old = loopRecord({ now: () => 0 })
  for (let run = 0; run < 5; run += 1) await old.run('look', async () => 'ok')
  const marks = await markPass(async () => ({ loops: { passes: old.passes(), since: 1000 } }), 'look')
  assert.deepEqual(marks, [{ loop: 'look', started: 5, since: 1000 }])
  const fresh = loopRecord({ now: () => 0 })
  const readFresh = async () => ({ loops: { passes: fresh.passes(), since: 2000 } })
  await assert.rejects(waitForPass(readFresh, marks, 250), /Not within/, 'the new process has had no run yet')
  await fresh.run('look', async () => 'ok')
  await waitForPass(readFresh, marks, 250)
  const readSame = async () => ({ loops: { passes: fresh.passes(), since: 1000 } })
  await assert.rejects(waitForPass(readSame, marks, 250), /Not within/, 'the same process with 1 run (the mark says 5) is no run after the mark')
})
