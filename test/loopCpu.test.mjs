// B1674: the measure of the loop's own work (test/loopCpu.mjs): work in the loop counts, waiting does not. No check here goes by the
// clock: the work is as long as its own CPU time says, so a busy PC changes nothing.

import assert from 'node:assert/strict'
import { setImmediate as nextTurn, setTimeout as pause } from 'node:timers/promises'
import test from 'node:test'

import { loopCpu, turnCpu } from './loopCpu.mjs'

/** Windows counts CPU time in steps of about 16 ms: a reading may be this much off. */
const STEPS_MS = 50

/** Works on this thread until it used `ms` of CPU time. */
function work(ms) {
  for (const from = process.threadCpuUsage(); ;) {
    const { user, system } = process.threadCpuUsage(from)
    if ((user + system) / 1000 >= ms) return
  }
}

/** Holds this thread `ms` without any work (it sleeps). */
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

test('B1674: loopCpu counts the work of the loop, over several turns, and gives the answer', async () => {
  const { answer, cpuMs } = await loopCpu(async () => {
    work(200)
    await nextTurn()
    work(200)
    return 'done'
  })
  assert.equal(answer, 'done')
  assert.ok(cpuMs >= 400 - STEPS_MS, `only ${cpuMs} ms of 400 ms of work were counted`)
})

test('B1674: waiting does not count, for a timer or asleep, in loopCpu nor in turnCpu', async () => {
  const wait = async () => {
    await pause(500)
    sleep(500)
  }
  const { cpuMs } = await loopCpu(wait)
  assert.ok(cpuMs < 250, `1 s of waiting was counted as ${cpuMs} ms of work`)
  const { turnMs } = await turnCpu(wait)
  assert.ok(turnMs < 250, `1 s of waiting was counted as ${turnMs} ms of work in one turn`)
})

test('B1674: turnCpu gives the most work of one turn: work of several turns is not added up, also the last turn counts', async () => {
  const several = await turnCpu(async () => {
    for (let turn = 0; turn < 6; turn += 1) {
      work(100)
      // Two turns on: the reading at the setImmediate in between ends the turn.
      await nextTurn()
      await nextTurn()
    }
    return 'done'
  })
  assert.equal(several.answer, 'done')
  assert.ok(several.turnMs >= 100 - STEPS_MS && several.turnMs < 400, `six turns of 100 ms read as ${several.turnMs} ms in one`)
  const last = await turnCpu(async () => {
    await nextTurn()
    work(600)
  })
  assert.ok(last.turnMs >= 600 - STEPS_MS, `a last turn of 600 ms read as ${last.turnMs} ms`)
})

test('B1674: an error of the run is the measure\'s, and its turns end', async () => {
  await assert.rejects(turnCpu(async () => { throw new Error('the run broke') }), /the run broke/)
  await assert.rejects(loopCpu(async () => { throw new Error('the run broke') }), /the run broke/)
})
