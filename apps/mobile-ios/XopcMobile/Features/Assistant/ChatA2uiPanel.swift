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

@MainActor
@Observable
final class ChatA2uiRenderer {
    private(set) var catalog: Catalog<ComponentImplementation>
    private(set) var processor: MessageProcessor
    private(set) var renderFailed = false
    private(set) var actionFailed = false
    private(set) var title: String?
    private(set) var preferredDisplayMode: String?
    private(set) var status = "active"
    private(set) var closeReason: String?
    private(set) var fallbackMarkdown: String?
    private(set) var lastSubmission: ChatA2uiSubmissionReceipt?
    private(set) var actionRevision = 0
    private(set) var revision = 0
    private(set) var isSubmitting = false
    private var packets: [JSONValue] = []
    private var protocolVersion: A2UIProtocolVersion = .v10
    private let gateway: GatewayClient
    let id: String
    let configuration: GatewayConfiguration

    init(id: String, configuration: GatewayConfiguration, session: URLSession = .shared) {
        self.id = id
        self.configuration = configuration
        gateway = GatewayClient(configuration: configuration, session: session)
        let initialCatalog = BasicCatalogImplementation.makeCatalog(version: .v10)
        catalog = initialCatalog
        processor = MessageProcessor(catalog: initialCatalog)
    }

    func applyInline(_ surface: ChatA2uiSurface) {
        applySurfaceMetadata(
            title: surface.title,
            preferredDisplayMode: surface.preferredDisplayMode,
            fallbackMarkdown: surface.fallbackMarkdown
        )
        let incomingRevision = surface.revision ?? 0
        if incomingRevision >= revision {
            if let explicitRevision = surface.revision {
                revision = max(revision, explicitRevision)
            }
            if let incomingStatus = surface.status {
                status = incomingStatus
            }
            closeReason = status == "active" ? nil : (surface.closeReason ?? closeReason)
            lastSubmission = surface.lastSubmission ?? lastSubmission
        }
        renderInitialPackets(messagesV1: surface.messagesV1, messagesV09: surface.messagesV09)
    }

    private func applySurfaceMetadata(title incomingTitle: String?, preferredDisplayMode mode: String?, fallbackMarkdown fallback: String?) {
        if let trimmed = incomingTitle?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty { title = trimmed }
        if let mode, !mode.isEmpty { preferredDisplayMode = mode }
        if let fallback, !fallback.isEmpty { fallbackMarkdown = fallback }
    }

    private func renderInitialPackets(messagesV1: [JSONValue]?, messagesV09: [JSONValue]?) {
        guard packets.isEmpty else { return }
        if let messagesV1, !messagesV1.isEmpty { render(messagesV1, version: .v10) }
        if packets.isEmpty || renderFailed, let messagesV09, !messagesV09.isEmpty { render(messagesV09, version: .v09) }
    }

    @discardableResult
    func applySnapshot(_ saved: ChatA2uiSnapshot, minimumRevision: Int = 0) -> Bool {
        guard saved.surfaceId == id,
              saved.kind == "a2ui_surface" || saved.messagesV09 != nil,
              saved.revision >= max(minimumRevision, revision)
        else {
            return false
        }
        revision = saved.revision
        status = saved.status
        closeReason = saved.status == "active" ? nil : saved.closeReason
        applySurfaceMetadata(
            title: saved.title,
            preferredDisplayMode: saved.preferredDisplayMode,
            fallbackMarkdown: saved.fallbackMarkdown
        )
        if let submission = saved.lastSubmission { lastSubmission = submission }
        if let messages = saved.messagesV09 {
            render(messages, version: .v09)
        } else if let spec = saved.spec {
            render(spec + (saved.dataPatches ?? []), version: .v10)
        }
        return true
    }

    func applyActionResponse(_ response: ChatA2uiActionResponse) {
        guard response.surfaceId == id, response.revision >= revision else { return }
        status = response.status
        closeReason = response.status == "active" ? nil : response.closeReason
        if let submission = response.lastSubmission {
            lastSubmission = submission
        }
        actionRevision = max(actionRevision, response.revision)
        revision = max(revision, response.revision)
    }

    func restore(_ surface: ChatA2uiSurface) async {
        let requestedRevision = max(surface.revision ?? 0, actionRevision)
        applyInline(surface)
        do {
            let encodedID = try gateway.pathSegment(id)
            let surfacePath = "/api/ui-surfaces/\(encodedID)"
            let queryItems = protocolVersion == .v09 ? [URLQueryItem(name: "version", value: "v0.9")] : []
            let response: ChatA2uiSnapshotResponse = try await gateway.request(path: surfacePath, queryItems: queryItems)
            guard !Task.isCancelled else { return }
            let applied = applySnapshot(response.surface, minimumRevision: requestedRevision)
            if applied, renderFailed, response.surface.messagesV09 == nil {
                let fallback: ChatA2uiSnapshotResponse = try await gateway.request(
                    path: surfacePath, queryItems: [URLQueryItem(name: "version", value: "v0.9")]
                )
                guard !Task.isCancelled else { return }
                _ = applySnapshot(fallback.surface, minimumRevision: revision)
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
              action.surfaceID == id else { return }
        guard let body = try? JSONEncoder().encode(message) else {
            actionFailed = true
            return
        }
        await submitEncodedAction(body)
    }

    func submitEncodedAction(_ body: Data) async {
        guard status == "active", !isSubmitting else { return }
        isSubmitting = true
        actionFailed = false
        defer { isSubmitting = false }
        do {
            let encodedID = try gateway.pathSegment(id)
            let (statusCode, data) = try await gateway.requestHTTPStatus(
                path: "/api/ui-surfaces/\(encodedID)/actions",
                method: "POST",
                body: body
            )
            guard !Task.isCancelled else { return }
            if (200 ..< 300).contains(statusCode) {
                let response = try JSONDecoder().decode(ChatA2uiActionResponse.self, from: data)
                guard response.surfaceId == id else { throw GatewayClientError.invalidResponse }
                applyActionResponse(response)
                return
            }
            if statusCode == 409,
               let payload = try? JSONDecoder().decode(ChatA2uiActionErrorPayload.self, from: data),
               payload.code == "SURFACE_LOCKED"
            {
                let reconciled = await reconcileLockedSurface(encodedID: encodedID)
                if !reconciled || status == "active" {
                    status = "closed"
                }
                return
            }
            actionFailed = true
        } catch is CancellationError {
            return
        } catch {
            guard !Task.isCancelled else { return }
            actionFailed = true
        }
    }

    private func reconcileLockedSurface(encodedID: String) async -> Bool {
        let queryItems = protocolVersion == .v09 ? [URLQueryItem(name: "version", value: "v0.9")] : []
        guard let response: ChatA2uiSnapshotResponse = try? await gateway.request(
            path: "/api/ui-surfaces/\(encodedID)",
            queryItems: queryItems
        ) else {
            return false
        }
        return applySnapshot(response.surface, minimumRevision: revision)
    }
}

struct ChatA2uiPanel: View {
    private struct RequestKey: Equatable {
        let surface: ChatA2uiSurface
        let actionRevision: Int
    }

    @Environment(\.mobileTheme) private var theme
    @Environment(\.locale) private var locale
    let surface: ChatA2uiSurface
    let configuration: GatewayConfiguration
    @State private var renderer: ChatA2uiRenderer?
    @State private var isExpandedSheetPresented = false

    private var effectiveTitle: String {
        let candidate = (renderer?.title ?? surface.title)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return candidate.isEmpty ? AppLocalization.string("rich_ui_card_default_title", locale: locale) : candidate
    }

    private var effectiveStatus: String { renderer?.status ?? surface.status ?? "active" }
    private var effectiveCloseReason: String? { renderer?.closeReason ?? surface.closeReason }
    private var effectiveDisplayMode: String? { renderer?.preferredDisplayMode ?? surface.preferredDisplayMode }
    private var effectiveSubmission: ChatA2uiSubmissionReceipt? { renderer?.lastSubmission ?? surface.lastSubmission }
    private var shouldCollapseInline: Bool {
        ChatA2uiFormatting.shouldCollapseInline(displayMode: effectiveDisplayMode, status: effectiveStatus)
    }

    private var effectiveFallback: String? {
        let text = renderer?.fallbackMarkdown ?? surface.fallbackMarkdown
        return text?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false ? text : nil
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            headerRow
            if shouldCollapseInline {
                compactSummaryBody
            } else if let renderer {
                ChatA2uiSurfaceContent(
                    surfaceID: surface.id,
                    fallbackMarkdown: effectiveFallback,
                    renderer: renderer,
                    surfaces: renderer.processor.surfaceGroupModel
                )
            }
            if effectiveStatus == "submitted" {
                receiptBar
            }
            if renderer?.actionFailed == true {
                Text(verbatim: AppLocalization.string("rich_ui_action_submit_failed", locale: locale))
                    .font(.caption)
                    .foregroundStyle(theme.danger)
            }
        }
        .modifier(ThemedChatA2UISurface())
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("chat-a2ui-\(surface.id)")
        .task(id: RequestKey(surface: surface, actionRevision: renderer?.actionRevision ?? 0)) {
            let activeRenderer: ChatA2uiRenderer
            if let existing = renderer, existing.id == surface.id, existing.configuration == configuration {
                activeRenderer = existing
            } else {
                activeRenderer = ChatA2uiRenderer(id: surface.id, configuration: configuration)
                renderer = activeRenderer
            }
            await activeRenderer.restore(surface)
        }
        .sheet(isPresented: $isExpandedSheetPresented) {
            expandedSheet
        }
    }

    private var headerRow: some View {
        HStack(spacing: 8) {
            Text(verbatim: effectiveTitle)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(theme.foreground)
                .lineLimit(2)
                .frame(maxWidth: .infinity, alignment: .leading)
            if let badgeKey = ChatA2uiFormatting.statusBadgeKey(status: effectiveStatus, closeReason: effectiveCloseReason) {
                statusPill(label: AppLocalization.string(badgeKey, locale: locale))
            }
            Button {
                isExpandedSheetPresented = true
            } label: {
                HStack(spacing: 4) {
                    Image(systemName: "arrow.up.left.and.arrow.down.right")
                        .font(.caption2.weight(.semibold))
                    Text(verbatim: AppLocalization.string("rich_ui_expand", locale: locale))
                        .font(.caption.weight(.medium))
                }
                .foregroundStyle(theme.secondary)
                .padding(.horizontal, 10)
                .frame(minHeight: 32)
                .background(theme.input, in: Capsule())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("chat-a2ui-expand-\(surface.id)")
        }
    }

    private func statusPill(label: String) -> some View {
        let isSubmitted = effectiveStatus == "submitted"
        return HStack(spacing: 5) {
            Circle()
                .fill(isSubmitted ? theme.success : theme.tertiary)
                .frame(width: 6, height: 6)
            Text(verbatim: label)
                .font(.caption2.weight(.medium))
                .foregroundStyle(isSubmitted ? theme.success : theme.secondary)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .background(isSubmitted ? theme.successSoft : theme.grouped, in: Capsule())
        .accessibilityIdentifier("chat-a2ui-status-\(surface.id)")
    }

    private var compactSummaryBody: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let fallback = effectiveFallback {
                Text(verbatim: fallback)
                    .font(.footnote)
                    .foregroundStyle(theme.secondary)
                    .lineLimit(3)
            }
            Button {
                isExpandedSheetPresented = true
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "rectangle.expand.vertical")
                        .font(.subheadline.weight(.medium))
                    Text(verbatim: AppLocalization.string("rich_ui_open_card_cta", locale: locale))
                        .font(.subheadline.weight(.semibold))
                }
                .foregroundStyle(theme.onAction)
                .frame(maxWidth: .infinity, minHeight: MobileDesignTokens.buttonHeightMd)
                .background(theme.action, in: .rect(cornerRadius: theme.corner(MobileDesignTokens.radiusSm)))
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("chat-a2ui-open-sheet-\(surface.id)")
        }
    }

    private var receiptBar: some View {
        let summary = effectiveSubmission?.summaryText?.trimmingCharacters(in: .whitespacesAndNewlines)
        let label = (summary?.isEmpty == false ? summary : nil)
            ?? AppLocalization.string("rich_ui_status_submitted", locale: locale)
        let timeString = effectiveSubmission.map { ChatA2uiFormatting.formatReceiptTime($0.submittedAtMs) } ?? ""
        return HStack(spacing: 8) {
            Image(systemName: "checkmark.circle.fill")
                .font(.subheadline)
                .foregroundStyle(theme.success)
                .accessibilityHidden(true)
            Text(verbatim: label)
                .font(.footnote.weight(.medium))
                .foregroundStyle(theme.foreground)
                .lineLimit(2)
                .frame(maxWidth: .infinity, alignment: .leading)
            if !timeString.isEmpty {
                Text(verbatim: timeString)
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(theme.secondary)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .background(theme.successSoft, in: .rect(cornerRadius: theme.corner(MobileDesignTokens.radiusSm)))
        .accessibilityIdentifier("chat-a2ui-receipt-\(surface.id)")
    }

    private var expandedSheet: some View {
        VStack(spacing: 0) {
            MobileSheetHeader(
                title: effectiveTitle,
                closeID: "chat-a2ui-sheet-close-\(surface.id)",
                onClose: { isExpandedSheetPresented = false }
            ) {
                if let badgeKey = ChatA2uiFormatting.statusBadgeKey(status: effectiveStatus, closeReason: effectiveCloseReason) {
                    statusPill(label: AppLocalization.string(badgeKey, locale: locale))
                }
            }
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    if let renderer {
                        ChatA2uiSurfaceContent(
                            surfaceID: surface.id,
                            fallbackMarkdown: effectiveFallback,
                            renderer: renderer,
                            surfaces: renderer.processor.surfaceGroupModel
                        )
                        .a2uiButtonStyle(ChatA2UIButtonStyle())
                        .a2uiCardStyle(ChatA2UICardStyle())
                        .tint(theme.action)
                    }
                    if effectiveStatus == "submitted" {
                        receiptBar
                    }
                    if renderer?.actionFailed == true {
                        Text(verbatim: AppLocalization.string("rich_ui_action_submit_failed", locale: locale))
                            .font(.caption)
                            .foregroundStyle(theme.danger)
                    }
                }
                .padding(.horizontal, MobileDesignTokens.sheetPaddingX)
                .padding(.vertical, 12)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .background(theme.panel)
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        .presentationCornerRadius(theme.corner(MobileDesignTokens.radiusLg))
        .presentationBackground(theme.panel)
    }
}

private struct ChatA2uiSurfaceContent: View {
    let surfaceID: String
    let fallbackMarkdown: String?
    let renderer: ChatA2uiRenderer
    @ObservedObject var surfaces: SurfaceGroupModel

    private var isInteractive: Bool {
        ChatA2uiFormatting.isInteractive(status: renderer.status) && !renderer.isSubmitting
    }

    var body: some View {
        let contentOpacity = ChatA2uiFormatting.surfaceContentOpacity(status: renderer.status)
        if !renderer.renderFailed, let model = surfaces.surfacesMap[surfaceID] {
            A2UISwiftUI.Surface(viewModel: model, catalog: renderer.catalog)
                .disabled(!isInteractive)
                .allowsHitTesting(isInteractive)
                .opacity(contentOpacity)
        } else if let fallback = fallbackMarkdown, !fallback.isEmpty {
            Text(verbatim: fallback)
                .font(.footnote)
                .foregroundStyle(.secondary)
                .disabled(!isInteractive)
                .opacity(contentOpacity)
        }
    }
}
