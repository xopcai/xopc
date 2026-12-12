import SwiftUI

struct AssistantAvatar: View {
    let configuration: GatewayConfiguration
    let agent: AssistantRecord?
    let size: CGFloat
    let active: Bool
    var working = false

    @State private var picture: UIImage?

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
                LoopiIcon(size: size, active: active, compact: size < 32, working: working, interactive: false)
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

struct ConfiguredAgentAvatar: View {
    @Environment(\.locale) private var locale
    let configuration: GatewayConfiguration
    let agent: AgentSummary?
    let size: CGFloat
    let active: Bool
    var working = false
    var resolveUnconfigured = true
    @State private var picture: UIImage?

    var body: some View {
        Group {
            if let picture {
                Image(uiImage: picture).resizable().scaledToFill().frame(width: size, height: size).clipShape(Circle())
                    .modifier(WorkingAvatarPulseModifier(active: active && working))
            } else if agent?.avatar?.hasPrefix("xopc:loopi:") == true {
                LoopiIcon(size: size, active: active, compact: size < 32, working: working, interactive: false)
            } else if let name = agent?.builtInAvatar {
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
            guard let agent, !agent.id.isEmpty, agent.avatar?.hasPrefix("xopc:loopi:") != true, resolveUnconfigured || agent.avatar?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false else { return }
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
