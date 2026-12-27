import AVFAudio
import Foundation
import os
#if !XOPC_DISABLE_CALLKIT
    import CallKit
#endif

/// Persistent configuration and region/build guard for foreground-initiated VoIP CallKit integration.
/// Never uses PushKit or `voip` background mode; when disabled or restricted, callers silently fall back
/// to standard `AVAudioSession` background audio.
enum CallKitPreferences {
    static let enabledKey = "xopc.voice.callKitEnabled"
    static let restrictedRegionCodes: Set<String> = ["CN", "CHN"]

    /// Compile-time kill switch (pass `-DXOPC_DISABLE_CALLKIT` for China App Store builds).
    static var isEnabledByBuild: Bool {
        #if XOPC_DISABLE_CALLKIT
            false
        #else
            true
        #endif
    }

    static func currentRegionCode() -> String? {
        Locale.current.region?.identifier
    }

    static func isRegionAllowed(regionCode: String?) -> Bool {
        guard let normalized = regionCode?.trimmingCharacters(in: .whitespacesAndNewlines).uppercased(),
              !normalized.isEmpty
        else { return true }
        return !restrictedRegionCodes.contains(normalized)
    }

    static func defaultEnabled(regionCode: String? = currentRegionCode()) -> Bool {
        isEnabledByBuild && isRegionAllowed(regionCode: regionCode)
    }

    static func isToggleAvailable(regionCode: String? = currentRegionCode()) -> Bool {
        isEnabledByBuild && isRegionAllowed(regionCode: regionCode)
    }

    static func isEnabled(
        defaults: UserDefaults = .standard,
        regionCode: String? = currentRegionCode()
    ) -> Bool {
        guard isEnabledByBuild, isRegionAllowed(regionCode: regionCode) else {
            return false
        }
        if defaults.object(forKey: enabledKey) == nil {
            return true
        }
        return defaults.bool(forKey: enabledKey)
    }

    static func setEnabled(_ enabled: Bool, defaults: UserDefaults = .standard) {
        defaults.set(enabled, forKey: enabledKey)
    }
}

enum CallKitEndReason: Equatable, Sendable {
    case localHangup
    case remoteEnded
    case failed
    case unanswered
}

enum CallKitBackendEvent: Equatable, Sendable {
    case started(UUID)
    case muteChanged(UUID, Bool)
    case holdChanged(UUID, Bool)
    case endedBySystem(UUID)
    case audioSessionActivated
    case audioSessionDeactivated
    case providerReset
}

@MainActor
protocol CallKitBackend: AnyObject {
    var onEvent: (@MainActor (CallKitBackendEvent) -> Void)? { get set }

    func startOutgoingCall(uuid: UUID, handle: String, displayName: String) async throws
    func reportOutgoingCallConnecting(uuid: UUID, startedAt: Date)
    func reportOutgoingCallConnected(uuid: UUID, connectedAt: Date)
    func reportCallUpdated(uuid: UUID, displayName: String)
    func setMuted(uuid: UUID, muted: Bool) async throws
    func setHeld(uuid: UUID, onHold: Bool) async throws
    func endCall(uuid: UUID, reason: CallKitEndReason) async throws
    func invalidate()
}

#if !XOPC_DISABLE_CALLKIT
    private extension CallKitEndReason {
        var cxReason: CXCallEndedReason? {
            switch self {
            case .localHangup: nil
            case .remoteEnded: .remoteEnded
            case .failed: .failed
            case .unanswered: .unanswered
            }
        }
    }

    /// Real iOS `CXProvider` + `CXCallController` backend for foreground-initiated outgoing calls.
    /// Lazily constructs CallKit objects only when a call actually starts, so disabled or region-guarded
    /// sessions never instantiate CallKit telephony objects.
    @MainActor
    final class SystemCallKitBackend: CallKitBackend {
        var onEvent: (@MainActor (CallKitBackendEvent) -> Void)?

        private var provider: CXProvider?
        private var callController: CXCallController?
        private var delegateProxy: ProviderDelegateProxy?
        private let delegateQueue = DispatchQueue(label: "ai.xopc.mobile.voice.callkit", qos: .userInteractive)

        func startOutgoingCall(uuid: UUID, handle: String, displayName: String) async throws {
            let (provider, controller) = ensureProviderAndController()
            let sanitizedHandle = handle.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "xopc" : handle
            let cxHandle = CXHandle(type: .generic, value: sanitizedHandle)
            let startAction = CXStartCallAction(call: uuid, handle: cxHandle)
            startAction.isVideo = false
            startAction.contactIdentifier = displayName
            let transaction = CXTransaction(action: startAction)
            try await request(transaction, on: controller)

            let update = CXCallUpdate()
            update.remoteHandle = cxHandle
            update.localizedCallerName = displayName
            update.hasVideo = false
            update.supportsHolding = true
            update.supportsGrouping = false
            update.supportsUngrouping = false
            update.supportsDTMF = false
            provider.reportCall(with: uuid, updated: update)
        }

        func reportOutgoingCallConnecting(uuid: UUID, startedAt: Date) {
            provider?.reportOutgoingCall(with: uuid, startedConnectingAt: startedAt)
        }

        func reportOutgoingCallConnected(uuid: UUID, connectedAt: Date) {
            provider?.reportOutgoingCall(with: uuid, connectedAt: connectedAt)
        }

        func reportCallUpdated(uuid: UUID, displayName: String) {
            guard let provider else { return }
            let update = CXCallUpdate()
            update.localizedCallerName = displayName
            update.hasVideo = false
            update.supportsHolding = true
            update.supportsGrouping = false
            update.supportsUngrouping = false
            update.supportsDTMF = false
            provider.reportCall(with: uuid, updated: update)
        }

        func setMuted(uuid: UUID, muted: Bool) async throws {
            guard let controller = callController else { return }
            let action = CXSetMutedCallAction(call: uuid, muted: muted)
            try await request(CXTransaction(action: action), on: controller)
        }

        func setHeld(uuid: UUID, onHold: Bool) async throws {
            guard let controller = callController else { return }
            let action = CXSetHeldCallAction(call: uuid, onHold: onHold)
            try await request(CXTransaction(action: action), on: controller)
        }

        func endCall(uuid: UUID, reason: CallKitEndReason) async throws {
            if let cxReason = reason.cxReason {
                provider?.reportCall(with: uuid, endedAt: Date(), reason: cxReason)
                return
            }
            guard let controller = callController else { return }
            let action = CXEndCallAction(call: uuid)
            try await request(CXTransaction(action: action), on: controller)
        }

        func invalidate() {
            provider?.invalidate()
            provider = nil
            callController = nil
            delegateProxy = nil
        }

        private func ensureProviderAndController() -> (CXProvider, CXCallController) {
            if let provider, let callController {
                return (provider, callController)
            }
            let configuration = CXProviderConfiguration()
            configuration.supportsVideo = false
            configuration.maximumCallsPerCallGroup = 1
            configuration.maximumCallGroups = 1
            configuration.supportedHandleTypes = [.generic]
            configuration.includesCallsInRecents = false

            let newProvider = CXProvider(configuration: configuration)
            let proxy = ProviderDelegateProxy { [weak self] event in
                Task { @MainActor [weak self] in
                    self?.onEvent?(event)
                }
            }
            newProvider.setDelegate(proxy, queue: delegateQueue)
            let newController = CXCallController(queue: delegateQueue)

            provider = newProvider
            callController = newController
            delegateProxy = proxy
            return (newProvider, newController)
        }

        private func request(
            _ transaction: CXTransaction,
            on controller: CXCallController
        ) async throws {
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
                controller.request(transaction) { error in
                    if let error {
                        continuation.resume(throwing: error)
                    } else {
                        continuation.resume()
                    }
                }
            }
        }

        private final class ProviderDelegateProxy: NSObject, CXProviderDelegate, @unchecked Sendable {
            private let emit: @Sendable (CallKitBackendEvent) -> Void

            init(emit: @escaping @Sendable (CallKitBackendEvent) -> Void) {
                self.emit = emit
            }

            func providerDidReset(_: CXProvider) {
                emit(.providerReset)
            }

            func provider(_: CXProvider, perform action: CXStartCallAction) {
                let uuid = action.callUUID
                action.fulfill()
                emit(.started(uuid))
            }

            func provider(_: CXProvider, perform action: CXSetMutedCallAction) {
                let uuid = action.callUUID
                let muted = action.isMuted
                action.fulfill()
                emit(.muteChanged(uuid, muted))
            }

            func provider(_: CXProvider, perform action: CXSetHeldCallAction) {
                let uuid = action.callUUID
                let onHold = action.isOnHold
                action.fulfill()
                emit(.holdChanged(uuid, onHold))
            }

            func provider(_: CXProvider, perform action: CXEndCallAction) {
                let uuid = action.callUUID
                action.fulfill()
                emit(.endedBySystem(uuid))
            }

            func provider(_: CXProvider, didActivate _: AVAudioSession) {
                emit(.audioSessionActivated)
            }

            func provider(_: CXProvider, didDeactivate _: AVAudioSession) {
                emit(.audioSessionDeactivated)
            }
        }
    }
#else
    /// No-op stub compiled when `-DXOPC_DISABLE_CALLKIT` is set (China App Store builds),
    /// ensuring zero `CallKit` / `CXProvider` symbols are imported or linked.
    @MainActor
    final class SystemCallKitBackend: CallKitBackend {
        var onEvent: (@MainActor (CallKitBackendEvent) -> Void)?

        func startOutgoingCall(uuid _: UUID, handle _: String, displayName _: String) async throws {
            throw CallKitCoordinatorError.disabledByBuild
        }

        func reportOutgoingCallConnecting(uuid _: UUID, startedAt _: Date) {}
        func reportOutgoingCallConnected(uuid _: UUID, connectedAt _: Date) {}
        func reportCallUpdated(uuid _: UUID, displayName _: String) {}
        func setMuted(uuid _: UUID, muted _: Bool) async throws {}
        func setHeld(uuid _: UUID, onHold _: Bool) async throws {}
        func endCall(uuid _: UUID, reason _: CallKitEndReason) async throws {}
        func invalidate() {}
    }
#endif

enum CallKitCoordinatorError: Error, Equatable, Sendable {
    case disabledByBuild
}

/// Coordinates foreground-initiated outgoing CallKit calls with `RealtimeVoiceCall`.
/// Handles configurable opt-out, region guards, silent fallback on CallKit failure,
/// and bidirectional mute/hold/end synchronization without feedback loops.
@MainActor
final class CallKitCoordinator {
    private static let logger = Logger(subsystem: "ai.xopc.mobile", category: "CallKitCoordinator")

    private let backend: any CallKitBackend
    private let defaults: UserDefaults
    private let regionCodeProvider: @Sendable () -> String?
    private let buildEnabledProvider: @Sendable () -> Bool

    private(set) var activeCallUUID: UUID?
    private(set) var isMuted = false
    private(set) var isOnHold = false
    private(set) var isAudioSessionActive = false
    private var locallyEndingCallUUID: UUID?

    var onMuteChanged: (@MainActor (Bool) -> Void)?
    var onHoldChanged: (@MainActor (Bool) -> Void)?
    var onEndedBySystem: (@MainActor () -> Void)?
    var onAudioSessionActivated: (@MainActor () -> Void)?
    var onAudioSessionDeactivated: (@MainActor () -> Void)?

    var isActive: Bool {
        activeCallUUID != nil
    }

    var isEffectivelyEnabled: Bool {
        guard buildEnabledProvider(),
              CallKitPreferences.isRegionAllowed(regionCode: regionCodeProvider())
        else { return false }
        if defaults.object(forKey: CallKitPreferences.enabledKey) == nil {
            return true
        }
        return defaults.bool(forKey: CallKitPreferences.enabledKey)
    }

    init(
        backend: (any CallKitBackend)? = nil,
        defaults: UserDefaults = .standard,
        regionCodeProvider: @escaping @Sendable () -> String? = CallKitPreferences.currentRegionCode,
        buildEnabledProvider: @escaping @Sendable () -> Bool = { CallKitPreferences.isEnabledByBuild }
    ) {
        self.backend = backend ?? SystemCallKitBackend()
        self.defaults = defaults
        self.regionCodeProvider = regionCodeProvider
        self.buildEnabledProvider = buildEnabledProvider
        self.backend.onEvent = { [weak self] event in
            self?.handleBackendEvent(event)
        }
    }

    /// Starts a foreground-initiated outgoing CallKit session if enabled and allowed.
    /// Returns `true` if CallKit is active, or `false` if disabled/restricted/failed (silent fallback).
    @discardableResult
    func startOutgoingCall(handle: String, displayName: String) async -> Bool {
        guard isEffectivelyEnabled else { return false }
        if let existingUUID = activeCallUUID {
            backend.reportCallUpdated(uuid: existingUUID, displayName: displayName)
            return true
        }

        let uuid = UUID()
        activeCallUUID = uuid
        isMuted = false
        isOnHold = false
        locallyEndingCallUUID = nil

        do {
            try await backend.startOutgoingCall(uuid: uuid, handle: handle, displayName: displayName)
            guard activeCallUUID == uuid else { return false }
            backend.reportOutgoingCallConnecting(uuid: uuid, startedAt: Date())
            return true
        } catch {
            Self.logger.notice("CallKit start failed, falling back to AVAudioSession: \(error.localizedDescription, privacy: .public)")
            if activeCallUUID == uuid {
                activeCallUUID = nil
            }
            isAudioSessionActive = false
            return false
        }
    }

    func reportConnected(at date: Date = Date()) {
        guard let uuid = activeCallUUID else { return }
        backend.reportOutgoingCallConnected(uuid: uuid, connectedAt: date)
    }

    func updateDisplayName(_ displayName: String) {
        guard let uuid = activeCallUUID else { return }
        backend.reportCallUpdated(uuid: uuid, displayName: displayName)
    }

    /// App -> CallKit mute sync (e.g., user tapped in-app Mute button).
    func syncMuted(_ muted: Bool) async {
        guard let uuid = activeCallUUID, isMuted != muted else { return }
        isMuted = muted
        do {
            try await backend.setMuted(uuid: uuid, muted: muted)
        } catch {
            Self.logger.debug("CallKit syncMuted failed: \(error.localizedDescription, privacy: .public)")
        }
    }

    /// App -> CallKit hold sync.
    func syncHeld(_ onHold: Bool) async {
        guard let uuid = activeCallUUID, isOnHold != onHold else { return }
        isOnHold = onHold
        do {
            try await backend.setHeld(uuid: uuid, onHold: onHold)
        } catch {
            Self.logger.debug("CallKit syncHeld failed: \(error.localizedDescription, privacy: .public)")
        }
    }

    /// App -> CallKit end call.
    func endCall(reason: CallKitEndReason = .localHangup) async {
        guard let uuid = activeCallUUID else { return }
        activeCallUUID = nil
        locallyEndingCallUUID = uuid
        isMuted = false
        isOnHold = false
        isAudioSessionActive = false
        do {
            try await backend.endCall(uuid: uuid, reason: reason)
        } catch {
            Self.logger.debug("CallKit endCall failed: \(error.localizedDescription, privacy: .public)")
        }
    }

    func invalidate() {
        activeCallUUID = nil
        locallyEndingCallUUID = nil
        isMuted = false
        isOnHold = false
        isAudioSessionActive = false
        backend.invalidate()
    }

    private func handleBackendEvent(_ event: CallKitBackendEvent) {
        switch event {
        case .started:
            break
        case let .muteChanged(uuid, muted):
            handleSystemMute(uuid: uuid, muted: muted)
        case let .holdChanged(uuid, onHold):
            handleSystemHold(uuid: uuid, onHold: onHold)
        case let .endedBySystem(uuid):
            handleSystemEnded(uuid: uuid)
        case .audioSessionActivated:
            isAudioSessionActive = true
            onAudioSessionActivated?()
        case .audioSessionDeactivated:
            isAudioSessionActive = false
            onAudioSessionDeactivated?()
        case .providerReset:
            handleProviderReset()
        }
    }

    private func handleSystemMute(uuid: UUID, muted: Bool) {
        guard uuid == activeCallUUID, isMuted != muted else { return }
        isMuted = muted
        onMuteChanged?(muted)
    }

    private func handleSystemHold(uuid: UUID, onHold: Bool) {
        guard uuid == activeCallUUID, isOnHold != onHold else { return }
        isOnHold = onHold
        onHoldChanged?(onHold)
    }

    private func handleSystemEnded(uuid: UUID) {
        if locallyEndingCallUUID == uuid {
            locallyEndingCallUUID = nil
            return
        }
        guard uuid == activeCallUUID else { return }
        clearCallState()
        onEndedBySystem?()
    }

    private func handleProviderReset() {
        let hadActiveCall = activeCallUUID != nil
        clearCallState()
        locallyEndingCallUUID = nil
        if hadActiveCall {
            onEndedBySystem?()
        }
    }

    private func clearCallState() {
        activeCallUUID = nil
        isMuted = false
        isOnHold = false
        isAudioSessionActive = false
    }
}
