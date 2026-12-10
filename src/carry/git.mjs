// T5 B1 (2026-11-16): the one git runner of the carry commands (tools/carry.mjs save|load), and the data clone. Every call runs
// with `--no-optional-locks`, `-c gc.auto=0`, no prompts (GIT_TERMINAL_PROMPT=0, GCM_INTERACTIVE=never), hidden, and a time
// limit: 20 s for a local call, 60 s for fetch, push and ls-remote (a push gets more with its bytes). Content is compared by
// git blob id (`blobOf`: the same sha1 git computes, so no git call per file), never by raw bytes. Nothing here forces a push.

import '../gitEnv.mjs' // first (F125)
import { createHash } from 'node:crypto'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runHere } from '../spawnThread.mjs'

export const LOCAL_MS = 20_000
export const REMOTE_MS = 60_000
/** A push gets a second more per 100 KB (a 20 MB push: 200 s more). */
export const PUSH_MS_PER_100KB = 1000
/** The first `git add` of a set writes one object per file, about 5 ms each on this PC (5,200 files: 25 s): 20 ms of room per path. */
export const ADD_MS_PER_PATH = 20

/** The blob id git gives `bytes` (`git hash-object`): sha1 of "blob <length>\0" and the bytes. */
export function blobOf(bytes) {
  const data = Buffer.isBuffer(bytes) ? bytes : Buffer.from(String(bytes ?? ''), 'utf8')
  return createHash('sha1').update(`blob ${data.length}\0`).update(data).digest('hex')
}

/** The blob id of a file on disk, or null when it cannot be read. */
export async function blobOfFile(file, fs = { readFile }) {
  const bytes = await readIfThere(fs, file)
  return bytes === null ? null : blobOf(bytes)
}

/**
 * Review 6 (A8): the file's bytes (or text with `encoding`), null only when it is not there (ENOENT, ENOTDIR). Any other error (held by
 * another program, no right to read) is thrown: a load or save must stop, never count the file as absent (no backup, overwritten, pruned).
 */
export async function readIfThere(fs, file, encoding = undefined) {
  try {
    return encoding === undefined ? await fs.readFile(file) : await fs.readFile(file, encoding)
  } catch (error) {
    if (isAbsent(error)) return null
    throw error
  }
}

/** The one rule for "not there" (readIfThere, save's worktree look): ENOENT or ENOTDIR; any other error is no answer and is thrown. */
export const isAbsent = error => error?.code === 'ENOENT' || error?.code === 'ENOTDIR'

/** F156: the most a carry git call may write, per stream (ls-files of the whole data folder stays far under it). */
export const CARRY_MAX_BUFFER = 64 * 1024 * 1024

/**
 * The runner: `git(cwd, args, { timeoutMs, input })` resolves to `{ code, out, err }`; a call past its time is killed and answers
 * code null with "took longer than". `env` is what every call gets over the process's; `run` (spawnThread.mjs `runHere`) for tests.
 * F156 (2026-12-10, a gate's carryTwoPc under load): this runner answered at the child's 'exit', which Node may give before the
 * child's output is read, so an ls-remote that found the branch answered code 0 with no line ("origin has no branch yet"). It now
 * runs on the board's one child runner, which answers at 'close'. A call cut for its time or its output, or one that did not
 * start, never answers code 0: code null ("took longer than", "wrote more than") or 127 (not started), never read as "nothing".
 */
/** F156 clean-up (C4): the git subcommand of a call's args, past the `-c key=value` pairs (`-c credential.helper= ls-remote ...`: ls-remote). */
export const subcommandOf = args => {
  let at = 0
  while (args[at] === '-c') at += 2
  return args[at] ?? '(a call)'
}

export function gitRunner({ env = process.env, run = runHere, program = 'git' } = {}) {
  const base = { ...env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_ASKPASS: env.GIT_ASKPASS ?? '' }
  // F164: `dropEnv` names variables the call must not carry (the SSH probe: SSH_AUTH_SOCK), in any letter case (Windows).
  return async (cwd, args, { timeoutMs = LOCAL_MS, input = undefined, extraEnv = {}, dropEnv = [] } = {}) => {
    const callEnv = { ...base, ...extraEnv }
    const dropped = new Set(dropEnv.map(name => name.toUpperCase()))
    for (const name of Object.keys(callEnv)) if (dropped.has(name.toUpperCase())) delete callEnv[name]
    const done = await run(program, ['--no-optional-locks', '-c', 'gc.auto=0', ...args], {
      cwd, env: callEnv, timeoutMs, maxBuffer: CARRY_MAX_BUFFER, input: input === undefined ? null : String(input),
    })
    const out = done.stdout ?? ''
    const err = done.stderr ?? ''
    if (done.error === null) return { code: done.code ?? 1, out, err, args }
    if (done.error === 'timeout') return { code: null, out, err: `git ${subcommandOf(args)} took longer than ${timeoutMs / 1000} s`, args }
    if (done.error === 'maxBuffer') return { code: null, out, err: `git ${subcommandOf(args)} wrote more than ${CARRY_MAX_BUFFER / 1024 / 1024} MB`, args }
    return { code: 127, out, err: String(done.error), args }
  }
}

/**
 * F156 (chat 1's review, one rule, one place): the output of a call that answered code 0, else an Error naming the call and its words.
 * A cut call (code null), one that did not start (127) or one git refused is never read as "no output" (an empty save, nothing staged).
 * A caller for whom a non-zero code has a meaning of its own (`rev-parse --verify --quiet`: not there) reads `code` first.
 */
const outOf = result => {
  if (result?.code === 0) return String(result.out ?? '')
  const words = String(result?.err ?? '').trim()
  throw new Error(`git ${subcommandOf(result?.args ?? [])} failed: ${words || `code ${result?.code}`}`)
}
/** One line of a call's output, trimmed; '' for none. Throws when the call did not answer code 0 (outOf). */
export const line = result => outOf(result).trim().split(/\r?\n/)[0] ?? ''
/** The lines of a call's output, trimmed, without empty ones. Throws when the call did not answer code 0 (outOf). */
export const lines = result => outOf(result).split(/\r?\n/).map(one => one.trim()).filter(one => one !== '')

/** `ref`'s commit, or null when it is not there (`rev-parse --verify --quiet` answers code 1); any other failure throws. */
export async function commitOf(git, dir, ref) {
  const asked = await git(dir, ['rev-parse', '--verify', '--quiet', ref])
  return asked.code === 1 ? null : line(asked) || null
}

/**
 * The branch the folder is on, unborn ones too (`symbolic-ref --short -q HEAD`; `rev-parse --abbrev-ref HEAD` fails on a fresh orphan);
 * 'HEAD' when it is on none (detached: code 1); any other failure throws.
 */
async function branchOf(git, dir) {
  const asked = await git(dir, ['symbolic-ref', '--short', '-q', 'HEAD'])
  return asked.code === 1 ? 'HEAD' : line(asked)
}

/** A git config value, '' when it is not set (`git config <key>` answers code 1); any other failure throws. */
async function configValue(git, dir, key) {
  const asked = await git(dir, ['config', key])
  return asked.code === 1 ? '' : line(asked)
}

/** Whether `remote` holds `branch`: its commit, or null. `git ls-remote` with the remote limit. */
export async function remoteBranch(git, cwd, remote, branch) {
  const asked = await git(cwd, ['ls-remote', '--heads', remote, `refs/heads/${branch}`], { timeoutMs: REMOTE_MS })
  if (asked.code !== 0) throw new Error(`ls-remote ${remote} failed: ${asked.err.trim() || `code ${asked.code}`}`)
  const found = /^([0-9a-f]{40})\s/.exec(line(asked))
  return found ? found[1] : null
}

/**
 * Whether the remote answers an ANONYMOUS read (then it is public, and the data must not go there): `ls-remote` with every credential
 * helper off and prompts off. A local path (or file://) remote is "anonymous" by nature and is taken as private (a test's bare repository).
 * F156 (chat 1's review): it fails closed. Code 0 is public, git's own refusal (128) is private; a cut call (null), one that did not
 * start (127) or any other answer is "unknown", and throws: the save stops rather than send the data to a remote it could not check.
 * F164: an SSH remote (ssh://..., user@host:path) is asked twice. (a) Its https twin (https://host/path), anonymously as above: code 0
 * is public (a public GitHub repo is public over SSH too). (b) Otherwise over SSH with no key at all (sshProbeCommand: no agent, no
 * identity, no config file's identities, no password, a throw-away known-hosts file): code 0 is public, anything else is "private, or not
 * reachable from here". Each probe has the remote bound (REMOTE_MS); a twin that is cut or refused goes on to (b).
 */
export const PUBLIC = 'public'
export const NOT_PUBLIC = 'private, or not reachable from here'
export const LOCAL_PATH = 'a local path (taken as private)'
const ANONYMOUS = { GIT_CONFIG_PARAMETERS: "'credential.helper='" }

/**
 * F164: an SSH remote's host, port and path, or null for any other remote. `ssh://[user@]host[:port]/path` (also git+ssh, ssh+git) and
 * git's scp-like `[user@]host:path` (a colon before any slash; one letter before it is a Windows drive, a local path).
 */
export function sshRemoteOf(remote) {
  const url = /^(?:ssh|git\+ssh|ssh\+git):\/\/(?:[^@/]+@)?(\[[^\]]+\]|[^:/]+)(?::(\d+))?(\/.*)$/i.exec(remote)
  if (url) return { host: url[1].replace(/^\[|\]$/g, ''), port: url[2] ?? null, path: url[3] }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(remote)) return null
  const scp = /^(?:([^@/:]+)@)?([^@/:]+):(.*)$/.exec(remote)
  if (scp === null || (scp[1] === undefined && scp[2].length === 1)) return null
  return { host: scp[2], port: null, path: scp[3] }
}

/** F164: the https twin of an SSH remote: https://host/path (no user, no port). */
export const httpsTwinOf = (ssh, host = ssh.host) => `https://${host}/${ssh.path.replace(/^\/+/, '')}`

/**
 * F164: the ssh command of the SSH probe: no key can log in. `-F none` reads no config file (a config's IdentityFile would add a key:
 * IdentityFile is cumulative, `IdentityFile=none` does not clear it; checked with `ssh -G` on OpenSSH 9.9p1 (git's) and 9.5p2
 * (Windows'), both accept IdentityFile=none and -F none). The host's real name and port come from `ssh -G` (sshConfigOf), so an alias
 * still reaches its host. The known-hosts file is a throw-away one: the person's own is never read or written.
 */
export function sshProbeCommand({ knownHosts, hostName = null, port = null }) {
  return ['ssh', '-F', 'none', '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes', '-o', 'IdentityFile=none', '-o', 'IdentityAgent=none',
    '-o', 'PasswordAuthentication=no', '-o', 'KbdInteractiveAuthentication=no', '-o', 'StrictHostKeyChecking=no',
    '-o', `"UserKnownHostsFile=${knownHosts.replace(/\\/g, '/')}"`,
    ...(hostName === null ? [] : ['-o', `HostName=${hostName}`]), ...(port === null ? [] : ['-o', `Port=${port}`])].join(' ')
}

/** F164: what the person's ssh config makes of `host` (`ssh -G`, no network): `{ hostName, port }`, or null when ssh cannot say. */
export async function sshConfigOf(host, { run = runHere } = {}) {
  const done = await run('ssh', ['-G', host], { cwd: process.cwd(), env: process.env, timeoutMs: LOCAL_MS, maxBuffer: CARRY_MAX_BUFFER, input: null })
  if (done.error !== null || done.code !== 0) return null
  const value = key => (new RegExp(`^${key} (.+)$`, 'm').exec(String(done.stdout ?? '')) ?? [])[1]?.trim() ?? null
  return { hostName: value('hostname'), port: value('port') }
}

export async function isAnonymouslyReadable(git, cwd, remote, { sshConfig = sshConfigOf, tmp = tmpdir(), fs = { mkdtemp, rm } } = {}) {
  const ssh = sshRemoteOf(remote)
  if (ssh === null && (!/^[a-z][a-z0-9+.-]*:\/\//i.test(remote) || /^file:/i.test(remote))) return LOCAL_PATH
  if (ssh === null) {
    const asked = await git(cwd, ['-c', 'credential.helper=', 'ls-remote', '--heads', remote], { timeoutMs: REMOTE_MS, extraEnv: ANONYMOUS })
    if (asked.code === 0) return PUBLIC
    // F156 clean-up (C1, chat 1): git's own refusal (128) is the same code for "asks for a login" and "cannot reach it" (no network, a
    // wrong host), and its words are in the PC's language: there is no language-free way to split them. Both are kept as "not public"
    // and named honestly: a remote this PC cannot reach takes no push either, so the save stops at the push then, not here.
    if (asked.code === 128) return NOT_PUBLIC
    throw new Error(`could not tell whether ${remote} answers an anonymous read: ${String(asked.err ?? '').trim() || `code ${asked.code}`}`)
  }
  const config = await sshConfig(ssh.host)
  const hostName = config?.hostName || ssh.host
  // (a) the https twin, anonymously
  const twin = await git(cwd, ['-c', 'credential.helper=', 'ls-remote', '--heads', httpsTwinOf(ssh, hostName)], { timeoutMs: REMOTE_MS, extraEnv: ANONYMOUS })
  if (twin.code === 0) return PUBLIC
  // (b) over SSH with no key, no agent, a throw-away known-hosts file
  const dir = await fs.mkdtemp(join(tmp, 'carry-ssh-'))
  try {
    const command = sshProbeCommand({ knownHosts: join(dir, 'known_hosts'), hostName: hostName === ssh.host ? null : hostName, port: ssh.port === null ? (config?.port && config.port !== '22' ? config.port : null) : null })
    const asked = await git(cwd, ['-c', 'credential.helper=', 'ls-remote', '--heads', remote], { timeoutMs: REMOTE_MS, extraEnv: { ...ANONYMOUS, GIT_SSH_COMMAND: command, GIT_SSH_VARIANT: 'ssh' }, dropEnv: ['SSH_AUTH_SOCK', 'SSH_AGENT_PID'] })
    return asked.code === 0 ? PUBLIC : NOT_PUBLIC
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

/**
 * The data clone in `dir`: a nested, single-branch clone of `remote`'s `branch`, `core.autocrlf=false` in its own config, its first
 * commit `.gitattributes` with `* -text` when the branch is new (an orphan init then). Answers `{ made: 'cloned' | 'init' | 'kept',
 * head }`; `head` is the branch's commit or null for a fresh orphan.
 */
export async function ensureDataClone({ git, dir, remote, branch, fs = { access, mkdir, readFile, writeFile }, identity = { name: 'worker board', email: 'board@localhost' } }) {
  const isRepo = await fs.access(join(dir, '.git')).then(() => true, () => false)
  if (isRepo) {
    const onBranch = await branchOf(git, dir)
    await ownExcludesOnly(git, dir, fs)
    if (onBranch !== branch) {
      // The other kind of save lives here (a practice save, then the final one, in the one default folder): switch to this kind's branch,
      // from origin when it is there, else as a fresh orphan. The folder is the commands' own: its files are the branch's alone.
      const changed = await git(dir, ['status', '--porcelain'])
      if (lines(changed).length > 0) throw new Error(`the data folder ${dir} is on ${onBranch} and has changes of its own: move it away, or use --data for a folder of its own`)
      const upstream = await remoteBranch(git, dir, 'origin', branch)
      if (upstream !== null) {
        const fetched = await git(dir, ['fetch', '-q', 'origin', branch], { timeoutMs: REMOTE_MS * 3 })
        if (fetched.code !== 0) throw new Error(`fetch of ${branch} failed: ${fetched.err.trim()}`)
        const switched = await git(dir, ['checkout', '-q', '-B', branch, 'FETCH_HEAD'])
        if (switched.code !== 0) throw new Error(`checkout of ${branch} failed: ${switched.err.trim()}`)
        return { made: 'switched', head: upstream }
      }
      // A local branch of this kind is here already (an earlier save of this kind, not pushed yet): switch to it; else a fresh orphan.
      if ((await git(dir, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])).code === 0) {
        const switched = await git(dir, ['checkout', '-q', branch])
        if (switched.code !== 0) throw new Error(`checkout of ${branch} failed: ${switched.err.trim()}`)
        return { made: 'switched', head: await commitOf(git, dir, 'HEAD') }
      }
      for (const args of [['checkout', '-q', '--orphan', branch], ['rm', '-rfq', '--cached', '.']]) {
        const done = await git(dir, args)
        if (done.code !== 0) throw new Error(`${args.join(' ')} failed in ${dir}: ${done.err.trim() || `code ${done.code}`}`)
      }
      await emptyButGit(dir, fs)
      await firstCommit(git, dir, fs)
      return { made: 'init', head: null }
    }
    const head = await commitOf(git, dir, 'HEAD')
    return { made: 'kept', head }
  }
  const upstream = await remoteBranch(git, process.cwd(), remote, branch)
  if (upstream !== null) {
    const cloned = await git(process.cwd(), ['clone', '-c', 'core.autocrlf=false', '--single-branch', '--branch', branch, remote, dir], { timeoutMs: REMOTE_MS * 5 })
    if (cloned.code !== 0) throw new Error(`clone of ${branch} failed: ${cloned.err.trim() || `code ${cloned.code}`}`)
    await ownExcludesOnly(git, dir, fs)
    await setIdentity(git, dir, identity)
    return { made: 'cloned', head: upstream }
  }
  await fs.mkdir(dir, { recursive: true })
  for (const args of [['init', '-q'], ['remote', 'add', 'origin', remote], ['checkout', '-q', '--orphan', branch]]) {
    const done = await git(dir, args)
    if (done.code !== 0) throw new Error(`${args.join(' ')} failed in ${dir}: ${done.err.trim() || `code ${done.code}`}`)
  }
  await ownExcludesOnly(git, dir, fs)
  await setIdentity(git, dir, identity)
  await firstCommit(git, dir, fs)
  return { made: 'init', head: null }
}

/**
 * A look at the data folder without a write (a dry run): `{ made: 'none' | 'peeked', exists, onBranch, head }`; `head` only when the
 * folder is on `branch`.
 */
export async function peekDataClone({ git, dir, branch, fs = { access } }) {
  const isRepo = await fs.access(join(dir, '.git')).then(() => true, () => false)
  if (!isRepo) return { made: 'none', exists: false, onBranch: false, head: null }
  const onBranch = await branchOf(git, dir) === branch
  return { made: 'peeked', exists: true, onBranch, head: onBranch ? await commitOf(git, dir, 'HEAD') : null }
}

/**
 * The data clone's own config: `core.autocrlf=false`, and `core.excludesFile` pointed at its own `.git/info/exclude` (made empty when
 * missing), so the USER'S global ignore (`~/.config/git/ignore`, which on this PC lists `**\/.claude/settings.local.json`) does not
 * thin the set: `git add -A` by folder follows every exclude, and only the clone's own may apply.
 */
async function ownExcludesOnly(git, dir, fs) {
  const own = join(dir, '.git', 'info', 'exclude')
  if (!await fs.access(own).then(() => true, () => false)) { await fs.mkdir(join(dir, '.git', 'info'), { recursive: true }); await fs.writeFile(own, '') }
  // F156 clean-up (C11): both settings are checked; a cut or failed one throws (line), so `git add -A` never runs under the global ignore.
  for (const args of [['config', 'core.autocrlf', 'false'], ['config', 'core.excludesFile', own]]) line(await git(dir, args))
}

/** The orphan branch's first commit: `.gitattributes` with `* -text` and the README. */
async function firstCommit(git, dir, fs) {
  await fs.writeFile(join(dir, '.gitattributes'), '* -text\n')
  await fs.writeFile(join(dir, 'README.md'), [
    '# Worker board data', '',
    'The board\'s travelling data (plan, focus, goals, steps, settings, memory, the record of the pictures), written by',
    '`npm run save` in the worker-board folder and read back by `npm run load`. Never edit by hand: the next save replaces it.', '',
  ].join('\n'))
  for (const args of [['add', '--', '.gitattributes', 'README.md'], ['commit', '-q', '-m', 'Board data: first commit']]) {
    const done = await git(dir, args)
    if (done.code !== 0) throw new Error(`${args.join(' ')} failed in ${dir}: ${done.err.trim() || `code ${done.code}`}`)
  }
}

/** Empties the data folder but for `.git` (a branch switch to a fresh orphan: the other kind's files go). */
async function emptyButGit(dir, fs) {
  const { readdir, rm } = await import('node:fs/promises')
  for (const name of await readdir(dir)) {
    if (name === '.git') continue
    await (fs.rm ?? rm)(join(dir, name), { recursive: true, force: true })
  }
}

/** A commit identity in the clone's own config when the PC has none (a PC without one refuses every commit). */
async function setIdentity(git, dir, identity) {
  const name = await configValue(git, dir, 'user.name')
  const email = await configValue(git, dir, 'user.email')
  if (name === '') await git(dir, ['config', 'user.name', identity.name])
  if (email === '') await git(dir, ['config', 'user.email', identity.email])
}

/** Whether the PC has a git identity (name and email) for `cwd`. */
export async function hasIdentity(git, cwd) {
  return await configValue(git, cwd, 'user.name') !== '' && await configValue(git, cwd, 'user.email') !== ''
}

/**
 * The top-level folders and files of `paths` (home, board, memory, settings, saved.json, ...): what `git add -A` is pointed at. The live
 * set is 5,600+ paths, about 160 KB: too long for a Windows command line (32 KB), and 5,000 literal pathspecs over stdin take git
 * past 20 s; a handful of folder pathspecs is instant.
 */
export const rootsOfPaths = paths => [...new Set(paths.map(path => String(path).split('/')[0]).filter(root => root !== '' && root !== '.' && root !== '..'))].sort()

/**
 * Stages the set's roots in the data clone (`git add -A -- <roots>`: every file under them as it is on disk, the files save removed
 * as deletions; the folder is the commands' own), commits with the FIXED message and pushes the branch, never forced. Answers
 * `{ committed, pushed, commit }`; nothing to commit is `committed: false` with the head as `commit`.
 */
export async function commitAndPush({ git, dir, branch, paths, removed = [], message, bytes = 0, dryRun = false }) {
  const roots = rootsOfPaths([...paths, ...removed])
  if (roots.length > 0) {
    const added = await git(dir, ['add', '-A', '--', ...roots], { timeoutMs: LOCAL_MS + (paths.length + removed.length) * ADD_MS_PER_PATH })
    if (added.code !== 0) throw new Error(`git add failed: ${added.err.trim()}`)
  }
  const staged = lines(await git(dir, ['diff', '--cached', '--name-only']))
  const head = await commitOf(git, dir, 'HEAD')
  if (staged.length === 0) return { committed: false, pushed: false, commit: head, staged }
  if (dryRun) {
    await git(dir, ['reset', '-q'])
    return { committed: false, pushed: false, commit: head, staged, dryRun: true }
  }
  const committed = await git(dir, ['commit', '-q', '-m', message])
  if (committed.code !== 0) throw new Error(`git commit failed: ${committed.err.trim()}`)
  const commit = line(await git(dir, ['rev-parse', 'HEAD']))
  const pushed = await git(dir, ['push', '-q', 'origin', `${branch}:${branch}`], { timeoutMs: REMOTE_MS + Math.ceil(bytes / 102_400) * PUSH_MS_PER_100KB })
  if (pushed.code !== 0) throw new Error(`git push of ${branch} failed: ${pushed.err.trim() || `code ${pushed.code}`}`)
  return { committed: true, pushed: true, commit, staged }
}

/** Fetches the data clone's branch and fast-forwards to it; never a merge, never a reset over local commits. `{ before, after }`. */
export async function fastForward({ git, dir, branch }) {
  const before = await commitOf(git, dir, 'HEAD')
  const fetched = await git(dir, ['fetch', '-q', 'origin', branch], { timeoutMs: REMOTE_MS * 3 })
  if (fetched.code !== 0) throw new Error(`fetch of ${branch} failed: ${fetched.err.trim() || `code ${fetched.code}`}`)
  const moved = await git(dir, ['merge', '-q', '--ff-only', 'FETCH_HEAD'])
  if (moved.code !== 0) throw new Error(`the data folder ${dir} is not behind ${branch} in a straight line (${moved.err.trim().split('\n')[0]}): it was changed here; move it away and load again`)
  const after = line(await git(dir, ['rev-parse', 'HEAD']))
  return { before, after }
}

/**
 * The local branches of a repository with their commits: `[{ branch, commit, upstream }]` (`upstream` the commit of origin/<branch>
 * when fetched, else null).
 */
export async function localBranches(git, repo) {
  const refs = lines(await git(repo, ['for-each-ref', '--format=%(refname:short) %(objectname)', 'refs/heads/']))
  const out = []
  for (const one of refs) {
    const [branch, commit] = one.split(' ')
    const upstream = await commitOf(git, repo, `refs/remotes/origin/${branch}`)
    out.push({ branch, commit, upstream })
  }
  return out
}

/** How many commits `branch` has that `base` has not (with no `base`: that no remote has); a cut or failed count throws. */
export async function aheadOf(git, repo, branch, base) {
  const counted = await git(repo, ['rev-list', '--count', `${base}..${branch}`])
  if (counted.code === 0) return Number(line(counted)) || 0
  // F156 (delta review): a cut or failed count throws (line), never "nothing to push". F156 clean-up (C6, chat 1): a base that is not
  // there (no origin/main: default branch master, a pruned ref) counts the branch's commits that no remote has; with no remote at all
  // (review round 2) there is nothing to push to, so nothing counts (the save plans no push it cannot make).
  if (await commitOf(git, repo, base) !== null) return Number(line(counted)) || 0
  if (!await hasRemote(git, repo)) return 0
  return Number(line(await git(repo, ['rev-list', '--count', branch, '--not', '--remotes']))) || 0
}

/** Whether `repo` has any remote (`config --get-regexp ^remote\..*\.url$`: code 1 none, 0 some); a cut or failed call throws (line). */
export async function hasRemote(git, repo) {
  const asked = await git(repo, ['config', '--get-regexp', '^remote\\..*\\.url$'])
  if (asked.code === 1) return false
  line(asked)
  return true
}

/** Whether a push of `branch` to origin would be a fast-forward: origin's copy is absent or an ancestor of the local commit. */
export async function pushIsFastForward(git, repo, branch, upstream) {
  if (upstream === null) return true
  const asked = await git(repo, ['merge-base', '--is-ancestor', upstream, branch])
  // F156 clean-up (C10): 0 is yes, 1 is no; a cut, unstarted or failed call throws (line), never "not a fast-forward".
  if (asked.code === 1) return false
  line(asked)
  return true
}

/** Pushes `branch` to origin, never forced. */
export async function pushBranch(git, repo, branch) {
  const pushed = await git(repo, ['push', '-q', 'origin', `${branch}:${branch}`], { timeoutMs: REMOTE_MS * 3 })
  if (pushed.code !== 0) throw new Error(`push of ${branch} failed: ${pushed.err.trim() || `code ${pushed.code}`}`)
  return line(await git(repo, ['rev-parse', branch]))
}

/** `git status --porcelain` of tracked files only (untracked ones are fine): the changed paths. */
export async function trackedChanges(git, repo) {
  const status = await git(repo, ['status', '--porcelain', '--untracked-files=no'])
  if (status.code !== 0) throw new Error(`git status in ${repo} failed: ${status.err.trim()}`)
  // The two status letters, a space, the path (never trimmed first: a leading space is a letter's place).
  return String(status.out).split(/\r?\n/).filter(one => one.length > 3).map(one => one.slice(3).trim())
}

/**
 * The commits of `repo`'s HEAD that its upstream does not have. F156 clean-up (C2): whether an upstream is set is asked first
 * (`config --get branch.<b>.merge`, code 1: none). With one set, `@{u}` must answer: a gone upstream (the ref pruned) stops the save
 * with words that name the branch, its upstream and the fix; any other failure throws too, never "0 ahead". With none, or on a
 * detached HEAD, HEAD is counted against origin/main (aheadOf: with no origin/main, what no remote has; with no remote at all, 0).
 */
export async function commitsNotOnOrigin(git, repo) {
  const branch = await branchOf(git, repo)
  const merge = branch === 'HEAD' ? { code: 1 } : await git(repo, ['config', '--get', `branch.${branch}.merge`])
  if (merge.code === 1) return { upstream: null, count: await aheadOf(git, repo, 'HEAD', 'origin/main') }
  const mergeRef = line(merge)
  const asked = await git(repo, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'])
  if (asked.code === 128) {
    const remote = await git(repo, ['config', '--get', `branch.${branch}.remote`])
    const tracked = `${remote.code === 1 ? '(no remote)' : line(remote)}/${mergeRef.replace(/^refs\/heads\//, '')}`
    throw new Error(`${repo}: branch ${branch} tracks ${tracked}, which is gone (${String(asked.err).trim()}): run \`git -C "${repo}" branch --unset-upstream\`, or set a new one with \`git -C "${repo}" branch -u origin/<branch>\``)
  }
  const upstream = line(asked)
  return { upstream, count: await aheadOf(git, repo, 'HEAD', upstream) }
}
