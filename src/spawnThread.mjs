// B1603 (X93, the sync job): child processes started from a thread of their own, never from the event loop. On Windows the start
// of a child (git, PowerShell) blocks the loop that makes it until the child is made: 0.4-1.7 s per git start on this PC (10 starts
// from the loop: its longest gap 1012 ms; the same 10 from a worker thread: 17 ms). The Supervisor's sync made about 15 git starts and
// one PowerShell listing every 3 minutes, several at once in one Promise.all, and held the board's loop 2-4 s at each run (B1579's
// proof hour: all four stalls over 1 s with sync). Here one worker thread makes the children and hands back what they wrote; the loop
// pays a message each way. The thread's code is this module's `runChild`, handed to it as text (`eval`), so a landing that put newer
// code in the board's folder never loads into a running board (as the state thread's `mayStart` keeps it).
// The fallback: when no thread can start, or it ended MOST_FAILURES times in a row, the children are made on the loop as before, and
// each start's time on the loop is told to `block` (the rebuild marks), so a stall it makes still names its holder. A child the
// thread held when it ended answers as one that failed (`error` names it): its caller reads it as git or PowerShell not answering.
// One rule, one place (chat 1's condition): `runChild` is how folders.mjs `gitRunner`, cpu.mjs `powershell` and the carry commands'
// git (src/carry/git.mjs `gitRunner`, F156) start their children (always windowsHide: no console window pops up), wherever it runs:
// here in the children's thread (sync), and in-process as `runHere` (without a thread: the state thread's git reads, which already run
// off the loop in the state thread, the carry commands, and the board's other looks through those). Other git and PowerShell
// starters keep their own code (DESIGN.md, "The Supervisor's sync off the loop", lists them). Chat 1's review: the thread starts one child per turn of its loop (`queueOf`), so a batch of 15 starts no longer eats the
// first ones' time limits (measured: 14 of 16 reads answered within their limit, against 4 of 16 with all started at once).

import { spawn } from 'node:child_process'
import { setPriority } from 'node:os'
import { performance } from 'node:perf_hooks'
import { Worker } from 'node:worker_threads'

/** After this many ends of the thread in a row (no answer between), every child is made on the loop. */
export const MOST_FAILURES = 3
/** A child's output is cut off past this (execFile's own default is 1 MB; git's listings here are smaller). */
export const MAX_BUFFER = 4 * 1024 * 1024

/**
 * One child, from start to end: `job` `{ file, args, input, timeoutMs, maxBuffer, priority }`, `tools` `{ spawn, setPriority }`,
 * `reply(answer)` called once with `{ code, stdout, stderr, error }` (`error` null, 'timeout', 'maxBuffer' or the start's error).
 * SELF-CONTAINED: it is the thread's code as text too (`Function.prototype.toString`), so it reads nothing from this module.
 * Answers how long the start itself took (ms), for the fallback's marks.
 */
export function runChild(job, tools, reply) {
  const at = tools.clock()
  let child
  try {
    // F156 (carry): a job may name its folder and its whole environment (tools/carry.mjs's git); without them, as before.
    child = tools.spawn(job.file, job.args, { windowsHide: true, stdio: [typeof job.input === 'string' ? 'pipe' : 'ignore', 'pipe', 'pipe'], ...(typeof job.cwd === 'string' ? { cwd: job.cwd } : {}), ...(job.env !== null && typeof job.env === 'object' ? { env: job.env } : {}) })
  } catch (error) {
    reply({ code: null, stdout: '', stderr: '', error: String(error?.message ?? error) })
    return tools.clock() - at
  }
  const started = tools.clock() - at
  // A board at Low runs at Idle and its child starts at Idle too: the child gets the priority asked for at once (cpu.mjs powershell).
  if (Number.isInteger(job.priority)) {
    try {
      tools.setPriority(child.pid, job.priority)
    } catch {
      // Already gone, or not allowed.
    }
  }
  let out = ''
  let err = ''
  let error = null
  let done = false
  let grace = null
  const finish = code => {
    if (done) return
    done = true
    clearTimeout(timer)
    clearTimeout(grace)
    // The verifier: a child killed for its time or output lets go of its pipes, which a grandchild may still hold open.
    if (error !== null) for (const pipe of [child.stdout, child.stderr]) pipe?.destroy()
    reply({ code, stdout: out, stderr: err, error })
  }
  // Review lens 1: a child killed for its time or its output answers even when a grandchild keeps its pipes open (Git for Windows'
  // cmd\git.exe is a launcher: killed, its git.exe may hold stdout, and 'close' never comes): at its exit, or 2 s after the kill.
  const stop = why => {
    error ??= why
    child.kill()
    grace ??= setTimeout(() => finish(null), 2000)
  }
  const timer = setTimeout(() => stop('timeout'), job.timeoutMs)
  // Each stream on its own, in bytes, as execFile counts its maxBuffer.
  const take = add => {
    let size = 0
    return chunk => {
      size += Buffer.byteLength(chunk)
      if (size > job.maxBuffer) {
        stop('maxBuffer')
        return
      }
      add(chunk)
    }
  }
  child.stdout.setEncoding('utf8').on('data', take(chunk => { out += chunk }))
  child.stderr.setEncoding('utf8').on('data', take(chunk => { err += chunk }))
  // Review lens 1: a pipe's error (EPIPE: the child ended before it read its input) is never thrown: the child's end answers.
  for (const pipe of [child.stdin, child.stdout, child.stderr]) pipe?.on('error', () => {})
  child.on('error', failure => {
    error ??= String(failure?.message ?? failure)
    finish(null)
  })
  child.on('exit', code => {
    if (error !== null) finish(code)
  })
  child.on('close', code => finish(code))
  if (typeof job.input === 'string') child.stdin.end(job.input)
  return started
}

/** The real tools of `runChild`. */
const TOOLS = { spawn, setPriority, clock: () => performance.now() }
/** A job with its defaults, the same for both ways. */
const jobOf = (file, args, { timeoutMs = 20_000, input = null, maxBuffer = MAX_BUFFER, priority = null, cwd = null, env = null } = {}) => ({ file, args: [...args], input, timeoutMs, maxBuffer, priority, cwd, env })

/**
 * `runChild` in this process, with the same answer as the thread's `run`: `runHere(file, args, options)` → `{ code, stdout, stderr,
 * error }`. For a caller already off the loop (the state thread) or one whose start the loop may pay (the board's other looks).
 */
export const runHere = (file, args, options) => new Promise(resolve => { runChild(jobOf(file, args, options), TOOLS, resolve) })

/**
 * Chat 1's review: the jobs one start per turn of a loop: `push(job)` queues one; `start(job)` runs it (a child's start blocks the
 * loop it runs in), the next one after `later` (setImmediate), so the answers, kills and time limits of the children already started
 * run between two starts, and each child's time limit counts from its own start. SELF-CONTAINED (the thread's code as text too).
 */
export function queueOf(start, later = setImmediate) {
  const waiting = []
  let turning = false
  const next = () => {
    const job = waiting.shift()
    if (job === undefined) {
      turning = false
      return
    }
    start(job)
    later(next)
  }
  return {
    push(job) {
      waiting.push(job)
      if (turning) return
      turning = true
      later(next)
    },
  }
}

/** The thread's code: `runChild` and `queueOf` as text, answering each job by its id. */
const SOURCE = `const { parentPort } = require('node:worker_threads')
const { spawn } = require('node:child_process')
const { setPriority } = require('node:os')
const { performance } = require('node:perf_hooks')
const runChild = ${runChild.toString()}
const queueOf = ${queueOf.toString()}
const tools = { spawn, setPriority, clock: () => performance.now() }
const jobs = queueOf(({ id, job }) => { runChild(job, tools, answer => parentPort.postMessage({ id, answer })) })
parentPort.on('message', message => jobs.push(message))`

/**
 * The board's thread for children. `run(file, args, { timeoutMs, input, maxBuffer, priority })` answers `{ code, stdout, stderr,
 * error }` (never throws); `onLoop()` whether the children are made on the loop now (no thread); `close()` ends the thread.
 * `block(part, ms)`: a start made on the loop (the fallback), for the marks. `makeWorker` and `tools` are the tests'.
 */
export function spawnThread({ makeWorker = () => new Worker(SOURCE, { eval: true }), tools = TOOLS, block = null } = {}) {
  let worker = null
  let failures = 0
  let next = 0
  const pending = new Map()
  const ended = why => {
    worker = null
    failures += 1
    for (const done of pending.values()) done({ code: null, stdout: '', stderr: '', error: `the children's thread ended: ${why}` })
    pending.clear()
  }
  const thread = () => {
    if (worker !== null || failures >= MOST_FAILURES) return worker
    try {
      const made = makeWorker()
      made.unref?.()
      made.on('message', ({ id, answer }) => {
        const done = pending.get(id)
        if (done === undefined) return
        pending.delete(id)
        failures = 0
        // An idle thread keeps no process alive (the board's tests end; the board's own server keeps it up).
        if (pending.size === 0) made.unref?.()
        done(answer)
      })
      made.on('error', error => {
        if (worker === made) ended(error?.message ?? String(error))
      })
      made.on('exit', code => {
        if (worker === made) ended(`exit ${code}`)
      })
      worker = made
    } catch {
      failures = MOST_FAILURES
    }
    return worker
  }
  const onLoop = job => new Promise(resolve => {
    const ms = runChild(job, tools, resolve)
    if (typeof block === 'function') block('process start', ms)
  })
  return {
    run(file, args, options) {
      const job = jobOf(file, args, options)
      const made = thread()
      if (made === null) return onLoop(job)
      return new Promise(resolve => {
        const id = next++
        pending.set(id, resolve)
        made.ref?.()
        try {
          made.postMessage({ id, job })
        } catch (error) {
          pending.delete(id)
          resolve({ code: null, stdout: '', stderr: '', error: `the children's thread took no job: ${error?.message ?? error}` })
        }
      })
    },
    onLoop: () => failures >= MOST_FAILURES,
    close: async () => {
      const made = worker
      worker = null
      failures = MOST_FAILURES
      for (const done of pending.values()) done({ code: null, stdout: '', stderr: '', error: "the children's thread was closed" })
      pending.clear()
      if (made !== null) await made.terminate()
    },
  }
}
