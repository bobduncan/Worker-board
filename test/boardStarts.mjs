// B1789 (chat 1's reviews): the static check that every board a test starts keeps the test's marker (src/testApps.mjs), used by
// test/testApps.test.mjs. A start is the innermost call with an array (its program's words) that holds server.mjs or start-board.mjs,
// written out or through a name the file gives it (`const SCRIPT = join(..., 'start-board.mjs')`, a script in a string). Its
// environment is read, never guessed: a direct spawn, spawnSync, execFile, execFileSync or fork of this process without one inherits
// this process's (kept); every other call goes through a helper of the file, whose parameters are followed to this call's arguments
// (also an options object, its `env` with its default, an options variable). A name is followed to its const or to the function it
// is a parameter of, at every call of that function; an env or options object is read in its order (clean-up 3). Anything it cannot
// read counts as lost. A start inside a string is judged by the call that runs that string.

/**
 * The test's own environment as a whole (itself, or startEnv's copy), and as a spread (also outsideQueue's copy). Never cleanEnv's
 * (test/landWorld.mjs): it drops NODE_TEST_CONTEXT, the marker of a direct `node --test` run (clean-up 3, the B1789 review's N).
 */
const KEPT_WHOLE = /^(?:startEnv\(process\.env\)|process\.env)$/
const KEPT_SPREAD = /^(?:process\.env\b(?!\s*\.)|startEnv\(process\.env\)|outsideQueue\(process\.env\))$/
/** The keys that make a board a test board (src/testApps.mjs `isTestRun`), and a value that sets none. */
const MARKERS = new Set(['WORKER_BOARD_TEST_APPS', 'NODE_TEST_CONTEXT'])
const EMPTY = /^(?:''|""|``|undefined|null)$/
/** The programs of node that start a process with this process's environment when given none. */
const DIRECT = new Set(['spawn', 'spawnSync', 'execFile', 'execFileSync', 'fork'])
const BOARD = String.raw`(?:server|start-board)\.mjs\b`
const ID = String.raw`[A-Za-z_$][\w$]*`

/** The text with its comments blanked (positions kept): a mention in a comment is no start. */
export function codeOf(text) {
  let out = ''
  let quote = null
  let last = ''
  for (let at = 0; at < text.length; at++) {
    const one = text[at]
    if (quote !== null) {
      out += one
      if (one === '\\') out += text[++at] ?? ''
      else if (one === quote) {
        quote = null
        last = one
      }
    } else if (one === '/' && text[at + 1] !== '/' && text[at + 1] !== '*' && (last === '' || /[(,=:[!&|?{};+\-*%<>~^]/.test(last) || /\b(?:return|typeof|case)$/.test(out.trimEnd()))) {
      // A regular expression literal: its inside blanked to x, so no quote or bracket in it is taken for code (its slashes stay).
      let inClass = false
      let end = at + 1
      for (; end < text.length && text[end] !== '\n'; end++) {
        if (text[end] === '\\') end++
        else if (text[end] === '[') inClass = true
        else if (text[end] === ']') inClass = false
        else if (text[end] === '/' && !inClass) break
      }
      if (text[end] !== '/') {
        out += one
        last = one
        continue
      }
      out += `/${'x'.repeat(end - at - 1)}/`
      at = end
      last = '/'
    } else if (one === '/' && text[at + 1] === '/') {
      const end = text.indexOf('\n', at)
      const stop = end < 0 ? text.length : end
      out += ' '.repeat(stop - at)
      at = stop - 1
    } else if (one === '/' && text[at + 1] === '*') {
      const end = text.indexOf('*/', at + 2)
      const stop = end < 0 ? text.length : end + 2
      out += text.slice(at, stop).replace(/[^\n]/g, ' ')
      at = stop - 1
    } else {
      if (one === "'" || one === '"' || one === '`') quote = one
      out += one
      if (!/\s/.test(one)) last = one
    }
  }
  return out
}

/** From `open` (just after an opening bracket) to its closing one, strings skipped: the index after it. */
export function closeOf(text, open) {
  let depth = 1
  let quote = null
  let at = open
  for (; at < text.length && depth > 0; at++) {
    const one = text[at]
    if (quote !== null) {
      if (one === '\\') at++
      else if (one === quote) quote = null
    } else if (one === "'" || one === '"' || one === '`') quote = one
    else if ('([{'.includes(one)) depth++
    else if (')]}'.includes(one)) depth--
  }
  return at
}

/** The spans of the strings of code without comments ([from, to)); a regular expression literal is skipped, never taken for a string. */
export function stringsOf(code) {
  const spans = []
  let last = ''
  for (let at = 0; at < code.length; at++) {
    const one = code[at]
    if (one === "'" || one === '"' || one === '`') {
      const from = at
      for (at++; at < code.length && code[at] !== one; at++) if (code[at] === '\\') at++
      spans.push([from, at + 1])
      last = one
    } else if (one === '/' && (last === '' || /[(,=:[!&|?{};+\-*%<>~^]/.test(last) || /\b(?:return|typeof|case)$/.test(code.slice(Math.max(0, at - 8), at).trimEnd()))) {
      let inClass = false
      for (at++; at < code.length && code[at] !== '\n'; at++) {
        if (code[at] === '\\') at++
        else if (code[at] === '[') inClass = true
        else if (code[at] === ']') inClass = false
        else if (code[at] === '/' && !inClass) break
      }
      last = '/'
    } else if (!/\s/.test(one)) last = one
  }
  return spans
}

/** The top-level parts of a list (arguments, parameters), each `{ text, at }`, over any number of lines. */
export function partsOf(text, from, to) {
  const parts = []
  let depth = 0
  let quote = null
  let start = from
  const push = end => {
    const raw = text.slice(start, end)
    const lead = raw.length - raw.trimStart().length
    if (raw.trim() !== '') parts.push({ text: raw.trim(), at: start + lead })
  }
  for (let at = from; at < to; at++) {
    const one = text[at]
    if (quote !== null) {
      if (one === '\\') at++
      else if (one === quote) quote = null
    } else if (one === "'" || one === '"' || one === '`') quote = one
    else if ('([{'.includes(one)) depth++
    else if (')]}'.includes(one)) depth--
    else if (one === ',' && depth === 0) {
      push(at)
      start = at + 1
    }
  }
  push(to)
  return parts
}

/** The expression that starts at `from` (spaces and newlines first skipped), to its end at its own depth. */
export function expressionAt(text, from) {
  while (/\s/.test(text[from] ?? '')) from++
  let depth = 0
  let quote = null
  for (let at = from; at < text.length; at++) {
    const one = text[at]
    if (quote !== null) {
      if (one === '\\') at++
      else if (one === quote) quote = null
    } else if (one === "'" || one === '"' || one === '`') quote = one
    else if ('([{'.includes(one)) depth++
    else if (')]}'.includes(one)) {
      if (depth === 0) return text.slice(from, at).trim()
      depth--
    } else if ((one === ',' || one === ';') && depth === 0) return text.slice(from, at).trim()
    else if (one === '\n' && depth === 0 && !/^\s*[.?:+\-*/|&]/.test(text.slice(at + 1, at + 40))) return text.slice(from, at).trim()
  }
  return text.slice(from).trim()
}

/**
 * An object literal's own keys: `{ key: { text, at } }`, a shorthand as its name, and its spreads; `parts` all of them in their order
 * (`{ kind: 'key', name, text, at }` or `{ kind: 'spread', text, at }`: clean-up 3, the B1789 review's C and M). Null when it is no
 * object literal.
 */
function objectOf(text, at, expression) {
  if (typeof expression !== 'string' || !expression.startsWith('{')) return null
  // Its own place: at `at`, or the first time it is written after it (a default given from its parameter's place).
  const place = text.startsWith(expression, at) ? at : text.indexOf(expression, at)
  if (place < 0) return null
  const open = place + 1
  const keys = new Map()
  const spreads = []
  const parts = []
  for (const part of partsOf(text, open, closeOf(text, open) - 1)) {
    const spread = part.text.match(/^\.\.\.\s*/)
    if (spread !== null) {
      const one = { text: part.text.slice(spread[0].length), at: part.at + spread[0].length }
      spreads.push(one)
      parts.push({ kind: 'spread', ...one })
    } else {
      const key = part.text.match(new RegExp(`^(?:(${ID})|'([^']*)'|"([^"]*)"|\\[([^\\]]+)\\])\\s*(:)?`))
      if (key === null) continue
      const name = key[1] ?? key[2] ?? key[3] ?? key[4]
      const one = key[5] === undefined ? { text: name, at: part.at } : { text: part.text.slice(key[0].length).trim(), at: part.at + key[0].length }
      keys.set(name, one)
      parts.push({ kind: 'key', name, computed: key[4] !== undefined, ...one })
    }
  }
  return { keys, spreads, parts }
}

/** Clean-up 3 (the B1789 review's L): whether the const at `defined` stands in a block that also holds `at` (or at the file's top). */
function inScope(file, defined, at) {
  file.blocks ??= blocksOf(file)
  let inner = null
  for (const block of file.blocks) if (block[0] < defined && defined < block[1] && (inner === null || block[0] > inner[0])) inner = block
  return inner === null || (inner[0] < at && at < inner[1])
}

/** The file's blocks and object literals, `[open, close]`, outside strings. */
function blocksOf(file) {
  const blocks = []
  const open = []
  let string = 0
  for (let at = 0; at < file.text.length; at++) {
    while (string < file.strings.length && file.strings[string][1] <= at) string++
    if (string < file.strings.length && file.strings[string][0] <= at) {
      at = file.strings[string][1] - 1
      continue
    }
    if (file.text[at] === '{') open.push(at)
    else if (file.text[at] === '}' && open.length > 0) blocks.push([open.pop(), at + 1])
  }
  return blocks
}

/**
 * Clean-up 3 (the B1789 review's L): whether `name` is a parameter of an arrow or a function without a name (a callback) whose body
 * holds `at`: the reader does not follow those, so such an env is lost.
 */
function callbackParameter(file, name, at) {
  const param = new RegExp(`(?<![\\w$.])${name}(?![\\w$])`)
  for (const head of file.text.slice(0, at).matchAll(new RegExp(String.raw`(?:\(([^()]*)\)|(?<![\w$.])(${ID}))\s*=>|\bfunction\s*\(([^()]*)\)`, 'g'))) {
    const params = head[1] ?? head[2] ?? head[3]
    if (!param.test(params)) continue
    let body = head.index + head[0].length
    if (head[3] !== undefined) body = file.text.indexOf('{', body)
    while (/\s/.test(file.text[body] ?? '')) body++
    const end = file.text[body] === '{' ? closeOf(file.text, body + 1) : body + expressionAt(file.text, body).length
    if (body <= at && at <= end) return true
  }
  return false
}

/** The file's view: its code, the names it gives the board's files, its functions and its strings. */
export function fileOf(text) {
  const code = codeOf(text)
  const names = []
  const bound = []
  const token = () => new RegExp(`${BOARD}${names.length > 0 ? `|\\b(?:${names.join('|')})\\b` : ''}`)
  const starts = () => new RegExp(String.raw`\[[^\]]*(?:${token().source})`)
  for (let grew = true; grew;) {
    grew = false
    for (const found of code.matchAll(new RegExp(String.raw`\b(?:const|let|var)\s+(${ID})\s*=\s*`, 'g'))) {
      if (names.includes(found[1])) continue
      const value = expressionAt(code, found.index + found[0].length)
      // A string that names a board's file (a script to run), or a path to one; never a start's own answer.
      if (token().test(value) && (/^['"`]/.test(value) || /^(?:path\.)?(?:join|resolve)\(|^fileURLToPath\(|^new URL\(/.test(value)) && !(/^(?:path\.)?(?:join|resolve)\(/.test(value) && starts().test(value))) {
        names.push(found[1])
        bound.push({ name: found[1], value, from: found.index, to: found.index + found[0].length + value.length })
        grew = true
      }
    }
  }
  return { text: code, names, bound, board: starts(), strings: stringsOf(code) }
}

/** A call at `at` (its name's start): `{ name, args, at, end }`. */
function callAt(file, at) {
  const head = file.text.slice(at).match(new RegExp(`^(${ID})\\s*\\(`))
  const open = at + head[0].length
  const end = closeOf(file.text, open)
  return { name: head[1], args: partsOf(file.text, open, end - 1), at, end }
}

/** The board starts of a file: `{ call, at, name, args }`, innermost, with those inside a string marked `inString`. */
export function boardStarts(text) {
  const file = typeof text === 'string' ? fileOf(text) : text
  const out = []
  for (const found of file.text.matchAll(new RegExp(`(?<![\\w$.]|function\\s+)(${ID})\\s*\\(`, 'g'))) {
    if (!isStarter(file, found[1])) continue
    const one = callAt(file, found.index)
    const call = file.text.slice(one.at, one.end)
    if (!file.board.test(call)) continue
    // In a string: in a script the file names (judged by the starts that run that name), or inside another start (judged by it).
    const holder = file.bound.find(each => /^['"`]/.test(each.value) && each.from <= one.at && one.at < each.to)
    out.push({ ...one, call, holder: holder?.name ?? null, inString: file.strings.some(([from, to]) => from < one.at && one.at < to) })
  }
  for (const one of out) one.runner = out.find(other => other !== one && other.at < one.at && one.end <= other.end) ?? null
  return out
}

/** Whether a call of `name` starts a process: node's own, or a function of the file that makes such a call (followed a few deep). */
function isStarter(file, name, depth = 0) {
  if (DIRECT.has(name)) return true
  if (depth > 4) return false
  file.starters ??= new Map()
  if (file.starters.has(`${name}@${depth}`)) return file.starters.get(`${name}@${depth}`)
  file.starters.set(`${name}@${depth}`, false)
  const fn = functionNamed(file, name)
  const body = fn === null ? '' : file.text.slice(fn.body[0], fn.body[1])
  const starts = fn !== null && [...body.matchAll(new RegExp(`(?<![\\w$.]|function\\s+)(${ID})\\s*\\(`, 'g'))].some(found => found[1] !== name && isStarter(file, found[1], depth + 1))
  file.starters.set(`${name}@${depth}`, starts)
  return starts
}

/** The function `name` of the file, defined before or after `at`: `{ params: [{ text, at }], body: [from, to), open }`, or null. */
function functionNamed(file, name) {
  // function x(...) {}, const x = function (...) {}, const x = (...) => ..., const x = async args => ... (one parameter, no brackets).
  const heads = [...file.text.matchAll(new RegExp(String.raw`(?:\bfunction\s+${name}\s*\(|\b(?:const|let)\s+${name}\s*=\s*(?:async\s+)?(?:function\b[^(]*\(|\(|(${ID})\s*=>))`, 'g'))]
  if (heads.length !== 1) return null
  const head = heads[0]
  let params
  let after
  if (head[1] !== undefined) {
    // A single parameter without brackets: from its name to its arrow.
    const at = head.index + head[0].length - head[0].slice(head[0].lastIndexOf(head[1])).length
    params = [{ text: head[1], at }]
    after = head.index + head[0].length
  } else {
    const open = head.index + head[0].length
    const shut = closeOf(file.text, open)
    params = partsOf(file.text, open, shut - 1)
    after = shut + file.text.slice(shut).match(/^\s*(?:=>\s*)?/)[0].length
  }
  while (/\s/.test(file.text[after] ?? '')) after++
  // A block to its closing bracket; any other body (an arrow's expression) to its own end, over any number of lines.
  const end = file.text[after] === '{' ? closeOf(file.text, after + 1) : after + expressionAt(file.text, after).length
  return { params, body: [after, end], open: head.index + head[0].length }
}

/** The function around `at` whose parameters name `name`: `{ fn, index, member }` (`member` for a destructured one), or null. */
function parameterAround(file, name, at) {
  const heads = [...file.text.slice(0, at).matchAll(new RegExp(String.raw`(?:\bfunction\s+(${ID})\s*\(|\b(?:const|let)\s+(${ID})\s*=\s*(?:async\s+)?(?:function\b|\(|${ID}\s*=>))`, 'g'))].reverse()
  for (const head of heads) {
    const fn = functionNamed(file, head[1] ?? head[2])
    if (fn === null || at < fn.body[0] || at > fn.body[1]) continue
    for (const [index, param] of fn.params.entries()) {
      if (new RegExp(`^${name}\\b`).test(param.text)) return { fn: head[1] ?? head[2], index, member: null, fallback: param.text.match(/=\s*([\s\S]+)$/)?.[1]?.trim() ?? null }
      const members = membersOf(param.text)
      const member = members?.find(one => new RegExp(`^${name}\\b`).test(one))
      if (member !== undefined) return { fn: head[1] ?? head[2], index, member: name, fallback: member.match(/=\s*([\s\S]+)$/)?.[1]?.trim() ?? null }
    }
  }
  return null
}

const INHERIT = { inherit: true }

/** A destructured parameter's members (`{ timeout = 1, env = process.env } = {}`), each as written; null for a plain one. */
const membersOf = text => (text.startsWith('{') ? partsOf(text, 1, closeOf(text, 1) - 1).map(one => one.text) : null)

/**
 * Whether the environment `expression` (at `at`) is kept, under `bind` (a name of a helper's parameter, as one call gave it). A name
 * of a helper's parameter with no binding is followed to every call of that helper.
 */
export function keptEnv(file, expression, at, bind = new Map(), depth = 0) {
  if (expression === INHERIT) return true
  if (depth > 12 || typeof expression !== 'string' || expression.trim() === '') return false
  const text = expression.trim()
  if (KEPT_WHOLE.test(text)) return true
  const object = objectOf(file.text, at ?? 0, text)
  if (object !== null) return keptObject(file, object, bind, depth)
  const name = text.match(new RegExp(`^(${ID})(?:\\s*\\([\\s\\S]*\\))?$`))?.[1]
  if (name === undefined) return false
  if (bind.has(name)) {
    const given = bind.get(name)
    return keptEnv(file, given.text, given.at, given.bind, depth + 1)
  }
  const param = parameterAround(file, name, at)
  if (param !== null) return everyCall(file, param.fn, (call, args, callBind) => keptEnv(file, ...givenFor(file, param, args, callBind), callBind, depth + 1), depth)
  if (callbackParameter(file, name, at)) return false
  // A const before it in a block around it, or a function (env(board)) whose body makes the environment.
  const defined = constOf(file, name, at)
  if (defined !== null) {
    const arrow = defined.value.match(/^(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>\s*([\s\S]*)$/)
    if (arrow === null) return keptEnv(file, defined.value, defined.from, bind, depth + 1)
    const body = arrow[1].replace(/^\(([\s\S]*)\)$/, '$1').trim()
    return keptEnv(file, body, file.text.indexOf(body, defined.from), bind, depth + 1)
  }
  // A function of the file (coldEnv(board)): every value it returns.
  const fn = functionNamed(file, name)
  if (fn !== null) {
    const returns = [...file.text.slice(fn.body[0], fn.body[1]).matchAll(/\breturn\s+/g)].map(one => fn.body[0] + one.index + one[0].length)
    return returns.length > 0 && returns.every(from => keptEnv(file, expressionAt(file.text, from), from, new Map(), depth + 1))
  }
  return false
}

/**
 * Clean-up 3 (the B1789 review's C): an object literal env, read in its order. It keeps the marker when a kept spread or a key that
 * fills a marker comes last among what can set one: a key that empties one, or a spread it cannot read, makes it lost. A spread it
 * reads (a name of an object literal) sets what its own parts set.
 */
function keptObject(file, object, bind, depth) {
  return statesOf(file, object, bind, depth, [false]).every(Boolean)
}

/**
 * Whether the marker stands after the object's parts, from each of `states` (one per way it can be reached): a spread of a helper's
 * parameter (`{ ...process.env, ...env }`) is followed to every call of that helper, each call one way on.
 */
function statesOf(file, object, bind, depth, states) {
  if (depth > 12) return [false]
  for (const part of object.parts) {
    if (part.kind === 'key') {
      // A computed key may be the marker: unreadable, but for src/testApps.mjs's own name of it.
      if (part.computed && part.name.trim() !== 'TEST_APPS') states = [false]
      else if (MARKERS.has(part.name) || part.computed) states = [!EMPTY.test(part.text)]
      continue
    }
    if (KEPT_SPREAD.test(part.text)) {
      states = [true]
      continue
    }
    const branches = branchesOf(part)
    if (branches !== null) {
      // `...(fast ? { A: '1' } : {})`: each branch one way on.
      const before = states
      states = branches.flatMap(branch => statesOf(file, { parts: [{ kind: 'spread', ...branch }] }, bind, depth + 1, before))
      continue
    }
    const name = part.text.match(new RegExp(`^(${ID})$`))?.[1]
    // Clean-up 3, chat 1's check: a spread of what a call left out (a parameter with no argument) adds nothing at run time.
    if (name !== undefined && bind.has(name) && bind.get(name).text === INHERIT) continue
    const param = name === undefined || bind.has(name) ? null : parameterAround(file, name, part.at)
    if (param !== null) {
      const calls = callsOf(file, param.fn)
      const before = states
      states = calls.length === 0 ? [false] : calls.flatMap(call => {
        const [text, at] = givenFor(file, param, call.args, new Map())
        if (text === INHERIT) return before
        if (keptEnv(file, text, at, new Map(), depth + 1)) return [true]
        const inner = objectNamed(file, { text, at }, new Map(), depth + 1)
        return inner === null ? [false] : statesOf(file, inner, new Map(), depth + 1, before)
      })
      continue
    }
    if (keptEnv(file, part.text, part.at, bind, depth + 1)) {
      states = [true]
      continue
    }
    const inner = objectNamed(file, part, bind, depth + 1)
    states = inner === null ? [false] : statesOf(file, inner, bind, depth + 1, states)
  }
  return states
}

/** The two branches of a bracketed choice `(c ? a : b)`, each `{ text, at }`, or null for any other expression. */
function branchesOf(part) {
  if (!part.text.startsWith('(') || closeOf(part.text, 1) !== part.text.length) return null
  const inner = part.text.slice(1, -1)
  let depth = 0
  let quote = null
  let ask = -1
  let nested = 0
  for (let at = 0; at < inner.length; at++) {
    const one = inner[at]
    if (quote !== null) {
      if (one === '\\') at++
      else if (one === quote) quote = null
    } else if (one === "'" || one === '"' || one === '`') quote = one
    else if ('([{'.includes(one)) depth++
    else if (')]}'.includes(one)) depth--
    else if (depth === 0 && one === '?' && inner[at + 1] !== '.' && inner[at + 1] !== '?' && inner[at - 1] !== '?') {
      if (ask < 0) ask = at
      else nested++
    } else if (depth === 0 && one === ':' && ask >= 0) {
      if (nested > 0) nested--
      else {
        const branch = (from, to) => {
          const raw = inner.slice(from, to)
          return { text: raw.trim(), at: part.at + 1 + from + (raw.length - raw.trimStart().length) }
        }
        return [branch(ask + 1, at), branch(at + 1, inner.length)]
      }
    }
  }
  return null
}

/** The object literal a name (bound, or a const in scope) or literal stands for, or null. */
function objectNamed(file, given, bind, depth) {
  if (depth > 12 || typeof given.text !== 'string') return null
  const object = objectOf(file.text, given.at ?? 0, given.text.trim())
  if (object !== null) return object
  const name = given.text.trim().match(new RegExp(`^(${ID})$`))?.[1]
  if (name === undefined) return null
  if (bind.has(name)) return objectNamed(file, bind.get(name), bind.get(name).bind, depth + 1)
  if (parameterAround(file, name, given.at) !== null || callbackParameter(file, name, given.at)) return null
  const defined = constOf(file, name, given.at)
  return defined === null ? null : objectNamed(file, { text: defined.value, at: defined.from }, bind, depth + 1)
}

/**
 * Clean-up 3 (the B1789 review's L): the last const `name` before `at` in a block that holds `at`: `{ value, from }`, or null. Chat 1's
 * check of clean-up 3, fail-safe: a name with a `var` anywhere in the file, one defined by `let`, or one changed between its const and
 * the start (`name =`, `delete name…`, `name.<marker> =`, `name[…] =`, `Object.assign(name`) has an empty value, so it reads as lost.
 */
function constOf(file, name, at) {
  if (typeof at !== 'number') return null
  const word = name.replace(/\$/g, '\\$')
  const defined = [...file.text.slice(0, at).matchAll(new RegExp(`\\b(const|let|var)\\s+${word}\\s*=\\s*`, 'g'))].filter(one => inScope(file, one.index, at)).at(-1)
  if (defined === undefined) return null
  const from = defined.index + defined[0].length
  const value = expressionAt(file.text, from)
  if (defined[1] !== 'const' || new RegExp(`\\bvar\\s+${word}(?![\\w$])`).test(file.text)) return { value: '', from }
  const between = file.text.slice(from + value.length, at)
  const changed = new RegExp(String.raw`(?<![\w$.])${word}\s*(?:\.\s*(?:WORKER_BOARD_TEST_APPS|NODE_TEST_CONTEXT)\s*|\[[^\]]*\]\s*)?=(?![=>])|\bdelete\s+${word}(?![\w$])|\bObject\.assign\(\s*${word}(?![\w$])`)
  return changed.test(between) ? { value: '', from } : { value, from }
}

/** What a call's arguments give a parameter: [the expression, its place] (INHERIT when nothing is given and no default). */
function givenFor(file, param, args, bind) {
  const arg = args[param.index]
  if (param.member === null) return arg === undefined ? [param.fallback ?? INHERIT, null] : [arg.text, arg.at]
  if (arg === undefined) return [param.fallback ?? INHERIT, null]
  return memberIn(file, arg, param.member, 0) ?? [param.fallback ?? INHERIT, null]
}

/**
 * Clean-up 3 (the B1789 review's M): the value an object argument gives `member`, its keys and spreads in their order (the last that
 * sets it decides): [text, at], null when nothing sets it, or ['', at] when a part that could set it cannot be read.
 */
function memberIn(file, given, member, depth) {
  const object = depth > 12 ? null : objectOf(file.text, given.at ?? 0, given.text.trim())
  if (object === null) return ['', given.at]
  let found = null
  for (const part of object.parts) {
    if (part.kind === 'key') {
      if (part.computed) found = ['', part.at]
      else if (part.name === member) found = [part.text, part.at]
    } else found = memberIn(file, part, member, depth + 1) ?? found
  }
  return found
}

/** The calls of the file's function `name`, its own head left out. */
function callsOf(file, name) {
  const fn = functionNamed(file, name)
  if (fn === null) return []
  return [...file.text.matchAll(new RegExp(`(?<![\\w$.]|function\\s+)${name}\\s*\\(`, 'g'))].filter(one => one.index + one[0].length !== fn.open).map(one => callAt(file, one.index))
}

/** Every call of the file's function `name` (none: false) passes `check(call, args, bind)`. */
function everyCall(file, name, check, depth) {
  if (depth > 12) return false
  const calls = callsOf(file, name)
  return calls.length > 0 && calls.every(call => check(call, call.args, new Map()))
}

/**
 * The environments a direct start's options can give, each [an expression, INHERIT or '' (unreadable), its place, its binding]. Clean-up
 * 3 (the B1789 review's M): the keys and spreads in their order, the last that sets env deciding; a spread of a helper's parameter is
 * followed to every call of that helper.
 */
function optionsEnvs(file, options, bind, depth = 0) {
  if (options === undefined || options.text === INHERIT) return [[INHERIT, null, bind]]
  if (depth > 12) return [['', options.at, bind]]
  const object = objectOf(file.text, options.at ?? 0, options.text.trim())
  if (object !== null) {
    let envs = [[INHERIT, null, bind]]
    for (const part of object.parts) {
      if (part.kind === 'key') {
        if (part.computed) envs = [['', part.at, bind]]
        else if (part.name === 'env') envs = [[part.text, part.at, bind]]
      } else {
        const before = envs
        envs = optionsEnvs(file, part, bind, depth + 1).flatMap(one => (one[0] === INHERIT ? before : [one]))
      }
    }
    return envs
  }
  const name = options.text.trim().match(new RegExp(`^(${ID})$`))?.[1]
  if (name !== undefined && bind.has(name)) return optionsEnvs(file, bind.get(name), bind.get(name).bind, depth + 1)
  if (name !== undefined) {
    const param = parameterAround(file, name, options.at)
    if (param !== null) {
      const calls = callsOf(file, param.fn)
      if (calls.length === 0) return [['', options.at, bind]]
      return calls.flatMap(call => {
        const [text, at] = givenFor(file, param, call.args, new Map())
        return optionsEnvs(file, { text, at }, new Map(), depth + 1)
      })
    }
    if (callbackParameter(file, name, options.at)) return [['', options.at, bind]]
    const defined = constOf(file, name, options.at)
    if (defined !== null) return optionsEnvs(file, { text: defined.value, at: defined.from }, bind, depth + 1)
  }
  return [['', options.at, bind]]
}

/** Whether the start `one` (of boardStarts) keeps the test's environment, as the header says. */
export function startKept(file, one, bind = new Map(), depth = 0) {
  if (depth > 12) return false
  if (DIRECT.has(one.name)) {
    // spawn(program, words, options), and the like; spawn(program, options) when the second is an object.
    const options = one.args.length > 2 ? one.args[2] : one.args[1]?.text.startsWith('{') ? one.args[1] : undefined
    return optionsEnvs(file, options, bind).every(([env, at, envBind]) => keptEnv(file, env, at ?? one.at, envBind, depth + 1))
  }
  // A helper of the file: each start in its body, with its parameters bound to this call's arguments.
  const fn = functionNamed(file, one.name)
  if (fn === null) return false
  const inner = new Map()
  for (const [index, param] of fn.params.entries()) {
    const members = membersOf(param.text)
    if (members === null) {
      const named = param.text.match(new RegExp(`^(${ID})`))?.[1]
      const arg = one.args[index]
      const fallback = param.text.match(/=\s*([\s\S]+)$/)?.[1]?.trim()
      if (named !== undefined) inner.set(named, arg === undefined ? (fallback === undefined ? { text: INHERIT, at: null, bind } : { text: fallback, at: param.at, bind: new Map() }) : { ...arg, bind })
    } else {
      for (const member of members) {
        const named = member.match(new RegExp(`^(${ID})`))[1]
        const [text, at] = givenFor(file, { index, member: named, fallback: member.match(/=\s*([\s\S]+)$/)?.[1]?.trim() ?? null }, one.args, bind)
        inner.set(named, { text, at: at ?? param.at, bind })
      }
    }
  }
  const starts = [...file.text.slice(fn.body[0], fn.body[1]).matchAll(new RegExp(`(?<![\\w$.]|function\\s+)(${ID})\\s*\\(`, 'g'))]
    .map(found => callAt(file, fn.body[0] + found.index))
    .filter(call => DIRECT.has(call.name) || (call.name !== one.name && functionNamed(file, call.name) !== null && isStarter(file, call.name)))
  return starts.length > 0 && starts.every(call => startKept(file, call, inner, depth + 1))
}

/** Every start of a file's `text` with its verdict: `{ call, at, kept }`. A start in a string is judged by the start that runs it. */
export function startsOf(text) {
  const file = fileOf(text)
  const starts = boardStarts(file)
  const judged = one => {
    if (one.inString && one.runner !== null) return judged(one.runner)
    // A start in a string that no start of the file runs (a script written to a file, run by another program): not read, so lost.
    if (one.holder === null) return !one.inString && startKept(file, one)
    const runners = starts.filter(other => !other.inString && other.runner === null && new RegExp(`\\b${one.holder}\\b`).test(other.call))
    return runners.length > 0 && runners.every(other => judged(other))
  }
  return starts.map(one => ({ call: one.call, at: one.at, kept: judged(one) }))
}

/**
 * Chat 1's floor (H): a file whose code names server.mjs or start-board.mjs (not in an import) and starts a process of node's, but in
 * which no board start is found: a shape the reader cannot read, unless the file only names the board (test/testApps.test.mjs lists
 * those, each with why).
 */
export function namesWithoutStart(text) {
  const code = codeOf(text).replace(/^\s*(?:import|export)\b[^\n]*$/gm, '').replace(/\bimport\(\s*(['"`])[^'"`]*\1\s*\)/g, '')
  return new RegExp(BOARD).test(code) && /(?<![\w$.])(?:spawn|spawnSync|execFile|execFileSync|fork)\s*\(/.test(code) && startsOf(text).length === 0
}
