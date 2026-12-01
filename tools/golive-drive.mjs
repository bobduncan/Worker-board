// The long proof of the go-live line's runner (part B's last check, 7): the driver of test/work/goliveDrive.mjs over many seeds with
// longer orders of events, through the queue (`node tools/one-at-a-time.mjs yield:<label> -- node tools/golive-drive.mjs 1 300 24`).
//
//   node tools/golive-drive.mjs <seedFrom> <seedTo> [events] [atOnce] [all|settled]
//
// Prints the counts, the problems by seed, and exits 1 when any seed had one. Made-up repositories only, in a temp folder of its own.
// 'settled' (goliveDrive.mjs): every landing ends with its line, so nothing a lost landing would mask is missed.
import '../src/gitEnv.mjs' // first (F125)
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { driveSeed, makeTemplate } from '../test/work/goliveDrive.mjs'

const [from, to, events = '24', atOnce = '4', profile = 'all'] = process.argv.slice(2)
if (!/^\d+$/.test(from ?? '') || !/^\d+$/.test(to ?? '')) {
  console.log('node tools/golive-drive.mjs <seedFrom> <seedTo> [events] [atOnce]')
  process.exit(2)
}
const root = await mkdtemp(join(tmpdir(), 'golive-drive-long-'))
const template = await makeTemplate(root)
const t0 = Date.now()
const seeds = []
for (let seed = Number(from); seed <= Number(to); seed += 1) seeds.push(seed)
const totals = {}
const failed = []
let done = 0
async function worker() {
  while (seeds.length > 0) {
    const seed = seeds.shift()
    try {
      const { problems, counts, log, looks } = await driveSeed(seed, { template, root, events: Number(events), quietLooks: 80, profile })
      for (const [name, value] of Object.entries(counts)) totals[name] = (totals[name] ?? 0) + value
      totals.looks = (totals.looks ?? 0) + looks
      if (problems.length > 0) failed.push({ seed, problems, tail: log.slice(-40) })
    } catch (error) {
      failed.push({ seed, problems: [`driver: ${error?.stack?.split('\n').slice(0, 3).join(' | ') ?? error}`], tail: [] })
    }
    done += 1
    if (done % 25 === 0) console.log(`${done} seeds, ${Math.round((Date.now() - t0) / 1000)} s, ${failed.length} with problems`)
  }
}
await Promise.all(Array.from({ length: Math.max(1, Number(atOnce) || 1) }, worker))
console.log(`seeds ${from}-${to}, ${events} events each: ${Math.round((Date.now() - t0) / 1000)} s`)
console.log(JSON.stringify(totals))
for (const one of failed) {
  console.log(`\nseed ${one.seed}:`)
  for (const problem of one.problems) console.log(`  ${problem}`)
  for (const line of one.tail) console.log(`    ${line}`)
}
console.log(`\nseeds with problems: ${failed.length === 0 ? 'none' : failed.map(one => one.seed).join(', ')}`)
await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {})
process.exit(failed.length === 0 ? 0 : 1)
