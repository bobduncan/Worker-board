// B1833 (chat 1's review, 2): one rule, one place. A step's Branch that names no branch: no line, empty, spaces, `-`, or `none` in any
// case. Every reader of a step's Branch asks this (parked.mjs re-exports it for its callers); none writes the words out again
// (test/noBranchReads.test.mjs reads the sources). No imports, so any module may use it without a cycle.

/**
 * F143: true when `branch` names no branch. PURE. Chat 1's review of B1833: only null and undefined are no branch for a value that is no
 * text; any other value (a number read from a step or a lane, such as 7) is its text, then checked. A caller that goes on with the name
 * takes `String(branch).trim()`.
 */
export const isNoBranch = branch => {
  if (branch === null || branch === undefined) return true
  const text = String(branch).trim()
  return text === '' || text === '-' || text.toLowerCase() === 'none'
}
