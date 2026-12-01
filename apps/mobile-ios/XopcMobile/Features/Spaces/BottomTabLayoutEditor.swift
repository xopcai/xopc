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
    static let maxPinnedSpaces = 2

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
            next.replacedMobileTabs = normalizedReplacedTabs(nextReplaced, requiredCount: next.mobilePins.count)
            return next
        }

        let replaceSlot = (targetSlot == 0 || targetSlot == 1) ? targetSlot! : 1
        var nextPins = sortedPins.filter { $0.slot != replaceSlot }
        nextPins.append(SpaceMobilePinEntry(slot: replaceSlot, extensionId: extensionID, mode: "fixed"))
        nextPins.sort { $0.slot < $1.slot }
        next.mobilePins = nextPins.enumerated().map { idx, entry in
            SpaceMobilePinEntry(slot: idx, extensionId: entry.extensionId, mode: entry.mode)
        }
        next.replacedMobileTabs = normalizedReplacedTabs(layout.replacedMobileTabs, requiredCount: next.mobilePins.count)
        return next
    }

    static func unpinSpace(layout: SpacesLayout, extensionID: String) -> SpacesLayout {
        let remaining = layout.mobilePins
            .sorted { $0.slot < $1.slot }
            .filter { $0.extensionId != extensionID }
            .enumerated()
            .map { idx, entry in
                SpaceMobilePinEntry(slot: idx, extensionId: entry.extensionId, mode: entry.mode)
            }
        var next = layout
        next.mobilePins = remaining
        next.replacedMobileTabs = normalizedReplacedTabs(layout.replacedMobileTabs, requiredCount: remaining.count)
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
            return next
        }

        let sortedPins = layout.mobilePins.sorted { $0.slot < $1.slot }
        guard !sortedPins.isEmpty else { return layout }
        let trimmedPins = Array(sortedPins.dropLast()).enumerated().map { idx, entry in
            SpaceMobilePinEntry(slot: idx, extensionId: entry.extensionId, mode: entry.mode)
        }
        next.mobilePins = trimmedPins
        let remainingReplaced = resolvedReplaced.filter { $0 != nativeTab }
        next.replacedMobileTabs = normalizedReplacedTabs(remainingReplaced, requiredCount: trimmedPins.count)
        return next
    }

    static func resetToDefault(layout: SpacesLayout) -> SpacesLayout {
        var next = layout
        next.mobilePins = []
        next.replacedMobileTabs = []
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
            replacedMobileTabs: layout.replacedMobileTabs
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
