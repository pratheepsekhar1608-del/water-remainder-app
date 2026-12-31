(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var KEY = 'sip-timer-v1';
  var CIRC = 2 * Math.PI * 52;
  var VIB = [250, 120, 250, 120, 250, 120, 250];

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
  var wake = null;
  var timerId = null;
  var modalHideId = null;
  var lastNativePollMs = 0;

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
    var p = S.win.to.split(':');
    var eh = +p[0];
    var em = +p[1];
    var d = new Date(nextStartMs);
    d.setHours(eh, em, 0, 0);
    if (d.getTime() >= nextStartMs) d.setDate(d.getDate() - 1);
    return Math.max(60000, nextStartMs - d.getTime());
  }

  function syncNativeFromState() {
    var statusStr = nativeStatusFromState();
    var quietMs = S.waiting && S.endAt ? quietSpanMs(S.endAt) : 12 * 3600000;
    var ringtone = nativeRingtoneId(S.tone);

    if (hasNativeScheduler()) {
      try {
        window.AndroidBridge.syncNativeTimer(
          statusStr,
          Math.round(S.endAt || 0),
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
        endTimeMs: Math.round(S.endAt || 0),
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

  function applyNativeState(rawJson, didAlert) {
    if (!rawJson) return false;
    try {
      var ns = typeof rawJson === 'string' ? JSON.parse(rawJson) : rawJson;
      if (!ns || !ns.status) return false;

      if (typeof ns.intervalMs === 'number' && ns.intervalMs >= 60000) {
        S.interval = Math.min(720, Math.max(1, Math.round(ns.intervalMs / 60000)));
        $('mins').value = S.interval;
      }
      if (ns.ringtone) {
        S.tone = uiToneId(ns.ringtone);
        $('tone').value = S.tone;
      }
      if (typeof ns.activeHoursEnabled === 'boolean') {
        S.win.on = ns.activeHoursEnabled;
      }
      var re = /^\d\d:\d\d$/;
      if (re.test(ns.activeStart)) {
        S.win.from = ns.activeStart;
        $('from').value = S.win.from;
      }
      if (re.test(ns.activeEnd)) {
        S.win.to = ns.activeEnd;
        $('to').value = S.win.to;
      }

      if (ns.status === 'running' || ns.status === 'quiet') {
        S.status = 'running';
        S.waiting = ns.status === 'quiet';
        S.endAt = typeof ns.endTimeMs === 'number' ? ns.endTimeMs : 0;
        S.rem = 0;
        loop();
      } else if (ns.status === 'paused') {
        S.status = 'paused';
        S.waiting = false;
        S.endAt = 0;
        S.rem = S.rem > 0 ? S.rem : totalMs();
        stopLoop();
      } else {
        S.status = 'idle';
        S.waiting = false;
        S.endAt = 0;
        S.rem = 0;
        stopLoop();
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
    try {
      var saved = JSON.parse(localStorage.getItem(KEY) || '{}');
      if (saved.interval >= 1 && saved.interval <= 720) S.interval = Math.round(saved.interval);
      if (['chime', 'drop', 'bell', 'beep'].indexOf(saved.tone) > -1) S.tone = saved.tone;
      if (saved.status === 'running' && saved.endAt > 0) { S.status = 'running'; S.endAt = saved.endAt; }
      else if (saved.status === 'paused' && saved.rem > 0) { S.status = 'paused'; S.rem = saved.rem; }
      if (saved.win) {
        var re = /^\d\d:\d\d$/;
        S.win.on = saved.win.on !== false;
        if (re.test(saved.win.from)) S.win.from = saved.win.from;
        if (re.test(saved.win.to)) S.win.to = saved.win.to;
      }
      S.waiting = S.status === 'running' && !!saved.waiting;
    } catch (e) {}

    $('mins').value = S.interval;
    $('tone').value = S.tone;
    $('from').value = S.win.from;
    $('to').value = S.win.to;

    if (hasNativeScheduler()) {
      try {
        var raw = window.AndroidBridge.getNativeStateJson();
        var parsed = raw ? JSON.parse(raw) : null;
        if (parsed && parsed.status && parsed.status !== 'idle') {
          applyNativeState(parsed, false);
          return;
        }
      } catch (e) {}
    }

    if (S.status === 'running') {
      loop();
      tick();
    } else {
      render();
    }
  }

  /* ---------- audio ---------- */
  function audio() {
    try {
      if (!ctx) {
        var AC = window.AudioContext || window.webkitAudioContext;
        if (AC) ctx = new AC();
      }
      if (ctx && ctx.state === 'suspended') ctx.resume();
    } catch (e) {}
    return ctx;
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
    g.connect(ctx.destination);
    o.start(start);
    o.stop(start + dur + 0.05);
  }

  var TONES = {
    chime: function (t) { note(784, t, 1.4, 'sine', 0.45); note(1175, t + 0.18, 1.6, 'sine', 0.38); note(1568, t + 0.36, 1.8, 'sine', 0.28); },
    drop: function (t) { note(1400, t, 0.22, 'sine', 0.52, 420); note(1000, t + 0.4, 0.3, 'sine', 0.36, 320); },
    bell: function (t) { note(523, t, 2.4, 'sine', 0.45); note(784, t, 2.0, 'sine', 0.22); note(1250, t, 1.4, 'sine', 0.12); },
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
    try { (TONES[name] || TONES.chime)(ctx.currentTime + 0.02); } catch (e) {}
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
    var tauriNotif = getTauriNotificationApi();
    if (tauriNotif) {
      tauriNotif.isPermissionGranted().then(function (ok) {
        if (!ok) tauriNotif.requestPermission();
      }).catch(function () {});
      return;
    }
    try {
      if (window.Notification && Notification.permission === 'default') {
        Notification.requestPermission();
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
    try {
      if (window.Notification && Notification.permission === 'granted' && document.hidden) {
        new Notification('Time to hydrate!', { body: body });
      }
    } catch (e) {}
  }

  /* ---------- active hours ---------- */
  function mins(str) { var p = str.split(':'); return +p[0] * 60 + +p[1]; }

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
    var d = new Date(ts);
    d.setHours(Math.floor(a / 60), a % 60, 0, 0);
    if (d.getTime() <= ts) d.setDate(d.getDate() + 1);
    return d.getTime();
  }

  function plan(ms) {
    var t = Date.now() + ms;
    S.waiting = false;
    if (!inWin(t)) {
      t = nextStart(t);
      S.waiting = true;
    }
    S.endAt = t;
  }

  function fmt12(str) {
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
    $('winHint').textContent = !S.win.on
      ? 'Off. Reminders ring at any hour.'
      : a === b
        ? 'Same start and end time means all day.'
        : 'Rings only from ' + fmt12(S.win.from) + ' to ' + fmt12(S.win.to) + '. Quiet the rest of the day.';
  }

  function applyWin() {
    if (S.status === 'running') {
      start();
    } else {
      save();
      render();
    }
  }

  function winChange() {
    var f = $('from').value;
    var t = $('to').value;
    if (!f || !t) return;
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
    var s = Math.ceil(ms / 1000);
    var h = Math.floor(s / 3600);
    var m = Math.floor((s % 3600) / 60);
    var x = s % 60;
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    return h > 0 ? h + ':' + p(m) + ':' + p(x) : p(m) + ':' + p(x);
  }

  function render() {
    var r = remaining();
    var ringSpan = S.waiting && S.endAt > 0 ? quietSpanMs(S.endAt) : totalMs();
    $('clock').textContent = fmt(r);
    $('prog').style.strokeDashoffset = String(CIRC * (1 - Math.min(1, r / ringSpan)));
    $('prog').setAttribute('stroke-dasharray', CIRC.toFixed(2));
    var labels = { idle: 'Ready', running: 'Running', paused: 'Paused' };
    $('status').textContent = S.status === 'running' && S.waiting ? 'Quiet hours' : labels[S.status];
    $('go').textContent = S.status === 'running' ? 'Pause' : (S.status === 'paused' ? 'Resume' : 'Start');
    $('sub').textContent = S.status === 'running'
      ? (S.waiting ? 'until ' + fmt12(S.win.from) : 'until next sip')
      : (S.status === 'paused' ? 'paused' : 'every ' + S.interval + ' min');
    var chips = document.querySelectorAll('.chip');
    for (var i = 0; i < chips.length; i++) {
      chips[i].setAttribute('aria-pressed', String(+chips[i].dataset.m === S.interval));
    }
    document.title = S.status === 'running' ? fmt(r) + ' · Sip Timer' : 'Sip Timer';
    renderWin();
  }

  function tick() {
    var now = Date.now();
    if (S.status === 'running' && now >= S.endAt) {
      if (hasNativeScheduler()) {
        if (now - lastNativePollMs >= 1000) {
          lastNativePollMs = now;
          try { applyNativeState(window.AndroidBridge.getNativeStateJson(), false); } catch (e) {}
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
    render();
  }

  function loop() { if (!timerId) timerId = setInterval(tick, 250); }
  function stopLoop() { clearInterval(timerId); timerId = null; }

  function lockScreen(on) {
    try {
      if (on && navigator.wakeLock && !wake) {
        navigator.wakeLock.request('screen').then(function (l) {
          wake = l;
          l.addEventListener('release', function () { wake = null; });
        }, function () {});
      } else if (!on && wake) {
        wake.release();
        wake = null;
      }
    } catch (e) {}
  }

  function start() {
    audio();
    requestNotifPerm();
    var ms = S.status === 'paused' ? S.rem : totalMs();
    S.status = 'running';
    plan(ms);
    save();
    lockScreen(!S.waiting && !hasNativeScheduler());
    loop();
    render();
  }

  function pause() {
    S.rem = S.waiting ? totalMs() : remaining();
    S.waiting = false;
    S.status = 'paused';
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
    save();
    lockScreen(false);
    stopLoop();
    $('modal').hidden = true;
    render();
  }

  function clearModalTimer() {
    if (modalHideId) {
      clearTimeout(modalHideId);
      modalHideId = null;
    }
  }

  function showPopupOnly(nextEndMs) {
    $('modalDesc').textContent = 'Drink a glass of water. Next reminder at ' + fmtClock(nextEndMs) + '.';
    $('modal').hidden = false;
    $('drank').focus();
    clearModalTimer();
    var hideMs = Math.min(15000, Math.max(4000, totalMs() * 0.75));
    modalHideId = setTimeout(function () {
      $('modal').hidden = true;
      modalHideId = null;
    }, hideMs);
  }

  function fire() {
    var now = Date.now();
    var ms = totalMs();
    var nextEnd = (S.endAt > 0 && now - S.endAt < ms) ? S.endAt + ms : now + ms;

    S.status = 'running';
    S.waiting = !inWin(nextEnd);
    S.endAt = S.waiting ? nextStart(nextEnd) : nextEnd;
    save();
    loop();
    lockScreen(!S.waiting);

    playTone(S.tone);
    vibrate();
    sendNotification(S.endAt);
    showPopupOnly(S.endAt);
    render();
  }

  function dismiss() {
    clearModalTimer();
    stopVibrate();
    $('modal').hidden = true;
  }

  function setInterval_(m) {
    m = Math.round(+m);
    if (!(m >= 1)) return;
    S.interval = Math.min(720, m);
    $('mins').value = S.interval;
    var wasRunning = S.status === 'running';
    S.status = 'idle';
    S.rem = 0;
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

  window.onNativeTimerUpdate = function (jsonStr, didAlert) {
    applyNativeState(jsonStr, Boolean(didAlert));
  };

  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) {
      audio();
      if (hasNativeScheduler()) {
        try { applyNativeState(window.AndroidBridge.getNativeStateJson(), false); } catch (e) {}
      } else {
        tick();
      }
      if (S.status === 'running') lockScreen(!S.waiting && !hasNativeScheduler());
    }
  });

  $('winOn').addEventListener('click', function () { S.win.on = !S.win.on; applyWin(); });
  $('from').addEventListener('change', winChange);
  $('to').addEventListener('change', winChange);

  syncNativeTheme();
  restore();

  if (!(hasAndroidBridge() || hasIOSBridge() || navigator.vibrate)) {
    $('hint').textContent = 'Vibration works on most Android browsers. It may not run on this device.';
  }

  if (
    !hasAndroidBridge() &&
    !hasIOSBridge() &&
    'serviceWorker' in navigator &&
    (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')
  ) {
    navigator.serviceWorker.register('./sw.js').catch(function () {});
  }
})();
