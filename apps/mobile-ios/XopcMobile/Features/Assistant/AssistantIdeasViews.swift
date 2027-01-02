import SwiftUI

struct AssistantIdeasCollarView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale

    let isColdStart: Bool
    let activeSlotSession: AssistantIdeaSlotSession?
    let onOpenSheet: () -> Void
    let onSelectSlotOption: (String) -> Void
    let onExitSlotSession: () -> Void

    private var isZh: Bool {
        AssistantIdeasCatalog.isChinese(locale)
    }

    var body: some View {
        HStack(spacing: 6) {
            if let session = activeSlotSession, let slot = session.currentSlot {
                slotFillCapsules(session: session, slot: slot)
            } else {
                defaultCapsules
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("ada-ideas-collar")
    }

    private var defaultCapsules: some View {
        Button(action: onOpenSheet) {
            HStack(spacing: 5) {
                Image(systemName: "sparkles")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(mobileTheme.actionFg)
                    .accessibilityHidden(true)
                Text(verbatim: isZh ? "灵感" : "Ideas")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.foreground)
                    .lineLimit(1)
                if isColdStart {
                    Circle()
                        .fill(mobileTheme.action)
                        .frame(width: 5, height: 5)
                        .accessibilityHidden(true)
                }
                Image(systemName: "chevron.down")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(mobileTheme.secondary)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, 11)
            .frame(minHeight: 32)
            .contentShape(Capsule())
        }
        .buttonStyle(MobilePressStyle(radius: 16, restingBackground: mobileTheme.panel))
        .accessibilityIdentifier("ada-ideas-open-sheet")
    }

    @ViewBuilder
    private func slotFillCapsules(session: AssistantIdeaSlotSession, slot: AssistantIdeaSlot) -> some View {
        let total = session.item.slots.count
        let clampedIndex = min(max(0, session.slotIndex), max(0, total - 1))
        let stepSuffix = total > 1 ? " (\(clampedIndex + 1)/\(total))" : ""
        let prefix = isZh ? "填入\(slot.label)\(stepSuffix)" : "Fill \(slot.label)\(stepSuffix)"

        Button(action: onExitSlotSession) {
            HStack(spacing: 4) {
                Image(systemName: "chevron.left")
                    .font(.caption2.weight(.semibold))
                    .accessibilityHidden(true)
                Text(verbatim: prefix)
                    .font(.caption.weight(.semibold))
                    .lineLimit(1)
            }
            .foregroundStyle(mobileTheme.actionFg)
            .padding(.horizontal, 11)
            .frame(minHeight: 32)
            .contentShape(Capsule())
        }
        .buttonStyle(MobilePressStyle(radius: 16, restingBackground: mobileTheme.accentSoft))
        .accessibilityIdentifier("ada-ideas-slot-back")

        ForEach(Array(slot.options.enumerated()), id: \.offset) { index, option in
            Button {
                onSelectSlotOption(option)
            } label: {
                Text(verbatim: option)
                    .font(.caption.weight(.medium))
                    .foregroundStyle(mobileTheme.foreground)
                    .lineLimit(1)
                    .padding(.horizontal, 11)
                    .frame(minHeight: 32)
                    .contentShape(Capsule())
            }
            .buttonStyle(MobilePressStyle(radius: 16, restingBackground: mobileTheme.panel))
            .accessibilityIdentifier("ada-ideas-slot-option-\(index)")
        }
    }
}

struct AssistantEmptyHeroIdeaCard: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale

    let onSelect: (AssistantIdeaItem) -> Void

    private var item: AssistantIdeaItem {
        AssistantIdeasCatalog.heroColdStartItem(isZh: AssistantIdeasCatalog.isChinese(locale))
    }

    var body: some View {
        Button {
            onSelect(item)
        } label: {
            HStack(spacing: MobileDesignTokens.groupGap) {
                Image(systemName: AssistantIdeasCatalog.symbolName(for: item.iconKind))
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(mobileTheme.actionFg)
                    .frame(width: 36, height: 36)
                    .background(
                        mobileTheme.accentSoft,
                        in: RoundedRectangle(cornerRadius: mobileTheme.corner(10), style: .continuous)
                    )
                    .accessibilityHidden(true)

                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: item.title)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(mobileTheme.foreground)
                        .lineLimit(1)
                    Text(verbatim: item.subtitle)
                        .font(.caption)
                        .foregroundStyle(mobileTheme.secondary)
                        .lineLimit(2)
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                Image(systemName: "arrow.up.right")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.tertiary)
                    .accessibilityHidden(true)
            }
            .padding(MobileDesignTokens.cardPaddingCompact)
            .frame(maxWidth: 420, alignment: .leading)
            .contentShape(RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous))
        }
        .buttonStyle(MobilePressStyle(
            radius: mobileTheme.corner(MobileDesignTokens.radiusMd),
            restingBackground: mobileTheme.panel
        ))
        .accessibilityIdentifier("ada-empty-hero-idea")
    }
}

// swiftlint:disable:next type_body_length
struct AssistantIdeasSheetView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.locale) private var locale
    @Environment(\.dismiss) private var dismiss

    let isColdStart: Bool
    let onPrefill: (AssistantIdeaItem) -> Void
    let onDirectSend: (AssistantIdeaItem) -> Void
    let onNavigate: (String) -> Void

    @State private var activeFloorID = ""
    @State private var floorFrames: [String: ElevatorSectionFrame] = [:]
    @State private var jumpLockUntil: Date = .distantPast
    @State private var scrollViewportHeight: CGFloat = 0

    private var isZh: Bool {
        AssistantIdeasCatalog.isChinese(locale)
    }

    private var floors: [AssistantIdeaFloor] {
        AssistantIdeasCatalog.floors(isZh: isZh, isColdStart: isColdStart)
    }

    private var resolvedActiveFloorID: String {
        if floors.contains(where: { $0.id == activeFloorID }) {
            return activeFloorID
        }
        return floors.first?.id ?? ""
    }

    var body: some View {
        VStack(spacing: 0) {
            ScrollViewReader { listProxy in
                compactHeaderBar(listProxy: listProxy)

                Divider()
                    .overlay(mobileTheme.border.opacity(0.7))

                ScrollView {
                    VStack(alignment: .leading, spacing: 14) {
                        ForEach(floors) { floor in
                            floorSection(floor)
                                .id(floor.id)
                                .onGeometryChange(for: ElevatorSectionFrame.self) { proxy in
                                    let frame = proxy.frame(in: .named("ada-ideas-elevator"))
                                    return ElevatorSectionFrame(minY: frame.minY, maxY: frame.maxY)
                                } action: { frame in
                                    floorFrames[floor.id] = frame
                                    updateActiveFloorFromScroll()
                                }
                        }

                        sheetFooter(listProxy: listProxy)
                    }
                    .onGeometryChange(for: ElevatorSectionFrame.self) { proxy in
                        let frame = proxy.frame(in: .named("ada-ideas-elevator"))
                        return ElevatorSectionFrame(minY: frame.minY, maxY: frame.maxY)
                    } action: { frame in
                        floorFrames[CapabilityElevatorLogic.contentBoundsID] = frame
                        updateActiveFloorFromScroll()
                    }
                    .padding(.horizontal, 14)
                    .padding(.top, 12)
                    .padding(.bottom, 24)
                }
                .background(mobileTheme.canvas)
                .coordinateSpace(name: "ada-ideas-elevator")
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { scrollViewportHeight = $0 }
                .accessibilityIdentifier("ada-ideas-sheet-scroll")
            }
        }
        .background(mobileTheme.panel)
        .onAppear {
            if activeFloorID.isEmpty, let first = floors.first?.id {
                activeFloorID = first
            }
        }
    }

    private func compactHeaderBar(listProxy: ScrollViewProxy) -> some View {
        HStack(spacing: 4) {
            ScrollViewReader { tabProxy in
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 4) {
                        ForEach(floors) { floor in
                            let isSelected = resolvedActiveFloorID == floor.id
                            Button {
                                jumpToFloor(floor.id, listProxy: listProxy)
                            } label: {
                                Text(verbatim: floor.label)
                                    .font(.caption.weight(isSelected ? .semibold : .medium))
                                    .foregroundStyle(isSelected ? mobileTheme.actionFg : mobileTheme.secondary)
                                    .lineLimit(1)
                                    .padding(.horizontal, 12)
                                    .frame(minHeight: 32)
                                    .contentShape(Capsule())
                            }
                            .buttonStyle(MobilePressStyle(
                                radius: 16,
                                restingBackground: isSelected ? mobileTheme.accentSoft : .clear
                            ))
                            .id(floor.id)
                            .accessibilityAddTraits(isSelected ? .isSelected : [])
                            .accessibilityIdentifier("ada-ideas-tab-\(floor.id)")
                        }
                    }
                    .padding(.leading, 14)
                    .padding(.trailing, 8)
                    .padding(.vertical, 6)
                }
                .onChange(of: resolvedActiveFloorID) { _, nextID in
                    MobileMotion.perform(MobileMotion.microDuration, reduceMotion: reduceMotion) {
                        tabProxy.scrollTo(nextID, anchor: .center)
                    }
                }
            }
            .accessibilityIdentifier("ada-ideas-elevator-bar")

            MobileCloseButton(accessibilityID: "ada-ideas-sheet-close") {
                dismiss()
            }
            .padding(.trailing, 8)
        }
        .padding(.top, 8)
        .padding(.bottom, 2)
        .background(mobileTheme.panel)
    }

    private func floorSection(_ floor: AssistantIdeaFloor) -> some View {
        let groupRadius = mobileTheme.corner(MobileDesignTokens.radiusMd)
        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                Text(verbatim: floor.label)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.secondary)
                    .lineLimit(1)
                    .layoutPriority(1)
                Spacer(minLength: 8)
                Text(verbatim: floor.subtitle)
                    .font(.caption2)
                    .foregroundStyle(mobileTheme.tertiary)
                    .lineLimit(1)
            }
            .padding(.horizontal, 4)

            VStack(spacing: 0) {
                ForEach(Array(floor.items.enumerated()), id: \.element.id) { index, item in
                    if index > 0 {
                        Divider()
                            .overlay(mobileTheme.border.opacity(0.6))
                            .padding(.leading, 52)
                            .padding(.trailing, 12)
                    }
                    scenarioRow(item)
                }
            }
            .background(
                mobileTheme.panel,
                in: RoundedRectangle(cornerRadius: groupRadius, style: .continuous)
            )
            .overlay(
                RoundedRectangle(cornerRadius: groupRadius, style: .continuous)
                    .strokeBorder(mobileTheme.border.opacity(0.55), lineWidth: 0.5)
            )
            .clipShape(RoundedRectangle(cornerRadius: groupRadius, style: .continuous))
        }
        .accessibilityIdentifier("ada-ideas-floor-\(floor.id)")
    }

    // swiftlint:disable:next function_body_length
    private func scenarioRow(_ item: AssistantIdeaItem) -> some View {
        ZStack(alignment: .trailing) {
            Button {
                if let href = item.navigateHref {
                    onNavigate(href)
                } else {
                    onPrefill(item)
                }
                dismiss()
            } label: {
                HStack(alignment: .center, spacing: 10) {
                    iconBadge(for: item)

                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: item.title)
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(mobileTheme.foreground)
                            .lineLimit(2)
                            .multilineTextAlignment(.leading)
                        Text(verbatim: item.subtitle)
                            .font(.caption)
                            .foregroundStyle(mobileTheme.secondary)
                            .lineLimit(1)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.trailing, item.directSend ? 38 : 0)

                    if !item.directSend, item.navigateHref != nil {
                        Image(systemName: "chevron.right")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(mobileTheme.tertiary)
                            .accessibilityHidden(true)
                    }
                }
                .padding(.vertical, 11)
                .padding(.horizontal, 12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(MobilePressStyle(radius: 0))
            .accessibilityIdentifier("ada-ideas-card-\(item.id)")

            if item.directSend {
                Button {
                    onDirectSend(item)
                    dismiss()
                } label: {
                    Image(systemName: "arrow.up")
                        .font(.caption.weight(.bold))
                        .foregroundStyle(mobileTheme.actionFg)
                        .frame(width: 30, height: 30)
                        .contentShape(Circle())
                }
                .buttonStyle(MobilePressStyle(radius: 15, restingBackground: mobileTheme.accentSoft))
                .padding(.trailing, 12)
                .accessibilityLabel(isZh ? "直接发送" : "Send now")
                .accessibilityIdentifier("ada-ideas-direct-\(item.id)")
            }
        }
    }

    private func iconBadge(for item: AssistantIdeaItem) -> some View {
        let background: Color = switch item.tone {
        case .accent: mobileTheme.accentSoft
        case .neutral: mobileTheme.grouped
        case .warning: mobileTheme.warningFill
        case .success: mobileTheme.successSoft
        }
        let foreground: Color = switch item.tone {
        case .accent: mobileTheme.actionFg
        case .neutral: mobileTheme.secondary
        case .warning: mobileTheme.warningForeground
        case .success: mobileTheme.success
        }
        return Image(systemName: AssistantIdeasCatalog.symbolName(for: item.iconKind))
            .font(.footnote.weight(.medium))
            .foregroundStyle(foreground)
            .frame(width: 30, height: 30)
            .background(
                background,
                in: RoundedRectangle(cornerRadius: mobileTheme.corner(9), style: .continuous)
            )
            .accessibilityHidden(true)
    }

    private func sheetFooter(listProxy: ScrollViewProxy) -> some View {
        let totalCount = floors.reduce(0) { $0 + $1.items.count }
        return VStack(spacing: 10) {
            Text(verbatim: isZh
                ? "共 \(totalCount) 个场景 · 也可直接告诉 Ada 你想做什么"
                : "\(totalCount) scenarios · or just tell Ada what you need")
                .font(.caption)
                .foregroundStyle(mobileTheme.tertiary)
                .multilineTextAlignment(.center)

            if let firstID = floors.first?.id {
                Button {
                    jumpToFloor(firstID, listProxy: listProxy)
                } label: {
                    Text(verbatim: isZh ? "回到顶部" : "Back to top")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(mobileTheme.secondary)
                        .padding(.horizontal, 14)
                        .frame(minHeight: MobileDesignTokens.buttonHeightSm)
                        .contentShape(Capsule())
                }
                .buttonStyle(MobilePressStyle(radius: 18, restingBackground: mobileTheme.panel))
                .accessibilityIdentifier("ada-ideas-back-to-top")
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.top, 8)
        .padding(.bottom, max(48, scrollViewportHeight * 0.22))
    }

    private func jumpToFloor(_ floorID: String, listProxy: ScrollViewProxy) {
        jumpLockUntil = Date().addingTimeInterval(0.45)
        activeFloorID = floorID
        MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) {
            listProxy.scrollTo(floorID, anchor: .top)
        }
    }

    private func updateActiveFloorFromScroll() {
        guard Date() >= jumpLockUntil else { return }
        if let chosen = CapabilityElevatorLogic.resolveActiveSection(
            orderedIDs: floors.map(\.id),
            frames: floorFrames,
            threshold: 36,
            viewportHeight: scrollViewportHeight
        ), chosen != activeFloorID {
            activeFloorID = chosen
        }
    }
}
