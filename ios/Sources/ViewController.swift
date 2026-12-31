import UIKit
import WebKit

private final class WeakScriptMessageHandler: NSObject, WKScriptMessageHandler {
    private weak var delegate: WKScriptMessageHandler?

    init(_ delegate: WKScriptMessageHandler) {
        self.delegate = delegate
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        delegate?.userContentController(userContentController, didReceive: message)
    }
}

final class ViewController: UIViewController, WKScriptMessageHandler, WKNavigationDelegate {
    private var webView: WKWebView!
    private var isDarkMode = true

    override var preferredStatusBarStyle: UIStatusBarStyle {
        return isDarkMode ? .lightContent : .darkContent
    }

    override func loadView() {
        isDarkMode = traitCollection.userInterfaceStyle != .light

        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.userContentController.add(WeakScriptMessageHandler(self), name: "iosBridge")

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

        loadAppIndex()
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
        webView?.configuration.userContentController.removeScriptMessageHandler(forName: "iosBridge")
    }

    override func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?) {
        super.traitCollectionDidChange(previousTraitCollection)
        if traitCollection.hasDifferentColorAppearance(comparedTo: previousTraitCollection) {
            isDarkMode = traitCollection.userInterfaceStyle != .light
            applyBackgroundColor()
            setNeedsStatusBarAppearanceUpdate()
        }
    }

    private func loadAppIndex() {
        if let indexURL = Bundle.main.url(forResource: "index", withExtension: "html", subdirectory: "www") {
            let wwwDir = indexURL.deletingLastPathComponent()
            webView.loadFileURL(indexURL, allowingReadAccessTo: wwwDir)
        }
    }

    @objc private func appDidBecomeActive() {
        pushNativeStateToWeb(didAlert: false, isInitialPush: false)
    }

    func notifyAlertOpened() {
        pushNativeStateToWeb(didAlert: true, isInitialPush: false)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        pushNativeStateToWeb(didAlert: false, isInitialPush: true)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        loadAppIndex()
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
                endTimeMs: doubleValue(body["endTimeMs"], fallback: 0),
                remainingMs: doubleValue(body["remainingMs"], fallback: 0),
                intervalMs: doubleValue(body["intervalMs"], fallback: 15 * 60_000),
                quietTotalMs: doubleValue(body["quietTotalMs"], fallback: 12 * 3600_000),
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

    private func doubleValue(_ value: Any?, fallback: Double) -> Double {
        if let d = value as? Double, d.isFinite { return d }
        if let n = value as? NSNumber {
            let d = n.doubleValue
            if d.isFinite { return d }
        }
        return fallback
    }

    private func pushNativeStateToWeb(didAlert: Bool, isInitialPush: Bool) {
        let json = IOSTimerManager.shared.stateJsonString()
        guard let escapedData = try? JSONSerialization.data(withJSONObject: [json]),
              let arrayStr = String(data: escapedData, encoding: .utf8) else {
            return
        }
        let inner = String(arrayStr.dropFirst().dropLast())
        let js = "if (typeof window.onNativeTimerUpdate === 'function') { window.onNativeTimerUpdate(\(inner), \(didAlert ? "true" : "false"), \(isInitialPush ? "true" : "false")); }"
        DispatchQueue.main.async {
            self.webView?.evaluateJavaScript(js, completionHandler: nil)
        }
    }

    private func applyBackgroundColor() {
        let bg = isDarkMode
            ? UIColor(red: 15.0 / 255.0, green: 40.0 / 255.0, blue: 48.0 / 255.0, alpha: 1.0)
            : UIColor.white
        view.backgroundColor = bg
        webView?.backgroundColor = bg
        webView?.scrollView.backgroundColor = bg
    }
}
