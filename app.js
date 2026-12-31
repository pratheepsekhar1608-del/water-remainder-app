(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var KEY = 'sip-timer-v1';
  var TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
  var CIRC = 2 * Math.PI * 52;
  var VIB = [250, 120, 250, 120, 250, 120, 250];
  var MAX_INTERVAL_MIN = 720;

  var TONE_TO_NATIVE = {
    chime: 'gentle-chime',
    drop: 'water-drop',
    bell: 'soft-bell',
    beep: 'classic-beep',
  };
  var NATIVE_TO_TONE = {
    'gentle-chime': 'chime',
    'water-drop': 'drop',
    'soft-bell': 'bell',
    'classic-beep': 'beep',
    chime: 'chime',
    drop: 'drop',
    bell: 'bell',
    beep: 'beep',
  };

  var S = {
    interval: 15,
    tone: 'chime',
    status: 'idle', // 'idle' | 'running' | 'paused'
    endAt: 0,
    rem: 0,
    waiting: false,
    win: { on: true, from: '08:00', to: '20:00' },
  };

  var ctx = null;
  var masterGain = null;
  var activeOscs = [];
  var wake = null;
  var wakeDesired = false;
  var wakeRequestInFlight = false;
  var timerId = null;
  var clockTickId = null;
  var modalHideId = null;
  var lastFocusEl = null;
  var lastNativePollMs = 0;
  var iosInitialSynced = false;

  function isFiniteNum(v) {
    return typeof v === 'number' && Number.isFinite(v);
  }

  function isValidTime(str) {
    return typeof str === 'string' && TIME_RE.test(str);
  }

  /* ---------- native bridges (Android / iOS / Tauri Desktop) ---------- */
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
    } catch (e) {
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

  function getTauriNotificationApi() {
    if (typeof window !== 'undefined' && window.__TAURI__ && window.__TAURI__.notification) {
      return window.__TAURI__.notification;
    }
    return null;
  }

  function isTauriApp() {
    return Boolean(
      typeof window !== 'undefined' &&
      (window.__TAURI__ || location.hostname === 'tauri.localhost')
    );
  }

  function nativeRingtoneId(tone) {
    return TONE_TO_NATIVE[tone] || 'gentle-chime';
  }

  function uiToneId(nativeTone) {
    return NATIVE_TO_TONE[nativeTone] || 'chime';
  }

  function syncNativeTheme() {
    var isDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    if (document.documentElement.getAttribute('data-theme') === 'dark') isDark = true;
    if (document.documentElement.getAttribute('data-theme') === 'light') isDark = false;

    if (hasAndroidBridge() && typeof window.AndroidBridge.setDarkTheme === 'function') {
      try { window.AndroidBridge.setDarkTheme(isDark); } catch (e) {}
    }
    if (hasIOSBridge()) {
      postIOSMessage({ action: 'setDarkTheme', isDark: isDark });
    }
  }

  function nativeStatusFromState() {
    if (S.status === 'running') return S.waiting ? 'quiet' : 'running';
    return S.status;
  }

  function quietSpanMs(nextStartMs) {
    if (!isFiniteNum(nextStartMs) || nextStartMs <= 0) return 12 * 3600000;
    var p = S.win.to.split(':');
    var eh = +p[0];
    var em = +p[1];
    var d = new Date(nextStartMs);
    d.setHours(eh, em, 0, 0);
    if (d.getTime() >= nextStartMs) {
      var prev = new Date(nextStartMs);
      prev.setDate(prev.getDate() - 1);
      prev.setHours(eh, em, 0, 0);
      d = prev;
    }
    return Math.max(60000, nextStartMs - d.getTime());
  }

  function syncNativeFromState() {
    var statusStr = nativeStatusFromState();
    var quietMs = S.waiting && S.endAt ? quietSpanMs(S.endAt) : 12 * 3600000;
    var ringtone = nativeRingtoneId(S.tone);
    var endMs = S.status === 'running' ? Math.round(S.endAt || 0) : 0;
    var remMs = S.status === 'paused' ? Math.round(S.rem || 0) : 0;

    if (hasNativeScheduler()) {
      try {
        window.AndroidBridge.syncNativeTimer(
          statusStr,
          endMs,
          remMs,
          Math.round(totalMs()),
          Math.round(quietMs),
          Boolean(S.win.on),
          S.win.from,
          S.win.to,
          ringtone
        );
      } catch (e) {}
    }

    if (hasIOSBridge()) {
      postIOSMessage({
        action: 'syncNativeTimer',
        status: statusStr,
        endTimeMs: endMs,
        remainingMs: remMs,
        intervalMs: Math.round(totalMs()),
        quietTotalMs: Math.round(quietMs),
        activeHoursEnabled: Boolean(S.win.on),
        activeStart: S.win.from,
        activeEnd: S.win.to,
        ringtone: ringtone,
      });
    }
  }

  /* ---------- persistence ---------- */
  function save(syncNative) {
    if (syncNative === undefined) syncNative = true;
    try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) {}
    if (syncNative) syncNativeFromState();
  }

  function migrateLegacyKeys() {
    try {
      if (localStorage.getItem(KEY) !== null) return;
      var oldInterval = localStorage.getItem('hydra_interval_minutes');
      var oldTone = localStorage.getItem('hydra_ringtone');
      var oldOn = localStorage.getItem('hydra_active_hours_enabled');
      var oldStart = localStorage.getItem('hydra_active_start');
      var oldEnd = localStorage.getItem('hydra_active_end');
      if (oldInterval === null && oldTone === null && oldOn === null) return;

      var parsedInterval = Number(oldInterval);
      if (isFiniteNum(parsedInterval) && parsedInterval >= 1) {
        S.interval = Math.min(MAX_INTERVAL_MIN, Math.round(parsedInterval));
      }
      if (oldTone) S.tone = uiToneId(oldTone);
      if (oldOn === 'false') S.win.on = false;
      if (isValidTime(oldStart)) S.win.from = oldStart;
      if (isValidTime(oldEnd)) S.win.to = oldEnd;
      save(false);
    } catch (e) {}
  }

  function applyNativeState(rawJson, didAlert, isInitialPush) {
    if (!rawJson) return false;
    try {
      var ns = typeof rawJson === 'string' ? JSON.parse(rawJson) : rawJson;
      if (!ns || !ns.status) return false;

      // Avoid clobbering existing localStorage preferences with uninitialized native idle defaults on cold start
      if (isInitialPush && ns.status === 'idle' && (S.status !== 'idle' || localStorage.getItem(KEY) !== null)) {
        syncNativeFromState();
        return false;
      }

      if (isFiniteNum(ns.intervalMs) && ns.intervalMs >= 60000 && ns.intervalMs <= MAX_INTERVAL_MIN * 60000) {
        S.interval = Math.min(MAX_INTERVAL_MIN, Math.max(1, Math.round(ns.intervalMs / 60000)));
        $('mins').value = S.interval;
      }
      if (ns.ringtone) {
        S.tone = uiToneId(ns.ringtone);
        $('tone').value = S.tone;
      }
      if (typeof ns.activeHoursEnabled === 'boolean') {
        S.win.on = ns.activeHoursEnabled;
      }
      if (isValidTime(ns.activeStart)) {
        S.win.from = ns.activeStart;
        $('from').value = S.win.from;
      }
      if (isValidTime(ns.activeEnd)) {
        S.win.to = ns.activeEnd;
        $('to').value = S.win.to;
      }

      if (ns.status === 'running' || ns.status === 'quiet') {
        S.status = 'running';
        S.waiting = ns.status === 'quiet';
        S.endAt = isFiniteNum(ns.endTimeMs) && ns.endTimeMs > 0 ? ns.endTimeMs : Date.now() + totalMs();
        S.rem = 0;
        loop();
        lockScreen(!S.waiting && !hasNativeScheduler());
      } else if (ns.status === 'paused') {
        S.status = 'paused';
        S.waiting = false;
        S.endAt = 0;
        if (isFiniteNum(ns.remainingMs) && ns.remainingMs > 0) {
          S.rem = Math.min(totalMs(), ns.remainingMs);
        } else {
          S.rem = S.rem > 0 ? S.rem : totalMs();
        }
        stopVibrate();
        lockScreen(false);
        stopLoop();
        clearModalTimer();
        $('modal').hidden = true;
      } else {
        S.status = 'idle';
        S.waiting = false;
        S.endAt = 0;
        S.rem = 0;
        stopVibrate();
        lockScreen(false);
        stopLoop();
        clearModalTimer();
        $('modal').hidden = true;
      }

      save(false);
      render();

      if (didAlert && S.status === 'running' && !S.waiting && S.endAt > 0) {
        showPopupOnly(S.endAt);
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  function restore() {
    migrateLegacyKeys();

    try {
      var rawSaved = localStorage.getItem(KEY);
      if (rawSaved) {
        var saved = JSON.parse(rawSaved);
        if (saved && typeof saved === 'object') {
          if (isFiniteNum(saved.interval) && saved.interval >= 1 && saved.interval <= MAX_INTERVAL_MIN) {
            S.interval = Math.round(saved.interval);
          }
          if (['chime', 'drop', 'bell', 'beep'].indexOf(saved.tone) > -1) {
            S.tone = saved.tone;
          }
          if (saved.status === 'running' && isFiniteNum(saved.endAt) && saved.endAt > 0 && saved.endAt < 8.64e15) {
            S.status = 'running';
            S.endAt = saved.endAt;
            S.rem = 0;
          } else if (saved.status === 'paused' && isFiniteNum(saved.rem) && saved.rem > 0 && saved.rem <= MAX_INTERVAL_MIN * 60000) {
            S.status = 'paused';
            S.rem = saved.rem;
            S.endAt = 0;
          }
          if (saved.win && typeof saved.win === 'object') {
            S.win.on = saved.win.on !== false;
            if (isValidTime(saved.win.from)) S.win.from = saved.win.from;
            if (isValidTime(saved.win.to)) S.win.to = saved.win.to;
          }
          S.waiting = S.status === 'running' && Boolean(saved.waiting);
        }
      }
    } catch (e) {
      try { localStorage.removeItem(KEY); } catch (ignored) {}
    }

    $('mins').value = S.interval;
    $('tone').value = S.tone;
    $('from').value = S.win.from;
    $('to').value = S.win.to;

    if (hasNativeScheduler()) {
      try {
        var raw = window.AndroidBridge.getNativeStateJson();
        var parsed = raw ? JSON.parse(raw) : null;
        if (parsed && parsed.status && parsed.status !== 'idle') {
          applyNativeState(parsed, false, true);
          return;
        }
      } catch (e) {}
    }

    if (S.status === 'running') {
      lockScreen(!S.waiting && !hasNativeScheduler());
      loop();
      // On iOS, defer expiry firing until ViewController pushes native state on didFinish
      if (!hasIOSBridge() || iosInitialSynced || S.endAt > Date.now()) {
        tick();
      } else {
        render();
      }
    } else {
      render();
    }
  }

  /* ---------- audio ---------- */
  function audio() {
    try {
      if (!ctx) {
        var AC = window.AudioContext || window.webkitAudioContext;
        if (AC) {
          ctx = new AC();
          masterGain = ctx.createGain();
          masterGain.gain.value = 0.85;
          masterGain.connect(ctx.destination);
        }
      }
      if (ctx && (ctx.state === 'suspended' || ctx.state === 'interrupted')) {
        var p = ctx.resume();
        if (p && typeof p.catch === 'function') p.catch(function () {});
      }
    } catch (e) {}
    return ctx;
  }

  function stopWebAudio() {
    for (var i = 0; i < activeOscs.length; i++) {
      try { activeOscs[i].stop(); } catch (e) {}
    }
    activeOscs = [];
  }

  function note(freq, start, dur, type, vol, endFreq) {
    var o = ctx.createOscillator();
    var g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, start);
    if (endFreq) o.frequency.exponentialRampToValueAtTime(endFreq, start + dur);
    g.gain.setValueAtTime(0.0001, start);
    g.gain.exponentialRampToValueAtTime(vol, start + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
    o.connect(g);
    g.connect(masterGain || ctx.destination);
    activeOscs.push(o);
    o.onended = function () {
      var idx = activeOscs.indexOf(o);
      if (idx > -1) activeOscs.splice(idx, 1);
    };
    o.start(start);
    o.stop(start + dur + 0.05);
  }

  var TONES = {
    chime: function (t) { note(784, t, 1.4, 'sine', 0.42); note(1175, t + 0.18, 1.6, 'sine', 0.34); note(1568, t + 0.36, 1.8, 'sine', 0.24); },
    drop: function (t) { note(1400, t, 0.22, 'sine', 0.50, 420); note(1000, t + 0.4, 0.3, 'sine', 0.34, 320); },
    bell: function (t) { note(523, t, 2.4, 'sine', 0.42); note(784, t, 2.0, 'sine', 0.20); note(1250, t, 1.4, 'sine', 0.11); },
    beep: function (t) { for (var i = 0; i < 3; i++) note(880, t + i * 0.28, 0.16, 'square', 0.18); },
  };

  function playTone(name) {
    if (hasAndroidBridge() && typeof window.AndroidBridge.playRingtone === 'function') {
      try {
        window.AndroidBridge.playRingtone(nativeRingtoneId(name));
        return;
      } catch (e) {}
    }
    if (hasIOSBridge()) {
      postIOSMessage({ action: 'playRingtone', ringtone: nativeRingtoneId(name) });
      return;
    }
    if (!audio()) return;
    stopWebAudio();
    var schedule = function () {
      try {
        (TONES[name] || TONES.chime)(ctx.currentTime + 0.02);
      } catch (e) {}
    };
    if (ctx.state === 'running') {
      schedule();
    } else if (ctx.resume) {
      ctx.resume().then(schedule).catch(function () {});
    }
  }

  function vibrate() {
    if (hasAndroidBridge() && typeof window.AndroidBridge.vibrateFourPulse === 'function') {
      try {
        window.AndroidBridge.vibrateFourPulse();
        return true;
      } catch (e) {}
    }
    if (hasIOSBridge()) {
      return postIOSMessage({ action: 'vibrateFourPulse' });
    }
    try {
      if (navigator.vibrate) return navigator.vibrate(VIB);
    } catch (e) {}
    return false;
  }

  function stopVibrate() {
    if (hasAndroidBridge() && typeof window.AndroidBridge.stopVibration === 'function') {
      try { window.AndroidBridge.stopVibration(); } catch (e) {}
    }
    if (hasIOSBridge()) {
      postIOSMessage({ action: 'stopVibration' });
    }
    try { if (navigator.vibrate) navigator.vibrate(0); } catch (e) {}
  }

  /* ---------- notifications ---------- */
  function requestNotifPerm() {
    if (hasAndroidBridge() || hasIOSBridge()) return;
    var tauriNotif = getTauriNotificationApi();
    if (tauriNotif) {
      tauriNotif.isPermissionGranted().then(function (ok) {
        if (!ok) return tauriNotif.requestPermission();
      }).catch(function () {});
      return;
    }
    try {
      if (window.Notification && Notification.permission === 'default') {
        var p = Notification.requestPermission();
        if (p && typeof p.catch === 'function') p.catch(function () {});
      }
    } catch (e) {}
  }

  function sendNotification(nextEndMs) {
    var body = 'Drink a glass of water. Next reminder at ' + fmtClock(nextEndMs) + '.';
    if (hasAndroidBridge() && typeof window.AndroidBridge.showNotification === 'function') {
      try { window.AndroidBridge.showNotification('Time to hydrate!', body); return; } catch (e) {}
    }
    if (hasIOSBridge()) {
      postIOSMessage({ action: 'showNotification', title: 'Time to hydrate!', body: body, ringtone: nativeRingtoneId(S.tone) });
      return;
    }
    var tauriNotif = getTauriNotificationApi();
    if (tauriNotif) {
      tauriNotif.isPermissionGranted().then(function (ok) {
        if (ok) tauriNotif.sendNotification({ title: 'Time to hydrate!', body: body });
      }).catch(function () {});
      return;
    }
    if (!window.Notification || Notification.permission !== 'granted') return;
    try {
      new Notification('Time to hydrate!', { body: body, icon: './icon-192.png' });
    } catch (e) {
      // Android Chrome PWA requires ServiceWorkerRegistration.showNotification
      if (navigator.serviceWorker && navigator.serviceWorker.ready) {
        navigator.serviceWorker.ready.then(function (reg) {
          if (reg && reg.showNotification) {
            reg.showNotification('Time to hydrate!', { body: body, icon: './icon-192.png' });
          }
        }).catch(function () {});
      }
    }
  }

  /* ---------- active hours ---------- */
  function mins(str) {
    if (!isValidTime(str)) return 0;
    var p = str.split(':');
    return +p[0] * 60 + +p[1];
  }

  function inWin(ts) {
    if (!S.win.on) return true;
    var a = mins(S.win.from);
    var b = mins(S.win.to);
    var d = new Date(ts);
    var m = d.getHours() * 60 + d.getMinutes();
    if (a === b) return true;
    return a < b ? (m >= a && m < b) : (m >= a || m < b);
  }

  function nextStart(ts) {
    var a = mins(S.win.from);
    var sh = Math.floor(a / 60);
    var sm = a % 60;
    var d = new Date(ts);
    d.setHours(sh, sm, 0, 0);
    if (d.getTime() <= ts) {
      var nextDay = new Date(ts);
      nextDay.setDate(nextDay.getDate() + 1);
      nextDay.setHours(sh, sm, 0, 0);
      d = nextDay;
    }
    return d.getTime();
  }

  function plan(ms) {
    var now = Date.now();
    if (!inWin(now)) {
      S.waiting = true;
      S.endAt = nextStart(now);
      return;
    }
    S.waiting = false;
    S.endAt = now + ms;
  }

  function fmt12(str) {
    if (!isValidTime(str)) return str;
    var h = +str.split(':')[0];
    var m = str.split(':')[1];
    var ap = h >= 12 ? 'PM' : 'AM';
    return ((h % 12) || 12) + ':' + m + ' ' + ap;
  }

  function fmtClock(ts) {
    return new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }

  function renderWin() {
    var a = mins(S.win.from) / 14.4;
    var b = mins(S.win.to) / 14.4;
    var off = 'var(--off)';
    var on = 'var(--accent)';
    var g = a === b
      ? on + ' 0 100%'
      : a < b
        ? off + ' 0 ' + a + '%, ' + on + ' ' + a + '% ' + b + '%, ' + off + ' ' + b + '% 100%'
        : on + ' 0 ' + b + '%, ' + off + ' ' + b + '% ' + a + '%, ' + on + ' ' + a + '% 100%';
    $('day').style.background = 'linear-gradient(to right, ' + g + ')';
    var d = new Date();
    $('nowMark').style.left = ((d.getHours() * 60 + d.getMinutes()) / 14.4) + '%';
    $('winOn').setAttribute('aria-checked', String(S.win.on));
    $('hours').classList.toggle('off', !S.win.on);
    $('from').disabled = !S.win.on;
    $('to').disabled = !S.win.on;
    $('winHint').textContent = !S.win.on
      ? 'Off. Reminders ring at any hour.'
      : a === b
        ? 'Same start and end time means all day.'
        : 'Rings only from ' + fmt12(S.win.from) + ' to ' + fmt12(S.win.to) + '. Quiet the rest of the day.';
  }

  function applyWin() {
    if (S.status === 'running') {
      var now = Date.now();
      if (!inWin(now)) {
        S.waiting = true;
        S.endAt = nextStart(now);
      } else if (S.waiting) {
        S.waiting = false;
        S.endAt = now + totalMs();
      }
      // If already running inside active hours, preserve existing S.endAt countdown!
      save();
      lockScreen(!S.waiting && !hasNativeScheduler());
      render();
    } else {
      save();
      render();
    }
  }

  function winChange() {
    var f = $('from').value;
    var t = $('to').value;
    if (!isValidTime(f)) {
      $('from').value = S.win.from;
      return;
    }
    if (!isValidTime(t)) {
      $('to').value = S.win.to;
      return;
    }
    S.win.from = f;
    S.win.to = t;
    applyWin();
  }

  /* ---------- timer ---------- */
  function totalMs() { return S.interval * 60000; }

  function remaining() {
    if (S.status === 'running') return Math.max(0, S.endAt - Date.now());
    if (S.status === 'paused') return S.rem;
    return totalMs();
  }

  function fmt(ms) {
    var s = Math.ceil(Math.max(0, ms) / 1000);
    var h = Math.floor(s / 3600);
    var m = Math.floor((s % 3600) / 60);
    var x = s % 60;
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    return h > 0 ? h + ':' + p(m) + ':' + p(x) : p(m) + ':' + p(x);
  }

  function render() {
    var r = remaining();
    var text = fmt(r);
    var ringSpan = S.waiting && S.endAt > 0 ? quietSpanMs(S.endAt) : totalMs();
    $('clock').textContent = text;
    $('timeWrap').classList.toggle('is-long', text.length > 5);
    $('prog').style.strokeDashoffset = String(CIRC * (1 - Math.min(1, r / ringSpan)));
    $('prog').setAttribute('stroke-dasharray', CIRC.toFixed(2));
    var labels = { idle: 'Ready', running: 'Timer running', paused: 'Paused' };
    $('status').textContent = S.status === 'running' && S.waiting ? 'Quiet hours' : labels[S.status];
    $('go').textContent = S.status === 'running' ? 'Pause' : (S.status === 'paused' ? 'Resume' : 'Start');
    $('sub').textContent = S.status === 'running'
      ? (S.waiting ? 'until ' + fmt12(S.win.from) : 'until next sip')
      : (S.status === 'paused' ? 'paused' : 'every ' + S.interval + ' min');
    var chips = document.querySelectorAll('.chip');
    for (var i = 0; i < chips.length; i++) {
      chips[i].setAttribute('aria-pressed', String(+chips[i].dataset.m === S.interval));
    }
    document.title = S.status === 'running' ? text + ' · Water Timer' : 'Water Timer';
    renderWin();
  }

  function tick() {
    var now = Date.now();
    if (S.status === 'running') {
      if (!S.waiting && !inWin(now)) {
        if (hasNativeScheduler()) {
          if (now - lastNativePollMs >= 1000) {
            lastNativePollMs = now;
            try { applyNativeState(window.AndroidBridge.getNativeStateJson(), false, false); } catch (e) {}
          }
        } else {
          S.waiting = true;
          S.endAt = nextStart(now);
          save();
          lockScreen(false);
        }
        render();
        return;
      }

      if (now >= S.endAt) {
        if (hasNativeScheduler()) {
          if (now - lastNativePollMs >= 1000) {
            lastNativePollMs = now;
            try { applyNativeState(window.AndroidBridge.getNativeStateJson(), false, false); } catch (e) {}
          }
          render();
          return;
        }
        if (inWin(now)) {
          fire();
          return;
        }
        plan(0);
        save();
        lockScreen(false);
      }
    }
    render();
  }

  function loop() { if (!timerId) timerId = setInterval(tick, 250); }
  function stopLoop() { clearInterval(timerId); timerId = null; }

  function lockScreen(on) {
    wakeDesired = Boolean(on);
    try {
      if (wakeDesired) {
        if (!navigator.wakeLock || wake || wakeRequestInFlight) return;
        wakeRequestInFlight = true;
        navigator.wakeLock.request('screen').then(function (l) {
          wakeRequestInFlight = false;
          if (!wakeDesired) {
            l.release().catch(function () {});
            return;
          }
          wake = l;
          l.addEventListener('release', function () {
            if (wake === l) wake = null;
          });
        }, function () {
          wakeRequestInFlight = false;
        });
      } else if (wake) {
        var current = wake;
        wake = null;
        current.release().catch(function () {});
      }
    } catch (e) {
      wakeRequestInFlight = false;
    }
  }

  function start() {
    audio();
    requestNotifPerm();
    var ms = S.status === 'paused' && S.rem > 0 ? S.rem : totalMs();
    S.status = 'running';
    S.rem = 0;
    plan(ms);
    save();
    lockScreen(!S.waiting && !hasNativeScheduler());
    loop();
    render();
  }

  function pause() {
    var rem = S.waiting ? totalMs() : remaining();
    S.rem = rem > 0 ? rem : totalMs();
    S.endAt = 0;
    S.waiting = false;
    S.status = 'paused';
    stopVibrate();
    stopWebAudio();
    save();
    lockScreen(false);
    stopLoop();
    render();
  }

  function reset() {
    S.status = 'idle';
    S.rem = 0;
    S.endAt = 0;
    S.waiting = false;
    clearModalTimer();
    stopVibrate();
    stopWebAudio();
    save();
    lockScreen(false);
    stopLoop();
    hideModal();
    render();
  }

  function clearModalTimer() {
    if (modalHideId) {
      clearTimeout(modalHideId);
      modalHideId = null;
    }
  }

  function showPopupOnly(nextEndMs) {
    lastFocusEl = document.activeElement;
    $('modalDesc').textContent = 'Drink a glass of water. Next reminder at ' + fmtClock(nextEndMs) + '.';
    $('mainCard').setAttribute('inert', '');
    $('modal').hidden = false;
    $('drank').focus();
    clearModalTimer();
    var hideMs = Math.min(15000, Math.max(4000, totalMs() * 0.75));
    modalHideId = setTimeout(function () {
      hideModal();
      modalHideId = null;
    }, hideMs);
  }

  function hideModal() {
    if ($('modal').hidden) return;
    $('modal').hidden = true;
    $('mainCard').removeAttribute('inert');
    if (lastFocusEl && typeof lastFocusEl.focus === 'function') {
      try { lastFocusEl.focus(); } catch (e) {}
    }
    lastFocusEl = null;
  }

  function fire() {
    var now = Date.now();
    var ms = totalMs();
    var nextEnd = (S.endAt > 0 && now - S.endAt < ms) ? S.endAt + ms : now + ms;

    S.status = 'running';
    S.rem = 0;
    if (!inWin(now)) {
      S.waiting = true;
      S.endAt = nextStart(now);
      save();
      lockScreen(false);
      render();
      return;
    }

    S.waiting = false;
    S.endAt = nextEnd;
    save();
    loop();
    lockScreen(!hasNativeScheduler());

    playTone(S.tone);
    var vibOk = vibrate();
    if (!vibOk && !hasAndroidBridge() && !hasIOSBridge()) {
      $('hint').textContent = 'Tap anywhere once to enable vibration alerts.';
    }
    sendNotification(S.endAt);
    showPopupOnly(S.endAt);
    render();
  }

  function dismiss() {
    clearModalTimer();
    stopVibrate();
    stopWebAudio();
    hideModal();
  }

  window.__sipDismissModal = function () {
    if (!$('modal').hidden) {
      dismiss();
      return true;
    }
    return false;
  };

  function setInterval_(m) {
    var parsed = Math.round(+m);
    if (!isFiniteNum(parsed) || parsed < 1) {
      $('mins').value = S.interval;
      return;
    }
    var clamped = Math.min(MAX_INTERVAL_MIN, parsed);
    if (clamped === S.interval && S.status === 'running') {
      $('mins').value = S.interval;
      return;
    }
    S.interval = clamped;
    $('mins').value = S.interval;
    var wasRunning = S.status === 'running';
    S.status = 'idle';
    S.rem = 0;
    S.endAt = 0;
    if (wasRunning) {
      start();
    } else {
      save();
      render();
    }
  }

  /* ---------- wiring ---------- */
  $('go').addEventListener('click', function () { S.status === 'running' ? pause() : start(); });
  $('reset').addEventListener('click', reset);
  $('drank').addEventListener('click', dismiss);
  $('mins').addEventListener('change', function () { setInterval_(this.value); });
  $('mins').addEventListener('keydown', function (e) { if (e.key === 'Enter') { this.blur(); } });
  $('chips').addEventListener('click', function (e) {
    var b = e.target.closest('.chip');
    if (b) setInterval_(b.dataset.m);
  });
  $('tone').addEventListener('change', function () {
    S.tone = this.value;
    save();
    playTone(S.tone);
  });
  $('testSound').addEventListener('click', function () { playTone(S.tone); });
  $('testVib').addEventListener('click', function () {
    var ok = vibrate();
    $('hint').textContent = ok ? '' : "Vibration isn't available on this device or browser.";
  });

  document.addEventListener('keydown', function (e) {
    if ($('modal').hidden) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      dismiss();
    } else if (e.key === 'Tab') {
      e.preventDefault();
      $('drank').focus();
    }
  });

  window.onNativeTimerUpdate = function (jsonStr, didAlert, isInitialPush) {
    iosInitialSynced = true;
    applyNativeState(jsonStr, Boolean(didAlert), Boolean(isInitialPush));
  };

  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) {
      audio();
      if (hasNativeScheduler()) {
        try { applyNativeState(window.AndroidBridge.getNativeStateJson(), false, false); } catch (e) {}
      } else {
        tick();
      }
      if (S.status === 'running') lockScreen(!S.waiting && !hasNativeScheduler());
    }
  });

  if (window.matchMedia) {
    var mq = window.matchMedia('(prefers-color-scheme: dark)');
    var onThemeChange = function () { syncNativeTheme(); };
    if (mq.addEventListener) mq.addEventListener('change', onThemeChange);
    else if (mq.addListener) mq.addListener(onThemeChange);
  }

  $('winOn').addEventListener('click', function () { S.win.on = !S.win.on; applyWin(); });
  $('from').addEventListener('change', winChange);
  $('to').addEventListener('change', winChange);

  var THEME_KEY = 'water-timer-theme';
  function applySavedTheme() {
    try {
      var saved = localStorage.getItem(THEME_KEY);
      if (saved === 'dark' || saved === 'light') {
        document.documentElement.setAttribute('data-theme', saved);
      }
    } catch (e) {}
  }
  applySavedTheme();
  if ($('themeToggle')) {
    $('themeToggle').addEventListener('click', function () {
      var cur = document.documentElement.getAttribute('data-theme');
      var isDark = cur === 'dark' || (!cur && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
      var next = isDark ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      try { localStorage.setItem(THEME_KEY, next); } catch (e) {}
      syncNativeTheme();
    });
  }

  syncNativeTheme();
  restore();
  clockTickId = setInterval(function () {
    if (S.status !== 'running') renderWin();
  }, 60000);

  if (!(hasAndroidBridge() || hasIOSBridge() || (navigator.vibrate && /Android|Mobile/i.test(navigator.userAgent)))) {
    $('hint').textContent = 'Vibration works on most Android browsers. It may not run on this device.';
  }

  if (
    !hasAndroidBridge() &&
    !hasIOSBridge() &&
    !isTauriApp() &&
    'serviceWorker' in navigator &&
    window.isSecureContext
  ) {
    navigator.serviceWorker.register('./sw.js').then(function (reg) {
      navigator.serviceWorker.addEventListener('controllerchange', function () {
        // Keep active timer state in localStorage; new assets apply cleanly on next reload
      });
      if (reg && reg.update) reg.update().catch(function () {});
    }).catch(function () {});
  }
})();
