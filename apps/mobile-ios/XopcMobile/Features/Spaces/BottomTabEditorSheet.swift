import SwiftUI

private struct EditorPillFrameKey: PreferenceKey {
    static let defaultValue: CGRect = .zero
    static func reduce(value: inout CGRect, nextValue: () -> CGRect) {
        let next = nextValue()
        if next != .zero { value = next }
    }
}

private enum EditorDragSource: Equatable {
    case barTab(tab: MobileTab, fromIndex: Int, label: String)
    case relocatedNative(tab: ReplaceableMobileTab, label: String)
    case space(space: SpaceSummary, label: String)

    var label: String {
        switch self {
        case let .barTab(_, _, label), let .relocatedNative(_, label), let .space(_, label):
            label
        }
    }
}

struct BottomTabEditorSheet: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.locale) private var locale
    @Environment(\.dismiss) private var dismiss

    let configuration: GatewayConfiguration
    let spaces: [SpaceSummary]
    let layout: SpacesLayout
    let personalAgent: PersonalAgentRecord?
    let initialSelectedTab: MobileTab?
    let pendingExtensionID: String?
    let onApplyLayout: (SpacesLayout) async throws -> Void

    @State private var selectedTab: MobileTab?
    @State private var pendingPinSpaceID: String?
    @State private var statusBanner: String?
    @State private var undoLayout: SpacesLayout?
    @State private var undoMessage: String?
    @State private var errorMessage: String?
    @State private var saving = false

    // Interactive drag state (reorder, drag-in add/replace, drag-out remove)
    @State private var dragSource: EditorDragSource?
    @State private var dragLocation: CGPoint = .zero
    @State private var hoverPillIndex: Int = -1
    @State private var hoverRemoveZone = false
    @State private var pillFrame: CGRect = .zero

    @State private var dragStartFeedback = 0
    @State private var dropSuccessFeedback = 0

    private var isZh: Bool {
        locale.language.languageCode?.identifier == "zh"
    }

    private var installedSpaces: [SpaceSummary] {
        spaces.filter { $0.enabled && $0.installationState == "installed" }
    }

    private var installedIDs: Set<String> {
        BottomTabLayoutEditor.installedExtensionIDs(from: spaces)
    }

    private var resolved: ResolvedMobileTabLayout {
        SpaceScheduleResolver.resolveMobileTabLayout(layout: layout, installedExtensionIDs: installedIDs)
    }

    private var spaceLabels: [String: String] {
        Dictionary(uniqueKeysWithValues: spaces.map { ($0.extensionId, $0.name) })
    }

    private var activePinnedEntries: [SpaceMobilePinEntry] {
        layout.mobilePins.sorted { $0.slot < $1.slot }.filter { installedIDs.contains($0.extensionId) }
    }
    private var hasCustomization: Bool { BottomTabLayoutEditor.hasCustomization(layout) }

    var body: some View {
        NavigationStack {
            ZStack(alignment: .topLeading) {
                VStack(alignment: .leading, spacing: 14) {
                    VStack(alignment: .leading, spacing: 12) {
                        if let errorMessage {
                            feedbackBanner(text: errorMessage, isError: true)
                        } else if let undoMessage, let previous = undoLayout, dragSource == nil {
                            undoBanner(text: undoMessage, previousLayout: previous)
                        }

                        previewSection
                    }
                    .padding(.horizontal, 16)
                    .padding(.top, 10)

                    ScrollView {
                        VStack(alignment: .leading, spacing: 16) {
                            if let pendingID = pendingPinSpaceID,
                               let pendingSpace = installedSpaces.first(where: { $0.extensionId == pendingID })
                            {
                                replaceSlotPrompt(for: pendingSpace)
                            }

                            if !resolved.relocatedCoreTabs.isEmpty {
                                relocatedNativeSection
                            }

                            installedSpacesSection
                        }
                        .padding(.horizontal, 16)
                        .padding(.bottom, 28)
                    }
                    .scrollDisabled(dragSource != nil)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                .background(mobileTheme.canvas)

                if let dragSource {
                    floatingDragPill(for: dragSource)
                        .position(x: dragLocation.x, y: max(48, dragLocation.y - 36))
                        .allowsHitTesting(false)
                        .zIndex(20)
                }
            }
            .coordinateSpace(name: "bottom-tab-editor-root")
            .onPreferenceChange(EditorPillFrameKey.self) { pillFrame = $0 }
            .sensoryFeedback(.impact(weight: .medium), trigger: dragStartFeedback)
            .sensoryFeedback(.selection, trigger: hoverPillIndex)
            .sensoryFeedback(.success, trigger: dropSuccessFeedback)
            .navigationTitle(isZh ? "编辑底部导航" : "Edit Bottom Bar")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    if hasCustomization {
                        Button(isZh ? "重置" : "Reset") {
                            let next = BottomTabLayoutEditor.resetToDefault(layout: layout)
                            commit(next, summary: isZh ? "已恢复默认底部导航" : "Restored default bottom bar")
                        }
                        .disabled(saving)
                        .accessibilityIdentifier("bottom-tab-editor-reset")
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button(isZh ? "完成" : "Done") { dismiss() }
                        .fontWeight(.semibold)
                        .accessibilityIdentifier("bottom-tab-editor-done")
                }
            }
        }
        .interactiveDismissDisabled(dragSource != nil)
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
        .onAppear(perform: initializeSelection)
    }
}

private extension BottomTabEditorSheet {
    func initializeSelection() {
        if let initialSelectedTab, initialSelectedTab != .ada, resolved.visibleBottomTabs.contains(initialSelectedTab) {
            selectedTab = initialSelectedTab
        }
        if let pendingExtensionID,
           !activePinnedEntries.contains(where: { $0.extensionId == pendingExtensionID }),
           activePinnedEntries.count >= BottomTabLayoutEditor.maxPinnedSpaces
        {
            pendingPinSpaceID = pendingExtensionID
            if let lastPin = activePinnedEntries.last {
                selectedTab = .pinnedSpace(lastPin.extensionId)
            }
        }
    }

    func isSpacePinned(_ extensionID: String) -> Bool {
        activePinnedEntries.contains(where: { $0.extensionId == extensionID })
    }

    func isAddModeExternalDrag(for source: EditorDragSource?) -> Bool {
        guard resolved.visibleBottomTabs.count < BottomTabLayoutEditor.maxBottomTabs else { return false }
        switch source {
        case .relocatedNative:
            return true
        case let .space(space, _):
            return !isSpacePinned(space.extensionId) && activePinnedEntries.count < BottomTabLayoutEditor.maxPinnedSpaces
        default:
            return false
        }
    }

    func canShowRemoveZone(for source: EditorDragSource?) -> Bool {
        switch source {
        case .barTab: true
        case let .space(space, _): isSpacePinned(space.extensionId)
        default: false
        }
    }

    func canRemoveDragged(_ source: EditorDragSource?) -> Bool {
        canShowRemoveZone(for: source) && resolved.visibleBottomTabs.count > BottomTabLayoutEditor.minBottomTabs
    }

    func slotAcceptsExternalDrop(_ tab: MobileTab, source: EditorDragSource?) -> Bool {
        guard tab != .ada else { return false }
        if isAddModeExternalDrag(for: source) { return true }
        switch source {
        case .relocatedNative:
            return true
        case let .space(space, _):
            if isSpacePinned(space.extensionId) {
                return tab != .pinnedSpace(space.extensionId)
            }
            if case .pinnedSpace = tab { return true }
            return activePinnedEntries.count < BottomTabLayoutEditor.maxPinnedSpaces
        default:
            return false
        }
    }

    func clearDragState() {
        dragSource = nil
        hoverPillIndex = -1
        hoverRemoveZone = false
    }

    func updateDragHover(at location: CGPoint, source: EditorDragSource) {
        dragLocation = location
        let tabs = resolved.visibleBottomTabs
        let visualCount = isAddModeExternalDrag(for: source) ? tabs.count + 1 : tabs.count
        var nextIdx = -1
        var nextRemove = false

        if pillFrame.width > 1, visualCount > 0 {
            let topTol: CGFloat = if case .barTab = source { 40 } else { 32 }
            let bottomTol: CGFloat = if case .barTab = source { 20 } else { 24 }
            let inPillY = location.y >= pillFrame.minY - topTol && location.y <= pillFrame.maxY + bottomTol
            let inPillX = location.x >= pillFrame.minX - 16 && location.x <= pillFrame.maxX + 16
            if inPillY && inPillX {
                let innerLeft = pillFrame.minX + 6
                let innerWidth = max(1, pillFrame.width - 12)
                let raw = Int(floor(((location.x - innerLeft) / innerWidth) * CGFloat(visualCount)))
                nextIdx = max(0, min(visualCount - 1, raw))
            } else if location.y > pillFrame.maxY + bottomTol, canShowRemoveZone(for: source) {
                nextRemove = true
            }
        }

        hoverPillIndex = nextIdx
        hoverRemoveZone = nextRemove
    }

    func finishDrag() {
        guard let source = dragSource else { return }
        let pillIdx = hoverPillIndex
        let removeZone = hoverRemoveZone
        let addMode = isAddModeExternalDrag(for: source)
        let tabs = resolved.visibleBottomTabs
        clearDragState()

        switch source {
        case let .barTab(tab, fromIndex, label):
            if removeZone {
                if let next = BottomTabLayoutEditor.removeVisibleTabFromBottomBar(
                    layout: layout,
                    draggedTab: tab,
                    installedExtensionIDs: installedIDs
                ) {
                    dropSuccessFeedback += 1
                    commit(next, summary: isZh ? "已将「\(label)」移出底栏（\(tabs.count - 1)/\(BottomTabLayoutEditor.maxBottomTabs)）" : "Removed \(label) (\(tabs.count - 1)/\(BottomTabLayoutEditor.maxBottomTabs))")
                } else {
                    statusBanner = isZh ? "底部导航至少保留 \(BottomTabLayoutEditor.minBottomTabs) 项" : "Keep at least \(BottomTabLayoutEditor.minBottomTabs) bottom tabs"
                }
            } else if pillIdx == 0 {
                statusBanner = isZh ? "\(tabTitle(for: .ada)) 永久锁定在第 1 位" : "\(tabTitle(for: .ada)) stays locked in slot 1"
            } else if pillIdx >= 1, pillIdx < tabs.count, pillIdx != fromIndex {
                let next = BottomTabLayoutEditor.reorderVisibleTab(
                    layout: layout,
                    draggedTab: tab,
                    targetIndex: pillIdx,
                    installedExtensionIDs: installedIDs
                )
                dropSuccessFeedback += 1
                commit(next, summary: isZh ? "已调整「\(label)」的位置" : "Reordered \(label)")
            }

        case let .space(space, label):
            let extID = space.extensionId
            if removeZone, isSpacePinned(extID) {
                if let next = BottomTabLayoutEditor.removeVisibleTabFromBottomBar(
                    layout: layout,
                    draggedTab: .pinnedSpace(extID),
                    installedExtensionIDs: installedIDs
                ) {
                    dropSuccessFeedback += 1
                    commit(next, summary: isZh ? "已将「\(label)」移出底栏（\(tabs.count - 1)/\(BottomTabLayoutEditor.maxBottomTabs)）" : "Unpinned \(label)")
                } else {
                    statusBanner = isZh ? "底部导航至少保留 \(BottomTabLayoutEditor.minBottomTabs) 项" : "Keep at least \(BottomTabLayoutEditor.minBottomTabs) bottom tabs"
                }
            } else if pillIdx == 0 {
                statusBanner = isZh ? "\(tabTitle(for: .ada)) 永久锁定在第 1 位" : "\(tabTitle(for: .ada)) stays locked in slot 1"
            } else if addMode, pillIdx >= 1, pillIdx <= tabs.count {
                if let next = BottomTabLayoutEditor.insertSpaceIntoBottomBar(
                    layout: layout,
                    extensionID: extID,
                    insertIndex: pillIdx,
                    installedExtensionIDs: installedIDs
                ) {
                    pendingPinSpaceID = nil
                    dropSuccessFeedback += 1
                    commit(next, summary: isZh ? "已将「\(label)」加入底栏第 \(pillIdx + 1) 位" : "Added \(label) to slot \(pillIdx + 1)")
                }
            } else if pillIdx >= 1, pillIdx < tabs.count {
                let targetTab = tabs[pillIdx]
                if let next = BottomTabLayoutEditor.dropSpaceIntoBottomBar(
                    layout: layout,
                    extensionID: extID,
                    targetTab: targetTab,
                    installedExtensionIDs: installedIDs
                ) {
                    pendingPinSpaceID = nil
                    dropSuccessFeedback += 1
                    let summary = isSpacePinned(extID)
                        ? (isZh ? "已调整「\(label)」的位置" : "Reordered \(label)")
                        : (isZh ? "已用「\(label)」替换「\(tabTitle(for: targetTab))」" : "Replaced \(tabTitle(for: targetTab)) with \(label)")
                    commit(next, summary: summary)
                } else if !isSpacePinned(extID), activePinnedEntries.count >= BottomTabLayoutEditor.maxPinnedSpaces {
                    pendingPinSpaceID = extID
                    statusBanner = isZh ? "最多固定 2 个个人应用，请拖到已有应用槽位替换" : "2/2 apps pinned — drop onto an existing pinned app to replace"
                }
            }

        case let .relocatedNative(nativeTab, label):
            if pillIdx == 0 {
                statusBanner = isZh ? "\(tabTitle(for: .ada)) 永久锁定在第 1 位" : "\(tabTitle(for: .ada)) stays locked in slot 1"
            } else if addMode, pillIdx >= 1, pillIdx <= tabs.count {
                if let next = BottomTabLayoutEditor.insertRelocatedNativeTabIntoBottomBar(
                    layout: layout,
                    nativeTab: nativeTab,
                    insertIndex: pillIdx,
                    installedExtensionIDs: installedIDs
                ) {
                    dropSuccessFeedback += 1
                    commit(next, summary: isZh ? "已将「\(label)」加入底栏第 \(pillIdx + 1) 位" : "Added \(label) to slot \(pillIdx + 1)")
                }
            } else if pillIdx >= 1, pillIdx < tabs.count {
                let targetTab = tabs[pillIdx]
                if let next = BottomTabLayoutEditor.dropRelocatedNativeTabIntoBottomBar(
                    layout: layout,
                    nativeTab: nativeTab,
                    targetTab: targetTab,
                    installedExtensionIDs: installedIDs
                ) {
                    dropSuccessFeedback += 1
                    commit(next, summary: isZh ? "已用「\(label)」替换「\(tabTitle(for: targetTab))」" : "Replaced \(tabTitle(for: targetTab)) with \(label)")
                }
            }
        }
    }

    func slotShiftX(for index: Int) -> CGFloat {
        guard !hoverRemoveZone, hoverPillIndex >= 1, pillFrame.width > 1 else { return 0 }
        let tabs = resolved.visibleBottomTabs
        guard !tabs.isEmpty else { return 0 }

        if case let .barTab(_, fromIdx, _) = dragSource, fromIdx >= 1, index != 0, fromIdx != hoverPillIndex {
            let stepX = (pillFrame.width - 12 + 4) / CGFloat(tabs.count)
            let toIdx = hoverPillIndex
            if index == fromIdx { return CGFloat(toIdx - fromIdx) * stepX }
            if fromIdx < toIdx && index > fromIdx && index <= toIdx { return -stepX }
            if fromIdx > toIdx && index >= toIdx && index < fromIdx { return stepX }
            return 0
        }

        if isAddModeExternalDrag(for: dragSource), index != 0 {
            let visualCount = tabs.count + 1
            let stepX = (pillFrame.width - 12 + 4) / CGFloat(visualCount)
            let fromIdx = tabs.count
            let toIdx = hoverPillIndex
            if index == fromIdx { return CGFloat(toIdx - fromIdx) * stepX }
            if index >= toIdx && index < fromIdx { return stepX }
            return 0
        }

        return 0
    }

    var previewSection: some View {
        let showAddGhost = isAddModeExternalDrag(for: dragSource)
        return VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(isZh ? "当前底部导航（拖动排序/移出）" : "Current Bottom Bar (Drag to Reorder/Remove)")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.secondary)
                Spacer()
                Text(isZh
                    ? "\(resolved.visibleBottomTabs.count)/\(BottomTabLayoutEditor.maxBottomTabs) · 应用 \(activePinnedEntries.count)/\(BottomTabLayoutEditor.maxPinnedSpaces)"
                    : "\(resolved.visibleBottomTabs.count)/\(BottomTabLayoutEditor.maxBottomTabs) · Apps \(activePinnedEntries.count)/\(BottomTabLayoutEditor.maxPinnedSpaces)")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(mobileTheme.tertiary)
            }

            HStack(spacing: 4) {
                ForEach(resolved.visibleBottomTabs, id: \.self) { tab in
                    previewSlot(for: tab)
                }

                if showAddGhost {
                    VStack(spacing: 2) {
                        Image(systemName: "plus")
                            .font(.caption.weight(.semibold))
                        Text(hoverPillIndex >= 1 ? (isZh ? "放入此处" : "Drop") : (isZh ? "新增" : "Add"))
                            .font(.system(size: 10, weight: .semibold))
                            .lineLimit(1)
                    }
                    .foregroundStyle(mobileTheme.action)
                    .frame(maxWidth: .infinity, minHeight: 48)
                    .background(Capsule().fill(hoverPillIndex >= 1 ? mobileTheme.accentSoft : Color.clear))
                    .overlay(Capsule().stroke(mobileTheme.action, style: StrokeStyle(lineWidth: 1.5, dash: [4, 3])))
                    .offset(x: slotShiftX(for: resolved.visibleBottomTabs.count))
                }
            }
            .padding(6)
            .background(mobileTheme.panel, in: Capsule())
            .overlay(
                Capsule().stroke(
                    dragSource != nil && hoverPillIndex >= 1 ? mobileTheme.action : mobileTheme.border,
                    lineWidth: dragSource != nil && hoverPillIndex >= 1 ? 1.5 : 0.75
                )
            )
            .background(
                GeometryReader { geo in
                    Color.clear.preference(key: EditorPillFrameKey.self, value: geo.frame(in: .named("bottom-tab-editor-root")))
                }
            )
            .animation(.spring(response: 0.22, dampingFraction: 0.84), value: hoverPillIndex)
            .animation(.spring(response: 0.22, dampingFraction: 0.84), value: hoverRemoveZone)
            .accessibilityIdentifier("bottom-tab-editor-preview")

            if canShowRemoveZone(for: dragSource) {
                let removable = canRemoveDragged(dragSource)
                HStack(spacing: 6) {
                    Image(systemName: "arrow.down.to.line")
                        .font(.caption.weight(.semibold))
                    Text(
                        !removable
                            ? (isZh ? "底部导航至少保留 \(BottomTabLayoutEditor.minBottomTabs) 项，无法继续移出" : "Keep at least \(BottomTabLayoutEditor.minBottomTabs) tabs")
                            : (hoverRemoveZone
                                ? (isZh ? "松手移出「\(dragSource?.label ?? "")」（剩余 \(resolved.visibleBottomTabs.count - 1) 项）" : "Release to remove \(dragSource?.label ?? "")")
                                : (isZh ? "拖到下方移出底栏" : "Drag below to remove from bottom bar"))
                    )
                    .font(.caption.weight(.semibold))
                }
                .foregroundStyle(hoverRemoveZone && removable ? mobileTheme.onAction : (removable ? mobileTheme.danger : mobileTheme.tertiary))
                .frame(maxWidth: .infinity)
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .background(
                    RoundedRectangle(cornerRadius: 14)
                        .fill(hoverRemoveZone && removable ? mobileTheme.danger : (removable ? mobileTheme.dangerSoft : mobileTheme.grouped))
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 14)
                        .stroke(removable ? mobileTheme.danger.opacity(0.6) : mobileTheme.border, style: StrokeStyle(lineWidth: 1, dash: [5, 3]))
                )
            }

            HStack(spacing: 8) {
                Text(contextHintText)
                    .font(.caption.weight(dragSource != nil ? .medium : .regular))
                    .foregroundStyle(contextHintColor)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if activePinnedEntries.count == 2, dragSource == nil {
                    swapOrderButton
                }
            }
        }
    }

    var swapOrderButton: some View {
        Button {
            let next = BottomTabLayoutEditor.swapPinnedSpaces(layout: layout)
            commit(next, summary: isZh ? "已互换两个应用的位置" : "Swapped pinned app positions")
        } label: {
            Label(isZh ? "互换顺序" : "Swap", systemImage: "arrow.left.arrow.right")
                .font(.caption.weight(.semibold))
                .foregroundStyle(mobileTheme.action)
                .padding(.horizontal, 10)
                .padding(.vertical, 5)
                .background(mobileTheme.accentSoft, in: Capsule())
        }
        .buttonStyle(.plain)
        .disabled(saving)
        .accessibilityIdentifier("bottom-tab-editor-swap")
    }

    var contextHintColor: Color {
        guard dragSource != nil else { return mobileTheme.secondary }
        if hoverRemoveZone {
            return canRemoveDragged(dragSource) ? mobileTheme.danger : mobileTheme.secondary
        }
        if hoverPillIndex >= 1 {
            if case .barTab = dragSource { return mobileTheme.action }
            if isAddModeExternalDrag(for: dragSource) { return mobileTheme.action }
            if hoverPillIndex < resolved.visibleBottomTabs.count,
               slotAcceptsExternalDrop(resolved.visibleBottomTabs[hoverPillIndex], source: dragSource)
            {
                return mobileTheme.action
            }
            return mobileTheme.warningForeground
        }
        return mobileTheme.secondary
    }

    var contextHintText: String {
        let tabs = resolved.visibleBottomTabs
        if let dragSource {
            if hoverRemoveZone {
                if !canRemoveDragged(dragSource) {
                    return isZh ? "底部导航至少保留 \(BottomTabLayoutEditor.minBottomTabs) 项，无法继续移出" : "Keep at least \(BottomTabLayoutEditor.minBottomTabs) bottom tabs."
                }
                return isZh ? "松手移出「\(dragSource.label)」（底栏将变为 \(tabs.count - 1)/\(BottomTabLayoutEditor.maxBottomTabs)）" : "Release to remove \(dragSource.label) (\(tabs.count - 1)/\(BottomTabLayoutEditor.maxBottomTabs))"
            }
            if hoverPillIndex == 0 {
                return isZh ? "\(tabTitle(for: .ada)) 永久锁定在第 1 位" : "\(tabTitle(for: .ada)) stays locked in slot 1"
            }
            if isAddModeExternalDrag(for: dragSource), hoverPillIndex >= 1, hoverPillIndex <= tabs.count {
                return isZh ? "松手新增「\(dragSource.label)」到第 \(hoverPillIndex + 1) 位（\(tabs.count + 1)/\(BottomTabLayoutEditor.maxBottomTabs)）" : "Add \(dragSource.label) at slot \(hoverPillIndex + 1) (\(tabs.count + 1)/\(BottomTabLayoutEditor.maxBottomTabs))"
            }
            if hoverPillIndex >= 1, hoverPillIndex < tabs.count {
                let targetTab = tabs[hoverPillIndex]
                let targetName = tabTitle(for: targetTab)
                switch dragSource {
                case let .barTab(_, fromIdx, label):
                    if hoverPillIndex == fromIdx {
                        return isZh ? "左右拖动调整顺序，向下拖出移出底栏" : "Drag left/right to reorder, or down to remove"
                    }
                    return isZh ? "松手将「\(label)」移至第 \(hoverPillIndex + 1) 位" : "Move \(label) to slot \(hoverPillIndex + 1)"
                case let .space(space, label):
                    if isSpacePinned(space.extensionId) {
                        if targetTab == .pinnedSpace(space.extensionId) {
                            return isZh ? "左右拖动可调顺序，向下拖出可移出底栏" : "Drag left/right to reorder, or down to remove"
                        }
                        return isZh ? "松手将「\(label)」移至第 \(hoverPillIndex + 1) 位" : "Move \(label) to slot \(hoverPillIndex + 1)"
                    }
                    if case .pinnedSpace = targetTab {
                        return isZh ? "松手用「\(label)」替换「\(targetName)」" : "Replace \(targetName) with \(label)"
                    }
                    if activePinnedEntries.count >= BottomTabLayoutEditor.maxPinnedSpaces {
                        return isZh ? "最多固定 2 个个人应用，请拖到已有应用槽位替换" : "2/2 apps pinned — drop on a pinned app to replace"
                    }
                    return isZh ? "底栏已满 5 项，松手用「\(label)」替换「\(targetName)」" : "Bar full (5/5) — drop to replace \(targetName)"
                case let .relocatedNative(_, label):
                    return isZh ? "底栏已满 5 项，松手用「\(label)」替换「\(targetName)」" : "Bar full (5/5) — drop to replace \(targetName)"
                }
            }
            if case .barTab = dragSource {
                return isZh ? "左右拖动调整顺序，向下拖出移出底栏" : "Drag left/right to reorder, or down to remove"
            }
            if isAddModeExternalDrag(for: dragSource) {
                return isZh ? "拖到上方底栏即可新增（当前 \(tabs.count)/\(BottomTabLayoutEditor.maxBottomTabs)）" : "Drag up into bottom bar to add (\(tabs.count)/\(BottomTabLayoutEditor.maxBottomTabs))"
            }
            return isZh ? "拖到上方底栏槽位即可替换（满 5 项）" : "Drag up onto a slot to replace (5/5)"
        }

        if let statusBanner { return statusBanner }
        if let selectedTab {
            let name = tabTitle(for: selectedTab)
            return isZh ? "已选中「\(name)」：点下方入口替换此槽位，或直接拖动排序/向下移出" : "Selected \(name): tap below to replace, or drag to reorder/remove."
        }
        return isZh ? "支持 2～5 项：拖出即减少，拖入即新增，满 5 项时替换（个人应用最多 2 个）" : "2–5 tabs: drag out to remove, drag in to add, or replace when full (max 2 apps)."
    }

    func previewSlot(for tab: MobileTab) -> some View {
        let index = resolved.visibleBottomTabs.firstIndex(of: tab) ?? 0
        let isAda = tab == .ada
        let isSelected = selectedTab == tab && dragSource == nil
        let title = tabTitle(for: tab)
        let isBeingDraggedFromBar: Bool = {
            if case let .barTab(dragTab, _, _) = dragSource { return dragTab == tab }
            return false
        }()
        let isExternalHover: Bool = {
            guard let dragSource, !isAddModeExternalDrag(for: dragSource) else { return false }
            if case .barTab = dragSource { return false }
            return hoverPillIndex == index
        }()
        let acceptsExternal = isExternalHover && slotAcceptsExternalDrop(tab, source: dragSource)
        let activeFill = isBeingDraggedFromBar
            ? (hoverRemoveZone ? mobileTheme.dangerSoft : mobileTheme.accentSoft)
            : ((isSelected || acceptsExternal)
                ? (colorScheme == .dark ? mobileTheme.active : mobileTheme.accentSoft)
                : (isExternalHover ? mobileTheme.grouped : Color.clear))

        let slotBody = ZStack(alignment: .topTrailing) {
            Button {
                guard dragSource == nil else { return }
                if isAda {
                    statusBanner = isZh ? "\(title) 永久锁定在第 1 位" : "\(title) stays locked in slot 1"
                } else {
                    statusBanner = nil
                    selectedTab = (selectedTab == tab) ? nil : tab
                }
            } label: {
                VStack(spacing: 3) {
                    BottomTabEditorSlotIcon(
                        tab: tab, selected: isSelected || acceptsExternal, label: title,
                        configuration: configuration, personalAgent: personalAgent
                    )
                    .frame(width: 22, height: 20)
                    Text(verbatim: title)
                        .font(.system(size: 10, weight: (isSelected || acceptsExternal) ? .semibold : .medium))
                        .lineLimit(1)
                        .minimumScaleFactor(0.8)
                }
                .foregroundStyle(isAda ? mobileTheme.tertiary : ((isSelected || acceptsExternal) ? mobileTheme.action : mobileTheme.foreground))
                .frame(maxWidth: .infinity, minHeight: 48)
                .padding(.horizontal, 3)
                .background(Capsule().fill(activeFill))
                .overlay(
                    Capsule().stroke(
                        isBeingDraggedFromBar && hoverRemoveZone
                            ? mobileTheme.danger
                            : ((isBeingDraggedFromBar || isSelected || acceptsExternal) ? mobileTheme.action : Color.clear),
                        style: isBeingDraggedFromBar ? StrokeStyle(lineWidth: 1.5, dash: [4, 3]) : StrokeStyle(lineWidth: 1.5)
                    )
                )
            }
            .buttonStyle(.plain)
            .opacity(isBeingDraggedFromBar ? (hoverRemoveZone ? 0.35 : 0.5) : (isAda && dragSource != nil ? 0.5 : 1.0))
            .scaleEffect(acceptsExternal ? 1.06 : 1.0)
            .accessibilityIdentifier("bottom-tab-preview-\(tab.accessibilityID)")

            previewSlotAccessory(for: tab, title: title)
        }
        .offset(x: slotShiftX(for: index))

        if isAda {
            return AnyView(slotBody)
        }
        return AnyView(slotBody.highPriorityGesture(barSlotDragGesture(for: tab)))
    }

    func barSlotDragGesture(for tab: MobileTab) -> some Gesture {
        DragGesture(minimumDistance: 6, coordinateSpace: .named("bottom-tab-editor-root"))
            .onChanged { value in
                guard !saving else { return }
                if case let .barTab(currentTab, _, _) = dragSource, currentTab == tab {
                    updateDragHover(at: value.location, source: dragSource!)
                } else if dragSource == nil {
                    guard let liveIdx = resolved.visibleBottomTabs.firstIndex(of: tab), liveIdx >= 1 else { return }
                    statusBanner = nil
                    selectedTab = nil
                    let src = EditorDragSource.barTab(tab: tab, fromIndex: liveIdx, label: tabTitle(for: tab))
                    dragStartFeedback += 1
                    dragSource = src
                    updateDragHover(at: value.location, source: src)
                }
            }
            .onEnded { value in
                if case let .barTab(currentTab, _, _) = dragSource, currentTab == tab {
                    updateDragHover(at: value.location, source: dragSource!)
                    finishDrag()
                }
            }
    }

    @ViewBuilder
    func previewSlotAccessory(for tab: MobileTab, title: String) -> some View {
        if tab == .ada {
            Image(systemName: "lock.fill")
                .font(.system(size: 8, weight: .bold))
                .foregroundStyle(mobileTheme.tertiary)
                .padding(3)
                .offset(x: -4, y: 2)
                .allowsHitTesting(false)
        } else if case let .pinnedSpace(extID) = tab, dragSource == nil {
            Button {
                let next = BottomTabLayoutEditor.removeVisibleTabFromBottomBar(
                    layout: layout,
                    draggedTab: tab,
                    installedExtensionIDs: installedIDs
                ) ?? BottomTabLayoutEditor.unpinSpace(layout: layout, extensionID: extID)
                if selectedTab == tab { selectedTab = nil }
                pendingPinSpaceID = nil
                commit(next, summary: isZh ? "已将「\(title)」移出底栏" : "Removed \(title)")
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 8, weight: .bold))
                    .foregroundStyle(mobileTheme.onAction)
                    .frame(width: 16, height: 16)
                    .background(mobileTheme.secondary.opacity(0.85), in: Circle())
            }
            .buttonStyle(.plain)
            .disabled(saving)
            .offset(x: -2, y: -2)
            .accessibilityLabel(isZh ? "取消固定 \(title)" : "Unpin \(title)")
        }
    }

    func replaceSlotPrompt(for space: SpaceSummary) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(isZh ? "已固定 2 个个人应用，选择要替换为「\(space.name)」的位置：" : "2/2 apps pinned. Choose which app to replace with \(space.name):")
                .font(.caption.weight(.medium))
                .foregroundStyle(mobileTheme.foreground)

            HStack(spacing: 8) {
                ForEach(activePinnedEntries, id: \.extensionId) { entry in
                    let existingName = spaceLabels[entry.extensionId] ?? entry.extensionId
                    Button {
                        let next = BottomTabLayoutEditor.dropSpaceIntoBottomBar(
                            layout: layout,
                            extensionID: space.extensionId,
                            targetTab: .pinnedSpace(entry.extensionId),
                            installedExtensionIDs: installedIDs
                        ) ?? BottomTabLayoutEditor.pinSpace(layout: layout, extensionID: space.extensionId, targetSlot: entry.slot)
                        pendingPinSpaceID = nil
                        selectedTab = .pinnedSpace(space.extensionId)
                        commit(next, summary: isZh ? "已用「\(space.name)」替换「\(existingName)」" : "Replaced \(existingName) with \(space.name)")
                    } label: {
                        Text(isZh ? "替换「\(existingName)」" : "Replace \(existingName)")
                            .font(.caption.weight(.semibold)).foregroundStyle(mobileTheme.onAction).lineLimit(1)
                            .frame(maxWidth: .infinity).padding(.vertical, 8).padding(.horizontal, 10)
                            .background(mobileTheme.action, in: RoundedRectangle(cornerRadius: 10))
                    }
                    .buttonStyle(.plain).disabled(saving)
                }
            }
        }
        .padding(12).background(mobileTheme.accentSoft, in: RoundedRectangle(cornerRadius: 14))
    }

    var relocatedNativeSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(isZh ? "已移入侧栏的原生入口（拖入新增/替换）" : "Native Tabs in Sidebar (Drag to Add/Replace)")
                .font(.caption.weight(.semibold))
                .foregroundStyle(mobileTheme.secondary)

            VStack(spacing: 0) {
                ForEach(Array(resolved.relocatedCoreTabs.enumerated()), id: \.element) { idx, nativeTab in
                    relocatedNativeRow(nativeTab)
                    if idx < resolved.relocatedCoreTabs.count - 1 {
                        Divider().padding(.leading, 52)
                    }
                }
            }
            .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: 16))
            .overlay(RoundedRectangle(cornerRadius: 16).stroke(mobileTheme.border, lineWidth: 0.5))
        }
    }

    func relocatedNativeRow(_ nativeTab: ReplaceableMobileTab) -> some View {
        let isFull = resolved.visibleBottomTabs.count >= BottomTabLayoutEditor.maxBottomTabs
        let selectedForReplace = isFull ? selectedTab : nil
        let actionTitle: String = {
            if let sel = selectedForReplace {
                return isZh ? "替换「\(tabTitle(for: sel))」" : "Replace \(tabTitle(for: sel))"
            }
            return !isFull ? (isZh ? "加入底栏" : "Add") : (isZh ? "放回底栏" : "Restore")
        }()
        let subtitle: String = {
            if let sel = selectedForReplace {
                return isZh ? "将替换「\(tabTitle(for: sel))」" : "Replaces \(tabTitle(for: sel))"
            }
            return !isFull
                ? (isZh ? "拖动进入底栏即可新增" : "Drag into bottom bar to add")
                : (isZh ? "拖动进入底栏槽位即可替换" : "Drag onto a slot to replace")
        }()
        let isDraggingThis: Bool = {
            if case let .relocatedNative(t, _) = dragSource { return t == nativeTab }
            return false
        }()

        return HStack(spacing: 10) {
            Image(systemName: "line.3.horizontal")
                .font(.caption.weight(.semibold))
                .foregroundStyle(mobileTheme.tertiary)
                .frame(width: 24, height: 34)
                .contentShape(.rect)
                .highPriorityGesture(relocatedImmediateDragGesture(nativeTab))

            Image(systemName: BottomTabLayoutEditor.nativeSymbol(nativeTab))
                .font(.subheadline.weight(.medium))
                .foregroundStyle(mobileTheme.secondary)
                .frame(width: 28, height: 28)
                .background(mobileTheme.grouped, in: RoundedRectangle(cornerRadius: 8))

            VStack(alignment: .leading, spacing: 2) {
                Text(nativeLabel(nativeTab)).font(.subheadline.weight(.medium)).foregroundStyle(mobileTheme.foreground)
                Text(subtitle).font(.caption2).foregroundStyle(mobileTheme.tertiary)
            }
            Spacer()
            Button(actionTitle) {
                let tabs = resolved.visibleBottomTabs
                if tabs.count < BottomTabLayoutEditor.maxBottomTabs,
                   let added = BottomTabLayoutEditor.insertRelocatedNativeTabIntoBottomBar(
                       layout: layout,
                       nativeTab: nativeTab,
                       insertIndex: tabs.count,
                       installedExtensionIDs: installedIDs
                   )
                {
                    selectedTab = nil
                    commit(added, summary: isZh ? "已将「\(nativeLabel(nativeTab))」加入底栏" : "Added \(nativeLabel(nativeTab))")
                    return
                }
                if let sel = selectedTab,
                   let replaced = BottomTabLayoutEditor.dropRelocatedNativeTabIntoBottomBar(
                       layout: layout,
                       nativeTab: nativeTab,
                       targetTab: sel,
                       installedExtensionIDs: installedIDs
                   )
                {
                    selectedTab = nil
                    commit(replaced, summary: isZh ? "已用「\(nativeLabel(nativeTab))」替换「\(tabTitle(for: sel))」" : "Replaced \(tabTitle(for: sel))")
                    return
                }
                let next = BottomTabLayoutEditor.restoreRelocatedNativeTab(
                    layout: layout,
                    nativeTab: nativeTab,
                    replaceVisibleNativeTab: selectedTab.flatMap(BottomTabLayoutEditor.replaceableTab)
                )
                selectedTab = nil
                commit(next, summary: isZh ? "已将「\(nativeLabel(nativeTab))」放回底栏" : "Restored \(nativeLabel(nativeTab)) to bottom bar")
            }
            .font(.caption.weight(.semibold)).foregroundStyle(mobileTheme.action)
            .padding(.horizontal, 12).padding(.vertical, 6)
            .background(mobileTheme.accentSoft, in: Capsule()).buttonStyle(.plain).disabled(saving || dragSource != nil)
        }
        .padding(.leading, 8).padding(.trailing, 12).padding(.vertical, 10)
        .opacity(isDraggingThis ? 0.4 : 1.0)
        .gesture(relocatedLongPressDragGesture(nativeTab))
    }

    func relocatedImmediateDragGesture(_ nativeTab: ReplaceableMobileTab) -> some Gesture {
        DragGesture(minimumDistance: 4, coordinateSpace: .named("bottom-tab-editor-root"))
            .onChanged { value in
                guard !saving else { return }
                if case let .relocatedNative(t, _) = dragSource, t == nativeTab {
                    updateDragHover(at: value.location, source: dragSource!)
                } else if dragSource == nil {
                    statusBanner = nil
                    selectedTab = nil
                    let src = EditorDragSource.relocatedNative(tab: nativeTab, label: nativeLabel(nativeTab))
                    dragStartFeedback += 1
                    dragSource = src
                    updateDragHover(at: value.location, source: src)
                }
            }
            .onEnded { value in
                if case let .relocatedNative(t, _) = dragSource, t == nativeTab {
                    updateDragHover(at: value.location, source: dragSource!)
                    finishDrag()
                }
            }
    }

    func relocatedLongPressDragGesture(_ nativeTab: ReplaceableMobileTab) -> some Gesture {
        LongPressGesture(minimumDuration: 0.18)
            .sequenced(before: DragGesture(minimumDistance: 0, coordinateSpace: .named("bottom-tab-editor-root")))
            .onChanged { phase in
                guard !saving, case let .second(true, drag) = phase else { return }
                if dragSource == nil {
                    statusBanner = nil
                    selectedTab = nil
                    dragStartFeedback += 1
                    dragSource = .relocatedNative(tab: nativeTab, label: nativeLabel(nativeTab))
                }
                if let drag, let dragSource {
                    updateDragHover(at: drag.location, source: dragSource)
                }
            }
            .onEnded { phase in
                if case let .second(true, drag) = phase, let dragSource {
                    if let drag { updateDragHover(at: drag.location, source: dragSource) }
                    finishDrag()
                } else if case let .relocatedNative(t, _) = dragSource, t == nativeTab {
                    clearDragState()
                }
            }
    }

    var installedSpacesSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(isZh ? "可固定的个人应用（拖入新增/替换）" : "Personal Apps (Drag to Add/Replace)")
                .font(.caption.weight(.semibold))
                .foregroundStyle(mobileTheme.secondary)

            if installedSpaces.isEmpty {
                Text(isZh ? "还没有已安装的个人应用，前往「我的应用」获取或用对话创建。" : "No installed personal apps yet.")
                    .font(.caption)
                    .foregroundStyle(mobileTheme.tertiary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(14)
                    .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: 16))
            } else {
                VStack(spacing: 0) {
                    ForEach(Array(installedSpaces.enumerated()), id: \.element.id) { idx, space in
                        spaceRow(space)
                        if idx < installedSpaces.count - 1 {
                            Divider().padding(.leading, 54)
                        }
                    }
                }
                .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: 16))
                .overlay(RoundedRectangle(cornerRadius: 16).stroke(mobileTheme.border, lineWidth: 0.5))
            }
        }
    }

    func spaceRow(_ space: SpaceSummary) -> some View {
        let pinEntry = activePinnedEntries.first { $0.extensionId == space.extensionId }
        let badge = BottomTabLayoutEditor.badgeColors(for: space.extensionId, theme: mobileTheme)
        let isFull = resolved.visibleBottomTabs.count >= BottomTabLayoutEditor.maxBottomTabs
        let isDraggingThis: Bool = {
            if case let .space(s, _) = dragSource { return s.extensionId == space.extensionId }
            return false
        }()

        return HStack(spacing: 10) {
            Image(systemName: "line.3.horizontal")
                .font(.caption.weight(.semibold))
                .foregroundStyle(mobileTheme.tertiary)
                .frame(width: 24, height: 34)
                .contentShape(.rect)
                .highPriorityGesture(spaceImmediateDragGesture(space))

            RoundedRectangle(cornerRadius: 9)
                .fill(badge.fill)
                .frame(width: 30, height: 30)
                .overlay(Text(String((space.name.isEmpty ? "A" : space.name).prefix(1))).font(.caption.weight(.bold)).foregroundStyle(badge.foreground))

            VStack(alignment: .leading, spacing: 2) {
                Text(space.name).font(.subheadline.weight(.medium)).foregroundStyle(mobileTheme.foreground).lineLimit(1)
                if pinEntry != nil {
                    Text(isZh ? "已固定在底栏" : "Pinned in bottom bar")
                        .font(.caption2).foregroundStyle(mobileTheme.action)
                } else {
                    Text(space.description ?? (space.idea.isEmpty
                        ? (!isFull
                            ? (isZh ? "拖动进入底栏即可新增" : "Drag into bottom bar to add")
                            : (isZh ? "拖动进入底栏槽位即可替换" : "Drag onto a slot to replace"))
                        : space.idea))
                        .font(.caption2).foregroundStyle(mobileTheme.tertiary).lineLimit(1)
                }
            }
            Spacer()
            spaceRowAction(space: space, isPinned: pinEntry != nil)
        }
        .padding(.leading, 8)
        .padding(.trailing, 12)
        .padding(.vertical, 10)
        .opacity(isDraggingThis ? 0.4 : 1.0)
        .gesture(spaceLongPressDragGesture(space))
    }

    func spaceImmediateDragGesture(_ space: SpaceSummary) -> some Gesture {
        DragGesture(minimumDistance: 4, coordinateSpace: .named("bottom-tab-editor-root"))
            .onChanged { value in
                guard !saving else { return }
                if case let .space(s, _) = dragSource, s.extensionId == space.extensionId {
                    updateDragHover(at: value.location, source: dragSource!)
                } else if dragSource == nil {
                    statusBanner = nil
                    selectedTab = nil
                    let src = EditorDragSource.space(space: space, label: space.name.isEmpty ? space.extensionId : space.name)
                    dragStartFeedback += 1
                    dragSource = src
                    updateDragHover(at: value.location, source: src)
                }
            }
            .onEnded { value in
                if case let .space(s, _) = dragSource, s.extensionId == space.extensionId {
                    updateDragHover(at: value.location, source: dragSource!)
                    finishDrag()
                }
            }
    }

    func spaceLongPressDragGesture(_ space: SpaceSummary) -> some Gesture {
        LongPressGesture(minimumDuration: 0.18)
            .sequenced(before: DragGesture(minimumDistance: 0, coordinateSpace: .named("bottom-tab-editor-root")))
            .onChanged { phase in
                guard !saving, case let .second(true, drag) = phase else { return }
                if dragSource == nil {
                    statusBanner = nil
                    selectedTab = nil
                    dragStartFeedback += 1
                    dragSource = .space(space: space, label: space.name.isEmpty ? space.extensionId : space.name)
                }
                if let drag, let dragSource {
                    updateDragHover(at: drag.location, source: dragSource)
                }
            }
            .onEnded { phase in
                if case let .second(true, drag) = phase, let dragSource {
                    if let drag { updateDragHover(at: drag.location, source: dragSource) }
                    finishDrag()
                } else if case let .space(s, _) = dragSource, s.extensionId == space.extensionId {
                    clearDragState()
                }
            }
    }

    func floatingDragPill(for source: EditorDragSource) -> some View {
        HStack(spacing: 8) {
            switch source {
            case let .space(space, label):
                let badge = BottomTabLayoutEditor.badgeColors(for: space.extensionId, theme: mobileTheme)
                RoundedRectangle(cornerRadius: 7)
                    .fill(badge.fill)
                    .frame(width: 24, height: 24)
                    .overlay(Text(String((label.isEmpty ? "A" : label).prefix(1))).font(.caption2.weight(.bold)).foregroundStyle(badge.foreground))
            case let .relocatedNative(tab, _):
                Image(systemName: BottomTabLayoutEditor.nativeSymbol(tab))
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(hoverRemoveZone ? mobileTheme.danger : mobileTheme.action)
            case let .barTab(tab, _, label):
                if case let .pinnedSpace(extID) = tab {
                    let badge = BottomTabLayoutEditor.badgeColors(for: extID, theme: mobileTheme)
                    RoundedRectangle(cornerRadius: 7)
                        .fill(badge.fill)
                        .frame(width: 24, height: 24)
                        .overlay(Text(String((label.isEmpty ? "A" : label).prefix(1))).font(.caption2.weight(.bold)).foregroundStyle(badge.foreground))
                } else if let native = BottomTabLayoutEditor.replaceableTab(for: tab) {
                    Image(systemName: BottomTabLayoutEditor.nativeSymbol(native))
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(hoverRemoveZone ? mobileTheme.danger : mobileTheme.action)
                }
            }
            Text(source.label)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(hoverRemoveZone ? mobileTheme.danger : mobileTheme.foreground)
                .lineLimit(1)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(hoverRemoveZone ? mobileTheme.dangerSoft : mobileTheme.panel, in: Capsule())
        .overlay(Capsule().stroke(hoverRemoveZone ? mobileTheme.danger : mobileTheme.action, lineWidth: 1.5))
        .shadow(color: .black.opacity(colorScheme == .dark ? 0.4 : 0.18), radius: 14, y: 6)
    }

    @ViewBuilder
    func spaceRowAction(space: SpaceSummary, isPinned: Bool) -> some View {
        if isPinned {
            Button(isZh ? "移出" : "Unpin") {
                let next = BottomTabLayoutEditor.removeVisibleTabFromBottomBar(
                    layout: layout,
                    draggedTab: .pinnedSpace(space.extensionId),
                    installedExtensionIDs: installedIDs
                ) ?? BottomTabLayoutEditor.unpinSpace(layout: layout, extensionID: space.extensionId)
                if selectedTab == .pinnedSpace(space.extensionId) { selectedTab = nil }
                pendingPinSpaceID = nil
                commit(next, summary: isZh ? "已移出「\(space.name)」" : "Removed \(space.name)")
            }
            .font(.caption.weight(.semibold)).foregroundStyle(mobileTheme.secondary)
            .padding(.horizontal, 12).padding(.vertical, 6)
            .background(mobileTheme.grouped, in: Capsule()).buttonStyle(.plain).disabled(saving || dragSource != nil)
        } else {
            let selectedNative = selectedTab.flatMap(BottomTabLayoutEditor.replaceableTab)
            let selectedPinnedSlot = selectedPinnedSlotIndex()
            let isFull = resolved.visibleBottomTabs.count >= BottomTabLayoutEditor.maxBottomTabs
            let label: String = {
                if let slot = selectedPinnedSlot {
                    return isZh ? "替换槽位 \(slot + 1)" : "Replace \(slot + 1)"
                }
                if !isFull, activePinnedEntries.count < BottomTabLayoutEditor.maxPinnedSpaces {
                    return isZh ? "加入底栏" : "Add"
                }
                if let native = selectedNative, activePinnedEntries.count < BottomTabLayoutEditor.maxPinnedSpaces {
                    return isZh ? "替换「\(nativeLabel(native))」" : "Replace"
                }
                return isZh ? "固定" : "Pin"
            }()
            Button(label) {
                handlePinTap(space: space, selectedPinnedSlot: selectedPinnedSlot, selectedNative: selectedNative)
            }
            .font(.caption.weight(.semibold)).foregroundStyle(mobileTheme.onAction)
            .padding(.horizontal, 12).padding(.vertical, 6)
            .background(mobileTheme.action, in: Capsule()).buttonStyle(.plain).disabled(saving || dragSource != nil)
        }
    }

    func selectedPinnedSlotIndex() -> Int? {
        guard case let .pinnedSpace(extID) = selectedTab else { return nil }
        return activePinnedEntries.first(where: { $0.extensionId == extID })?.slot
    }

    func handlePinTap(space: SpaceSummary, selectedPinnedSlot: Int?, selectedNative: ReplaceableMobileTab?) {
        let tabs = resolved.visibleBottomTabs
        if let selectedPinnedSlot {
            let next = BottomTabLayoutEditor.pinSpace(layout: layout, extensionID: space.extensionId, targetSlot: selectedPinnedSlot)
            pendingPinSpaceID = nil
            selectedTab = .pinnedSpace(space.extensionId)
            commit(next, summary: isZh ? "已固定「\(space.name)」到底栏" : "Pinned \(space.name)")
        } else if activePinnedEntries.count >= BottomTabLayoutEditor.maxPinnedSpaces {
            pendingPinSpaceID = space.extensionId
        } else if tabs.count < BottomTabLayoutEditor.maxBottomTabs,
                  let added = BottomTabLayoutEditor.insertSpaceIntoBottomBar(
                      layout: layout,
                      extensionID: space.extensionId,
                      insertIndex: tabs.count,
                      installedExtensionIDs: installedIDs
                  )
        {
            pendingPinSpaceID = nil
            selectedTab = nil
            commit(added, summary: isZh ? "已将「\(space.name)」加入底栏" : "Added \(space.name)")
        } else {
            let next = selectedTab.flatMap {
                BottomTabLayoutEditor.dropSpaceIntoBottomBar(
                    layout: layout,
                    extensionID: space.extensionId,
                    targetTab: $0,
                    installedExtensionIDs: installedIDs
                )
            } ?? BottomTabLayoutEditor.pinSpace(layout: layout, extensionID: space.extensionId, displacedNativeTab: selectedNative)
            pendingPinSpaceID = nil
            selectedTab = nil
            commit(next, summary: isZh ? "已固定「\(space.name)」到底栏" : "Pinned \(space.name)")
        }
    }

    func undoBanner(text: String, previousLayout: SpacesLayout) -> some View {
        HStack(spacing: 10) {
            Image(systemName: "checkmark.circle.fill").foregroundStyle(mobileTheme.action)
            Text(text).font(.caption.weight(.medium)).foregroundStyle(mobileTheme.foreground).frame(maxWidth: .infinity, alignment: .leading)
            Button(isZh ? "撤销" : "Undo") {
                undoLayout = nil
                undoMessage = nil
                commit(previousLayout, summary: nil)
            }
            .font(.caption.weight(.semibold)).foregroundStyle(mobileTheme.action).buttonStyle(.plain).disabled(saving)
        }
        .padding(.horizontal, 12).padding(.vertical, 9)
        .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(mobileTheme.border, lineWidth: 0.5))
    }

    func feedbackBanner(text: String, isError: Bool) -> some View {
        HStack(spacing: 8) {
            Image(systemName: isError ? "exclamationmark.circle" : "info.circle").foregroundStyle(isError ? mobileTheme.danger : mobileTheme.action)
            Text(text).font(.caption).foregroundStyle(isError ? mobileTheme.danger : mobileTheme.foreground).frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, 12).padding(.vertical, 9)
        .background(isError ? mobileTheme.dangerSoft : mobileTheme.accentSoft, in: RoundedRectangle(cornerRadius: 12))
    }

    func commit(_ nextLayout: SpacesLayout, summary: String?) {
        let previous = layout
        errorMessage = nil
        statusBanner = nil
        saving = true
        Task {
            do {
                try await onApplyLayout(nextLayout)
                if let summary {
                    undoLayout = previous; undoMessage = summary
                }
            } catch { errorMessage = error.localizedDescription }
            saving = false
        }
    }

    func tabTitle(for tab: MobileTab) -> String {
        let agentName = personalAgent?.displayName.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return switch tab {
        case .ada: agentName.isEmpty ? "Ada" : agentName
        case .conversations: nativeLabel(.conversations)
        case .workbench: nativeLabel(.workbench)
        case .notes: nativeLabel(.notes)
        case .library: nativeLabel(.library)
        case let .pinnedSpace(spaceID): spaceLabels[spaceID] ?? spaceID
        }
    }

    func nativeLabel(_ tab: ReplaceableMobileTab) -> String {
        BottomTabLayoutEditor.nativeLabel(tab, isZh: isZh)
    }
}
