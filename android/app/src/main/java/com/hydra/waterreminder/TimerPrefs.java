package com.hydra.waterreminder;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.Calendar;

public final class TimerPrefs {
    public static final Object LOCK = new Object();

    private static final String PREFS_NAME = "hydra_timer_prefs";
    private static final String KEY_STATUS = "status";
    private static final String KEY_END_TIME_MS = "end_time_ms";
    private static final String KEY_REMAINING_MS = "remaining_ms";
    private static final String KEY_INTERVAL_MS = "interval_ms";
    private static final String KEY_QUIET_TOTAL_MS = "quiet_total_ms";
    private static final String KEY_ACTIVE_HOURS_ENABLED = "active_hours_enabled";
    private static final String KEY_ACTIVE_START = "active_start";
    private static final String KEY_ACTIVE_END = "active_end";
    private static final String KEY_RINGTONE = "ringtone";

    public static final String STATUS_IDLE = "idle";
    public static final String STATUS_RUNNING = "running";
    public static final String STATUS_PAUSED = "paused";
    public static final String STATUS_QUIET = "quiet";

    public static final long MIN_INTERVAL_MS = 60_000L;
    public static final long MAX_INTERVAL_MS = 720L * 60_000L;
    public static final long DEFAULT_INTERVAL_MS = 15L * 60_000L;
    public static final long DEFAULT_QUIET_TOTAL_MS = 12L * 3600_000L;

    public static final class State {
        public String status = STATUS_IDLE;
        public long endTimeMs = 0L;
        public long remainingMs = 0L;
        public long intervalMs = DEFAULT_INTERVAL_MS;
        public long quietTotalMs = DEFAULT_QUIET_TOTAL_MS;
        public boolean activeHoursEnabled = true;
        public String activeStart = "08:00";
        public String activeEnd = "20:00";
        public String ringtone = "gentle-chime";

        public String toJson() {
            JSONObject obj = new JSONObject();
            try {
                obj.put("status", sanitizeStatus(status));
                obj.put("endTimeMs", Math.max(0L, endTimeMs));
                obj.put("remainingMs", Math.max(0L, remainingMs));
                obj.put("intervalMs", clampInterval(intervalMs));
                obj.put("quietTotalMs", Math.max(60_000L, quietTotalMs));
                obj.put("activeHoursEnabled", activeHoursEnabled);
                obj.put("activeStart", sanitizeTime(activeStart, "08:00"));
                obj.put("activeEnd", sanitizeTime(activeEnd, "20:00"));
                obj.put("ringtone", sanitizeRingtone(ringtone));
            } catch (JSONException ignored) {
                return "{}";
            }
            return obj.toString();
        }
    }

    private TimerPrefs() {
    }

    public static State load(Context context) {
        synchronized (LOCK) {
            State s = new State();
            if (context == null) return s;
            SharedPreferences sp = context.getApplicationContext()
                    .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            try {
                s.status = sanitizeStatus(sp.getString(KEY_STATUS, STATUS_IDLE));
            } catch (ClassCastException ignored) {
                s.status = STATUS_IDLE;
            }
            try {
                s.endTimeMs = Math.max(0L, sp.getLong(KEY_END_TIME_MS, 0L));
            } catch (ClassCastException ignored) {
                s.endTimeMs = 0L;
            }
            try {
                s.remainingMs = Math.max(0L, sp.getLong(KEY_REMAINING_MS, 0L));
            } catch (ClassCastException ignored) {
                s.remainingMs = 0L;
            }
            try {
                s.intervalMs = clampInterval(sp.getLong(KEY_INTERVAL_MS, DEFAULT_INTERVAL_MS));
            } catch (ClassCastException ignored) {
                s.intervalMs = DEFAULT_INTERVAL_MS;
            }
            try {
                s.quietTotalMs = Math.max(60_000L, sp.getLong(KEY_QUIET_TOTAL_MS, DEFAULT_QUIET_TOTAL_MS));
            } catch (ClassCastException ignored) {
                s.quietTotalMs = DEFAULT_QUIET_TOTAL_MS;
            }
            try {
                s.activeHoursEnabled = sp.getBoolean(KEY_ACTIVE_HOURS_ENABLED, true);
            } catch (ClassCastException ignored) {
                s.activeHoursEnabled = true;
            }
            try {
                s.activeStart = sanitizeTime(sp.getString(KEY_ACTIVE_START, "08:00"), "08:00");
            } catch (ClassCastException ignored) {
                s.activeStart = "08:00";
            }
            try {
                s.activeEnd = sanitizeTime(sp.getString(KEY_ACTIVE_END, "20:00"), "20:00");
            } catch (ClassCastException ignored) {
                s.activeEnd = "20:00";
            }
            try {
                s.ringtone = sanitizeRingtone(sp.getString(KEY_RINGTONE, "gentle-chime"));
            } catch (ClassCastException ignored) {
                s.ringtone = "gentle-chime";
            }
            return s;
        }
    }

    public static void save(Context context, State s) {
        if (context == null || s == null) return;
        s.status = sanitizeStatus(s.status);
        s.endTimeMs = Math.max(0L, s.endTimeMs);
        s.remainingMs = Math.max(0L, s.remainingMs);
        s.intervalMs = clampInterval(s.intervalMs);
        s.quietTotalMs = Math.max(60_000L, s.quietTotalMs);
        s.activeStart = sanitizeTime(s.activeStart, "08:00");
        s.activeEnd = sanitizeTime(s.activeEnd, "20:00");
        s.ringtone = sanitizeRingtone(s.ringtone);

        synchronized (LOCK) {
            SharedPreferences sp = context.getApplicationContext()
                    .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            sp.edit()
                    .putString(KEY_STATUS, s.status)
                    .putLong(KEY_END_TIME_MS, s.endTimeMs)
                    .putLong(KEY_REMAINING_MS, s.remainingMs)
                    .putLong(KEY_INTERVAL_MS, s.intervalMs)
                    .putLong(KEY_QUIET_TOTAL_MS, s.quietTotalMs)
                    .putBoolean(KEY_ACTIVE_HOURS_ENABLED, s.activeHoursEnabled)
                    .putString(KEY_ACTIVE_START, s.activeStart)
                    .putString(KEY_ACTIVE_END, s.activeEnd)
                    .putString(KEY_RINGTONE, s.ringtone)
                    .commit();
        }
    }

    public static long clampInterval(long value) {
        if (value < MIN_INTERVAL_MS) return MIN_INTERVAL_MS;
        return Math.min(MAX_INTERVAL_MS, value);
    }

    public static String sanitizeStatus(String status) {
        if (STATUS_RUNNING.equals(status)
                || STATUS_PAUSED.equals(status)
                || STATUS_QUIET.equals(status)
                || STATUS_IDLE.equals(status)) {
            return status;
        }
        return STATUS_IDLE;
    }

    public static String sanitizeRingtone(String ringtone) {
        if ("water-drop".equals(ringtone)
                || "soft-bell".equals(ringtone)
                || "classic-beep".equals(ringtone)
                || "gentle-chime".equals(ringtone)) {
            return ringtone;
        }
        return "gentle-chime";
    }

    public static boolean isWithinActiveHours(State s, long timestampMs) {
        if (s == null || !s.activeHoursEnabled) return true;
        int startMin = parseMinutes(s.activeStart, "08:00");
        int endMin = parseMinutes(s.activeEnd, "20:00");
        if (startMin == endMin) return true;

        Calendar cal = Calendar.getInstance();
        cal.setTimeInMillis(timestampMs);
        int currentMin = cal.get(Calendar.HOUR_OF_DAY) * 60 + cal.get(Calendar.MINUTE);

        if (startMin < endMin) {
            return currentMin >= startMin && currentMin < endMin;
        }
        return currentMin >= startMin || currentMin < endMin;
    }

    public static long getNextActiveStartTimestamp(State s, long fromMs) {
        String[] parts = sanitizeTime(s.activeStart, "08:00").split(":");
        int sh = Integer.parseInt(parts[0]);
        int sm = Integer.parseInt(parts[1]);

        Calendar cal = Calendar.getInstance();
        cal.setTimeInMillis(fromMs);
        cal.set(Calendar.HOUR_OF_DAY, sh);
        cal.set(Calendar.MINUTE, sm);
        cal.set(Calendar.SECOND, 0);
        cal.set(Calendar.MILLISECOND, 0);
        if (cal.getTimeInMillis() <= fromMs) {
            Calendar nextDay = Calendar.getInstance();
            nextDay.setTimeInMillis(fromMs);
            nextDay.add(Calendar.DAY_OF_YEAR, 1);
            nextDay.set(Calendar.HOUR_OF_DAY, sh);
            nextDay.set(Calendar.MINUTE, sm);
            nextDay.set(Calendar.SECOND, 0);
            nextDay.set(Calendar.MILLISECOND, 0);
            cal = nextDay;
        }
        return cal.getTimeInMillis();
    }

    public static long getQuietSpanMs(State s, long nextStartMs) {
        String[] parts = sanitizeTime(s.activeEnd, "20:00").split(":");
        int eh = Integer.parseInt(parts[0]);
        int em = Integer.parseInt(parts[1]);

        Calendar cal = Calendar.getInstance();
        cal.setTimeInMillis(nextStartMs);
        cal.set(Calendar.HOUR_OF_DAY, eh);
        cal.set(Calendar.MINUTE, em);
        cal.set(Calendar.SECOND, 0);
        cal.set(Calendar.MILLISECOND, 0);
        if (cal.getTimeInMillis() >= nextStartMs) {
            Calendar prevDay = Calendar.getInstance();
            prevDay.setTimeInMillis(nextStartMs);
            prevDay.add(Calendar.DAY_OF_YEAR, -1);
            prevDay.set(Calendar.HOUR_OF_DAY, eh);
            prevDay.set(Calendar.MINUTE, em);
            prevDay.set(Calendar.SECOND, 0);
            prevDay.set(Calendar.MILLISECOND, 0);
            cal = prevDay;
        }
        return Math.max(60_000L, nextStartMs - cal.getTimeInMillis());
    }

    private static int parseMinutes(String timeStr, String fallback) {
        String[] parts = sanitizeTime(timeStr, fallback).split(":");
        return Integer.parseInt(parts[0]) * 60 + Integer.parseInt(parts[1]);
    }

    public static String sanitizeTime(String value, String fallback) {
        if (value != null && value.matches("^([01]\\d|2[0-3]):[0-5]\\d$")) {
            return value;
        }
        return fallback;
    }
}
