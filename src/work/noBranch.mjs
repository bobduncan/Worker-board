// B1833 (chat 1's review, 2): one rule, one place. A step's Branch that names no branch: no line, empty, spaces, `-`, or `none` in any
// case. Every reader of a step's Branch asks this (parked.mjs re-exports it for its callers); none writes the words out again
// (test/noBranchReads.test.mjs reads the sources). No imports, so any module may use it without a cycle.

/** F143: true when `branch` names no branch. PURE. */
export const isNoBranch = branch => typeof branch !== 'string' || branch.trim() === '' || branch.trim() === '-' || branch.trim().toLowerCase() === 'none'
