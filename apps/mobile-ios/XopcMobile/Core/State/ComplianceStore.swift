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

    func refresh(configuration: GatewayConfiguration) async {
        hydrateCache(for: configuration)
        let scope = cacheKey(for: configuration)
        do {
            if let remote = try await GatewayClient(configuration: configuration).fetchComplianceConfig() {
                guard activeScope == scope else { return }
                config = remote
                loaded = true
                lastError = nil
                writeCache(remote, forKey: scope)
            }
        } catch is CancellationError {
        } catch {
            if activeScope == scope {
                lastError = error.localizedDescription
            }
        }
    }

    func updateProfile(_ profile: String, configuration: GatewayConfiguration) async {
        guard !config.locked, !saving else { return }
        saving = true
        lastError = nil
        defer { saving = false }
        let scope = cacheKey(for: configuration)
        do {
            if let updated = try await GatewayClient(configuration: configuration).patchComplianceConfig(profile: profile) {
                config = updated
                loaded = true
                writeCache(updated, forKey: scope)
            }
        } catch {
            lastError = error.localizedDescription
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
        guard policy.voice.audioOnlyCue != "off" else { return }
        guard UIApplication.shared.applicationState != .active else { return }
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
        } catch {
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
