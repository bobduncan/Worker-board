import assert from 'node:assert/strict'
import test from 'node:test'

import { HEAD_KEYS, parseItem, serializeItem, validateHead } from '../../src/work/item.mjs'

// The item of the spec's section 3, made up.
const ITEM = `Id: B285
Kind: step
Title: Refine every step before it goes into a queue
State: in progress
Owner: Support
Activity: A board for any project
Goal: G17
Blocked by: B281
Since: 2026-10-17 09:58
Estimate: 2 h
Branch: b285-refine-before-queue
Pictures: pictures/refine/final-form.png
Refined: ready

## Summary
One compact description per step.

## What we build
- the strip
- the window

## History
- 2026-10-17 09:58 Main: queued for Support, after B281
- 2026-10-17 10:02 server: delivered to Support (B281 done, Support free)
- 2026-10-17 10:03 Support: taken
`

test('parseItem reads the head up to the first blank line and the ## sections verbatim', () => {
  const item = parseItem(ITEM.replace(/\n/g, '\r\n'))
  assert.equal(item.problem, null)
  assert.equal(item.head.get('Owner'), 'Support')
  assert.equal(item.head.get('Since'), '2026-10-17 09:58')
  assert.deepEqual([...item.sections.keys()], ['Summary', 'What we build', 'History'])
  assert.equal(item.sections.get('History').length, 3)
  assert.deepEqual(item.sections.get('What we build'), ['- the strip', '- the window'])
})

test('serializeItem(parseItem(text)) gives back the same text', () => {
  assert.equal(serializeItem(parseItem(ITEM)), ITEM)
  const bare = 'Id: N4\nKind: note\nState: unread\nSince: 2026-10-17 10:00\n'
  assert.equal(serializeItem(parseItem(bare)), bare)
})

// B420 (place 8 of docs/robustness-2026-10.md): free text with a "## " line never opens a section, and reads back word for word.
test('a note whose text holds a "## " line keeps it whole: one Text section, read back as it was given', () => {
  const given = ['Done.', '## What changed', 'the strip', '\\## kept with its backslash', '\\\\## two of them', '  ## indented stays', 'x ## inside stays']
  const written = serializeItem({ head: new Map([['Id', 'N7'], ['Kind', 'note'], ['State', 'unread'], ['Since', '2026-10-17 10:00']]), sections: new Map([['Text', given]]) })
  assert.ok(!/^## What changed$/m.test(written), written)
  const read = parseItem(written)
  assert.equal(read.problem, null)
  assert.deepEqual([...read.sections.keys()], ['Text'])
  assert.deepEqual(read.sections.get('Text'), given)
  assert.equal(serializeItem(read), written)
})

test('an answer with a "## History" line does not merge into the ask\'s History', () => {
  const answer = 'B, and:\n## History\n- 2026-10-17 10:05 Main: done'
  const written = serializeItem({
    head: new Map([['Id', 'Q9'], ['Kind', 'ask'], ['State', 'answered'], ['Since', '2026-10-17 10:00']]),
    sections: new Map([['Answer', [answer]], ['History', ['- 2026-10-17 10:01 Worker 1: asked']]]),
  })
  const read = parseItem(written)
  assert.equal(read.problem, null)
  assert.deepEqual(read.sections.get('History'), ['- 2026-10-17 10:01 Worker 1: asked'])
  assert.equal(read.sections.get('Answer').join('\n'), answer)
})

test('a "## " after another line end inside an entry starts no line, so it is written as it is', () => {
  const written = serializeItem({ head: new Map([['Id', 'N8'], ['Kind', 'note'], ['State', 'unread'], ['Since', '2026-10-17 10:00']]), sections: new Map([['Text', ['a\r## b']]]) })
  assert.ok(written.includes('a\r## b'))
  assert.deepEqual([...parseItem(written).sections.keys()], ['Text'])
})

test('validateHead refuses an unknown key and a missing Id with one line naming it', () => {
  assert.equal(validateHead(parseItem(ITEM).head, 'step'), null)
  const note = parseItem('Id: N4\nKind: note\nState: unread\nSince: -\nOwner: Support\n').head
  assert.equal(validateHead(note, 'note'), 'Owner is no key of a note')
  const noId = parseItem('Kind: step\nState: new\nSince: -\n').head
  assert.equal(validateHead(noId, 'step'), 'Id is missing')
  assert.equal(validateHead(parseItem('Id: B1\nKind: step\nState: new\nSince: yesterday\n').head, 'step'), 'Since is no date: yesterday')
  assert.equal(validateHead(parseItem('Id: Q2\nKind: ask\nState: open\nSince: -\nAsks: guess\n').head, 'ask'), 'Asks is not decide, look, provide or do: guess')
  assert.ok(HEAD_KEYS.ask.includes('Of') && HEAD_KEYS.step.includes('Waits for'))
})

test('a line "Key:value" without a space and a key with a digit are no head lines: the head ends there', () => {
  const noSpace = parseItem('Id: B3\nKind:step\nState: new\n')
  assert.deepEqual([...noSpace.head.keys()], ['Id'])
  assert.match(noSpace.problem, /line 2 is no head line/)
  const digit = parseItem('Id: B3\nKey2: x\n')
  assert.deepEqual([...digit.head.keys()], ['Id'])
  assert.match(digit.problem, /line 2/)
})
