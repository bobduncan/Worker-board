// B1864: the owed read of a board process that does not run the loops. Such a process never gains them, so its start's files that it
// could not read (server.mjs `owedFiles`) would stay owed for ever: its look reads them again (server.mjs, the look's `!owns` branch),
// beside the store's reload. It writes nothing; a gain may land while a read waits (any caller of the gate may gain the loops, and the
// gain reads every file itself), so a result is applied only while its file is still owed and another process still holds the loops
// (chat 1's review of B1864, 1; as src/store.mjs `rereadOf` does for the outbox). PURE but for the reads and applies it is handed.

/** The code a failed read gives the owed list: its error's, or "not readable". */
const codeOf = error => (typeof error?.code === 'string' ? error.code : 'not readable')

/**
 * Reads each of `reads` (`[{ file, read, apply }]`, in order) whose file is owed (`isOwed(file)`) while `mayApply()` (another process
 * holds the loops). `read()` gives `{ value }` or `{ code }` (a read that could not be done or a torn file left in place), or throws. After
 * the read, again only while the file is owed and `mayApply()`: a code owes it with that code (`owe(file, code)`); a value ends its owe
 * (`owe(file, null)`) and goes to `apply(value)`. Otherwise the result is dropped: the gain's own read decides. Answers the files read.
 */
export async function readOwed({ reads, isOwed, mayApply, owe }) {
  const done = []
  for (const { file, read, apply } of reads) {
    if (!isOwed(file) || !mayApply()) continue
    let got
    try {
      got = await read()
    } catch (error) {
      got = { code: codeOf(error) }
    }
    if (!isOwed(file) || !mayApply()) continue
    if (typeof got?.code === 'string') {
      owe(file, got.code)
      continue
    }
    owe(file, null)
    apply?.(got?.value ?? null)
    done.push(file)
  }
  return done
}
