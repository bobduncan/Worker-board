// test-slots, the measurement (the plan .claude/plans/test-slots-plan.md, sections 6 and 10): are 2 (later 3) test runs at once worse
// than 1, for the person or for the tests? Read only; needs no running board; prints the periods side by side and no verdict.
//
//   node tools/slots-compare.mjs --period "2026-11-29T08:00..2026-11-29T20:00=1" --period "2026-11-30T08:00..2026-11-30T20:00=2"
//     [--lag data/perf/lag.jsonl] [--runs <lock>.runs.jsonl] [--landings data/landings.jsonl] [--no-worktrees]
//
// Defaults: the lag recorder's file in this checkout's data/perf, the queue's run log beside the lock in the temp folder
// (HEAVY_RUN_LOCK, else <tmp>/one-heavy-run.lock), this checkout's data/landings.jsonl. The worktrees are git's list for this checkout;
// each one's tools/one-at-a-time.mjs is read for the slots it allows.
import '../src/gitEnv.mjs' // first (F125)
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { parsePeriod, periodReport, reportText, worktreesAllowingMore } from '../src/slotsCompare.mjs'

const HERE = dirname(dirname(fileURLToPath(import.meta.url)))

function options(args) {
  const found = { periods: [], worktrees: true }
  for (let at = 0; at < args.length; at += 1) {
    const word = args[at]
    if (word === '--period') { found.periods.push(args[at + 1] ?? ''); at += 1 } else if (word === '--no-worktrees') found.worktrees = false
    else if (word.startsWith('--')) { found[word.slice(2)] = args[at + 1] ?? ''; at += 1 }
  }
  return found
}

const readOr = (file, fallback = '') => {
  try { return readFileSync(file, 'utf8') } catch { return fallback }
}

/** The worktrees of a checkout, from git (hidden window); none when git does not answer. */
export function worktreeDirs(dir = HERE) {
  try {
    const out = execFileSync('git', ['-C', dir, 'worktree', 'list', '--porcelain'], { encoding: 'utf8', windowsHide: true })
    return out.split(/\r?\n/).filter(line => line.startsWith('worktree ')).map(line => line.slice('worktree '.length).trim())
  } catch {
    return []
  }
}

/** The repositories whose copies are listed: this checkout, and the game's (config.json's `gameRepo`) when the board knows one. */
export function repoDirs(here = HERE) {
  const dirs = [here]
  try {
    const config = JSON.parse(readFileSync(join(here, 'config.json'), 'utf8').replace(/^\uFEFF/, ''))
    if (typeof config?.gameRepo === 'string' && config.gameRepo.trim() !== '') dirs.push(resolve(here, config.gameRepo))
  } catch {
    // no config, or none readable: the board's own repository alone
  }
  return dirs
}

export function main(args, { here = HERE, env = process.env, log = console.log } = {}) {
  const found = options(args)
  if (found.periods.length < 2) {
    log('Name two or more periods: --period "from..to=slots" --period "from..to=slots" (ISO times; slots the number set then).')
    return 2
  }
  const periods = found.periods.map(parsePeriod)
  const lagFile = found.lag ?? join(here, 'data', 'perf', 'lag.jsonl')
  const runsFile = found.runs ?? `${env.HEAVY_RUN_LOCK || join(env.HEAVY_RUN_LOCK_DIR || tmpdir(), 'one-heavy-run.lock')}.runs.jsonl`
  const landingsFile = found.landings ?? join(here, 'data', 'landings.jsonl')
  const texts = { lagText: readOr(lagFile), runsText: readOr(runsFile), landingsText: readOr(landingsFile), readLog: path => (existsSync(path) ? readOr(path, null) : null) }
  const reports = periods.map(period => periodReport(period, texts))
  const worktrees = found.worktrees ? worktreesAllowingMore([...new Set(repoDirs(here).flatMap(worktreeDirs))], dir => readOr(resolve(dir, 'tools', 'one-at-a-time.mjs'), null)) : []
  log(`lag: ${lagFile}${texts.lagText === '' ? ' (missing or empty: the recorder is not live yet)' : ''}`)
  log(`runs: ${runsFile}${texts.runsText === '' ? ' (missing or empty)' : ''}`)
  log(`landings: ${landingsFile}${texts.landingsText === '' ? ' (missing or empty)' : ''}`)
  log('')
  log(reportText(reports, worktrees))
  return 0
}

if (process.argv[1] && /slots-compare\.mjs$/i.test(process.argv[1].replace(/\\/g, '/'))) process.exit(main(process.argv.slice(2)))
