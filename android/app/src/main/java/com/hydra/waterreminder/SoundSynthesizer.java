package com.hydra.waterreminder;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

public final class SoundSynthesizer {
    private static final int SAMPLE_RATE = 44100;
    private static final int WAV_VERSION = 2;

    private SoundSynthesizer() {
    }

    public static void playRingtoneAsync(final Context context, final String ringtoneId, final boolean isAlarm) {
        final Context appContext = context.getApplicationContext();
        Thread thread = new Thread(() -> playRingtoneBlocking(appContext, ringtoneId, isAlarm), "HydraSoundThread");
        thread.setDaemon(false);
        thread.start();
    }

    private static void playRingtoneBlocking(Context context, String ringtoneId, boolean isAlarm) {
        PowerManager pm = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
        PowerManager.WakeLock wakeLock = null;
        if (pm != null) {
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "HydraWaterReminder:SoundWake");
            wakeLock.acquire(5_000L);
        }

        AudioManager audioManager = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
        AudioFocusRequest focusRequest = null;
        MediaPlayer player = null;

        try {
            String safeId = sanitizeId(ringtoneId);
            File wavFile = ensureWavFile(context, safeId);
            AudioAttributes attrs = chooseAudioAttributes(audioManager, isAlarm);

            if (audioManager != null) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    focusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                            .setAudioAttributes(attrs)
                            .build();
                    audioManager.requestAudioFocus(focusRequest);
                } else {
                    @SuppressWarnings("deprecation")
                    int ignored = audioManager.requestAudioFocus(
                            null,
                            isAlarm ? AudioManager.STREAM_ALARM : AudioManager.STREAM_MUSIC,
                            AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK
                    );
                }
            }

            final CountDownLatch doneLatch = new CountDownLatch(1);
            player = new MediaPlayer();
            player.setAudioAttributes(attrs);
            player.setDataSource(wavFile.getAbsolutePath());
            player.setVolume(1.0f, 1.0f);
            player.setOnCompletionListener(mp -> doneLatch.countDown());
            player.setOnErrorListener((mp, what, extra) -> {
                doneLatch.countDown();
                return true;
            });
            player.prepare();
            player.start();

            doneLatch.await(3500L, TimeUnit.MILLISECONDS);
        } catch (Throwable primaryError) {
            playFallbackSystemTone(context);
        } finally {
            if (player != null) {
                try {
                    if (player.isPlaying()) {
                        player.stop();
                    }
                } catch (Throwable ignored) {
                }
                try {
                    player.release();
                } catch (Throwable ignored) {
                }
            }
            if (audioManager != null) {
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && focusRequest != null) {
                        audioManager.abandonAudioFocusRequest(focusRequest);
                    } else {
                        @SuppressWarnings("deprecation")
                        int ignored = audioManager.abandonAudioFocus(null);
                    }
                } catch (Throwable ignored) {
                }
            }
            if (wakeLock != null && wakeLock.isHeld()) {
                try {
                    wakeLock.release();
                } catch (Throwable ignored) {
                }
            }
        }
    }

    private static AudioAttributes chooseAudioAttributes(AudioManager am, boolean isAlarm) {
        int usage;
        if (isAlarm) {
            if (am != null && am.getStreamVolume(AudioManager.STREAM_ALARM) > 0) {
                usage = AudioAttributes.USAGE_ALARM;
            } else if (am != null && am.getStreamVolume(AudioManager.STREAM_MUSIC) > 0) {
                usage = AudioAttributes.USAGE_MEDIA;
            } else {
                usage = AudioAttributes.USAGE_ALARM;
            }
        } else {
            if (am != null && am.getStreamVolume(AudioManager.STREAM_MUSIC) > 0) {
                usage = AudioAttributes.USAGE_MEDIA;
            } else {
                usage = AudioAttributes.USAGE_ALARM;
            }
        }

        return new AudioAttributes.Builder()
                .setUsage(usage)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build();
    }

    private static void playFallbackSystemTone(Context context) {
        try {
            Uri uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
            if (uri == null) {
                uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM);
            }
            if (uri != null) {
                Ringtone ringtone = RingtoneManager.getRingtone(context, uri);
                if (ringtone != null) {
                    ringtone.play();
                    Thread.sleep(1500L);
                    ringtone.stop();
                }
            }
        } catch (Throwable ignored) {
        }
    }

    private static String sanitizeId(String ringtoneId) {
        if ("water-drop".equals(ringtoneId)
                || "soft-bell".equals(ringtoneId)
                || "classic-beep".equals(ringtoneId)
                || "gentle-chime".equals(ringtoneId)) {
            return ringtoneId;
        }
        return "gentle-chime";
    }

    private static File ensureWavFile(Context context, String id) throws IOException {
        File dir = new File(context.getFilesDir(), "hydra_sounds");
        if (!dir.exists()) {
            //noinspection ResultOfMethodCallIgnored
            dir.mkdirs();
        }
        File file = new File(dir, id + "_v" + WAV_VERSION + ".wav");
        if (file.exists() && file.length() > 44) {
            return file;
        }

        short[] pcm = synthesize(id);
        byte[] wav = wrapWav(pcm);
        try (FileOutputStream fos = new FileOutputStream(file)) {
            fos.write(wav);
        }
        return file;
    }

    private static byte[] wrapWav(short[] pcm) {
        int dataSize = pcm.length * 2;
        byte[] out = new byte[44 + dataSize];
        int totalSize = 36 + dataSize;
        int byteRate = SAMPLE_RATE * 2;

        // RIFF header
        out[0] = 'R'; out[1] = 'I'; out[2] = 'F'; out[3] = 'F';
        writeIntLE(out, 4, totalSize);
        out[8] = 'W'; out[9] = 'A'; out[10] = 'V'; out[11] = 'E';
        // fmt chunk
        out[12] = 'f'; out[13] = 'm'; out[14] = 't'; out[15] = ' ';
        writeIntLE(out, 16, 16);
        writeShortLE(out, 20, (short) 1);
        writeShortLE(out, 22, (short) 1);
        writeIntLE(out, 24, SAMPLE_RATE);
        writeIntLE(out, 28, byteRate);
        writeShortLE(out, 32, (short) 2);
        writeShortLE(out, 34, (short) 16);
        // data chunk
        out[36] = 'd'; out[37] = 'a'; out[38] = 't'; out[39] = 'a';
        writeIntLE(out, 40, dataSize);

        for (int i = 0; i < pcm.length; i++) {
            writeShortLE(out, 44 + (i * 2), pcm[i]);
        }
        return out;
    }

    private static void writeIntLE(byte[] buf, int offset, int val) {
        buf[offset] = (byte) (val & 0xff);
        buf[offset + 1] = (byte) ((val >> 8) & 0xff);
        buf[offset + 2] = (byte) ((val >> 16) & 0xff);
        buf[offset + 3] = (byte) ((val >> 24) & 0xff);
    }

    private static void writeShortLE(byte[] buf, int offset, short val) {
        buf[offset] = (byte) (val & 0xff);
        buf[offset + 1] = (byte) ((val >> 8) & 0xff);
    }

    private static short[] synthesize(String id) {
        double totalSec = 1.5;
        double[] buf = new double[(int) (SAMPLE_RATE * totalSec)];

        switch (id) {
            case "water-drop":
                addSweep(buf, 0.0, 0.16, 380.0, 1120.0, 0.78);
                addSweep(buf, 0.25, 0.15, 520.0, 1460.0, 0.65);
                addSweep(buf, 0.50, 0.14, 780.0, 1680.0, 0.55);
                break;

            case "soft-bell":
                for (double offset : new double[]{0.0, 0.58}) {
                    addTone(buf, offset, 0.62, 880.0, 0.62, false);
                    addTone(buf, offset, 0.42, 1760.0, 0.22, false);
                    addTone(buf, offset, 0.28, 2637.0, 0.12, true);
                }
                break;

            case "classic-beep":
                for (double offset : new double[]{0.0, 0.34, 0.68}) {
                    addTone(buf, offset, 0.13, 880.0, 0.62, true);
                    addTone(buf, offset + 0.13, 0.14, 1174.66, 0.62, true);
                }
                break;

            case "gentle-chime":
            default:
                double[] notes = {523.25, 659.25, 783.99, 1046.50};
                for (int i = 0; i < notes.length; i++) {
                    double dur = (i == notes.length - 1) ? 0.75 : 0.46;
                    addTone(buf, i * 0.14, dur, notes[i], 0.58, false);
                }
                break;
        }

        short[] out = new short[buf.length];
        for (int i = 0; i < buf.length; i++) {
            double clamped = Math.max(-0.98, Math.min(0.98, buf[i]));
            out[i] = (short) (clamped * 32767.0);
        }
        return out;
    }

    private static void addTone(double[] buf, double startSec, double durSec, double freq, double peak, boolean triangle) {
        int startIdx = (int) (startSec * SAMPLE_RATE);
        int len = (int) (durSec * SAMPLE_RATE);
        int attackSamples = Math.max(1, (int) (0.015 * SAMPLE_RATE));

        for (int i = 0; i < len && (startIdx + i) < buf.length; i++) {
            double t = (double) i / SAMPLE_RATE;
            double env = i < attackSamples
                    ? (double) i / attackSamples
                    : Math.exp(-4.2 * (double) (i - attackSamples) / Math.max(1, len - attackSamples));
            double phase = (t * freq) % 1.0;
            double wave = triangle
                    ? 1.0 - 4.0 * Math.abs(Math.round(phase - 0.25) - (phase - 0.25))
                    : Math.sin(2.0 * Math.PI * freq * t);
            buf[startIdx + i] += wave * peak * env;
        }
    }

    private static void addSweep(double[] buf, double startSec, double durSec, double f0, double f1, double peak) {
        int startIdx = (int) (startSec * SAMPLE_RATE);
        int len = (int) (durSec * SAMPLE_RATE);
        int attackSamples = Math.max(1, (int) (0.012 * SAMPLE_RATE));
        double k = Math.log(f1 / f0) / durSec;

        for (int i = 0; i < len && (startIdx + i) < buf.length; i++) {
            double t = (double) i / SAMPLE_RATE;
            double env = i < attackSamples
                    ? (double) i / attackSamples
                    : Math.exp(-4.0 * (double) (i - attackSamples) / Math.max(1, len - attackSamples));
            double phase = 2.0 * Math.PI * f0 * (Math.exp(k * t) - 1.0) / k;
            buf[startIdx + i] += Math.sin(phase) * peak * env;
        }
    }
}
