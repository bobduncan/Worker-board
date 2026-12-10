// F147 part 1 (P2): one PowerShell per test file for the tests' own looks (a process list, a priority, a stop), instead of one
// `powershell -Command` per look. Each PowerShell start costs about 0.2 core-s of its own and a Defender (AMSI) scan of about 1 core-s.
// The host is started at the first call and reads one command per line (base64 UTF-8) from stdin. It runs each command in a scope of its
// own (a script block, so nothing one command sets is seen by the next) and writes its output back as one line (base64). Calls go one at
// a time. A call that does not answer within `timeoutMs` fails, and the host is ended and started anew at the next call. Only for
// looks: a test that checks something of the PowerShell process itself (its priority, its window, its parent) keeps its own start.

import { spawn } from 'node:child_process'

const LOOP = [
  '$ErrorActionPreference = "Continue"',
  '$in = [Console]::In',
  'while ($null -ne ($line = $in.ReadLine())) {',
  '  $command = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($line))',
  '  $ok = "1"',
  '  try { $out = (& ([scriptblock]::Create($command)) 2>$null | Out-String) } catch { $ok = "0"; $out = "$_" }',
  '  [Console]::Out.WriteLine($ok + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$out)))',
  '  [Console]::Out.Flush()',
  '}',
].join('\n')

/**
 * A host: `run(command)` answers the command's output, trimmed (as `powershell -Command` gave it on stdout), and fails when the
 * command throws; `close()` ends the host. `start` is the tests' seam.
 */
export function psHost({ timeoutMs = 30_000, start = () => spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', LOOP], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }) } = {}) {
  let child = null
  let buffer = ''
  let waiting = null
  let chain = Promise.resolve()
  const end = () => {
    if (child === null) return
    try { child.stdin.end() } catch {}
    try { child.kill() } catch {}
    child = null
  }
  const ensure = () => {
    if (child !== null) return child
    buffer = ''
    child = start()
    // The host never keeps a test file's process alive: only a call that waits (its timer) does.
    child.unref()
    child.stdin.unref?.()
    child.stdout.unref?.()
    const was = child
    child.stdout.setEncoding('utf8').on('data', chunk => {
      // A host that was ended (a call that did not answer) never answers the next host's call.
      if (child !== was) return
      buffer += chunk
      let at
      while ((at = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, at).replace(/\r$/, '')
        buffer = buffer.slice(at + 1)
        const settle = waiting
        waiting = null
        settle?.(line)
      }
    })
    child.once('exit', () => {
      if (child !== was) return
      child = null
      const settle = waiting
      waiting = null
      settle?.(null)
    })
    return child
  }
  const once = command => new Promise((done, fail) => {
    const host = ensure()
    const timer = setTimeout(() => {
      waiting = null
      end()
      fail(new Error(`the test PowerShell did not answer within ${timeoutMs} ms: ${command.slice(0, 120)}`))
    }, timeoutMs)
    waiting = line => {
      clearTimeout(timer)
      if (line === null) return fail(new Error(`the test PowerShell ended: ${command.slice(0, 120)}`))
      const text = Buffer.from(line.slice(1), 'base64').toString('utf8').trim()
      return line[0] === '1' ? done(text) : fail(new Error(`PowerShell failed: ${text}`))
    }
    host.stdin.write(`${Buffer.from(command, 'utf8').toString('base64')}\n`)
  })
  return {
    run: command => {
      const next = chain.then(() => once(command))
      chain = next.catch(() => {})
      return next
    },
    close: end,
  }
}

/**
 * The hosts of this test file, ended when the file's process ends: a call takes a host that is free, or starts one more, so two cases
 * that look at the same time never wait for each other (B1577: one case's PowerShell must never hold another's wait). `make` is the
 * tests' seam.
 */
export function psPool({ make = psHost } = {}) {
  const hosts = []
  return {
    run: async command => {
      let one = hosts.find(host => !host.busy)
      if (one === undefined) {
        one = { host: make(), busy: false }
        hosts.push(one)
      }
      one.busy = true
      try {
        return await one.host.run(command)
      } finally {
        one.busy = false
      }
    },
    size: () => hosts.length,
    close: () => hosts.forEach(one => one.host.close()),
  }
}

let shared = null
/** This test file's pool. */
export function sharedPs() {
  if (shared === null) {
    shared = psPool()
    process.once('exit', () => shared?.close())
  }
  return shared
}
