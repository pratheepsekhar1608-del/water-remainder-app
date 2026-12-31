# Water Timer

A lightweight, distraction-free hydration reminder app for **Web/PWA, Android, iOS, Windows, macOS, and Linux** featuring customizable intervals, active-hours quiet scheduling, built-in synthesized chimes, and a distinct **4-pulse vibration alert**.

**Website & Support:** https://water-timer-theta.vercel.app/

---

## Key Features

- **Custom Reminder Intervals:** Set an exact interval in minutes (defaults to 15 minutes) or pick from quick-select presets (`15m`, `30m`, `45m`, `60m`).
- **Active Hours Scheduling:** Ring only during your awake window (e.g. `8:00 AM` to `8:00 PM`) with a live 24-hour timeline bar and automatic overnight quiet mode.
- **Auto-Repeating Background Alerts:** Automatically keeps ringing every interval without needing to manually restart. Runs in the background and while the phone is locked via native Android `AlarmManager` + Foreground Service and iOS `UNUserNotificationCenter`.
- **Distinct 4-Pulse Vibration Alert:** Triggers a 4-burst haptic sequence (`[250, 120, 250, 120, 250, 120, 250]`) so hydration reminders stand out immediately from standard 2-pulse system notifications.
- **Zero-Bloat Synthesized Audio:** Generates 4 chimes (`Gentle Chime`, `Water Drop`, `Soft Bell`, `Classic Beep`) via the Web Audio API on web/desktop and synthesized PCM WAV on Android/iOS—zero external audio files required.
- **Drift-Free Countdown Timer:** Tracks elapsed time using `Date.now()` timestamp comparisons to stay accurate when the screen dims or the app goes to the background.
- **Light & Dark Themes:** Automatically follows OS appearance and adapts system status/navigation bar colors.

---

## Downloads (All Platforms)

Download the latest release assets from [Releases](https://github.com/pratheepsekhar1608-del/water-remainder-app/releases/latest):

| Platform | File(s) |
| --- | --- |
| **Android** | `WaterReminder.apk` |
| **iOS (iPhone/iPad)** | `WaterReminder-iOS.ipa` *(unsigned — install via AltStore, Sideloadly, or Xcode signing)* |
| **Windows** | `WaterReminder-Windows-Setup.exe`, `WaterReminder-Windows-Portable.exe` |
| **macOS (Universal)** | `WaterReminder-macOS.dmg` |
| **Linux** | `WaterReminder-Linux.AppImage`, `WaterReminder-Linux.deb` |

---

## Project Structure

```text
water-remainder-app/
├── .github/workflows/
│   └── build-apk.yml         # Multi-platform CI build & release workflow
├── android/                  # Native Android WebView shell (AlarmManager, FGS, MediaPlayer WAV)
├── ios/                      # Native iOS WKWebView shell (UNUserNotificationCenter, AVAudioPlayer)
├── desktop/                  # Tauri v2 desktop wrapper (Windows, macOS, Linux)
├── index.html                # Core web app markup
├── styles.css                # Light/dark responsive water-themed styling
├── app.js                    # Drift-free timer, Web Audio synthesizer, & native bridge
├── manifest.webmanifest      # PWA manifest
├── sw.js                     # Offline service worker
├── icon.svg                  # Vector app icon
├── icon-192.png              # Opaque PWA icon (192x192)
├── icon-512.png              # Opaque PWA icon (512x512)
├── apple-touch-icon.png      # iOS Home Screen icon
├── .gitignore                # Excludes build outputs & signing files
├── LICENSE                   # MIT License
└── README.md                 # Project documentation
```
