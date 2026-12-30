import SwiftUI

// swiftlint:disable file_length

struct AutomationsView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let configuration: GatewayConfiguration
    let onOpenConversation: (String, String, String) -> Void
    var onOpenSidebar: (() -> Void)?
    var onOpenDetail: ((String) -> Void)?
    var retapToken = 0
    var tabBarClearance: CGFloat = 0
    var dockSearchQuery: String?
    var dockSearchClearance: CGFloat = 0
    var onSearchOpenChange: ((Bool) -> Void)?

    @State private var items: [AutomationRecord] = []
    @AppStorage("navigation.automation-filter") private var filter = "all"
    @State private var filterMenuOpen = false
    @State private var searchText = ""
    @State private var searchOpen = false
    @State private var examplesOpen = false
    @State private var pendingExamplePrompt: String?
    @State private var setupPrompt: String?
    @State private var editingAutomation: AutomationRecord?
    @State private var selectedAutomationID: String?
    @State private var workingID: String?
    @State private var isLoading = true
    @State private var error: String?

    private var isZh: Bool {
        locale.language.languageCode?.identifier == "zh"
    }

    private var activeSearchQuery: String {
        (dockSearchQuery ?? searchText).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var body: some View {
        VStack(spacing: 0) {
            if !searchOpen, dockSearchQuery == nil, !activeSearchQuery.isEmpty {
                HStack {
                    ActiveSearchChip(
                        query: activeSearchQuery,
                        chipID: "automation-active-search-chip",
                        clearID: "automation-active-search-clear",
                        onEdit: {
                            MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) {
                                searchOpen = true
                            }
                        },
                        onClear: { searchText = "" }
                    )
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, MobileDesignTokens.pagePaddingX)
                .padding(.bottom, 8)
            }
            ScrollViewReader { proxy in
                automationsList(for: filter)
                    .onChange(of: retapToken) { _, _ in
                        if reduceMotion {
                            proxy.scrollTo("automations-top", anchor: .top)
                        } else {
                            withAnimation { proxy.scrollTo("automations-top", anchor: .top) }
                        }
                    }
            }
        }
        .background(mobileTheme.canvas)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if dockSearchQuery == nil {
                BottomActionSearchBar(
                    title: "搜索自动化",
                    expanded: $searchOpen,
                    query: $searchText,
                    hasTabBarBelow: onOpenSidebar != nil,
                    searchButtonID: "automation-open-search",
                    inputID: "automation-search",
                    closeButtonID: "automation-open-search-close",
                    onSubmit: collapseSearchKeepingFilter,
                    onCollapse: collapseSearchKeepingFilter,
                    onClose: closeSearchAndClear
                ) {
                    AutomationsDockActions(
                        disabled: setupPrompt != nil,
                        onOpenExamples: {
                            collapseSearchKeepingFilter()
                            examplesOpen = true
                        },
                        onCreate: {
                            collapseSearchKeepingFilter()
                            setupPrompt = ""
                        }
                    )
                }
                .padding(.bottom, tabBarClearance)
            } else {
                Color.clear.frame(height: dockSearchClearance)
            }
        }
        .onChange(of: searchOpen) { _, open in onSearchOpenChange?(open) }
        .onDisappear { onSearchOpenChange?(false) }
        .task { await load() }
        .mobilePlainPageTitle(Text("自动化"))
        .mobileSearchBack(onOpenSidebar == nil && dockSearchQuery == nil && (searchOpen || !activeSearchQuery.isEmpty)) {
            if searchOpen {
                closeSearchAndClear()
            } else {
                searchText = ""
            }
        }
        .toolbar {
            if let onOpenSidebar {
                ToolbarItem(placement: .topBarLeading) {
                    MobileHeaderIconButton("侧栏", systemImage: "line.3.horizontal", size: 44, action: onOpenSidebar)
                        .accessibilityIdentifier("automations-header-sidebar")
                }
                .mobileTransparentToolbarItem()
            }
            ToolbarItem(placement: .topBarTrailing) {
                filterMenuButton
            }
            .mobileTransparentToolbarItem()
        }
        .navigationDestination(item: $selectedAutomationID) { id in
            AutomationDetailView(configuration: configuration, automationID: id, onOpenConversation: onOpenConversation,
                                 onChanged: { Task { await load() } })
        }
        .sheet(isPresented: $examplesOpen, onDismiss: {
            if let prompt = pendingExamplePrompt {
                pendingExamplePrompt = nil
                setupPrompt = prompt
            }
        }) {
            AutomationExamplesDrawerSheet(
                onSelectPrompt: { prompt in
                    pendingExamplePrompt = prompt
                    examplesOpen = false
                },
                onCreateCustom: {
                    pendingExamplePrompt = ""
                    examplesOpen = false
                }
            )
            .presentationDetents([.medium, .large])
            .presentationDragIndicator(.visible)
        }
        .sheet(item: $editingAutomation, onDismiss: { Task { await load() } }) { automation in
            AutomationEditorView(configuration: configuration, existing: automation)
        }
        .modifier(AutomationSetupPresentation(configuration: configuration, scope: .workspace,
                                              prompt: $setupPrompt, onClosed: { Task { await load() } }))
        .alert("无法读取自动化", isPresented: errorBinding) { Button("好", role: .cancel) {} } message: { Text(error ?? "未知错误") }
    }
}

private extension AutomationsView {
    var filterMenuButton: some View {
        Button {
            filterMenuOpen.toggle()
        } label: {
            MobileHeaderIconLabel(
                systemImage: "line.3.horizontal.decrease",
                tone: filter == "all" ? .neutral : .accent
            )
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(verbatim: isZh ? "筛选自动化" : "Filter automations"))
        .accessibilityIdentifier("automation-filter-button")
        .popover(isPresented: $filterMenuOpen, attachmentAnchor: .rect(.bounds), arrowEdge: .top) {
            filterPopoverContent
                .presentationCompactAdaptation(.popover)
        }
    }

    private var filterPopoverContent: some View {
        VStack(alignment: .leading, spacing: 2) {
            ForEach(filterOptions) { option in
                let isSelected = filter == option.id
                let subtitle = filterCountSubtitle(for: option.id)
                Button {
                    filter = option.id
                    filterMenuOpen = false
                } label: {
                    HStack(alignment: .top, spacing: 12) {
                        Image(systemName: "checkmark")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(mobileTheme.foreground)
                            .opacity(isSelected ? 1 : 0)
                            .frame(width: 20, height: 22)
                            .accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(option.title)
                                .font(.body.weight(.medium))
                                .foregroundStyle(mobileTheme.foreground)
                            if let subtitle {
                                Text(verbatim: subtitle)
                                    .font(.footnote)
                                    .foregroundStyle(mobileTheme.secondary)
                            }
                        }
                        Spacer(minLength: 8)
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 10)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(isSelected ? .isSelected : [])
                .accessibilityIdentifier(option.accessibilityID)
            }
        }
        .padding(.vertical, 8)
        .frame(minWidth: 216)
        .background(mobileTheme.panel)
        .accessibilityIdentifier("automation-filter-menu")
    }

    private func filterCountSubtitle(for key: String) -> String? {
        guard key != "all" else { return nil }
        let count = items.filter { matchesFilter($0, pageFilter: key) }.count
        if count == 0 {
            return isZh ? "暂无自动化" : "No automations"
        }
        if isZh {
            return "\(count) 个自动化"
        }
        return count == 1 ? "1 automation" : "\(count) automations"
    }

    private func automationsList(for pageFilter: String) -> some View {
        let visible = visibleItems(for: pageFilter)
        return List {
            Color.clear
                .frame(height: 0)
                .id("automations-top")
                .listRowInsets(EdgeInsets())
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)
            if isLoading, items.isEmpty {
                ProgressListSkeleton()
            } else if visible.isEmpty, pageFilter != "all" || !activeSearchQuery.isEmpty {
                VStack(spacing: 8) {
                    Text("没有匹配的自动化").foregroundStyle(mobileTheme.secondary)
                    Button("清除筛选") {
                        filter = "all"
                        searchText = ""
                    }
                }
                .frame(maxWidth: .infinity).padding(.vertical, 24)
                .listRowBackground(Color.clear).listRowSeparator(.hidden)
            } else {
                ForEach(visible) { automation in
                    automationRow(automation)
                }
            }
            if !isLoading, error == nil, items.isEmpty, pageFilter == "all", activeSearchQuery.isEmpty {
                automationEmptyStateRow
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .refreshable { await load() }
    }

    private func automationRow(_ automation: AutomationRecord) -> some View {
        ZStack(alignment: .topTrailing) {
            Button {
                if searchOpen {
                    collapseSearchKeepingFilter()
                }
                if let onOpenDetail {
                    onOpenDetail(automation.id)
                } else {
                    selectedAutomationID = automation.id
                }
            } label: {
                AutomationListRow(automation: automation)
                    .padding(.trailing, 38)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("automation-\(automation.id)")

            AutomationActionsMenu(automation: automation, inList: true, busy: workingID != nil,
                                  onEdit: { editingAutomation = automation },
                                  onToggle: { Task { await toggle(automation) } },
                                  onDelete: { Task { await delete(automation) } })
                .padding(2)
        }
        .listRowSeparator(.hidden)
        .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(18)))
        .listRowBackground(Color.clear)
        .listRowInsets(EdgeInsets(top: 4, leading: MobileDesignTokens.pagePaddingX, bottom: 4,
                                  trailing: MobileDesignTokens.pagePaddingX))
    }

    private var automationEmptyStateRow: some View {
        VStack(spacing: 10) {
            Image(systemName: "clock.arrow.circlepath")
                .font(.title2)
                .foregroundStyle(mobileTheme.secondary)
                .frame(width: 52, height: 52)
                .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(16)))
            Text("还没有自动化任务")
                .font(.headline)
                .foregroundStyle(mobileTheme.foreground)
            Text("可以让 Ada 定时整理简报、跟进项目或提醒重要事项。点下方「示例」快速挑一个，或直接「新建」。")
                .font(.footnote)
                .foregroundStyle(mobileTheme.secondary)
                .multilineTextAlignment(.center)
                .frame(maxWidth: 260)
            HStack(spacing: 8) {
                Button("浏览示例") {
                    examplesOpen = true
                }
                .font(.subheadline.weight(.medium))
                .foregroundStyle(mobileTheme.foreground)
                .padding(.horizontal, 14)
                .padding(.vertical, 8)
                .background(mobileTheme.panel, in: .capsule)
                .buttonStyle(.plain)
                .accessibilityIdentifier("automation-empty-browse-examples")

                Button("新建自动化") {
                    setupPrompt = ""
                }
                .font(.subheadline.weight(.medium))
                .foregroundStyle(mobileTheme.action)
                .padding(.horizontal, 14)
                .padding(.vertical, 8)
                .background(mobileTheme.action.opacity(0.12), in: .capsule)
                .buttonStyle(.plain)
                .disabled(setupPrompt != nil)
                .accessibilityIdentifier("automation-empty-create")
            }
            .padding(.top, 4)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 44)
        .listRowBackground(Color.clear)
        .listRowSeparator(.hidden)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("automation-empty-state")
    }

    private func collapseSearchKeepingFilter() {
        if searchText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            searchText = ""
        }
        MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) { searchOpen = false }
    }

    private func closeSearchAndClear() {
        searchText = ""
        MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) { searchOpen = false }
    }

    private var filterOptions: [SegmentOption<String>] {
        [
            SegmentOption(id: "all", title: "全部", accessibilityID: "automation-filter-all"),
            SegmentOption(id: "enabled", title: "已启用", accessibilityID: "automation-filter-enabled"),
            SegmentOption(id: "paused", title: "已暂停", accessibilityID: "automation-filter-paused"),
            SegmentOption(id: "attention", title: "需关注", accessibilityID: "automation-filter-attention")
        ]
    }

    private func matchesFilter(_ item: AutomationRecord, pageFilter: String) -> Bool {
        switch pageFilter {
        case "enabled": item.enabled
        case "paused": !item.enabled
        case "attention": ["failed", "timeout", "timed_out"].contains(item.state?.lastRunStatus ?? "")
        default: true
        }
    }

    private func visibleItems(for pageFilter: String) -> [AutomationRecord] {
        searchedItems.filter { matchesFilter($0, pageFilter: pageFilter) }
    }

    @MainActor private func toggle(_ automation: AutomationRecord) async {
        guard workingID == nil else { return }
        workingID = automation.id
        defer { workingID = nil }
        do {
            let updated = try await GatewayClient(configuration: configuration).setAutomation(automation, enabled: !automation.enabled)
            if let index = items.firstIndex(where: { $0.id == updated.id }) {
                items[index] = updated
            }
            await load()
        } catch { self.error = error.localizedDescription }
    }

    @MainActor private func delete(_ automation: AutomationRecord) async {
        guard workingID == nil else { return }
        workingID = automation.id
        defer { workingID = nil }
        do {
            try await GatewayClient(configuration: configuration).deleteAutomation(automation)
            items.removeAll { $0.id == automation.id }
            await load()
        } catch { self.error = error.localizedDescription }
    }

    private var searchedItems: [AutomationRecord] {
        let query = activeSearchQuery
        guard !query.isEmpty else { return items }
        return items.filter { $0.name.localizedCaseInsensitiveContains(query) }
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
            items = MobileListCache.shared.read(.automations, scope: scope) ?? []
        }
        isLoading = true
        defer { isLoading = false }
        do {
            let loaded = try await GatewayClient(configuration: configuration).fetchAutomations()
            try Task.checkCancellation()
            items = loaded
            MobileListCache.shared.write(loaded, to: .automations, scope: scope, requestedAt: requestedAt)
            error = nil
        } catch is CancellationError {} catch { self.error = error.localizedDescription }
    }
}

private extension AutomationRecord {
    var canEditFromMobile: Bool {
        management == nil && trigger.schedule?.kind == "cron" && action.kind == "agent"
    }

    var canToggleFromMobile: Bool {
        management?.editable?.contains("enabled") ?? (management == nil)
    }

    var canDeleteFromMobile: Bool {
        management?.deletable ?? (management == nil)
    }

    var canRunFromMobile: Bool {
        management?.runnable != false
    }
}

// swiftlint:disable:next cyclomatic_complexity
func automationScheduleText(_ automation: AutomationRecord, locale: Locale, expression: String? = nil) -> Text {
    let schedule = automation.trigger.schedule
    if let once = schedule?.onceAt, let date = ISO8601DateFormatter().date(from: once) {
        return Text("仅执行一次 · \(date.formatted(.dateTime.month().day().hour().minute().locale(locale)))")
    }
    if let interval = schedule?.everyMs, interval > 0 {
        if interval.isMultiple(of: 3_600_000) {
            return Text("每 \(interval / 3_600_000) 小时")
        }
        if interval.isMultiple(of: 60000) {
            return Text("每 \(interval / 60000) 分钟")
        }
    }
    if automation.trigger.kind == "manual" {
        return Text("手动触发")
    }
    let custom = Text("自定义计划")
    let fields = (expression ?? schedule?.cronExpression ?? "").split(whereSeparator: \.isWhitespace)
    guard fields.count == 5, fields[3] == "*" else { return custom }
    if fields.dropFirst().allSatisfy({ $0 == "*" }), fields[0].hasPrefix("*/"),
       let interval = Int(fields[0].dropFirst(2)), (1 ... 59).contains(interval), 60.isMultiple(of: interval)
    {
        return Text("每 \(interval) 分钟")
    }
    if fields[0] == "0", fields.suffix(3).allSatisfy({ $0 == "*" }), fields[1].hasPrefix("*/"),
       let interval = Int(fields[1].dropFirst(2)), (1 ... 23).contains(interval), 24.isMultiple(of: interval)
    {
        return Text("每 \(interval) 小时")
    }
    guard fields[0].allSatisfy(\.isNumber), fields[1].allSatisfy(\.isNumber),
          let minute = Int(fields[0]), (0 ... 59).contains(minute), let hour = Int(fields[1]), (0 ... 23).contains(hour)
    else { return custom }
    let time = String(format: "%02d:%02d", hour, minute)
    if fields[2] == "*", fields[4] == "*" {
        return Text("每天 \(time)")
    }
    if fields[2] == "*", fields[4] == "1-5" {
        return Text("工作日 \(time)")
    }
    if fields[2] == "*", fields[4].count == 1, let weekday = Int(fields[4]), (0 ... 7).contains(weekday) {
        let formatter = DateFormatter()
        formatter.locale = locale
        let day = formatter.shortWeekdaySymbols[weekday % 7]
        return Text("每\(day) \(time)")
    }
    if fields[4] == "*", fields[2].allSatisfy(\.isNumber), let day = Int(fields[2]), (1 ... 31).contains(day) {
        return Text("每月 \(day) 日 \(time)")
    }
    return custom
}

private struct AutomationListRow: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    let automation: AutomationRecord

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            MobileListGlyph(systemImage: "clock")
            VStack(alignment: .leading, spacing: 4) {
                Text(automation.name).mobileTextStyle(.rowTitle).lineLimit(2)
                automationScheduleText(automation, locale: locale)
                    .mobileTextStyle(.secondary).foregroundStyle(mobileTheme.secondary).lineLimit(1)
                Text(automation.enabled ? LocalizedStringResource("已启用") : LocalizedStringResource("已暂停"))
                    .mobileTextStyle(.caption).foregroundStyle(automation.enabled ? mobileTheme.action : mobileTheme.secondary)
                if automation.enabled, let next = automation.state?.nextRunAtMs {
                    let date = next.millisecondsDate.formatted(.dateTime.month().day().hour().minute())
                    Text("下次运行 · \(date)")
                        .mobileTextStyle(.caption).foregroundStyle(mobileTheme.secondary).lineLimit(1)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.leading, 14).padding(.trailing, 10).padding(.vertical, 12)
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
    }
}

private struct AutomationActionsMenu: View {
    let automation: AutomationRecord
    let inList: Bool
    let busy: Bool
    let onEdit: () -> Void
    let onToggle: () -> Void
    let onDelete: () -> Void
    @State private var confirmingDelete = false

    var body: some View {
        if automation.canEditFromMobile || automation.canDeleteFromMobile || (inList && automation.canToggleFromMobile) {
            Menu {
                if automation.canEditFromMobile {
                    Button("编辑自动化", systemImage: "pencil", action: onEdit)
                        .accessibilityIdentifier("automation-menu-edit")
                }
                if inList, automation.canToggleFromMobile {
                    Button(automation.enabled ? LocalizedStringKey("暂停") : LocalizedStringKey("启用"),
                           systemImage: automation.enabled ? "pause.circle" : "play.circle", action: onToggle)
                        .accessibilityIdentifier("automation-menu-toggle")
                }
                if automation.canDeleteFromMobile {
                    Button("删除", systemImage: "trash", role: .destructive) { confirmingDelete = true }
                        .accessibilityIdentifier("automation-menu-delete")
                }
            } label: {
                if inList {
                    Label("自动化操作", systemImage: "ellipsis.circle").labelStyle(.iconOnly)
                        .frame(minWidth: 44, minHeight: 44)
                } else {
                    MobileHeaderIconLabel(systemImage: "ellipsis.circle")
                }
            }
            .accessibilityLabel("自动化操作")
            .buttonStyle(.plain)
            .disabled(busy)
            .accessibilityIdentifier(inList ? "automation-card-menu-\(automation.id)" : "automation-detail-menu")
            .confirmationDialog("删除自动化？", isPresented: $confirmingDelete, titleVisibility: .visible) {
                Button("删除", role: .destructive, action: onDelete)
                Button("取消", role: .cancel) {}
            }
        }
    }
}

struct AutomationDetailView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let configuration: GatewayConfiguration
    let automationID: String
    let onOpenConversation: (String, String, String) -> Void
    var onChanged: () -> Void = {}
    @Environment(\.dismiss) private var dismiss

    @Environment(\.locale) private var locale
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @State private var automation: AutomationRecord?
    @State private var runs: [AutomationRunRecord] = []
    @State private var runsError: String?
    @State private var isWorking = false
    @State private var error: String?
    @State private var editingAutomation: AutomationRecord?
    @State private var openedRunID: String?
    @State private var actionError: String?

    var body: some View {
        Group {
            if let automation {
                List {
                    Section {
                        VStack(alignment: .leading, spacing: 18) {
                            Group {
                                if dynamicTypeSize.isAccessibilitySize {
                                    VStack(alignment: .leading, spacing: 10) {
                                        automationIcon
                                        automationIdentity(automation)
                                    }
                                } else {
                                    HStack(alignment: .top, spacing: 14) {
                                        automationIcon
                                        automationIdentity(automation)
                                    }
                                }
                            }
                            Group {
                                if dynamicTypeSize.isAccessibilitySize {
                                    VStack(spacing: 12) {
                                        if automation.canRunFromMobile {
                                            runButton
                                        }
                                        if automation.canToggleFromMobile {
                                            enabledButton(automation)
                                        }
                                    }
                                } else {
                                    HStack(spacing: 12) {
                                        if automation.canRunFromMobile {
                                            runButton
                                        }
                                        if automation.canToggleFromMobile {
                                            enabledButton(automation)
                                        }
                                    }
                                }
                            }
                        }
                        .padding(.vertical, 8)
                    }
                    Section("运行方式") {
                        AutomationDetailValueRow("计划") { automationScheduleText(automation, locale: locale) }
                        if let next = automation.state?.nextRunAtMs {
                            AutomationDetailValueRow("下次运行") {
                                Text(next.millisecondsDate, format: .dateTime.month().day().hour().minute())
                            }
                        }
                        if let last = automation.state?.lastRunAtMs {
                            AutomationDetailValueRow("上次运行") {
                                Text(last.millisecondsDate, format: .dateTime.month().day().hour().minute())
                            }
                        }
                        if let instruction = automation.action.instruction ?? automation.action.goal ?? automation.description {
                            AutomationInstructionView(instruction: instruction)
                        }
                    }
                    if let status = automation.state?.lastRunStatus {
                        Section("运行状态") {
                            AutomationDetailValueRow("结果") {
                                Text(LocalizedStringKey(status))
                            }
                        }
                    }
                    Section("最近运行") {
                        if let runsError {
                            Label(runsError, systemImage: "exclamationmark.triangle").foregroundStyle(.red)
                            Button("重试") { Task { await loadRuns() } }
                        }
                        if runs.isEmpty {
                            Text("暂无运行记录").foregroundStyle(.secondary)
                        }
                        ForEach(runs) { run in
                            NavigationLink {
                                AutomationRunDetailView(configuration: configuration, runID: run.id, initialRun: run,
                                                        onOpenConversation: onOpenConversation)
                            } label: {
                                ProgressRow(title: AppLocalization.string(run.status, locale: locale),
                                            subtitle: run.error ?? run.summary,
                                            state: automation.name, date: run.createdAtMs.millisecondsDate,
                                            symbol: run.status == "succeeded" ? "checkmark.circle" : "clock")
                            }
                            .accessibilityIdentifier("automation-run-\(run.id)")
                        }
                    }
                }
            } else if let error {
                ContentUnavailableView("无法读取自动化", systemImage: "exclamationmark.triangle", description: Text(error))
            } else {
                ProgressView("正在读取自动化…")
            }
        }
        .mobilePageTitle(Text("自动化"))
        .toolbar {
            if let automation {
                ToolbarItem(placement: .topBarTrailing) {
                    AutomationActionsMenu(automation: automation, inList: false, busy: isWorking,
                                          onEdit: { editingAutomation = automation }, onToggle: {},
                                          onDelete: { Task { await delete(automation) } })
                }
                .mobileTransparentToolbarItem()
            }
        }
        .task { await load() }
        .sheet(item: $editingAutomation, onDismiss: { Task { await load(); onChanged() } }) { automation in
            AutomationEditorView(configuration: configuration, existing: automation)
        }
        .navigationDestination(isPresented: Binding(get: { openedRunID != nil }, set: {
            if !$0 {
                openedRunID = nil
            }
        })) {
            if let openedRunID {
                AutomationRunDetailView(configuration: configuration, runID: openedRunID, initialRun: nil,
                                        onOpenConversation: onOpenConversation)
            }
        }
        .alert("操作未完成", isPresented: Binding(get: { actionError != nil }, set: {
            if !$0 {
                actionError = nil
            }
        })) {
            Button("好", role: .cancel) {}
        } message: {
            Text(actionError ?? "未知错误")
        }
        .overlay {
            if isWorking {
                ProgressView().padding().background(.regularMaterial, in: .circle)
            }
        }
    }

    private var automationIcon: some View {
        Image(systemName: "clock")
            .font(.title2)
            .foregroundStyle(.tint)
            .frame(width: 48, height: 48)
            .background(mobileTheme.action.opacity(0.10), in: .circle)
            .accessibilityHidden(true)
    }

    private func automationIdentity(_ automation: AutomationRecord) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(automation.name)
                .mobileTextStyle(.detailTitle)
                .fixedSize(horizontal: false, vertical: true)
            Text(automation.enabled
                ? LocalizedStringResource("已启用")
                : LocalizedStringResource("已暂停"))
                .mobileTextStyle(.secondary)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private var runButton: some View {
        Button { Task { await run() } } label: {
            Text("立即运行")
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, minHeight: 48)
        }
        .buttonStyle(.borderedProminent)
        .disabled(isWorking)
    }

    private func enabledButton(_ automation: AutomationRecord) -> some View {
        Button {
            Task { await setEnabled(!automation.enabled) }
        } label: {
            Text(automation.enabled
                ? LocalizedStringResource("暂停")
                : LocalizedStringResource("启用"))
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, minHeight: 48)
        }
        .buttonStyle(.bordered)
        .disabled(isWorking)
    }

    @MainActor private func load() async {
        do {
            let client = GatewayClient(configuration: configuration)
            automation = try await client.fetchAutomation(id: automationID)
            error = nil
            await loadRuns()
        } catch { self.error = error.localizedDescription }
    }

    @MainActor private func loadRuns() async {
        do {
            runs = try await GatewayClient(configuration: configuration).fetchAutomationRuns(id: automationID)
            runsError = nil
        } catch {
            runsError = error.localizedDescription
        }
    }

    @MainActor private func setEnabled(_ enabled: Bool) async {
        guard let automation else { return }
        isWorking = true
        defer { isWorking = false }
        do {
            self.automation = try await GatewayClient(configuration: configuration).setAutomation(automation, enabled: enabled)
            onChanged()
        } catch { actionError = error.localizedDescription }
    }

    @MainActor private func delete(_ automation: AutomationRecord) async {
        guard !isWorking else { return }
        isWorking = true
        defer { isWorking = false }
        do {
            try await GatewayClient(configuration: configuration).deleteAutomation(automation)
            onChanged()
            dismiss()
        } catch { actionError = error.localizedDescription }
    }

    @MainActor private func run() async {
        isWorking = true
        defer { isWorking = false }
        do {
            let runID = try await GatewayClient(configuration: configuration).runAutomation(id: automationID)
            await load()
            openedRunID = runID
        } catch { actionError = error.localizedDescription }
    }
}

private struct AutomationDetailValueRow<Value: View>: View {
    let label: LocalizedStringKey
    @ViewBuilder let value: Value

    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    init(_ label: LocalizedStringKey, @ViewBuilder value: () -> Value) {
        self.label = label
        self.value = value()
    }

    var body: some View {
        Group {
            if dynamicTypeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: 6) {
                    Text(label)
                    value.foregroundStyle(.secondary)
                }
            } else {
                HStack(alignment: .firstTextBaseline, spacing: 12) {
                    Text(label)
                    Spacer(minLength: 12)
                    value
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.trailing)
                }
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityElement(children: .combine)
    }
}

private struct AutomationInstructionView: View {
    let instruction: String

    @State private var isExpanded = false

    private let previewLimit = 240

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(verbatim: displayedInstruction)
                .frame(maxWidth: .infinity, alignment: .leading)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
                .accessibilityIdentifier("automation-definition-body")
            if instruction.count > previewLimit {
                Button {
                    isExpanded.toggle()
                } label: {
                    if isExpanded {
                        Text("收起完整内容")
                    } else {
                        Text("展开完整内容")
                    }
                }
                .buttonStyle(.plain)
                .foregroundStyle(.tint)
                .frame(maxWidth: .infinity, minHeight: 48)
                .accessibilityIdentifier("automation-definition-toggle")
            }
        }
    }

    private var displayedInstruction: String {
        guard !isExpanded, instruction.count > previewLimit else { return instruction }
        return String(instruction.prefix(previewLimit)).trimmingCharacters(in: .whitespacesAndNewlines) + "…"
    }
}

private struct AutomationsDockActions: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let disabled: Bool
    let onOpenExamples: () -> Void
    let onCreate: () -> Void

    var body: some View {
        HStack(spacing: 4) {
            Button(action: onOpenExamples) {
                Label("示例", systemImage: "sparkles")
                    .lineLimit(1)
                    .padding(.horizontal, 12)
                    .frame(height: MobileDockLayout.controlHeight - 8)
                    .contentShape(.capsule)
            }
            .disabled(disabled)
            .accessibilityIdentifier("automation-ideas-toggle")
            Button(action: onCreate) {
                Label("新建", systemImage: "plus")
                    .lineLimit(1)
                    .padding(.horizontal, 12)
                    .frame(height: MobileDockLayout.controlHeight - 8)
                    .foregroundStyle(mobileTheme.action)
                    .background(mobileTheme.action.opacity(0.12), in: .capsule)
            }
            .disabled(disabled)
            .accessibilityIdentifier("automation-create-in-chat")
        }
        .buttonStyle(.plain)
        .font(.subheadline.weight(.semibold))
        .padding(4)
        .frame(height: MobileDockLayout.controlHeight)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("automation-capture-actions")
    }
}
