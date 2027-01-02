import AVFAudio
import Foundation
import UIKit

@MainActor
@Observable
final class ComplianceStore {
    static let shared = ComplianceStore()

    private(set) var config: ComplianceConfigState = .default
    private(set) var loaded = false
    private(set) var saving = false
    private(set) var readOnly = false
    private(set) var permissionDetail: String?
    private(set) var playingCue = false
    private(set) var lastError: String?

    private var activeScope: String?
    private let defaults: UserDefaults
    private var cuePlayer: AVAudioPlayer?

    var policy: CompliancePolicySnapshot {
        config.effective
    }

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    func hydrateCache(for configuration: GatewayConfiguration) {
        let scope = cacheKey(for: configuration)
        guard activeScope != scope else { return }
        activeScope = scope
        if let cached = readCache(forKey: scope) {
            config = cached
            loaded = true
        } else {
            config = .default
            loaded = false
        }
    }

    static func isForbiddenError(_ error: Error) -> Bool {
        if case .http(statusCode: 403, _) = error as? GatewayClientError {
            return true
        }
        let desc = error.localizedDescription.lowercased()
        return desc.contains("403") || desc.contains("gateway.admin") || desc.contains("forbidden")
    }

    func refresh(configuration: GatewayConfiguration) async {
        hydrateCache(for: configuration)
        let scope = cacheKey(for: configuration)
        do {
            if let remote = try await GatewayClient(configuration: configuration).fetchComplianceConfig() {
                guard activeScope == scope else { return }
                config = remote
                loaded = true
                readOnly = false
                permissionDetail = nil
                lastError = nil
                writeCache(remote, forKey: scope)
            }
        } catch is CancellationError {
        } catch {
            if activeScope == scope {
                if Self.isForbiddenError(error) {
                    readOnly = true
                    permissionDetail = error.localizedDescription
                    lastError = nil
                } else {
                    lastError = error.localizedDescription
                }
            }
        }
    }

    func updateProfile(_ profile: String, configuration: GatewayConfiguration) async {
        guard !config.locked, !readOnly, !saving else { return }
        saving = true
        lastError = nil
        defer { saving = false }
        let scope = cacheKey(for: configuration)
        do {
            if let updated = try await GatewayClient(configuration: configuration).patchComplianceConfig(profile: profile) {
                config = updated
                loaded = true
                readOnly = false
                permissionDetail = nil
                writeCache(updated, forKey: scope)
            }
        } catch {
            if Self.isForbiddenError(error) {
                readOnly = true
                permissionDetail = error.localizedDescription
                lastError = nil
            } else {
                lastError = error.localizedDescription
            }
        }
    }

    func playAudioCuePreview() {
        let wav = AigcAudioCueSynth.buildMorseAiWav(
            frequencyHz: policy.voice.audioCueFrequencyHz,
            unitMs: policy.voice.audioCueUnitMs,
            relativeDb: policy.voice.audioCueRelativeDb
        )
        playWavData(wav)
    }

    func playLockscreenAudioCueIfNeeded() {
        guard policy.voice.audioOnlyCue != "off", UIApplication.shared.applicationState != .active else { return }
        playAudioCuePreview()
    }

    private func playWavData(_ wav: Data) {
        do {
            try AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio, options: [.mixWithOthers])
            try AVAudioSession.sharedInstance().setActive(true)
            let player = try AVAudioPlayer(data: wav)
            player.prepareToPlay()
            player.play()
            cuePlayer = player
            playingCue = true
            let durationNs = UInt64(max(0.4, player.duration + 0.12) * 1_000_000_000)
            Task { @MainActor [weak self] in
                try? await Task.sleep(nanoseconds: durationNs)
                if self?.cuePlayer === player {
                    self?.playingCue = false
                }
            }
        } catch {
            playingCue = false
            // Audio cue playback is best-effort and must never interrupt voice UX.
        }
    }

    private func cacheKey(for configuration: GatewayConfiguration) -> String {
        let identity = configuration.localIdentity ?? configuration.baseURL.absoluteString
        return "xopc.compliance.v1.\(identity)"
    }

    private func readCache(forKey key: String) -> ComplianceConfigState? {
        guard let data = defaults.data(forKey: key) else { return nil }
        return try? JSONDecoder().decode(ComplianceConfigState.self, from: data)
    }

    private func writeCache(_ value: ComplianceConfigState, forKey key: String) {
        guard let data = try? JSONEncoder().encode(value) else { return }
        defaults.set(data, forKey: key)
    }
}
