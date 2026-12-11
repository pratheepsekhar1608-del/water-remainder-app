package com.hydra.waterreminder;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        if (!Intent.ACTION_BOOT_COMPLETED.equals(action)
                && !Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) {
            return;
        }

        TimerPrefs.State state = TimerPrefs.load(context);
        if (!TimerPrefs.STATUS_RUNNING.equals(state.status) && !TimerPrefs.STATUS_QUIET.equals(state.status)) {
            return;
        }

        long now = System.currentTimeMillis();
        if (state.activeHoursEnabled && !TimerPrefs.isWithinActiveHours(state, now)) {
            long nextStart = TimerPrefs.getNextActiveStartTimestamp(state, now);
            state.status = TimerPrefs.STATUS_QUIET;
            state.endTimeMs = nextStart;
            state.quietTotalMs = TimerPrefs.getQuietSpanMs(state, nextStart);
        } else if (state.endTimeMs <= now) {
            state.status = TimerPrefs.STATUS_RUNNING;
            state.endTimeMs = now + Math.max(6_000L, state.intervalMs);
        }

        TimerPrefs.save(context, state);
        TimerScheduler.startOrUpdateService(context, state);
    }
}
