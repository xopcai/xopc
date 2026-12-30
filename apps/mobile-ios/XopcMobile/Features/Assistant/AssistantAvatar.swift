import CryptoKit
import Observation
import SwiftUI

@MainActor
@Observable
final class AssistantAvatarCache {
    static let shared = AssistantAvatarCache()
    nonisolated static let maxAvatarBytes = 512 * 1024

    private(set) var version = 0
    private let memory: NSCache<NSString, UIImage> = {
        let cache = NSCache<NSString, UIImage>()
        cache.countLimit = 96
        return cache
    }()

    private var verifiedTokens: [String: String] = [:]
    private var diskCheckedKeys: Set<String> = []
    private var keyEpochs: [String: Int] = [:]
    private var clearEpoch = 0
    private var inFlight: [String: Task<UIImage?, Never>] = [:]
    private let cacheDirectory: URL?

    init(cacheDirectory: URL? = nil) {
        self.cacheDirectory = cacheDirectory ?? FileManager.default
            .urls(for: .cachesDirectory, in: .userDomainMask)
            .first?
            .appendingPathComponent("agent-avatars", isDirectory: true)
    }

    static func assistantKey(configuration: GatewayConfiguration, agentID: String) -> String {
        "assistant:\(ComposerDraftStore.accountScope(configuration)):\(agentID)"
    }

    static func configuredKey(configuration: GatewayConfiguration, agentID: String, reference: String?) -> String {
        let normalized = reference?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return "configured:\(ComposerDraftStore.accountScope(configuration)):\(agentID):\(normalized)"
    }

    func cachedImage(forKey key: String) -> UIImage? {
        _ = version
        if let image = memory.object(forKey: key as NSString) {
            return image
        }
        guard !diskCheckedKeys.contains(key) else {
            return nil
        }
        diskCheckedKeys.insert(key)
        guard let fileURL = Self.diskFileURL(in: cacheDirectory, forKey: key),
              let data = try? Data(contentsOf: fileURL),
              !data.isEmpty,
              data.count <= Self.maxAvatarBytes,
              let image = UIImage(data: data)
        else {
            return nil
        }
        memory.setObject(image, forKey: key as NSString)
        return image
    }

    func isVerified(forKey key: String, token: String) -> Bool {
        verifiedTokens[key] == token && memory.object(forKey: key as NSString) != nil
    }

    func store(image: UIImage, data: Data?, forKey key: String, verificationToken: String? = nil, bumpVersion: Bool = true) {
        memory.setObject(image, forKey: key as NSString)
        diskCheckedKeys.insert(key)
        if let verificationToken {
            verifiedTokens[key] = verificationToken
        }
        if let data, !data.isEmpty, data.count <= Self.maxAvatarBytes {
            Self.writeDiskData(data, in: cacheDirectory, forKey: key)
        }
        if bumpVersion {
            version &+= 1
        }
    }

    func storeUploadedAssistantAvatar(
        image: UIImage,
        data: Data,
        configuration: GatewayConfiguration,
        agentID: String,
        revision: Int?
    ) {
        guard !agentID.isEmpty else { return }
        let token = revision.map { "rev:\($0)" }
        let assistantKey = Self.assistantKey(configuration: configuration, agentID: agentID)
        let configuredKey = Self.configuredKey(configuration: configuration, agentID: agentID, reference: "xopc:custom")
        for key in [assistantKey, configuredKey] {
            keyEpochs[key, default: 0] &+= 1
            inFlight.removeValue(forKey: key)?.cancel()
        }
        store(image: image, data: data, forKey: assistantKey, verificationToken: token, bumpVersion: false)
        store(image: image, data: data, forKey: configuredKey, verificationToken: "ref:xopc:custom", bumpVersion: false)
        version &+= 1
    }

    func load(
        key: String,
        verificationToken: String,
        fetch: @escaping @Sendable () async throws -> Data?
    ) async -> UIImage? {
        if let existing = inFlight[key] {
            return await existing.value
        }
        let capturedClearEpoch = clearEpoch
        let capturedKeyEpoch = keyEpochs[key] ?? 0
        let directory = cacheDirectory
        let task = Task<UIImage?, Never> { [weak self] in
            let decoded: (UIImage, Data)? = await Task.detached(priority: .userInitiated) {
                guard let data = try? await fetch(),
                      !data.isEmpty,
                      data.count <= Self.maxAvatarBytes,
                      let image = UIImage(data: data)
                else {
                    return nil
                }
                return (image, data)
            }.value
            guard let self, !Task.isCancelled else { return nil }
            guard clearEpoch == capturedClearEpoch, (keyEpochs[key] ?? 0) == capturedKeyEpoch else {
                return cachedImage(forKey: key)
            }
            guard let (image, data) = decoded else { return nil }
            memory.setObject(image, forKey: key as NSString)
            diskCheckedKeys.insert(key)
            verifiedTokens[key] = verificationToken
            version &+= 1
            Task.detached(priority: .utility) {
                Self.writeDiskData(data, in: directory, forKey: key)
            }
            return image
        }
        inFlight[key] = task
        let image = await task.value
        if inFlight[key] == task {
            inFlight.removeValue(forKey: key)
        }
        return image
    }

    func clearAll() {
        clearEpoch &+= 1
        keyEpochs.removeAll()
        memory.removeAllObjects()
        verifiedTokens.removeAll()
        diskCheckedKeys.removeAll()
        for task in inFlight.values {
            task.cancel()
        }
        inFlight.removeAll()
        if let cacheDirectory {
            try? FileManager.default.removeItem(at: cacheDirectory)
        }
        version &+= 1
    }

    private nonisolated static func diskFileURL(in directory: URL?, forKey key: String) -> URL? {
        guard let directory else { return nil }
        let digest = SHA256.hash(data: Data(key.utf8)).map { String(format: "%02x", $0) }.joined()
        return directory.appendingPathComponent(digest + ".img")
    }

    private nonisolated static func writeDiskData(_ data: Data, in directory: URL?, forKey key: String) {
        guard let directory, let fileURL = diskFileURL(in: directory, forKey: key) else { return }
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            try data.write(to: fileURL, options: .atomic)
        } catch {
            // Best-effort disk cache; memory cache remains authoritative.
        }
    }
}

struct AssistantAvatar: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let configuration: GatewayConfiguration
    let agent: AssistantRecord?
    let size: CGFloat
    let active: Bool
    var working = false

    private let cache = AssistantAvatarCache.shared
    @State private var picture: UIImage?
    @State private var loadedKey: String?
    @State private var loadFailed = false

    private var appearanceTint: Color {
        switch agent?.appearance {
        case "loopi-curious":
            mobileTheme.accentSoft
        case "loopi-care":
            mobileTheme.warningFill
        default:
            .clear
        }
    }

    var body: some View {
        let isCustom = agent?.appearance == "custom"
        let cacheKey: String? = if isCustom, let agent, !agent.agentId.isEmpty {
            AssistantAvatarCache.assistantKey(configuration: configuration, agentID: agent.agentId)
        } else {
            nil
        }
        let resolvedPicture: UIImage? = if let cacheKey {
            cache.cachedImage(forKey: cacheKey) ?? (loadedKey == cacheKey ? picture : nil)
        } else {
            nil
        }
        let awaitingCustomImage = isCustom && cacheKey != nil && resolvedPicture == nil && !(loadFailed && loadedKey == cacheKey)

        Group {
            if let resolvedPicture, isCustom {
                Image(uiImage: resolvedPicture)
                    .resizable()
                    .scaledToFill()
                    .frame(width: size, height: size)
                    .clipShape(Circle())
                    .modifier(WorkingAvatarPulseModifier(active: active && working))
            } else if awaitingCustomImage {
                Circle()
                    .fill(mobileTheme.panel)
                    .frame(width: size, height: size)
            } else {
                ZStack {
                    Circle().fill(appearanceTint)
                    LoopiIcon(size: size, active: active, compact: size < 32, working: working, interactive: false)
                }
                .frame(width: size, height: size)
                .clipShape(Circle())
            }
        }
        .task(id: AvatarLoadKey(configuration: configuration, agentID: agent?.agentId, appearance: agent?.appearance, revision: agent?.revision)) {
            guard isCustom,
                  let agent,
                  let cacheKey,
                  let encodedID = agent.agentId.addingPercentEncoding(
                      withAllowedCharacters: CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~")
                  )
            else {
                picture = nil
                loadedKey = nil
                loadFailed = false
                return
            }

            let verificationToken = "rev:\(agent.revision ?? -1)"
            if let cached = cache.cachedImage(forKey: cacheKey) {
                picture = cached
                loadedKey = cacheKey
                loadFailed = false
                if cache.isVerified(forKey: cacheKey, token: verificationToken) {
                    return
                }
            } else if loadedKey != cacheKey {
                picture = nil
                loadedKey = cacheKey
                loadFailed = false
            }

            let clientConfiguration = configuration
            let loaded = await cache.load(key: cacheKey, verificationToken: verificationToken) {
                try await GatewayClient(configuration: clientConfiguration)
                    .requestData(path: "/api/agents/\(encodedID)/avatar")
            }
            guard !Task.isCancelled else { return }
            if let loaded {
                picture = loaded
                loadedKey = cacheKey
                loadFailed = false
            } else if cache.cachedImage(forKey: cacheKey) == nil {
                loadedKey = cacheKey
                loadFailed = true
            }
        }
    }
}

private struct AvatarLoadKey: Hashable {
    let configuration: GatewayConfiguration
    let agentID: String?
    let appearance: String?
    let revision: Int?
}

private enum StarterAvatarActivity { case idle, working, waiting, delivered }

private struct StarterMotionAvatar: View {
    let atlas: String
    let size: CGFloat
    let activity: StarterAvatarActivity
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @State private var frame = 0
    @State private var previous: StarterAvatarActivity?

    private struct Playback: Equatable {
        let activity: StarterAvatarActivity
        let enabled: Bool
    }

    var body: some View {
        let playback = Playback(activity: activity, enabled: !reduceMotion && scenePhase == .active)
        Image(atlas).resizable()
            .frame(width: size * 4, height: size * 4)
            .offset(x: -size * CGFloat(frame % 4), y: -size * CGFloat(frame / 4))
            .frame(width: size, height: size, alignment: .topLeading)
            .clipped()
            .task(id: playback) {
                let completed = previous == .working && activity == .delivered
                previous = activity
                frame = activity == .waiting ? 3 : activity == .working ? 4 : 0
                guard playback.enabled, activity != .waiting else { return }
                do {
                    if activity == .working {
                        while !Task.isCancelled {
                            for step in 4 ... 11 {
                                frame = step; try await Task.sleep(for: .milliseconds(170))
                            }
                        }
                    } else {
                        if completed {
                            for step in 12 ... 15 {
                                frame = step; try await Task.sleep(for: .milliseconds(145))
                            }
                        }
                        while !Task.isCancelled {
                            frame = 0
                            try await Task.sleep(for: .milliseconds(3600))
                            for step in [1, 2, 1] {
                                frame = step; try await Task.sleep(for: .milliseconds(75))
                            }
                        }
                    }
                } catch { /* The view or playback state changed. */ }
            }
    }
}

struct ConfiguredAgentAvatar: View {
    @Environment(\.locale) private var locale
    @Environment(\.mobileTheme) private var mobileTheme
    let configuration: GatewayConfiguration
    let agent: AgentSummary?
    let size: CGFloat
    let active: Bool
    var working = false
    var waiting = false
    var delivered = false
    var resolveUnconfigured = true
    private let cache = AssistantAvatarCache.shared
    @State private var picture: UIImage?
    @State private var loadedKey: String?
    @State private var loadFailed = false

    private var runtimeAsset: String? {
        switch agent?.avatar?.trimmingCharacters(in: .whitespacesAndNewlines) {
        case "xopc:runtime:codex": "agent-runtime-codex"
        case "xopc:runtime:agy": "agent-runtime-agy"
        case "xopc:runtime:claude": "agent-runtime-claude"
        default: nil
        }
    }

    private var motionAtlas: String? {
        if let runtimeAsset {
            return runtimeAsset + "-motion"
        }
        guard let agent, agent.id != "task-router", let name = agent.builtInAvatar,
              (agent.avatar ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        return name + "-motion"
    }

    var body: some View {
        let trimmedReference = agent?.avatar?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let isExplicitCustom = trimmedReference == "xopc:custom" || URL(string: trimmedReference)?.scheme == "https"
        let canFetchRemote = motionAtlas == nil
            && agent != nil
            && !(agent?.id.isEmpty ?? true)
            && agent?.avatar?.hasPrefix("xopc:loopi:") != true
            && (resolveUnconfigured || !trimmedReference.isEmpty)
        let cacheKey = canFetchRemote ? agent.map {
            AssistantAvatarCache.configuredKey(configuration: configuration, agentID: $0.id, reference: trimmedReference)
        } : nil
        let resolvedPicture: UIImage? = if let cacheKey {
            cache.cachedImage(forKey: cacheKey) ?? (loadedKey == cacheKey ? picture : nil)
        } else {
            nil
        }
        let awaitingCustomImage = isExplicitCustom && cacheKey != nil && resolvedPicture == nil && !(loadFailed && loadedKey == cacheKey)

        Group {
            if let motionAtlas, active {
                StarterMotionAvatar(atlas: motionAtlas, size: size,
                                    activity: waiting ? .waiting : working ? .working : delivered ? .delivered : .idle)
                    .id(motionAtlas)
            } else if let resolvedPicture, motionAtlas == nil {
                Image(uiImage: resolvedPicture).resizable().scaledToFill().frame(width: size, height: size).clipShape(Circle())
                    .modifier(WorkingAvatarPulseModifier(active: active && working))
            } else if awaitingCustomImage {
                Circle().fill(mobileTheme.panel).frame(width: size, height: size)
            } else if agent?.avatar?.hasPrefix("xopc:loopi:") == true {
                LoopiIcon(size: size, active: active, compact: size < 32, working: working, interactive: false)
            } else if let name = runtimeAsset ?? agent?.builtInAvatar {
                Image(name).resizable().scaledToFit().frame(width: size, height: size).clipShape(Circle())
                    .modifier(WorkingAvatarPulseModifier(active: active && working))
            } else if agent != nil {
                Text(verbatim: (agent?.localizedName(locale).uppercased().first).map(String.init) ?? "?")
                    .font(size <= 24 ? .caption2.weight(.medium) : .body)
                    .lineLimit(1)
                    .frame(width: size, height: size).background(Color.accentColor.opacity(0.12), in: Circle())
                    .modifier(WorkingAvatarPulseModifier(active: active && working))
            } else {
                LoopiIcon(size: size, active: active, compact: size < 32, working: working, interactive: false)
            }
        }
        .accessibilityHidden(true)
        .task(id: ConfiguredAvatarKey(configuration: configuration, agentID: agent?.id, reference: agent?.avatar)) {
            guard canFetchRemote, let agent, let cacheKey else {
                picture = nil; loadedKey = nil; loadFailed = false
                return
            }
            let verificationToken = "ref:\(trimmedReference)"
            if let cached = cache.cachedImage(forKey: cacheKey) {
                picture = cached
                loadedKey = cacheKey
                loadFailed = false
                if cache.isVerified(forKey: cacheKey, token: verificationToken) {
                    return
                }
            } else if loadedKey != cacheKey {
                picture = nil
                loadedKey = cacheKey
                loadFailed = false
            }
            let clientConfiguration = configuration
            let agentID = agent.id
            let reference = agent.avatar
            let loaded = await cache.load(key: cacheKey, verificationToken: verificationToken) {
                if let reference, let url = URL(string: reference), url.scheme == "https" {
                    var request = URLRequest(url: url)
                    request.timeoutInterval = 12
                    let (bytes, response) = try await URLSession.shared.data(for: request)
                    guard (response as? HTTPURLResponse)?.statusCode == 200 else { return nil }
                    return bytes
                }
                let id = agentID.addingPercentEncoding(withAllowedCharacters: CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~")) ?? ""
                return try await GatewayClient(configuration: clientConfiguration).requestData(
                    path: "/api/agents/\(id)/avatar", queryItems: [URLQueryItem(name: "resolve", value: "1")]
                )
            }
            guard !Task.isCancelled else { return }
            if let loaded {
                picture = loaded; loadedKey = cacheKey; loadFailed = false
            } else if cache.cachedImage(forKey: cacheKey) == nil {
                loadedKey = cacheKey; loadFailed = true
            }
        }
    }
}

private struct ConfiguredAvatarKey: Hashable {
    let configuration: GatewayConfiguration
    let agentID: String?
    let reference: String?
}

private struct WorkingAvatarPulseModifier: ViewModifier {
    let active: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @State private var pulsing = false

    private var shouldAnimate: Bool {
        active && !reduceMotion && scenePhase == .active
    }

    func body(content: Content) -> some View {
        content
            .scaleEffect(shouldAnimate && pulsing ? 1.06 : 0.96)
            .opacity(shouldAnimate && pulsing ? 1.0 : 0.86)
            .animation(shouldAnimate ? .easeInOut(duration: 1.1).repeatForever(autoreverses: true) : nil, value: pulsing)
            .onChange(of: shouldAnimate, initial: true) { _, enabled in
                pulsing = enabled
            }
    }
}
