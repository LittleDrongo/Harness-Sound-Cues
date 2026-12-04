/**
 * Harness tweaks — host half.
 *
 * The browser half owns the sound cues and the sidebar order. This half runs
 * only in the Desktop app and draws a screen-wide "agent control" frame while
 * a GUI-driving `pwsh`/`bash` tool call is running: mouse, keyboard, window
 * moves, screenshots, and similar commands. The frame is a separate topmost,
 * click-through PowerShell window so it covers every monitor instead of only
 * the DSH page.
 *
 * Detection is event-based: the Host sees every durable `session/event`, so a
 * matching `tool/call` starts the frame and its `tool/result` ends it. Nothing
 * polls processes and nothing reads the conversation.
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
/** Restart delay after an unexpected overlay exit, in milliseconds. */
const RESTART_DELAY_MS = 5000

/**
 * Start the desktop control frame and connect it to Session tool events.
 * @param ctx - Host root context.
 */
export function apply(ctx) {
  const desktop = process.platform === 'win32'
    && (process.versions.electron !== undefined || process.env.DSH_PROFILE === 'desktop')
  if (!desktop) return

  const stateFile = join(tmpdir(), `harness-tweaks-control-frame-${process.pid}.state`)
  const activeCalls = new Set()
  let child = null
  let hideTimer = null
  let restartTimer = null
  let controlServer = null
  let controlFrameEnabled = true
  let lastControlSync = 0
  let disposed = false

  /** Write the overlay's tiny state file; failures never break the Host. */
  const writeState = (value) => {
    try {
      writeFileSync(stateFile, value, 'utf8')
    } catch (error) {
      console.warn('[harness-tweaks] control frame state write failed:', error)
    }
  }

  /** Show the frame and cancel a pending hide. */
  const showFrame = () => {
    if (!controlFrameEnabled) return
    if (hideTimer !== null) {
      clearTimeout(hideTimer)
      hideTimer = null
    }
    writeState('show')
  }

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
      let enabled
      try {
        enabled = JSON.parse(body)?.enabled !== false
      } catch {
        replyJson(response, 400, { error: 'invalid json' })
        return
      }
      controlFrameEnabled = enabled
      lastControlSync = Date.now()
      if (!enabled) writeState('hide')
      else if (activeCalls.size > 0) showFrame()
      replyJson(response, 200, {
        enabled: controlFrameEnabled,
        active: activeCalls.size,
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
   * Match one tool call against the desktop-control patterns.
   * @param data - `tool/call` payload.
   * @returns true when the frame should stay up.
   */
  const isControlCall = (data) => {
    if (data === null || typeof data !== 'object' || !CONTROL_TOOLS.has(data.name)) return false
    const raw = typeof data.arguments === 'string' ? data.arguments : ''
    let command = raw
    try {
      const parsed = JSON.parse(raw)
      if (typeof parsed?.command === 'string') command = parsed.command
      else if (typeof parsed?.script === 'string') command = parsed.script
    } catch {
      // A malformed or non-JSON argument still gets the raw text check.
    }
    return GUI_PATTERN.test(command)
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
    startFrame()
    startControlServer()
    const stopEvents = ctx.on('session/event', onSessionEvent)
    return () => {
      disposed = true
      if (hideTimer !== null) clearTimeout(hideTimer)
      if (restartTimer !== null) clearTimeout(restartTimer)
      hideTimer = null
      restartTimer = null
      try { stopEvents() } catch { /* already released */ }
      writeState('hide')
      try { child?.kill() } catch { /* already gone */ }
      try { controlServer?.close() } catch { /* already closed */ }
      controlServer = null
      try { unlinkSync(stateFile) } catch { /* already removed */ }
    }
  }, 'harness-tweaks: desktop control frame')
}
