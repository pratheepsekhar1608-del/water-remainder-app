package com.hydra.waterreminder;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.PowerManager;

import java.text.DateFormat;
import java.util.Date;

public class ReminderReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent != null ? intent.getAction() : null;

        if (TimerScheduler.ACTION_PAUSE_TIMER.equals(action)) {
            synchronized (TimerPrefs.LOCK) {
                TimerPrefs.State state = TimerPrefs.load(context);
                long now = System.currentTimeMillis();
                if (TimerPrefs.STATUS_RUNNING.equals(state.status) && state.endTimeMs > now) {
                    state.remainingMs = Math.max(1000L, Math.min(state.intervalMs, state.endTimeMs - now));
                } else {
                    state.remainingMs = state.intervalMs;
                }
                state.status = TimerPrefs.STATUS_PAUSED;
                state.endTimeMs = 0L;
                TimerPrefs.save(context, state);
            }
            TimerScheduler.stopVibration(context);
            TimerScheduler.cancelAlarm(context);
            TimerScheduler.stopService(context);
            notifyUi(context, false, 0L);
            return;
        }

        if (!TimerScheduler.ACTION_TRIGGER_ALARM.equals(action)) {
            return;
        }

        PowerManager pm = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
        PowerManager.WakeLock wakeLock = null;
        if (pm != null) {
            try {
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "HydraWaterReminder:AlarmWake");
                wakeLock.acquire(7_000L);
            } catch (Throwable ignored) {
                wakeLock = null;
            }
        }

        try {
            handleAlarmTick(context);
        } finally {
            if (wakeLock != null && wakeLock.isHeld()) {
                try {
                    wakeLock.release();
                } catch (Throwable ignored) {
                }
            }
        }
    }

    private void handleAlarmTick(Context context) {
        TimerPrefs.State state;
        boolean shouldAlert = false;
        long nextEnd;

        synchronized (TimerPrefs.LOCK) {
            state = TimerPrefs.load(context);
            if (!TimerPrefs.STATUS_RUNNING.equals(state.status) && !TimerPrefs.STATUS_QUIET.equals(state.status)) {
                TimerScheduler.stopService(context);
                return;
            }

            long now = System.currentTimeMillis();
            if (state.activeHoursEnabled && !TimerPrefs.isWithinActiveHours(state, now)) {
                long nextStart = TimerPrefs.getNextActiveStartTimestamp(state, now);
                state.status = TimerPrefs.STATUS_QUIET;
                state.endTimeMs = nextStart;
                state.remainingMs = 0L;
                state.quietTotalMs = TimerPrefs.getQuietSpanMs(state, nextStart);
                TimerPrefs.save(context, state);
                TimerScheduler.startOrUpdateService(context, state);
                notifyUi(context, false, nextStart);
                return;
            }

            long intervalMs = TimerPrefs.clampInterval(state.intervalMs);
            if (state.endTimeMs > 0 && state.endTimeMs <= now) {
                long steps = ((now - state.endTimeMs) / intervalMs) + 1L;
                nextEnd = state.endTimeMs + (steps * intervalMs);
            } else {
                nextEnd = now + intervalMs;
            }

            state.status = TimerPrefs.STATUS_RUNNING;
            state.endTimeMs = nextEnd;
            state.remainingMs = 0L;
            TimerPrefs.save(context, state);
            shouldAlert = true;
        }

        TimerScheduler.startOrUpdateService(context, state);

        if (shouldAlert) {
            // SoundSynthesizer acquires its own WakeLock synchronously before returning
            SoundSynthesizer.playRingtoneAsync(context, state.ringtone, true);
            TimerScheduler.vibrateFourPulse(context);

            String nextTimeText = DateFormat.getTimeInstance(DateFormat.SHORT).format(new Date(nextEnd));
            TimerScheduler.showAlertNotification(
                    context,
                    "Time to hydrate!",
                    "Drink a glass of water. Next reminder at " + nextTimeText + "."
            );

            notifyUi(context, true, nextEnd);
        }
    }

    private void notifyUi(Context context, boolean didAlert, long nextEndMs) {
        Intent update = new Intent(TimerScheduler.ACTION_STATE_UPDATED);
        update.setPackage(context.getPackageName());
        update.putExtra(TimerScheduler.EXTRA_DID_ALERT, didAlert);
        update.putExtra(TimerScheduler.EXTRA_NEXT_END_MS, nextEndMs);
        context.sendBroadcast(update);
    }
}
