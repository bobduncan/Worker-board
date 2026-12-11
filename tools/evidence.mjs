// B357: the evidence picture every check shows the person: the reference left, the result right at the same height,
// the step's id and title on top, the agreed points ticked green (pass), red (fail) or blue "for you" (ask, B369: a
// point only the person can judge) and the score beside its target
// below. Without a reference (work with nothing to see) it is the ticked list alone. It knows nothing of the project's
// work: the pictures, the points and the numbers come from the helper that checked it.
//
//   node tools/evidence.mjs --step B314 --title "Fight Bats" [--reference ref.png] [--result shot.png]
//                           --points points.json|'[{"text":"...","result":"pass|fail|ask"}]' [--score 63 --target 75]
//                           [--height 720] [--out picture.png]
//
// Both pictures are shown at one height: the result's own height, at most --height (play size, 720 unless given), so a
// result is never enlarged; the reference is scaled to it. Without --out the picture lands in the project's picture
// folder (the first of config.json's pictureRoots) under the step: <picture folder>/<step>/evidence.png, where the
// board shows it. It is drawn by a headless Edge or Chrome over the DevTools protocol, with a temporary profile, and
// that browser is closed in the same run, also when it fails (B266).
//
// B569 (I92: the picture "always shows 3 points pass"): a visible change is shown as the person sees it, Before | After,
// labelled, with no points (the recap card has one Checked line for them). The worker shoots <step>/before.png and
// after.png; the helper sets them side by side, landing at <picture folder>/<step>/before-after.png:
//
//   node tools/evidence.mjs --step B569 --title "Short cards" --before before.png --after after.png [--out picture.png]
//
// The ticked list alone (work with nothing to see) is no picture any more: such a check files its evidence as
// "none (nothing on screen)".

import { spawn } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { resolveStored } from '../src/projectPaths.mjs'
import { runHere } from '../src/spawnThread.mjs'

const BOARD = join(dirname(fileURLToPath(import.meta.url)), '..')
const VALUED = ['reference', 'result', 'before', 'after', 'points', 'score', 'target', 'step', 'title', 'out', 'height']
const NUMBERS = ['score', 'target', 'height']
const TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' }

/** The command's arguments; it throws with the reason on a wrong one. */
export function parseArgs(argv) {
  const args = { height: 720 }
  for (let i = 0; i < argv.length; i += 2) {
    const name = argv[i].replace(/^--/, '')
    if (!argv[i].startsWith('--') || !VALUED.includes(name)) throw new Error(`Unknown argument ${argv[i]}.`)
    const value = argv[i + 1]
    if (value === undefined) throw new Error(`--${name} needs a value.`)
    if (NUMBERS.includes(name)) {
      const number = Number(value)
      if (!Number.isFinite(number) || number < 0) throw new Error(`--${name} is a number.`)
      args[name] = number
    } else args[name] = value
  }
  if (args.step === undefined) throw new Error('--step is needed: the step the picture is for.')
  // B569: Before | After, both or neither, and never beside a reference.
  const isBeforeAfter = args.before !== undefined || args.after !== undefined
  if (isBeforeAfter && (args.before === undefined || args.after === undefined)) throw new Error('--before and --after go together: what the person saw, and what they see now.')
  if (isBeforeAfter && (args.reference !== undefined || args.result !== undefined)) throw new Error('A Before | After picture has no --reference or --result.')
  if (!isBeforeAfter && args.reference === undefined && args.result === undefined) throw new Error('Nothing to see: with no picture, file the evidence as "none (nothing on screen)".')
  if (!isBeforeAfter && args.points === undefined) throw new Error('--points is needed: the agreed points, each passed or failed.')
  return { title: '', ...args }
}

const VERDICTS = ['pass', 'fail', 'ask']

/**
 * The points from JSON text or a file of it, each { text, verdict: 'pass'|'fail'|'ask' }. A point is given as
 * { text, result } or { text, verdict } (pass, fail or ask: B369, a point only the person can judge), { text, pass:
 * true|false }, or as a result check keeps it, the line "pass: <text>".
 */
export async function readPoints(value) {
  const text = value.trimStart().startsWith('[') ? value : await readFile(value, 'utf8')
  const list = JSON.parse(text)
  if (!Array.isArray(list)) throw new Error('The points are a list.')
  return list.map((point, i) => {
    if (typeof point === 'string') {
      const line = point.match(/^\s*(\w+):\s*(.+)$/)
      if (line === null || !VERDICTS.includes(line[1].toLowerCase())) throw new Error(`Point ${i + 1} is not marked pass, fail or ask.`)
      return { text: line[2].trim(), verdict: line[1].toLowerCase() }
    }
    if (typeof point?.text !== 'string' || point.text.trim() === '') throw new Error(`Point ${i + 1} has no text.`)
    const verdict = typeof point.pass === 'boolean' ? (point.pass ? 'pass' : 'fail') : String(point.verdict ?? point.result ?? '').toLowerCase()
    if (!VERDICTS.includes(verdict)) throw new Error(`Point ${i + 1} is not marked pass, fail or ask.`)
    return { text: point.text, verdict }
  })
}

/** Where the picture goes: --out, or <project>/<first picture folder>/<step>/evidence.png (before-after.png, B569). */
export function outPath(config, { step, out, before }) {
  if (out !== undefined) return out
  if (!/^[\w-]+$/.test(step)) throw new Error(`The step "${step}" is no plain id.`)
  return resolveStored(config, `${config.pictureRoots[0]}/${step}/${before === undefined ? 'evidence.png' : 'before-after.png'}`)
}

/** A PNG's width and height, from its header. */
export function pngSize(bytes) {
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}

const escape = text => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/**
 * The page that is drawn; `reference` and `result` are picture addresses (data: URLs), either may be missing. B569:
 * `before` and `after` instead stand in their places, labelled Before and After, with no points below.
 */
export function evidenceHtml({ step, title, reference, result, before, after, points = [], score, target, height }) {
  const isBeforeAfter = before !== undefined && after !== undefined
  const figure = (id, caption, src) => (src === undefined ? '' : `<figure><figcaption>${caption}</figcaption><img id="${id}" alt="${caption}" src="${src}"></figure>`)
  if (isBeforeAfter) [reference, result] = [before, after]
  const [left, right] = isBeforeAfter ? ['Before', 'After'] : ['Reference', 'Result']
  const hasScore = score !== undefined
  const below = hasScore && target !== undefined && score < target
  const scoreLine = !hasScore ? '' : `<p class="score${below ? ' below' : ''}">Score ${escape(score)}${target === undefined ? '' : ` of target ${escape(target)}`}</p>`
  const count = verdict => points.filter(point => point.verdict === verdict).length
  // B369: with points for the person the line counts the three apart.
  const counted = count('ask') === 0 ? `${count('pass')} of ${points.length} agreed points pass`
    : `${count('pass')} pass · ${count('fail')} fail · ${count('ask')} for you, of ${points.length} agreed points`
  const MARKS = { pass: '✓', fail: '✗', ask: '?' }
  const ticks = points.map(point => `<li class="point ${point.verdict}"><span class="mark">${MARKS[point.verdict]}</span><span>${escape(point.text)}${point.verdict === 'ask' ? ' <span class="for-you">for you</span>' : ''}</span></li>`).join('')
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${escape(step)} evidence</title><style>
  html, body { margin: 0; background: #12141a; color: #e8e8ee; font: 18px/1.45 "Segoe UI", system-ui, sans-serif; }
  #sheet { display: inline-block; padding: 24px 28px 28px; min-width: 760px; box-sizing: border-box; }
  h1 { margin: 0 0 16px; font-size: 26px; } h1 .id { color: #8fb4ff; margin-right: 10px; }
  #pictures { display: flex; gap: 24px; align-items: flex-start; margin-bottom: 20px; }
  figure { margin: 0; } figcaption { color: #a0a5b0; font-size: 16px; margin-bottom: 6px; }
  img { display: block; image-rendering: auto; }
  .score { margin: 0 0 10px; font-size: 22px; font-weight: 700; color: #4caf73; } .score.below { color: #e05a4f; }
  .count { color: #a0a5b0; margin: 0 0 6px; }
  ul { list-style: none; margin: 0; padding: 0; } .point { display: flex; gap: 10px; margin: 4px 0; max-width: 1400px; }
  .mark { font-weight: 700; width: 18px; flex: none; } .pass .mark { color: #4caf73; } .fail .mark { color: #e05a4f; } .fail { color: #ffb3ab; }
  .ask .mark { color: #6fa8ff; } .ask { color: #c9dcff; } .for-you { color: #6fa8ff; font-size: 14px; font-weight: 700; margin-left: 6px; text-transform: uppercase; letter-spacing: .04em; }
</style></head><body><div id="sheet" data-height="${Number(height)}">
<h1><span class="id">${escape(step)}</span>${escape(title)}</h1>
${reference === undefined && result === undefined ? '' : `<div id="pictures">${figure('reference', left, reference)}${figure('result', right, result)}</div>`}
${isBeforeAfter ? '' : `<div id="points">${scoreLine}<p class="count">${counted}</p><ul>${ticks}</ul></div>`}
</div></body></html>`
}

/** In the page: both pictures at one height (the result's own, at most the play height), then where everything stands. */
const LAYOUT = `(async () => {
  const sheet = document.getElementById('sheet')
  const reference = document.getElementById('reference'), result = document.getElementById('result')
  const pictures = [reference, result].filter(Boolean)
  await Promise.all(pictures.map(img => img.decode()))
  const most = Number(sheet.dataset.height)
  const lead = result ?? reference
  const height = lead ? Math.min(lead.naturalHeight, most) : 0
  for (const img of pictures) {
    img.style.height = height + 'px'
    img.style.width = Math.round(img.naturalWidth * height / img.naturalHeight) + 'px'
  }
  await document.fonts.ready
  const box = el => { if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) } }
  const all = sheet.getBoundingClientRect()
  return { width: Math.ceil(all.width), height: Math.ceil(all.height), reference: box(reference), result: box(result), points: box(document.getElementById('points')), ticks: document.querySelectorAll('.point').length, asks: document.querySelectorAll('.point.ask').length }
})()`

/** A headless Edge or Chrome on this PC, or null; EVIDENCE_BROWSER names another. */
export function findBrowser(env = process.env, platform = process.platform, exists = existsSync) {
  if (env.EVIDENCE_BROWSER) return env.EVIDENCE_BROWSER
  const places = platform === 'win32'
    ? [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter(Boolean).flatMap(root => [join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), join(root, 'Google', 'Chrome', 'Application', 'chrome.exe')])
    : platform === 'darwin'
      ? ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
      : ['/usr/bin/microsoft-edge', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']
  return places.find(place => exists(place)) ?? null
}

const sleep = ms => new Promise(done => setTimeout(done, ms))

async function dataUrl(file) {
  const type = TYPES[extname(file).toLowerCase()]
  if (type === undefined) throw new Error(`${file}: a picture is a .png, .jpg, .webp or .gif.`)
  return `data:${type};base64,${(await readFile(file)).toString('base64')}`
}

/** F163 (F160's review, small 9): the runner closeLeft and shootPage end a browser with: runHere, its limits off the event loop. */
export const CLEAN_RUN = runHere

/** F160 (chat 1's review, 4): the limits of closeLeft's two calls; src/cpu.mjs and src/keeperStart.mjs cap their calls the same way. */
const KILL_LIMIT_MS = 20_000
const SWEEP_LIMIT_MS = 30_000
/** Chat 1, 2026-12-11: how long closeLeft looks for the browser's end after a taskkill that answered 255 (it looks every 100 ms). */
const ENDED_WAIT_MS = 10_000

/**
 * Ends what is left of the browser started with this profile: the first process's tree, then any by its profile. A browser node has
 * seen end is not killed again (its pid may be another process's by then).
 * F160 (chat 1's review, 4): both calls go through `run` (runHere, src/spawnThread.mjs) with a limit, never a spawnSync without one: a
 * stalled shot runs this twice, and a hung taskkill or WMI held the event loop with no bound. A limit ends only the call's first process,
 * which is all there is: taskkill and this PowerShell start no children of their own.
 * F160 (chat 1's delta check): answers null when all it ran finished (taskkill 0, or 128: the process was gone; the sweep 0), else why
 * not, in a few words: a retry starts only after a clean-up that finished.
 * F163 (small 1): the sweep knows the profile quoted too (user-data-dir="<profile>"), as Chromium writes its children's command lines
 * (src/supervisor/browsers.mjs profileOf): those outlive their parent.
 * Chat 1, 2026-12-11 (B1643's gate, the PC on Low): taskkill /T answers 255 when it could not end some process of the tree, also one that
 * ended by itself meanwhile (a browser's children end with it). That counts as finished once node sees the browser itself ended
 * (`endedWithin`, up to `endedWaitMs`): every process of a real Edge or Chrome holds its profile, so the sweep after it ends the rest.
 * Another code, or a browser still running, stays why it did not finish. Measured that evening: 2 of 8 real Edge trees ended this way
 * answered 255, each with the browser ended and nothing of its profile left.
 */
export async function closeLeft(child, profile, run = CLEAN_RUN, endedWaitMs = ENDED_WAIT_MS) {
  let why = null
  if (child.exitCode === null && child.signalCode === null) {
    if (process.platform === 'win32') {
      const killed = await run('taskkill', ['/F', '/T', '/PID', String(child.pid)], { timeoutMs: KILL_LIMIT_MS })
      const partly = finished(killed, [255]) && await endedWithin(child, endedWaitMs)
      if (!finished(killed, [0, 128]) && !partly) why = `taskkill ${unfinished(killed, KILL_LIMIT_MS)}`
    } else child.kill('SIGKILL')
  }
  if (process.platform !== 'win32') return why
  // Never this PowerShell itself, whose own command line holds the profile's path too.
  const path = profile.replace(/'/g, "''")
  const query = `Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -and ($_.CommandLine.Contains('user-data-dir=${path}') -or $_.CommandLine.Contains('user-data-dir="${path}"')) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`
  const swept = await run('powershell', ['-NoProfile', '-NonInteractive', '-Command', query], { timeoutMs: SWEEP_LIMIT_MS })
  if (why === null && !finished(swept, [0])) why = `the profile's sweep ${unfinished(swept, SWEEP_LIMIT_MS)}`
  return why
}
/** Whether node sees `child` ended (its exit code or signal) within `ms`, looking every 100 ms. */
const endedWithin = async (child, ms) => {
  for (const end = Date.now() + ms; child.exitCode === null && child.signalCode === null && Date.now() < end;) await sleep(100)
  return child.exitCode !== null || child.signalCode !== null
}
/** Whether a runHere answer finished with one of `codes`; and, when it did not, why in a few words. PURE. */
const finished = (answer, codes) => answer?.error === null && codes.includes(answer.code)
const unfinished = (answer, limitMs) => (answer?.error === 'timeout' ? `got no answer within ${limitMs / 1000} s` : answer?.error ? `did not run: ${answer.error}` : `ended with ${answer?.code}`)

/**
 * F153: the browser's environment: `env` with its temporary folder inside the shot's own `work` folder. A fresh headless Edge or Chrome
 * unpacks its built-in extensions through the TEMP it inherits and leaves each package there ("Cr24" GUID .tmp files, about four a shot:
 * 12,282 in the PC's Temp on 2026-12-10); in `work` they go when the shot removes it. PURE.
 */
export const browserEnv = (work, env = process.env) => {
  const temp = join(work, 'tmp')
  return { ...env, TEMP: temp, TMP: temp, TMPDIR: temp }
}

/**
 * F149b: the one rule for every browser the board starts (shootPage, tools/perf/video-probe, the tests that drive Edge themselves): a
 * new folder `work` in the temp folder named `prefix`, its profile inside, and the browser's environment (browserEnv) with its TEMP
 * made, so that removing `work` takes away all the browser left (Cr24 packages, cv_debug.log, Importer_* and msedge*BITS folders).
 */
export async function browserFolder(prefix, env = process.env) {
  const work = await mkdtemp(join(tmpdir(), prefix))
  const own = browserEnv(work, env)
  await mkdir(own.TEMP, { recursive: true })
  return { work, profile: join(work, 'profile'), env: own }
}

/**
 * The headless browser's start, for `profile`: 2026-11-13 (the rule browsers): no compat-layer relaunch, so the starting process stays
 * the browser's parent (a relaunched Edge has a dead stub for one). F149b: the one list of flags, also for the tests that start one.
 */
export const browserArgs = profile => ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check', '--edge-skip-compat-layer-relaunch', `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank']

/** F160: why a shot ended early; `stalled` when the shot's own limit ran out (shootPage then tries it once more). */
const shotError = (message, stalled) => Object.assign(new Error(message), { stalled })

/**
 * Draws `html` (a page of its own) into the picture `out` over a headless browser with a temporary profile, closed in the
 * same run also when it fails (B266). `layoutScript` runs in the page and answers { width, height }: the size of the
 * picture; `url` loads that address instead of `html` (B695: the step probe measures a running page); `viewport` is the size the page is laid out in first. B677: the goal demo draws through it too.
 * F160: a shot whose own limit ran out before an answer (under a gate's load about one in 400 got no screenshot answer: 2026-12-10
 * 11:31 and 16:03) starts over once, through the same start (shootOnce); by then its browser has ended and its folder is gone, as at
 * every end. A page that cannot be laid out, a browser that closed the connection or one that did not start is not tried again.
 * Chat 1's review, 3: the first stall stays: a picture after it answers `retried` (one line: a second try ran, and why), and an end of
 * the second try names the first in its message, so two stalls never read as one.
 * Chat 1's delta check: only a stall whose clean-up finished is tried again (`leftover`: why it did not); otherwise its error says so.
 */
export async function shootPage(options) {
  let first
  try {
    return await shootOnce(options)
  } catch (error) {
    if (error.stalled !== true) throw error
    if (error.leftover !== undefined) {
      error.message = `${error.message} (the clean-up did not finish: ${error.leftover}; no second try ran)`
      throw error
    }
    first = error
  }
  const retried = `a second try ran after the first: ${first.message}`
  try {
    return { ...(await shootOnce(options)), retried }
  } catch (error) {
    error.message = `${error.message} (${retried})`
    throw error
  }
}

/**
 * One shot of shootPage: its browser started in a folder of its own, and both gone again at its end. `run` and `remove` end the browser
 * and remove its folder (closeLeft's runner, fs rm). A failed shot whose clean-up did not finish carries why on its error (`leftover`).
 */
async function shootOnce({ browser = findBrowser(), html, url, layoutScript, viewport = { width: 1600, height: 900 }, out, timeoutMs = 60_000, launch = spawn, startTries = 80, run = CLEAN_RUN, remove = rm }) {
  if (browser === null) throw new Error('No Edge or Chrome found; name one in EVIDENCE_BROWSER.')
  // The shot's folder (browserFolder): its profile, its page and the browser's TEMP; a retried start gets a new one (F149b review 4).
  let folder = await browserFolder('board-evidence-')
  const page = () => join(folder.work, 'evidence.html')
  const start = async () => {
    if (url === undefined) await writeFile(page(), html)
    return launch(browser, browserArgs(folder.profile), { stdio: 'ignore', windowsHide: true, env: folder.env })
  }
  let child = await start()
  // F160 (chat 1's delta check): the browser ended and its folder gone: null, else why not.
  const clearOut = async () => {
    const why = await closeLeft(child, folder.profile, run)
    const failed = await remove(folder.work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).then(() => null, error => error)
    if (why !== null) return why
    if (existsSync(folder.work)) return `its folder is still there${failed === null ? '' : ` (${failed.code ?? failed.message})`}`
    return null
  }
  let failure = null
  let socket
  // F149b (chat 4's finding): the page's budget starts at the DevTools connection, not at the start: under load a file's second browser
  // took up to 30 s to start and ate the page's own waits ("No picture"). The start keeps its own limits.
  let deadline
  // F160: whether the shot's own limit ended it.
  let timedOut = false
  // F163b: whether the browser was asked to close (Browser.close): only then does it end by itself.
  let closing = false
  try {
    let port
    for (let attempt = 1; attempt <= 2 && port === undefined; attempt++) {
      if (attempt === 2) {
        // F149b: a start that failed is tried once more, in a fresh folder; the first browser and its folder end first (and only when
        // they did, chat 1's delta check).
        const left = await clearOut()
        if (left !== null) throw new Error(`The browser did not start, and its clean-up did not finish (${left}): no second start ran.`)
        folder = await browserFolder('board-evidence-')
        child = await start()
      }
      for (let i = 0; i < startTries && port === undefined; i++) {
        await sleep(250)
        try { port = (await readFile(join(folder.profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0].trim() } catch { /* not up yet */ }
      }
    }
    if (port === undefined) throw new Error('The browser did not start.')
    let target
    // F163 (small 6): /json has the start's bound as a whole (startTries x 250 ms): a DevTools HTTP handler that took the request and
    // never answers held each fetch up to undici's own 300 s.
    const jsonUntil = Date.now() + startTries * 250
    for (let i = 0; i < 40 && target === undefined && Date.now() < jsonUntil; i++) {
      try { target = (await (await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(Math.max(1, jsonUntil - Date.now())) })).json()).find(one => one.type === 'page') } catch { /* not yet */ }
      if (target === undefined) await sleep(250)
    }
    if (target === undefined) throw new Error('The browser has no page.')
    socket = new WebSocket(target.webSocketDebuggerUrl)
    // F149b review 3: the handshake has the start's bound too (a stalled upgrade never answers on Node 24).
    const shake = new Promise((open, fail) => { socket.addEventListener('open', open); socket.addEventListener('error', () => fail(new Error('No DevTools connection.'))) })
    shake.catch(() => {})
    let shakeTimer
    await Promise.race([shake, new Promise((_, fail) => { shakeTimer = setTimeout(() => fail(new Error('No DevTools connection.')), startTries * 250) })]).finally(() => clearTimeout(shakeTimer))
    // F160: what the shot waits for now, and why its connection ended: the shot's own limit (`stalled`) or the browser.
    let waitingFor = 'the page'
    let ended = null
    let id = 0
    const waiting = new Map()
    let failLoad = () => {}
    // The shot's end, once: every waiting call and the load answered with why. F163 (small 2): the deadline ends it itself, not through the
    // socket's 'close', which a browser that ignores the close frame never sends (Node's WebSocket then waits for as long as the connection
    // lasts); the connection ends with the browser, which the finally ends (closeLeft) as at every end.
    const endWith = error => {
      if (ended !== null) return
      ended = error
      for (const [, answer] of waiting) answer({ error })
      waiting.clear()
      failLoad(error)
    }
    deadline = setTimeout(() => {
      timedOut = true
      endWith(shotError(`${waitingFor} took too long: no answer within the shot's ${timeoutMs / 1000} s.`, true))
      socket.close()
    }, timeoutMs)
    socket.addEventListener('message', event => {
      const message = JSON.parse(event.data)
      if (message.id !== undefined && waiting.has(message.id)) { waiting.get(message.id)(message); waiting.delete(message.id) }
    })
    socket.addEventListener('close', () => endWith(timedOut
      ? shotError(`${waitingFor} took too long: no answer within the shot's ${timeoutMs / 1000} s.`, true)
      : shotError(`The browser closed the connection while ${waitingFor} waited.`, false)))
    // A call after the end is answered at once with why it ended (a socket that closed sends nothing, so it would wait forever).
    const send = (method, params = {}) => {
      waitingFor = method
      if (ended !== null) return Promise.resolve({ error: ended })
      return new Promise(answer => { const n = ++id; waiting.set(n, answer); socket.send(JSON.stringify({ id: n, method, params })) })
    }
    const loaded = new Promise((done, fail) => {
      socket.addEventListener('message', event => { if (JSON.parse(event.data).method === 'Page.loadEventFired') done() })
      failLoad = fail
    })
    loaded.catch(() => {})
    await send('Page.enable')
    await send('Emulation.setDeviceMetricsOverride', { width: viewport.width, height: viewport.height, deviceScaleFactor: 1, mobile: false })
    await send('Page.navigate', { url: url ?? pathToFileURL(page()).href })
    waitingFor = 'Page.load'
    await loaded
    const measured = await send('Runtime.evaluate', { expression: layoutScript, awaitPromise: true, returnByValue: true })
    if (measured.error instanceof Error) throw measured.error
    const layout = measured.result?.exceptionDetails === undefined ? measured.result?.result?.value : undefined
    if (layout === undefined) throw new Error(`The page could not be laid out: ${measured.error?.message ?? measured.result?.exceptionDetails?.exception?.description ?? 'no answer'}`)
    await send('Emulation.setDeviceMetricsOverride', { width: layout.width, height: layout.height, deviceScaleFactor: 1, mobile: false })
    const shot = await send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: layout.width, height: layout.height, scale: 1 }, captureBeyondViewport: true })
    if (shot.result?.data === undefined) throw shotError(`No picture: ${shot.error?.message ?? 'the browser sent none'}`, shot.error?.stalled === true)
    await mkdir(dirname(resolve(out)), { recursive: true })
    await writeFile(out, Buffer.from(shot.result.data, 'base64'))
    closing = true
    await send('Browser.close')
    return { out, layout }
  } catch (error) {
    failure = error
    throw error
  } finally {
    clearTimeout(deadline)
    socket?.close()
    // F163b: a browser asked to close gets up to 2 s to end by itself; after a stall or a failure nothing asked it, so it is ended at once.
    for (let i = 0; closing && i < 20 && child.exitCode === null && child.signalCode === null; i++) await sleep(100)
    const left = await clearOut()
    if (left !== null && failure instanceof Error) failure.leftover = left
  }
}

/** Draws the evidence picture into `out` and says where everything stands on it. */
export async function renderEvidence({ browser = findBrowser(), step, title = '', reference, result, before, after, points, score, target, height = 720, out, timeoutMs = 60_000 }) {
  if (browser === null) throw new Error('No Edge or Chrome found; name one in EVIDENCE_BROWSER.')
  if ([reference, result, before, after].every(file => file === undefined)) throw new Error('Nothing to see: with no picture, file the evidence as "none (nothing on screen)".')
  const address = async file => (file === undefined ? undefined : await dataUrl(file))
  const html = evidenceHtml({
    step, title, points, score, target, height,
    reference: await address(reference), result: await address(result), before: await address(before), after: await address(after),
  })
  return shootPage({ browser, html, layoutScript: LAYOUT, out, timeoutMs })
}

/** F163 (small 10): what the command prints after a shot: where the picture is, and a second try's line when one ran. PURE. */
export const savedLines = done => [`saved ${done.out} (${done.layout.width}x${done.layout.height})`, ...(done.retried === undefined ? [] : [done.retried])]

async function main() {
  const args = parseArgs(process.argv.slice(2))
  let out = args.out
  if (out === undefined) {
    const { loadConfig } = await import('../src/config.mjs')
    out = outPath(await loadConfig(join(BOARD, 'config.json')), args)
  }
  const done = await renderEvidence({ ...args, points: args.points === undefined ? [] : await readPoints(args.points), out })
  for (const line of savedLines(done)) console.log(line)
}

/** Whether this file is the command that was run: the same file, whatever path or letter case named it. */
function isCommand() {
  if (process.argv[1] === undefined) return false
  const same = path => { const real = realpathSync(resolve(path)); return process.platform === 'win32' ? real.toLowerCase() : real }
  try { return same(process.argv[1]) === same(fileURLToPath(import.meta.url)) } catch { return false }
}

if (isCommand()) {
  main().catch(error => { console.error(error.message); process.exit(1) })
}
