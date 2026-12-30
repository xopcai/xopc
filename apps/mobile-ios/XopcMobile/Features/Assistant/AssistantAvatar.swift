import SwiftUI

struct AssistantAvatar: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let configuration: GatewayConfiguration
    let agent: AssistantRecord?
    let size: CGFloat
    let active: Bool
    var working = false

    @State private var picture: UIImage?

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
        Group {
            if let picture, agent?.appearance == "custom" {
                Image(uiImage: picture)
                    .resizable()
                    .scaledToFill()
                    .frame(width: size, height: size)
                    .clipShape(Circle())
                    .modifier(WorkingAvatarPulseModifier(active: active && working))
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
            picture = nil
            guard let agent, agent.appearance == "custom", !agent.agentId.isEmpty, let encodedID = agent.agentId.addingPercentEncoding(
                withAllowedCharacters: CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~")
            ) else { return }
            do {
                let data = try await GatewayClient(configuration: configuration)
                    .requestData(path: "/api/agents/\(encodedID)/avatar")
                guard !Task.isCancelled, !data.isEmpty, data.count <= 512 * 1024 else { return }
                picture = UIImage(data: data)
            } catch {
                // The built-in avatar remains available if a custom image cannot load.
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
    let configuration: GatewayConfiguration
    let agent: AgentSummary?
    let size: CGFloat
    let active: Bool
    var working = false
    var waiting = false
    var delivered = false
    var resolveUnconfigured = true
    @State private var picture: UIImage?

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
        Group {
            if let motionAtlas, active {
                StarterMotionAvatar(atlas: motionAtlas, size: size,
                                    activity: waiting ? .waiting : working ? .working : delivered ? .delivered : .idle)
                    .id(motionAtlas)
            } else if let picture, motionAtlas == nil {
                Image(uiImage: picture).resizable().scaledToFill().frame(width: size, height: size).clipShape(Circle())
                    .modifier(WorkingAvatarPulseModifier(active: active && working))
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
            picture = nil
            guard motionAtlas == nil,
                  let agent,
                  !agent.id.isEmpty,
                  agent.avatar?.hasPrefix("xopc:loopi:") != true,
                  resolveUnconfigured || agent.avatar?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
            else { return }
            do {
                let data: Data
                if let reference = agent.avatar, let url = URL(string: reference), url.scheme == "https" {
                    var request = URLRequest(url: url)
                    request.timeoutInterval = 12
                    let (bytes, response) = try await URLSession.shared.data(for: request)
                    guard (response as? HTTPURLResponse)?.statusCode == 200 else { return }
                    data = bytes
                } else {
                    let id = agent.id.addingPercentEncoding(withAllowedCharacters: CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~")) ?? ""
                    data = try await GatewayClient(configuration: configuration).requestData(
                        path: "/api/agents/\(id)/avatar", queryItems: [URLQueryItem(name: "resolve", value: "1")]
                    )
                }
                guard !Task.isCancelled, !data.isEmpty, data.count <= 512 * 1024 else { return }
                picture = UIImage(data: data)
            } catch { /* Preserve the agent identity while the picture is unavailable. */ }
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
