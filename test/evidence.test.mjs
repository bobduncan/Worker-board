// B357: the evidence picture every check shows: the reference left, the result right at the same height (the result
// never larger than it was taken), the step's id and title on top, the agreed points ticked green or red and the score
// beside its target below. Without a reference only the ticked list. It knows nothing of the game.

import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import test, { describe } from 'node:test'
import { deflateSync } from 'node:zlib'

import { browserArgs, browserEnv, browserFolder, CLEAN_RUN, closeLeft, evidenceHtml, findBrowser, outPath, parseArgs, pngSize, readPoints, renderEvidence, savedLines, shootPage } from '../tools/evidence.mjs'
import { runHere } from '../src/spawnThread.mjs'
import { tempDir } from './tempDir.mjs'

/** A plain PNG of one colour, made here so the test needs no picture files. */
function png(width, height, [r, g, b]) {
  const row = Buffer.alloc(1 + width * 3)
  for (let x = 0; x < width; x++) row.set([r, g, b], 1 + x * 3)
  const raw = Buffer.concat(Array.from({ length: height }, () => row))
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    return c >>> 0
  })
  const crc = bytes => {
    let c = 0xffffffff
    for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type, data) => {
    const head = Buffer.alloc(4)
    head.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const tail = Buffer.alloc(4)
    tail.writeUInt32BE(crc(body))
    return Buffer.concat([head, body, tail])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr.set([8, 2, 0, 0, 0], 8)
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

/**
 * F163b (chat 1, 2026-12-11: the file took 150 s of a gate): the stand-in shots and "it renders" run four at a time, in one group at the
 * file's end (together). None of them moves TEMP, and each has its own profile and folders, so the sweep of one never meets another's
 * browser (the sweep's case pins that). The real-browser cases that move TEMP run before them, one at a time.
 */
const togetherCases = []
const together = (name, options, fn) => { togetherCases.push([name, options, fn]) }
/**
 * F163b (chat 1's condition 1): a try meant to stall gets the short deadline; a try that must succeed keeps a load-safe one, so a gate on a
 * busy PC never turns it red.
 */
const STALL_MS = 1500
const LOAD_SAFE_MS = 15_000
/**
 * Shot options with a deadline of its own for each try, `[first, second]`: shootPage hands the same options to its second try, and each try
 * (shootOnce) reads timeoutMs once.
 */
const perTry = (options, [first, second = first]) => {
  let tries = 0
  return Object.defineProperty({ ...options }, 'timeoutMs', { enumerable: true, get: () => (tries++ === 0 ? first : second) })
}
/**
 * Chat 1, 2026-12-11 (the evidence-low gate, the PC on Low): a stand-in shot's start bound (startTries x 250 ms, for the port, /json and
 * the DevTools handshake each) is room only: a stand-in answers within milliseconds, and 8 tries' 2 s ran out under the gate's load ("No
 * DevTools connection." after 7.8 s). The shot's own deadline (STALL_MS, LOAD_SAFE_MS) is what a case times; a case that times the start
 * itself names its own count.
 */
const START_TRIES = 40
/**
 * Chat 1, 2026-12-11 (the same gate): a case's shots side by side, each waited for to its end also when one fails, and only then the
 * first failure in the list's order: with Promise.all the case ended at the first, its after() removed its folder, and a shot still
 * running made its picture's folder there again (shootPage makes it) and left one temp entry.
 */
const allEnded = async promises => {
  const ended = await Promise.allSettled(promises)
  const failed = ended.find(one => one.status === 'rejected')
  if (failed !== undefined) throw failed.reason
  return ended.map(one => one.value)
}
/** The shot folders of these profiles (each profile lies in its shot's folder), and whether they are gone. */
const foldersGone = profiles => profiles.every(profile => !existsSync(dirname(profile)))

test('the arguments name the pictures, the points, the score and where it goes', () => {
  const args = parseArgs(['--reference', 'ref.png', '--result', 'res.png', '--points', 'p.json', '--score', '63', '--target', '75', '--step', 'B314', '--title', 'Fight Bats', '--out', 'x.png'])
  assert.deepEqual(args, { reference: 'ref.png', result: 'res.png', points: 'p.json', score: 63, target: 75, step: 'B314', title: 'Fight Bats', out: 'x.png', height: 720 })
  assert.equal(parseArgs(['--result', 'r.png', '--points', '[]', '--step', 'B1', '--height', '540']).height, 540)
  assert.throws(() => parseArgs(['--result', 'r.png', '--step', 'B1']), /--points/)
  assert.throws(() => parseArgs(['--points', '[]']), /--step/)
  assert.throws(() => parseArgs(['--points', '[]', '--step', 'B1', '--score', 'lots']), /--score/)
  assert.throws(() => parseArgs(['--points', '[]', '--step', 'B1', '--colour', 'red']), /--colour/)
})

test('the points come as JSON or a file of it, each passed or failed', async () => {
  assert.deepEqual(await readPoints('[{"text":"Bats fly","result":"pass"},{"text":"The card says so","pass":false}]'), [
    { text: 'Bats fly', verdict: 'pass' },
    { text: 'The card says so', verdict: 'fail' },
  ])
  const dir = await mkdtemp(join(tmpdir(), 'evidence-points-'))
  try {
    const file = join(dir, 'points.json')
    await writeFile(file, JSON.stringify([{ text: 'One hit is enough', result: 'fail' }]))
    assert.deepEqual(await readPoints(file), [{ text: 'One hit is enough', verdict: 'fail' }])
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
  await assert.rejects(readPoints('[{"text":"no verdict"}]'), /pass, fail or ask/)
  await assert.rejects(readPoints('[{"result":"pass"}]'), /text/)
})

test('without --out the picture lands in the project\'s picture folder under the step', () => {
  const config = { project: join('C:', 'proj'), pictureRoots: ['art-inbox', 'pictures'] }
  assert.equal(outPath(config, { step: 'B314' }), join('C:', 'proj', 'art-inbox', 'B314', 'evidence.png'))
  assert.equal(outPath(config, { step: 'B314', out: 'here.png' }), 'here.png')
  assert.throws(() => outPath(config, { step: '../x' }), /step/)
})

test('the page holds the title, both pictures, the ticks in their colours and the score beside its target', () => {
  const html = evidenceHtml({
    step: 'B314', title: 'Fight <Bats>', reference: 'data:image/png;base64,AA', result: 'data:image/png;base64,BB', height: 720,
    points: [{ text: 'Bats fly', verdict: 'pass' }, { text: 'The card says so', verdict: 'fail' }], score: 63, target: 75,
  })
  assert.match(html, /B314/)
  assert.match(html, /Fight &lt;Bats&gt;/)
  assert.match(html, /id="reference"[^>]*src="data:image\/png;base64,AA"/)
  assert.match(html, /id="result"[^>]*src="data:image\/png;base64,BB"/)
  assert.match(html, /class="point pass"[^>]*>[\s\S]*?Bats fly/)
  assert.match(html, /class="point fail"[^>]*>[\s\S]*?The card says so/)
  assert.match(html, /63[\s\S]*75/)
  assert.match(html, /class="score below"/)
  assert.doesNotMatch(evidenceHtml({ step: 'B1', title: 't', result: 'data:,', points: [], score: 80, target: 75, height: 720 }), /class="score below"/)
  const list = evidenceHtml({ step: 'B2', title: 'A rule', points: [{ text: 'It holds', verdict: 'pass' }], height: 720 })
  assert.doesNotMatch(list, /<img/)
  assert.doesNotMatch(list, /class="score/)
})

test('B569: Before | After: both pictures, labelled, no points; the ticked list alone is refused', () => {
  assert.deepEqual(parseArgs(['--step', 'B5', '--before', 'b.png', '--after', 'a.png']), { title: '', step: 'B5', before: 'b.png', after: 'a.png', height: 720 })
  assert.throws(() => parseArgs(['--step', 'B5', '--before', 'b.png']), /--before and --after go together/)
  assert.throws(() => parseArgs(['--step', 'B5', '--after', 'a.png', '--before', 'b.png', '--result', 'r.png']), /no --reference or --result/)
  assert.throws(() => parseArgs(['--step', 'B5', '--points', '[]']), /none \(nothing on screen\)/)
  const config = { project: join('C:', 'proj'), pictureRoots: ['art-inbox'] }
  assert.equal(outPath(config, { step: 'B5', before: 'b.png' }), join('C:', 'proj', 'art-inbox', 'B5', 'before-after.png'))
  const html = evidenceHtml({ step: 'B5', title: 'Short cards', before: 'data:image/png;base64,AA', after: 'data:image/png;base64,BB', height: 720 })
  assert.match(html, /<figcaption>Before<\/figcaption><img id="reference"[^>]*src="data:image\/png;base64,AA"/)
  assert.match(html, /<figcaption>After<\/figcaption><img id="result"[^>]*src="data:image\/png;base64,BB"/)
  assert.doesNotMatch(html, /id="points"|agreed points/)
})

const browser = findBrowser()

/**
 * Chat 1, 2026-12-11 (B1643's gate, the PC on Low: idle priority on two cores): a real browser of this case got no screenshot answer within
 * the shot's 60 s, while its other shots took about 8 s. This case checks the picture's layout, not the stall (the F160 cases do, with
 * stand-ins): so it waits on the browser's answer, its shots' limit twice the 60 s that ran out (WAIT_MS), not the 60 s clock. A browser that
 * truly hangs still ends: the shot's own second try (F160), once its clean-up finished.
 */
const WAIT_MS = 120_000
const waits = options => renderEvidence({ ...options, timeoutMs: WAIT_MS })

together('it renders: reference left, result right at the same height, never above the result\'s own size, ticks below', { skip: browser === null && 'no Edge or Chrome on this PC' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'evidence-render-'))
  try {
    await writeFile(join(dir, 'ref.png'), png(400, 300, [200, 30, 30]))
    await writeFile(join(dir, 'big.png'), png(1280, 720, [30, 30, 200]))
    await writeFile(join(dir, 'small.png'), png(200, 100, [30, 200, 30]))
    const points = [{ text: 'First point', verdict: 'pass' }, { text: 'Second point', verdict: 'fail' }, { text: 'Third point', verdict: 'ask' }]

    const one = await waits({ browser, step: 'B9', title: 'A unit', reference: join(dir, 'ref.png'), result: join(dir, 'big.png'), points, score: 70, target: 75, height: 720, out: join(dir, 'one.png') })
    assert.equal(one.layout.reference.height, 720)
    assert.equal(one.layout.result.height, 720)
    assert.equal(one.layout.result.width, 1280)
    assert.equal(one.layout.reference.width, 960)
    assert.ok(one.layout.reference.x + one.layout.reference.width <= one.layout.result.x, 'the reference stands left of the result')
    assert.ok(one.layout.points.y >= one.layout.result.y + one.layout.result.height, 'the ticks stand below the pictures')
    assert.equal(one.layout.ticks, 3)
    assert.equal(one.layout.asks, 1)
    const size = pngSize(await readFile(join(dir, 'one.png')))
    assert.deepEqual(size, { width: one.layout.width, height: one.layout.height })

    const two = await waits({ browser, step: 'B9', title: 'A unit', reference: join(dir, 'ref.png'), result: join(dir, 'small.png'), points, height: 720, out: join(dir, 'two.png') })
    assert.equal(two.layout.result.height, 100, 'a small result is never enlarged')
    assert.equal(two.layout.reference.height, 100)

    // B569: the ticked list alone is no picture any more.
    await assert.rejects(renderEvidence({ browser, step: 'B9', title: 'A rule', points, height: 720, out: join(dir, 'three.png') }), /none \(nothing on screen\)/)

    // B569: Before | After, at one height, with no points below.
    const four = await waits({ browser, step: 'B9', title: 'A card', before: join(dir, 'ref.png'), after: join(dir, 'big.png'), height: 720, out: join(dir, 'four.png') })
    assert.equal(four.layout.reference.height, 720)
    assert.equal(four.layout.result.height, 720)
    assert.ok(four.layout.reference.x + four.layout.reference.width <= four.layout.result.x, 'before stands left of after')
    assert.equal(four.layout.points, null)
    assert.equal(four.layout.ticks, 0)
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('B369: a point only the person can judge is marked ask: its own colour, "for you", and counted apart', async () => {
  assert.deepEqual(await readPoints('[{"text":"Feels fast","result":"ask"},{"text":"Reads at 48 px","verdict":"pass"}]'), [
    { text: 'Feels fast', verdict: 'ask' },
    { text: 'Reads at 48 px', verdict: 'pass' },
  ])
  // The lines a result check keeps ("pass: ...") are read as they are.
  assert.deepEqual(await readPoints('["pass: One", "fail: Two", "ask: Three"]'), [
    { text: 'One', verdict: 'pass' }, { text: 'Two', verdict: 'fail' }, { text: 'Three', verdict: 'ask' },
  ])
  await assert.rejects(readPoints('["maybe: Four"]'), /pass, fail or ask/)
  const html = evidenceHtml({ step: 'B3', title: 'A look', points: [{ text: 'Bats fly', verdict: 'pass' }, { text: 'No card', verdict: 'fail' }, { text: 'Feels fast', verdict: 'ask' }], height: 720 })
  assert.match(html, /class="point ask"[^>]*>[\s\S]*?Feels fast[\s\S]*?for you/)
  assert.match(html, /1 pass · 1 fail · 1 for you, of 3 agreed points/)
  const colourOf = kind => html.match(new RegExp(`\\.${kind} \\.mark \\{ color: (#[0-9a-f]{6})`))[1]
  assert.notEqual(colourOf('ask'), colourOf('pass'), 'not green')
  assert.notEqual(colourOf('ask'), colourOf('fail'), 'not red')
  assert.match(evidenceHtml({ step: 'B4', title: 't', points: [{ text: 'x', verdict: 'pass' }], height: 720 }), /1 of 1 agreed points pass/)
})

test('F153: the browser\'s temporary folder is inside the shot\'s own folder', () => {
  const env = browserEnv(join('W', 'board-evidence-x'), { PATH: 'p', TEMP: 'T', TMP: 'T' })
  assert.deepEqual(env, { PATH: 'p', TEMP: join('W', 'board-evidence-x', 'tmp'), TMP: join('W', 'board-evidence-x', 'tmp'), TMPDIR: join('W', 'board-evidence-x', 'tmp') })
})

/** F149b: TEMP, TMP and TMPDIR pointed at `temp` for one test, and put back after it. */
const tempFor = (t, temp) => {
  const keep = { TEMP: process.env.TEMP, TMP: process.env.TMP, TMPDIR: process.env.TMPDIR }
  t.after(() => {
    for (const [key, value] of Object.entries(keep)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
  process.env.TEMP = process.env.TMP = process.env.TMPDIR = temp
}

/** F149b review 1: polls `found` every 250 ms until it answers, or `tries` run out (shootPage's start bound: 80, 20 s). */
const until = async (found, tries = 80) => {
  for (let i = 0; i < tries; i++) {
    const value = await found()
    if (value) return value
    await new Promise(done => setTimeout(done, 250))
  }
  return null
}

test('F149b, a checked case: what a fresh browser leaves (Cr24 packages, cv_debug.log, Importer_*, msedge*BITS) lands in its own folder, which goes', { skip: browser === null && 'no Edge or Chrome on this PC', timeout: 120_000 }, async t => {
  const temp = await browserTemp(t, 'f149b-left-')
  tempFor(t, temp)
  const { work, profile, env } = await browserFolder('f149b-browser-')
  assert.equal(dirname(work), temp)
  assert.deepEqual([env.TEMP, env.TMP, env.TMPDIR], [join(work, 'tmp'), join(work, 'tmp'), join(work, 'tmp')])
  assert.equal(profile, join(work, 'profile'))
  // shootPage's own start (browserArgs), and its bound: up to 20 s to come up under load, then up to 20 s more for what it leaves.
  const child = spawn(browser, browserArgs(profile), { stdio: 'ignore', windowsHide: true, env })
  let left = []
  try {
    assert.ok(await until(() => readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => null)), 'the browser did not start')
    left = (await until(async () => {
      const names = await readdir(join(work, 'tmp'))
      return names.some(name => /^[0-9a-f-]{36}\.tmp$|^cv_debug\.log$|^Importer_|BITS/i.test(name)) ? names : null
    })) ?? await readdir(join(work, 'tmp'))
  } finally {
    if (alive(child)) spawnSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore', windowsHide: true })
  }
  assert.ok(left.some(name => /^[0-9a-f-]{36}\.tmp$|^cv_debug\.log$|^Importer_|BITS/i.test(name)), `the browser left nothing known in its own TEMP: ${left.join(', ')}`)
  assert.deepEqual((await readdir(temp)).filter(name => name !== basename(work)), [], 'nothing beside its folder')
  await rm(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
  assert.deepEqual(await readdir(temp), [])
})

/** Whether a child this test started still runs, by node's own exit state: never a bare pid, which may be another process's by then (F163, 8). */
const alive = child => child.exitCode === null && child.signalCode === null

/**
 * F163 (chat 1's condition a): the processes whose command line holds `mark` (never this PowerShell); `mark` is unique to one test run
 * (its own temp folder's name and this process's pid), so no other process on the PC can match. `stop` ends them too.
 */
const marked = async (mark, stop = false) => {
  const answer = await runHere('powershell', ['-NoProfile', '-NonInteractive', '-Command', `@(Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -and $_.CommandLine.Contains('${mark.replace(/'/g, "''")}') } | ForEach-Object { ${stop ? 'Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue; ' : ''}$_.ProcessId }).Count`], { timeoutMs: 30_000 })
  return answer.error === null ? Number(answer.stdout.trim().split(/\s+/).at(-1)) : null
}

/**
 * F163 (chat 1, p2b): the folder of a test that starts a real browser (tempDir). Its first after() ends whatever still holds the folder in
 * its command line (marked: the folder is new to this run), before the removal runs. A fault that leaves a browser then fails the test by
 * its assertions: with a live browser holding and writing its folder, rm's retries walk the tree again at each level, without end in
 * practice, and the test never ended (2026-12-11, 6 min at ~2.7 cores; node's timeout of a test does not cover its after()).
 */
const browserTemp = async (t, prefix) => {
  let temp = null
  t.after(async () => { if (temp !== null) await marked(temp, true) })
  temp = await tempDir(t, prefix)
  return temp
}

/**
 * F163 (chat 1): `promise`'s end (null, or its error), or 'no end' once `ms` passed: a test's own bound on one wait, so a fault that
 * hangs fails by an assertion within it; an end by node's timeout of the test is no answer for a mutant.
 */
const within = (promise, ms) => {
  let timer
  return Promise.race([promise.then(() => null, error => error), new Promise(done => { timer = setTimeout(done, ms, 'no end') })]).finally(() => clearTimeout(timer))
}

// F163b: the one real-browser shot with a stand-in start before it; it also holds F153's and F149b review 5's checks: the shot leaves nothing
// in the TEMP it was started under, and no browser (a stall's clean-up is pinned on the stand-ins).
test('F149b (chat 4\'s finding): a start that fails is tried once more in a fresh folder, the first one ended; F153: nothing left in TEMP, no browser left', { skip: browser === null && 'no Edge or Chrome on this PC', timeout: 120_000 }, async t => {
  const temp = await browserTemp(t, 'f149b-start-')
  tempFor(t, temp)
  const profiles = []
  let first = null
  // The first start never comes up (a process that writes no DevToolsActivePort); the second is the real browser.
  const launch = (program, args, options) => {
    profiles.push(args.find(arg => arg.startsWith('--user-data-dir=')))
    if (profiles.length > 1) return spawn(program, args, options)
    first = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], options)
    return first
  }
  const out = join(temp, 'shot.png')
  // The page keeps the shot's own 60 s: under a gate's load (B1880's, 2026-12-11 09:14) a real browser's page overran a 12 s budget, and
  // F160's second try made a third start. The budget's start is pinned on the stand-in (F163, 11).
  // F153: the browser leaves its packages (Cr24 .tmp), cv_debug.log, Importer_* and BITS folders only a second or more after it starts: the
  // page takes 2 s.
  const shot = await shootPage({ browser, html: '<p>F149b</p>', layoutScript: 'new Promise(done => setTimeout(() => done({ width: 200, height: 100 }), 2000))', out, launch, startTries: 32 })
  assert.deepEqual(shot.layout, { width: 200, height: 100 })
  assert.ok((await readFile(out)).length > 0)
  assert.equal(shot.retried, undefined)
  assert.equal(profiles.length, 2)
  assert.notEqual(dirname(profiles[0]), dirname(profiles[1]), 'a fresh folder')
  assert.equal(alive(first), false, 'the first start was ended')
  assert.equal(await until(async () => (await marked(temp)) === 0, 4), true, 'no browser left')
  assert.deepEqual((await readdir(temp)).filter(name => name !== 'shot.png'), [], 'no Cr24 .tmp packages, logs or Importer/BITS folders, no shot folder')
})

together('F149b: a start that fails twice says so', { timeout: 60_000 }, async t => {
  const temp = await tempDir(t, 'f149b-fail-')
  const profiles = []
  const launch = (program, args, options) => {
    profiles.push(args.find(arg => arg.startsWith('--user-data-dir=')).slice('--user-data-dir='.length))
    return spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], options)
  }
  await assert.rejects(shootPage({ browser: 'no-browser', html: '<p>x</p>', layoutScript: '({ width: 1, height: 1 })', out: join(temp, 'x.png'), launch, startTries: 2 }), /The browser did not start\./)
  assert.equal(profiles.length, 2)
  assert.ok(foldersGone(profiles), 'both folders gone')
  assert.deepEqual(await readdir(temp), [])
})

together('F149b review 3: a DevTools upgrade that never answers ends within the start\'s bound, "No DevTools connection."', { timeout: 90_000 }, async t => {
  const temp = await tempDir(t, 'f149b-shake-')
  const profiles = []
  // A browser stand-in: /json names a page whose upgrade is taken and never answered (the case a stalled Edge leaves on Node 24).
  const sockets = []
  const server = createServer((request, response) => {
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify([{ type: 'page', webSocketDebuggerUrl: `ws://127.0.0.1:${server.address().port}/devtools/page/x` }]))
  })
  server.on('upgrade', (request, socket) => sockets.push(socket))
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  t.after(() => {
    for (const socket of sockets) socket.destroy()
    server.close()
  })
  const launch = (program, args, options) => {
    const profile = args.find(arg => arg.startsWith('--user-data-dir=')).slice('--user-data-dir='.length)
    profiles.push(profile)
    mkdirSync(profile, { recursive: true })
    writeFileSync(join(profile, 'DevToolsActivePort'), `${server.address().port}\n/devtools/browser/x`)
    return spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], options)
  }
  // The start's bound: 40 tries, 10 s for each of its waits (the port, /json, the handshake). Chat 1, 2026-12-11 (the PC on Low, a gate at
  // idle priority on two cores): with 4 tries (1 s) this case took 5 to 6 s, its process starved for seconds, and the stand-in, which
  // answers in this same process, lost to the bound: its /json answer came after the fetch's ("The browser has no page."), or the
  // handshake's timer ran before the upgrade was read. The port and /json answer at once, so their 10 s are only room for a starved
  // process; the handshake never answers, so its 10 s are waited, by design: the shot ends there.
  const shot = shootPage({ browser: 'stand-in', html: '<p>x</p>', layoutScript: '({ width: 1, height: 1 })', out: join(temp, 'x.png'), launch, startTries: 40 })
  const ended = await within(shot, 60_000)
  assert.notEqual(ended, 'no end', 'the shot ends by itself: the handshake has a bound')
  assert.match(ended?.message ?? '', /^No DevTools connection\.$/)
  // The upgrade was sent before the handshake's bound; the stand-in may read it a moment after the shot ended.
  for (const end = Date.now() + 10_000; sockets.length === 0 && Date.now() < end;) await sleep(50)
  assert.equal(sockets.length, 1, 'the upgrade reached the stand-in')
  assert.ok(foldersGone(profiles), 'its folder gone')
  assert.deepEqual(await readdir(temp), [])
})

/**
 * F160: a browser stand-in for shootPage. Each launch writes its DevToolsActivePort and starts a node process that only waits; /json
 * names a page of that launch, and its DevTools socket answers each call by `answer(launch, method)`: a result, 'hang' (no answer) or
 * 'close' (the connection ends), `{ devtoolsError }` (DevTools' own error answer) or, for Page.navigate, 'no load' (answered, but no
 * Page.loadEventFired). F163: `ignoreClose` never answers a close frame (a frozen browser); a launch's sockets end when its process
 * does, as a real browser's do; `grandchild` `{ mark, ranFile }`: each launch starts a child of its own with that mark and no profile,
 * which writes `ranFile` once it runs. F163b: asked to close (Browser.close), a launch's process ends by itself `exitAfterClose` ms later, as a
 * browser does (null: never, a browser whose close hangs); after a stall nothing asks it, and it runs until it is ended. An answer may be a promise. `atLaunch`: at each launch after
 * the first, whether the browser before still ran and its folder was still there. A stand-in is killed or counted as running only while
 * node has seen no end of it (F160 review, 1): its pid, once it ended, may be another process's.
 */
const standIn = async (t, answer, { ignoreClose = false, grandchild = null, exitAfterClose = 0 } = {}) => {
  const children = []
  const profiles = []
  const atLaunch = []
  const sockets = []
  const byLaunch = new Map()
  const server = createServer((request, response) => {
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify([{ type: 'page', webSocketDebuggerUrl: `ws://127.0.0.1:${server.address().port}/devtools/page/${children.length}` }]))
  })
  server.on('upgrade', (request, socket) => {
    sockets.push(socket)
    socket.on('error', () => {})
    const launch = Number(request.url.split('/').at(-1))
    ;(byLaunch.get(launch) ?? byLaunch.set(launch, []).get(launch)).push(socket)
    const accept = createHash('sha1').update(`${request.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
    const send = message => {
      const body = Buffer.from(JSON.stringify(message))
      const head = body.length < 126 ? Buffer.from([0x81, body.length]) : Buffer.from([0x81, 126, body.length >> 8, body.length & 255])
      socket.write(Buffer.concat([head, body]))
    }
    let buffered = Buffer.alloc(0)
    socket.on('data', chunk => {
      buffered = Buffer.concat([buffered, chunk])
      while (buffered.length >= 2) {
        const opcode = buffered[0] & 15
        let length = buffered[1] & 127
        let at = 2
        if (length === 126) {
          if (buffered.length < 4) return
          length = buffered.readUInt16BE(2)
          at = 4
        }
        if (buffered.length < at + 4 + length) return
        const mask = buffered.subarray(at, at + 4)
        const body = Buffer.from(buffered.subarray(at + 4, at + 4 + length)).map((byte, i) => byte ^ mask[i % 4])
        buffered = buffered.subarray(at + 4 + length)
        if (opcode === 8) {
          if (ignoreClose) continue
          return void socket.end()
        }
        if (opcode !== 1) continue
        const { id, method } = JSON.parse(body.toString('utf8'))
        const reply = what => {
          if (what === 'hang') return
          if (what === 'close') return void socket.destroy()
          if (what === 'no load') return void send({ id, result: {} })
          if (what?.devtoolsError !== undefined) return void send({ id, error: what.devtoolsError })
          send({ id, result: what })
          if (method === 'Page.navigate') send({ method: 'Page.loadEventFired', params: {} })
        }
        // An answer may come later (a promise).
        const what = answer(launch, method)
        if (typeof what?.then === 'function') what.then(reply)
        else reply(what)
        // F163b: asked to close, the browser ends by itself, as a real one does (`exitAfterClose` ms later).
        if (method === 'Browser.close' && exitAfterClose !== null) setTimeout(() => { const child = children[launch - 1]; if (child !== undefined && alive(child)) child.kill() }, exitAfterClose)
      }
    })
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  t.after(() => {
    for (const socket of sockets) socket.destroy()
    server.close()
    for (const child of children) if (alive(child)) spawnSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore', windowsHide: true })
  })
  if (grandchild !== null) t.after(() => marked(grandchild.mark, true))
  const launch = (program, args, options) => {
    const profile = args.find(arg => arg.startsWith('--user-data-dir=')).slice('--user-data-dir='.length)
    if (profiles.length > 0) atLaunch.push({ ran: alive(children.at(-1)), folder: existsSync(dirname(profiles.at(-1))) })
    profiles.push(profile)
    mkdirSync(profile, { recursive: true })
    writeFileSync(join(profile, 'DevToolsActivePort'), `${server.address().port}\n/devtools/browser/x`)
    const grand = grandchild === null ? null : `require('node:fs').writeFileSync(${JSON.stringify(grandchild.ranFile)}, ''); setTimeout(() => {}, 60000)`
    // Detached, as a real browser's children are: node puts each child it starts in a job that ends it with its parent (libuv's, kill on
    // close), so a child started without it died with the stand-in, and a taskkill without /T went unseen (F163's p4, 2026-12-11). A
    // browser starts its children itself, outside any job.
    const code = grand === null ? 'setTimeout(() => {}, 60000)' : `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(grand)}, '--', ${JSON.stringify(grandchild.mark)}], { stdio: 'ignore', windowsHide: true, detached: true }); setTimeout(() => {}, 60000)`
    const child = spawn(process.execPath, ['-e', code], options)
    children.push(child)
    const own = children.length
    child.on('exit', () => { for (const socket of byLaunch.get(own) ?? []) socket.destroy() })
    return child
  }
  return { launch, profiles, atLaunch, children }
}

/** F160: the stand-in's answers: the screenshot by `capture(launch)`, the layout by `evaluate`, every other call an empty result. */
const answers = (capture, evaluate = { result: { value: { width: 2, height: 2 } } }) => (launch, method) =>
  method === 'Page.captureScreenshot' ? capture(launch) : method === 'Runtime.evaluate' ? evaluate : {}
const picture = { data: png(2, 2, [0, 0, 0]).toString('base64') }

together('F160: a shot whose screenshot gets no answer within its own limit starts over once, the first browser ended and its folder gone before the second starts', { timeout: 60_000 }, async t => {
  const temp = await tempDir(t, 'f160-again-')
  // 2026-12-10 11:31 and 16:03: under a gate's load the second shot of "it renders" got no screenshot answer until its 60 s ran out.
  // The stalled try has the short deadline; the second, which must succeed, a load-safe one (F163b).
  const stand = await standIn(t, answers(launch => (launch === 1 ? 'hang' : picture)))
  const out = join(temp, 'shot.png')
  const shot = await shootPage(perTry({ browser: 'stand-in', html: '<p>x</p>', layoutScript: '({ width: 2, height: 2 })', out, launch: stand.launch, startTries: START_TRIES }, [STALL_MS, LOAD_SAFE_MS]))
  assert.deepEqual(shot.layout, { width: 2, height: 2 })
  assert.equal(shot.retried, 'a second try ran after the first: No picture: Page.captureScreenshot took too long: no answer within the shot\'s 1.5 s.', 'the first stall stays in the answer (F160 review, 3)')
  assert.equal(stand.profiles.length, 2, 'one more shot')
  assert.notEqual(dirname(stand.profiles[0]), dirname(stand.profiles[1]), 'in a fresh folder')
  assert.deepEqual(stand.atLaunch, [{ ran: false, folder: false }], 'the first browser was ended and its folder removed before the second started')
  assert.deepEqual(pngSize(await readFile(out)), { width: 2, height: 2 })
  assert.ok(foldersGone(stand.profiles), 'both folders gone')
})

together('F160: a second stall names the call that got no answer; a page that cannot be laid out, or a browser that closes the connection, is not tried again', { timeout: 60_000 }, async t => {
  const temp = await tempDir(t, 'f160-named-')
  const shoot = (stand, deadlines) => shootPage(perTry({ browser: 'stand-in', html: '<p>x</p>', layoutScript: '({ width: 2, height: 2 })', out: join(temp, 'x.png'), launch: stand.launch, startTries: START_TRIES }, deadlines))
  let resizes = 0
  const [twice, broken, closing, between, slowPage] = await Promise.all([
    standIn(t, answers(() => 'hang')),
    standIn(t, answers(() => picture, { exceptionDetails: { exception: { description: 'boom' } } })),
    standIn(t, answers(() => 'close')),
    // The connection ends at the second resize: the screenshot asked after it is answered at once, not waited for.
    standIn(t, (launch, method) => (method === 'Emulation.setDeviceMetricsOverride' && ++resizes === 2 ? 'close' : answers(() => picture)(launch, method))),
    // A layout that gets no answer within the limit is a stall too: tried once more.
    standIn(t, (launch, method) => (method === 'Runtime.evaluate' && launch === 1 ? 'hang' : answers(() => picture)(launch, method))),
  ])
  await allEnded([
    assert.rejects(shoot(twice, [STALL_MS]), /^Error: No picture: Page\.captureScreenshot took too long: no answer within the shot's 1\.5 s\. \(a second try ran after the first: No picture: Page\.captureScreenshot took too long: no answer within the shot's 1\.5 s\.\)$/m),
    assert.rejects(shoot(broken, [LOAD_SAFE_MS]), /The page could not be laid out: boom/),
    assert.rejects(shoot(closing, [LOAD_SAFE_MS]), /No picture: The browser closed the connection while Page\.captureScreenshot waited\./),
    assert.rejects(shoot(between, [LOAD_SAFE_MS]), /No picture: The browser closed the connection while Emulation\.setDeviceMetricsOverride waited\./),
    shootPage(perTry({ browser: 'stand-in', html: '<p>x</p>', layoutScript: '({ width: 2, height: 2 })', out: join(temp, 'slow', 'y.png'), launch: slowPage.launch, startTries: START_TRIES }, [STALL_MS, LOAD_SAFE_MS])),
  ])
  assert.equal(twice.profiles.length, 2, 'a stall is tried once more, and only once')
  assert.equal(broken.profiles.length, 1, 'a page that fails is not tried again')
  assert.equal(closing.profiles.length, 1, 'a browser that went away is not tried again')
  assert.equal(between.profiles.length, 1)
  assert.equal(slowPage.profiles.length, 2, 'a layout past the limit is tried once more')
  assert.ok(foldersGone([twice, broken, closing, between, slowPage].flatMap(stand => stand.profiles)), 'no browser folder left')
})

together('F160 review, 2: a page whose load never comes is a stall too: tried once more, and named Page.load', { timeout: 60_000 }, async t => {
  const temp = await tempDir(t, 'f160-load-')
  const shoot = (stand, name, deadlines) => shootPage(perTry({ browser: 'stand-in', html: '<p>x</p>', layoutScript: '({ width: 2, height: 2 })', out: join(temp, name), launch: stand.launch, startTries: START_TRIES }, deadlines))
  const withhold = when => (launch, method) => (method === 'Page.navigate' && when(launch) ? 'no load' : answers(() => picture)(launch, method))
  const [once, never] = await Promise.all([standIn(t, withhold(launch => launch === 1)), standIn(t, withhold(() => true))])
  const [shot] = await allEnded([
    shoot(once, 'once.png', [STALL_MS, LOAD_SAFE_MS]),
    assert.rejects(shoot(never, 'never.png', [STALL_MS]), /^Error: Page\.load took too long: no answer within the shot's 1\.5 s\. \(a second try ran after the first: Page\.load took too long: no answer within the shot's 1\.5 s\.\)$/m),
  ])
  assert.deepEqual(pngSize(await readFile(join(temp, 'once.png'))), { width: 2, height: 2 })
  assert.match(shot.retried, /^a second try ran after the first: Page\.load took too long/)
  assert.equal(once.profiles.length, 2, 'a load past the limit is tried once more')
  assert.deepEqual(once.atLaunch, [{ ran: false, folder: false }])
  assert.equal(never.profiles.length, 2, 'and only once')
  assert.ok(foldersGone([...once.profiles, ...never.profiles]), 'no browser folder left')
})

test('F160 review, 4: what is left of a browser is ended through the runner with a limit on each call, never one without', async () => {
  const calls = []
  const run = async (file, args, options) => {
    calls.push({ file, first: args[0], timeoutMs: options?.timeoutMs })
    return { code: null, stdout: '', stderr: '', error: 'timeout' }
  }
  // 4242 is no multiple of 4, so never a Windows pid: the real runner, by mistake, would end nothing.
  const child = { pid: 4242, exitCode: null, signalCode: null, kill: () => calls.push({ file: 'kill' }) }
  const cut = await closeLeft(child, 'C:/nowhere/profile', run)
  const limited = calls.filter(call => Number.isFinite(call.timeoutMs) && call.timeoutMs > 0 && call.timeoutMs <= 30_000)
  if (process.platform === 'win32') {
    assert.deepEqual(calls.map(call => call.file), ['taskkill', 'powershell'], 'the tree, then the profile\'s sweep')
    assert.equal(limited.length, 2, `each call has a limit of at most 30 s: ${JSON.stringify(calls)}`)
  } else assert.deepEqual(calls, [{ file: 'kill' }])
  // A browser that already ended is not killed again: its pid may be another process's now.
  calls.length = 0
  const sweepCut = await closeLeft({ ...child, exitCode: 0 }, 'C:/nowhere/profile', run)
  assert.deepEqual(calls.map(call => call.file), process.platform === 'win32' ? ['powershell'] : [])
  if (process.platform !== 'win32') return
  // F160 delta check (chat 1): closeLeft answers why it did not finish (null when it did), so a retry can wait on it.
  assert.equal(cut, 'taskkill got no answer within 20 s')
  assert.equal(sweepCut, 'the profile\'s sweep got no answer within 30 s')
  const answering = (kill, sweep) => async file => (file === 'taskkill' ? kill : sweep)
  const done = code => ({ code, stdout: '', stderr: '', error: null })
  assert.equal(await closeLeft(child, 'C:/nowhere/profile', answering(done(0), done(0))), null)
  assert.equal(await closeLeft(child, 'C:/nowhere/profile', answering(done(128), done(0))), null, 'taskkill\'s 128: the process was gone already')
  assert.equal(await closeLeft(child, 'C:/nowhere/profile', answering(done(1), done(0))), 'taskkill ended with 1')
  assert.equal(await closeLeft(child, 'C:/nowhere/profile', answering(done(0), { code: null, stdout: '', stderr: '', error: 'spawn powershell ENOENT' })), 'the profile\'s sweep did not run: spawn powershell ENOENT')
})

together('F160 delta check (chat 1): a stall or a failed start whose clean-up did not finish is not tried again, and says why', { skip: process.platform !== 'win32' && 'taskkill and the sweep are Windows only', timeout: 60_000 }, async t => {
  const temp = await tempDir(t, 'f160-left-')
  const cutRun = async () => ({ code: null, stdout: '', stderr: '', error: 'timeout' })
  const busy = async () => { throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' }) }
  const shoot = (stand, name, more) => shootPage({ browser: 'stand-in', html: '<p>x</p>', layoutScript: '({ width: 2, height: 2 })', out: join(temp, name), launch: stand.launch, timeoutMs: STALL_MS, startTries: START_TRIES, ...more })
  const [cut, locked] = await Promise.all([standIn(t, answers(() => 'hang')), standIn(t, answers(() => 'hang'))])
  // A start that never comes up, its taskkill cut by the limit.
  const notUp = []
  const notUpProfiles = []
  t.after(() => { for (const child of notUp) if (alive(child)) spawnSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore', windowsHide: true }) })
  // What the cut clean-ups left: the test removes it (after the line above has ended what ran in it).
  t.after(async () => { for (const profile of [...cut.profiles, ...locked.profiles, ...notUpProfiles]) await rm(dirname(profile), { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }) })
  const silent = (program, args, options) => {
    notUpProfiles.push(args.find(arg => arg.startsWith('--user-data-dir=')).slice('--user-data-dir='.length))
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], options)
    notUp.push(child)
    return child
  }
  const stalled = /^Error: No picture: Page\.captureScreenshot took too long: no answer within the shot's 1\.5 s\. /
  await allEnded([
    assert.rejects(shoot(cut, 'cut.png', { run: cutRun }), error => stalled.test(String(error)) && error.message.endsWith('(the clean-up did not finish: taskkill got no answer within 20 s; no second try ran)')),
    assert.rejects(shoot(locked, 'locked.png', { remove: busy }), error => stalled.test(String(error)) && error.message.endsWith('(the clean-up did not finish: its folder is still there (EBUSY); no second try ran)')),
    assert.rejects(shootPage({ browser: 'no-browser', html: '<p>x</p>', layoutScript: '({ width: 1, height: 1 })', out: join(temp, 'x.png'), launch: silent, startTries: 2, run: cutRun }), /^Error: The browser did not start, and its clean-up did not finish \(taskkill got no answer within 20 s\): no second start ran\.$/m),
  ])
  assert.equal(cut.profiles.length, 1, 'one start: the stalled browser may still run')
  assert.equal(locked.profiles.length, 1, 'one start: its folder is still there')
  assert.equal(notUp.length, 1, 'one start: the first may still run')
})

together('F163 (F160 review, small 2): the shot\'s deadline settles the shot itself, also when the browser ignores the close frame; the browser is still ended and its folder removed', { timeout: 60_000 }, async t => {
  const temp = await tempDir(t, 'f163-deadline-')
  // Node's WebSocket waits for the peer's close frame for as long as the connection lasts (probed, 2026-12-10: still CLOSING after 12 s), so a
  // frozen browser's connection ends only with the browser: closeLeft. The stand-in's sockets end with its process, as a browser's do.
  const stand = await standIn(t, answers(launch => (launch === 1 ? 'hang' : picture)), { ignoreClose: true })
  const shooting = shootPage(perTry({ browser: 'stand-in', html: '<p>x</p>', layoutScript: '({ width: 2, height: 2 })', out: join(temp, 'shot.png'), launch: stand.launch, startTries: START_TRIES }, [STALL_MS, LOAD_SAFE_MS]))
  // F163b: the test's own bound (within): a deadline that only closed the connection would wait on the frozen browser for good, and an end by
  // node's timeout is no answer for a mutant (F163b's round, p2).
  assert.equal(await within(shooting, 30_000), null, 'the shot ended within 30 s, with a picture')
  const shot = await shooting
  assert.match(shot.retried, /^a second try ran after the first: No picture: Page\.captureScreenshot took too long/)
  assert.equal(stand.profiles.length, 2)
  assert.deepEqual(stand.atLaunch, [{ ran: false, folder: false }], 'the first browser ended and its folder gone before the second started')
  await until(async () => stand.children.every(child => !alive(child)), 40)
  assert.deepEqual(stand.children.map(alive), [false, false], 'no browser left')
  assert.ok(foldersGone(stand.profiles), 'both folders gone')
})

together('F163 (small 3): a DevTools error answer or a screenshot with no data ends the shot with why, and is not tried again', { timeout: 60_000 }, async t => {
  const temp = await tempDir(t, 'f163-answers-')
  const shoot = (stand, name) => shootPage({ browser: 'stand-in', html: '<p>x</p>', layoutScript: '({ width: 2, height: 2 })', out: join(temp, name), launch: stand.launch, timeoutMs: LOAD_SAFE_MS, startTries: START_TRIES })
  const [refused, empty, unlaid] = await Promise.all([
    standIn(t, answers(() => ({ devtoolsError: { code: -32000, message: 'Unable to capture screenshot' } }))),
    standIn(t, answers(() => ({}))),
    standIn(t, answers(() => picture, { devtoolsError: { code: -32000, message: 'Execution context was destroyed.' } })),
  ])
  await allEnded([
    assert.rejects(shoot(refused, 'a.png'), /^Error: No picture: Unable to capture screenshot$/m),
    assert.rejects(shoot(empty, 'b.png'), /^Error: No picture: the browser sent none$/m),
    assert.rejects(shoot(unlaid, 'c.png'), /^Error: The page could not be laid out: Execution context was destroyed\.$/m),
  ])
  assert.deepEqual([refused, empty, unlaid].map(stand => stand.profiles.length), [1, 1, 1], 'none is tried again')
  assert.ok(foldersGone([refused, empty, unlaid].flatMap(stand => stand.profiles)), 'no browser folder left')
})

together('F163 (small 4): the browser\'s whole tree is ended, also a child of it that holds no profile', { skip: process.platform !== 'win32' && 'taskkill /T is Windows only', timeout: 60_000 }, async t => {
  const temp = await tempDir(t, 'f163-tree-')
  // The mark is this run's own (its temp folder's name and this pid): no other process on the PC can match it (chat 1's condition a).
  const mark = `f163-grandchild-${basename(temp)}-${process.pid}`
  const ranFile = join(temp, 'grandchild.ran')
  // The screenshot is answered once the browser's child runs, so the shot ends with that child alive. F163b: the browser does not end on
  // Browser.close (a close that hangs), so after its 2 s the shot ends it, and its whole tree with it (a browser that closes ends its own).
  const stand = await standIn(t, answers(async () => (await until(async () => existsSync(ranFile) || null, 80)) && picture), { grandchild: { mark, ranFile }, exitAfterClose: null })
  await shootPage({ browser: 'stand-in', html: '<p>x</p>', layoutScript: '({ width: 2, height: 2 })', out: join(temp, 'shot.png'), launch: stand.launch, timeoutMs: 25_000, startTries: START_TRIES })
  assert.ok(existsSync(ranFile), 'the stand-in browser\'s child ran')
  assert.equal(stand.profiles.length, 1)
  assert.equal(await marked(mark), 0, 'the browser\'s child is gone with it')
  assert.ok(foldersGone(stand.profiles), 'its folder gone')
})

together('F163 (small 6): a /json that never answers ends within the start\'s bound, "The browser has no page."', { timeout: 60_000 }, async t => {
  const temp = await tempDir(t, 'f163-json-')
  const profiles = []
  const held = []
  const server = createServer((request, response) => held.push(response))
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  const children = []
  t.after(() => {
    for (const response of held) response.destroy()
    server.closeAllConnections()
    server.close()
    for (const child of children) if (alive(child)) spawnSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore', windowsHide: true })
  })
  const launch = (program, args, options) => {
    const profile = args.find(arg => arg.startsWith('--user-data-dir=')).slice('--user-data-dir='.length)
    profiles.push(profile)
    mkdirSync(profile, { recursive: true })
    writeFileSync(join(profile, 'DevToolsActivePort'), `${server.address().port}\n/devtools/browser/x`)
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], options)
    children.push(child)
    return child
  }
  // The test's own bound (within): 1 s of /json (4 tries), then the clean-up; a /json without its bound fails here, not by node's timeout.
  const ended = await within(shootPage({ browser: 'stand-in', html: '<p>x</p>', layoutScript: '({ width: 1, height: 1 })', out: join(temp, 'x.png'), launch, startTries: 4 }), 15_000)
  assert.notEqual(ended, 'no end', 'the shot ended within 15 s')
  assert.match(String(ended), /^Error: The browser has no page\.$/m)
  assert.ok(held.length >= 1, 'the /json request reached the stand-in')
  assert.ok(foldersGone(profiles), 'its folder gone')
  assert.deepEqual(await readdir(temp), [])
})

together('F163 (smalls 1 and 9): the sweep ends what is left of a profile, its path quoted or not, through the default runner (runHere); F163b: never another case\'s', { skip: process.platform !== 'win32' && 'the sweep is Windows only', timeout: 60_000 }, async t => {
  assert.equal(CLEAN_RUN, runHere, 'closeLeft\'s and shootPage\'s default runner is runHere, with its limits off the loop')
  const temp = await tempDir(t, 'f163-sweep-')
  // The profile lies in this run's own temp folder: no other process on the PC holds its path (chat 1's condition a).
  const profile = join(temp, 'profile')
  const orphans = []
  t.after(() => { for (const child of orphans) if (alive(child)) spawnSync('taskkill', ['/F', '/PID', String(child.pid)], { stdio: 'ignore', windowsHide: true }) })
  // Chromium writes its children's command lines with the path quoted (src/supervisor/browsers.mjs profileOf): such a child outlives its parent.
  const leftover = flag => {
    const child = spawn(process.execPath, ['-e', '"setTimeout(()=>{},60000)"', '--', flag], { argv0: `"${process.execPath}"`, windowsVerbatimArguments: true, stdio: 'ignore', windowsHide: true })
    orphans.push(child)
  }
  leftover(`--user-data-dir="${profile}"`)
  leftover(`--user-data-dir=${profile}`)
  // F163b (chat 1's condition 2): the cases run four at a time, each with a shot folder of its own (browserFolder). Another case's browser,
  // its profile in a folder beside this one, quoted and not, is never the sweep's.
  const { work, profile: other } = await browserFolder('f163b-other-')
  t.after(() => rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  leftover(`--user-data-dir="${other}"`)
  leftover(`--user-data-dir=${other}`)
  assert.equal(await until(async () => (await marked(profile)) === 2 && (await marked(other)) === 2 || null, 40), true, 'the four run')
  assert.equal(await closeLeft({ pid: 4242, exitCode: 0, signalCode: null }, profile), null, 'the sweep finished')
  await until(async () => orphans.slice(0, 2).every(child => !alive(child)) || null, 40)
  assert.deepEqual(orphans.map(alive), [false, false, true, true], 'quoted and unquoted, both ended; the other case\'s two still run')
})

test('F163 (small 7): closeLeft waits for each of its calls: the sweep only after the taskkill answered, its answer only after the sweep\'s', { skip: process.platform !== 'win32' && 'taskkill and the sweep are Windows only' }, async () => {
  const held = []
  const run = file => new Promise(answer => held.push({ file, answer }))
  let settled = false
  // 4242 is no multiple of 4, so never a Windows pid.
  const closing = closeLeft({ pid: 4242, exitCode: null, signalCode: null }, 'C:/nowhere/profile', run).then(why => { settled = true; return why })
  const turn = () => new Promise(done => setImmediate(done))
  await turn()
  assert.deepEqual(held.map(call => call.file), ['taskkill'], 'the sweep waits for the taskkill')
  held[0].answer({ code: 0, stdout: '', stderr: '', error: null })
  await turn()
  assert.deepEqual(held.map(call => call.file), ['taskkill', 'powershell'])
  assert.equal(settled, false, 'closeLeft waits for the sweep')
  held[1].answer({ code: 0, stdout: '', stderr: '', error: null })
  assert.equal(await closing, null)
})

test('chat 1, 2026-12-11 (B1643\'s gate, the PC on Low): taskkill\'s 255 with the browser seen ended after it counts as finished, so a stall is tried again; with the browser still running, or another code, it does not', { skip: process.platform !== 'win32' && 'taskkill and the sweep are Windows only' }, async () => {
  const done = code => ({ code, stdout: '', stderr: '', error: null })
  // 4242 is no multiple of 4, so never a Windows pid. The browser ends a moment after taskkill answered, as node sees a killed tree's root.
  const endsAfter = (code, how, sweep = 0) => {
    const child = { pid: 4242, exitCode: null, signalCode: null }
    return closeLeft(child, 'C:/nowhere/profile', async file => {
      if (file === 'taskkill') setTimeout(() => Object.assign(child, how), 200)
      return done(file === 'taskkill' ? code : sweep)
    })
  }
  assert.equal(await endsAfter(255, { exitCode: 1 }), null, 'ended by its exit code')
  assert.equal(await endsAfter(255, { signalCode: 'SIGKILL' }), null, 'ended by a signal')
  // Seen running for as long as closeLeft looks (here 400 ms): the tree may live.
  const running = { pid: 4242, exitCode: null, signalCode: null }
  assert.equal(await closeLeft(running, 'C:/nowhere/profile', async file => done(file === 'taskkill' ? 255 : 0), 400), 'taskkill ended with 255')
  // Another code than 255 stays why it did not finish, also when the browser ended.
  assert.equal(await endsAfter(1, { exitCode: 1 }), 'taskkill ended with 1')
  // The sweep still counts after a 255.
  assert.equal(await endsAfter(255, { exitCode: 1 }, 1), 'the profile\'s sweep ended with 1')
})

test('F163 (small 10): the command\'s lines say where the picture is, and that a second try ran when one did', () => {
  const done = { out: 'C:/x/shot.png', layout: { width: 20, height: 10 } }
  assert.deepEqual(savedLines(done), ['saved C:/x/shot.png (20x10)'])
  assert.deepEqual(savedLines({ ...done, retried: 'a second try ran after the first: Page.load took too long' }), ['saved C:/x/shot.png (20x10)', 'a second try ran after the first: Page.load took too long'])
})

together('F163 (11, F149b): the page\'s budget starts at the DevTools connection: a start that lost 7 s leaves a 0.5 s page its whole 5.5 s', { timeout: 90_000 }, async t => {
  const temp = await tempDir(t, 'f163-budget-')
  // The stand-in's page takes its 0.5 s and little else (a real browser's overran 12 s under a gate's load, B1880): only a budget that
  // started before the connection (7 s lost, then 0.5 s) runs out. F163b: 5 s to spare on the real code, as the 5 s deadlines had.
  const settled = answers(() => picture)
  const stand = await standIn(t, (launch, method) => (method === 'Runtime.evaluate'
    ? new Promise(done => setTimeout(() => done({ result: { value: { width: 2, height: 2 } } }), 500))
    : settled(launch, method)))
  // The first start never comes up (a process that writes no DevToolsActivePort: 28 tries, 7 s); the second is the stand-in browser.
  let first = null
  let firstProfile = null
  t.after(() => { if (first !== null && alive(first)) spawnSync('taskkill', ['/F', '/T', '/PID', String(first.pid)], { stdio: 'ignore', windowsHide: true }) })
  const launch = (program, args, options) => {
    if (first !== null) return stand.launch(program, args, options)
    firstProfile = args.find(arg => arg.startsWith('--user-data-dir=')).slice('--user-data-dir='.length)
    first = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], options)
    return first
  }
  const shot = await shootPage({ browser: 'stand-in', html: '<p>x</p>', layoutScript: '({ width: 2, height: 2 })', out: join(temp, 'shot.png'), launch, timeoutMs: 5500, startTries: 28 })
  assert.equal(shot.retried, undefined, 'no second try: the page had its whole budget')
  assert.equal(stand.profiles.length, 1, 'two starts in all: the one that failed and the stand-in')
  assert.equal(alive(first), false, 'the first start was ended')
  assert.ok(foldersGone([firstProfile, ...stand.profiles]), 'both folders gone')
})

together('F163b (chat 1): a browser asked to close is given time to end by itself; after a stall it is ended at once', { skip: process.platform !== 'win32' && 'taskkill and the sweep are Windows only', timeout: 60_000 }, async t => {
  const temp = await tempDir(t, 'f163b-close-')
  // What closeLeft's runner was asked, and when (the real runner does the work).
  const recorder = () => {
    const calls = []
    return { calls, run: (file, args, options) => { calls.push({ file, at: Date.now() }); return runHere(file, args, options) } }
  }
  const [stalls, closes] = [recorder(), recorder()]
  const asked = []
  const [stalled, closer] = await Promise.all([
    standIn(t, answers(launch => (launch === 1 ? (asked.push(Date.now()), 'hang') : picture))),
    // It ends 300 ms after Browser.close, well inside the 2 s the shot gives it.
    standIn(t, answers(() => picture), { exitAfterClose: 300 }),
  ])
  await allEnded([
    shootPage(perTry({ browser: 'stand-in', html: '<p>x</p>', layoutScript: '({ width: 2, height: 2 })', out: join(temp, 'a.png'), launch: stalled.launch, startTries: START_TRIES, run: stalls.run }, [STALL_MS, LOAD_SAFE_MS])),
    shootPage({ browser: 'stand-in', html: '<p>x</p>', layoutScript: '({ width: 2, height: 2 })', out: join(temp, 'b.png'), launch: closer.launch, timeoutMs: LOAD_SAFE_MS, startTries: START_TRIES, run: closes.run }),
  ])
  // The stall's deadline runs out STALL_MS after the connection, a moment before its screenshot was asked; nothing asked that browser to
  // close, so its taskkill follows at once (a wait for it to end by itself would add 2 s).
  const kill = stalls.calls.find(call => call.file === 'taskkill')
  assert.ok(kill !== undefined, 'the stalled browser was ended')
  assert.ok(kill.at - (asked[0] + STALL_MS) < 1000, `the stalled browser's taskkill came ${kill.at - (asked[0] + STALL_MS)} ms after its deadline`)
  // Asked to close, the browser ended by itself: no taskkill, only the profile's sweep.
  assert.deepEqual(closes.calls.map(call => call.file), ['powershell'], 'no taskkill for a browser that ended by itself')
  assert.equal(alive(closer.children[0]), false)
  assert.ok(foldersGone([...stalled.profiles, ...closer.profiles]), 'the folders gone')
})

// F163b: no word of the tests' name patterns (F149b, F16x) in the group's own name, so a pattern picks its cases, not the whole group.
describe('the stand-in shots and "it renders", four at a time', { concurrency: 4 }, () => {
  for (const [name, options, fn] of togetherCases) test(name, options, fn)
})
