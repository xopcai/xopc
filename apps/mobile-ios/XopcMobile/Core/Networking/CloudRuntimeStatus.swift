import Foundation
import Observation

@MainActor
@Observable
final class CloudRuntimeStatus {
    static let shared = CloudRuntimeStatus()

    private(set) var isWaking = false
    private(set) var wakeStartedAt: Date?
    private(set) var insufficientCredits = false
    private(set) var insufficientCreditsMessage: String?
    private(set) var bootstrap: CloudBootstrapPayload?

    private var activeWakeCount = 0
    private var tokenRefreshHandler: (@Sendable (String) async -> String?)?
    private var inFlightRefreshTask: Task<String?, Never>?

    func registerTokenRefreshHandler(_ handler: @escaping @Sendable (String) async -> String?) {
        tokenRefreshHandler = handler
    }

    func beginWake() {
        activeWakeCount += 1
        if !isWaking {
            isWaking = true
            wakeStartedAt = Date()
        }
    }

    func endWake(succeeded: Bool) {
        activeWakeCount = max(0, activeWakeCount - 1)
        if succeeded || activeWakeCount == 0 {
            activeWakeCount = 0
            isWaking = false
            wakeStartedAt = nil
        }
        if succeeded {
            insufficientCredits = false
            insufficientCreditsMessage = nil
        }
    }

    func markInsufficientCredits(message: String?) {
        activeWakeCount = 0
        isWaking = false
        wakeStartedAt = nil
        insufficientCredits = true
        insufficientCreditsMessage = message
    }

    func dismissInsufficientCredits() {
        insufficientCredits = false
        insufficientCreditsMessage = nil
    }

    func updateBootstrap(_ payload: CloudBootstrapPayload?) {
        bootstrap = payload
        if let payload, !payload.credits.isDepleted {
            insufficientCredits = false
            insufficientCreditsMessage = nil
        }
    }

    func reset() {
        activeWakeCount = 0
        isWaking = false
        wakeStartedAt = nil
        insufficientCredits = false
        insufficientCreditsMessage = nil
        bootstrap = nil
    }

    /// Singleflight refresh when a Cloud HTTP request hits 401.
    func refreshAccessToken(forProfileID profileID: String) async -> String? {
        if let existing = inFlightRefreshTask {
            return await existing.value
        }
        guard let handler = tokenRefreshHandler else { return nil }
        let task = Task<String?, Never> {
            await handler(profileID)
        }
        inFlightRefreshTask = task
        let result = await task.value
        inFlightRefreshTask = nil
        return result
    }
}
