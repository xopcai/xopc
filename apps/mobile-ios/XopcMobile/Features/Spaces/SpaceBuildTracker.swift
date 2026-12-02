import Foundation
import Observation
import UserNotifications

@MainActor
@Observable
final class SpaceBuildTracker {
    private(set) var jobs: [MobileAppBuildJob] = []
    private(set) var completedBannerJob: MobileAppBuildJob?
    private(set) var recentlyReadyAppIDs: Set<String> = []
    var watchingJobID: String?

    private var knownStageByJobID: [String: MobileAppBuildStage] = [:]
    private var pollTask: Task<Void, Never>?
    private var bannerDismissTask: Task<Void, Never>?
    private var activeScope = ""

    var activeCreationJobs: [MobileAppBuildJob] {
        jobs.filter { $0.mode != "refine" && !$0.stage.isTerminal }
    }

    func activeJob(forAppID appID: String) -> MobileAppBuildJob? {
        jobs.first { $0.appId == appID && !$0.stage.isTerminal }
    }

    func latestJob(forAppID appID: String) -> MobileAppBuildJob? {
        jobs.first { $0.appId == appID }
    }

    func pendingUpdateJob(forAppID appID: String, currentReleaseID: String?) -> MobileAppBuildJob? {
        jobs.first { job in
            job.appId == appID
                && job.mode == "refine"
                && job.stage == .ready
                && job.releaseId != nil
                && job.releaseId != currentReleaseID
        }
    }

    func clearRecentlyReady(appID: String) {
        recentlyReadyAppIDs.remove(appID)
        if completedBannerJob?.appId == appID {
            dismissCompletedBanner()
        }
    }

    func dismissCompletedBanner() {
        bannerDismissTask?.cancel()
        bannerDismissTask = nil
        completedBannerJob = nil
    }

    func upsertLocalJob(_ job: MobileAppBuildJob, configuration: GatewayConfiguration) {
        applyJobs([job] + jobs.filter { $0.jobId != job.jobId }, configuration: configuration)
    }

    func removeJob(appID: String) {
        jobs.removeAll { $0.appId == appID }
        if completedBannerJob?.appId == appID {
            dismissCompletedBanner()
        }
        recentlyReadyAppIDs.remove(appID)
    }

    func refresh(
        using configuration: GatewayConfiguration,
        onReadyApp: (@MainActor () async -> Void)? = nil
    ) async {
        let scope = ComposerDraftStore.accountScope(configuration)
        if scope != activeScope {
            activeScope = scope
            jobs = []
            knownStageByJobID = [:]
            completedBannerJob = nil
            recentlyReadyAppIDs = []
            pollTask?.cancel()
            pollTask = nil
        }
        guard !configuration.token.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }

        do {
            let fetched = try await GatewayClient(configuration: configuration).fetchMobileBuildJobs()
            let becameReady = applyJobs(fetched, configuration: configuration)
            if becameReady, let onReadyApp {
                await onReadyApp()
            }
        } catch {
            // Keep cached jobs on transient network error.
        }
    }

    @discardableResult
    func applyJobs(_ incoming: [MobileAppBuildJob], configuration: GatewayConfiguration) -> Bool {
        var becameReady = false
        for job in incoming {
            let previousStage = knownStageByJobID[job.jobId]
            knownStageByJobID[job.jobId] = job.stage

            if job.stage == .ready && previousStage != .ready {
                becameReady = true
                if job.mode != "refine" {
                    recentlyReadyAppIDs.insert(job.appId)
                    if watchingJobID != job.jobId {
                        presentCompletedBanner(job)
                        postLocalReadyNotification(job)
                    }
                }
            } else if job.stage == .permissionRequired && previousStage != .permissionRequired {
                if watchingJobID != job.jobId {
                    presentCompletedBanner(job)
                    postLocalReadyNotification(job)
                }
            }
        }
        jobs = incoming.sorted { $0.updatedAtMs > $1.updatedAtMs }
        syncPolling(using: configuration)
        return becameReady
    }

    private func presentCompletedBanner(_ job: MobileAppBuildJob) {
        bannerDismissTask?.cancel()
        completedBannerJob = job
        bannerDismissTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(6))
            guard !Task.isCancelled else { return }
            self?.completedBannerJob = nil
        }
    }

    private func postLocalReadyNotification(_ job: MobileAppBuildJob) {
        let content = UNMutableNotificationContent()
        let iconPrefix = job.previewMeta.icon.map { "\($0) " } ?? ""
        if job.stage == .permissionRequired {
            content.title = "\(iconPrefix)「\(job.previewMeta.name)」待确认权限"
            content.body = "应用已制作完成，点此确认权限后立即使用。"
        } else {
            content.title = "\(iconPrefix)「\(job.previewMeta.name)」已做好"
            content.body = (job.seedRecordCount ?? 0) > 0
                ? "已准备好示例数据，轻点立即体验。"
                : "轻点立即打开你的专属应用。"
        }
        content.sound = .default
        content.userInfo = ["spaceExtensionId": job.extensionId, "spaceAppId": job.appId]
        let request = UNNotificationRequest(
            identifier: "xopc.space.ready.\(job.jobId)",
            content: content,
            trigger: nil
        )
        UNUserNotificationCenter.current().add(request)
    }

    private func syncPolling(using configuration: GatewayConfiguration) {
        let hasInFlight = jobs.contains { $0.stage.isInFlight }
        if hasInFlight {
            guard pollTask == nil else { return }
            pollTask = Task { [weak self] in
                while !Task.isCancelled {
                    try? await Task.sleep(for: .seconds(2))
                    guard !Task.isCancelled, let self else { break }
                    await self.refresh(using: configuration)
                    if !self.jobs.contains(where: { $0.stage.isInFlight }) {
                        break
                    }
                }
                self?.pollTask = nil
            }
        } else {
            pollTask?.cancel()
            pollTask = nil
        }
    }
}
