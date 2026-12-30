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
    static let defaultReplacementOrder: [ReplaceableMobileTab] = [.library, .notes, .automations, .conversations]
    static let minBottomTabs = 2
    static let maxBottomTabs = 5
    static let maxPinnedSpaces = 2
    private static let defaultNonAdaCoreOrder: [String] = ["conversations", "notes", "automations", "library"]

    static func wireToken(for tab: MobileTab) -> String {
        switch tab {
        case .ada: "ada"
        case .conversations: "conversations"
        case .notes: "notes"
        case .automations: "automations"
        case .library: "library"
        case .more: "more"
        case let .pinnedSpace(spaceID): "pinnedSpace:\(spaceID)"
        }
    }

    private static func isDefaultCoreOrder(_ order: [String]) -> Bool {
        order == defaultNonAdaCoreOrder
    }

    static func normalizeCustomOrder(_ order: [String], pins: [SpaceMobilePinEntry]) -> [String] {
        if order.isEmpty {
            return []
        }
        if pins.isEmpty, isDefaultCoreOrder(order) {
            return []
        }
        return Array(order.prefix(4))
    }

    static func syncPinSlotsToOrder(_ pins: [SpaceMobilePinEntry], order: [String]) -> [SpaceMobilePinEntry] {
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
        case .notes: .notes
        case .automations: .automations
        case .library: .library
        case .ada, .more, .pinnedSpace: nil
        }
    }

    static func shortcutReplacementTargets(
        visibleTabs: [MobileTab],
        incoming: ReplaceableMobileTab
    ) -> [ReplaceableMobileTab] {
        guard visibleTabs.contains(.more), !visibleTabs.contains(incoming.mobileTab) else { return [] }
        return visibleTabs.compactMap(replaceableTab(for:)).filter { $0 != .conversations }
    }

    static func replaceShortcut(
        in layout: SpacesLayout,
        visibleTabs: [MobileTab],
        incoming: ReplaceableMobileTab,
        target: ReplaceableMobileTab
    ) -> SpacesLayout? {
        guard shortcutReplacementTargets(visibleTabs: visibleTabs, incoming: incoming).contains(target) else { return nil }
        let order = visibleTabs.filter { $0 != .ada }.map {
            $0 == target.mobileTab ? incoming.rawValue : wireToken(for: $0)
        }
        var result = layout
        result.replacedMobileTabs = defaultReplacementOrder.filter { !order.contains($0.rawValue) }
        result.mobileTabOrder = order
        return result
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

        return replaceExistingPin(layout: layout, extensionID: extensionID, targetSlot: targetSlot, sortedPins: sortedPins)
    }

    private static func replaceExistingPin(
        layout: SpacesLayout,
        extensionID: String,
        targetSlot: Int?,
        sortedPins: [SpaceMobilePinEntry]
    ) -> SpacesLayout {
        var next = layout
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
            let firstToken = "pinnedSpace:\(sortedPins[0].extensionId)"
            let secondToken = "pinnedSpace:\(sortedPins[1].extensionId)"
            if let firstIndex = nextOrder.firstIndex(of: firstToken), let secondIndex = nextOrder.firstIndex(of: secondToken) {
                nextOrder[firstIndex] = secondToken
                nextOrder[secondIndex] = firstToken
            }
            next.mobileTabOrder = nextOrder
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

    static func patch(for layout: SpacesLayout) -> SpacesLayoutPatch {
        SpacesLayoutPatch(
            mobilePins: layout.mobilePins,
            replacedMobileTabs: layout.replacedMobileTabs,
            mobileTabOrder: layout.mobileTabOrder
        )
    }
}

extension BottomTabLayoutEditor {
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
        case .notes: isZh ? "笔记" : "Notes"
        case .automations: isZh ? "自动化" : "Automations"
        case .library: isZh ? "资料库" : "Library"
        }
    }

    static func nativeSymbol(_ tab: ReplaceableMobileTab) -> String {
        switch tab {
        case .conversations: "bubble.left.and.bubble.right"
        case .notes: "note.text"
        case .automations: "clock.arrow.2.circlepath"
        case .library: "archivebox"
        }
    }

    static func tabDisplayLabel(_ raw: String?, fallback: String = "App") -> String {
        let collapsed = (raw ?? "")
            .components(separatedBy: .whitespacesAndNewlines)
            .filter { !$0.isEmpty }
            .joined(separator: " ")
        if !collapsed.isEmpty {
            return collapsed
        }
        let fallbackCollapsed = fallback
            .components(separatedBy: .whitespacesAndNewlines)
            .filter { !$0.isEmpty }
            .joined(separator: " ")
        return fallbackCollapsed.isEmpty ? "App" : fallbackCollapsed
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
}
