// B422 (place 10 of docs/robustness-2026-10.md): a goal's re-check verdict is the line's first part, read trimmed and in any
// case; any other word is 'unknown': never failed, never passed, never an attempt, and the page says so. A re-check's gap and
// "for you" are cut with a visible mark, never through a character. Every reader of the verdict is run here, not only the parser.
// Made-up names only.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

import { focusMove, goalChecked } from '../src/focus.mjs'
import { cutWords, goalAttempts } from '../src/goalGuard.mjs'
import { parseGoals } from '../src/goals.mjs'
import { focusState, roundOf } from '../src/state.mjs'
import { RECHECK_GAP_CHARS, workApi } from '../src/work/api.mjs'
import { migrateBacklog } from '../src/work/migrate.mjs'
import { writeStore } from '../src/work/store.mjs'

const goal = (...rechecks) => parseGoals([
  '# Goals',
  'Last id: G1',
  'Focus: G1',
  '',
  '- [~] G1 Lanterns',
  '  Done when: every path is lit',
  '  Goal definition: you find your way at night',
  '  Goal definition agreed: 2026-10-19 07:00',
  '  Part: Hang them · about 1 h · steps B1',
  '  How agreed: 2026-10-19 07:30',
  ...rechecks.map(([at, verdict]) => `  Rechecked (2026-10-19 ${at}, Partner): ${verdict} · 1 of 2 points pass · gap: the gate path is dark · evidence none (nothing to see)`),
  '',
].join('\n'))
const node = (...rechecks) => goal(...rechecks).byId.get('G1')

test('the verdict is read trimmed and in any case; any other word, an empty one too, is unknown', () => {
  const read = [['08:00', 'Passed'], ['08:10', '  FAILED '], ['08:20', 'Waits  For You'], ['08:30', 'ok'], ['08:40', ''], ['08:50', 'failed!']]
  assert.deepEqual(node(...read).rechecks.map(one => one.verdict), ['passed', 'failed', 'waits for you', 'unknown', 'unknown', 'unknown'])
  // The rest of the line is read as before.
  assert.deepEqual({ ...node(['08:30', 'ok']).rechecks[0], verdict: null }, { at: '2026-10-19 08:30', by: 'Partner', verdict: null, summary: '1 of 2 points pass', gap: 'the gate path is dark', evidence: 'none (nothing to see)' })
})

test('the goal guard counts no unknown verdict as an attempt; a failed one in other case it counts', () => {
  const attempts = map => goalAttempts(map, []).count
  assert.equal(attempts(node(['08:00', 'ok'], ['08:10', 'gap found'], ['08:20', ''])), 0)
  assert.equal(attempts(node(['08:00', 'Failed'], ['08:10', 'ok'])), 1)
})

test('the run\'s rounds and the focus count no unknown verdict; its last re-check is shown as it is', () => {
  // roundOf: a re-check that failed or waits makes a round; an unknown one none.
  const rounds = map => roundOf(map)?.n
  assert.deepEqual([rounds(node()), rounds(node(['08:00', 'ok'])), rounds(node(['08:00', 'Failed'])), rounds(node(['08:00', 'ok'], ['08:10', 'waits for you']))], [1, 1, 2, 2])
  const focus = map => focusState(map, [], [], '', 'Partner', new Date(2026, 9, 19, 9, 0).getTime())
  const unknown = focus(goal(['08:00', 'failed'], ['08:10', 'ok']))
  assert.deepEqual([unknown.attempts, unknown.lastRecheck.verdict], [1, 'unknown'])
  assert.equal(focus(goal(['08:00', 'failed'], ['08:10', 'FAILED'])).attempts, 2)
})

const fakeFs = files => ({
  files,
  readFile: async path => {
    if (!(path in files)) throw Object.assign(new Error('gone'), { code: 'ENOENT' })
    return Buffer.from(files[path], 'utf8')
  },
  writeFile: async (path, bytes, options) => {
    if (options?.flag === 'wx' && path in files) throw Object.assign(new Error('there'), { code: 'EEXIST' })
    files[path] = Buffer.from(bytes).toString('utf8')
  },
  rename: async (from, to) => { files[to] = files[from]; delete files[from] },
  rm: async path => { delete files[path] },
  mkdir: async () => {},
  access: async path => { if (!(path in files)) throw new Error('gone') },
  readdir: async dir => Object.keys(files).filter(path => path.startsWith(`${dir}/`) && !path.slice(dir.length + 1).includes('/')).map(path => path.slice(dir.length + 1)),
})
const MAP = 'D:/Work/p/goals.md'
const NOW = new Date(2026, 9, 19, 9, 0).getTime()
const ctx = fs => ({ canWrite: true, goalsFile: MAP, historyDir: 'D:/Work/p/history', brainstormDir: 'D:/Work/p/talks', brainstormFolder: 'talks', now: NOW, fs, partner: { name: 'Partner', isRunning: true }, job: 'D:/Work/board/roles/partner.md' })
const MAP_TEXT = ['# Goals', 'Last id: G1', '', '- [~] G1 Lanterns', '  Done when: every path is lit', ''].join('\n')

test('a new re-check\'s attempts and the overturn\'s why leave an unknown verdict out', async () => {
  const fs = fakeFs({ [MAP]: MAP_TEXT.replace('  Done when: every path is lit\n', '  Done when: every path is lit\n  Rechecked (2026-10-19 08:00, Partner): failed · 0 of 1 points pass\n  Rechecked (2026-10-19 08:10, Partner): Bestanden · 1 of 1 points pass\n') })
  await focusMove({ command: 'goal-done', id: 'G1' }, ctx(fs))
  const filed = await goalChecked({ id: 'G1', verdict: 'failed', line: 'failed · 0 of 1 points pass · gap: dark', by: 'Partner' }, ctx(fs))
  assert.equal(filed.result.attempts, 2)
  // The overturn after an unknown verdict says so: neither "after the re-check failed" nor "without its re-check".
  const other = fakeFs({ [MAP]: MAP_TEXT.replace('  Done when: every path is lit\n', '  Done when: every path is lit\n  Rechecked (2026-10-19 08:10, Partner): Bestanden · 1 of 1 points pass\n') })
  await focusMove({ command: 'goal-done', id: 'G1', overturn: true }, ctx(other))
  assert.deepEqual(parseGoals(other.files[MAP]).byId.get('G1').overturned, ['ticked by you after a re-check whose outcome is unknown'])
})

test('the page shows an unknown verdict as unknown, never as failed or passed, and counts it as no attempt', async () => {
  const script = await readFile(join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'board.js'), 'utf8')
  const cut = (from, to) => script.slice(script.indexOf(from), script.indexOf(to))
  const page = {}
  vm.runInNewContext(`${cut('// goals:start', '// goals:end')}\n${cut('// focus:start', '// focus:end')}\nthis.goalFrameLine = goalFrameLine; this.focusRecheckView = focusRecheckView`, page)
  const map = node(['08:00', 'failed'], ['08:10', 'ok'])
  assert.equal(page.goalFrameLine(map), 'Done when: every path is lit · re-check outcome unknown: 1 of 2 points pass')
  const view = JSON.parse(JSON.stringify(page.focusRecheckView({ id: 'G1', recheckAsked: null, lastRecheck: map.rechecks.at(-1), attempts: 1 })))
  assert.deepEqual(view, { tone: 'unknown', title: 'The re-check\'s outcome is unknown', text: '1 of 2 points pass; it counts as no attempt.' })
  // A failed one after it is attempt 2, as before (the unknown one is no attempt).
  assert.match(page.goalFrameLine(node(['08:00', 'failed'], ['08:10', 'ok'], ['08:20', 'failed'])), /re-check failed \(attempt 2\)/)
})

test('cutWords: words that fit stay; a cut keeps the mark within the limit and never splits a character', () => {
  assert.equal(cutWords('dark path', 9), 'dark path')
  assert.equal(cutWords('dark path!', 9), 'dark pat…')
  assert.equal(cutWords('ab😀cd', 4), 'ab…')
  assert.equal(cutWords('a😀cd', 4), 'a😀…')
  for (const chars of [1, 2, 3, 4, 5, 10, 400]) {
    const one = cutWords('😀'.repeat(300), chars)
    assert.ok(one.length <= chars, `${chars}: ${one.length}`)
    assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(one), `${chars}: a split pair`)
  }
})

test('the re-check\'s gap and "for you" are cut at RECHECK_GAP_CHARS with a visible mark, the evidence after them whole', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'goal-verdict-'))
  try {
    await writeStore(dir, migrateBacklog('# Backlog\n\n## Lamps\n- [ ] B1 Trim the wicks\n', { now: NOW }), undefined, { now: NOW })
    const calls = []
    const checked = async body => {
      calls.push(body)
      return { ok: true, result: { id: body.id, title: 'Lanterns', why: 'Dark.', doneWhen: 'lit', ticked: false, attempts: 1 } }
    }
    const partner = body => workApi({ chat: 'Partner', ...body }, { dir, now: NOW, prefix: '', roleOf: name => (name === 'Partner' ? 'advisor' : null), goalChecked: checked })
    const long = `the gate path is dark ${'and the lamp 😀 '.repeat(40)}`
    for (const [verdict, words] of [['fail', 'gap'], ['ask', 'for you']]) {
      const done = await partner({ action: 'checked', id: 'G1', evidence: 'pictures/g1/e.png', points: ['pass: the main path is lit', `${verdict}: ${long}`] })
      assert.equal(done.ok, true, done.why)
      const line = calls.at(-1).line
      const cut = line.match(new RegExp(` · ${words}: (.*) · evidence pictures/g1/e\\.png$`))?.[1]
      assert.ok(cut !== undefined, line)
      assert.ok(cut.endsWith('…') && cut.length <= RECHECK_GAP_CHARS, `${cut.length}`)
      assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(cut), 'a split pair')
    }
    // A short one stays whole, without a mark.
    await partner({ action: 'checked', id: 'G1', evidence: 'x.png', points: ['fail: the gate path is dark'] })
    assert.equal(calls.at(-1).line, 'failed · 0 of 1 points pass · gap: the gate path is dark · evidence x.png')
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
