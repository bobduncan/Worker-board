// B1722: the mutants of the rule `unasked-stuck` (unaskedStuck.mjs, unaskedWord.mjs `unaskedStand`, watch.mjs, repair.mjs `unasked-note`,
// health.mjs). Each mutant is made in a scratch copy (a detached git worktree of HEAD, never the branch), its tests are run, and one that
// still passes is a test that bites nothing. Run through the queue: node tools/one-at-a-time.mjs yield:b1722-mutants -- node tools/mutants-unasked-stuck.mjs
// A copy is a git worktree of this repository at HEAD (clean tests green first, or no answer); it is taken away at the end.
import '../src/gitEnv.mjs' // first (F125)
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const copy = `${root}-mut`
const TESTS = ['test/supervisor/unaskedStuck.test.mjs', 'test/supervisor/unaskedWord.test.mjs']
const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', windowsHide: true })
const run = () => spawnSync(process.execPath, ['--test', ...TESTS], { cwd: copy, encoding: 'utf8', windowsHide: true, timeout: 600_000 })

const WORD = 'src/work/unaskedWord.mjs'
const STUCK = 'src/work/unaskedStuck.mjs'
const MUTANTS = [
  ['(a) is missing: three ended words make no incident', STUCK, "if (one.stand?.is === 'spent') found.push({ ...one, kind: 'lost', ms: 0 })", ''],
  ['(b) is missing: a word that arrived and nothing follows makes no incident', STUCK, "if (ms > limit || wasStuck) found.push({ ...one, kind: 'silent', ms: wasStuck ? Math.max(ms, limit) : ms })", ''],
  ['one ended word is enough for (a)', WORD, 'if (Math.max(0, ...words.map(tryOf)) < UNASKED_TRIES) return null\n  return { is: \'spent\'', "if (Math.max(0, ...words.map(tryOf)) < 1) return null\n  return { is: 'spent'"],
  ['a copy counts as a lost word (words, not tries)', WORD, 'if (Math.max(0, ...words.map(tryOf)) < UNASKED_TRIES) return null\n  return { is: \'spent\'', "if (words.length < UNASKED_TRIES) return null\n  return { is: 'spent'"],
  ['(b) counts from when the word was made', WORD, '{ at: message.deliveredAt ?? message.takenAt ?? message.at, typed: true }', '{ at: message.at, typed: true }'],
  ['paused time counts', STUCK, 'const from = afterPause(view.pause, one.stand.at)', 'const from = one.stand.at'],
  ['the board off time counts', STUCK, 'const ms = view.now - from - offBetween(view.gaps, from, view.now)', 'const ms = view.now - from'],
  ['a word that is only taken gets 60 minutes', STUCK, 'const limit = one.stand.typed ? UNASKED_ACT_MS : UNASKED_TAKEN_MS', 'const limit = UNASKED_ACT_MS'],
  ['a word that is only taken is never late', STUCK, "if (one.stand?.is !== 'arrived') continue", "if (one.stand?.is !== 'arrived' || !one.stand.typed) continue"],
  ['the hour begins again after a pause even for a wait stuck before it (the incident flickers gone and back)', STUCK, 'if (ms > limit || wasStuck)', 'if (ms > limit)'],
  ['the watch rule does not know what the main chat was told (the incident flickers)', 'src/supervisor/loop.mjs', 'observed: looked, noted: new Set(noted) }', 'observed: looked }'],
  ['a wait stuck is judged by the time to the last pause (two pauses within the hour file early)', STUCK, 'const wasStuck = noted.has(unaskedNoteKey(one.id, one.since))', 'const wasStuck = Number.isFinite(view.pause?.pausedSince) && view.pause.pausedSince - one.stand.at > limit'],
  ['the note of a lost wait closes no failed word', 'src/supervisor/rules/repair.mjs', "{ do: 'send', text, ...(close.length > 0 ? { close } : {}) }", "{ do: 'send', text }"],
  ['the text of a wait that stands on reads the minutes since the pause', STUCK, 'ms: wasStuck ? Math.max(ms, limit) : ms', 'ms'],
  ['the key has no start of the wait', 'src/supervisor/rules/watch.mjs', 'key: `unasked-stuck ${one.id} ${one.since}`', 'key: `unasked-stuck ${one.id}`'],
  ['the key has the time of the look', 'src/supervisor/rules/watch.mjs', 'key: `unasked-stuck ${one.id} ${one.since}`', 'key: `unasked-stuck ${one.id} ${view.now}`'],
  ['the health line always belongs to the rule', STUCK, "export const canActOn = (view, id) => ['arrived', 'spent'].includes(unaskedWaitsOf(view).find(one => one.id === id)?.stand?.is)", 'export const canActOn = () => true'],
  ['the main chat gets no note', 'src/supervisor/rules/repair.mjs', 'return unaskedStuckOf(view, noted).flatMap(one => {', 'return [].flatMap(one => {'],
  ['the main chat gets a note at each look', 'src/supervisor/rules/repair.mjs', 'const key = unaskedNoteKey(one.id, one.since)', 'const key = `${unaskedNoteKey(one.id, one.since)} ${view.now}`'],
  ['both kinds get the same text', STUCK, 'const main = wait.answered === true', 'const main = false'],
]

// --check: no copy, no test run; only that each pattern is in the head's code exactly once (the dry check before a commit).
if (process.argv.includes('--check')) {
  const wrong = MUTANTS.filter(([, file, from]) => readFileSync(join(root, file), 'utf8').split(from).length !== 2)
  for (const [name] of wrong) console.log(`NO SINGLE HIT: ${name}`)
  console.log(wrong.length === 0 ? `all ${MUTANTS.length} patterns hit once` : `${wrong.length} patterns do not hit once`)
  process.exit(wrong.length === 0 ? 0 : 1)
}

// A run the queue stopped (a yield gives way to a gate) leaves its copy behind with a mutant applied: it is this tool's own detached worktree of
// this repository, so it is put back and taken away by the board's tool (a link in it, never what it points to), never by --force.
if (existsSync(copy)) {
  const listed = git('worktree', 'list', '--porcelain').split('\n').some(line => line.startsWith('worktree ') && resolve(line.slice(9).trim()) === resolve(copy))
  if (!listed) throw new Error(`${copy} is there and is no worktree of this repository: take it away by hand`)
  execFileSync('git', ['-C', copy, 'checkout', '--', '.'], { stdio: 'inherit', windowsHide: true })
  execFileSync(process.execPath, [join(root, 'tools', 'remove-task-folder.mjs'), copy], { stdio: 'inherit', windowsHide: true })
}
git('worktree', 'add', '--detach', copy, 'HEAD')
let bad = 0
try {
  const control = run()
  if (control.status !== 0) throw new Error(`the control run fails:\n${control.stdout.slice(-1500)}`)
  for (const [name, file, from, to] of MUTANTS) {
    const path = join(copy, file)
    const text = readFileSync(path, 'utf8')
    if (text.split(from).length !== 2) throw new Error(`${name}: ${text.split(from).length - 1} hits in ${file}`)
    writeFileSync(path, text.replace(from, () => to))
    try {
      const result = run()
      const failed = (/^✖ (.*)$/m.exec(result.stdout)?.[1] ?? '').slice(0, 110)
      if (result.status === 0) { bad += 1; console.log(`SURVIVED: ${name}`) } else console.log(`caught: ${name} → ${failed}`)
    } finally {
      writeFileSync(path, text)
    }
  }
} finally {
  // The copy is taken away by the board's tool (a link in it, never what it points to).
  execFileSync(process.execPath, [join(root, 'tools', 'remove-task-folder.mjs'), copy], { stdio: 'inherit', windowsHide: true })
}
console.log(bad === 0 ? `all ${MUTANTS.length} mutants caught` : `${bad} mutants survived`)
process.exit(bad === 0 ? 0 : 1)
