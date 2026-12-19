/**
 * Git inspection and simple direct actions for the browser's chat toolbar.
 *
 * The Web page only knows the Session's working directory. This module answers
 * read questions (dirty/ahead, origin, branches) and executes the fixed set of
 * Git actions directly on the Host. The agent prepares a commit message; the
 * Host stages, commits and (for Commit + Push) pushes without a shell approval.
 * Git is invoked directly (never through a shell), arguments are fixed or
 * validated, and file contents never leave the Host.
 */
import { execFile } from 'node:child_process'
import { statSync } from 'node:fs'
import { isAbsolute } from 'node:path'

/** Longest accepted working-directory spelling. */
const MAX_CWD_LENGTH = 4096
/** Hard limit for one Git command. */
const GIT_TIMEOUT_MS = 8000
/** Longer limit for network-facing actions such as fetch, pull, and push. */
const GIT_ACTION_TIMEOUT_MS = 120_000
/** Enough for a large branch roster without letting one call exhaust memory. */
const GIT_MAX_BUFFER = 4 * 1024 * 1024
/** Longest agent-prepared commit message accepted by a commit action. */
const MAX_COMMIT_MESSAGE_LENGTH = 5000
/** Marker Git writes for a detached HEAD in `git status --branch`. */
const DETACHED_HEAD = '(detached)'
/** Direct actions the browser or the agent may request from the Host. */
const DIRECT_GIT_ACTIONS = new Set([
  'init', 'fetch', 'pull', 'push', 'newBranch', 'switch', 'tagPlus', 'commit', 'commitPush',
])
/** Remember the last raw diagnostic logged for one directory, to avoid poll spam. */
const lastFailureLog = new Map()

/**
 * Log a bounded, rate-limited diagnostic on the Host. Git's raw stderr never
 * reaches the browser; action failures send only sanitized, length-capped text.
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
 * @param timeoutMs - maximum runtime for this call.
 * @returns completion details; `notFound` means Git itself is unavailable.
 */
function runGit(cwd, args, timeoutMs = GIT_TIMEOUT_MS) {
  return new Promise((resolve) => {
    execFile(
      'git',
      ['-C', cwd, ...args],
      {
        cwd,
        encoding: 'utf8',
        windowsHide: true,
        timeout: timeoutMs,
        maxBuffer: GIT_MAX_BUFFER,
        env: {
          ...process.env,
          GIT_OPTIONAL_LOCKS: '0',
          GIT_TERMINAL_PROMPT: '0',
          GIT_MERGE_AUTOEDIT: 'no',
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
 * Make Git output safe for a short UI notice. ANSI escapes and controls are
 * removed, line separators and bidi formatting become visible replacements,
 * and the result is capped in length.
 * @param value - raw command output.
 * @returns a bounded diagnostic, or an empty string.
 */
function sanitizeGitText(value) {
  const text = String(value ?? '')
    .replace(/\u001B\[[0-?]*[ -/]*[@-~]/gu, '')
    .replace(/\r\n?/gu, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/gu, '')
    .replace(/\t/gu, ' ')
    .replace(/[\p{Cf}\p{Zl}\p{Zp}]/gu, '\uFFFD')
    .trim()
  if (text === '') return ''
  return text.length > 600 ? text.slice(0, 600).trimEnd() + '…' : text
}

/** Build a bounded failed action result. */
function actionFailure(action, code, message) {
  const error = sanitizeGitText(message)
  return {
    ok: false,
    action,
    code,
    error: error === '' ? code : error,
  }
}

/** Build a successful action result. */
function actionSuccess(action, detail = '') {
  return detail === '' ? { ok: true, action } : { ok: true, action, detail }
}

/**
 * Normalize and validate the commit message prepared by the agent.
 * @param value - candidate message.
 * @returns the message, or an empty string when it is unsuitable for Git.
 */
export function normalizeCommitMessage(value) {
  if (typeof value !== 'string') return ''
  const message = value.replace(/\r\n?/gu, '\n').trim()
  if (message === '' || message.length > MAX_COMMIT_MESSAGE_LENGTH) return ''
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(message)) return ''
  return message
}

/**
 * Push the checked-out branch to origin, setting its upstream when needed.
 * @param cwd - validated working directory inside the repository.
 * @param action - action id for a failed result.
 * @returns either the completed Git result or a failed action.
 */
async function pushCurrentBranch(cwd, action) {
  const upstream = await runGit(cwd, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'])
  if (upstream.ok && upstream.stdout.trim() !== '') {
    return { result: await runGit(cwd, ['push'], GIT_ACTION_TIMEOUT_MS) }
  }
  const origin = await runGit(cwd, ['remote', 'get-url', 'origin'])
  if (!origin.ok) {
    if (origin.notFound) {
      return { failure: actionFailure(action, 'git-not-found', 'Git is not installed or not found in PATH.') }
    }
    if (origin.timedOut) {
      return { failure: actionFailure(action, 'git-timeout', 'The Git command timed out.') }
    }
    return { failure: actionFailure(action, 'no-origin', 'No origin remote is configured and the branch has no upstream.') }
  }
  return { result: await runGit(cwd, ['push', '-u', 'origin', 'HEAD'], GIT_ACTION_TIMEOUT_MS) }
}

/** Turn a failed Git command into a user-facing action failure. */
function gitActionResultError(action, result) {
  if (result.notFound) {
    return actionFailure(action, 'git-not-found', 'Git is not installed or not found in PATH.')
  }
  if (result.timedOut) {
    return actionFailure(action, 'git-timeout', 'The Git command timed out.')
  }
  const detail = sanitizeGitText(result.stderr || result.stdout || result.message)
  return actionFailure(action, 'git-failed', detail || 'The Git command failed.')
}

/**
 * Validate one name that is about to be passed to Git as a positional
 * argument. It rejects empty, control-bearing, and option-looking values.
 * @param value - candidate branch or tag name.
 * @returns the trimmed name, or an empty string.
 */
function branchArgument(value) {
  if (typeof value !== 'string') return ''
  const name = value.trim()
  if (name === '' || name.startsWith('-') || /[\u0000-\u001F\u007F]/u.test(name)) return ''
  return name
}

/**
 * Require a usable repository before a direct action.
 * @param cwd - validated working directory.
 * @param action - action id for the failure shape.
 * @returns null when a work tree exists, otherwise a failed action result.
 */
async function requireGitRepo(cwd, action) {
  const check = await runGit(cwd, ['rev-parse', '--is-inside-work-tree'])
  if (!check.ok) {
    if (check.notFound) {
      return actionFailure(action, 'git-not-found', 'Git is not installed or not found in PATH.')
    }
    if (check.timedOut) {
      return actionFailure(action, 'git-timeout', 'The Git command timed out.')
    }
    const detail = sanitizeGitText(check.stderr || check.message)
    return actionFailure(
      action,
      /not a git repository/i.test(detail) ? 'not-a-repository' : 'git-failed',
      detail || 'Not a Git repository.',
    )
  }
  if (check.stdout.trim() !== 'true') {
    return actionFailure(action, 'not-a-repository', 'Not a Git repository.')
  }
  return null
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

/**
 * Increment the trailing numeric component of a tag name, preserving the
 * component's leading zeroes.
 * @param tag - existing tag name.
 * @returns the incremented name, or an empty string when it has no trailing number.
 */
export function incrementTagName(tag) {
  if (typeof tag !== 'string' || tag === '') return ''
  const match = /^(.*?)(\d+)$/u.exec(tag)
  if (match === null) return ''
  const digits = match[2]
  const next = (BigInt(digits) + 1n).toString().padStart(digits.length, '0')
  return match[1] + next
}

/**
 * Stage every uncommitted change, commit it with the agent-prepared message,
 * and optionally push. A clean tree is not an error: Commit reports that there
 * is nothing to commit, while Commit + Push still pushes existing commits.
 * @param cwd - validated working directory inside the repository.
 * @param action - `commit` or `commitPush`.
 * @param payload - parsed request carrying the prepared message.
 * @returns a structured success or bounded failure.
 */
async function runCommitAction(cwd, action, payload) {
  const message = normalizeCommitMessage(payload.message)
  if (message === '') {
    return actionFailure(action, 'invalid-commit-message', 'Enter a non-empty commit message.')
  }
  const status = await runGit(cwd, ['status', '--porcelain=v1', '--untracked-files=normal'])
  if (!status.ok) return gitActionResultError(action, status)
  let commitHash = ''
  if (status.stdout.trim() !== '') {
    const staged = await runGit(cwd, ['add', '-A'], GIT_ACTION_TIMEOUT_MS)
    if (!staged.ok) return gitActionResultError(action, staged)
    const committed = await runGit(cwd, ['commit', '-m', message], GIT_ACTION_TIMEOUT_MS)
    if (!committed.ok) return gitActionResultError(action, committed)
    const head = await runGit(cwd, ['rev-parse', '--short', 'HEAD'])
    if (head.ok) commitHash = head.stdout.trim()
  }
  if (action === 'commit') {
    return actionSuccess(action, commitHash === '' ? 'Nothing to commit' : commitHash)
  }
  const pushed = await pushCurrentBranch(cwd, action)
  const pushFailure = pushed.failure !== undefined
    ? pushed.failure
    : pushed.result.ok ? null : gitActionResultError(action, pushed.result)
  if (pushFailure !== null) {
    if (commitHash === '') return pushFailure
    return {
      ...pushFailure,
      error: `Commit ${commitHash} created locally, but push failed: ${pushFailure.error}`,
    }
  }
  return actionSuccess(action, commitHash === '' ? 'Nothing to commit; pushed existing commits' : commitHash)
}

/**
 * Run one fixed Git action requested by the browser toolbar or the agent tool.
 *
 * All arguments are either fixed here or validated. Commit actions use the
 * message the agent prepared; the tool and the browser action share this code.
 * @param cwdValue - browser-supplied Session working directory.
 * @param request - parsed action payload.
 * @returns a structured success or bounded failure.
 */
export async function runGitAction(cwdValue, request) {
  const payload = request !== null && typeof request === 'object' ? request : {}
  const action = typeof payload.action === 'string' ? payload.action : ''
  if (!DIRECT_GIT_ACTIONS.has(action)) {
    return actionFailure(action === '' ? 'unknown' : action, 'invalid-action', 'Unknown Git action.')
  }
  const cwd = gitDirectoryOf(cwdValue)
  if (cwd === '') {
    return actionFailure(action, 'invalid-working-directory', 'The working directory is unavailable.')
  }
  if (action === 'init') {
    const prefix = await runGit(cwd, ['rev-parse', '--show-prefix'])
    if (prefix.ok && prefix.stdout.trim() !== '') {
      return actionFailure(
        action,
        'inside-repository',
        'This folder is inside an existing Git repository. Run Init from the repository root or open that root.',
      )
    }
    const result = await runGit(cwd, ['init'])
    return result.ok ? actionSuccess(action) : gitActionResultError(action, result)
  }

  const repoFailure = await requireGitRepo(cwd, action)
  if (repoFailure !== null) return repoFailure

  if (action === 'commit' || action === 'commitPush') {
    return runCommitAction(cwd, action, payload)
  }

  switch (action) {
    case 'fetch': {
      const result = await runGit(cwd, ['fetch', '--all'], GIT_ACTION_TIMEOUT_MS)
      return result.ok ? actionSuccess(action) : gitActionResultError(action, result)
    }
    case 'pull': {
      const result = await runGit(cwd, ['pull'], GIT_ACTION_TIMEOUT_MS)
      return result.ok ? actionSuccess(action) : gitActionResultError(action, result)
    }
    case 'push': {
      const pushed = await pushCurrentBranch(cwd, action)
      if (pushed.failure !== undefined) return pushed.failure
      return pushed.result.ok ? actionSuccess(action) : gitActionResultError(action, pushed.result)
    }
    case 'newBranch': {
      const name = branchArgument(payload.name)
      if (name === '' || name.length > 255) {
        return actionFailure(action, 'invalid-branch-name', 'Enter a valid branch name.')
      }
      const check = await runGit(cwd, ['check-ref-format', '--branch', name])
      if (!check.ok) {
        return actionFailure(
          action,
          'invalid-branch-name',
          sanitizeGitText(check.stderr) || 'Enter a valid branch name.',
        )
      }
      const result = await runGit(cwd, ['switch', '-c', name])
      return result.ok ? actionSuccess(action, name) : gitActionResultError(action, result)
    }
    case 'switch': {
      const name = branchArgument(payload.branch)
      const kind = payload.kind === 'remote' ? 'remote' : payload.kind === 'local' ? 'local' : ''
      if (name === '' || kind === '') {
        return actionFailure(action, 'invalid-branch', 'Choose a branch to switch to.')
      }
      const roster = await readGitBranches(cwd)
      if (!roster.repo) {
        return actionFailure(action, roster.error ?? 'not-a-repository', 'Could not read the Git branches.')
      }
      const branch = roster.branches.find(item => item.kind === kind && item.name === name)
      if (branch === undefined) {
        return actionFailure(action, 'branch-not-found', 'The branch was not found.')
      }
      if (branch.current) return actionSuccess(action, branch.name)
      if (branch.kind === 'remote') {
        if (branch.hasLocal) {
          return actionFailure(action, 'branch-has-local', 'A local branch with this name already exists.')
        }
        const result = await runGit(cwd, ['switch', '--track', branch.name])
        return result.ok ? actionSuccess(action, branch.localName) : gitActionResultError(action, result)
      }
      const result = await runGit(cwd, ['switch', '--', branch.name])
      return result.ok ? actionSuccess(action, branch.name) : gitActionResultError(action, result)
    }
    case 'tagPlus': {
      const tags = await runGit(cwd, ['for-each-ref', '--sort=-creatordate', '--format=%(refname:short)', 'refs/tags'])
      if (!tags.ok) return gitActionResultError(action, tags)
      const latest = tags.stdout.split(/\r?\n/u).map(line => line.trim()).find(line => line !== '')
      if (latest === undefined) {
        return actionFailure(action, 'no-tags', 'No tags found to increment.')
      }
      if (branchArgument(latest) === '') {
        return actionFailure(action, 'tag-not-incrementable', `Cannot increment tag ${latest}.`)
      }
      const next = incrementTagName(latest)
      if (next === '') {
        return actionFailure(action, 'tag-not-incrementable', `Cannot increment tag ${latest}.`)
      }
      const exists = await runGit(cwd, ['rev-parse', '--quiet', '--verify', `refs/tags/${next}`])
      if (exists.ok) {
        return actionFailure(action, 'tag-exists', `Tag ${next} already exists.`)
      }
      const created = await runGit(cwd, ['tag', '-a', next, '-m', next])
      return created.ok ? actionSuccess(action, next) : gitActionResultError(action, created)
    }
    default:
      return actionFailure(action, 'invalid-action', 'Unknown Git action.')
  }
}
