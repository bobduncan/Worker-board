// The long proof of the go-live line's runner (part B's last check, 7): the driver of test/work/goliveDrive.mjs over many seeds with
// longer orders of events, through the queue (`node tools/one-at-a-time.mjs yield:<label> -- node tools/golive-drive.mjs 1 300 24`).
//
//   node tools/golive-drive.mjs <seedFrom> <seedTo> [events] [atOnce] [all|settled]
//
// Prints the counts, the problems by seed, and exits 1 when any seed had one. Made-up repositories only, in a temp folder of its own.
// 'settled' (goliveDrive.mjs): every landing ends with its line, so nothing a lost landing would mask is missed.
import '../src/gitEnv.mjs' // first (F125)
import { appendFile, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { driveSeed, makeTemplate } from '../test/work/goliveDrive.mjs'

const [from, to, events = '24', atOnce = '4', profile = 'all', results = ''] = process.argv.slice(2)
if (!/^\d+$/.test(from ?? '') || !/^\d+$/.test(to ?? '')) {
  console.log('node tools/golive-drive.mjs <seedFrom> <seedTo> [events] [atOnce] [all|settled] [results file]')
  process.exit(2)
}
// The results file (a JSON line per seed) makes the run resumable: a queued run that gave way to a go-live goes on with the seeds not
// in it yet, and the report at the end reads every seed from it.
const kept = new Map()
if (results !== '') {
  const text = await readFile(results, 'utf8').catch(() => '')
  for (const line of text.split('\n').filter(Boolean)) { try { const one = JSON.parse(line); kept.set(one.seed, one) } catch { /* a torn line is run again */ } }
}
const root = await mkdtemp(join(tmpdir(), 'golive-drive-long-'))
const template = await makeTemplate(root)
const t0 = Date.now()
const seeds = []
for (let seed = Number(from); seed <= Number(to); seed += 1) if (!kept.has(seed)) seeds.push(seed)
if (kept.size > 0) console.log(`${kept.size} seeds already in ${results}; ${seeds.length} to run`)
const totals = {}
const failed = []
let done = 0
const record = async one => {
  kept.set(one.seed, one)
  if (results !== '') await appendFile(results, `${JSON.stringify(one)}\n`)
}
async function worker() {
  while (seeds.length > 0) {
    const seed = seeds.shift()
    try {
      const { problems, counts, log, looks } = await driveSeed(seed, { template, root, events: Number(events), quietLooks: 80, profile })
      await record({ seed, problems, counts, looks, tail: problems.length > 0 ? log.slice(-40) : [] })
    } catch (error) {
      await record({ seed, problems: [`driver: ${error?.stack?.split('\n').slice(0, 3).join(' | ') ?? error}`], counts: {}, looks: 0, tail: [] })
    }
    done += 1
    if (done % 25 === 0) console.log(`${done} seeds, ${Math.round((Date.now() - t0) / 1000)} s`)
  }
}
await Promise.all(Array.from({ length: Math.max(1, Number(atOnce) || 1) }, worker))
for (let seed = Number(from); seed <= Number(to); seed += 1) {
  const one = kept.get(seed)
  if (one === undefined) continue
  for (const [name, value] of Object.entries(one.counts ?? {})) totals[name] = (totals[name] ?? 0) + value
  totals.looks = (totals.looks ?? 0) + (one.looks ?? 0)
  if (one.problems.length > 0) failed.push(one)
}
console.log(`seeds ${from}-${to}, ${events} events each (${profile}): ${Math.round((Date.now() - t0) / 1000)} s this run`)
console.log(JSON.stringify(totals))
for (const one of failed) {
  console.log(`\nseed ${one.seed}:`)
  for (const problem of one.problems) console.log(`  ${problem}`)
  for (const line of one.tail) console.log(`    ${line}`)
}
console.log(`\nseeds with problems: ${failed.length === 0 ? 'none' : failed.map(one => one.seed).join(', ')}`)
await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {})
process.exit(failed.length === 0 ? 0 : 1)
