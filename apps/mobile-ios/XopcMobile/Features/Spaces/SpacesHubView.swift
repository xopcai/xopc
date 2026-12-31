// swiftlint:disable file_length
import SwiftUI

struct SpacesHubView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    let configuration: GatewayConfiguration
    let spaces: [SpaceSummary]
    let layout: SpacesLayout
    let buildTracker: SpaceBuildTracker
    let onRefresh: () async -> Void
    let onOpenSpace: (SpaceSummary) -> Void
    let onOpenSpaceByExtensionID: (String) -> Void
    let onCreateViaChat: (String) -> Void
    let onApplyLayout: (SpacesLayout) async throws -> Void
    let onOpenTabEditor: (BottomTabEditorRequest) -> Void
    var onOpenSidebar: (() -> Void)?
    var tabBarClearance: CGFloat = 0
    var searchDismissToken = 0
    var onSearchOpenChange: ((Bool) -> Void)?

    @State private var searchText = ""
    @State private var searchOpen = false
    @State private var creatorMode: SpaceCreatorInitialMode?
    @State private var showRemixImport = false
    @State private var remixInitialURL = ""
    @State private var inlineVoiceRecorder = VoiceRecorder()
    @State private var holdingInlineVoice = false
    @State private var cancellingInlineVoice = false
    @State private var transcribingInlineVoice = false
    @State private var inlineVoiceTask: Task<Void, Never>?
    @State private var errorMessage: String?
    @State private var storeApps: [StoreAppItem] = []
    @State private var selectedCategory = "all"
    @State private var installingPackages: Set<String> = []
    @State private var pendingRemoveSpace: SpaceSummary?
    @State private var draggedSpace: SpaceSummary?
    @State private var dragLocation: CGPoint = .zero
    @State private var slotFrames: [MobileTab: CGRect] = [:]
    @State private var unpinZoneFrame: CGRect = .zero
    @State private var hoveredTab: MobileTab?
    @State private var hoveringUnpinZone = false
    @State private var dragStartFeedback = 0
    @State private var undoToastMessage: String?
    @State private var undoPreviousLayout: SpacesLayout?
    @State private var undoDismissTask: Task<Void, Never>?

    private var createAppChatPrompt: String {
        locale.identifier.lowercased().hasPrefix("zh")
            ? "帮我创建一个可安装的自定义应用，先问我想做什么。"
            : "Help me create an installable custom app. Ask what it should do."
    }

    private let inspirationChips: [(String, String)] = [
        ("晨间简报", "帮我创建一个可安装的自定义应用「晨间简报」：顶部显示今日问候与完成进度，列出今日最重要的 3 件事并支持离线一键勾选。"),
        ("订阅账单", "帮我创建一个可安装的自定义应用「订阅账单」：记录月度/年度订阅服务、金额和续费日，自动汇总月支出并提醒即将扣费项。"),
        ("习惯热力图", "帮我创建一个可安装的自定义应用「习惯打卡」：每天一键打卡核心微习惯，展示连胜天数和最近 7 天热力点。"),
        ("专注复盘", "帮我创建一个可安装的自定义应用「每日复盘」：记录今日 3 件收获、情绪打分和明日计划，支持按天翻阅。"),
        ("阅读摘录", "帮我创建一个可安装的自定义应用「阅读摘录」：收集文章和书摘，按待读、在读、已读分类筛选。")
    ]

    private var availableCategories: [String] {
        var result = ["all"]
        for item in storeApps {
            let categories = [item.category].compactMap(\.self) + (item.categories ?? [])
            for raw in categories {
                let category = raw.trimmingCharacters(in: .whitespacesAndNewlines)
                if !category.isEmpty, !result.contains(category) {
                    result.append(category)
                }
            }
        }
        return result
    }

    private var searchQuery: String {
        searchText.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var hasActiveSearch: Bool {
        !searchQuery.isEmpty
    }

    private var filteredSpaces: [SpaceSummary] {
        guard hasActiveSearch else { return spaces }
        return spaces.filter { space in
            space.name.localizedCaseInsensitiveContains(searchQuery)
                || (space.description?.localizedCaseInsensitiveContains(searchQuery) == true)
                || space.idea.localizedCaseInsensitiveContains(searchQuery)
                || space.extensionId.localizedCaseInsensitiveContains(searchQuery)
        }
    }

    private var filteredStoreApps: [StoreAppItem] {
        if hasActiveSearch {
            return storeApps.filter { item in
                item.displayName.localizedCaseInsensitiveContains(searchQuery)
                    || item.name.localizedCaseInsensitiveContains(searchQuery)
                    || item.description.localizedCaseInsensitiveContains(searchQuery)
            }
        }
        return selectedCategory == "all"
            ? storeApps
            : storeApps.filter { $0.category == selectedCategory || $0.categories?.contains(selectedCategory) == true }
    }

    private var featuredStoreApps: [StoreAppItem] {
        let verified = storeApps.filter(\.verified)
        return Array((verified.isEmpty ? storeApps : verified).prefix(3))
    }

    private var installedExtensionIDs: Set<String> {
        BottomTabLayoutEditor.installedExtensionIDs(from: spaces)
    }

    private var resolvedTabLayout: ResolvedMobileTabLayout {
        SpaceScheduleResolver.resolveMobileTabLayout(
            layout: layout,
            installedExtensionIDs: installedExtensionIDs
        )
    }

    private var spaceLabels: [String: String] {
        Dictionary(spaces.map { ($0.extensionId, $0.name) }, uniquingKeysWith: { _, latest in latest })
    }

    var body: some View {
        ZStack(alignment: .bottom) {
            spacesHubScrollContent
            spacesHubDragOverlay
        }
        .coordinateSpace(name: "spaces-hub-root")
        .onPreferenceChange(SpaceDragSlotFrameKey.self) { slotFrames = $0 }
        .onPreferenceChange(SpaceUnpinZoneFrameKey.self) { unpinZoneFrame = $0 }
        .sensoryFeedback(.impact(weight: .light, intensity: 0.7), trigger: dragStartFeedback)
        .mobilePageTitle(Text("我的应用"))
        .safeAreaInset(edge: .bottom, spacing: 0) {
            spacesHubBottomDock
        }
        .mobileSearchBack(onOpenSidebar == nil && (searchOpen || hasActiveSearch)) {
            if searchOpen {
                closeSearchAndClear()
            } else {
                searchText = ""
            }
        }
        .onChange(of: searchOpen) { _, open in onSearchOpenChange?(open) }
        .onChange(of: searchDismissToken) { _, _ in searchOpen = false }
        .toolbar {
            if let onOpenSidebar {
                ToolbarItem(placement: .topBarLeading) {
                    MobileHeaderIconButton("打开导航", systemImage: "line.3.horizontal", action: onOpenSidebar)
                        .accessibilityIdentifier("chat-header-sidebar")
                }
                .mobileTransparentToolbarItem()
            }
        }
        .onChange(of: XopcSpaceRemixInbox.shared.pendingURL, initial: true) { _, _ in
            if let incoming = XopcSpaceRemixInbox.shared.consume() {
                remixInitialURL = incoming
                showRemixImport = true
            }
        }
        .sheet(isPresented: $showRemixImport) {
            SpaceRemixImportSheet(
                configuration: configuration,
                initialURL: remixInitialURL,
                onImported: { imported in
                    Task {
                        await onRefresh()
                        onOpenSpaceByExtensionID(imported.extensionId)
                    }
                },
                onClose: {
                    showRemixImport = false
                    remixInitialURL = ""
                }
            )
        }
        .sheet(item: $creatorMode) { mode in
            SpaceCreatorSheet(
                configuration: configuration,
                buildTracker: buildTracker,
                initialMode: mode,
                onRefreshSpaces: onRefresh,
                onOpenApp: { extID in
                    onOpenSpaceByExtensionID(extID)
                },
                onDismiss: {
                    creatorMode = nil
                }
            )
        }
        .onDisappear {
            searchOpen = false
            onSearchOpenChange?(false)
            inlineVoiceTask?.cancel()
            inlineVoiceRecorder.cancel()
        }
        .task {
            await loadStoreApps()
            await buildTracker.refresh(using: configuration)
        }
        .refreshable {
            await onRefresh()
            await loadStoreApps()
            await buildTracker.refresh(using: configuration)
        }
        .confirmationDialog(
            pendingRemoveSpace.map { $0.status == "installed" ? "卸载「\($0.name)」" : "删除「\($0.name)」" } ?? "",
            isPresented: Binding(
                get: { pendingRemoveSpace != nil },
                set: {
                    if !$0 {
                        pendingRemoveSpace = nil
                    }
                }
            ),
            titleVisibility: .visible
        ) {
            if let target = pendingRemoveSpace {
                Button(target.status == "installed" ? "卸载应用" : "删除草稿", role: .destructive) {
                    Task { await removeSpace(target) }
                }
            }
            Button("取消", role: .cancel) { pendingRemoveSpace = nil }
        } message: {
            Text("卸载后将自动取消底部导航栏固定，重新获取可继续使用原有数据。")
        }
    }
}

private extension SpacesHubView {
    var spacesHubScrollContent: some View {
        VStack(spacing: 0) {
            if !searchOpen, hasActiveSearch {
                HStack {
                    ActiveSearchChip(
                        query: searchQuery,
                        chipID: "spaces-hub-active-search-chip",
                        clearID: "spaces-hub-active-search-clear",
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

            ScrollView {
                LazyVStack(alignment: .leading, spacing: 18) {
                    if let errorMessage {
                        errorBanner(errorMessage)
                    }

                    if hasActiveSearch {
                        if filteredSpaces.isEmpty, filteredStoreApps.isEmpty {
                            MobileEmptyState(
                                message: AppLocalization.string("没有匹配的应用", locale: locale),
                                systemImage: "magnifyingglass",
                                actionLabel: AppLocalization.string("清除搜索", locale: locale)
                            ) {
                                searchText = ""
                            }
                        } else {
                            if !filteredSpaces.isEmpty {
                                mySpacesSection
                            }
                            if !filteredStoreApps.isEmpty {
                                exploreStoreSection
                            }
                        }
                    } else {
                        creatorStudioCard

                        if !buildTracker.activeCreationJobs.isEmpty {
                            activeBuildsSection
                        }

                        if !spaces.isEmpty {
                            mySpacesSection
                        }

                        if !storeApps.isEmpty {
                            if !featuredStoreApps.isEmpty {
                                spotlightSection
                            }
                            exploreStoreSection
                        }
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 10)
                .padding(.bottom, draggedSpace != nil ? 140 : 24)
            }
            .scrollDisabled(draggedSpace != nil)
        }
        .background(mobileTheme.canvas)
    }

    @ViewBuilder
    var spacesHubDragOverlay: some View {
        if let draggedSpace {
            SpaceDragDropDock(
                draggedSpace: draggedSpace,
                visibleTabs: resolvedTabLayout.visibleBottomTabs,
                spaces: spaces,
                spaceLabels: spaceLabels,
                layout: layout,
                installedExtensionIDs: installedExtensionIDs,
                hoveredTab: hoveredTab,
                hoveringUnpinZone: hoveringUnpinZone,
                isDraggedPinned: layout.mobilePins.contains { $0.extensionId == draggedSpace.extensionId }
            )
            .transition(.move(edge: .bottom).combined(with: .opacity))
            .zIndex(5)

            SpaceDragPreviewPill(space: draggedSpace)
                .position(x: dragLocation.x, y: max(56, dragLocation.y - 34))
                .allowsHitTesting(false)
                .zIndex(6)
        }
    }

    var spacesHubBottomDock: some View {
        VStack(spacing: 0) {
            if let undoToastMessage, let undoPreviousLayout {
                undoToastBanner(message: undoToastMessage, previousLayout: undoPreviousLayout)
                    .padding(.horizontal, MobileDesignTokens.pagePaddingX)
                    .padding(.bottom, 8)
                    .zIndex(1)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
            BottomActionSearchBar(
                title: "搜索应用",
                expanded: $searchOpen,
                query: $searchText,
                hasTabBarBelow: onOpenSidebar != nil,
                tabBarClearance: tabBarClearance,
                searchButtonID: "spaces-hub-open-search",
                inputID: "spaces-hub-search",
                clearID: "spaces-hub-search-clear",
                closeButtonID: "spaces-hub-open-search-close",
                onSubmit: collapseSearchKeepingFilter,
                onCollapse: collapseSearchKeepingFilter,
                onClose: closeSearchAndClear
            ) {
                HStack(spacing: 4) {
                    Button {
                        collapseSearchKeepingFilter()
                        showRemixImport = true
                    } label: {
                        Label("导入", systemImage: "link")
                            .lineLimit(1)
                            .padding(.horizontal, 12)
                            .frame(height: MobileDockLayout.controlHeight - 8)
                            .contentShape(.capsule)
                    }
                    .accessibilityLabel("链接 Remix")
                    .accessibilityIdentifier("spaces-hub-remix-import")

                    DockCreateButton(title: "新建") {
                        collapseSearchKeepingFilter()
                        creatorMode = .freeCompose()
                    }
                    .accessibilityLabel("新建应用")
                    .accessibilityIdentifier("spaces-hub-create")
                }
                .buttonStyle(.plain)
                .font(.subheadline.weight(.semibold))
                .padding(4)
                .frame(height: MobileDockLayout.controlHeight)
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("spaces-hub-actions")
            }
        }
        .opacity(draggedSpace == nil ? 1 : 0)
        .allowsHitTesting(draggedSpace == nil)
    }

    func errorBanner(_ message: String) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "exclamationmark.circle")
                .foregroundStyle(mobileTheme.danger)
            Text(message)
                .font(.caption)
                .foregroundStyle(mobileTheme.danger)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button {
                errorMessage = nil
            } label: {
                Image(systemName: "xmark")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.danger)
            }
            .buttonStyle(.plain)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .background(mobileTheme.dangerSoft, in: RoundedRectangle(cornerRadius: 14))
    }

    var creatorStudioCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 12) {
                Image(systemName: "wand.and.stars")
                    .font(.system(size: 17, weight: .semibold))
                    .foregroundStyle(mobileTheme.action)
                    .frame(width: 38, height: 38)
                    .background(mobileTheme.accentSoft, in: RoundedRectangle(cornerRadius: 12, style: .continuous))

                VStack(alignment: .leading, spacing: 2) {
                    Text("做个自己的小应用")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(mobileTheme.foreground)
                    Text("说一句话、拍张图，或挑个配方 2 秒生成")
                        .font(.caption)
                        .foregroundStyle(mobileTheme.secondary)
                        .lineLimit(1)
                }
                Spacer()
            }

            HStack(spacing: 8) {
                Button {
                    creatorMode = .freeCompose()
                } label: {
                    HStack(spacing: 8) {
                        Image(systemName: "sparkles")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(mobileTheme.action)
                        Text(
                            transcribingInlineVoice
                                ? "正在识别语音…"
                                : (holdingInlineVoice
                                    ? (cancellingInlineVoice ? "松开取消录音" : String(format: "正在聆听 %.0fs · 松开制作", inlineVoiceRecorder.duration))
                                    : "想做什么应用？点此输入…")
                        )
                        .font(.footnote)
                        .foregroundStyle(holdingInlineVoice ? mobileTheme.foreground : mobileTheme.tertiary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .lineLimit(1)
                    }
                    .padding(.leading, 14)
                    .padding(.trailing, 6)
                    .frame(height: MobileDesignTokens.buttonHeightLg)
                }
                .buttonStyle(.plain)

                Image(systemName: holdingInlineVoice ? "waveform" : "mic.fill")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(cancellingInlineVoice ? mobileTheme.danger : mobileTheme.onAction)
                    .frame(width: 36, height: 36)
                    .background(
                        cancellingInlineVoice ? mobileTheme.dangerSoft : mobileTheme.action,
                        in: Circle()
                    )
                    .padding(.trailing, 6)
                    .contentShape(Circle())
                    .gesture(
                        DragGesture(minimumDistance: 0)
                            .onChanged { value in
                                if !holdingInlineVoice {
                                    startInlineVoiceCapture()
                                }
                                cancellingInlineVoice = value.translation.height < -60
                            }
                            .onEnded { value in
                                finishInlineVoiceCapture(cancelled: value.translation.height < -60)
                            }
                    )
                    .accessibilityLabel("按住说话创建应用")
            }
            .background(
                holdingInlineVoice ? mobileTheme.accentSoft : mobileTheme.input,
                in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusComposer), style: .continuous)
            )

            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(SpaceCreatorRecipePreset.defaults) { preset in
                        Button {
                            creatorMode = .recipe(preset)
                        } label: {
                            HStack(spacing: 5) {
                                Text(preset.icon)
                                    .font(.caption)
                                Text(preset.label)
                                    .font(.caption.weight(.medium))
                                    .foregroundStyle(mobileTheme.foreground)
                            }
                            .padding(.horizontal, 11)
                            .padding(.vertical, 7)
                            .background(mobileTheme.grouped, in: Capsule())
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
        }
        .padding(16)
        .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusLg), style: .continuous))
    }

    var activeBuildsSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(buildTracker.activeCreationJobs) { job in
                Button {
                    creatorMode = .resumeJob(job)
                } label: {
                    HStack(spacing: 12) {
                        ZStack {
                            Circle()
                                .fill(mobileTheme.accentSoft)
                                .frame(width: 40, height: 40)
                            if job.stage == .permissionRequired || job.stage == .blueprintRequired {
                                Text(job.previewMeta.icon ?? "✨")
                                    .font(.body)
                            } else {
                                ProgressView()
                                    .controlSize(.small)
                                    .tint(mobileTheme.action)
                            }
                        }

                        VStack(alignment: .leading, spacing: 3) {
                            HStack(spacing: 6) {
                                Text(job.previewMeta.name)
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(mobileTheme.foreground)
                                    .lineLimit(1)
                                Text(
                                    job.stage == .permissionRequired
                                        ? "待确认权限"
                                        : (job.stage == .blueprintRequired ? "待确认方案" : "制作中 \(Int(job.progress * 100))%")
                                )
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(mobileTheme.action)
                                .padding(.horizontal, 7)
                                .padding(.vertical, 2)
                                .background(mobileTheme.accentSoft, in: Capsule())
                            }
                            Text(job.label)
                                .font(.caption)
                                .foregroundStyle(mobileTheme.secondary)
                                .lineLimit(1)
                        }

                        Spacer(minLength: 4)
                        Image(systemName: "chevron.right")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(mobileTheme.tertiary)
                    }
                    .padding(14)
                    .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous))
                }
                .buttonStyle(.plain)
            }
        }
    }

    func startInlineVoiceCapture() {
        guard !holdingInlineVoice, !transcribingInlineVoice else { return }
        holdingInlineVoice = true
        cancellingInlineVoice = false
        errorMessage = nil
        dragStartFeedback += 1
        inlineVoiceTask?.cancel()
        inlineVoiceTask = Task {
            await inlineVoiceRecorder.start()
            if holdingInlineVoice, let err = inlineVoiceRecorder.errorMessage {
                errorMessage = err
            }
        }
    }

    func finishInlineVoiceCapture(cancelled: Bool) {
        guard holdingInlineVoice else { return }
        holdingInlineVoice = false
        cancellingInlineVoice = false
        inlineVoiceTask?.cancel()
        guard !cancelled, inlineVoiceRecorder.isRecording else {
            inlineVoiceRecorder.cancel()
            return
        }
        let audio = inlineVoiceRecorder.finishRecording()
        inlineVoiceRecorder.cancel()
        guard let audio, audio.duration >= 0.35 else { return }
        transcribingInlineVoice = true
        inlineVoiceTask = Task {
            defer { transcribingInlineVoice = false }
            do {
                let text = try await GatewayClient(configuration: configuration)
                    .transcribeVoice(audio, language: locale.language.languageCode?.identifier)
                let cleaned = text.trimmingCharacters(in: .whitespacesAndNewlines)
                if !cleaned.isEmpty {
                    creatorMode = .freeCompose(initialIdea: cleaned, autoSubmit: true)
                }
            } catch {
                errorMessage = error.localizedDescription
            }
        }
    }

    var mySpacesSection: some View {
        let activePinnedCount = layout.mobilePins.filter { installedExtensionIDs.contains($0.extensionId) }.count
        let displayedSpaces = filteredSpaces
        return VStack(alignment: .leading, spacing: 10) {
            HStack {
                HStack(spacing: 6) {
                    Text("我的应用")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(mobileTheme.foreground)
                    Text("\(displayedSpaces.count)")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(mobileTheme.secondary)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2)
                        .background(mobileTheme.grouped, in: Capsule())
                }
                Spacer()
                Button {
                    onOpenTabEditor(BottomTabEditorRequest())
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "rectangle.grid.1x2")
                            .font(.caption2.weight(.semibold))
                        Text(activePinnedCount > 0 ? "底栏 \(activePinnedCount)/2 · 编辑" : "编辑底栏")
                            .font(.caption.weight(.medium))
                    }
                    .foregroundStyle(mobileTheme.action)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(mobileTheme.accentSoft, in: Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("spaces-hub-edit-bottom-tabs")
            }

            if !installedExtensionIDs.isEmpty {
                Text("长按应用卡片并拖到底部槽位，可直接固定或替换底栏")
                    .font(.caption2)
                    .foregroundStyle(mobileTheme.tertiary)
            }

            LazyVGrid(columns: [GridItem(.flexible(), spacing: 10), GridItem(.flexible(), spacing: 10)], spacing: 10) {
                ForEach(displayedSpaces) { space in
                    mySpaceCard(space)
                }
            }
        }
    }

    func spaceCardHeading(_ space: SpaceSummary, isPinned: Bool, canDragToPin: Bool) -> some View {
        HStack(alignment: .top) {
            if let emoji = space.icon, !emoji.isEmpty {
                Text(emoji)
                    .font(.title3)
                    .frame(width: 42, height: 42)
                    .background(mobileTheme.accentSoft, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            } else {
                appIconView(iconUrl: resolveIconUrl(for: space), icon: space.icon, title: space.name, seed: space.extensionId, size: 42, cornerRadius: 12)
            }
            Spacer()
            if buildTracker.recentlyReadyAppIDs.contains(space.id) {
                Text("新做好")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(mobileTheme.success)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 3)
                    .background(mobileTheme.successSoft, in: Capsule())
            }
            spaceCardMenu(for: space, isPinned: isPinned, canDragToPin: canDragToPin)
        }
    }

    func mySpaceCard(_ space: SpaceSummary) -> some View {
        let isPinned = layout.mobilePins.contains { $0.extensionId == space.extensionId }
        let canDragToPin = space.enabled && space.installationState == "installed"
        let isBeingDragged = draggedSpace?.extensionId == space.extensionId
        let status = statusPresentation(for: space, isPinned: isPinned)

        let cardBody = VStack(alignment: .leading, spacing: 10) {
            spaceCardHeading(space, isPinned: isPinned, canDragToPin: canDragToPin)

            VStack(alignment: .leading, spacing: 3) {
                Text(space.name)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(mobileTheme.foreground)
                    .lineLimit(1)
                Text(space.description ?? (space.idea.isEmpty ? "自定义个人应用" : space.idea))
                    .font(.caption)
                    .foregroundStyle(mobileTheme.secondary)
                    .lineLimit(1)
            }
            HStack(spacing: 5) {
                Circle().fill(status.dot).frame(width: 6, height: 6)
                Text(status.label).font(.caption2).foregroundStyle(status.text).lineLimit(1)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: 18))
        .overlay(RoundedRectangle(cornerRadius: 18).stroke(isBeingDragged ? mobileTheme.action : mobileTheme.border, lineWidth: isBeingDragged ? 1.5 : 0.5))
        .opacity(isBeingDragged ? 0.45 : 1.0)
        .scaleEffect(isBeingDragged ? 0.96 : 1.0)
        .contentShape(.rect)
        .onTapGesture {
            guard draggedSpace == nil else { return }
            buildTracker.clearRecentlyReady(appID: space.id)
            if let activeJob = buildTracker.activeJob(forAppID: space.id), space.installationState != "installed" {
                creatorMode = .resumeJob(activeJob)
            } else {
                onOpenSpace(space)
            }
        }

        if canDragToPin {
            return AnyView(cardBody.gesture(spaceCardDragGesture(for: space)))
        }
        return AnyView(cardBody)
    }

    func spaceCardMenu(for space: SpaceSummary, isPinned: Bool, canDragToPin: Bool) -> some View {
        Menu {
            if canDragToPin {
                Button {
                    Task {
                        if isPinned {
                            await unpinFromMobile(space: space)
                        } else {
                            await pinToMobile(space: space)
                        }
                    }
                } label: {
                    Label(isPinned ? "取消底栏固定" : "固定到底栏", systemImage: isPinned ? "pin.slash" : "pin")
                }
                Button {
                    onOpenTabEditor(BottomTabEditorRequest(
                        initialSelectedTab: isPinned ? .pinnedSpace(space.extensionId) : nil,
                        pendingExtensionID: isPinned ? nil : space.extensionId
                    ))
                } label: {
                    Label("编辑底部导航", systemImage: "rectangle.grid.1x2")
                }
                Divider()
            }
            Button(role: .destructive) {
                pendingRemoveSpace = space
            } label: {
                Label(space.status == "installed" ? "卸载应用" : "删除草稿", systemImage: "trash")
            }
        } label: {
            Image(systemName: "ellipsis.circle")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(mobileTheme.secondary)
                .frame(width: 30, height: 30)
                .background(mobileTheme.grouped, in: Circle())
        }
        .accessibilityLabel("应用更多操作")
    }

    func spaceCardDragGesture(for space: SpaceSummary) -> some Gesture {
        LongPressGesture(minimumDuration: 0.22)
            .sequenced(before: DragGesture(minimumDistance: 0, coordinateSpace: .named("spaces-hub-root")))
            .onChanged { phase in
                guard case let .second(true, drag) = phase else { return }
                if draggedSpace?.extensionId != space.extensionId {
                    collapseSearchKeepingFilter()
                    dragStartFeedback += 1
                    withAnimation(reduceMotion ? nil : .spring(response: 0.24, dampingFraction: 0.85)) {
                        draggedSpace = space
                    }
                }
                if let drag {
                    dragLocation = drag.location
                    updateDragHover(at: drag.location, space: space)
                }
            }
            .onEnded { phase in
                if case let .second(true, drag) = phase {
                    if let drag {
                        updateDragHover(at: drag.location, space: space)
                    }
                    finishCardDrag(for: space)
                } else {
                    clearDragState()
                }
            }
    }

    var spotlightSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("精选推荐")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(mobileTheme.foreground)
                Spacer()
                Text("编辑严选")
                    .font(.caption)
                    .foregroundStyle(mobileTheme.tertiary)
            }

            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 12) {
                    ForEach(Array(featuredStoreApps.enumerated()), id: \.element.id) { index, item in
                        spotlightCard(item, index: index)
                    }
                }
            }
        }
    }

    func spotlightCard(_ item: StoreAppItem, index: Int) -> some View {
        let tint: Color = index == 0 ? mobileTheme.accentSoft : (index == 1 ? Color.purple.opacity(0.12) : mobileTheme.successSoft)
        let kickerColor: Color = index == 0 ? mobileTheme.action : (index == 1 ? Color.purple : mobileTheme.success)
        let kickerPrefix = index == 0 ? "今日推荐" : (index == 1 ? "编辑精选" : "人气应用")
        let cat = item.category.map(categoryLabel) ?? "精选"

        return VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 6) {
                Text("\(kickerPrefix) · \(cat)")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(kickerColor)
                Text(item.displayName)
                    .font(.headline.weight(.bold))
                    .foregroundStyle(mobileTheme.foreground)
                    .lineLimit(1)
                Text(item.description)
                    .font(.caption)
                    .foregroundStyle(mobileTheme.secondary)
                    .lineLimit(2)
            }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(tint)

            HStack(spacing: 10) {
                appIconView(iconUrl: item.iconUrl, title: item.displayName, seed: item.name, size: 40, cornerRadius: 11)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 4) {
                        Text(item.displayName)
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(mobileTheme.foreground)
                            .lineLimit(1)
                        if item.verified {
                            Image(systemName: "checkmark.seal.fill")
                                .font(.caption2)
                                .foregroundStyle(mobileTheme.action)
                        }
                    }
                    Text("官方认证 · 离线可用")
                        .font(.caption2)
                        .foregroundStyle(mobileTheme.tertiary)
                }
                Spacer(minLength: 4)
                storeActionButton(for: item)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 11)
            .background(mobileTheme.panel)
        }
        .frame(width: 282)
        .clipShape(RoundedRectangle(cornerRadius: 20))
        .overlay(RoundedRectangle(cornerRadius: 20).stroke(mobileTheme.border, lineWidth: 0.5))
    }

    var exploreStoreSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("探索全部")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(mobileTheme.foreground)
                Spacer()
                Text("一键获取 · 离线可用")
                    .font(.caption)
                    .foregroundStyle(mobileTheme.tertiary)
            }

            if !hasActiveSearch, availableCategories.count > 1 {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(availableCategories, id: \.self) { cat in
                            let active = selectedCategory == cat
                            Button {
                                selectedCategory = cat
                            } label: {
                                Text(categoryLabel(cat))
                                    .font(.caption.weight(active ? .semibold : .regular))
                                    .foregroundStyle(active ? mobileTheme.panel : mobileTheme.secondary)
                                    .padding(.horizontal, 13)
                                    .padding(.vertical, 6)
                                    .background(active ? mobileTheme.foreground : mobileTheme.panel, in: Capsule())
                                    .overlay(Capsule().stroke(active ? Color.clear : mobileTheme.border, lineWidth: 0.5))
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
            }

            VStack(spacing: 0) {
                ForEach(Array(filteredStoreApps.enumerated()), id: \.element.id) { idx, item in
                    HStack(spacing: 12) {
                        appIconView(iconUrl: item.iconUrl, title: item.displayName, seed: item.name, size: 50, cornerRadius: 13)

                        VStack(alignment: .leading, spacing: 3) {
                            HStack(spacing: 4) {
                                Text(item.displayName)
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(mobileTheme.foreground)
                                    .lineLimit(1)
                                if item.verified {
                                    Image(systemName: "checkmark.seal.fill")
                                        .font(.caption)
                                        .foregroundStyle(mobileTheme.action)
                                }
                            }
                            Text(item.description)
                                .font(.caption)
                                .foregroundStyle(mobileTheme.secondary)
                                .lineLimit(2)
                            if item.installedAppId != nil, item.updateAvailable {
                                Text("有新版本 v\(item.latestVersion)")
                                    .font(.caption2)
                                    .foregroundStyle(mobileTheme.action)
                            } else {
                                Text("\(item.category.map { categoryLabel($0) + " · " } ?? "")离线可用")
                                    .font(.caption2)
                                    .foregroundStyle(mobileTheme.tertiary)
                            }
                        }

                        Spacer(minLength: 4)
                        storeActionButton(for: item)
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 13)
                    .contentShape(.rect)
                    .onTapGesture {
                        if let installedId = item.installedAppId,
                           let space = spaces.first(where: { $0.id == installedId })
                        {
                            onOpenSpace(space)
                        }
                    }
                    .contextMenu {
                        Button {
                            creatorMode = .remix(item)
                        } label: {
                            Label("按我习惯改版 (Remix)", systemImage: "wand.and.stars")
                        }
                    }

                    if idx < filteredStoreApps.count - 1 {
                        Divider()
                            .padding(.leading, 76)
                            .padding(.trailing, 14)
                    }
                }
            }
            .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: 20))
            .overlay(RoundedRectangle(cornerRadius: 20).stroke(mobileTheme.border, lineWidth: 0.5))
        }
    }

    @ViewBuilder
    func storeActionButton(for item: StoreAppItem) -> some View {
        let isBusy = installingPackages.contains(item.name)
        if let installedId = item.installedAppId, item.updateAvailable {
            Button(isBusy ? "更新中" : "更新") {
                Task { await upgradeFromStore(item: item, appID: installedId) }
            }
            .font(.caption.weight(.semibold))
            .foregroundStyle(mobileTheme.onAction)
            .padding(.horizontal, 14)
            .frame(minWidth: 62, minHeight: 30)
            .background(mobileTheme.action, in: Capsule())
            .buttonStyle(.plain)
            .disabled(isBusy)
        } else if let installedId = item.installedAppId {
            Button("打开") {
                if let space = spaces.first(where: { $0.id == installedId }) {
                    onOpenSpace(space)
                }
            }
            .font(.caption.weight(.semibold))
            .foregroundStyle(mobileTheme.foreground)
            .padding(.horizontal, 14)
            .frame(minWidth: 62, minHeight: 30)
            .background(mobileTheme.grouped, in: Capsule())
            .buttonStyle(.plain)
        } else {
            Button(isBusy ? "安装中" : "获取") {
                Task { await installFromStore(item: item) }
            }
            .font(.caption.weight(.semibold))
            .foregroundStyle(mobileTheme.action)
            .padding(.horizontal, 14)
            .frame(minWidth: 62, minHeight: 30)
            .background(mobileTheme.accentSoft, in: Capsule())
            .buttonStyle(.plain)
            .disabled(isBusy)
        }
    }

    func appIconView(iconUrl: String?, icon: String? = nil, title: String, seed: String, size: CGFloat, cornerRadius: CGFloat) -> some View {
        SpaceAppIconView(
            iconUrl: iconUrl,
            icon: icon,
            title: title,
            seed: seed,
            size: size,
            cornerRadius: cornerRadius
        )
    }

    func resolveIconUrl(for space: SpaceSummary) -> String? {
        if let direct = space.iconUrl, !direct.isEmpty {
            return direct
        }
        if let matched = storeApps.first(where: { $0.installedAppId == space.id && $0.iconUrl != nil }) {
            return matched.iconUrl
        }
        return storeApps.first(where: { $0.displayName == space.name && $0.iconUrl != nil })?.iconUrl
    }

    func categoryLabel(_ category: String) -> String {
        Self.categoryLabels[category.lowercased()] ?? category
    }

    static let categoryLabels: [String: String] = [
        "all": "全部",
        "efficiency": "效率与创作",
        "lifestyle": "日常生活",
        "reading": "阅读与学习",
        "tools": "实用工具",
        "daily": "每日安排",
        "life": "日常生活",
        "home": "家庭事务",
        "food": "饮食与备餐",
        "shopping": "采购与购物",
        "health": "健康与运动",
        "finance": "财务与账单",
        "travel": "旅行与出行",
        "learning": "阅读与学习",
        "leisure": "兴趣与休闲",
        "relationships": "亲友与社交",
        "productivity": "效率与创作",
        "business": "商务与交付",
        "utility": "实用工具"
    ]

    func statusPresentation(for space: SpaceSummary, isPinned: Bool) -> SpaceStatusPresentation {
        if isPinned {
            return SpaceStatusPresentation(label: "已固定底栏", dot: mobileTheme.action, text: mobileTheme.action)
        }
        switch space.status {
        case "installed":
            return SpaceStatusPresentation(label: "已就绪", dot: mobileTheme.success, text: mobileTheme.secondary)
        case "preview_ready":
            return SpaceStatusPresentation(label: "预览草稿", dot: mobileTheme.warningForeground, text: mobileTheme.secondary)
        case "failed", "error":
            return SpaceStatusPresentation(label: "待修复", dot: mobileTheme.danger, text: mobileTheme.danger)
        case "building", "draft":
            return SpaceStatusPresentation(label: "草稿中", dot: mobileTheme.tertiary, text: mobileTheme.secondary)
        default:
            return SpaceStatusPresentation(label: "本地可用", dot: mobileTheme.tertiary, text: mobileTheme.secondary)
        }
    }

    func collapseSearchKeepingFilter() {
        if searchText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            searchText = ""
        }
        MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) { searchOpen = false }
    }

    func closeSearchAndClear() {
        searchText = ""
        MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) { searchOpen = false }
    }

    func loadStoreApps() async {
        do {
            storeApps = try await GatewayClient(configuration: configuration).fetchStoreApps()
        } catch {
            // Degrade quietly when store catalog is unreachable.
        }
    }

    func installFromStore(item: StoreAppItem) async {
        guard !installingPackages.contains(item.name) else { return }
        installingPackages.insert(item.name)
        errorMessage = nil
        do {
            _ = try await GatewayClient(configuration: configuration).installStoreApp(packageName: item.name)
            await onRefresh()
            await loadStoreApps()
        } catch {
            errorMessage = error.localizedDescription
        }
        installingPackages.remove(item.name)
    }

    func upgradeFromStore(item: StoreAppItem, appID: String) async {
        guard !installingPackages.contains(item.name) else { return }
        installingPackages.insert(item.name)
        errorMessage = nil
        do {
            _ = try await GatewayClient(configuration: configuration).upgradeStoreApp(appID: appID)
            await onRefresh()
            await loadStoreApps()
        } catch {
            errorMessage = error.localizedDescription
        }
        installingPackages.remove(item.name)
    }

    func undoToastBanner(message: String, previousLayout: SpacesLayout) -> some View {
        HStack(spacing: 10) {
            Image(systemName: "checkmark.circle.fill")
                .foregroundStyle(mobileTheme.action)
            Text(message)
                .font(.caption.weight(.medium))
                .foregroundStyle(mobileTheme.foreground)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button("撤销") {
                undoDismissTask?.cancel()
                undoToastMessage = nil
                undoPreviousLayout = nil
                Task { await applyLayoutWithFeedback(previousLayout, toast: nil) }
            }
            .font(.caption.weight(.semibold))
            .foregroundStyle(mobileTheme.action)
            .buttonStyle(.plain)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 11)
        .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: 14))
        .overlay(RoundedRectangle(cornerRadius: 14).stroke(mobileTheme.border, lineWidth: 0.75))
    }

    func updateDragHover(at point: CGPoint, space: SpaceSummary) {
        let isPinned = layout.mobilePins.contains { $0.extensionId == space.extensionId }
        if isPinned, unpinZoneFrame != .zero, unpinZoneFrame.insetBy(dx: -16, dy: -16).contains(point) {
            hoveringUnpinZone = true
            hoveredTab = nil
            return
        }
        hoveringUnpinZone = false
        for (tab, rect) in slotFrames where rect.insetBy(dx: -4, dy: -26).contains(point) {
            hoveredTab = tab
            return
        }
        hoveredTab = nil
    }

    func finishCardDrag(for space: SpaceSummary) {
        let isPinned = layout.mobilePins.contains { $0.extensionId == space.extensionId }
        let targetTab = hoveredTab
        let shouldUnpin = hoveringUnpinZone && isPinned
        clearDragState()

        if shouldUnpin {
            let next = BottomTabLayoutEditor.unpinSpace(layout: layout, extensionID: space.extensionId)
            Task { await applyLayoutWithFeedback(next, toast: "已取消「\(space.name)」的底栏固定") }
            return
        }
        guard let targetTab, let next = BottomTabLayoutEditor.applyDrop(
            layout: layout,
            draggedExtensionID: space.extensionId,
            hoveredTab: targetTab,
            installedExtensionIDs: installedExtensionIDs
        ) else {
            return
        }
        let outcome = BottomTabLayoutEditor.evaluateDrop(
            layout: layout,
            draggedExtensionID: space.extensionId,
            hoveredTab: targetTab,
            installedExtensionIDs: installedExtensionIDs
        )
        let toast = switch outcome {
        case .swapPinned:
            "已互换底栏应用位置"
        case let .replacePinned(_, existingID):
            "已用「\(space.name)」替换「\(spaceLabels[existingID] ?? existingID)」"
        default:
            "已将「\(space.name)」固定到底栏"
        }
        Task { await applyLayoutWithFeedback(next, toast: toast) }
    }

    func clearDragState() {
        withAnimation(reduceMotion ? nil : .spring(response: 0.22, dampingFraction: 0.85)) {
            draggedSpace = nil
            hoveredTab = nil
            hoveringUnpinZone = false
        }
    }

    func pinToMobile(space: SpaceSummary) async {
        let activePinnedCount = layout.mobilePins.filter { installedExtensionIDs.contains($0.extensionId) }.count
        if activePinnedCount >= BottomTabLayoutEditor.maxPinnedSpaces {
            onOpenTabEditor(BottomTabEditorRequest(pendingExtensionID: space.extensionId))
            return
        }
        let next = BottomTabLayoutEditor.pinSpace(layout: layout, extensionID: space.extensionId)
        await applyLayoutWithFeedback(next, toast: "已将「\(space.name)」固定到底栏")
    }

    func unpinFromMobile(space: SpaceSummary) async {
        let next = BottomTabLayoutEditor.unpinSpace(layout: layout, extensionID: space.extensionId)
        await applyLayoutWithFeedback(next, toast: "已取消「\(space.name)」的底栏固定")
    }

    func applyLayoutWithFeedback(_ nextLayout: SpacesLayout, toast: String?) async {
        let previous = layout
        errorMessage = nil
        do {
            try await onApplyLayout(nextLayout)
            if let toast {
                undoDismissTask?.cancel()
                withAnimation {
                    undoPreviousLayout = previous
                    undoToastMessage = toast
                }
                undoDismissTask = Task {
                    try? await Task.sleep(for: .seconds(4))
                    guard !Task.isCancelled else { return }
                    withAnimation {
                        undoToastMessage = nil
                        undoPreviousLayout = nil
                    }
                }
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func removeSpace(_ space: SpaceSummary) async {
        errorMessage = nil
        do {
            try await GatewayClient(configuration: configuration).removeStoreApp(appID: space.id, deleteRecords: false)
            let scope = ComposerDraftStore.accountScope(configuration)
            await SpaceBundleCache.shared.removeExtension(scope: scope, extensionID: space.extensionId)
            await SpaceOfflineRecordsStore.shared.purgeExtension(scope: scope, extensionID: space.extensionId)
            pendingRemoveSpace = nil
            await onRefresh()
            await loadStoreApps()
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}

private struct SpaceStatusPresentation {
    let label: String
    let dot: Color
    let text: Color
}
