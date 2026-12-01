// B1674: what a test's own loop works, without the clock. A test that judges "the loop was held" by the clock (a late timer, a
// wall-time limit) fails on a busy PC, where a free loop that gets no CPU looks exactly like a held one. The CPU time of the loop's
// own thread (process.threadCpuUsage) counts the work alone: time the thread waits, for a file, a timer or the CPU, is not in it.
// Two limits of the measure: Windows counts CPU time in steps of about 16 ms, so a limit stands well above the right code's
// most and well below the fault's least, both measured beside a go-live's other tests; and a loop that only waits (a sleep, a
// wait on another thread) uses no CPU, so it needs another proof.

const usedMs = from => {
  const { user, system } = process.threadCpuUsage(from)
  return (user + system) / 1000
}

/** The answer of `run`, and the CPU time (ms) the loop's thread used until it came: `{ answer, cpuMs }`. */
export async function loopCpu(run) {
  const from = process.threadCpuUsage()
  const answer = await run()
  return { answer, cpuMs: Math.round(usedMs(from)) }
}

/**
 * The answer of `run`, and the most CPU time (ms) the loop's thread used in one turn of the loop meanwhile: `{ answer, turnMs }`.
 * In one turn nothing else is answered, so this is how long the loop would be held on a free PC. Read at each setImmediate, so the
 * loop turns without a rest while `run` runs: its CPU time as a whole says nothing here.
 */
export async function turnCpu(run) {
  let from = process.threadCpuUsage()
  let turnMs = 0
  let isOn = true
  const look = () => {
    turnMs = Math.max(turnMs, usedMs(from))
    from = process.threadCpuUsage()
  }
  const turn = () => {
    if (!isOn) return
    look()
    setImmediate(turn)
  }
  setImmediate(turn)
  try {
    const answer = await run()
    look()
    return { answer, turnMs: Math.round(turnMs) }
  } finally {
    isOn = false
  }
}
