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
        at date: Date = Date(),
        calendar: Calendar = .current
    ) -> ResolvedMobileTabLayout {
        let scheduledNow = activeScheduledSpaces(layout: layout, at: date, calendar: calendar)
        let scheduledSet = Set(scheduledNow)

        let resolvedPinIDs = resolvePinnedSpaceIDs(
            layout: layout,
            installedExtensionIDs: installedExtensionIDs,
            attentionSpaceIDs: attentionSpaceIDs,
            scheduledNow: scheduledNow
        )

        guard !resolvedPinIDs.isEmpty else {
            return ResolvedMobileTabLayout(
                visibleBottomTabs: MobileTab.coreTabs,
                relocatedCoreTabs: [],
                activeScheduledSpaceIDs: scheduledSet
            )
        }

        let fallbackReplacementOrder: [ReplaceableMobileTab] = [.library, .notes, .workbench, .conversations]
        var replaced: [ReplaceableMobileTab] = []
        for tab in layout.replacedMobileTabs where replaced.count < resolvedPinIDs.count {
            if !replaced.contains(tab) {
                replaced.append(tab)
            }
        }
        for tab in fallbackReplacementOrder where replaced.count < resolvedPinIDs.count {
            if !replaced.contains(tab) {
                replaced.append(tab)
            }
        }

        let replacedSet = Set(replaced.map(\.mobileTab))
        var visible: [MobileTab] = [.ada]
        for tab in MobileTab.coreTabs where tab != .ada && !replacedSet.contains(tab) {
            visible.append(tab)
        }
        for spaceID in resolvedPinIDs where visible.count < 5 {
            visible.append(.pinnedSpace(spaceID))
        }

        return ResolvedMobileTabLayout(
            visibleBottomTabs: Array(visible.prefix(5)),
            relocatedCoreTabs: replaced,
            activeScheduledSpaceIDs: scheduledSet
        )
    }

    private static func resolvePinnedSpaceIDs(
        layout: SpacesLayout,
        installedExtensionIDs: Set<String>,
        attentionSpaceIDs: Set<String>,
        scheduledNow: [String]
    ) -> [String] {
        var resolvedPinIDs: [String] = []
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
            }
        }
        return resolvedPinIDs
    }
}
