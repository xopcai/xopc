import A2UICore
import A2UISwiftUI
import BasicCatalogSwiftUI
import Foundation
import OrderedJSON
import SwiftUI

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
        if let trimmed = incomingTitle?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty {
            title = trimmed
        }
        if let mode, !mode.isEmpty {
            preferredDisplayMode = mode
        }
        if let fallback, !fallback.isEmpty {
            fallbackMarkdown = fallback
        }
    }

    private func renderInitialPackets(messagesV1: [JSONValue]?, messagesV09: [JSONValue]?) {
        guard packets.isEmpty else { return }
        if let messagesV1, !messagesV1.isEmpty {
            render(messagesV1, version: .v10)
        }
        if packets.isEmpty || renderFailed, let messagesV09, !messagesV09.isEmpty {
            render(messagesV09, version: .v09)
        }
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
        if let submission = saved.lastSubmission {
            lastSubmission = submission
        }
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
