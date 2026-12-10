// The programs a file starts without `windowsHide: true` (a terminal window would pop up): for test/windowsHide.test.mjs, which has the
// why, and test/keeperStart.test.mjs. It is a file of its own, as no test file imports another (test/compareWithMain.test.mjs).

// F156 (review): the tests' seams start the real child through a parameter named `spawnChild` (src/codex.mjs, src/games.mjs,
// tools/perf/lag-probe.mjs), so that name is a start too. A call that hands it one object (src/keeperStart.mjs's `spawnChild({ dir })`,
// a seam of its own whose default starts hidden) is no spawn-shaped start: `(?!\s*\{)`.
const CALL = /(?<![.\w])(spawn|spawnSync|exec|execSync|execFile|execFileSync|fork|spawnChild)\s*\((?!\s*\{)/g

/** The child_process calls in `text` (a file that imports child_process) whose call has no windowsHide: `{ line, call }`. */
export function unhidden(text) {
  if (!/child_process/.test(text)) return []
  const found = []
  for (const match of text.matchAll(CALL)) {
    let depth = 0
    let end = match.index + match[0].length - 1
    for (; end < text.length; end += 1) {
      if (text[end] === '(') depth += 1
      else if (text[end] === ')' && (depth -= 1) === 0) break
    }
    const call = text.slice(match.index, end + 1)
    if (!/windowsHide/.test(call)) found.push({ line: text.slice(0, match.index).split('\n').length, call: call.replace(/\s+/g, ' ').slice(0, 120) })
  }
  return found
}
