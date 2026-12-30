import Foundation

extension BottomTabLayoutEditor {
    static func reorderVisibleTab(
        layout: SpacesLayout,
        draggedTab: MobileTab,
        targetIndex: Int,
        installedExtensionIDs: Set<String>
    ) -> SpacesLayout {
        guard draggedTab != .ada, targetIndex >= 1 else { return layout }
        let resolved = SpaceScheduleResolver.resolveMobileTabLayout(
            layout: layout,
            installedExtensionIDs: installedExtensionIDs
        )
        let nonAda = Array(resolved.visibleBottomTabs.dropFirst())
        guard let fromIdx = nonAda.firstIndex(of: draggedTab) else { return layout }
        let toIdx = max(0, min(nonAda.count - 1, targetIndex - 1))
        guard fromIdx != toIdx else { return layout }

        var reordered = nonAda
        let moved = reordered.remove(at: fromIdx)
        reordered.insert(moved, at: toIdx)
        let nextOrder = reordered.map(wireToken(for:))
        let syncedPins = syncPinSlotsToOrder(layout.mobilePins, order: nextOrder)
        var next = layout
        next.mobilePins = syncedPins
        next.mobileTabOrder = normalizeCustomOrder(nextOrder, pins: syncedPins)
        return next
    }

    static func insertSpaceIntoBottomBar(
        layout: SpacesLayout,
        extensionID: String,
        insertIndex: Int,
        installedExtensionIDs: Set<String>
    ) -> SpacesLayout? {
        guard insertIndex >= 1, installedExtensionIDs.contains(extensionID) else { return nil }
        let resolved = SpaceScheduleResolver.resolveMobileTabLayout(
            layout: layout,
            installedExtensionIDs: installedExtensionIDs
        )
        guard resolved.visibleBottomTabs.count < maxBottomTabs else { return nil }

        let activePins = layout.mobilePins
            .sorted { $0.slot < $1.slot }
            .filter { installedExtensionIDs.contains($0.extensionId) }
        guard activePins.count < maxPinnedSpaces,
              !activePins.contains(where: { $0.extensionId == extensionID })
        else { return nil }

        let nonAda = Array(resolved.visibleBottomTabs.dropFirst())
        let clampedIdx = max(0, min(nonAda.count, insertIndex - 1))
        var nextOrder = nonAda.map(wireToken(for:))
        nextOrder.insert("pinnedSpace:\(extensionID)", at: clampedIdx)

        let combinedPins = activePins + [SpaceMobilePinEntry(slot: activePins.count, extensionId: extensionID, mode: "fixed")]
        let syncedPins = syncPinSlotsToOrder(combinedPins, order: nextOrder)
        var next = layout
        next.mobilePins = syncedPins
        next.replacedMobileTabs = resolved.relocatedCoreTabs
        next.mobileTabOrder = normalizeCustomOrder(nextOrder, pins: syncedPins)
        return next
    }

    static func insertRelocatedNativeTabIntoBottomBar(
        layout: SpacesLayout,
        nativeTab: ReplaceableMobileTab,
        insertIndex: Int,
        installedExtensionIDs: Set<String>
    ) -> SpacesLayout? {
        guard insertIndex >= 1 else { return nil }
        let resolved = SpaceScheduleResolver.resolveMobileTabLayout(
            layout: layout,
            installedExtensionIDs: installedExtensionIDs
        )
        guard resolved.visibleBottomTabs.count < maxBottomTabs,
              resolved.relocatedCoreTabs.contains(nativeTab)
        else { return nil }

        let nonAda = Array(resolved.visibleBottomTabs.dropFirst())
        let clampedIdx = max(0, min(nonAda.count, insertIndex - 1))
        var nextOrder = nonAda.map(wireToken(for:))
        nextOrder.insert(nativeTab.rawValue, at: clampedIdx)

        let remainingReplaced = resolved.relocatedCoreTabs.filter { $0 != nativeTab }
        let syncedPins = syncPinSlotsToOrder(layout.mobilePins, order: nextOrder)
        var next = layout
        next.mobilePins = syncedPins
        next.replacedMobileTabs = remainingReplaced
        next.mobileTabOrder = normalizeCustomOrder(nextOrder, pins: syncedPins)
        return next
    }

    static func dropSpaceIntoBottomBar(
        layout: SpacesLayout,
        extensionID: String,
        targetTab: MobileTab,
        installedExtensionIDs: Set<String>
    ) -> SpacesLayout? {
        guard targetTab != .ada else { return nil }
        let resolved = SpaceScheduleResolver.resolveMobileTabLayout(
            layout: layout,
            installedExtensionIDs: installedExtensionIDs
        )
        let nonAda = Array(resolved.visibleBottomTabs.dropFirst())
        guard let targetIdx = nonAda.firstIndex(of: targetTab) else { return nil }

        let activePins = layout.mobilePins
            .sorted { $0.slot < $1.slot }
            .filter { installedExtensionIDs.contains($0.extensionId) }
        let isAlreadyPinned = activePins.contains { $0.extensionId == extensionID }
        if isAlreadyPinned {
            let draggedTab = MobileTab.pinnedSpace(extensionID)
            guard draggedTab != targetTab else { return nil }
            return reorderVisibleTab(
                layout: layout,
                draggedTab: draggedTab,
                targetIndex: targetIdx + 1,
                installedExtensionIDs: installedExtensionIDs
            )
        }

        if resolved.visibleBottomTabs.count < maxBottomTabs, activePins.count < maxPinnedSpaces {
            return insertSpaceIntoBottomBar(
                layout: layout,
                extensionID: extensionID,
                insertIndex: targetIdx + 1,
                installedExtensionIDs: installedExtensionIDs
            )
        }

        if case let .pinnedSpace(existingID) = targetTab {
            return dropReplacingPin(
                layout: layout, extensionID: extensionID, target: (existingID, targetIdx),
                resolved: resolved, activePins: activePins
            )
        }

        guard let replaceable = replaceableTab(for: targetTab), activePins.count < maxPinnedSpaces else { return nil }
        var nextOrder = nonAda.map(wireToken(for:))
        nextOrder[targetIdx] = "pinnedSpace:\(extensionID)"
        let nextPins = activePins + [SpaceMobilePinEntry(slot: activePins.count, extensionId: extensionID, mode: "fixed")]
        let syncedPins = syncPinSlotsToOrder(nextPins, order: nextOrder)
        let nextReplaced = resolved.relocatedCoreTabs.filter { $0 != replaceable } + [replaceable]
        var next = layout
        next.mobilePins = syncedPins
        next.replacedMobileTabs = nextReplaced
        next.mobileTabOrder = normalizeCustomOrder(nextOrder, pins: syncedPins)
        return next
    }

    private static func dropReplacingPin(
        layout: SpacesLayout, extensionID: String, target: (id: String, index: Int),
        resolved: ResolvedMobileTabLayout, activePins: [SpaceMobilePinEntry]
    ) -> SpacesLayout {
        let replaceSlot = activePins.first(where: { $0.extensionId == target.id })?.slot ?? 0
        var nextOrder = resolved.visibleBottomTabs.dropFirst().map(wireToken(for:))
        nextOrder[target.index] = "pinnedSpace:\(extensionID)"
        let nextPins = activePins.filter { $0.slot != replaceSlot }
            + [SpaceMobilePinEntry(slot: replaceSlot, extensionId: extensionID, mode: "fixed")]
        let syncedPins = syncPinSlotsToOrder(nextPins, order: nextOrder)
        var next = layout
        next.mobilePins = syncedPins
        next.replacedMobileTabs = resolved.relocatedCoreTabs
        next.mobileTabOrder = normalizeCustomOrder(nextOrder, pins: syncedPins)
        return next
    }

    static func dropRelocatedNativeTabIntoBottomBar(
        layout: SpacesLayout,
        nativeTab: ReplaceableMobileTab,
        targetTab: MobileTab,
        installedExtensionIDs: Set<String>
    ) -> SpacesLayout? {
        guard targetTab != .ada else { return nil }
        let resolved = SpaceScheduleResolver.resolveMobileTabLayout(
            layout: layout,
            installedExtensionIDs: installedExtensionIDs
        )
        guard resolved.relocatedCoreTabs.contains(nativeTab) else { return nil }
        let nonAda = Array(resolved.visibleBottomTabs.dropFirst())
        guard let targetIdx = nonAda.firstIndex(of: targetTab) else { return nil }

        if resolved.visibleBottomTabs.count < maxBottomTabs {
            return insertRelocatedNativeTabIntoBottomBar(
                layout: layout,
                nativeTab: nativeTab,
                insertIndex: targetIdx + 1,
                installedExtensionIDs: installedExtensionIDs
            )
        }

        var nextOrder = nonAda.map(wireToken(for:))
        nextOrder[targetIdx] = nativeTab.rawValue

        if case let .pinnedSpace(extID) = targetTab {
            let remainingPins = layout.mobilePins
                .sorted { $0.slot < $1.slot }
                .filter { $0.extensionId != extID }
            let syncedPins = syncPinSlotsToOrder(remainingPins, order: nextOrder)
            let remainingReplaced = resolved.relocatedCoreTabs.filter { $0 != nativeTab }
            var next = layout
            next.mobilePins = syncedPins
            next.replacedMobileTabs = remainingReplaced
            next.mobileTabOrder = normalizeCustomOrder(nextOrder, pins: syncedPins)
            return next
        }

        guard let targetNative = replaceableTab(for: targetTab), targetNative != nativeTab else { return nil }
        var updatedReplaced = resolved.relocatedCoreTabs
        guard let relocatedIdx = updatedReplaced.firstIndex(of: nativeTab) else { return nil }
        updatedReplaced[relocatedIdx] = targetNative
        let syncedPins = syncPinSlotsToOrder(layout.mobilePins, order: nextOrder)
        var next = layout
        next.mobilePins = syncedPins
        next.replacedMobileTabs = updatedReplaced
        next.mobileTabOrder = normalizeCustomOrder(nextOrder, pins: syncedPins)
        return next
    }

    static func removeVisibleTabFromBottomBar(
        layout: SpacesLayout,
        draggedTab: MobileTab,
        installedExtensionIDs: Set<String>
    ) -> SpacesLayout? {
        guard draggedTab != .ada else { return nil }
        let resolved = SpaceScheduleResolver.resolveMobileTabLayout(
            layout: layout,
            installedExtensionIDs: installedExtensionIDs
        )
        guard resolved.visibleBottomTabs.count > minBottomTabs else { return nil }

        let nonAda = Array(resolved.visibleBottomTabs.dropFirst())
        guard let fromIdx = nonAda.firstIndex(of: draggedTab) else { return nil }

        var nextOrder = nonAda.map(wireToken(for:))
        nextOrder.remove(at: fromIdx)

        if case let .pinnedSpace(extID) = draggedTab {
            let remainingPins = layout.mobilePins
                .sorted { $0.slot < $1.slot }
                .filter { $0.extensionId != extID }
            let syncedPins = syncPinSlotsToOrder(remainingPins, order: nextOrder)
            var next = layout
            next.mobilePins = syncedPins
            next.replacedMobileTabs = resolved.relocatedCoreTabs
            next.mobileTabOrder = normalizeCustomOrder(nextOrder, pins: syncedPins)
            return next
        }

        guard let targetNative = replaceableTab(for: draggedTab) else { return nil }
        var nextReplaced = resolved.relocatedCoreTabs
        if !nextReplaced.contains(targetNative) {
            nextReplaced.append(targetNative)
        }
        let syncedPins = syncPinSlotsToOrder(layout.mobilePins, order: nextOrder)
        var next = layout
        next.mobilePins = syncedPins
        next.replacedMobileTabs = nextReplaced
        next.mobileTabOrder = normalizeCustomOrder(nextOrder, pins: syncedPins)
        return next
    }

    static func evaluateDrop(
        layout: SpacesLayout,
        draggedExtensionID: String,
        hoveredTab: MobileTab,
        installedExtensionIDs: Set<String>
    ) -> BottomTabDropOutcome {
        let resolved = SpaceScheduleResolver.resolveMobileTabLayout(
            layout: layout,
            installedExtensionIDs: installedExtensionIDs
        )
        let activePins = layout.mobilePins
            .sorted { $0.slot < $1.slot }
            .filter { installedExtensionIDs.contains($0.extensionId) }
        let isDraggedPinned = activePins.contains { $0.extensionId == draggedExtensionID }

        switch hoveredTab {
        case .ada, .more:
            return .lockedAda
        case let .pinnedSpace(existingID):
            if existingID == draggedExtensionID {
                return .sameSlot
            }
            if isDraggedPinned {
                return .swapPinned
            }
            let slot = activePins.first(where: { $0.extensionId == existingID })?.slot ?? 0
            return .replacePinned(slot: slot, existingExtensionID: existingID)
        case .conversations, .notes, .automations, .library:
            guard let replaceable = replaceableTab(for: hoveredTab) else { return .lockedAda }
            if isDraggedPinned {
                return .sameSlot
            }
            let currentPinnedCount = resolved.visibleBottomTabs.filter {
                if case .pinnedSpace = $0 {
                    return true
                }
                return false
            }.count
            if currentPinnedCount >= maxPinnedSpaces {
                return .slotsFull
            }
            return .pinReplacingNative(replaceable)
        }
    }

    static func applyDrop(
        layout: SpacesLayout,
        draggedExtensionID: String,
        hoveredTab: MobileTab,
        installedExtensionIDs: Set<String>
    ) -> SpacesLayout? {
        switch evaluateDrop(
            layout: layout,
            draggedExtensionID: draggedExtensionID,
            hoveredTab: hoveredTab,
            installedExtensionIDs: installedExtensionIDs
        ) {
        case let .pinReplacingNative(nativeTab):
            pinSpace(layout: layout, extensionID: draggedExtensionID, displacedNativeTab: nativeTab)
        case let .replacePinned(slot, _):
            pinSpace(layout: layout, extensionID: draggedExtensionID, targetSlot: slot)
        case .swapPinned:
            swapPinnedSpaces(layout: layout)
        case .unpin:
            unpinSpace(layout: layout, extensionID: draggedExtensionID)
        case .lockedAda, .sameSlot, .slotsFull:
            nil
        }
    }
}
