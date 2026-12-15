// swiftlint:disable file_length
import SwiftUI

enum WorkPage: String, CaseIterable {
    case progress, tasks, projects

    var title: LocalizedStringResource {
        switch self {
        case .progress: "进展"
        case .projects: "projects_tab"
        case .tasks: "任务"
        }
    }
}

struct WorkPagesView: View {
    let configuration: GatewayConfiguration
    let onOpenConversation: (String, String, String) -> Void
    let onOpenLibrary: () -> Void
    var isTabActive = true
    let canSwipeToTasks: Bool
    var retapToken = 0
    var dockSearchQuery: String?
    var onDockSearchPage: ((WorkPage) -> Void)?
    var onOpenSidebar: (() -> Void)?
    var onNavigate: ((HomeDestination) -> Void)?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var page: WorkPage

    init(configuration: GatewayConfiguration, initialPage: WorkPage = .progress,
         isTabActive: Bool = true, canSwipeToTasks: Bool = false, retapToken: Int = 0,
         dockSearchQuery: String? = nil, onDockSearchPage: ((WorkPage) -> Void)? = nil,
         onOpenSidebar: (() -> Void)? = nil,
         onNavigate: ((HomeDestination) -> Void)? = nil,
         onOpenConversation: @escaping (String, String, String) -> Void, onOpenLibrary: @escaping () -> Void)
    {
        self.configuration = configuration
        self.isTabActive = isTabActive
        self.canSwipeToTasks = canSwipeToTasks
        self.retapToken = retapToken
        self.dockSearchQuery = dockSearchQuery
        self.onDockSearchPage = onDockSearchPage
        self.onOpenSidebar = onOpenSidebar
        self.onNavigate = onNavigate
        self.onOpenConversation = onOpenConversation
        self.onOpenLibrary = onOpenLibrary
        _page = State(initialValue: initialPage)
    }

    var body: some View {
        ZStack {
            ProgressHubView(configuration: configuration, onOpenConversation: onOpenConversation, onSelectPage: selectPage,
                            onOpenLibrary: onOpenLibrary, onNavigate: onNavigate,
                            isActive: isTabActive && page == .progress, scrollToTopToken: retapToken,
                            dockSearchQuery: dockSearchQuery ?? "")
                .opacity(page == .progress ? 1 : 0)
                .allowsHitTesting(page == .progress)
                .accessibilityHidden(page != .progress)
            TasksView(configuration: configuration, isActive: isTabActive && page == .tasks, onNavigate: onNavigate,
                      dockSearchQuery: dockSearchQuery)
                .opacity(page == .tasks ? 1 : 0)
                .allowsHitTesting(page == .tasks)
                .accessibilityHidden(page != .tasks)
            ProjectsView(configuration: configuration, onOpenConversation: onOpenConversation,
                         isActive: isTabActive && page == .projects, onNavigate: onNavigate, dockSearchQuery: dockSearchQuery)
                .opacity(page == .projects ? 1 : 0)
                .allowsHitTesting(page == .projects)
                .accessibilityHidden(page != .projects)
        }
        .accessibilityIdentifier("work-page-pager")
        .background {
            // The capture listens on the window, including while other tabs are mounted.
            if isTabActive && canSwipeToTasks && page == .progress {
                HorizontalSwipeCapture(leftOnly: true, reserveBackEdge: true, respectsHorizontalScroll: true) { distance, speed in
                    guard distance < 0, HorizontalSwipeDecision.shouldCommit(distance: distance, speed: speed) else { return }
                    selectPage(.tasks)
                }
            }
        }
        .onChange(of: page, initial: true) { _, page in onDockSearchPage?(page) }
        .onChange(of: retapToken) {
            guard retapToken > 0 else { return }
            if page != .progress {
                selectPage(.progress)
            }
        }
        .mobilePageTitle(Text(page.title)) {
            MobilePageTitleMenu(options: WorkPage.allCases.map {
                SegmentOption(id: $0, title: $0.title, accessibilityID: "work-page-\($0.rawValue)")
            }, selected: page, identifier: "work-page-menu", onSelect: selectPage)
        }
        .toolbar {
            if let onOpenSidebar {
                ToolbarItem(placement: .topBarLeading) {
                    MobileHeaderIconButton("打开导航", systemImage: "line.3.horizontal", action: onOpenSidebar)
                        .accessibilityIdentifier("chat-header-sidebar")
                }
                .mobileTransparentToolbarItem()
            }
        }
    }

    private func selectPage(_ selection: WorkPage) {
        MobileMotion.perform(MobileMotion.pagerDuration, reduceMotion: reduceMotion) { page = selection }
    }
}

private struct ProgressHubView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let configuration: GatewayConfiguration
    let onOpenConversation: (String, String, String) -> Void
    let onSelectPage: (WorkPage) -> Void
    let onOpenLibrary: () -> Void
    var onNavigate: ((HomeDestination) -> Void)?
    let isActive: Bool
    var scrollToTopToken = 0
    var dockSearchQuery = ""

    @Environment(\.locale) private var locale
    @State private var home: HomeSnapshot?
    @State private var nextAutomation: AutomationNextRun?
    @State private var isLoading = true
    @State private var loadRevision = 0
    @State private var error: String?
    @State private var actionError: String?
    @State private var pendingAction: HomeAction?
    @State private var isPerformingAction = false

    var body: some View {
        let query = dockSearchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        let matches: (String, String?) -> Bool = { title, summary in
            query.isEmpty || title.localizedCaseInsensitiveContains(query)
                || summary?.localizedCaseInsensitiveContains(query) == true
        }
        let attention = home?.needsUser.filter { matches($0.title, $0.summary) } ?? []
        let running = runningItems.filter { matches($0.title, $0.summary) }
        let scheduled = scheduledItems.filter { matches($0.title, $0.summary) }
        let delivered = deliveries.filter { matches($0.title, $0.summary) }
        let nextAutomation = nextAutomation.flatMap { matches($0.name, nil) ? $0 : nil }
        ScrollViewReader { scroller in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 12) {
                    Color.clear.frame(height: 0).id("progress-hub-top")
                    if isLoading, home == nil {
                        ProgressListSkeleton()
                    }
                    if let error {
                        Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.secondary)
                        Button("重试") { Task { await load() } }.frame(minHeight: 44)
                    }
                    if !attention.isEmpty {
                        HStack {
                            workSectionHeading("需要你处理")
                            Spacer()
                            Text("\(attention.count)")
                                .mobileTextStyle(.footnote)
                                .foregroundStyle(.secondary)
                        }
                        ForEach(attention) { item in homeRow(item, showsActions: true) }
                    }
                    if !delivered.isEmpty {
                        HStack {
                            workSectionHeading("已交付")
                            Spacer()
                            Button("查看资料库", action: onOpenLibrary).frame(minHeight: 44)
                                .accessibilityIdentifier("progress-open-library")
                        }
                        ForEach(delivered.prefix(5)) { item in
                            HomeDeliveryLink(item: item, configuration: configuration, onOpenConversation: onOpenConversation,
                                             progressCard: true, onNavigate: onNavigate)
                        }
                    }
                    if !running.isEmpty {
                        workSectionHeading("正在进行")
                        ForEach(running.prefix(5)) { item in homeRow(item, showsActions: false) }
                    }
                    if !scheduled.isEmpty || nextAutomation != nil {
                        HStack {
                            workSectionHeading("接下来")
                            Spacer()
                            if let onNavigate {
                                Button("查看自动化") { onNavigate(.automations) }
                                    .frame(minHeight: 44)
                                    .accessibilityIdentifier("progress-open-automations")
                            } else {
                                NavigationLink("查看自动化") {
                                    AutomationsView(configuration: configuration, onOpenConversation: onOpenConversation)
                                }
                                .frame(minHeight: 44)
                                .accessibilityIdentifier("progress-open-automations")
                            }
                        }
                        if !scheduled.isEmpty {
                            ForEach(scheduled.prefix(5)) { item in homeRow(item, showsActions: false) }
                        } else if let nextAutomation {
                            if let onNavigate {
                                Button { onNavigate(.automationDetail(nextAutomation.automationId)) } label: {
                                    compactRow(title: nextAutomation.name,
                                               subtitle: nextAutomation.runAtMs.millisecondsDate.formatted(date: .abbreviated, time: .shortened), symbol: "clock")
                                }.buttonStyle(.plain)
                            } else {
                                NavigationLink {
                                    AutomationDetailView(configuration: configuration, automationID: nextAutomation.automationId,
                                                         onOpenConversation: onOpenConversation)
                                } label: {
                                    compactRow(title: nextAutomation.name,
                                               subtitle: nextAutomation.runAtMs.millisecondsDate.formatted(date: .abbreviated, time: .shortened), symbol: "clock")
                                }.buttonStyle(.plain)
                            }
                        }
                    }
                    if !isLoading, error == nil, attention.isEmpty, delivered.isEmpty,
                       running.isEmpty, scheduled.isEmpty, nextAutomation == nil
                    {
                        ContentUnavailableView(query.isEmpty ? "暂无进展" : "没有匹配的结果", systemImage: "checklist")
                    }
                }
                .padding(.horizontal, 20).padding(.top, 12).padding(.bottom, 24)
            }
            .onChange(of: scrollToTopToken) {
                guard scrollToTopToken > 0, isActive else { return }
                MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) {
                    scroller.scrollTo("progress-hub-top", anchor: .top)
                }
            }
        }
        .refreshable { await load() }
        .task(id: isActive ? ProgressLoadScope(configuration: configuration, language: locale.identifier) : nil) {
            if isActive {
                await load()
            }
        }
        .confirmationDialog(pendingAction?.label
            ?? AppLocalization.string("确认操作", locale: locale), isPresented: Binding(
                get: { pendingAction != nil },
                set: {
                    if !$0 {
                        pendingAction = nil
                    }
                }
            )) {
                Button("确认") {
                    guard let action = pendingAction else { return }
                    pendingAction = nil
                    Task { await perform(action) }
                }
                Button("取消", role: .cancel) { pendingAction = nil }
        } message: {
            Text("此操作会更新 Gateway 中的工作状态。")
        }
        .alert("操作未完成", isPresented: Binding(
            get: { actionError != nil },
            set: {
                if !$0 {
                    actionError = nil
                }
            }
        )) { Button("好", role: .cancel) { actionError = nil } }
        message: { Text(actionError ?? "未知错误") }
    }
}

private extension ProgressHubView {
    var runningItems: [HomeItem] {
        home?.background.filter { $0.kind != "scheduled" } ?? []
    }

    var scheduledItems: [HomeItem] {
        home?.background.filter { $0.kind == "scheduled" } ?? []
    }

    var deliveries: [HomeDelivery] {
        home?.recentDeliveries?.filter { $0.destination != nil } ?? []
    }

    func workSectionHeading(_ title: LocalizedStringKey) -> some View {
        Text(title).mobileTextStyle(.rowTitle).frame(minHeight: 44).accessibilityAddTraits(.isHeader)
    }

    func workItemSubtitle(_ item: HomeItem) -> String {
        [item.statusLabel, item.summary].compactMap { value in
            guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else { return nil }
            return trimmed
        }.joined(separator: " · ")
    }

    func attentionSummary(_ summary: String) -> String {
        if summary.contains("provider_setup_required") {
            return AppLocalization.string("请先完成模型服务配置后再继续。", locale: locale)
        }
        if summary.contains("run was still active"), summary.contains("automatic recovery") {
            return AppLocalization.string("执行已中断，已完成的操作会保留。", locale: locale)
        }
        return summary
    }

    @ViewBuilder
    func homeRow(_ item: HomeItem, showsActions: Bool) -> some View {
        if !showsActions {
            let subtitle = workItemSubtitle(item)
            if let route = item.openAction?.href.flatMap({ HomeOpenRoute(href: $0) }) {
                if case let .chat(id) = route {
                    Button { onOpenConversation(id, item.title, "main") } label: {
                        compactRow(title: item.title, subtitle: subtitle, symbol: "clock")
                    }.buttonStyle(.plain)
                } else if let page = route.workPage {
                    Button { onSelectPage(page) } label: {
                        compactRow(title: item.title, subtitle: subtitle, symbol: "clock")
                    }.buttonStyle(.plain)
                } else if let onNavigate, let dest = route.homeDestination {
                    Button { onNavigate(dest) } label: {
                        compactRow(title: item.title, subtitle: subtitle, symbol: "clock")
                    }.buttonStyle(.plain)
                } else {
                    NavigationLink { destination(for: route) } label: {
                        compactRow(title: item.title, subtitle: subtitle, symbol: "clock")
                    }.buttonStyle(.plain)
                }
            } else {
                compactRow(title: item.title, subtitle: subtitle, symbol: "clock", navigable: false)
            }
        } else {
            let secondary = item.secondaryActions ?? []
            let duplicateOpen = item.openAction?.href != nil && secondary.contains { $0.href == item.openAction?.href }
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 6) {
                    Circle().fill(mobileTheme.onAttention).frame(width: 6, height: 6).accessibilityHidden(true)
                    Text("待处理").mobileTextStyle(.caption).foregroundStyle(mobileTheme.onAttention)
                }
                Text(item.title).mobileTextStyle(.rowTitle).fontWeight(.semibold).lineLimit(3)
                if !item.summary.isEmpty, item.summary != item.title {
                    Text(attentionSummary(item.summary)).mobileTextStyle(.footnote).foregroundStyle(.secondary).lineLimit(2)
                }
                if let recommendation = item.recommendation, !recommendation.isEmpty, !item.summary.contains("provider_setup_required") {
                    Text(recommendation).mobileTextStyle(.footnote).foregroundStyle(.secondary)
                }
                if let open = item.openAction, !duplicateOpen {
                    actionControl(open)
                }
                if let primary = item.primaryAction, primary.type != "open" {
                    actionControl(primary)
                }
                ForEach(secondary) { action in actionControl(action) }
            }.padding(16).frame(maxWidth: .infinity, alignment: .leading)
                .background(mobileTheme.attention, in: .rect(cornerRadius: mobileTheme.corner(16)))
                .accessibilityIdentifier("progress-item-\(item.id)")
        }
    }

    @ViewBuilder
    func actionControl(_ action: HomeAction) -> some View {
        if let page = action.route?.workPage {
            Button(action.label) { onSelectPage(page) }.buttonStyle(.bordered)
        } else if let route = action.route {
            switch route {
            case let .chat(id):
                Button(action.label) { onOpenConversation(id, "会话", "main") }
                    .buttonStyle(.bordered)
            default:
                if let onNavigate, let dest = route.homeDestination {
                    Button(action.label) { onNavigate(dest) }
                        .buttonStyle(.bordered)
                } else {
                    NavigationLink(action.label) { destination(for: route) }
                        .buttonStyle(.bordered)
                }
            }
        } else if action.command != nil {
            Button(action.label) { pendingAction = action }
                .buttonStyle(.bordered)
                .disabled(isPerformingAction)
        } else {
            Button(action.label) { actionError = "此入口尚未在 iOS 支持。" }
                .buttonStyle(.bordered)
        }
    }

    @ViewBuilder
    func destination(for route: HomeOpenRoute) -> some View {
        switch route {
        case let .task(id):
            TaskConversationView(configuration: configuration, taskID: id)
        case let .project(id):
            ProjectDetailView(configuration: configuration, projectID: id,
                              onOpenConversation: onOpenConversation)
        case .automations:
            AutomationsView(configuration: configuration, onOpenConversation: onOpenConversation)
        case let .automation(id):
            AutomationDetailView(configuration: configuration, automationID: id,
                                 onOpenConversation: onOpenConversation)
        case let .automationRun(id):
            AutomationRunDetailView(configuration: configuration, runID: id, initialRun: nil,
                                    onOpenConversation: onOpenConversation)
        case .notes:
            NotesView(configuration: configuration, onOpenConversation: onOpenConversation)
        case let .note(id):
            NoteDetailView(configuration: configuration, noteID: id, onOpenConversation: onOpenConversation)
        case .files:
            FilesView(configuration: configuration)
        case .chat, .tasks, .projects:
            EmptyView()
        }
    }

    func compactRow(title: String, subtitle: String, symbol: String, navigable: Bool = true) -> some View {
        HStack(spacing: 12) {
            Image(systemName: symbol).frame(width: 24).foregroundStyle(.tint).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(title).mobileTextStyle(.secondary).fontWeight(.medium).lineLimit(2)
                if !subtitle.isEmpty {
                    Text(subtitle).mobileTextStyle(.caption).foregroundStyle(.secondary).lineLimit(2)
                }
            }.frame(maxWidth: .infinity, alignment: .leading)
            if navigable {
                Image(systemName: "chevron.right").font(.caption).foregroundStyle(.secondary)
            }
        }.padding(14).frame(minHeight: 64)
            .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(14)))
            .foregroundStyle(.primary)
    }

    @MainActor func perform(_ action: HomeAction) async {
        guard !isPerformingAction else { return }
        isPerformingAction = true
        defer { isPerformingAction = false }
        do {
            try await GatewayClient(configuration: configuration).performHomeAction(action)
            await load()
        } catch { actionError = error.localizedDescription }
    }

    @MainActor func load() async {
        loadRevision += 1
        let revision = loadRevision
        isLoading = true
        defer {
            if revision == loadRevision {
                isLoading = false
            }
        }
        let client = GatewayClient(configuration: configuration)
        async let homeRequest = client.fetchHome(locale: locale.identifier)
        async let automationRequest = client.fetchAutomationMetrics()
        do {
            let snapshot = try await homeRequest
            guard !Task.isCancelled, revision == loadRevision else { return }
            home = snapshot
            error = nil
        } catch is CancellationError {
            return
        } catch {
            guard !Task.isCancelled, revision == loadRevision else { return }
            self.error = error.localizedDescription
        }
        let metrics = try? await automationRequest
        guard !Task.isCancelled, revision == loadRevision else { return }
        if let metrics {
            nextAutomation = metrics.nextRun
        }
    }

    private struct ProgressLoadScope: Hashable {
        let configuration: GatewayConfiguration
        let language: String
    }
}

extension HomeDelivery {
    var destination: HomeOpenRoute? {
        let route = HomeOpenRoute(href: href)
        switch route {
        case .task, .automationRun: return route
        default: return nil
        }
    }
}

struct HomeDeliveryLink: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let item: HomeDelivery
    let configuration: GatewayConfiguration
    let onOpenConversation: (String, String, String) -> Void
    var progressCard = false
    var onNavigate: ((HomeDestination) -> Void)?

    var body: some View {
        if let route = item.destination {
            Group {
                if let onNavigate, let dest = route.homeDestination {
                    Button { onNavigate(dest) } label: {
                        deliveryRowLabel
                    }
                    .buttonStyle(.plain)
                } else {
                    NavigationLink {
                        switch route {
                        case let .task(id):
                            TaskConversationView(configuration: configuration, taskID: id)
                        case let .automationRun(id):
                            AutomationRunDetailView(configuration: configuration, runID: id, initialRun: nil,
                                                    onOpenConversation: onOpenConversation)
                        default:
                            EmptyView()
                        }
                    } label: {
                        deliveryRowLabel
                    }
                }
            }
            .accessibilityIdentifier("delivery-\(item.id)")
        }
    }

    @ViewBuilder
    private var deliveryRowLabel: some View {
        if progressCard {
            HStack(spacing: 12) {
                Image(systemName: "checkmark.circle").font(.headline)
                    .frame(width: 36, height: 36)
                    .background(.primary.opacity(0.06), in: .rect(cornerRadius: mobileTheme.corner(9)))
                    .foregroundStyle(.secondary).accessibilityHidden(true)
                deliveryLabel.frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.right").font(.caption).foregroundStyle(.tertiary)
                    .accessibilityHidden(true)
            }
            .padding(16)
            .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(16)))
            .foregroundStyle(.primary)
        } else {
            deliveryLabel
        }
    }

    private var deliveryLabel: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(item.title).mobileTextStyle(.rowTitle).lineLimit(2)
            if !item.summary.isEmpty {
                Text(item.summary).mobileTextStyle(.secondary).foregroundStyle(.secondary).lineLimit(2)
            }
        }
    }
}

enum HomeOpenRoute: Equatable {
    case tasks, task(String), projects, project(String), automations, automation(String), automationRun(String)
    case notes, note(String), files, chat(String)

    var workPage: WorkPage? {
        switch self {
        case .tasks: .tasks
        case .projects: .projects
        default: nil
        }
    }

    var homeDestination: HomeDestination? {
        switch self {
        case let .task(id): .taskChat(id)
        case let .project(id): .projectDetail(id)
        case .automations: .automations
        case let .automation(id): .automationDetail(id)
        case let .automationRun(id): .libraryAutomationRun(id)
        case .notes: .notes
        case let .note(id): .noteDetail(id)
        case .files: .files
        case .chat, .tasks, .projects: nil
        }
    }

    // swiftlint:disable:next cyclomatic_complexity
    init?(href: String) {
        guard let url = Self.relativeComponents(href) else { return nil }
        let segments = url.path.split(separator: "/", omittingEmptySubsequences: false).dropFirst().map(String.init)
        guard (1 ... 2).contains(segments.count), !segments[0].isEmpty else { return nil }
        let rawID = segments.count == 2 ? segments[1] : nil
        if let rawID, !rawID.isEmpty, !ChatMessageLink.validResourceID(rawID) {
            return nil
        }
        let id = rawID?.isEmpty == true ? nil : rawID
        let query = Self.queryValues(url)
        switch segments[0] {
        case "tasks":
            if rawID != nil, id == nil {
                return nil
            }
            self = id.map(HomeOpenRoute.task) ?? .tasks
        case "projects":
            if rawID != nil, id == nil {
                return nil
            }
            self = id.map(HomeOpenRoute.project) ?? .projects
        case "automations":
            if let run = query["run"] {
                guard let validRun = Self.checkedID(run) else { return nil }
                self = .automationRun(validRun)
            } else if let auto = query["automation"] {
                guard let validAuto = Self.checkedID(auto) else { return nil }
                self = .automation(validAuto)
            } else {
                if rawID != nil, id == nil {
                    return nil
                }
                self = id.map(HomeOpenRoute.automation) ?? .automations
            }
        case "notes", "inbox":
            if let item = query["item"] {
                guard let validItem = Self.checkedID(item) else { return nil }
                self = .note(validItem)
            } else {
                if rawID != nil, id == nil {
                    return nil
                }
                self = id.map(HomeOpenRoute.note) ?? .notes
            }
        case "files" where id == nil && rawID == nil: self = .files
        case "chat":
            guard let id else { return nil }
            self = .chat(id)
        default: return nil
        }
    }

    private static func checkedID(_ candidate: String?) -> String? {
        guard let candidate else { return nil }
        return ChatMessageLink.validResourceID(candidate) ? candidate : nil
    }

    private static func relativeComponents(_ href: String) -> URLComponents? {
        guard href.hasPrefix("/"), !href.hasPrefix("//"), href.utf8.count <= 4096,
              !href.contains("\\"), href.rangeOfCharacter(from: .controlCharacters) == nil,
              let url = URLComponents(string: href), url.scheme == nil, url.host == nil,
              url.user == nil, url.password == nil, url.port == nil
        else { return nil }
        return url
    }

    private static func queryValues(_ url: URLComponents) -> [String: String] {
        (url.queryItems ?? []).reduce(into: [String: String]()) { result, item in
            if let value = item.value {
                result[item.name] = value
            }
        }
    }
}

private struct TasksView: View {
    @Environment(\.mobileTheme) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let configuration: GatewayConfiguration
    let isActive: Bool
    var onNavigate: ((HomeDestination) -> Void)?
    var dockSearchQuery: String?

    @State private var items: [TaskListItem] = []
    @State private var filter = "all"
    @State private var pagerProgress = PageScrollProgress()
    @State private var searchText = ""
    @State private var searchOpen = false
    @FocusState private var searchFocused: Bool
    @State private var loadedSearch: String?
    @State private var nextOffset: Int?
    @State private var isLoading = false
    @State private var loadRevision = 0
    @State private var error: String?
    @State private var creating = false
    @State private var createdTaskID: String?
    @State private var selectedTaskID: String?

    private static let filterOptions: [SegmentOption<String>] = [
        SegmentOption(id: "all", title: "全部", accessibilityID: "tasks-filter-all"),
        SegmentOption(id: "open", title: "进行中", accessibilityID: "tasks-filter-open"),
        SegmentOption(id: "attention", title: "需处理", accessibilityID: "tasks-filter-attention"),
        SegmentOption(id: "closed", title: "已关闭", accessibilityID: "tasks-filter-closed")
    ]

    private var query: String {
        (dockSearchQuery ?? searchText).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var body: some View {
        MobilePagePager(pages: Self.filterOptions.map(\.id), selection: $filter, progress: pagerProgress) { page in
            tasksList(for: page)
        }
        .accessibilityIdentifier("tasks-pager")
        .background(theme.canvas)
        .safeAreaInset(edge: .top, spacing: 0) {
            VStack(spacing: 8) {
                if dockSearchQuery == nil, searchOpen {
                    PageSearchField("搜索任务", text: $searchText, focused: $searchFocused,
                                    accessibilityID: "tasks-search")
                }
                SegmentedTabs(options: Self.filterOptions, selected: filter, label: "筛选",
                              swipeToSelect: isActive, pagerProgress: pagerProgress)
                { next in
                    MobileMotion.perform(MobileMotion.pagerDuration, reduceMotion: reduceMotion) { filter = next }
                }
                .accessibilityIdentifier("tasks-filter-tabs")
            }
            .padding(.horizontal, MobileDesignTokens.pagePaddingX)
            .padding(.bottom, 8)
            .background(theme.canvas)
        }
        .mobileSearchBack(isActive && dockSearchQuery == nil && searchOpen) {
            searchFocused = false
            searchOpen = false
            searchText = ""
        }
        .onChange(of: isActive) {
            if !isActive {
                searchFocused = false
            }
        }
        .task(id: isActive ? query : nil) {
            guard isActive, loadedSearch != query else { return }
            error = nil
            if !query.isEmpty {
                do { try await Task.sleep(for: .milliseconds(250)) } catch { return }
            }
            await load(search: query)
        }
        .toolbar {
            if isActive {
                ToolbarItem(placement: .topBarTrailing) {
                    HStack(spacing: 8) {
                        if dockSearchQuery == nil {
                            PageSearchButton("搜索任务", isOpen: $searchOpen, query: $searchText,
                                             accessibilityID: "tasks-open-search")
                        }
                        MobileHeaderIconButton("新建任务", systemImage: "plus", tone: .accent) {
                            searchFocused = false
                            creating = true
                        }
                        .accessibilityIdentifier("tasks-create")
                    }
                }
                .mobileTransparentToolbarItem()
            }
        }
        .sheet(isPresented: $creating, onDismiss: {
            guard let taskID = createdTaskID else { return }
            createdTaskID = nil
            if let onNavigate {
                onNavigate(.taskChat(taskID))
            } else {
                selectedTaskID = taskID
            }
            Task { await load(search: query) }
        }) {
            TaskEditorView(configuration: configuration) { createdTaskID = $0.id }
        }
        .navigationDestination(item: $selectedTaskID) { taskID in
            TaskConversationView(configuration: configuration, taskID: taskID)
        }
    }

    private func tasksList(for pageFilter: String) -> some View {
        let visible = visibleItems(for: pageFilter)
        return List {
            if visible.isEmpty, isLoading || loadedSearch != query, error == nil {
                ProgressListSkeleton()
            } else if visible.isEmpty, nextOffset == nil, error == nil {
                let filtered = !query.isEmpty || pageFilter != "all"
                VStack(spacing: 8) {
                    Text(filtered ? "没有匹配的任务" : "暂无任务").foregroundStyle(theme.secondary)
                    if !filtered {
                        Button("新建任务") { creating = true }
                    } else if dockSearchQuery == nil || pageFilter != "all" {
                        Button("清除筛选") {
                            MobileMotion.perform(MobileMotion.pagerDuration, reduceMotion: reduceMotion) { filter = "all" }
                            searchText = ""
                        }
                    }
                }
                .frame(maxWidth: .infinity).padding(.vertical, 24)
                .listRowBackground(Color.clear).listRowSeparator(.hidden)
            }
            ForEach(visible) { item in
                taskListRow(item)
            }
            if loadedSearch == query, let offset = nextOffset {
                Button("加载更多") { Task { await load(search: query, offset: offset) } }
                    .disabled(isLoading)
                    .accessibilityIdentifier("tasks-load-more")
                    .task(id: pageFilter == filter ? offset : nil) {
                        guard isActive, pageFilter == filter, nextOffset == offset, !isLoading else { return }
                        await load(search: query, offset: offset)
                    }
            }
            if let error {
                Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.secondary)
                Button("重试") { Task { await load(search: query) } }
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .refreshable { await load(search: query) }
    }

    private func taskListRow(_ item: TaskListItem) -> some View {
        Button {
            if let onNavigate {
                onNavigate(.taskChat(item.id))
            } else {
                selectedTaskID = item.id
            }
        } label: {
            ProgressRow(
                title: item.task.title,
                subtitle: item.presentation?.reason ?? item.task.contract?.objective ?? item.task.body,
                state: taskPresentationLabel(item.displayStatus),
                date: item.task.updatedAt.millisecondsDate,
                symbol: "checkmark.circle", workspaceStyle: true,
                active: ["ready", "active", "running", "in_progress"].contains(item.displayStatus),
                priority: item.task.priority
            )
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("task-\(item.id)")
        .listRowInsets(EdgeInsets(top: 4, leading: MobileDesignTokens.pagePaddingX, bottom: 4,
                                  trailing: MobileDesignTokens.pagePaddingX))
        .listRowBackground(Color.clear).listRowSeparator(.hidden)
    }

    private func visibleItems(for pageFilter: String) -> [TaskListItem] {
        guard loadedSearch == query else { return [] }
        return items.filter { item in
            switch pageFilter {
            case "all": true
            case "closed": item.task.phase == "closed"
            case "attention": item.task.phase != "closed" && item.needsUserAttention
            default: item.task.phase != "closed"
            }
        }
    }

    @MainActor private func load(search: String, offset: Int = 0) async {
        guard search == query, offset == 0 || (!isLoading && nextOffset == offset) else { return }
        loadRevision += 1
        let revision = loadRevision
        isLoading = true
        defer {
            if revision == loadRevision {
                isLoading = false
            }
        }
        do {
            let page = try await GatewayClient(configuration: configuration).fetchTasks(search: search, offset: offset, limit: 40)
            guard !Task.isCancelled, revision == loadRevision, search == query else { return }
            var seen = Set(offset == 0 ? [] : items.map(\.id))
            let incoming = page.items.filter { seen.insert($0.id).inserted }
            items = offset == 0 ? incoming : items + incoming
            loadedSearch = search
            let next = offset + page.items.count
            nextOffset = !page.items.isEmpty && next < page.total ? next : nil
            error = nil
        } catch is CancellationError {
        } catch {
            guard !Task.isCancelled, revision == loadRevision, search == query else { return }
            self.error = error.localizedDescription
        }
    }
}

struct ProjectsView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let configuration: GatewayConfiguration
    let onOpenConversation: (String, String, String) -> Void

    var isActive = true
    var onNavigate: ((HomeDestination) -> Void)?
    var dockSearchQuery: String?

    @State private var items: [ProjectRecord] = []
    @State private var filter = "all"
    @State private var pagerProgress = PageScrollProgress()
    @State private var searchText = ""
    @State private var searchOpen = false
    @FocusState private var isSearchFocused: Bool
    @State private var isLoading = true
    @State private var error: String?
    @State private var creating = false
    @State private var selectedProject: String?

    private static let filterOptions: [SegmentOption<String>] = [
        SegmentOption(id: "all", title: "全部", accessibilityID: "projects-filter-all"),
        SegmentOption(id: "active", title: "活跃", accessibilityID: "projects-filter-active"),
        SegmentOption(id: "archived", title: "已归档", accessibilityID: "projects-filter-archived")
    ]

    var body: some View {
        VStack(spacing: 0) {
            VStack(spacing: 8) {
                if dockSearchQuery == nil, searchOpen {
                    PageSearchField("搜索项目", text: $searchText, focused: $isSearchFocused,
                                    accessibilityID: "projects-search")
                }
                SegmentedTabs(options: Self.filterOptions, selected: filter, label: "筛选",
                              swipeToSelect: isActive, pagerProgress: pagerProgress)
                { next in
                    MobileMotion.perform(MobileMotion.pagerDuration, reduceMotion: reduceMotion) { filter = next }
                }
                .accessibilityIdentifier("projects-filter-tabs")
            }
            .padding(.horizontal, MobileDesignTokens.pagePaddingX)
            .padding(.bottom, 8)
            MobilePagePager(pages: Self.filterOptions.map(\.id), selection: $filter, progress: pagerProgress) { page in
                projectsList(for: page)
            }
            .accessibilityIdentifier("projects-pager")
        }
        .background(mobileTheme.canvas)
        .mobileSearchBack(isActive && dockSearchQuery == nil && searchOpen) {
            isSearchFocused = false
            searchOpen = false
            searchText = ""
        }
        .task { await load() }
        .toolbar {
            if isActive {
                ToolbarItem(placement: .topBarTrailing) {
                    HStack(spacing: 8) {
                        if dockSearchQuery == nil {
                            PageSearchButton("搜索项目", isOpen: $searchOpen, query: $searchText,
                                             accessibilityID: "projects-open-search")
                        }
                        MobileHeaderIconButton("新建项目", systemImage: "plus", tone: .accent) { creating = true }
                            .accessibilityIdentifier("project-create")
                    }
                }
                .mobileTransparentToolbarItem()
            }
        }
        .onChange(of: isActive) { _, active in
            if !active {
                isSearchFocused = false
            }
        }
        .navigationDestination(item: $selectedProject) { id in
            ProjectDetailView(configuration: configuration, projectID: id, onOpenConversation: onOpenConversation) { updated in
                if let index = items.firstIndex(where: { $0.id == updated.id }) {
                    items[index] = updated
                }
            }
        }
        .sheet(isPresented: $creating) {
            ProjectManageView(configuration: configuration) { project in
                filter = "all"
                items.insert(project, at: 0)
            }
        }
        .alert("无法读取项目", isPresented: errorBinding) { Button("好", role: .cancel) {} } message: { Text(error ?? "未知错误") }
    }

    private func projectsList(for pageFilter: String) -> some View {
        let visible = visibleItems(for: pageFilter)
        return List {
            if isLoading, items.isEmpty {
                ProgressListSkeleton()
            } else if visible.isEmpty {
                let filtered = pageFilter != "all" || !(dockSearchQuery ?? searchText).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                VStack(spacing: 8) {
                    Text(filtered ? "没有匹配的项目" : "暂无项目").foregroundStyle(mobileTheme.secondary)
                    if !filtered {
                        Button("新建项目") { creating = true }
                    } else if dockSearchQuery == nil || pageFilter != "all" {
                        Button("清除筛选") {
                            MobileMotion.perform(MobileMotion.pagerDuration, reduceMotion: reduceMotion) { filter = "all" }
                            searchText = ""
                        }
                    }
                }
                .frame(maxWidth: .infinity).padding(.vertical, 24)
                .listRowBackground(Color.clear).listRowSeparator(.hidden)
            } else {
                ForEach(visible) { project in
                    Group {
                        if let onNavigate {
                            Button { onNavigate(.projectDetail(project.id)) } label: { projectRow(project) }
                                .buttonStyle(.plain)
                        } else {
                            Button { selectedProject = project.id } label: { projectRow(project) }
                                .buttonStyle(.plain)
                        }
                    }
                    .accessibilityIdentifier("project-\(project.id)")
                    .listRowInsets(EdgeInsets(top: 4, leading: MobileDesignTokens.pagePaddingX, bottom: 4,
                                              trailing: MobileDesignTokens.pagePaddingX))
                    .listRowBackground(Color.clear)
                    .listRowSeparator(.hidden)
                }
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .refreshable { await load() }
    }

    private func projectRow(_ project: ProjectRecord) -> some View {
        ProgressRow(title: project.name, subtitle: project.brief ?? project.description,
                    state: "project_status_" + project.status, date: project.updatedAt.millisecondsDate,
                    symbol: "folder", workspaceStyle: true, active: project.status != "archived")
    }

    private func visibleItems(for pageFilter: String) -> [ProjectRecord] {
        let query = (dockSearchQuery ?? searchText).trimmingCharacters(in: .whitespacesAndNewlines)
        return items.filter { project in
            (pageFilter == "all" || (pageFilter == "archived") == (project.status == "archived")) &&
                (query.isEmpty || project.name.localizedCaseInsensitiveContains(query))
        }
        .sorted { lhs, rhs in
            if (lhs.pinnedAt != nil) != (rhs.pinnedAt != nil) {
                return lhs.pinnedAt != nil
            }
            return lhs.updatedAt == rhs.updatedAt ? lhs.id < rhs.id : lhs.updatedAt > rhs.updatedAt
        }
    }

    private var errorBinding: Binding<Bool> {
        Binding(get: { error != nil }, set: {
            if !$0 {
                error = nil
            }
        })
    }

    @MainActor private func load() async {
        let scope = ComposerDraftStore.accountScope(configuration)
        let requestedAt = Date.now
        if items.isEmpty {
            items = MobileListCache.shared.read(.projects, scope: scope) ?? []
        }
        isLoading = true
        defer { isLoading = false }
        do {
            let loaded = try await GatewayClient(configuration: configuration).fetchProjects().items
            try Task.checkCancellation()
            items = loaded
            MobileListCache.shared.write(loaded, to: .projects, scope: scope, requestedAt: requestedAt)
            error = nil
        } catch is CancellationError {} catch { self.error = error.localizedDescription }
    }
}
