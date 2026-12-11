package com.hydra.waterreminder;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.Calendar;

public final class TimerPrefs {
    private static final String PREFS_NAME = "hydra_timer_prefs";
    private static final String KEY_STATUS = "status";
    private static final String KEY_END_TIME_MS = "end_time_ms";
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

    public static final long DEFAULT_INTERVAL_MS = 15L * 60_000L;
    public static final long DEFAULT_QUIET_TOTAL_MS = 12L * 3600_000L;

    public static final class State {
        public String status = STATUS_IDLE;
        public long endTimeMs = 0L;
        public long intervalMs = DEFAULT_INTERVAL_MS;
        public long quietTotalMs = DEFAULT_QUIET_TOTAL_MS;
        public boolean activeHoursEnabled = true;
        public String activeStart = "08:00";
        public String activeEnd = "20:00";
        public String ringtone = "gentle-chime";

        public String toJson() {
            JSONObject obj = new JSONObject();
            try {
                obj.put("status", status);
                obj.put("endTimeMs", endTimeMs);
                obj.put("intervalMs", intervalMs);
                obj.put("quietTotalMs", quietTotalMs);
                obj.put("activeHoursEnabled", activeHoursEnabled);
                obj.put("activeStart", activeStart);
                obj.put("activeEnd", activeEnd);
                obj.put("ringtone", ringtone);
            } catch (JSONException ignored) {
            }
            return obj.toString();
        }
    }

    private TimerPrefs() {
    }

    public static State load(Context context) {
        SharedPreferences sp = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        State s = new State();
        s.status = sp.getString(KEY_STATUS, STATUS_IDLE);
        s.endTimeMs = sp.getLong(KEY_END_TIME_MS, 0L);
        s.intervalMs = Math.max(6_000L, sp.getLong(KEY_INTERVAL_MS, DEFAULT_INTERVAL_MS));
        s.quietTotalMs = Math.max(60_000L, sp.getLong(KEY_QUIET_TOTAL_MS, DEFAULT_QUIET_TOTAL_MS));
        s.activeHoursEnabled = sp.getBoolean(KEY_ACTIVE_HOURS_ENABLED, true);
        s.activeStart = sanitizeTime(sp.getString(KEY_ACTIVE_START, "08:00"), "08:00");
        s.activeEnd = sanitizeTime(sp.getString(KEY_ACTIVE_END, "20:00"), "20:00");
        s.ringtone = sp.getString(KEY_RINGTONE, "gentle-chime");
        return s;
    }

    public static void save(Context context, State s) {
        SharedPreferences sp = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        sp.edit()
                .putString(KEY_STATUS, s.status)
                .putLong(KEY_END_TIME_MS, s.endTimeMs)
                .putLong(KEY_INTERVAL_MS, s.intervalMs)
                .putLong(KEY_QUIET_TOTAL_MS, s.quietTotalMs)
                .putBoolean(KEY_ACTIVE_HOURS_ENABLED, s.activeHoursEnabled)
                .putString(KEY_ACTIVE_START, sanitizeTime(s.activeStart, "08:00"))
                .putString(KEY_ACTIVE_END, sanitizeTime(s.activeEnd, "20:00"))
                .putString(KEY_RINGTONE, s.ringtone != null ? s.ringtone : "gentle-chime")
                .apply();
    }

    public static boolean isWithinActiveHours(State s, long timestampMs) {
        if (!s.activeHoursEnabled) return true;
        int startMin = parseMinutes(s.activeStart);
        int endMin = parseMinutes(s.activeEnd);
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
            cal.add(Calendar.DAY_OF_YEAR, 1);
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
            cal.add(Calendar.DAY_OF_YEAR, -1);
        }
        return Math.max(60_000L, nextStartMs - cal.getTimeInMillis());
    }

    private static int parseMinutes(String timeStr) {
        String[] parts = sanitizeTime(timeStr, "08:00").split(":");
        return Integer.parseInt(parts[0]) * 60 + Integer.parseInt(parts[1]);
    }

    public static String sanitizeTime(String value, String fallback) {
        if (value != null && value.matches("^([01]\\d|2[0-3]):[0-5]\\d$")) {
            return value;
        }
        return fallback;
    }
}
