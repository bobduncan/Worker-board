// B1638 (X93): the sync run's reads, as the board wires them so none of them holds its event loop (B1603), in one place that a test
// can look at: until then this stood in server.mjs, and a copy of the board with all of it undone passed every test. The run's
// children (git, the process listing) start in a thread of their own (src/spawnThread.mjs): on Windows each start holds the loop that
// makes it 0.4-1.7 s, about 15 of them per run. Its store is the one the board keeps (work/read.mjs `keptItemsOf`), not a whole read
// of its own. Its parts are blocks of the job 'sync' in the board's marks (src/rebuildMarks.mjs).

import { windowsProcesses } from '../cpu.mjs'
import { gitRunner } from '../folders.mjs'
import { spawnThread } from '../spawnThread.mjs'
import { basesNow, faultsNow } from '../work/check.mjs'
import { keptItemsOf } from '../work/read.mjs'
import { findLeftovers } from '../work/worktrees.mjs'

/**
 * The ports of the sync run that read (loop.mjs `syncRunner`): `{ marks, items, leftovers, processes, bases, branches, noted, memory }`.
 * `marks` the board's marks (`rebuildMarks()`); `keeper` its store keeper (`storeKeeper`) and `readFresh()` a whole read for
 * when that cannot read, `before()` awaited before each; `repos()` the repositories the board knows, `leftoverRules()` what
 * worktrees.mjs `findLeftovers` takes beside them; `listsProcesses` whether the PC's processes are listed (else no `processes`).
 * `noted` is sync.json and `memory` supervisor.json: `files` `{ sync, syncBefore, supervisor }` (`syncBefore` the sync.json of before
 * B482's review, read while the first is not there), `kept(file)` reads one (its JSON, or null) and `write(file, text)` writes it.
 * `thread` makes the children's thread (the tests').
 */
export function syncPorts({ marks, keeper, readFresh, before = async () => {}, repos, leftoverRules, listsProcesses, files, kept, write, thread = spawnThread }) {
  const mark = marks.job('sync')
  const children = thread({ block: mark.block })
  const run = gitRunner(children.run)
  return {
    marks: mark,
    items: async () => {
      await before()
      return keptItemsOf(keeper, readFresh)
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
        const value = (await kept(files.sync)) ?? (await kept(files.syncBefore))
        return {
          noted: Array.isArray(value?.noted) ? value.noted.filter(key => typeof key === 'string') : [],
          seen: value?.seen !== null && typeof value?.seen === 'object' ? value.seen : {},
        }
      },
      save: value => write(files.sync, JSON.stringify(value)),
    },
    // The supervisor's own memory (its watch, the day's repairs, the rules' trips), beside sync.json and apart from it.
    memory: {
      load: () => kept(files.supervisor),
      save: value => write(files.supervisor, JSON.stringify(value)),
    },
  }
}
