// B1905: no new fixed wait over 1 s in the integration tests. A wait for something that will happen is a poll (test/waitFor.mjs),
// which ends as soon as it is there; a wait that proves something does NOT happen, or waits for the board's own timer, stays fixed
// and says so on its line: `// real time on purpose: <why>`. Read as text, line by line, so it cannot see: a time given as a
// constant or sum (pause(INTO_MS), sleep(3 * LOOK_MS)), a wrapper of another name or another file, a wrapper with its time built in
// where it is called (its own line is seen), a wait spread over lines, a wait inside a string (a child's source, a page script), a
// wait in another language (Start-Sleep), a timer given a function of its own, and a line with a quote in a pattern before the wait.
import '../src/gitEnv.mjs' // first (F125)
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const TEST = dirname(fileURLToPath(import.meta.url))
const MOST_MS = 1000
const MARK = /\/\/ real time on purpose: \S/

/** The fixed waits of the files B1905 left alone (other work held them): how many each has. It may only shrink. */
const KNOWN = {
  'boardDeafLive.test.mjs': 1, 'oldLimitBoard.test.mjs': 4, 'oneAtATime.test.mjs': 2, 'rebuildsBoard.test.mjs': 3,
  'reportedBackgroundBoard.test.mjs': 2, 'startBoard.test.mjs': 1, 'wakeCarryBoard.test.mjs': 12, 'wakeNoHandsBoard.test.mjs': 4,
}

const TIME = String.raw`(\d[\d_]*(?:\s*\*\s*\d[\d_]*)*)`
const msOf = text => text.split('*').reduce((all, one) => all * Number(one.replaceAll('_', '').trim()), 1)
/** The names under which `text` waits: the usual ones, and its own `const x = ms => new Promise(... setTimeout` or timers/promises'. */
const waitersOf = text => new Set(['wait', 'pause', 'sleep', 'delay',
  ...[...text.matchAll(/\bconst (\w+) = \(?\w+\)? => new Promise\(\(?\w+\)? => setTimeout\(/g)].map(found => found[1]),
  ...[...text.matchAll(/\bsetTimeout as (\w+)/g)].map(found => found[1])])
const isInString = before => ["'", '"', '`'].some(quote => before.replace(/\\./g, '').split(quote).length % 2 === 0)

/** The 1-based lines of `text` that hold a fixed wait over MOST_MS without the marker. */
function fixedWaitsOf(text) {
  const waits = [
    new RegExp(String.raw`\bsetTimeout\(\s*[A-Za-z_$][\w$]*\s*,\s*${TIME}\s*[,)]`, 'g'),
    new RegExp(String.raw`\bawait setTimeout\(\s*${TIME}\s*[,)]`, 'g'),
    new RegExp(String.raw`(?<![.\w$])(?:${[...waitersOf(text)].join('|')})\(\s*${TIME}\s*\)`, 'g'),
  ]
  return text.split('\n').flatMap((line, at) => {
    if (/^\s*(\/\/|\/?\*)/.test(line) || MARK.test(line)) return []
    const isWait = waits.some(wait => [...line.matchAll(wait)].some(found => msOf(found[1]) > MOST_MS && !isInString(line.slice(0, found.index))))
    return isWait ? [at + 1] : []
  })
}

test('B1905: the guard sees a fixed wait over 1 s in the integration tests, and nothing else', () => {
  for (const line of ['  await new Promise(done => setTimeout(done, 6000))', '  await wait(11_000)', 'const looks = () => new Promise(done => setTimeout(done, 1_500))',
    '  await pause(3 * 1000)', "import { setTimeout as nap } from 'node:timers/promises'\n  await nap(2000)", 'const rest = ms => new Promise(done => setTimeout(done, ms))\nawait rest(1001)']) {
    assert.equal(fixedWaitsOf(line).length, 1, line)
  }
  for (const line of ['  await wait(1000)', '  await sleep(200)', '  await wait(6000) // real time on purpose: nothing more must come', '  // await wait(6000)',
    "  const late = setTimeout(() => fail(new Error('late')), 90_000)", "  const child = 'await new Promise(done => setTimeout(done, 4000))'", '  world.sleep(5000)']) {
    assert.deepEqual(fixedWaitsOf(line), [], line)
  }
})

test('B1905: no integration tests file has a fixed wait over 1 s without its marker', () => {
  const files = readdirSync(TEST, { recursive: true }).map(name => name.replaceAll('\\', '/')).filter(name => /\.(mjs|cjs|js|ts)$/.test(name) && !name.startsWith('fixtures/'))
  assert.ok(files.length > 100, `the test files are found: ${files.length}`)
  const found = new Map(files.map(name => [name, fixedWaitsOf(readFileSync(join(TEST, name), 'utf8'))]))
  const more = [...found].filter(([name, lines]) => lines.length > (KNOWN[name] ?? 0)).flatMap(([name, lines]) => lines.map(line => `test/${name}:${line}`))
  assert.deepEqual(more, [], 'a fixed wait over 1 s in the integration tests: poll for the thing with waitFor (test/waitFor.mjs), or, where nothing must happen or the board\'s own timer is waited for, end the line with // real time on purpose: <why>')
  const less = Object.entries(KNOWN).filter(([name, count]) => (found.get(name)?.length ?? 0) < count).map(([name, count]) => `${name}: now ${found.get(name)?.length ?? 0}, listed ${count}`)
  assert.deepEqual(less, [], 'fewer fixed waits than test/fixedWaits.test.mjs lists for these integration tests: lower KNOWN')
})
