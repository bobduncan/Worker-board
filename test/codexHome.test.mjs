// Every Codex picture job runs with a clean CODEX_HOME of the board's own: no hooks, notify, plugins, MCP servers or
// marketplaces of the person's setup (they flash windows and steal focus). The tests use stand-ins and temp folders.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { cleanCodexHome, makePicture, prepareCodexHome, userCodexHome } from '../src/codex.mjs'

const FAKE = [process.execPath, join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'fake-codex.mjs')]
const USER_CONFIG = `model = "gpt-x"
model_reasoning_effort = "high"
notify = ["codex-computer-use.exe", "turn-ended"]

[hooks]
x = 1

[plugins."computer-use@bundled"]
enabled = true

[mcp_servers.node_repl]
command = "node"

[marketplaces.my-mods]
source = "x"

[windows]
sandbox = "elevated"
`

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'board-codexhome-test-'))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  const user = join(root, 'user')
  await mkdir(user)
  await writeFile(join(user, 'config.toml'), USER_CONFIG)
  await writeFile(join(user, 'auth.json'), '{"fake":"token"}')
  await writeFile(join(user, 'cap_sid'), 'S-1-fake')
  await writeFile(join(user, 'hooks.json'), '{"hooks":{}}')
  return { root, user, clean: join(root, 'data', 'codex-home') }
}

const snapshot = async dir => {
  const out = {}
  for (const name of await readdir(dir)) {
    const info = await stat(join(dir, name))
    out[name] = [info.size, info.mtimeMs, await readFile(join(dir, name), 'utf8')]
  }
  return out
}

test('the spawn gets CODEX_HOME = the clean folder, not the person\'s', async t => {
  const { root, user, clean } = await setup(t)
  const log = join(root, 'log.json')
  process.env.FAKE_CODEX_LOG = log
  t.after(() => { delete process.env.FAKE_CODEX_LOG })
  const made = await makePicture({ command: FAKE, prompt: 'x', images: [], to: join(root, 'v1.png'), seconds: 20, codexHome: clean, userHome: user })
  assert.equal(made.ok, true)
  const seen = JSON.parse(await readFile(log, 'utf8'))
  assert.equal(seen.codexHome, clean)
  assert.notEqual(seen.codexHome, user)
})

test('the clean config.toml holds the model and effort only, and on Windows the sandbox that needs no setup first', async t => {
  const { user, clean } = await setup(t)
  await prepareCodexHome({ home: clean, userHome: user })
  const text = await readFile(join(clean, 'config.toml'), 'utf8')
  // 2026-11-22: the elevated sandbox alone asked for its one-time setup at every command in the clean home (a popup each
  // time, and the picture's copy refused); the Codex app's own choice, MXC where Windows has it, needs none.
  const sandbox = process.platform === 'win32' ? '\n[features]\nprefer_mxc = true\n\n[windows]\nsandbox = "elevated"\n' : ''
  assert.equal(text, 'model = "gpt-x"\nmodel_reasoning_effort = "high"\n' + sandbox)
  for (const word of ['notify', 'hook', 'plugins', 'mcp_servers', 'marketplaces', 'computer']) assert.ok(!text.includes(word), word)
  assert.equal(await readFile(join(clean, 'cap_sid'), 'utf8'), 'S-1-fake')
})

test('auth.json is copied when missing or older, and the source is never written', async t => {
  const { user, clean } = await setup(t)
  const before = await snapshot(user)
  await prepareCodexHome({ home: clean, userHome: user })
  assert.equal(await readFile(join(clean, 'auth.json'), 'utf8'), '{"fake":"token"}')
  // An older copy is replaced, a newer one is kept.
  await writeFile(join(clean, 'auth.json'), 'old')
  await utimes(join(clean, 'auth.json'), new Date(2000, 1, 1), new Date(2000, 1, 1))
  await prepareCodexHome({ home: clean, userHome: user })
  assert.equal(await readFile(join(clean, 'auth.json'), 'utf8'), '{"fake":"token"}')
  await writeFile(join(clean, 'auth.json'), 'newer')
  await utimes(join(clean, 'auth.json'), new Date(2100, 1, 1), new Date(2100, 1, 1))
  await prepareCodexHome({ home: clean, userHome: user })
  assert.equal(await readFile(join(clean, 'auth.json'), 'utf8'), 'newer')
  // The person's folder: same files, sizes, times and words.
  assert.deepEqual(await snapshot(user), before)
})

test('the person\'s home is CODEX_HOME of the environment, else ~/.codex; the clean home is under LOCALAPPDATA, outside the board\'s folder', () => {
  assert.equal(userCodexHome({ CODEX_HOME: "D:/x" }), "D:/x")
  assert.ok(userCodexHome({}).split('\\').join('/').endsWith('/.codex'))
  // It holds a copy of the login: never inside the repo, so no copy or backup of the board carries it.
  const slash = path => path.split('\\').join('/').toLowerCase()
  assert.equal(slash(cleanCodexHome({ LOCALAPPDATA: 'C:\\Users\\p\\AppData\\Local' }, 'win32')), 'c:/users/p/appdata/local/worker-board/codex-home')
  const board = slash(fileURLToPath(new URL('..', import.meta.url)))
  const home = cleanCodexHome()
  assert.ok(!slash(home).startsWith(board), `${home} lies inside the board's folder`)
})

test('B1789: the clean home goes by LOCALAPPDATA at each use, never as it was when codex.mjs loaded (a board under test moves it)', { skip: process.platform !== 'win32' ? 'Windows only' : false }, async t => {
  // In a process of its own that loads codex.mjs with one Temp LOCALAPPDATA and then moves it to another: even with the home worked out
  // at load, nothing is written outside this test's folder (never the live board's codex-home).
  const root = await mkdtemp(join(tmpdir(), 'codex-home-at-use-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const [loaded, moved] = [join(root, 'loaded'), join(root, 'moved')]
  // Before its first write the child checks that every home it can reach lies in Temp: the one of its LOCALAPPDATA at load (a home
  // worked out at load would be that one) and the moved one (the review's O; chat 1's check of clean-up 3: in the child, so it can fail).
  const script = `const temp = require('node:os').tmpdir().toLowerCase()
  const outside = path => typeof path !== 'string' || !path.toLowerCase().startsWith(temp)
  if (outside(process.env.LOCALAPPDATA)) { console.error('LOCALAPPDATA at load lies outside Temp: ' + process.env.LOCALAPPDATA); process.exit(9) }
  import(${JSON.stringify(pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'codex.mjs')).href)}).then(async codex => {
    if (outside(codex.cleanCodexHome())) { console.error('the home at load lies outside Temp: ' + codex.cleanCodexHome()); process.exit(9) }
    process.env.LOCALAPPDATA = ${JSON.stringify(moved)}
    if (outside(codex.cleanCodexHome())) { console.error('the moved home lies outside Temp: ' + codex.cleanCodexHome()); process.exit(9) }
    await codex.prepareCodexHome({ userHome: ${JSON.stringify(join(root, 'user'))} })
    const read = await codex.generatedSince({ since: 0 })
    // Clean-up 3 (the B1789 review's J): a picture job's own default home, the one the board's only caller uses (no codexHome given).
    const made = await codex.makePicture({ command: ${JSON.stringify(FAKE)}, prompt: 'A shop screen', images: [], to: ${JSON.stringify(join(root, 'out', 'v1.png'))}, seconds: 20, userHome: ${JSON.stringify(join(root, 'user'))} })
    console.log(JSON.stringify({ folder: read.folder, made: made.ok }))
  })`
  const log = join(root, 'fake-codex.json')
  const run = spawnSync(process.execPath, ['-e', script], { env: { ...process.env, LOCALAPPDATA: loaded, FAKE_CODEX_LOG: log }, encoding: 'utf8', windowsHide: true })
  assert.equal(run.status, 0, run.stderr)
  assert.equal(JSON.parse(run.stdout).made, true, run.stdout)
  assert.equal(JSON.parse(await readFile(log, 'utf8')).codexHome, join(moved, 'worker-board', 'codex-home'), 'the picture job runs Codex with the home of the moment')
  assert.equal(await stat(join(moved, 'worker-board', 'codex-home')).then(found => found.isDirectory(), () => false), true, 'made under the LOCALAPPDATA of the moment')
  assert.equal(await stat(join(loaded, 'worker-board', 'codex-home')).then(() => true, () => false), false, 'not under the one it loaded with')
  assert.equal(JSON.parse(run.stdout).folder, join(moved, 'worker-board', 'codex-home', 'generated_images'), 'and read from there')
})
