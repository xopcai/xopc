import Foundation
import os

enum NetworkQuality: String, Equatable, Sendable {
    case good, degraded, poor, offline
}

enum RequestPriority: String, Equatable, Sendable {
    case p0Critical = "p0_critical"
    case p1Visible = "p1_visible"
    case p2Background = "p2_background"
}

struct ImageCompressionTarget: Equatable, Sendable {
    let maxDimension: Int
    let targetBytes: Int
    let quality: Int
}

struct AdaptiveNetworkPolicy: Equatable, Sendable {
    let quality: NetworkQuality
    let pingIntervalMs: Int64
    let quickProbeTimeoutMs: Int64
    let remoteSilentFloorMs: Int64
    let tolerateProbeMiss: Bool
    let maxTotalConcurrency: Int
    let maxP2Concurrency: Int
    let pauseP2Background: Bool
    let interactiveDeadlineMs: Int64
    let uploadChunkBytes: Int
    let imageTarget: ImageCompressionTarget

    private static let goodPolicy = Self(
        quality: .good,
        pingIntervalMs: 15000,
        quickProbeTimeoutMs: 3000,
        remoteSilentFloorMs: 2500,
        tolerateProbeMiss: false,
        maxTotalConcurrency: 8,
        maxP2Concurrency: 4,
        pauseP2Background: false,
        interactiveDeadlineMs: 12000,
        uploadChunkBytes: 512 * 1024,
        imageTarget: ImageCompressionTarget(maxDimension: 2048, targetBytes: 2 * 1024 * 1024, quality: 85)
    )

    private static let degradedPolicy = Self(
        quality: .degraded,
        pingIntervalMs: 15000,
        quickProbeTimeoutMs: 5000,
        remoteSilentFloorMs: 3000,
        tolerateProbeMiss: false,
        maxTotalConcurrency: 4,
        maxP2Concurrency: 1,
        pauseP2Background: false,
        interactiveDeadlineMs: 15000,
        uploadChunkBytes: 256 * 1024,
        imageTarget: ImageCompressionTarget(maxDimension: 1600, targetBytes: 1024 * 1024, quality: 74)
    )

    private static let poorPolicy = Self(
        quality: .poor,
        pingIntervalMs: 18000,
        quickProbeTimeoutMs: 8000,
        remoteSilentFloorMs: 4000,
        tolerateProbeMiss: true,
        maxTotalConcurrency: 2,
        maxP2Concurrency: 0,
        pauseP2Background: true,
        interactiveDeadlineMs: 15000,
        uploadChunkBytes: 128 * 1024,
        imageTarget: ImageCompressionTarget(maxDimension: 1280, targetBytes: 400 * 1024, quality: 64)
    )

    private static let offlinePolicy = Self(
        quality: .offline,
        pingIntervalMs: 25000,
        quickProbeTimeoutMs: 3000,
        remoteSilentFloorMs: 2500,
        tolerateProbeMiss: false,
        maxTotalConcurrency: 0,
        maxP2Concurrency: 0,
        pauseP2Background: true,
        interactiveDeadlineMs: 0,
        uploadChunkBytes: 128 * 1024,
        imageTarget: ImageCompressionTarget(maxDimension: 1280, targetBytes: 400 * 1024, quality: 64)
    )

    static func forQuality(_ quality: NetworkQuality) -> Self {
        switch quality {
        case .good: goodPolicy
        case .degraded: degradedPolicy
        case .poor: poorPolicy
        case .offline: offlinePolicy
        }
    }
}

actor XopcNetBridge {
    static let shared = XopcNetBridge(publishSnapshot: true)
    private static let sharedPolicySnapshot = OSAllocatedUnfairLock(initialState: AdaptiveNetworkPolicy.forQuality(.good))

    nonisolated static func currentPolicySnapshot() -> AdaptiveNetworkPolicy {
        sharedPolicySnapshot.withLock { $0 }
    }

    private struct Sample {
        let atMs: Int64
        let failed: Bool
    }

    private let publishSnapshot: Bool
    private let windowMs: Int64 = 30000
    private let maxSamples = 24
    private let upgradeStableMs: Int64 = 10000

    private var environment: NetworkEnvironment = .other
    private var offline = false
    private var constrained = false
    private var ewmaRttMs: Double?
    private var samples: [Sample] = []
    private var currentQuality: NetworkQuality = .good
    private var lastDowngradeAtMs: Int64 = 0

    init(publishSnapshot: Bool = false) {
        self.publishSnapshot = publishSnapshot
    }

    func quality() -> NetworkQuality {
        currentQuality
    }

    func policy() -> AdaptiveNetworkPolicy {
        AdaptiveNetworkPolicy.forQuality(currentQuality)
    }

    @discardableResult
    func updateOsState(
        environment: NetworkEnvironment,
        offline: Bool = false,
        constrained: Bool = false,
        nowMs: Int64 = Int64(Date().timeIntervalSince1970 * 1000)
    ) -> NetworkQuality {
        let envChanged = self.environment != environment || self.offline != offline
        self.environment = environment
        self.offline = offline
        self.constrained = constrained
        if envChanged {
            samples.removeAll()
            ewmaRttMs = nil
            lastDowngradeAtMs = 0
        }
        return recompute(nowMs: nowMs, immediateUpgrade: envChanged)
    }

    @discardableResult
    func recordSample(
        rttMs: Int64? = nil,
        failed: Bool = false,
        nowMs: Int64 = Int64(Date().timeIntervalSince1970 * 1000)
    ) -> NetworkQuality {
        prune(nowMs: nowMs)
        if samples.count >= maxSamples {
            samples.removeFirst()
        }
        samples.append(Sample(atMs: nowMs, failed: failed))
        if !failed, let rttMs {
            ewmaRttMs = ewmaRttMs.map { $0 * 0.7 + Double(rttMs) * 0.3 } ?? Double(rttMs)
        }
        return recompute(nowMs: nowMs, immediateUpgrade: false)
    }

    private func prune(nowMs: Int64) {
        samples.removeAll { nowMs - $0.atMs > windowMs }
    }

    private func failureRate(nowMs: Int64) -> Double {
        prune(nowMs: nowMs)
        guard !samples.isEmpty else { return 0 }
        let failedCount = samples.filter(\.failed).count
        return Double(failedCount) / Double(samples.count)
    }

    private func rank(_ quality: NetworkQuality) -> Int {
        switch quality {
        case .good: 3
        case .degraded: 2
        case .poor: 1
        case .offline: 0
        }
    }

    private func recompute(nowMs: Int64, immediateUpgrade: Bool) -> NetworkQuality {
        let raw: NetworkQuality
        if offline {
            raw = .offline
        } else if constrained {
            raw = .poor
        } else {
            let rtt = ewmaRttMs ?? 0
            let rate = failureRate(nowMs: nowMs)
            if rtt > 800 || rate > 0.10 {
                raw = .poor
            } else if rtt >= 250 || rate >= 0.02 {
                raw = .degraded
            } else {
                raw = .good
            }
        }
        if immediateUpgrade || currentQuality == .offline || raw == .offline {
            currentQuality = raw
            if rank(raw) < rank(.good) {
                lastDowngradeAtMs = nowMs
            }
        } else if rank(raw) < rank(currentQuality) {
            currentQuality = raw
            lastDowngradeAtMs = nowMs
        } else if rank(raw) > rank(currentQuality), nowMs - lastDowngradeAtMs >= upgradeStableMs {
            currentQuality = raw
        }
        if publishSnapshot {
            let nextPolicy = AdaptiveNetworkPolicy.forQuality(currentQuality)
            Self.sharedPolicySnapshot.withLock { $0 = nextPolicy }
        }
        return currentQuality
    }
}

extension ImageUploadOptimizer {
    static func optimizeForCurrentQuality(
        data: Data,
        name: String,
        mimeType: String,
        hardMaxBytes: Int = ImageUploadOptimizer.targetBytes
    ) -> OptimizedImageUpload {
        let policy = XopcNetBridge.currentPolicySnapshot()
        let effectiveTarget = min(policy.imageTarget.targetBytes, hardMaxBytes)
        let skipBelow = policy.quality == .poor ? min(skipBelowBytes, effectiveTarget) : skipBelowBytes
        return optimize(
            data: data,
            name: name,
            mimeType: mimeType,
            targetBytes: effectiveTarget,
            maxDimension: policy.imageTarget.maxDimension,
            hardMaxBytes: hardMaxBytes,
            skipBelowBytes: skipBelow
        )
    }

    static func optimizeFileForCurrentQuality(
        at url: URL,
        name: String,
        mimeType: String,
        hardMaxBytes: Int = ImageUploadOptimizer.targetBytes
    ) throws -> OptimizedImageUpload {
        let policy = XopcNetBridge.currentPolicySnapshot()
        let effectiveTarget = min(policy.imageTarget.targetBytes, hardMaxBytes)
        let skipBelow = policy.quality == .poor ? min(skipBelowBytes, effectiveTarget) : skipBelowBytes
        return try optimizeFile(
            at: url,
            name: name,
            mimeType: mimeType,
            targetBytes: effectiveTarget,
            maxDimension: policy.imageTarget.maxDimension,
            hardMaxBytes: hardMaxBytes,
            skipBelowBytes: skipBelow
        )
    }
}
