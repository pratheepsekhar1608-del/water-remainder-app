# Water Reminder

A lightweight, distraction-free hydration reminder web and Android application featuring customizable intervals, built-in synthesized chimes, and a distinct **4-pulse vibration alert**.

---

## Key Features

- **Custom Reminder Intervals:** Set an exact interval in minutes (defaults to 15 minutes) or pick from quick-select presets (`15m`, `30m`, `45m`, `60m`).
- **Distinct 4-Pulse Vibration Alert:** Triggers a 4-burst haptic sequence (`[250, 120, 250, 120, 250, 120, 250]`) so hydration reminders stand out immediately from standard 2-pulse system notifications.
- **Zero-Bloat Synthesized Audio:** Generates clean chimes and ringtones directly via the Web Audio API—no external `.mp3` or `.wav` files required—complete with built-in Sound and Vibration test buttons.
- **Drift-Free Countdown Timer:** Tracks elapsed time using `Date.now()` timestamp comparisons rather than raw interval ticks to stay accurate even when the screen dims or the app runs in the background.
- **Persistent Preferences:** Automatically saves your selected interval and ringtone locally across sessions.
- **Automated Cloud APK Builds:** Compiled into a downloadable Android APK automatically via GitHub Actions on every push to `main`.

---

## Download Android APK

Download the latest compiled Android APK directly from [Releases](https://github.com/pratheepsekhar1608-del/water-remainder-app/releases/latest) (`WaterReminder.apk`) or from the **Actions** tab artifacts.

---

## Project Structure

```text
water-remainder-app/
├── .github/
│   └── workflows/
│       └── build-apk.yml     # GitHub Actions workflow for building & publishing the APK
├── android/                  # Native Android WebView wrapper (4-pulse vibration & notifications)
├── index.html                # Core web app markup
├── styles.css                # Light/dark minimalist water-themed styling
├── app.js                    # Timestamp-accurate timer, Web Audio synthesizer, & Android bridge
├── manifest.webmanifest      # PWA manifest
├── icon.svg                  # App icon
├── .gitignore                # Excludes compiled Android build outputs
├── LICENSE                   # MIT License
└── README.md                 # Project documentation
```
