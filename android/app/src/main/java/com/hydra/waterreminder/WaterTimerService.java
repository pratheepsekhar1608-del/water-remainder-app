package com.hydra.waterreminder;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

public class WaterTimerService extends Service {
    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        TimerPrefs.State state = TimerPrefs.load(this);
        if (!TimerPrefs.STATUS_RUNNING.equals(state.status) && !TimerPrefs.STATUS_QUIET.equals(state.status)) {
            stopSelf();
            return START_NOT_STICKY;
        }

        Notification notification = TimerScheduler.buildOngoingNotification(this, state);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(
                    TimerScheduler.SERVICE_NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
            );
        } else {
            startForeground(TimerScheduler.SERVICE_NOTIFICATION_ID, notification);
        }

        // Ensure alarm stays scheduled if service was restarted by the OS
        if (state.endTimeMs > System.currentTimeMillis()) {
            TimerScheduler.scheduleAlarm(this, state.endTimeMs);
        }

        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.notify(TimerScheduler.SERVICE_NOTIFICATION_ID, notification);
        }

        return START_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
