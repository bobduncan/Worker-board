// B1638 (X93): the sync run's reads, as the board wires them so none of them holds its event loop (B1603), in one place that a test
// can look at: until then this stood in server.mjs, and a copy of the board with all of it undone passed every test. The run's
// children (git, the process listing) start in a thread of their own (src/spawnThread.mjs): on Windows each start holds the loop that
// makes it 0.4-1.7 s, about 15 of them per run. Its store is the one the board keeps (work/read.mjs `keptItemsOf`), not a whole read
// of its own. Its parts are blocks of the job 'sync' in the board's marks (src/rebuildMarks.mjs), so a stall names the one that held
// the loop: here the store's read and the JSON of its two files, in loop.mjs the rest.

import { windowsProcesses } from '../cpu.mjs'
import { gitRunner } from '../folders.mjs'
import { UNMARKED } from '../rebuildMarks.mjs'
import { spawnThread } from '../spawnThread.mjs'
import { basesNow, faultsNow } from '../work/check.mjs'
import { keptItemsOf } from '../work/read.mjs'
import { findLeftovers } from '../work/worktrees.mjs'

/**
 * The ports of the sync run that read (loop.mjs `syncRunner`): `{ marks, items, leftovers, processes, bases, branches, noted, memory }`.
 * `marks` the board's marks (`rebuildMarks()`); `keeper` its store keeper (`storeKeeper`; it throws without one: each run would read
 * the whole store anew) and `readFresh({ mark })` a whole read for when that cannot read, `before()` awaited before each; `repos()` the repositories the board knows, `leftoverRules()` what
 * worktrees.mjs `findLeftovers` takes beside them; `listsProcesses` whether the PC's processes are listed (else no `processes`).
 * `noted` is sync.json (B1708: `load` answers null for a file that is not there or can't be read, apart from an empty one; `kept(file, parse, report)` may call `report({ missing })`, true only for a file that is not there, and the old file is read only then, at the first read) and `memory` supervisor.json: `files` `{ sync, syncBefore, supervisor }` (`syncBefore` the sync.json of before
 * B482's review, read while the first is not there), `kept(file, parse)` reads one (its JSON, or null) and `write(file, text)` writes it.
 * `thread` makes the children's thread (the tests'). `items` and `memory.load` are read by the health summary and the incidents too:
 * a read is timed as sync's only when its caller hands in the marks (`{ mark }`, as the run does).
 */
export function syncPorts({ marks, keeper, readFresh, before = async () => {}, repos, leftoverRules, listsProcesses, files, kept, write, thread = spawnThread }) {
  if (typeof keeper !== 'function') throw new Error("sync needs the board's store keeper: without it each run reads the whole store anew")
  const mark = marks.job('sync')
  const children = thread({ block: mark.block })
  const run = gitRunner(children.run)
  const load = (part, file, timed, report) => kept(file, text => timed.sync(part, () => JSON.parse(text)), report)
  let readOnce = false // B1708: the old data/sync.json is read only at this process's first read, and only when sync.json is not there
  const save = (part, file, value) => write(file, mark.sync(part, () => JSON.stringify(value)))
  return {
    marks: mark,
    items: async ({ mark: timed = UNMARKED } = {}) => {
      await before()
      return keptItemsOf(keeper, readFresh, timed)
    },
    // Worktree clean-up (2026-10-24): the leftover worktrees of the repositories the board knows.
    leftovers: ({ items, now }) => findLeftovers({ ...leftoverRules(), repos: repos(), items, run, now }),
    // Leaked headless browsers (2026-11-13): the PC's processes with their threads and CPU, for the rule browsers.
    ...(listsProcesses ? { processes: () => windowsProcesses.list(children.run) } : {}),
    // B598: the base branches against their remotes' (the rule base-equal). P2 (T2.11): what stands in each repository (faults-gone).
    bases: () => basesNow({ repos: repos(), run }),
    branches: () => faultsNow({ repos: repos(), run }),
    // B482: what the main chat was told and since when a wait was seen, kept over a restart.
    noted: {
      load: async () => {
        const first = !readOnce
        readOnce = true
        let missing = false // a `kept` that does not say a file is not there (readKept's `missing`, ENOENT) never reads the old file
        const now = await load('syncRead', files.sync, mark, state => { missing = state.missing })
        // The old file only at the first read, and only when sync.json is not there (ENOENT): never when it is there and can't be read.
        const value = now ?? (first && missing ? await load('syncRead', files.syncBefore, mark) : null)
        // B1708: null (not there, or it can't be read) is told apart from an empty file: the runner counts its own memory once it has run.
        if (value === null) return null // not there, or it can't be read
        return {
          noted: Array.isArray(value?.noted) ? value.noted.filter(key => typeof key === 'string') : [],
          seen: value?.seen !== null && typeof value?.seen === 'object' ? value.seen : {},
        }
      },
      save: value => save('syncWrite', files.sync, value),
    },
    // The supervisor's own memory (its watch, the day's repairs, the rules' trips), beside sync.json and apart from it.
    memory: {
      load: ({ mark: timed = UNMARKED } = {}) => load('memoryRead', files.supervisor, timed),
      save: value => save('memoryWrite', files.supervisor, value),
    },
  }
}
