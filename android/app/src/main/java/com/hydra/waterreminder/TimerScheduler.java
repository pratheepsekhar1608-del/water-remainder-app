package com.hydra.waterreminder;

import android.Manifest;
import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.media.AudioAttributes;
import android.os.Build;
import android.os.VibrationAttributes;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;

import java.text.DateFormat;
import java.util.Date;

public final class TimerScheduler {
    public static final String ACTION_TRIGGER_ALARM = "com.hydra.waterreminder.ACTION_TRIGGER_ALARM";
    public static final String ACTION_PAUSE_TIMER = "com.hydra.waterreminder.ACTION_PAUSE_TIMER";
    public static final String ACTION_STATE_UPDATED = "com.hydra.waterreminder.ACTION_STATE_UPDATED";
    public static final String EXTRA_DID_ALERT = "did_alert";
    public static final String EXTRA_NEXT_END_MS = "next_end_ms";

    public static final String ALERT_CHANNEL_ID = "hydra_water_reminders";
    public static final String STATUS_CHANNEL_ID = "hydra_timer_status";
    public static final int ALERT_NOTIFICATION_ID = 1001;
    public static final int SERVICE_NOTIFICATION_ID = 1002;

    private static final long[] FOUR_PULSE_PATTERN = new long[]{0, 250, 120, 250, 120, 250, 120, 250};

    private TimerScheduler() {
    }

    public static void ensureChannels(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null) return;

        NotificationChannel alertChannel = new NotificationChannel(
                ALERT_CHANNEL_ID,
                "Water Timer Reminders",
                NotificationManager.IMPORTANCE_HIGH
        );
        alertChannel.setDescription("Hydration reminder notifications shown even when locked");
        alertChannel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        alertChannel.enableVibration(false);
        alertChannel.setSound(null, null);
        manager.createNotificationChannel(alertChannel);

        NotificationChannel statusChannel = new NotificationChannel(
                STATUS_CHANNEL_ID,
                "Background Timer Status",
                NotificationManager.IMPORTANCE_LOW
        );
        statusChannel.setDescription("Keeps your hydration reminder schedule active in the background");
        statusChannel.setShowBadge(false);
        statusChannel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        statusChannel.enableVibration(false);
        statusChannel.setSound(null, null);
        manager.createNotificationChannel(statusChannel);
    }

    public static void scheduleAlarm(Context context, long triggerAtMs) {
        if (triggerAtMs <= 0L) return;
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        PendingIntent pi = getAlarmPendingIntent(context, PendingIntent.FLAG_UPDATE_CURRENT);
        if (pi == null) return;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                if (am.canScheduleExactAlarms()) {
                    am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, pi);
                } else {
                    am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, pi);
                }
            } else {
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, pi);
            }
        } catch (SecurityException e) {
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, pi);
        }
    }

    public static void cancelAlarm(Context context) {
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        PendingIntent pi = getAlarmPendingIntent(context, PendingIntent.FLAG_NO_CREATE);
        if (pi != null) {
            if (am != null) {
                am.cancel(pi);
            }
            pi.cancel();
        }
    }

    private static PendingIntent getAlarmPendingIntent(Context context, int baseFlags) {
        Intent intent = new Intent(context, ReminderReceiver.class);
        intent.setAction(ACTION_TRIGGER_ALARM);
        return PendingIntent.getBroadcast(
                context,
                100,
                intent,
                baseFlags | PendingIntent.FLAG_IMMUTABLE
        );
    }

    public static void startOrUpdateService(Context context, TimerPrefs.State state) {
        if ((TimerPrefs.STATUS_RUNNING.equals(state.status) || TimerPrefs.STATUS_QUIET.equals(state.status))
                && state.endTimeMs > 0L) {
            scheduleAlarm(context, state.endTimeMs);
            Intent serviceIntent = new Intent(context, WaterTimerService.class);
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.startForegroundService(serviceIntent);
                } else {
                    context.startService(serviceIntent);
                }
            } catch (Throwable ignored) {
                // AlarmManager remains scheduled even if foreground service start is restricted
            }
        } else {
            cancelAlarm(context);
            stopService(context);
        }
    }

    public static void stopService(Context context) {
        try {
            context.stopService(new Intent(context, WaterTimerService.class));
        } catch (Throwable ignored) {
        }
    }

    public static Notification buildOngoingNotification(Context context, TimerPrefs.State state) {
        ensureChannels(context);

        Intent launchIntent = new Intent(context, MainActivity.class);
        launchIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent contentPi = PendingIntent.getActivity(
                context,
                1,
                launchIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        Intent pauseIntent = new Intent(context, ReminderReceiver.class);
        pauseIntent.setAction(ACTION_PAUSE_TIMER);
        PendingIntent pausePi = PendingIntent.getBroadcast(
                context,
                2,
                pauseIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        boolean isQuiet = TimerPrefs.STATUS_QUIET.equals(state.status);
        String timeLabel = state.endTimeMs > 0L
                ? DateFormat.getTimeInstance(DateFormat.SHORT).format(new Date(state.endTimeMs))
                : "";
        String title = isQuiet ? "Quiet hours active" : "Water Timer running";
        String text = timeLabel.isEmpty()
                ? "Hydration schedule active"
                : (isQuiet ? "Night mode • Resumes at " + timeLabel : "Next hydration reminder at " + timeLabel);

        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(context, STATUS_CHANNEL_ID)
                : new Notification.Builder(context);

        builder.setSmallIcon(R.drawable.ic_notification)
                .setContentTitle(title)
                .setContentText(text)
                .setContentIntent(contentPi)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .addAction(new Notification.Action.Builder(null, "Pause", pausePi).build());

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            builder.setPriority(Notification.PRIORITY_LOW);
        }
        return builder.build();
    }

    public static void showAlertNotification(Context context, String title, String body) {
        ensureChannels(context);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                && context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            return;
        }

        NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null) return;

        Intent launchIntent = new Intent(context, MainActivity.class);
        launchIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent pendingIntent = PendingIntent.getActivity(
                context,
                0,
                launchIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(context, ALERT_CHANNEL_ID)
                : new Notification.Builder(context);

        builder.setSmallIcon(R.drawable.ic_notification)
                .setContentTitle(title)
                .setContentText(body)
                .setContentIntent(pendingIntent)
                .setAutoCancel(true)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setCategory(Notification.CATEGORY_REMINDER);

        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            builder.setPriority(Notification.PRIORITY_HIGH);
        }

        manager.notify(ALERT_NOTIFICATION_ID, builder.build());
    }

    @SuppressWarnings("deprecation")
    public static Vibrator getVibrator(Context context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            VibratorManager vm = (VibratorManager) context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
            return vm != null ? vm.getDefaultVibrator() : null;
        }
        return (Vibrator) context.getSystemService(Context.VIBRATOR_SERVICE);
    }

    @SuppressWarnings("deprecation")
    public static void vibrateFourPulse(Context context) {
        Vibrator vibrator = getVibrator(context);
        if (vibrator == null || !vibrator.hasVibrator()) return;

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            VibrationAttributes attrs = new VibrationAttributes.Builder()
                    .setUsage(VibrationAttributes.USAGE_NOTIFICATION)
                    .build();
            vibrator.vibrate(VibrationEffect.createWaveform(FOUR_PULSE_PATTERN, -1), attrs);
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            AudioAttributes attrs = new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build();
            vibrator.vibrate(VibrationEffect.createWaveform(FOUR_PULSE_PATTERN, -1), attrs);
        } else {
            AudioAttributes attrs = new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build();
            vibrator.vibrate(FOUR_PULSE_PATTERN, -1, attrs);
        }
    }

    public static void stopVibration(Context context) {
        Vibrator vibrator = getVibrator(context);
        if (vibrator != null) {
            vibrator.cancel();
        }
    }
}
