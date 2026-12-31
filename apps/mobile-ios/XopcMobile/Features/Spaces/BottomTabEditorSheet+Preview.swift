import SwiftUI

extension BottomTabEditorSheet {
    var previewSection: some View {
        let showAddGhost = isAddModeExternalDrag(for: dragSource)
        let slotCount = resolved.visibleBottomTabs.count

        return VStack(alignment: .leading, spacing: 10) {
            // Stage top micro-bar: 5-segment capacity dots + contextual action
            HStack(spacing: 8) {
                HStack(spacing: 4) {
                    ForEach(0 ..< BottomTabLayoutEditor.maxBottomTabs, id: \.self) { index in
                        let filled = index < slotCount
                        Capsule()
                            .fill(filled ? mobileTheme.foreground.opacity(0.72) : mobileTheme.border)
                            .frame(width: filled ? 12 : 6, height: 4)
                    }
                    Text("\(slotCount)/\(BottomTabLayoutEditor.maxBottomTabs)")
                        .font(.system(size: 11, weight: .medium).monospacedDigit())
                        .foregroundStyle(mobileTheme.secondary)
                        .padding(.leading, 4)
                }
                .animation(.spring(response: 0.24, dampingFraction: 0.85), value: slotCount)

                Spacer()

                if let activeSel = selectedTab, dragSource == nil, slotCount > BottomTabLayoutEditor.minBottomTabs {
                    Button {
                        if let next = BottomTabLayoutEditor.removeVisibleTabFromBottomBar(
                            layout: layout,
                            draggedTab: activeSel,
                            installedExtensionIDs: installedIDs
                        ) {
                            let name = tabTitle(for: activeSel)
                            selectedTab = nil
                            pendingPinSpaceID = nil
                            commit(next, summary: isZh ? "已移出「\(name)」" : "Removed \(name)")
                        }
                    } label: {
                        Text(isZh ? "移出" : "Remove")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(mobileTheme.danger)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 4)
                            .background(mobileTheme.dangerSoft, in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .disabled(saving)
                } else if activePinnedEntries.count == 2, dragSource == nil {
                    swapOrderButton
                }
            }
            .frame(minHeight: 24)
            .padding(.horizontal, 4)

            // Floating Dock Pill (inset canvas well on elevated panel stage)
            HStack(spacing: 4) {
                ForEach(resolved.visibleBottomTabs, id: \.self) { tab in
                    previewSlot(for: tab)
                }

                if showAddGhost {
                    VStack(spacing: 2) {
                        Image(systemName: "plus")
                            .font(.caption.weight(.semibold))
                        Text(hoverPillIndex >= 1 ? (isZh ? "放入" : "Drop") : (isZh ? "新增" : "Add"))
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
            .padding(5)
            .background(mobileTheme.canvas, in: Capsule())
            .overlay(
                Capsule().stroke(
                    dragSource != nil && hoverPillIndex >= 1 ? mobileTheme.action : Color.clear,
                    lineWidth: 1.5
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

            // Single fixed-slot contextual status / drag-remove / undo footer
            stageFooter
        }
        .padding(12)
        .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: 22))
    }

    @ViewBuilder
    private var stageFooter: some View {
        ZStack {
            if canShowRemoveZone(for: dragSource) {
                let removable = canRemoveDragged(dragSource)
                Text(
                    !removable
                        ? (isZh ? "至少保留 \(BottomTabLayoutEditor.minBottomTabs) 项" : "Keep at least \(BottomTabLayoutEditor.minBottomTabs) tabs")
                        : (hoverRemoveZone
                            ? (isZh ? "松手移出「\(dragSource?.label ?? "")」" : "Release to remove \(dragSource?.label ?? "")")
                            : (isZh ? "向下拖出移走" : "Drag down to remove"))
                )
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(hoverRemoveZone && removable ? mobileTheme.onAction : (removable ? mobileTheme.danger : mobileTheme.tertiary))
                .frame(maxWidth: .infinity)
                .padding(.horizontal, 12)
                .padding(.vertical, 5)
                .background(
                    Capsule().fill(
                        hoverRemoveZone && removable
                            ? mobileTheme.danger
                            : (removable ? mobileTheme.dangerSoft : mobileTheme.canvas)
                    )
                )
            } else if let errorMessage {
                Text(errorMessage)
                    .font(.caption)
                    .foregroundStyle(mobileTheme.danger)
                    .lineLimit(1)
            } else if let undoMessage, let previous = undoLayout, dragSource == nil, selectedTab == nil, statusBanner == nil {
                HStack(spacing: 10) {
                    Text(undoMessage)
                        .font(.caption)
                        .foregroundStyle(mobileTheme.secondary)
                        .lineLimit(1)
                    Button(isZh ? "撤销" : "Undo") {
                        undoLayout = nil
                        self.undoMessage = nil
                        commit(previous, summary: nil)
                    }
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.action)
                    .buttonStyle(.plain)
                    .disabled(saving)
                }
            } else {
                Text(contextHintText)
                    .font(.system(size: 11, weight: (dragSource != nil || selectedTab != nil) ? .medium : .regular))
                    .foregroundStyle(contextHintColor)
                    .lineLimit(1)
            }
        }
        .frame(maxWidth: .infinity, minHeight: 24)
    }

    var swapOrderButton: some View {
        Button {
            let next = BottomTabLayoutEditor.swapPinnedSpaces(layout: layout)
            commit(next, summary: isZh ? "已互换应用位置" : "Swapped pinned apps")
        } label: {
            Label(isZh ? "互换" : "Swap", systemImage: "arrow.left.arrow.right")
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(mobileTheme.action)
                .padding(.horizontal, 10)
                .padding(.vertical, 4)
                .background(mobileTheme.accentSoft, in: Capsule())
        }
        .buttonStyle(.plain)
        .disabled(saving)
        .accessibilityIdentifier("bottom-tab-editor-swap")
    }

    var contextHintColor: Color {
        if dragSource != nil {
            if hoverRemoveZone {
                return canRemoveDragged(dragSource) ? mobileTheme.danger : mobileTheme.secondary
            }
            if hoverPillIndex >= 1 {
                if case .barTab = dragSource {
                    return mobileTheme.action
                }
                if isAddModeExternalDrag(for: dragSource) {
                    return mobileTheme.action
                }
                if hoverPillIndex < resolved.visibleBottomTabs.count,
                   slotAcceptsExternalDrop(resolved.visibleBottomTabs[hoverPillIndex], source: dragSource)
                {
                    return mobileTheme.action
                }
                return mobileTheme.danger
            }
            return mobileTheme.secondary
        }
        if statusBanner != nil {
            return mobileTheme.secondary
        }
        if selectedTab != nil {
            return mobileTheme.action
        }
        return mobileTheme.tertiary
    }

    var contextHintText: String {
        let tabs = resolved.visibleBottomTabs
        if let dragSource {
            if hoverRemoveZone {
                if !canRemoveDragged(dragSource) {
                    return isZh ? "至少保留 \(BottomTabLayoutEditor.minBottomTabs) 项" : "Keep at least \(BottomTabLayoutEditor.minBottomTabs) tabs"
                }
                return isZh ? "松手移出「\(dragSource.label)」" : "Release to remove \(dragSource.label)"
            }
            if hoverPillIndex == 0 {
                return isZh ? "\(tabTitle(for: .ada)) 固定在第 1 位" : "\(tabTitle(for: .ada)) is locked in slot 1"
            }
            if isAddModeExternalDrag(for: dragSource), hoverPillIndex >= 1, hoverPillIndex <= tabs.count {
                return isZh ? "放入第 \(hoverPillIndex + 1) 位" : "Place in slot \(hoverPillIndex + 1)"
            }
            if hoverPillIndex >= 1, hoverPillIndex < tabs.count {
                let targetTab = tabs[hoverPillIndex]
                let targetName = tabTitle(for: targetTab)
                switch dragSource {
                case let .barTab(_, fromIdx, _):
                    if hoverPillIndex == fromIdx {
                        return isZh ? "左右排序 · 下滑移出" : "Drag to reorder or down to remove"
                    }
                    return isZh ? "移至第 \(hoverPillIndex + 1) 位" : "Move to slot \(hoverPillIndex + 1)"
                case let .space(space, _):
                    if isSpacePinned(space.extensionId) {
                        if targetTab == .pinnedSpace(space.extensionId) {
                            return isZh ? "左右排序 · 下滑移出" : "Drag to reorder or down to remove"
                        }
                        return isZh ? "移至第 \(hoverPillIndex + 1) 位" : "Move to slot \(hoverPillIndex + 1)"
                    }
                    if case .pinnedSpace = targetTab {
                        return isZh ? "替换「\(targetName)」" : "Replace \(targetName)"
                    }
                    if activePinnedEntries.count >= BottomTabLayoutEditor.maxPinnedSpaces {
                        return isZh ? "拖到已有应用槽位替换" : "Drop on a pinned app to replace"
                    }
                    return isZh ? "替换「\(targetName)」" : "Replace \(targetName)"
                case .relocatedNative:
                    return isZh ? "替换「\(targetName)」" : "Replace \(targetName)"
                }
            }
            if case .barTab = dragSource {
                return isZh ? "左右排序 · 下滑移出" : "Drag to reorder or down to remove"
            }
            if isAddModeExternalDrag(for: dragSource) {
                return isZh ? "拖入上方底栏添加" : "Drag up into bar to add"
            }
            return isZh ? "拖至上方槽位替换" : "Drag onto a slot to replace"
        }

        if let statusBanner {
            return statusBanner
        }
        if let selectedTab {
            let name = tabTitle(for: selectedTab)
            return isZh ? "点选下方替换「\(name)」" : "Tap below to replace \(name)"
        }
        return isZh ? "拖动排序 · 拖出移走" : "Drag to reorder or remove"
    }

    func previewSlot(for tab: MobileTab) -> some View {
        let index = resolved.visibleBottomTabs.firstIndex(of: tab) ?? 0
        let isAda = tab == .ada
        let isSelected = selectedTab == tab && dragSource == nil
        let title = tabTitle(for: tab)
        let isBeingDraggedFromBar: Bool = {
            if case let .barTab(dragTab, _, _) = dragSource {
                return dragTab == tab
            }
            return false
        }()
        let isExternalHover: Bool = {
            guard let dragSource, !isAddModeExternalDrag(for: dragSource) else { return false }
            if case .barTab = dragSource {
                return false
            }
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
                    statusBanner = isZh ? "\(title) 固定在第 1 位" : "\(title) is locked in slot 1"
                } else {
                    statusBanner = nil
                    selectedTab = (selectedTab == tab) ? nil : tab
                }
            } label: {
                previewSlotLabel(
                    tab: tab, title: title, selected: isSelected || acceptsExternal,
                    activeFill: activeFill, isBeingDraggedFromBar: isBeingDraggedFromBar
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

    private func previewSlotLabel(tab: MobileTab, title: String, selected: Bool, activeFill: Color, isBeingDraggedFromBar: Bool) -> some View {
        VStack(spacing: 3) {
            BottomTabEditorSlotIcon(
                tab: tab,
                selected: selected,
                label: title,
                space: space(for: tab),
                configuration: configuration,
                assistant: assistant
            )
            .frame(width: 22, height: 20)
            Text(verbatim: title)
                .font(.system(size: 10, weight: selected ? .semibold : .medium))
                .lineLimit(1)
                .truncationMode(.tail)
                .multilineTextAlignment(.center)
                .frame(maxWidth: 80)
        }
        .foregroundStyle(tab == .ada ? mobileTheme.secondary.opacity(0.8) : (selected ? mobileTheme.action : mobileTheme.foreground))
        .frame(minWidth: 0, maxWidth: .infinity, minHeight: 48)
        .padding(.horizontal, 6)
        .background(Capsule().fill(activeFill))
        .overlay(
            Capsule().stroke(
                isBeingDraggedFromBar && hoverRemoveZone
                    ? mobileTheme.danger
                    : ((isBeingDraggedFromBar || selected) ? mobileTheme.action : Color.clear),
                style: isBeingDraggedFromBar ? StrokeStyle(lineWidth: 1.5, dash: [4, 3]) : StrokeStyle(lineWidth: 1.5)
            )
        )
    }

    func barSlotDragGesture(for tab: MobileTab) -> some Gesture {
        DragGesture(minimumDistance: 6, coordinateSpace: .named("bottom-tab-editor-root"))
            .onChanged { value in
                guard !saving else { return }
                if let currentSource = dragSource, case let .barTab(currentTab, _, _) = currentSource, currentTab == tab {
                    updateDragHover(at: value.location, source: currentSource)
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
                if let currentSource = dragSource, case let .barTab(currentTab, _, _) = currentSource, currentTab == tab {
                    updateDragHover(at: value.location, source: currentSource)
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
                if selectedTab == tab {
                    selectedTab = nil
                }
                pendingPinSpaceID = nil
                commit(next, summary: isZh ? "已移出「\(title)」" : "Removed \(title)")
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 8, weight: .bold))
                    .foregroundStyle(mobileTheme.secondary)
                    .frame(width: 16, height: 16)
                    .background(mobileTheme.grouped, in: Circle())
            }
            .buttonStyle(.plain)
            .disabled(saving)
            .offset(x: -1, y: -1)
            .accessibilityLabel(isZh ? "取消固定 \(title)" : "Unpin \(title)")
        }
    }

    func replaceSlotPrompt(for space: SpaceSummary) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(isZh ? "选择替换位置 · \(space.name)" : "Replace a pinned app · \(space.name)")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(mobileTheme.foreground)
                    .lineLimit(1)
                Spacer()
                Button(isZh ? "取消" : "Cancel") {
                    pendingPinSpaceID = nil
                }
                .font(.caption)
                .foregroundStyle(mobileTheme.action)
                .buttonStyle(.plain)
            }

            HStack(spacing: 8) {
                ForEach(activePinnedEntries, id: \.extensionId) { entry in
                    let existingSpace = self.space(forExtensionID: entry.extensionId)
                    let existingName = existingSpace?.name ?? spaceLabels[entry.extensionId] ?? entry.extensionId
                    Button {
                        let next = BottomTabLayoutEditor.dropSpaceIntoBottomBar(
                            layout: layout,
                            extensionID: space.extensionId,
                            targetTab: .pinnedSpace(entry.extensionId),
                            installedExtensionIDs: installedIDs
                        ) ?? BottomTabLayoutEditor.pinSpace(layout: layout, extensionID: space.extensionId, targetSlot: entry.slot)
                        pendingPinSpaceID = nil
                        selectedTab = .pinnedSpace(space.extensionId)
                        commit(next, summary: isZh ? "已替换为「\(space.name)」" : "Replaced with \(space.name)")
                    } label: {
                        HStack(spacing: 6) {
                            SpaceAppIconView(
                                iconUrl: existingSpace?.iconUrl,
                                icon: existingSpace?.icon,
                                title: existingName,
                                seed: entry.extensionId,
                                size: 18,
                                cornerRadius: 5
                            )
                            Text(existingName)
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(mobileTheme.foreground)
                                .lineLimit(1)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 7)
                        .padding(.horizontal, 10)
                        .background(mobileTheme.panel, in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .disabled(saving)
                }
            }
        }
        .padding(12)
        .background(mobileTheme.accentSoft.opacity(0.7), in: RoundedRectangle(cornerRadius: 18))
    }
}
