import AVFoundation
import Foundation

final class SoundSynthesizer: NSObject, AVAudioPlayerDelegate {
    static let shared = SoundSynthesizer()
    private static let sampleRate = 44100
    private static let totalDurationSec = 1.4
    private static let expectedWavBytes = 44 + Int(Double(sampleRate) * totalDurationSec) * 2
    private static let allRingtones = ["gentle-chime", "water-drop", "soft-bell", "classic-beep"]

    private var player: AVAudioPlayer?

    private override init() {
        super.init()
    }

    func ensureNotificationSoundsExist() {
        guard let libraryDir = FileManager.default.urls(for: .libraryDirectory, in: .userDomainMask).first else {
            return
        }
        let soundsDir = libraryDir.appendingPathComponent("Sounds", isDirectory: true)
        try? FileManager.default.createDirectory(at: soundsDir, withIntermediateDirectories: true)

        for id in Self.allRingtones {
            let fileURL = soundsDir.appendingPathComponent("\(id).wav")
            if let attrs = try? FileManager.default.attributesOfItem(atPath: fileURL.path),
               let size = attrs[.size] as? Int,
               size == Self.expectedWavBytes {
                continue
            }
            let wav = buildWavData(ringtoneId: id)
            try? wav.write(to: fileURL, options: .atomic)
        }
    }

    func playRingtone(_ ringtoneId: String) {
        let wav = buildWavData(ringtoneId: ringtoneId)
        DispatchQueue.main.async {
            if let existing = self.player {
                existing.stop()
                self.player = nil
            }
            do {
                let session = AVAudioSession.sharedInstance()
                try session.setCategory(.ambient, options: [.mixWithOthers])
                try session.setActive(true)
                let newPlayer = try AVAudioPlayer(data: wav)
                newPlayer.delegate = self
                newPlayer.volume = 1.0
                newPlayer.prepareToPlay()
                newPlayer.play()
                self.player = newPlayer
            } catch {
                // Ignore playback errors on muted simulators
            }
        }
    }

    func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        cleanupPlayer(player)
    }

    func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: Error?) {
        cleanupPlayer(player)
    }

    private func cleanupPlayer(_ finishedPlayer: AVAudioPlayer) {
        DispatchQueue.main.async {
            if self.player === finishedPlayer {
                self.player = nil
                try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            }
        }
    }

    private func buildWavData(ringtoneId: String) -> Data {
        let count = Int(Double(Self.sampleRate) * Self.totalDurationSec)
        var buf = [Double](repeating: 0.0, count: count)

        switch ringtoneId {
        case "water-drop":
            addSweep(&buf, startSec: 0.0, durSec: 0.16, f0: 380.0, f1: 1120.0, peak: 0.78)
            addSweep(&buf, startSec: 0.25, durSec: 0.15, f0: 520.0, f1: 1460.0, peak: 0.65)
            addSweep(&buf, startSec: 0.50, durSec: 0.14, f0: 780.0, f1: 1680.0, peak: 0.55)

        case "soft-bell":
            for offset in [0.0, 0.58] {
                addTone(&buf, startSec: offset, durSec: 0.62, freq: 880.0, peak: 0.62, triangle: false)
                addTone(&buf, startSec: offset, durSec: 0.42, freq: 1760.0, peak: 0.22, triangle: false)
                addTone(&buf, startSec: offset, durSec: 0.28, freq: 2637.0, peak: 0.12, triangle: true)
            }

        case "classic-beep":
            for offset in [0.0, 0.34, 0.68] {
                addTone(&buf, startSec: offset, durSec: 0.13, freq: 880.0, peak: 0.62, triangle: true)
                addTone(&buf, startSec: offset + 0.13, durSec: 0.14, freq: 1174.66, peak: 0.62, triangle: true)
            }

        default:
            let notes = [523.25, 659.25, 783.99, 1046.50]
            for (idx, freq) in notes.enumerated() {
                let dur = (idx == notes.count - 1) ? 0.75 : 0.46
                addTone(&buf, startSec: Double(idx) * 0.14, durSec: dur, freq: freq, peak: 0.58, triangle: false)
            }
        }

        var pcm = Data(capacity: count * 2)
        for sample in buf {
            let clamped = max(-0.98, min(0.98, sample))
            var intSample = Int16(clamped * 32767.0).littleEndian
            withUnsafeBytes(of: &intSample) { pcm.append(contentsOf: $0) }
        }

        return wrapWavHeader(pcmData: pcm, sampleRate: UInt32(Self.sampleRate))
    }

    private func addTone(_ buf: inout [Double], startSec: Double, durSec: Double, freq: Double, peak: Double, triangle: Bool) {
        let startIdx = Int(startSec * Double(Self.sampleRate))
        let len = Int(durSec * Double(Self.sampleRate))
        let attackSamples = max(1, Int(0.018 * Double(Self.sampleRate)))
        let releaseSamples = max(1, Int(0.012 * Double(Self.sampleRate)))

        for i in 0..<len where (startIdx + i) < buf.count {
            let t = Double(i) / Double(Self.sampleRate)
            var env: Double = i < attackSamples
                ? Double(i) / Double(attackSamples)
                : exp(-5.0 * Double(i - attackSamples) / Double(max(1, len - attackSamples)))
            if len - i <= releaseSamples {
                env *= Double(len - i) / Double(releaseSamples)
            }
            let phase = (t * freq).truncatingRemainder(dividingBy: 1.0)
            let wave = triangle
                ? 1.0 - 4.0 * abs((phase - 0.25).rounded() - (phase - 0.25))
                : sin(2.0 * .pi * freq * t)
            buf[startIdx + i] += wave * peak * env
        }
    }

    private func addSweep(_ buf: inout [Double], startSec: Double, durSec: Double, f0: Double, f1: Double, peak: Double) {
        let startIdx = Int(startSec * Double(Self.sampleRate))
        let len = Int(durSec * Double(Self.sampleRate))
        let attackSamples = max(1, Int(0.015 * Double(Self.sampleRate)))
        let releaseSamples = max(1, Int(0.012 * Double(Self.sampleRate)))
        let safeF0 = max(1.0, f0)
        let safeF1 = max(1.0, f1)
        let isFlat = abs(safeF1 - safeF0) < 1e-6
        let k = isFlat ? 0.0 : log(safeF1 / safeF0) / max(0.001, durSec)

        for i in 0..<len where (startIdx + i) < buf.count {
            let t = Double(i) / Double(Self.sampleRate)
            var env: Double = i < attackSamples
                ? Double(i) / Double(attackSamples)
                : exp(-4.5 * Double(i - attackSamples) / Double(max(1, len - attackSamples)))
            if len - i <= releaseSamples {
                env *= Double(len - i) / Double(releaseSamples)
            }
            let phase = isFlat
                ? 2.0 * .pi * safeF0 * t
                : 2.0 * .pi * safeF0 * (exp(k * t) - 1.0) / k
            buf[startIdx + i] += sin(phase) * peak * env
        }
    }

    private func wrapWavHeader(pcmData: Data, sampleRate: UInt32) -> Data {
        var header = Data(capacity: 44 + pcmData.count)
        let dataSize = UInt32(pcmData.count)
        let chunkSize = 36 + dataSize
        let byteRate = sampleRate * 2
        let blockAlign: UInt16 = 2
        let bitsPerSample: UInt16 = 16
        let channels: UInt16 = 1
        let audioFormat: UInt16 = 1
        let subchunk1Size: UInt32 = 16

        header.append(contentsOf: "RIFF".utf8)
        appendLE(&header, chunkSize)
        header.append(contentsOf: "WAVE".utf8)
        header.append(contentsOf: "fmt ".utf8)
        appendLE(&header, subchunk1Size)
        appendLE(&header, audioFormat)
        appendLE(&header, channels)
        appendLE(&header, sampleRate)
        appendLE(&header, byteRate)
        appendLE(&header, blockAlign)
        appendLE(&header, bitsPerSample)
        header.append(contentsOf: "data".utf8)
        appendLE(&header, dataSize)
        header.append(pcmData)
        return header
    }

    private func appendLE<T: FixedWidthInteger>(_ data: inout Data, _ value: T) {
        var le = value.littleEndian
        withUnsafeBytes(of: &le) { data.append(contentsOf: $0) }
    }
}
