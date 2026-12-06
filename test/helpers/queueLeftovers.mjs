// The flags plan (chat 1, 2026-12-01; one place since 2026-12-06): the end of each queue test file (oneAtATime, testSlotsQueue,
// ticketOrder). Every command of such a file waits for its flag or for the file's all-end file (allEndSeen), which the end writes
// first; 2 minutes stay the last net. Every Node process the file starts notes its number and start time, by a preload that goes only
// into the env the file gives its own processes (never into the runner's, a gate's or land.ps1's). At the end the file FAILS, naming
// each one that still runs: the same number AND the same start time, never by number alone. It stops none of them.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

/** Code (an expression) that is true once the all-end file `allEnd` is there: every command's wait in the queue test files uses it. */
export const allEndSeen = allEnd => `require('fs').existsSync(${JSON.stringify(allEnd)})`

/** A start noted this close to the process's own start time is that process (Windows uses numbers again). */
const SAME_START_MS = 3000

const numberRuns = pid => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}

/** The start times (ms) of the processes `pids` that run now; null when they cannot be read. */
function startTimes(pids) {
  const out = process.platform === 'win32'
    ? spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', `Get-CimInstance Win32_Process -Filter '${pids.map(pid => `ProcessId=${pid}`).join(' OR ')}' | ForEach-Object { '' + $_.ProcessId + ' ' + ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() }`], { encoding: 'utf8', windowsHide: true, timeout: 60000 })
    : spawnSync('ps', ['-o', 'pid=,lstart=', '-p', pids.join(',')], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } })
  if (out.error || (process.platform === 'win32' && out.status !== 0)) return null
  return new Map(out.stdout.split(/\r?\n/).map(line => line.trim().match(/^(\d+)\s+(.+)$/)).filter(Boolean).map(([, pid, at]) => [Number(pid), /^\d+$/.test(at) ? Number(at) : Date.parse(at)]))
}

/** Of `noted` ({ pid, at, what }), those that still run: the same number and a start within SAME_START_MS of the noted one. */
export function stillRunning(noted) {
  const alive = noted.filter(one => numberRuns(one.pid))
  if (alive.length === 0) return []
  const times = startTimes(alive.map(one => one.pid))
  if (times === null) return alive.map(one => ({ ...one, what: `${one.what} (its start time could not be read)` }))
  return alive.filter(one => times.has(one.pid) && Math.abs(times.get(one.pid) - one.at) <= SAME_START_MS)
}

const nameEach = list => list.map(one => `pid ${one.pid}, started ${new Date(one.at).toISOString()}: ${one.what}`).join('; ')

// The preload never stops a process it cannot note (a write refused for a moment): the first start below proves it notes at all.
/**
 * The end of a queue test file whose temporary folder is `scratch`: `allEnd` (its all-end file), `nodeOptions` (for the env of every
 * process it starts: the NODE_OPTIONS it had, `base`, and the preload, quoted), `startsNoted()`, and `atEnd({ running })` for its
 * after(). Writing the preload, or a first start that is not noted, throws at once: the file fails, it never passes without the check.
 */
export function queueLeftovers(scratch, { base = process.env.NODE_OPTIONS } = {}) {
  const allEnd = join(scratch, 'all-end')
  const starts = join(scratch, 'starts.jsonl')
  const preload = join(scratch, 'note-start.mjs')
  writeFileSync(preload, `import { appendFileSync } from 'node:fs'\nimport { isMainThread } from 'node:worker_threads'\nif (isMainThread) try { appendFileSync(${JSON.stringify(starts)}, JSON.stringify({ pid: process.pid, at: Math.round(Date.now() - process.uptime() * 1000), what: [...process.execArgv, ...process.argv.slice(1)].join(' ').replace(/\\s+/g, ' ').slice(0, 200) }) + '\\n') } catch {}\n`)
  const nodeOptions = [base, `--import="${pathToFileURL(preload).href}"`].filter(Boolean).join(' ')
  const startsNoted = () => {
    const lines = existsSync(starts) ? readFileSync(starts, 'utf8').split('\n').filter(Boolean) : []
    return lines.flatMap(line => {
      try {
        return [JSON.parse(line)]
      } catch {
        return [] // a line being written right now: the next read has it
      }
    })
  }
  // A first start, now: the check works, or this file fails here.
  const probe = spawnSync(process.execPath, ['-e', ''], { env: { ...process.env, NODE_OPTIONS: nodeOptions }, encoding: 'utf8', windowsHide: true, timeout: 60000 })
  if (probe.status !== 0 || !startsNoted().some(one => one.pid === probe.pid)) {
    throw new Error(`the leftover check cannot note a start, so this file does not run without it: ${(probe.stderr || probe.error?.message || 'no start noted').trim().slice(0, 300)}`)
  }
  /** For after(): the all-end file first, then the old kill of the file's own children, a moment for the rest, the check, the folder. */
  async function atEnd({ running = new Set(), graceMs = 10_000 } = {}) {
    writeFileSync(allEnd, '')
    for (const child of running) child.kill()
    const noted = startsNoted()
    for (const end = Date.now() + graceMs; Date.now() < end && noted.some(one => numberRuns(one.pid));) await new Promise(resolve => setTimeout(resolve, 100))
    const still = stillRunning(noted)
    let notRemoved = null
    try {
      rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch (error) {
      notRemoved = error
    }
    if (still.length > 0) assert.fail(`this file left ${still.length} process(es) running (none was stopped): ${nameEach(still)}`)
    if (notRemoved !== null) throw notRemoved
  }
  return { allEnd, nodeOptions, startsNoted, atEnd }
}
