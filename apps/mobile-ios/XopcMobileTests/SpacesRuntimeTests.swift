import CryptoKit
import Foundation
import XCTest
@testable import XopcMobile

final class SpacesRuntimeTests: XCTestCase {
    func testScheduleResolverCapsBottomTabsAtFiveAndRelocatesReplacedCoreTabs() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try XCTUnwrap(TimeZone(secondsFromGMT: 0))
        // Monday 10:00 UTC (weekday 1 in 0=Sun..6=Sat)
        let mondayMorning = try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: 12, day: 7, hour: 10, minute: 0)))

        let layout = SpacesLayout(
            desktopPins: ["local-work", "local-trip"],
            mobilePins: [
                SpaceMobilePinEntry(slot: 0, extensionId: "local-work", mode: "fixed"),
                SpaceMobilePinEntry(slot: 1, extensionId: "local-trip", mode: "scheduled")
            ],
            replacedMobileTabs: [.library, .notes],
            dynamicSlotIndex: 1,
            schedules: [
                "local-work": [
                    SpaceVisibilitySchedule(
                        id: "weekday",
                        enabled: true,
                        weekdays: [1, 2, 3, 4, 5],
                        startMinute: 540,
                        endMinute: 1080,
                        timezone: "UTC",
                        priorityOnAttention: true
                    )
                ],
                "local-fitness": [
                    SpaceVisibilitySchedule(
                        id: "morning",
                        enabled: true,
                        weekdays: [1],
                        startMinute: 540,
                        endMinute: 720,
                        timezone: "UTC",
                        priorityOnAttention: true
                    )
                ]
            ],
            updatedAtMs: 1
        )

        let resolved = SpaceScheduleResolver.resolveMobileTabLayout(
            layout: layout,
            installedExtensionIDs: ["local-work", "local-trip", "local-fitness"],
            at: mondayMorning,
            calendar: calendar
        )

        XCTAssertEqual(resolved.visibleBottomTabs.count, 5)
        XCTAssertEqual(resolved.visibleBottomTabs.first, .ada)
        XCTAssertEqual(resolved.relocatedCoreTabs, [.library, .notes])
        XCTAssertTrue(resolved.visibleBottomTabs.contains(.automations))
        XCTAssertTrue(resolved.visibleBottomTabs.contains(.pinnedSpace("local-work")))
        XCTAssertTrue(resolved.visibleBottomTabs.contains(.pinnedSpace("local-fitness")))
        XCTAssertFalse(resolved.visibleBottomTabs.contains(.library))
    }

    func testBundleCacheVerifiesSHA256AndRejectsTamperedAssets() async throws {
        let tempDir = FileManager.default.temporaryDirectory.appendingPathComponent("xopc-bundle-test-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: tempDir) }
        let cache = SpaceBundleCache(rootDirectory: tempDir)

        let html = "<!doctype html><h1>Water Tracker</h1>"
        let validHash = SHA256.hash(data: Data(html.utf8)).map { String(format: "%02x", $0) }.joined()
        let manifest = SpaceBundleManifest(
            appId: "app-1",
            extensionId: "local-water",
            releaseId: "rel-1",
            version: 1,
            sourceHash: String(repeating: "a", count: 64),
            entrypoint: "ui/index.html",
            permissions: ["theme", "storage"],
            etag: "\"sha256:1234\"",
            files: [
                SpaceBundleFile(
                    path: "ui/index.html",
                    mimeType: "text/html; charset=utf-8",
                    sha256: validHash,
                    size: html.utf8.count,
                    encoding: "utf8",
                    content: html
                )
            ]
        )

        try await cache.store(bundle: manifest, scope: "gw-1")
        let cachedEntrypoint = await cache.readEntrypoint(scope: "gw-1", extensionID: "local-water", releaseID: "rel-1")
        XCTAssertEqual(cachedEntrypoint, "ui/index.html")
        let cached = await cache.readAsset(scope: "gw-1", extensionID: "local-water", releaseID: "rel-1", relativePath: "ui/index.html")
        XCTAssertEqual(String(data: cached?.data ?? Data(), encoding: .utf8), html)
        let traversal = await cache.readAsset(scope: "gw-1", extensionID: "local-water", releaseID: "rel-1", relativePath: "../etc/passwd")
        XCTAssertNil(traversal)

        do {
            try await cache.store(bundle: tamperedBundle(), scope: "gw-1")
            XCTFail("Expected checksum mismatch error")
        } catch SpaceBundleCacheError.checksumMismatch {
            // Expected
        }
    }

    func testBundleCachePersistsCustomEntrypointAcrossReload() async throws {
        let tempDir = FileManager.default.temporaryDirectory.appendingPathComponent("xopc-bundle-test-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: tempDir) }
        let cache = SpaceBundleCache(rootDirectory: tempDir)
        let html = "<!doctype html><h1>Water Tracker</h1>"
        let validHash = SHA256.hash(data: Data(html.utf8)).map { String(format: "%02x", $0) }.joined()
        let customManifest = SpaceBundleManifest(
            appId: "app-2",
            extensionId: "local-custom",
            releaseId: "rel-custom",
            version: 1,
            sourceHash: String(repeating: "c", count: 64),
            entrypoint: "ui/app/main.html",
            permissions: ["theme"],
            etag: "\"sha256:custom\"",
            files: [
                SpaceBundleFile(
                    path: "ui/app/main.html",
                    mimeType: "text/html; charset=utf-8",
                    sha256: validHash,
                    size: html.utf8.count,
                    encoding: "utf8",
                    content: html
                )
            ]
        )
        try await cache.store(bundle: customManifest, scope: "gw-1")
        let freshCache = SpaceBundleCache(rootDirectory: tempDir)
        let persistedEntry = await freshCache.readEntrypoint(scope: "gw-1", extensionID: "local-custom", releaseID: "rel-custom")
        XCTAssertEqual(persistedEntry, "ui/app/main.html")
    }

    private func tamperedBundle() -> SpaceBundleManifest {
        SpaceBundleManifest(
            appId: "app-1",
            extensionId: "local-water",
            releaseId: "rel-2",
            version: 2,
            sourceHash: String(repeating: "b", count: 64),
            entrypoint: "ui/index.html",
            permissions: [],
            etag: "\"sha256:bad\"",
            files: [
                SpaceBundleFile(
                    path: "ui/index.html",
                    mimeType: "text/html",
                    sha256: String(repeating: "0", count: 64),
                    size: 5,
                    encoding: "utf8",
                    content: "hello"
                )
            ]
        )
    }

    func testOfflineRecordsStoreQueuesMutationsAndTracksVersionConflicts() async {
        let tempDir = FileManager.default.temporaryDirectory.appendingPathComponent("xopc-records-test-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: tempDir) }
        let store = SpaceOfflineRecordsStore(baseDirectory: tempDir)

        let optimistic = await store.enqueueUpsert(
            scope: "gw-1",
            extensionID: "local-water",
            collection: "logs",
            recordID: "r1",
            dataJSON: "{\"ml\":250}",
            clientMutationID: "mut-1"
        )
        XCTAssertEqual(optimistic.version, 1)
        let pendingBefore = await store.pendingMutations(scope: "gw-1", extensionID: "local-water")
        XCTAssertEqual(pendingBefore.count, 1)

        // Simulate server conflict on mut-1 (server is already v2).
        let syncResponse = offlineRecordConflict()
        await store.applySyncResponse(scope: "gw-1", extensionID: "local-water", response: syncResponse)

        let pendingAfter = await store.pendingMutationCount(scope: "gw-1", extensionID: "local-water")
        XCTAssertEqual(pendingAfter, 0)
        let conflicts = await store.conflicts(scope: "gw-1", extensionID: "local-water")
        XCTAssertEqual(conflicts.count, 1)
        XCTAssertEqual(conflicts.first?.serverRecord.version, 2)

        // Resolving by keeping client re-enqueues a fresh mutation atop server v2.
        await store.resolveConflictKeepClient(scope: "gw-1", extensionID: "local-water", conflict: conflicts[0])
        let conflictsAfter = await store.conflicts(scope: "gw-1", extensionID: "local-water")
        XCTAssertTrue(conflictsAfter.isEmpty)
        let reQueued = await store.pendingMutations(scope: "gw-1", extensionID: "local-water")
        XCTAssertEqual(reQueued.count, 1)
        XCTAssertEqual(reQueued.first?.expectedVersion, 2)
    }

    private func offlineRecordConflict() -> SpaceRecordsSyncResponseDTO {
        let serverV2 = SpaceRecordDTO(
            extensionId: "local-water",
            collection: "logs",
            recordId: "r1",
            dataJSON: "{\"ml\":500}",
            version: 2,
            updatedAtMs: 999,
            updatedBy: "agent",
            deletedAtMs: nil
        )
        return SpaceRecordsSyncResponseDTO(
            applied: [],
            conflicts: [
                SpaceRecordsSyncResponseDTO.ConflictPayload(
                    clientMutationId: "mut-1",
                    collection: "logs",
                    recordId: "r1",
                    reason: "version_conflict",
                    serverRecord: serverV2,
                    clientData: AnyCodableJSON(foundationObject: ["ml": 250]),
                    clientOp: "upsert"
                )
            ],
            cursorMs: 999
        )
    }

    @MainActor
    func testOpenSpaceArbitratesBetweenPinnedTabAndDetailPush() {
        let state = AppState()
        state.spaces = [
            SpaceSummary(
                id: "app-1",
                extensionId: "local-water",
                projectId: "proj-1",
                name: "喝水",
                description: nil,
                idea: "喝水",
                status: "installed",
                draftVersion: 1,
                activeVersion: 1,
                activeReleaseId: "rel-1",
                installationState: "installed",
                enabled: true,
                updatedAt: 100
            ),
            SpaceSummary(
                id: "app-2",
                extensionId: "local-trip",
                projectId: "proj-2",
                name: "旅行",
                description: nil,
                idea: "旅行",
                status: "installed",
                draftVersion: 1,
                activeVersion: 1,
                activeReleaseId: "rel-2",
                installationState: "installed",
                enabled: true,
                updatedAt: 90
            )
        ]
        state.spacesLayout = SpacesLayout(
            desktopPins: [],
            mobilePins: [SpaceMobilePinEntry(slot: 0, extensionId: "local-water", mode: "fixed")],
            replacedMobileTabs: [.library],
            dynamicSlotIndex: nil,
            schedules: [:],
            updatedAtMs: 1
        )

        state.openSpace(extensionID: "local-water")
        XCTAssertEqual(state.selectedTab, .pinnedSpace("local-water"))
        XCTAssertTrue(state.activeStack.isEmpty)

        state.openSpace(extensionID: "local-trip")
        XCTAssertEqual(state.activeStack.last, .spaceDetail("local-trip"))
    }
}

@MainActor
extension SpacesRuntimeTests {
    func testSpaceLabelsAndRecordDecodingHandleDuplicatesAndPrimitiveData() throws {
        let state = AppState()
        let first = SpaceSummary(
            id: "a1", extensionId: "dup-space", projectId: "proj-1", name: "旧名称",
            description: nil, idea: "测试", status: "installed", draftVersion: 1, activeVersion: 1,
            activeReleaseId: "r1", installationState: "installed", enabled: true, updatedAt: 10
        )
        let second = SpaceSummary(
            id: "a2", extensionId: "dup-space", projectId: "proj-2", name: "新名称",
            description: nil, idea: "测试", status: "installed", draftVersion: 2, activeVersion: 2,
            activeReleaseId: "r2", installationState: "installed", enabled: true, updatedAt: 20
        )
        state.spaces = [first, second]
        XCTAssertEqual(state.spaceLabels["dup-space"], "新名称")

        let primitiveDataJSON = """
        {"extensionId":"dup-space","collection":"notes","recordId":"rec-1","data":"plain-string","version":1,"updatedAtMs":100,"updatedBy":"user"}
        """
        let decoded = try JSONDecoder().decode(SpaceRecordDTO.self, from: Data(primitiveDataJSON.utf8))
        XCTAssertEqual(decoded.dataJSON, "{}")
    }

    func testLegacyWorkbenchLayoutDecodesLossilyAndBackfillsVacatedSlots() throws {
        let legacyJSON = """
        {
          "desktopPins": ["local-water"],
          "mobilePins": [],
          "replacedMobileTabs": ["conversations", "notes", "workbench", "library"],
          "mobileTabOrder": ["workbench", "more"],
          "schedules": {},
          "updatedAtMs": 42
        }
        """
        let decoded = try JSONDecoder().decode(SpacesLayout.self, from: Data(legacyJSON.utf8))
        XCTAssertEqual(decoded.desktopPins, ["local-water"])
        XCTAssertEqual(decoded.replacedMobileTabs, [.conversations, .notes, .library])
        let resolved = SpaceScheduleResolver.resolveMobileTabLayout(
            layout: decoded,
            installedExtensionIDs: ["local-water"],
            preferFourCoreTabs: true
        )
        XCTAssertEqual(resolved.relocatedCoreTabs, [.conversations, .notes, .library])
        XCTAssertEqual(resolved.visibleBottomTabs, [.automations, .ada, .more])
    }

    func testExtensionNavigationValidatorAndBusinessArrivalStore() {
        XCTAssertEqual(
            SpaceExtensionNavigationValidator.validate(extensionID: "meeting-notes", rawPath: "/tasks?task=t-1"),
            "/tasks?task=t-1"
        )
        XCTAssertEqual(
            SpaceExtensionNavigationValidator.validate(extensionID: "meeting-notes", rawPath: "apps/meeting-notes/detail"),
            "/apps/meeting-notes/detail"
        )
        XCTAssertEqual(SpaceExtensionNavigationValidator.validate(extensionID: "meeting-notes", rawPath: "   "), "")
        XCTAssertNil(SpaceExtensionNavigationValidator.validate(extensionID: "meeting-notes", rawPath: "https://evil.example"))
        XCTAssertNil(SpaceExtensionNavigationValidator.validate(extensionID: "meeting-notes", rawPath: "//evil.example"))
        XCTAssertNil(SpaceExtensionNavigationValidator.validate(extensionID: "meeting-notes", rawPath: "/tasks/../settings"))
        XCTAssertNil(SpaceExtensionNavigationValidator.validate(extensionID: "meeting-notes", rawPath: "/tasks/%2e%2e/settings"))
        XCTAssertNil(SpaceExtensionNavigationValidator.validate(extensionID: "meeting-notes", rawPath: "/tasks\\secret"))
        XCTAssertNil(SpaceExtensionNavigationValidator.validate(extensionID: "meeting-notes", rawPath: "/tasks\n/evil"))
        XCTAssertNil(SpaceExtensionNavigationValidator.validate(extensionID: "meeting-notes", rawPath: "/apps/other"))

        let store = SpaceBusinessArrivalStore.shared
        store.clear()
        let base = Date(timeIntervalSince1970: 1_700_000_000)
        store.record(accountScope: "acct-1", extensionID: "invoice-tracker", recordID: "rec-42", now: base)
        XCTAssertNil(store.consume(accountScope: "acct-2", extensionID: "invoice-tracker", now: base.addingTimeInterval(5)))
        XCTAssertEqual(
            store.consume(accountScope: "acct-1", extensionID: "invoice-tracker", now: base.addingTimeInterval(5)),
            "rec-42"
        )
        XCTAssertNil(store.consume(accountScope: "acct-1", extensionID: "invoice-tracker", now: base.addingTimeInterval(6)))
        store.record(accountScope: "acct-1", extensionID: "invoice-tracker", recordID: "rec-99", now: base)
        XCTAssertNil(store.consume(accountScope: "acct-1", extensionID: "invoice-tracker", now: base.addingTimeInterval(61)))
    }
}
