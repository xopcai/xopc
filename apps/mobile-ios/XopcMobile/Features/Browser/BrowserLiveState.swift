// swiftlint:disable file_length
import CoreGraphics
import Foundation
import Observation
import SwiftUI
import UIKit

enum BrowserLivePresentation: Equatable, Sendable {
    case hidden
    case miniPiP
    case fullWatch
    case takeover
}

struct AssistanceVaultSheetTarget: Identifiable, Equatable, Sendable {
    let conversationID: String
    let assistanceID: String
    let category: BrowserAssistanceCategory
    let site: String
    let mode: BrowserLiveMode
    let status: BrowserPreviewStatus

    var id: String {
        "\(conversationID):\(assistanceID)"
    }
}

enum BrowserStreamPhase: Equatable, Sendable {
    case idle
    case connecting
    case playing
    case snapshot
    case privacyPaused
    case closed(String?)
}

@MainActor
@Observable
// swiftlint:disable:next type_body_length
final class BrowserLiveStore {
    let clientID: String
    let webBridge = BrowserLiveWebBridge()

    private(set) var configuration: GatewayConfiguration?
    private(set) var statusesByConversation: [String: BrowserPreviewStatus] = [:]
    private(set) var activeConversationID: String?
    private(set) var presentation: BrowserLivePresentation = .hidden
    private(set) var streamPhase: BrowserStreamPhase = .idle
    private(set) var videoSize: CGSize?
    private(set) var dataChannelOpen = false
    private(set) var fallbackFrameImage: UIImage?
    private(set) var inlineThumbnailsByConversation: [String: UIImage] = [:]
    private(set) var remoteFocus: RemoteFocusInfo?
    private(set) var controlEpoch = 0
    private(set) var ownsControlLease = false
    private(set) var isBusy = false
    private(set) var errorMessage: String?
    private(set) var isAppInactive = false
    private(set) var isScreenCaptured = UIScreen.main.isCaptured
    private(set) var backgroundReleasedForPrivacy = false
    private(set) var looksResolved = false
    private(set) var isRecoveringAssistance = false
    private(set) var webViewSessionID = UUID()

    var isSliderDragMode = false
    var isKeyboardForcedOpen = false
    var assistanceVaultSheetTarget: AssistanceVaultSheetTarget?

    private var pendingTakeover: BrowserPreviewStatus?
    private var snapshotFallback = false
    private var activeRequestID: String?
    private var activeSnapshotToken: String?
    private var activePreviewMode: BrowserLiveMode = .managed
    private var inputSequence = 0
    private var observedConversationID: String?
    private var dismissedAutoOpenKeys: Set<String> = []
    private var globalObserverTask: Task<Void, Never>?
    private var previewSignalTask: Task<Void, Never>?
    private var conversationPollTask: Task<Void, Never>?
    private var leaseRenewTask: Task<Void, Never>?
    private var controlHeartbeatTask: Task<Void, Never>?
    private var snapshotPollTask: Task<Void, Never>?
    private var inlineThumbnailTask: Task<Void, Never>?
    private var inlineThumbnailConversationID: String?
    private nonisolated(unsafe) var screenCaptureObserver: NSObjectProtocol?

    init(clientID: String = "ios-\(UUID().uuidString.lowercased())") {
        self.clientID = clientID
        webBridge.onEvent = { [weak self] event in
            self?.handleWebBridgeEvent(event)
        }
        screenCaptureObserver = NotificationCenter.default.addObserver(
            forName: UIScreen.capturedDidChangeNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.updateScreenCaptured(UIScreen.main.isCaptured)
            }
        }
    }

    deinit {
        if let screenCaptureObserver {
            NotificationCenter.default.removeObserver(screenCaptureObserver)
        }
    }

    func updateScreenCaptured(_ captured: Bool) {
        isScreenCaptured = captured
        if captured {
            inlineThumbnailsByConversation.removeAll()
        }
        webBridge.sendPrivacy(active: shouldShowPrivacyShield)
    }

    var isPresented: Bool {
        presentation != .hidden && activeConversationID != nil
    }

    var isFullScreen: Bool {
        (presentation == .fullWatch || presentation == .takeover) && activeConversationID != nil
    }

    var activeStatus: BrowserPreviewStatus? {
        guard let activeConversationID else { return nil }
        return statusesByConversation[activeConversationID]
    }

    var effectiveContentSize: CGSize {
        if let videoSize, videoSize.width > 0, videoSize.height > 0 {
            return videoSize
        }
        if let image = fallbackFrameImage, image.size.width > 0, image.size.height > 0 {
            return image.size
        }
        return activeStatus?.viewport?.size ?? CGSize(width: 1280, height: 720)
    }

    var activeViewportPreset: BrowserViewportPreset {
        if let preset = activeStatus?.viewport?.resolvedPreset {
            return preset
        }
        let size = effectiveContentSize
        return size.height > size.width ? .mobile : .desktop
    }

    var shouldShowPrivacyShield: Bool {
        if isScreenCaptured, presentation != .hidden {
            return true
        }
        if isAppInactive, presentation != .hidden || ownsControlLease {
            return true
        }
        if !ownsControlLease, activeStatus?.isPrivacyPaused == true || streamPhase == .privacyPaused {
            return true
        }
        return false
    }

    var hasControlFrame: Bool {
        guard !isAppInactive, !shouldShowPrivacyShield, activeStatus?.available == true else { return false }
        if streamPhase == .snapshot {
            return snapshotFallback && fallbackFrameImage != nil
        }
        guard streamPhase == .playing, let videoSize else { return false }
        return videoSize.width > 0 && videoSize.height > 0
    }

    var shouldActivateKeyboard: Bool {
        presentation == .takeover
            && ownsControlLease
            && hasControlFrame
            && (isKeyboardForcedOpen || remoteFocus?.editable == true)
    }

    func status(for conversationID: String?) -> BrowserPreviewStatus? {
        guard let conversationID, !conversationID.isEmpty else { return nil }
        return statusesByConversation[conversationID]
    }

    func inlineThumbnail(for conversationID: String?) -> UIImage? {
        guard let conversationID, !conversationID.isEmpty else { return nil }
        return inlineThumbnailsByConversation[conversationID]
    }

    func configure(configuration: GatewayConfiguration) {
        let scopeChanged = self.configuration.map(ComposerDraftStore.accountScope) != ComposerDraftStore.accountScope(configuration)
            || self.configuration?.baseURL != configuration.baseURL
        self.configuration = configuration

        if !configuration.isUsableForNetwork {
            stopGlobalStreams()
            if scopeChanged {
                dismissedAutoOpenKeys.removeAll()
                closeViewer(releaseRemoteControl: false, markDismissed: false)
                statusesByConversation.removeAll()
            }
            return
        }

        if scopeChanged {
            dismissedAutoOpenKeys.removeAll()
            closeViewer(releaseRemoteControl: false, markDismissed: false)
            statusesByConversation.removeAll()
            startGlobalStreams(for: configuration)
        } else if globalObserverTask == nil || previewSignalTask == nil {
            startGlobalStreams(for: configuration)
        }
    }

    func observeConversation(_ conversationID: String?, activeRun: Bool = false) {
        observedConversationID = conversationID
        conversationPollTask?.cancel()
        conversationPollTask = nil
        guard let conversationID, !conversationID.isEmpty,
              let configuration, configuration.isUsableForNetwork
        else {
            return
        }
        if let cached = statusesByConversation[conversationID] {
            maybeAutoOpenMiniPiP(for: conversationID, status: cached)
        }
        conversationPollTask = Task { [weak self] in
            guard let self else { return }
            while !Task.isCancelled {
                await refreshStatus(for: conversationID)
                let current = statusesByConversation[conversationID]
                let intervalSeconds = if activeRun, current?.available != true {
                    2.5
                } else if current?.available == true || activeRun || activeConversationID == conversationID {
                    4.0
                } else {
                    12.0
                }
                do {
                    try await Task.sleep(for: .seconds(intervalSeconds))
                } catch {
                    return
                }
            }
        }
    }

    func refreshStatus(for conversationID: String) async {
        guard let configuration, configuration.isUsableForNetwork else { return }
        do {
            let fetched = try await GatewayClient(configuration: configuration)
                .fetchBrowserPreviewStatus(conversationID: conversationID, clientID: clientID)
            guard !Task.isCancelled, configuration == self.configuration else { return }
            applyAuthoritativeStatus(fetched, for: conversationID)
        } catch {
            // Keep last known state on transient network hiccups.
        }
    }

    func openViewer(conversationID: String, preferMiniPiP: Bool = true) {
        guard !conversationID.isEmpty else { return }
        clearDismissedAutoOpen(for: conversationID)
        let switchingConversation = activeConversationID != conversationID
        errorMessage = nil

        if switchingConversation, activeConversationID != nil {
            closeViewer(releaseRemoteControl: true, markDismissed: false)
        }

        activeConversationID = conversationID
        presentation = preferMiniPiP ? .miniPiP : .fullWatch
        backgroundReleasedForPrivacy = false
        looksResolved = false
        inlineThumbnailTask?.cancel()
        inlineThumbnailTask = nil
        inlineThumbnailConversationID = nil

        if switchingConversation || activeRequestID == nil {
            webViewSessionID = UUID()
            startMediaSession(for: conversationID)
        }
    }

    func openTakeoverDirectly(conversationID: String, target: BrowserPreviewStatus? = nil) {
        guard !conversationID.isEmpty, let target = target ?? status(for: conversationID),
              target.mode == .managed, let sessionID = target.browserSessionId, !sessionID.isEmpty
        else { return }
        clearDismissedAutoOpen(for: conversationID)
        let switchingConversation = activeConversationID != conversationID
        errorMessage = nil
        looksResolved = target.looksResolved == true

        if switchingConversation, activeConversationID != nil {
            closeViewer(releaseRemoteControl: true, markDismissed: false)
        }

        activeConversationID = conversationID
        presentation = .takeover
        backgroundReleasedForPrivacy = false
        inlineThumbnailTask?.cancel()
        inlineThumbnailTask = nil
        inlineThumbnailConversationID = nil
        if switchingConversation || activeRequestID == nil {
            webViewSessionID = UUID()
            startMediaSession(for: conversationID)
        }
        pendingTakeover = target
        resumePendingTakeover()
    }

    func openTakeoverFromNotification(conversationID: String, ack: BrowserTakeoverAckInfo?) async {
        guard !conversationID.isEmpty, let configuration, configuration.isUsableForNetwork else { return }
        if ack?.state == "settled" {
            await refreshStatus(for: conversationID)
            return
        }
        if ack?.state == "recoverable" {
            isRecoveringAssistance = true
            defer { isRecoveringAssistance = false }
            if let recovered = try? await GatewayClient(configuration: configuration).recoverManagedBrowserAssistance(
                conversationID: conversationID,
                clientID: clientID,
                waitId: ack?.waitId
            ) {
                applyAuthoritativeStatus(recovered, for: conversationID)
                if recovered.available, recovered.mode == .managed {
                    openTakeoverDirectly(conversationID: conversationID, target: recovered)
                    return
                }
            }
        }
        await refreshStatus(for: conversationID)
        if let current = status(for: conversationID), current.available, current.mode == .managed,
           current.browserSessionId?.isEmpty == false
        {
            openTakeoverDirectly(conversationID: conversationID, target: current)
        }
    }

    func saveCurrentFrameToPhotos() async -> Bool {
        guard let conversationID = activeConversationID, let configuration, configuration.isUsableForNetwork else {
            return false
        }
        if let image = fallbackFrameImage {
            UIImageWriteToSavedPhotosAlbum(image, nil, nil, nil)
            return true
        }
        guard let fetched = try? await GatewayClient(configuration: configuration).fetchManagedBrowserFrame(
            conversationID: conversationID,
            after: 0,
            clientID: clientID
        ), case let .frame(data, _, _, _) = fetched, let image = UIImage(data: data) else {
            return false
        }
        UIImageWriteToSavedPhotosAlbum(image, nil, nil, nil)
        return true
    }

    private func resumePendingTakeover() {
        guard hasControlFrame, let target = pendingTakeover else { return }
        pendingTakeover = nil
        let session = webViewSessionID
        Task {
            guard session == webViewSessionID, presentation == .takeover else { return }
            await takeover(target: target)
        }
    }

    func expandToFullWatch() {
        guard activeConversationID != nil else { return }
        if ownsControlLease {
            presentation = .takeover
        } else {
            presentation = .fullWatch
        }
    }

    func minimizeToPiP() {
        pendingTakeover = nil
        guard activeConversationID != nil else { return }
        isKeyboardForcedOpen = false
        isSliderDragMode = false
        if ownsControlLease {
            Task { await release(minimizeAfter: true) }
        } else {
            presentation = .miniPiP
        }
    }

    func closeViewer(releaseRemoteControl: Bool = true, markDismissed: Bool = true) {
        let closingConversation = activeConversationID
        if markDismissed {
            markViewerDismissed(conversationID: closingConversation)
        }
        let closingRequestID = activeRequestID
        let shouldRelease = releaseRemoteControl && ownsControlLease
        looksResolved = false

        leaseRenewTask?.cancel()
        leaseRenewTask = nil
        controlHeartbeatTask?.cancel()
        controlHeartbeatTask = nil
        looksResolved = false
        snapshotPollTask?.cancel()
        snapshotPollTask = nil

        webBridge.tearDown()
        pendingTakeover = nil

        activeRequestID = nil
        activeSnapshotToken = nil
        dataChannelOpen = false
        videoSize = nil
        fallbackFrameImage = nil
        remoteFocus = nil
        isSliderDragMode = false
        isKeyboardForcedOpen = false
        backgroundReleasedForPrivacy = false
        errorMessage = nil
        streamPhase = .idle
        presentation = .hidden
        activeConversationID = nil
        let previousEpoch = controlEpoch
        ownsControlLease = false
        controlEpoch = 0
        inputSequence = 0

        if let closingRequestID, let configuration, configuration.isUsableForNetwork {
            Task {
                try? await GatewayClient(configuration: configuration).sendBrowserPreview([
                    "type": "close",
                    "requestId": closingRequestID
                ])
            }
        }
        if shouldRelease, let closingConversation, let configuration, configuration.isUsableForNetwork {
            Task {
                _ = try? await GatewayClient(configuration: configuration).releaseManagedBrowser(
                    conversationID: closingConversation,
                    clientID: clientID,
                    epoch: previousEpoch > 0 ? previousEpoch : nil
                )
            }
        }
    }

    private func markViewerDismissed(conversationID: String?) {
        guard let conversationID else { return }
        let status = statusesByConversation[conversationID]
        if status?.available == true, status?.resolvedStatus != .ended {
            dismissedAutoOpenKeys.insert(autoOpenKey(for: conversationID, status: status))
        }
    }

    // MARK: - Human Control Actions

    func takeover(target: BrowserPreviewStatus? = nil) async {
        guard let conversationID = activeConversationID,
              let configuration, configuration.isUsableForNetwork,
              hasControlFrame, !isBusy, !ownsControlLease, let target = target ?? activeStatus,
              let sessionID = target.browserSessionId, !sessionID.isEmpty, sessionID == activeStatus?.browserSessionId
        else { return }
        let viewer = webViewSessionID
        isBusy = true
        errorMessage = nil
        defer { isBusy = false }

        do {
            let snapshot = try await GatewayClient(configuration: configuration).takeoverManagedBrowser(
                conversationID: conversationID,
                clientID: clientID,
                target: target
            )
            let sameViewer = activeConversationID == conversationID && viewer == webViewSessionID
            let accepted = sameViewer && !isAppInactive && activeStatus?.acceptsTakeover(snapshot, sessionID: sessionID) == true
            if accepted {
                applyAuthoritativeStatus(snapshot, for: conversationID)
            }
            guard accepted, hasControlFrame else {
                if sameViewer {
                    handleControlLost(message: nil)
                }
                guard snapshot.isOwnControl else { return }
                _ = try? await GatewayClient(configuration: configuration).releaseManagedBrowser(
                    conversationID: conversationID, clientID: clientID, epoch: snapshot.controlEpoch
                )
                return
            }
            inputSequence = 0
            backgroundReleasedForPrivacy = false
            presentation = .takeover
            startControlHeartbeat(conversationID: conversationID)
            if streamPhase == .snapshot || (!snapshot.isWebRtcAvailable && snapshotPollTask == nil) {
                startManagedSnapshotLoop(conversationID: conversationID)
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func release(minimizeAfter: Bool = true) async {
        guard let conversationID = activeConversationID,
              let configuration, configuration.isUsableForNetwork
        else {
            ownsControlLease = false
            controlHeartbeatTask?.cancel()
            controlHeartbeatTask = nil
            if minimizeAfter, activeConversationID != nil {
                presentation = .miniPiP
            }
            return
        }
        let epochToRelease = controlEpoch > 0 ? controlEpoch : nil
        controlHeartbeatTask?.cancel()
        controlHeartbeatTask = nil
        looksResolved = false
        ownsControlLease = false
        isKeyboardForcedOpen = false
        isSliderDragMode = false
        remoteFocus = nil

        if minimizeAfter {
            presentation = .miniPiP
        }

        do {
            if let snapshot = try await GatewayClient(configuration: configuration).releaseManagedBrowser(
                conversationID: conversationID,
                clientID: clientID,
                epoch: epochToRelease
            ) {
                applyAuthoritativeStatus(snapshot, for: conversationID)
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func handback() async {
        guard let conversationID = activeConversationID,
              let configuration, configuration.isUsableForNetwork,
              !isBusy
        else { return }
        isBusy = true
        errorMessage = nil
        let epochToHandback = ownsControlLease && controlEpoch > 0 ? controlEpoch : nil
        controlHeartbeatTask?.cancel()
        controlHeartbeatTask = nil
        looksResolved = false
        isKeyboardForcedOpen = false
        isSliderDragMode = false
        remoteFocus = nil
        defer { isBusy = false }

        do {
            let snapshot = try await GatewayClient(configuration: configuration).handbackManagedBrowser(
                conversationID: conversationID,
                clientID: clientID,
                epoch: epochToHandback,
                target: activeStatus
            )
            ownsControlLease = false
            backgroundReleasedForPrivacy = false
            applyAuthoritativeStatus(snapshot, for: conversationID)
            if snapshot.available {
                presentation = .miniPiP
            } else {
                closeViewer(releaseRemoteControl: false, markDismissed: false)
            }
        } catch {
            errorMessage = error.localizedDescription
            if ownsControlLease {
                startControlHeartbeat(conversationID: conversationID)
            }
        }
    }

    func handbackFromNeedsUser(for conversationId: String) async {
        guard !conversationId.isEmpty,
              let configuration, configuration.isUsableForNetwork,
              let target = statusesByConversation[conversationId],
              !isBusy
        else { return }

        if activeConversationID == conversationId, ownsControlLease, target.mode == .managed {
            await handback()
            return
        }

        isBusy = true
        errorMessage = nil
        let isActiveConversation = activeConversationID == conversationId
        if isActiveConversation {
            controlHeartbeatTask?.cancel()
            controlHeartbeatTask = nil
            isKeyboardForcedOpen = false
            isSliderDragMode = false
            remoteFocus = nil
        }
        defer { isBusy = false }

        do {
            if target.mode == .extension {
                try await GatewayClient(configuration: configuration).handbackExtension(conversationId: conversationId)
                await refreshStatus(for: conversationId)
            } else {
                let snapshot = try await GatewayClient(configuration: configuration).handbackManagedBrowser(
                    conversationID: conversationId,
                    clientID: clientID,
                    epoch: nil,
                    target: target
                )
                if isActiveConversation {
                    ownsControlLease = false
                    backgroundReleasedForPrivacy = false
                }
                applyAuthoritativeStatus(snapshot, for: conversationId)
                if isActiveConversation {
                    if snapshot.available {
                        presentation = .miniPiP
                    } else {
                        closeViewer(releaseRemoteControl: false, markDismissed: false)
                    }
                }
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func openAssistanceVault(conversationID: String, status: BrowserPreviewStatus) {
        guard let assistanceID = status.assistanceId, !assistanceID.isEmpty else { return }
        let category = status.assistanceCategory ?? .login
        guard category == .login || category == .mfa else { return }
        let host = status.url.flatMap { URL(string: $0)?.host } ?? ""
        assistanceVaultSheetTarget = AssistanceVaultSheetTarget(
            conversationID: conversationID,
            assistanceID: assistanceID,
            category: category,
            site: host.replacingOccurrences(of: "^www\\.", with: "", options: .regularExpression),
            mode: status.mode ?? .managed,
            status: status
        )
    }

    func dismissAssistanceVault() {
        assistanceVaultSheetTarget = nil
    }

    func completeAssistanceVaultResume(for conversationID: String) async {
        assistanceVaultSheetTarget = nil
        await refreshStatus(for: conversationID)
    }

    func resumeFromBackgroundPrivacy() async {
        backgroundReleasedForPrivacy = false
        guard let conversationID = activeConversationID else { return }
        await refreshStatus(for: conversationID)
        guard activeConversationID == conversationID,
              let status = statusesByConversation[conversationID],
              status.available,
              status.isInteractive
        else { return }
        if hasControlFrame {
            await takeover(target: status)
        } else {
            pendingTakeover = status
            presentation = .takeover
            if activeRequestID == nil, snapshotPollTask == nil {
                startMediaSession(for: conversationID)
            }
        }
    }

    func toggleViewportPreset() async {
        guard let conversationID = activeConversationID,
              let configuration, configuration.isUsableForNetwork,
              !isBusy
        else { return }
        let nextPreset = activeViewportPreset.toggled
        isBusy = true
        errorMessage = nil
        defer { isBusy = false }

        do {
            let snapshot = try await GatewayClient(configuration: configuration).setManagedBrowserViewport(
                conversationID: conversationID,
                clientID: clientID,
                preset: nextPreset,
                epoch: ownsControlLease && controlEpoch > 0 ? controlEpoch : nil
            )
            applyAuthoritativeStatus(snapshot, for: conversationID)
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func stopTask(conversationID: String, target: BrowserPreviewStatus) async {
        guard target.browserSessionId?.isEmpty == false,
              let configuration, configuration.isUsableForNetwork,
              !isBusy
        else { return }
        isBusy = true
        errorMessage = nil
        defer { isBusy = false }

        do {
            try await GatewayClient(configuration: configuration).stopManagedBrowserTask(
                conversationID: conversationID,
                clientID: clientID, target: target
            )
            await refreshStatus(for: conversationID)
            clearDismissedAutoOpen(for: conversationID)
            if activeConversationID == conversationID {
                closeViewer(releaseRemoteControl: false, markDismissed: false)
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func sendInput(_ event: BrowserInteractiveEvent) {
        guard let conversationID = activeConversationID,
              hasControlFrame, !isBusy, presentation == .takeover, ownsControlLease, controlEpoch > 0
        else { return }

        inputSequence += 1
        let seq = inputSequence
        let epoch = controlEpoch

        if dataChannelOpen, streamPhase == .playing {
            struct DataChannelInputFrame: Encodable {
                let type = "input"
                let epoch: Int
                let seq: Int
                let event: BrowserInteractiveEvent
            }
            if let data = try? JSONEncoder().encode(DataChannelInputFrame(epoch: epoch, seq: seq, event: event)) {
                webBridge.sendDataChannelPayload(data)
                return
            }
        }

        guard let configuration, configuration.isUsableForNetwork else { return }
        Task {
            do {
                guard activeConversationID == conversationID, hasControlFrame, ownsControlLease,
                      controlEpoch == epoch, presentation == .takeover else { return }
                try await GatewayClient(configuration: configuration).sendManagedBrowserInput(
                    conversationID: conversationID,
                    clientID: clientID,
                    epoch: epoch,
                    seq: seq,
                    event: event
                )
            } catch GatewayClientError.http(statusCode: 409, message: let message) {
                self.handleControlLost(message: message)
            } catch {
                // Ignore transient input drops.
            }
        }
    }

    func clearError() {
        errorMessage = nil
    }

    // MARK: - App Lifecycle & Privacy

    func handleScenePhaseChange(_ phase: ScenePhase) {
        isAppInactive = phase != .active
        isScreenCaptured = UIScreen.main.isCaptured
        if phase != .active {
            pendingTakeover = nil
            inlineThumbnailTask?.cancel()
            inlineThumbnailTask = nil
            inlineThumbnailConversationID = nil
            inlineThumbnailsByConversation.removeAll()
            webBridge.sendPrivacy(active: true)
            if phase == .background {
                snapshotPollTask?.cancel()
                snapshotPollTask = nil
                leaseRenewTask?.cancel()
                leaseRenewTask = nil
                if ownsControlLease {
                    let category = activeStatus?.assistanceCategory
                    let allowBackgroundGrace = (category == .login || category == .mfa || category == .captcha || category == .payment)
                        && activeStatus?.controlEpoch != nil
                        && activeConversationID != nil
                        && configuration != nil
                    if allowBackgroundGrace {
                        self.controlHeartbeatTask?.cancel()
                        self.controlHeartbeatTask = nil
                    }
                    var bgTaskID: UIBackgroundTaskIdentifier = .invalid
                    bgTaskID = UIApplication.shared.beginBackgroundTask(withName: "xopc.browser.release") {
                        if bgTaskID != .invalid {
                            UIApplication.shared.endBackgroundTask(bgTaskID)
                            bgTaskID = .invalid
                        }
                    }
                    Task {
                        defer {
                            if bgTaskID != .invalid {
                                UIApplication.shared.endBackgroundTask(bgTaskID)
                                bgTaskID = .invalid
                            }
                        }
                        if allowBackgroundGrace,
                           let conversationID = self.activeConversationID,
                           let epoch = self.activeStatus?.controlEpoch,
                           let configuration = self.configuration,
                           let graced = try? await GatewayClient(configuration: configuration).pauseManagedBrowserForBackgroundGrace(
                               conversationID: conversationID,
                               clientID: self.clientID,
                               epoch: epoch,
                               graceMs: 60_000
                           )
                        {
                            self.applyAuthoritativeStatus(graced, for: conversationID)
                            return
                        }
                        self.backgroundReleasedForPrivacy = true
                        await self.release(minimizeAfter: false)
                    }
                }
            }
        } else {
            webBridge.sendPrivacy(active: shouldShowPrivacyShield)
            if let activeConversationID {
                Task {
                    await refreshStatus(for: activeConversationID)
                    if self.ownsControlLease, self.controlHeartbeatTask == nil {
                        self.startControlHeartbeat(conversationID: activeConversationID)
                    }
                    if let requestID = self.activeRequestID, self.leaseRenewTask == nil {
                        self.startLeaseRenewLoop(requestID: requestID)
                    }
                    if self.streamPhase == .snapshot, self.snapshotPollTask == nil {
                        self.startManagedSnapshotLoop(conversationID: activeConversationID)
                    }
                }
            } else if let observedConversationID {
                Task { await refreshStatus(for: observedConversationID) }
            }
        }
    }

    // MARK: - Private Signaling & Media Helpers

    private func startGlobalStreams(for configuration: GatewayConfiguration) {
        stopGlobalStreams()
        let client = GatewayClient(configuration: configuration)

        globalObserverTask = Task { [weak self] in
            for await event in client.streamBrowserLiveUpdates() {
                guard !Task.isCancelled, let self else { break }
                applyBroadcastStatus(event.status, for: event.conversationId)
            }
        }

        previewSignalTask = Task { [weak self] in
            for await frame in client.streamBrowserPreviewFrames() {
                guard !Task.isCancelled, let self else { break }
                handleInboundPreviewFrame(frame)
            }
        }
    }

    private func stopGlobalStreams() {
        globalObserverTask?.cancel()
        globalObserverTask = nil
        previewSignalTask?.cancel()
        previewSignalTask = nil
    }

    private func startMediaSession(for conversationID: String) {
        leaseRenewTask?.cancel()
        leaseRenewTask = nil
        snapshotPollTask?.cancel()
        snapshotPollTask = nil
        dataChannelOpen = false
        snapshotFallback = false
        videoSize = nil
        fallbackFrameImage = nil
        streamPhase = .connecting

        Task { [weak self] in
            guard let self else { return }
            await refreshStatus(for: conversationID)
            guard activeConversationID == conversationID else { return }
            let status = statusesByConversation[conversationID]
            activePreviewMode = status?.mode ?? .managed

            if status?.available == false {
                streamPhase = .closed("当前没有活跃的浏览器会话")
                return
            }

            if status?.isManaged == true, status?.isWebRtcAvailable == false {
                snapshotFallback = true
                streamPhase = .snapshot
                startManagedSnapshotLoop(conversationID: conversationID)
                return
            }

            if status?.isManaged == true {
                startManagedSnapshotLoop(conversationID: conversationID)
            }

            let requestID = UUID().uuidString.lowercased()
            activeRequestID = requestID
            activeSnapshotToken = nil
            await sendViewRequest(
                requestID: requestID,
                conversationID: conversationID,
                mode: status?.mode ?? .managed
            )
            startLeaseRenewLoop(requestID: requestID)
        }
    }

    private func sendViewRequest(requestID: String, conversationID: String, mode: BrowserLiveMode) async {
        guard let configuration, configuration.isUsableForNetwork else { return }
        do {
            try await GatewayClient(configuration: configuration).sendBrowserPreview([
                "type": "view",
                "requestId": requestID,
                "conversationId": conversationID,
                "mode": mode.rawValue,
                "clientId": clientID
            ])
        } catch {
            if mode == .managed, activeConversationID == conversationID {
                snapshotFallback = true
                streamPhase = .snapshot
                startManagedSnapshotLoop(conversationID: conversationID)
            } else {
                streamPhase = .closed(error.localizedDescription)
            }
        }
    }

    private func startLeaseRenewLoop(requestID: String) {
        leaseRenewTask?.cancel()
        leaseRenewTask = Task { [weak self] in
            while !Task.isCancelled {
                do {
                    try await Task.sleep(for: .milliseconds(4500))
                } catch {
                    return
                }
                guard let self, activeRequestID == requestID,
                      let configuration, configuration.isUsableForNetwork
                else {
                    return
                }
                try? await GatewayClient(configuration: configuration).sendBrowserPreview([
                    "type": "renew",
                    "requestId": requestID
                ])
            }
        }
    }

    private func startControlHeartbeat(conversationID: String) {
        controlHeartbeatTask?.cancel()
        controlHeartbeatTask = Task { [weak self] in
            while !Task.isCancelled {
                do {
                    try await Task.sleep(for: .seconds(3))
                } catch {
                    return
                }
                guard let self, ownsControlLease,
                      activeConversationID == conversationID,
                      controlEpoch > 0,
                      let configuration, configuration.isUsableForNetwork
                else {
                    return
                }

                if dataChannelOpen {
                    struct HeartbeatFrame: Encodable {
                        let type = "heartbeat"
                        let epoch: Int
                    }
                    if let data = try? JSONEncoder().encode(HeartbeatFrame(epoch: controlEpoch)) {
                        webBridge.sendDataChannelPayload(data)
                        continue
                    }
                }

                do {
                    let snapshot = try await GatewayClient(configuration: configuration).heartbeatManagedBrowser(
                        conversationID: conversationID,
                        clientID: clientID,
                        epoch: controlEpoch
                    )
                    applyAuthoritativeStatus(snapshot, for: conversationID)
                } catch GatewayClientError.http(statusCode: 409, message: let message) {
                    self.handleControlLost(message: message)
                    return
                } catch {
                    // Retry on next 3s beat.
                }
            }
        }
    }

    // swiftlint:disable:next cyclomatic_complexity
    private func startManagedSnapshotLoop(conversationID: String) {
        snapshotPollTask?.cancel()
        snapshotPollTask = Task { [weak self] in
            var afterSeq = 0
            while !Task.isCancelled {
                guard let self, activeConversationID == conversationID,
                      let configuration, configuration.isUsableForNetwork
                else {
                    return
                }
                do {
                    let response = try await GatewayClient(configuration: configuration).fetchManagedBrowserFrame(
                        conversationID: conversationID,
                        after: afterSeq,
                        clientID: clientID
                    )
                    guard !Task.isCancelled, activeConversationID == conversationID else { return }
                    switch response {
                    case let .frame(data, seq, width, height):
                        afterSeq = max(afterSeq, seq)
                        guard activeStatus?.isPrivacyPaused != true, !isAppInactive,
                              let image = UIImage(data: data) else { continue }
                        fallbackFrameImage = image
                        if let width, let height, width > 0, height > 0 {
                            videoSize = CGSize(width: width, height: height)
                        }
                        if streamPhase != .playing {
                            streamPhase = .snapshot
                            resumePendingTakeover()
                        }
                    case .empty:
                        try await Task.sleep(for: .milliseconds(120))
                    case .privacyPaused:
                        fallbackFrameImage = nil
                        streamPhase = .privacyPaused
                        try await Task.sleep(for: .milliseconds(800))
                    case .unavailable:
                        await refreshStatus(for: conversationID)
                        if statusesByConversation[conversationID]?.available != true {
                            streamPhase = .closed("浏览器会话已结束")
                            return
                        }
                        try await Task.sleep(for: .milliseconds(600))
                    }
                } catch is CancellationError {
                    return
                } catch {
                    try? await Task.sleep(for: .milliseconds(600))
                }
            }
        }
    }

    private func startExtensionSnapshotLoop(requestID: String, token: String) {
        snapshotPollTask?.cancel()
        snapshotPollTask = Task { [weak self] in
            var afterSeq = 0
            while !Task.isCancelled {
                guard let self, activeRequestID == requestID,
                      let configuration, configuration.isUsableForNetwork
                else {
                    return
                }
                do {
                    let response = try await GatewayClient(configuration: configuration).fetchExtensionPreviewSnapshot(
                        requestID: requestID,
                        token: token,
                        after: afterSeq
                    )
                    guard !Task.isCancelled, activeRequestID == requestID else { return }
                    switch response {
                    case let .frame(data, seq, _, _):
                        afterSeq = max(afterSeq, seq)
                        if let image = UIImage(data: data) {
                            fallbackFrameImage = image
                        }
                        streamPhase = .snapshot
                    case .empty:
                        try await Task.sleep(for: .milliseconds(350))
                    case .privacyPaused:
                        streamPhase = .privacyPaused
                        try await Task.sleep(for: .milliseconds(800))
                    case .unavailable:
                        streamPhase = .closed("浏览器预览已结束")
                        return
                    }
                } catch is CancellationError {
                    return
                } catch {
                    try? await Task.sleep(for: .milliseconds(600))
                }
            }
        }
    }

    // MARK: - Inbound WS & WKWebView Message Routing

    // swiftlint:disable:next cyclomatic_complexity
    private func handleInboundPreviewFrame(_ frame: BrowserPreviewFrameMessage) {
        guard let activeRequestID, frame.requestId == activeRequestID else { return }

        switch frame.type {
        case "waiting":
            streamPhase = .connecting
        case "accepted":
            if frame.mode == "extension" {
                activePreviewMode = .extension
            } else if frame.mode == "managed" {
                activePreviewMode = .managed
            }
            webBridge.sendRawJSON(frame.rawPayloadJSON)
        case "signal":
            webBridge.sendRawJSON(frame.rawPayloadJSON)
        case "quality":
            if frame.quality == "snapshot" {
                snapshotFallback = true
                streamPhase = .snapshot
                if let token = frame.snapshotToken, activePreviewMode == .extension {
                    activeSnapshotToken = token
                    startExtensionSnapshotLoop(requestID: activeRequestID, token: token)
                } else if let conversationID = activeConversationID {
                    startManagedSnapshotLoop(conversationID: conversationID)
                }
            }
        case "closed":
            webBridge.sendStop()
            invalidateMedia()
            snapshotFallback = true
            leaseRenewTask?.cancel()
            leaseRenewTask = nil
            dataChannelOpen = false
            self.activeRequestID = nil
            if frame.reason == "unavailable",
               activePreviewMode == .managed,
               let conversationID = activeConversationID,
               statusesByConversation[conversationID]?.available == true
            {
                streamPhase = .snapshot
                startManagedSnapshotLoop(conversationID: conversationID)
            } else {
                streamPhase = .closed(closeReasonText(frame.reason))
                if let conversationID = activeConversationID {
                    Task { await refreshStatus(for: conversationID) }
                }
            }
        default:
            break
        }
    }

    private func invalidateMedia() {
        if streamPhase == .playing {
            streamPhase = .connecting
        }
        fallbackFrameImage = nil
        pendingTakeover = nil
        guard ownsControlLease, let conversationID = activeConversationID,
              let configuration, controlEpoch > 0 else { return }
        let epoch = controlEpoch
        handleControlLost(message: nil)
        Task {
            _ = try? await GatewayClient(configuration: configuration).releaseManagedBrowser(
                conversationID: conversationID, clientID: clientID, epoch: epoch
            )
        }
    }

    // swiftlint:disable:next cyclomatic_complexity function_body_length
    private func handleWebBridgeEvent(_ event: BrowserWebBridgeEvent) {
        switch event {
        case .ready:
            if isAppInactive || shouldShowPrivacyShield {
                webBridge.sendPrivacy(active: true)
            }
        case let .signal(signalData):
            guard let requestID = activeRequestID,
                  let configuration, configuration.isUsableForNetwork,
                  let signalObject = try? JSONSerialization.jsonObject(with: signalData)
            else { return }
            let envelope: [String: Any] = [
                "type": "signal",
                "requestId": requestID,
                "signal": signalObject
            ]
            if let payloadData = try? JSONSerialization.data(withJSONObject: envelope, options: []) {
                Task {
                    try? await GatewayClient(configuration: configuration).sendBrowserPreviewPayloadData(payloadData)
                }
            }
        case let .mediaState(state):
            if state == "disconnected" || state == "privacy" || state == "stalled" {
                invalidateMedia()
            } else if state == "waiting", streamPhase == .playing {
                streamPhase = .connecting
            }
        case .playing:
            guard activeRequestID != nil, !isAppInactive, activeStatus?.isPrivacyPaused != true,
                  videoSize != nil else { return }
            streamPhase = .playing
            snapshotFallback = false
            fallbackFrameImage = nil
            resumePendingTakeover()
            snapshotPollTask?.cancel()
            snapshotPollTask = nil
        case .presented, .health, .failed:
            break
        case let .videoSize(width, height):
            videoSize = CGSize(width: width, height: height)
        case let .quality(quality):
            if quality == "snapshot" {
                snapshotFallback = true
                streamPhase = .snapshot
                if activePreviewMode == .managed, let conversationID = activeConversationID {
                    startManagedSnapshotLoop(conversationID: conversationID)
                }
            }
            if let requestID = activeRequestID,
               let configuration, configuration.isUsableForNetwork
            {
                Task {
                    try? await GatewayClient(configuration: configuration).sendBrowserPreview([
                        "type": "quality",
                        "requestId": requestID,
                        "quality": quality
                    ])
                }
            }
        case .dataChannelOpen:
            dataChannelOpen = true
        case .dataChannelClose:
            dataChannelOpen = false
            if ownsControlLease {
                invalidateMedia()
            }
        case let .dataChannelMessage(data):
            handleDataChannelMessage(data)
        case .processTerminated:
            dataChannelOpen = false
            invalidateMedia()
            snapshotFallback = true
            if activePreviewMode == .managed, let conversationID = activeConversationID {
                streamPhase = .snapshot
                startManagedSnapshotLoop(conversationID: conversationID)
            } else {
                streamPhase = .closed("视频渲染进程已重启")
            }
        }
    }

    // swiftlint:disable:next cyclomatic_complexity
    private func handleDataChannelMessage(_ data: Data) {
        struct BaseMessage: Decodable {
            let type: String
            let active: Bool?
            let looksResolved: Bool?
            let code: String?
            let message: String?
            let focus: RemoteFocusInfo?
            let snapshot: BrowserPreviewStatus?
        }

        guard let message = try? JSONDecoder().decode(BaseMessage.self, from: data) else { return }
        switch message.type {
        case "status":
            if let snapshot = message.snapshot, let conversationID = activeConversationID {
                if snapshot.looksResolved == true { looksResolved = true }
                applyAuthoritativeStatus(snapshot, for: conversationID)
            }
        case "takeover_hint":
            if message.looksResolved == true {
                looksResolved = true
            }
        case "focus":
            if let focus = message.focus {
                remoteFocus = focus
            }
        case "privacy_pause":
            let active = message.active == true
            if active, !ownsControlLease {
                streamPhase = .privacyPaused
            } else if !active, streamPhase == .privacyPaused {
                streamPhase = .connecting
                webBridge.sendPrivacy(active: isAppInactive)
            }
        case "error":
            if message.code == "BROWSER_CONTROL_LOST" || message.code == "BROWSER_CONTROL_BUSY" {
                handleControlLost(message: message.message)
            } else if let text = message.message, !text.isEmpty {
                errorMessage = text
            }
        default:
            break
        }
    }

    private func autoOpenKey(for conversationID: String, status: BrowserPreviewStatus?) -> String {
        let sessionPart: String = if let sessionID = status?.browserSessionId, !sessionID.isEmpty {
            sessionID
        } else {
            status?.mode?.rawValue ?? "default"
        }
        return "\(conversationID):\(sessionPart)"
    }

    private func clearDismissedAutoOpen(for conversationID: String) {
        let prefix = "\(conversationID):"
        dismissedAutoOpenKeys = dismissedAutoOpenKeys.filter { !$0.hasPrefix(prefix) }
    }

    private func maybeAutoOpenMiniPiP(for conversationID: String, status: BrowserPreviewStatus) {
        // Muse-aligned UX: render the live mini-browser inline in chat instead of covering messages with an auto-popup PiP.
        // PiP opens only when the user explicitly minimizes from the expanded viewer.
        syncInlineThumbnailLoop(for: conversationID, status: status)
    }

    private func syncInlineThumbnailLoop(for conversationID: String, status: BrowserPreviewStatus?) {
        guard observedConversationID == conversationID,
              presentation == .hidden,
              !isAppInactive,
              !isScreenCaptured,
              let status,
              status.available,
              status.isManaged,
              !status.isStopped,
              !status.isTakeoverPending,
              status.resolvedStatus == .running || status.resolvedStatus == .needsUser,
              !status.isPrivacyPaused
        else {
            if inlineThumbnailConversationID == conversationID || observedConversationID != inlineThumbnailConversationID {
                inlineThumbnailTask?.cancel()
                inlineThumbnailTask = nil
                inlineThumbnailConversationID = nil
            }
            if status?.isPrivacyPaused == true || status?.available == false || status?.resolvedStatus == .ended {
                inlineThumbnailsByConversation.removeValue(forKey: conversationID)
            }
            return
        }
        guard inlineThumbnailConversationID != conversationID || inlineThumbnailTask == nil else { return }
        inlineThumbnailTask?.cancel()
        inlineThumbnailConversationID = conversationID
        inlineThumbnailTask = makeInlineThumbnailTask(for: conversationID)
    }

    private func makeInlineThumbnailTask(for conversationID: String) -> Task<Void, Never> {
        Task { [weak self] in
            var afterSeq = 0
            while !Task.isCancelled {
                guard let self,
                      observedConversationID == conversationID,
                      presentation == .hidden,
                      !isAppInactive,
                      !isScreenCaptured,
                      let configuration, configuration.isUsableForNetwork
                else {
                    return
                }
                do {
                    let response = try await GatewayClient(configuration: configuration).fetchManagedBrowserFrame(
                        conversationID: conversationID,
                        after: afterSeq,
                        clientID: clientID,
                        thumbnail: true
                    )
                    guard !Task.isCancelled else { return }
                    switch response {
                    case let .frame(data, seq, _, _):
                        afterSeq = max(afterSeq, seq)
                        if let image = UIImage(data: data) {
                            inlineThumbnailsByConversation[conversationID] = image
                        }
                        let waiting = statusesByConversation[conversationID]?.resolvedStatus == .needsUser
                        try await Task.sleep(for: .milliseconds(waiting ? 1800 : 500))
                    case .empty:
                        let waiting = statusesByConversation[conversationID]?.resolvedStatus == .needsUser
                        try await Task.sleep(for: .milliseconds(waiting ? 1200 : 400))
                    case .privacyPaused:
                        inlineThumbnailsByConversation.removeValue(forKey: conversationID)
                        try await Task.sleep(for: .milliseconds(800))
                    case .unavailable:
                        inlineThumbnailsByConversation.removeValue(forKey: conversationID)
                        return
                    }
                } catch is CancellationError {
                    return
                } catch {
                    try? await Task.sleep(for: .milliseconds(600))
                }
            }
        }
    }

    private func applyAuthoritativeStatus(_ status: BrowserPreviewStatus, for conversationID: String) {
        if !status.available || status.resolvedStatus == .ended {
            if activeConversationID == conversationID {
                looksResolved = false
            }
            statusesByConversation[conversationID] = status.outcome == nil ? nil : status
            inlineThumbnailsByConversation.removeValue(forKey: conversationID)
            syncInlineThumbnailLoop(for: conversationID, status: nil)
            clearDismissedAutoOpen(for: conversationID)
            if activeConversationID == conversationID {
                closeViewer(releaseRemoteControl: false, markDismissed: false)
            }
            return
        }

        if activeConversationID == conversationID {
            if status.looksResolved == true {
                looksResolved = true
            } else if status.ownControl != true {
                looksResolved = false
            }
        }
        statusesByConversation[conversationID] = status
        maybeAutoOpenMiniPiP(for: conversationID, status: status)
        guard activeConversationID == conversationID else { return }

        if status.isOwnControl {
            ownsControlLease = true
            if let epoch = status.controlEpoch, epoch > 0 {
                controlEpoch = epoch
            }
            if let focus = status.focus {
                remoteFocus = focus
            }
        } else if ownsControlLease {
            handleControlLost(message: nil)
        }

        if !status.isPrivacyPaused, streamPhase == .privacyPaused {
            streamPhase = .connecting
        }
        webBridge.sendPrivacy(active: isAppInactive || shouldShowPrivacyShield)
    }

    private func applyBroadcastStatus(_ status: BrowserPreviewStatus, for conversationID: String) {
        if !status.available || status.resolvedStatus == .ended {
            if activeConversationID == conversationID {
                looksResolved = false
            }
            statusesByConversation[conversationID] = status.outcome == nil ? nil : status
            inlineThumbnailsByConversation.removeValue(forKey: conversationID)
            syncInlineThumbnailLoop(for: conversationID, status: nil)
            clearDismissedAutoOpen(for: conversationID)
            if activeConversationID == conversationID {
                closeViewer(releaseRemoteControl: false, markDismissed: false)
            }
            return
        }

        // Gateway broadcasts `browser.live.updated` neutrally (without actorKey), so preserve our
        // local ownership when the broadcast matches our active control epoch.
        let preserved: BrowserPreviewStatus
        if activeConversationID == conversationID,
           ownsControlLease,
           status.resolvedStatus == .human,
           let epoch = status.controlEpoch,
           epoch == controlEpoch,
           let current = activeStatus, current.browserSessionId == status.browserSessionId
        {
            // Neutral broadcasts have the owner's URL and vault origin redacted.
            preserved = current.updatingOwnControl(
                ownControl: true,
                privacyPaused: false,
                focus: remoteFocus ?? status.focus
            )
        } else {
            preserved = status
            if activeConversationID == conversationID, ownsControlLease,
               status.resolvedStatus != .human || status.controlEpoch != controlEpoch
            {
                handleControlLost(message: nil)
            }
        }

        statusesByConversation[conversationID] = preserved
        maybeAutoOpenMiniPiP(for: conversationID, status: preserved)
        if activeConversationID == conversationID {
            if !preserved.isPrivacyPaused, streamPhase == .privacyPaused {
                streamPhase = .connecting
            }
            webBridge.sendPrivacy(active: isAppInactive || shouldShowPrivacyShield)
        }
    }

    private func handleControlLost(message: String?) {
        controlHeartbeatTask?.cancel()
        controlHeartbeatTask = nil
        looksResolved = false
        ownsControlLease = false
        isKeyboardForcedOpen = false
        isSliderDragMode = false
        remoteFocus = nil
        if presentation == .takeover {
            presentation = .fullWatch
        }
        if let message, !message.isEmpty {
            errorMessage = message
        }
    }

    private func closeReasonText(_ reason: String?) -> String {
        switch reason {
        case "busy": "当前预览通道繁忙，请稍后重试"
        case "expired": "浏览器预览连接已过期"
        case "unavailable": "浏览器实时画面暂不可用"
        default: "浏览器实时画面已结束"
        }
    }
}
