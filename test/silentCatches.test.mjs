// B446: the result check of B404 found four catches left in server.mjs that swallowed their errors: asking the partner
// for a result check and the goal guard after a chat's checked, a picture's end after its making failed, and measuring
// the tasks inside the look. They now run through the loops' record (src/loops.mjs), so a failure shows on the page
// and is written to the log; no other catch in server.mjs drops an error without a reason (B467).

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const server = await readFile(join(HERE, '..', 'server.mjs'), 'utf8')

/** The text of server.mjs from `from` up to `to`, both found once. */
const part = (from, to) => {
  const start = server.indexOf(from)
  assert.ok(start >= 0, `server.mjs holds ${from}`)
  const end = server.indexOf(to, start)
  assert.ok(end > start, `server.mjs holds ${to} after ${from}`)
  return server.slice(start, end)
}

// B467: the result check of B446 found two more that gave a value instead (`() => []`, `() => ({ items: new Map() })`):
// a store or goal map it could not read was taken for an empty one. A catch that drops its error is now one of two,
// each with its reason; a read that may find nothing there says so with `absentAs` (only a missing file or folder).
/**
 * The handlers in `text` that never name the error they get: a `.catch(...)`, and the second handler of a
 * `.then(..., ...)` on one line, whose parameter is missing or unused in its body: the rest of its line, and the next
 * six lines when the line ends in a block's `{`. `[line, text]` each.
 */
const droppingHandlers = text => {
  const found = []
  const lines = text.split('\n')
  const check = (match, at, param) => {
    const row = text.slice(0, at).split('\n').length - 1
    const start = at + match.length
    const end = text.indexOf('\n', start) < 0 ? text.length : text.indexOf('\n', start)
    const rest = text.slice(start, end)
    const body = /\{\s*$/.test(rest) ? [rest, ...lines.slice(row + 1, row + 7)].join('\n') : rest
    if (param === undefined || !new RegExp(`\\b${param}\\b`).test(body)) found.push([row + 1, lines[row].trim()])
  }
  for (const one of text.matchAll(/\.catch\((?:\(\)|\(?(\w+)\)?) =>/g)) check(one[0], one.index, one[1])
  lines.forEach((line, i) => {
    const then = line.indexOf('.then(')
    if (then < 0 || /\bstat\(/.test(line)) return
    for (const one of line.slice(then).matchAll(/, (?:\(\)|\(?(\w+)\)?) =>/g)) {
      const at = lines.slice(0, i).join('\n').length + (i > 0 ? 1 : 0) + then + one.index
      check(one[0], at, one[1])
    }
  })
  return found
}

test('B467: no handler in server.mjs drops its error, apart from the settings queue and the refusal of a goal not reopened', () => {
  const dropped = droppingHandlers(server)
  assert.deepEqual(dropped.map(([, line]) => line), [
    '.catch(() => ({ ok: false, status: 500, why: `${about} could not be opened again: try once more.` }))',
    'settingsQueue = turn.catch(() => {})',
  ], dropped.map(([at, line]) => `${at}: ${line}`).join('\n'))
  // The queue's caller has the turn itself, with its error; the page is told the goal was not opened again.
  assert.match(part('const settingsTurn = run => {', 'const requests ='), /return turn\n/)
  assert.match(part('const openOverturnedGoal = async body => {', 'const workReads'), /return opened\n/)
})

test('B467: the rule finds a handler that drops its error in every form, and passes one that uses it', () => {
  const lines = droppingHandlers([
    'a().catch(() => [])',
    'b().catch(_ => null)',
    'c().catch(e => \'\')',
    'd().then(configProblem, () => \'gone\')',
    'e().then(text => text, error => null)',
    'f().catch(absentAs([]))',
    'g().catch(error => { loops.failed(\'g\', error); return [] })',
    'h().then(parse, error => (error?.code === \'ENOENT\' ? null : String(error)))',
    'stat(p).then(() => true, () => false)',
  ].join('\n')).map(([at]) => at)
  assert.deepEqual(lines, [1, 2, 3, 4, 5])
})

test('B467: a work store or goal map the server cannot read fails what needed it, never taken for an empty one', () => {
  assert.doesNotMatch(server, /readStore\(workDir\)\.catch/)
  const measure = part('const measureTasks = async state => {', 'const stepOf =')
  assert.match(measure, /const items = \(await readStore\(workDir\)\)\.items/)
  // The evaluations that run: unknown keeps the partner's effort as it is, instead of switching it.
  const focus = part('const focusNow = async body => {', 'const main = state.restart?.main ?? null')
  assert.match(focus, /const running = done\.ok \? await loops\.run\('evaluations', \(\) => evaluationsRunning\(/)
  assert.match(focus, /isKnown && running\.length === 0\) await partnerMode\(state, 'usual'/)
  assert.match(focus, /const back = isSameFocus \|\| !isKnown \|\| running\.length > 0 \? null :/)
})

test('B467: the app\'s folder, the kinds of idea, another board\'s task times and where the chats find the board are shown when they fail', () => {
  assert.match(server, /await loops\.run\('app-folder', \(\) => followApp\(config, process\.env, process\.platform\)\)/)
  assert.match(server, /readFile\(kindsFile, 'utf8'\)\.catch\(absentAs\(''\)\)\.catch\(error => \{ loops\.failed\('design-kinds', error\); return '' \}\)/)
  assert.match(server, /\.catch\(absentAs\(null\)\)\.catch\(error => \{ loops\.failed\('history', error\); return null \}\)/)
  assert.match(server, /loops\.failed\('bridge-note', error\)/)
})

test('T5.2 A6b (chat 1\'s review): the chat home\'s rules files that cannot be read show as a failing read, never as "no files"', async () => {
  assert.match(server, /files: \(await loops\.run\('home-files', \(\) => homeFilesNow\(config\)\)\) \?\? \[\]/)
  const { loopRecord, wordsOf } = await import('../src/loops.mjs')
  assert.equal(wordsOf('home-files'), 'reading the chat home\'s rules files')
  // As the server runs it: a read that throws gives [] for the note and leaves the failure on the record the page shows.
  const loops = loopRecord({ now: () => 0, write: () => {} })
  const files = (await loops.run('home-files', async () => { throw new Error('EACCES: CLAUDE.md') })) ?? []
  assert.deepEqual(files, [])
  assert.deepEqual(loops.failing().map(one => one.name), ['home-files'])
  assert.match(JSON.stringify(loops.failing()), /EACCES: CLAUDE\.md/)
  await loops.run('home-files', async () => [])
  assert.deepEqual(loops.failing(), [], 'a read that goes well clears it')
})

test('B446: the goal guard after a chat\'s checked runs as a loop', () => {
  const action = part('const workAction = async (body, as, trace = null, { kept = false } = {}) => {', 'if (done.ok && done.result.changed !== false)')
  // T9.1.1: no loop asks the Advisor for a result check any more: the work API makes the task.
  assert.doesNotMatch(action, /result-check|askResultCheck/)
  assert.match(action, /guardAfter\(`the check of \$\{body\.id\}`, body\.id\)/)
  assert.match(part('const guardAfter = (what, id) => {', '/** B359: the goal a checked item counts for'), /goalOf: goalOfChecked, guard: guardNow[\s\S]*afterAnswer\(\(\) => loops\.run\('guard', guarded\.run\)/)
  // A store the guard cannot read fails its loop, instead of counting no attempt as a success.
  const guard = part('const guardNow = async id => {', 'const toPartner = async')
  const goal = part('const goalOfChecked = async id => {', 'const openOverturnedGoal')
  for (const one of [guard, goal]) {
    assert.match(one, /await readStore\(workDir\)\)\.items/)
    assert.doesNotMatch(one, /readStore\(workDir\)\.catch/)
  }
})

test('B446: a picture whose making fails still gets its end, and its error is kept with the end\'s', () => {
  const making = part('loops.run(\'picture\'', 'const readState = cached(')
  assert.match(making, /^loops\.run\('picture', \(\) => work\(\)\.catch\(async error => \{/)
  assert.match(making, /ideas\.finish\(idea\.id, version\.n, \{ why: 'The picture could not be made\.' \}\)/)
  assert.match(making, /afterError\(error, ending, /)
  assert.match(making, /throw error/)
})

test('B446: measuring the tasks inside the look is a loop of its own; its failure does not stop the look', () => {
  const look = part('const look = () =>', 'const next = seenFromState(')
  assert.match(look, /await loops\.run\('measure', \(\) => measureTasks\(state\)\)/)
  assert.doesNotMatch(look, /measureTasks\(state\)\.catch/)
})
