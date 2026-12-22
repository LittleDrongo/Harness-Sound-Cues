/**
 * Harness tweaks — browser half.
 *
 * One client plugin for small, user-facing upgrades:
 *
 * 1. Two short synthesized cues. A soft two-note chime when a turn stops
 *    running with nothing waiting for the user, and a firmer three-note call
 *    when a Session publishes a new pending interaction. Both are generated
 *    locally with the Web Audio API; the plugin ships no audio files, fetches
 *    nothing, and sends nothing.
 *
 * 2. Recency order for the sidebar. The Workspace whose newest Session is the
 *    newest overall leads the durable Workspace order, and Sessions inside a
 *    Workspace follow the same rule through the sidebar's own "Last updated"
 *    mode.
 *
 * 3. Workspace search results above the Session search results, so matching
 *    Workspace folders stay visible even when no Session matches.
 *
 * 4. An MCP server quick-view panel. The Host summarizes every MCP server in
 *    the profile and switches one server at a time; the Client reads that
 *    authenticated summary while the panel is open and follows its live status.
 *
 * 5. A Git action split button at the right of the chat's view-tab row. The
 *    main click runs the remembered default action; the arrow opens the other
 *    actions. Simple actions run directly through fixed Host Git commands,
 *    while commit actions send prompts to the current conversation so the
 *    agent writes the commit message.
 *
 * 6. A compact Session details view beside the Chat and Trajectory tabs. It
 *    reads stored Session projections and a bounded Host extract of the
 *    Session log; no model call is made. Every information block has its own
 *    switch (and the whole tab can be turned off).
 *
 * 7. A / button immediately after the built-in + control. It opens the
 *    built-in slash-command source (for example /compact) through the
 *    input-trigger pipeline, and a second click on either + or / closes that
 *    menu. It adds no commands and makes no model call.
 *
 * 8. A one-line active-message bar at the top of the Chat view while the AI is
 *    working, displaying the user message that opened the current Turn. It
 *    uses an in-progress spinner and the user-bubble background; it hides
 *    while the source message is in frame, truncates long text with an
 *    ellipsis, and disappears when the Session stops running. The Chat view has
 *    no free slot for this chrome (the aside slot holds the Session panel), so
 *    a headless Session-header utility mounts it as a sticky child of the Chat
 *    frame.
 *
 * 9. An interactive Terminal view directly after the Details tab. It uses the
 *    Host's terminal controller (the same PTY stack as DSH's sidebar terminal)
 *    to run the operating system's default shell in the Session's workspace.
 *    The xterm.js screen is a package-local chunk that loads only when this
 *    tab opens; the process survives leaving the tab and page reload while
 *    its Host terminal remains available.
 *
 * The plugin page lists one switch per behavior. While a sorting switch is on,
 * the matching manual drag is refused and the sidebar cannot be left in its
 * manual order.
 *
 * The order rules read only the published Session list and Workspace snapshot.
 * Workspace order is written through `ctx.workspaces.insertBefore`, the same
 * Host-durable mutation the sidebar's own drag uses. Session order is enforced
 * through the live viewing store the sidebar exposes on its slot registration,
 * so no DOM is rewritten and no host component is replaced.
 */
window.__ModuleLoader__.load({
  id: '@local/harness-tweaks',
  factory(require) {
    /** Completion cue kind. */
    const COMPLETION = 'completion'
    /** Attention cue kind. */
    const ATTENTION = 'attention'

    /**
     * The two cues. `freq` is the fundamental in hertz, `at` and `duration` are
     * seconds, `gain` is a linear peak, `attack` softens the onset, `sparkle`
     * adds an octave partial and `sub` adds one an octave below.
     *
     * Completion is a sine E5→B5 open fifth: a warm, quiet bell that rises.
     * Attention is a triangle A5→D6→A5 call: higher, crisper and repeated, so
     * it reads as "come back" without a harsh alarm timbre.
     */
    const CUES = {
      [COMPLETION]: [
        { at: 0, freq: 659.25, duration: 1.15, gain: 0.085, wave: 'sine', attack: 0.025, sparkle: 0.10, sub: 0.06 },
        { at: 0.11, freq: 987.77, duration: 1.35, gain: 0.052, wave: 'sine', attack: 0.020, sparkle: 0.08, sub: 0.04 },
      ],
      [ATTENTION]: [
        { at: 0, freq: 880.00, duration: 0.50, gain: 0.115, wave: 'triangle', attack: 0.008, sparkle: 0.18, sub: 0.10 },
        { at: 0.16, freq: 1174.66, duration: 0.50, gain: 0.094, wave: 'triangle', attack: 0.008, sparkle: 0.16, sub: 0.08 },
        { at: 0.42, freq: 880.00, duration: 0.70, gain: 0.106, wave: 'triangle', attack: 0.008, sparkle: 0.18, sub: 0.10 },
      ],
    }

    /** Master gain applied to every cue. */
    const MASTER_GAIN = 0.8
    /** Low-pass corner in hertz; keeps the partials from sounding sharp. */
    const LOWPASS_HZ = 5600
    /** Low-pass resonance; close to neutral. */
    const LOWPASS_Q = 0.4
    /** Minimum spacing between consecutive cues, in milliseconds. */
    const MIN_GAP_MS = 260
    /** A completion chime stays silent this long after an attention cue, in milliseconds. */
    const ATTENTION_TAIL_MS = 900
    /** Scheduling lead in seconds, so the first note is not clamped by the audio clock. */
    const SCHEDULE_LEAD_S = 0.03

    /** Browser-local store for the plugin page switches. */
    const SETTINGS_KEY = 'dsh.harness-tweaks.settings.v1'
    /** Debounce between a Session/Workspace change and the next order write, in milliseconds. */
    const ORDER_DEBOUNCE_MS = 220
    /** Locale namespace owned by this plugin. */
    const NS = 'harness-tweaks'
    /** Loopback endpoint owned by the Host half for the control-frame switch. */
    const CONTROL_FRAME_URL = 'http://127.0.0.1:51234/enabled'
    /** Same-origin authenticated endpoint that lists this profile's MCP servers. */
    const MCP_INVENTORY_URL = '/api/harness-tweaks/mcp-servers'
    /** Same-origin authenticated endpoint that switches one MCP server. */
    const MCP_TOGGLE_URL = '/api/harness-tweaks/mcp-servers/toggle'
    /** Same-origin authenticated endpoint that summarizes the current Git work tree. */
    const GIT_STATUS_URL = '/api/harness-tweaks/git'
    /** Same-origin authenticated endpoint that runs Host-side Git actions. */
    const GIT_ACTION_URL = '/api/harness-tweaks/git/action'
    /** Same-origin authenticated endpoint that reads compact Session facts. */
    const SESSION_DETAILS_URL = '/api/harness-tweaks/session-details'
    /** Conversation view id and per-Session model key of the dedicated Terminal tab. */
    const TERMINAL_VIEW_ID = 'harness-tweaks-terminal'
    /** Bounds and fallback of the adjustable terminal font size, in CSS pixels. */
    const TERMINAL_FONT_SIZE_MIN = 10
    const TERMINAL_FONT_SIZE_MAX = 24
    const DEFAULT_TERMINAL_FONT_SIZE = 14
    /** Browser-local persistence prefix for one Session's nested Terminal tabs. */
    const TERMINAL_TABS_STORAGE_PREFIX = 'dsh.harness-tweaks.terminal-tabs.v1.'
    /** How often the open Git toolbar refreshes its status, in milliseconds. */
    const GIT_REFRESH_MS = 5000
    /** Preferred width of the Git action popover. */
    const GIT_MENU_WIDTH = 320
    /** Sidebar and main-panel id owned by the MCP quick-view panel. */
    const MCP_PANEL_ID = 'harness-tweaks-mcp-servers'
    /** How often the open MCP panel refreshes its live snapshot, in milliseconds. */
    const MCP_REFRESH_MS = 5000
    /** Default control-frame thickness in pixels. */
    const DEFAULT_FRAME_THICKNESS = 4
    /** Default control-frame color. */
    const DEFAULT_FRAME_COLOR = '#FF3B30'
    /** Default warning lead before control, in seconds. */
    const DEFAULT_FRAME_WARNING_SECONDS = 2

    /**
     * Git actions offered by the chat toolbar, in menu order. `agent` actions
     * ask the agent to write a commit message, then its git_commit tool runs
     * the same Host operation as the `host` actions.
     */
    const GIT_ACTIONS = [
      { id: 'init', labelKey: 'git.action.init', descriptionKey: 'git.desc.init', mode: 'host' },
      { id: 'commit', labelKey: 'git.action.commit', descriptionKey: 'git.desc.commit', promptKey: 'git.prompt.commit', mode: 'agent' },
      { id: 'commitPush', labelKey: 'git.action.commitPush', descriptionKey: 'git.desc.commitPush', promptKey: 'git.prompt.commitPush', mode: 'agent' },
      { id: 'push', labelKey: 'git.action.push', descriptionKey: 'git.desc.push', mode: 'host' },
      { id: 'newBranch', labelKey: 'git.action.newBranch', descriptionKey: 'git.desc.newBranch', mode: 'host' },
      { id: 'fetch', labelKey: 'git.action.fetch', descriptionKey: 'git.desc.fetch', mode: 'host' },
      { id: 'pull', labelKey: 'git.action.pull', descriptionKey: 'git.desc.pull', mode: 'host' },
      { id: 'tagPlus', labelKey: 'git.action.tagPlus', descriptionKey: 'git.desc.tagPlus', mode: 'host' },
      { id: 'switch', labelKey: 'git.action.switch', descriptionKey: 'git.desc.switch', mode: 'host' },
    ]

    /** Valid Git action ids. */
    const GIT_ACTION_IDS = new Set(GIT_ACTIONS.map(action => action.id))
    /** Initial default action while every action is still enabled. */
    const DEFAULT_GIT_ACTION = 'commit'

    /** Blocks offered by the Session details view, in display order. */
    const SESSION_DETAILS_BLOCKS = [
      { id: 'session', labelKey: 'details.block.session', descriptionKey: 'details.block.sessionDesc' },
      { id: 'instructions', labelKey: 'details.block.instructions', descriptionKey: 'details.block.instructionsDesc' },
      { id: 'goal', labelKey: 'details.block.goal', descriptionKey: 'details.block.goalDesc' },
      { id: 'location', labelKey: 'details.block.location', descriptionKey: 'details.block.locationDesc' },
      { id: 'tools', labelKey: 'details.block.tools', descriptionKey: 'details.block.toolsDesc' },
      { id: 'progress', labelKey: 'details.block.progress', descriptionKey: 'details.block.progressDesc' },
    ]

    /**
     * Normalize the per-action visibility map.
     * @param value - persisted map.
     * @returns every action, enabled unless explicitly false.
     */
    function normalizeGitCommands(value) {
      const source = value !== null && typeof value === 'object' ? value : {}
      const commands = {}
      for (const action of GIT_ACTIONS) commands[action.id] = source[action.id] !== false
      return commands
    }

    /**
     * Keep the default on an enabled action whenever at least one is enabled.
     * @param value - candidate action id.
     * @param commands - normalized visibility map.
     * @returns a valid action id.
     */
    function normalizeGitDefault(value, commands) {
      const enabled = GIT_ACTIONS.filter(action => commands[action.id] !== false)
      if (enabled.length === 0) {
        return GIT_ACTION_IDS.has(value) ? value : DEFAULT_GIT_ACTION
      }
      if (enabled.some(action => action.id === value)) return value
      return enabled[0].id
    }

    /**
     * Compare two per-action visibility maps.
     * @param left - first map.
     * @param right - second map.
     * @returns true when every action has the same value.
     */
    function sameGitCommands(left, right) {
      if (left === right) return true
      if (left === null || left === undefined || right === null || right === undefined) return false
      return GIT_ACTIONS.every(action => left[action.id] === right[action.id])
    }

    /**
     * Normalize the per-block visibility map of the Session details view.
     * @param value - persisted map.
     * @returns every block, enabled unless explicitly false.
     */
    function normalizeSessionDetailsBlocks(value) {
      const source = value !== null && typeof value === 'object' ? value : {}
      const blocks = {}
      for (const block of SESSION_DETAILS_BLOCKS) blocks[block.id] = source[block.id] !== false
      return blocks
    }

    /**
     * Compare two Session details block maps.
     * @param left - first map.
     * @param right - second map.
     * @returns true when every block has the same value.
     */
    function sameSessionDetailsBlocks(left, right) {
      if (left === right) return true
      if (left === null || left === undefined || right === null || right === undefined) return false
      return SESSION_DETAILS_BLOCKS.every(block => left[block.id] === right[block.id])
    }

    /**
     * Whether the Session details tab is on and has at least one visible block.
     * @param settings - current settings value.
     * @returns true when the view should be registered.
     */
    function sessionDetailsActive(settings) {
      if (settings === null || typeof settings !== 'object') return false
      if (settings.sessionDetails === false) return false
      return SESSION_DETAILS_BLOCKS.some(block => settings.sessionDetailsBlocks?.[block.id] !== false)
    }

    /**
     * Clamp the terminal font size read from storage or adjusted in the toolbar.
     * @param value - candidate size in pixels.
     * @returns an integer from 10 through 24.
     */
    function terminalFontSizeOf(value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_TERMINAL_FONT_SIZE
      return Math.min(TERMINAL_FONT_SIZE_MAX, Math.max(TERMINAL_FONT_SIZE_MIN, Math.round(value)))
    }

    /**
     * Clamp a warning lead read from storage or a page input.
     * @param value - candidate seconds.
     * @returns an integer from 0 through 10.
     */
    function frameWarningSecondsOf(value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_FRAME_WARNING_SECONDS
      return Math.min(10, Math.max(0, Math.round(value)))
    }

    /**
     * Clamp a frame thickness read from storage or a page input.
     * @param value - candidate thickness.
     * @returns an integer from 1 through 16.
     */
    function frameThicknessOf(value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_FRAME_THICKNESS
      return Math.min(16, Math.max(1, Math.round(value)))
    }

    /**
     * Accept only a six-digit hex color.
     * @param value - candidate color.
     * @returns the color, or the default.
     */
    function frameColorOf(value) {
      return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value) ? value : DEFAULT_FRAME_COLOR
    }

    /**
     * Tell the Host half whether the control frame may show and what it looks
     * like. The Desktop Host and the renderer do not share a settings object,
     * so these three values are sent over loopback. A Web profile has no Host
     * half listening; the failed request is ignored.
     * @param enabled - the page's "Control frame" switch.
     * @param thickness - border thickness in pixels.
     * @param color - six-digit hex border color.
     * @param warningSeconds - warning lead before control, in seconds.
     * @param preview - show the frame briefly for the page preview button.
     */
    function sendControlFrame(enabled, thickness, color, warningSeconds, preview = false) {
      if (typeof fetch !== 'function') return
      let attempts = 0
      const send = () => {
        try {
          void fetch(CONTROL_FRAME_URL, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              enabled: enabled === true,
              thickness: frameThicknessOf(thickness),
              color: frameColorOf(color),
              warningSeconds: frameWarningSecondsOf(warningSeconds),
              preview: preview === true,
            }),
          }).then((response) => {
            if (response.ok) return
            throw new Error('HTTP ' + response.status)
          }).catch(() => {
            if (attempts >= 5) return
            attempts += 1
            setTimeout(send, 1000)
          })
        } catch {
          // A missing Host half simply leaves the frame at its default.
        }
      }
      send()
    }
    /** Labels the sidebar uses for its manual order option, used only to hide that option. */
    const MANUAL_LABELS = new Set(['Manual', '手动排序', '手動', 'manuales', 'Manuel', 'Handbuch'])
    /** Labels the sidebar uses for its recency order option; identifies the view-options menu. */
    const UPDATED_LABELS = new Set([
      'Last updated', '最近更新', '最終更新', 'Última actualización', 'Dernière mise à jour', 'Zuletzt aktualisiert',
    ])

    /** Refresh dictionaries for the plugin page. */
    const DICTIONARIES = {
      en: {
        'sound.title': 'Sound cues',
        'sound.description': 'Chime when a turn finishes; play a firmer cue when an approval, a plan review, or a question waits for you.',
        'frame.title': 'Control frame',
        'frame.description': 'Show a frame around the screens while the agent is controlling the PC.',
        'frame.thickness': 'Thickness',
        'frame.color': 'Color',
        'frame.enable': 'Enable',
        'frame.warning': 'Warn for',
        'frame.secondsUnit': 's',
        'frame.preview': 'Show example',
        'autoWorkspaces.title': 'Auto-sort Workspaces',
        'autoWorkspaces.description': 'Move the Workspace with the most recently used Session to the top.',
        'autoSessions.title': 'Auto-sort Sessions',
        'autoSessions.description': 'Order Sessions inside each Workspace from the most recent to the oldest.',
        'workspaceSearch.title': 'Search Workspaces',
        'workspaceSearch.description': 'Show matching Workspaces above the Session results; click one to reveal it in the sidebar.',
        'workspaceSearch.heading': 'Workspaces',
        'workspaceSearch.meta': '{count} sessions · {path}',
        'workspaceSearch.open': 'Show Workspace {name}',
        'mcp.title': 'MCP servers',
        'mcp.description': 'All MCP servers in this profile with their live connection status and available tools.',
        'mcp.refresh': 'Refresh',
        'mcp.refreshing': 'Refreshing…',
        'mcp.loading': 'Loading MCP servers…',
        'mcp.loadFailed': 'Could not load MCP servers.',
        'mcp.stale': 'Could not refresh — showing the last loaded list.',
        'mcp.retry': 'Retry',
        'mcp.emptyTitle': 'No MCP servers',
        'mcp.emptyDescription': 'Add an MCP server under Plugins → Connectors; it will appear here automatically.',
        'mcp.listLabel': 'MCP servers',
        'mcp.searchPlaceholder': 'Filter by name or address',
        'mcp.searchLabel': 'Filter MCP servers',
        'mcp.noMatches': 'No MCP servers match this filter.',
        'mcp.summary.total': 'Total: {count}',
        'mcp.summary.connected': 'Running: {count}',
        'mcp.summary.attention': 'Problems: {count}',
        'mcp.summary.disabled': 'Off: {count}',
        'mcp.tools': 'Tools: {count}',
        'mcp.source.manager': 'MCP manager',
        'mcp.source.client': 'Plugin',
        'mcp.transport.http': 'HTTP',
        'mcp.transport.stdio': 'stdio',
        'mcp.transport.unknown': 'MCP',
        'mcp.state.connected': 'Connected',
        'mcp.state.running': 'Running',
        'mcp.state.connecting': 'Connecting',
        'mcp.state.reconnecting': 'Reconnecting',
        'mcp.state.waitingCredentials': 'Needs credentials',
        'mcp.state.waitingAuthorization': 'Needs sign-in',
        'mcp.state.failed': 'Failed',
        'mcp.state.disabled': 'Disabled',
        'mcp.state.closed': 'Closed',
        'mcp.state.unknown': 'Unknown',
        'mcp.attempt': 'Attempt {count}',
        'mcp.error.cleanup': 'Connection cleanup is incomplete — restart DSH.',
        'mcp.error.unknown': 'The server did not start.',
        'mcp.connectionUnknown': 'Live connection status is not reported by this server plugin.',
        'mcp.toggle.label': 'Enable or disable {name}',
        'mcp.toggle.controlled': 'This server is controlled by a plugin and cannot be switched individually.',
        'mcp.toggle.failed': 'Could not switch {name}.',
        'mcp.toggle.notFound': '{name} is no longer in the list. If it still exists, it will reappear after refresh.',
        'mcp.toggle.notToggleable': '{name} cannot be switched here.',
        'mcp.toggle.unavailable': 'Switching MCP servers is unavailable in this configuration.',
        'mcp.toggle.restartRequired': '{name}: the switch was saved and takes effect after DSH restarts.',
        'mcp.toggle.overridden': 'Another configuration layer decides whether {name} is on.',
        'mcp.confirm.title': 'Run a local command?',
        'mcp.confirm.body': 'After you enable it, DSH runs “{command}” on this computer with your user permissions, outside the sandbox. Enable only commands you trust.',
        'mcp.confirm.acknowledge': 'I understand this command runs with my permissions',
        'mcp.confirm.cancel': 'Cancel',
        'mcp.confirm.enable': 'Enable and run',
        'git.title': 'Git',
        'git.settings.title': 'Git actions',
        'git.settings.description': 'Show a Git action button at the top of the chat. The main button runs the default action; the arrow opens every action. Simple actions run immediately as Git commands; for Commit and Commit + Push the agent writes the message, then the Host performs Git directly without shell approval. Choose which actions are available here.',
        'git.settings.hint': 'Choose the default action with the radio buttons in the button menu.',
        'git.action.init': 'Init',
        'git.action.commit': 'Commit',
        'git.action.commitPush': 'Commit + Push',
        'git.action.push': 'Push',
        'git.action.newBranch': 'New branch',
        'git.action.fetch': 'Fetch',
        'git.action.pull': 'Pull',
        'git.action.tagPlus': 'Tag ++',
        'git.action.switch': 'Switch',
        'git.desc.init': 'Initialize a Git repository in the current workspace.',
        'git.desc.commit': 'Let the agent write the commit message; the Host creates the commit.',
        'git.desc.commitPush': 'Let the agent write the message; the Host commits and pushes the current branch to origin.',
        'git.desc.push': 'Push existing commits when there is nothing to commit.',
        'git.desc.newBranch': 'Create and switch to a new branch.',
        'git.desc.fetch': 'Fetch updates from the remote.',
        'git.desc.pull': 'Pull the current branch from its upstream.',
        'git.desc.tagPlus': 'Find the latest tag, increment it, and tag HEAD.',
        'git.desc.switch': 'Choose a local or origin branch to switch to.',
        'git.menu': 'Git actions',
        'git.openMenu': 'Open Git actions',
        'git.makeDefault': 'Make {action} the default action',
        'git.branchValue': 'Branch: {name}',
        'git.detached': 'Detached HEAD',
        'git.loading': 'Reading Git status…',
        'git.statusError': 'Could not read Git status',
        'git.notRepo': 'No Git repository in this folder',
        'git.clean': 'No uncommitted changes',
        'git.dirty': 'Uncommitted changes',
        'git.unpushed': 'Commits not in origin',
        'git.dirtyCount': 'Uncommitted changes: {count}',
        'git.unpushedCount': 'Not in origin: {count}',
        'git.branchMenu': 'Switch branch',
        'git.branchLoading': 'Loading branches…',
        'git.branchError': 'Could not load branches',
        'git.branchEmpty': 'No branches to switch to',
        'git.branchCurrent': 'Current',
        'git.branchLocal': 'local exists',
        'git.branchLocalHint': 'A local branch with this name already exists; choose the local branch instead.',
        'git.branchOrigin': 'origin',
        'git.back': 'Back',
        'git.newBranchTitle': 'New branch',
        'git.newBranchPlaceholder': 'Branch name',
        'git.newBranchCreate': 'Create',
        'git.newBranchCreating': 'Creating…',
        'git.newBranchRequired': 'Enter a branch name',
        'git.retry': 'Retry',
        'git.sendError': 'Could not send the action: {message}',
        'git.actionDone': '{action} completed',
        'git.actionDoneDetail': '{action}: {detail}',
        'git.actionFailed': 'Could not run {action}: {message}',
        'git.running': 'Running {action}…',
        'git.conversationUnavailable': 'The current conversation is not ready',
        'git.prompt.base': 'Git action requested from the Harness chat toolbar. Review all uncommitted changes, write a concise and accurate commit message, then complete the action by calling the git_commit tool with that message. Do not run git add, git commit, or git push through the shell: git_commit stages, commits and pushes on the Host without an approval prompt. Do not ask me for details; finish with a short result. Do not discard uncommitted work, rewrite published history, or force-push.',
        'git.prompt.commit': 'Action: Commit. Call git_commit with the prepared message and push: false. Do not push. If there is nothing to commit, the tool reports it; stop there.',
        'git.prompt.commitPush': 'Action: Commit + Push. Call git_commit with the prepared message and push: true. The tool stages every change, creates the commit, and pushes the current branch to origin, setting upstream if needed. If there is nothing to commit, it pushes existing commits only. Never force-push.',
        'details.title': 'Details',
        'details.settings.description': 'Compact summary of the instructions, model, Git state, tools and progress of the current Session. It reads stored Session data without calling a model.',
        'details.settings.enable': 'Show the Details tab',
        'details.hostData': 'Session log',
        'details.updated': 'Updated {time}',
        'details.refreshing': 'Refreshing…',
        'details.refresh': 'Refresh',
        'details.stale': 'Showing the previous read.',
        'details.block.session': 'Session',
        'details.block.sessionDesc': 'Model, preset, permissions and status.',
        'details.block.instructions': 'Instructions and requirements',
        'details.block.instructionsDesc': 'Instruction files, rules and requirement-like phrases from messages.',
        'details.block.goal': 'Goal and plan',
        'details.block.goalDesc': 'Active goal, plan mode and tasks.',
        'details.block.location': 'Location and Git',
        'details.block.locationDesc': 'Working folder, execution host and Git state.',
        'details.block.tools': 'Tools and skills',
        'details.block.toolsDesc': 'MCP servers, user-invocable skills and tool calls.',
        'details.block.progress': 'Progress',
        'details.block.progressDesc': 'Turns, steps, time, tokens, context and compactions.',
        'details.label.model': 'Model',
        'details.label.preset': 'Preset',
        'details.label.permissions': 'Permissions',
        'details.label.origin': 'Origin',
        'details.label.location': 'Folder',
        'details.label.host': 'Host',
        'details.label.git': 'Git',
        'details.label.goal': 'Goal',
        'details.label.plan': 'Plan',
        'details.label.todos': 'Tasks',
        'details.label.skills': 'User skills',
        'details.label.mcp': 'MCP',
        'details.label.toolCalls': 'Tool calls',
        'details.label.turnsSteps': 'Turns / steps',
        'details.label.time': 'Time',
        'details.label.tokens': 'Tokens',
        'details.label.context': 'Context',
        'details.label.compactions': 'Compactions',
        'details.session.untitled': 'Untitled session',
        'details.status.running': 'running',
        'details.status.ready': 'ready',
        'details.status.blank': 'empty',
        'details.status.loading': 'loading',
        'details.status.error': 'error',
        'details.origin.subagent': 'subagent',
        'details.origin.side': 'side',
        'details.origin.rewind': 'rewind',
        'details.goal.active': 'active',
        'details.goal.paused': 'paused',
        'details.goal.blocked': 'blocked',
        'details.goal.complete': 'complete',
        'details.plan.on': 'on',
        'details.plan.pending': 'pending',
        'details.todo.completed': 'done',
        'details.todo.in_progress': 'in progress',
        'details.todo.pending': 'pending',
        'details.todos.progress': '{done}/{total} done',
        'details.scope.user': 'user',
        'details.scope.project': 'project',
        'details.instructions.files': 'Files: {count}',
        'details.instructions.rules': 'Rules: {count}',
        'details.instructions.found': 'Found: {count}',
        'details.instructions.empty': 'No instructions found',
        'details.instructions.fromMessages': 'From messages (auto)',
        'details.instructions.fromMessagesHint': 'Exact phrases selected by keywords from your messages; no AI summary.',
        'details.instructions.truncated': 'Showing {shown} of {total}',
        'details.instructions.requirementsTruncated': 'Showing the latest {shown} of {total}',
        'details.instructions.filesTruncated': 'Showing the first {shown} of {total} files',
        'details.more': 'More: {count}',
        'details.less': 'Show less',
        'details.loading': 'Loading…',
        'details.error': 'Could not read the session log',
        'details.retry': 'Retry',
        'details.git.clean': 'clean',
        'details.git.dirty': '{count} changes',
        'details.tools.mcpValue': '{enabled} of {total} enabled',
        'details.tools.mcpError': 'MCP unavailable',
        'details.tools.disabled': 'off',
        'details.tools.skillsTruncated': 'Showing the first {shown} of {total} skills',
        'details.tools.toolNamesTruncated': 'Showing the top {shown} of {total} tool names',
        'details.tokens.breakdown': 'input {input} · cache {cache} · output {output}',
        'details.time.model': 'model',
        'details.time.tools': 'tools',
        'details.time.second': 's',
        'details.time.minute': 'm',
        'details.time.hour': 'h',
        'details.context.system': 'system',
        'details.context.tools': 'tools',
        'details.context.messages': 'messages',
        'terminal.title': 'Terminal',
        'terminal.settings.description': 'Interactive operating-system shell in the current Session workspace. Commands run with your user permissions, outside the agent sandbox.',
        'terminal.settings.enable': 'Show the Terminal tab',
        'terminal.loadingScreen': 'Loading terminal screen…',
        'terminal.loadFailed': 'Could not load the terminal screen: {message}',
        'terminal.retryLoad': 'Retry',
        'terminal.loading': 'Reading terminal environment…',
        'terminal.creating': 'Starting the terminal…',
        'terminal.connecting': 'Connecting…',
        'terminal.disconnected': 'Disconnected.',
        'terminal.reconnect': 'Reconnect',
        'terminal.retry': 'Retry',
        'terminal.readonly': 'This terminal is read-only while another tab owns input.',
        'terminal.control': 'Take control',
        'terminal.closed': 'Terminal closed.',
        'terminal.exited': 'Process exited ({code})',
        'terminal.failed': 'Terminal error: {message}',
        'terminal.unavailable': 'Terminal unavailable',
        'terminal.new': 'New terminal',
        'terminal.missing': 'This terminal no longer exists. Start a new terminal.',
        'terminal.issue.inputFull': 'The input buffer is full. Reconnect and try again.',
        'terminal.issue.attachmentEnded': 'The terminal connection ended. Reconnect to continue.',
        'terminal.issue.invalidOutput': 'The terminal screen could not be received. Reconnect to recover it.',
        'terminal.issue.terminalLimit': 'The terminal limit has been reached. Close unused terminals and try again.',
        'terminal.tabsLabel': 'Terminal sessions',
        'terminal.sessionTab': 'Session {number}',
        'terminal.newTab': 'New terminal session tab',
        'terminal.closeTab': 'Close tab “{title}”',
        'terminal.fontDecrease': 'Decrease terminal font size',
        'terminal.fontIncrease': 'Increase terminal font size',
        'terminal.fontSize': 'Terminal font size',
        'terminal.fontSizeValue': '{size} px',
        'terminal.emptyTitle': 'No terminal sessions',
        'terminal.emptyHint': 'Use + or “New terminal” to create one.',
        'slash.title': 'Slash command button',
        'slash.description': 'Add a / button right after + in the composer to open the command menu, for example /compact.',
        'slash.button': 'Slash commands',
        'pin.title': 'Pin the active message',
        'pin.description': 'Show the current turn message as a one-line bar at the top of Chat while the AI is working and the original message is out of view.',
        'manual.locked': 'Manual sorting is unavailable while this option is on.',
      },
      ru: {
        'sound.title': 'Звуковые сигналы',
        'sound.description': 'Мягкий сигнал при завершении хода и более настойчивый — когда ждут подтверждения, проверки плана или ответа.',
        'frame.title': 'Рамка управления',
        'frame.description': 'Показывать рамку вокруг экранов, пока агент управляет ПК.',
        'frame.thickness': 'Толщина',
        'frame.color': 'Цвет',
        'frame.enable': 'Включить',
        'frame.warning': 'Предупредить за',
        'frame.secondsUnit': 'с',
        'frame.preview': 'Показать пример',
        'autoWorkspaces.title': 'Автосортировка рабочих пространств',
        'autoWorkspaces.description': 'Поднимать пространство с самой новой сессией наверх.',
        'autoSessions.title': 'Автосортировка сессий',
        'autoSessions.description': 'Сортировать сессии внутри пространства от самой недавней к самой старой.',
        'workspaceSearch.title': 'Поиск по рабочим пространствам',
        'workspaceSearch.description': 'Показывать подходящие пространства над результатами поиска сессий; клик открывает пространство в боковой панели.',
        'workspaceSearch.heading': 'Рабочие пространства',
        'workspaceSearch.meta': 'Сессий: {count} · {path}',
        'workspaceSearch.open': 'Открыть пространство {name}',
        'mcp.title': 'MCP-серверы',
        'mcp.description': 'Все MCP-серверы профиля с текущим состоянием подключения и доступными инструментами.',
        'mcp.refresh': 'Обновить',
        'mcp.refreshing': 'Обновление…',
        'mcp.loading': 'Загрузка MCP-серверов…',
        'mcp.loadFailed': 'Не удалось загрузить MCP-серверы.',
        'mcp.stale': 'Не удалось обновить — показан последний загруженный список.',
        'mcp.retry': 'Повторить',
        'mcp.emptyTitle': 'MCP-серверов нет',
        'mcp.emptyDescription': 'Добавьте MCP-сервер в разделе «Плагины → Коннекторы» — он появится здесь автоматически.',
        'mcp.listLabel': 'MCP-серверы',
        'mcp.searchPlaceholder': 'Фильтр по имени или адресу',
        'mcp.searchLabel': 'Фильтр MCP-серверов',
        'mcp.noMatches': 'Нет MCP-серверов, подходящих под фильтр.',
        'mcp.summary.total': 'Всего: {count}',
        'mcp.summary.connected': 'Работает: {count}',
        'mcp.summary.attention': 'Проблема: {count}',
        'mcp.summary.disabled': 'Выключено: {count}',
        'mcp.tools': 'Инструменты: {count}',
        'mcp.source.manager': 'Менеджер MCP',
        'mcp.source.client': 'Плагин',
        'mcp.transport.http': 'HTTP',
        'mcp.transport.stdio': 'stdio',
        'mcp.transport.unknown': 'MCP',
        'mcp.state.connected': 'Подключён',
        'mcp.state.running': 'Работает',
        'mcp.state.connecting': 'Подключение…',
        'mcp.state.reconnecting': 'Переподключение…',
        'mcp.state.waitingCredentials': 'Нужны учётные данные',
        'mcp.state.waitingAuthorization': 'Нужен вход',
        'mcp.state.failed': 'Ошибка',
        'mcp.state.disabled': 'Отключён',
        'mcp.state.closed': 'Закрыт',
        'mcp.state.unknown': 'Неизвестно',
        'mcp.attempt': 'Попытка {count}',
        'mcp.error.cleanup': 'Очистка подключения не завершена — перезапустите DSH.',
        'mcp.error.unknown': 'Сервер не запустился.',
        'mcp.connectionUnknown': 'Плагин этого сервера не сообщает состояние подключения.',
        'mcp.toggle.label': 'Включить или выключить {name}',
        'mcp.toggle.controlled': 'Сервер управляется плагином; отдельно включить или выключить его нельзя.',
        'mcp.toggle.failed': 'Не удалось переключить {name}.',
        'mcp.toggle.notFound': 'Сервер «{name}» больше не в списке. Если он ещё существует, он появится после обновления.',
        'mcp.toggle.notToggleable': 'Сервер «{name}» нельзя переключить здесь.',
        'mcp.toggle.unavailable': 'Переключение MCP-серверов недоступно в этой конфигурации.',
        'mcp.toggle.restartRequired': '{name}: переключатель сохранён; изменение вступит в силу после перезапуска DSH.',
        'mcp.toggle.overridden': 'Состояние сервера «{name}» задано другим слоем конфигурации.',
        'mcp.confirm.title': 'Запустить локальную команду?',
        'mcp.confirm.body': 'После включения DSH запустит «{command}» на этом компьютере с вашими правами пользователя, вне песочницы. Включайте только доверенные команды.',
        'mcp.confirm.acknowledge': 'Я понимаю, что команда выполняется с моими правами',
        'mcp.confirm.cancel': 'Отмена',
        'mcp.confirm.enable': 'Включить и запустить',
        'git.title': 'Git',
        'git.settings.title': 'Действия Git',
        'git.settings.description': 'Показывать кнопку действий Git вверху окна чата. Главная кнопка запускает действие по умолчанию, стрелка открывает все действия. Простые действия выполняются сразу как Git-команды; для Commit и Commit + Push агент пишет сообщение, а затем Host сам выполняет Git без разрешения оболочки. Здесь можно включить или выключить ненужные действия.',
        'git.settings.hint': 'Действие по умолчанию выбирается радиокнопкой в меню кнопки.',
        'git.action.init': 'Init',
        'git.action.commit': 'Commit',
        'git.action.commitPush': 'Commit + Push',
        'git.action.push': 'Push',
        'git.action.newBranch': 'New branch',
        'git.action.fetch': 'Fetch',
        'git.action.pull': 'Pull',
        'git.action.tagPlus': 'Tag ++',
        'git.action.switch': 'Switch',
        'git.desc.init': 'Инициализировать Git-репозиторий в текущем рабочем пространстве.',
        'git.desc.commit': 'Попросить агента написать сообщение коммита; коммит создаст Host.',
        'git.desc.commitPush': 'Попросить агента написать сообщение; Host создаст коммит и отправит текущую ветку в origin.',
        'git.desc.push': 'Отправить существующие коммиты, когда коммитить нечего.',
        'git.desc.newBranch': 'Создать новую ветку и переключиться на неё.',
        'git.desc.fetch': 'Получить обновления из remote.',
        'git.desc.pull': 'Влить обновления из upstream текущей ветки.',
        'git.desc.tagPlus': 'Найти последний тег, увеличить его и поставить на HEAD.',
        'git.desc.switch': 'Переключиться на локальную ветку или ветку из origin.',
        'git.menu': 'Действия Git',
        'git.openMenu': 'Открыть действия Git',
        'git.makeDefault': 'Сделать «{action}» действием по умолчанию',
        'git.branchValue': 'Ветка: {name}',
        'git.detached': 'Отсоединённый HEAD',
        'git.loading': 'Чтение состояния Git…',
        'git.statusError': 'Не удалось прочитать состояние Git',
        'git.notRepo': 'В этой папке нет Git-репозитория',
        'git.clean': 'Незакоммиченных изменений нет',
        'git.dirty': 'Есть незакоммиченные изменения',
        'git.unpushed': 'Есть коммиты, которых нет в origin',
        'git.dirtyCount': 'Незакоммиченные изменения: {count}',
        'git.unpushedCount': 'Не отправлено в origin: {count}',
        'git.branchMenu': 'Переключить ветку',
        'git.branchLoading': 'Загрузка веток…',
        'git.branchError': 'Не удалось загрузить ветки',
        'git.branchEmpty': 'Нет веток для переключения',
        'git.branchCurrent': 'Текущая',
        'git.branchLocal': 'есть локальная',
        'git.branchLocalHint': 'Локальная ветка с таким именем уже есть — выберите её в списке.',
        'git.branchOrigin': 'origin',
        'git.back': 'Назад',
        'git.newBranchTitle': 'Новая ветка',
        'git.newBranchPlaceholder': 'Имя ветки',
        'git.newBranchCreate': 'Создать',
        'git.newBranchCreating': 'Создаём…',
        'git.newBranchRequired': 'Введите имя ветки',
        'git.retry': 'Повторить',
        'git.sendError': 'Не удалось отправить действие: {message}',
        'git.actionDone': 'Готово: {action}',
        'git.actionDoneDetail': '{action}: {detail}',
        'git.actionFailed': 'Не удалось выполнить {action}: {message}',
        'git.running': 'Выполняется {action}…',
        'git.conversationUnavailable': 'Текущий диалог ещё не готов',
        'git.prompt.base': 'Действие Git запущено кнопкой в окне чата Harness. Просмотри все незакоммиченные изменения, подготовь краткое и точное сообщение коммита и заверши действие вызовом инструмента git_commit с этим сообщением. Не запускай git add, git commit или git push через оболочку: git_commit сам добавит изменения, создаст коммит и выполнит push на Host без запроса разрешения. Не задавай мне уточняющих вопросов и в конце коротко сообщи результат. Не удаляй незакоммиченные изменения, не переписывай опубликованную историю и не делай force-push.',
        'git.prompt.commit': 'Действие: Commit. Вызови git_commit с подготовленным сообщением и push: false. Push не выполняй. Если коммитить нечего, инструмент сообщит об этом — остановись.',
        'git.prompt.commitPush': 'Действие: Commit + Push. Вызови git_commit с подготовленным сообщением и push: true. Инструмент добавит все изменения, создаст коммит и отправит текущую ветку в origin, при необходимости задав upstream. Если коммитить нечего, он отправит только существующие коммиты. Не делай force-push.',
        'details.title': 'Детали',
        'details.settings.description': 'Компактная сводка об инструкциях, модели, состоянии Git, инструментах и ходе текущей сессии. Читает уже сохранённые данные сессии, без обращения к модели.',
        'details.settings.enable': 'Показывать вкладку «Детали»',
        'details.hostData': 'Журнал сессии',
        'details.updated': 'Обновлено {time}',
        'details.refreshing': 'Обновление…',
        'details.refresh': 'Обновить',
        'details.stale': 'Показаны предыдущие данные.',
        'details.block.session': 'Сессия',
        'details.block.sessionDesc': 'Модель, пресет, права и состояние.',
        'details.block.instructions': 'Установки и требования',
        'details.block.instructionsDesc': 'Файлы инструкций, правила и фразы-требования из сообщений.',
        'details.block.goal': 'Цель и план',
        'details.block.goalDesc': 'Активная цель, план-режим и задачи.',
        'details.block.location': 'Расположение и Git',
        'details.block.locationDesc': 'Рабочая папка, хост выполнения и состояние Git.',
        'details.block.tools': 'Инструменты и навыки',
        'details.block.toolsDesc': 'MCP-серверы, навыки, доступные пользователю, и вызовы инструментов.',
        'details.block.progress': 'Ход сессии',
        'details.block.progressDesc': 'Ходы, шаги, время, токены, контекст и компактизации.',
        'details.label.model': 'Модель',
        'details.label.preset': 'Пресет',
        'details.label.permissions': 'Права',
        'details.label.origin': 'Источник',
        'details.label.location': 'Папка',
        'details.label.host': 'Хост',
        'details.label.git': 'Git',
        'details.label.goal': 'Цель',
        'details.label.plan': 'План',
        'details.label.todos': 'Задачи',
        'details.label.skills': 'Навыки пользователя',
        'details.label.mcp': 'MCP',
        'details.label.toolCalls': 'Вызовы инструментов',
        'details.label.turnsSteps': 'Ходы / шаги',
        'details.label.time': 'Время',
        'details.label.tokens': 'Токены',
        'details.label.context': 'Контекст',
        'details.label.compactions': 'Компактизации',
        'details.session.untitled': 'Сессия без названия',
        'details.status.running': 'выполняется',
        'details.status.ready': 'готова',
        'details.status.blank': 'пустая',
        'details.status.loading': 'загружается',
        'details.status.error': 'ошибка',
        'details.origin.subagent': 'субагент',
        'details.origin.side': 'боковая',
        'details.origin.rewind': 'откат',
        'details.goal.active': 'активна',
        'details.goal.paused': 'пауза',
        'details.goal.blocked': 'заблокирована',
        'details.goal.complete': 'завершена',
        'details.plan.on': 'вкл',
        'details.plan.pending': 'ожидает',
        'details.todo.completed': 'готово',
        'details.todo.in_progress': 'в работе',
        'details.todo.pending': 'ожидает',
        'details.todos.progress': 'выполнено {done}/{total}',
        'details.scope.user': 'пользователь',
        'details.scope.project': 'проект',
        'details.instructions.files': 'Файлов: {count}',
        'details.instructions.rules': 'Правил: {count}',
        'details.instructions.found': 'Найдено: {count}',
        'details.instructions.empty': 'Инструкции не найдены',
        'details.instructions.fromMessages': 'Из сообщений (авто)',
        'details.instructions.fromMessagesHint': 'Точные фразы, найденные по ключевым словам в ваших сообщениях; без ИИ-пересказа.',
        'details.instructions.truncated': 'Показаны {shown} из {total}',
        'details.instructions.requirementsTruncated': 'Показаны последние {shown} из {total}',
        'details.instructions.filesTruncated': 'Показаны первые {shown} из {total} файлов',
        'details.more': 'Ещё: {count}',
        'details.less': 'Свернуть',
        'details.loading': 'Загрузка…',
        'details.error': 'Не удалось прочитать журнал сессии',
        'details.retry': 'Повторить',
        'details.git.clean': 'чисто',
        'details.git.dirty': 'изменений: {count}',
        'details.tools.mcpValue': '{enabled} из {total} включено',
        'details.tools.mcpError': 'MCP недоступен',
        'details.tools.disabled': 'выкл',
        'details.tools.skillsTruncated': 'Показаны первые {shown} из {total} навыков',
        'details.tools.toolNamesTruncated': 'Показаны первые {shown} из {total} инструментов',
        'details.tokens.breakdown': 'вход {input} · кэш {cache} · выход {output}',
        'details.time.model': 'модель',
        'details.time.tools': 'инструменты',
        'details.time.second': 'с',
        'details.time.minute': 'м',
        'details.time.hour': 'ч',
        'details.context.system': 'система',
        'details.context.tools': 'инструменты',
        'details.context.messages': 'сообщения',
        'terminal.title': 'Терминал',
        'terminal.settings.description': 'Интерактивная консоль операционной системы в рабочей папке текущей сессии. Команды выполняются с правами вашего пользователя, вне песочницы агента.',
        'terminal.settings.enable': 'Показывать вкладку «Терминал»',
        'terminal.loadingScreen': 'Загрузка экрана терминала…',
        'terminal.loadFailed': 'Не удалось загрузить экран терминала: {message}',
        'terminal.retryLoad': 'Повторить',
        'terminal.loading': 'Чтение окружения терминала…',
        'terminal.creating': 'Запуск терминала…',
        'terminal.connecting': 'Подключение…',
        'terminal.disconnected': 'Соединение разорвано.',
        'terminal.reconnect': 'Переподключиться',
        'terminal.retry': 'Повторить',
        'terminal.readonly': 'Терминал доступен только для чтения, пока вводом управляет другая вкладка.',
        'terminal.control': 'Перехватить ввод',
        'terminal.closed': 'Терминал закрыт.',
        'terminal.exited': 'Процесс завершён ({code})',
        'terminal.failed': 'Ошибка терминала: {message}',
        'terminal.unavailable': 'Терминал недоступен',
        'terminal.new': 'Новый терминал',
        'terminal.missing': 'Этого терминала больше нет. Запустите новый терминал.',
        'terminal.issue.inputFull': 'Буфер ввода заполнен. Переподключитесь и повторите попытку.',
        'terminal.issue.attachmentEnded': 'Соединение с терминалом завершено. Переподключитесь, чтобы продолжить.',
        'terminal.issue.invalidOutput': 'Не удалось получить экран терминала. Переподключитесь для восстановления.',
        'terminal.issue.terminalLimit': 'Достигнут предел числа терминалов. Закройте неиспользуемые терминалы и повторите попытку.',
        'terminal.tabsLabel': 'Сессии терминала',
        'terminal.sessionTab': 'Сессия {number}',
        'terminal.newTab': 'Новая вкладка терминала',
        'terminal.closeTab': 'Закрыть вкладку «{title}»',
        'terminal.fontDecrease': 'Уменьшить шрифт терминала',
        'terminal.fontIncrease': 'Увеличить шрифт терминала',
        'terminal.fontSize': 'Размер шрифта терминала',
        'terminal.fontSizeValue': '{size} px',
        'terminal.emptyTitle': 'Нет открытых сессий терминала',
        'terminal.emptyHint': 'Нажмите «+» или «Новый терминал», чтобы создать сессию.',
        'slash.title': 'Кнопка команд /',
        'slash.description': 'Добавляет кнопку «/» сразу после «+» в поле ввода: открывает меню команд, например /compact.',
        'slash.button': 'Команды /',
        'pin.title': 'Закреплять текущее сообщение',
        'pin.description': 'Показывать сообщение текущего хода одной строкой вверху чата, пока ИИ работает и исходное сообщение не видно.',
        'manual.locked': 'Пока включено, ручная сортировка недоступна.',
      },
      zh: {
        'sound.title': '声音提示',
        'sound.description': '回合结束时播放提示音；等待确认、审阅计划或回答问题时播放更明显的提示音。',
        'frame.title': '控制边框',
        'frame.description': '代理操作电脑时在屏幕周围显示边框。',
        'frame.thickness': '粗细',
        'frame.color': '颜色',
        'frame.enable': '启用',
        'frame.warning': '提前',
        'frame.secondsUnit': '秒',
        'frame.preview': '显示示例',
        'autoWorkspaces.title': '自动排序工作空间',
        'autoWorkspaces.description': '将最近有会话使用的工作空间移到最前。',
        'autoSessions.title': '自动排序会话',
        'autoSessions.description': '每个工作空间内的会话按最近使用到最早使用排序。',
        'workspaceSearch.title': '搜索工作空间',
        'workspaceSearch.description': '在会话搜索结果上方显示匹配的工作空间；点击即可在侧边栏中定位。',
        'workspaceSearch.heading': '工作空间',
        'workspaceSearch.meta': '会话 {count} · {path}',
        'workspaceSearch.open': '打开工作空间 {name}',
        'mcp.title': 'MCP 服务器',
        'mcp.description': '此配置中的所有 MCP 服务器，以及实时连接状态和可用工具。',
        'mcp.refresh': '刷新',
        'mcp.refreshing': '正在刷新…',
        'mcp.loading': '正在加载 MCP 服务器…',
        'mcp.loadFailed': '无法加载 MCP 服务器。',
        'mcp.stale': '无法刷新——显示上次加载的列表。',
        'mcp.retry': '重试',
        'mcp.emptyTitle': '没有 MCP 服务器',
        'mcp.emptyDescription': '在“插件 → 连接器”中添加 MCP 服务器，它会自动显示在这里。',
        'mcp.listLabel': 'MCP 服务器',
        'mcp.searchPlaceholder': '按名称或地址筛选',
        'mcp.searchLabel': '筛选 MCP 服务器',
        'mcp.noMatches': '没有符合筛选条件的 MCP 服务器。',
        'mcp.summary.total': '总计：{count}',
        'mcp.summary.connected': '运行中：{count}',
        'mcp.summary.attention': '问题：{count}',
        'mcp.summary.disabled': '已停用：{count}',
        'mcp.tools': '工具：{count}',
        'mcp.source.manager': 'MCP 管理器',
        'mcp.source.client': '插件',
        'mcp.transport.http': 'HTTP',
        'mcp.transport.stdio': 'stdio',
        'mcp.transport.unknown': 'MCP',
        'mcp.state.connected': '已连接',
        'mcp.state.running': '运行中',
        'mcp.state.connecting': '连接中',
        'mcp.state.reconnecting': '正在重连',
        'mcp.state.waitingCredentials': '需要凭据',
        'mcp.state.waitingAuthorization': '需要登录',
        'mcp.state.failed': '失败',
        'mcp.state.disabled': '已停用',
        'mcp.state.closed': '已关闭',
        'mcp.state.unknown': '未知',
        'mcp.attempt': '第 {count} 次尝试',
        'mcp.error.cleanup': '连接清理未完成——请重启 DSH。',
        'mcp.error.unknown': '服务器未启动。',
        'mcp.connectionUnknown': '此服务器插件不提供实时连接状态。',
        'mcp.toggle.label': '启用或停用 {name}',
        'mcp.toggle.controlled': '此服务器由插件控制，无法单独开启或关闭。',
        'mcp.toggle.failed': '无法切换 {name}。',
        'mcp.toggle.notFound': '服务器 {name} 已不在列表中。如果仍然存在，刷新后会重新出现。',
        'mcp.toggle.notToggleable': '无法在此切换服务器 {name}。',
        'mcp.toggle.unavailable': '此配置中无法切换 MCP 服务器。',
        'mcp.toggle.restartRequired': '{name}：切换已保存，将在 DSH 重启后生效。',
        'mcp.toggle.overridden': '{name} 的启停由其他配置层决定。',
        'mcp.confirm.title': '运行本地命令？',
        'mcp.confirm.body': '启用后，DSH 会以你的用户权限在本机运行“{command}”，不经过沙箱。只启用你信任的命令。',
        'mcp.confirm.acknowledge': '我了解这个命令会以我的权限运行',
        'mcp.confirm.cancel': '取消',
        'mcp.confirm.enable': '启用并运行',
        'git.title': 'Git',
        'git.settings.title': 'Git 操作',
        'git.settings.description': '在聊天顶部显示 Git 操作按钮。主按钮执行默认操作，箭头打开全部操作。简单操作会立即作为 Git 命令执行；Commit 和 Commit + Push 由代理编写提交信息，随后 Host 直接执行 Git，无需 shell 审批。可在此启用或停用不需要的操作。',
        'git.settings.hint': '在按钮菜单中用单选按钮选择默认操作。',
        'git.action.init': 'Init',
        'git.action.commit': 'Commit',
        'git.action.commitPush': 'Commit + Push',
        'git.action.push': 'Push',
        'git.action.newBranch': 'New branch',
        'git.action.fetch': 'Fetch',
        'git.action.pull': 'Pull',
        'git.action.tagPlus': 'Tag ++',
        'git.action.switch': 'Switch',
        'git.desc.init': '在当前工作区初始化 Git 仓库。',
        'git.desc.commit': '让代理编写提交信息，由 Host 创建提交。',
        'git.desc.commitPush': '让代理编写提交信息，由 Host 提交并把当前分支推送到 origin。',
        'git.desc.push': '没有可提交内容时推送已有提交。',
        'git.desc.newBranch': '创建并切换到新分支。',
        'git.desc.fetch': '从远程获取更新。',
        'git.desc.pull': '从 upstream 拉取当前分支。',
        'git.desc.tagPlus': '找到最新标签、递增版本并为 HEAD 打标签。',
        'git.desc.switch': '选择本地分支或 origin 分支进行切换。',
        'git.menu': 'Git 操作',
        'git.openMenu': '打开 Git 操作',
        'git.makeDefault': '将“{action}”设为默认操作',
        'git.branchValue': '分支：{name}',
        'git.detached': '分离的 HEAD',
        'git.loading': '正在读取 Git 状态…',
        'git.statusError': '无法读取 Git 状态',
        'git.notRepo': '此文件夹中没有 Git 仓库',
        'git.clean': '没有未提交的更改',
        'git.dirty': '有未提交的更改',
        'git.unpushed': '有尚未推送到 origin 的提交',
        'git.dirtyCount': '未提交的更改：{count}',
        'git.unpushedCount': '未推送到 origin：{count}',
        'git.branchMenu': '切换分支',
        'git.branchLoading': '正在加载分支…',
        'git.branchError': '无法加载分支',
        'git.branchEmpty': '没有可切换的分支',
        'git.branchCurrent': '当前',
        'git.branchLocal': '本地存在',
        'git.branchLocalHint': '已存在同名本地分支，请改为选择本地分支。',
        'git.branchOrigin': 'origin',
        'git.back': '返回',
        'git.newBranchTitle': '新分支',
        'git.newBranchPlaceholder': '分支名称',
        'git.newBranchCreate': '创建',
        'git.newBranchCreating': '正在创建…',
        'git.newBranchRequired': '请输入分支名称',
        'git.retry': '重试',
        'git.sendError': '无法发送操作：{message}',
        'git.actionDone': '{action} 已完成',
        'git.actionDoneDetail': '{action}：{detail}',
        'git.actionFailed': '无法执行 {action}：{message}',
        'git.running': '正在执行 {action}…',
        'git.conversationUnavailable': '当前对话尚未就绪',
        'git.prompt.base': '这是从 Harness 聊天窗口的工具栏发起的 Git 操作。请检查所有未提交的更改，准备一条简洁准确的提交信息，然后调用 git_commit 工具并传入该信息以完成操作。不要通过 shell 运行 git add、git commit 或 git push：git_commit 会在 Host 上暂存、提交并推送，不会触发审批。不要向我询问细节，并在最后简要说明结果。不要丢弃未提交的更改、改写已发布的历史或强制推送。',
        'git.prompt.commit': '操作：Commit。调用 git_commit 并传入准备的信息和 push: false。不要 push。如果没有可提交的内容，工具会报告，此时请停止。',
        'git.prompt.commitPush': '操作：Commit + Push。调用 git_commit 并传入准备的信息和 push: true。工具会暂存所有更改、创建提交，并把当前分支推送到 origin，必要时设置 upstream。如果没有可提交的内容，只推送已有提交。不要强制推送。',
        'details.title': '详情',
        'details.settings.description': '当前会话的指令、模型、Git 状态、工具和进度的紧凑摘要。直接读取已保存的会话数据，不调用模型。',
        'details.settings.enable': '显示“详情”标签页',
        'details.hostData': '会话日志',
        'details.updated': '更新于 {time}',
        'details.refreshing': '正在刷新…',
        'details.refresh': '刷新',
        'details.stale': '显示上次读取的数据。',
        'details.block.session': '会话',
        'details.block.sessionDesc': '模型、预设、权限和状态。',
        'details.block.instructions': '指令与要求',
        'details.block.instructionsDesc': '指令文件、规则以及消息中的要求语句。',
        'details.block.goal': '目标与计划',
        'details.block.goalDesc': '当前目标、计划模式和任务。',
        'details.block.location': '位置与 Git',
        'details.block.locationDesc': '工作文件夹、执行主机和 Git 状态。',
        'details.block.tools': '工具与技能',
        'details.block.toolsDesc': 'MCP 服务器、用户可调用的技能和工具调用。',
        'details.block.progress': '会话进度',
        'details.block.progressDesc': '轮次、步骤、时间、令牌、上下文和压缩记录。',
        'details.label.model': '模型',
        'details.label.preset': '预设',
        'details.label.permissions': '权限',
        'details.label.origin': '来源',
        'details.label.location': '文件夹',
        'details.label.host': '主机',
        'details.label.git': 'Git',
        'details.label.goal': '目标',
        'details.label.plan': '计划',
        'details.label.todos': '任务',
        'details.label.skills': '用户技能',
        'details.label.mcp': 'MCP',
        'details.label.toolCalls': '工具调用',
        'details.label.turnsSteps': '轮次 / 步骤',
        'details.label.time': '时间',
        'details.label.tokens': '令牌',
        'details.label.context': '上下文',
        'details.label.compactions': '压缩',
        'details.session.untitled': '未命名会话',
        'details.status.running': '运行中',
        'details.status.ready': '就绪',
        'details.status.blank': '空白',
        'details.status.loading': '加载中',
        'details.status.error': '错误',
        'details.origin.subagent': '子代理',
        'details.origin.side': '侧边',
        'details.origin.rewind': '回退',
        'details.goal.active': '进行中',
        'details.goal.paused': '已暂停',
        'details.goal.blocked': '已阻塞',
        'details.goal.complete': '已完成',
        'details.plan.on': '开',
        'details.plan.pending': '等待中',
        'details.todo.completed': '已完成',
        'details.todo.in_progress': '进行中',
        'details.todo.pending': '待处理',
        'details.todos.progress': '已完成 {done}/{total}',
        'details.scope.user': '用户',
        'details.scope.project': '项目',
        'details.instructions.files': '文件：{count}',
        'details.instructions.rules': '规则：{count}',
        'details.instructions.found': '找到：{count}',
        'details.instructions.empty': '未找到指令',
        'details.instructions.fromMessages': '来自消息（自动）',
        'details.instructions.fromMessagesHint': '根据关键词从消息中选出的原文，不使用 AI 摘要。',
        'details.instructions.truncated': '显示 {shown}/{total} 条',
        'details.instructions.requirementsTruncated': '仅显示最新的 {shown}/{total} 条',
        'details.instructions.filesTruncated': '仅显示前 {shown}/{total} 个文件',
        'details.more': '更多：{count}',
        'details.less': '收起',
        'details.loading': '加载中…',
        'details.error': '无法读取会话日志',
        'details.retry': '重试',
        'details.git.clean': '干净',
        'details.git.dirty': '更改：{count}',
        'details.tools.mcpValue': '已启用 {enabled}/{total}',
        'details.tools.mcpError': 'MCP 不可用',
        'details.tools.disabled': '关闭',
        'details.tools.skillsTruncated': '仅显示前 {shown}/{total} 个技能',
        'details.tools.toolNamesTruncated': '仅显示前 {shown}/{total} 个工具名称',
        'details.tokens.breakdown': '输入 {input} · 缓存 {cache} · 输出 {output}',
        'details.time.model': '模型',
        'details.time.tools': '工具',
        'details.time.second': '秒',
        'details.time.minute': '分',
        'details.time.hour': '时',
        'details.context.system': '系统',
        'details.context.tools': '工具',
        'details.context.messages': '消息',
        'terminal.title': '终端',
        'terminal.settings.description': '在当前会话的工作空间中打开交互式操作系统终端。命令以您的用户权限运行，不受代理沙箱限制。',
        'terminal.settings.enable': '显示“终端”标签页',
        'terminal.loadingScreen': '正在加载终端屏幕…',
        'terminal.loadFailed': '无法加载终端屏幕：{message}',
        'terminal.retryLoad': '重试',
        'terminal.loading': '正在读取终端环境…',
        'terminal.creating': '正在启动终端…',
        'terminal.connecting': '正在连接…',
        'terminal.disconnected': '连接已断开。',
        'terminal.reconnect': '重新连接',
        'terminal.retry': '重试',
        'terminal.readonly': '另一个标签页拥有输入控制，此终端当前只读。',
        'terminal.control': '接管控制',
        'terminal.closed': '终端已关闭。',
        'terminal.exited': '进程已退出（{code}）',
        'terminal.failed': '终端错误：{message}',
        'terminal.unavailable': '终端不可用',
        'terminal.new': '新建终端',
        'terminal.missing': '此终端已不存在。请新建终端。',
        'terminal.issue.inputFull': '输入缓冲区已满。请重新连接后重试。',
        'terminal.issue.attachmentEnded': '终端连接已结束。请重新连接以继续。',
        'terminal.issue.invalidOutput': '无法接收终端屏幕。请重新连接以恢复。',
        'terminal.issue.terminalLimit': '终端数量已达上限。请关闭不用的终端后重试。',
        'terminal.tabsLabel': '终端会话',
        'terminal.sessionTab': '会话 {number}',
        'terminal.newTab': '新建终端会话标签页',
        'terminal.closeTab': '关闭标签页“{title}”',
        'terminal.fontDecrease': '减小终端字号',
        'terminal.fontIncrease': '增大终端字号',
        'terminal.fontSize': '终端字号',
        'terminal.fontSizeValue': '{size} px',
        'terminal.emptyTitle': '没有打开的终端会话',
        'terminal.emptyHint': '点击“+”或“新建终端”来创建会话。',
        'slash.title': '斜杠命令按钮',
        'slash.description': '在输入框的“+”后添加“/”按钮，用于打开斜杠命令菜单，例如 /compact。',
        'slash.button': '斜杠命令',
        'pin.title': '固定正在处理的消息',
        'pin.description': '当 AI 正在处理且原始消息不在视野内时，在聊天顶部以单行显示当前回合的消息。',
        'manual.locked': '开启后无法手动排序。',
      },
    }

    /** Best-effort React access; the shell always seeds the baseline module. */
    let React
    try {
      React = require('react')
    } catch {
      React = undefined
    }

    /** Best-effort shared switch and risk dialog; the page falls back to plain controls. */
    let Switch
    let RiskConfirmation
    for (const moduleId of ['@deepseek-ai/dsh-client-ui-primitives/client', '@deepseek-ai/dsh-client-ui-primitives']) {
      if (Switch !== undefined && RiskConfirmation !== undefined) break
      try {
        const primitives = require(moduleId)
        if (Switch === undefined) Switch = primitives?.Switch
        if (RiskConfirmation === undefined) RiskConfirmation = primitives?.RiskConfirmation
      } catch {
        // The next module id may be the one this browser exposes.
      }
    }

    /**
     * Read the persisted switch values.
     * @returns all switches, on unless explicitly turned off.
     */
    function readSettings() {
      const fallback = {
        soundCues: true,
        controlFrame: true,
        frameThickness: DEFAULT_FRAME_THICKNESS,
        frameColor: DEFAULT_FRAME_COLOR,
        frameWarningSeconds: DEFAULT_FRAME_WARNING_SECONDS,
        autoWorkspaces: true,
        autoSessions: true,
        workspaceSearch: true,
        gitCommands: normalizeGitCommands(),
        gitDefault: DEFAULT_GIT_ACTION,
        sessionDetails: true,
        sessionDetailsBlocks: normalizeSessionDetailsBlocks(),
        terminalTab: true,
        terminalFontSize: DEFAULT_TERMINAL_FONT_SIZE,
        slashCommands: true,
        pinCurrentMessage: true,
      }
      try {
        const raw = localStorage.getItem(SETTINGS_KEY)
        if (raw === null || raw === '') return fallback
        const parsed = JSON.parse(raw)
        const gitCommands = normalizeGitCommands(parsed?.gitCommands)
        const sessionDetailsBlocks = normalizeSessionDetailsBlocks(parsed?.sessionDetailsBlocks)
        return {
          soundCues: parsed?.soundCues !== false,
          controlFrame: parsed?.controlFrame !== false,
          frameThickness: frameThicknessOf(parsed?.frameThickness),
          frameColor: frameColorOf(parsed?.frameColor),
          frameWarningSeconds: frameWarningSecondsOf(parsed?.frameWarningSeconds),
          autoWorkspaces: parsed?.autoWorkspaces !== false,
          autoSessions: parsed?.autoSessions !== false,
          workspaceSearch: parsed?.workspaceSearch !== false,
          gitCommands,
          gitDefault: normalizeGitDefault(parsed?.gitDefault, gitCommands),
          sessionDetails: parsed?.sessionDetails !== false,
          sessionDetailsBlocks,
          terminalTab: parsed?.terminalTab !== false,
          terminalFontSize: terminalFontSizeOf(parsed?.terminalFontSize),
          slashCommands: parsed?.slashCommands !== false,
          pinCurrentMessage: parsed?.pinCurrentMessage !== false,
        }
      } catch {
        return fallback
      }
    }

    /**
     * Small observable around the plugin switches. It owns the localStorage write,
     * notifies the running order rules immediately, and follows writes made in
     * another window of the same profile.
     * @returns the switch store.
     */
    function createSettingsStore() {
      let current = readSettings()
      const listeners = new Set()
      sendControlFrame(
        current.controlFrame,
        current.frameThickness,
        current.frameColor,
        current.frameWarningSeconds,
      )
      const syncTimer = setInterval(() => {
        sendControlFrame(
          current.controlFrame,
          current.frameThickness,
          current.frameColor,
          current.frameWarningSeconds,
        )
      }, 15_000)
      const notify = () => {
        for (const listener of [...listeners]) {
          try {
            listener()
          } catch {
            // One broken listener must not starve the others.
          }
        }
      }
      const onStorage = (event) => {
        if (event.key !== SETTINGS_KEY) return
        current = readSettings()
        notify()
      }
      if (typeof window !== 'undefined') {
        window.addEventListener('storage', onStorage)
      }
      return {
        get: () => current,
        subscribe(listener) {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        update(patch) {
          const next = { ...current, ...patch }
          if (patch.frameThickness !== undefined) next.frameThickness = frameThicknessOf(patch.frameThickness)
          if (patch.frameColor !== undefined) next.frameColor = frameColorOf(patch.frameColor)
          if (patch.frameWarningSeconds !== undefined) next.frameWarningSeconds = frameWarningSecondsOf(patch.frameWarningSeconds)
          if (patch.gitCommands !== undefined || patch.gitDefault !== undefined) {
            const commands = normalizeGitCommands(
              patch.gitCommands !== undefined ? patch.gitCommands : current.gitCommands,
            )
            next.gitCommands = commands
            next.gitDefault = normalizeGitDefault(
              patch.gitDefault !== undefined ? patch.gitDefault : current.gitDefault,
              commands,
            )
          }
          if (patch.sessionDetailsBlocks !== undefined) {
            next.sessionDetailsBlocks = normalizeSessionDetailsBlocks(patch.sessionDetailsBlocks)
          }
          if (patch.sessionDetails !== undefined) {
            next.sessionDetails = patch.sessionDetails !== false
          }
          if (patch.terminalTab !== undefined) {
            next.terminalTab = patch.terminalTab !== false
          }
          if (patch.terminalFontSize !== undefined) {
            next.terminalFontSize = terminalFontSizeOf(patch.terminalFontSize)
          }
          if (patch.slashCommands !== undefined) {
            next.slashCommands = patch.slashCommands !== false
          }
          if (patch.pinCurrentMessage !== undefined) {
            next.pinCurrentMessage = patch.pinCurrentMessage !== false
          }
          if (
            next.soundCues === current.soundCues
            && next.controlFrame === current.controlFrame
            && next.frameThickness === current.frameThickness
            && next.frameColor === current.frameColor
            && next.frameWarningSeconds === current.frameWarningSeconds
            && next.autoWorkspaces === current.autoWorkspaces
            && next.autoSessions === current.autoSessions
            && next.workspaceSearch === current.workspaceSearch
            && sameGitCommands(next.gitCommands, current.gitCommands)
            && next.gitDefault === current.gitDefault
            && next.sessionDetails === current.sessionDetails
            && sameSessionDetailsBlocks(next.sessionDetailsBlocks, current.sessionDetailsBlocks)
            && next.terminalTab === current.terminalTab
            && next.terminalFontSize === current.terminalFontSize
            && next.slashCommands === current.slashCommands
            && next.pinCurrentMessage === current.pinCurrentMessage
          ) return
          const previous = current
          current = next
          try {
            localStorage.setItem(SETTINGS_KEY, JSON.stringify(current))
          } catch {
            // A blocked storage write keeps the in-memory value for this page.
          }
          if (
            next.controlFrame !== previous.controlFrame
            || next.frameThickness !== previous.frameThickness
            || next.frameColor !== previous.frameColor
            || next.frameWarningSeconds !== previous.frameWarningSeconds
          ) {
            sendControlFrame(
              next.controlFrame,
              next.frameThickness,
              next.frameColor,
              next.frameWarningSeconds,
            )
          }
          notify()
        },
        dispose() {
          clearInterval(syncTimer)
          if (typeof window !== 'undefined') {
            window.removeEventListener('storage', onStorage)
          }
          listeners.clear()
        },
      }
    }

    /**
     * Parse a durable ISO instant.
     * @param value - ISO-8601 string.
     * @returns epoch milliseconds, or 0 when unreadable.
     */
    function parseInstant(value) {
      if (typeof value !== 'string' || value === '') return 0
      const stamp = Date.parse(value)
      return Number.isFinite(stamp) ? stamp : 0
    }

    /**
     * The newest activity a Workspace can claim. Archived Sessions and blank
     * drafts are treated as no longer in use; when no countable Session
     * remains, the Workspace's creation time stands in. `updatedAt` must never
     * be the fallback: reordering a Workspace updates that field, so using it
     * would feed the sorter its own moves.
     * @param workspace - one Workspace row.
     * @param sessions - `ctx.sessions.list` snapshot.
     * @param archived - registry-global archived Session ids.
     * @returns epoch milliseconds.
     */
    function workspaceRecency(workspace, sessions, archived) {
      let latest = 0
      const byId = sessions?.byId ?? {}
      for (const sessionId of workspace.sessionIds ?? []) {
        if (archived.has(sessionId)) continue
        const summary = byId[sessionId]
        if (summary === undefined || summary === null) continue
        if (summary.origin === 'subagent' || summary.blank === true) continue
        if (typeof summary.updatedAt === 'number' && summary.updatedAt > latest) latest = summary.updatedAt
      }
      if (latest > 0) return latest
      return parseInstant(workspace.createdAt)
    }

    /**
     * Sort Workspace rows by recency, newest first, with a stable tie-break.
     * @param workspaces - `ctx.workspaces.list` snapshot.
     * @param sessions - `ctx.sessions.list` snapshot.
     * @returns Workspace ids in display order.
     */
    function desiredWorkspaceOrder(workspaces, sessions) {
      const archived = new Set(workspaces.archivedSessionIds ?? [])
      const rank = new Map()
      for (const workspace of workspaces.items) {
        rank.set(workspace.workspaceId, workspaceRecency(workspace, sessions, archived))
      }
      return [...workspaces.items]
        .sort((left, right) => {
          const difference = (rank.get(right.workspaceId) ?? 0) - (rank.get(left.workspaceId) ?? 0)
          if (difference !== 0) return difference
          return left.workspaceId < right.workspaceId ? -1 : 1
        })
        .map(workspace => workspace.workspaceId)
    }

    /**
     * Keep the Host-durable Workspace order matching recency.
     * @param options.workspaces - Workspace Controller client service.
     * @param options.sessions - Session Controller client service.
     * @param options.settings - switch store.
     * @returns scheduler and cleanup.
     */
    function createWorkspaceSorter({ workspaces, sessions, settings }) {
      let timer = null
      let running = false
      let disposed = false
      let lastErrorAt = 0

      const schedule = () => {
        if (disposed || !settings.get().autoWorkspaces) return
        if (timer !== null) clearTimeout(timer)
        timer = setTimeout(() => {
          timer = null
          void run()
        }, ORDER_DEBOUNCE_MS)
      }

      const run = async () => {
        if (disposed || !settings.get().autoWorkspaces) return
        if (running) {
          schedule()
          return
        }
        running = true
        try {
          // Selection-sort through the Host mutation: move the first id that is
          // out of place before the id currently occupying its slot. Each call
          // installs the Host-confirmed order, so the next iteration reads a
          // fresh snapshot.
          const limit = 4 * Math.max(4, workspaces.list.getSnapshot().items.length)
          for (let step = 0; step < limit; step += 1) {
            if (disposed || !settings.get().autoWorkspaces) return
            const workspaceState = workspaces.list.getSnapshot()
            if (workspaceState.phase !== 'ready') return
            const desired = desiredWorkspaceOrder(workspaceState, sessions.list.getSnapshot())
            const current = workspaceState.items.map(workspace => workspace.workspaceId)
            if (desired.length !== current.length || current.length < 2) return
            let index = -1
            for (let position = 0; position < desired.length; position += 1) {
              if (current[position] !== desired[position]) {
                index = position
                break
              }
            }
            if (index === -1) return
            const moving = desired[index]
            const anchor = current[index]
            if (moving === undefined || anchor === undefined || moving === anchor) return
            await workspaces.insertBefore(moving, anchor)
          }
        } catch (error) {
          const now = Date.now()
          if (now - lastErrorAt > 60_000) {
            lastErrorAt = now
            console.warn('[harness-tweaks] workspace auto-sort failed:', error)
          }
        } finally {
          running = false
        }
      }

      const stopSessions = sessions.list.subscribe(schedule)
      const stopWorkspaces = workspaces.list.subscribe(schedule)
      schedule()

      return {
        schedule,
        dispose() {
          disposed = true
          if (timer !== null) clearTimeout(timer)
          timer = null
          try { stopSessions() } catch { /* already released */ }
          try { stopWorkspaces() } catch { /* already released */ }
        },
      }
    }

    /**
     * Force the sidebar's viewing store back to "Last updated" while the
     * Session switch is on. The store handle is the one the sidebar registers
     * on its `sidebar.workspaces` slot, so this is the same instance the rows
     * read; no DOM change is involved.
     * @param ctx - Client root context.
     * @param settings - switch store.
     * @returns cleanup.
     */
    function createSessionOrderGuard(ctx, settings) {
      let instance = null
      let stopView = null

      const enforce = () => {
        if (!settings.get().autoSessions || instance === null) return
        let snapshot
        try {
          snapshot = instance.getSnapshot()
        } catch {
          return
        }
        if (snapshot?.orderBy === 'updated') return
        try {
          instance.actions.setOrderBy('updated', {})
        } catch (error) {
          console.warn('[harness-tweaks] session order guard failed:', error)
        }
      }

      const attach = () => {
        let next = null
        try {
          for (const entry of ctx.slots.entries('sidebar.workspaces')) {
            const store = entry?.store
            if (store !== undefined && store !== null && typeof store.create === 'function') {
              next = store.create()
              break
            }
          }
        } catch {
          next = null
        }
        if (next === instance) {
          enforce()
          return
        }
        if (stopView !== null) {
          try { stopView() } catch { /* already released */ }
          stopView = null
        }
        instance = next
        if (instance !== null) {
          stopView = instance.subscribe(enforce)
          enforce()
        }
      }

      let stopSlots = null
      try {
        stopSlots = ctx.slots.subscribe('sidebar.workspaces', attach)
      } catch {
        stopSlots = null
      }
      attach()

      return () => {
        if (stopSlots !== null) {
          try { stopSlots() } catch { /* already released */ }
        }
        if (stopView !== null) {
          try { stopView() } catch { /* already released */ }
        }
      }
    }

    /**
     * Refuse row drags whose order the matching rule owns, and keep the
     * sidebar's manual order option out of the way while Session order is
     * automatic.
     * @param settings - switch store.
     * @returns cleanup.
     */
    function createManualSortBlocker(settings) {
      const blockDrag = (event) => {
        const target = event.target
        if (target === null || target === undefined || typeof target.closest !== 'function') return
        const row = target.closest('[data-row-key]')
        if (row === null) return
        const key = row.getAttribute('data-row-key') ?? ''
        const blocked = key.startsWith('workspace:')
          ? settings.get().autoWorkspaces
          : key.startsWith('session:')
            ? settings.get().autoSessions
            : false
        if (!blocked) return
        event.preventDefault()
        event.stopImmediatePropagation()
      }

      /** Hide the manual order choice on the view-options menu. */
      const hideManualOption = () => {
        if (!settings.get().autoSessions || typeof document === 'undefined') return
        const labelOf = node => (node.textContent ?? '').trim()
        for (const menu of document.querySelectorAll('[role="menu"]')) {
          const items = [...menu.querySelectorAll('[role="menuitemradio"], [role="menuitem"], [role="option"]')]
          if (!items.some(item => UPDATED_LABELS.has(labelOf(item)))) continue
          for (const item of items) {
            if (!MANUAL_LABELS.has(labelOf(item))) continue
            if (item.getAttribute('aria-disabled') === 'true') continue
            item.setAttribute('aria-disabled', 'true')
            item.style.display = 'none'
          }
        }
      }

      let pending = []
      const afterInteraction = () => {
        if (!settings.get().autoSessions) return
        for (const timer of pending) clearTimeout(timer)
        pending = [
          setTimeout(hideManualOption, 40),
          setTimeout(hideManualOption, 180),
        ]
      }

      window.addEventListener('dragstart', blockDrag, true)
      window.addEventListener('pointerdown', afterInteraction, true)
      window.addEventListener('keydown', afterInteraction, true)
      hideManualOption()

      return () => {
        window.removeEventListener('dragstart', blockDrag, true)
        window.removeEventListener('pointerdown', afterInteraction, true)
        window.removeEventListener('keydown', afterInteraction, true)
        for (const timer of pending) clearTimeout(timer)
        pending = []
      }
    }

    /**
     * Copy one published Session status map, keyed by plain session id strings.
     * @param source - `ctx.uiSession.sessionStatus`.
     * @returns a fresh map, empty before the first snapshot.
     */
    function readStatus(source) {
      const copy = new Map()
      let snapshot
      try {
        snapshot = source === undefined || source === null ? undefined : source.getSnapshot()
      } catch {
        return copy
      }
      if (snapshot === undefined || snapshot === null) return copy
      try {
        snapshot.forEach((status, id) => { copy.set(String(id), status) })
      } catch {
        // A malformed snapshot must never break the page.
      }
      return copy
    }

    /**
     * Build the audio graph once: every cue mixes through one gain and one
     * low-pass filter, so a single context serves the whole plugin lifetime.
     * @param AudioFactory - `window.AudioContext` or its webkit alias.
     * @returns the engine, or null when the page cannot create audio.
     */
    function createEngine(AudioFactory) {
      try {
        const audio = new AudioFactory({ latencyHint: 'interactive' })
        const master = audio.createGain()
        master.gain.value = MASTER_GAIN
        const lowpass = audio.createBiquadFilter()
        lowpass.type = 'lowpass'
        lowpass.frequency.value = LOWPASS_HZ
        lowpass.Q.value = LOWPASS_Q
        master.connect(lowpass)
        lowpass.connect(audio.destination)
        return { audio, master }
      } catch {
        return null
      }
    }

    /**
     * Schedule one oscillator with a soft attack and an exponential decay.
     * @param engine - audio engine.
     * @param frequency - oscillator frequency in hertz.
     * @param gain - peak linear gain.
     * @param wave - oscillator waveform.
     * @param attack - attack time in seconds.
     * @param at - absolute start time on the audio clock.
     * @param end - absolute end time on the audio clock.
     */
    function voice(engine, frequency, gain, wave, attack, at, end) {
      const { audio } = engine
      const oscillator = audio.createOscillator()
      oscillator.type = wave
      oscillator.frequency.setValueAtTime(frequency, at)
      const envelope = audio.createGain()
      envelope.gain.setValueAtTime(0.0001, at)
      envelope.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), at + attack)
      envelope.gain.exponentialRampToValueAtTime(0.0001, end)
      oscillator.connect(envelope)
      envelope.connect(engine.master)
      oscillator.start(at)
      oscillator.stop(end + 0.06)
    }

    /**
     * Schedule one note and its two soft partials.
     * @param engine - audio engine.
     * @param note - one entry of a cue table.
     * @param start - cue start time on the audio clock.
     */
    function scheduleNote(engine, note, start) {
      const at = start + note.at
      const end = at + note.duration
      voice(engine, note.freq, note.gain, note.wave, note.attack, at, end)
      voice(engine, note.freq * 2, note.gain * note.sparkle, 'sine', note.attack * 1.6, at, at + note.duration * 0.62)
      voice(engine, note.freq / 2, note.gain * note.sub, 'sine', note.attack * 2, at, at + note.duration * 0.9)
    }

    /**
     * Resume a suspended context (a browser may hold the first cue until a
     * gesture) and schedule the cue only once playback is actually running.
     * @param engine - audio engine.
     * @param notes - cue table to schedule.
     * @returns whether the cue was scheduled; a blocked or closed context
     * reports false so its caller does not spend the collision window on a
     * cue nobody heard.
     */
    async function play(engine, notes) {
      const { audio } = engine
      try {
        if (audio.state !== 'running') await audio.resume()
      } catch {
        // Blocked playback is not an error the page should report.
      }
      if (audio.state !== 'running') return false
      let start
      try {
        start = audio.currentTime + SCHEDULE_LEAD_S
      } catch {
        return false
      }
      for (const note of notes) {
        try {
          scheduleNote(engine, note, start)
        } catch {
          // One failed note must not cancel the rest of the cue.
        }
      }
      return true
    }

    /**
     * Read one observable source with React.
     * @param subscribe - subscription function.
     * @param getSnapshot - snapshot reader.
     * @returns the current snapshot.
     */
    function useSnapshot(subscribe, getSnapshot) {
      return React.useSyncExternalStore(subscribe, getSnapshot)
    }

    /**
     * Plain switch used when the shared primitive is not available.
     * @param props - checked value, accessible label, disabled state, title, and change callback.
     * @returns a button styled as a switch.
     */
    function FallbackSwitch({ checked, label, onChange, disabled, title }) {
      return React.createElement('button', {
        type: 'button',
        role: 'switch',
        'aria-checked': checked === true,
        'aria-label': label,
        title,
        disabled: disabled === true,
        onClick: () => { onChange(!checked) },
        style: {
          position: 'relative',
          width: 36,
          height: 20,
          flex: 'none',
          padding: 0,
          border: 'none',
          borderRadius: 10,
          cursor: disabled === true ? 'default' : 'pointer',
          opacity: disabled === true ? 0.55 : 1,
          background: checked ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-border-l2)',
          transition: 'background 120ms ease',
        },
      }, React.createElement('span', {
        style: {
          position: 'absolute',
          top: 2,
          left: checked ? 18 : 2,
          width: 16,
          height: 16,
          borderRadius: 8,
          background: '#fff',
          transition: 'left 120ms ease',
        },
      }))
    }

    /**
     * Build the plugin page: a short description followed by one switch per
     * behavior.
     * @param options.settings - switch store.
     * @returns the page component.
     */
    function createSettingsPage({ settings }) {
      const styles = {
        row: {
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 24,
          padding: '16px 0',
          borderBottom: '0.5px solid var(--dsw-alias-border-l2)',
        },
        title: { fontSize: 14, lineHeight: '20px' },
        description: { marginTop: 4, color: 'var(--dsw-alias-label-secondary)', fontSize: 12, lineHeight: '18px' },
        locked: { marginTop: 4, color: 'var(--dsw-alias-label-tertiary)', fontSize: 12, lineHeight: '18px' },
        frameGroup: {
          marginTop: 16,
          padding: '0 12px',
          border: '0.5px solid var(--dsw-alias-border-l2)',
          borderRadius: 8,
        },
        frameHeading: { paddingTop: 14, fontSize: 14, lineHeight: '20px', fontWeight: 500 },
        frameDescription: { marginTop: 4, color: 'var(--dsw-alias-label-secondary)', fontSize: 12, lineHeight: '18px' },
        frameBody: { display: 'flex', flexDirection: 'column', gap: 10, paddingBottom: 14 },
        gitHint: { paddingTop: 8, color: 'var(--dsw-alias-label-tertiary)', fontSize: 12, lineHeight: '18px' },
        frameOption: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, lineHeight: '18px' },
        frameLabel: { minWidth: 130, color: 'var(--dsw-alias-label-secondary)' },
        frameValue: { minWidth: 36, textAlign: 'right', color: 'var(--dsw-alias-label-secondary)', fontSize: 12 },
        range: { width: 120, accentColor: 'var(--dsw-alias-brand-primary)' },
        color: {
          width: 36,
          height: 24,
          padding: 0,
          border: '0.5px solid var(--dsw-alias-border-l2)',
          borderRadius: 4,
          background: 'transparent',
          cursor: 'pointer',
        },
        preview: {
          marginLeft: 138,
          alignSelf: 'flex-start',
          padding: '5px 12px',
          border: '0.5px solid var(--dsw-alias-border-l2)',
          borderRadius: 6,
          background: 'transparent',
          color: 'var(--dsw-alias-label-primary)',
          fontSize: 12,
          lineHeight: '18px',
          cursor: 'pointer',
        },
      }

      function ToggleRow({ title, description, checked, locked, onChange, compact, last }) {
        const rowStyle = compact
          ? { ...styles.row, padding: '10px 0', ...(last ? { borderBottom: 'none' } : {}) }
          : styles.row
        return React.createElement('div', { style: rowStyle },
          React.createElement('div', null,
            React.createElement('div', { style: styles.title }, title),
            description ? React.createElement('div', { style: styles.description }, description) : null,
            locked ? React.createElement('div', { style: styles.locked }, locked) : null,
          ),
          React.createElement(Switch ?? FallbackSwitch, { checked, label: title, onChange }),
        )
      }

      return function HarnessTweaksSettingsPage(props) {
        const t = typeof props.t === 'function' ? props.t : (key => key)
        const current = useSnapshot(settings.subscribe, settings.get)

        if (props.view === 'summary') return null

        const lockedText = t('manual.locked')
        return React.createElement('div', null,
          React.createElement(ToggleRow, {
            title: t('sound.title'),
            description: t('sound.description'),
            checked: current.soundCues,
            onChange: value => { settings.update({ soundCues: value }) },
          }),
          React.createElement('section', { style: styles.frameGroup },
            React.createElement('div', { style: styles.frameHeading }, t('frame.title')),
            React.createElement('div', { style: styles.frameDescription }, t('frame.description')),
            React.createElement(ToggleRow, {
              title: t('frame.enable'),
              description: '',
              checked: current.controlFrame,
              onChange: value => { settings.update({ controlFrame: value }) },
            }),
            current.controlFrame ? React.createElement('div', { style: styles.frameBody },
              React.createElement('label', { style: styles.frameOption },
                React.createElement('span', { style: styles.frameLabel }, t('frame.thickness')),
                React.createElement('input', {
                  type: 'range',
                  min: 1,
                  max: 16,
                  step: 1,
                  value: current.frameThickness,
                  style: styles.range,
                  onChange: event => { settings.update({ frameThickness: Number(event.target.value) }) },
                }),
                React.createElement('span', { style: styles.frameValue }, current.frameThickness + ' px'),
              ),
              React.createElement('label', { style: styles.frameOption },
                React.createElement('span', { style: styles.frameLabel }, t('frame.color')),
                React.createElement('input', {
                  type: 'color',
                  value: current.frameColor,
                  style: styles.color,
                  onChange: event => { settings.update({ frameColor: event.target.value }) },
                }),
              ),
              React.createElement('label', { style: styles.frameOption },
                React.createElement('span', { style: styles.frameLabel }, t('frame.warning')),
                React.createElement('input', {
                  type: 'range',
                  min: 0,
                  max: 10,
                  step: 1,
                  value: current.frameWarningSeconds,
                  style: styles.range,
                  onChange: event => { settings.update({ frameWarningSeconds: Number(event.target.value) }) },
                }),
                React.createElement('span', { style: styles.frameValue }, current.frameWarningSeconds + ' ' + t('frame.secondsUnit')),
              ),
              React.createElement('button', {
                type: 'button',
                style: styles.preview,
                onClick: () => {
                  sendControlFrame(
                    current.controlFrame,
                    current.frameThickness,
                    current.frameColor,
                    current.frameWarningSeconds,
                    true,
                  )
                },
              }, t('frame.preview')),
            ) : null,
          ),
          React.createElement('section', { style: styles.frameGroup },
            React.createElement('div', { style: styles.frameHeading }, t('git.settings.title')),
            React.createElement('div', { style: styles.frameDescription }, t('git.settings.description')),
            React.createElement('div', { style: styles.gitHint }, t('git.settings.hint')),
            GIT_ACTIONS.map((action, index) => React.createElement(ToggleRow, {
              key: action.id,
              title: t(action.labelKey),
              description: t(action.descriptionKey),
              checked: current.gitCommands[action.id] !== false,
              compact: true,
              last: index === GIT_ACTIONS.length - 1,
              onChange: value => {
                settings.update({
                  gitCommands: { ...current.gitCommands, [action.id]: value },
                })
              },
            })),
          ),
          React.createElement('section', { style: styles.frameGroup },
            React.createElement('div', { style: styles.frameHeading }, t('details.title')),
            React.createElement('div', { style: styles.frameDescription }, t('details.settings.description')),
            React.createElement(ToggleRow, {
              title: t('details.settings.enable'),
              description: '',
              checked: current.sessionDetails,
              onChange: value => { settings.update({ sessionDetails: value }) },
            }),
            SESSION_DETAILS_BLOCKS.map((block, index) => React.createElement(ToggleRow, {
              key: block.id,
              title: t(block.labelKey),
              description: t(block.descriptionKey),
              checked: current.sessionDetailsBlocks?.[block.id] !== false,
              compact: true,
              last: index === SESSION_DETAILS_BLOCKS.length - 1,
              onChange: value => {
                settings.update({
                  sessionDetailsBlocks: {
                    ...current.sessionDetailsBlocks,
                    [block.id]: value,
                  },
                })
              },
            })),
          ),
          React.createElement('section', { style: styles.frameGroup },
            React.createElement('div', { style: styles.frameHeading }, t('terminal.title')),
            React.createElement('div', { style: styles.frameDescription }, t('terminal.settings.description')),
            React.createElement(ToggleRow, {
              title: t('terminal.settings.enable'),
              description: '',
              checked: current.terminalTab,
              onChange: value => { settings.update({ terminalTab: value }) },
            }),
          ),
          React.createElement(ToggleRow, {
            title: t('slash.title'),
            description: t('slash.description'),
            checked: current.slashCommands,
            onChange: value => { settings.update({ slashCommands: value }) },
          }),
          React.createElement(ToggleRow, {
            title: t('pin.title'),
            description: t('pin.description'),
            checked: current.pinCurrentMessage,
            onChange: value => { settings.update({ pinCurrentMessage: value }) },
          }),
          React.createElement(ToggleRow, {
            title: t('autoWorkspaces.title'),
            description: t('autoWorkspaces.description'),
            checked: current.autoWorkspaces,
            locked: current.autoWorkspaces ? lockedText : '',
            onChange: value => { settings.update({ autoWorkspaces: value }) },
          }),
          React.createElement(ToggleRow, {
            title: t('autoSessions.title'),
            description: t('autoSessions.description'),
            checked: current.autoSessions,
            locked: current.autoSessions ? lockedText : '',
            onChange: value => { settings.update({ autoSessions: value }) },
          }),
          React.createElement(ToggleRow, {
            title: t('workspaceSearch.title'),
            description: t('workspaceSearch.description'),
            checked: current.workspaceSearch,
            onChange: value => { settings.update({ workspaceSearch: value }) },
          }),
        )
      }
    }

    // ---- MCP server panel ------------------------------------------------

    /** Server glyph shared by the sidebar entry, the page heading, and empty state. */
    function McpServerGlyph({ size = 18 }) {
      return React.createElement('svg', {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
      },
      React.createElement('rect', { x: 3.5, y: 4, width: 17, height: 6.5, rx: 2 }),
      React.createElement('rect', { x: 3.5, y: 13.5, width: 17, height: 6.5, rx: 2 }),
      React.createElement('path', { d: 'M7 7.25h.01M7 16.75h.01M11 7.25h6M11 16.75h6' }))
    }

    /** Sidebar entry glyph; the sidebar owns the button and its accessible label. */
    function McpPanelIcon({ size }) {
      return React.createElement(McpServerGlyph, { size })
    }

    /** Small status dot used by chips and server rows. */
    function McpStatusDot({ tone, pulse, label }) {
      const named = typeof label === 'string' && label !== ''
      return React.createElement('span', {
        className: 'ht-mcp-dot',
        'data-tone': tone,
        'data-pulse': pulse === true ? 'true' : undefined,
        role: named ? 'img' : undefined,
        'aria-label': named ? label : undefined,
        'aria-hidden': named ? undefined : 'true',
      })
    }

    /**
     * CSS for the MCP quick-view panel. Only shell theme tokens and the same
     * page metrics as the Plugins and Schedules pages are used.
     */
    const MCP_PANEL_CSS = `
      .ht-mcp-page {
        display: flex;
        width: 100%;
        height: 100%;
        min-width: 0;
        min-height: 0;
        overflow: hidden;
        color: var(--dsw-alias-label-primary);
        background: var(--dsw-alias-bg-base);
      }
      .ht-mcp-scroll {
        flex: 1;
        min-width: 0;
        min-height: 0;
        overflow: auto;
        scrollbar-gutter: stable;
      }
      .ht-mcp-content {
        display: flex;
        flex-direction: column;
        gap: 16px;
        box-sizing: border-box;
        width: 100%;
        max-width: calc(960px + 2 * clamp(24px, 4vw, 48px));
        min-height: 100%;
        margin: 0 auto;
        padding: 28px clamp(24px, 4vw, 48px) 48px;
      }
      [data-platform='darwin'] .ht-mcp-content {
        padding-top: calc(28px + var(--dsh-frame-top-clearance, 0px));
      }
      .ht-mcp-heading {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-start;
        justify-content: space-between;
        gap: 16px;
      }
      .ht-mcp-title {
        margin: 0;
        font-size: 20px;
        font-weight: 500;
        line-height: 28px;
      }
      .ht-mcp-description {
        margin: 4px 0 0;
        font-size: 13px;
        line-height: 20px;
        color: var(--dsw-alias-label-secondary);
      }
      .ht-mcp-action {
        flex: none;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        height: 32px;
        padding: 0 12px;
        border: 0.5px solid var(--dsw-alias-border-l2);
        border-radius: var(--dsw-radius-md);
        background: transparent;
        color: var(--dsw-alias-label-primary);
        font: inherit;
        font-size: 13px;
        line-height: 20px;
        cursor: pointer;
      }
      @media (hover: hover) {
        .ht-mcp-action:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
      }
      .ht-mcp-action:disabled {
        cursor: default;
        color: var(--dsw-alias-label-tertiary);
      }
      .ht-mcp-action:focus-visible,
      .ht-mcp-search:focus-visible {
        outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
        outline-offset: 2px;
      }
      .ht-mcp-summary {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px 18px;
      }
      .ht-mcp-chip {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        min-height: 20px;
        font-size: 12px;
        line-height: 18px;
        color: var(--dsw-alias-label-secondary);
        white-space: nowrap;
      }
      .ht-mcp-dot {
        flex: none;
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: var(--dsw-alias-state-idle-primary);
      }
      .ht-mcp-dot[data-tone='total'] { background: var(--dsw-alias-label-primary); }
      .ht-mcp-dot[data-tone='good'] { background: var(--dsw-alias-state-success-primary); }
      .ht-mcp-dot[data-tone='warn'] { background: var(--dsw-alias-state-warn-primary); }
      .ht-mcp-dot[data-tone='bad'] { background: var(--dsw-alias-state-error-primary); }
      .ht-mcp-dot[data-pulse='true'] { animation: ht-mcp-pulse 1.4s ease-in-out infinite; }
      @keyframes ht-mcp-pulse {
        0%, 100% { opacity: 1; }
        50% { opacity: 0.35; }
      }
      .ht-mcp-toolbar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 12px;
      }
      .ht-mcp-search {
        box-sizing: border-box;
        width: min(100%, 360px);
        height: 32px;
        padding: 0 10px;
        border: 0.5px solid var(--dsw-alias-border-l2);
        border-radius: var(--dsw-radius-md);
        background: transparent;
        color: var(--dsw-alias-label-primary);
        font: inherit;
        font-size: 13px;
        line-height: 20px;
        outline: none;
      }
      .ht-mcp-search::placeholder { color: var(--dsw-alias-label-tertiary); }
      .ht-mcp-list {
        display: flex;
        flex-direction: column;
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .ht-mcp-row {
        display: flex;
        align-items: flex-start;
        gap: 14px;
        padding: 12px 0;
        border-bottom: 0.5px solid var(--dsw-alias-border-l1);
      }
      .ht-mcp-row:last-child { border-bottom: 0; }
      .ht-mcp-main {
        flex: 1 1 240px;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      .ht-mcp-titleline {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
        min-width: 0;
      }
      .ht-mcp-name {
        min-width: 0;
        font-size: 14px;
        font-weight: 500;
        line-height: 20px;
        overflow-wrap: anywhere;
      }
      .ht-mcp-row > .ht-mcp-dot { margin-top: 6.5px; }
      .ht-mcp-target {
        display: flex;
        align-items: baseline;
        gap: 6px;
        min-width: 0;
        font-size: 13px;
        line-height: 18px;
        color: var(--dsw-alias-label-tertiary);
      }
      .ht-mcp-target-text {
        min-width: 0;
        overflow-wrap: anywhere;
      }
      .ht-mcp-transport {
        flex: none;
        font-size: 11px;
        line-height: 16px;
        letter-spacing: 0.02em;
        text-transform: uppercase;
        color: var(--dsw-alias-label-secondary);
      }
      .ht-mcp-detail {
        font-size: 12px;
        line-height: 18px;
        color: var(--dsw-alias-label-tertiary);
        overflow-wrap: anywhere;
      }
      .ht-mcp-detail[data-tone='error'] { color: var(--dsw-alias-state-error-primary); }
      .ht-mcp-end {
        flex: none;
        display: flex;
        flex-direction: column;
        align-items: flex-end;
        gap: 2px;
        padding-top: 1px;
        font-size: 12px;
        line-height: 18px;
        color: var(--dsw-alias-label-tertiary);
        text-align: right;
        white-space: nowrap;
      }
      .ht-mcp-toggle {
        flex: none;
        display: inline-flex;
        align-items: center;
        padding-top: 1px;
      }
      .ht-mcp-notice {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
        margin: 0;
        font-size: 13px;
        line-height: 18px;
        color: var(--dsw-alias-label-secondary);
      }
      .ht-mcp-notice[data-tone='error'] { color: var(--dsw-alias-state-error-primary); }
      .ht-mcp-link {
        padding: 0;
        border: 0;
        background: transparent;
        color: var(--dsw-alias-link, var(--dsw-alias-brand-primary));
        font: inherit;
        cursor: pointer;
      }
      .ht-mcp-empty {
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: 8px;
        padding: 28px 0;
      }
      .ht-mcp-empty-icon {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 44px;
        height: 44px;
        border: 0.5px solid var(--dsw-alias-border-l2);
        border-radius: var(--dsw-radius-lg);
        color: var(--dsw-alias-label-tertiary);
      }
      .ht-mcp-empty-title {
        margin: 0;
        font-size: 16px;
        font-weight: 500;
        line-height: 24px;
      }
      .ht-mcp-empty-text {
        margin: 0;
        font-size: 13px;
        line-height: 20px;
        color: var(--dsw-alias-label-secondary);
      }
      @media (max-width: 767px) {
        .ht-mcp-content { padding-inline: 20px; }
      }
      @media (max-width: 560px) {
        .ht-mcp-row { flex-wrap: wrap; }
        .ht-mcp-main { flex-basis: calc(100% - 21px); }
        .ht-mcp-end {
          flex: 1 1 auto;
          flex-direction: row;
          align-items: center;
          gap: 8px;
          margin-left: 21px;
          text-align: left;
        }
        .ht-mcp-toggle { margin-left: auto; }
      }
      @media (prefers-reduced-motion: reduce) {
        .ht-mcp-dot[data-pulse='true'] { animation: none; }
      }
    `

    /**
     * Normalize one server record from the Host inventory route.
     * @param value - untrusted record.
     * @returns a UI-ready record, or null when it names no server.
     */
    function normalizeMcpServer(value) {
      if (value === null || typeof value !== 'object') return null
      const name = typeof value.name === 'string' ? value.name.trim() : ''
      if (name === '') return null
      const source = value.source === 'client' ? 'client' : 'manager'
      const transport = value.transport === 'stdio' || value.transport === 'streamable-http'
        ? value.transport
        : 'unknown'
      const status = value.status !== null && typeof value.status === 'object'
        ? value.status
        : { state: 'unknown' }
      return {
        id: typeof value.id === 'string' && value.id !== '' ? value.id : source + ':' + name,
        name,
        source,
        enabled: value.enabled !== false,
        transport,
        target: typeof value.target === 'string' ? value.target : '',
        tools: typeof value.tools === 'number' && Number.isFinite(value.tools) ? value.tools : null,
        status,
        canToggle: value.canToggle === true,
      }
    }

    /**
     * Follow the authenticated MCP inventory route while the panel is open.
     * A failed refresh keeps the last successful list visible and reports the
     * stale state instead of blanking the page; one switch is sent separately
     * and the list is read again after it is accepted.
     */
    function createMcpServersStore() {
      let state = {
        status: 'idle',
        loading: false,
        servers: [],
        error: null,
        loadedAt: 0,
      }
      const listeners = new Set()
      let disposed = false
      let active = 0
      let timer = null
      let inFlight = null
      let abort = null

      const publish = () => {
        for (const listener of [...listeners]) {
          try {
            listener()
          } catch {
            // One broken subscriber must not starve the others.
          }
        }
      }

      const patch = (change) => {
        state = { ...state, ...change }
        publish()
      }

      const load = (manual = false) => {
        if (disposed) return Promise.resolve()
        if (inFlight !== null) {
          if (manual && !state.loading) patch({ loading: true })
          return inFlight
        }
        const controller = new AbortController()
        abort = controller
        // Automatic polling is silent: it does not toggle the refresh control
        // or make an existing stale/error notice blink. Only a first load or
        // an explicit refresh shows foreground activity.
        if (manual || state.status === 'idle') {
          const noServers = state.servers.length === 0
          patch({ loading: true, ...(noServers ? { status: 'loading', error: null } : {}) })
        }
        const run = (async () => {
          try {
            const response = await fetch(MCP_INVENTORY_URL, {
              method: 'GET',
              credentials: 'same-origin',
              cache: 'no-store',
              headers: { accept: 'application/json' },
              signal: controller.signal,
            })
            if (!response.ok) throw new Error('HTTP ' + response.status)
            const payload = await response.json()
            if (payload === null || typeof payload !== 'object' || !Array.isArray(payload.servers)) {
              throw new Error('Invalid MCP server list')
            }
            if (disposed) return
            const servers = payload.servers.map(normalizeMcpServer).filter(server => server !== null)
            patch({ status: 'ready', loading: false, servers, error: null, loadedAt: Date.now() })
          } catch (error) {
            if (disposed || controller.signal.aborted) return
            const message = error instanceof Error ? error.message : String(error)
            patch({
              loading: false,
              status: state.servers.length > 0 ? state.status : 'error',
              error: message,
            })
          } finally {
            if (abort === controller) abort = null
            inFlight = null
          }
        })()
        inFlight = run
        return run
      }

      /**
       * Switch one server and then read the inventory again. A successful write
       * waits for any poll that was already in flight, so its older answer cannot
       * immediately replace the state this switch just produced.
       * @param id - inventory id of the server.
       * @param enabled - requested state.
       * @returns success, or a code and optional diagnostic for the panel.
       */
      const toggle = async (id, enabled) => {
        if (disposed) return { ok: false, code: 'unavailable', detail: '' }
        let response
        let payload = null
        try {
          response = await fetch(MCP_TOGGLE_URL, {
            method: 'POST',
            credentials: 'same-origin',
            cache: 'no-store',
            headers: { accept: 'application/json', 'content-type': 'application/json' },
            body: JSON.stringify({ id, enabled }),
          })
          payload = await response.json()
        } catch (error) {
          return {
            ok: false,
            code: 'failed',
            detail: error instanceof Error ? error.message : String(error),
          }
        }
        if (!response.ok || payload?.ok !== true) {
          return {
            ok: false,
            code: typeof payload?.code === 'string' ? payload.code : 'failed',
            detail: typeof payload?.detail === 'string' ? payload.detail : '',
          }
        }
        const pending = inFlight
        if (pending !== null) await pending
        await load(false)
        return { ok: true, code: '', detail: '' }
      }

      const onFocus = () => { void load(false) }
      const onVisibility = () => {
        if (typeof document !== 'undefined' && document.visibilityState === 'visible') void load(false)
      }

      const ensure = () => {
        if (disposed) return
        active += 1
        if (active > 1) return
        void load(true)
        timer = window.setInterval(() => {
          if (typeof document === 'undefined' || document.visibilityState !== 'hidden') void load(false)
        }, MCP_REFRESH_MS)
        window.addEventListener('focus', onFocus)
        document.addEventListener('visibilitychange', onVisibility)
      }

      const release = () => {
        if (active === 0) return
        active -= 1
        if (active > 0) return
        if (timer !== null) {
          window.clearInterval(timer)
          timer = null
        }
        window.removeEventListener('focus', onFocus)
        document.removeEventListener('visibilitychange', onVisibility)
      }

      const dispose = () => {
        disposed = true
        active = 0
        if (timer !== null) {
          window.clearInterval(timer)
          timer = null
        }
        if (typeof window !== 'undefined') window.removeEventListener('focus', onFocus)
        if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility)
        if (abort !== null) {
          try { abort.abort() } catch { /* already aborted */ }
          abort = null
        }
        listeners.clear()
      }

      return {
        store: {
          getSnapshot: () => state,
          subscribe(listener) {
            listeners.add(listener)
            return () => { listeners.delete(listener) }
          },
        },
        ensure,
        release,
        refresh: () => load(true),
        toggle,
        dispose,
      }
    }

    /**
     * Turn one runtime status into a tone, localized label, and optional detail.
     * @param status - status published by the Host inventory.
     * @param t - plugin translator.
     * @returns presentation fields.
     */
    function mcpStatusView(status, t) {
      const value = status !== null && typeof status === 'object' ? status : {}
      const state = typeof value.state === 'string' ? value.state : 'unknown'
      const lastError = typeof value.lastError === 'string' ? value.lastError : ''
      const cleanupError = typeof value.result?.cleanupError === 'string' ? value.result.cleanupError : ''
      const attempt = typeof value.attempt === 'number' ? value.attempt : 0
      switch (state) {
        case 'connected':
          return { tone: 'good', label: t('mcp.state.connected'), detail: '', pulse: false }
        case 'running':
          return value.statusUnknown === true
            ? { tone: 'idle', label: t('mcp.state.running'), detail: t('mcp.connectionUnknown'), pulse: false }
            : { tone: 'good', label: t('mcp.state.running'), detail: '', pulse: false }
        case 'connecting':
          return { tone: 'warn', label: t('mcp.state.connecting'), detail: attempt > 0 ? t('mcp.attempt', { count: attempt }) : '', pulse: true }
        case 'reconnecting':
          return {
            tone: 'warn',
            label: t('mcp.state.reconnecting'),
            detail: lastError !== '' ? lastError : (attempt > 0 ? t('mcp.attempt', { count: attempt }) : ''),
            pulse: true,
          }
        case 'waiting-credentials':
          return { tone: 'warn', label: t('mcp.state.waitingCredentials'), detail: lastError, pulse: false }
        case 'waiting-authorization':
          return { tone: 'warn', label: t('mcp.state.waitingAuthorization'), detail: lastError, pulse: false }
        case 'failed':
          return {
            tone: 'bad',
            label: t('mcp.state.failed'),
            detail: value.reason === 'cleanup'
              ? (cleanupError !== '' ? cleanupError : t('mcp.error.cleanup'))
              : (lastError !== '' ? lastError : (cleanupError !== '' ? cleanupError : t('mcp.error.unknown'))),
            pulse: false,
          }
        case 'disabled':
          return { tone: 'idle', label: t('mcp.state.disabled'), detail: '', pulse: false }
        case 'closed':
          return { tone: 'idle', label: t('mcp.state.closed'), detail: cleanupError, pulse: false }
        default:
          return { tone: 'idle', label: t('mcp.state.unknown'), detail: lastError, pulse: false }
      }
    }

    /** Order servers so problems and in-flight connections are seen first. */
    const MCP_STATE_ORDER = {
      failed: 0,
      'waiting-authorization': 1,
      'waiting-credentials': 2,
      reconnecting: 3,
      connecting: 4,
      connected: 5,
      running: 6,
      disabled: 7,
      closed: 8,
      unknown: 9,
    }

    /** Compare two servers by attention first, then by name. */
    function mcpServerOrder(left, right) {
      const leftState = typeof left.status?.state === 'string' ? left.status.state : 'unknown'
      const rightState = typeof right.status?.state === 'string' ? right.status.state : 'unknown'
      const leftOrder = MCP_STATE_ORDER[leftState] ?? 9
      const rightOrder = MCP_STATE_ORDER[rightState] ?? 9
      const difference = leftOrder - rightOrder
      return difference !== 0 ? difference : left.name.localeCompare(right.name)
    }

    /**
     * Localize a failed switch.
     * @param result - the failed switch answer.
     * @param name - the server name.
     * @param t - plugin translator.
     * @returns a short localized sentence.
     */
    function mcpToggleErrorText(result, name, t) {
      const code = typeof result?.code === 'string' ? result.code : 'failed'
      switch (code) {
        case 'not-found': return t('mcp.toggle.notFound', { name })
        case 'not-toggleable': return t('mcp.toggle.notToggleable', { name })
        case 'unavailable': return t('mcp.toggle.unavailable')
        case 'restart-required': return t('mcp.toggle.restartRequired', { name })
        case 'overridden': return t('mcp.toggle.overridden', { name })
        default: return t('mcp.toggle.failed', { name })
      }
    }

    /** One MCP server row with its state, details, and individual switch. */
    function McpServerRow({ server, t, busy, onToggle }) {
      const status = mcpStatusView(server.status, t)
      const source = t(server.source === 'client' ? 'mcp.source.client' : 'mcp.source.manager')
      const transport = server.transport === 'stdio'
        ? t('mcp.transport.stdio')
        : server.transport === 'streamable-http'
          ? t('mcp.transport.http')
          : t('mcp.transport.unknown')
      const tools = server.tools === null ? '' : t('mcp.tools', { count: server.tools })
      const switchDisabled = busy === true || server.canToggle !== true
      const switchTitle = server.canToggle === true ? undefined : t('mcp.toggle.controlled')
      return React.createElement('li', {
        className: 'ht-mcp-row',
        'data-mcp-server': server.name,
        'data-state': typeof server.status?.state === 'string' ? server.status.state : 'unknown',
        'aria-busy': busy === true ? 'true' : undefined,
      },
      React.createElement(McpStatusDot, {
        tone: status.tone,
        pulse: status.pulse,
        label: status.label,
      }),
      React.createElement('div', { className: 'ht-mcp-main' },
        React.createElement('div', { className: 'ht-mcp-titleline' },
          React.createElement('span', { className: 'ht-mcp-name' }, server.name)),
        server.target !== ''
          ? React.createElement('div', { className: 'ht-mcp-target' },
            React.createElement('span', { className: 'ht-mcp-transport' }, transport),
            React.createElement('span', { className: 'ht-mcp-target-text', title: server.target }, server.target))
          : null,
        status.detail !== ''
          ? React.createElement('div', {
            className: 'ht-mcp-detail',
            'data-tone': status.tone === 'bad' ? 'error' : undefined,
          }, status.detail)
          : null),
      React.createElement('div', { className: 'ht-mcp-end' },
        React.createElement('span', null, source),
        tools !== '' ? React.createElement('span', null, tools) : null),
      React.createElement('span', {
        className: 'ht-mcp-toggle',
        title: switchTitle,
      }, React.createElement(Switch ?? FallbackSwitch, {
        checked: server.enabled === true,
        disabled: switchDisabled,
        label: t('mcp.toggle.label', { name: server.name }),
        title: switchTitle,
        onChange: next => {
          if (switchDisabled || typeof onToggle !== 'function') return
          onToggle(server, next)
        },
      })))
    }

    /**
     * Render the MCP quick-view page: the full server roster with live state,
     * one switch per server, a compact summary, and local filtering for longer
     * lists.
     * @param props - slot props, plugin translator, and the injected face.
     * @returns the page element.
     */
    function McpServersPage(props) {
      const t = typeof props.t === 'function' ? props.t : key => key
      const state = props.useMcp(snapshot => snapshot)
      const { ensure, release, refresh, toggle } = props
      const [query, setQuery] = React.useState('')
      const [busyId, setBusyId] = React.useState(null)
      const [actionError, setActionError] = React.useState(null)
      const [pendingEnable, setPendingEnable] = React.useState(null)
      const [acknowledged, setAcknowledged] = React.useState(false)
      const mounted = React.useRef(true)

      React.useEffect(() => {
        ensure()
        return () => { release() }
      }, [ensure, release])
      React.useEffect(() => {
        mounted.current = true
        return () => { mounted.current = false }
      }, [])

      const servers = React.useMemo(
        () => [...state.servers].sort(mcpServerOrder),
        [state.servers],
      )
      const counts = React.useMemo(() => {
        const result = { working: 0, disabled: 0, problems: 0 }
        for (const server of servers) {
          const name = typeof server.status?.state === 'string' ? server.status.state : 'unknown'
          if (name === 'connected' || name === 'running') result.working += 1
          else if (name === 'disabled' || name === 'closed') result.disabled += 1
          else result.problems += 1
        }
        return result
      }, [servers])
      const showSearch = servers.length > 4
      React.useEffect(() => {
        if (!showSearch && query !== '') setQuery('')
      }, [query, showSearch])
      const needle = showSearch ? query.trim().toLowerCase() : ''
      const visible = needle === ''
        ? servers
        : servers.filter((server) => {
          const haystack = [
            server.name,
            server.target,
            server.transport,
            server.source,
            typeof server.status?.state === 'string' ? server.status.state : '',
          ].join(' ').toLowerCase()
          return haystack.includes(needle)
        })
      const loading = servers.length === 0 && state.status !== 'ready' && state.error === null
      const failed = servers.length === 0 && state.error !== null
      const empty = servers.length === 0 && state.status === 'ready' && state.error === null
      const stale = servers.length > 0 && state.error !== null

      const runToggle = async (id, name, enabled) => {
        if (busyId !== null || typeof toggle !== 'function') return
        setBusyId(id)
        setActionError(null)
        let result
        try {
          result = await toggle(id, enabled)
        } catch (error) {
          result = {
            ok: false,
            code: 'failed',
            detail: error instanceof Error ? error.message : String(error),
          }
        }
        if (!mounted.current) return
        setBusyId(null)
        if (result?.ok !== true) {
          setActionError({
            id,
            name,
            code: typeof result?.code === 'string' ? result.code : 'failed',
            detail: typeof result?.detail === 'string' ? result.detail : '',
          })
        }
      }

      const requestToggle = (server, next) => {
        if (busyId !== null || typeof toggle !== 'function' || server.canToggle !== true) return
        if (next && server.transport === 'stdio') {
          if (RiskConfirmation !== undefined) {
            setAcknowledged(false)
            setPendingEnable(server)
            return
          }
          const message = t('mcp.confirm.body', { command: server.target || server.name })
          if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(message)) return
        }
        void runToggle(server.id, server.name, next)
      }

      const cancelEnable = () => {
        setPendingEnable(null)
        setAcknowledged(false)
      }

      const confirmEnable = () => {
        if (pendingEnable === null || busyId !== null) return
        const { id, name } = pendingEnable
        setPendingEnable(null)
        setAcknowledged(false)
        void runToggle(id, name, true)
      }

      const summaryChips = []
      if (servers.length > 0) {
        summaryChips.push(React.createElement('span', { className: 'ht-mcp-chip', key: 'total' },
          React.createElement(McpStatusDot, { tone: 'total' }),
          t('mcp.summary.total', { count: servers.length })))
        summaryChips.push(React.createElement('span', { className: 'ht-mcp-chip', key: 'working' },
          React.createElement(McpStatusDot, { tone: 'good' }),
          t('mcp.summary.connected', { count: counts.working })))
        summaryChips.push(React.createElement('span', { className: 'ht-mcp-chip', key: 'disabled' },
          React.createElement(McpStatusDot, { tone: 'idle' }),
          t('mcp.summary.disabled', { count: counts.disabled })))
        summaryChips.push(React.createElement('span', { className: 'ht-mcp-chip', key: 'problems' },
          React.createElement(McpStatusDot, { tone: 'bad' }),
          t('mcp.summary.attention', { count: counts.problems })))
      }

      return React.createElement('section', {
        className: 'ht-mcp-page',
        'aria-label': t('mcp.title'),
        'data-harness-tweaks-mcp-page': '',
      },
      React.createElement('style', null, MCP_PANEL_CSS),
      React.createElement('div', { className: 'ht-mcp-scroll' },
        React.createElement('div', { className: 'ht-mcp-content' },
          React.createElement('header', { className: 'ht-mcp-heading' },
            React.createElement('div', null,
              React.createElement('h1', { className: 'ht-mcp-title' }, t('mcp.title')),
              React.createElement('p', { className: 'ht-mcp-description' }, t('mcp.description'))),
            React.createElement('button', {
              type: 'button',
              className: 'ht-mcp-action',
              disabled: state.loading,
              'aria-busy': state.loading ? 'true' : undefined,
              onClick: () => { void refresh() },
            }, state.loading ? t('mcp.refreshing') : t('mcp.refresh'))),
          summaryChips.length > 0
            ? React.createElement('div', { className: 'ht-mcp-summary' }, summaryChips)
            : null,
          showSearch
            ? React.createElement('div', { className: 'ht-mcp-toolbar' },
              React.createElement('input', {
                className: 'ht-mcp-search',
                type: 'search',
                value: query,
                placeholder: t('mcp.searchPlaceholder'),
                'aria-label': t('mcp.searchLabel'),
                onChange: event => { setQuery(event.target.value) },
              }))
            : null,
          loading
            ? React.createElement('p', { className: 'ht-mcp-notice', role: 'status' }, t('mcp.loading'))
            : null,
          failed
            ? React.createElement('p', { className: 'ht-mcp-notice', 'data-tone': 'error', role: 'alert', title: state.error },
              t('mcp.loadFailed'),
              React.createElement('button', {
                type: 'button',
                className: 'ht-mcp-link',
                onClick: () => { void refresh() },
              }, t('mcp.retry')))
            : null,
          stale
            ? React.createElement('p', { className: 'ht-mcp-notice', role: 'status' },
              t('mcp.stale'),
              React.createElement('button', {
                type: 'button',
                className: 'ht-mcp-link',
                onClick: () => { void refresh() },
              }, t('mcp.retry')))
            : null,
          actionError !== null
            ? React.createElement('p', {
              className: 'ht-mcp-notice',
              'data-tone': 'error',
              role: 'alert',
              title: actionError.detail !== '' ? actionError.detail : undefined,
            }, mcpToggleErrorText(actionError, actionError.name, t))
            : null,
          empty
            ? React.createElement('div', { className: 'ht-mcp-empty' },
              React.createElement('span', { className: 'ht-mcp-empty-icon', 'aria-hidden': 'true' },
                React.createElement(McpServerGlyph, { size: 22 })),
              React.createElement('h2', { className: 'ht-mcp-empty-title' }, t('mcp.emptyTitle')),
              React.createElement('p', { className: 'ht-mcp-empty-text' }, t('mcp.emptyDescription')))
            : null,
          servers.length > 0
            ? (visible.length === 0
              ? React.createElement('p', { className: 'ht-mcp-notice', role: 'status' }, t('mcp.noMatches'))
              : React.createElement('ul', {
                className: 'ht-mcp-list',
                'aria-label': t('mcp.listLabel'),
                'aria-busy': state.loading || busyId !== null ? 'true' : undefined,
              }, visible.map(server => React.createElement(McpServerRow, {
                key: server.id,
                server,
                t,
                busy: busyId !== null,
                onToggle: requestToggle,
              }))))
            : null)),
      pendingEnable !== null && RiskConfirmation !== undefined
        ? React.createElement(RiskConfirmation, {
          open: true,
          title: t('mcp.confirm.title'),
          description: t('mcp.confirm.body', { command: pendingEnable.target || pendingEnable.name }),
          acknowledgeLabel: t('mcp.confirm.acknowledge'),
          cancelLabel: t('mcp.confirm.cancel'),
          closeLabel: t('mcp.confirm.cancel'),
          confirmLabel: t('mcp.confirm.enable'),
          acknowledged,
          onAcknowledgedChange: setAcknowledged,
          onCancel: cancelEnable,
          onConfirm: confirmEnable,
        })
        : null)
    }

    // ---- Git chat toolbar ------------------------------------------------

    /** Toolbar placement while no tab strip is present. */
    const GIT_PLACEMENT_IDLE = { pinned: false, top: 0, right: 0, compact: false }

    /** CSS for the header Git split button and its portaled popover. */
    const GIT_TOOLBAR_CSS = `
      .ht-git {
        display: inline-flex;
        align-items: stretch;
        box-sizing: border-box;
        height: 26px;
        border: 0.5px solid var(--dsw-alias-border-l2);
        border-radius: var(--dsw-radius-md);
        background: transparent;
        color: var(--dsw-alias-label-secondary);
        font-size: 12px;
        line-height: 18px;
        white-space: nowrap;
      }
      .ht-git-slot { display: contents; }
      .ht-git-spinner {
        display: inline-block;
        width: 14px;
        height: 14px;
        box-sizing: border-box;
        flex: none;
        border: 1.5px solid currentColor;
        border-top-color: transparent;
        border-radius: 50%;
        animation: ht-git-spin 0.8s linear infinite;
      }
      @keyframes ht-git-spin {
        to { transform: rotate(360deg); }
      }
      .ht-git-sr-only {
        position: absolute;
        width: 1px;
        height: 1px;
        padding: 0;
        margin: -1px;
        overflow: hidden;
        clip: rect(0, 0, 0, 0);
        white-space: nowrap;
        border: 0;
        pointer-events: none;
      }
      @media (prefers-reduced-motion: reduce) {
        .ht-git-spinner { animation: none; }
      }
      .ht-git-main,
      .ht-git-arrow {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        box-sizing: border-box;
        height: 100%;
        margin: 0;
        border: 0;
        background: transparent;
        color: inherit;
        font: inherit;
        cursor: pointer;
      }
      .ht-git-main {
        gap: 6px;
        padding: 0 7px 0 8px;
        border-radius: calc(var(--dsw-radius-md) - 0.5px) 0 0 calc(var(--dsw-radius-md) - 0.5px);
      }
      .ht-git-main > svg,
      .ht-git-arrow > svg {
        flex: none;
      }
      .ht-git-arrow {
        padding: 0 4px;
        border-left: 0.5px solid var(--dsw-alias-border-l2);
        border-radius: 0 calc(var(--dsw-radius-md) - 0.5px) calc(var(--dsw-radius-md) - 0.5px) 0;
      }
      .ht-git-signals {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        margin-left: 1px;
      }
      .ht-git-dirty-dot {
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: var(--dsw-alias-state-warn-primary);
      }
      .ht-git-up {
        color: var(--dsw-alias-state-business-primary);
        font-size: 10px;
        line-height: 14px;
        font-variant-numeric: tabular-nums;
      }
      @media (hover: hover) {
        .ht-git-main:hover:not(:disabled),
        .ht-git-arrow:hover:not(:disabled) {
          background: var(--dsw-alias-interactive-bg-hover);
          color: var(--dsw-alias-label-primary);
        }
      }
      .ht-git-main:focus-visible,
      .ht-git-arrow:focus-visible {
        outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
        outline-offset: 2px;
        z-index: 1;
      }
      .ht-git[data-open='true'] .ht-git-arrow {
        background: var(--dsw-alias-interactive-bg-hover);
        color: var(--dsw-alias-label-primary);
      }
      .ht-git-main:disabled,
      .ht-git-arrow:disabled {
        cursor: default;
        opacity: 0.55;
      }
      @container (max-width: 540px) {
        .ht-git-label { display: none; }
        .ht-git-main { padding: 0 6px; }
      }
      .ht-git[data-compact='true'] .ht-git-label { display: none; }
      .ht-git[data-compact='true'] .ht-git-main { padding: 0 6px; }
      .ht-git-popover {
        position: fixed;
        z-index: 1000;
        box-sizing: border-box;
        display: flex;
        flex-direction: column;
        padding: 6px;
        overflow: auto;
        border: 0;
        border-radius: var(--dsw-radius-lg);
        background: var(--dsw-alias-bg-layer-1);
        color: var(--dsw-alias-label-primary);
        box-shadow: var(--dsw-elevation-prominent, 0 8px 24px rgba(0, 0, 0, 0.16));
        font-size: 12px;
        line-height: 18px;
      }
      .ht-git-status {
        display: flex;
        flex-direction: column;
        gap: 4px;
        padding: 6px 8px 8px;
        border-bottom: 0.5px solid var(--dsw-alias-border-l1);
      }
      .ht-git-status-branch {
        color: var(--dsw-alias-label-primary);
        font-weight: 500;
        overflow-wrap: anywhere;
      }
      .ht-git-status-line {
        display: flex;
        align-items: flex-start;
        gap: 6px;
        color: var(--dsw-alias-label-secondary);
        overflow-wrap: anywhere;
      }
      .ht-git-status-line[data-tone='error'] { color: var(--dsw-alias-state-error-primary); }
      .ht-git-line-dot {
        flex: none;
        width: 6px;
        height: 6px;
        margin-top: 6px;
        border-radius: 50%;
        background: var(--dsw-alias-state-idle-primary);
      }
      .ht-git-line-dot[data-tone='warn'] { background: var(--dsw-alias-state-warn-primary); }
      .ht-git-line-dot[data-tone='business'] { background: var(--dsw-alias-state-business-primary); }
      .ht-git-line-dot[data-tone='good'] { background: var(--dsw-alias-state-success-primary); }
      .ht-git-line-dot[data-tone='error'] { background: var(--dsw-alias-state-error-primary); }
      .ht-git-actions,
      .ht-git-branches {
        display: flex;
        flex-direction: column;
        gap: 1px;
        padding-top: 4px;
      }
      .ht-git-item {
        display: flex;
        align-items: center;
        gap: 2px;
        min-height: 32px;
        border-radius: var(--dsw-radius-md);
      }
      .ht-git-item:hover,
      .ht-git-item:focus-within {
        background: var(--dsw-alias-interactive-bg-hover);
      }
      .ht-git-item-action {
        display: flex;
        flex: 1 1 auto;
        align-items: center;
        min-width: 0;
        min-height: 32px;
        padding: 0 8px;
        border: 0;
        border-radius: var(--dsw-radius-md);
        background: transparent;
        color: var(--dsw-alias-label-primary);
        font: inherit;
        text-align: left;
        cursor: pointer;
      }
      .ht-git-item-label { overflow-wrap: anywhere; }
      .ht-git-item-action:focus-visible {
        outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
        outline-offset: -2px;
      }
      .ht-git-item-action:disabled {
        color: var(--dsw-alias-label-tertiary);
        cursor: default;
      }
      .ht-git-radio {
        display: inline-block;
        flex: none;
        box-sizing: border-box;
        width: 16px;
        height: 16px;
        margin: 0 6px 0 0;
        padding: 0;
        appearance: none;
        -webkit-appearance: none;
        border: 1px solid var(--dsw-alias-border-l2);
        border-radius: 50%;
        background: transparent;
        cursor: pointer;
      }
      .ht-git-radio:checked {
        border-color: var(--dsw-alias-state-business-primary);
        background:
          radial-gradient(circle, var(--dsw-alias-state-business-primary) 0 3.5px, transparent 4px)
          center / 100% 100% no-repeat;
      }
      .ht-git-radio:focus-visible {
        outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
        outline-offset: 2px;
      }
      .ht-git-radio:disabled {
        cursor: default;
        opacity: 0.55;
      }
      .ht-git-subview-head {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 2px 2px 6px;
      }
      .ht-git-back {
        display: inline-flex;
        flex: none;
        align-items: center;
        justify-content: center;
        width: 26px;
        height: 26px;
        padding: 0;
        border: 0;
        border-radius: var(--dsw-radius-md);
        background: transparent;
        color: var(--dsw-alias-label-secondary);
        cursor: pointer;
      }
      .ht-git-back:hover {
        background: var(--dsw-alias-interactive-bg-hover);
        color: var(--dsw-alias-label-primary);
      }
      .ht-git-back:disabled {
        cursor: default;
        opacity: 0.55;
      }
      .ht-git-back:focus-visible {
        outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
        outline-offset: 2px;
      }
      .ht-git-subview-title {
        color: var(--dsw-alias-label-primary);
        font-weight: 500;
      }
      .ht-git-branch-row {
        display: flex;
        align-items: center;
        box-sizing: border-box;
        width: 100%;
        min-height: 32px;
        margin: 0;
        padding: 0 8px;
        border: 0;
        border-radius: var(--dsw-radius-md);
        background: transparent;
        color: var(--dsw-alias-label-primary);
        font: inherit;
        text-align: left;
        cursor: pointer;
      }
      .ht-git-branch-row:hover:not(:disabled) {
        background: var(--dsw-alias-interactive-bg-hover);
      }
      .ht-git-branch-row:focus-visible {
        outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
        outline-offset: -2px;
      }
      .ht-git-branch-row:disabled {
        color: var(--dsw-alias-label-tertiary);
        cursor: default;
      }
      .ht-git-branch-text {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
        min-width: 0;
      }
      .ht-git-branch-name { overflow-wrap: anywhere; }
      .ht-git-tag {
        padding: 0 5px;
        border: 0.5px solid var(--dsw-alias-border-l2);
        border-radius: 999px;
        color: var(--dsw-alias-label-tertiary);
        font-size: 10px;
        line-height: 16px;
      }
      .ht-git-empty {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
        margin: 0;
        padding: 10px 8px;
        color: var(--dsw-alias-label-secondary);
      }
      .ht-git-empty[data-tone='error'] { color: var(--dsw-alias-state-error-primary); }
      .ht-git-link {
        padding: 0;
        border: 0;
        background: transparent;
        color: var(--dsw-alias-link, var(--dsw-alias-brand-primary));
        font: inherit;
        cursor: pointer;
      }
      .ht-git-form {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 2px 2px 4px;
      }
      .ht-git-form-row {
        display: flex;
        gap: 6px;
      }
      .ht-git-input {
        flex: 1 1 auto;
        box-sizing: border-box;
        min-width: 0;
        height: 30px;
        padding: 0 8px;
        border: 0.5px solid var(--dsw-alias-border-l2);
        border-radius: var(--dsw-radius-md);
        background: var(--dsw-alias-bg-base);
        color: var(--dsw-alias-label-primary);
        font: inherit;
        outline: none;
      }
      .ht-git-input::placeholder { color: var(--dsw-alias-label-tertiary); }
      .ht-git-input:focus {
        border-color: var(--dsw-alias-state-business-primary);
        box-shadow: 0 0 0 2px color-mix(in srgb, var(--dsw-alias-state-business-primary) 20%, transparent);
      }
      .ht-git-create {
        flex: none;
        height: 30px;
        padding: 0 10px;
        border: 0.5px solid var(--dsw-alias-border-l2);
        border-radius: var(--dsw-radius-md);
        background: transparent;
        color: var(--dsw-alias-label-primary);
        font: inherit;
        cursor: pointer;
      }
      @media (hover: hover) {
        .ht-git-create:hover:not(:disabled) {
          background: var(--dsw-alias-interactive-bg-hover);
        }
      }
      .ht-git-create:focus-visible {
        outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
        outline-offset: 2px;
      }
      .ht-git-create:disabled {
        color: var(--dsw-alias-label-tertiary);
        cursor: default;
      }
      .ht-git-form-error {
        margin: 0;
        color: var(--dsw-alias-state-error-primary);
        font-size: 11px;
        line-height: 16px;
      }
      .ht-git-toast {
        position: fixed;
        z-index: 1001;
        top: 72px;
        left: 12px;
        box-sizing: border-box;
        padding: 8px 10px;
        border: 0.5px solid var(--dsw-alias-state-error-primary);
        border-radius: var(--dsw-radius-md);
        background: var(--dsw-alias-bg-layer-1);
        color: var(--dsw-alias-label-primary);
        box-shadow: var(--dsw-elevation-prominent, 0 8px 24px rgba(0, 0, 0, 0.16));
        font-size: 12px;
        line-height: 18px;
        max-height: min(240px, calc(100vh - 24px));
        overflow-y: auto;
        overflow-wrap: anywhere;
      }
      .ht-git-toast[data-tone='success'] { border-color: var(--dsw-alias-state-success-primary); }
    `

    /** Readable text for a rejected fetch or conversation call. */
    function gitErrorText(error) {
      return error instanceof Error ? error.message : String(error)
    }

    /**
     * Render a Git-controlled name safely in the page. Control and bidi-format
     * characters become visible replacement characters so a ref name cannot
     * spoof another name or reorder the surrounding UI.
     * @param value - Git ref name.
     * @returns display-safe text.
     */
    function gitVisibleName(value) {
      return typeof value === 'string' ? value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '\uFFFD') : ''
    }

    /**
     * Read the active Session's working directory from the published Session list.
     * Same precedence as the Session Controller's directory helper: projected
     * directory, then list-row projection, then the Session header directory.
     * @param state - published Session list snapshot.
     * @param sessionId - current Session id.
     * @returns an absolute directory, or an empty string.
     */
    function gitDirectoryFromSessions(state, sessionId) {
      if (state === null || typeof state !== 'object' || typeof sessionId !== 'string' || sessionId === '') return ''
      const projected = state.projectionsBySession?.[sessionId]?.values
      const workingDirectory = projected !== null && typeof projected === 'object'
        ? projected.workingDirectory
        : undefined
      if (typeof workingDirectory === 'string' && workingDirectory !== '') return workingDirectory
      const row = state.byId?.[sessionId]
      const rowDirectory = row?.projectionValues?.workingDirectory
      if (typeof rowDirectory === 'string' && rowDirectory !== '') return rowDirectory
      return typeof row?.cwd === 'string' ? row.cwd : ''
    }

    /**
     * Normalize one branch row from the host response.
     * @param value - untrusted branch record.
     * @returns a UI-ready branch, or null when it has no name.
     */
    function normalizeGitBranch(value) {
      if (value === null || typeof value !== 'object') return null
      const name = typeof value.name === 'string' ? value.name : ''
      if (name === '') return null
      const kind = value.kind === 'remote' ? 'remote' : 'local'
      const localName = kind === 'remote'
        ? (typeof value.localName === 'string' && value.localName !== ''
          ? value.localName
          : name.replace(/^origin\//u, ''))
        : name
      return {
        name,
        kind,
        ref: typeof value.ref === 'string' ? value.ref : '',
        current: value.current === true,
        hasOrigin: value.hasOrigin === true,
        hasLocal: value.hasLocal === true,
        localName,
        updatedAt: typeof value.updatedAt === 'number' && Number.isFinite(value.updatedAt) ? value.updatedAt : 0,
      }
    }

    /**
     * Normalize the host's bounded Git summary.
     * @param value - untrusted response object.
     * @returns a UI-ready summary.
     */
    function normalizeGitSummary(value) {
      const source = value !== null && typeof value === 'object' ? value : {}
      const branches = Array.isArray(source.branches)
        ? source.branches.map(normalizeGitBranch).filter(branch => branch !== null)
        : undefined
      return {
        available: source.available !== false,
        repo: source.repo === true,
        branch: typeof source.branch === 'string' ? source.branch : '',
        upstream: typeof source.upstream === 'string' ? source.upstream : '',
        detached: source.detached === true,
        dirty: source.dirty === true,
        changedFiles: typeof source.changedFiles === 'number' && Number.isFinite(source.changedFiles)
          ? Math.max(0, Math.floor(source.changedFiles))
          : 0,
        unpushed: typeof source.unpushed === 'number' && Number.isFinite(source.unpushed)
          ? Math.max(0, Math.floor(source.unpushed))
          : 0,
        ahead: typeof source.ahead === 'number' && Number.isFinite(source.ahead)
          ? Math.max(0, Math.floor(source.ahead))
          : 0,
        behind: typeof source.behind === 'number' && Number.isFinite(source.behind)
          ? Math.max(0, Math.floor(source.behind))
          : 0,
        hasOrigin: source.hasOrigin === true,
        error: typeof source.error === 'string' ? source.error : '',
        branches,
        generatedAt: typeof source.generatedAt === 'number' ? source.generatedAt : Date.now(),
      }
    }

    /**
     * Fetch Git status or the branch roster through the authenticated Host route.
     * @param cwd - Session working directory.
     * @param branches - also request the Switch roster.
     * @param signal - request cancellation.
     * @returns the normalized response.
     */
    async function fetchGitSummary(cwd, branches, signal) {
      const params = new URLSearchParams({ cwd })
      if (branches) params.set('branches', '1')
      const response = await fetch(GIT_STATUS_URL + '?' + params.toString(), {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { accept: 'application/json' },
        signal,
      })
      if (!response.ok) throw new Error('HTTP ' + response.status)
      return normalizeGitSummary(await response.json())
    }

    /**
     * Run one fixed simple Git action on the Host.
     * @param payload - action id, working directory, and action parameters.
     * @returns the host result object.
     */
    async function fetchGitAction(payload) {
      const response = await fetch(GIT_ACTION_URL, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
        },
        body: JSON.stringify(payload),
      })
      let data = null
      try {
        data = await response.json()
      } catch {
        // A missing body is reported through the HTTP status below.
      }
      if (data === null || typeof data !== 'object') {
        throw new Error('HTTP ' + response.status)
      }
      if (!response.ok || data.ok !== true) {
        throw new Error(typeof data.error === 'string' && data.error !== ''
          ? data.error
          : 'HTTP ' + response.status)
      }
      return data
    }

    /**
     * Follow one working directory's Git status while the toolbar is mounted.
     * @param cwd - active Session working directory.
     * @returns status, error, loading flag, and a manual refresh.
     */
    function useGitSummary(cwd) {
      const [state, setState] = React.useState({ cwd: '', data: null, error: null, loading: false })
      const refreshRef = React.useRef(() => Promise.resolve())
      React.useEffect(() => {
        if (cwd === '') {
          refreshRef.current = () => Promise.resolve()
          setState({ cwd: '', data: null, error: null, loading: false })
          return undefined
        }
        let disposed = false
        let inFlight = null
        let controller = null
        let reloadQueued = false
        const load = (reset = false) => {
          if (disposed) return Promise.resolve()
          if (inFlight !== null) {
            reloadQueued = true
            return inFlight
          }
          controller = new AbortController()
          const ownController = controller
          setState(previous => reset
            ? { cwd, data: null, error: null, loading: true }
            : {
              cwd,
              data: previous.cwd === cwd ? previous.data : null,
              error: previous.cwd === cwd ? previous.error : null,
              loading: true,
            })
          const request = (async () => {
            try {
              const payload = await fetchGitSummary(cwd, false, ownController.signal)
              if (disposed) return
              setState({
                cwd,
                data: payload,
                error: payload.error === '' ? null : payload.error,
                loading: false,
              })
            } catch (error) {
              if (disposed || ownController.signal.aborted) return
              setState(previous => ({
                ...previous,
                cwd,
                loading: false,
                error: gitErrorText(error),
              }))
            } finally {
              if (inFlight === request) {
                inFlight = null
                if (controller === ownController) controller = null
                if (reloadQueued) {
                  reloadQueued = false
                  if (!disposed) void load(false)
                }
              }
            }
          })()
          inFlight = request
          return request
        }
        refreshRef.current = () => load(false)
        void load(true)
        const timer = window.setInterval(() => {
          if (typeof document === 'undefined' || document.visibilityState !== 'hidden') void load(false)
        }, GIT_REFRESH_MS)
        const onFocus = () => { void load(false) }
        const onVisibility = () => {
          if (typeof document !== 'undefined' && document.visibilityState === 'visible') void load(false)
        }
        window.addEventListener('focus', onFocus)
        document.addEventListener('visibilitychange', onVisibility)
        return () => {
          disposed = true
          window.clearInterval(timer)
          window.removeEventListener('focus', onFocus)
          document.removeEventListener('visibilitychange', onVisibility)
          refreshRef.current = () => Promise.resolve()
          reloadQueued = false
          if (controller !== null) {
            try { controller.abort() } catch { /* already aborted */ }
          }
          inFlight = null
        }
      }, [cwd])
      const current = state.cwd === cwd
        ? state
        : { cwd, data: null, error: null, loading: cwd !== '' }
      return {
        data: current.data,
        error: current.error,
        loading: current.loading,
        refresh: () => refreshRef.current(),
      }
    }

    /**
     * Build a localized model prompt for one toolbar action.
     * @param t - plugin translator.
     * @param key - action prompt dictionary key.
     * @param values - optional placeholders.
     * @returns the complete prompt.
     */
    function gitPrompt(t, key, values) {
      const action = typeof values === 'undefined' ? t(key) : t(key, values)
      return t('git.prompt.base') + '\n\n' + action
    }

    /**
     * Build the Git toolbar component around the profile settings and the
     * session-scoped Conversation service. The toolbar only renders for an
     * active Session with a working directory and at least one enabled action.
     * @param options.settings - plugin settings store.
     * @param options.sessions - Client Session service.
     * @returns the slot component.
     */
    function createGitToolbar({ settings, sessions }) {
      /** Branch glyph used by the split button. */
      function GitGlyph({ size = 14 }) {
        return React.createElement('svg', {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.8,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
        },
        React.createElement('circle', { cx: 6, cy: 5.5, r: 2.2 }),
        React.createElement('circle', { cx: 6, cy: 18.5, r: 2.2 }),
        React.createElement('circle', { cx: 17.5, cy: 9, r: 2.2 }),
        React.createElement('path', { d: 'M6 7.7v8.6' }),
        React.createElement('path', { d: 'M8.1 6.3c2.4.9 4.1 1.7 6.5 2.6' }))
      }

      /** Small chevron for the menu trigger and Back control. */
      function ChevronGlyph({ direction = 'down', size = 12 }) {
        const path = direction === 'left' ? 'm14.5 6-6 6 6 6' : 'm6 9 6 6 6-6'
        return React.createElement('svg', {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.8,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
        }, React.createElement('path', { d: path }))
      }

      return function GitToolbar(props) {
        const t = typeof props.t === 'function' ? props.t : key => key
        const current = useSnapshot(settings.subscribe, settings.get)
        const sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''
        const selectDirectory = React.useCallback(
          state => gitDirectoryFromSessions(state, sessionId),
          [sessionId],
        )
        const cwd = props.useSessions(selectDirectory)
        const selectSubagent = React.useCallback(snapshot => snapshot !== null
          && snapshot !== undefined
          && snapshot.subagent !== null
          && snapshot.subagent !== undefined, [])
        const subagent = props.useSession(selectSubagent)
        const radioGroup = 'ht-git-default-' + React.useId()
        const enabledActions = GIT_ACTIONS.filter(action => current.gitCommands?.[action.id] !== false)
        const defaultAction = enabledActions.find(action => action.id === current.gitDefault)
          ?? enabledActions[0]
          ?? null
        const status = useGitSummary(enabledActions.length === 0 || subagent ? '' : cwd)
        const [open, setOpen] = React.useState(false)
        const [view, setView] = React.useState('main')
        const [position, setPosition] = React.useState(null)
        const [branchName, setBranchName] = React.useState('')
        const [branchNameError, setBranchNameError] = React.useState('')
        const [sending, setSending] = React.useState(null)
        const [notice, setNotice] = React.useState(null)
        const [branches, setBranches] = React.useState({ loading: false, error: null, repo: null, branches: [] })
        const [placement, setPlacement] = React.useState(GIT_PLACEMENT_IDLE)
        const rootRef = React.useRef(null)
        const slotRef = React.useRef(null)
        const menuRef = React.useRef(null)
        const arrowRef = React.useRef(null)
        const mainButtonRef = React.useRef(null)
        const inputRef = React.useRef(null)
        const branchAbortRef = React.useRef(null)
        const sendingRef = React.useRef(false)
        const workspaceGenerationRef = React.useRef(0)
        const triggerFocusTargetRef = React.useRef('arrow')
        const pendingTriggerFocusRef = React.useRef(null)
        const DocumentPortal = props.useDocumentPortal()

        const hidden = defaultAction === null || cwd === '' || subagent || status.data?.available === false
        const measure = React.useCallback(() => {
          const root = rootRef.current
          if (root === null) return null
          const rect = root.getBoundingClientRect()
          const width = Math.min(GIT_MENU_WIDTH, Math.max(160, window.innerWidth - 24))
          const left = Math.min(
            Math.max(12, rect.left),
            Math.max(12, window.innerWidth - width - 12),
          )
          const top = rect.bottom + 6
          const maxHeight = Math.max(160, window.innerHeight - top - 12)
          return { top, left, width, maxHeight }
        }, [])

        /**
         * Anchor the split button to the right end of the Session's view-tab
         * row. The row has no public extension slot, so the trigger is moved to
         * the document portal and overlaid there; without a tab strip it stays
         * in the normal utilities flow.
         */
        const syncPlacement = React.useCallback(() => {
          const slot = slotRef.current
          const header = slot === null ? null : slot.closest('header')
          const trigger = rootRef.current
          if (header === null || trigger === null) {
            setPlacement(previous => (previous.pinned ? GIT_PLACEMENT_IDLE : previous))
            return
          }
          const tabList = header.querySelector('[data-conversation-tabs]')
          const row = tabList === null ? null : tabList.parentElement
          if (tabList === null || row === null) {
            setPlacement(previous => (previous.pinned ? GIT_PLACEMENT_IDLE : previous))
            return
          }
          const rowRect = row.getBoundingClientRect()
          const firstTab = tabList.querySelector('[role="tab"]')
          const tabRect = firstTab === null ? tabList.getBoundingClientRect() : firstTab.getBoundingClientRect()
          if (rowRect.width <= 0 || rowRect.height <= 0 || tabRect.height <= 0) {
            setPlacement(previous => (previous.pinned ? GIT_PLACEMENT_IDLE : previous))
            return
          }
          const triggerHeight = trigger.getBoundingClientRect().height || 26
          const top = tabRect.top + tabRect.height / 2 - triggerHeight / 2
          const right = Math.max(0, document.documentElement.clientWidth - rowRect.right)
          const compact = rowRect.width < 540
          setPlacement(previous => {
            if (
              previous.pinned
              && Math.abs(previous.top - top) < 0.5
              && Math.abs(previous.right - right) < 0.5
              && previous.compact === compact
            ) return previous
            return { pinned: true, top, right, compact }
          })
        }, [])

        /** Queue focus return to the split button unless the reader moved it elsewhere. */
        const restoreTriggerFocus = () => {
          const active = typeof document === 'undefined' ? null : document.activeElement
          const trigger = rootRef.current
          if (
            active === null
            || active === document.body
            || (trigger !== null && trigger.contains(active))
            || (menuRef.current !== null && menuRef.current.contains(active))
          ) {
            pendingTriggerFocusRef.current = triggerFocusTargetRef.current === 'main' ? 'main' : 'arrow'
          }
        }

        /** Drop a pending branch request when the menu leaves or the directory changes. */
        const abortBranches = () => {
          if (branchAbortRef.current !== null) {
            try { branchAbortRef.current.abort() } catch { /* already aborted */ }
            branchAbortRef.current = null
          }
        }

        /** Fetch the local + origin branch roster for the Switch subview. */
        const loadBranches = async () => {
          if (cwd === '') return
          abortBranches()
          const controller = new AbortController()
          branchAbortRef.current = controller
          setBranches({ loading: true, error: null, repo: null, branches: [] })
          try {
            const payload = await fetchGitSummary(cwd, true, controller.signal)
            if (controller.signal.aborted) return
            setBranches({
              loading: false,
              error: payload.error === '' ? null : payload.error,
              repo: payload.repo,
              branches: Array.isArray(payload.branches) ? payload.branches : [],
            })
          } catch (error) {
            if (controller.signal.aborted) return
            setBranches({
              loading: false,
              error: gitErrorText(error),
              repo: null,
              branches: [],
            })
          } finally {
            if (branchAbortRef.current === controller) branchAbortRef.current = null
          }
        }

        /** Open the popover directly on the main menu or a subview. */
        const openMenu = (nextView = 'main') => {
          triggerFocusTargetRef.current = 'arrow'
          setNotice(null)
          if (nextView === 'newBranch') {
            setBranchName('')
            setBranchNameError('')
          }
          setView(nextView)
          setPosition(measure())
          setOpen(true)
          if (nextView === 'branches') void loadBranches()
        }

        /** Send one prompt through the session-scoped Conversation service. */
        const sendPromptToConversation = async (prompt) => {
          const scope = sessions !== undefined && sessions !== null && typeof sessions.scope === 'function'
            ? sessions.scope(sessionId)
            : undefined
          const conversation = scope !== undefined && scope !== null && typeof scope.get === 'function'
            ? scope.get('conversation')
            : undefined
          if (conversation === undefined || conversation === null || typeof conversation.send !== 'function') {
            throw new Error(t('git.conversationUnavailable'))
          }
          await conversation.send(prompt)
        }

        /** Submit one prompt to the current conversation without touching its draft. */
        const submitAction = async (actionId, prompt) => {
          if (sendingRef.current) return
          const generation = workspaceGenerationRef.current
          sendingRef.current = true
          setSending(actionId)
          setNotice(null)
          setOpen(false)
          setPosition(null)
          setView('main')
          try {
            await sendPromptToConversation(prompt)
            if (generation === workspaceGenerationRef.current) {
              window.setTimeout(() => {
                if (generation === workspaceGenerationRef.current) void status.refresh()
              }, 1200)
            }
          } catch (error) {
            if (generation === workspaceGenerationRef.current) {
              setNotice({
                tone: 'error',
                message: t('git.sendError', { message: gitErrorText(error) }),
                position: measure(),
              })
            }
          } finally {
            if (generation === workspaceGenerationRef.current) {
              sendingRef.current = false
              setSending(null)
              restoreTriggerFocus()
            }
          }
        }

        /** Run one simple action directly through the Host Git route. */
        const runHostAction = async (actionId, params = {}) => {
          if (sendingRef.current) return
          const action = GIT_ACTIONS.find(item => item.id === actionId)
          if (action === undefined) return
          const label = t(action.labelKey)
          const generation = workspaceGenerationRef.current
          sendingRef.current = true
          setSending(actionId)
          setNotice(null)
          setOpen(false)
          setPosition(null)
          setView('main')
          try {
            const result = await fetchGitAction({ action: actionId, cwd, ...params })
            if (generation !== workspaceGenerationRef.current) return
            const detail = typeof result.detail === 'string' && result.detail !== ''
              ? gitVisibleName(result.detail)
              : ''
            setNotice({
              tone: 'success',
              message: detail === ''
                ? t('git.actionDone', { action: label })
                : t('git.actionDoneDetail', { action: label, detail }),
              position: measure(),
            })
          } catch (error) {
            if (generation === workspaceGenerationRef.current) {
              setNotice({
                tone: 'error',
                message: t('git.actionFailed', {
                  action: label,
                  message: gitErrorText(error),
                }),
                position: measure(),
              })
            }
          } finally {
            if (generation === workspaceGenerationRef.current) {
              sendingRef.current = false
              setSending(null)
              void status.refresh()
              restoreTriggerFocus()
            }
          }
        }

        /** Run one action, opening the form or branch picker when it needs a choice. */
        const runAction = (action, focusTarget = 'arrow') => {
          if (sendingRef.current) return
          if (action.id === 'newBranch') {
            openMenu('newBranch')
            return
          }
          if (action.id === 'switch') {
            openMenu('branches')
            return
          }
          triggerFocusTargetRef.current = focusTarget === 'main' ? 'main' : 'arrow'
          if (action.mode === 'agent') {
            void submitAction(action.id, gitPrompt(t, action.promptKey))
            return
          }
          void runHostAction(action.id)
        }

        /** Check out one branch directly on the Host. */
        const switchBranch = (branch) => {
          if (branch.current || sendingRef.current) return
          if (branch.kind === 'remote' && branch.hasLocal) return
          triggerFocusTargetRef.current = 'arrow'
          void runHostAction('switch', { branch: branch.name, kind: branch.kind })
        }

        /** Create a new branch from the form and run the Host action. */
        const createBranch = async (event) => {
          event.preventDefault()
          if (sendingRef.current) return
          const name = branchName.trim()
          if (name === '') {
            setBranchNameError(t('git.newBranchRequired'))
            inputRef.current?.focus()
            return
          }
          const generation = workspaceGenerationRef.current
          triggerFocusTargetRef.current = 'arrow'
          setBranchNameError('')
          setNotice(null)
          sendingRef.current = true
          setSending('newBranch')
          try {
            const result = await fetchGitAction({ action: 'newBranch', cwd, name })
            if (generation !== workspaceGenerationRef.current) return
            const detail = typeof result.detail === 'string' && result.detail !== ''
              ? gitVisibleName(result.detail)
              : gitVisibleName(name)
            setBranchName('')
            setOpen(false)
            setPosition(null)
            setView('main')
            setNotice({
              tone: 'success',
              message: t('git.actionDoneDetail', {
                action: t('git.action.newBranch'),
                detail,
              }),
              position: measure(),
            })
            restoreTriggerFocus()
          } catch (error) {
            if (generation === workspaceGenerationRef.current) {
              setBranchNameError(t('git.actionFailed', {
                action: t('git.action.newBranch'),
                message: gitErrorText(error),
              }))
            }
          } finally {
            if (generation === workspaceGenerationRef.current) {
              sendingRef.current = false
              setSending(null)
              void status.refresh()
            }
          }
        }

        React.useEffect(() => {
          if (!open) return undefined
          const place = () => {
            const next = measure()
            if (next !== null) setPosition(next)
          }
          place()
          window.addEventListener('resize', place)
          window.addEventListener('scroll', place, true)
          let observer = null
          if (typeof ResizeObserver === 'function' && rootRef.current !== null) {
            observer = new ResizeObserver(() => { place() })
            observer.observe(rootRef.current)
          }
          return () => {
            if (observer !== null) observer.disconnect()
            window.removeEventListener('resize', place)
            window.removeEventListener('scroll', place, true)
          }
        }, [open, measure, placement.pinned, placement.top, placement.right, placement.compact])

        React.useEffect(() => {
          if (!open) return undefined
          const onPointerDown = (event) => {
            if (sendingRef.current) return
            const target = event.target
            if (rootRef.current !== null && target instanceof Node && rootRef.current.contains(target)) return
            if (menuRef.current !== null && target instanceof Node && menuRef.current.contains(target)) return
            setOpen(false)
          }
          const onKeyDown = (event) => {
            if (event.key !== 'Escape' || sendingRef.current) return
            event.preventDefault()
            if (view === 'main') {
              setOpen(false)
              arrowRef.current?.focus()
            } else {
              setView('main')
            }
          }
          document.addEventListener('pointerdown', onPointerDown, true)
          document.addEventListener('keydown', onKeyDown, true)
          return () => {
            document.removeEventListener('pointerdown', onPointerDown, true)
            document.removeEventListener('keydown', onKeyDown, true)
          }
        }, [open, view])

        React.useEffect(() => {
          if (!open || view === 'branches') return undefined
          const frame = window.requestAnimationFrame(() => {
            if (view === 'newBranch') {
              inputRef.current?.focus()
              return
            }
            const first = menuRef.current?.querySelector('[data-git-action]')
            if (first !== null && first !== undefined && typeof first.focus === 'function') first.focus()
          })
          return () => window.cancelAnimationFrame(frame)
        }, [open, view])

        React.useEffect(() => {
          if (!open || view !== 'branches') return undefined
          const frame = window.requestAnimationFrame(() => {
            if (branches.loading) {
              menuRef.current?.querySelector('[data-git-back]')?.focus?.()
              return
            }
            const first = menuRef.current?.querySelector('[data-git-branch]:not(:disabled)')
            if (first !== null && first !== undefined && typeof first.focus === 'function') {
              const active = document.activeElement
              const back = menuRef.current?.querySelector('[data-git-back]')
              if (active === document.body || active === null || active === back) first.focus()
              else if (active === undefined) first.focus()
              return
            }
            menuRef.current?.querySelector('[data-git-back]')?.focus?.()
          })
          return () => window.cancelAnimationFrame(frame)
        }, [open, view, branches.loading, branches.branches.length])

        React.useEffect(() => {
          workspaceGenerationRef.current += 1
          sendingRef.current = false
          setSending(null)
          setOpen(false)
          setView('main')
          setPosition(null)
          setBranches({ loading: false, error: null, repo: null, branches: [] })
          setBranchName('')
          setBranchNameError('')
          setNotice(null)
          pendingTriggerFocusRef.current = null
          triggerFocusTargetRef.current = 'arrow'
          return () => { abortBranches() }
        }, [cwd, sessionId])

        React.useEffect(() => {
          if (notice === null) return undefined
          const timer = window.setTimeout(
            () => { setNotice(null) },
            notice.tone === 'success' ? 4000 : 10000,
          )
          return () => window.clearTimeout(timer)
        }, [notice])

        React.useEffect(() => {
          const target = pendingTriggerFocusRef.current
          if (sending !== null || target === null) return
          pendingTriggerFocusRef.current = null
          if (target === 'main') mainButtonRef.current?.focus()
          else arrowRef.current?.focus()
        }, [sending])

        React.useEffect(() => {
          if (!hidden) return
          setOpen(false)
          setPosition(null)
          setNotice(null)
          pendingTriggerFocusRef.current = null
          setPlacement(previous => (previous.pinned ? GIT_PLACEMENT_IDLE : previous))
        }, [hidden])

        React.useLayoutEffect(() => {
          if (hidden) return undefined
          const slot = slotRef.current
          if (slot === null) return undefined
          const header = slot.closest('header')
          syncPlacement()
          if (header === null) return undefined
          let observer = null
          if (typeof ResizeObserver === 'function') {
            observer = new ResizeObserver(() => { syncPlacement() })
            observer.observe(header)
          }
          const onViewport = () => { syncPlacement() }
          window.addEventListener('resize', onViewport)
          window.addEventListener('scroll', onViewport, { passive: true })
          return () => {
            if (observer !== null) observer.disconnect()
            window.removeEventListener('resize', onViewport)
            window.removeEventListener('scroll', onViewport)
          }
        }, [hidden, sessionId, syncPlacement])

        if (hidden) return null

        const repoStatus = status.data !== null && status.data.available !== false && status.data.repo === true
          ? status.data
          : null
        const dirty = repoStatus !== null && repoStatus.dirty === true
        const unpushed = repoStatus !== null ? repoStatus.unpushed : 0
        const defaultLabel = defaultAction === null ? '' : t(defaultAction.labelKey)
        const mainLabel = [
          defaultLabel,
          dirty ? t('git.dirty') : '',
          unpushed > 0 ? t('git.unpushed') : '',
        ].filter(Boolean).join(', ')
        const mainTitle = [
          dirty && repoStatus !== null ? t('git.dirtyCount', { count: repoStatus.changedFiles }) : '',
          unpushed > 0 ? t('git.unpushedCount', { count: unpushed }) : '',
        ].filter(Boolean).join(' · ') || undefined
        const sendingAction = sending === null ? null : GIT_ACTIONS.find(item => item.id === sending) ?? null
        const runningLabel = sendingAction === null ? '' : t('git.running', { action: t(sendingAction.labelKey) })

        /** Render the status header shown above the action list. */
        const renderStatusHeader = () => {
          const nodes = []
          if (status.data === null) {
            if (status.error !== null && !status.loading) {
              nodes.push(React.createElement('div', {
                className: 'ht-git-status-line',
                'data-tone': 'error',
                key: 'status-error',
                title: status.error,
              }, t('git.statusError')))
            } else {
              nodes.push(React.createElement('div', {
                className: 'ht-git-status-line',
                key: 'status-loading',
              }, t('git.loading')))
            }
            return nodes
          }
          const data = status.data
          if (data.error !== '') {
            nodes.push(React.createElement('div', {
              className: 'ht-git-status-line',
              'data-tone': 'error',
              key: 'status-error',
              title: data.error,
            }, t('git.statusError')))
          }
          if (data.available === false) {
            nodes.push(React.createElement('div', {
              className: 'ht-git-status-line',
              key: 'status-unavailable',
            }, t('git.statusError')))
          } else if (data.repo) {
            nodes.push(React.createElement('div', {
              className: 'ht-git-status-branch',
              key: 'status-branch',
            }, data.detached ? t('git.detached') : t('git.branchValue', { name: gitVisibleName(data.branch) })))
            if (data.dirty) {
              nodes.push(React.createElement('div', {
                className: 'ht-git-status-line',
                key: 'status-dirty',
              },
              React.createElement('span', { className: 'ht-git-line-dot', 'data-tone': 'warn', 'aria-hidden': 'true' }),
              React.createElement('span', null, t('git.dirtyCount', { count: data.changedFiles }))))
            }
            if (data.unpushed > 0) {
              nodes.push(React.createElement('div', {
                className: 'ht-git-status-line',
                key: 'status-unpushed',
              },
              React.createElement('span', { className: 'ht-git-line-dot', 'data-tone': 'business', 'aria-hidden': 'true' }),
              React.createElement('span', null, t('git.unpushedCount', { count: data.unpushed }))))
            }
            if (!data.dirty && data.unpushed === 0) {
              nodes.push(React.createElement('div', {
                className: 'ht-git-status-line',
                key: 'status-clean',
              },
              React.createElement('span', { className: 'ht-git-line-dot', 'data-tone': 'good', 'aria-hidden': 'true' }),
              React.createElement('span', null, t('git.clean'))))
            }
          } else if (data.error === '') {
            nodes.push(React.createElement('div', {
              className: 'ht-git-status-line',
              key: 'status-no-repo',
            }, t('git.notRepo')))
          }
          if (status.error !== null && data.error === '') {
            nodes.push(React.createElement('div', {
              className: 'ht-git-status-line',
              'data-tone': 'error',
              key: 'status-stale',
              title: status.error,
            }, t('git.statusError')))
          }
          return nodes
        }

        /** Render a Back header shared by the Switch and New branch subviews. */
        const renderSubviewHeader = title => React.createElement('div', {
          className: 'ht-git-subview-head',
          key: 'subview-head',
        },
        React.createElement('button', {
          type: 'button',
          className: 'ht-git-back',
          'data-git-back': '',
          disabled: sending !== null,
          'aria-label': t('git.back'),
          title: t('git.back'),
          onClick: () => {
            setView('main')
            setBranchNameError('')
          },
        }, React.createElement(ChevronGlyph, { direction: 'left', size: 14 })),
        React.createElement('span', { className: 'ht-git-subview-title' }, title))

        /** Render the main action list with its per-action default radio. */
        const renderMainView = () => [
          React.createElement('div', { className: 'ht-git-status', key: 'status' }, renderStatusHeader()),
          React.createElement('div', { className: 'ht-git-actions', key: 'actions' },
            enabledActions.map(action => {
              const label = t(action.labelKey)
              return React.createElement('div', { className: 'ht-git-item', key: action.id },
                React.createElement('button', {
                  type: 'button',
                  className: 'ht-git-item-action',
                  'data-git-action': action.id,
                  disabled: sending !== null,
                  title: t(action.descriptionKey),
                  onClick: () => { runAction(action) },
                }, React.createElement('span', { className: 'ht-git-item-label' }, label)),
                React.createElement('input', {
                  type: 'radio',
                  className: 'ht-git-radio',
                  name: radioGroup,
                  value: action.id,
                  checked: defaultAction !== null && defaultAction.id === action.id,
                  disabled: sending !== null,
                  'aria-label': t('git.makeDefault', { action: label }),
                  onChange: () => { settings.update({ gitDefault: action.id }) },
                }))
            })),
        ]

        /** Render the Switch branch picker in descending commit-time order. */
        const renderBranchesView = () => {
          const nodes = [renderSubviewHeader(t('git.branchMenu'))]
          if (branches.loading) {
            nodes.push(React.createElement('p', {
              className: 'ht-git-empty',
              key: 'branches-loading',
            }, t('git.branchLoading')))
            return nodes
          }
          if (branches.error !== null) {
            nodes.push(React.createElement('div', {
              className: 'ht-git-empty',
              'data-tone': 'error',
              key: 'branches-error',
            },
            React.createElement('span', null, t('git.branchError')),
            React.createElement('button', {
              type: 'button',
              className: 'ht-git-link',
              onClick: () => { void loadBranches() },
            }, t('git.retry'))))
            return nodes
          }
          if (branches.repo === false) {
            nodes.push(React.createElement('p', {
              className: 'ht-git-empty',
              key: 'branches-no-repo',
            }, t('git.notRepo')))
            return nodes
          }
          if (branches.branches.length === 0) {
            nodes.push(React.createElement('p', {
              className: 'ht-git-empty',
              key: 'branches-empty',
            }, t('git.branchEmpty')))
            return nodes
          }
          nodes.push(React.createElement('div', {
            className: 'ht-git-branches',
            key: 'branches',
          }, branches.branches.map(branch => {
            const localExists = branch.kind === 'remote' && branch.hasLocal
            const title = localExists
              ? t('git.branchLocalHint')
              : (branch.updatedAt > 0 ? new Date(branch.updatedAt).toLocaleString() : undefined)
            return React.createElement('button', {
              type: 'button',
              className: 'ht-git-branch-row',
              key: branch.kind + ':' + branch.name,
              'data-git-branch': branch.name,
              disabled: branch.current || localExists || sending !== null,
              title,
              onClick: () => { switchBranch(branch) },
            },
            React.createElement('span', { className: 'ht-git-branch-text' },
              React.createElement('span', { className: 'ht-git-branch-name' }, gitVisibleName(branch.name)),
              branch.current
                ? React.createElement('span', { className: 'ht-git-tag' }, t('git.branchCurrent'))
                : null,
              branch.kind === 'local' && branch.hasOrigin
                ? React.createElement('span', { className: 'ht-git-tag' }, t('git.branchOrigin'))
                : null,
              localExists
                ? React.createElement('span', { className: 'ht-git-tag' }, t('git.branchLocal'))
                : null))
          })))
          return nodes
        }

        /** Render the new-branch name form. */
        const renderNewBranchView = () => [
          renderSubviewHeader(t('git.newBranchTitle')),
          React.createElement('form', {
            className: 'ht-git-form',
            key: 'new-branch-form',
            onSubmit: createBranch,
            'aria-busy': sending === 'newBranch' ? 'true' : undefined,
          },
          React.createElement('div', { className: 'ht-git-form-row' },
            React.createElement('input', {
              ref: inputRef,
              className: 'ht-git-input',
              type: 'text',
              value: branchName,
              maxLength: 255,
              readOnly: sending !== null,
              spellCheck: false,
              autoComplete: 'off',
              placeholder: t('git.newBranchPlaceholder'),
              'aria-label': t('git.newBranchPlaceholder'),
              'aria-invalid': branchNameError !== '' ? 'true' : undefined,
              onChange: (event) => {
                setBranchName(event.target.value)
                if (branchNameError !== '') setBranchNameError('')
              },
            }),
            React.createElement('button', {
              type: 'submit',
              className: 'ht-git-create',
              disabled: sending !== null,
              'aria-busy': sending === 'newBranch' ? 'true' : undefined,
            }, sending === 'newBranch' ? t('git.newBranchCreating') : t('git.newBranchCreate'))),
          branchNameError !== ''
            ? React.createElement('p', {
              className: 'ht-git-form-error',
              role: 'alert',
            }, branchNameError)
            : null),
        ]

        let menuContent = []
        if (view === 'branches') menuContent = renderBranchesView()
        else if (view === 'newBranch') menuContent = renderNewBranchView()
        else menuContent = renderMainView()

        const overlay = []
        if (open && position !== null) {
          overlay.push(React.createElement('div', {
            key: 'popover',
            ref: menuRef,
            className: 'ht-git-popover',
            role: 'dialog',
            'aria-label': view === 'main'
              ? t('git.menu')
              : view === 'branches'
                ? t('git.branchMenu')
                : t('git.newBranchTitle'),
            style: {
              top: position.top,
              left: position.left,
              width: position.width,
              maxHeight: position.maxHeight,
            },
          }, menuContent))
        }
        if (notice !== null) {
          const noticePosition = notice.position
          overlay.push(React.createElement('div', {
            key: 'notice',
            className: 'ht-git-toast',
            'data-tone': notice.tone,
            role: notice.tone === 'error' ? 'alert' : 'status',
            style: noticePosition === null
              ? undefined
              : {
                top: noticePosition.top,
                left: noticePosition.left,
                width: noticePosition.width,
              },
          }, notice.message))
        }
        const trigger = React.createElement('div', {
          key: 'trigger',
          ref: rootRef,
          className: 'ht-git',
          role: 'group',
          'aria-label': t('git.title'),
          'data-open': open ? 'true' : 'false',
          'data-harness-tweaks-git': '',
          'data-compact': placement.pinned && placement.compact ? 'true' : undefined,
          style: placement.pinned
            ? {
              position: 'fixed',
              top: placement.top,
              right: placement.right,
              zIndex: 5,
            }
            : undefined,
        },
        React.createElement('button', {
          type: 'button',
          ref: mainButtonRef,
          className: 'ht-git-main',
          'data-git-main': '',
          disabled: sending !== null,
          'aria-busy': sending !== null ? 'true' : undefined,
          'aria-label': runningLabel === '' ? mainLabel : runningLabel,
          title: runningLabel === '' ? mainTitle : runningLabel,
          onClick: () => {
            if (defaultAction !== null) runAction(defaultAction, 'main')
          },
        },
        sending === null
          ? React.createElement(GitGlyph, { size: 14 })
          : React.createElement('span', { className: 'ht-git-spinner', 'aria-hidden': 'true' }),
        React.createElement('span', { className: 'ht-git-label' }, defaultLabel),
        dirty || unpushed > 0
          ? React.createElement('span', { className: 'ht-git-signals', 'aria-hidden': 'true' },
            dirty
              ? React.createElement('span', { className: 'ht-git-dirty-dot' })
              : null,
            unpushed > 0
              ? React.createElement('span', { className: 'ht-git-up' }, '↑' + unpushed)
              : null)
          : null),
        React.createElement('button', {
          type: 'button',
          ref: arrowRef,
          className: 'ht-git-arrow',
          disabled: sending !== null,
          'aria-label': t('git.openMenu'),
          'aria-haspopup': 'dialog',
          'aria-expanded': open ? 'true' : 'false',
          title: t('git.openMenu'),
          onClick: () => {
            if (sendingRef.current) return
            if (open) {
              setOpen(false)
              setView('main')
            } else {
              openMenu('main')
            }
          },
        }, React.createElement(ChevronGlyph, { direction: 'down', size: 12 })))

        overlay.push(React.createElement('span', {
          key: 'running-status',
          className: 'ht-git-sr-only',
          role: 'status',
          'aria-live': 'polite',
          'aria-atomic': 'true',
        }, runningLabel))
        if (placement.pinned) overlay.unshift(trigger)
        const overlayNode = overlay.length === 0
          ? null
          : DocumentPortal !== null
            ? React.createElement(DocumentPortal, null, ...overlay)
            : React.createElement(React.Fragment, null, ...overlay)

        return React.createElement(React.Fragment, null,
          React.createElement('style', { key: 'style' }, GIT_TOOLBAR_CSS),
          React.createElement('span', {
            key: 'slot',
            ref: slotRef,
            className: 'ht-git-slot',
          }, placement.pinned ? null : trigger),
          overlayNode)
      }
    }

    /**
     * Format a compact duration using the active locale's unit labels.
     * @param ms - duration in milliseconds.
     * @param t - plugin translator.
     * @returns compact duration text.
     */
    function formatSessionDuration(ms, t) {
      if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) {
        return '0' + t('details.time.second')
      }
      const seconds = Math.round(ms / 1000)
      if (seconds < 60) return String(seconds) + t('details.time.second')
      const minutes = Math.floor(seconds / 60)
      if (minutes < 60) {
        const rest = seconds % 60
        return String(minutes) + t('details.time.minute')
          + (rest === 0 ? '' : ' ' + String(rest) + t('details.time.second'))
      }
      const hours = Math.floor(minutes / 60)
      const rest = minutes % 60
      return String(hours) + t('details.time.hour')
        + (rest === 0 ? '' : ' ' + String(rest) + t('details.time.minute'))
    }

    /**
     * Format a count with the browser locale's compact notation.
     * @param value - finite count.
     * @returns compact count text, or an empty string.
     */
    function formatSessionCount(value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return ''
      try {
        return new Intl.NumberFormat(undefined, {
          notation: 'compact',
          maximumFractionDigits: 1,
        }).format(value)
      } catch {
        return String(Math.round(value))
      }
    }

    /**
     * Follow the owner-only compact read of one Session log. The route reads
     * stored events, never a model response; it is fetched on mount, when the
     * Host-using blocks become active, and after a running Session stops.
     * @param sessionId - current Session id.
     * @param enabled - whether any block needs Host-derived data.
     * @param revision - increment to request a fresh read.
     * @returns current details state.
     */
    function useSessionLogDetails(sessionId, enabled, revision) {
      const [state, setState] = React.useState(() => ({
        sessionId,
        data: null,
        error: null,
        loading: enabled && sessionId !== '',
      }))
      React.useEffect(() => {
        if (!enabled || sessionId === '') {
          setState(previous => (
            previous.sessionId === sessionId
            && previous.data === null
            && previous.error === null
            && previous.loading === false
              ? previous
              : { sessionId, data: null, error: null, loading: false }
          ))
          return undefined
        }
        let disposed = false
        const controller = new AbortController()
        setState(previous => ({
          sessionId,
          data: previous.sessionId === sessionId ? previous.data : null,
          error: null,
          loading: true,
        }))
        const load = async () => {
          try {
            const params = new URLSearchParams({ sessionId })
            const response = await fetch(SESSION_DETAILS_URL + '?' + params.toString(), {
              method: 'GET',
              credentials: 'same-origin',
              cache: 'no-store',
              headers: { accept: 'application/json' },
              signal: controller.signal,
            })
            let payload = null
            try {
              payload = await response.json()
            } catch {
              // A missing body is reported through the HTTP status below.
            }
            if (!response.ok || payload === null || typeof payload !== 'object' || payload.ok !== true) {
              const message = payload !== null
                && typeof payload === 'object'
                && typeof payload.error === 'string'
                ? payload.error
                : 'HTTP ' + response.status
              throw new Error(message)
            }
            if (disposed) return
            setState({ sessionId, data: payload, error: null, loading: false })
          } catch (error) {
            if (disposed || controller.signal.aborted) return
            setState(previous => ({
              ...previous,
              sessionId,
              error: gitErrorText(error),
              loading: false,
            }))
          }
        }
        void load()
        return () => {
          disposed = true
          controller.abort()
        }
      }, [sessionId, enabled, revision])
      if (state.sessionId === sessionId) return state
      return {
        sessionId,
        data: null,
        error: null,
        loading: enabled && sessionId !== '',
      }
    }

    /** CSS for the full-height Session details view. */
    const SESSION_DETAILS_CSS = `
      .ht-details {
        isolation: isolate;
        display: flex;
        flex-direction: column;
        height: 100%;
        min-height: 0;
        width: 100%;
        overflow: auto;
        box-sizing: border-box;
        background: var(--dsw-alias-bg-layer-1);
        color: var(--dsw-alias-label-primary);
        --ht-details-font-size: var(--dsh-content-font-size, 14px);
        --ht-details-label-width: 12em;
        font-size: var(--ht-details-font-size);
        line-height: 1.4;
        font-variant-numeric: tabular-nums;
      }
      .ht-details-inner {
        box-sizing: border-box;
        display: flex;
        flex-direction: column;
        gap: 14px;
        width: min(920px, 100%);
        margin: 0 auto;
        padding: 16px 24px calc(20px + var(--dsh-composer-height, 152px));
      }
      .ht-details-host-status {
        display: flex;
        flex-wrap: wrap;
        align-items: baseline;
        gap: 4px 8px;
        color: var(--dsw-alias-label-tertiary);
        font-size: calc(var(--ht-details-font-size) * 0.85);
        line-height: 1.4;
      }
      .ht-details-block {
        display: flex;
        flex-direction: column;
        gap: 4px;
        min-width: 0;
      }
      .ht-details-block + .ht-details-block {
        padding-top: 12px;
        border-top: 0.5px solid var(--dsw-alias-border-l2);
      }
      .ht-details-block-head {
        display: flex;
        flex-wrap: wrap;
        align-items: baseline;
        justify-content: space-between;
        gap: 4px 12px;
        min-width: 0;
      }
      .ht-details-block-title {
        margin: 0;
        color: var(--dsw-alias-label-tertiary);
        font-size: calc(var(--ht-details-font-size) * 0.85);
        font-weight: 600;
        letter-spacing: 0.04em;
        line-height: 1.3;
        text-transform: uppercase;
      }
      .ht-details-block-meta {
        color: var(--dsw-alias-label-tertiary);
        font-size: calc(var(--ht-details-font-size) * 0.85);
        line-height: 1.3;
        white-space: nowrap;
      }
      .ht-details-rows {
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
      }
      .ht-details-row {
        display: grid;
        grid-template-columns: var(--ht-details-label-width) minmax(0, 1fr);
        gap: 10px;
        align-items: start;
        min-width: 0;
      }
      .ht-details-label {
        color: var(--dsw-alias-label-tertiary);
        min-width: 0;
        overflow-wrap: anywhere;
      }
      .ht-details-value {
        min-width: 0;
        overflow-wrap: anywhere;
      }
      .ht-details-ellipsis {
        display: inline-block;
        max-width: 100%;
        overflow: hidden;
        text-overflow: ellipsis;
        vertical-align: bottom;
        white-space: nowrap;
      }
      .ht-details-chip {
        display: inline-flex;
        align-items: center;
        box-sizing: border-box;
        padding: 0 6px;
        border: 0.5px solid var(--dsw-alias-border-l2);
        border-radius: 999px;
        color: var(--dsw-alias-label-secondary);
        font-size: calc(var(--ht-details-font-size) * 0.77);
        line-height: 1.3;
        white-space: nowrap;
        vertical-align: 1px;
      }
      .ht-details-chip[data-tone='running'] {
        border-color: var(--dsw-alias-state-success-primary);
        color: var(--dsw-alias-state-success-primary);
      }
      .ht-details-chip[data-tone='warn'] {
        border-color: var(--dsw-alias-state-warn-primary);
        color: var(--dsw-alias-state-warn-primary);
      }
      .ht-details-chip[data-tone='business'] {
        border-color: var(--dsw-alias-state-business-primary);
        color: var(--dsw-alias-state-business-primary);
      }
      .ht-details-chip[data-tone='error'] {
        border-color: var(--dsw-alias-state-error-primary);
        color: var(--dsw-alias-state-error-primary);
      }
      .ht-details-chip[data-tone='muted'] { color: var(--dsw-alias-label-tertiary); }
      .ht-details-session-title {
        display: flex;
        align-items: baseline;
        flex-wrap: wrap;
        gap: 6px;
        min-width: 0;
        font-size: calc(var(--ht-details-font-size) * 1.08);
        font-weight: 600;
        line-height: 1.4;
      }
      .ht-details-session-title > span:first-child {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .ht-details-file-list {
        display: flex;
        flex-direction: column;
        gap: 4px;
        min-width: 0;
      }
      .ht-details-file {
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
      }
      .ht-details-file-head {
        display: flex;
        align-items: baseline;
        flex-wrap: wrap;
        gap: 6px;
        min-width: 0;
        color: var(--dsw-alias-label-secondary);
      }
      .ht-details-file-head .ht-details-block-meta { margin-left: auto; }
      .ht-details-path {
        min-width: 0;
        overflow-wrap: anywhere;
        font-weight: 500;
      }
      .ht-details-rules {
        display: flex;
        flex-direction: column;
        gap: 1px;
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .ht-details-rules li {
        position: relative;
        padding-left: 10px;
        overflow-wrap: anywhere;
        color: var(--dsw-alias-label-primary);
      }
      .ht-details-rules li::before {
        position: absolute;
        top: 7px;
        left: 0;
        width: 3px;
        height: 3px;
        border-radius: 50%;
        background: var(--dsw-alias-label-tertiary);
        content: '';
      }
      .ht-details-requirements {
        display: flex;
        flex-direction: column;
        gap: 6px;
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .ht-details-requirement {
        padding: 7px 10px 7px 12px;
        border: 0.5px solid var(--dsw-alias-border-l2);
        border-left: 2px solid var(--dsw-alias-state-business-primary);
        border-radius: 8px;
        background: var(--dsw-alias-bg-layer-2);
        color: var(--dsw-alias-label-primary);
        font-weight: 500;
        line-height: 1.45;
        overflow-wrap: anywhere;
      }
      .ht-details-subhead {
        display: flex;
        flex-wrap: wrap;
        align-items: baseline;
        justify-content: space-between;
        gap: 2px 10px;
        margin-top: 6px;
        color: var(--dsw-alias-label-tertiary);
        font-size: calc(var(--ht-details-font-size) * 0.85);
        line-height: 1.4;
      }
      .ht-details-link {
        display: inline;
        margin: 0;
        padding: 0;
        border: 0;
        background: transparent;
        color: var(--dsw-alias-label-tertiary);
        cursor: pointer;
        font: inherit;
        text-align: left;
      }
      .ht-details-value .ht-details-link { margin-left: 6px; }
      .ht-details-block-link {
        margin-top: 2px;
        align-self: flex-start;
        font-size: calc(var(--ht-details-font-size) * 0.85);
        line-height: 1.4;
      }
      .ht-details-link:hover { color: var(--dsw-alias-label-primary); }
      .ht-details-link:disabled {
        color: var(--dsw-alias-label-tertiary);
        cursor: default;
        opacity: 0.5;
      }
      .ht-details-link:hover:disabled { color: var(--dsw-alias-label-tertiary); }
      .ht-details-link:focus-visible {
        outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
        outline-offset: 2px;
      }
      .ht-details-inline {
        display: flex;
        flex-wrap: wrap;
        align-items: baseline;
        gap: 4px 6px;
        min-width: 0;
      }
      .ht-details-goal-objective {
        display: -webkit-box;
        overflow: hidden;
        -webkit-box-orient: vertical;
        -webkit-line-clamp: 2;
        overflow-wrap: anywhere;
      }
      .ht-details-todos {
        display: flex;
        flex-direction: column;
        gap: 1px;
        margin: 2px 0 0;
        padding: 0;
        list-style: none;
      }
      .ht-details-todo {
        display: flex;
        gap: 6px;
        min-width: 0;
        overflow-wrap: anywhere;
      }
      .ht-details-todo-status {
        flex: none;
        width: 10px;
        color: var(--dsw-alias-label-tertiary);
        text-align: center;
      }
      .ht-details-todo[data-status='in_progress'] .ht-details-todo-status {
        color: var(--dsw-alias-state-business-primary);
      }
      .ht-details-todo[data-status='completed'] { color: var(--dsw-alias-label-tertiary); }
      .ht-details-context {
        display: flex;
        flex-direction: column;
        gap: 3px;
        min-width: 0;
      }
      .ht-details-hint {
        color: var(--dsw-alias-label-tertiary);
        font-size: calc(var(--ht-details-font-size) * 0.85);
        line-height: 1.4;
        overflow-wrap: anywhere;
      }
      .ht-details-context-bar {
        display: flex;
        gap: 1px;
        height: 4px;
        border-radius: 999px;
        background: var(--dsw-alias-interactive-bg-hover);
        overflow: hidden;
      }
      .ht-details-context-segment {
        flex: none;
        min-width: 2px;
        height: 100%;
      }
      .ht-details-context-segment[data-part='system'] { background: var(--dsw-alias-chart-system, var(--dsw-alias-label-tertiary)); }
      .ht-details-context-segment[data-part='tools'] { background: var(--dsw-alias-chart-tools, var(--dsw-alias-state-business-primary)); }
      .ht-details-context-segment[data-part='messages'] { background: var(--dsw-alias-chart-messages, var(--dsw-alias-label-secondary)); }
      .ht-details-context-segment[data-part='total'] { background: var(--dsw-alias-label-tertiary); }
      .ht-details-context-legend {
        display: flex;
        flex-wrap: wrap;
        gap: 2px 10px;
        color: var(--dsw-alias-label-tertiary);
        font-size: calc(var(--ht-details-font-size) * 0.85);
        line-height: 1.4;
      }
      .ht-details-context-legend-item {
        display: inline-flex;
        align-items: center;
        gap: 4px;
      }
      .ht-details-context-swatch {
        width: 7px;
        height: 7px;
        border-radius: 2px;
        background: var(--dsw-alias-label-tertiary);
      }
      .ht-details-context-swatch[data-part='system'] { background: var(--dsw-alias-chart-system, var(--dsw-alias-label-tertiary)); }
      .ht-details-context-swatch[data-part='tools'] { background: var(--dsw-alias-chart-tools, var(--dsw-alias-state-business-primary)); }
      .ht-details-context-swatch[data-part='messages'] { background: var(--dsw-alias-chart-messages, var(--dsw-alias-label-secondary)); }
      .ht-details-notice { color: var(--dsw-alias-label-secondary); }
      .ht-details-notice[data-tone='error'] { color: var(--dsw-alias-state-error-primary); }
      @media (max-width: 640px) {
        .ht-details-inner {
          padding: 12px 14px calc(16px + var(--dsh-composer-height, 152px));
        }
        .ht-details-row {
          gap: 8px;
        }
      }
      @media (max-width: 480px) {
        .ht-details {
          --ht-details-label-width: 10em;
        }
      }
    `

    /** CSS for the full-height workspace Terminal view. */
    const TERMINAL_TAB_CSS = `
      .ht-terminal {
        isolation: isolate;
        display: flex;
        flex-direction: column;
        box-sizing: border-box;
        width: 100%;
        height: 100%;
        min-height: 0;
        overflow: hidden;
        padding: 8px calc(var(--dsh-composer-side-clearance, 16px) + 16px) calc(8px + var(--dsh-composer-height, 152px));
        background: var(--dsw-alias-bg-base);
        color: var(--dsw-alias-label-primary);
        font-size: var(--dsh-content-font-size, 14px);
        line-height: 1.4;
      }
      .ht-terminal-inner {
        display: flex;
        flex: 1 1 0;
        flex-direction: column;
        box-sizing: border-box;
        width: min(100%, var(--dsh-chat-content-width, 100%));
        min-width: 0;
        min-height: 0;
        margin-inline: auto;
      }
      /* Conversation hides its width handles while a composer-overlay view is
         shown. The Terminal screen uses that mode but keeps the same centered
         content column as Chat, so restore both handles here. They stay the
         built-in controls: dragging updates the shared Chat width variable and
         persists it under the same localStorage key as Chat. */
      [data-conversation-content]:has([data-harness-tweaks-terminal]) [data-width-handle][data-side] {
        display: block;
      }
      .ht-terminal-toolbar {
        display: flex;
        flex: none;
        align-items: center;
        gap: 8px;
        box-sizing: border-box;
        min-width: 0;
        margin-bottom: 6px;
        padding-bottom: 2px;
        border-bottom: 0.5px solid var(--dsw-alias-border-l1);
        color: var(--dsw-alias-label-secondary);
        font-size: 12px;
        line-height: 18px;
      }
      .ht-terminal-tabs-wrap {
        display: flex;
        flex: 1 1 auto;
        align-items: center;
        gap: 6px;
        min-width: 0;
      }
      .ht-terminal-tabs {
        display: flex;
        align-items: center;
        gap: 2px;
        min-width: 0;
        overflow-x: auto;
        overflow-y: hidden;
        scrollbar-width: thin;
      }
      .ht-terminal-tab {
        position: relative;
        display: inline-flex;
        flex: none;
        align-items: center;
        box-sizing: border-box;
        height: 30px;
        border: 0.5px solid transparent;
        border-radius: 7px 7px 0 0;
        color: var(--dsw-alias-label-secondary);
        background: transparent;
      }
      .ht-terminal-tab:hover {
        background: var(--dsw-alias-interactive-bg-hover);
        color: var(--dsw-alias-label-primary);
      }
      .ht-terminal-tab[data-active] {
        border-color: var(--dsw-alias-border-l2);
        background: var(--dsw-alias-bg-layer-2);
        color: var(--dsw-alias-label-primary);
      }
      .ht-terminal-tab[data-active]::after {
        position: absolute;
        right: 26px;
        bottom: -0.5px;
        left: 6px;
        height: 2px;
        border-radius: 2px 2px 0 0;
        background: var(--dsw-alias-state-business-primary);
        content: '';
      }
      .ht-terminal-tab-main {
        display: block;
        min-width: 0;
        max-width: 150px;
        margin: 0;
        padding: 4px 4px 4px 10px;
        overflow: hidden;
        border: 0;
        border-radius: 7px 0 0 0;
        background: transparent;
        color: inherit;
        cursor: pointer;
        font: inherit;
        text-align: left;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .ht-terminal-tab-close {
        display: inline-flex;
        flex: none;
        align-items: center;
        justify-content: center;
        box-sizing: border-box;
        width: 24px;
        height: 100%;
        margin: 0;
        padding: 0 4px 1px 2px;
        border: 0;
        border-radius: 0 7px 0 0;
        background: transparent;
        color: var(--dsw-alias-label-tertiary);
        cursor: pointer;
        font: inherit;
        font-size: 15px;
        line-height: 1;
      }
      .ht-terminal-tab-close:hover {
        background: var(--dsw-alias-interactive-bg-hover);
        color: var(--dsw-alias-label-primary);
      }
      .ht-terminal-tool {
        display: inline-flex;
        flex: none;
        align-items: center;
        justify-content: center;
        box-sizing: border-box;
        min-width: 28px;
        height: 28px;
        margin: 0;
        padding: 0 6px;
        border: 0.5px solid var(--dsw-alias-border-l2);
        border-radius: 7px;
        background: transparent;
        color: var(--dsw-alias-label-secondary);
        cursor: pointer;
        font: inherit;
        font-size: 11px;
        line-height: 1;
      }
      .ht-terminal-tool:hover:not(:disabled) {
        background: var(--dsw-alias-interactive-bg-hover);
        color: var(--dsw-alias-label-primary);
      }
      .ht-terminal-tool:disabled {
        opacity: 0.45;
        cursor: default;
      }
      .ht-terminal-tool:focus-visible,
      .ht-terminal-tab-main:focus-visible,
      .ht-terminal-tab-close:focus-visible {
        outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
        outline-offset: 2px;
      }
      .ht-terminal-tool-plus {
        padding: 0 5px 2px;
        font-size: 16px;
      }
      .ht-terminal-toolbar-end {
        display: inline-flex;
        flex: none;
        align-items: center;
        gap: 4px;
      }
      .ht-terminal-font-size {
        min-width: 44px;
        color: var(--dsw-alias-label-tertiary);
        font-size: 11px;
        font-variant-numeric: tabular-nums;
        text-align: center;
        white-space: nowrap;
      }
      .ht-terminal-body {
        display: flex;
        flex: 1 1 0;
        flex-direction: column;
        min-width: 0;
        min-height: 0;
      }
      .ht-terminal-status {
        display: flex;
        flex: none;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
        box-sizing: border-box;
        min-height: 36px;
        padding: 5px 12px;
        border-bottom: 0.5px solid var(--dsw-alias-border-l1);
        background: var(--dsw-alias-bg-layer-2);
        color: var(--dsw-alias-label-secondary);
        font-size: 12px;
        line-height: 1.4;
      }
      .ht-terminal-button {
        box-sizing: border-box;
        margin: 0;
        padding: 2px 10px;
        border: 0.5px solid var(--dsw-alias-border-l2);
        border-radius: 6px;
        background: transparent;
        color: var(--dsw-alias-label-primary);
        cursor: pointer;
        font: inherit;
        font-size: 12px;
        line-height: 18px;
      }
      .ht-terminal-button:not(.ht-terminal-button-primary):hover {
        background: var(--dsw-alias-interactive-bg-hover);
      }
      .ht-terminal-button:focus-visible {
        outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
        outline-offset: 2px;
      }
      .ht-terminal-button-primary {
        border-color: transparent;
        background: var(--dsw-alias-brand-primary);
        color: var(--dsw-alias-bg-base);
      }
      .ht-terminal-button-primary:hover {
        opacity: 0.88;
      }
      .ht-terminal-loaderror {
        display: flex;
        flex: none;
        flex-wrap: wrap;
        align-items: center;
        gap: 10px;
        padding: 10px 12px;
        background: var(--dsw-alias-bg-layer-2);
        color: var(--dsw-alias-state-error-primary);
        font-size: 12px;
        line-height: 1.45;
      }
      .ht-terminal-loaderror-text {
        min-width: 0;
        margin: 0;
        overflow-wrap: anywhere;
      }
      .ht-terminal-error {
        flex: none;
        margin: 0;
        padding: 10px 12px;
        background: var(--dsw-alias-bg-layer-2);
        color: var(--dsw-alias-state-error-primary);
        font-size: 12px;
        line-height: 1.45;
        overflow-wrap: anywhere;
      }
      .ht-terminal-empty {
        display: flex;
        flex: 1;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 14px;
        min-height: 0;
        padding: 24px;
        background: var(--dsw-alias-bg-base);
        color: var(--dsw-alias-label-secondary);
        text-align: center;
      }
      .ht-terminal-empty-text {
        max-width: 42ch;
        margin: 0;
        overflow-wrap: anywhere;
      }
      .ht-terminal-empty-title {
        margin: 0;
        color: var(--dsw-alias-label-primary);
        font-size: 14px;
        font-weight: 500;
        line-height: 1.4;
      }
    `

    /** CSS for the composer slash-command button beside the built-in + menu. */
    const SLASH_COMMAND_CSS = `
      .ht-slash-button {
        display: grid;
        place-items: center;
        flex: none;
        box-sizing: border-box;
        width: 32px;
        height: 32px;
        margin: 0;
        padding: 0;
        border: none;
        border-radius: 999px;
        background: var(--dsw-specific-selector);
        color: var(--dsw-alias-label-primary);
        cursor: pointer;
        font: inherit;
      }
      .ht-slash-button:hover:not(:disabled) {
        background: var(--dsw-alias-interactive-bg-hover-solid);
      }
      .ht-slash-button:disabled {
        opacity: 0.5;
        cursor: default;
      }
      .ht-slash-button:focus-visible {
        outline: 2px solid var(--dsw-alias-state-business-primary);
        outline-offset: 2px;
      }
      .ht-slash-button svg { display: block; }
      /* Keep / immediately after the built-in +. Flex order is the only
         placement control the left slot leaves: the mode chips and the other
         left-slot controls move one group later, preserving their order. */
      [data-composer-card]:has(.ht-slash-button) div:has(> [data-slot="conversation.input.permission"]) {
        order: 1;
      }
      [data-composer-card]:has(.ht-slash-button) [data-slot="conversation.input.left"] [data-slot-item] > :not(.ht-slash-button) {
        order: 1;
      }
    `

    /** In-progress arc from the host's loading icon. */
    const PINNED_MESSAGE_ICON = '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke-width="1.4" aria-hidden="true"><path vector-effect="non-scaling-stroke" d="M12.596 12.596C11.687 13.5049 10.5288 14.1239 9.26798 14.3747C8.00716 14.6255 6.70028 14.4968 5.51261 14.0048C4.32494 13.5129 3.30981 12.6798 2.59557 11.611C1.88134 10.5421 1.50008 9.2855 1.5 7.99998C1.50008 6.71446 1.88134 5.45783 2.59557 4.38898C3.30981 3.32013 4.32494 2.48707 5.51261 1.99513C6.70028 1.50319 8.00716 1.37447 9.26798 1.62524C10.5288 1.87602 11.687 2.49502 12.596 3.40398" stroke="currentColor"></path></svg>'

    /** CSS for the pinned active-message bar above the Chat transcript. */
    const PINNED_MESSAGE_CSS = `
      .ht-pin {
        position: sticky;
        top: 0;
        z-index: 8;
        display: flex;
        flex: none;
        align-items: center;
        justify-content: center;
        box-sizing: border-box;
        width: 100%;
        padding: 4px calc(var(--dsh-composer-side-clearance, 8px) + 16px);
        background: var(--dsw-alias-bg-base);
      }
      .ht-pin[data-hidden] {
        display: none;
      }
      .ht-pin-inner {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
        box-sizing: border-box;
        width: min(100%, var(--dsh-chat-content-width, 100%));
        padding: 5px 14px;
        border-radius: var(--dsw-radius-xl);
        background: var(--dsw-specific-bubble);
        color: var(--dsw-alias-label-primary);
      }
      .ht-pin-icon {
        display: inline-flex;
        flex: none;
        color: var(--dsw-alias-label-primary);
      }
      .ht-pin-icon svg {
        display: block;
        animation: ht-pin-spin 900ms linear infinite;
      }
      @keyframes ht-pin-spin {
        to { transform: rotate(360deg); }
      }
      .ht-pin-text {
        min-width: 0;
        overflow: hidden;
        font-size: var(--dsh-content-font-size-secondary, 13px);
        font-weight: 500;
        line-height: 1.4;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      @media (prefers-reduced-motion: reduce) {
        .ht-pin-icon svg { animation: none; }
      }
    `

    /**
     * Build the composer slash-command button. It opens the built-in command
     * source through the input-trigger pipeline, so it shows the same available
     * commands as typing `/` or using the built-in + menu. It registers no
     * commands and makes no model call.
     * @param options.ctx - root Client context.
     * @param options.sessions - Client Session service.
     * @returns the compact composer control.
     */
    function createSlashCommandButton({ ctx, sessions }) {
      return function SlashCommandButton(props) {
        const t = typeof props.t === 'function' ? props.t : key => key
        const draft = props.useInput(snapshot => snapshot.draft)
        const inputActions = props.inputActions
        const sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''

        const open = () => {
          if (draft === undefined || inputActions === undefined || inputActions === null || sessionId === '') return
          const scope = sessions !== undefined && sessions !== null && typeof sessions.scope === 'function'
            ? sessions.scope(sessionId)
            : undefined
          const controller = resolveInputTriggerController(ctx, sessions, sessionId)
          if (controller !== undefined) {
            try {
              const menu = controller.menu?.getSnapshot?.()
              if (menu?.open === true && menu?.hit?.trigger === '/') {
                if (typeof controller.dismiss === 'function') controller.dismiss()
                return
              }
            } catch {
              // Fall through to the normal open path.
            }
          }
          const conversation = scope !== undefined && scope !== null && typeof scope.get === 'function'
            ? scope.get('conversation')
            : undefined
          let inputFace
          try {
            inputFace = conversation !== undefined
              && conversation !== null
              && conversation.input !== undefined
              && typeof conversation.input.for === 'function'
              ? conversation.input.for(scope)
              : undefined
          } catch {
            inputFace = undefined
          }
          if (inputFace !== undefined && inputFace !== null && typeof inputFace.focus === 'function') {
            try {
              inputFace.focus()
            } catch {
              // Focus is best-effort; the command menu still opens below.
            }
          }

          let currentDraft = draft
          if (
            inputFace !== undefined
            && inputFace !== null
            && inputFace.state !== undefined
            && inputFace.state !== null
            && typeof inputFace.state.getSnapshot === 'function'
          ) {
            try {
              const snapshot = inputFace.state.getSnapshot()
              if (snapshot !== undefined && snapshot !== null && typeof snapshot.draft === 'string') {
                currentDraft = snapshot.draft
              }
            } catch {
              // The hook snapshot above remains the fallback.
            }
          }
          let span
          try {
            span = inputActions.captureInsertion()
          } catch {
            return
          }
          if (controller !== undefined && typeof controller.toggleSource === 'function') {
            try {
              controller.toggleSource('command', {
                trigger: '/',
                query: '',
                quoted: false,
                position: currentDraft.slice(0, span.start).trim() === '' ? 'leading' : 'inline',
                span,
              })
              return
            } catch {
              // Fall through to inserting the slash; trigger detection can reopen the menu.
            }
          }
          inputActions.insertText('/', span)
        }

        if (draft === undefined || inputActions === undefined || inputActions === null) return null

        return React.createElement(React.Fragment, null,
          React.createElement('style', { key: 'style' }, SLASH_COMMAND_CSS),
          React.createElement('button', {
            key: 'button',
            type: 'button',
            className: 'ht-slash-button',
            'aria-label': t('slash.button'),
            'aria-haspopup': 'listbox',
            title: t('slash.button'),
            'data-harness-tweaks-slash': '',
            onMouseDown: event => { event.preventDefault() },
            onClick: open,
          },
          React.createElement('svg', {
            width: 15,
            height: 15,
            viewBox: '0 0 16 16',
            fill: 'none',
            'aria-hidden': 'true',
          },
          React.createElement('path', {
            d: 'M10.75 2.75L5.25 13.25',
            stroke: 'currentColor',
            strokeWidth: 1.5,
            strokeLinecap: 'round',
          }))))
      }
    }

    /**
     * Resolve one Session's command-menu controller without assuming the
     * input-trigger service was injected into this plugin.
     * @param ctx - root Client context.
     * @param sessions - Client Session service.
     * @param sessionId - Session identity.
     * @returns the controller, or undefined when it is not available.
     */
    function resolveInputTriggerController(ctx, sessions, sessionId) {
      if (
        sessionId === ''
        || sessions === undefined
        || sessions === null
        || typeof sessions.scope !== 'function'
      ) return undefined
      let scope
      try {
        scope = sessions.scope(sessionId)
      } catch {
        return undefined
      }
      if (scope === undefined || scope === null) return undefined
      const inputTriggers = typeof ctx.get === 'function' ? ctx.get('inputTriggers') : undefined
      if (
        inputTriggers === undefined
        || inputTriggers === null
        || typeof inputTriggers.sessionOf !== 'function'
      ) return undefined
      try {
        return inputTriggers.sessionOf(scope)
      } catch {
        return undefined
      }
    }

    /**
     * Locate the built-in composer + button in one composer card. The tool
     * row's first button is +; its mode row is found through the permission
     * slot it renders, avoiding localized labels and hashed class names.
     * @param card - composer card element.
     * @returns the + button, or null.
     */
    function findComposerPlus(card) {
      const permission = card.querySelector('[data-slot="conversation.input.permission"]')
        ?? card.querySelector('[data-slot="conversation.input.plan"]')
      const modes = permission === null || permission === undefined ? null : permission.parentElement
      const tools = modes === null ? null : modes.parentElement
      return tools === null ? null : tools.querySelector('button')
    }

    /**
     * Make a second click on the built-in + hide an open command menu. The
     * built-in toggle only closes a menu whose launcher flag is still set;
     * editor focus tracking can clear that flag while the menu remains open.
     * Catching the click in the capture phase, before + focuses and toggles,
     * closes the command list instead of reopening it.
     * @param ctx - root Client context.
     * @param sessions - Client Session service.
     * @returns the listener disposer.
     */
    function createCommandMenuToggle(ctx, sessions) {
      if (typeof document === 'undefined') return () => {}
      const onClickCapture = (event) => {
        if (event.defaultPrevented || event.button !== 0) return
        const target = event.target
        if (!(target instanceof Element)) return
        const button = target.closest('button')
        if (button === null) return
        const card = button.closest('[data-composer-card]')
        if (card === null || findComposerPlus(card) !== button) return
        const content = card.closest('[data-conversation-content]')
        const sessionId = content === null ? null : content.getAttribute('data-conversation-session')
        if (typeof sessionId !== 'string' || sessionId === '') return
        const controller = resolveInputTriggerController(ctx, sessions, sessionId)
        if (controller === undefined) return
        let menu
        try {
          menu = controller.menu?.getSnapshot?.()
        } catch {
          return
        }
        if (menu?.open !== true || menu?.hit?.trigger !== '/') return
        try {
          if (typeof controller.dismiss !== 'function') return
          controller.dismiss()
        } catch {
          return
        }
        event.preventDefault()
        event.stopPropagation()
      }
      document.addEventListener('click', onClickCapture, true)
      return () => { document.removeEventListener('click', onClickCapture, true) }
    }

    /**
     * Read the text of a user or steering Chat node. The text blocks match
     * the Chat renderer's user text; whitespace collapses to one line for the
     * pinned bar, which owns the visual ellipsis.
     * @param node - Chat node selected from the current Turn.
     * @returns the normalized message text, or an empty string.
     */
    function pinnedMessageText(node) {
      if (
        node === undefined
        || node === null
        || (node.kind !== 'user' && node.kind !== 'steering')
      ) return ''
      const content = node.data?.content
      if (!Array.isArray(content)) return ''
      const parts = []
      for (const block of content) {
        if (
          block !== undefined
          && block !== null
          && typeof block === 'object'
          && block.type === 'text'
          && typeof block.text === 'string'
        ) parts.push(block.text)
      }
      return parts.join('').replace(/\s+/g, ' ').trim()
    }

    /**
     * Find the visible Conversation content root for one Session.
     * @param doc - owning document.
     * @param sessionId - Session identity.
     * @returns the content root, or null when it is not mounted.
     */
    function findConversationContent(doc, sessionId) {
      let fallback = null
      for (const candidate of doc.querySelectorAll('[data-conversation-content]')) {
        if (candidate.getAttribute('data-conversation-session') !== sessionId) continue
        if (candidate.getClientRects().length > 0) return candidate
        if (fallback === null) fallback = candidate
      }
      return fallback
    }

    /**
     * Find the rendered user message for one Chat node key.
     * @param content - Conversation content root.
     * @param anchorKey - Chat node key of the active Turn message.
     * @returns the message bubble (or its flow row), or null.
     */
    function findPinnedMessageSource(content, anchorKey) {
      if (anchorKey === '') return null
      for (const element of content.querySelectorAll('[data-chat-node-key]')) {
        if (element.getAttribute('data-chat-node-key') !== anchorKey) continue
        const bubble = element.querySelector('[data-message-bubble]')
        return bubble === null ? element : bubble
      }
      return null
    }

    /**
     * Return the nearest scrolling ancestor of an element.
     * @param element - descendant of the transcript viewport.
     * @returns the scroll container, or null.
     */
    function scrollContainerOf(element) {
      if (typeof getComputedStyle !== 'function') return null
      let node = element.parentElement
      while (node !== null) {
        const overflow = getComputedStyle(node).overflowY
        if (overflow === 'auto' || overflow === 'scroll' || overflow === 'overlay') return node
        node = node.parentElement
      }
      return null
    }

    /**
     * Whether a message sits in the transcript frame with the pinned bar
     * removed. The bar is in flow, so subtracting its height turns a rect
     * measured while the bar is visible into the equivalent hidden-bar frame.
     * @param message - message bubble.
     * @param scroller - transcript scrollport.
     * @param composer - composer seat inside the scrollport, when present.
     * @param barOffset - height the pinned bar currently adds to the chat flow.
     * @returns true when at least part of the message is inside that frame.
     */
    function isChatMessageInFrame(message, scroller, composer, barOffset) {
      if (message === null || scroller === null) return false
      const messageRect = message.getBoundingClientRect()
      if (messageRect.width <= 0 || messageRect.height <= 0) return false
      const scrollerRect = scroller.getBoundingClientRect()
      let bottom = scrollerRect.bottom
      if (composer !== null && scroller.contains(composer)) {
        const composerRect = composer.getBoundingClientRect()
        if (composerRect.height > 0) bottom = Math.min(bottom, composerRect.top)
      }
      return messageRect.bottom - barOffset > scrollerRect.top
        && messageRect.top - barOffset < bottom
    }

    /**
     * Build the headless Session-header utility that pins the user message
     * of the current running Turn. The Chat view has no free slot at the top
     * of the transcript (the aside slot is owned by the Session panel), so the
     * bar is placed as a sticky child of the Chat frame. It hides while the
     * source message is in frame and only observes the Conversation DOM while
     * the active Turn has message text to show.
     * @returns a null-rendering component with the DOM side effect.
     */
    function createPinnedMessage() {
      return function PinnedMessage(props) {
        const running = props.useSession(snapshot => snapshot?.running === true)
        const anchorKey = props.useChat(snapshot => {
          const items = snapshot?.navigation?.items?.()
          const latest = items === undefined ? undefined : items[items.length - 1]
          return typeof latest?.anchorKey === 'string' ? latest.anchorKey : ''
        })
        const anchorNode = props.useChat(snapshot => {
          if (anchorKey === '') return undefined
          return snapshot?.nodes?.get?.(anchorKey)
        })
        const message = React.useMemo(
          () => running ? pinnedMessageText(anchorNode) : '',
          [anchorNode, running],
        )
        const sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''

        React.useEffect(() => {
          if (message === '' || sessionId === '' || typeof document === 'undefined') return undefined
          const content = findConversationContent(document, sessionId)
          if (content === null) return undefined

          const style = document.createElement('style')
          style.setAttribute('data-harness-tweaks-pin-style', '')
          style.textContent = PINNED_MESSAGE_CSS
          document.head.append(style)

          const bar = document.createElement('div')
          bar.className = 'ht-pin'
          bar.setAttribute('data-harness-tweaks-pin', '')
          const inner = document.createElement('div')
          inner.className = 'ht-pin-inner'
          const icon = document.createElement('span')
          icon.className = 'ht-pin-icon'
          icon.setAttribute('aria-hidden', 'true')
          icon.innerHTML = PINNED_MESSAGE_ICON
          const text = document.createElement('span')
          text.className = 'ht-pin-text'
          text.setAttribute('dir', 'auto')
          text.textContent = message
          inner.append(icon, text)
          bar.append(inner)

          let currentAside = null
          let disposed = false
          let barVisible = true
          let barHeight = 0
          let source = null
          let sourceScroller = null
          let composerSeat = content.querySelector('[data-composer-seat]')
          let pendingFrame = null
          let checking = false
          const windowObject = typeof window === 'undefined' ? null : window
          const requestFrame = windowObject !== null && typeof windowObject.requestAnimationFrame === 'function'
            ? callback => windowObject.requestAnimationFrame(callback)
            : null
          const cancelFrame = windowObject !== null && typeof windowObject.cancelAnimationFrame === 'function'
            ? id => windowObject.cancelAnimationFrame(id)
            : null

          const scheduleCheck = () => {
            if (disposed) return
            if (requestFrame === null) {
              if (checking) return
              checking = true
              updateVisibility()
              checking = false
              return
            }
            if (pendingFrame !== null) return
            pendingFrame = requestFrame(() => {
              pendingFrame = null
              updateVisibility()
            })
          }

          const updateVisibility = () => {
            if (disposed || !bar.isConnected) return
            if (barVisible) {
              const height = bar.getBoundingClientRect().height
              if (height > 0) barHeight = height
            }
            if (source === null || !source.isConnected || !content.contains(source)) {
              source = findPinnedMessageSource(content, anchorKey)
              sourceScroller = null
            }
            if (
              source !== null
              && (sourceScroller === null || !sourceScroller.isConnected || !sourceScroller.contains(source))
            ) {
              sourceScroller = scrollContainerOf(source)
            }
            if (composerSeat === null || !composerSeat.isConnected) {
              composerSeat = content.querySelector('[data-composer-seat]')
            }
            const inFrame = source !== null && sourceScroller !== null
              ? isChatMessageInFrame(source, sourceScroller, composerSeat, barVisible ? barHeight : 0)
              : false
            if (inFrame && barVisible) {
              bar.setAttribute('data-hidden', '')
              barVisible = false
              scheduleCheck()
            } else if (!inFrame && !barVisible) {
              bar.removeAttribute('data-hidden')
              barVisible = true
              const height = bar.getBoundingClientRect().height
              if (height > 0) barHeight = height
              scheduleCheck()
            }
          }

          const findAside = () => content.querySelector('[data-chat-aside]')
          const asideConnected = () => currentAside !== null
            && currentAside.isConnected
            && content.contains(currentAside)
          const ensurePlacement = () => {
            if (!asideConnected()) return false
            const parent = currentAside.parentElement
            if (parent === null) return false
            if (bar.parentElement !== parent || bar.previousElementSibling !== currentAside) {
              parent.insertBefore(bar, currentAside.nextSibling)
            }
            return true
          }
          const sync = () => {
            if (disposed) return
            if (!asideConnected()) {
              currentAside = findAside()
              if (currentAside === null) {
                if (bar.parentElement !== null) bar.remove()
                return
              }
            }
            if (!ensurePlacement()) {
              currentAside = null
              if (bar.parentElement !== null) bar.remove()
            }
          }
          const observer = new MutationObserver(() => {
            if (disposed) return
            const barWasConnected = bar.isConnected
            if (currentAside !== null && (!currentAside.isConnected || !content.contains(currentAside))) {
              currentAside = null
            }
            if (currentAside === null) {
              sync()
            } else if (bar.parentElement !== currentAside.parentElement || bar.previousElementSibling !== currentAside) {
              const parent = currentAside.parentElement
              if (parent === null) {
                currentAside = null
                if (bar.parentElement !== null) bar.remove()
              } else {
                parent.insertBefore(bar, currentAside.nextSibling)
              }
            }
            if (!barWasConnected && bar.isConnected) updateVisibility()
            else scheduleCheck()
          })
          sync()
          observer.observe(content, { childList: true, subtree: true })
          const onViewportChange = () => { scheduleCheck() }
          content.addEventListener('scroll', onViewportChange, { capture: true, passive: true })
          if (windowObject !== null) {
            windowObject.addEventListener('resize', onViewportChange, { passive: true })
          }
          updateVisibility()
          scheduleCheck()
          return () => {
            disposed = true
            observer.disconnect()
            content.removeEventListener('scroll', onViewportChange, true)
            if (windowObject !== null) {
              windowObject.removeEventListener('resize', onViewportChange)
            }
            if (pendingFrame !== null && cancelFrame !== null) cancelFrame(pendingFrame)
            if (bar.parentElement !== null) bar.remove()
            if (style.parentElement !== null) style.remove()
          }
        }, [anchorKey, message, sessionId])

        return null
      }
    }

    /**
     * Build the compact Session details slot component. Every projection and
     * hook is subscribed here; each rendered block is optional on its own
     * settings toggle.
     * @param options.settings - plugin settings store.
     * @returns the session view component.
     */
    function createSessionDetailsView({ settings }) {
      return function SessionDetailsView(props) {
        const t = typeof props.t === 'function' ? props.t : (key => key)
        const current = useSnapshot(settings.subscribe, settings.get)
        const sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''
        const blockSettings = current.sessionDetailsBlocks ?? {}
        const show = id => current.sessionDetails !== false && blockSettings[id] !== false
        const showSession = show('session')
        const showInstructions = show('instructions')
        const showGoal = show('goal')
        const showLocation = show('location')
        const showTools = show('tools')
        const showProgress = show('progress')

        const selectSessionRow = React.useCallback((state) => {
          if (state === null || state === undefined || typeof state !== 'object') return null
          const row = state.byId?.[sessionId]
          return row !== undefined && row !== null && typeof row === 'object' ? row : null
        }, [sessionId])
        const selectRunning = React.useCallback(
          state => state !== null && state !== undefined && state.running === true,
          [],
        )
        const selectSessionStatus = React.useCallback((state) => {
          if (state === null || state === undefined) return 'loading'
          if (state.running === true) return 'running'
          if (
            state.openState === 'error'
            || (state.openError !== null && state.openError !== undefined)
            || (state.promptError !== null && state.promptError !== undefined)
            || (typeof state.lastAgentError === 'string' && state.lastAgentError !== '')
          ) return 'error'
          if (state.openState === 'loading' || state.openState === 'cold') return 'loading'
          if (state.blank === true) return 'blank'
          return 'ready'
        }, [])
        const selectMcp = React.useCallback(snapshot => snapshot, [])

        const sessionRow = props.useSessions(selectSessionRow)
        const running = props.useSession(selectRunning)
        const sessionStatus = props.useSession(selectSessionStatus)
        const title = props.useProjection('title')
        const modelSelection = props.useProjection('modelSelection')
        const agentPreset = props.useProjection('agentPreset')
        const permissions = props.useProjection('permissions')
        const goal = props.useProjection('goal')
        const plan = props.useProjection('plan')
        const todos = props.useProjection('todos')
        const workingDirectory = props.useProjection('workingDirectory')
        const workingDirectoryHost = props.useProjection('workingDirectoryHost')
        const sessionStats = props.useProjection('sessionStats')
        const tokenUsage = props.useProjection('tokenUsage')
        const contextPressure = props.useProjection('contextPressure')
        const contextBreakdown = props.useProjection('contextBreakdown')
        const mcp = props.useMcp(selectMcp)

        const hostNeeded = showInstructions || showTools || showProgress
        const [hostRevision, setHostRevision] = React.useState(0)
        const hostDetails = useSessionLogDetails(sessionId, hostNeeded, hostRevision)
        const wasRunningRef = React.useRef(running)
        React.useEffect(() => {
          if (hostNeeded && wasRunningRef.current && !running) {
            setHostRevision(value => value + 1)
          }
          wasRunningRef.current = running
        }, [running, hostNeeded])

        const toolsEnabled = showTools
        const ensureMcp = props.ensure
        const releaseMcp = props.release
        React.useEffect(() => {
          if (!toolsEnabled || typeof ensureMcp !== 'function' || typeof releaseMcp !== 'function') {
            return undefined
          }
          ensureMcp()
          return () => { releaseMcp() }
        }, [toolsEnabled, ensureMcp, releaseMcp])

        const [expanded, setExpanded] = React.useState({})
        const toggleExpanded = (key) => {
          setExpanded(previous => ({ ...previous, [key]: previous[key] !== true }))
        }
        const refreshHost = () => { setHostRevision(value => value + 1) }
        React.useEffect(() => { setExpanded({}) }, [sessionId])

        const cwd = typeof workingDirectory === 'string' && workingDirectory !== ''
          ? workingDirectory
          : typeof sessionRow?.projectionValues?.workingDirectory === 'string'
            && sessionRow.projectionValues.workingDirectory !== ''
            ? sessionRow.projectionValues.workingDirectory
            : typeof sessionRow?.cwd === 'string'
              ? sessionRow.cwd
              : ''
        const remoteHost = workingDirectoryHost !== null
          && workingDirectoryHost !== undefined
          && typeof workingDirectoryHost === 'object'
          ? workingDirectoryHost
          : null
        const gitCwd = showLocation && remoteHost === null && cwd !== '' ? cwd : ''
        const git = useGitSummary(gitCwd)

        /** Render one compact key/value row. */
        const detailRow = (key, label, value, titleText) => React.createElement('div', {
          className: 'ht-details-row',
          key,
        },
        React.createElement('span', { className: 'ht-details-label' }, label),
        React.createElement('div', {
          className: 'ht-details-value',
          title: typeof titleText === 'string' && titleText !== '' ? titleText : undefined,
        }, value))

        /** Render one compact section with an optional right-aligned meta. */
        const detailsSection = (key, heading, meta, content) => React.createElement('section', {
          className: 'ht-details-block',
          key,
        },
        React.createElement('div', { className: 'ht-details-block-head' },
          React.createElement('h2', { className: 'ht-details-block-title' }, heading),
          typeof meta === 'string' && meta !== ''
            ? React.createElement('span', { className: 'ht-details-block-meta' }, meta)
            : null),
        content)

        /** Render one small status/scope chip. */
        const chip = (key, text, tone, titleText) => React.createElement('span', {
          key,
          className: 'ht-details-chip',
          'data-tone': tone,
          title: typeof titleText === 'string' && titleText !== '' ? titleText : undefined,
        }, text)

        /** Render an inline toggle that expands one preview list. */
        const toggleLink = (stateKey, reactKey, label, blockLink = false, ariaLabel = '') => React.createElement('button', {
          type: 'button',
          key: reactKey,
          className: blockLink ? 'ht-details-link ht-details-block-link' : 'ht-details-link',
          'aria-expanded': expanded[stateKey] === true,
          'aria-label': typeof ariaLabel === 'string' && ariaLabel !== '' ? ariaLabel : undefined,
          onClick: () => { toggleExpanded(stateKey) },
        }, label)

        const renderSessionBlock = () => {
          const rawTitle = typeof title === 'string' && title.trim() !== ''
            ? title.trim()
            : typeof sessionRow?.title === 'string' && sessionRow.title.trim() !== ''
              ? sessionRow.title.trim()
              : typeof sessionRow?.projectionValues?.title === 'string'
                ? sessionRow.projectionValues.title.trim()
                : ''
          const titleText = rawTitle === '' ? t('details.session.untitled') : rawTitle
          const model = modelSelection?.next ?? modelSelection?.lastUsed ?? null
          const modelName = model !== null && typeof model === 'object'
            ? [model.provider, model.model]
              .filter(part => typeof part === 'string' && part !== '')
              .join('/')
            : ''
          const modelText = modelName === ''
            ? ''
            : modelName + (typeof model.reasoningEffort === 'string' && model.reasoningEffort !== ''
              ? ' · ' + model.reasoningEffort
              : '')
          const rows = []
          if (modelText !== '') {
            rows.push(detailRow('model', t('details.label.model'),
              React.createElement('span', { className: 'ht-details-ellipsis', title: modelText }, modelText)))
          }
          if (typeof agentPreset === 'string' && agentPreset !== '') {
            rows.push(detailRow('preset', t('details.label.preset'), agentPreset, agentPreset))
          }
          if (
            permissions !== null
            && permissions !== undefined
            && typeof permissions.currentValue === 'string'
            && permissions.currentValue !== ''
          ) {
            rows.push(detailRow('permissions', t('details.label.permissions'), permissions.currentValue, permissions.currentValue))
          }
          const originKey = sessionRow?.origin === 'subagent'
            ? 'details.origin.subagent'
            : sessionRow?.origin === 'side'
              ? 'details.origin.side'
              : sessionRow?.origin === 'rewind'
                ? 'details.origin.rewind'
                : ''
          const parent = typeof sessionRow?.parentId === 'string' && sessionRow.parentId !== ''
            ? sessionRow.parentId
            : typeof sessionRow?.parentSessionId === 'string' && sessionRow.parentSessionId !== ''
              ? sessionRow.parentSessionId
              : ''
          const parentShort = parent === ''
            ? ''
            : (parent.replace(/^session-/i, '') || parent).slice(0, 8)
          const originValue = [
            originKey === '' ? '' : t(originKey),
            parent === '' ? '' : '#' + parentShort,
          ].filter(part => part !== '').join(' · ')
          if (originValue !== '') {
            rows.push(detailRow('origin', t('details.label.origin'), originValue, parent !== '' ? parent : undefined))
          }
          const status = sessionStatus === 'running'
            ? { key: 'details.status.running', tone: 'running' }
            : sessionStatus === 'error'
              ? { key: 'details.status.error', tone: 'error' }
              : sessionStatus === 'loading'
                ? { key: 'details.status.loading', tone: 'muted' }
                : sessionStatus === 'blank'
                  ? { key: 'details.status.blank', tone: 'muted' }
                  : { key: 'details.status.ready', tone: 'muted' }
          return detailsSection('session', t('details.block.session'), '',
            React.createElement(React.Fragment, null,
              React.createElement('div', { className: 'ht-details-session-title' },
                React.createElement('span', { title: titleText }, titleText),
                chip('status', t(status.key), status.tone)),
              rows.length > 0
                ? React.createElement('div', { className: 'ht-details-rows' }, rows)
                : null))
        }
        const renderInstructionsBlock = () => {
          const data = hostDetails.data
          const instructions = data !== null && Array.isArray(data.instructions)
            ? data.instructions.filter(file => (
              file !== null
              && typeof file === 'object'
              && typeof file.path === 'string'
              && file.path !== ''
            ))
            : []
          const requirements = data !== null && Array.isArray(data.requirements)
            ? data.requirements.filter(item => (
              item !== null
              && typeof item === 'object'
              && typeof item.text === 'string'
              && item.text !== ''
            ))
            : []
          const requirementCount = data !== null && typeof data.requirementCount === 'number'
            ? data.requirementCount
            : requirements.length
          if (data === null) return null
          const fileCount = data !== null && typeof data.instructionFileCount === 'number'
            ? data.instructionFileCount
            : instructions.length
          const ruleCount = data !== null && typeof data.instructionRuleCount === 'number'
            ? data.instructionRuleCount
            : instructions.reduce((sum, file) => sum + (Array.isArray(file.rules) ? file.rules.length : 0), 0)
          const meta = data === null
            ? ''
            : t('details.instructions.files', { count: fileCount })
              + ' · '
              + t('details.instructions.rules', { count: ruleCount })
          const children = []

          if (data !== null) {
            if (instructions.length === 0 && requirements.length === 0) {
              children.push(React.createElement('div', {
                className: 'ht-details-notice',
                key: 'empty',
              }, t('details.instructions.empty')))
            }

            if (instructions.length > 0) {
              const fileLimit = expanded.files ? instructions.length : Math.min(instructions.length, 4)
              const fileNodes = instructions.slice(0, fileLimit).map((file, index) => {
                const rules = Array.isArray(file.rules)
                  ? file.rules.filter(rule => typeof rule === 'string' && rule !== '')
                  : []
                const trueRuleCount = typeof file.ruleCount === 'number' ? file.ruleCount : rules.length
                const fileKey = 'file:' + file.path + ':' + index
                const fileOpen = expanded[fileKey] === true
                const visibleRules = fileOpen ? rules : rules.slice(0, 2)
                const fileChildren = [
                  React.createElement('div', {
                    className: 'ht-details-file-head',
                    key: 'head',
                  },
                  React.createElement('span', {
                    className: 'ht-details-path',
                    title: file.path,
                  }, file.path),
                  chip(
                    'scope',
                    t(file.scopeKind === 'user' ? 'details.scope.user' : 'details.scope.project'),
                    'muted',
                  ),
                  React.createElement('span', { className: 'ht-details-block-meta' },
                    t('details.instructions.rules', {
                      count: trueRuleCount,
                    }))),
                ]
                if (visibleRules.length > 0) {
                  fileChildren.push(React.createElement('ul', {
                    className: 'ht-details-rules',
                    key: 'rules',
                  }, visibleRules.map((rule, ruleIndex) => React.createElement('li', {
                    key: ruleIndex,
                    title: rule,
                  }, rule))))
                }
                if (rules.length > 2) {
                  const hidden = rules.length - 2
                  const moreLabel = fileOpen ? t('details.less') : t('details.more', { count: hidden })
                  fileChildren.push(toggleLink(
                    fileKey,
                    'more',
                    moreLabel,
                    false,
                    file.path + ' — ' + moreLabel,
                  ))
                }
                if (file.truncated === true && rules.length < trueRuleCount && (fileOpen || rules.length <= 2)) {
                  fileChildren.push(React.createElement('div', {
                    className: 'ht-details-notice',
                    key: 'truncated',
                  }, t('details.instructions.truncated', {
                    shown: rules.length,
                    total: trueRuleCount,
                  })))
                }
                return React.createElement('div', {
                  className: 'ht-details-file',
                  key: fileKey,
                }, fileChildren)
              })
              children.push(React.createElement('div', {
                className: 'ht-details-file-list',
                key: 'files',
              }, fileNodes))
              if (instructions.length > 4) {
                const filesLabel = expanded.files
                  ? t('details.less')
                  : t('details.more', { count: instructions.length - 4 })
                children.push(toggleLink(
                  'files',
                  'files-more',
                  filesLabel,
                  true,
                  t('details.block.instructions') + ' — ' + filesLabel,
                ))
              }
              if (fileCount > instructions.length) {
                children.push(React.createElement('div', {
                  className: 'ht-details-notice',
                  key: 'files-truncated',
                }, t('details.instructions.filesTruncated', {
                  shown: instructions.length,
                  total: fileCount,
                })))
              }
            }

            if (requirements.length > 0) {
              children.push(React.createElement('div', {
                className: 'ht-details-subhead',
                key: 'messages-head',
              },
              React.createElement('span', {
                title: t('details.instructions.fromMessagesHint'),
              }, t('details.instructions.fromMessages')),
              React.createElement('span', {
                className: 'ht-details-block-meta',
              }, t('details.instructions.found', { count: requirementCount }))))
              children.push(React.createElement('div', {
                className: 'ht-details-hint',
                key: 'messages-hint',
              }, t('details.instructions.fromMessagesHint')))
              children.push(React.createElement('ul', {
                className: 'ht-details-requirements',
                key: 'messages',
              }, requirements.map((requirement, index) => {
                const time = typeof requirement.time === 'number' && requirement.time > 0
                  ? new Date(requirement.time).toLocaleString()
                  : ''
                return React.createElement('li', {
                  key: 'requirement:' + index,
                  className: 'ht-details-requirement',
                  title: time === '' ? requirement.text : requirement.text + '\n' + time,
                }, requirement.text)
              })))
              if (requirementCount > requirements.length) {
                children.push(React.createElement('div', {
                  className: 'ht-details-notice',
                  key: 'requirements-truncated',
                }, t('details.instructions.requirementsTruncated', {
                  shown: requirements.length,
                  total: requirementCount,
                })))
              }
            }
          }

          return detailsSection('instructions', t('details.block.instructions'), meta, children)
        }
        const renderGoalBlock = () => {
          const goalSnapshot = goal !== null
            && goal !== undefined
            && typeof goal === 'object'
            && goal.goal !== null
            && goal.goal !== undefined
            && typeof goal.goal === 'object'
            ? goal.goal
            : null
          const objective = goalSnapshot !== null && typeof goalSnapshot.objective === 'string'
            ? goalSnapshot.objective.trim()
            : ''
          const phase = goalSnapshot !== null && typeof goalSnapshot.phase === 'string'
            ? goalSnapshot.phase
            : ''
          const planActive = plan !== null && plan !== undefined && typeof plan === 'object' && plan.active === true
          const planPending = plan !== null && plan !== undefined && typeof plan === 'object' && plan.pending === true
          const todoItems = Array.isArray(todos)
            ? todos.filter(item => (
              item !== null
              && typeof item === 'object'
              && typeof item.content === 'string'
              && item.content !== ''
            ))
            : []
          if (objective === '' && !planActive && !planPending && todoItems.length === 0) return null

          const rows = []
          if (objective !== '') {
            const phaseKey = phase === 'active'
              ? 'details.goal.active'
              : phase === 'paused'
                ? 'details.goal.paused'
                : phase === 'blocked'
                  ? 'details.goal.blocked'
                  : phase === 'complete'
                    ? 'details.goal.complete'
                    : ''
            const phaseLabel = phaseKey === '' ? phase : t(phaseKey)
            const phaseTone = phase === 'active'
              ? 'running'
              : phase === 'paused' || phase === 'blocked'
                ? 'warn'
                : 'muted'
            const blockedReason = goalSnapshot !== null
              && goalSnapshot.blockedReason !== null
              && goalSnapshot.blockedReason !== undefined
              && typeof goalSnapshot.blockedReason === 'object'
              && typeof goalSnapshot.blockedReason.message === 'string'
              ? goalSnapshot.blockedReason.message
              : ''
            rows.push(detailRow('goal', t('details.label.goal'),
              React.createElement('div', { className: 'ht-details-inline' },
                React.createElement('span', {
                  className: 'ht-details-goal-objective',
                  title: objective,
                }, objective),
                phaseLabel === ''
                  ? null
                  : chip('goal-phase', phaseLabel, phaseTone, blockedReason)),
              objective))
          }

          if (planActive || planPending) {
            const planNodes = []
            if (planActive) planNodes.push(chip('plan-active', t('details.plan.on'), 'business'))
            if (planPending) planNodes.push(chip('plan-pending', t('details.plan.pending'), 'muted'))
            rows.push(detailRow('plan', t('details.label.plan'),
              React.createElement('div', { className: 'ht-details-inline' }, planNodes)))
          }

          if (todoItems.length > 0) {
            const rank = status => (status === 'in_progress' ? 0 : status === 'pending' ? 1 : 2)
            const sorted = todoItems.slice().sort((left, right) => rank(left.status) - rank(right.status))
            const completed = sorted.filter(item => item.status === 'completed').length
            const visible = expanded.todos ? sorted : sorted.slice(0, 2)
            const todoNodes = visible.map((item, index) => {
              const status = item.status === 'completed'
                ? 'completed'
                : item.status === 'in_progress'
                  ? 'in_progress'
                  : 'pending'
              const glyph = status === 'completed' ? '✓' : status === 'in_progress' ? '●' : '○'
              const statusLabel = t(
                status === 'completed'
                  ? 'details.todo.completed'
                  : status === 'in_progress'
                    ? 'details.todo.in_progress'
                    : 'details.todo.pending',
              )
              return React.createElement('li', {
                key: 'todo:' + index,
                className: 'ht-details-todo',
                'data-status': status,
              },
              React.createElement('span', {
                className: 'ht-details-todo-status',
                title: statusLabel,
                role: 'img',
                'aria-label': statusLabel,
              }, glyph),
              React.createElement('span', null, item.content))
            })
            const todoValue = [
              chip('todo-progress', t('details.todos.progress', {
                done: completed,
                total: sorted.length,
              }), 'muted'),
            ]
            if (todoNodes.length > 0) {
              todoValue.push(React.createElement('ul', {
                className: 'ht-details-todos',
                key: 'todos',
              }, todoNodes))
            }
            if (sorted.length > 2) {
              const moreLabel = expanded.todos
                ? t('details.less')
                : t('details.more', { count: sorted.length - 2 })
              todoValue.push(toggleLink(
                'todos',
                'todos-more',
                moreLabel,
                true,
                t('details.label.todos') + ' — ' + moreLabel,
              ))
            }
            rows.push(detailRow('todos', t('details.label.todos'),
              React.createElement(React.Fragment, null, todoValue)))
          }

          return detailsSection(
            'goal',
            t('details.block.goal'),
            '',
            React.createElement('div', { className: 'ht-details-rows' }, rows),
          )
        }
        const renderLocationBlock = () => {
          const rows = []
          if (cwd !== '') {
            rows.push(detailRow(
              'folder',
              t('details.label.location'),
              React.createElement('span', {
                className: 'ht-details-ellipsis',
                title: cwd,
              }, cwd),
              cwd,
            ))
          }
          if (remoteHost !== null) {
            const hostId = typeof remoteHost.id === 'string' ? remoteHost.id : ''
            const hostCwd = typeof remoteHost.cwd === 'string' ? remoteHost.cwd : ''
            if (hostId !== '') {
              rows.push(detailRow(
                'host',
                t('details.label.host'),
                React.createElement('span', {
                  className: 'ht-details-ellipsis',
                  title: hostCwd === '' ? hostId : hostId + ' · ' + hostCwd,
                }, hostId),
                hostCwd === '' ? hostId : hostId + ' · ' + hostCwd,
              ))
            }
          }
          if (gitCwd !== '') {
            const data = git.data
            let value = null
            let titleText = ''
            if (data === null) {
              if (git.loading) value = t('git.loading')
              else if (git.error !== null) value = t('git.statusError')
            } else if (data.available === false) {
              value = t('git.statusError')
            } else if (data.repo !== true) {
              value = data.error !== '' ? t('git.statusError') : t('git.notRepo')
            } else {
              const branch = data.detached || data.branch === ''
                ? t('git.detached')
                : gitVisibleName(data.branch)
              const upstream = typeof data.upstream === 'string' && data.upstream !== ''
                ? gitVisibleName(data.upstream)
                : ''
              const branchText = upstream === '' ? branch : branch + ' → ' + upstream
              const chips = [
                data.dirty === true
                  ? chip(
                    'dirty',
                    t('details.git.dirty', { count: data.changedFiles }),
                    'warn',
                    t('git.dirtyCount', { count: data.changedFiles }),
                  )
                  : chip('clean', t('details.git.clean'), 'muted', t('git.clean')),
              ]
              if (data.unpushed > 0) {
                chips.push(chip(
                  'unpushed',
                  '↑' + String(data.unpushed),
                  'business',
                  t('git.unpushedCount', { count: data.unpushed }),
                ))
              }
              value = React.createElement('div', { className: 'ht-details-inline' },
                React.createElement('span', {
                  className: 'ht-details-ellipsis',
                  title: branchText,
                }, branchText),
                chips)
              titleText = branchText
            }
            if (value !== null) {
              rows.push(detailRow(
                'git',
                t('details.label.git'),
                value,
                typeof value === 'string' ? value : titleText,
              ))
            }
          }
          if (rows.length === 0) return null
          return detailsSection(
            'location',
            t('details.block.location'),
            '',
            React.createElement('div', { className: 'ht-details-rows' }, rows),
          )
        }
        const renderToolsBlock = () => {
          const data = hostDetails.data
          const skillSummary = data !== null && data.skills !== null && data.skills !== undefined && typeof data.skills === 'object'
            ? data.skills
            : null
          const skillItems = skillSummary !== null && Array.isArray(skillSummary.items)
            ? skillSummary.items.filter(item => (
              item !== null
              && typeof item === 'object'
              && typeof item.name === 'string'
              && item.name !== ''
            ))
            : []
          const skillCount = skillSummary !== null && typeof skillSummary.count === 'number'
            ? skillSummary.count
            : skillItems.length
          const toolItems = data !== null && Array.isArray(data.tools)
            ? data.tools.filter(item => (
              item !== null
              && typeof item === 'object'
              && typeof item.name === 'string'
              && item.name !== ''
            ))
            : []
          const toolCallCount = data !== null
            && data.counts !== null
            && data.counts !== undefined
            && typeof data.counts === 'object'
            && typeof data.counts.toolCalls === 'number'
            ? data.counts.toolCalls
            : 0
          const toolNameCount = data !== null && typeof data.toolNameCount === 'number'
            ? data.toolNameCount
            : toolItems.length
          const mcpServers = Array.isArray(mcp?.servers)
            ? mcp.servers.filter(server => (
              server !== null
              && typeof server === 'object'
              && typeof server.name === 'string'
              && server.name !== ''
            ))
            : []
          const mcpStatus = typeof mcp?.status === 'string' ? mcp.status : 'idle'
          const mcpError = typeof mcp?.error === 'string' ? mcp.error : ''
          const rows = []
          const notes = []

          if (skillCount > 0) {
            const showAll = expanded.skills === true
            const visible = showAll ? skillItems : skillItems.slice(0, 4)
            const names = visible.map(item => item.name).join(', ')
            const valueText = names === ''
              ? String(skillCount)
              : String(skillCount) + ' — ' + names
            const moreLabel = skillItems.length > 4
              ? showAll
                ? t('details.less')
                : t('details.more', { count: skillItems.length - 4 })
              : ''
            const allTitle = skillItems
              .map(item => (
                typeof item.description === 'string' && item.description !== ''
                  ? item.name + ': ' + item.description
                  : item.name
              ))
              .join('\n')
            rows.push(detailRow('skills', t('details.label.skills'),
              React.createElement(React.Fragment, null,
                React.createElement('span', {
                  title: allTitle === '' ? undefined : allTitle,
                }, valueText),
                skillItems.length > 4
                  ? toggleLink(
                    'skills',
                    'skills-more',
                    moreLabel,
                    false,
                    t('details.label.skills') + ' — ' + moreLabel,
                  )
                  : null),
              allTitle))
            if (skillCount > skillItems.length) {
              notes.push(React.createElement('div', {
                className: 'ht-details-notice',
                key: 'skills-truncated',
              }, t('details.tools.skillsTruncated', {
                shown: skillItems.length,
                total: skillCount,
              })))
            }
          }

          if (mcpServers.length > 0) {
            const enabled = mcpServers.filter(server => server.enabled === true).length
            const showAll = expanded.mcp === true
            const visible = showAll ? mcpServers : mcpServers.slice(0, 4)
            const formatServer = server => server.name
              + (server.enabled === true ? '' : ' · ' + t('details.tools.disabled'))
            const names = visible.map(formatServer).join(', ')
            const allTitle = mcpServers.map(formatServer).join(', ')
            const valueText = t('details.tools.mcpValue', { enabled, total: mcpServers.length })
              + (names === '' ? '' : ' — ' + names)
            const moreLabel = mcpServers.length > 4
              ? showAll
                ? t('details.less')
                : t('details.more', { count: mcpServers.length - 4 })
              : ''
            rows.push(detailRow('mcp', t('details.label.mcp'),
              React.createElement(React.Fragment, null,
                React.createElement('span', {
                  title: allTitle === '' ? undefined : allTitle,
                }, valueText),
                mcpServers.length > 4
                  ? toggleLink(
                    'mcp',
                    'mcp-more',
                    moreLabel,
                    false,
                    t('details.label.mcp') + ' — ' + moreLabel,
                  )
                  : null),
              allTitle))
          } else if (mcpStatus === 'error') {
            rows.push(detailRow(
              'mcp',
              t('details.label.mcp'),
              React.createElement('span', {
                className: 'ht-details-notice',
                'data-tone': 'error',
              }, t('details.tools.mcpError')),
              mcpError,
            ))
          }

          if (toolCallCount > 0) {
            const showAll = expanded.toolNames === true
            const visible = showAll ? toolItems : toolItems.slice(0, 4)
            const names = visible.map(item => item.name).join(', ')
            const valueText = names === ''
              ? String(toolCallCount)
              : String(toolCallCount) + ' — ' + names
            const moreLabel = toolItems.length > 4
              ? showAll
                ? t('details.less')
                : t('details.more', { count: toolItems.length - 4 })
              : ''
            const allTitle = toolItems.map(item => item.name + ' × ' + String(item.count)).join(', ')
            rows.push(detailRow('toolCalls', t('details.label.toolCalls'),
              React.createElement(React.Fragment, null,
                React.createElement('span', {
                  title: allTitle === '' ? undefined : allTitle,
                }, valueText),
                toolItems.length > 4
                  ? toggleLink(
                    'toolNames',
                    'toolNames-more',
                    moreLabel,
                    false,
                    t('details.label.toolCalls') + ' — ' + moreLabel,
                  )
                  : null),
              allTitle))
            if (toolNameCount > toolItems.length) {
              notes.push(React.createElement('div', {
                className: 'ht-details-notice',
                key: 'tool-names-truncated',
              }, t('details.tools.toolNamesTruncated', {
                shown: toolItems.length,
                total: toolNameCount,
              })))
            }
          }

          if (rows.length === 0) return null
          const content = notes.length === 0
            ? React.createElement('div', { className: 'ht-details-rows' }, rows)
            : React.createElement(React.Fragment, null,
              React.createElement('div', { className: 'ht-details-rows' }, rows),
              notes)
          return detailsSection(
            'tools',
            t('details.block.tools'),
            '',
            content,
          )
        }
        const renderProgressBlock = () => {
          const number = value => (typeof value === 'number' && Number.isFinite(value) ? value : 0)
          const rows = []

          if (sessionStats !== null && sessionStats !== undefined && typeof sessionStats === 'object') {
            const turns = typeof sessionStats.turns === 'number' && Number.isFinite(sessionStats.turns)
              ? sessionStats.turns
              : null
            const steps = typeof sessionStats.steps === 'number' && Number.isFinite(sessionStats.steps)
              ? sessionStats.steps
              : null
            if (turns !== null || steps !== null) {
              rows.push(detailRow(
                'turnsSteps',
                t('details.label.turnsSteps'),
                String(turns ?? 0) + ' / ' + String(steps ?? 0),
              ))
            }
            const llmMs = number(sessionStats.llmMs)
            const toolMs = number(sessionStats.toolMs)
            if (llmMs > 0 || toolMs > 0) {
              rows.push(detailRow(
                'time',
                t('details.label.time'),
                t('details.time.model') + ' ' + formatSessionDuration(llmMs, t)
                  + ' · '
                  + t('details.time.tools') + ' ' + formatSessionDuration(toolMs, t),
              ))
            }
          }

          if (tokenUsage !== null && tokenUsage !== undefined && typeof tokenUsage === 'object') {
            const input = number(tokenUsage.uncachedInputTokens)
            const cache = number(tokenUsage.cacheReadTokens) + number(tokenUsage.cacheWriteTokens)
            const output = number(tokenUsage.outputTokens)
            const total = input + cache + output
            if (total > 0) {
              rows.push(detailRow(
                'tokens',
                t('details.label.tokens'),
                formatSessionCount(total),
                t('details.tokens.breakdown', {
                  input: formatSessionCount(input),
                  cache: formatSessionCount(cache),
                  output: formatSessionCount(output),
                }),
              ))
            }
          }

          const pressure = contextPressure !== null && contextPressure !== undefined && typeof contextPressure === 'object'
            ? contextPressure
            : null
          const usedTokens = pressure !== null
            ? (typeof pressure.projectedTokens === 'number' && Number.isFinite(pressure.projectedTokens)
              ? pressure.projectedTokens
              : typeof pressure.pressureTokens === 'number' && Number.isFinite(pressure.pressureTokens)
                ? pressure.pressureTokens
                : null)
            : null
          const contextWindow = pressure !== null
            && typeof pressure.contextWindow === 'number'
            && Number.isFinite(pressure.contextWindow)
            && pressure.contextWindow > 0
            ? pressure.contextWindow
            : null
          if (usedTokens !== null && contextWindow !== null) {
            const percent = Math.min(100, Math.round(usedTokens / contextWindow * 100))
            const breakdown = contextBreakdown !== null
              && contextBreakdown !== undefined
              && typeof contextBreakdown === 'object'
              ? {
                system: number(contextBreakdown.systemTokens),
                tools: number(contextBreakdown.toolsTokens),
                messages: number(contextBreakdown.messageTokens),
              }
              : null
            const breakdownTotal = breakdown === null ? 0 : breakdown.system + breakdown.tools + breakdown.messages
            const segments = []
            if (breakdown !== null && breakdownTotal > 0) {
              for (const part of ['system', 'tools', 'messages']) {
                const width = percent * breakdown[part] / breakdownTotal
                if (width > 0) segments.push({ part, width })
              }
            } else if (percent > 0) {
              segments.push({ part: 'total', width: percent })
            }
            const bar = React.createElement('div', {
              className: 'ht-details-context-bar',
              'aria-hidden': 'true',
            }, segments.map(segment => React.createElement('div', {
              key: segment.part,
              className: 'ht-details-context-segment',
              'data-part': segment.part,
              style: { width: segment.width + '%' },
            })))
            const legend = breakdown !== null && breakdownTotal > 0
              ? React.createElement('div', { className: 'ht-details-context-legend' },
                React.createElement('span', {
                  className: 'ht-details-context-legend-item',
                  key: 'system',
                },
                React.createElement('span', {
                  className: 'ht-details-context-swatch',
                  'data-part': 'system',
                }),
                t('details.context.system') + ' ' + String(Math.round(breakdown.system / breakdownTotal * 100)) + '%'),
                React.createElement('span', {
                  className: 'ht-details-context-legend-item',
                  key: 'tools',
                },
                React.createElement('span', {
                  className: 'ht-details-context-swatch',
                  'data-part': 'tools',
                }),
                t('details.context.tools') + ' ' + String(Math.round(breakdown.tools / breakdownTotal * 100)) + '%'),
                React.createElement('span', {
                  className: 'ht-details-context-legend-item',
                  key: 'messages',
                },
                React.createElement('span', {
                  className: 'ht-details-context-swatch',
                  'data-part': 'messages',
                }),
                t('details.context.messages') + ' ' + String(Math.round(breakdown.messages / breakdownTotal * 100)) + '%'))
              : null
            const contextTitle = '~' + formatSessionCount(usedTokens) + ' / ' + formatSessionCount(contextWindow)
            const contextValue = React.createElement('div', { className: 'ht-details-context' },
              React.createElement('div', { title: contextTitle }, String(percent) + '%'),
              bar,
              legend)
            rows.push(detailRow('context', t('details.label.context'), contextValue, contextTitle))
          }

          const counts = hostDetails.data !== null
            && hostDetails.data.counts !== null
            && hostDetails.data.counts !== undefined
            && typeof hostDetails.data.counts === 'object'
            ? hostDetails.data.counts
            : null
          const compactions = counts !== null && typeof counts.compactions === 'number' ? counts.compactions : 0
          if (compactions > 0) {
            rows.push(detailRow('compactions', t('details.label.compactions'), String(compactions)))
          }

          if (rows.length === 0) return null
          return detailsSection(
            'progress',
            t('details.block.progress'),
            '',
            React.createElement('div', { className: 'ht-details-rows' }, rows),
          )
        }

        const renderHostStatus = () => {
          if (!hostNeeded) return null
          const data = hostDetails.data
          const error = hostDetails.error
          const loading = hostDetails.loading
          if (data === null && error === null) {
            return loading
              ? React.createElement('div', {
                className: 'ht-details-host-status',
                key: 'host-status',
              }, React.createElement('span', {
                className: 'ht-details-notice',
              }, t('details.loading')))
              : null
          }

          const children = []
          if (error !== null) {
            children.push(React.createElement('span', {
              className: 'ht-details-notice',
              'data-tone': 'error',
              key: 'error',
              title: error,
            }, t('details.error')))
            if (data !== null) {
              children.push(React.createElement('span', {
                className: 'ht-details-notice',
                key: 'stale',
              }, t('details.stale')))
            }
            children.push(React.createElement('button', {
              type: 'button',
              className: 'ht-details-link',
              key: 'retry',
              'aria-label': t('details.retry') + ' — ' + t('details.hostData'),
              onClick: refreshHost,
            }, t('details.retry')))
            return React.createElement('div', {
              className: 'ht-details-host-status',
              key: 'host-status',
            }, children)
          }

          if (loading) {
            children.push(React.createElement('span', {
              className: 'ht-details-notice',
              key: 'refreshing',
            }, t('details.refreshing')))
          } else {
            const generatedAt = typeof data.generatedAt === 'number' && Number.isFinite(data.generatedAt)
              ? data.generatedAt
              : null
            const time = generatedAt === null
              ? ''
              : new Date(generatedAt).toLocaleTimeString(undefined, {
                hour: '2-digit',
                minute: '2-digit',
              })
            children.push(React.createElement('span', {
              className: 'ht-details-notice',
              key: 'updated',
            }, time === ''
              ? t('details.hostData')
              : t('details.hostData') + ' · ' + t('details.updated', { time })))
          }
          children.push(React.createElement('button', {
            type: 'button',
            className: 'ht-details-link',
            key: 'refresh',
            disabled: loading,
            'aria-label': t('details.refresh') + ' — ' + t('details.hostData'),
            onClick: refreshHost,
          }, t('details.refresh')))
          return React.createElement('div', {
            className: 'ht-details-host-status',
            key: 'host-status',
          }, children)
        }

        const sections = []
        const hostStatus = renderHostStatus()
        if (hostStatus !== null) sections.push(hostStatus)
        if (showSession) {
          const node = renderSessionBlock()
          if (node !== null) sections.push(node)
        }
        if (showInstructions) {
          const node = renderInstructionsBlock()
          if (node !== null) sections.push(node)
        }
        if (showGoal) {
          const node = renderGoalBlock()
          if (node !== null) sections.push(node)
        }
        if (showLocation) {
          const node = renderLocationBlock()
          if (node !== null) sections.push(node)
        }
        if (showTools) {
          const node = renderToolsBlock()
          if (node !== null) sections.push(node)
        }
        if (showProgress) {
          const node = renderProgressBlock()
          if (node !== null) sections.push(node)
        }
        if (sections.length === 0) return null

        return React.createElement('div', {
          className: 'ht-details',
          'data-conversation-composer-overlay': '',
          'data-harness-tweaks-details': '',
        },
        React.createElement('style', { key: 'style' }, SESSION_DETAILS_CSS),
        React.createElement('div', { className: 'ht-details-inner', key: 'inner' }, sections))
      }
    }

    // ---- Workspace Terminal tab ------------------------------------------

    /**
     * Keep the dedicated Terminal views retained alongside sidebar terminals.
     * The shared web terminal service only grants a window hold to entries in
     * the sidebar's open-tab inventory, so the inventory writer is wrapped to
     * append this tab's entries atomically on every publish. That avoids a
     * hold-release gap when the sidebar plugin republishes its own list.
     * @param ctx - root Client context with webTerminals and sidebarRight.
     * @returns Session state persistence, view lookup, close and lifetime installation.
     */
    function createConversationTerminalRuntime(ctx) {
      const retained = new Map()
      const stateCache = new Map()
      let disposed = false

      /** Make one browser-local tab identity. */
      const makeTabId = () => {
        try {
          if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
        } catch {
          // A browser without Web Crypto falls through to the local generator.
        }
        return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10)
      }

      /** Attach the stable view and binding identities derived from one tab id. */
      const describeTab = (sessionId, id, number) => ({
        id,
        number,
        viewKey: TERMINAL_VIEW_ID + ':' + id,
        contentId: TERMINAL_VIEW_ID + ':' + sessionId + ':' + id,
      })

      /** Validate a persisted Session state and rebuild its derived identities. */
      const normalizeState = (sessionId, value) => {
        const source = Array.isArray(value?.tabs) ? value.tabs : []
        const tabs = []
        const seen = new Set()
        for (const raw of source) {
          if (raw === null || typeof raw !== 'object') continue
          const id = typeof raw.id === 'string' ? raw.id.trim() : ''
          if (id === '' || seen.has(id)) continue
          seen.add(id)
          const number = typeof raw.number === 'number' && Number.isFinite(raw.number) && raw.number > 0
            ? Math.floor(raw.number)
            : tabs.length + 1
          tabs.push(describeTab(sessionId, id, number))
        }
        const activeId = typeof value?.activeId === 'string' && tabs.some(tab => tab.id === value.activeId)
          ? value.activeId
          : (tabs[0]?.id ?? null)
        return { tabs, activeId }
      }

      const storageKeyOf = sessionId => TERMINAL_TABS_STORAGE_PREFIX + sessionId

      /** Read one Session's persisted tab list; null means no state was saved yet. */
      const readStored = (sessionId) => {
        if (typeof localStorage === 'undefined') return null
        try {
          const raw = localStorage.getItem(storageKeyOf(sessionId))
          if (raw === null || raw === '') return null
          const parsed = JSON.parse(raw)
          return parsed !== null && typeof parsed === 'object' ? parsed : null
        } catch {
          return null
        }
      }

      /** Persist one Session's tab list, including an intentional empty list. */
      const writeStored = (sessionId, state) => {
        if (typeof localStorage === 'undefined') return
        try {
          localStorage.setItem(storageKeyOf(sessionId), JSON.stringify({
            version: 1,
            tabs: state.tabs.map(tab => ({ id: tab.id, number: tab.number })),
            activeId: state.activeId,
          }))
        } catch (error) {
          console.warn('[harness-tweaks] terminal tab state save failed:', error)
        }
      }

      /** Replace the held terminal entries for one Session. */
      const remember = (sessionId, tabs) => {
        if (tabs.length === 0) {
          retained.delete(sessionId)
          return
        }
        retained.set(sessionId, tabs.map(tab => ({ tabId: tab.viewKey, contentId: tab.contentId })))
      }

      /** Read the sidebar's current terminal-only open-tab inventory. */
      const sidebarTerminalTabs = () => {
        const sidebarRight = ctx.get('sidebarRight')
        const open = typeof sidebarRight?.openTabs?.getSnapshot === 'function'
          ? sidebarRight.openTabs.getSnapshot()
          : null
        if (!Array.isArray(open)) return []
        return open.filter(tab => (
          tab !== null
          && typeof tab === 'object'
          && tab.kind === 'terminal'
          && typeof tab.sessionId === 'string'
          && typeof tab.tabId === 'string'
          && typeof tab.contentId === 'string'
        ))
      }

      /** Append all retained Terminal tabs without duplicating existing entries. */
      const withOurTabs = (tabs) => {
        const list = Array.isArray(tabs) ? tabs : []
        if (retained.size === 0) return list
        const seen = new Set()
        for (const tab of list) {
          if (tab !== null && typeof tab === 'object') {
            seen.add(String(tab.sessionId) + '\u0000' + String(tab.contentId))
          }
        }
        const extra = []
        for (const [sessionId, sessionTabs] of retained) {
          for (const tab of sessionTabs) {
            const key = sessionId + '\u0000' + tab.contentId
            if (seen.has(key)) continue
            seen.add(key)
            extra.push({ sessionId, tabId: tab.tabId, contentId: tab.contentId })
          }
        }
        return extra.length === 0 ? list : [...list, ...extra]
      }

      /** Publish the current sidebar inventory through the wrapped writer. */
      const publish = () => {
        if (disposed) return
        const webTerminals = ctx.get('webTerminals')
        if (webTerminals === undefined || webTerminals === null || typeof webTerminals.retainTabs !== 'function') return
        try {
          webTerminals.retainTabs(sidebarTerminalTabs())
        } catch (error) {
          console.warn('[harness-tweaks] terminal retention failed:', error)
        }
      }

      /** Build a fresh tab descriptor with the next display number. */
      const makeTab = (sessionId, number) => describeTab(sessionId, makeTabId(), number)

      /** Re-register Session state recovered from storage before its view first mounts. */
      const scanStoredSessions = () => {
        if (typeof localStorage === 'undefined') return
        try {
          const keys = []
          for (let index = 0; index < localStorage.length; index += 1) {
            const key = localStorage.key(index)
            if (typeof key === 'string' && key.startsWith(TERMINAL_TABS_STORAGE_PREFIX)) keys.push(key)
          }
          for (const key of keys) {
            const sessionId = key.slice(TERMINAL_TABS_STORAGE_PREFIX.length)
            if (sessionId === '') continue
            const stored = readStored(sessionId)
            if (stored === null) continue
            const state = normalizeState(sessionId, stored)
            stateCache.set(sessionId, state)
            remember(sessionId, state.tabs)
          }
        } catch {
          // Storage can be unavailable in private or embedded contexts.
        }
      }

      /**
       * Read one Session's nested tabs. A Session with no saved state creates its
       * first terminal once; a saved empty list stays empty on later openings.
       * @param sessionId - owning Session.
       * @returns the normalized tabs and active tab id.
       */
      const readSession = (sessionId) => {
        const cached = stateCache.get(sessionId)
        if (cached !== undefined) {
          remember(sessionId, cached.tabs)
          publish()
          return cached
        }
        const stored = readStored(sessionId)
        let state
        if (stored === null) {
          const webTerminals = ctx.get('webTerminals')
          if (webTerminals !== undefined && webTerminals !== null && typeof webTerminals.close === 'function') {
            try {
              webTerminals.close(sessionId, TERMINAL_VIEW_ID, TERMINAL_VIEW_ID + ':' + sessionId)
            } catch {
              // Clearing an older single-tab terminal must never block the new state.
            }
          }
          const tab = makeTab(sessionId, 1)
          state = { tabs: [tab], activeId: tab.id }
        } else {
          state = normalizeState(sessionId, stored)
        }
        stateCache.set(sessionId, state)
        writeStored(sessionId, state)
        remember(sessionId, state.tabs)
        publish()
        return state
      }

      /**
       * Persist and retain a changed tab list or active selection.
       * @param sessionId - owning Session.
       * @param next - next tabs and active id.
       * @returns the normalized saved state.
       */
      const saveSession = (sessionId, next) => {
        const state = normalizeState(sessionId, next)
        stateCache.set(sessionId, state)
        writeStored(sessionId, state)
        remember(sessionId, state.tabs)
        publish()
        return state
      }

      /** Create one fresh tab descriptor for a Session. */
      const createTab = (sessionId, number) => makeTab(sessionId, number)

      /**
       * Resolve the shared web terminal view for one nested tab.
       * @param sessionId - owning Session.
       * @param tab - tab descriptor carrying its stable view and content ids.
       * @returns the shared TerminalView model.
       */
      const viewFor = (sessionId, tab) => {
        const webTerminals = ctx.get('webTerminals')
        if (webTerminals === undefined || webTerminals === null || typeof webTerminals.view !== 'function') {
          throw new Error('Terminal service is unavailable in this profile.')
        }
        return webTerminals.view(sessionId, tab.viewKey, tab.contentId)
      }

      /** Close a terminal's Host process and replace it inside the same tab. */
      const restart = (sessionId, tab, previous) => {
        const webTerminals = ctx.get('webTerminals')
        if (webTerminals === undefined || webTerminals === null || typeof webTerminals.view !== 'function') {
          throw new Error('Terminal service is unavailable in this profile.')
        }
        if (typeof webTerminals.close === 'function') {
          webTerminals.close(sessionId, tab.viewKey, tab.contentId, previous?.id)
        }
        return webTerminals.view(sessionId, tab.viewKey, tab.contentId)
      }

      /** End one nested tab's Host terminal; removing the tab from state follows. */
      const closeTerminal = (sessionId, tab) => {
        const webTerminals = ctx.get('webTerminals')
        if (webTerminals === undefined || webTerminals === null || typeof webTerminals.close !== 'function') return
        try {
          webTerminals.close(sessionId, tab.viewKey, tab.contentId)
        } catch (error) {
          console.warn('[harness-tweaks] terminal close failed:', error)
        }
      }

      /** Release all window holds without touching the persisted tab state. */
      const release = () => {
        retained.clear()
        publish()
      }

      return {
        /** Wrap the inventory writer so every update includes our retained tabs. */
        install() {
          const webTerminals = ctx.get('webTerminals')
          if (webTerminals === undefined || webTerminals === null || typeof webTerminals.retainTabs !== 'function') {
            return () => {
              retained.clear()
              disposed = true
            }
          }
          const original = webTerminals.retainTabs
          const patched = tabs => original.call(webTerminals, withOurTabs(tabs))
          webTerminals.retainTabs = patched
          scanStoredSessions()
          publish()
          return () => {
            const stillWrapped = webTerminals.retainTabs === patched
            if (stillWrapped) webTerminals.retainTabs = original
            retained.clear()
            disposed = true
            try {
              if (stillWrapped) original.call(webTerminals, sidebarTerminalTabs())
              else webTerminals.retainTabs(sidebarTerminalTabs())
            } catch (error) {
              console.warn('[harness-tweaks] terminal retention cleanup failed:', error)
            }
          }
        },
        readSession,
        saveSession,
        createTab,
        viewFor,
        restart,
        closeTerminal,
        release,
      }
    }

    /**
     * Build the Conversation Terminal view with nested terminal-session tabs,
     * per-tab close controls and an adjustable font size. The xterm.js screen
     * remains in the package-local lazy chunk loaded only when this tab opens.
     * @param options.runtime - web terminal runtime created for this Client.
     * @param options.settings - switch and font-size store.
     * @returns the conversation view component.
     */
    function createTerminalTabView({ runtime, settings }) {
      const ISSUE_KEYS = {
        inputFull: 'terminal.issue.inputFull',
        attachmentEnded: 'terminal.issue.attachmentEnded',
        invalidOutput: 'terminal.issue.invalidOutput',
        terminalLimit: 'terminal.issue.terminalLimit',
      }

      /**
       * One mounted nested terminal. Switching nested tabs or leaving the outer
       * Terminal tab only detaches this view; the Host process remains retained.
       */
      function TerminalSession({ sessionId, tab, screen, chunkLoading, chunkError, retryLoad, t, theme }) {
        const [, setModelRevision] = React.useState(0)
        const modelSlot = React.useRef({ tabKey: '', view: null })
        if (modelSlot.current.tabKey !== tab.viewKey || modelSlot.current.view === null) {
          modelSlot.current = { tabKey: tab.viewKey, view: runtime.viewFor(sessionId, tab) }
        }
        const model = modelSlot.current.view
        const subscribeTerminal = React.useCallback(listener => model.state.subscribe(listener), [model])
        const getTerminalState = React.useCallback(() => model.state.getSnapshot(), [model])
        const state = React.useSyncExternalStore(subscribeTerminal, getTerminalState)

        React.useEffect(() => model.mount(), [model])

        const restartTerminal = React.useCallback(() => {
          const previous = modelSlot.current.view
          if (previous === null) return
          try {
            modelSlot.current = { tabKey: tab.viewKey, view: runtime.restart(sessionId, tab, previous) }
            setModelRevision(value => value + 1)
          } catch (error) {
            console.warn('[harness-tweaks] terminal restart failed:', error)
          }
        }, [sessionId, tab])

        const missing = state.issue === 'missingTerminal'
        const ended = state.info?.state === 'exited' || state.phase === 'closed'
        const retryable = !ended && (state.phase === 'failed' || state.phase === 'disconnected')
        const readOnly = state.phase === 'connected'
          && state.info?.state === 'running'
          && !state.writable

        let status = ''
        if (chunkLoading && screen === null) status = t('terminal.loadingScreen')
        else if (!missing) {
          if (state.phase === 'idle' || state.phase === 'loading') status = t('terminal.loading')
          else if (state.phase === 'creating') status = t('terminal.creating')
          else if (state.phase === 'connecting') status = t('terminal.connecting')
          else if (state.phase === 'disconnected') status = t('terminal.disconnected')
          else if (state.info?.state === 'exited') {
            status = t('terminal.exited', { code: String(state.info.exitCode ?? '—') })
          } else if (state.info?.state === 'failed') status = t('terminal.unavailable')
          else if (state.phase === 'closed') status = t('terminal.closed')
        }

        let errorText = ''
        if (state.phase !== 'disconnected' && !missing) {
          if (state.issue !== undefined) {
            errorText = ISSUE_KEYS[state.issue] !== undefined
              ? t(ISSUE_KEYS[state.issue])
              : (typeof state.error === 'string' ? state.error : '')
          } else if (typeof state.error === 'string' && state.error !== '') {
            errorText = state.error
          } else if (typeof state.info?.error === 'string') {
            errorText = state.info.error
          }
        }

        /** Render one small button matching the host's control styling. */
        const button = (key, label, onClick, primary = false) => React.createElement('button', {
          key,
          type: 'button',
          className: 'ht-terminal-button' + (primary ? ' ht-terminal-button-primary' : ''),
          onClick,
        }, label)

        const statusChildren = []
        if (status !== '') {
          statusChildren.push(React.createElement('span', { key: 'text' }, status))
        }
        if (readOnly) {
          statusChildren.push(React.createElement('span', { key: 'readonly' }, t('terminal.readonly')))
          statusChildren.push(button('control', t('terminal.control'), () => { model.connect() }))
        }
        if (retryable) {
          statusChildren.push(button(
            'retry',
            t(state.info === undefined ? 'terminal.retry' : 'terminal.reconnect'),
            () => {
              if (state.info === undefined) void model.refresh()
              else model.connect()
            },
          ))
        }
        if (ended) statusChildren.push(button('new', t('terminal.new'), restartTerminal, true))

        const statusRow = statusChildren.length > 0
          ? React.createElement('div', { className: 'ht-terminal-status', role: 'status' }, ...statusChildren)
          : null

        const loadErrorRow = chunkError === null
          ? null
          : React.createElement('div', { className: 'ht-terminal-loaderror' },
            React.createElement('p', { className: 'ht-terminal-loaderror-text', role: 'alert' },
              t('terminal.loadFailed', { message: chunkError })),
            button('retry-load', t('terminal.retryLoad'), retryLoad))

        const errorRow = errorText === ''
          ? null
          : React.createElement('p', { className: 'ht-terminal-error', role: 'alert' },
            t('terminal.failed', { message: errorText }))

        const missingView = missing
          ? React.createElement('div', { className: 'ht-terminal-empty' },
            React.createElement('p', { className: 'ht-terminal-empty-text', role: 'alert' }, t('terminal.missing')),
            button('new-terminal', t('terminal.new'), restartTerminal, true))
          : null

        const screenNode = !missing && chunkError === null && screen !== null && state.info !== undefined
          ? React.createElement(screen, {
            key: model.id,
            state,
            model,
            visible: true,
            label: t('terminal.title'),
            theme,
          })
          : null

        return React.createElement(React.Fragment, null,
          statusRow,
          loadErrorRow,
          errorRow,
          missingView,
          screenNode)
      }

      function TerminalTabContent(props) {
        const t = typeof props.t === 'function' ? props.t : key => key
        const sessionId = props.sessionId
        const themeSnapshot = props.useTheme(value => value)
        const currentSettings = useSnapshot(settings.subscribe, settings.get)
        const fontSize = terminalFontSizeOf(currentSettings.terminalFontSize)
        const [screen, setScreen] = React.useState(null)
        const [chunkLoading, setChunkLoading] = React.useState(true)
        const [chunkError, setChunkError] = React.useState(null)
        const [loadAttempt, setLoadAttempt] = React.useState(0)
        const [sessionState, setSessionState] = React.useState(() => runtime.readSession(sessionId))

        React.useEffect(() => {
          let live = true
          setChunkLoading(true)
          setChunkError(null)
          void (async () => {
            try {
              const chunk = await require.async('./client.terminal.js')
              if (!live) return
              if (chunk === null || chunk === undefined || typeof chunk.TerminalScreen !== 'function') {
                throw new Error('The terminal screen export is missing.')
              }
              setScreen(() => chunk.TerminalScreen)
              setChunkLoading(false)
            } catch (error) {
              if (!live) return
              setChunkError(error instanceof Error ? error.message : String(error))
              setChunkLoading(false)
            }
          })()
          return () => { live = false }
        }, [loadAttempt])

        const fontTheme = React.useMemo(() => {
          const base = themeSnapshot !== null && typeof themeSnapshot === 'object' ? themeSnapshot : {}
          const fontSizes = base.fontSizes !== null && typeof base.fontSizes === 'object' ? base.fontSizes : {}
          return { ...base, fontSizes: { ...fontSizes, terminal: fontSize } }
        }, [themeSnapshot, fontSize])

        const activeTab = sessionState.tabs.find(tab => tab.id === sessionState.activeId)
          ?? sessionState.tabs[0]
          ?? null

        const selectTab = (tabId) => {
          if (tabId === activeTab?.id) return
          setSessionState(runtime.saveSession(sessionId, { tabs: sessionState.tabs, activeId: tabId }))
        }

        const addTab = () => {
          const number = sessionState.tabs.reduce((max, tab) => Math.max(max, tab.number), 0) + 1
          const tab = runtime.createTab(sessionId, number)
          setSessionState(runtime.saveSession(sessionId, {
            tabs: [...sessionState.tabs, tab],
            activeId: tab.id,
          }))
        }

        const closeTab = (tab) => {
          const index = sessionState.tabs.findIndex(item => item.id === tab.id)
          if (index < 0) return
          runtime.closeTerminal(sessionId, tab)
          const tabs = sessionState.tabs.filter(item => item.id !== tab.id)
          let activeId = sessionState.activeId
          if (activeId === tab.id) {
            activeId = tabs.length === 0 ? null : tabs[Math.min(index, tabs.length - 1)].id
          }
          setSessionState(runtime.saveSession(sessionId, { tabs, activeId }))
        }

        const stepFontSize = (delta) => {
          const live = terminalFontSizeOf(settings.get().terminalFontSize)
          settings.update({ terminalFontSize: terminalFontSizeOf(live + delta) })
        }

        const retryLoad = () => { setLoadAttempt(value => value + 1) }

        const tabNodes = sessionState.tabs.map((tab) => {
          const label = t('terminal.sessionTab', { number: String(tab.number) })
          const active = tab.id === activeTab?.id
          return React.createElement('div', {
            key: tab.id,
            role: 'presentation',
            className: 'ht-terminal-tab',
            'data-active': active ? '' : undefined,
          },
          React.createElement('button', {
            type: 'button',
            role: 'tab',
            'aria-selected': active,
            tabIndex: active ? 0 : -1,
            className: 'ht-terminal-tab-main',
            title: label,
            onClick: () => { selectTab(tab.id) },
          }, label),
          React.createElement('button', {
            type: 'button',
            className: 'ht-terminal-tab-close',
            'aria-label': t('terminal.closeTab', { title: label }),
            title: t('terminal.closeTab', { title: label }),
            onClick: () => { closeTab(tab) },
          }, '×'))
        })

        const addButton = React.createElement('button', {
          type: 'button',
          className: 'ht-terminal-tool ht-terminal-tool-plus',
          'aria-label': t('terminal.newTab'),
          title: t('terminal.newTab'),
          onClick: addTab,
        }, '+')

        const fontDecrease = React.createElement('button', {
          type: 'button',
          className: 'ht-terminal-tool',
          'aria-label': t('terminal.fontDecrease'),
          title: t('terminal.fontDecrease'),
          disabled: fontSize <= TERMINAL_FONT_SIZE_MIN,
          onClick: () => { stepFontSize(-1) },
        }, 'A−')

        const fontIncrease = React.createElement('button', {
          type: 'button',
          className: 'ht-terminal-tool',
          'aria-label': t('terminal.fontIncrease'),
          title: t('terminal.fontIncrease'),
          disabled: fontSize >= TERMINAL_FONT_SIZE_MAX,
          onClick: () => { stepFontSize(1) },
        }, 'A+')

        const toolbar = React.createElement('div', { className: 'ht-terminal-toolbar' },
          React.createElement('div', { className: 'ht-terminal-tabs-wrap' },
            React.createElement('div', {
              className: 'ht-terminal-tabs',
              role: 'tablist',
              'aria-label': t('terminal.tabsLabel'),
            }, ...tabNodes),
            addButton),
          React.createElement('div', { className: 'ht-terminal-toolbar-end' },
            fontDecrease,
            React.createElement('span', {
              className: 'ht-terminal-font-size',
              title: t('terminal.fontSize'),
              'aria-live': 'polite',
            }, t('terminal.fontSizeValue', { size: String(fontSize) })),
            fontIncrease))

        const bodyNode = activeTab === null
          ? React.createElement('div', { className: 'ht-terminal-empty' },
            React.createElement('p', { className: 'ht-terminal-empty-title' }, t('terminal.emptyTitle')),
            React.createElement('p', { className: 'ht-terminal-empty-text' }, t('terminal.emptyHint')),
            React.createElement('button', {
              type: 'button',
              className: 'ht-terminal-button ht-terminal-button-primary',
              onClick: addTab,
            }, t('terminal.new')))
          : React.createElement(TerminalSession, {
            key: activeTab.viewKey,
            sessionId,
            tab: activeTab,
            screen,
            chunkLoading,
            chunkError,
            retryLoad,
            t,
            theme: fontTheme,
          })

        return React.createElement('div', {
          className: 'ht-terminal',
          'data-conversation-composer-overlay': '',
          'data-harness-tweaks-terminal': '',
        },
        React.createElement('style', { key: 'style' }, TERMINAL_TAB_CSS),
        React.createElement('div', { className: 'ht-terminal-inner', key: 'inner' },
          toolbar,
          React.createElement('div', { className: 'ht-terminal-body', key: 'body' }, bodyNode)))
      }

      return function TerminalTabView(props) {
        const sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''
        if (sessionId === '') return null
        return React.createElement(TerminalTabContent, { ...props, key: sessionId })
      }
    }

    // ---- Workspace search ------------------------------------------------

    /** Id of the stylesheet the Workspace-result section owns. */
    const WORKSPACE_SEARCH_STYLE_ID = 'harness-tweaks-workspace-search'
    /** Fallback poll between search-box reads, in milliseconds. */
    const WORKSPACE_SEARCH_SYNC_MS = 500
    /** How long the revealed row keeps its highlight, in milliseconds. */
    const WORKSPACE_SEARCH_FLASH_MS = 1800
    /** How long a reveal keeps retrying the row lookup while the tree renders. */
    const WORKSPACE_SEARCH_REVEAL_MS = 2500
    /** Outline folder glyph shown before a Workspace result title. */
    const WORKSPACE_ICON = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">'
      + '<path d="M1.5 4.25c0-.69.56-1.25 1.25-1.25h3.1c.33 0 .65.13.88.37l.9.88h5.62c.69 0 1.25.56 1.25 1.25v6.25c0 .69-.56 1.25-1.25 1.25H2.75c-.69 0-1.25-.56-1.25-1.25V4.25Z" stroke="currentColor" stroke-width="1.2"/>'
      + '</svg>'

    /**
     * Normalize text for substring matching.
     * @param value - human text.
     * @returns a case-folded key with `ё` folded to `е`.
     */
    function matchKey(value) {
      return String(value ?? '').toLowerCase().replaceAll('ё', 'е')
    }

    /**
     * Normalize one host folder path for ancestor checks: separators, trailing
     * slashes and case.
     * @param value - host path.
     * @returns a comparable path.
     */
    function folderKey(value) {
      const path = String(value ?? '')
      const windows = /^[A-Za-z]:[/\\]/.test(path) || path.startsWith('\\\\')
      return (windows ? path.replaceAll('\\', '/') : path).replace(/\/+$/, '').toLowerCase()
    }

    /**
     * Whether one Workspace directory contains another in a Workspace tree.
     * @param parent - candidate ancestor path.
     * @param child - candidate descendant path.
     * @returns true when `child` sits strictly below `parent`.
     */
    function isFolderAncestor(parent, child) {
      const root = folderKey(parent)
      const nested = folderKey(child)
      return root !== '' && nested !== root && nested.startsWith(root + '/')
    }

    /**
     * Escape a value placed inside a quoted attribute selector.
     * @param value - attribute value.
     * @returns selector-safe text.
     */
    function selectorValue(value) {
      const text = String(value)
      return typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(text)
        : text.replace(/["\\]/g, '\\$&')
    }

    /**
     * Score one Workspace against a normalized query. A title match outranks a
     * folder-segment match, so typing a project name does not drown in paths.
     * @param workspace - one Workspace row.
     * @param query - normalized query.
     * @param defaultName - localized label for the automatic default Workspace.
     * @returns a lower-is-better rank, or null when nothing matches.
     */
    function workspaceMatchScore(workspace, query, defaultName) {
      if (query === '') return null
      const storedTitle = String(workspace.title ?? '')
      const title = matchKey(storedTitle === 'default-workspace' ? defaultName : storedTitle)
      const path = matchKey(workspace.path).replaceAll('\\', '/')
      const normalizedQuery = query.replaceAll('\\', '/')
      const tokens = normalizedQuery.split(/\s+/).filter(token => token !== '')
      if (!tokens.every(token => title.includes(token) || path.includes(token))) return null
      if (title === normalizedQuery) return 0
      if (title.startsWith(normalizedQuery)) return 1
      if (title.includes(normalizedQuery)) return 2
      const segments = path.split(/\/+/).filter(segment => segment !== '')
      const base = matchKey(segments[segments.length - 1] ?? '')
      if (base.includes(normalizedQuery)) return 3
      for (const segment of segments.slice(0, -1)) {
        if (segment.includes(normalizedQuery)) return 4
      }
      if (path.includes(normalizedQuery)) return 5
      // Multi-word queries need every word somewhere in the title or path; rank
      // a title that holds all words above a path-only match.
      if (tokens.every(token => title.includes(token))) return 6
      if (tokens.every(token => path.includes(token))) return 7
      // Words split between the title and path still satisfy the query.
      return 8
    }

    /**
     * Select Workspace matches, best rank first and display order inside a rank.
     * @param items - Workspace rows in display order.
     * @param query - normalized query.
     * @param defaultName - localized label for the automatic default Workspace.
     * @returns matching rows, best first.
     */
    function rankWorkspaces(items, query, defaultName) {
      return items
        .map((workspace, index) => ({ workspace, index, score: workspaceMatchScore(workspace, query, defaultName) }))
        .filter(candidate => candidate.score !== null)
        .sort((left, right) => (left.score - right.score) || (left.index - right.index))
        .map(candidate => candidate.workspace)
    }

    /**
     * Read the current Workspace list.
     * @param ctx - root Client context.
     * @returns Workspace rows in display order, empty when the service is absent.
     */
    function readWorkspaceItems(ctx) {
      try {
        const service = ctx.get('workspaces')
        const snapshot = service === undefined || service === null ? undefined : service.list.getSnapshot()
        return Array.isArray(snapshot?.items) ? snapshot.items : []
      } catch {
        return []
      }
    }

    /**
     * Resolve the sidebar's live viewing store.
     * @param ctx - root Client context.
     * @returns the store instance, or null before the browser mounts.
     */
    function readViewStore(ctx) {
      try {
        for (const entry of ctx.slots.entries('sidebar.workspaces')) {
          const store = entry?.store
          if (store !== undefined && store !== null && typeof store.create === 'function') return store.create()
        }
      } catch {
        // The sidebar may not be mounted yet.
      }
      return null
    }

    /**
     * Build the stylesheet for the Workspace-result section. Only host theme
     * tokens and sidebar metrics are used, so the section follows the shell.
     * @returns CSS text.
     */
    function workspaceSearchCss() {
      return [
        '.ht-ws-section { padding: 2px 0 6px; }',
        '.ht-ws-heading { padding: 4px var(--dsh-sidebar-row-padding) 2px;',
        '  font-size: 11px; line-height: 16px; letter-spacing: 0.02em;',
        '  text-transform: uppercase; color: var(--dsw-alias-label-tertiary); }',
        '.ht-ws-row { display: flex; align-items: center; gap: var(--dsh-sidebar-label-gap);',
        '  width: 100%; min-height: 48px; box-sizing: border-box;',
        '  padding: 4px calc(var(--dsh-sidebar-row-padding) - var(--dsh-sidebar-paint-inset));',
        '  border: 0; border-inline: var(--dsh-sidebar-paint-inset) solid transparent;',
        '  border-radius: var(--dsw-radius-lg); background: transparent; background-clip: padding-box;',
        '  cursor: pointer; text-align: left; font: inherit; color: var(--dsw-alias-label-primary); }',
        '@media (hover: hover) { .ht-ws-row:hover { background-color: var(--dsw-alias-interactive-bg-hover); } }',
        '.ht-ws-row:focus-visible { outline: var(--dsw-focus-ring-width, 2px) solid',
        '  var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-offset: -2px; }',
        '.ht-ws-icon { flex: none; width: 16px; height: 20px; display: inline-flex;',
        '  align-items: center; justify-content: center; color: var(--dsw-alias-label-tertiary); }',
        '.ht-ws-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }',
        '.ht-ws-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap;',
        '  font-size: 14px; line-height: 20px; }',
        '.ht-ws-meta { overflow: hidden; text-overflow: ellipsis; white-space: nowrap;',
        '  font-size: 12px; line-height: 17px; color: var(--dsw-alias-label-tertiary); }',
        '.ht-ws-flash { animation: ht-ws-flash 1.6s var(--ds-ease-in-out); }',
        '@keyframes ht-ws-flash {',
        '  0%, 55% { background-color: var(--dsw-alias-interactive-bg-hover); }',
        '  100% { background-color: transparent; }',
        '}',
      ].join('\n')
    }

    /**
     * Add matching Workspaces to the sidebar's Session search.
     *
     * The Workspace browser owns the search box and its Session result body and
     * exposes no slot for extra rows. The section therefore rides directly above
     * that body inside the same scroll seat: it reads the query from the input
     * the browser renders, lists Workspace matches, and clears the search through
     * the same controlled-input path the browser's own Escape key uses before it
     * reveals the chosen Workspace row.
     * @param ctx - root Client context.
     * @param settings - switch store.
     * @returns cleanup.
     */
    function createWorkspaceSearch(ctx, settings) {
      if (typeof window === 'undefined' || typeof document === 'undefined') return () => {}

      let t = key => key
      try {
        t = ctx.locale.bind(NS)
      } catch {
        // The page stays usable without a locale service.
      }
      let defaultWorkspaceName = 'Default workspace'
      const refreshDefaultWorkspaceName = () => {
        try {
          defaultWorkspaceName = ctx.locale.bind('common')('workspace.defaultName') || defaultWorkspaceName
        } catch {
          // The common namespace is optional for this section.
        }
      }
      refreshDefaultWorkspaceName()
      /** The label the sidebar itself shows for one Workspace row. */
      const workspaceLabel = (workspace) => {
        const title = String(workspace.title ?? '')
        if (title === 'default-workspace') return defaultWorkspaceName
        return title === '' ? workspace.path : title
      }

      const section = document.createElement('section')
      section.className = 'ht-ws-section'
      section.setAttribute('data-ht-ws-panel', '')
      section.style.display = 'none'
      const heading = document.createElement('div')
      heading.className = 'ht-ws-heading'
      const rows = document.createElement('div')
      rows.className = 'ht-ws-rows'
      rows.setAttribute('role', 'group')
      section.append(heading, rows)

      const style = document.createElement('style')
      style.id = WORKSPACE_SEARCH_STYLE_ID
      style.textContent = workspaceSearchCss()
      document.head.append(style)

      let listArea = null
      let observer = null
      let signature = ''
      let visible = false
      let disposed = false
      const hiddenEmpties = new Set()

      /** Put back every "no matches" label this section hid. */
      const restoreEmptyMessages = () => {
        for (const node of hiddenEmpties) {
          try {
            if (node.isConnected) node.style.display = ''
          } catch {
            // A detached node needs no restore.
          }
        }
        hiddenEmpties.clear()
      }

      /** Hide the section and put the browser's own copy back. */
      const hide = () => {
        if (visible) {
          visible = false
          section.style.display = 'none'
        }
        restoreEmptyMessages()
      }

      /**
       * Hide the browser's "no matches" label while Workspace rows are shown.
       * The label is a sibling of the results tree; it would contradict the
       * Workspace matches above it.
       */
      const hideEmptyMessages = () => {
        if (listArea === null) return
        for (const node of listArea.querySelectorAll('[class*="empty"]')) {
          if (!(node instanceof HTMLElement) || node.closest('[data-ht-ws-panel]') !== null) continue
          if ((node.textContent ?? '').trim() === '') continue
          node.style.display = 'none'
          hiddenEmpties.add(node)
        }
      }

      /** Keep the section first in the search seat after React re-renders it. */
      const ensurePlacement = () => {
        if (disposed || listArea === null || !listArea.isConnected) return
        if (section.parentElement !== listArea || listArea.firstElementChild !== section) {
          listArea.insertBefore(section, listArea.firstElementChild)
        }
      }

      /**
       * Clear the controlled search input through the native value setter so
       * React's change tracker sees a real edit.
       * @param input - the browser search input.
       */
      const clearSearch = (input) => {
        try {
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
          if (typeof setter === 'function') {
            setter.call(input, '')
            input.dispatchEvent(new Event('input', { bubbles: true }))
            return
          }
        } catch {
          // Fall through to the key path below.
        }
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }))
      }

      /**
       * Scroll a Workspace row into view and flash it.
       * @param workspaceId - Workspace to reveal.
       */
      const revealRow = (workspaceId) => {
        const selector = '[data-row-key="workspace:' + selectorValue(workspaceId) + '"]'
        const deadline = performance.now() + WORKSPACE_SEARCH_REVEAL_MS
        const step = () => {
          if (disposed) return
          const row = document.querySelector(selector)
          if (row instanceof HTMLElement) {
            row.scrollIntoView({ block: 'center' })
            row.classList.add('ht-ws-flash')
            window.setTimeout(() => { row.classList.remove('ht-ws-flash') }, WORKSPACE_SEARCH_FLASH_MS)
            return
          }
          if (performance.now() < deadline) window.requestAnimationFrame(step)
        }
        window.requestAnimationFrame(step)
      }

      /**
       * Expand the chosen Workspace (and its tree ancestors), clear the search
       * and reveal the row.
       * @param workspaceId - Workspace backing the clicked result.
       */
      const revealWorkspace = (workspaceId) => {
        const store = readViewStore(ctx)
        const items = readWorkspaceItems(ctx)
        const target = items.find(workspace => workspace.workspaceId === workspaceId)
        let snapshot = null
        try {
          snapshot = store?.getSnapshot?.() ?? null
        } catch {
          snapshot = null
        }
        try {
          if (snapshot?.groupBy === 'flat') store.actions.setGroupBy('workspace')
          // The archived-only view drops Workspaces with no archived Sessions,
          // so the row would not exist to scroll to.
          if (snapshot?.archivedFilter === 'only') store.actions.setArchivedFilter('default')
          if (snapshot?.groupBy === 'workspace-tree' && target !== undefined) {
            for (const ancestor of items) {
              if (ancestor.workspaceId !== workspaceId && isFolderAncestor(ancestor.path, target.path)) {
                store.actions.setGroupExpanded(ancestor.workspaceId, true)
              }
            }
          }
          store.actions.setGroupExpanded(workspaceId, true)
        } catch {
          // The row can still be revealed when the view store is unavailable.
        }
        const input = document.querySelector('[data-sidebar-workspace-header] input[type="text"]')
        if (input instanceof HTMLInputElement) {
          clearSearch(input)
          // The result button is about to disappear with the results section;
          // keep keyboard focus on a live control instead of dropping it to body.
          try { input.focus({ preventScroll: true }) } catch { /* focus is optional */ }
          // A restore by the controlled input means the native path missed.
          window.setTimeout(() => {
            if (input.isConnected && input.value.trim() !== '') {
              input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }))
            }
          }, 80)
        }
        revealRow(workspaceId)
      }

      /**
       * Rebuild the section when the match set changes.
       * @param matches - matching Workspace rows.
       * @param query - normalized query.
       * @param title - localized section heading.
       */
      const render = (matches, query, title) => {
        const nextSignature = title + '\n' + query + '\n' + matches.map(workspace =>
          [workspace.workspaceId, workspaceLabel(workspace), workspace.path, workspace.sessionIds.length].join('|'),
        ).join('\n')
        if (nextSignature === signature) return
        signature = nextSignature
        heading.textContent = title
        section.setAttribute('aria-label', title)
        rows.textContent = ''
        for (const workspace of matches) {
          const label = workspaceLabel(workspace)
          const button = document.createElement('button')
          button.type = 'button'
          button.className = 'ht-ws-row'
          button.title = workspace.path
          const metaText = t('workspaceSearch.meta', {
            count: workspace.sessionIds.length,
            path: workspace.path,
          })
          button.setAttribute('aria-label', t('workspaceSearch.open', { name: label }) + ', ' + metaText)
          const icon = document.createElement('span')
          icon.className = 'ht-ws-icon'
          icon.innerHTML = WORKSPACE_ICON
          const body = document.createElement('span')
          body.className = 'ht-ws-body'
          const titleElement = document.createElement('span')
          titleElement.className = 'ht-ws-title'
          titleElement.textContent = label
          const meta = document.createElement('span')
          meta.className = 'ht-ws-meta'
          meta.textContent = metaText
          body.append(titleElement, meta)
          button.append(icon, body)
          button.addEventListener('click', (event) => {
            event.preventDefault()
            event.stopPropagation()
            revealWorkspace(workspace.workspaceId)
          })
          rows.append(button)
        }
      }

      /** Attach the section above the Session result body. */
      const attach = (area) => {
        if (listArea !== area) {
          listArea = area
          if (observer !== null) observer.disconnect()
          observer = new MutationObserver(() => {
            if (!visible) return
            ensurePlacement()
            hideEmptyMessages()
          })
          observer.observe(area, { childList: true, subtree: true })
        }
        ensurePlacement()
      }

      /** Read the query and refresh the section. */
      const sync = () => {
        if (disposed) return
        refreshDefaultWorkspaceName()
        if (settings.get().workspaceSearch !== true) {
          hide()
          return
        }
        const input = document.querySelector('[data-sidebar-workspace-header] input[type="text"]')
        const area = document.querySelector('[data-sidebar-list-area]')
        if (!(input instanceof HTMLInputElement) || !(area instanceof HTMLElement)) {
          hide()
          return
        }
        const query = matchKey(String(input.value ?? '').trim())
        if (query === '') {
          hide()
          return
        }
        const matches = rankWorkspaces(readWorkspaceItems(ctx), query, defaultWorkspaceName)
        if (matches.length === 0) {
          hide()
          return
        }
        attach(area)
        render(matches, query, t('workspaceSearch.heading'))
        section.style.display = ''
        visible = true
        hideEmptyMessages()
      }

      const isSearchInput = node => node instanceof HTMLInputElement
        && node.type === 'text'
        && node.closest('[data-sidebar-workspace-header]') !== null

      const onInput = (event) => {
        if (isSearchInput(event.target)) sync()
      }
      const onKeyDown = (event) => {
        if (event.key === 'Escape' && isSearchInput(event.target)) window.setTimeout(sync, 0)
      }
      const onClick = (event) => {
        const target = event.target
        if (!(target instanceof Element)) return
        if (target.closest('[data-sidebar-workspace-header], [data-sidebar-list-area]') === null) return
        window.setTimeout(sync, 0)
        window.setTimeout(sync, 140)
      }
      const onFocusIn = (event) => {
        if (isSearchInput(event.target)) sync()
      }

      document.addEventListener('input', onInput, true)
      document.addEventListener('keydown', onKeyDown, true)
      document.addEventListener('click', onClick, true)
      document.addEventListener('focusin', onFocusIn, true)
      const timer = window.setInterval(sync, WORKSPACE_SEARCH_SYNC_MS)

      const subscriptions = []
      const follow = (source) => {
        try {
          if (source !== undefined && source !== null && typeof source.subscribe === 'function') {
            subscriptions.push(source.subscribe(sync))
          }
        } catch {
          // An optional source that cannot be followed leaves the poll in charge.
        }
      }
      follow(settings)
      try {
        follow(ctx.get('workspaces')?.list)
      } catch {
        // The Workspace list is optional while the profile loads.
      }
      try {
        follow(ctx.locale)
      } catch {
        // The locale service is optional for this section.
      }

      sync()

      return () => {
        disposed = true
        window.clearInterval(timer)
        document.removeEventListener('input', onInput, true)
        document.removeEventListener('keydown', onKeyDown, true)
        document.removeEventListener('click', onClick, true)
        document.removeEventListener('focusin', onFocusIn, true)
        for (const stop of subscriptions) {
          try { stop() } catch { /* already released */ }
        }
        if (observer !== null) observer.disconnect()
        restoreEmptyMessages()
        style.remove()
        section.remove()
      }
    }

    return {
      inject: [
        'sessions',
        'uiSession',
        'uiSession.sessionStatus',
        'workspaces',
        'slots',
        'locale',
        'webTerminals',
        'sidebarRight',
      ],
      /**
       * Subscribe to the published Session status, play the cues, and keep the
       * sidebar order in sync with the two switches.
       * @param ctx - root Client context.
       */
      apply(ctx) {
        const settings = createSettingsStore()
        const sessions = ctx.get('sessions')
        const workspaces = ctx.get('workspaces')

        ctx.effect(() => ctx.locale.register(NS, DICTIONARIES), 'harness-tweaks: locale dictionaries')

        // ---- Recency order -------------------------------------------------

        const cleanups = []
        if (sessions !== undefined && sessions !== null) {
          if (workspaces !== undefined && workspaces !== null) {
            const sorter = createWorkspaceSorter({ workspaces, sessions, settings })
            cleanups.push(() => { sorter.dispose() })
            cleanups.push(settings.subscribe(() => {
              if (settings.get().autoWorkspaces) sorter.schedule()
            }))
          }
          cleanups.push(createSessionOrderGuard(ctx, settings))
          cleanups.push(settings.subscribe(() => {
            if (settings.get().autoSessions) {
              // Re-assert the recency mode on the next tick, after any menu
              // selection that changed it.
              setTimeout(() => {
                const guard = ctx.slots.entries('sidebar.workspaces')
                for (const entry of guard) {
                  const store = entry?.store
                  if (store === undefined || store === null || typeof store.create !== 'function') continue
                  try {
                    const instance = store.create()
                    if (instance.getSnapshot()?.orderBy !== 'updated') instance.actions.setOrderBy('updated', {})
                  } catch {
                    // The guard subscription owns the steady state.
                  }
                  break
                }
              }, 0)
            }
          }))
        }
        cleanups.push(createManualSortBlocker(settings))
        cleanups.push(() => { settings.dispose() })

        ctx.effect(() => {
          const dispose = () => {
            for (const cleanup of cleanups.splice(0)) {
              try { cleanup() } catch { /* already released */ }
            }
          }
          return dispose
        }, 'harness-tweaks: recency order rules')

        // ---- Workspace search ----------------------------------------------

        ctx.effect(() => createWorkspaceSearch(ctx, settings), 'harness-tweaks: workspace search')

        // ---- Command menu toggle -------------------------------------------

        ctx.effect(() => createCommandMenuToggle(ctx, sessions), 'harness-tweaks: command menu toggle')

        if (ctx.slots !== undefined && ctx.slots !== null && React !== undefined) {
          ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
            name: 'plugins.bundle.config',
            key: '@local/harness-tweaks',
            locale: NS,
          }, createSettingsPage({ settings })))

          // ---- MCP server panel --------------------------------------------

          const mcp = createMcpServersStore()
          ctx.effect(() => () => { mcp.dispose() }, 'harness-tweaks: MCP servers controller')
          const t = ctx.locale.bind(NS)

          // ---- Workspace terminal tab -------------------------------------

          const terminalRuntime = createConversationTerminalRuntime(ctx)
          ctx.effect(() => terminalRuntime.install(), 'harness-tweaks: workspace terminal retention')
          const terminalView = createTerminalTabView({ runtime: terminalRuntime, settings })

          const mcpFace = {
            hooks: { mcp: mcp.store },
            ensure: mcp.ensure,
            release: mcp.release,
            refresh: mcp.refresh,
            toggle: mcp.toggle,
          }
          ctx.slots.inject('main', () => ctx.slots.register({
            name: 'main',
            key: MCP_PANEL_ID,
            locale: NS,
            inject: () => mcpFace,
          }, McpServersPage))
          ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
            name: 'sidebar.panellist',
            id: MCP_PANEL_ID,
            order: 20,
            label: () => t('mcp.title'),
            locale: NS,
          }, McpPanelIcon))

          // ---- Git chat toolbar --------------------------------------------

          const gitToolbar = createGitToolbar({ settings, sessions })
          ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
            name: 'conversation.session.header.utilities',
            id: 'harness-tweaks-git',
            order: 10,
            label: () => t('git.title'),
            locale: NS,
          }, gitToolbar))

          // ---- Session details view -----------------------------------------

          const detailsView = createSessionDetailsView({ settings })
          ctx.slots.inject('conversation.view', () => {
            let registration = null
            const sync = () => {
              const active = sessionDetailsActive(settings.get())
              if (active && registration === null) {
                registration = ctx.slots.register({
                  name: 'conversation.view',
                  id: 'harness-tweaks-details',
                  order: 20,
                  label: () => t('details.title'),
                  locale: NS,
                  inject: () => mcpFace,
                }, detailsView)
              } else if (!active && registration !== null) {
                const dispose = registration
                registration = null
                dispose()
              }
            }
            sync()
            const unsubscribe = settings.subscribe(sync)
            return () => {
              unsubscribe()
              if (registration !== null) {
                const dispose = registration
                registration = null
                dispose()
              }
            }
          })

          // ---- Terminal view ------------------------------------------------

          ctx.slots.inject('conversation.view', () => {
            let registration = null
            const sync = () => {
              const active = settings.get().terminalTab !== false
              if (!active) terminalRuntime.release()
              if (active && registration === null) {
                registration = ctx.slots.register({
                  name: 'conversation.view',
                  id: TERMINAL_VIEW_ID,
                  order: 30,
                  label: () => t('terminal.title'),
                  locale: NS,
                }, terminalView)
              } else if (!active && registration !== null) {
                const dispose = registration
                registration = null
                dispose()
              }
            }
            sync()
            const unsubscribe = settings.subscribe(sync)
            return () => {
              unsubscribe()
              if (registration !== null) {
                const dispose = registration
                registration = null
                dispose()
              }
            }
          })

          // ---- Slash command button -----------------------------------------

          const slashCommandButton = createSlashCommandButton({ ctx, sessions })
          ctx.slots.inject('conversation.input.left', () => {
            let registration = null
            const sync = () => {
              const active = settings.get().slashCommands !== false
              if (active && registration === null) {
                registration = ctx.slots.register({
                  name: 'conversation.input.left',
                  id: 'harness-tweaks-slash',
                  order: -10,
                  locale: NS,
                }, slashCommandButton)
              } else if (!active && registration !== null) {
                const dispose = registration
                registration = null
                dispose()
              }
            }
            sync()
            const unsubscribe = settings.subscribe(sync)
            return () => {
              unsubscribe()
              if (registration !== null) {
                const dispose = registration
                registration = null
                dispose()
              }
            }
          })

          // ---- Pinned active message -----------------------------------------

          const pinnedMessage = createPinnedMessage()
          ctx.slots.inject('conversation.session.header.utilities', () => {
            let registration = null
            const sync = () => {
              const active = settings.get().pinCurrentMessage !== false
              if (active && registration === null) {
                registration = ctx.slots.register({
                  name: 'conversation.session.header.utilities',
                  id: 'harness-tweaks-pin',
                  order: 20,
                  label: () => t('pin.title'),
                  locale: NS,
                }, pinnedMessage)
              } else if (!active && registration !== null) {
                const dispose = registration
                registration = null
                dispose()
              }
            }
            sync()
            const unsubscribe = settings.subscribe(sync)
            return () => {
              unsubscribe()
              if (registration !== null) {
                const dispose = registration
                registration = null
                dispose()
              }
            }
          })
        }

        // ---- Sound cues ----------------------------------------------------

        if (typeof window === 'undefined' || typeof document === 'undefined') return
        const AudioFactory = window.AudioContext ?? window.webkitAudioContext
        if (typeof AudioFactory !== 'function') return

        let engine = null
        let disposed = false
        let lastCueAt = 0
        let lastCueKind = ''

        /** Create or reuse the audio engine. */
        const ensureEngine = () => {
          if (engine === null && !disposed) engine = createEngine(AudioFactory)
          return engine
        }

        /** Resume audio from a user gesture, so a later cue is not held. */
        const unlock = () => {
          if (!settings.get().soundCues) return
          const live = ensureEngine()
          if (live === null) return
          try {
            if (live.audio.state === 'suspended') void live.audio.resume()
          } catch {
            // A closed or missing context simply stays silent.
          }
        }

        /**
         * Play one cue. Attention is never dropped for a collision: a
         * completion that landed a moment earlier must not silence the request
         * for the user. Only an actually scheduled cue spends the collision
         * window, so a blocked context does not mute the next one.
         * @param kind - `COMPLETION` or `ATTENTION`.
         */
        const cue = (kind) => {
          if (!settings.get().soundCues) return
          const now = Date.now()
          if (kind === COMPLETION) {
            if (now - lastCueAt < MIN_GAP_MS) return
            if (lastCueKind === ATTENTION && now - lastCueAt < ATTENTION_TAIL_MS) return
          }
          const live = ensureEngine()
          if (live === null) return
          void play(live, CUES[kind]).then((played) => {
            if (!played) return
            lastCueAt = Date.now()
            lastCueKind = kind
          })
        }

        /**
         * Whether a Session is a subagent child. Subagent turns are excluded
         * from the completion cue so a fan-out of children cannot chime.
         * @param sessionId - Session identity from the status map.
         * @returns true for a catalogued subagent child.
         */
        const isSubagent = (sessionId) => {
          try {
            const list = ctx.sessions.list.getSnapshot()
            const row = list === undefined || list === null ? undefined : list.byId[sessionId]
            return row !== undefined && row !== null && row.origin === 'subagent'
          } catch {
            return false
          }
        }

        let previous = readStatus(ctx.uiSession.sessionStatus)

        /** Diff the published status against the last snapshot and cue. */
        const handleStatus = () => {
          const next = readStatus(ctx.uiSession.sessionStatus)
          let attention = false
          let completion = false
          for (const [sessionId, status] of next) {
            if (status === undefined || status === null) continue
            const before = previous.get(sessionId)
            if (
              status.pendingInteraction !== undefined
              && (before === undefined || before.pendingInteraction !== status.pendingInteraction)
            ) attention = true
            if (
              !completion
              && before !== undefined
              && before.running === true
              && status.running === false
              && status.pendingInteraction === undefined
              && !isSubagent(sessionId)
            ) completion = true
          }
          previous = next
          if (attention) cue(ATTENTION)
          else if (completion) cue(COMPLETION)
        }

        ctx.effect(() => {
          const unsubscribe = ctx.uiSession.sessionStatus.subscribe(handleStatus)
          window.addEventListener('pointerdown', unlock, { capture: true, passive: true })
          window.addEventListener('keydown', unlock, { capture: true, passive: true })
          return () => {
            try { unsubscribe() } catch { /* already released */ }
            window.removeEventListener('pointerdown', unlock, true)
            window.removeEventListener('keydown', unlock, true)
            disposed = true
            const live = engine
            engine = null
            if (live !== null) {
              try { void live.audio.close() } catch { /* already closed */ }
            }
          }
        }, 'harness-tweaks: session status subscription and audio engine')
      },
    }
  },
})
