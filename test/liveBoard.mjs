// F151 (2026-12-10): a board test never stops or starts a live board. startBoard.test.mjs's F10 case runs `start-board.mjs --stop` for
// "this folder's" board; run with its folder the live checkout, that stopped the real board on 4310 (chat 4's timing run, 2026-12-10,
// three times; the watcher started it again). Such a case asks here first and refuses with one line when the folder's board is live:
// the folder is a main checkout (the live board's or the trial copy's: a go-live, a worker and a timing run use a worktree or a temp
// copy), or a board of the folder runs (a node process with its server.mjs, not a demo).
import '../src/gitEnv.mjs' // first (F125)
import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'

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

/** A -like pattern that matches `text` as it is: ' doubled, [ and ] in brackets. */
const inLike = text => text.replace(/'/g, "''").replace(/[[\]]/g, '[$&]')

/**
 * Why `folder`'s own board is live, in a few words, or null. `look(command)` runs a PowerShell look and answers its output (the test
 * file's shared pool); `gitDirs` is gitDirsOf (a test hands in its own).
 */
export async function liveBoardOf(folder, { look, gitDirs = gitDirsOf }) {
  const dirs = gitDirs(folder)
  if (dirs && same(dirs.gitDir, dirs.common)) return `${folder} is a main checkout (the live board's or the trial copy's), not a worktree`
  const server = inLike(join(resolve(folder), 'server.mjs'))
  const running = Number(String(await look(`@(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*${server}*' -and $_.CommandLine -notlike '*--demo*' }).Count`)).trim())
  if (running > 0) return `a board of ${folder} runs (${running} node process${running === 1 ? '' : 'es'})`
  return null
}

/** Throws one line when `folder`'s board is live (liveBoardOf); else nothing. */
export async function refuseOnLiveBoard(folder, options) {
  const why = await liveBoardOf(folder, options)
  if (why) throw new Error(`Refused (F151): this case stops or starts this folder's board, and ${why}. Run it in a worktree or a temp copy.`)
}
