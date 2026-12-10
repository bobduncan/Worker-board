// F157: start-board's runners (src/keeperStart.mjs powershell() and netstat()) read a program to its end ('close', not 'exit'), so
// a cut answer never reads as "no board running"; a lasting start made by a runner holds no pipe of it; and a timeout ends the
// wait from its own timer, also when a grandchild holds the pipe. Real programs, made-up scripts, in this file's own temp folder.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

import { parseCreated, powershell, readToEnd, wmiCreateScript } from '../src/keeperStart.mjs'
import { childTemp } from './childTemp.mjs'

// Every PowerShell of this file starts in a folder of its own: one the timeout case kills leaves its start files there, not in
// the test's temp folder (childTemp removes it).
const HERE = childTemp('read-to-end')
process.env.TEMP = HERE
process.env.TMP = HERE
process.env.TMPDIR = HERE

const psText = text => `'${String(text).replaceAll("'", "''")}'`
const NODE = process.execPath
/** A program that starts a grandchild on its own stdout and ends at once; the grandchild writes its pid to `pidFile`, then `late` after `lateMs`, and lives `lifeMs`. */
const LAUNCHER = join(HERE, 'launcher.js')
writeFileSync(LAUNCHER, `const { spawn } = require('child_process')
const [pidFile, lateMs, lifeMs] = process.argv.slice(2)
spawn(process.execPath, ['-e', \`require('fs').writeFileSync(\${JSON.stringify(pidFile)}, String(process.pid)); setTimeout(() => process.stdout.write('late'), \${lateMs}); setTimeout(() => {}, \${lifeMs})\`], { stdio: ['ignore', 'inherit', 'inherit'], detached: true, windowsHide: true }).unref()
process.stdout.write('early ')
`)
/** A program that lives `lifeMs` and writes its pid to `pidFile`. */
const LIVES = join(HERE, 'lives.js')
writeFileSync(LIVES, "require('fs').writeFileSync(process.argv[2], String(process.pid)); setTimeout(() => {}, Number(process.argv[3]))")

let made = 0
const pidFile = () => join(HERE, `${++made}.pid`)
/** Ends the program whose pid `file` holds (one this test started), once the file is there. */
async function endOf(file) {
  for (let look = 0; look < 200 && !existsSync(file); look += 1) await wait(50)
  const pid = Number(readFileSync(file, 'utf8'))
  try {
    process.kill(pid)
  } catch {
    // Ended by itself.
  }
  return pid
}
/** The promise's outcome, or 'hangs' after `ms`. Its timer is cleared at once (a timer left would hold the file's test slot). */
async function within(promise, ms) {
  const timer = new AbortController()
  try {
    return await Promise.race([promise.then(value => ({ value }), error => ({ error })), wait(ms, 'hangs', { signal: timer.signal })])
  } finally {
    timer.abort()
  }
}
/** Whether process `pid` still runs. */
const runs = pid => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

test('PowerShell is read to its end: words a grandchild writes after PowerShell has ended are in the answer', { timeout: 120_000 }, async () => {
  const file = pidFile()
  const answer = await powershell(`& ${psText(NODE)} ${psText(LAUNCHER)} ${psText(file)} 500 1000`, 60_000)
  await endOf(file)
  assert.match(answer, /early/)
  assert.match(answer, /late/, `F157: PowerShell's answer was taken at its exit, before its last words: ${JSON.stringify(answer)}`)
})

test('readToEnd (netstat\'s reader) reads a program to its end: the late words are there, with its code', { timeout: 60_000 }, async () => {
  const file = pidFile()
  const child = spawn(NODE, [LAUNCHER, file, '500', '1000'], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  const read = await readToEnd(child, 30_000, 'the launcher')
  await endOf(file)
  assert.deepEqual([read.code, read.out], [0, 'early late'])
})

test('a lasting start made by PowerShell (WMI, as startKeeper does; and a plain Start-Process) holds no pipe: the answer comes at once', { timeout: 120_000 }, async () => {
  const wmi = pidFile()
  const t0 = performance.now()
  const created = parseCreated(await powershell(wmiCreateScript(`"${NODE}" "${LIVES}" "${wmi}" 60000`, HERE), 60_000))
  const wmiMs = performance.now() - t0
  assert.equal(created?.ret, 0, 'WMI made the program')
  assert.equal(await endOf(wmi), created.pid, 'and it is cleaned up')
  const plain = pidFile()
  const t1 = performance.now()
  await powershell(`Start-Process -FilePath ${psText(NODE)} -ArgumentList ${psText(`"${LIVES}"`)},${psText(`"${plain}"`)},'60000' -WindowStyle Hidden`, 60_000)
  const plainMs = performance.now() - t1
  await endOf(plain)
  // The programs live 60 s: an answer that waited for them would take that long.
  assert.ok(wmiMs < 45_000 && plainMs < 45_000, `the answers waited for the lasting programs: WMI ${Math.round(wmiMs)} ms, Start-Process ${Math.round(plainMs)} ms`)
})

test('a timeout ends the wait from its own timer, also while a grandchild still holds the pipe, and ends the program', { timeout: 120_000 }, async () => {
  const file = pidFile()
  let shell = null
  // PowerShell starts the grandchild (it lives 60 s on PowerShell's stdout), then sleeps past the timeout.
  const outcome = await within(powershell(`& ${psText(NODE)} ${psText(LAUNCHER)} ${psText(file)} 60000 60000; Start-Sleep -Seconds 60`, 15_000, { raise: pid => { shell = pid } }), 40_000)
  await endOf(file)
  assert.notEqual(outcome, 'hangs', 'F157: the timeout waited for the pipe a grandchild holds')
  assert.match(String(outcome.error?.message), /^PowerShell took longer than 15 s$/)
  // Chat 1's review, item 6: the timed-out PowerShell itself is ended, not left asleep.
  for (let look = 0; look < 100 && runs(shell); look += 1) await wait(50)
  const isLeft = runs(shell)
  if (isLeft) process.kill(shell)
  assert.equal(isLeft, false, `F157: the timed-out PowerShell (${shell}) still runs`)
})

test('powershell() and netstat() both read through readToEnd, never on their own exit', () => {
  // Chat 1's review, items 2 and 3: netstat's command has no seam, so its reader is pinned in the source.
  const source = readFileSync(join(fileURLToPath(new URL('..', import.meta.url)), 'src', 'keeperStart.mjs'), 'utf8')
  for (const name of ['powershell', 'netstat']) {
    const body = new RegExp(`^export function ${name}\\([^]*?^}`, 'm').exec(source)?.[0] ?? ''
    assert.match(body, /return readToEnd\(child, timeoutMs, '[^']+'\)/, `${name}() reads through readToEnd`)
    assert.doesNotMatch(body, /\.on\('(?:exit|close)'/, `${name}() has no reader of its own`)
  }
})

test('a program that cannot start (ENOENT): readToEnd rejects with that error at once, and never hangs', { timeout: 60_000 }, async () => {
  const outcome = await within(readToEnd(spawn('f157-no-such-program', [], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }), 30_000, 'nothing'), 10_000)
  assert.notEqual(outcome, 'hangs')
  assert.equal(outcome.error?.code, 'ENOENT')
})

test('readToEnd settles once: an error then a close is one rejection, and its timer is gone (no kill later)', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const child = new EventEmitter()
  let kills = 0
  child.kill = () => { kills += 1 }
  let settled = 0
  const read = readToEnd(child, 1_000, 'a fake').then(() => { settled += 1 }, error => { settled += 1; return error })
  child.emit('error', Object.assign(new Error('spawn x ENOENT'), { code: 'ENOENT' }))
  child.emit('close', -4058)
  t.mock.timers.tick(5_000)
  assert.equal((await read).code, 'ENOENT')
  await wait(0)
  assert.deepEqual([settled, kills], [1, 0])
})
