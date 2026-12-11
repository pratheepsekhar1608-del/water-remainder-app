import UIKit
import WebKit

final class ViewController: UIViewController, WKScriptMessageHandler, WKNavigationDelegate {
    private var webView: WKWebView!
    private var isDarkMode = true

    override var preferredStatusBarStyle: UIStatusBarStyle {
        return isDarkMode ? .lightContent : .darkContent
    }

    override func loadView() {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.userContentController.add(self, name: "iosBridge")

        webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = self
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.isOpaque = false
        applyBackgroundColor()
        view = webView
    }

    override func viewDidLoad() {
        super.viewDidLoad()

        NotificationCenter.default.addObserver(
            self,
            selector: #selector(appDidBecomeActive),
            name: UIApplication.didBecomeActiveNotification,
            object: nil
        )

        if let indexURL = Bundle.main.url(forResource: "index", withExtension: "html", subdirectory: "www") {
            let wwwDir = indexURL.deletingLastPathComponent()
            webView.loadFileURL(indexURL, allowingReadAccessTo: wwwDir)
        }
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
    }

    @objc private func appDidBecomeActive() {
        pushNativeStateToWeb()
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        pushNativeStateToWeb()
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any],
              let action = body["action"] as? String else {
            return
        }

        switch action {
        case "syncNativeTimer":
            let state = IOSTimerManager.TimerState(
                status: (body["status"] as? String) ?? "idle",
                endTimeMs: (body["endTimeMs"] as? Double) ?? 0,
                intervalMs: (body["intervalMs"] as? Double) ?? (15 * 60_000),
                quietTotalMs: (body["quietTotalMs"] as? Double) ?? (12 * 3600_000),
                activeHoursEnabled: (body["activeHoursEnabled"] as? Bool) ?? true,
                activeStart: (body["activeStart"] as? String) ?? "08:00",
                activeEnd: (body["activeEnd"] as? String) ?? "20:00",
                ringtone: (body["ringtone"] as? String) ?? "gentle-chime"
            )
            IOSTimerManager.shared.updateAndSchedule(state)

        case "playRingtone":
            let ringtone = (body["ringtone"] as? String) ?? "gentle-chime"
            SoundSynthesizer.shared.playRingtone(ringtone)

        case "vibrateFourPulse":
            IOSTimerManager.shared.triggerFourPulseVibration()

        case "stopVibration":
            IOSTimerManager.shared.stopVibration()

        case "showNotification":
            let title = (body["title"] as? String) ?? "Time to hydrate!"
            let text = (body["body"] as? String) ?? "Drink a glass of water."
            let ringtone = (body["ringtone"] as? String) ?? "gentle-chime"
            IOSTimerManager.shared.showImmediateNotification(title: title, body: text, ringtone: ringtone)

        case "setDarkTheme":
            isDarkMode = (body["isDark"] as? Bool) ?? true
            applyBackgroundColor()
            setNeedsStatusBarAppearanceUpdate()

        default:
            break
        }
    }

    private func pushNativeStateToWeb() {
        let json = IOSTimerManager.shared.stateJsonString()
        guard let escapedData = try? JSONSerialization.data(withJSONObject: [json]),
              let arrayStr = String(data: escapedData, encoding: .utf8) else {
            return
        }
        // Extract quoted string literal from single-element JSON array
        let inner = String(arrayStr.dropFirst().dropLast())
        let js = "if (typeof window.onNativeTimerUpdate === 'function') { window.onNativeTimerUpdate(\(inner), false); }"
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    private func applyBackgroundColor() {
        let bg = isDarkMode
            ? UIColor(red: 8.0 / 255.0, green: 17.0 / 255.0, blue: 27.0 / 255.0, alpha: 1.0)
            : UIColor(red: 241.0 / 255.0, green: 247.0 / 255.0, blue: 251.0 / 255.0, alpha: 1.0)
        view.backgroundColor = bg
        webView?.backgroundColor = bg
        webView?.scrollView.backgroundColor = bg
    }
}
