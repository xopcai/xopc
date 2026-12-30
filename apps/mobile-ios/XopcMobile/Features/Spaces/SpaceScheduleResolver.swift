import Foundation

struct ResolvedMobileTabLayout: Equatable, Sendable {
    /// At most 5 visible tabs; slot 0 is always `.ada`.
    let visibleBottomTabs: [MobileTab]
    /// Replaced native core tabs surfaced at the top of `ChatSidebarView`.
    let relocatedCoreTabs: [ReplaceableMobileTab]
    /// Extension IDs currently matching active schedule windows.
    let activeScheduledSpaceIDs: Set<String>
}

enum SpaceScheduleResolver {
    static func isRuleActive(
        _ rule: SpaceVisibilitySchedule,
        at date: Date,
        calendar: Calendar = .current
    ) -> Bool {
        guard rule.enabled else { return false }
        var effectiveCalendar = calendar
        if let tzID = rule.timezone, let timeZone = TimeZone(identifier: tzID) {
            effectiveCalendar.timeZone = timeZone
        }
        let components = effectiveCalendar.dateComponents([.weekday, .hour, .minute], from: date)
        guard let swiftWeekday = components.weekday,
              let hour = components.hour,
              let minute = components.minute
        else { return false }
        // Calendar.weekday is 1 (Sunday) .. 7 (Saturday); schema uses 0 (Sunday) .. 6 (Saturday).
        let zeroBasedWeekday = (swiftWeekday + 6) % 7
        guard rule.weekdays.contains(zeroBasedWeekday) else { return false }
        let minuteOfDay = hour * 60 + minute
        return minuteOfDay >= rule.startMinute && minuteOfDay < rule.endMinute
    }

    static func activeScheduledSpaces(
        layout: SpacesLayout,
        at date: Date = Date(),
        calendar: Calendar = .current
    ) -> [String] {
        layout.schedules.keys.sorted().filter { extensionID in
            (layout.schedules[extensionID] ?? []).contains { isRuleActive($0, at: date, calendar: calendar) }
        }
    }

    static func resolveMobileTabLayout(
        layout: SpacesLayout,
        installedExtensionIDs: Set<String>,
        attentionSpaceIDs: Set<String> = [],
        preferFourCoreTabs: Bool = false,
        at date: Date = Date(),
        calendar: Calendar = .current
    ) -> ResolvedMobileTabLayout {
        let scheduledNow = activeScheduledSpaces(layout: layout, at: date, calendar: calendar)
        let scheduledSet = Set(scheduledNow)

        let (resolvedPinIDs, pinOriginMap) = resolvePinnedSpaceIDs(
            layout: layout,
            installedExtensionIDs: installedExtensionIDs,
            attentionSpaceIDs: attentionSpaceIDs,
            scheduledNow: scheduledNow
        )

        let hasModernOrder = layout.mobileTabOrder.contains("more")
        // Legacy native order alone still represented the old five-tab dock.
        if preferFourCoreTabs, !hasModernOrder, layout.replacedMobileTabs.isEmpty, resolvedPinIDs.isEmpty {
            return ResolvedMobileTabLayout(
                visibleBottomTabs: MobileTab.primaryTabs,
                relocatedCoreTabs: [.library],
                activeScheduledSpaceIDs: scheduledSet
            )
        }
        let replaced = relocatedCoreTabs(layout.replacedMobileTabs, pinCount: resolvedPinIDs.count)

        let replacedSet = Set(replaced.map(\.mobileTab))
        let allowedCoreTabs = MobileTab.coreTabs.filter { tab in
            tab != .ada && !replacedSet.contains(tab)
        }
        let defaultNonAda = allowedCoreTabs + resolvedPinIDs.map { MobileTab.pinnedSpace($0) }

        if preferFourCoreTabs, hasModernOrder {
            let shortcuts = compactShortcutTabs(tokens: layout.mobileTabOrder, allowedTabs: defaultNonAda, pinOriginMap: pinOriginMap)
            return ResolvedMobileTabLayout(visibleBottomTabs: shortcuts, relocatedCoreTabs: replaced,
                                           activeScheduledSpaceIDs: scheduledSet)
        }

        let orderedNonAda = orderedTabs(
            tokens: layout.mobileTabOrder,
            allowedCoreTabs: allowedCoreTabs,
            resolvedPinIDs: resolvedPinIDs,
            pinOriginMap: pinOriginMap,
            defaultNonAda: defaultNonAda
        )
        var visible: [MobileTab] = [.ada]
        visible.append(contentsOf: orderedNonAda.prefix(4))

        return ResolvedMobileTabLayout(
            visibleBottomTabs: Array(visible.prefix(5)),
            relocatedCoreTabs: replaced,
            activeScheduledSpaceIDs: scheduledSet
        )
    }

    private static func relocatedCoreTabs(_ existing: [ReplaceableMobileTab], pinCount: Int) -> [ReplaceableMobileTab] {
        let fallbackReplacementOrder: [ReplaceableMobileTab] = [.library, .notes, .automations, .conversations]
        var replaced: [ReplaceableMobileTab] = []
        let replaceableCount = ReplaceableMobileTab.allCases.count
        let minReplaced = max(0, MobileTab.coreTabs.count + pinCount - BottomTabLayoutEditor.maxBottomTabs)
        let maxReplaced = min(replaceableCount, (replaceableCount - 1) + pinCount)
        for tab in existing where replaced.count < maxReplaced {
            if !replaced.contains(tab) {
                replaced.append(tab)
            }
        }
        for tab in fallbackReplacementOrder where replaced.count < minReplaced {
            if !replaced.contains(tab) {
                replaced.append(tab)
            }
        }
        return replaced
    }

    private static func compactShortcutTabs(tokens: [String], allowedTabs: [MobileTab], pinOriginMap: [String: String]) -> [MobileTab] {
        var shortcuts: [MobileTab] = []
        for token in tokens where shortcuts.count < 3 {
            let tab: MobileTab?
            if token.hasPrefix("pinnedSpace:") {
                let rawID = String(token.dropFirst("pinnedSpace:".count))
                tab = .pinnedSpace(pinOriginMap[rawID] ?? rawID)
            } else {
                tab = ReplaceableMobileTab(rawValue: token)?.mobileTab
            }
            if let tab, allowedTabs.contains(tab), !shortcuts.contains(tab) {
                shortcuts.append(tab)
            }
        }
        for tab in allowedTabs where shortcuts.count < 3 {
            if !shortcuts.contains(tab) {
                shortcuts.append(tab)
            }
        }
        shortcuts.insert(.ada, at: min(1, shortcuts.count))
        shortcuts.append(.more)
        return shortcuts
    }

    private static func orderedTabs(
        tokens: [String],
        allowedCoreTabs: [MobileTab],
        resolvedPinIDs: [String],
        pinOriginMap: [String: String],
        defaultNonAda: [MobileTab]
    ) -> [MobileTab] {
        var orderedNonAda: [MobileTab] = []
        for token in tokens where orderedNonAda.count < 4 {
            let resolvedTab: MobileTab?
            if token.hasPrefix("pinnedSpace:") {
                let rawID = String(token.dropFirst("pinnedSpace:".count))
                let mappedID = pinOriginMap[rawID] ?? rawID
                resolvedTab = resolvedPinIDs.contains(mappedID) ? .pinnedSpace(mappedID) : nil
            } else if let native = ReplaceableMobileTab(rawValue: token), allowedCoreTabs.contains(native.mobileTab) {
                resolvedTab = native.mobileTab
            } else {
                resolvedTab = nil
            }
            if let resolvedTab, !orderedNonAda.contains(resolvedTab) {
                orderedNonAda.append(resolvedTab)
            }
        }
        for fallbackTab in defaultNonAda where orderedNonAda.count < 4 {
            if !orderedNonAda.contains(fallbackTab) {
                orderedNonAda.append(fallbackTab)
            }
        }
        return orderedNonAda
    }

    private static func resolvePinnedSpaceIDs(
        layout: SpacesLayout,
        installedExtensionIDs: Set<String>,
        attentionSpaceIDs: Set<String>,
        scheduledNow: [String]
    ) -> ([String], [String: String]) {
        var resolvedPinIDs: [String] = []
        var pinOriginMap: [String: String] = [:]
        let sortedPins = layout.mobilePins.sorted { $0.slot < $1.slot }
        for pin in sortedPins where resolvedPinIDs.count < 2 {
            var candidateID = pin.extensionId
            if pin.mode == "scheduled" || layout.dynamicSlotIndex == pin.slot {
                if let attentionMatch = attentionSpaceIDs.sorted().first(where: { installedExtensionIDs.contains($0) && !resolvedPinIDs.contains($0) }) {
                    candidateID = attentionMatch
                } else if let scheduledMatch = scheduledNow.first(where: { installedExtensionIDs.contains($0) && !resolvedPinIDs.contains($0) }) {
                    candidateID = scheduledMatch
                }
            }
            if installedExtensionIDs.contains(candidateID), !resolvedPinIDs.contains(candidateID) {
                resolvedPinIDs.append(candidateID)
                pinOriginMap[pin.extensionId] = candidateID
            }
        }
        return (resolvedPinIDs, pinOriginMap)
    }
}
