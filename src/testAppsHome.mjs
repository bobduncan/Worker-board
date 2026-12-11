// B1789: imported by a board (server.mjs, start-board.mjs) right after src/gitEnv.mjs. A keeper started through WMI is told it is a test's
// by its argument `--test-apps <folder>` (takeTestArg takes it out of process.argv, so the board never sees it). Under test (src/testApps.mjs
// isTestRun) it gives this process, and so all it starts, APPDATA, LOCALAPPDATA, CLAUDE_CONFIG_DIR and CODEX_HOME (B1811) in its own folder in Temp (appEnv), and at its exit takes
// that folder away again (most boards make nothing there; a board killed outright leaves what it made; test/testApps.test.mjs). Each process
// has its own folder: a board started by this one moves to its own (appEnv), so this one's removal never pulls a folder from under it.
// Outside a test it changes nothing.
import { rmSync, rmdirSync } from 'node:fs'
import { dirname } from 'node:path'

import { APP_VARS, appEnv, homeOf, isTestRun, takeCpuArg, takeTestArg } from './testApps.mjs'

takeTestArg(process.argv, process.env)
// S6: and the CPU limiter's off switch, which a keeper started through WMI gets the same way (src/testApps.mjs CPU_OFF_ARG).
takeCpuArg(process.argv, process.env)
if (isTestRun(process.env)) {
  const swapped = appEnv(process.env)
  const moved = APP_VARS.filter(name => swapped[name] !== process.env[name])
  for (const name of moved) process.env[name] = swapped[name]
  if (moved.length > 0) {
    const home = homeOf(process.env, process.pid)
    process.on('exit', () => {
      try {
        rmSync(home, { recursive: true, force: true })
        // and the folder of all of them, once empty (a direct run's in Temp; the runner takes its own away)
        rmdirSync(dirname(home))
      } catch {
        // held by a program it started, or other boards' folders still in it: Temp keeps it
      }
    })
  }
}
