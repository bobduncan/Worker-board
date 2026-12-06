// B1789 (chat 1's reviews): the static check that every board a test starts keeps the test's marker (src/testApps.mjs), used by
// test/testApps.test.mjs. A start is the innermost call with an array (its program's words) that holds server.mjs or start-board.mjs,
// written out or through a name the file gives it (`const SCRIPT = join(..., 'start-board.mjs')`, a script in a string). Its
// environment is read, never guessed: a direct spawn, spawnSync, execFile, execFileSync or fork of this process without one inherits
// this process's (kept); every other call goes through a helper of the file, whose parameters are followed to this call's arguments
// (also an options object, its `env` with its default, an options variable). A name is followed to its const or to the function it
// is a parameter of, at every call of that function. Anything it cannot read counts as lost. A start inside a string is judged by the
// call that runs that string.

/** An environment made from the test's own: a spread of it (or startEnv's or cleanEnv's copy), itself, or one that names the marker. */
const KEPT = /\.\.\.\s*(?:process\.env\b(?!\s*\.)|startEnv\(process\.env\)|cleanEnv\(\)|outsideQueue\(process\.env\))|^\s*(?:startEnv\(process\.env\)|process\.env)\s*$|\bWORKER_BOARD_TEST_APPS\s*:\s*(?!''|""|``|undefined\b|null\b)[^\s,}]/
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

/** An object literal's own keys: `{ key: { text, at } }`, a shorthand as its name, and its spreads. Null when it is no object literal. */
function objectOf(text, at, expression) {
  if (!expression.startsWith('{')) return null
  const open = text.indexOf('{', at) + 1
  const keys = new Map()
  const spreads = []
  for (const part of partsOf(text, open, closeOf(text, open) - 1)) {
    const spread = part.text.match(/^\.\.\.\s*/)
    if (spread !== null) spreads.push({ text: part.text.slice(spread[0].length), at: part.at + spread[0].length })
    else {
      const key = part.text.match(new RegExp(`^(?:(${ID})|'([^']*)'|"([^"]*)"|\\[([^\\]]+)\\])\\s*(:)?`))
      if (key === null) continue
      const name = key[1] ?? key[2] ?? key[3] ?? key[4]
      keys.set(name, key[5] === undefined ? { text: name, at: part.at } : { text: part.text.slice(key[0].length).trim(), at: part.at + key[0].length })
    }
  }
  return { keys, spreads }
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
  if (depth > 12 || typeof expression !== 'string' || expression === '') return false
  if (KEPT.test(expression)) return true
  const name = expression.match(new RegExp(`^(${ID})(?:\\s*\\([\\s\\S]*\\))?$`))?.[1]
  if (name === undefined) return false
  if (bind.has(name)) {
    const given = bind.get(name)
    return keptEnv(file, given.text, given.at, given.bind, depth + 1)
  }
  const param = parameterAround(file, name, at)
  if (param !== null) return everyCall(file, param.fn, (call, args, callBind) => keptEnv(file, ...givenFor(file, param, args, callBind), callBind, depth + 1), depth)
  // A const before it, or a function (env(board)) whose body makes the environment.
  const defined = [...file.text.slice(0, at).matchAll(new RegExp(`\\b(?:const|let|var)\\s+${name}\\s*=\\s*`, 'g'))].at(-1)
  if (defined !== undefined) {
    const from = defined.index + defined[0].length
    const value = expressionAt(file.text, from)
    const arrow = value.match(/^(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>\s*([\s\S]*)$/)
    return keptEnv(file, arrow === null ? value : arrow[1].replace(/^\(([\s\S]*)\)$/, '$1').trim(), from, bind, depth + 1)
  }
  // A function of the file (coldEnv(board)): every value it returns.
  const fn = functionNamed(file, name)
  if (fn !== null) {
    const returns = [...file.text.slice(fn.body[0], fn.body[1]).matchAll(/\breturn\s+/g)].map(one => fn.body[0] + one.index + one[0].length)
    return returns.length > 0 && returns.every(from => keptEnv(file, expressionAt(file.text, from), from, new Map(), depth + 1))
  }
  return false
}

/** What a call's arguments give a parameter: [the expression, its place] (INHERIT when nothing is given and no default). */
function givenFor(file, param, args, bind) {
  const arg = args[param.index]
  if (param.member === null) return arg === undefined ? [param.fallback ?? INHERIT, null] : [arg.text, arg.at]
  if (arg === undefined) return [param.fallback ?? INHERIT, null]
  const object = objectOf(file.text, arg.at, arg.text)
  if (object === null) return ['', arg.at]
  if (object.keys.has(param.member)) return [object.keys.get(param.member).text, object.keys.get(param.member).at]
  return object.spreads.length > 0 ? ['', arg.at] : [param.fallback ?? INHERIT, null]
}

/** Every call of the file's function `name` (none: false) passes `check(call, args, bind)`. */
function everyCall(file, name, check, depth) {
  const fn = functionNamed(file, name)
  if (fn === null || depth > 12) return false
  const calls = [...file.text.matchAll(new RegExp(`(?<![\\w$.]|function\\s+)${name}\\s*\\(`, 'g'))].filter(one => one.index + one[0].length !== fn.open)
  return calls.length > 0 && calls.every(one => {
    const call = callAt(file, one.index)
    return check(call, call.args, new Map())
  })
}

/** The environment a direct start's options give: an expression, INHERIT, or '' (unreadable). */
function optionsEnv(file, options, bind, depth = 0) {
  if (options === undefined || options.text === INHERIT) return [INHERIT, null, bind]
  if (depth > 12) return ['', options.at, bind]
  const object = objectOf(file.text, options.at, options.text)
  if (object !== null) {
    if (object.keys.has('env')) return [object.keys.get('env').text, object.keys.get('env').at, bind]
    for (const spread of object.spreads) {
      const [env, at] = optionsEnv(file, spread, bind, depth + 1)
      if (env !== INHERIT) return [env, at, bind]
    }
    return [INHERIT, null, bind]
  }
  const name = options.text.match(new RegExp(`^(${ID})$`))?.[1]
  if (name !== undefined && bind.has(name)) return optionsEnv(file, bind.get(name), bind.get(name).bind, depth + 1)
  if (name !== undefined) {
    const defined = [...file.text.slice(0, options.at).matchAll(new RegExp(`\\b(?:const|let|var)\\s+${name}\\s*=\\s*`, 'g'))].at(-1)
    if (defined !== undefined) {
      const from = defined.index + defined[0].length
      return optionsEnv(file, { text: expressionAt(file.text, from), at: from }, bind, depth + 1)
    }
  }
  return ['', options.at, bind]
}

/** Whether the start `one` (of boardStarts) keeps the test's environment, as the header says. */
export function startKept(file, one, bind = new Map(), depth = 0) {
  if (depth > 12) return false
  if (DIRECT.has(one.name)) {
    // spawn(program, words, options), and the like; spawn(program, options) when the second is an object.
    const options = one.args.length > 2 ? one.args[2] : one.args[1]?.text.startsWith('{') ? one.args[1] : undefined
    const [env, at, envBind] = optionsEnv(file, options, bind)
    return keptEnv(file, env, at ?? one.at, envBind, depth + 1)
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
    .filter(call => DIRECT.has(call.name) || (call.name !== one.name && functionNamed(file, call.name) !== null))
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
