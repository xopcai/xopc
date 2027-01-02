import XCTest
@testable import XopcMobile

final class ChatSidebarModelsTests: XCTestCase {
    private var defaults: UserDefaults!
    private var suiteName: String!

    override func setUp() {
        super.setUp()
        suiteName = "ai.xopc.tests.sidebar.\(UUID().uuidString)"
        defaults = UserDefaults(suiteName: suiteName)!
    }

    override func tearDown() {
        defaults.removePersistentDomain(forName: suiteName)
        defaults = nil
        suiteName = nil
        super.tearDown()
    }

    func testPreferencesPersistenceAndDefaultCollapse() {
        XCTAssertEqual(SidebarPreferencesStore.readGroupBy(defaults: defaults), .recent)
        XCTAssertEqual(SidebarPreferencesStore.readSortBy(defaults: defaults), .manual)

        SidebarPreferencesStore.writeGroupBy(.projects, defaults: defaults)
        SidebarPreferencesStore.writeSortBy(.recent, defaults: defaults)
        XCTAssertEqual(SidebarPreferencesStore.readGroupBy(defaults: defaults), .projects)
        XCTAssertEqual(SidebarPreferencesStore.readSortBy(defaults: defaults), .recent)

        let empty = SidebarPreferencesStore.readCollapseState(scope: "gw-1", defaults: defaults)
        XCTAssertFalse(SidebarPreferencesStore.isProjectCollapsed(projectID: "p1", index: 0, activeProjectID: nil, state: empty))
        XCTAssertFalse(SidebarPreferencesStore.isProjectCollapsed(projectID: "p2", index: 1, activeProjectID: nil, state: empty))
        XCTAssertTrue(SidebarPreferencesStore.isProjectCollapsed(projectID: "p3", index: 2, activeProjectID: nil, state: empty))
        XCTAssertFalse(SidebarPreferencesStore.isProjectCollapsed(projectID: "p3", index: 2, activeProjectID: "p3", state: empty))

        let updated = SidebarProjectCollapseState(collapsed: ["p1"], expanded: ["p3"])
        SidebarPreferencesStore.writeCollapseState(updated, scope: "gw-1", defaults: defaults)
        let restored = SidebarPreferencesStore.readCollapseState(scope: "gw-1", defaults: defaults)
        XCTAssertTrue(SidebarPreferencesStore.isProjectCollapsed(projectID: "p1", index: 0, activeProjectID: "p1", state: restored))
        XCTAssertFalse(SidebarPreferencesStore.isProjectCollapsed(projectID: "p3", index: 2, activeProjectID: nil, state: restored))
    }

    func testCompactRelativeTimeAndPeriodGrouping() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try XCTUnwrap(TimeZone(secondsFromGMT: 0))
        let now = Date(timeIntervalSince1970: 1_796_655_600) // 2026-12-07 15:00:00Z
        let iso = ISO8601DateFormatter()

        let zhLocale = Locale(identifier: "zh_Hans")
        let enLocale = Locale(identifier: "en_US")
        XCTAssertEqual(
            SidebarOrdering.compactRelativeTime(isoString: iso.string(from: now.addingTimeInterval(-10)), now: now, locale: zhLocale, calendar: calendar),
            "刚刚"
        )
        XCTAssertEqual(
            SidebarOrdering.compactRelativeTime(isoString: iso.string(from: now.addingTimeInterval(-10)), now: now, locale: enLocale, calendar: calendar),
            "now"
        )
        XCTAssertEqual(
            SidebarOrdering.compactRelativeTime(isoString: iso.string(from: now.addingTimeInterval(-720)), now: now, locale: zhLocale, calendar: calendar),
            "12m"
        )
        XCTAssertEqual(
            SidebarOrdering.compactRelativeTime(isoString: iso.string(from: now.addingTimeInterval(-86400)), now: now, locale: zhLocale, calendar: calendar),
            "昨天"
        )
        XCTAssertEqual(
            SidebarOrdering.compactRelativeTime(isoString: iso.string(from: now.addingTimeInterval(-4 * 86400)), now: now, locale: enLocale, calendar: calendar),
            "4d"
        )
    }

    func testPinnedVisibilityLimitAndActiveProtection() {
        let ids = (1 ... 8).map { "pin-\($0)" }

        let five = Array(ids.prefix(5))
        let atLimit = SidebarPreferencesStore.resolvePinnedVisibility(five, activeID: nil, isExpanded: false, idOf: { $0 })
        XCTAssertEqual(atLimit.visibleItems, five)
        XCTAssertEqual(atLimit.remainingCount, 0)
        XCTAssertFalse(atLimit.canToggle)
        XCTAssertFalse(atLimit.showLess)

        let collapsed = SidebarPreferencesStore.resolvePinnedVisibility(ids, activeID: nil, isExpanded: false, idOf: { $0 })
        XCTAssertEqual(collapsed.visibleItems, five)
        XCTAssertEqual(collapsed.remainingCount, 3)
        XCTAssertTrue(collapsed.canToggle)
        XCTAssertFalse(collapsed.showLess)

        let expanded = SidebarPreferencesStore.resolvePinnedVisibility(ids, activeID: nil, isExpanded: true, idOf: { $0 })
        XCTAssertEqual(expanded.visibleItems, ids)
        XCTAssertEqual(expanded.remainingCount, 0)
        XCTAssertTrue(expanded.canToggle)
        XCTAssertTrue(expanded.showLess)

        let activeBeyond = SidebarPreferencesStore.resolvePinnedVisibility(ids, activeID: "pin-6", isExpanded: false, idOf: { $0 })
        XCTAssertEqual(activeBeyond.visibleItems, Array(ids.prefix(6)))
        XCTAssertEqual(activeBeyond.remainingCount, 2)
        XCTAssertTrue(activeBeyond.canToggle)
        XCTAssertFalse(activeBeyond.showLess)

        let activeLast = SidebarPreferencesStore.resolvePinnedVisibility(ids, activeID: "pin-8", isExpanded: false, idOf: { $0 })
        XCTAssertEqual(activeLast.visibleItems, ids)
        XCTAssertEqual(activeLast.remainingCount, 0)
        XCTAssertFalse(activeLast.canToggle)
        XCTAssertFalse(activeLast.showLess)
    }

    func testFilterUnpinnedExcludesPinnedStatusAndPinnedIDsWhilePreservingOrder() {
        let rows = [
            ConversationSummary(
                key: "pin-status", agentId: "main", name: "Pinned status", status: "pinned",
                updatedAt: "2026-12-07T12:00:00Z", messageCount: 2, projectId: "p1", transcriptId: nil
            ),
            ConversationSummary(
                key: "pin-set", agentId: "main", name: "Pinned set", status: "active",
                updatedAt: "2026-12-07T11:30:00Z", messageCount: 2, projectId: "p1", transcriptId: nil
            ),
            ConversationSummary(
                key: "reg-new", agentId: "main", name: "Regular new", status: "active",
                updatedAt: "2026-12-07T11:00:00Z", messageCount: 2, projectId: "p1", transcriptId: nil
            ),
            ConversationSummary(
                key: "reg-old", agentId: "main", name: "Regular old", status: "active",
                updatedAt: "2026-12-07T09:00:00Z", messageCount: 2, projectId: "p1", transcriptId: nil
            )
        ]

        let filtered = SidebarOrdering.filterUnpinned(rows, pinnedIDs: ["pin-set"])
        XCTAssertEqual(filtered.map(\.key), ["reg-new", "reg-old"])
    }

    func testSidebarFilterPersistenceAndSessionMatching() {
        XCTAssertEqual(SidebarPreferencesStore.readFilter(defaults: defaults), .all)
        SidebarPreferencesStore.writeFilter(.automation, defaults: defaults)
        XCTAssertEqual(SidebarPreferencesStore.readFilter(defaults: defaults), .automation)
        SidebarPreferencesStore.writeFilter(.chat, defaults: defaults)
        XCTAssertEqual(SidebarPreferencesStore.readFilter(defaults: defaults), .chat)
        SidebarPreferencesStore.writeFilter(.channel, defaults: defaults)
        XCTAssertEqual(SidebarPreferencesStore.readFilter(defaults: defaults), .channel)

        let ordinary = ConversationSummary(
            key: "ordinary", agentId: "main", name: "Ordinary", status: "active",
            updatedAt: "2026-12-07T12:00:00Z", messageCount: 2, projectId: nil, transcriptId: nil,
            sourceChannel: "webchat"
        )
        let run = ConversationSummary(
            customData: .init(origin: "automation", automationId: "a1"),
            key: "run", agentId: "main", name: "Run", status: "active",
            updatedAt: "2026-12-07T12:00:00Z", messageCount: 2, projectId: nil, transcriptId: nil,
            sourceChannel: "automation"
        )
        let setup = ConversationSummary(
            customData: .init(automationSetup: .init(automationId: "a1")),
            key: "setup", agentId: "main", name: "Setup", status: "active",
            updatedAt: "2026-12-07T12:00:00Z", messageCount: 2, projectId: nil, transcriptId: nil,
            sourceChannel: "webchat"
        )
        let scheduled = ConversationSummary(
            key: "scheduled", agentId: "main", name: "Scheduled", status: "active",
            updatedAt: "2026-12-07T12:00:00Z", messageCount: 2, projectId: nil, transcriptId: nil,
            sourceChannel: "webchat",
            activeSchedule: .init(id: "cs-1", mode: "watch", nextRunAtMs: nil)
        )

        let items = [ordinary, run, setup, scheduled]
        XCTAssertEqual(items.filter { $0.matchesSidebarFilter(.all) }.map(\.key), ["ordinary", "run", "setup", "scheduled"])
        XCTAssertEqual(items.filter { $0.matchesSidebarFilter(.chat) }.map(\.key), ["ordinary", "scheduled"])
        XCTAssertEqual(items.filter { $0.matchesSidebarFilter(.automation) }.map(\.key), ["run", "setup", "scheduled"])
        var feishu = scheduled
        feishu.sourceChannel = " Feishu "
        var dingtalk = ordinary
        dingtalk.sourceChannel = "dingtalk"
        var worker = dingtalk
        worker.sessionType = "subagent"
        XCTAssertEqual((items + [feishu, dingtalk, worker]).filter { $0.matchesSidebarFilter(.channel) }, [feishu, dingtalk])
        XCTAssertEqual(dingtalk.sidebarChannelIconPath, "/connector-icons/dingtalk-mark.svg")
        XCTAssertTrue(feishu.matchesSidebarFilter(.automation))
    }

    func testSidebarUserIdentityPriorityResolution() {
        let fromCloud = SidebarUserIdentity.resolve(
            cloudName: "Alice",
            accountName: "Account",
            cloudEmail: "alice@example.com",
            accountEmail: "acc@example.com",
            gatewayName: "Mac Mini"
        )
        XCTAssertEqual(fromCloud, SidebarUserIdentity(displayName: "Alice", initials: "A"))

        let fromAccount = SidebarUserIdentity.resolve(
            cloudName: "   ",
            accountName: "Bob",
            cloudEmail: "alice@example.com",
            accountEmail: "bob@example.com",
            gatewayName: "Mac Mini"
        )
        XCTAssertEqual(fromAccount, SidebarUserIdentity(displayName: "Bob", initials: "B"))

        let fromEmail = SidebarUserIdentity.resolve(
            cloudName: nil,
            accountName: nil,
            cloudEmail: "charlie@example.com",
            accountEmail: "other@example.com",
            gatewayName: "Mac Mini"
        )
        XCTAssertEqual(fromEmail, SidebarUserIdentity(displayName: "charlie@example.com", initials: "C"))

        let fromGateway = SidebarUserIdentity.resolve(
            cloudName: nil,
            accountName: nil,
            cloudEmail: nil,
            accountEmail: nil,
            gatewayName: "Studio Mac"
        )
        XCTAssertEqual(fromGateway, SidebarUserIdentity(displayName: "Studio Mac", initials: "S"))

        let fallback = SidebarUserIdentity.resolve(
            cloudName: nil,
            accountName: nil,
            cloudEmail: nil,
            accountEmail: nil,
            gatewayName: "  "
        )
        XCTAssertEqual(fallback, SidebarUserIdentity(displayName: "XOPC", initials: "X"))
    }

    func testSidebarConversationIndicatorDistinguishesRunningAndCompleted() {
        XCTAssertEqual(SidebarConversationIndicator.resolve(isRunning: false, unreadCount: 0), .none)
        XCTAssertEqual(SidebarConversationIndicator.resolve(isRunning: false, unreadCount: 2), .completed)
        XCTAssertEqual(SidebarConversationIndicator.resolve(isRunning: true, unreadCount: 0), .running)
        XCTAssertEqual(SidebarConversationIndicator.resolve(isRunning: true, unreadCount: 3), .running)

        XCTAssertEqual(SidebarConversationIndicator.resolveGroup(hasRunning: false, hasUnread: false), .none)
        XCTAssertEqual(SidebarConversationIndicator.resolveGroup(hasRunning: false, hasUnread: true), .completed)
        XCTAssertEqual(SidebarConversationIndicator.resolveGroup(hasRunning: true, hasUnread: false), .running)
        XCTAssertEqual(SidebarConversationIndicator.resolveGroup(hasRunning: true, hasUnread: true), .running)
    }
}

final class SidebarConnectSummaryStoreTests: XCTestCase {
    @MainActor
    func testIncompleteCatalogRetainsLocalAppsAndOffersRetry() {
        let store = SidebarConnectSummaryStore()
        let local = CapabilityCatalogItem(id: "mcp:local", name: "Local", description: nil, group: "configured", avatar: nil)
        let devices = DeviceConnectionCatalog(currentDeviceId: nil, devices: [])
        store.applyRefreshResults(connections: CapabilityCatalogPage(items: [local], incomplete: true), devices: devices)
        XCTAssertEqual(store.visibleConnections, [local])
        XCTAssertTrue(store.hasPartialLoadFailure)
        XCTAssertFalse(store.loadError)
        store.applyRefreshResults(connections: CapabilityCatalogPage(items: [local], incomplete: nil), devices: devices)
        XCTAssertFalse(store.hasPartialLoadFailure)
    }

    @MainActor
    func testStoreCategoryLabelsAndLegacyRows() throws {
        let store = SidebarConnectSummaryStore()
        let payload = """
        [
          {"id":"shop","name":"Shop","group":"available","storeCategory":"commerce","storeCategoryLabel":"电商零售"},
          {"id":"other","name":"Other","group":"connected","storeCategory":"commerce","storeCategoryLabel":"电商零售"},
          {"id":"legacy","name":"Legacy","group":"connected"}
        ]
        """
        store.connections = try JSONDecoder().decode([CapabilityCatalogItem].self, from: Data(payload.utf8))
        let sheet = ConnectAppsSheet(configuration: .local, store: store, onClose: {})
        XCTAssertEqual(sheet.categories, [.all, .device, .store("commerce")])
        XCTAssertEqual(sheet.categoryTitle(.store("commerce")), "电商零售")
        XCTAssertEqual(sheet.filteredItems(store.visibleConnections, query: "零售").count, 2)
        XCTAssertEqual(sheet.filteredItems(store.visibleConnections, query: "").count, 3)
    }

    @MainActor
    func testSidebarConnectSummaryStoreCountsAndPreviewOrder() {
        let store = SidebarConnectSummaryStore()
        store.connections = [
            CapabilityCatalogItem(id: "c-avail", name: "Linear", description: nil, group: "available", status: "account_missing", avatar: nil, targetId: nil, version: nil, issue: nil, iconUrl: nil),
            CapabilityCatalogItem(id: "c-attn", name: "Slack", description: nil, group: "attention", status: "auth_expired", avatar: nil, targetId: nil, version: nil, issue: nil, iconUrl: "/connector-icons/slack.svg"),
            CapabilityCatalogItem(id: "c-ready", name: "GitHub", description: nil, group: "connected", status: "ready", avatar: nil, targetId: nil, version: nil, issue: nil, iconUrl: "/connector-icons/github.svg"),
            CapabilityCatalogItem(id: "mcp:setup", name: "Add MCP", description: nil, group: "available", status: nil, avatar: nil, targetId: nil, version: nil, issue: nil, iconUrl: nil)
        ]
        store.deviceCatalog = DeviceConnectionCatalog(
            currentDeviceId: "ios-1",
            devices: [
                ConnectedDevice(
                    id: "ios-1",
                    name: "iPhone",
                    kind: "mobile",
                    platform: "ios",
                    endpointId: nil,
                    availability: "online",
                    tools: [],
                    folders: [],
                    capabilities: [
                        ReportedDeviceCapability(name: "mobile.calendar.query_events", title: "Calendar", titleZh: "日历", allowed: true),
                        ReportedDeviceCapability(name: "mobile.device.get_location", title: "Location", titleZh: "位置", allowed: false)
                    ]
                )
            ]
        )

        XCTAssertEqual(store.visibleConnections.map(\.id), ["c-avail", "c-attn", "c-ready"])
        XCTAssertEqual(store.connectedConnectors.map(\.id), ["c-ready", "c-attn"])
        XCTAssertEqual(store.enabledDeviceCapabilities.map(\.name), ["mobile.calendar.query_events"])
        XCTAssertTrue(store.hasEnabledDeviceCapability)
        XCTAssertEqual(store.totalConnectedCount, 3)
        XCTAssertEqual(store.previewItems.map(\.id), ["conn:c-ready", "dev:mobile.calendar.query_events", "conn:c-attn"])
        XCTAssertEqual(store.previewItems[1].symbol, "calendar")
        XCTAssertEqual(store.previewItems[1].preferSymbol, true)
    }

    @MainActor
    func testSidebarConnectSummaryStoreStrictCurrentDeviceMatching() {
        let store = SidebarConnectSummaryStore()
        let otherIOSDevice = ConnectedDevice(
            id: "ios-other",
            name: "Other iPhone",
            kind: "mobile",
            platform: "ios",
            endpointId: nil,
            availability: "online",
            tools: [],
            folders: [],
            capabilities: [
                ReportedDeviceCapability(name: "mobile.device.get_location", title: "Location", titleZh: "位置", allowed: true)
            ]
        )

        // When currentDeviceId is nil, do not fall back to another mobile/iOS device.
        store.deviceCatalog = DeviceConnectionCatalog(currentDeviceId: nil, devices: [otherIOSDevice])
        XCTAssertNil(store.currentDevice)
        XCTAssertTrue(store.deviceCapabilities.isEmpty)
        XCTAssertFalse(store.hasEnabledDeviceCapability)

        // When currentDeviceId does not match any device in catalog, return nil.
        store.deviceCatalog = DeviceConnectionCatalog(currentDeviceId: "ios-missing", devices: [otherIOSDevice])
        XCTAssertNil(store.currentDevice)

        // When currentDeviceId matches exactly, return that device.
        store.deviceCatalog = DeviceConnectionCatalog(currentDeviceId: "ios-other", devices: [otherIOSDevice])
        XCTAssertEqual(store.currentDevice?.id, "ios-other")
        XCTAssertEqual(store.enabledDeviceCapabilities.map(\.name), ["mobile.device.get_location"])
    }

    @MainActor
    func testSidebarConnectSummaryStoreDisabledAttentionConfiguredClassification() {
        let configuredConnector = CapabilityCatalogItem(
            id: "c-configured", name: "Configured Connector", description: nil, group: "configured", status: "account_missing",
            avatar: nil, targetId: nil, version: nil, issue: nil, iconUrl: nil
        )
        let attentionConnector = CapabilityCatalogItem(
            id: "c-attention", name: "Attention Connector", description: nil, group: "attention", status: nil,
            avatar: nil, targetId: nil, version: nil, issue: nil, iconUrl: nil
        )
        let offlineConnector = CapabilityCatalogItem(
            id: "c-offline", name: "Offline Connector", description: nil, group: "connected", status: "device_offline",
            avatar: nil, targetId: nil, version: nil, issue: nil, iconUrl: nil
        )
        let disabledConnector = CapabilityCatalogItem(
            id: "c-disabled", name: "Disabled Connector", description: nil, group: "disabled", status: nil,
            avatar: nil, targetId: nil, version: nil, issue: nil, iconUrl: nil
        )

        XCTAssertEqual(SidebarConnectSummaryStore.classify(configuredConnector, category: .connections), .configured)
        XCTAssertEqual(SidebarConnectSummaryStore.classify(attentionConnector, category: .connections), .attention)
        XCTAssertEqual(SidebarConnectSummaryStore.classify(offlineConnector, category: .connections), .attention)
        XCTAssertEqual(SidebarConnectSummaryStore.classify(disabledConnector, category: .connections), .disabled)

        XCTAssertFalse(SidebarConnectSummaryStore.isConnectedConnector(configuredConnector))
        XCTAssertFalse(SidebarConnectSummaryStore.isConnectedConnector(disabledConnector))
        XCTAssertTrue(SidebarConnectSummaryStore.isConnectedConnector(attentionConnector))
        XCTAssertTrue(SidebarConnectSummaryStore.isConnectedConnector(offlineConnector))
        XCTAssertTrue(SidebarConnectSummaryStore.isDisabled(disabledConnector, category: .connections))
    }

    @MainActor
    func testSidebarConnectSummaryStoreDeviceOnlyPreviewTilesCapAtThree() {
        let store = SidebarConnectSummaryStore()
        store.deviceCatalog = DeviceConnectionCatalog(
            currentDeviceId: "ios-1",
            devices: [
                ConnectedDevice(
                    id: "ios-1",
                    name: "iPhone",
                    kind: "mobile",
                    platform: "ios",
                    endpointId: nil,
                    availability: "online",
                    tools: [],
                    folders: [],
                    capabilities: [
                        ReportedDeviceCapability(name: "mobile.calendar.query_events", title: "Calendar", titleZh: "日历", allowed: true),
                        ReportedDeviceCapability(name: "mobile.device.get_location", title: "Location", titleZh: "位置", allowed: true),
                        ReportedDeviceCapability(name: "mobile.camera.capture", title: "Camera", titleZh: "相机", allowed: true),
                        ReportedDeviceCapability(name: "mobile.contacts.find_by_name", title: "Contacts", titleZh: "通讯录", allowed: true)
                    ]
                )
            ]
        )

        XCTAssertEqual(store.totalConnectedCount, 4)
        XCTAssertEqual(store.previewItems.count, 3)
        XCTAssertEqual(store.previewItems.map(\.symbol), ["calendar", "mappin.and.ellipse", "camera"])
        XCTAssertTrue(store.previewItems.allSatisfy(\.preferSymbol))
    }
}
