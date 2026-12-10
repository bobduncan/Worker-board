// F151 (2026-12-10): a board test never stops or starts a live board. startBoard.test.mjs's F10 case runs `start-board.mjs --stop` for
// "this folder's" board; run with its folder the live checkout, that stopped the real board on 4310 (chat 4's timing run, 2026-12-10,
// three times; the watcher started it again). Such a case asks here first:
// - the folder is a main checkout (the live board's, the trial copy's, a fresh clone's): the case is skipped with one line (chat 1's
//   review, small 5: `npm test` in a fresh clone stays green). A go-live, a worker and a queue job run in a worktree or a temp copy;
// - a board of the folder runs (src/keeperStart.mjs isBoardOf, the one rule of "this folder's board", read only): refused;
// - the process look failed or could not be read: refused ("could not look"), never taken as "none runs".
// The folder is resolved to its real long path first (an 8.3 short path such as C:\Web\LACEEE~1\WORKER~1 is the same folder).
import '../src/gitEnv.mjs' // first (F125)
import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'

import { isBoardOf } from '../src/keeperStart.mjs'

const same = (a, b) => resolve(a).replace(/\\/g, '/').toLowerCase() === resolve(b).replace(/\\/g, '/').toLowerCase()

/** `{ gitDir, common }` of `folder` (absolute), or null when it is in no git repository (a temp copy). F125: the folder by -C only. */
export function gitDirsOf(folder) {
  try {
    const [gitDir, common] = execFileSync('git', ['-C', folder, 'rev-parse', '--absolute-git-dir', '--git-common-dir'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim().split(/\r?\n/)
    return { gitDir, common: resolve(folder, common) }
  } catch {
    return null
  }
}

/** The PowerShell look: every node process's command line, as `ok <json array>`, or `failed <why>` (a CIM error stops it). */
export const LOOK = 'try { $l = @(Get-CimInstance Win32_Process -Filter "Name=\'node.exe\'" -ErrorAction Stop | ForEach-Object { [string]$_.CommandLine }); "ok " + (ConvertTo-Json -Compress -InputObject $l) } catch { "failed $($_.Exception.Message)" }'

/** The command lines of the look's answer, or null when it failed or cannot be read. */
export function commandLinesOf(answer) {
  const text = String(answer ?? '').trim()
  if (!text.startsWith('ok ')) return null
  try {
    const list = JSON.parse(text.slice(3))
    return Array.isArray(list) ? list.map(String) : typeof list === 'string' ? [list] : null
  } catch {
    return null
  }
}

/**
 * What stands in the way of a case that stops or starts `folder`'s board: `{ skip: <line> }` in a main checkout, `{ refuse: <line> }`
 * when a board of the folder runs or the look failed, else null. `look(command)` runs a PowerShell look (the test file's shared pool);
 * `gitDirs` is gitDirsOf (a test hands in its own).
 */
export async function liveBoardOf(folder, { look, gitDirs = gitDirsOf }) {
  let real
  try {
    real = realpathSync.native(resolve(folder))
  } catch {
    real = resolve(folder)
  }
  const dirs = gitDirs(real)
  if (dirs && same(dirs.gitDir, dirs.common)) return { skip: `${real} is a main checkout (the live board's, the trial copy's or a fresh clone's), not a worktree` }
  let lines = null
  let why = ''
  try {
    const answer = await look(LOOK)
    lines = commandLinesOf(answer)
    if (lines === null) why = String(answer ?? '').trim().slice(0, 200) || 'no answer'
  } catch (error) {
    why = error.message
  }
  if (lines === null) return { refuse: `could not look for a running board of ${real} (${why})` }
  const running = lines.filter(line => isBoardOf(line, real, null)).length
  if (running > 0) return { refuse: `a board of ${real} runs (${running} node process${running === 1 ? '' : 'es'})` }
  return null
}

/** Call first in a case that stops or starts `dirname`'s board: skips the case `t` in a main checkout, throws when refused. Answers whether the case goes on. */
export async function refuseOnLiveBoard(t, folder, options) {
  const found = await liveBoardOf(folder, options)
  const line = why => `this case stops or starts this folder's board, and ${why}. Run it in a worktree or a temp copy.`
  if (found?.skip) {
    t.skip(`Skipped (F151): ${line(found.skip)}`)
    return false
  }
  if (found?.refuse) throw new Error(`Refused (F151): ${line(found.refuse)}`)
  return true
}
