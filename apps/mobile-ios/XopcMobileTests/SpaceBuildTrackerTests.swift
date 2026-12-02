import Foundation
import Testing
@testable import XopcMobile

@MainActor
struct SpaceBuildTrackerTests {
    private let config = GatewayConfiguration(baseURL: URL(string: "http://127.0.0.1:18790")!, token: "test-token")

    private func makeJob(
        jobId: String = "job-1",
        appId: String = "app-1",
        extensionId: String = "local-coffee-1234abcd",
        mode: String = "create",
        stage: MobileAppBuildStage = .structure,
        releaseId: String? = nil,
        previousReleaseId: String? = nil
    ) -> MobileAppBuildJob {
        MobileAppBuildJob(
            jobId: jobId,
            appId: appId,
            extensionId: extensionId,
            mode: mode,
            stage: stage,
            progress: stage == .ready ? 1.0 : 0.4,
            label: "制作中",
            previewMeta: MobileAppBuildPreviewMeta(name: "咖啡因追踪器", icon: "☕️", collections: ["coffee_logs"]),
            releaseId: releaseId,
            previousReleaseId: previousReleaseId,
            seedRecordCount: stage == .ready ? 3 : nil
        )
    }

    @Test func presentsCompletedBannerOnlyWhenNotActivelyWatching() {
        let tracker = SpaceBuildTracker()
        tracker.applyJobs([makeJob(stage: .composeUI)], configuration: config)
        #expect(tracker.activeCreationJobs.count == 1)
        #expect(tracker.completedBannerJob == nil)

        // Transition to ready while minimized (watchingJobID == nil) -> shows banner.
        tracker.applyJobs([makeJob(stage: .ready, releaseId: "rel-1")], configuration: config)
        #expect(tracker.completedBannerJob?.jobId == "job-1")
        #expect(tracker.recentlyReadyAppIDs.contains("app-1"))

        tracker.clearRecentlyReady(appID: "app-1")
        #expect(tracker.completedBannerJob == nil)
        #expect(!tracker.recentlyReadyAppIDs.contains("app-1"))
    }

    @Test func suppressesBannerWhenUserIsWatchingBuildStage() {
        let tracker = SpaceBuildTracker()
        tracker.watchingJobID = "job-2"
        tracker.applyJobs([makeJob(jobId: "job-2", appId: "app-2", stage: .composeUI)], configuration: config)
        tracker.applyJobs([makeJob(jobId: "job-2", appId: "app-2", stage: .ready, releaseId: "rel-2")], configuration: config)
        #expect(tracker.completedBannerJob == nil)
        #expect(tracker.recentlyReadyAppIDs.contains("app-2"))
    }

    @Test func detectsPendingRefineUpdateOnlyWhenReleaseDiffers() {
        let tracker = SpaceBuildTracker()
        let refineJob = makeJob(
            jobId: "job-r1",
            appId: "app-1",
            mode: "refine",
            stage: .ready,
            releaseId: "rel-2",
            previousReleaseId: "rel-1"
        )
        tracker.applyJobs([refineJob], configuration: config)

        #expect(tracker.pendingUpdateJob(forAppID: "app-1", currentReleaseID: "rel-1")?.releaseId == "rel-2")
        #expect(tracker.pendingUpdateJob(forAppID: "app-1", currentReleaseID: "rel-2") == nil)
    }

    @Test func decodesMinimalJobJSONWithSafeDefaults() throws {
        let json = """
        {
          "jobId": "job-min",
          "appId": "app-min",
          "extensionId": "local-test-12345678",
          "stage": "structure",
          "previewMeta": { "name": "极简笔记" }
        }
        """
        let decoded = try JSONDecoder().decode(MobileAppBuildJob.self, from: Data(json.utf8))
        #expect(decoded.mode == "create")
        #expect(decoded.pendingPermissions.isEmpty)
        #expect(decoded.suggestedRefinements.isEmpty)
        #expect(decoded.previewMeta.collections.isEmpty)
    }
}
