// B1789: imported by a board (server.mjs, start-board.mjs) right after src/gitEnv.mjs. Under test (src/testApps.mjs isTestRun) it gives
// this process, and so all it starts, APPDATA and LOCALAPPDATA in Temp (appEnv), and at its exit takes that folder away again when
// something made it (most boards make nothing there; a board killed outright leaves what it made; test/testApps.test.mjs). Outside a
// test it changes nothing.
import { rmSync, rmdirSync } from 'node:fs'
import { dirname } from 'node:path'

import { APP_VARS, appEnv, homeOf, isTestRun } from './testApps.mjs'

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
