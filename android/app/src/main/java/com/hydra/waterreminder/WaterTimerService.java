package com.hydra.waterreminder;

import android.app.Notification;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

public class WaterTimerService extends Service {
    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        TimerPrefs.State state = TimerPrefs.load(this);
        boolean active = TimerPrefs.STATUS_RUNNING.equals(state.status)
                || TimerPrefs.STATUS_QUIET.equals(state.status);

        // Always satisfy the startForegroundService() contract first on Android 8+ to avoid
        // ForegroundServiceDidNotStartInTimeException during rapid Start -> Pause/Reset races.
        Notification notification = TimerScheduler.buildOngoingNotification(this, state);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                startForeground(
                        TimerScheduler.SERVICE_NOTIFICATION_ID,
                        notification,
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
                );
            } else {
                startForeground(TimerScheduler.SERVICE_NOTIFICATION_ID, notification);
            }
        } catch (Throwable ignored) {
            stopSelf(startId);
            return START_NOT_STICKY;
        }

        if (!active) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(STOP_FOREGROUND_REMOVE);
            } else {
                @SuppressWarnings("deprecation")
                boolean ignored = true;
                stopForeground(ignored);
            }
            stopSelf(startId);
            return START_NOT_STICKY;
        }

        long now = System.currentTimeMillis();
        if (state.endTimeMs <= now) {
            // Recover stalled timer if the OS restarted the service after the alarm timestamp passed
            long interval = TimerPrefs.clampInterval(state.intervalMs);
            if (state.activeHoursEnabled && !TimerPrefs.isWithinActiveHours(state, now)) {
                long nextStart = TimerPrefs.getNextActiveStartTimestamp(state, now);
                state.status = TimerPrefs.STATUS_QUIET;
                state.endTimeMs = nextStart;
                state.quietTotalMs = TimerPrefs.getQuietSpanMs(state, nextStart);
            } else {
                state.status = TimerPrefs.STATUS_RUNNING;
                state.endTimeMs = now + interval;
            }
            TimerPrefs.save(this, state);
            TimerScheduler.scheduleAlarm(this, state.endTimeMs);
        }

        return START_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
