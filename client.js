/**
 * Sound cues — browser half.
 *
 * Turns two published Session facts into two short synthesized cues:
 *
 * - a soft two-note chime when a turn stops running with nothing waiting for
 *   the user — "the work is done";
 * - a firmer three-note call when a Session publishes a new pending
 *   interaction — an approval, a plan review, or an agent question — "you are
 *   needed".
 *
 * Both cues are generated locally with the Web Audio API, so the plugin ships
 * no audio files, fetches nothing, and sends nothing anywhere. It only reads
 * the publicly published Session status source and the Session list; it
 * registers no tool, projection, or Session event and writes no DOM.
 *
 * The status source is `ctx.uiSession.sessionStatus`, whose values carry
 * `running`, the highest-precedence `pendingInteraction`, and
 * `completionUnread`. The cue state machine takes its baseline from that
 * source at activation, so an already-pending approval or a Session that is
 * already idle never plays a cue on page load.
 */
window.__ModuleLoader__.load({
  id: '@local/sound-cues',
  factory() {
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

    return {
      inject: ['sessions', 'uiSession'],
      /**
       * Subscribe to the published Session status and play the cues.
       * @param ctx - root Client context.
       */
      apply(ctx) {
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
        }, 'sound-cues: session status subscription and audio engine')
      },
    }
  },
})
