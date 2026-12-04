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

    /**
     * Tell the Host half whether the control frame may show. The Desktop Host
     * and the renderer do not share a settings object, so this one boolean is
     * sent over loopback. A Web profile has no Host half listening; the failed
     * request is ignored.
     * @param enabled - the page's "Control frame" switch.
     */
    function sendControlFrame(enabled) {
      if (typeof fetch !== 'function') return
      let attempts = 0
      const send = () => {
        try {
          void fetch(CONTROL_FRAME_URL, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ enabled: enabled === true }),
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
        'autoWorkspaces.title': 'Auto-sort Workspaces',
        'autoWorkspaces.description': 'Move the Workspace with the most recently used Session to the top.',
        'autoSessions.title': 'Auto-sort Sessions',
        'autoSessions.description': 'Order Sessions inside each Workspace from the most recent to the oldest.',
        'manual.locked': 'Manual sorting is unavailable while this option is on.',
      },
      ru: {
        'sound.title': 'Звуковые сигналы',
        'sound.description': 'Мягкий сигнал при завершении хода и более настойчивый — когда ждут подтверждения, проверки плана или ответа.',
        'frame.title': 'Рамка управления',
        'frame.description': 'Показывать рамку вокруг экранов, пока агент управляет ПК.',
        'autoWorkspaces.title': 'Автосортировка рабочих пространств',
        'autoWorkspaces.description': 'Поднимать пространство с самой новой сессией наверх.',
        'autoSessions.title': 'Автосортировка сессий',
        'autoSessions.description': 'Сортировать сессии внутри пространства от самой недавней к самой старой.',
        'manual.locked': 'Пока включено, ручная сортировка недоступна.',
      },
      zh: {
        'sound.title': '声音提示',
        'sound.description': '回合结束时播放提示音；等待确认、审阅计划或回答问题时播放更明显的提示音。',
        'frame.title': '控制边框',
        'frame.description': '代理操作电脑时在屏幕周围显示边框。',
        'autoWorkspaces.title': '自动排序工作空间',
        'autoWorkspaces.description': '将最近有会话使用的工作空间移到最前。',
        'autoSessions.title': '自动排序会话',
        'autoSessions.description': '每个工作空间内的会话按最近使用到最早使用排序。',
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

    /** Best-effort shared switch primitive; the page falls back to a plain switch. */
    let Switch
    try {
      Switch = require('@deepseek-ai/dsh-client-ui-primitives').Switch
    } catch {
      Switch = undefined
    }

    /**
     * Read the persisted switch values.
     * @returns all switches, on unless explicitly turned off.
     */
    function readSettings() {
      const fallback = { soundCues: true, controlFrame: true, autoWorkspaces: true, autoSessions: true }
      try {
        const raw = localStorage.getItem(SETTINGS_KEY)
        if (raw === null || raw === '') return fallback
        const parsed = JSON.parse(raw)
        return {
          soundCues: parsed?.soundCues !== false,
          controlFrame: parsed?.controlFrame !== false,
          autoWorkspaces: parsed?.autoWorkspaces !== false,
          autoSessions: parsed?.autoSessions !== false,
        }
      } catch {
        return fallback
      }
    }

    /**
     * Small observable around the two switches. It owns the localStorage write,
     * notifies the running order rules immediately, and follows writes made in
     * another window of the same profile.
     * @returns the switch store.
     */
    function createSettingsStore() {
      let current = readSettings()
      const listeners = new Set()
      sendControlFrame(current.controlFrame)
      const syncTimer = setInterval(() => { sendControlFrame(current.controlFrame) }, 15_000)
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
          if (
            next.soundCues === current.soundCues
            && next.controlFrame === current.controlFrame
            && next.autoWorkspaces === current.autoWorkspaces
            && next.autoSessions === current.autoSessions
          ) return
          const previous = current
          current = next
          try {
            localStorage.setItem(SETTINGS_KEY, JSON.stringify(current))
          } catch {
            // A blocked storage write keeps the in-memory value for this page.
          }
          if (next.controlFrame !== previous.controlFrame) sendControlFrame(current.controlFrame)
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
     * @param props - checked value, accessible label and change callback.
     * @returns a button styled as a switch.
     */
    function FallbackSwitch({ checked, label, onChange }) {
      return React.createElement('button', {
        type: 'button',
        role: 'switch',
        'aria-checked': checked === true,
        'aria-label': label,
        onClick: () => { onChange(!checked) },
        style: {
          position: 'relative',
          width: 36,
          height: 20,
          flex: 'none',
          padding: 0,
          border: 'none',
          borderRadius: 10,
          cursor: 'pointer',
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
      }

      function ToggleRow({ title, description, checked, locked, onChange }) {
        return React.createElement('div', { style: styles.row },
          React.createElement('div', null,
            React.createElement('div', { style: styles.title }, title),
            React.createElement('div', { style: styles.description }, description),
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
          React.createElement(ToggleRow, {
            title: t('frame.title'),
            description: t('frame.description'),
            checked: current.controlFrame,
            onChange: value => { settings.update({ controlFrame: value }) },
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
        )
      }
    }

    return {
      inject: ['sessions', 'uiSession', 'slots', 'locale'],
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

        if (ctx.slots !== undefined && ctx.slots !== null && React !== undefined) {
          ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
            name: 'plugins.bundle.config',
            key: '@local/harness-tweaks',
            locale: NS,
          }, createSettingsPage({ settings })))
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
