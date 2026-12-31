package com.hydra.waterreminder;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.Window;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.appcompat.app.AppCompatActivity;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.webkit.WebViewAssetLoader;

import org.json.JSONObject;

public class MainActivity extends AppCompatActivity {
    private static final int REQUEST_POST_NOTIFICATIONS = 2001;

    private WebView webView;
    private boolean webViewReady = false;

    private final BroadcastReceiver timerUpdateReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            boolean didAlert = intent != null && intent.getBooleanExtra(TimerScheduler.EXTRA_DID_ALERT, false);
            pushNativeStateToWeb(didAlert);
        }
    };

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        TimerScheduler.ensureChannels(this);
        requestNotificationPermissionIfNeeded();

        webView = new WebView(this);
        setContentView(webView);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);

        final WebViewAssetLoader assetLoader = new WebViewAssetLoader.Builder()
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
                .build();

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return assetLoader.shouldInterceptRequest(request.getUrl());
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                webViewReady = true;
                pushNativeStateToWeb(false);
            }
        });

        webView.addJavascriptInterface(new AndroidBridge(), "AndroidBridge");
        webView.loadUrl("https://appassets.androidplatform.net/assets/www/index.html");
    }

    @Override
    protected void onStart() {
        super.onStart();
        IntentFilter filter = new IntentFilter(TimerScheduler.ACTION_STATE_UPDATED);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            registerReceiver(timerUpdateReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
        } else {
            registerReceiver(timerUpdateReceiver, filter);
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webViewReady) {
            pushNativeStateToWeb(false);
        }
    }

    @Override
    protected void onStop() {
        try {
            unregisterReceiver(timerUpdateReceiver);
        } catch (IllegalArgumentException ignored) {
        }
        super.onStop();
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            webView.destroy();
        }
        super.onDestroy();
    }

    private void pushNativeStateToWeb(final boolean didAlert) {
        if (webView == null || !webViewReady) return;
        final String jsonLiteral = JSONObject.quote(TimerPrefs.load(this).toJson());
        final String js = "if (typeof window.onNativeTimerUpdate === 'function') { window.onNativeTimerUpdate("
                + jsonLiteral + ", " + didAlert + "); }";
        webView.post(() -> webView.evaluateJavascript(js, null));
    }

    private void requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQUEST_POST_NOTIFICATIONS);
            }
        }
    }

    private class AndroidBridge {
        @JavascriptInterface
        public void setDarkTheme(final boolean isDark) {
            runOnUiThread(() -> {
                int barColor = Color.parseColor(isDark ? "#0F2830" : "#FFFFFF");
                Window window = getWindow();
                window.setStatusBarColor(barColor);
                window.setNavigationBarColor(barColor);
                if (webView != null) {
                    webView.setBackgroundColor(barColor);
                }
                WindowInsetsControllerCompat controller =
                        WindowCompat.getInsetsController(window, window.getDecorView());
                controller.setAppearanceLightStatusBars(!isDark);
                controller.setAppearanceLightNavigationBars(!isDark);
            });
        }

        @JavascriptInterface
        public void syncNativeTimer(
                String status,
                double endTimeMs,
                double intervalMs,
                double quietTotalMs,
                boolean activeHoursEnabled,
                String activeStart,
                String activeEnd,
                String ringtone
        ) {
            TimerPrefs.State state = new TimerPrefs.State();
            state.status = status != null ? status : TimerPrefs.STATUS_IDLE;
            state.endTimeMs = Math.max(0L, Math.round(endTimeMs));
            state.intervalMs = Math.max(6_000L, Math.round(intervalMs));
            state.quietTotalMs = Math.max(60_000L, Math.round(quietTotalMs));
            state.activeHoursEnabled = activeHoursEnabled;
            state.activeStart = TimerPrefs.sanitizeTime(activeStart, "08:00");
            state.activeEnd = TimerPrefs.sanitizeTime(activeEnd, "20:00");
            state.ringtone = ringtone != null ? ringtone : "gentle-chime";

            TimerPrefs.save(MainActivity.this, state);
            TimerScheduler.startOrUpdateService(MainActivity.this, state);
        }

        @JavascriptInterface
        public String getNativeStateJson() {
            return TimerPrefs.load(MainActivity.this).toJson();
        }

        @JavascriptInterface
        public void playRingtone(String ringtoneId) {
            SoundSynthesizer.playRingtoneAsync(MainActivity.this, ringtoneId, false);
        }

        @JavascriptInterface
        public void vibrateFourPulse() {
            TimerScheduler.vibrateFourPulse(MainActivity.this);
        }

        @JavascriptInterface
        public void stopVibration() {
            TimerScheduler.stopVibration(MainActivity.this);
        }

        @JavascriptInterface
        public void showNotification(String title, String body) {
            TimerScheduler.showAlertNotification(MainActivity.this, title, body);
        }
    }
}
