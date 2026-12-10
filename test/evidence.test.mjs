// B357: the evidence picture every check shows: the reference left, the result right at the same height (the result
// never larger than it was taken), the step's id and title on top, the agreed points ticked green or red and the score
// beside its target below. Without a reference only the ticked list. It knows nothing of the game.

import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import test from 'node:test'
import { deflateSync } from 'node:zlib'

import { browserArgs, browserEnv, browserFolder, evidenceHtml, findBrowser, outPath, parseArgs, pngSize, readPoints, renderEvidence, shootPage } from '../tools/evidence.mjs'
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

test('it renders: reference left, result right at the same height, never above the result\'s own size, ticks below', { skip: browser === null && 'no Edge or Chrome on this PC' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'evidence-render-'))
  try {
    await writeFile(join(dir, 'ref.png'), png(400, 300, [200, 30, 30]))
    await writeFile(join(dir, 'big.png'), png(1280, 720, [30, 30, 200]))
    await writeFile(join(dir, 'small.png'), png(200, 100, [30, 200, 30]))
    const points = [{ text: 'First point', verdict: 'pass' }, { text: 'Second point', verdict: 'fail' }, { text: 'Third point', verdict: 'ask' }]

    const one = await renderEvidence({ browser, step: 'B9', title: 'A unit', reference: join(dir, 'ref.png'), result: join(dir, 'big.png'), points, score: 70, target: 75, height: 720, out: join(dir, 'one.png') })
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

    const two = await renderEvidence({ browser, step: 'B9', title: 'A unit', reference: join(dir, 'ref.png'), result: join(dir, 'small.png'), points, height: 720, out: join(dir, 'two.png') })
    assert.equal(two.layout.result.height, 100, 'a small result is never enlarged')
    assert.equal(two.layout.reference.height, 100)

    // B569: the ticked list alone is no picture any more.
    await assert.rejects(renderEvidence({ browser, step: 'B9', title: 'A rule', points, height: 720, out: join(dir, 'three.png') }), /none \(nothing on screen\)/)

    // B569: Before | After, at one height, with no points below.
    const four = await renderEvidence({ browser, step: 'B9', title: 'A card', before: join(dir, 'ref.png'), after: join(dir, 'big.png'), height: 720, out: join(dir, 'four.png') })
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

test('F153: a shot leaves no browser files in the temporary folder it was started under', { skip: browser === null && 'no Edge or Chrome on this PC', timeout: 120_000 }, async t => {
  const temp = await tempDir(t, 'f153-shot-')
  const keep = { TEMP: process.env.TEMP, TMP: process.env.TMP, TMPDIR: process.env.TMPDIR }
  t.after(() => {
    for (const [key, value] of Object.entries(keep)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
  process.env.TEMP = process.env.TMP = process.env.TMPDIR = temp
  const out = join(temp, 'shot.png')
  // The browser leaves its packages (Cr24 .tmp), cv_debug.log, Importer_* and BITS folders only a second or more after it starts: wait 2 s.
  await shootPage({ browser, html: '<p>F153</p>', layoutScript: 'new Promise(done => setTimeout(() => done({ width: 200, height: 100 }), 2000))', out })
  assert.ok((await readFile(out)).length > 0)
  assert.deepEqual((await readdir(temp)).filter(name => name !== 'shot.png'), [], 'no Cr24 .tmp packages, logs or Importer/BITS folders, no board-evidence- folder')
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
  const temp = await tempDir(t, 'f149b-left-')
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
    spawnSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore', windowsHide: true })
  }
  assert.ok(left.some(name => /^[0-9a-f-]{36}\.tmp$|^cv_debug\.log$|^Importer_|BITS/i.test(name)), `the browser left nothing known in its own TEMP: ${left.join(', ')}`)
  assert.deepEqual((await readdir(temp)).filter(name => name !== basename(work)), [], 'nothing beside its folder')
  await rm(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
  assert.deepEqual(await readdir(temp), [])
})

/** Whether process `pid` still runs. */
const runs = pid => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code !== 'ESRCH'
  }
}

test('F149b (chat 4\'s finding): a start that fails is tried once more in a fresh folder, the first one ended, and the page\'s budget starts at the connection', { skip: browser === null && 'no Edge or Chrome on this PC', timeout: 120_000 }, async t => {
  const temp = await tempDir(t, 'f149b-start-')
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
  // 8 s lost on the first start, then a page that takes 5 s: a budget of 12 s from the start would end the page (8 s, the second start, 5 s);
  // one from the connection leaves it 7 s to spare.
  const shot = await shootPage({ browser, html: '<p>F149b</p>', layoutScript: 'new Promise(done => setTimeout(() => done({ width: 200, height: 100 }), 5000))', out, timeoutMs: 12_000, launch, startTries: 32 })
  assert.deepEqual(shot.layout, { width: 200, height: 100 })
  assert.equal(profiles.length, 2)
  assert.notEqual(dirname(profiles[0]), dirname(profiles[1]), 'a fresh folder')
  assert.equal(runs(first.pid), false, 'the first start was ended')
  assert.deepEqual((await readdir(temp)).filter(name => name !== 'shot.png'), [], 'both folders gone')
})

test('F149b review 5: a page past its budget ends the shot with why', { skip: browser === null && 'no Edge or Chrome on this PC', timeout: 90_000 }, async t => {
  const temp = await tempDir(t, 'f149b-late-')
  tempFor(t, temp)
  await assert.rejects(shootPage({ browser, html: '<p>late</p>', layoutScript: 'new Promise(() => {})', out: join(temp, 'late.png'), timeoutMs: 3000 }), /took too long/)
  assert.deepEqual(await readdir(temp), [])
})

test('F149b: a start that fails twice says so', { timeout: 60_000 }, async t => {
  const temp = await tempDir(t, 'f149b-fail-')
  tempFor(t, temp)
  let starts = 0
  const launch = (program, args, options) => {
    starts += 1
    return spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], options)
  }
  await assert.rejects(shootPage({ browser: 'no-browser', html: '<p>x</p>', layoutScript: '({ width: 1, height: 1 })', out: join(temp, 'x.png'), launch, startTries: 2 }), /The browser did not start\./)
  assert.equal(starts, 2)
  assert.deepEqual(await readdir(temp), [])
})

test('F149b review 3: a DevTools upgrade that never answers ends within the start\'s bound, "No DevTools connection."', { timeout: 60_000 }, async t => {
  const temp = await tempDir(t, 'f149b-shake-')
  tempFor(t, temp)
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
    mkdirSync(profile, { recursive: true })
    writeFileSync(join(profile, 'DevToolsActivePort'), `${server.address().port}\n/devtools/browser/x`)
    return spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], options)
  }
  const began = Date.now()
  await assert.rejects(shootPage({ browser: 'stand-in', html: '<p>x</p>', layoutScript: '({ width: 1, height: 1 })', out: join(temp, 'x.png'), launch, startTries: 8 }), /No DevTools connection\./)
  assert.ok(Date.now() - began < 20_000, `took ${Date.now() - began} ms`)
  assert.equal(sockets.length, 1, 'the upgrade reached the stand-in')
  assert.deepEqual(await readdir(temp), [])
})
