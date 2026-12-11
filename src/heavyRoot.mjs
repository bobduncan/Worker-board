// S12 (2026-12-06: Defender took 2.27 cores mean, 4.36 at most, during a go-live check): the one rule for where the board's heavy temporary
// files go. The project's own `.heavy` folder beside the main checkout (the parent of the repository's common git folder, so the main
// checkout, a worktree and a go-live's own checkouts find the same one), when that folder exists: the person excludes that one folder
// from the virus scan. Else the system's temp, as before; removing .heavy switches back. Node built-ins and gitEnv.mjs only: tools/test.mjs (and its
// copies), the board (supervisor/loop.mjs, goliveRunner.mjs) import it. land.ps1 `Get-HeavyRoot` gives the same folder
// (test/heavyRoot.test.mjs holds them equal).
import './gitEnv.mjs' // first (F125)
import { spawnSync } from 'node:child_process'
import { statSync } from 'node:fs'
import os from 'node:os'
import { dirname, join, resolve } from 'node:path'

/** The folder's name beside the main checkout. */
export const HEAVY_NAME = '.heavy'

/** The folder for `cwd`'s repository: `<project>/.heavy` when it exists, else the system's temp. `run` and `isFolder` are the tests' seams. */
export function heavyRoot(cwd = process.cwd(), { run = spawnSync, isFolder = path => statSync(path, { throwIfNoEntry: false })?.isDirectory() === true } = {}) {
  try {
    const out = run('git', ['-C', cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', windowsHide: true, timeout: 30_000 })
    const common = out?.status === 0 ? String(out.stdout).trim() : ''
    if (common !== '') {
      const heavy = join(dirname(dirname(resolve(common))), HEAVY_NAME)
      if (isFolder(heavy)) return heavy
    }
  } catch {
    // no git, or no answer: the system's temp
  }
  return os.tmpdir()
}
