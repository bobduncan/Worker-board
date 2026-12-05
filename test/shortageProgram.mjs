// B1707: a program of its own for writeShortage.test.mjs. It really opens files until no more can be opened (EMFILE: about
// 8,189 on Windows), then runs the board's reads and writes of kept files, and prints what came of each as JSON.
//   node test/shortageProgram.mjs <folder> good   the shortage lasts until every one of them ended
//   node test/shortageProgram.mjs <folder> ends   it ends while they try again (64 files are closed): in the first stage 150 ms after it started
//                                                 (nothing there depends on one meeting it), in every later stage on an event, never a clock
//                                                 (B1766): when the read or the write that must meet it has met EMFILE
// A shortage gives each read or write its error after its tries; nothing is emptied, torn, left beside or there twice.

import { closeSync, openSync } from 'node:fs'
import { mkdir, open, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { accountWatch } from '../src/appAccount.mjs'
import { allowCodeJobs } from '../src/codeJobs.mjs'
import { files as goalFiles, rewrite } from '../src/goalsWrite.mjs'
import { lagRecorder } from '../src/lag.mjs'
import { writeNames } from '../src/work/store.mjs'
import { again, appendLines, writeAtomic, writeUnflushed } from '../src/write.mjs'

const [dir, mode] = process.argv.slice(2)
const BOARD = '26b81206-0000-4000-8000-0000000000a1'
const OTHER = '7b36a87b-0000-4000-8000-0000000000b2'
const path = name => join(dir, name)

// The files as they were, each with its old text.
const old = {
  'full.json': '{"a":1}',
  'log.jsonl': '{"n":1}\n',
  'store/names.json': '{"names":{"old":1}}\n',
  'goals.md': '# Goals\n- [ ] G1 Old\n',
  'project/.claude/settings.local.json': '{"permissions":{"allow":["Old"]}}',
  'project2/.claude/settings.local.json': '{"permissions":{"allow":["Old"]}}',
  'store2/names.json': '{"names":{"old":1}}\n',
  'goals2.md': '# Goals\n- [ ] G1 Old\n',
  'lag2.jsonl': `${JSON.stringify({ at: '2000-01-01T00:00:00Z' })}\n${JSON.stringify({ at: new Date().toISOString() })}\n`,
  'lag.jsonl': `${JSON.stringify({ at: '2000-01-01T00:00:00Z' })}\n${JSON.stringify({ at: new Date().toISOString() })}\n`,
  'board/app-account.json': `${JSON.stringify({ account: BOARD, by: 'main chat', at: 1, kept: 'yes' })}\n`,
  'config.json': JSON.stringify({ lastKnownAccountUuid: OTHER }),
}
for (const [name, text] of Object.entries(old)) {
  await mkdir(join(path(name), '..'), { recursive: true })
  await writeFile(path(name), text)
}
await mkdir(path('claude-code-sessions'), { recursive: true })
await writeFile(path('filler.txt'), 'x')

let held = []
let code = null
const fills = [] // per shortage made: the stage, what stopped fill() and the files it held (B1766: a shortage never made says so)
const order = [] // per stage, the order of its shortage's start, what met it and its end (B1766: the measured order, shown when a check fails)
const mark = (stage, what) => order.push(`${stage}: ${what} @${Math.round(performance.now())}ms`)
const fill = (stage = 'first stage') => {
  const before = held.length
  for (;;) {
    try {
      held.push(openSync(path('filler.txt'), 'r'))
    } catch (error) {
      if (stage === 'first stage') code = error.code
      fills.push({ stage, code: error.code, count: held.length - before })
      mark(stage, `shortage made (${error.code} after ${held.length - before} files)`)
      return
    }
  }
}
const free = count => { for (const one of held.splice(0, count)) closeSync(one) }
const run = (name, work) => {
  const start = performance.now()
  return work().then(() => ({ name, out: 'worked' }), error => ({ name, out: error.code ?? error.message })).then(one => ({ ...one, ms: Math.round(performance.now() - start) }))
}
/** The first stage's shortage ends on a clock: its reads and writes only have to work; none of its checks needs one to meet the shortage. */
const endingByClock = () => (mode === 'ends' ? new Promise(done => setTimeout(() => { free(64); mark('first stage', 'shortage ended (clock)'); done() }, 150)) : null)
/** A later stage's shortage ends when the read or write that must meet it has (an event). */
const endingByEvent = (stage, why) => { if (mode === 'ends') { free(64); mark(stage, `shortage ended (${why})`) } }

fill()
const count = held.length
const ended = endingByClock()
const out = await Promise.all([
  run('read', () => again(() => readFile(path('full.json'), 'utf8'))),
  run('append', () => appendLines(path('log.jsonl'), '{"n":2}')),
  run('writeAtomic', () => writeAtomic(path('full.json'), '{"a":2}')),
  run('store item', async () => { const done = await writeNames(path('store'), { names: { new: 1 } }); if (!done.ok) throw Object.assign(new Error(done.why), { code: /EMFILE|ENFILE/.exec(done.why)?.[0] }) }),
  run('goal map', async () => { const done = await rewrite(path('goals.md'), before => ({ ok: true, text: `${before}- [ ] G2 New\n` }), goalFiles); if (!done.ok) throw new Error(done.why) }),
  run('project settings', async () => { const done = await allowCodeJobs({ project: path('project'), tools: ['New'] }); if (!done.ok) throw new Error(done.why) }),
  run('lag log', () => lagRecorder({ file: path('lag.jsonl'), cores: 1, probe: async () => null }).tidy()),
])
await ended
free(held.length)

/** The `wx` opens of a new file beside each target that ended with EMFILE (chat 1's review: proof that the write met the shortage). */
const shortAtWrite = {}
/**
 * B1766: the write's own open of a new file beside `target` (`<target>.<pid>.<hex>.tmp`, `wx`). Its first one starts the shortage of
 * `stage` (made first, then run: the write itself meets it), and the shortage ends on the first of them that met EMFILE: an event, so a
 * slow PC or a busy one gives the same answer. Each EMFILE it met is counted in `shortAtWrite[target]`.
 */
const watchedOpen = (target, stage) => {
  let started = false
  let met = false
  shortAtWrite[target] = 0
  return async (file, flags, ...rest) => {
    const isBeside = flags === 'wx' && String(file).startsWith(`${path(target)}.`) && String(file).endsWith('.tmp')
    if (isBeside && !started) { started = true; fill(stage); mark(stage, 'the write\'s first open beside starts') }
    try {
      return await open(file, flags, ...rest)
    } catch (error) {
      if (isBeside && error?.code === 'EMFILE') {
        shortAtWrite[target] += 1
        if (!met) { met = true; mark(stage, 'the write\'s open beside met EMFILE'); endingByEvent(stage, 'the write met it') }
      }
      throw error
    }
  }
}
/**
 * Real files, whose first read of `name` starts the shortage: a later read that meets it ends it (the read tries again and works), and
 * the write after them meets a shortage of its own, made at its first open of a new file beside `target`.
 */
const afterRead = (name, target) => {
  let started = false
  let met = false
  return {
    ...goalFiles,
    open: watchedOpen(target, `${name} write`),
    readFile: async (file, ...rest) => {
      try {
        const text = await readFile(file, ...rest)
        if (file === path(name) && !started) { started = true; fill(`${name} read`) }
        return text
      } catch (error) {
        if (started && !met && error?.code === 'EMFILE') { met = true; mark(`${name} read`, 'a read met EMFILE'); endingByEvent(`${name} read`, 'a read met it') }
        throw error
      }
    },
  }
}
/**
 * B1707 (chat 1's review of e9ed23bb): real files, whose first `wx` open of a new file beside `name` (`<name>.<pid>.<hex>.tmp`) starts
 * the shortage first and then runs: the write itself meets it, whatever it read before.
 */
const atWrite = name => ({ ...goalFiles, open: watchedOpen(name, `${name} write`) })
/** One write that meets the shortage itself (its read came before it), then the shortage ends. */
const afterItsRead = async (name, work) => {
  out.push(await run(name, work))
  await new Promise(done => setTimeout(done, 200))
  free(held.length)
}
// The project's settings, read before the shortage: a plain write would have emptied them.
await afterItsRead('project settings, after their read', async () => { const done = await allowCodeJobs({ project: path('project2'), tools: ['New'], fs: afterRead('project2/.claude/settings.local.json', 'project2/.claude/settings.local.json') }); if (!done.ok) throw new Error(done.why) })
await afterItsRead('store item, after its read', async () => { const done = await writeNames(path('store2'), { names: { new: 1 } }, atWrite('store2/names.json')); if (!done.ok) throw Object.assign(new Error(done.why), { code: /EMFILE|ENFILE/.exec(done.why)?.[0] }) })
await afterItsRead('goal map, after its read', async () => { const done = await rewrite(path('goals2.md'), before => ({ ok: true, text: `${before}- [ ] G2 New\n` }), atWrite('goals2.md')); if (!done.ok) throw new Error(done.why) })
const lagFiles = atWrite('lag2.jsonl')
await afterItsRead('lag log, after its read', () => lagRecorder({ file: path('lag2.jsonl'), cores: 1, probe: async () => null, write: (file, text) => writeUnflushed(file, text, lagFiles) }).tidy())
// The app's account record: its read of the app's config starts the shortage, so the record's own read and write meet it.
const watch = accountWatch({
  appSessions: () => path('claude-code-sessions'),
  setting: BOARD,
  record: path('board/app-account.json'),
  chatHome: dir,
  folders: async () => [],
  list: async () => ({ prefix: 'Game - ', main: 'Main' }),
  fs: afterRead('config.json', 'board/app-account.json'),
})
out.push(await run('app account', async () => { const taken = await watch.take(); if (!taken.ok) throw new Error(taken.why) }))
await new Promise(done => setTimeout(done, 200))
free(held.length)

const after = {}
for (const name of Object.keys(old)) after[name] = await readFile(path(name), 'utf8').catch(error => `(${error.code})`)
console.log(JSON.stringify({ code, count, out, old, after, shortAtWrite, fills, order }))
