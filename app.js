(() => {
  'use strict';

  const STORAGE_KEYS = {
    interval: 'hydra_interval_minutes',
    ringtone: 'hydra_ringtone',
    theme: 'hydra_theme',
    runtime: 'hydra_timer_runtime',
    activeHoursEnabled: 'hydra_active_hours_enabled',
    activeStart: 'hydra_active_start',
    activeEnd: 'hydra_active_end',
  };

  const FOUR_PULSE_PATTERN = [250, 120, 250, 120, 250, 120, 250];
  const RING_RADIUS = 96;
  const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
  const DEFAULT_INTERVAL_MIN = 15;
  const MIN_INTERVAL_MIN = 0.1;
  const MAX_INTERVAL_MIN = 480;
  const DEFAULT_ACTIVE_START = '08:00';
  const DEFAULT_ACTIVE_END = '20:00';

  // DOM References
  const el = {
    card: document.querySelector('.card'),
    themeToggle: document.getElementById('themeToggle'),
    statusText: document.getElementById('statusText'),
    timerStateLabel: document.getElementById('timerStateLabel'),
    timerDisplay: document.getElementById('timerDisplay'),
    nextAtLabel: document.getElementById('nextAtLabel'),
    progressCircle: document.getElementById('progressCircle'),
    startPauseBtn: document.getElementById('startPauseBtn'),
    resetBtn: document.getElementById('resetBtn'),
    intervalInput: document.getElementById('intervalInput'),
    presetChips: Array.from(document.querySelectorAll('.chip[data-minutes]')),
    ringtoneSelect: document.getElementById('ringtoneSelect'),
    testSoundBtn: document.getElementById('testSoundBtn'),
    testVibrationBtn: document.getElementById('testVibrationBtn'),
    vibeBadge: document.getElementById('vibeBadge'),
    scheduleToggle: document.getElementById('scheduleToggle'),
    scheduleBadge: document.getElementById('scheduleBadge'),
    schedulePanel: document.getElementById('schedulePanel'),
    activeStartInput: document.getElementById('activeStartInput'),
    activeEndInput: document.getElementById('activeEndInput'),
    reminderModal: document.getElementById('reminderModal'),
    modalDesc: document.getElementById('modalDesc'),
    dismissRestartBtn: document.getElementById('dismissRestartBtn'),
    replayAlertBtn: document.getElementById('replayAlertBtn'),
  };

  // State
  const state = {
    intervalMinutes: DEFAULT_INTERVAL_MIN,
    ringtone: 'gentle-chime',
    activeHoursEnabled: true,
    activeStart: DEFAULT_ACTIVE_START,
    activeEnd: DEFAULT_ACTIVE_END,
    status: 'idle', // 'idle' | 'running' | 'paused' | 'quiet'
    endTime: null,
    remainingMs: DEFAULT_INTERVAL_MIN * 60_000,
    quietTotalMs: 12 * 3600_000,
    tickHandle: null,
    modalAutoHideHandle: null,
    lastNativePollMs: 0,
    audioCtx: null,
    activeNotification: null,
  };

  // Initialize SVG progress ring geometry
  el.progressCircle.style.strokeDasharray = `${RING_CIRCUMFERENCE}`;
  el.progressCircle.style.strokeDashoffset = '0';

  // --- Theme Management ---
  function getPreferredTheme() {
    const saved = localStorage.getItem(STORAGE_KEYS.theme);
    if (saved === 'light' || saved === 'dark') return saved;
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }

  function syncNativeTheme(theme) {
    if (hasAndroidBridge() && typeof window.AndroidBridge.setDarkTheme === 'function') {
      try {
        window.AndroidBridge.setDarkTheme(theme === 'dark');
      } catch {
        // Ignore
      }
    }
    if (hasIOSBridge()) {
      postIOSMessage({ action: 'setDarkTheme', isDark: theme === 'dark' });
    }
  }

  function applyTheme(theme) {
    if (theme === 'light' || theme === 'dark') {
      document.documentElement.setAttribute('data-theme', theme);
      syncNativeTheme(theme);
    }
  }

  function toggleTheme() {
    const current = document.documentElement.getAttribute('data-theme') || getPreferredTheme();
    const next = current === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    localStorage.setItem(STORAGE_KEYS.theme, next);
  }

  // --- Web Audio API Synthesizer ---
  function ensureAudioContext() {
    if (!state.audioCtx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        state.audioCtx = new AudioCtx();
      }
    }
    if (state.audioCtx && state.audioCtx.state === 'suspended') {
      state.audioCtx.resume().catch(() => {});
    }
    return state.audioCtx;
  }

  function playTone(ctx, { freq, endFreq, start, duration, type = 'sine', peak = 0.22 }) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;

    osc.frequency.setValueAtTime(freq, start);
    if (endFreq && endFreq !== freq) {
      osc.frequency.exponentialRampToValueAtTime(endFreq, start + duration);
    }

    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(peak, start + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(start);
    osc.stop(start + duration + 0.02);
  }

  function playRingtone(id) {
    if (hasAndroidBridge() && typeof window.AndroidBridge.playRingtone === 'function') {
      try {
        window.AndroidBridge.playRingtone(id);
        return;
      } catch {
        // Fall through to Web Audio synthesizer
      }
    }
    if (hasIOSBridge()) {
      postIOSMessage({ action: 'playRingtone', ringtone: id });
      return;
    }

    const ctx = ensureAudioContext();
    if (!ctx) return;

    const now = ctx.currentTime + 0.02;

    switch (id) {
      case 'water-drop': {
        // Two crisp upward pitch-sweep water droplets
        playTone(ctx, { freq: 380, endFreq: 1120, start: now, duration: 0.16, type: 'sine', peak: 0.58 });
        playTone(ctx, { freq: 520, endFreq: 1460, start: now + 0.24, duration: 0.15, type: 'sine', peak: 0.48 });
        playTone(ctx, { freq: 780, endFreq: 1680, start: now + 0.48, duration: 0.14, type: 'sine', peak: 0.4 });
        break;
      }

      case 'soft-bell': {
        // Bell fundamental + harmonic shimmer struck twice
        [0, 0.56].forEach((offset) => {
          playTone(ctx, { freq: 880, start: now + offset, duration: 0.6, type: 'sine', peak: 0.48 });
          playTone(ctx, { freq: 1760, start: now + offset, duration: 0.4, type: 'sine', peak: 0.18 });
          playTone(ctx, { freq: 2637, start: now + offset, duration: 0.28, type: 'triangle', peak: 0.1 });
        });
        break;
      }

      case 'classic-beep': {
        // Clean dual-tone reminder pulse
        [0, 0.32, 0.64].forEach((offset) => {
          playTone(ctx, { freq: 880, start: now + offset, duration: 0.13, type: 'triangle', peak: 0.48 });
          playTone(ctx, { freq: 1174.66, start: now + offset + 0.13, duration: 0.14, type: 'triangle', peak: 0.48 });
        });
        break;
      }

      case 'gentle-chime':
      default: {
        // Warm ascending triad chime (C5 - E5 - G5 - C6)
        const notes = [523.25, 659.25, 783.99, 1046.5];
        notes.forEach((freq, idx) => {
          playTone(ctx, {
            freq,
            start: now + idx * 0.14,
            duration: idx === notes.length - 1 ? 0.72 : 0.46,
            type: 'sine',
            peak: 0.46,
          });
        });
        break;
      }
    }
  }

  // --- 4-Pulse Vibration ---
  function hasAndroidBridge() {
    return typeof window !== 'undefined' && typeof window.AndroidBridge === 'object' && window.AndroidBridge !== null;
  }

  function hasIOSBridge() {
    return Boolean(
      typeof window !== 'undefined' &&
      window.webkit &&
      window.webkit.messageHandlers &&
      window.webkit.messageHandlers.iosBridge
    );
  }

  function postIOSMessage(payload) {
    if (!hasIOSBridge()) return false;
    try {
      window.webkit.messageHandlers.iosBridge.postMessage(payload);
      return true;
    } catch {
      return false;
    }
  }

  function hasNativeScheduler() {
    return (
      hasAndroidBridge() &&
      typeof window.AndroidBridge.syncNativeTimer === 'function' &&
      typeof window.AndroidBridge.getNativeStateJson === 'function'
    );
  }

  function supportsVibration() {
    return hasAndroidBridge() || hasIOSBridge() || (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function');
  }

  function triggerFourPulseVibration(feedbackEl) {
    let triggered = false;
    if (hasAndroidBridge() && typeof window.AndroidBridge.vibrateFourPulse === 'function') {
      try {
        window.AndroidBridge.vibrateFourPulse();
        triggered = true;
      } catch {
        triggered = false;
      }
    } else if (hasIOSBridge()) {
      triggered = postIOSMessage({ action: 'vibrateFourPulse' });
    } else if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        triggered = navigator.vibrate(FOUR_PULSE_PATTERN);
      } catch {
        triggered = false;
      }
    }

    if (feedbackEl) {
      feedbackEl.classList.remove('is-pulsing');
      // Force reflow so rapid re-tests replay the pulse animation
      void feedbackEl.offsetWidth;
      feedbackEl.classList.add('is-pulsing');
      window.setTimeout(() => feedbackEl.classList.remove('is-pulsing'), 1400);
    }

    return triggered;
  }

  function stopVibration() {
    if (hasAndroidBridge() && typeof window.AndroidBridge.stopVibration === 'function') {
      try {
        window.AndroidBridge.stopVibration();
      } catch {
        // Ignore
      }
    }
    if (hasIOSBridge()) {
      postIOSMessage({ action: 'stopVibration' });
    }
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate(0);
      } catch {
        // Ignore
      }
    }
  }

  // --- Formatting & UI Rendering ---
  function clampInterval(value) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed < MIN_INTERVAL_MIN) return DEFAULT_INTERVAL_MIN;
    return Math.min(MAX_INTERVAL_MIN, Math.round(parsed * 100) / 100);
  }

  function formatDuration(ms) {
    const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;

    const pad = (n) => String(n).padStart(2, '0');
    if (hours > 0) {
      return `${hours}:${pad(minutes)}:${pad(seconds)}`;
    }
    return `${pad(minutes)}:${pad(seconds)}`;
  }

  function formatClockTime(timestamp) {
    return new Date(timestamp).toLocaleTimeString([], {
      hour: 'numeric',
      minute: '2-digit',
    });
  }

  function formatMinutesLabel(minutes) {
    return String(minutes);
  }

  function isValidTimeString(value) {
    return typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
  }

  function parseTimeToMinutes(timeStr) {
    const [hours, minutes] = timeStr.split(':').map(Number);
    return hours * 60 + minutes;
  }

  function formatTimeString12h(timeStr) {
    const [hours, minutes] = timeStr.split(':').map(Number);
    const d = new Date();
    d.setHours(hours, minutes, 0, 0);
    return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }

  function isTimestampWithinActiveHours(timestampMs) {
    if (!state.activeHoursEnabled) return true;
    const startMin = parseTimeToMinutes(state.activeStart);
    const endMin = parseTimeToMinutes(state.activeEnd);
    if (startMin === endMin) return true;

    const d = new Date(timestampMs);
    const currentMin = d.getHours() * 60 + d.getMinutes();

    if (startMin < endMin) {
      return currentMin >= startMin && currentMin < endMin;
    }
    return currentMin >= startMin || currentMin < endMin;
  }

  function getNextActiveStartTimestamp(fromMs) {
    const [sh, sm] = state.activeStart.split(':').map(Number);
    const candidate = new Date(fromMs);
    candidate.setHours(sh, sm, 0, 0);
    if (candidate.getTime() <= fromMs) {
      candidate.setDate(candidate.getDate() + 1);
    }
    return candidate.getTime();
  }

  function getQuietSpanMs(nextStartMs) {
    const [eh, em] = state.activeEnd.split(':').map(Number);
    const prevEnd = new Date(nextStartMs);
    prevEnd.setHours(eh, em, 0, 0);
    if (prevEnd.getTime() >= nextStartMs) {
      prevEnd.setDate(prevEnd.getDate() - 1);
    }
    return Math.max(60_000, nextStartMs - prevEnd.getTime());
  }

  function syncPresetChips() {
    el.presetChips.forEach((chip) => {
      const chipMinutes = Number(chip.dataset.minutes);
      chip.classList.toggle('is-active', chipMinutes === state.intervalMinutes);
    });
  }

  function updateVibrationBadge() {
    el.vibeBadge.textContent = supportsVibration()
      ? '4-pulse ready'
      : '4-pulse (device unsupported)';
  }

  function updateScheduleUI() {
    el.scheduleToggle.checked = state.activeHoursEnabled;
    el.schedulePanel.classList.toggle('is-disabled', !state.activeHoursEnabled);
    el.activeStartInput.disabled = !state.activeHoursEnabled;
    el.activeEndInput.disabled = !state.activeHoursEnabled;

    el.scheduleBadge.classList.remove('is-quiet', 'is-off');
    if (!state.activeHoursEnabled) {
      el.scheduleBadge.textContent = 'Always on';
      el.scheduleBadge.classList.add('is-off');
    } else if (!isTimestampWithinActiveHours(Date.now())) {
      el.scheduleBadge.textContent = `Quiet until ${formatTimeString12h(state.activeStart)}`;
      el.scheduleBadge.classList.add('is-quiet');
    } else {
      el.scheduleBadge.textContent = `${formatTimeString12h(state.activeStart)} – ${formatTimeString12h(state.activeEnd)}`;
    }
  }

  function render() {
    const isQuiet = state.status === 'quiet';
    const totalMs = isQuiet ? state.quietTotalMs : state.intervalMinutes * 60_000;
    const clampedRemaining = Math.max(0, Math.min(totalMs, state.remainingMs));
    const formatted = formatDuration(clampedRemaining);

    el.timerDisplay.textContent = formatted;
    el.card.classList.toggle('is-quiet', isQuiet);

    // Update circular ring progress
    const progress = totalMs > 0 ? clampedRemaining / totalMs : 0;
    const offset = RING_CIRCUMFERENCE * (1 - progress);
    el.progressCircle.style.strokeDashoffset = `${offset}`;

    // Labels & button states
    if (state.status === 'running') {
      el.startPauseBtn.textContent = 'Pause';
      el.timerStateLabel.textContent = 'HYDRATING IN';
      el.statusText.textContent = 'Timer running';
      el.nextAtLabel.textContent = state.endTime
        ? `Reminder at ${formatClockTime(state.endTime)}`
        : `Every ${formatMinutesLabel(state.intervalMinutes)} min`;
      document.title = `${formatted} • Water Reminder`;
    } else if (state.status === 'quiet') {
      el.startPauseBtn.textContent = 'Pause';
      el.timerStateLabel.textContent = 'QUIET HOURS';
      el.statusText.textContent = 'Night mode — alarms silenced';
      el.nextAtLabel.textContent = state.endTime
        ? `Resumes at ${formatClockTime(state.endTime)}`
        : `Resumes at ${formatTimeString12h(state.activeStart)}`;
      document.title = `Quiet (${formatted}) • Water Reminder`;
    } else if (state.status === 'paused') {
      el.startPauseBtn.textContent = 'Resume';
      el.timerStateLabel.textContent = 'PAUSED';
      el.statusText.textContent = 'Timer paused';
      el.nextAtLabel.textContent = `Every ${formatMinutesLabel(state.intervalMinutes)} min`;
      document.title = `Paused (${formatted}) • Water Reminder`;
    } else {
      el.startPauseBtn.textContent = 'Start';
      el.timerStateLabel.textContent = 'NEXT REMINDER';
      el.statusText.textContent =
        state.activeHoursEnabled && !isTimestampWithinActiveHours(Date.now())
          ? `Quiet hours until ${formatTimeString12h(state.activeStart)}`
          : 'Ready to stay hydrated';
      el.nextAtLabel.textContent = `Every ${formatMinutesLabel(state.intervalMinutes)} min`;
      document.title = 'Hydra — Water Reminder';
    }

    syncPresetChips();
    updateScheduleUI();
  }

  // --- Persistence ---
  function syncNativeFromState() {
    if (hasNativeScheduler()) {
      try {
        window.AndroidBridge.syncNativeTimer(
          state.status,
          Math.round(state.endTime || 0),
          Math.round(state.intervalMinutes * 60_000),
          Math.round(state.quietTotalMs || 12 * 3600_000),
          Boolean(state.activeHoursEnabled),
          state.activeStart,
          state.activeEnd,
          state.ringtone
        );
      } catch {
        // Ignore
      }
    }
    if (hasIOSBridge()) {
      postIOSMessage({
        action: 'syncNativeTimer',
        status: state.status,
        endTimeMs: Math.round(state.endTime || 0),
        intervalMs: Math.round(state.intervalMinutes * 60_000),
        quietTotalMs: Math.round(state.quietTotalMs || 12 * 3600_000),
        activeHoursEnabled: Boolean(state.activeHoursEnabled),
        activeStart: state.activeStart,
        activeEnd: state.activeEnd,
        ringtone: state.ringtone,
      });
    }
  }

  function saveSettings(syncNative = true) {
    localStorage.setItem(STORAGE_KEYS.interval, String(state.intervalMinutes));
    localStorage.setItem(STORAGE_KEYS.ringtone, state.ringtone);
    localStorage.setItem(STORAGE_KEYS.activeHoursEnabled, String(state.activeHoursEnabled));
    localStorage.setItem(STORAGE_KEYS.activeStart, state.activeStart);
    localStorage.setItem(STORAGE_KEYS.activeEnd, state.activeEnd);
    if (syncNative) {
      syncNativeFromState();
    }
  }

  function saveRuntime(syncNative = true) {
    const payload = {
      status: state.status,
      endTime: state.endTime,
      remainingMs: state.remainingMs,
      quietTotalMs: state.quietTotalMs,
    };
    localStorage.setItem(STORAGE_KEYS.runtime, JSON.stringify(payload));
    if (syncNative) {
      syncNativeFromState();
    }
  }

  function applyNativeState(rawJson, didAlert = false) {
    if (!rawJson) return false;
    try {
      const nativeState = typeof rawJson === 'string' ? JSON.parse(rawJson) : rawJson;
      if (!nativeState || !nativeState.status) return false;

      if (typeof nativeState.intervalMs === 'number' && nativeState.intervalMs >= 6_000) {
        state.intervalMinutes = clampInterval(nativeState.intervalMs / 60_000);
        el.intervalInput.value = formatMinutesLabel(state.intervalMinutes);
      }
      if (
        nativeState.ringtone &&
        Array.from(el.ringtoneSelect.options).some((opt) => opt.value === nativeState.ringtone)
      ) {
        state.ringtone = nativeState.ringtone;
        el.ringtoneSelect.value = state.ringtone;
      }
      if (typeof nativeState.activeHoursEnabled === 'boolean') {
        state.activeHoursEnabled = nativeState.activeHoursEnabled;
      }
      if (isValidTimeString(nativeState.activeStart)) {
        state.activeStart = nativeState.activeStart;
        el.activeStartInput.value = state.activeStart;
      }
      if (isValidTimeString(nativeState.activeEnd)) {
        state.activeEnd = nativeState.activeEnd;
        el.activeEndInput.value = state.activeEnd;
      }
      if (typeof nativeState.quietTotalMs === 'number' && nativeState.quietTotalMs > 0) {
        state.quietTotalMs = nativeState.quietTotalMs;
      }

      const now = Date.now();
      state.status = nativeState.status;
      if (nativeState.status === 'running' || nativeState.status === 'quiet') {
        state.endTime = typeof nativeState.endTimeMs === 'number' ? nativeState.endTimeMs : 0;
        state.remainingMs = Math.max(0, state.endTime - now);
        startTicking();
      } else {
        stopTicking();
        state.endTime = null;
        state.remainingMs = state.intervalMinutes * 60_000;
      }

      saveSettings(false);
      saveRuntime(false);
      render();

      if (didAlert && state.status === 'running' && state.endTime) {
        showReminderPopupOnly(state.endTime, state.intervalMinutes * 60_000);
      }
      return true;
    } catch {
      return false;
    }
  }

  function loadPersistedState() {
    const savedTheme = localStorage.getItem(STORAGE_KEYS.theme);
    if (savedTheme === 'light' || savedTheme === 'dark') {
      applyTheme(savedTheme);
    } else {
      syncNativeTheme(getPreferredTheme());
    }

    const savedInterval = localStorage.getItem(STORAGE_KEYS.interval);
    if (savedInterval !== null) {
      state.intervalMinutes = clampInterval(savedInterval);
    }
    el.intervalInput.value = formatMinutesLabel(state.intervalMinutes);

    const savedRingtone = localStorage.getItem(STORAGE_KEYS.ringtone);
    if (
      savedRingtone &&
      Array.from(el.ringtoneSelect.options).some((opt) => opt.value === savedRingtone)
    ) {
      state.ringtone = savedRingtone;
    }
    el.ringtoneSelect.value = state.ringtone;

    const savedActiveEnabled = localStorage.getItem(STORAGE_KEYS.activeHoursEnabled);
    if (savedActiveEnabled === 'false') {
      state.activeHoursEnabled = false;
    }

    const savedActiveStart = localStorage.getItem(STORAGE_KEYS.activeStart);
    if (isValidTimeString(savedActiveStart)) {
      state.activeStart = savedActiveStart;
    }

    const savedActiveEnd = localStorage.getItem(STORAGE_KEYS.activeEnd);
    if (isValidTimeString(savedActiveEnd)) {
      state.activeEnd = savedActiveEnd;
    }

    el.activeStartInput.value = state.activeStart;
    el.activeEndInput.value = state.activeEnd;

    // On Android, adopt the native background service's live state if already active/paused
    if (hasNativeScheduler()) {
      try {
        const nativeRaw = window.AndroidBridge.getNativeStateJson();
        const parsed = nativeRaw ? JSON.parse(nativeRaw) : null;
        if (parsed && parsed.status && parsed.status !== 'idle') {
          applyNativeState(parsed, false);
          return;
        }
      } catch {
        // Fall through to localStorage restore
      }
    }

    // Restore active, quiet, or paused countdown if present
    state.remainingMs = state.intervalMinutes * 60_000;
    const rawRuntime = localStorage.getItem(STORAGE_KEYS.runtime);
    if (rawRuntime) {
      try {
        const runtime = JSON.parse(rawRuntime);
        const now = Date.now();
        if (runtime.status === 'running' && typeof runtime.endTime === 'number') {
          if (state.activeHoursEnabled && !isTimestampWithinActiveHours(now)) {
            enterQuietMode(now);
            return;
          }
          const left = runtime.endTime - now;
          if (left > 0) {
            state.status = 'running';
            state.endTime = runtime.endTime;
            state.remainingMs = left;
            startTicking();
            syncNativeFromState();
          } else {
            triggerReminderAlert();
          }
        } else if (runtime.status === 'quiet' && typeof runtime.endTime === 'number') {
          if (!state.activeHoursEnabled) {
            state.status = 'running';
            state.endTime = now + state.remainingMs;
            startTicking();
            syncNativeFromState();
          } else if (runtime.endTime > now) {
            state.status = 'quiet';
            state.endTime = runtime.endTime;
            state.remainingMs = runtime.endTime - now;
            state.quietTotalMs =
              typeof runtime.quietTotalMs === 'number' && runtime.quietTotalMs > 0
                ? runtime.quietTotalMs
                : getQuietSpanMs(runtime.endTime);
            startTicking();
            syncNativeFromState();
          } else if (isTimestampWithinActiveHours(now)) {
            triggerReminderAlert();
          } else {
            enterQuietMode(now);
          }
        } else if (runtime.status === 'paused' && typeof runtime.remainingMs === 'number') {
          state.status = 'paused';
          state.remainingMs = Math.max(1000, Math.min(state.intervalMinutes * 60_000, runtime.remainingMs));
        }
      } catch {
        localStorage.removeItem(STORAGE_KEYS.runtime);
      }
    }
  }

  // --- Notifications ---
  function getTauriNotificationApi() {
    if (
      typeof window !== 'undefined' &&
      window.__TAURI__ &&
      window.__TAURI__.notification
    ) {
      return window.__TAURI__.notification;
    }
    return null;
  }

  async function maybeRequestNotificationPermission() {
    const tauriNotif = getTauriNotificationApi();
    if (tauriNotif) {
      try {
        const granted = await tauriNotif.isPermissionGranted();
        if (!granted) {
          await tauriNotif.requestPermission();
        }
      } catch {
        // Ignore
      }
      return;
    }

    if ('Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission().catch(() => {});
    }
  }

  async function showSystemNotification() {
    if (hasAndroidBridge() && typeof window.AndroidBridge.showNotification === 'function') {
      try {
        window.AndroidBridge.showNotification(
          'Time to hydrate!',
          'Drink a glass of water. Your next reminder is already running.'
        );
        return;
      } catch {
        // Fall through to web Notification API
      }
    }
    if (hasIOSBridge()) {
      postIOSMessage({
        action: 'showNotification',
        title: 'Time to hydrate!',
        body: 'Drink a glass of water. Your next reminder is already running.',
        ringtone: state.ringtone,
      });
      return;
    }

    const tauriNotif = getTauriNotificationApi();
    if (tauriNotif) {
      try {
        let granted = await tauriNotif.isPermissionGranted();
        if (!granted) {
          granted = (await tauriNotif.requestPermission()) === 'granted';
        }
        if (granted) {
          tauriNotif.sendNotification({
            title: 'Time to hydrate!',
            body: 'Drink a glass of water. Your next reminder is already running.',
          });
        }
        return;
      } catch {
        // Fall through to web Notification API
      }
    }

    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    try {
      if (state.activeNotification) {
        state.activeNotification.close();
      }
      const notification = new Notification('Time to hydrate!', {
        body: 'Drink a glass of water. Your next reminder is already running.',
        icon: './icon.svg',
        tag: 'hydra-water-reminder',
        renotify: true,
      });
      notification.onclick = () => {
        window.focus();
        notification.close();
      };
      state.activeNotification = notification;
    } catch {
      // Some mobile browsers require ServiceWorkerRegistration.showNotification
    }
  }

  function closeSystemNotification() {
    if (state.activeNotification) {
      state.activeNotification.close();
      state.activeNotification = null;
    }
  }

  // --- Timer Engine (Timestamp-based) ---
  function stopTicking() {
    if (state.tickHandle !== null) {
      window.clearInterval(state.tickHandle);
      state.tickHandle = null;
    }
  }

  function startTicking() {
    stopTicking();
    state.tickHandle = window.setInterval(tick, 250);
  }

  function enterQuietMode(now = Date.now()) {
    const nextStart = getNextActiveStartTimestamp(now);
    state.status = 'quiet';
    state.endTime = nextStart;
    state.remainingMs = Math.max(0, nextStart - now);
    state.quietTotalMs = getQuietSpanMs(nextStart);
    saveRuntime();
    startTicking();
    render();
  }

  function tick() {
    const now = Date.now();

    if (state.status === 'quiet' && state.endTime !== null) {
      if (!state.activeHoursEnabled) {
        state.remainingMs = state.intervalMinutes * 60_000;
        state.status = 'running';
        state.endTime = now + state.remainingMs;
        saveRuntime();
        render();
        return;
      }

      const remaining = state.endTime - now;
      if (remaining <= 0) {
        if (hasNativeScheduler()) {
          state.remainingMs = 0;
          if (now - state.lastNativePollMs >= 1000) {
            state.lastNativePollMs = now;
            try {
              applyNativeState(window.AndroidBridge.getNativeStateJson(), false);
            } catch {
              // Wait for native broadcast
            }
          }
          render();
          return;
        }
        if (isTimestampWithinActiveHours(now)) {
          triggerReminderAlert();
        } else {
          enterQuietMode(now);
        }
        return;
      }

      state.remainingMs = remaining;
      render();
      return;
    }

    if (state.status !== 'running' || state.endTime === null) return;

    if (state.activeHoursEnabled && !isTimestampWithinActiveHours(now)) {
      enterQuietMode(now);
      return;
    }

    const remaining = state.endTime - now;
    if (remaining <= 0) {
      state.remainingMs = 0;
      if (hasNativeScheduler()) {
        if (now - state.lastNativePollMs >= 1000) {
          state.lastNativePollMs = now;
          try {
            applyNativeState(window.AndroidBridge.getNativeStateJson(), false);
          } catch {
            // Wait for native broadcast
          }
        }
        render();
        return;
      }
      triggerReminderAlert();
      return;
    }

    state.remainingMs = remaining;
    render();
  }

  function startTimer() {
    ensureAudioContext();
    maybeRequestNotificationPermission();

    const now = Date.now();
    if (state.activeHoursEnabled && !isTimestampWithinActiveHours(now)) {
      enterQuietMode(now);
      return;
    }

    if (state.remainingMs <= 0) {
      state.remainingMs = state.intervalMinutes * 60_000;
    }

    state.status = 'running';
    state.endTime = now + state.remainingMs;
    saveRuntime();
    startTicking();
    render();
  }

  function pauseTimer() {
    if (state.status !== 'running' && state.status !== 'quiet') return;
    if (state.status === 'quiet') {
      state.remainingMs = state.intervalMinutes * 60_000;
    } else {
      state.remainingMs = Math.max(0, state.endTime - Date.now());
    }
    state.endTime = null;
    state.status = 'paused';
    stopTicking();
    saveRuntime();
    render();
  }

  function clearModalAutoHide() {
    if (state.modalAutoHideHandle !== null) {
      window.clearTimeout(state.modalAutoHideHandle);
      state.modalAutoHideHandle = null;
    }
  }

  function dismissModal() {
    clearModalAutoHide();
    stopVibration();
    closeSystemNotification();
    el.reminderModal.hidden = true;
  }

  function resetTimer() {
    stopTicking();
    dismissModal();
    state.status = 'idle';
    state.endTime = null;
    state.remainingMs = state.intervalMinutes * 60_000;
    saveRuntime();
    render();
  }

  function showReminderPopupOnly(nextEndMs, intervalMs) {
    el.modalDesc.textContent = `Drink a glass of water. Next reminder at ${formatClockTime(nextEndMs)}.`;
    el.reminderModal.hidden = false;
    el.dismissRestartBtn.focus();

    clearModalAutoHide();
    const autoHideMs = Math.min(15_000, Math.max(4_000, intervalMs * 0.75));
    state.modalAutoHideHandle = window.setTimeout(() => {
      el.reminderModal.hidden = true;
      state.modalAutoHideHandle = null;
    }, autoHideMs);
  }

  function triggerReminderAlert() {
    const now = Date.now();
    if (state.activeHoursEnabled && !isTimestampWithinActiveHours(now)) {
      enterQuietMode(now);
      return;
    }

    const intervalMs = state.intervalMinutes * 60_000;
    const nextEnd =
      state.endTime !== null && now - state.endTime < intervalMs
        ? state.endTime + intervalMs
        : now + intervalMs;

    // Immediately keep the continuous loop running without user intervention
    state.status = 'running';
    state.endTime = nextEnd;
    state.remainingMs = Math.max(0, nextEnd - now);
    saveRuntime();
    startTicking();
    render();

    showReminderPopupOnly(nextEnd, intervalMs);

    playRingtone(state.ringtone);
    triggerFourPulseVibration(el.reminderModal.querySelector('.modal-card'));
    showSystemNotification();
  }

  function setIntervalMinutes(newMinutes) {
    const valid = clampInterval(newMinutes);
    state.intervalMinutes = valid;
    el.intervalInput.value = formatMinutesLabel(valid);
    saveSettings();

    if (state.status === 'quiet') {
      render();
      return;
    }

    // Update current timer to match the newly chosen interval cleanly
    state.remainingMs = valid * 60_000;
    if (state.status === 'running') {
      state.endTime = Date.now() + state.remainingMs;
    } else if (state.status === 'paused') {
      state.status = 'idle';
      state.endTime = null;
    }
    saveRuntime();
    render();
  }

  function applyScheduleChange() {
    saveSettings();
    const now = Date.now();

    if (state.status === 'running') {
      if (state.activeHoursEnabled && !isTimestampWithinActiveHours(now)) {
        enterQuietMode(now);
        return;
      }
    } else if (state.status === 'quiet') {
      if (!state.activeHoursEnabled || isTimestampWithinActiveHours(now)) {
        state.remainingMs = state.intervalMinutes * 60_000;
        state.status = 'running';
        state.endTime = now + state.remainingMs;
        saveRuntime();
        startTicking();
        render();
        return;
      }
      enterQuietMode(now);
      return;
    }

    render();
  }

  // --- Event Listeners ---
  el.themeToggle.addEventListener('click', toggleTheme);

  el.startPauseBtn.addEventListener('click', () => {
    if (state.status === 'running' || state.status === 'quiet') {
      pauseTimer();
    } else {
      startTimer();
    }
  });

  el.resetBtn.addEventListener('click', resetTimer);

  el.presetChips.forEach((chip) => {
    chip.addEventListener('click', () => {
      setIntervalMinutes(Number(chip.dataset.minutes));
    });
  });

  el.intervalInput.addEventListener('change', () => {
    setIntervalMinutes(el.intervalInput.value);
  });

  el.intervalInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      el.intervalInput.blur();
    }
  });

  el.ringtoneSelect.addEventListener('change', () => {
    state.ringtone = el.ringtoneSelect.value;
    saveSettings();
  });

  el.scheduleToggle.addEventListener('change', () => {
    state.activeHoursEnabled = el.scheduleToggle.checked;
    applyScheduleChange();
  });

  el.activeStartInput.addEventListener('change', () => {
    if (isValidTimeString(el.activeStartInput.value)) {
      state.activeStart = el.activeStartInput.value;
    } else {
      el.activeStartInput.value = state.activeStart;
    }
    applyScheduleChange();
  });

  el.activeEndInput.addEventListener('change', () => {
    if (isValidTimeString(el.activeEndInput.value)) {
      state.activeEnd = el.activeEndInput.value;
    } else {
      el.activeEndInput.value = state.activeEnd;
    }
    applyScheduleChange();
  });

  el.testSoundBtn.addEventListener('click', () => {
    playRingtone(state.ringtone);
  });

  el.testVibrationBtn.addEventListener('click', () => {
    triggerFourPulseVibration(el.testVibrationBtn);
  });

  el.dismissRestartBtn.addEventListener('click', dismissModal);

  el.replayAlertBtn.addEventListener('click', () => {
    playRingtone(state.ringtone);
    triggerFourPulseVibration(el.reminderModal.querySelector('.modal-card'));
    clearModalAutoHide();
    const intervalMs = state.intervalMinutes * 60_000;
    const autoHideMs = Math.min(15_000, Math.max(4_000, intervalMs * 0.75));
    state.modalAutoHideHandle = window.setTimeout(() => {
      el.reminderModal.hidden = true;
      state.modalAutoHideHandle = null;
    }, autoHideMs);
  });

  window.onNativeTimerUpdate = (jsonStr, didAlert) => {
    applyNativeState(jsonStr, Boolean(didAlert));
  };

  function handleWakeUp() {
    if (hasNativeScheduler()) {
      try {
        applyNativeState(window.AndroidBridge.getNativeStateJson(), false);
        return;
      } catch {
        // Fall back to local tick
      }
    }
    if (state.status === 'running' || state.status === 'quiet') {
      tick();
    } else {
      render();
    }
  }

  // Snap timer accurately when returning from background or waking screen
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      handleWakeUp();
    }
  });

  window.addEventListener('focus', handleWakeUp);

  // Initialize App
  loadPersistedState();
  updateVibrationBadge();
  render();

  if (
    !hasAndroidBridge() &&
    !hasIOSBridge() &&
    'serviceWorker' in navigator &&
    (location.protocol === 'https:' || location.hostname === 'localhost')
  ) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
})();
