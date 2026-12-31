import AudioToolbox
import Foundation
import UIKit
import UserNotifications

final class IOSTimerManager {
    static let shared = IOSTimerManager()

    struct TimerState: Codable {
        var status: String
        var endTimeMs: Double
        var remainingMs: Double
        var intervalMs: Double
        var quietTotalMs: Double
        var activeHoursEnabled: Bool
        var activeStart: String
        var activeEnd: String
        var ringtone: String

        init(
            status: String,
            endTimeMs: Double,
            remainingMs: Double = 0,
            intervalMs: Double,
            quietTotalMs: Double,
            activeHoursEnabled: Bool,
            activeStart: String,
            activeEnd: String,
            ringtone: String
        ) {
            self.status = status
            self.endTimeMs = endTimeMs
            self.remainingMs = remainingMs
            self.intervalMs = intervalMs
            self.quietTotalMs = quietTotalMs
            self.activeHoursEnabled = activeHoursEnabled
            self.activeStart = activeStart
            self.activeEnd = activeEnd
            self.ringtone = ringtone
        }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            status = try c.decodeIfPresent(String.self, forKey: .status) ?? "idle"
            endTimeMs = try c.decodeIfPresent(Double.self, forKey: .endTimeMs) ?? 0
            remainingMs = try c.decodeIfPresent(Double.self, forKey: .remainingMs) ?? 0
            intervalMs = try c.decodeIfPresent(Double.self, forKey: .intervalMs) ?? (15 * 60_000)
            quietTotalMs = try c.decodeIfPresent(Double.self, forKey: .quietTotalMs) ?? (12 * 3600_000)
            activeHoursEnabled = try c.decodeIfPresent(Bool.self, forKey: .activeHoursEnabled) ?? true
            activeStart = try c.decodeIfPresent(String.self, forKey: .activeStart) ?? "08:00"
            activeEnd = try c.decodeIfPresent(String.self, forKey: .activeEnd) ?? "20:00"
            ringtone = try c.decodeIfPresent(String.self, forKey: .ringtone) ?? "gentle-chime"
        }
    }

    private let defaultsKey = "hydra_ios_timer_state"
    private let slotPrefix = "hydra-slot-"
    private let immediateId = "hydra-rem-immediate"
    private let stateQueue = DispatchQueue(label: "com.hydra.waterreminder.iosstate")
    private var scheduleGeneration: UInt64 = 0
    private var hapticWorkItems: [DispatchWorkItem] = []

    private init() {}

    func loadState() -> TimerState {
        var didAdvance = false
        let result: TimerState = stateQueue.sync {
            if let data = UserDefaults.standard.data(forKey: defaultsKey),
               let decoded = try? JSONDecoder().decode(TimerState.self, from: data) {
                let normalized = advanceIfElapsed(decoded)
                if normalized.status != decoded.status
                    || normalized.endTimeMs != decoded.endTimeMs
                    || normalized.quietTotalMs != decoded.quietTotalMs {
                    saveStateLocked(normalized)
                    didAdvance = true
                }
                return normalized
            }
            return TimerState(
                status: "idle",
                endTimeMs: 0,
                remainingMs: 0,
                intervalMs: 15 * 60_000,
                quietTotalMs: 12 * 3600_000,
                activeHoursEnabled: true,
                activeStart: "08:00",
                activeEnd: "20:00",
                ringtone: "gentle-chime"
            )
        }
        if didAdvance {
            rescheduleNotifications(for: result)
        }
        return result
    }

    func updateAndSchedule(_ incoming: TimerState) {
        let normalized: TimerState = stateQueue.sync {
            var sanitized = incoming
            sanitized.intervalMs = min(43_200_000.0, max(60_000.0, sanitized.intervalMs.isFinite ? sanitized.intervalMs : 15 * 60_000))
            sanitized.endTimeMs = sanitized.endTimeMs.isFinite ? max(0, sanitized.endTimeMs) : 0
            sanitized.remainingMs = sanitized.remainingMs.isFinite ? max(0, sanitized.remainingMs) : 0
            sanitized.quietTotalMs = sanitized.quietTotalMs.isFinite ? max(60_000.0, sanitized.quietTotalMs) : 12 * 3600_000
            let advanced = advanceIfElapsed(sanitized)
            saveStateLocked(advanced)
            return advanced
        }
        rescheduleNotifications(for: normalized)
    }

    func stateJsonString() -> String {
        let current = loadState()
        guard let data = try? JSONEncoder().encode(current),
              let str = String(data: data, encoding: .utf8) else {
            return "{}"
        }
        return str
    }

    func triggerFourPulseVibration() {
        DispatchQueue.main.async {
            self.stopVibrationLocked()
            let offsets = [0.0, 0.37, 0.74, 1.11]
            for offset in offsets {
                let item = DispatchWorkItem {
                    let generator = UIImpactFeedbackGenerator(style: .heavy)
                    generator.prepare()
                    generator.impactOccurred()
                    AudioServicesPlaySystemSound(kSystemSoundID_Vibrate)
                }
                self.hapticWorkItems.append(item)
                DispatchQueue.main.asyncAfter(deadline: .now() + offset, execute: item)
            }
        }
    }

    func stopVibration() {
        if Thread.isMainThread {
            stopVibrationLocked()
        } else {
            DispatchQueue.main.async {
                self.stopVibrationLocked()
            }
        }
    }

    private func stopVibrationLocked() {
        hapticWorkItems.forEach { $0.cancel() }
        hapticWorkItems.removeAll()
    }

    func showImmediateNotification(title: String, body: String, ringtone: String) {
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.sound = UNNotificationSound(named: UNNotificationSoundName("\(ringtone).wav"))
        let request = UNNotificationRequest(
            identifier: immediateId,
            content: content,
            trigger: nil
        )
        UNUserNotificationCenter.current().add(request, withCompletionHandler: nil)
    }

    private func saveStateLocked(_ state: TimerState) {
        if let data = try? JSONEncoder().encode(state) {
            UserDefaults.standard.set(data, forKey: defaultsKey)
        }
    }

    private func advanceIfElapsed(_ original: TimerState) -> TimerState {
        var s = original
        guard s.status == "running" || s.status == "quiet" else {
            return s
        }

        let nowMs = Date().timeIntervalSince1970 * 1000.0
        let interval = min(43_200_000.0, max(60_000.0, s.intervalMs))

        if s.status == "quiet" {
            // Remain quiet until the scheduled wake-up time or until active hours are disabled.
            if s.activeHoursEnabled && s.endTimeMs > nowMs {
                return s
            }
            if !s.activeHoursEnabled {
                s.status = "running"
                s.endTimeMs = nowMs + interval
                s.remainingMs = 0
                return s
            }
            // Quiet window elapsed: advance on-grid from endTimeMs and re-check active hours.
            var nextEnd = s.endTimeMs > 0 ? s.endTimeMs : nowMs
            let elapsed = max(0, nowMs - nextEnd)
            let steps = floor(elapsed / interval) + 1.0
            nextEnd += steps * interval
            if !isWithinActiveHours(s, timestampMs: nextEnd) {
                let nextStart = nextActiveStartTimestamp(s, fromMs: nextEnd)
                s.status = "quiet"
                s.endTimeMs = nextStart
                s.quietTotalMs = quietSpanMs(s, nextStartMs: nextStart)
            } else {
                s.status = "running"
                s.endTimeMs = nextEnd
            }
            s.remainingMs = 0
            return s
        }

        if s.activeHoursEnabled && !isWithinActiveHours(s, timestampMs: nowMs) {
            let nextStart = nextActiveStartTimestamp(s, fromMs: nowMs)
            s.status = "quiet"
            s.endTimeMs = nextStart
            s.quietTotalMs = quietSpanMs(s, nextStartMs: nextStart)
            s.remainingMs = 0
            return s
        }

        if s.endTimeMs <= nowMs {
            let base = s.endTimeMs > 0 ? s.endTimeMs : nowMs
            let elapsed = nowMs - base
            let steps = floor(elapsed / interval) + 1.0
            s.endTimeMs = base + steps * interval
            if s.activeHoursEnabled && !isWithinActiveHours(s, timestampMs: s.endTimeMs) {
                let nextStart = nextActiveStartTimestamp(s, fromMs: s.endTimeMs)
                s.status = "quiet"
                s.endTimeMs = nextStart
                s.quietTotalMs = quietSpanMs(s, nextStartMs: nextStart)
            }
            s.remainingMs = 0
        }
        return s
    }

    private func rescheduleNotifications(for state: TimerState) {
        let generation: UInt64 = stateQueue.sync {
            scheduleGeneration &+= 1
            return scheduleGeneration
        }

        let center = UNUserNotificationCenter.current()
        center.getPendingNotificationRequests { requests in
            let isCurrent: Bool = self.stateQueue.sync { generation == self.scheduleGeneration }
            guard isCurrent else { return }

            let ids = requests.map(\.identifier).filter { $0.hasPrefix(self.slotPrefix) }
            center.removePendingNotificationRequests(withIdentifiers: ids)

            guard state.status == "running" || state.status == "quiet" else { return }

            let interval = min(43_200_000.0, max(60_000.0, state.intervalMs))
            var cursorMs = state.endTimeMs
            let nowMs = Date().timeIntervalSince1970 * 1000.0
            let formatter = DateFormatter()
            formatter.timeStyle = .short
            let cal = Calendar.current

            var scheduled = 0
            var guardCount = 0
            while scheduled < 60 && guardCount < 400 {
                let stillCurrent: Bool = self.stateQueue.sync { generation == self.scheduleGeneration }
                guard stillCurrent else { return }

                guardCount += 1
                if cursorMs <= nowMs + 1000.0 {
                    cursorMs += interval
                    continue
                }

                if state.activeHoursEnabled && !self.isWithinActiveHours(state, timestampMs: cursorMs) {
                    cursorMs = self.nextActiveStartTimestamp(state, fromMs: cursorMs)
                    continue
                }

                var nextTriggerMs = cursorMs + interval
                if state.activeHoursEnabled && !self.isWithinActiveHours(state, timestampMs: nextTriggerMs) {
                    nextTriggerMs = self.nextActiveStartTimestamp(state, fromMs: nextTriggerMs)
                }

                let content = UNMutableNotificationContent()
                content.title = "Time to hydrate!"
                let nextText = formatter.string(from: Date(timeIntervalSince1970: nextTriggerMs / 1000.0))
                content.body = "Drink a glass of water. Next reminder at \(nextText)."
                content.sound = UNNotificationSound(named: UNNotificationSoundName("\(state.ringtone).wav"))

                let triggerDate = cal.dateComponents(
                    [.timeZone, .year, .month, .day, .hour, .minute, .second],
                    from: Date(timeIntervalSince1970: cursorMs / 1000.0)
                )
                let trigger = UNCalendarNotificationTrigger(dateMatching: triggerDate, repeats: false)
                let request = UNNotificationRequest(
                    identifier: "\(self.slotPrefix)\(scheduled)",
                    content: content,
                    trigger: trigger
                )
                center.add(request, withCompletionHandler: nil)

                scheduled += 1
                cursorMs = nextTriggerMs
            }
        }
    }

    private func isWithinActiveHours(_ state: TimerState, timestampMs: Double) -> Bool {
        if !state.activeHoursEnabled { return true }
        let startMin = parseMinutes(state.activeStart, fallback: 8 * 60)
        let endMin = parseMinutes(state.activeEnd, fallback: 20 * 60)
        if startMin == endMin { return true }

        let date = Date(timeIntervalSince1970: timestampMs / 1000.0)
        let comps = Calendar.current.dateComponents([.hour, .minute], from: date)
        let currentMin = (comps.hour ?? 0) * 60 + (comps.minute ?? 0)

        if startMin < endMin {
            return currentMin >= startMin && currentMin < endMin
        }
        return currentMin >= startMin || currentMin < endMin
    }

    private func nextActiveStartTimestamp(_ state: TimerState, fromMs: Double) -> Double {
        let startMin = parseMinutes(state.activeStart, fallback: 8 * 60)
        let sh = startMin / 60
        let sm = startMin % 60

        let fromDate = Date(timeIntervalSince1970: fromMs / 1000.0)
        let cal = Calendar.current
        var comps = cal.dateComponents([.year, .month, .day], from: fromDate)
        comps.hour = sh
        comps.minute = sm
        comps.second = 0

        var candidate = cal.date(from: comps) ?? fromDate
        if candidate.timeIntervalSince1970 * 1000.0 <= fromMs {
            if let nextDay = cal.date(byAdding: .day, value: 1, to: fromDate) {
                var nextComps = cal.dateComponents([.year, .month, .day], from: nextDay)
                nextComps.hour = sh
                nextComps.minute = sm
                nextComps.second = 0
                candidate = cal.date(from: nextComps) ?? candidate
            }
        }
        return candidate.timeIntervalSince1970 * 1000.0
    }

    private func quietSpanMs(_ state: TimerState, nextStartMs: Double) -> Double {
        let endMin = parseMinutes(state.activeEnd, fallback: 20 * 60)
        let eh = endMin / 60
        let em = endMin % 60

        let nextDate = Date(timeIntervalSince1970: nextStartMs / 1000.0)
        let cal = Calendar.current
        var comps = cal.dateComponents([.year, .month, .day], from: nextDate)
        comps.hour = eh
        comps.minute = em
        comps.second = 0

        var prevEnd = cal.date(from: comps) ?? nextDate
        if prevEnd.timeIntervalSince1970 * 1000.0 >= nextStartMs {
            if let prevDay = cal.date(byAdding: .day, value: -1, to: nextDate) {
                var prevComps = cal.dateComponents([.year, .month, .day], from: prevDay)
                prevComps.hour = eh
                prevComps.minute = em
                prevComps.second = 0
                prevEnd = cal.date(from: prevComps) ?? prevEnd
            }
        }
        return max(60_000.0, nextStartMs - prevEnd.timeIntervalSince1970 * 1000.0)
    }

    private func parseMinutes(_ timeStr: String, fallback: Int) -> Int {
        let parts = timeStr.split(separator: ":")
        guard parts.count == 2,
              let h = Int(parts[0]),
              let m = Int(parts[1]),
              (0...23).contains(h),
              (0...59).contains(m) else {
            return fallback
        }
        return h * 60 + m
    }
}
