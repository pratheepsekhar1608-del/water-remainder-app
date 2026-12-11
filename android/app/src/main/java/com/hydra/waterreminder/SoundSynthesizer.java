package com.hydra.waterreminder;

import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioTrack;

public final class SoundSynthesizer {
    private static final int SAMPLE_RATE = 44100;

    private SoundSynthesizer() {
    }

    public static void playRingtoneAsync(final String ringtoneId) {
        Thread thread = new Thread(() -> playRingtoneBlocking(ringtoneId), "HydraSoundThread");
        thread.setDaemon(true);
        thread.start();
    }

    private static void playRingtoneBlocking(String ringtoneId) {
        short[] pcm = synthesize(ringtoneId != null ? ringtoneId : "gentle-chime");
        if (pcm.length == 0) return;

        int byteLength = pcm.length * 2;
        AudioTrack track = null;
        try {
            AudioAttributes attrs = new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build();

            AudioFormat format = new AudioFormat.Builder()
                    .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .setSampleRate(SAMPLE_RATE)
                    .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                    .build();

            track = new AudioTrack(
                    attrs,
                    format,
                    byteLength,
                    AudioTrack.MODE_STATIC,
                    android.media.AudioManager.AUDIO_SESSION_ID_GENERATE
            );

            if (track.getState() != AudioTrack.STATE_INITIALIZED) {
                return;
            }

            track.write(pcm, 0, pcm.length);
            track.play();

            long durationMs = (pcm.length * 1000L) / SAMPLE_RATE;
            Thread.sleep(durationMs + 120L);
        } catch (Throwable ignored) {
        } finally {
            if (track != null) {
                try {
                    track.stop();
                } catch (Throwable ignored) {
                }
                try {
                    track.release();
                } catch (Throwable ignored) {
                }
            }
        }
    }

    private static short[] synthesize(String id) {
        double totalSec = 1.15;
        double[] buf = new double[(int) (SAMPLE_RATE * totalSec)];

        switch (id) {
            case "water-drop":
                addSweep(buf, 0.0, 0.14, 380.0, 1120.0, 0.32);
                addSweep(buf, 0.22, 0.13, 520.0, 1460.0, 0.25);
                addSweep(buf, 0.44, 0.12, 780.0, 1680.0, 0.18);
                break;

            case "soft-bell":
                for (double offset : new double[]{0.0, 0.52}) {
                    addTone(buf, offset, 0.55, 880.0, 0.22, false);
                    addTone(buf, offset, 0.38, 1760.0, 0.09, false);
                    addTone(buf, offset, 0.25, 2637.0, 0.05, true);
                }
                break;

            case "classic-beep":
                for (double offset : new double[]{0.0, 0.28}) {
                    addTone(buf, offset, 0.11, 880.0, 0.22, true);
                    addTone(buf, offset + 0.11, 0.12, 1174.66, 0.22, true);
                }
                break;

            case "gentle-chime":
            default:
                double[] notes = {523.25, 659.25, 783.99, 1046.50};
                for (int i = 0; i < notes.length; i++) {
                    double dur = (i == notes.length - 1) ? 0.65 : 0.42;
                    addTone(buf, i * 0.13, dur, notes[i], 0.20, false);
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
        int attackSamples = Math.max(1, (int) (0.018 * SAMPLE_RATE));

        for (int i = 0; i < len && (startIdx + i) < buf.length; i++) {
            double t = (double) i / SAMPLE_RATE;
            double env = i < attackSamples
                    ? (double) i / attackSamples
                    : Math.exp(-5.0 * (double) (i - attackSamples) / Math.max(1, len - attackSamples));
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
        int attackSamples = Math.max(1, (int) (0.015 * SAMPLE_RATE));
        double k = Math.log(f1 / f0) / durSec;

        for (int i = 0; i < len && (startIdx + i) < buf.length; i++) {
            double t = (double) i / SAMPLE_RATE;
            double env = i < attackSamples
                    ? (double) i / attackSamples
                    : Math.exp(-4.5 * (double) (i - attackSamples) / Math.max(1, len - attackSamples));
            double phase = 2.0 * Math.PI * f0 * (Math.exp(k * t) - 1.0) / k;
            buf[startIdx + i] += Math.sin(phase) * peak * env;
        }
    }
}
