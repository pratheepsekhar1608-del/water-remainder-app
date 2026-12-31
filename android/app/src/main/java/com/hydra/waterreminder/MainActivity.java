package com.hydra.waterreminder;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.ViewGroup;
import android.view.Window;
import android.widget.FrameLayout;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.activity.OnBackPressedCallback;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.webkit.WebViewAssetLoader;

import org.json.JSONObject;

public class MainActivity extends AppCompatActivity {
    private static final int REQUEST_POST_NOTIFICATIONS = 2001;
    private static final String APP_HOST = "appassets.androidplatform.net";
    private static final String APP_URL = "https://" + APP_HOST + "/assets/www/index.html";

    private FrameLayout rootContainer;
    private WebView webView;
    private boolean webViewReady = false;
    private boolean isDarkTheme = true;

    private final BroadcastReceiver timerUpdateReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            boolean didAlert = intent != null && intent.getBooleanExtra(TimerScheduler.EXTRA_DID_ALERT, false);
            pushNativeStateToWeb(didAlert, false);
        }
    };

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        isDarkTheme = (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK)
                != Configuration.UI_MODE_NIGHT_NO;

        TimerScheduler.ensureChannels(this);
        requestNotificationPermissionIfNeeded();

        rootContainer = new FrameLayout(this);
        webView = new WebView(this);
        rootContainer.addView(webView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
        ));
        setContentView(rootContainer);
        applySystemBarColors(isDarkTheme);

        ViewCompat.setOnApplyWindowInsetsListener(rootContainer, (v, windowInsets) -> {
            Insets insets = windowInsets.getInsets(
                    WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
            );
            v.setPadding(insets.left, insets.top, insets.right, insets.bottom);
            return WindowInsetsCompat.CONSUMED;
        });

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
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request != null ? request.getUrl() : null;
                if (uri == null) return true;
                return !(APP_HOST.equalsIgnoreCase(uri.getHost()) && "https".equalsIgnoreCase(uri.getScheme()));
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                webViewReady = true;
                pushNativeStateToWeb(false, true);
            }
        });

        webView.addJavascriptInterface(new AndroidBridge(), "AndroidBridge");

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (webView != null && webViewReady) {
                    webView.evaluateJavascript(
                            "(function(){ return typeof window.__sipDismissModal === 'function' && window.__sipDismissModal(); })()",
                            result -> {
                                if ("true".equals(result)) {
                                    return;
                                }
                                if (webView != null && webView.canGoBack()) {
                                    webView.goBack();
                                } else {
                                    setEnabled(false);
                                    getOnBackPressedDispatcher().onBackPressed();
                                }
                            }
                    );
                } else {
                    setEnabled(false);
                    getOnBackPressedDispatcher().onBackPressed();
                }
            }
        });

        webView.loadUrl(APP_URL);
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        boolean systemDark = (newConfig.uiMode & Configuration.UI_MODE_NIGHT_MASK)
                != Configuration.UI_MODE_NIGHT_NO;
        isDarkTheme = systemDark;
        applySystemBarColors(systemDark);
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
        if (webView != null) {
            webView.onResume();
        }
        if (webViewReady) {
            pushNativeStateToWeb(false, false);
        }
    }

    @Override
    protected void onPause() {
        if (webView != null) {
            webView.onPause();
        }
        super.onPause();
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
    protected void onDestroy() {
        webViewReady = false;
        if (webView != null) {
            webView.removeJavascriptInterface("AndroidBridge");
            if (webView.getParent() instanceof ViewGroup) {
                ((ViewGroup) webView.getParent()).removeView(webView);
            }
            webView.stopLoading();
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    private void applySystemBarColors(boolean isDark) {
        if (isFinishing() || isDestroyed()) return;
        int barColor = Color.parseColor(isDark ? "#0F2830" : "#FFFFFF");
        Window window = getWindow();
        if (window != null) {
            window.setStatusBarColor(barColor);
            window.setNavigationBarColor(barColor);
            WindowInsetsControllerCompat controller =
                    WindowCompat.getInsetsController(window, window.getDecorView());
            controller.setAppearanceLightStatusBars(!isDark);
            controller.setAppearanceLightNavigationBars(!isDark);
        }
        if (rootContainer != null) {
            rootContainer.setBackgroundColor(barColor);
        }
        if (webView != null) {
            webView.setBackgroundColor(barColor);
        }
    }

    private void pushNativeStateToWeb(final boolean didAlert, final boolean isInitialPush) {
        if (isFinishing() || isDestroyed() || webView == null || !webViewReady) return;
        final String jsonLiteral = JSONObject.quote(TimerPrefs.load(this).toJson());
        final String js = "if (typeof window.onNativeTimerUpdate === 'function') { window.onNativeTimerUpdate("
                + jsonLiteral + ", " + didAlert + ", " + isInitialPush + "); }";
        final WebView target = webView;
        target.post(() -> {
            if (!isFinishing() && !isDestroyed() && webView == target && webViewReady) {
                target.evaluateJavascript(js, null);
            }
        });
    }

    private void requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQUEST_POST_NOTIFICATIONS);
            }
        }
    }

    private static long sanitizeMs(double value, long fallback) {
        if (!Double.isFinite(value)) return fallback;
        return Math.max(0L, Math.round(value));
    }

    private class AndroidBridge {
        @JavascriptInterface
        public void setDarkTheme(final boolean isDark) {
            isDarkTheme = isDark;
            runOnUiThread(() -> applySystemBarColors(isDark));
        }

        @JavascriptInterface
        public void syncNativeTimer(
                String status,
                double endTimeMs,
                double remainingMs,
                double intervalMs,
                double quietTotalMs,
                boolean activeHoursEnabled,
                String activeStart,
                String activeEnd,
                String ringtone
        ) {
            TimerPrefs.State state = new TimerPrefs.State();
            state.status = TimerPrefs.sanitizeStatus(status);
            state.endTimeMs = sanitizeMs(endTimeMs, 0L);
            state.remainingMs = sanitizeMs(remainingMs, 0L);
            state.intervalMs = TimerPrefs.clampInterval(sanitizeMs(intervalMs, TimerPrefs.DEFAULT_INTERVAL_MS));
            state.quietTotalMs = Math.max(60_000L, sanitizeMs(quietTotalMs, TimerPrefs.DEFAULT_QUIET_TOTAL_MS));
            state.activeHoursEnabled = activeHoursEnabled;
            state.activeStart = TimerPrefs.sanitizeTime(activeStart, "08:00");
            state.activeEnd = TimerPrefs.sanitizeTime(activeEnd, "20:00");
            state.ringtone = TimerPrefs.sanitizeRingtone(ringtone);

            synchronized (TimerPrefs.LOCK) {
                TimerPrefs.save(MainActivity.this, state);
            }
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
