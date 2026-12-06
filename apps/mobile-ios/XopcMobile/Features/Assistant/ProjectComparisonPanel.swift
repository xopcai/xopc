import A2UICore
import A2UISwiftUI
import BasicCatalogSwiftUI
import Foundation
import OrderedJSON
import SwiftUI

private struct ChatA2UIButtonStyle: A2UIButtonStyle {
    @Environment(\.mobileTheme) private var theme

    func makeBody(configuration: Configuration) -> some View {
        let shape = RoundedRectangle(cornerRadius: theme.corner(MobileDesignTokens.radiusSm))
        let primary = configuration.variant == .primary
        let borderless = configuration.variant == .borderless
        configuration.label
            .font(.subheadline.weight(.semibold))
            .padding(.horizontal, 14)
            .frame(minHeight: 44)
            .foregroundStyle(primary ? theme.onAction : borderless ? theme.actionFg : theme.foreground)
            .background(primary ? theme.action : borderless ? .clear : theme.input, in: shape)
            .opacity(configuration.isDisabled ? 0.5 : configuration.isPressed ? 0.78 : 1)
    }
}

private struct ChatA2UICardStyle: A2UICardStyle {
    @Environment(\.mobileTheme) private var theme

    func makeBody(configuration: Configuration) -> some View {
        configuration.content
            .padding(14)
            .background(theme.grouped, in: .rect(cornerRadius: theme.corner(MobileDesignTokens.radiusMd)))
    }
}

private struct ThemedChatA2UISurface: ViewModifier {
    @Environment(\.mobileTheme) private var theme

    func body(content: Content) -> some View {
        content
            .a2uiButtonStyle(ChatA2UIButtonStyle())
            .a2uiCardStyle(ChatA2UICardStyle())
            .tint(theme.action)
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(theme.card, in: .rect(cornerRadius: theme.corner(MobileDesignTokens.radiusLg)))
    }
}

private struct ComparisonActionResponse: Decodable {
    let messages: [JSONValue]
}

private extension ChatProjectComparison {
    var protocolVersion: A2UIProtocolVersion {
        messagesV1 == nil ? .v09 : .v10
    }

    var renderKey: String {
        "\(protocolVersion.rawValue):\(surfaceId)"
    }
}

@MainActor
@Observable
private final class ComparisonRenderer {
    private static var patches = [String: [String: JSONValue]]()
    private static var order = [String]()

    let catalog: Catalog<ComponentImplementation>
    let processor: MessageProcessor
    private let surfaceId: String
    private let protocolVersion: A2UIProtocolVersion
    private let cacheKey: String
    private let gateway: GatewayClient
    private(set) var failed = false
    private var pending = false

    init(_ comparison: ChatProjectComparison, configuration: GatewayConfiguration) {
        surfaceId = comparison.surfaceId
        protocolVersion = comparison.protocolVersion
        cacheKey = comparison.renderKey
        gateway = GatewayClient(configuration: configuration)
        catalog = BasicCatalogImplementation.makeCatalog(version: protocolVersion)
        processor = MessageProcessor(catalog: catalog)
        processor.outboundListener = { [weak self] message in
            Task { @MainActor [weak self] in await self?.receive(message) }
        }
        do {
            for message in comparison.messagesV1 ?? comparison.messages {
                try processor.processMessages(message)
            }
            for message in Self.patches[cacheKey]?.values ?? [:].values {
                try processor.processMessages(message)
            }
        } catch {
            failed = true
        }
    }

    private func receive(_ message: RendererToAgentMessage) async {
        if case .error = message {
            failed = true
        }
        guard case let .action(action) = message, action.version == protocolVersion,
              action.name == "inspectProject", action.surfaceID == surfaceId, !pending else { return }
        failed = false
        pending = true
        defer { pending = false }
        do {
            let response: ComparisonActionResponse = try await gateway.request(
                path: "/api/project-comparison/action", method: "POST", body: JSONEncoder().encode(message)
            )
            guard response.messages.count == 2 else { throw GatewayClientError.invalidResponse }
            let paths = try response.messages.map { packet in
                guard case let .object(fields) = packet, fields["version"] == .string(protocolVersion.rawValue),
                      case let .object(update) = fields["updateDataModel"], update["surfaceId"] == .string(surfaceId),
                      case let .string(path) = update["path"],
                      path.range(of: #"^/(selection|project_[0-3]/status)$"#, options: .regularExpression) != nil
                else { throw GatewayClientError.invalidResponse }
                return path
            }
            for packet in response.messages {
                try processor.processMessages(packet)
            }
            for (path, packet) in zip(paths, response.messages) {
                Self.patches[cacheKey, default: [:]][path] = packet
            }
            Self.order.removeAll { $0 == cacheKey }
            Self.order.append(cacheKey)
            if Self.order.count > 100 {
                Self.patches.removeValue(forKey: Self.order.removeFirst())
            }
        } catch {
            failed = true
        }
    }
}

struct ProjectComparisonPanel: View {
    let comparison: ChatProjectComparison
    let configuration: GatewayConfiguration
    @State private var renderer: ComparisonRenderer?

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let renderer {
                ComparisonSurface(surfaceId: comparison.surfaceId, renderer: renderer, surfaces: renderer.processor.surfaceGroupModel)
                if renderer.failed {
                    Text("无法更新项目对比，请重试。").font(.caption).foregroundStyle(.secondary)
                }
            }
        }
        .modifier(ThemedChatA2UISurface())
        .accessibilityIdentifier("project-comparison-\(comparison.surfaceId)")
        .task(id: comparison.renderKey) {
            renderer = ComparisonRenderer(comparison, configuration: configuration)
        }
    }
}

private struct ComparisonSurface: View {
    let surfaceId: String
    let renderer: ComparisonRenderer
    @ObservedObject var surfaces: SurfaceGroupModel

    var body: some View {
        if let surface = surfaces.surfacesMap[surfaceId] {
            A2UISwiftUI.Surface(viewModel: surface, catalog: renderer.catalog)
        }
    }
}

private struct ChatA2uiSnapshot: Decodable {
    let surfaceId: String
    let kind: String?
    let revision: Int
    let status: String
    let spec: [JSONValue]?
    let dataPatches: [JSONValue]?
    let messagesV09: [JSONValue]?
}

private struct ChatA2uiSnapshotResponse: Decodable {
    let surface: ChatA2uiSnapshot
}

private struct ChatA2uiActionResponse: Decodable {
    let surfaceId: String
    let revision: Int
    let status: String
}

@MainActor
@Observable
private final class ChatA2uiRenderer {
    private(set) var catalog: Catalog<ComponentImplementation>
    private(set) var processor: MessageProcessor
    private(set) var renderFailed = false
    private(set) var actionFailed = false
    private(set) var status = "active"
    private(set) var actionRevision = 0
    private var revision = 0
    private var packets: [JSONValue] = []
    private var protocolVersion: A2UIProtocolVersion = .v10
    private var pending = false
    private let gateway: GatewayClient
    private let id: String
    private var path: String {
        "/api/ui-surfaces/\(id)"
    }

    init(id: String, configuration: GatewayConfiguration) {
        self.id = id
        gateway = GatewayClient(configuration: configuration)
        let initialCatalog = BasicCatalogImplementation.makeCatalog(version: .v10)
        catalog = initialCatalog
        processor = MessageProcessor(catalog: initialCatalog)
    }

    func restore(_ surface: ChatA2uiSurface) async {
        let requestedRevision = max(surface.revision ?? 0, actionRevision)
        if let status = surface.status, (surface.revision ?? 0) >= revision {
            self.status = status
        }
        if packets.isEmpty {
            if let messages = surface.messagesV1, !messages.isEmpty {
                render(messages, version: .v10)
            }
            if packets.isEmpty || renderFailed, let messages = surface.messagesV09, !messages.isEmpty {
                render(messages, version: .v09)
            }
        }
        do {
            let snapshotPath = protocolVersion == .v09 ? path + "?version=v0.9" : path
            let response: ChatA2uiSnapshotResponse = try await gateway.request(path: snapshotPath)
            let saved = response.surface
            guard !Task.isCancelled, saved.surfaceId == id, saved.kind == "a2ui_surface" || saved.messagesV09 != nil,
                  saved.revision >= max(requestedRevision, revision) else { return }
            revision = saved.revision
            status = saved.status
            if let messages = saved.messagesV09 {
                render(messages, version: .v09)
            } else if let spec = saved.spec {
                render(spec + (saved.dataPatches ?? []), version: .v10)
                if renderFailed {
                    let response: ChatA2uiSnapshotResponse = try await gateway.request(path: path + "?version=v0.9")
                    let native = response.surface
                    guard !Task.isCancelled, native.surfaceId == id, native.revision >= revision,
                          let messages = native.messagesV09 else { return }
                    revision = native.revision
                    status = native.status
                    render(messages, version: .v09)
                }
            }
        } catch {
            // The inline delivery is still available when reconciliation fails.
        }
    }

    private func render(_ messages: [JSONValue], version: A2UIProtocolVersion) {
        guard messages != packets || version != protocolVersion else { return }
        packets = messages
        if version != protocolVersion {
            protocolVersion = version
            catalog = BasicCatalogImplementation.makeCatalog(version: version)
        }
        let next = MessageProcessor(catalog: catalog)
        renderFailed = false
        next.outboundListener = { [weak self, weak next] message in
            Task { @MainActor [weak self, weak next] in
                guard let self, let next, processor === next else { return }
                await receive(message)
            }
        }
        do {
            for message in messages {
                try next.processMessages(message)
            }
        } catch {
            renderFailed = true
        }
        processor = next
    }

    private func receive(_ message: RendererToAgentMessage) async {
        if case .error = message {
            renderFailed = true
        }
        guard case let .action(action) = message, action.version == protocolVersion,
              action.surfaceID == id, status == "active", !pending else { return }
        pending = true
        actionFailed = false
        defer { pending = false }
        do {
            let response: ChatA2uiActionResponse = try await gateway.request(
                path: path + "/actions", method: "POST", body: JSONEncoder().encode(message)
            )
            guard response.surfaceId == id else { throw GatewayClientError.invalidResponse }
            status = response.status
            actionRevision = response.revision
        } catch {
            actionFailed = true
        }
    }
}

struct ChatA2uiPanel: View {
    private struct RequestKey: Equatable {
        let surface: ChatA2uiSurface
        let actionRevision: Int
    }

    let surface: ChatA2uiSurface
    let configuration: GatewayConfiguration
    @State private var renderer: ChatA2uiRenderer?

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let renderer {
                ChatA2uiSurfaceContent(surface: surface, renderer: renderer, surfaces: renderer.processor.surfaceGroupModel)
                if renderer.actionFailed {
                    Text("无法提交卡片操作，请重试。").font(.caption).foregroundStyle(.secondary)
                }
            }
        }
        .modifier(ThemedChatA2UISurface())
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("chat-a2ui-\(surface.id)")
        .task(id: RequestKey(surface: surface, actionRevision: renderer?.actionRevision ?? 0)) {
            if renderer == nil {
                renderer = ChatA2uiRenderer(id: surface.id, configuration: configuration)
            }
            await renderer?.restore(surface)
        }
    }
}

private struct ChatA2uiSurfaceContent: View {
    let surface: ChatA2uiSurface
    let renderer: ChatA2uiRenderer
    @ObservedObject var surfaces: SurfaceGroupModel

    var body: some View {
        if renderer.status != "closed", !renderer.renderFailed, let model = surfaces.surfacesMap[surface.id] {
            A2UISwiftUI.Surface(viewModel: model, catalog: renderer.catalog)
                .disabled(renderer.status != "active")
        } else if let fallback = surface.fallbackMarkdown, !fallback.isEmpty {
            Text(fallback).foregroundStyle(.secondary)
        }
    }
}
