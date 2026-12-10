// B1789 (2026-12-06): a test board never reads the person's Claude app. A board whose settings name an app folder that is not there
// searches for the app (B273, src/config.mjs appFolder) through APPDATA and LOCALAPPDATA, and found the person's real one: it read
// every chat file there cold (1,241 that day; 5-7 s for its first answer under load) and the person's chats with them.
// - The test runner (tools/test.mjs) gives every run a folder of its own in Temp, TEST_APPS (the marker), and node --test passes it to
//   every test file and the boards those start. A test file started by `node --test` directly carries NODE_TEST_CONTEXT (node sets it
//   in every test file's process): its boards use FALLBACK in Temp.
// - A board (server.mjs, start-board.mjs) imports src/testAppsHome.mjs right after src/gitEnv.mjs: under test its APPDATA and
//   LOCALAPPDATA become <that folder>/<its process id>/Roaming and /Local, each only where it points outside Temp or into another
//   process's folder there (a test that made its own app folder in Temp keeps it). One owner per folder: each process works in and
//   removes only its own. A keeper started through WMI gets no environment, so start-board.mjs gives it `--test-apps <folder>`
//   (keeperTestArgs), which testAppsHome takes back out of its arguments (takeTestArg).
// - Test files that do not import those two keep the person's values (npm, Edge, codex, PowerShell). One that imports server.mjs or
//   start-board.mjs (to test a part of it) runs testAppsHome too: its own process, and all it starts, then has these folders in Temp.
// - src/config.mjs searches with appEnv(env) and refuses a folder found outside Temp under test (outsideWords): the guard.
// - B1811: the same swap gives CLAUDE_CONFIG_DIR <that folder>/claude and CODEX_HOME <that folder>/codex, so a test board never reads the
//   person's ~/.claude (allow rules, stored routines, the plugin lists, a project's chat transcripts: src/projectPaths.mjs claudeHomeOf is the one
//   rule; transcriptsOf looks in the `transcripts` setting first, then CLAUDE_CONFIG_DIR/projects, then ~/.claude/projects) or ~/.codex (a picture job's login copy), and findCodex (src/codex.mjs) takes no Codex, from the settings or the PATH, outside
//   Temp. A real board (no marker) is unchanged: it reads CLAUDE_CONFIG_DIR and CODEX_HOME only where the person set them.
// What it cannot see: a test that starts a board with an environment of its own without these variables (test/testApps.test.mjs
// looks at every start of a board in test/), and HOME on a Mac or Linux, which it leaves alone: there the guard fails such a board.
import os from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'

/** The marker: the runner's folder for the boards of one run. */
export const TEST_APPS = 'WORKER_BOARD_TEST_APPS'
/** The folder of the boards of a direct `node --test` run, in Temp. */
export const FALLBACK = 'worker-board-test-apps'
/**
 * The variables a test board gets a folder of its own for, each with the sub folder in the board's test home: the app's folders on
 * Windows (B1789) and, B1811, the person's Claude folder (CLAUDE_CONFIG_DIR, read by src/projectPaths.mjs claudeHomeOf) and Codex home
 * (CODEX_HOME, read by src/codex.mjs userCodexHome).
 */
export const HOME_VARS = [['APPDATA', 'Roaming'], ['LOCALAPPDATA', 'Local'], ['CLAUDE_CONFIG_DIR', 'claude'], ['CODEX_HOME', 'codex']]
export const APP_VARS = HOME_VARS.map(([name]) => name)

const valueOf = (env, name) => Object.entries(env ?? {}).find(([key]) => key.toUpperCase() === name)?.[1]
const filled = value => typeof value === 'string' && value !== ''

/** Whether `env` is a test's: the runner's marker, or a test file of node --test. PURE. */
export const isTestRun = env => filled(valueOf(env, TEST_APPS)) || filled(valueOf(env, 'NODE_TEST_CONTEXT'))

/** The temp folder of `env`: its TEMP, TMP or TMPDIR, else this process's. PURE but for the last. */
export const tempOf = env => [valueOf(env, 'TEMP'), valueOf(env, 'TMP'), valueOf(env, 'TMPDIR')].find(filled) ?? os.tmpdir()

/** Whether `path` lies in `folder` (or is it), in any letter case on Windows. PURE. */
export function isInside(path, folder, platform = process.platform) {
  const fold = text => (platform === 'win32' ? resolve(text).toLowerCase() : resolve(text))
  const way = relative(fold(folder), fold(path))
  return way === '' || (!way.startsWith('..') && !isAbsolute(way))
}

/** The folder of all test boards' app folders: the marker's, else FALLBACK in Temp. PURE. */
export function baseOf(env) {
  const marked = valueOf(env, TEST_APPS)
  return filled(marked) ? marked : join(tempOf(env), FALLBACK)
}

/** The app folders' home of a test board with process id `pid`: its own folder in baseOf(env). PURE. */
export const homeOf = (env, pid) => join(baseOf(env), String(pid))

/**
 * `env` with APPDATA, LOCALAPPDATA, CLAUDE_CONFIG_DIR and CODEX_HOME (HOME_VARS, B1811) under `home` (Roaming, Local, claude, codex), each only where it points outside Temp (or is not set) or into
 * another process's folder in baseOf(env) (one owner per folder: a board its launcher started never works in the launcher's folder,
 * which the launcher removes at its exit); the same object when it is no test's. A name in another letter case is replaced, not
 * doubled. PURE.
 */
export function appEnv(env, { pid = process.pid, platform = process.platform } = {}) {
  if (!isTestRun(env)) return env
  const temp = tempOf(env)
  const base = baseOf(env)
  const home = homeOf(env, pid)
  const out = { ...env }
  for (const [name, part] of HOME_VARS) {
    const now = valueOf(env, name)
    const own = filled(now) && isInside(now, temp, platform) && (!isInside(now, base, platform) || isInside(now, home, platform))
    if (own) continue
    for (const key of Object.keys(out)) if (key.toUpperCase() === name) delete out[key]
    out[name] = join(home, part)
  }
  return out
}

/**
 * The keeper's argument that carries a test past WMI (F10: Win32_Process.Create takes no environment, so the keeper would get the
 * person's own and be no test board): `--test-apps <baseOf(env)>` under test, nothing on a real start. PURE.
 */
export const TEST_APPS_ARG = '--test-apps'
export const keeperTestArgs = env => [...(isTestRun(env) ? [TEST_APPS_ARG, baseOf(env)] : []), ...(cpuOff(env) ? [CPU_OFF_ARG] : [])]

/** Takes `--test-apps <folder>` out of `argv` (a process's own) and makes `env` a test's with that folder; true when there was one. */
export function takeTestArg(argv, env) {
  const at = argv.indexOf(TEST_APPS_ARG)
  if (at < 0 || !filled(argv[at + 1])) return false
  env[TEST_APPS] = argv[at + 1]
  argv.splice(at, 2)
  return true
}

/**
 * S6 (PC plan; chat 1, 2026-12-06): a test board runs no CPU limiter, which lists the PC's processes with PowerShell every few seconds in
 * every board. The runner (tools/test.mjs) gives its test files WORKER_BOARD_CPU=off, server.mjs reads it (cpuOff), and a keeper started
 * through WMI gets it as `--cpu-off` (keeperTestArgs), which src/testAppsHome.mjs takes back out (takeCpuArg). The limiter's own board
 * tests start their boards with it on.
 * It counts only in a test's environment (isTestRun, chat 1's review): a real board (4310, 4314, land.ps1's restarts, watch-boards) runs its
 * limiter whatever a process that starts it carries, and its keeper's command line never gets the argument. This is the one place of
 * its name and meaning.
 */
export const CPU_SWITCH = 'WORKER_BOARD_CPU'
export const CPU_OFF_ARG = '--cpu-off'
/** Whether `env` turns the CPU limiter off: a test's environment with WORKER_BOARD_CPU=off. PURE. */
export const cpuOff = env => isTestRun(env) && valueOf(env, CPU_SWITCH) === 'off'

/** Takes `--cpu-off` out of `argv` (a process's own) and turns the limiter off in `env`; true when there was one. */
export function takeCpuArg(argv, env) {
  const at = argv.indexOf(CPU_OFF_ARG)
  if (at < 0) return false
  env[CPU_SWITCH] = 'off'
  argv.splice(at, 1)
  return true
}

/** The guard's words, or null: under test, an app folder `found` outside Temp. PURE. */
export function outsideWords(found, env, platform = process.platform) {
  if (found === null || found === undefined || !isTestRun(env)) return null
  const temp = tempOf(env)
  if (isInside(found, temp, platform)) return null
  return `A test board found the Claude app's folder ${found}, outside its temp folder ${temp}: a test board never reads the person's app `
    + `(B1789). Its APPDATA and LOCALAPPDATA should lie in Temp (src/testAppsHome.mjs); start the board with the test's environment.`
}
