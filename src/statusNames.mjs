// B1646: the names of a chat's one status (src/chatStatus.mjs `statusOf` works it out and passes this list on). In a module of its own WITHOUT
// imports: src/history.mjs needs one name, and the watcher that starts a board that is down (tools/watch-boards.mjs) loads history.mjs: it
// must start also while a module of the hand-over or the providers does not load.

/** The statuses, in the order the head counts and the legends show them. */
export const STATUSES = Object.freeze({
  // B1643: a worker's test run holds a slot of the PC's test queue, or waits in its line (display only: chatStatus.mjs `testStatusOf`).
  WORKING: 'Working', RUNNING_TESTS: 'Running tests', TEST_WAIT: 'Waiting for a test slot', WAITING:'Waiting for you', CHECKING: 'Checking', HANDING: 'Handing', OFFERED: 'Offered', HELD: 'Held',
  NO_ANSWER: 'Did not answer', PAUSED: 'Paused', RESTARTING: 'Restarting', COMPACTING: 'Compacting', STOPPED: 'Stopped', FREE: 'Free', ASLEEP: 'Asleep',
  NOT_RUNNING: 'Not running', UNKNOWN: 'Unknown', LINK_GONE: 'Link gone',
})
