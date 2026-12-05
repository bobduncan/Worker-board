// B1704: one typed line files one instruction, also after Send again. The word is written first with a reserved id; its
// instruction is filed once the word is on file. The say route's own code runs from server.mjs's source (as
// failedWrite.test.mjs does), over the real outbox, click record and work store in a temporary folder. Made-up names only.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { CLASH, clickIdOf, clickLedger } from '../src/clicks.mjs'
import { FILE_WITHIN_MS, checkSay, fileInstructions, withInstruction } from '../src/say.mjs'
import { fileStore } from '../src/store.mjs'
import { pendingInstructionsOf, saveGuards } from '../src/carry/guards.mjs'
import { instructionsOf } from '../src/work/lists.mjs'
import { workApi } from '../src/work/api.mjs'
import { valueOf } from '../src/work/item.mjs'
import { readStore } from '../src/work/store.mjs'
import { appendLines } from '../src/write.mjs'
import { createHash } from 'node:crypto'

const AT = new Date(2026, 11, 2, 10, 0).getTime()
const MIN = 60_000
const SERVER = readFileSync(new URL('../server.mjs', import.meta.url), 'utf8')
const KEEP = { messageMs: 10 * MIN, answerMs: 48 * 60 * MIN, pause: null }

/** The part of server.mjs from `from` up to `to`. */
function partOf(from, to) {
  const start = SERVER.indexOf(from)
  const end = SERVER.indexOf(to, start)
  assert.ok(start >= 0 && end > start, `server.mjs holds: ${from}`)
  return SERVER.slice(start, end)
}

const SAY_ROUTE = partOf('sayNow = async (body, { isOnce', '\n    },\n    gameFile:')
const FILE_TYPED = partOf('  const fileTypedInstructions = async () => {', '  const workAction = async')

/**
 * A board in a temporary folder: its outbox, click record and work store are real; `fail` makes the next n writes of the
 * outbox fail, `failClick` the next n writes of the click record, `failFiling` the next n filings (an answer that is not
 * ok), `throwFiling` the next n filings (they throw). `restart` is a new board on the same files.
 */
async function board(t) {
  const root = await mkdtemp(join(tmpdir(), 'typed-order-'))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  const work = join(root, 'work')
  await mkdir(work)
  const left = new Set()
  const roleOf = chat => (chat === 'Main' && !left.has(chat) ? 'main' : null)
  const one = { left, work, now: AT, fails: 0, clickFails: 0, filingFails: 0, filingThrows: 0, filings: 0, failures: [], written: 0, store: null, clicks: null, say: null, look: null }
  const options = {
    append: (path, text) => {
      if (one.fails > 0) {
        one.fails -= 1
        return Promise.reject(new Error('made to fail'))
      }
      return appendLines(path, text)
    },
  }
  const clickOptions = {
    file: join(root, 'clicks.jsonl'),
    append: (path, text) => {
      if (one.clickFails > 0) {
        one.clickFails -= 1
        return Promise.reject(new Error('click record made to fail'))
      }
      return appendLines(path, text)
    },
  }
  const workAction = async body => {
    if (body.action === 'instruction' && body.reserve !== true) {
      one.filings += 1
      if (one.filingThrows > 0) {
        one.filingThrows -= 1
        throw new Error('filing made to throw')
      }
      if (one.filingFails > 0) {
        one.filingFails -= 1
        return { ok: false, status: 409, why: 'filing made to fail' }
      }
    }
    return workApi(body, { dir: work, now: one.now, roleOf, as: 'person' })
  }
  one.restart = async () => {
    one.store = await fileStore(join(root, 'out'), AT, options)
    one.clicks = clickLedger(clickOptions)
    const box = {
      clickIdOf, NOT_A_CLICK: { ok: false, status: 400, why: 'not a click' }, CLASH, clicks: one.clicks, store: one.store, FREE_OF_VIA: {}, FREE_KINDS: [],
      clock: () => one.now, logClick: null, isShowOnly: false, writesMap: false, readState: Object.assign(async () => ({ chats: [{ name: 'Main', isLeftover: false }], restart: { main: 'Main' } }), { reset: () => {} }),
      settle: async () => null, checkSay, config: { maxMessageChars: 4000, project: root, pictureRoots: ['pictures'] }, withInstruction, workAction, modOf: new Map(), STOP_MOD: '0',
      modAtLeast: () => false, randomBytes: () => ({ toString: () => `w${(one.written += 1)}`.padStart(16, '0') }), recheckText: () => '', HERE: root, stat: async () => ({ isFile: () => true }),
      inProject: (project, path) => join(project, path), loops: { failed: (name, error) => one.failures.push(`${name}: ${error.message}`), succeeded: () => {} },
      fileInstructions, workDir: work, workWriters: { dir: work }, work: async () => readStore(work),
      bodyHash: body => createHash('sha1').update(JSON.stringify({ ...body, click: undefined })).digest('hex'),
    }
    const names = Object.keys(box)
    const make = new Function('box', `const { ${names.join(', ')} } = box
let sayNow
${FILE_TYPED}
${SAY_ROUTE}
}
return { say: sayNow, look: fileTypedInstructions }`)
    Object.assign(one, make({ ...box, bodyHash: box.bodyHash }))
  }
  await one.restart()
  /** One Send of the page: the same click is the same Send again. Answers what the page gets, or what made it fail. */
  one.send = async (text, click = 'click-aaaa1111', more = {}) => one.say({ to: 'Main', text, click, ...more }).catch(error => ({ ok: false, thrown: error.message }))
  /** What the chat reads: its own calls to the work API (`next`, `close`, `turn-ended`). */
  one.asChat = (action, more = {}) => workApi({ action, chat: 'Main', ...more }, { dir: work, now: one.now, roleOf: chat => (chat === 'Main' ? 'main' : null) })
  /** The page's list of instructions. */
  one.page = async () => instructionsOf({ ok: true, ...(await readStore(work)) }, one.now).map(entry => `${entry.id} ${entry.turns} ${entry.closedAs ?? 'open'}`)
  one.items = async () => (await readStore(work)).items
  /** What the chat reads as open: the open instructions of Main, as `id text`. */
  one.open = async () => [...(await one.items()).values()].filter(item => valueOf(item, 'Kind') === 'instruction' && valueOf(item, 'State') === 'open').map(item => `${valueOf(item, 'Id')} ${valueOf(item, 'Text')}`).sort()
  /** What the chat is handed. */
  one.take = async () => (await one.store.take('Main', one.now + MIN, KEEP)).map(word => word.text)
  one.words = () => one.store.outbox().filter(word => word.to === 'Main')
  return one
}

test('two sends that fail and one that works: only the last has an instruction, and the chat gets one line with its id', async t => {
  const one = await board(t)
  one.fails = 2
  const first = await one.send('Queue the menu')
  const second = await one.send('Queue the menu')
  assert.deepEqual([first.ok, second.ok], [false, false])
  assert.deepEqual(await one.open(), [], 'a line that was not sent is no instruction')
  const third = await one.send('Queue the menu')
  assert.equal(third.ok, true)
  assert.deepEqual(await one.open(), ['I3 Queue the menu'], 'the failed sends only used up numbers')
  assert.deepEqual(await one.take(), ['Queue the menu [I3]'])
})

test('other words sent instead, or a stop before the word: the chat never sees the unsent line', async t => {
  const one = await board(t)
  one.fails = 1
  assert.equal((await one.send('Wrong line', 'click-bbbb2222')).ok, false)
  assert.equal((await one.send('Other line', 'click-cccc3333')).ok, true)
  assert.deepEqual(await one.open(), ['I2 Other line'])
  await one.restart()
  await one.look()
  assert.deepEqual(await one.open(), ['I2 Other line'], 'also after a restart')
  const next = await one.send('Third line', 'click-dddd4444')
  assert.equal(next.ok, true)
  assert.deepEqual(await one.open(), ['I2 Other line', 'I3 Third line'], 'a reserved id never comes back')
})

test('a stop after the word but before the click record: Send again sends no second word and files no second instruction', async t => {
  for (const isRestart of [false, true]) {
    const one = await board(t)
    one.clickFails = 1
    const stopped = await one.send('Do it once')
    assert.equal(stopped.ok, true, 'the word was sent; its click record could not be written')
    assert.equal(one.words().length, 1, 'the word is on file')
    if (isRestart) await one.restart()
    const again = await one.send('Do it once')
    assert.equal(again.ok, true)
    assert.deepEqual([again.message.again, again.message.id], [true, one.words()[0].id])
    assert.equal(one.words().length, 1, 'no second word')
    assert.deepEqual(await one.open(), ['I1 Do it once'])
    assert.deepEqual(await one.take(), ['Do it once [I1]'], 'the chat gets it once')
    assert.equal((await one.clicks.get('click-aaaa1111'))?.word, one.words()[0].id, 'the missing click record is written')
    // Send again once more: now the record is there.
    assert.equal((await one.send('Do it once')).message.again, true)
    assert.equal(one.words().length, 1)
  }
})

test('other input under a click whose word is on file but has no record is refused', async t => {
  const one = await board(t)
  one.clickFails = 1
  await one.send('First text')
  await one.restart()
  const other = await one.send('Another text')
  assert.deepEqual([other.ok, other.status], [false, 409])
  assert.equal(one.words().length, 1, 'other input gets no word of that click')
  assert.deepEqual(await one.open(), ['I1 First text'])
})

test('two sends of one click at the same moment make one word and one instruction', async t => {
  const one = await board(t)
  const [a, b] = await Promise.all([one.send('At once'), one.send('At once')])
  assert.deepEqual([a.ok, b.ok], [true, true])
  assert.equal(one.words().length, 1)
  assert.deepEqual(await one.open(), ['I1 At once'])
})

test('a filing that fails or throws never fails the send; the next look files it, once', async t => {
  for (const kind of ['filingFails', 'filingThrows']) {
    const one = await board(t)
    one[kind] = 1
    const sent = await one.send('Late filing')
    assert.equal(sent.ok, true, 'the page does not say Not sent')
    assert.equal(one.failures.length, 1, 'the loop shows the failure')
    assert.match(one.failures[0], /^typed-instructions: I1 could not be filed|^typed-instructions: filing made to throw/)
    assert.deepEqual(await one.open(), [])
    await one.look()
    await one.look()
    assert.deepEqual(await one.open(), ['I1 Late filing'], 'filed once, by the look')
    assert.equal(one.failures.length, 1)
  }
})

test('the instruction carries the word\'s own time, and its text is the typed words without the id', async t => {
  const one = await board(t)
  await one.send('Timed line')
  one.now = AT + 5 * MIN
  await one.look()
  const filed = (await one.items()).get('I1')
  assert.equal(valueOf(filed, 'Filed'), String(AT))
  assert.equal(valueOf(filed, 'Text'), 'Timed line')
  assert.equal(valueOf(filed, 'Via'), 'board')
})

test('a word that is not on file, or older than 7 days, files nothing; one with an item, or closed, files nothing more', async () => {
  const calls = []
  const file = async body => { calls.push(body); return { ok: true, result: { id: body.id } } }
  const word = { id: 'w1', at: AT, to: 'Main', text: 'Hello [I4]', instruction: 'I4' }
  const run = (extra = {}) => fileInstructions({ words: [word], items: new Map(), isWritten: () => true, file, now: AT + MIN, ...extra })
  await run({ isWritten: () => false })
  await run({ now: AT + FILE_WITHIN_MS })
  await run({ items: new Map([['I4', {}]]) })
  assert.deepEqual(calls, [])
  assert.deepEqual(await run(), [])
  assert.deepEqual(calls.map(call => [call.action, call.chat, call.text, call.id, call.at]), [['instruction', 'Main', 'Hello', 'I4', AT]])
  // A picture without words is filed by its path, not by its id.
  calls.length = 0
  await run({ words: [{ id: 'w2', at: AT, to: 'Main', text: '[I5]', instruction: 'I5', picture: 'pictures/talk/a.png' }] })
  assert.equal(calls[0].text, '(a picture: pictures/talk/a.png)')
  // Words without an instruction (an answer, a command, the board's own) file nothing.
  calls.length = 0
  await run({ words: [{ id: 'w3', at: AT, to: 'Main', text: 'x' }] })
  assert.deepEqual(calls, [])
})

test('a filing that the work API refuses is named, and never throws', async () => {
  const words = [{ id: 'w1', at: AT, to: 'Main', text: 'a [I1]', instruction: 'I1' }, { id: 'w2', at: AT, to: 'Main', text: 'b [I2]', instruction: 'I2' }]
  const failed = await fileInstructions({ words, items: new Map(), isWritten: () => true, now: AT, file: body => (body.id === 'I1' ? Promise.reject(new Error('down')) : { ok: false, why: 'no' }) })
  assert.deepEqual(failed, ['I1 could not be filed: down', 'I2 could not be filed: no'])
})

test('reserving an id files nothing; a reserved id files once; from a chat both do nothing', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'typed-order-api-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  const ctx = (as, now = AT) => ({ dir, now, roleOf: chat => (chat === 'Main' ? 'main' : null), ...(as === undefined ? {} : { as }) })
  const reserved = await workApi({ action: 'instruction', chat: 'Main', text: 'Say it', reserve: true }, ctx('person'))
  assert.deepEqual([reserved.ok, reserved.result.id, reserved.result.changed], [true, 'I1', false])
  assert.equal((await readStore(dir)).items.has('I1'), false)
  const filed = await workApi({ action: 'instruction', chat: 'Main', text: 'Say it', id: 'I1', at: AT - MIN }, ctx('person'))
  assert.equal(filed.ok, true)
  assert.equal(valueOf((await readStore(dir)).items.get('I1'), 'Filed'), String(AT - MIN))
  const again = await workApi({ action: 'instruction', chat: 'Main', text: 'Say it', id: 'I1' }, ctx('person'))
  assert.deepEqual([again.ok, again.result.again], [true, true])
  assert.equal((await readStore(dir)).items.size, 1)
  // From the chat itself: `reserve` and `id` do nothing; it files as before, under the next number.
  const byChat = await workApi({ action: 'instruction', chat: 'Main', text: 'Mine', reserve: true, id: 'I9' }, ctx())
  assert.equal(byChat.ok, true)
  assert.equal(byChat.result.id, 'I2')
  assert.equal(valueOf((await readStore(dir)).items.get('I2'), 'Via'), 'chat')
  // A reserved id of a chat that is not on the list is refused, as before.
  assert.equal((await workApi({ action: 'instruction', chat: 'Nobody', text: 'x', reserve: true }, ctx('person'))).ok, false)
})

test('an answer, a command and a kept word carry no id and file nothing', async t => {
  const one = await board(t)
  const answer = await one.say({ to: 'Main', ask: 'chat:Main:5', text: 'yes' }, { isOnce: true }).catch(error => ({ ok: false, thrown: error.message }))
  assert.equal(one.filings, 0, answer.thrown ?? 'no filing for an answer')
  assert.deepEqual(await one.open(), [])
})

test('a kept word whose write failed is filed only once it is on file', async t => {
  const one = await board(t)
  one.fails = 1
  const kept = await one.say({ to: 'Main', text: 'Kept line' }, { isOnce: true })
  assert.equal(kept.ok, true)
  assert.equal(one.store.isWritten(one.words()[0]), false, 'the write failed: the word is kept')
  await one.look()
  assert.deepEqual(await one.open(), [], 'no instruction for a word that is not on file')
  await one.store.writeKept()
  await one.look()
  assert.deepEqual(await one.open(), ['I1 Kept line'])
})

test("the board's look files the missing instructions, after the kept words and before anything in it can fail", () => {
  const look = partOf("const look = () => isClosing ? Promise.resolve() : loops.single('look'", 'await tick(store, state, clock())')
  const kept = look.indexOf("await loops.run('kept-words', () => store.writeKept())")
  const typed = look.indexOf("await loops.run('typed-instructions', () => fileTypedInstructions())")
  assert.ok(kept >= 0 && typed > kept, 'after the kept words')
  assert.ok(typed < look.indexOf('const state = await readState()'))
  // The route files right after the word is written, and a failure there never fails the send.
  assert.match(SAY_ROUTE, /store\.say\(message\)\)\n[^\n]*\n\s*if \(typeof message\.instruction === 'string'\) await fileTypedInstructions\(\)\.catch\(error => loops\.failed\('typed-instructions', error\)\)/)
})

test('a typed line whose delivery failed and goes again (retryFailed, revive) keeps one instruction and one id', async t => {
  for (const way of ['retryFailed', 'revive']) {
    const one = await board(t)
    await one.send('Paint it blue')
    const [word] = one.words()
    assert.deepEqual(await one.take(), ['Paint it blue [I1]'])
    await one.store.update(word.id, { state: 'failed', failedAt: AT, tries: way === 'revive' ? 3 : 1, failedSession: 'old' })
    const again = () => (way === 'retryFailed'
      ? one.store.retryFailed(AT + 2 * MIN, KEEP, { newId: () => 'copy1' })
      : one.store.revive(new Map([['Main', 'new']]), AT + 2 * MIN, KEEP, { newId: () => 'copy1' }))
    assert.equal((await again()).length, 1, way)
    assert.deepEqual(await one.take(), ['Paint it blue [I1]'], `${way}: the copy carries the same id`)
    await one.look()
    await one.restart()
    await one.look()
    assert.deepEqual(await one.open(), ['I1 Paint it blue'], `${way}: one instruction, one id`)
    assert.deepEqual([...(await one.items()).keys()], ['I1'], way)
  }
})

test('after each step the chat and the page read the same: no instruction before its word is on file, one after, and a turn that began in between counts it', async t => {
  const one = await board(t)
  one.fails = 1
  assert.equal((await one.send('Move the bridge')).ok, false)
  const readings = async () => [JSON.stringify(await one.asChat('next')).includes('I1'), (await one.asChat('close', { id: 'I1', as: 'done' })).ok, await one.page()]
  assert.deepEqual(await readings(), [false, false, []], 'the failed send: the chat has no I1, the page lists none')
  // The line goes (its filing fails once), and a turn that began between the word and the filing ends before the look.
  one.filingFails = 1
  assert.equal((await one.send('Move the bridge')).ok, true)
  assert.deepEqual(await one.page(), [], 'the word is out, its instruction not filed yet')
  assert.equal((await one.asChat('close', { id: 'I2', as: 'done' })).ok, false, 'work close says no such item for a moment')
  one.now = AT + 5 * MIN
  await one.look()
  assert.deepEqual(await one.page(), ['I2 0 open'])
  const ended = await one.asChat('turn-ended', { since: AT + MIN })
  assert.equal(ended.ok, true)
  assert.deepEqual(await one.page(), ['I2 1 open'], 'the turn that began after the word, before the filing, missed it')
  assert.equal(JSON.stringify(await one.asChat('next')).includes('I2'), true)
  const closed = await one.asChat('close', { id: 'I2', as: 'done' })
  assert.equal(closed.ok, true)
  assert.deepEqual(await one.page(), ['I2 1 done'])
  await one.look()
  assert.deepEqual(await one.open(), [], 'what the chat closed is not opened again')
})

test('a chat that left the list between Send and the look still gets its instruction filed', async t => {
  const one = await board(t)
  one.filingFails = 1
  assert.equal((await one.send('Last words')).ok, true)
  one.left.add('Main')
  await one.look()
  assert.deepEqual(await one.open(), ['I1 Last words'])
})

test('two looks side by side give one item', async t => {
  const one = await board(t)
  one.filingFails = 1
  await one.send('Twice looked at')
  await Promise.all([one.look(), one.look(), one.look()])
  assert.deepEqual([...(await one.items()).keys()], ['I1'])
  assert.deepEqual(await one.open(), ['I1 Twice looked at'])
})

test('a save names the typed words whose instruction is not filed yet, as a warning', () => {
  const outbox = [{ id: 'w1', at: AT, to: 'Main', text: 'a [I7]', instruction: 'I7' }, { id: 'w2', at: AT, to: 'Main', text: 'b [I8]', instruction: 'I8' }, { id: 'w3', at: AT - FILE_WITHIN_MS - 1, to: 'Main', text: 'old [I1]', instruction: 'I1' }, { id: 'w4', at: AT, to: 'Main', text: 'plain' }]
    .map(word => JSON.stringify(word)).join('\n')
  const pending = pendingInstructionsOf(outbox, new Map([['I8', {}]]), AT + MIN, FILE_WITHIN_MS)
  assert.deepEqual(pending, [{ id: 'I7', chat: 'Main' }])
  const guarded = saveGuards({ pause: { state: 'pausing' }, pendingInstructions: pending })
  assert.deepEqual(guarded.refusals, [])
  assert.equal(guarded.warnings.length, 1)
  assert.match(guarded.warnings[0], /^I7 \(typed to Main\) is not filed yet/)
})

test('the save asks for the typed words that wait for their filing', () => {
  const save = readFileSync(new URL('../src/carry/save.mjs', import.meta.url), 'utf8')
  assert.match(save, /pendingInstructions: pendingInstructionsOf\(await fs\.readFile\(join\(roots\.boardDir, 'data', 'outbox\.jsonl'\), 'utf8'\)\.catch\(\(\) => ''\), items, now, FILE_WITHIN_MS\)/)
})
