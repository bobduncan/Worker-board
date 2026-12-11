// The one place where the board starts a program that makes something: Codex, for a picture of an idea on the
// Design tab. It runs only when the person asked for a picture on the board's own page, one at a time, with a time
// limit, in a folder of its own under the system's temporary folder (outside the game's and the board's folders).
// It is given the idea's own words and the reference pictures, nothing from a chat or a transcript. Codex is the
// OpenAI command line the person is signed in to; the board holds no key and calls no service itself.

import { execFile as execFileNode, spawn } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { writeAtomic } from './write.mjs'
import { inUtf8, withoutMark } from './psText.mjs'
import { isInside, isTestRun, tempOf } from './testApps.mjs'

/** The name Codex is asked to save its picture under, in its own folder. */
const PICTURE = 'picture.png'
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47])

/** The Microsoft Store package the Codex app updates itself into, found by its name (its folder carries a version). */
const STORE_PACKAGE = 'OpenAI.Codex'
const STORE_SECONDS = 10
let storeFound = null

const versionParts = text => String(text).split('.').map(part => Number.parseInt(part, 10) || 0)
const newerVersion = (a, b) => {
  const [x, y] = [versionParts(a), versionParts(b)]
  for (let at = 0; at < Math.max(x.length, y.length); at++) if ((x[at] ?? 0) !== (y[at] ?? 0)) return (x[at] ?? 0) - (y[at] ?? 0)
  return 0
}

/**
 * B1311: the `codex.exe` inside the Store package `OpenAI.Codex` (Windows only), by asking Windows for the package, not by
 * a versioned folder name: the newest version whose `app\resources\codex.exe` is there. The question is hidden and ends after
 * a few seconds; any failure is "not found", never a throw. The answer is kept while the board runs and its file is there,
 * so the board's regular check and each picture job do not start PowerShell again (`execFile` stands in for the program
 * start, the tests'; only the real one is kept).
 */
export async function findStoreCodex({ execFile = execFileNode, platform = process.platform } = {}) {
  if (platform !== 'win32') return null
  const isFile = async path => (await stat(path).then(found => found.isFile(), () => false))
  const real = execFile === execFileNode
  if (real && storeFound !== null && (await isFile(storeFound))) return storeFound
  const command = `Get-AppxPackage ${STORE_PACKAGE} | ForEach-Object { "$($_.Version)|$($_.InstallLocation)" }`
  const text = await new Promise(done => {
    try {
      // B1712: behind the UTF-8 rule (psText.mjs): the package's folder is a path, read exactly.
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', inUtf8(command)], { windowsHide: true, timeout: STORE_SECONDS * 1000, encoding: 'utf8' }, (error, out) => done(error ? '' : withoutMark(out)))
    } catch {
      done('')
    }
  })
  const packages = []
  for (const line of text.split(/\r?\n/)) {
    const cut = line.indexOf('|')
    if (cut < 0 || line.slice(cut + 1).trim() === '') continue
    packages.push({ version: line.slice(0, cut).trim(), path: join(line.slice(cut + 1).trim(), 'app', 'resources', 'codex.exe') })
  }
  packages.sort((a, b) => newerVersion(b.version, a.version))
  for (const one of packages) {
    if (await isFile(one.path)) {
      if (real) storeFound = one.path
      return one.path
    }
  }
  return null
}

/**
 * Where Codex is: the path the settings give while its file is there; else (also when that path is gone, B1311: an old
 * package folder) the newest `codex.exe` under the Codex app's folder (its name changes with every update of the app), then
 * the PATH, then, on Windows, the Microsoft Store package. Null when there is none. It never writes the settings.
 */
export async function findCodex({ given = '', env = process.env, platform = process.platform, execFile = execFileNode } = {}) {
  // B1811: a test board (src/testApps.mjs isTestRun) takes no Codex outside its Temp: the person's, from the settings' path or the PATH.
  // A test's own stand-in in Temp works as before; a real board is unchanged.
  const mine = path => !isTestRun(env) || isInside(path, tempOf(env), platform)
  const isFile = async path => mine(path) && (await stat(path).then(found => found.isFile(), () => false))
  if (given !== '' && (await isFile(given))) return given
  // B214: Codex as a program on the PATH, as it is installed on a Mac or Linux (and may be on Windows).
  const onPath = async () => {
    const byUpper = new Map(Object.entries(env).map(([name, value]) => [name.toUpperCase(), value]))
    const folders = String(byUpper.get('PATH') ?? '').split(platform === 'win32' ? ';' : ':').filter(Boolean)
    for (const folder of folders) {
      for (const name of platform === 'win32' ? ['codex.exe', 'codex.cmd'] : ['codex']) if (await isFile(join(folder, name))) return join(folder, name)
    }
    // B1789: a test's board (its app folders in Temp) never asks the Store for the person's Codex: PowerShell took seconds per start.
    return isTestRun(env) ? null : findStoreCodex({ execFile, platform })
  }
  const home = platform === 'win32' ? env.LOCALAPPDATA ?? env.LocalAppData : null
  if (typeof home !== 'string' || home === '') return onPath()
  const bin = join(home, 'OpenAI', 'Codex', 'bin')
  let folders
  try {
    folders = await readdir(bin)
  } catch {
    return onPath()
  }
  const found = []
  for (const folder of folders) {
    const path = join(bin, folder, 'codex.exe')
    const info = mine(path) ? await stat(path).catch(() => null) : null
    if (info !== null && info.isFile()) found.push({ path, at: info.mtimeMs })
  }
  return found.sort((a, b) => b.at - a.at)[0]?.path ?? onPath()
}

/**
 * The board's own Codex home, OUTSIDE the board's folder: it holds a copy of the person's login (auth.json), so no copy,
 * trial board, backup or tool run on the repo may ever carry it (chat 1, 2026-11-07). %LOCALAPPDATA%\worker-board\codex-home
 * on Windows, else ~/.local/share/worker-board/codex-home; made on first use.
 */
export const cleanCodexHome = (env = process.env, platform = process.platform) => {
  const local = platform === 'win32' ? env.LOCALAPPDATA ?? env.LocalAppData : null
  return typeof local === 'string' && local !== '' ? join(local, 'worker-board', 'codex-home') : join(homedir(), '.local', 'share', 'worker-board', 'codex-home')
}

/** The person's Codex home: CODEX_HOME of the board's environment, else ~/.codex. Only ever read. */
export const userCodexHome = (env = process.env) => (typeof env.CODEX_HOME === 'string' && env.CODEX_HOME !== '' ? env.CODEX_HOME : join(homedir(), '.codex'))

const SANDBOX = 'elevated'

const topLevel = (text, key) => {
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*\[/.test(line)) return null
    const found = new RegExp(`^\\s*${key}\\s*=\\s*"([^"]*)"`).exec(line)
    if (found !== null) return found[1]
  }
  return null
}

/**
 * B-codex-home: every Codex job runs with a clean CODEX_HOME of its own, so the person's hooks, notify program, plugins
 * (computer-use, browser), MCP servers and Claude imports never start with a picture job (they flash windows and steal
 * focus). It holds auth.json, copied from the person's home when missing or older (never written back), and a
 * config.toml with the model and effort only. Answers the folder.
 */
export async function prepareCodexHome({ home = cleanCodexHome(), userHome = userCodexHome() } = {}) {
  await mkdir(home, { recursive: true })
  // auth.json (the sign-in) and cap_sid (the id the Windows sandbox's folder rights are made for: without the person's
  // own, the sandboxed command hangs): each is copied when missing or older, read from the person's home only.
  for (const name of ['auth.json', 'cap_sid']) {
    const mine = join(home, name)
    const theirs = join(userHome, name)
    const [a, b] = await Promise.all([stat(mine).catch(() => null), stat(theirs).catch(() => null)])
    if (b !== null && (a === null || a.mtimeMs < b.mtimeMs)) await copyFile(theirs, mine)
  }
  const config = await readFile(join(userHome, 'config.toml'), 'utf8').catch(() => '')
  const lines = []
  for (const key of ['model', 'model_reasoning_effort']) {
    const value = topLevel(config, key)
    if (value !== null && /^[\w.\-]+$/.test(value)) lines.push(`${key} = "${value}"`)
  }
  // Windows: without a sandbox level Codex finds the job folder read-only (as in the person's own setup). The elevated
  // sandbox needs a one-time setup per Codex home, which the clean home never had: every command asked for it again (a
  // popup each time) and was refused, so the picture's copy into the job folder failed (2026-11-22). prefer_mxc makes
  // Codex take the Windows sandbox that needs no setup where Windows has it, as the Codex app does; elevated stays the
  // fallback where it does not.
  if (process.platform === 'win32') lines.push('', '[features]', 'prefer_mxc = true', '', '[windows]', `sandbox = "${SANDBOX}"`)
  await writeAtomic(join(home, 'config.toml'), lines.map(line => `${line}\n`).join(''))
  return home
}

/**
 * Fallback when a job ends without `picture.png` (its sandbox refused the copy into the job folder, the picture then stays
 * in Codex's own `generated_images/<session>/*.png`): the PNGs of the board's own Codex home written at or after `since`
 * (ms). Answers `{ folder, found }`, `found` the paths, newest first. Only the board's clean home is read, never the person's.
 */
export async function generatedSince({ home = cleanCodexHome(), since }) {
  const folder = join(home, 'generated_images')
  const found = []
  const walk = async (dir, depth) => {
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const path = join(dir, entry.name)
      if (entry.isDirectory() && depth < 3) await walk(path, depth + 1)
      else if (entry.isFile() && /\.png$/i.test(entry.name)) {
        const info = await stat(path).catch(() => null)
        if (info !== null && info.mtimeMs >= since) found.push({ path, at: info.mtimeMs })
      }
    }
  }
  await walk(folder, 0)
  return { folder, found: found.sort((a, b) => b.at - a.at).map(one => one.path) }
}

/** F156: how long a Codex that ended waits for its error stream's end ('close') before it answers with what it has. */
const EXIT_GRACE_MS = 2000

const lastLine = text => text.split('\n').map(line => line.trim()).filter(line => line !== '').pop() ?? ''

/**
 * Makes one picture. `command` starts Codex (its path, and for the tests a stand-in), `prompt` is what it is told,
 * `images` the pictures attached in order, `to` where the picture is copied (a prompt file goes beside it), and
 * `seconds` how long it may take. Answers `{ ok: true, seconds }` or `{ ok: false, why, seconds }`; it never
 * throws. `onChild` is handed the way to stop it, and its folder. `spawnChild` (node's `spawn`) for tests.
 */
export async function makePicture({ command, prompt, images, to, seconds, now = Date.now, onChild = () => {}, codexHome = cleanCodexHome(), userHome = userCodexHome(), spawnChild = spawn }) {
  const began = now()
  const took = () => Math.round((now() - began) / 1000)
  let dir = null
  try {
    dir = await mkdtemp(join(tmpdir(), 'worker-board-design-'))
    const own = dir
    const reply = join(dir, 'reply.txt')
    const home = await prepareCodexHome({ home: codexHome, userHome })
    const args = [...command.slice(1), 'exec', '-C', dir, '-s', 'workspace-write', '--skip-git-repo-check', '--color', 'never', ...images.flatMap(image => ['-i', image.replace(/\\/g, '/')]), '-o', reply, '-']
    const ended = await new Promise(resolve => {
      const child = spawnChild(command[0], args, { cwd: dir, env: { ...process.env, CODEX_HOME: home }, stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true })
      let said = ''
      let isLate = false
      const late = setTimeout(() => {
        isLate = true
        child.kill()
      }, seconds * 1000)
      // How to stop it, and its folder: the board ends both when it is closed in the middle of a picture.
      onChild(() => child.kill(), own)
      child.stderr.on('data', chunk => {
        said = (said + chunk).slice(-2000)
      })
      child.once('error', () => {
        clearTimeout(late)
        resolve({ code: null, isLate, said: 'Codex could not be started.' })
      })
      // F156: the end is read at 'close', when its error stream is read to the end: Node may give 'exit' before that, and the reason
      // Codex gave was cut or empty. Not on the board's one child runner: `onChild` needs the child itself, to stop it. A grandchild
      // that keeps the stream open holds nothing: 2 s after 'exit' it answers with what it has.
      let grace = null
      const ended = code => {
        clearTimeout(late)
        clearTimeout(grace)
        resolve({ code, isLate, said })
      }
      child.once('exit', code => {
        // F156 (review): Codex ended by itself: its time limit no longer counts (a run that ends just before it is never late, and its
        // picture is kept), only the wait for its streams.
        clearTimeout(late)
        grace = setTimeout(() => ended(code), EXIT_GRACE_MS)
      })
      child.once('close', code => ended(code))
      child.stdin.on('error', () => {})
      child.stdin.end(prompt)
    })
    if (ended.isLate) return { ok: false, why: `Codex took longer than ${seconds} seconds and was stopped.`, seconds: took() }

    let made = join(dir, PICTURE)
    const isPng = async path => (await readFile(path).then(bytes => bytes.subarray(0, 4), () => null))?.equals(PNG) === true
    if (!(await isPng(made))) {
      const words = await readFile(reply, 'utf8').catch(() => '')
      if (words.includes('NO_IMAGE_TOOL')) return { ok: false, why: 'Codex has no picture tool in this session.', seconds: took() }
      // B1310: Codex drew it but could not copy it here: keep the one picture it generated during this job.
      const { folder, found } = await generatedSince({ home, since: began })
      const own = []
      for (const path of found) if (await isPng(path)) own.push(path)
      if (own.length === 1) made = own[0]
      else {
        const said = lastLine(words) || lastLine(ended.said)
        const looked = ` Looked in ${folder}: ${own.length === 0 ? 'no picture' : `${own.length} pictures, not told apart`} made during the job.`
        return { ok: false, why: `Codex made no picture${ended.code === 0 || ended.code === null ? '' : ` (it ended with code ${ended.code})`}.${said === '' ? '' : ` It said: ${said.slice(0, 200)}`}${looked}`, seconds: took() }
      }
    }
    await mkdir(dirname(to), { recursive: true })
    // B406: whole or not there, never half a picture.
    await writeAtomic(to, await readFile(made))
    // The words it was made with stay beside the picture, as with the pictures made by hand.
    await writeAtomic(to.replace(/\.png$/i, '.prompt.txt'), prompt).catch(() => {})
    return { ok: true, seconds: took() }
  } catch {
    return { ok: false, why: 'The picture could not be made or kept.', seconds: took() }
  } finally {
    // Its own folder, made above under the temporary folder: nothing else is ever removed.
    if (dir !== null) await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}
