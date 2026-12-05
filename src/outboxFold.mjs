// B1717: the one fold of the outbox (data/outbox.jsonl), for every reader: the store, a reload, the save's held words and the
// stability records. The outbox is a log: a line with an id seen before changes that word. Since B1717 each line says who wrote it,
// `w`: "<process>-<number>", the number counting up in the order that process made its changes in memory. Two writes of one process
// can land in the file the other way round (appendLines reads the file's last byte, then appends, and nothing keeps two calls in
// order: the real case is word 337891eadd98818d, 31 October), so a word is its lines in the file's order, but the lines of one process
// keep their own order on the places they have. The same line counts once. A line without `w` (every line before B1717, and those of
// an older board during an update) keeps the file's order. No module is imported here: the save's guards read it too.

/** The process of a line's `w`, or '' for a line that names none. */
export const writerOf = line => (typeof line?.w === 'string' && line.w.lastIndexOf('-') > 0 ? line.w.slice(0, line.w.lastIndexOf('-')) : '')
/** The number of a line's `w` (NaN without one). */
export const numberOf = line => Number(typeof line?.w === 'string' ? line.w.slice(line.w.lastIndexOf('-') + 1) : NaN)

/**
 * The lines of each word, by id, in the file's order. The same line counts once: a second line with the same `w` and the same
 * text (a write tried again after it landed) is left out; a line of an older board that copied another's `w` differs in its text and
 * counts. `seen` holds the `w` of every line read.
 */
export function linesById(text) {
  const byId = new Map()
  const seen = new Set()
  const twice = new Set()
  for (const raw of String(text ?? '').split('\n')) {
    if (raw.trim() === '') continue
    let line
    try {
      line = JSON.parse(raw)
    } catch {
      // a line still being written, or torn by a power cut
      continue
    }
    if (line === null || typeof line !== 'object' || typeof line.id !== 'string') continue
    if (typeof line.w === 'string') {
      const key = `${line.w}\n${raw.trim()}`
      if (twice.has(key)) continue
      twice.add(key)
      seen.add(line.w)
    }
    const lines = byId.get(line.id)
    if (lines === undefined) byId.set(line.id, [line])
    else lines.push(line)
  }
  return { byId, seen }
}

/** The lines of one word put in order: each process's own lines in their own order, on the places its lines have. */
export function orderedLines(lines) {
  const places = new Map()
  lines.forEach((line, at) => {
    const writer = writerOf(line)
    if (writer === '' || !Number.isFinite(numberOf(line))) return
    if (places.has(writer)) places.get(writer).push(at)
    else places.set(writer, [at])
  })
  const ordered = [...lines]
  for (const ats of places.values()) {
    if (ats.every((at, n) => n === 0 || numberOf(lines[ats[n - 1]]) < numberOf(lines[at]))) continue
    const own = ats.map(at => lines[at]).sort((a, b) => numberOf(a) - numberOf(b))
    ats.forEach((at, n) => { ordered[at] = own[n] })
  }
  return ordered
}

/** One word of its lines: the fields of each line in order, the later one winning; `w` is the line's, never the word's. */
export function wordOf(lines) {
  const { w, ...word } = Object.assign({}, ...orderedLines(lines))
  return word
}

/** Every word of the outbox's text, in the order of their first lines (no field is asked of them). */
export const foldWords = text => [...linesById(text).byId.values()].map(wordOf)

/** A word the board can use: it has its text and the time it was said. */
export const isWord = message => typeof message?.text === 'string' && Number.isFinite(message?.at)

/** outbox.jsonl as the board's words. */
export const foldOutbox = text => foldWords(text).filter(isWord)
