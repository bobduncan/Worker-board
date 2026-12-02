// F134 (2026-12-01): a test's board ends once the process that asked for it has gone. A queue run that gives way (or is stopped, or
// hits its cap) is ended with its tree (taskkill /T /F), so a test's own clean-up never runs; and a keeper made by WMI is in nobody's
// tree: it and its board stayed up after every such run. So a test that starts a demo board says who asked: `--owner <pid>`, the test
// file's own process.
//
// Who listens to the word: ONLY the keeper of a demo (`--demo`, server.mjs's keepBoard). A real board never ends by it: without `--demo`
// no watch is ever made, the keeper says so in one line and goes on (it ignores the word instead of refusing it: a stray word must not
// leave a real board down either).
//
// When it is sure: signal 0 to the pid every LOOK_MS; only "no such process" (ESRCH), GONE_LOOKS times in a row, means gone. Windows says
// that of a process that has ended also while another program still holds a handle to it (measured 2026-12-01; test/testOwner.test.mjs).
// Any other answer (it is there, EPERM, an unknown error) means it stays, and the count starts over. A late look (a busy or sleeping PC)
// is no look: nothing here goes by the clock.
//
// A pid that is used again is harmless, so no start time is read (that would cost a PowerShell per board again and again): the
// keeper ends only itself and its own board, never the pid it looks at. Another process with the owner's pid can only make
// the board stay up, as it did before this rule.

/** How often the owner is looked at. */
export const LOOK_MS = 2000
/** How many looks in a row must find no such process. */
export const GONE_LOOKS = 2
/** The largest pid signal 0 takes (a 32-bit signed number). */
export const MAX_PID = 2147483647

/**
 * The `--owner` word among a keeper's arguments: `{ isGiven, pid, rest }`. `pid` is null for anything but a whole number above 0; `rest` is the
 * arguments without the word and its value (a next word that begins with `--` is a word of its own, never the value).
 */
export function ownerWord(args) {
  const at = args.indexOf('--owner')
  if (at < 0) return { isGiven: false, pid: null, rest: args }
  const next = args[at + 1]
  const hasValue = next !== undefined && !next.startsWith('--')
  // Above 2147483647 signal 0 throws ERR_INVALID_ARG_TYPE, never ESRCH: such a watch could never fire, so it is a bad value (review 2026-12-02).
  const pid = hasValue && /^[1-9]\d{0,9}$/.test(next) && Number(next) <= MAX_PID ? Number(next) : null
  return { isGiven: true, pid, rest: args.filter((word, index) => index !== at && !(hasValue && index === at + 1)) }
}

/**
 * Looks at the process `pid` every `everyMs` and calls `gone()` once, after GONE_LOOKS looks in a row that find no such process.
 * `look(pid)` is signal 0 (it throws when it does not find it); `every` is the timer. Answers a function that stops the looks.
 */
export function watchOwner({ pid, gone, look = one => process.kill(one, 0), every = setInterval, stop = clearInterval, everyMs = LOOK_MS }) {
  let missed = 0
  const timer = every(() => {
    let isGone = false
    try {
      look(pid)
    } catch (error) {
      isGone = error?.code === 'ESRCH'
    }
    missed = isGone ? missed + 1 : 0
    if (missed < GONE_LOOKS) return
    stop(timer)
    gone()
  }, everyMs)
  return () => stop(timer)
}

/**
 * The whole rule for a keeper's arguments: a watch for a demo with a good pid (`gone` is called once the owner has gone), one line
 * (`say`) for a word that counts for nothing, and nothing at all without the word. Answers `rest` (see `ownerWord`) and `start`, to be called
 * once the board is there to be ended.
 */
export function ownerRule({ args, say, watch = watchOwner }) {
  const { isGiven, pid, rest } = ownerWord(args)
  if (!isGiven) return { rest, start: () => {} }
  if (!args.includes('--demo')) return { rest, start: () => say('--owner is for a demo board of a test only: it is ignored, and this board stays up.') }
  if (pid === null) return { rest, start: () => say('--owner needs the number of a process: it is ignored, and this board stays up.') }
  return {
    rest,
    start: gone => watch({
      pid,
      gone: () => {
        say(`The process that asked for this demo board (${pid}) has gone: the keeper ends its board and itself.`)
        gone()
      },
    }),
  }
}
