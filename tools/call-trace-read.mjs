// B1139 (X93): reads data/call-trace.jsonl (src/callTrace.mjs) and says where the slow work calls waited: one row per call over
// the limit from its send, its parts in seconds, and the parts' share over all of them. Usage:
//   node tools/call-trace-read.mjs [--since HH:MM | --minutes N] [--over 5] [--file <path>] [--json]
// Read-only. B1718: each slow call also by its cause in words (callTrace.mjs `callCause`: its largest part, and in `action` or
// `decide` what it waited for most; "cause not known" when none of the timed waits was under way most of it), its waits, the board's
// CPU in the main thread and the others, its slowest file call and what the two file probes say. A line written before B1718 reads as
// before, by its part alone.

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { PARTS, WAIT_PARTS, callCause, callCauseWords, partsOf, sharesOf, slowCalls } from '../src/callTrace.mjs'
import { ranDirectly } from '../src/startedDirectly.mjs' // B1689: the one started-directly rule

// B1535: the parts, the slow calls and their shares live in src/callTrace.mjs now (the rule board-slow reads them too).
export { PARTS, partsOf, sharesOf, slowCalls }

const s = ms => (Number.isFinite(ms) ? (ms / 1000).toFixed(1) : '-')
const time = ms => new Date(ms).toLocaleTimeString('en-GB')

/** B1718: a call's waits per part: "action queue 4.0 rest 0.2 | decide build 12.1 rest 1.0"; '-' for a line without them. */
export const waitsWords = call => {
  const said = WAIT_PARTS.filter(part => call.waits?.[part] !== undefined && call.waits[part] !== null)
    .map(part => `${part} ${Object.entries(call.waits[part]).filter(([, ms]) => Number.isFinite(ms)).sort((a, b) => b[1] - a[1]).map(([wait, ms]) => `${wait} ${s(ms)}`).join(' ')}`)
  return said.length === 0 ? '-' : said.join(' | ')
}
/** B1718: the board's CPU per part in seconds, main thread / other threads; '-' without it. */
export const cpuWords = call => {
  const said = WAIT_PARTS.filter(part => call.cpuParts?.[part] !== undefined && call.cpuParts[part] !== null).map(part => `${part} ${s(call.cpuParts[part].main)}/${s(call.cpuParts[part].other)}`)
  return said.length === 0 ? '-' : said.join(' | ')
}
/** B1718: the slowest file call: "flush item 3.1 (threads 2.9)"; '-' without one. */
export const fileWords = call => (call.slowFile === undefined || call.slowFile === null ? '-'
  : `${call.slowFile.op} ${call.slowFile.file} ${s(call.slowFile.ms)}${typeof call.slowFile.why === 'string' ? ` (${call.slowFile.why} ${s(call.slowFile.poolMs)})` : ''}`)

function main(argv) {
  const here = dirname(fileURLToPath(import.meta.url))
  const arg = name => {
    const at = argv.indexOf(name)
    return at === -1 ? null : argv[at + 1]
  }
  const file = arg('--file') ?? join(here, '..', 'data', 'call-trace.jsonl')
  const overMs = Number(arg('--over') ?? 5) * 1000
  let from = -Infinity
  if (arg('--minutes') !== null) from = Date.now() - Number(arg('--minutes')) * 60_000
  if (arg('--since') !== null) {
    const [h, m] = arg('--since').split(':').map(Number)
    const at = new Date()
    at.setHours(h, m, 0, 0)
    from = at.getTime()
  }
  const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => {
    try {
      return JSON.parse(line)
    } catch {
      return null
    }
  }).filter(Boolean)
  const all = lines.filter(line => line.arrived >= from)
  const calls = slowCalls(lines, { overMs, from })
  if (argv.includes('--json')) {
    console.log(JSON.stringify({ lines: all.length, slow: calls.map(call => ({ ...call, parts: partsOf(call), cause: callCauseWords(callCause(call)) })), shares: sharesOf(calls) }, null, 1))
    return
  }
  console.log(`${all.length} arrivals, ${calls.length} calls over ${overMs / 1000} s from their send`)
  const head = ['time', 'action', 'chat', 'total', 'tries', 'before', ...PARTS, 'loop', 'fs', 'pool', 'cpu%', 'inFlight', 'rebuilds', 'cause', 'waits', 'cpu main/other', 'slowest file', 'jobs']
  console.log(head.join('\t'))
  for (const call of calls) {
    const parts = partsOf(call)
    console.log([time(call.arrived), call.action ?? '?', call.chat ?? '?', s(call.total), call.arrivals, s(parts.beforeBoard), ...PARTS.map(part => s(parts[part])),
      s(call.loopMax), s(call.fsMax), s(call.poolMax), call.cpuMax ?? '-', call.inFlight ?? '-', call.rebuilds ?? '-',
      callCauseWords(callCause(call)), waitsWords(call), cpuWords(call), fileWords(call), (call.jobs ?? []).join('; ')].join('\t'))
  }
  const shares = sharesOf(calls)
  const whole = Object.values(shares).reduce((a, b) => a + b, 0)
  if (whole > 0) console.log(`where the slow calls waited: ${Object.entries(shares).sort((a, b) => b[1] - a[1]).map(([part, ms]) => `${part} ${Math.round((ms / whole) * 100)}%`).join(', ')}`)
}

if (ranDirectly(import.meta)) main(process.argv.slice(2))
