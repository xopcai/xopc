import SwiftUI

extension BottomTabEditorSheet {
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
                if isZh {
                    return "松手移出「\(dragSource.label)」（底栏将变为 \(tabs.count - 1)/\(BottomTabLayoutEditor.maxBottomTabs)）"
                }
                return "Release to remove \(dragSource.label) (\(tabs.count - 1)/\(BottomTabLayoutEditor.maxBottomTabs))"
            }
            if hoverPillIndex == 0 {
                return isZh ? "\(tabTitle(for: .ada)) 永久锁定在第 1 位" : "\(tabTitle(for: .ada)) stays locked in slot 1"
            }
            if isAddModeExternalDrag(for: dragSource), hoverPillIndex >= 1, hoverPillIndex <= tabs.count {
                if isZh {
                    return "松手新增「\(dragSource.label)」到第 \(hoverPillIndex + 1) 位（\(tabs.count + 1)/\(BottomTabLayoutEditor.maxBottomTabs)）"
                }
                return "Add \(dragSource.label) at slot \(hoverPillIndex + 1) (\(tabs.count + 1)/\(BottomTabLayoutEditor.maxBottomTabs))"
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

        if let statusBanner {
            return statusBanner
        }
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
                    statusBanner = isZh ? "\(title) 永久锁定在第 1 位" : "\(title) stays locked in slot 1"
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
        .foregroundStyle(tab == .ada ? mobileTheme.tertiary : (selected ? mobileTheme.action : mobileTheme.foreground))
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
}
