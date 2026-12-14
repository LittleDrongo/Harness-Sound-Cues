/**
 * Read-only Git inspection for the browser's chat toolbar.
 *
 * The Web page only knows the Session's working directory. This module answers
 * two questions from the Host side: is the current work tree dirty or ahead of
 * origin, and which local/origin branches can the Switch menu offer? Git is
 * invoked directly (never through a shell), arguments are fixed, and the
 * browser never receives file contents or command output beyond the summary.
 */
import { execFile } from 'node:child_process'
import { statSync } from 'node:fs'
import { isAbsolute } from 'node:path'

/** Longest accepted working-directory spelling. */
const MAX_CWD_LENGTH = 4096
/** Hard limit for one Git command. */
const GIT_TIMEOUT_MS = 8000
/** Enough for a large branch roster without letting one call exhaust memory. */
const GIT_MAX_BUFFER = 4 * 1024 * 1024
/** Marker Git writes for a detached HEAD in `git status --branch`. */
const DETACHED_HEAD = '(detached)'
/** Remember the last raw diagnostic logged for one directory, to avoid poll spam. */
const lastFailureLog = new Map()

/**
 * Log a bounded, rate-limited diagnostic on the Host. Git's raw stderr never
 * reaches the browser.
 * @param cwd - working directory whose inspection failed.
 * @param detail - raw Git diagnostic.
 */
function warnGitFailure(cwd, detail) {
  if (detail === '') return
  if (lastFailureLog.get(cwd) === detail) return
  lastFailureLog.set(cwd, detail)
  if (lastFailureLog.size > 100) lastFailureLog.clear()
  console.warn('[harness-tweaks] Git inspection failed in', cwd, ':', detail.slice(0, 1000))
}

/**
 * Validate the browser-supplied working directory before invoking Git.
 * @param value - candidate working directory.
 * @returns an absolute existing directory, or an empty string.
 */
function gitDirectoryOf(value) {
  if (typeof value !== 'string') return ''
  const cwd = value.trim()
  if (cwd === '' || cwd.length > MAX_CWD_LENGTH || !isAbsolute(cwd)) return ''
  try {
    if (!statSync(cwd).isDirectory()) return ''
  } catch {
    return ''
  }
  return cwd
}

/**
 * Run Git in one directory without a shell.
 * @param cwd - validated working directory.
 * @param args - fixed Git arguments.
 * @returns completion details; `notFound` means Git itself is unavailable.
 */
function runGit(cwd, args) {
  return new Promise((resolve) => {
    execFile(
      'git',
      ['-C', cwd, ...args],
      {
        cwd,
        encoding: 'utf8',
        windowsHide: true,
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: GIT_MAX_BUFFER,
        env: {
          ...process.env,
          GIT_OPTIONAL_LOCKS: '0',
          GIT_TERMINAL_PROMPT: '0',
          LC_ALL: 'C',
          LANG: 'C',
        },
      },
      (error, stdout, stderr) => {
        resolve({
          ok: error === null,
          stdout: typeof stdout === 'string' ? stdout : '',
          stderr: typeof stderr === 'string' ? stderr : '',
          code: typeof error?.code === 'number' ? error.code : null,
          notFound: error?.code === 'ENOENT',
          timedOut: error?.killed === true,
          message: error instanceof Error ? error.message : (error === null ? '' : String(error)),
        })
      },
    )
  })
}

/**
 * Classify a failed Git call.
 * @param result - failed `runGit` result.
 * @param cwd - validated working directory.
 * @returns an empty-repository response, or a diagnostic for another failure.
 */
function repositoryFailure(result, cwd) {
  if (result.notFound) {
    return { available: false, repo: false, cwd, error: 'git-not-found', generatedAt: Date.now() }
  }
  const detail = result.stderr.trim()
  if (result.code === 128 && /not a git repository/i.test(detail)) {
    return { available: true, repo: false, cwd, generatedAt: Date.now() }
  }
  warnGitFailure(cwd, detail || result.message)
  return {
    available: true,
    repo: false,
    cwd,
    error: result.timedOut ? 'git-timeout' : 'git-failed',
    generatedAt: Date.now(),
  }
}

/**
 * Parse `git status --porcelain=v2 --branch` headers and count changed entries.
 * @param stdout - command output.
 * @returns branch metadata and changed-file count.
 */
export function parsePorcelainStatus(stdout) {
  let branch = ''
  let upstream = ''
  let ahead = 0
  let behind = 0
  let detached = false
  let initial = false
  let changedFiles = 0
  for (const line of stdout.split(/\r?\n/u)) {
    if (line === '') continue
    if (!line.startsWith('#')) {
      changedFiles += 1
      continue
    }
    const head = /^# branch\.head (.+)$/u.exec(line)
    if (head !== null) {
      if (head[1] === DETACHED_HEAD) detached = true
      else branch = head[1]
      continue
    }
    const upstreamMatch = /^# branch\.upstream (.+)$/u.exec(line)
    if (upstreamMatch !== null) {
      upstream = upstreamMatch[1]
      continue
    }
    const divergence = /^# branch\.ab \+(\d+) -(\d+)$/u.exec(line)
    if (divergence !== null) {
      ahead = Number.parseInt(divergence[1], 10) || 0
      behind = Number.parseInt(divergence[2], 10) || 0
      continue
    }
    if (/^# branch\.oid \(initial\)$/u.test(line)) initial = true
  }
  return { branch, upstream, ahead, behind, detached, initial, changedFiles }
}

/**
 * Read the current branch, dirty state, and commits absent from origin.
 * @param cwdValue - browser-supplied working directory.
 * @returns a bounded status summary, never file contents.
 */
export async function readGitStatus(cwdValue) {
  const cwd = gitDirectoryOf(cwdValue)
  if (cwd === '') {
    return { available: true, repo: false, cwd: '', error: 'invalid-working-directory', generatedAt: Date.now() }
  }
  const status = await runGit(cwd, ['status', '--porcelain=v2', '--branch', '--untracked-files=normal'])
  if (!status.ok) return repositoryFailure(status, cwd)
  const parsed = parsePorcelainStatus(status.stdout)

  const remotes = await runGit(cwd, ['remote'])
  const hasOrigin = remotes.ok && remotes.stdout.split(/\r?\n/u).some(name => name.trim() === 'origin')
  let unpushed = 0
  if (hasOrigin && !parsed.initial) {
    const count = await runGit(cwd, ['rev-list', '--count', 'HEAD', '--not', '--remotes=origin'])
    if (count.ok) {
      const value = Number.parseInt(count.stdout.trim(), 10)
      if (Number.isFinite(value) && value > 0) unpushed = value
    }
  }

  let branch = parsed.detached ? '' : parsed.branch
  let detached = parsed.detached
  if (detached) {
    // `(detached)` is also a legal branch name; ask Git whether HEAD is symbolic.
    const symbolic = await runGit(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD'])
    if (symbolic.ok) {
      const name = symbolic.stdout.trim()
      if (name !== '') {
        branch = name
        detached = false
      }
    }
  }

  return {
    available: true,
    repo: true,
    cwd,
    branch,
    detached,
    dirty: parsed.changedFiles > 0,
    changedFiles: parsed.changedFiles,
    hasOrigin,
    unpushed,
    upstream: parsed.upstream,
    ahead: parsed.ahead,
    behind: parsed.behind,
    generatedAt: Date.now(),
  }
}

/**
 * Parse `for-each-ref` output into separate local and origin branch rows,
 * each keeping its own tip time.
 * @param stdout - tab-separated ref records, already sorted newest first.
 * @returns branches sorted by most recent commit time.
 */
export function parseBranches(stdout) {
  const locals = []
  const remotes = []
  for (const line of stdout.split(/\r?\n/u)) {
    if (line === '') continue
    const [ref, short, seconds, head, upstream] = line.split('\t')
    if (typeof ref !== 'string' || typeof short !== 'string' || typeof seconds !== 'string') continue
    const updatedAt = (Number.parseInt(seconds, 10) || 0) * 1000
    if (ref.startsWith('refs/heads/')) {
      locals.push({
        name: short,
        kind: 'local',
        ref,
        current: head === '*',
        upstream: typeof upstream === 'string' ? upstream : '',
        updatedAt,
      })
    } else if (ref.startsWith('refs/remotes/origin/') && !ref.endsWith('/HEAD')) {
      remotes.push({
        name: short,
        kind: 'remote',
        ref,
        localName: short.startsWith('origin/') ? short.slice('origin/'.length) : short,
        updatedAt,
      })
    }
  }

  const remotesByName = new Map(remotes.map(remote => [remote.name, remote]))
  const localNames = new Set(locals.map(local => local.name))
  const combined = []
  for (const local of locals) {
    const originRemote = remotesByName.get(local.upstream)
      ?? remotesByName.get('origin/' + local.name)
    combined.push({
      name: local.name,
      kind: 'local',
      ref: local.ref,
      current: local.current,
      hasOrigin: originRemote !== undefined,
      updatedAt: local.updatedAt,
    })
  }
  for (const remote of remotes) {
    combined.push({
      name: remote.name,
      kind: 'remote',
      ref: remote.ref,
      current: false,
      localName: remote.localName,
      hasLocal: localNames.has(remote.localName),
      hasOrigin: true,
      updatedAt: remote.updatedAt,
    })
  }
  combined.sort((left, right) => right.updatedAt - left.updatedAt
    || left.kind.localeCompare(right.kind)
    || left.name.localeCompare(right.name))
  return combined
}

/**
 * List local branches and origin branches, sorted by commit time.
 * @param cwdValue - browser-supplied working directory.
 * @returns a bounded branch roster, never file contents.
 */
export async function readGitBranches(cwdValue) {
  const cwd = gitDirectoryOf(cwdValue)
  if (cwd === '') {
    return { available: true, repo: false, cwd: '', error: 'invalid-working-directory', branches: [], generatedAt: Date.now() }
  }
  const refs = await runGit(cwd, [
    'for-each-ref',
    '--sort=-committerdate',
    '--format=%(refname)%09%(refname:short)%09%(committerdate:unix)%09%(HEAD)%09%(upstream:short)',
    'refs/heads',
    'refs/remotes/origin',
  ])
  if (!refs.ok) {
    const failure = repositoryFailure(refs, cwd)
    return { ...failure, branches: [] }
  }
  return {
    available: true,
    repo: true,
    cwd,
    branches: parseBranches(refs.stdout),
    generatedAt: Date.now(),
  }
}
