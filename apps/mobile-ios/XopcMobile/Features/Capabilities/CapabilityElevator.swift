import SwiftUI

struct ElevatorTab: Identifiable, Hashable, Sendable {
    let id: String
    let title: String
    let accessibilityID: String
    var showIndicatorDot: Bool = false
}

struct CapabilityCategorySection: Identifiable, Equatable, Sendable {
    let id: String
    let title: String
    let items: [CapabilityCatalogItem]
}

struct ElevatorSectionFrame: Equatable, Sendable {
    let minY: CGFloat
    let maxY: CGFloat
}

struct ElevatorSectionFramesKey: PreferenceKey {
    static let defaultValue: [String: ElevatorSectionFrame] = [:]

    static func reduce(value: inout [String: ElevatorSectionFrame], nextValue: () -> [String: ElevatorSectionFrame]) {
        value.merge(nextValue(), uniquingKeysWith: { _, new in new })
    }
}

enum CapabilityElevatorLogic {
    static let contentBoundsID = "__elevator_content__"
    static let installedSectionID = "mine"
    static let deviceSectionID = "device"
    static let availableSectionID = "available"
    static let fallbackCategoryID = "custom"

    private static let installedGroupPriority: [String: Int] = [
        "attention": 0,
        "connected": 1,
        "installed": 2,
        "configured": 3,
        "disabled": 4
    ]

    static func resolveActiveSection(
        orderedIDs: [String],
        frames: [String: ElevatorSectionFrame],
        threshold: CGFloat = 28,
        viewportHeight: CGFloat = 0
    ) -> String? {
        guard !orderedIDs.isEmpty else { return nil }
        if viewportHeight > 0,
           let content = frames[contentBoundsID],
           content.minY < -8,
           content.maxY <= viewportHeight + 8
        {
            return orderedIDs.last
        }
        for id in orderedIDs {
            if let frame = frames[id], frame.minY <= threshold, frame.maxY > threshold {
                return id
            }
        }
        var lastPassed: String?
        for id in orderedIDs {
            if let frame = frames[id], frame.minY <= threshold {
                lastPassed = id
            }
        }
        if let lastPassed {
            return lastPassed
        }
        for id in orderedIDs where frames[id] != nil {
            return id
        }
        return orderedIDs.first
    }

    static func connectionSections(
        items: [CapabilityCatalogItem],
        includeInstalledSection: Bool,
        installedTitle: String,
        fallbackCategoryTitle: String
    ) -> [CapabilityCategorySection] {
        let hasStoreCategories = items.contains { !($0.storeCategory?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true) }
        guard hasStoreCategories else { return [] }

        var sections: [CapabilityCategorySection] = []
        if includeInstalledSection {
            let installed = items.filter { $0.group != "available" }.sorted { lhs, rhs in
                let leftRank = installedGroupPriority[lhs.group] ?? 99
                let rightRank = installedGroupPriority[rhs.group] ?? 99
                return leftRank < rightRank
            }
            if !installed.isEmpty {
                sections.append(CapabilityCategorySection(id: installedSectionID, title: installedTitle, items: installed))
            }
        }

        let available = includeInstalledSection ? items.filter { $0.group == "available" } : items
        sections.append(contentsOf: groupStoreCategories(items: available, fallbackCategoryTitle: fallbackCategoryTitle))
        return sections
    }

    static func groupStoreCategories(
        items: [CapabilityCatalogItem],
        fallbackCategoryTitle: String
    ) -> [CapabilityCategorySection] {
        var order: [String] = []
        var labels: [String: String] = [:]
        var grouped: [String: [CapabilityCatalogItem]] = [:]

        for item in items {
            let rawID = item.storeCategory?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let id = rawID.isEmpty ? fallbackCategoryID : rawID
            if grouped[id] == nil {
                order.append(id)
                let rawLabel = item.storeCategoryLabel?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                labels[id] = rawID.isEmpty ? fallbackCategoryTitle : (rawLabel.isEmpty ? id : rawLabel)
            }
            grouped[id, default: []].append(item)
        }

        if let fallbackIndex = order.firstIndex(of: fallbackCategoryID), order.count > 1 {
            order.remove(at: fallbackIndex)
            order.append(fallbackCategoryID)
        }

        return order.compactMap { id in
            guard let rows = grouped[id], !rows.isEmpty else { return nil }
            return CapabilityCategorySection(id: id, title: labels[id] ?? id, items: rows)
        }
    }

    static func skillStoreSections(
        items: [CapabilityCatalogItem],
        categories: [SkillStorePage.Category],
        fallbackCategoryTitle: String
    ) -> [CapabilityCategorySection] {
        let hasStoreCategories = items.contains { !($0.storeCategory?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true) }
        guard hasStoreCategories else { return [] }

        var grouped: [String: [CapabilityCatalogItem]] = [:]
        var extraOrder: [String] = []
        var extraLabels: [String: String] = [:]
        let knownIDs = Set(categories.map(\.id))

        for item in items {
            let rawID = item.storeCategory?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let id = rawID.isEmpty ? fallbackCategoryID : rawID
            if !knownIDs.contains(id), id != fallbackCategoryID, grouped[id] == nil {
                extraOrder.append(id)
                let rawLabel = item.storeCategoryLabel?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                extraLabels[id] = rawLabel.isEmpty ? id : rawLabel
            }
            grouped[id, default: []].append(item)
        }

        var sections: [CapabilityCategorySection] = []
        for category in categories {
            if let rows = grouped[category.id], !rows.isEmpty {
                sections.append(CapabilityCategorySection(id: category.id, title: category.label, items: rows))
            }
        }
        for id in extraOrder {
            if let rows = grouped[id], !rows.isEmpty {
                sections.append(CapabilityCategorySection(id: id, title: extraLabels[id] ?? id, items: rows))
            }
        }
        if let fallbackRows = grouped[fallbackCategoryID], !fallbackRows.isEmpty, !knownIDs.contains(fallbackCategoryID) {
            sections.append(CapabilityCategorySection(id: fallbackCategoryID, title: fallbackCategoryTitle, items: fallbackRows))
        }
        return sections
    }
}

struct ElevatorCategoryBar: View {
    let tabs: [ElevatorTab]
    let activeID: String?
    var horizontalPadding: CGFloat = 16
    var verticalPadding: CGFloat = 6
    let onSelect: (String) -> Void

    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(tabs) { tab in
                        let isSelected = activeID == tab.id
                        Button {
                            onSelect(tab.id)
                        } label: {
                            HStack(spacing: 6) {
                                Text(verbatim: tab.title)
                                    .font(.subheadline.weight(.medium))
                                    .lineLimit(1)
                                if tab.showIndicatorDot {
                                    Circle()
                                        .fill(mobileTheme.success)
                                        .frame(width: 6, height: 6)
                                        .accessibilityHidden(true)
                                }
                            }
                            .foregroundStyle(isSelected ? mobileTheme.panel : mobileTheme.foreground)
                            .padding(.horizontal, 14)
                            .frame(minHeight: 34)
                            .background(isSelected ? mobileTheme.foreground : mobileTheme.grouped, in: Capsule())
                            .contentShape(Capsule())
                        }
                        .id(tab.id)
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(isSelected ? .isSelected : [])
                        .accessibilityIdentifier(tab.accessibilityID)
                    }
                }
                .padding(.horizontal, horizontalPadding)
                .padding(.vertical, verticalPadding)
            }
            .onAppear {
                if let activeID {
                    proxy.scrollTo(activeID, anchor: .center)
                }
            }
            .onChange(of: activeID) { _, next in
                guard let next else { return }
                MobileMotion.perform(MobileMotion.microDuration, reduceMotion: reduceMotion) {
                    proxy.scrollTo(next, anchor: .center)
                }
            }
        }
    }
}

struct ElevatorUserScrollStartModifier: ViewModifier {
    let onUserScrollStart: () -> Void

    func body(content: Content) -> some View {
        if #available(iOS 18, *) {
            content.onScrollPhaseChange { _, phase in
                if phase == .interacting {
                    onUserScrollStart()
                }
            }
        } else {
            content.simultaneousGesture(DragGesture().onChanged { _ in
                onUserScrollStart()
            })
        }
    }
}

extension View {
    func elevatorSectionBounds(id: String, space: String) -> some View {
        background(
            GeometryReader { geo in
                let frame = geo.frame(in: .named(space))
                Color.clear.preference(
                    key: ElevatorSectionFramesKey.self,
                    value: [id: ElevatorSectionFrame(minY: frame.minY, maxY: frame.maxY)]
                )
            }
        )
    }

    func elevatorContentBounds(space: String) -> some View {
        elevatorSectionBounds(id: CapabilityElevatorLogic.contentBoundsID, space: space)
    }

    func onElevatorUserScrollStart(_ action: @escaping () -> Void) -> some View {
        modifier(ElevatorUserScrollStartModifier(onUserScrollStart: action))
    }
}
