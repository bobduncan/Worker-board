// B1648: what the mod's report says of a chat, without its numbers and its word. For the tests alone, in one copy: the mod's
// (reload.test.ts) check that it sends exactly these, the board's (test/pauseBanner.test.mjs) sends these to the board.
export const BODIES = {
  /** Only commands and monitors run. */
  command: { state: 'idle', background: true, agents: false },
  /** A helper runs (a subagent or a workflow), also beside a command. */
  helper: { state: 'idle', background: true, agents: true },
  /** Something runs, or may, and the mod does not know whether a helper is among it. */
  notKnown: { state: 'idle', background: true },
  nothing: { state: 'idle', background: false },
  busy: { state: 'busy', background: false },
  asking: { state: 'asking', background: false },
}
