// B1905: the integration tests' wait for something that will happen, in place of a fixed wait: it ends as soon as the thing is
// there, and fails after the time the fixed wait took. It looks at once, then after 0.1 s, the gap doubling to at most 1 s.
// A wait that proves something does NOT happen stays fixed (a poll would pass at once): test/fixedWaits.test.mjs holds that rule.
// It uses nothing but its own words, so a page script can carry it as text (test/pauseTruthPicture.mjs).

/** What `check` answers once it is truthy; throws `Not within N s: <what>` when it was not by `within` ms (one last look then). */
export async function waitFor(check, what, within) {
  const end = Date.now() + within
  for (let gap = 100; ; gap = Math.min(gap * 2, 1000)) {
    const isLast = Date.now() >= end
    const found = await check()
    if (found) return found
    if (isLast) throw new Error(`Not within ${within / 1000} s: ${what}`)
    await new Promise(done => setTimeout(done, Math.max(0, Math.min(gap, end - Date.now()))))
  }
}
