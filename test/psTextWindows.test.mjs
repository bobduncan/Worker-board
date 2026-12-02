// B1712, the real cases (Windows only): node processes of this test's own whose arguments hold characters that Windows PowerShell 5.1's
// console code page (850 here) turns into control characters or plain quotes; each runner and reader of the board's PowerShell text.
// They start only small node processes and PowerShells of their own and end them; no browser, no live file.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { powershell as cpuPowershell, windowsProcesses } from '../src/cpu.mjs'
import { keepersOf, listNodeProcesses, powershell as keeperPowershell } from '../src/keeperStart.mjs'
import { runOnce } from '../src/newProject.mjs'
import { inUtf8 } from '../src/psText.mjs'
import { powershell as browsersPowershell } from '../src/supervisor/browsers.mjs'
import { runScript } from '../src/work/holders.mjs'

const skip = process.platform !== 'win32' && 'PowerShell runs on Windows only'
const TEXTS = ['lists-b1712 → • § — é', 'lists-b1712 “ ” „ ‘ ’ …']
// What every runner must give back exactly: an arrow, a bullet, curly quotes and é (each one broken in code page 850).
const SAID = 'said → • “é” „x‟ ＼'

const started = async args => {
  const child = spawn(process.execPath, args, { stdio: 'ignore', windowsHide: true })
  await new Promise(done => child.once('spawn', done))
  return child
}
// A child that ended already returns at once; one whose kill fails is not waited for.
const ended = async child => {
  if (child.exitCode !== null || child.signalCode !== null) return
  const gone = new Promise(done => child.once('exit', done))
  if (!child.kill()) return
  await gone
}
// The children's own time is longer than any test's limit (120 s): they end only by the test's clean-up.
const LIVES = 'setTimeout(() => {}, 600000)'
const asOne = (cut, rest) => `$o = [Console]::OpenStandardOutput(); $o.WriteByte(${cut}); $o.Flush(); Start-Sleep -Milliseconds 400; foreach ($b in @(${rest})) { $o.WriteByte($b) }; $o.Flush()`

test('both process lists hold every character of a command line exactly', { skip, timeout: 120_000 }, async () => {
  const children = []
  try {
    for (const text of TEXTS) children.push(await started(['-e', LIVES, text]))
    const cpu = await windowsProcesses.list()
    const keeper = await listNodeProcesses()
    for (const [at, child] of children.entries()) {
      assert.ok(cpu.find(one => one.pid === child.pid)?.commandLine.includes(TEXTS[at]), `cpu.mjs: ${TEXTS[at]}`)
      assert.ok(keeper.processes.find(one => one.pid === child.pid)?.commandLine.includes(TEXTS[at]), `keeperStart.mjs: ${TEXTS[at]}`)
    }
  } finally {
    for (const child of children) await ended(child)
  }
})

test('a keeper of a board in a folder named é is found; curly quotes that look like JSON change nothing in the list', { skip, timeout: 120_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'b1712-'))
  const dir = join(root, 'é board')
  mkdirSync(dir)
  writeFileSync(join(dir, 'server.mjs'), `${LIVES}\n`)
  const children = []
  try {
    const keeper = await started([join(dir, 'server.mjs')])
    children.push(keeper)
    const forged = await started(['-e', LIVES, 'x”,”pid”:4242424,”more”:”y'])
    children.push(forged)
    const listed = await listNodeProcesses()
    assert.deepEqual(keepersOf(listed.processes, dir).map(one => one.pid), [keeper.pid])
    const all = await windowsProcesses.list()
    assert.ok(all.some(one => one.pid === forged.pid), 'ours is in the list')
    assert.ok(!all.some(one => one.pid === 4242424) && !listed.processes.some(one => one.pid === 4242424), 'no made-up process')
  } finally {
    try {
      for (const child of children) await ended(child)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
})

test('each runner gives back what PowerShell wrote exactly, its error texts too', { skip, timeout: 120_000 }, async () => {
  const script = `Write-Output '${SAID}'`
  assert.equal((await cpuPowershell(script)).trim(), SAID, 'cpu.mjs')
  assert.equal((await keeperPowershell(script, 30_000)).trim(), SAID, 'keeperStart.mjs')
  assert.equal((await browsersPowershell(script)).trim(), SAID, 'supervisor/browsers.mjs')
  assert.equal((await runScript(script, {}, 30_000)).trim(), SAID, 'work/holders.mjs')
  // The folder reader's own scripts no longer set the code page themselves: the one rule does.
  await assert.rejects(browsersPowershell(`[Console]::Error.WriteLine('${SAID}'); exit 3`), error => error.message === SAID)
  await assert.rejects(keeperPowershell(`[Console]::Error.WriteLine('${SAID}'); exit 3`, 30_000), error => error.message === `PowerShell ended with 3: ${SAID}`)
  const made = await runOnce('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', inUtf8(script)])
  assert.equal(made.out.trim(), SAID, 'newProject.mjs')
})

test('a character cut between two chunks comes back whole at each reader', { skip, timeout: 120_000 }, async () => {
  // é is C3 A9 and → E2 86 92 in UTF-8: the first byte comes alone, the rest 400 ms later.
  for (const [cut, rest, want] of [['0xC3', '0xA9', 'é'], ['0xE2', '0x86, 0x92', '→']]) {
    const script = asOne(cut, rest)
    assert.equal(await cpuPowershell(script), want, 'cpu.mjs (the children\'s runner)')
    assert.equal(await keeperPowershell(script, 30_000), want, 'keeperStart.mjs')
    assert.equal(await browsersPowershell(script), want, 'supervisor/browsers.mjs')
    assert.equal(await runScript(script, {}, 30_000), want, 'work/holders.mjs')
    assert.equal((await runOnce('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script])).out, want, 'newProject.mjs')
  }
})
