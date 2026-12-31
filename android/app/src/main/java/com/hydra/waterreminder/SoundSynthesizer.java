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
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

public final class SoundSynthesizer {
    private static final int SAMPLE_RATE = 44100;
    private static final int WAV_VERSION = 2;
    private static final int TOTAL_SAMPLES = (int) (SAMPLE_RATE * 1.5);
    private static final long EXPECTED_WAV_BYTES = 44L + (TOTAL_SAMPLES * 2L);

    private static final Object FILE_LOCK = new Object();
    private static final ExecutorService EXECUTOR = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "HydraSoundWorker");
        t.setDaemon(false);
        return t;
    });

    private static volatile MediaPlayer activePlayer = null;

    private SoundSynthesizer() {
    }

    public static void playRingtoneAsync(final Context context, final String ringtoneId, final boolean isAlarm) {
        final Context appContext = context.getApplicationContext();
        stopActivePlayer();

        // Acquire WakeLock synchronously before submitting async work so Doze cannot freeze CPU in between
        PowerManager.WakeLock wakeLock = null;
        if (isAlarm) {
            PowerManager pm = (PowerManager) appContext.getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                try {
                    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "HydraWaterReminder:SoundWake");
                    wakeLock.acquire(8_000L);
                } catch (Throwable ignored) {
                    wakeLock = null;
                }
            }
        }

        final PowerManager.WakeLock heldLock = wakeLock;
        EXECUTOR.execute(() -> playRingtoneBlocking(appContext, ringtoneId, isAlarm, heldLock));
    }

    private static void stopActivePlayer() {
        MediaPlayer prev = activePlayer;
        activePlayer = null;
        if (prev != null) {
            try {
                if (prev.isPlaying()) {
                    prev.stop();
                }
            } catch (Throwable ignored) {
            }
            try {
                prev.release();
            } catch (Throwable ignored) {
            }
        }
    }

    private static void playRingtoneBlocking(
            Context context,
            String ringtoneId,
            boolean isAlarm,
            PowerManager.WakeLock wakeLock
    ) {
        AudioManager audioManager = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
        Object focusToken = null;
        MediaPlayer player = null;
        boolean needFallback = false;

        try {
            String safeId = TimerPrefs.sanitizeRingtone(ringtoneId);
            File wavFile = ensureWavFile(context, safeId);
            AudioAttributes attrs = chooseAudioAttributes(audioManager, isAlarm);
            focusToken = requestTransientFocus(audioManager, attrs, isAlarm);

            final CountDownLatch doneLatch = new CountDownLatch(1);
            final AtomicBoolean failed = new AtomicBoolean(false);
            player = new MediaPlayer();
            activePlayer = player;
            player.setAudioAttributes(attrs);
            player.setDataSource(wavFile.getAbsolutePath());
            player.setVolume(1.0f, 1.0f);
            player.setOnCompletionListener(mp -> doneLatch.countDown());
            player.setOnErrorListener((mp, what, extra) -> {
                failed.set(true);
                doneLatch.countDown();
                return true;
            });
            player.prepare();
            player.start();

            boolean finished = doneLatch.await(3500L, TimeUnit.MILLISECONDS);
            if (!finished || failed.get()) {
                needFallback = true;
            }
        } catch (Throwable primaryError) {
            needFallback = true;
        } finally {
            if (activePlayer == player) {
                activePlayer = null;
            }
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
        }

        if (needFallback && isAlarm) {
            playFallbackSystemTone(context, audioManager);
        }

        abandonTransientFocus(audioManager, focusToken);

        if (wakeLock != null && wakeLock.isHeld()) {
            try {
                wakeLock.release();
            } catch (Throwable ignored) {
            }
        }
    }

    private static Object requestTransientFocus(AudioManager audioManager, AudioAttributes attrs, boolean isAlarm) {
        if (audioManager == null) return null;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                return Api26AudioFocus.request(audioManager, attrs);
            }
            @SuppressWarnings("deprecation")
            int res = audioManager.requestAudioFocus(
                    null,
                    isAlarm ? AudioManager.STREAM_ALARM : AudioManager.STREAM_MUSIC,
                    AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK
            );
            return res == AudioManager.AUDIOFOCUS_REQUEST_GRANTED ? Boolean.TRUE : null;
        } catch (Throwable ignored) {
            return null;
        }
    }

    private static void abandonTransientFocus(AudioManager audioManager, Object focusToken) {
        if (audioManager == null || focusToken == null) return;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                Api26AudioFocus.abandon(audioManager, focusToken);
            } else {
                @SuppressWarnings("deprecation")
                int ignored = audioManager.abandonAudioFocus(null);
            }
        } catch (Throwable ignored) {
        }
    }

    private static final class Api26AudioFocus {
        static Object request(AudioManager am, AudioAttributes attrs) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return null;
            AudioFocusRequest req = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                    .setAudioAttributes(attrs)
                    .build();
            int res = am.requestAudioFocus(req);
            return res == AudioManager.AUDIOFOCUS_REQUEST_GRANTED ? req : null;
        }

        static void abandon(AudioManager am, Object token) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && token instanceof AudioFocusRequest) {
                am.abandonAudioFocusRequest((AudioFocusRequest) token);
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
            // Keep UI previews strictly on media stream so previews never blast at alarm volume
            usage = AudioAttributes.USAGE_MEDIA;
        }

        return new AudioAttributes.Builder()
                .setUsage(usage)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build();
    }

    private static void playFallbackSystemTone(Context context, AudioManager am) {
        Ringtone ringtone = null;
        try {
            Uri uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM);
            if (uri == null) {
                uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
            }
            if (uri == null) return;
            ringtone = RingtoneManager.getRingtone(context, uri);
            if (ringtone == null) return;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                ringtone.setAudioAttributes(chooseAudioAttributes(am, true));
            }
            ringtone.play();
            Thread.sleep(1500L);
        } catch (Throwable ignored) {
        } finally {
            if (ringtone != null) {
                try {
                    ringtone.stop();
                } catch (Throwable ignored) {
                }
            }
        }
    }

    private static File ensureWavFile(Context context, String id) throws IOException {
        synchronized (FILE_LOCK) {
            File dir = new File(context.getFilesDir(), "hydra_sounds");
            if (!dir.exists() && !dir.mkdirs()) {
                throw new IOException("Unable to create sound directory");
            }
            File file = new File(dir, id + "_v" + WAV_VERSION + ".wav");
            if (file.exists() && file.length() == EXPECTED_WAV_BYTES) {
                return file;
            }

            File tmp = new File(dir, id + "_v" + WAV_VERSION + ".tmp");
            short[] pcm = synthesize(id);
            byte[] wav = wrapWav(pcm);
            try (FileOutputStream fos = new FileOutputStream(tmp)) {
                fos.write(wav);
                fos.flush();
            }
            if (file.exists() && !file.delete()) {
                throw new IOException("Unable to replace old sound file");
            }
            if (!tmp.renameTo(file)) {
                throw new IOException("Unable to finalize sound file");
            }
            return file;
        }
    }

    private static byte[] wrapWav(short[] pcm) {
        int dataSize = pcm.length * 2;
        byte[] out = new byte[44 + dataSize];
        int totalSize = 36 + dataSize;
        int byteRate = SAMPLE_RATE * 2;

        out[0] = 'R'; out[1] = 'I'; out[2] = 'F'; out[3] = 'F';
        writeIntLE(out, 4, totalSize);
        out[8] = 'W'; out[9] = 'A'; out[10] = 'V'; out[11] = 'E';
        out[12] = 'f'; out[13] = 'm'; out[14] = 't'; out[15] = ' ';
        writeIntLE(out, 16, 16);
        writeShortLE(out, 20, (short) 1);
        writeShortLE(out, 22, (short) 1);
        writeIntLE(out, 24, SAMPLE_RATE);
        writeIntLE(out, 28, byteRate);
        writeShortLE(out, 32, (short) 2);
        writeShortLE(out, 34, (short) 16);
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
        double[] buf = new double[TOTAL_SAMPLES];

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
        int fadeOutSamples = Math.max(1, (int) (0.02 * SAMPLE_RATE));

        for (int i = 0; i < len && (startIdx + i) < buf.length; i++) {
            double t = (double) i / SAMPLE_RATE;
            double env = i < attackSamples
                    ? (double) i / attackSamples
                    : Math.exp(-4.2 * (double) (i - attackSamples) / Math.max(1, len - attackSamples));
            if (i > len - fadeOutSamples) {
                env *= (double) (len - i) / fadeOutSamples;
            }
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
        int fadeOutSamples = Math.max(1, (int) (0.015 * SAMPLE_RATE));
        double k = Math.abs(f1 - f0) < 0.001 ? 0.0 : Math.log(f1 / f0) / durSec;

        for (int i = 0; i < len && (startIdx + i) < buf.length; i++) {
            double t = (double) i / SAMPLE_RATE;
            double env = i < attackSamples
                    ? (double) i / attackSamples
                    : Math.exp(-4.0 * (double) (i - attackSamples) / Math.max(1, len - attackSamples));
            if (i > len - fadeOutSamples) {
                env *= (double) (len - i) / fadeOutSamples;
            }
            double phase = k == 0.0
                    ? 2.0 * Math.PI * f0 * t
                    : 2.0 * Math.PI * f0 * (Math.exp(k * t) - 1.0) / k;
            buf[startIdx + i] += Math.sin(phase) * peak * env;
        }
    }
}
