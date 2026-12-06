// B1707 (chat 1's review): the kept limit readings (B640, the project's limit-readings file) read for a write back over the file.

import { readFile } from 'node:fs/promises'

import { keptReadingsOf } from './limits.mjs'
import { absentAs, again } from './write.mjs'

/**
 * B1707 (chat 1's review of 8929fb65): the kept readings for each state build. `look()` answers `{ readings, error }`: the readings
 * just read, or after a read that failed (`error`) the last ones read successfully ([] before the first), so a failed read never lifts
 * a limit's stop for that look. B1725 rebuilds these rules; this stays small.
 */
export function readingsKeeper(read) {
  let last = []
  return {
    async look() {
      try {
        last = await read()
        return { readings: last, error: null }
      } catch (error) {
        return { readings: last, error }
      }
    },
  }
}

/**
 * B1707 (chat 1's review of 8929fb65): the write back after a state build, for one `loops.run('limit-readings', ...)`: it throws the
 * look's read error (so the failure shows, and nothing is written over the kept file), writes `now` when it differs from what was
 * read, and otherwise does nothing; it counts as working only after a read that worked. B1725 (chat 1's review, finding 5): with
 * `reread` and `merge`, the file is read again here and `merge` (limits.mjs `keptReadings`) of what it holds now and `now` is written
 * when it differs from it, so a reading written beside the build (the hand's lookup) is never written over; a read that fails throws.
 */
export async function writeBackReadings({ look, now, write, reread = null, merge = null }) {
  if (look.error !== null) throw look.error
  if (reread === null || merge === null) {
    if (JSON.stringify(now) !== JSON.stringify(look.readings)) await write(JSON.stringify(now))
    return
  }
  const disk = await reread()
  const next = merge([...disk, ...now])
  if (JSON.stringify(next) !== JSON.stringify(disk)) await write(JSON.stringify(next))
}

/**
 * The kept readings of `file` for a write back over it. Only a file that is not there, or one that does not parse (as the page's
 * read), is none; any other error throws (tried again first), so the write never keeps the new reading alone. `read`: a test's.
 */
export async function keptReadingsForWrite(file, read = readFile) {
  const text = await again(() => read(file, 'utf8')).catch(absentAs(''))
  try {
    return keptReadingsOf(JSON.parse(text))
  } catch {
    return []
  }
}
