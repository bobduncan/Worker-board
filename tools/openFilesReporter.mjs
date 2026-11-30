// F39 (2026-11-21): a second reporter of node --test (tools/test.mjs gives it a file of its own): one JSON line per test file and per
// test as it is taken up (`dequeue`) and as it ends (`complete`), so the stall watchdog can name the files still open when a run
// hangs (on 2026-11-21 taskWindowPage.test.mjs hung inside a test for an hour and nothing said which file it was).
// 2026-11-30: and a `fail` line per failed case, with its full name (the groups around it too, which the log's list of failures leaves
// out), or per file that failed outside any case (`case` null), and one `summary` line when the run ends (src/testEvents.mjs reads
// them). A group or parent that failed only for a case in it is none, and neither is a todo. node --test gives these in the order of
// the files, so a file's may come after its `end` line (they wait for the files before it), and a stopped run may lack some.
import { basename } from 'node:path'

export default async function * openFilesReporter(source) {
  // Per file, the names of the tests and groups around the next one, by how deep they are.
  const around = new Map()
  for await (const { type, data } of source) {
    const file = typeof data?.file === 'string' ? data.file : null
    // The whole run's summary has no file (each file has one of its own too).
    if (type === 'test:summary' && file === null) yield `${JSON.stringify({ at: 'summary', tests: data?.counts?.tests ?? null })}\n`
    if (file === null) continue
    // The file itself is the item at nesting 0 that carries the file's own name (the bare name, or the whole path it was given by).
    const isFile = data.nesting === 0 && basename(String(data.name)) === basename(file)
    if (type === 'test:start') around.set(file, [...(around.get(file) ?? []).slice(0, data.nesting), String(data.name)])
    if (type === 'test:fail' && data.todo === undefined && data.details?.error?.failureType !== 'subtestsFailed') {
      yield `${JSON.stringify({ at: 'fail', file, case: isFile ? null : [...(around.get(file) ?? []).slice(0, data.nesting), String(data.name)] })}\n`
    }
    if (type !== 'test:dequeue' && type !== 'test:complete') continue
    // The end of a test that its timeout or its parent cancelled is `late`: it did not get done, so it is no progress of the run
    // (src/testEvents.mjs endings; a hang ends there too, and with a timer left its file stays open).
    const late = type === 'test:complete' && ['testTimeoutFailure', 'cancelledByParent'].includes(data.details?.error?.failureType)
    // P4 (keep the tests fast): a file's end carries how long the file took (its run as a whole), for the log's list of file times.
    const ms = isFile && type === 'test:complete' ? Number(data.details?.duration_ms) : NaN
    yield `${JSON.stringify({ at: type === 'test:dequeue' ? 'start' : 'end', file, test: isFile ? null : String(data.name).slice(0, 120), ...(Number.isFinite(ms) ? { ms } : {}), ...(late ? { late } : {}) })}\n`
  }
}
