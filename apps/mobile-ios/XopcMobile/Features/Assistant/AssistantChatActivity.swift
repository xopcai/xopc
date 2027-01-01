import SwiftUI

enum AssistantChatActivityPresentation {
    static let namePillMaxWidth: CGFloat = 240
    static let pillMaxWidth: CGFloat = 180
    static let pillHeight: CGFloat = 32
    static let touchHeight: CGFloat = 44
    static let carouselIntervalNanoseconds: UInt64 = 5_000_000_000
    static let refreshIntervalNanoseconds: UInt64 = 10_000_000_000

    static func workingItems(from current: [AssistantOverviewWork]) -> [AssistantOverviewWork] {
        current.filter(\.isWorking)
    }

    static func attentionCount(from current: [AssistantOverviewWork]) -> Int {
        current.filter(\.requiresAttention).count
    }

    static func resolvedSlideID(currentID: String, items: [AssistantOverviewWork]) -> String {
        guard !items.isEmpty else { return "" }
        if items.contains(where: { $0.id == currentID }) {
            return currentID
        }
        return items[0].id
    }

    static func nextSlideID(after currentID: String, items: [AssistantOverviewWork]) -> String {
        guard items.count > 1 else { return items.first?.id ?? "" }
        let index = items.firstIndex(where: { $0.id == currentID }) ?? 0
        return items[(index + 1) % items.count].id
    }
}

private struct MaxWidthContainer: Layout {
    let maxWidth: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache _: inout ()) -> CGSize {
        guard let subview = subviews.first else { return .zero }
        let capped = proposal.width.map { min($0, maxWidth) } ?? maxWidth
        return subview.sizeThatFits(ProposedViewSize(width: capped, height: proposal.height))
    }

    func placeSubviews(in bounds: CGRect, proposal _: ProposedViewSize, subviews: Subviews, cache _: inout ()) {
        guard let subview = subviews.first else { return }
        subview.place(
            at: CGPoint(x: bounds.midX, y: bounds.midY),
            anchor: .center,
            proposal: ProposedViewSize(width: min(bounds.width, maxWidth), height: bounds.height)
        )
    }
}

private struct WidthPreferenceKey: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
        value = nextValue()
    }
}

private struct AssistantStatusMarqueeText: View {
    let text: String
    let active: Bool
    let foregroundColor: Color

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var containerWidth: CGFloat = 0
    @State private var textWidth: CGFloat = 0
    @State private var scrolling = false

    private let gap: CGFloat = 32
    private var overflows: Bool {
        containerWidth > 0 && textWidth > containerWidth + 1
    }

    private var shouldScroll: Bool {
        active && overflows && !reduceMotion
    }

    var body: some View {
        ZStack(alignment: shouldScroll ? .leading : .center) {
            if shouldScroll {
                HStack(spacing: gap) {
                    labelText
                    labelText
                        .accessibilityHidden(true)
                }
                .fixedSize(horizontal: true, vertical: false)
                .offset(x: scrolling ? -(textWidth + gap) : 0)
            } else {
                labelText
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .frame(maxWidth: .infinity, alignment: .center)
            }
        }
        .frame(maxWidth: .infinity, alignment: shouldScroll ? .leading : .center)
        .background(
            labelText
                .fixedSize(horizontal: true, vertical: false)
                .hidden()
                .background(
                    GeometryReader { proxy in
                        Color.clear.preference(key: WidthPreferenceKey.self, value: proxy.size.width)
                    }
                )
        )
        .onPreferenceChange(WidthPreferenceKey.self) { width in
            textWidth = width
        }
        .background(
            GeometryReader { proxy in
                Color.clear
                    .onAppear { containerWidth = proxy.size.width }
                    .onChange(of: proxy.size.width) { _, width in containerWidth = width }
            }
        )
        .clipped()
        .mask {
            if shouldScroll {
                LinearGradient(
                    stops: [
                        .init(color: .clear, location: 0),
                        .init(color: .black, location: 0.08),
                        .init(color: .black, location: 0.90),
                        .init(color: .clear, location: 1)
                    ],
                    startPoint: .leading,
                    endPoint: .trailing
                )
            } else {
                Rectangle()
            }
        }
        .task(id: "\(text)|\(shouldScroll)|\(textWidth.isFinite ? Int(textWidth) : 0)") {
            scrolling = false
            guard shouldScroll else { return }
            try? await Task.sleep(nanoseconds: 1_100_000_000)
            guard !Task.isCancelled else { return }
            let duration = min(20, max(5.5, Double(textWidth + gap) / 36.0))
            withAnimation(reduceMotion ? nil : .linear(duration: duration).repeatForever(autoreverses: false)) {
                scrolling = true
            }
        }
    }

    private var labelText: some View {
        Text(verbatim: text)
            .font(.footnote.weight(.medium))
            .foregroundStyle(foregroundColor)
    }
}

private struct AssistantWorkPillFill: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let animate: Bool
    @State private var highlighted = false

    var body: some View {
        ZStack {
            Capsule().fill(mobileTheme.panel)
            Capsule()
                .fill(mobileTheme.accentSoft)
                .opacity(highlighted ? 0.9 : 0)
        }
        .frame(height: AssistantChatActivityPresentation.pillHeight)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
        .onAppear { updatePulse() }
        .onChange(of: animate) { _, _ in updatePulse() }
    }

    private func updatePulse() {
        if animate {
            highlighted = false
            let animation = Animation.easeInOut(duration: 1.4).repeatForever(autoreverses: true)
            withAnimation(animation) {
                highlighted = true
            }
        } else {
            MobileMotion.perform(MobileMotion.exitDuration, reduceMotion: reduceMotion) {
                highlighted = false
            }
        }
    }
}

struct AssistantChatActivityBar: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase

    let configuration: GatewayConfiguration
    let conversationID: String
    let displayName: String
    let isActive: Bool
    let refreshToken: Int
    let onOpenAttention: () -> Void
    let onOpenTask: (String) -> Void

    @State private var currentWork: [AssistantOverviewWork] = []
    @State private var inboxPendingCount = 0
    @State private var visibleTaskID = ""

    private var working: [AssistantOverviewWork] {
        AssistantChatActivityPresentation.workingItems(from: currentWork)
    }

    private var attentionCount: Int {
        AssistantChatActivityPresentation.attentionCount(from: currentWork) + inboxPendingCount
    }

    private var isLive: Bool {
        isActive && scenePhase == .active && !conversationID.isEmpty
    }

    var body: some View {
        HStack(spacing: 4) {
            if !working.isEmpty {
                workingPill
                if attentionCount > 0 {
                    compactAttentionBadge
                }
            } else if attentionCount > 0 {
                MaxWidthContainer(maxWidth: AssistantChatActivityPresentation.namePillMaxWidth) {
                    Button(action: onOpenAttention) {
                        VStack(spacing: 2) {
                            Text(verbatim: displayName)
                                .font(.headline)
                                .lineLimit(1)
                                .truncationMode(.tail)
                            Label {
                                Text("有 \(attentionCount) 项待你处理")
                                    .lineLimit(1)
                                    .truncationMode(.tail)
                            } icon: { Circle().fill(mobileTheme.onAttention).frame(width: 6, height: 6) }
                                .font(.caption).foregroundStyle(mobileTheme.onAttention)
                        }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 4)
                        .frame(minHeight: 44)
                        .background(mobileTheme.attention, in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("chat-header-attention")
                }
            } else {
                MaxWidthContainer(maxWidth: AssistantChatActivityPresentation.namePillMaxWidth) {
                    Text(verbatim: displayName)
                        .font(.headline)
                        .lineLimit(1)
                        .truncationMode(.tail)
                        .foregroundStyle(mobileTheme.foreground)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 4)
                        .background(mobileTheme.panel, in: Capsule())
                        .accessibilityIdentifier("chat-assistant-name")
                }
                .allowsHitTesting(false)
            }
        }
        .onChange(of: working.map(\.id)) { _, _ in
            visibleTaskID = AssistantChatActivityPresentation.resolvedSlideID(currentID: visibleTaskID, items: working)
        }
        .task(id: "\(conversationID)|\(configuration.baseURL.absoluteString)|\(isLive)|\(refreshToken)") {
            guard isLive else { return }
            while !Task.isCancelled {
                await refreshWork()
                try? await Task.sleep(nanoseconds: AssistantChatActivityPresentation.refreshIntervalNanoseconds)
            }
        }
        .task(id: "\(working.map(\.id).joined(separator: ","))|\(isLive)|\(reduceMotion)") {
            guard isLive, !reduceMotion, working.count > 1 else { return }
            visibleTaskID = AssistantChatActivityPresentation.resolvedSlideID(currentID: visibleTaskID, items: working)
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: AssistantChatActivityPresentation.carouselIntervalNanoseconds)
                guard !Task.isCancelled, working.count > 1 else { break }
                let nextID = AssistantChatActivityPresentation.nextSlideID(after: visibleTaskID, items: working)
                MobileMotion.perform(0.24, reduceMotion: reduceMotion) {
                    visibleTaskID = nextID
                }
            }
        }
    }

    private var workingPill: some View {
        ZStack {
            AssistantWorkPillFill(animate: isLive && !reduceMotion)
            if working.count == 1, let task = working.first {
                taskSlide(task)
            } else {
                TabView(selection: $visibleTaskID) {
                    ForEach(working) { task in
                        taskSlide(task)
                            .tag(task.id)
                    }
                }
                .tabViewStyle(.page(indexDisplayMode: .never))
                .frame(height: AssistantChatActivityPresentation.pillHeight)
                .clipShape(Capsule())
                .accessibilityIdentifier("chat-assistant-work-carousel")
            }
        }
        .frame(maxWidth: AssistantChatActivityPresentation.pillMaxWidth)
        .frame(height: AssistantChatActivityPresentation.touchHeight)
    }

    private func taskSlide(_ task: AssistantOverviewWork) -> some View {
        Button {
            onOpenTask(task.id)
        } label: {
            AssistantStatusMarqueeText(
                text: task.title,
                active: isLive && !reduceMotion && (working.count == 1 || visibleTaskID == task.id),
                foregroundColor: mobileTheme.foreground
            )
            .padding(.horizontal, 12)
            .frame(maxWidth: .infinity)
            .frame(height: AssistantChatActivityPresentation.touchHeight)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(task.title)
        .accessibilityIdentifier("chat-assistant-work-\(task.id)")
    }

    private var compactAttentionBadge: some View {
        Button(action: onOpenAttention) {
            Text(attentionCount > 99 ? "99+" : "\(attentionCount)")
                .font(.caption.weight(.medium))
                .foregroundStyle(mobileTheme.onAttention)
                .padding(.horizontal, 6)
                .frame(minWidth: AssistantChatActivityPresentation.pillHeight,
                       minHeight: AssistantChatActivityPresentation.pillHeight)
                .background(mobileTheme.attention, in: Capsule())
                .frame(minWidth: AssistantChatActivityPresentation.touchHeight,
                       minHeight: AssistantChatActivityPresentation.touchHeight)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("有 \(attentionCount) 项待你处理")
        .accessibilityIdentifier("chat-assistant-attention-compact")
    }

    @MainActor
    private func refreshWork() async {
        do {
            let page = try await GatewayClient(configuration: configuration).assistantOverviewWork(offset: 0, limit: 1)
            guard !Task.isCancelled else { return }
            if currentWork != page.current {
                currentWork = page.current
            }
            let nextInbox = page.inboxPendingCount ?? 0
            if inboxPendingCount != nextInbox {
                inboxPendingCount = nextInbox
            }
            let nextSlideID = AssistantChatActivityPresentation.resolvedSlideID(currentID: visibleTaskID, items: working)
            if visibleTaskID != nextSlideID {
                visibleTaskID = nextSlideID
            }
        } catch {
            // Keep the last snapshot until the next refresh tick.
        }
    }
}
