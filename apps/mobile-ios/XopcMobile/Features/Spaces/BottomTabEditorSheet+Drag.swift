import SwiftUI

extension BottomTabEditorSheet {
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
        if isAddModeExternalDrag(for: source) {
            return true
        }
        switch source {
        case .relocatedNative:
            return true
        case let .space(space, _):
            if isSpacePinned(space.extensionId) {
                return tab != .pinnedSpace(space.extensionId)
            }
            if case .pinnedSpace = tab {
                return true
            }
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
            let topTol: CGFloat = if case .barTab = source {
                40
            } else {
                32
            }
            let bottomTol: CGFloat = if case .barTab = source {
                20
            } else {
                24
            }
            let inPillY = location.y >= pillFrame.minY - topTol && location.y <= pillFrame.maxY + bottomTol
            let inPillX = location.x >= pillFrame.minX - 16 && location.x <= pillFrame.maxX + 16
            if inPillY, inPillX {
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

    private struct DragDestination {
        let index: Int
        let removeZone: Bool
        let addMode: Bool
        let tabs: [MobileTab]
    }

    func finishDrag() {
        guard let source = dragSource else { return }
        let destination = DragDestination(
            index: hoverPillIndex,
            removeZone: hoverRemoveZone,
            addMode: isAddModeExternalDrag(for: source),
            tabs: resolved.visibleBottomTabs
        )
        clearDragState()

        switch source {
        case let .barTab(tab, fromIndex, label):
            finishBarTabDrag(tab: tab, fromIndex: fromIndex, label: label, destination: destination)
        case let .space(space, label):
            finishSpaceDrag(space: space, label: label, destination: destination)
        case let .relocatedNative(nativeTab, label):
            finishRelocatedTabDrag(nativeTab: nativeTab, label: label, destination: destination)
        }
    }

    private func finishBarTabDrag(tab: MobileTab, fromIndex: Int, label: String, destination: DragDestination) {
        if destination.removeZone {
            if let next = BottomTabLayoutEditor.removeVisibleTabFromBottomBar(
                layout: layout,
                draggedTab: tab,
                installedExtensionIDs: installedIDs
            ) {
                let remaining = destination.tabs.count - 1
                commit(next, summary: isZh ? "已将「\(label)」移出底栏（\(remaining)/\(BottomTabLayoutEditor.maxBottomTabs)）" : "Removed \(label) (\(remaining)/\(BottomTabLayoutEditor.maxBottomTabs))")
            } else {
                statusBanner = isZh ? "底部导航至少保留 \(BottomTabLayoutEditor.minBottomTabs) 项" : "Keep at least \(BottomTabLayoutEditor.minBottomTabs) bottom tabs"
            }
        } else if destination.index == 0 {
            statusBanner = isZh ? "\(tabTitle(for: .ada)) 永久锁定在第 1 位" : "\(tabTitle(for: .ada)) stays locked in slot 1"
        } else if destination.index >= 1, destination.index < destination.tabs.count, destination.index != fromIndex {
            let next = BottomTabLayoutEditor.reorderVisibleTab(
                layout: layout,
                draggedTab: tab,
                targetIndex: destination.index,
                installedExtensionIDs: installedIDs
            )
            commit(next, summary: isZh ? "已调整「\(label)」的位置" : "Reordered \(label)")
        }
    }

    private func finishSpaceDrag(space: SpaceSummary, label: String, destination: DragDestination) {
        let extID = space.extensionId
        if destination.removeZone, isSpacePinned(extID) {
            if let next = BottomTabLayoutEditor.removeVisibleTabFromBottomBar(
                layout: layout,
                draggedTab: .pinnedSpace(extID),
                installedExtensionIDs: installedIDs
            ) {
                commit(next, summary: isZh ? "已将「\(label)」移出底栏（\(destination.tabs.count - 1)/\(BottomTabLayoutEditor.maxBottomTabs)）" : "Unpinned \(label)")
            } else {
                statusBanner = isZh ? "底部导航至少保留 \(BottomTabLayoutEditor.minBottomTabs) 项" : "Keep at least \(BottomTabLayoutEditor.minBottomTabs) bottom tabs"
            }
        } else if destination.index == 0 {
            statusBanner = isZh ? "\(tabTitle(for: .ada)) 永久锁定在第 1 位" : "\(tabTitle(for: .ada)) stays locked in slot 1"
        } else if destination.addMode, destination.index >= 1, destination.index <= destination.tabs.count {
            if let next = BottomTabLayoutEditor.insertSpaceIntoBottomBar(
                layout: layout,
                extensionID: extID,
                insertIndex: destination.index,
                installedExtensionIDs: installedIDs
            ) {
                pendingPinSpaceID = nil
                commit(next, summary: isZh ? "已将「\(label)」加入底栏第 \(destination.index + 1) 位" : "Added \(label) to slot \(destination.index + 1)")
            }
        } else if destination.index >= 1, destination.index < destination.tabs.count {
            let targetTab = destination.tabs[destination.index]
            if let next = BottomTabLayoutEditor.dropSpaceIntoBottomBar(
                layout: layout,
                extensionID: extID,
                targetTab: targetTab,
                installedExtensionIDs: installedIDs
            ) {
                pendingPinSpaceID = nil
                let summary = isSpacePinned(extID)
                    ? (isZh ? "已调整「\(label)」的位置" : "Reordered \(label)")
                    : (isZh ? "已用「\(label)」替换「\(tabTitle(for: targetTab))」" : "Replaced \(tabTitle(for: targetTab)) with \(label)")
                commit(next, summary: summary)
            } else if !isSpacePinned(extID), activePinnedEntries.count >= BottomTabLayoutEditor.maxPinnedSpaces {
                pendingPinSpaceID = extID
                statusBanner = isZh ? "最多固定 2 个个人应用，请拖到已有应用槽位替换" : "2/2 apps pinned — drop onto an existing pinned app to replace"
            }
        }
    }

    private func finishRelocatedTabDrag(nativeTab: ReplaceableMobileTab, label: String, destination: DragDestination) {
        if destination.index == 0 {
            statusBanner = isZh ? "\(tabTitle(for: .ada)) 永久锁定在第 1 位" : "\(tabTitle(for: .ada)) stays locked in slot 1"
        } else if destination.addMode, destination.index >= 1, destination.index <= destination.tabs.count {
            if let next = BottomTabLayoutEditor.insertRelocatedNativeTabIntoBottomBar(
                layout: layout,
                nativeTab: nativeTab,
                insertIndex: destination.index,
                installedExtensionIDs: installedIDs
            ) {
                commit(next, summary: isZh ? "已将「\(label)」加入底栏第 \(destination.index + 1) 位" : "Added \(label) to slot \(destination.index + 1)")
            }
        } else if destination.index >= 1, destination.index < destination.tabs.count {
            let targetTab = destination.tabs[destination.index]
            if let next = BottomTabLayoutEditor.dropRelocatedNativeTabIntoBottomBar(
                layout: layout,
                nativeTab: nativeTab,
                targetTab: targetTab,
                installedExtensionIDs: installedIDs
            ) {
                commit(next, summary: isZh ? "已用「\(label)」替换「\(tabTitle(for: targetTab))」" : "Replaced \(tabTitle(for: targetTab)) with \(label)")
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
            if index == fromIdx {
                return CGFloat(toIdx - fromIdx) * stepX
            }
            if fromIdx < toIdx, index > fromIdx, index <= toIdx {
                return -stepX
            }
            if fromIdx > toIdx, index >= toIdx, index < fromIdx {
                return stepX
            }
            return 0
        }

        if isAddModeExternalDrag(for: dragSource), index != 0 {
            let visualCount = tabs.count + 1
            let stepX = (pillFrame.width - 12 + 4) / CGFloat(visualCount)
            let fromIdx = tabs.count
            let toIdx = hoverPillIndex
            if index == fromIdx {
                return CGFloat(toIdx - fromIdx) * stepX
            }
            if index >= toIdx, index < fromIdx {
                return stepX
            }
            return 0
        }

        return 0
    }

    func floatingDragPill(for source: EditorDragSource) -> some View {
        let accentColor = hoverRemoveZone ? mobileTheme.danger : mobileTheme.action
        return HStack(spacing: 8) {
            floatingDragIcon(for: source, accentColor: accentColor)
            Text(source.label)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(hoverRemoveZone ? mobileTheme.danger : mobileTheme.foreground)
                .lineLimit(1)
                .truncationMode(.tail)
                .frame(maxWidth: 180, alignment: .leading)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(hoverRemoveZone ? mobileTheme.dangerSoft : mobileTheme.panel, in: Capsule())
        .overlay(Capsule().stroke(accentColor, lineWidth: 1.5))
    }

    @ViewBuilder
    private func floatingDragIcon(for source: EditorDragSource, accentColor: Color) -> some View {
        switch source {
        case let .space(space, label):
            SpaceAppIconView(
                iconUrl: space.iconUrl,
                icon: space.icon,
                title: label,
                seed: space.extensionId,
                size: 24,
                cornerRadius: 7
            )
        case let .relocatedNative(tab, _):
            nativeTabGlyph(tab, iconSize: 16, font: .caption.weight(.semibold))
                .foregroundStyle(accentColor)
        case let .barTab(tab, _, label):
            if case let .pinnedSpace(extID) = tab {
                let space = space(forExtensionID: extID)
                SpaceAppIconView(
                    iconUrl: space?.iconUrl,
                    icon: space?.icon,
                    title: label,
                    seed: extID,
                    size: 24,
                    cornerRadius: 7
                )
            } else if let native = BottomTabLayoutEditor.replaceableTab(for: tab) {
                nativeTabGlyph(native, iconSize: 16, font: .caption.weight(.semibold))
                    .foregroundStyle(accentColor)
            }
        }
    }
}
