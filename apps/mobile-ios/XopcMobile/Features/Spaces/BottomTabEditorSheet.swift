import SwiftUI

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

    private var isZh: Bool { locale.language.languageCode?.identifier == "zh" }
    private var installedSpaces: [SpaceSummary] { spaces.filter { $0.enabled && $0.installationState == "installed" } }
    private var installedIDs: Set<String> { BottomTabLayoutEditor.installedExtensionIDs(from: spaces) }
    private var resolved: ResolvedMobileTabLayout {
        SpaceScheduleResolver.resolveMobileTabLayout(layout: layout, installedExtensionIDs: installedIDs)
    }
    private var spaceLabels: [String: String] { Dictionary(uniqueKeysWithValues: spaces.map { ($0.extensionId, $0.name) }) }
    private var activePinnedEntries: [SpaceMobilePinEntry] {
        layout.mobilePins.sorted { $0.slot < $1.slot }.filter { installedIDs.contains($0.extensionId) }
    }
    private var hasCustomization: Bool { !layout.mobilePins.isEmpty || !layout.replacedMobileTabs.isEmpty }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    if let errorMessage {
                        feedbackBanner(text: errorMessage, isError: true)
                    } else if let undoMessage, let previous = undoLayout {
                        undoBanner(text: undoMessage, previousLayout: previous)
                    }

                    previewSection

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
                .padding(.top, 12)
                .padding(.bottom, 28)
            }
            .background(mobileTheme.canvas)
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
        .presentationDetents([.medium, .large])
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

    var previewSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(isZh ? "当前底部导航（点选槽位替换）" : "Current Bottom Bar (Tap Slot to Replace)")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.secondary)
                Spacer()
                Text("\(activePinnedEntries.count)/\(BottomTabLayoutEditor.maxPinnedSpaces)")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(mobileTheme.tertiary)
            }

            HStack(spacing: 4) {
                ForEach(resolved.visibleBottomTabs, id: \.self) { previewSlot(for: $0) }
            }
            .padding(6)
            .background(mobileTheme.panel, in: Capsule())
            .overlay(Capsule().stroke(mobileTheme.border, lineWidth: 0.75))
            .accessibilityIdentifier("bottom-tab-editor-preview")

            HStack(spacing: 8) {
                Text(contextHintText)
                    .font(.caption)
                    .foregroundStyle(mobileTheme.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if activePinnedEntries.count == 2 {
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

    var contextHintText: String {
        if let statusBanner { return statusBanner }
        if let selectedTab {
            let name = tabTitle(for: selectedTab)
            if case .pinnedSpace = selectedTab {
                return isZh ? "已选中「\(name)」：点下方应用可替换此槽位，或点右上角 × 移除" : "Selected \(name): tap an app below to replace, or × to unpin."
            }
            return isZh ? "已选中「\(name)」：点下方应用或入口将直接替换此槽位" : "Selected \(name): tap an app or tab below to replace."
        }
        return isZh ? "Ada 锁定第 1 位；最多固定 2 个应用，被替换的原生入口自动移至侧栏顶部" : "Ada stays in slot 1. Pin up to 2 apps; displaced tabs move to the sidebar."
    }

    func previewSlot(for tab: MobileTab) -> some View {
        let isAda = tab == .ada
        let isSelected = selectedTab == tab
        let title = tabTitle(for: tab)
        let fillColor = isSelected ? (colorScheme == .dark ? mobileTheme.active : mobileTheme.accentSoft) : Color.clear

        return ZStack(alignment: .topTrailing) {
            Button {
                if isAda {
                    statusBanner = isZh ? "Ada 永久锁定在第 1 位" : "Ada stays locked in slot 1"
                } else {
                    statusBanner = nil
                    selectedTab = (selectedTab == tab) ? nil : tab
                }
            } label: {
                VStack(spacing: 3) {
                    slotIcon(for: tab, selected: isSelected).frame(width: 22, height: 20)
                    Text(verbatim: title)
                        .font(.system(size: 10, weight: isSelected ? .semibold : .medium))
                        .lineLimit(1)
                        .minimumScaleFactor(0.8)
                }
                .foregroundStyle(isAda ? mobileTheme.tertiary : (isSelected ? mobileTheme.action : mobileTheme.foreground))
                .frame(maxWidth: .infinity, minHeight: 48)
                .padding(.horizontal, 3)
                .background(Capsule().fill(fillColor))
                .overlay(Capsule().stroke(isSelected ? mobileTheme.action : Color.clear, lineWidth: 1.5))
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("bottom-tab-preview-\(tab.accessibilityID)")

            previewSlotAccessory(for: tab, title: title)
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
        } else if case let .pinnedSpace(extID) = tab {
            Button {
                let next = BottomTabLayoutEditor.unpinSpace(layout: layout, extensionID: extID)
                if selectedTab == tab { selectedTab = nil }
                pendingPinSpaceID = nil
                commit(next, summary: isZh ? "已取消固定「\(title)」" : "Unpinned \(title)")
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
            Text(isZh ? "底栏已满 2 个应用，选择要替换为「\(space.name)」的位置：" : "Bottom bar is full (2/2). Choose which app to replace with \(space.name):")
                .font(.caption.weight(.medium))
                .foregroundStyle(mobileTheme.foreground)

            HStack(spacing: 8) {
                ForEach(activePinnedEntries, id: \.extensionId) { entry in
                    let existingName = spaceLabels[entry.extensionId] ?? entry.extensionId
                    Button {
                        let next = BottomTabLayoutEditor.pinSpace(layout: layout, extensionID: space.extensionId, targetSlot: entry.slot)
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
            Text(isZh ? "已移入侧栏的原生入口" : "Native Tabs Moved to Sidebar")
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
        let selectedNative = selectedTab.flatMap(BottomTabLayoutEditor.replaceableTab)
        let actionTitle = selectedNative.map { isZh ? "替换「\(nativeLabel($0))」" : "Swap \(nativeLabel($0))" } ?? (isZh ? "放回底栏" : "Restore")
        let subtitle = selectedNative.map {
            isZh ? "将与「\(nativeLabel($0))」互换位置" : "Swaps with \(nativeLabel($0))"
        } ?? (isZh ? "当前在侧栏顶部「快捷入口」" : "Available in sidebar quick access")

        return HStack(spacing: 12) {
            Image(systemName: nativeSymbol(nativeTab))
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
                let next = BottomTabLayoutEditor.restoreRelocatedNativeTab(layout: layout, nativeTab: nativeTab, replaceVisibleNativeTab: selectedNative)
                selectedTab = nil
                commit(next, summary: isZh ? "已将「\(nativeLabel(nativeTab))」放回底栏" : "Restored \(nativeLabel(nativeTab)) to bottom bar")
            }
            .font(.caption.weight(.semibold)).foregroundStyle(mobileTheme.action)
            .padding(.horizontal, 12).padding(.vertical, 6)
            .background(mobileTheme.accentSoft, in: Capsule()).buttonStyle(.plain).disabled(saving)
        }
        .padding(.horizontal, 12).padding(.vertical, 10)
    }

    var installedSpacesSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(isZh ? "可固定的个人应用" : "Personal Apps")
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
                        if idx < installedSpaces.count - 1 { Divider().padding(.leading, 54) }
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

        return HStack(spacing: 12) {
            RoundedRectangle(cornerRadius: 9)
                .fill(badge.fill)
                .frame(width: 30, height: 30)
                .overlay(Text(String((space.name.isEmpty ? "A" : space.name).prefix(1))).font(.caption.weight(.bold)).foregroundStyle(badge.foreground))

            VStack(alignment: .leading, spacing: 2) {
                Text(space.name).font(.subheadline.weight(.medium)).foregroundStyle(mobileTheme.foreground).lineLimit(1)
                if let pinEntry {
                    Text(isZh ? "已固定 · 自定义槽位 \(pinEntry.slot + 1)" : "Pinned · Slot \(pinEntry.slot + 1)")
                        .font(.caption2).foregroundStyle(mobileTheme.action)
                } else {
                    Text(space.description ?? (space.idea.isEmpty ? (isZh ? "自定义个人应用" : "Custom personal app") : space.idea))
                        .font(.caption2).foregroundStyle(mobileTheme.tertiary).lineLimit(1)
                }
            }
            Spacer()
            spaceRowAction(space: space, isPinned: pinEntry != nil)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
    }

    @ViewBuilder
    func spaceRowAction(space: SpaceSummary, isPinned: Bool) -> some View {
        if isPinned {
            Button(isZh ? "移出" : "Unpin") {
                let next = BottomTabLayoutEditor.unpinSpace(layout: layout, extensionID: space.extensionId)
                if selectedTab == .pinnedSpace(space.extensionId) { selectedTab = nil }
                pendingPinSpaceID = nil
                commit(next, summary: isZh ? "已移出「\(space.name)」" : "Unpinned \(space.name)")
            }
            .font(.caption.weight(.semibold)).foregroundStyle(mobileTheme.secondary)
            .padding(.horizontal, 12).padding(.vertical, 6)
            .background(mobileTheme.grouped, in: Capsule()).buttonStyle(.plain).disabled(saving)
        } else {
            let selectedNative = selectedTab.flatMap(BottomTabLayoutEditor.replaceableTab)
            let selectedPinnedSlot = selectedPinnedSlotIndex()
            let label = selectedPinnedSlot.map { isZh ? "替换槽位 \($0 + 1)" : "Replace \($0 + 1)" }
                ?? (selectedNative != nil && activePinnedEntries.count < BottomTabLayoutEditor.maxPinnedSpaces
                    ? (isZh ? "替换「\(nativeLabel(selectedNative!))」" : "Replace")
                    : (isZh ? "固定" : "Pin"))
            Button(label) {
                handlePinTap(space: space, selectedPinnedSlot: selectedPinnedSlot, selectedNative: selectedNative)
            }
            .font(.caption.weight(.semibold)).foregroundStyle(mobileTheme.onAction)
            .padding(.horizontal, 12).padding(.vertical, 6)
            .background(mobileTheme.action, in: Capsule()).buttonStyle(.plain).disabled(saving)
        }
    }

    func selectedPinnedSlotIndex() -> Int? {
        guard case let .pinnedSpace(extID) = selectedTab else { return nil }
        return activePinnedEntries.first(where: { $0.extensionId == extID })?.slot
    }

    func handlePinTap(space: SpaceSummary, selectedPinnedSlot: Int?, selectedNative: ReplaceableMobileTab?) {
        if let selectedPinnedSlot {
            let next = BottomTabLayoutEditor.pinSpace(layout: layout, extensionID: space.extensionId, targetSlot: selectedPinnedSlot)
            pendingPinSpaceID = nil
            selectedTab = .pinnedSpace(space.extensionId)
            commit(next, summary: isZh ? "已固定「\(space.name)」到底栏" : "Pinned \(space.name)")
        } else if activePinnedEntries.count >= BottomTabLayoutEditor.maxPinnedSpaces {
            pendingPinSpaceID = space.extensionId
        } else {
            let next = BottomTabLayoutEditor.pinSpace(layout: layout, extensionID: space.extensionId, displacedNativeTab: selectedNative)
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
                if let summary { undoLayout = previous; undoMessage = summary }
            } catch { errorMessage = error.localizedDescription }
            saving = false
        }
    }

    @ViewBuilder
    func slotIcon(for tab: MobileTab, selected: Bool) -> some View {
        switch tab {
        case .ada:
            PersonalAgentAvatar(configuration: configuration, agent: personalAgent, size: 19, active: selected, working: false)
        case .conversations:
            Image(systemName: selected ? "bubble.left.and.bubble.right.fill" : "bubble.left.and.bubble.right").font(.caption.weight(.semibold))
        case .workbench:
            Image(systemName: selected ? "square.grid.2x2.fill" : "square.grid.2x2").font(.caption.weight(.semibold))
        case .notes:
            Image(systemName: "note.text").font(.caption.weight(.semibold))
        case .library:
            Image(systemName: selected ? "doc.on.doc.fill" : "doc.on.doc").font(.caption.weight(.semibold))
        case let .pinnedSpace(spaceID):
            let badge = BottomTabLayoutEditor.badgeColors(for: spaceID, theme: mobileTheme)
            let name = spaceLabels[spaceID] ?? spaceID
            RoundedRectangle(cornerRadius: 6).fill(badge.fill).frame(width: 20, height: 20)
                .overlay(Text(String((name.isEmpty ? "A" : name).prefix(1))).font(.system(size: 10, weight: .bold)).foregroundStyle(badge.foreground))
        }
    }

    func tabTitle(for tab: MobileTab) -> String {
        switch tab {
        case .ada:
            let name = personalAgent?.displayName.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            return name.isEmpty ? "Ada" : name
        case .conversations: BottomTabLayoutEditor.nativeLabel(.conversations, isZh: isZh)
        case .workbench: BottomTabLayoutEditor.nativeLabel(.workbench, isZh: isZh)
        case .notes: BottomTabLayoutEditor.nativeLabel(.notes, isZh: isZh)
        case .library: BottomTabLayoutEditor.nativeLabel(.library, isZh: isZh)
        case let .pinnedSpace(spaceID): spaceLabels[spaceID] ?? spaceID
        }
    }

    func nativeLabel(_ tab: ReplaceableMobileTab) -> String {
        BottomTabLayoutEditor.nativeLabel(tab, isZh: isZh)
    }

    func nativeSymbol(_ tab: ReplaceableMobileTab) -> String {
        BottomTabLayoutEditor.nativeSymbol(tab)
    }
}
