/**
 * Harness tweaks — host half.
 *
 * The browser half owns the sound cues, the sidebar order, the Workspace
 * search results, and the MCP server quick-view panel. Every profile also
 * exposes authenticated routes that summarize MCP servers to that panel and
 * switch one of them on or off.
 * The Desktop app additionally draws a screen-wide "agent control" frame while
 * a GUI-driving `pwsh`/`bash` tool call is running: mouse, keyboard, window
 * moves, screenshots, and similar commands. The frame is a separate topmost,
 * click-through PowerShell window so it covers every monitor instead of only
 * the DSH page.
 *
 * Detection is event-based: the Host sees every durable `session/event`, so a
 * matching `tool/call` starts the frame and its `tool/result` ends it. Nothing
 * polls processes and nothing reads the conversation.
 *
 * The same-origin API also serves the chat header's Git toolbar and the
 * "Session details" view. GET routes summarize branch state, the local/origin
 * branch roster, and an opt-in compact reading of the stored Session log
 * (instruction files, requirement-like user phrases, tool/compaction counts,
 * and the session skill catalogue). A POST route executes the fixed set of
 * Git actions directly. Commit actions start as a prompt so the agent writes
 * the commit message, then the agent-facing `git_commit` tool sends that
 * message to the same Host code path for staging, committing and pushing.
 * None of the read routes invoke a model.
 *
 * The plugin page's "Control frame" switch reaches this half over a tiny
 * loopback HTTP endpoint, because the Desktop renderer and the Host do not
 * share a settings object. The endpoint only accepts the boolean frame flag.
 */
import { spawn } from 'node:child_process'
import { unlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readGitBranches, readGitStatus, runGitAction } from './git.js'
import { summarizeSessionLog, summarizeSkillCatalog } from './session-details.js'

/** Overlay renderer shipped beside this host half. */
const FRAME_SCRIPT = fileURLToPath(new URL('./indicator/control-frame.ps1', import.meta.url))
/** Loopback port the plugin page uses for the frame switch. */
const CONTROL_PORT = 51234
/** Tool names whose arguments may drive the desktop. */
const CONTROL_TOOLS = new Set(['pwsh', 'powershell', 'bash'])
/** Command fragments that mean the command touches the desktop. */
const GUI_PATTERN = /(?:mouse_event|keybd_event|SetCursorPos|SendKeys|SetForegroundWindow|SetWindowPos|ShowWindow|PrintWindow|CopyFromScreen|GetCursorPos|PostMessage|WM_LBUTTON|WScript\.Shell|user32\.dll|BlockInput|ClipCursor|SetCursorClip)/i
/** Keep the frame up briefly between back-to-back control calls, in milliseconds. */
const HIDE_DELAY_MS = 500
/** Time the preview stays translucent after the warning, in milliseconds. */
const PREVIEW_CONTROL_MS = 1500
/** Default warning lead, in seconds. */
const DEFAULT_WARNING_SECONDS = 2
/** Upper bound for the warning lead, in seconds. */
const MAX_WARNING_SECONDS = 10
/** Restart delay after an unexpected overlay exit, in milliseconds. */
const RESTART_DELAY_MS = 5000
/** Same-origin API route the browser half uses to read the MCP server inventory. */
const MCP_INVENTORY_PATH = '/api/harness-tweaks/mcp-servers'
/** Same-origin API route the browser half uses to switch one MCP server. */
const MCP_TOGGLE_PATH = '/api/harness-tweaks/mcp-servers/toggle'
/** Same-origin API route the browser half uses for Git status and branches. */
const GIT_STATUS_PATH = '/api/harness-tweaks/git'
/** Same-origin API route the browser half uses for fixed simple Git actions. */
const GIT_ACTION_PATH = '/api/harness-tweaks/git/action'
/** Agent tool that completes Commit / Commit + Push with a prepared message. */
const GIT_COMMIT_TOOL = 'git_commit'
/** Same-origin API route the browser half uses for compact Session details. */
const SESSION_DETAILS_PATH = '/api/harness-tweaks/session-details'
/** Loader modules that each describe one MCP server. */
const MCP_MANAGER_MODULE = '@deepseek-ai/dsh-mcp-manager'
const MCP_CLIENT_MODULE = '@deepseek-ai/dsh-mcp-client'
const MCP_SERVER_ROW_MODULE = '@deepseek-ai/dsh-mcp-manager/server'
/** Cordis Fiber states, mirrored here so the Host half needs no runtime import. */
const FIBER_PENDING = 0
const FIBER_LOADING = 1
const FIBER_ACTIVE = 2
const FIBER_FAILED = 3

/** Whether a value is a plain object. */
function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Read one string field without trusting its shape. */
function stringValue(value) {
  return typeof value === 'string' ? value : ''
}

/** Read one Loader entry's config object. */
function entryConfig(entry) {
  return isRecord(entry?.options?.config) ? entry.options.config : undefined
}

/** Hide URL credentials and query parameters before a target reaches the UI. */
function visibleUrl(value) {
  if (value === '') return ''
  try {
    const url = new URL(value)
    url.username = ''
    url.password = ''
    url.search = ''
    url.hash = ''
    return url.toString()
  } catch {
    const cut = value.search(/[?#]/)
    return cut === -1 ? value : value.slice(0, cut)
  }
}

/** Describe the transport and display target of one MCP client config. */
function mcpTargetOf(config) {
  if (!isRecord(config)) return { transport: 'unknown', target: '' }
  if (config.transport === 'stdio') return { transport: 'stdio', target: stringValue(config.command) }
  if (config.transport === 'streamable-http') {
    return { transport: 'streamable-http', target: visibleUrl(stringValue(config.url)) }
  }
  return { transport: 'unknown', target: '' }
}

/** Resolve the server name a Loader entry registers. */
function mcpNameOf(entry, config) {
  return stringValue(config?.serverName) || stringValue(entry?.id) || 'mcp-server'
}

/** Read the numeric Cordis Fiber state when one exists. */
function fiberPhaseOf(entry) {
  const phase = entry?.fiber?.state
  return typeof phase === 'number' ? phase : undefined
}

/** Read a failed entry's diagnostic, never letting one entry abort the inventory. */
async function failureOf(entry) {
  if (fiberPhaseOf(entry) !== FIBER_FAILED) return ''
  try {
    await entry.fiber.await()
    return ''
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

/**
 * Give a standalone MCP client entry the same status vocabulary the manager
 * uses. Direct mcp-client rows do not expose their connection supervisor, so
 * an active row is reported as running with its live connection state marked
 * unknown, and a failed one keeps its diagnostic. The package keeps that state
 * in a private WeakMap and does not export a lookup, so this cannot be read
 * from outside; guessing from registered tools would be stale during reconnect.
 */
async function directEntryStatus(entry) {
  if (entry?.disabled === true) return { status: { state: 'disabled' }, tools: null }
  const phase = fiberPhaseOf(entry)
  if (phase === FIBER_FAILED) {
    const lastError = await failureOf(entry)
    return { status: { state: 'failed', reason: 'startup', ...(lastError === '' ? {} : { lastError }) }, tools: null }
  }
  if (phase === FIBER_ACTIVE) {
    return { status: { state: 'running', statusUnknown: true }, tools: null }
  }
  if (phase === FIBER_PENDING || phase === FIBER_LOADING) {
    return { status: { state: 'connecting', attempt: 0 }, tools: null }
  }
  return { status: { state: 'closed', result: { closeConfirmed: true } }, tools: null }
}

/**
 * Collect every MCP server this Host knows about, along with whether the panel
 * can switch it and which service would carry that switch:
 * - manager entries (configured manager servers and plugin-registered ones),
 * - standalone `dsh-mcp-manager/server` rows, including disabled ones,
 * - direct `dsh-mcp-client` entries, which bypass the manager.
 * Secrets (headers, env, OAuth data) never leave the Host.
 */
async function collectMcpServers(scope) {
  const loader = scope.get('loader')
  const entries = typeof loader?.entries === 'function' ? [...loader.entries()] : []
  const clientEntries = []
  const serverRows = []
  const metadata = new Map()
  let managerEntry
  for (const entry of entries) {
    const moduleName = entry?.options?.name
    if (moduleName === MCP_CLIENT_MODULE) clientEntries.push(entry)
    else if (moduleName === MCP_SERVER_ROW_MODULE) serverRows.push(entry)
    else if (moduleName === MCP_MANAGER_MODULE && managerEntry === undefined) managerEntry = entry
  }

  // Manager-configured entries keep their transport data in the manager's config.
  let configuredServers
  try {
    const configured = scope.mcpManager?.config?.servers?.get?.()
    if (isRecord(configured)) {
      configuredServers = configured
      for (const [name, config] of Object.entries(configured)) {
        if (isRecord(config)) metadata.set(name, mcpTargetOf(config))
      }
    }
  } catch {
    // The manager may still be reconciling; its list below remains authoritative.
  }
  const rowByName = new Map()
  for (const entry of serverRows) {
    const name = mcpNameOf(entry, entryConfig(entry))
    metadata.set(name, mcpTargetOf(entryConfig(entry)))
    if (!rowByName.has(name)) rowByName.set(name, entry)
  }

  // Server rows and standalone clients are switched through the plugin manager.
  // Servers kept in the manager's own `servers` dictionary are switched through
  // the Settings form, which is where DSH exposes its volatile config fields.
  const canSwitchPlugin = typeof scope.get?.('pluginManager')?.setPluginEnabled === 'function'
  const managerId = typeof managerEntry?.options?.id === 'string' && managerEntry.options.id !== ''
    ? managerEntry.options.id
    : ''
  const canSwitchConfigured = managerId !== '' && typeof scope.get?.('settings')?.mutate === 'function'
  const targets = new Map()

  const servers = []
  const managerNames = new Set()
  let managerList = []
  try {
    const listed = scope.mcpManager?.list?.()
    managerList = Array.isArray(listed) ? listed : []
  } catch {
    managerList = []
  }
  for (const record of managerList) {
    if (!isRecord(record) || typeof record.name !== 'string') continue
    managerNames.add(record.name)
    const meta = metadata.get(record.name)
    const status = isRecord(record.status) ? record.status : { state: 'unknown' }
    const id = 'manager:' + record.name
    let target
    if (configuredServers !== undefined && Object.hasOwn(configuredServers, record.name)) {
      if (canSwitchConfigured) target = { kind: 'configured', ns: managerId, name: record.name }
    } else if (configuredServers !== undefined) {
      const row = rowByName.get(record.name)
      if (
        row !== undefined
        && canSwitchPlugin
        && fiberPhaseOf(row) === FIBER_ACTIVE
        && typeof row.id === 'string'
        && row.id !== ''
      ) {
        target = { kind: 'plugin', entryId: row.id }
      }
    }
    if (target !== undefined) targets.set(id, target)
    servers.push({
      id,
      name: record.name,
      source: 'manager',
      enabled: status.state !== 'disabled',
      transport: meta?.transport ?? 'unknown',
      target: meta?.target ?? '',
      tools: typeof status.toolCount === 'number' ? status.toolCount : null,
      status,
      canToggle: target !== undefined,
    })
  }

  const seenRows = new Set()
  for (const entry of serverRows) {
    const config = entryConfig(entry)
    const name = mcpNameOf(entry, config)
    if (managerNames.has(name) || seenRows.has(name)) continue
    seenRows.add(name)
    const meta = mcpTargetOf(config)
    const direct = await directEntryStatus(entry)
    const id = 'row:' + String(entry?.id ?? name)
    const target = canSwitchPlugin && typeof entry?.id === 'string' && entry.id !== ''
      ? { kind: 'plugin', entryId: entry.id }
      : undefined
    if (target !== undefined) targets.set(id, target)
    servers.push({
      id,
      name,
      source: 'manager',
      enabled: entry?.disabled !== true,
      transport: meta.transport,
      target: meta.target,
      tools: direct.tools,
      status: direct.status,
      canToggle: target !== undefined,
    })
  }

  for (const entry of clientEntries) {
    const config = entryConfig(entry)
    const name = mcpNameOf(entry, config)
    const meta = mcpTargetOf(config)
    const direct = await directEntryStatus(entry)
    const id = 'client:' + String(entry?.id ?? name)
    const target = canSwitchPlugin && typeof entry?.id === 'string' && entry.id !== ''
      ? { kind: 'plugin', entryId: entry.id }
      : undefined
    if (target !== undefined) targets.set(id, target)
    servers.push({
      id,
      name,
      source: 'client',
      enabled: entry?.disabled !== true,
      transport: meta.transport,
      target: meta.target,
      tools: direct.tools,
      status: direct.status,
      canToggle: target !== undefined,
    })
  }

  servers.sort((left, right) => left.name.localeCompare(right.name) || left.source.localeCompare(right.source))
  return { servers, at: Date.now(), targets }
}

/** Trim a diagnostic for the panel, without passing control characters through. */
function mcpDiagnostic(value) {
  if (typeof value !== 'string') return ''
  return value.replace(/\s+/gu, ' ').trim().slice(0, 300)
}

/** Turn the plugin manager's runtime outcome into the panel's switch answer. */
function pluginSwitchAnswer(result, enabled) {
  switch (result?.application) {
    case 'applied':
      return { status: 200, body: { ok: true, changed: result.changed !== false, enabled } }
    case 'restart-required':
      return { status: 409, body: { ok: false, code: 'restart-required' } }
    case 'overridden':
      return { status: 409, body: { ok: false, code: 'overridden' } }
    default: {
      const detail = mcpDiagnostic(result?.error?.diagnostic ?? result?.error?.code ?? '')
      return { status: 500, body: { ok: false, code: 'failed', detail } }
    }
  }
}

/**
 * Switch one MCP server on or off. The inventory is read again so a stale
 * panel cannot toggle a server that was renamed, removed, or moved to another
 * source, and the target is chosen from that fresh read.
 */
async function setMcpServerEnabled(scope, id, enabled) {
  const inventory = await collectMcpServers(scope)
  const server = inventory.servers.find(candidate => candidate.id === id)
  if (server === undefined) return { status: 404, body: { ok: false, code: 'not-found' } }
  const target = inventory.targets.get(id)
  if (target === undefined) return { status: 409, body: { ok: false, code: 'not-toggleable' } }
  if (server.enabled === enabled) return { status: 200, body: { ok: true, changed: false, enabled } }

  if (target.kind === 'plugin') {
    const pluginManager = scope.get('pluginManager')
    if (typeof pluginManager?.setPluginEnabled !== 'function') {
      return { status: 503, body: { ok: false, code: 'unavailable' } }
    }
    let result
    try {
      result = await pluginManager.setPluginEnabled(target.entryId, enabled)
    } catch (error) {
      return {
        status: 500,
        body: {
          ok: false,
          code: 'failed',
          detail: mcpDiagnostic(error instanceof Error ? error.message : String(error)),
        },
      }
    }
    return pluginSwitchAnswer(result, enabled)
  }

  if (target.kind === 'configured') {
    const settings = scope.get('settings')
    if (typeof settings?.mutate !== 'function') {
      return { status: 503, body: { ok: false, code: 'unavailable' } }
    }
    try {
      await settings.mutate(target.ns, [{
        op: 'set',
        path: ['servers', target.name, 'enabled'],
        value: enabled,
      }])
    } catch (error) {
      return {
        status: 500,
        body: {
          ok: false,
          code: 'failed',
          detail: mcpDiagnostic(error instanceof Error ? error.message : String(error)),
        },
      }
    }
    return { status: 200, body: { ok: true, changed: true, enabled } }
  }

  return { status: 500, body: { ok: false, code: 'failed' } }
}

/** Reply with one no-store JSON document. */
function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

/**
 * Register the authenticated same-origin inventory and switch routes.
 * Connection admits only the owner Peer, so unrelated browser pages cannot
 * read the list or switch a server.
 */
function registerMcpInventory(ctx) {
  ctx.inject(['connection', 'mcpManager', 'loader'], (scope) => {
    scope.effect(() => scope.connection.fetch.register({
      path: MCP_INVENTORY_PATH,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async () => {
        try {
          const { servers, at } = await collectMcpServers(scope)
          return jsonResponse({ servers, at })
        } catch (error) {
          console.warn('[harness-tweaks] MCP server inventory failed:', error)
          return jsonResponse({ error: 'mcp inventory failed' }, 500)
        }
      },
    }), 'harness-tweaks: MCP server inventory')

    scope.effect(() => scope.connection.fetch.register({
      path: MCP_TOGGLE_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        let payload
        try {
          payload = await request.json()
        } catch {
          return jsonResponse({ ok: false, code: 'invalid-request' }, 400)
        }
        const id = typeof payload?.id === 'string' ? payload.id : ''
        if (id === '' || id.length > 500 || typeof payload?.enabled !== 'boolean') {
          return jsonResponse({ ok: false, code: 'invalid-request' }, 400)
        }
        try {
          const answer = await setMcpServerEnabled(scope, id, payload.enabled)
          return jsonResponse(answer.body, answer.status)
        } catch (error) {
          console.warn('[harness-tweaks] MCP server switch failed:', error)
          return jsonResponse({
            ok: false,
            code: 'failed',
            detail: mcpDiagnostic(error instanceof Error ? error.message : String(error)),
          }, 500)
        }
      },
    }), 'harness-tweaks: MCP server switches')
  })
}

/**
 * Register the authenticated same-origin Git routes used by the chat toolbar.
 * GET reads status and branches; POST runs the fixed simple actions while
 * commit actions stay in the current conversation.
 */
function registerGitApi(ctx) {
  ctx.inject(['connection'], (scope) => {
    scope.effect(() => scope.connection.fetch.register({
      path: GIT_STATUS_PATH,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async (request) => {
        try {
          const url = new URL(request.url, 'http://127.0.0.1')
          const cwd = url.searchParams.get('cwd') ?? ''
          const result = url.searchParams.get('branches') === '1'
            ? await readGitBranches(cwd)
            : await readGitStatus(cwd)
          return jsonResponse(result)
        } catch (error) {
          console.warn('[harness-tweaks] Git inspection failed:', error)
          return jsonResponse({
            available: true,
            repo: false,
            error: 'git-inspection-failed',
            generatedAt: Date.now(),
          }, 500)
        }
      },
    }), 'harness-tweaks: Git status')

    scope.effect(() => scope.connection.fetch.register({
      path: GIT_ACTION_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        let payload
        try {
          payload = await request.json()
        } catch {
          return jsonResponse({
            ok: false,
            action: 'unknown',
            code: 'invalid-request',
            error: 'Invalid Git action request.',
          }, 400)
        }
        try {
          return jsonResponse(await runGitAction(payload?.cwd, payload))
        } catch (error) {
          console.warn('[harness-tweaks] Git action failed:', error)
          return jsonResponse({
            ok: false,
            action: 'unknown',
            code: 'git-action-failed',
            error: 'The Git action failed.',
          }, 500)
        }
      },
    }), 'harness-tweaks: Git actions')
  })
}

/**
 * Give the agent the same Host-side Commit and Commit + Push operations the
 * toolbar uses. The agent writes the message; this tool stages, commits and
 * pushes directly, without routing through the shell permission boundary.
 * @param ctx - Host root context.
 */
function registerGitAgentTool(ctx) {
  ctx.inject(['tools', 'workingDirectory'], (scope) => {
    scope.effect(() => scope.tools.register({
      name: GIT_COMMIT_TOOL,
      description: 'Complete Commit or Commit + Push from the Git toolbar. Stages all uncommitted changes in the current workspace, commits them with the supplied message, and with push=true pushes the current branch to origin (setting upstream if needed, never forcing). The Host runs Git directly, without shell approval; do not stage, commit, or push through a shell for a toolbar action.',
      parameters: {
        type: 'object',
        properties: {
          message: {
            type: 'string',
            description: 'Complete commit message: a concise subject line, optionally a blank line and body.',
          },
          push: {
            type: 'boolean',
            description: 'Push the current branch to origin after committing; when nothing is committed, pushes existing commits only.',
          },
        },
        required: ['message'],
        additionalProperties: false,
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            ok: { type: 'boolean' },
            action: { type: 'string' },
            detail: { type: 'string' },
            code: { type: 'string' },
            error: { type: 'string' },
          },
          required: ['ok', 'action'],
          additionalProperties: false,
        },
        render(_args, value) {
          const label = value.action === 'commitPush' ? 'Commit + Push' : value.action === 'commit' ? 'Commit' : value.action
          if (value.ok === true) {
            const detail = typeof value.detail === 'string' && value.detail !== '' ? ` ${value.detail}` : ''
            return [{ type: 'text', text: `${label} completed.${detail}` }]
          }
          return [{ type: 'text', text: `${label} failed (${value.code ?? 'error'}): ${value.error ?? 'Unknown error'}` }]
        },
      },
      timeoutMs: 300_000,
      isConcurrencySafe() {
        return false
      },
      async execute(args, exec) {
        const input = args !== null && typeof args === 'object' ? args : {}
        const action = input.push === true ? 'commitPush' : 'commit'
        if (typeof input.message !== 'string') {
          return { ok: false, action, code: 'invalid-commit-message', error: 'Enter a non-empty commit message.' }
        }
        if (exec === null || typeof exec !== 'object' || exec.agent === undefined || exec.agent === null) {
          return { ok: false, action, code: 'no-session', error: 'The Git commit tool needs a live Session.' }
        }
        let cwd
        try {
          cwd = await scope.workingDirectory.ensure(exec.agent, exec.signal)
        } catch {
          return { ok: false, action, code: 'working-directory-unavailable', error: 'The working directory is unavailable.' }
        }
        return runGitAction(cwd, { action, message: input.message })
      },
    }), 'harness-tweaks: Git commit tool')
  })
}

/**
 * Accept one Session id from a query string. The Session query service owns
 * existence and persistence checks; this only rejects clearly malformed text.
 */
function sessionIdOf(value) {
  if (typeof value !== 'string') return ''
  const id = value.trim()
  if (id === '' || id.length > 200 || /[\u0000-\u001F\u007F]/u.test(id)) return ''
  return id
}

/** Recognize the stable not-found error from the Session query service. */
function sessionNotFoundError(error) {
  return error instanceof Error
    && 'code' in error
    && (error.code === 'SESSION_QUERY_SESSION_NOT_FOUND' || error.code === 'SESSION_NOT_FOUND')
}

/**
 * Register the owner-only route that reads one Session log for the compact
 * "Session details" view. Reading a stored log and the optional skill
 * catalogue never activates a model request.
 */
function registerSessionDetails(ctx) {
  ctx.inject(['connection', 'sessionQuery'], (scope) => {
    scope.effect(() => scope.connection.fetch.register({
      path: SESSION_DETAILS_PATH,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async (request) => {
        let url
        try {
          url = new URL(request.url, 'http://127.0.0.1')
        } catch {
          return jsonResponse({
            ok: false,
            code: 'invalid-session',
            error: 'Invalid session details request.',
          }, 400)
        }
        const sessionId = sessionIdOf(url.searchParams.get('sessionId'))
        if (sessionId === '') {
          return jsonResponse({
            ok: false,
            code: 'invalid-session',
            error: 'Session id is required.',
          }, 400)
        }

        let snapshot
        try {
          snapshot = await scope.sessionQuery.readSession(sessionId)
        } catch (error) {
          if (sessionNotFoundError(error)) {
            return jsonResponse({
              ok: false,
              code: 'session-not-found',
              error: 'Session not found.',
            }, 404)
          }
          console.warn(
            '[harness-tweaks] Session details read failed:',
            error instanceof Error ? error.message : String(error),
          )
          return jsonResponse({
            ok: false,
            code: 'session-read-failed',
            error: 'Could not read the session.',
          }, 500)
        }

        try {
          const summary = summarizeSessionLog(snapshot)
          let skills = { count: 0, items: [] }
          const catalog = scope.get('sessionSkillCatalog')
          if (catalog !== undefined && catalog !== null && typeof catalog.list === 'function') {
            const controller = new AbortController()
            let timer
            try {
              const value = await Promise.race([
                catalog.list({ sessionId }, controller.signal),
                new Promise((resolve) => {
                  timer = setTimeout(() => {
                    controller.abort()
                    resolve(undefined)
                  }, 5000)
                }),
              ])
              if (value !== undefined) skills = summarizeSkillCatalog(value)
            } catch {
              // The skill catalogue is optional; log-derived details still render.
            } finally {
              if (timer !== undefined) clearTimeout(timer)
            }
          }
          return jsonResponse({
            ok: true,
            sessionId,
            ...summary,
            skills,
            generatedAt: Date.now(),
          })
        } catch (error) {
          console.warn(
            '[harness-tweaks] Session details extraction failed:',
            error instanceof Error ? error.message : String(error),
          )
          return jsonResponse({
            ok: false,
            code: 'session-details-failed',
            error: 'Could not summarize the session.',
          }, 500)
        }
      },
    }), 'harness-tweaks: Session details')
  })
}

/**
 * Start the desktop control frame and connect it to Session tool events.
 * @param ctx - Host root context.
 */
export function apply(ctx) {
  registerMcpInventory(ctx)
  registerGitApi(ctx)
  registerGitAgentTool(ctx)
  registerSessionDetails(ctx)

  const desktop = process.platform === 'win32'
    && (process.versions.electron !== undefined || process.env.DSH_PROFILE === 'desktop')
  if (!desktop) return

  const stateFile = join(tmpdir(), `harness-tweaks-control-frame-${process.pid}.state`)
  const styleFile = join(tmpdir(), `harness-tweaks-control-frame-${process.pid}.style`)
  const activeCalls = new Set()
  let child = null
  let hideTimer = null
  let restartTimer = null
  let previewTimer = null
  let controlServer = null
  let controlFrameEnabled = true
  let frameThickness = 4
  let frameColor = '#FF3B30'
  let frameWarningSeconds = DEFAULT_WARNING_SECONDS
  let frameMode = 'hide'
  let lastControlSync = 0
  let disposed = false

  /** Write the overlay's tiny state file; failures never break the Host. */
  const writeState = (value) => {
    frameMode = value
    try {
      writeFileSync(stateFile, value, 'utf8')
    } catch (error) {
      console.warn('[harness-tweaks] control frame state write failed:', error)
    }
  }

  /** Write the overlay's style file; it repaints when the content changes. */
  const writeStyle = () => {
    try {
      writeFileSync(styleFile, `thickness=${frameThickness}\ncolor=${frameColor}\n`, 'utf8')
    } catch (error) {
      console.warn('[harness-tweaks] control frame style write failed:', error)
    }
  }

  /** Cancel a pending preview hide. */
  const clearPreview = () => {
    if (previewTimer !== null) {
      clearTimeout(previewTimer)
      previewTimer = null
    }
  }

  /** Show the control frame (semi-transparent) and cancel pending hides. */
  const showFrame = () => {
    if (!controlFrameEnabled) return
    clearPreview()
    if (hideTimer !== null) {
      clearTimeout(hideTimer)
      hideTimer = null
    }
    writeState('control')
  }

  /** Show the bright warning frame. */
  const warnFrame = () => {
    if (!controlFrameEnabled) return
    clearPreview()
    if (hideTimer !== null) {
      clearTimeout(hideTimer)
      hideTimer = null
    }
    writeState('warning')
  }

  /** Show a short warning, then the translucent control frame, for the page. */
  const previewFrame = () => {
    if (!controlFrameEnabled) return
    clearPreview()
    if (hideTimer !== null) {
      clearTimeout(hideTimer)
      hideTimer = null
    }
    writeState('warning')
    const showControl = () => {
      if (!controlFrameEnabled) return
      writeState('control')
      previewTimer = setTimeout(() => {
        previewTimer = null
        if (activeCalls.size === 0) writeState('hide')
      }, PREVIEW_CONTROL_MS)
    }
    if (frameWarningSeconds > 0) {
      previewTimer = setTimeout(() => {
        previewTimer = null
        showControl()
      }, frameWarningSeconds * 1000)
    } else {
      showControl()
    }
  }

  /**
   * Wait for the configured warning lead while observing caller cancellation.
   * @param signal - the tool call's cancellation signal.
   * @returns a promise settled by the delay or cancellation.
   */
  const waitForWarning = (signal) => new Promise((resolve) => {
    const milliseconds = Math.max(0, frameWarningSeconds) * 1000
    if (milliseconds === 0) {
      resolve()
      return
    }
    let timer = null
    const finish = () => {
      if (timer !== null) clearTimeout(timer)
      try { signal?.removeEventListener('abort', finish) } catch { /* already gone */ }
      resolve()
    }
    timer = setTimeout(finish, milliseconds)
    try { signal?.addEventListener('abort', finish, { once: true }) } catch { /* no signal */ }
  })

  /** Hide after the last matching call finishes, with a small debounce. */
  const hideSoon = () => {
    if (hideTimer !== null) clearTimeout(hideTimer)
    hideTimer = setTimeout(() => {
      hideTimer = null
      if (activeCalls.size === 0) writeState('hide')
    }, HIDE_DELAY_MS)
  }

  /** Spawn the overlay process; it watches the state file and exits with us. */
  const startFrame = () => {
    if (disposed) return
    try {
      child = spawn(
        'powershell.exe',
        [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          FRAME_SCRIPT,
          '-ParentPid',
          String(process.pid),
          '-StateFile',
          stateFile,
          '-StyleFile',
          styleFile,
        ],
        { windowsHide: true, stdio: 'ignore' },
      )
      child.on('exit', () => {
        child = null
        if (!disposed && restartTimer === null) {
          restartTimer = setTimeout(() => {
            restartTimer = null
            startFrame()
          }, RESTART_DELAY_MS)
        }
      })
    } catch (error) {
      console.warn('[harness-tweaks] control frame failed to start:', error)
    }
  }

  /** CORS and no-cache headers for the loopback switch endpoint. */
  const setControlHeaders = (response) => {
    response.setHeader('Access-Control-Allow-Origin', '*')
    response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    response.setHeader('Access-Control-Allow-Headers', 'content-type')
    response.setHeader('Access-Control-Allow-Private-Network', 'true')
    response.setHeader('Cache-Control', 'no-store')
  }

  /** Reply with one JSON document. */
  const replyJson = (response, status, value) => {
    response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
    response.end(JSON.stringify(value))
  }

  /** Read the frame switch from the plugin page. */
  const handleControlRequest = (request, response) => {
    setControlHeaders(response)
    if (request.method === 'OPTIONS') {
      response.writeHead(204)
      response.end()
      return
    }

    const path = new URL(request.url ?? '/', `http://127.0.0.1:${CONTROL_PORT}`).pathname
    if (path !== '/enabled' && path !== '/state') {
      replyJson(response, 404, { error: 'not found' })
      return
    }

    if (request.method === 'GET') {
      replyJson(response, 200, {
        enabled: controlFrameEnabled,
        active: activeCalls.size,
        thickness: frameThickness,
        color: frameColor,
        warningSeconds: frameWarningSeconds,
        mode: frameMode,
        lastSync: lastControlSync,
      })
      return
    }

    if (request.method !== 'POST' || path !== '/enabled') {
      replyJson(response, 405, { error: 'method not allowed' })
      return
    }

    let body = ''
    request.setEncoding('utf8')
    request.on('data', (chunk) => {
      body += chunk
      if (body.length > 2048) request.destroy()
    })
    request.on('end', () => {
      let payload
      try {
        payload = JSON.parse(body)
      } catch {
        replyJson(response, 400, { error: 'invalid json' })
        return
      }
      const enabled = payload?.enabled !== false
      if (typeof payload?.thickness === 'number' && Number.isFinite(payload.thickness)) {
        frameThickness = Math.min(16, Math.max(1, Math.round(payload.thickness)))
      }
      if (typeof payload?.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(payload.color)) {
        frameColor = payload.color
      }
      if (typeof payload?.warningSeconds === 'number' && Number.isFinite(payload.warningSeconds)) {
        frameWarningSeconds = Math.min(MAX_WARNING_SECONDS, Math.max(0, Math.round(payload.warningSeconds)))
      }
      controlFrameEnabled = enabled
      lastControlSync = Date.now()
      writeStyle()
      if (!enabled) {
        clearPreview()
        writeState('hide')
      } else if (payload?.preview === true) {
        previewFrame()
      } else if (activeCalls.size > 0) {
        showFrame()
      }
      replyJson(response, 200, {
        enabled: controlFrameEnabled,
        active: activeCalls.size,
        thickness: frameThickness,
        color: frameColor,
        warningSeconds: frameWarningSeconds,
        mode: frameMode,
        lastSync: lastControlSync,
      })
    })
  }

  /** Expose the frame switch to the plugin page on loopback. */
  const startControlServer = () => {
    if (disposed) return
    try {
      controlServer = createServer(handleControlRequest)
      controlServer.on('error', (error) => {
        console.warn('[harness-tweaks] control frame endpoint failed:', error)
      })
      controlServer.listen(CONTROL_PORT, '127.0.0.1')
    } catch (error) {
      console.warn('[harness-tweaks] control frame endpoint failed:', error)
    }
  }

  /**
   * Read a tool command from either the durable event's JSON string or the
   * pre-execute pipeline's parsed object.
   * @param value - raw arguments.
   * @returns the command text, or an empty string.
   */
  const commandOf = (value) => {
    if (typeof value === 'string') {
      try {
        const parsed = JSON.parse(value)
        if (typeof parsed?.command === 'string') return parsed.command
        if (typeof parsed?.script === 'string') return parsed.script
      } catch {
        // A malformed or non-JSON argument still gets the raw text check.
      }
      return value
    }
    if (value !== null && typeof value === 'object') {
      if (typeof value.command === 'string') return value.command
      if (typeof value.script === 'string') return value.script
      try { return JSON.stringify(value) } catch { return '' }
    }
    return ''
  }

  /**
   * Match one durable `tool/call` payload against the desktop-control patterns.
   * @param data - `tool/call` payload.
   * @returns true when the frame should stay up.
   */
  const isControlCall = (data) => {
    if (data === null || typeof data !== 'object' || !CONTROL_TOOLS.has(data.name)) return false
    return GUI_PATTERN.test(commandOf(data.arguments))
  }

  /**
   * Match one pre-execute execution against the desktop-control patterns.
   * @param exec - pending tool execution.
   * @returns true when the call will control the desktop.
   */
  const isControlExecution = (exec) => {
    if (exec === null || typeof exec !== 'object' || !CONTROL_TOOLS.has(exec.name)) return false
    return GUI_PATTERN.test(commandOf(exec.arguments))
  }

  /** Show the bright warning and delay the actual control by the configured lead. */
  const onPreExecute = async (exec, next) => {
    if (!controlFrameEnabled || !isControlExecution(exec)) return next()
    if (frameWarningSeconds > 0) {
      warnFrame()
      await waitForWarning(exec?.signal)
      if (exec?.signal?.aborted) {
        writeState('hide')
        return next()
      }
    }
    showFrame()
    const decision = await next()
    if (decision?.kind !== 'allow') writeState('hide')
    return decision
  }

  /** Follow durable Session events; tool calls and results bracket the frame. */
  const onSessionEvent = (_session, event) => {
    if (event === null || typeof event !== 'object') return
    if (event.type === 'tool/call') {
      const data = event.data
      if (!isControlCall(data)) return
      const callId = String(data.callId ?? '')
      if (callId === '') return
      activeCalls.add(callId)
      showFrame()
      return
    }
    if (event.type === 'tool/result') {
      const callId = String(event.data?.message?.toolCallId ?? '')
      if (callId === '' || !activeCalls.has(callId)) return
      activeCalls.delete(callId)
      if (activeCalls.size === 0) hideSoon()
    }
  }

  ctx.effect(() => {
    writeState('hide')
    writeStyle()
    startFrame()
    startControlServer()
    const stopEvents = ctx.on('session/event', onSessionEvent)
    const stopPreExecute = ctx.on('tools/pre-execute', onPreExecute)
    return () => {
      disposed = true
      if (hideTimer !== null) clearTimeout(hideTimer)
      if (restartTimer !== null) clearTimeout(restartTimer)
      clearPreview()
      hideTimer = null
      restartTimer = null
      try { stopEvents() } catch { /* already released */ }
      try { stopPreExecute() } catch { /* already released */ }
      writeState('hide')
      try { child?.kill() } catch { /* already gone */ }
      try { controlServer?.close() } catch { /* already closed */ }
      controlServer = null
      try { unlinkSync(stateFile) } catch { /* already removed */ }
      try { unlinkSync(styleFile) } catch { /* already removed */ }
    }
  }, 'harness-tweaks: desktop control frame')
}
