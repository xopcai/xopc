import Foundation
import SwiftUI

enum BottomTabDropOutcome: Equatable, Sendable {
    case lockedAda
    case sameSlot
    case pinReplacingNative(ReplaceableMobileTab)
    case replacePinned(slot: Int, existingExtensionID: String)
    case swapPinned
    case slotsFull
    case unpin
}

struct BottomTabEditorRequest: Identifiable, Equatable, Sendable {
    let id = UUID()
    let initialSelectedTab: MobileTab?
    let pendingExtensionID: String?

    init(initialSelectedTab: MobileTab? = nil, pendingExtensionID: String? = nil) {
        self.initialSelectedTab = initialSelectedTab
        self.pendingExtensionID = pendingExtensionID
    }
}

enum BottomTabLayoutEditor {
    static let defaultReplacementOrder: [ReplaceableMobileTab] = [.library, .notes, .workbench, .conversations]
    static let minBottomTabs = 2
    static let maxBottomTabs = 5
    static let maxPinnedSpaces = 2
    private static let defaultNonAdaCoreOrder: [String] = ["conversations", "workbench", "notes", "library"]

    static func wireToken(for tab: MobileTab) -> String {
        switch tab {
        case .ada: "ada"
        case .conversations: "conversations"
        case .workbench: "workbench"
        case .notes: "notes"
        case .library: "library"
        case let .pinnedSpace(spaceID): "pinnedSpace:\(spaceID)"
        }
    }

    private static func isDefaultCoreOrder(_ order: [String]) -> Bool {
        order == defaultNonAdaCoreOrder
    }

    private static func normalizeCustomOrder(_ order: [String], pins: [SpaceMobilePinEntry]) -> [String] {
        if order.isEmpty { return [] }
        if pins.isEmpty, isDefaultCoreOrder(order) { return [] }
        return Array(order.prefix(4))
    }

    private static func syncPinSlotsToOrder(_ pins: [SpaceMobilePinEntry], order: [String]) -> [SpaceMobilePinEntry] {
        if pins.count <= 1 {
            return pins.enumerated().map { idx, entry in
                SpaceMobilePinEntry(slot: idx, extensionId: entry.extensionId, mode: entry.mode)
            }
        }
        var ordered: [SpaceMobilePinEntry] = []
        for token in order where token.hasPrefix("pinnedSpace:") {
            let extID = String(token.dropFirst("pinnedSpace:".count))
            if let match = pins.first(where: { $0.extensionId == extID }),
               !ordered.contains(where: { $0.extensionId == match.extensionId })
            {
                ordered.append(match)
            }
        }
        for entry in pins where !ordered.contains(where: { $0.extensionId == entry.extensionId }) {
            ordered.append(entry)
        }
        return ordered.enumerated().map { idx, entry in
            SpaceMobilePinEntry(slot: idx, extensionId: entry.extensionId, mode: entry.mode)
        }
    }

    static func hasCustomization(_ layout: SpacesLayout) -> Bool {
        !layout.mobilePins.isEmpty
            || !layout.replacedMobileTabs.isEmpty
            || (!layout.mobileTabOrder.isEmpty && !isDefaultCoreOrder(layout.mobileTabOrder))
    }

    static func replaceableTab(for tab: MobileTab) -> ReplaceableMobileTab? {
        switch tab {
        case .conversations: .conversations
        case .workbench: .workbench
        case .notes: .notes
        case .library: .library
        case .ada, .pinnedSpace: nil
        }
    }

    static func installedExtensionIDs(from spaces: [SpaceSummary]) -> Set<String> {
        Set(spaces.filter { $0.enabled && $0.installationState == "installed" }.map(\.extensionId))
    }

    static func normalizedReplacedTabs(
        _ existing: [ReplaceableMobileTab],
        requiredCount: Int
    ) -> [ReplaceableMobileTab] {
        let clampedCount = max(0, min(maxPinnedSpaces, requiredCount))
        var result: [ReplaceableMobileTab] = []
        for tab in existing where result.count < clampedCount {
            if !result.contains(tab) {
                result.append(tab)
            }
        }
        for tab in defaultReplacementOrder where result.count < clampedCount {
            if !result.contains(tab) {
                result.append(tab)
            }
        }
        return result
    }

    static func pinSpace(
        layout: SpacesLayout,
        extensionID: String,
        targetSlot: Int? = nil,
        displacedNativeTab: ReplaceableMobileTab? = nil
    ) -> SpacesLayout {
        var next = layout
        let sortedPins = layout.mobilePins.sorted { $0.slot < $1.slot }

        if let existingIndex = sortedPins.firstIndex(where: { $0.extensionId == extensionID }) {
            if let targetSlot, sortedPins.count == 2, sortedPins[existingIndex].slot != targetSlot {
                return swapPinnedSpaces(layout: layout)
            }
            return layout
        }

        if sortedPins.count < maxPinnedSpaces {
            let slot = targetSlot ?? (sortedPins.contains(where: { $0.slot == 0 }) ? 1 : 0)
            var nextPins = sortedPins.filter { $0.slot != slot }
            nextPins.append(SpaceMobilePinEntry(slot: slot, extensionId: extensionID, mode: "fixed"))
            nextPins.sort { $0.slot < $1.slot }
            next.mobilePins = nextPins.enumerated().map { idx, entry in
                SpaceMobilePinEntry(slot: idx, extensionId: entry.extensionId, mode: entry.mode)
            }

            var nextReplaced = layout.replacedMobileTabs.filter { $0 != displacedNativeTab }
            if let displacedNativeTab {
                nextReplaced.append(displacedNativeTab)
            }
            let normalizedReplaced = normalizedReplacedTabs(nextReplaced, requiredCount: next.mobilePins.count)
            next.replacedMobileTabs = normalizedReplaced
            if !layout.mobileTabOrder.isEmpty {
                var nextOrder = layout.mobileTabOrder
                let displaced = displacedNativeTab
                    ?? normalizedReplaced.first(where: { nextOrder.contains($0.rawValue) })
                let newToken = "pinnedSpace:\(extensionID)"
                if let displaced, let idx = nextOrder.firstIndex(of: displaced.rawValue) {
                    nextOrder[idx] = newToken
                } else {
                    nextOrder.append(newToken)
                }
                next.mobileTabOrder = normalizeCustomOrder(nextOrder, pins: next.mobilePins)
            }
            return next
        }

        let replaceSlot = (targetSlot == 0 || targetSlot == 1) ? targetSlot! : 1
        let replacedPin = sortedPins.first(where: { $0.slot == replaceSlot })
        var nextPins = sortedPins.filter { $0.slot != replaceSlot }
        nextPins.append(SpaceMobilePinEntry(slot: replaceSlot, extensionId: extensionID, mode: "fixed"))
        nextPins.sort { $0.slot < $1.slot }
        next.mobilePins = nextPins.enumerated().map { idx, entry in
            SpaceMobilePinEntry(slot: idx, extensionId: entry.extensionId, mode: entry.mode)
        }
        next.replacedMobileTabs = normalizedReplacedTabs(layout.replacedMobileTabs, requiredCount: next.mobilePins.count)
        if !layout.mobileTabOrder.isEmpty, let replacedPin {
            var nextOrder = layout.mobileTabOrder
            if let idx = nextOrder.firstIndex(of: "pinnedSpace:\(replacedPin.extensionId)") {
                nextOrder[idx] = "pinnedSpace:\(extensionID)"
            }
            next.mobileTabOrder = normalizeCustomOrder(nextOrder, pins: next.mobilePins)
        }
        return next
    }

    static func unpinSpace(layout: SpacesLayout, extensionID: String) -> SpacesLayout {
        let previousReplaced = normalizedReplacedTabs(layout.replacedMobileTabs, requiredCount: layout.mobilePins.count)
        let remaining = layout.mobilePins
            .sorted { $0.slot < $1.slot }
            .filter { $0.extensionId != extensionID }
            .enumerated()
            .map { idx, entry in
                SpaceMobilePinEntry(slot: idx, extensionId: entry.extensionId, mode: entry.mode)
            }
        let nextReplaced = normalizedReplacedTabs(layout.replacedMobileTabs, requiredCount: remaining.count)
        var next = layout
        next.mobilePins = remaining
        next.replacedMobileTabs = nextReplaced
        if !layout.mobileTabOrder.isEmpty {
            let restoredNative = previousReplaced.first(where: { !nextReplaced.contains($0) })
            let removedToken = "pinnedSpace:\(extensionID)"
            var nextOrder: [String] = []
            for token in layout.mobileTabOrder {
                if token == removedToken {
                    if let restoredNative, !layout.mobileTabOrder.contains(restoredNative.rawValue) {
                        nextOrder.append(restoredNative.rawValue)
                    }
                } else {
                    nextOrder.append(token)
                }
            }
            next.mobileTabOrder = normalizeCustomOrder(nextOrder, pins: remaining)
        }
        return next
    }

    static func swapPinnedSpaces(layout: SpacesLayout) -> SpacesLayout {
        let sortedPins = layout.mobilePins.sorted { $0.slot < $1.slot }
        guard sortedPins.count == 2 else { return layout }
        var next = layout
        next.mobilePins = [
            SpaceMobilePinEntry(slot: 0, extensionId: sortedPins[1].extensionId, mode: sortedPins[1].mode),
            SpaceMobilePinEntry(slot: 1, extensionId: sortedPins[0].extensionId, mode: sortedPins[0].mode)
        ]
        if !layout.mobileTabOrder.isEmpty {
            var nextOrder = layout.mobileTabOrder
            let t0 = "pinnedSpace:\(sortedPins[0].extensionId)"
            let t1 = "pinnedSpace:\(sortedPins[1].extensionId)"
            if let i0 = nextOrder.firstIndex(of: t0), let i1 = nextOrder.firstIndex(of: t1) {
                nextOrder[i0] = t1
                nextOrder[i1] = t0
            }
            next.mobileTabOrder = nextOrder
        }
        return next
    }

    static func restoreRelocatedNativeTab(
        layout: SpacesLayout,
        nativeTab: ReplaceableMobileTab,
        replaceVisibleNativeTab: ReplaceableMobileTab? = nil
    ) -> SpacesLayout {
        var next = layout
        let resolvedReplaced = normalizedReplacedTabs(layout.replacedMobileTabs, requiredCount: layout.mobilePins.count)
        guard let relocatedIdx = resolvedReplaced.firstIndex(of: nativeTab) else {
            return layout
        }

        if let replaceVisibleNativeTab,
           replaceVisibleNativeTab != nativeTab,
           !resolvedReplaced.contains(replaceVisibleNativeTab)
        {
            var updatedReplaced = resolvedReplaced
            updatedReplaced[relocatedIdx] = replaceVisibleNativeTab
            next.replacedMobileTabs = updatedReplaced
            if !layout.mobileTabOrder.isEmpty {
                var nextOrder = layout.mobileTabOrder
                if let idx = nextOrder.firstIndex(of: replaceVisibleNativeTab.rawValue) {
                    nextOrder[idx] = nativeTab.rawValue
                }
                next.mobileTabOrder = normalizeCustomOrder(nextOrder, pins: next.mobilePins)
            }
            return next
        }

        let sortedPins = layout.mobilePins.sorted { $0.slot < $1.slot }
        guard let removedPin = sortedPins.last else { return layout }
        let trimmedPins = Array(sortedPins.dropLast()).enumerated().map { idx, entry in
            SpaceMobilePinEntry(slot: idx, extensionId: entry.extensionId, mode: entry.mode)
        }
        next.mobilePins = trimmedPins
        let remainingReplaced = resolvedReplaced.filter { $0 != nativeTab }
        next.replacedMobileTabs = normalizedReplacedTabs(remainingReplaced, requiredCount: trimmedPins.count)
        if !layout.mobileTabOrder.isEmpty {
            var nextOrder = layout.mobileTabOrder
            if let idx = nextOrder.firstIndex(of: "pinnedSpace:\(removedPin.extensionId)") {
                nextOrder[idx] = nativeTab.rawValue
            }
            next.mobileTabOrder = normalizeCustomOrder(nextOrder, pins: trimmedPins)
        }
        return next
    }

    static func resetToDefault(layout: SpacesLayout) -> SpacesLayout {
        var next = layout
        next.mobilePins = []
        next.replacedMobileTabs = []
        next.mobileTabOrder = []
        return next
    }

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

        if resolved.visibleBottomTabs.count < maxBottomTabs {
            if activePins.count < maxPinnedSpaces {
                return insertSpaceIntoBottomBar(
                    layout: layout,
                    extensionID: extensionID,
                    insertIndex: targetIdx + 1,
                    installedExtensionIDs: installedExtensionIDs
                )
            }
            if case .pinnedSpace = targetTab {
                // Allowed: replace existing pinned app even when bar is not full
            } else {
                return nil
            }
        }

        if case let .pinnedSpace(existingID) = targetTab {
            let replaceSlot = activePins.first(where: { $0.extensionId == existingID })?.slot ?? 0
            var nextOrder = nonAda.map(wireToken(for:))
            nextOrder[targetIdx] = "pinnedSpace:\(extensionID)"
            let nextPins = activePins.filter { $0.slot != replaceSlot }
                + [SpaceMobilePinEntry(slot: replaceSlot, extensionId: extensionID, mode: "fixed")]
            let syncedPins = syncPinSlotsToOrder(nextPins, order: nextOrder)
            var next = layout
            next.mobilePins = syncedPins
            next.replacedMobileTabs = resolved.relocatedCoreTabs
            next.mobileTabOrder = normalizeCustomOrder(nextOrder, pins: syncedPins)
            return next
        }

        guard let replaceable = replaceableTab(for: targetTab) else { return nil }
        guard activePins.count < maxPinnedSpaces else { return nil }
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
        case .ada:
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
        case .conversations, .workbench, .notes, .library:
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

    static func patch(for layout: SpacesLayout) -> SpacesLayoutPatch {
        SpacesLayoutPatch(
            mobilePins: layout.mobilePins,
            replacedMobileTabs: layout.replacedMobileTabs,
            mobileTabOrder: layout.mobileTabOrder
        )
    }

    static func badgeColors(for seed: String, theme: MobileTheme) -> (fill: Color, foreground: Color) {
        let palette: [(Color, Color)] = [
            (theme.accentSoft, theme.action),
            (theme.successSoft, theme.success),
            (Color.purple.opacity(0.14), Color.purple),
            (theme.dangerSoft, theme.danger),
            (theme.warningFill, theme.warningForeground)
        ]
        let hash = abs(seed.unicodeScalars.reduce(0) { ($0 &* 31) &+ Int($1.value) })
        return palette[hash % palette.count]
    }

    static func nativeLabel(_ tab: ReplaceableMobileTab, isZh: Bool) -> String {
        switch tab {
        case .conversations: isZh ? "对话" : "Chats"
        case .workbench: isZh ? "工作台" : "Work"
        case .notes: isZh ? "笔记" : "Notes"
        case .library: isZh ? "资料库" : "Library"
        }
    }

    static func nativeSymbol(_ tab: ReplaceableMobileTab) -> String {
        switch tab {
        case .conversations: "bubble.left.and.bubble.right"
        case .workbench: "square.grid.2x2"
        case .notes: "note.text"
        case .library: "doc.on.doc"
        }
    }
}
