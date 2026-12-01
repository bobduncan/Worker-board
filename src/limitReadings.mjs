// B1707 (chat 1's review): the kept limit readings (B640, the project's limit-readings file) read for a write back over the file.

import { readFile } from 'node:fs/promises'

import { keptReadingsOf } from './limits.mjs'
import { absentAs, again } from './write.mjs'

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
