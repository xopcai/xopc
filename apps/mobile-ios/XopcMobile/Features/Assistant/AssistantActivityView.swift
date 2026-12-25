import SwiftUI

private struct LiveStatusWidthKey: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
        value = nextValue()
    }
}

/// Grokbot-inspired bottom execution progress bar:
/// - Left: agent's own avatar (falls back to LoopiIcon) with subtle working animation
/// - Right: human-readable status line with shimmer sweep, vertical ticker transition,
///   anti-flicker dwell pacing, and horizontal overflow marquee
/// - Display-only: communicates what the agent is doing right now without opening a detail sheet
struct LiveExecutionStatusBar: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.locale) private var locale

    let configuration: GatewayConfiguration
    let isAssistantConversation: Bool
    let assistantRecord: AssistantRecord?
    let agent: AgentSummary?
    let progress: AssistantRunProgress
    var paused = false
    var connected = true
    var isStopping = false
    var onStop: (() -> Void)?

    @State private var displayedText = ""
    @State private var displayedToken = 0
    @State private var lastNonNilRunID: String?
    @State private var lastSwitchAt: Date = .distantPast
    @State private var hasShownServerStatus = false
    @State private var carouselIndex = 0
    @State private var detailsExpanded = false

    private let minDwellSeconds: TimeInterval = 0.95
    private let carouselIntervalSeconds: TimeInterval = 3.8
    private let transitionDuration: Double = 0.36

    private var terminalStatus: String? {
        paused ? "suspended" : progress.terminalStatus
    }

    private var isActivelyRunning: Bool {
        terminalStatus == nil
    }

    private var motionActive: Bool {
        connected && isActivelyRunning && !reduceMotion && scenePhase == .active
    }

    private var candidateLines: [String] {
        if let terminalStatus {
            let key = switch terminalStatus {
            case "error": "助手执行失败，请重试。"
            case "suspended": "等待你的操作，完成确认或补充信息后继续。"
            default: "执行已中断，已完成的操作会保留。"
            }
            return [AppLocalization.string(key, locale: locale)]
        }
        return progress.liveDisplayLines(isAssistant: isAssistantConversation, locale: locale)
    }

    private var targetPrimaryLine: String {
        candidateLines.first ?? AppLocalization.string("正在思考", locale: locale)
    }

    private var textColor: Color {
        terminalStatus == "error" ? mobileTheme.danger : mobileTheme.secondary
    }

    private var drawerRows: [LiveStepRow] {
        progress.executionDrawerRows(isAssistant: isAssistantConversation)
    }

    private var canExpandDetails: Bool {
        !drawerRows.isEmpty
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 10) {
                HStack(spacing: 10) {
                    avatarView
                    LiveStatusMarqueeSlot(
                        text: displayedText.isEmpty ? targetPrimaryLine : displayedText,
                        token: displayedToken,
                        shimmerActive: motionActive,
                        marqueeActive: motionActive,
                        baseColor: textColor,
                        highlightColor: mobileTheme.foreground,
                        reduceMotion: reduceMotion
                    )
                    if canExpandDetails {
                        Image(systemName: "chevron.down")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(mobileTheme.tertiary)
                            .rotationEffect(.degrees(detailsExpanded ? 180 : 0))
                            .animation(MobileMotion.composerSpring(reduceMotion: reduceMotion), value: detailsExpanded)
                            .accessibilityHidden(true)
                    }
                }
                .contentShape(Rectangle())
                .onTapGesture {
                    guard canExpandDetails else { return }
                    MobileHaptics.selection()
                    MobileMotion.performSpring(MobileMotion.composerSpring(reduceMotion: reduceMotion)) {
                        detailsExpanded.toggle()
                    }
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(displayedText.isEmpty ? targetPrimaryLine : displayedText)
                .accessibilityValue(canExpandDetails ? AppLocalization.string(detailsExpanded ? "已展开" : "已折叠", locale: locale) : "")
                .accessibilityAddTraits(canExpandDetails ? .isButton : [])
                .accessibilityAction {
                    guard canExpandDetails else { return }
                    MobileHaptics.selection()
                    MobileMotion.performSpring(MobileMotion.composerSpring(reduceMotion: reduceMotion)) {
                        detailsExpanded.toggle()
                    }
                }

                if isActivelyRunning, let onStop {
                    Button {
                        MobileHaptics.medium()
                        onStop()
                    } label: {
                        if isStopping {
                            ProgressView()
                                .controlSize(.mini)
                                .frame(minWidth: 36, minHeight: 26)
                        } else {
                            Text(AppLocalization.string("停止", locale: locale))
                                .font(.caption.weight(.medium))
                                .foregroundStyle(mobileTheme.secondary)
                                .padding(.horizontal, 10)
                                .frame(minHeight: 26)
                                .background(mobileTheme.panel, in: Capsule())
                        }
                    }
                    .buttonStyle(.plain)
                    .disabled(isStopping)
                    .accessibilityLabel(AppLocalization.string(isStopping ? "正在停止" : "停止", locale: locale))
                    .accessibilityIdentifier("assistant-live-stop")
                }
            }

            if detailsExpanded, canExpandDetails {
                LiveExecutionDetailDrawer(
                    rows: drawerRows
                )
                .transition(
                    reduceMotion
                        ? .opacity
                        : .asymmetric(
                            insertion: .move(edge: .top).combined(with: .opacity),
                            removal: .opacity
                        )
                )
            }
        }
        .padding(.vertical, 6)
        .frame(maxWidth: .infinity, minHeight: 28, alignment: .leading)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(isAssistantConversation ? "assistant-waiting" : "assistant-stages")
        .onChange(of: canExpandDetails) { _, available in
            if !available {
                detailsExpanded = false
            }
        }
        .onChange(of: progress.runID) { _, nextRunID in
            guard let nextRunID else { return }
            if let previous = lastNonNilRunID, previous != nextRunID {
                hasShownServerStatus = progress.liveStatus != nil
                lastSwitchAt = .distantPast
                carouselIndex = 0
                detailsExpanded = false
            }
            lastNonNilRunID = nextRunID
        }
        .task(id: "\(targetPrimaryLine)|\(terminalStatus ?? "live")|\(progress.liveStatus?.seq ?? -1)") {
            let isServerStatus = progress.liveStatus != nil
            let promoteFromPlaceholder = isServerStatus && !hasShownServerStatus
            await applyTargetLine(
                targetPrimaryLine,
                immediate: terminalStatus != nil || displayedText.isEmpty || promoteFromPlaceholder,
                markServerStatus: isServerStatus
            )
        }
        .task(id: "\(candidateLines.joined(separator: "\u{1F}"))|\(motionActive)") {
            guard motionActive, candidateLines.count > 1 else { return }
            carouselIndex = 0
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(carouselIntervalSeconds))
                guard !Task.isCancelled, candidateLines.count > 1 else { break }
                carouselIndex = (carouselIndex + 1) % candidateLines.count
                let nextLine = candidateLines[carouselIndex]
                await applyTargetLine(nextLine, immediate: false, markServerStatus: progress.liveStatus != nil)
            }
        }
    }

    @ViewBuilder
    private var avatarView: some View {
        if isAssistantConversation {
            AssistantAvatar(
                configuration: configuration,
                agent: assistantRecord,
                size: 22,
                active: connected && scenePhase == .active,
                working: isActivelyRunning
            )
        } else {
            ConfiguredAgentAvatar(
                configuration: configuration,
                agent: agent,
                size: 22,
                active: connected && scenePhase == .active && (isActivelyRunning || terminalStatus == "suspended"),
                working: isActivelyRunning,
                waiting: terminalStatus == "suspended"
            )
        }
    }

    @MainActor
    private func applyTargetLine(_ nextLine: String, immediate: Bool, markServerStatus: Bool) async {
        let trimmed = nextLine.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            if markServerStatus {
                hasShownServerStatus = true
            }
            return
        }
        // Frame 0 already renders targetPrimaryLine when displayedText is empty;
        // seed displayedText silently instead of triggering a duplicate slide-in jump.
        if displayedText.isEmpty {
            displayedText = trimmed
            recordStatusSwitch(markServerStatus: markServerStatus)
            return
        }
        guard trimmed != displayedText else {
            if markServerStatus {
                hasShownServerStatus = true
            }
            return
        }
        guard await waitForDwellIfNeeded(immediate: immediate), trimmed != displayedText else { return }
        recordStatusSwitch(markServerStatus: markServerStatus)
        let transitionAnimation: Animation? = reduceMotion
            ? nil
            : .timingCurve(0.25, 0.1, 0.25, 1.0, duration: transitionDuration)
        withAnimation(transitionAnimation) {
            displayedText = trimmed
            displayedToken += 1
        }
    }

    @MainActor
    private func waitForDwellIfNeeded(immediate: Bool) async -> Bool {
        guard !immediate else { return true }
        let elapsed = Date().timeIntervalSince(lastSwitchAt)
        guard elapsed < minDwellSeconds else { return true }
        try? await Task.sleep(for: .seconds(minDwellSeconds - elapsed))
        return !Task.isCancelled
    }

    @MainActor
    private func recordStatusSwitch(markServerStatus: Bool) {
        if markServerStatus {
            hasShownServerStatus = true
            lastSwitchAt = Date()
        } else if hasShownServerStatus {
            lastSwitchAt = Date()
        }
    }
}

private struct LiveStatusMarqueeSlot: View {
    let text: String
    let token: Int
    let shimmerActive: Bool
    let marqueeActive: Bool
    let baseColor: Color
    let highlightColor: Color
    let reduceMotion: Bool

    var body: some View {
        ZStack(alignment: .leading) {
            LiveStatusMarqueeLine(
                text: text,
                marqueeActive: marqueeActive,
                baseColor: baseColor,
                reduceMotion: reduceMotion
            )
            .id(token)
            .transition(
                reduceMotion
                    ? .identity
                    : .asymmetric(
                        insertion: .offset(y: 3.5).combined(with: .opacity),
                        removal: .offset(y: -2.5).combined(with: .opacity)
                    )
            )
        }
        .frame(maxWidth: .infinity, minHeight: 22, maxHeight: 22, alignment: .leading)
        .clipped()
        .overlay {
            if shimmerActive, !reduceMotion {
                LiveStatusShimmerSweep(highlightColor: highlightColor)
                    .blendMode(.sourceAtop)
                    .allowsHitTesting(false)
            }
        }
        .compositingGroup()
    }
}

private struct LiveStatusShimmerSweep: View {
    let highlightColor: Color
    @State private var phase: CGFloat = -0.7

    var body: some View {
        GeometryReader { proxy in
            let width = max(proxy.size.width, 80)
            let band = max(width * 0.42, 56)
            LinearGradient(
                stops: [
                    .init(color: .clear, location: 0),
                    .init(color: highlightColor.opacity(0.58), location: 0.5),
                    .init(color: .clear, location: 1)
                ],
                startPoint: .leading,
                endPoint: .trailing
            )
            .frame(width: band)
            .offset(x: phase * width - band * 0.5)
        }
        .onAppear {
            phase = -0.7
            let shimmerAnimation: Animation = .linear(duration: 2.4).repeatForever(autoreverses: false)
            withAnimation(shimmerAnimation) {
                phase = 1.7
            }
        }
    }
}

private struct LiveStatusMarqueeLine: View {
    let text: String
    let marqueeActive: Bool
    let baseColor: Color
    let reduceMotion: Bool

    @State private var containerWidth: CGFloat = 0
    @State private var textWidth: CGFloat = 0
    @State private var marqueeArmed = false
    @State private var scrolling = false

    private let gap: CGFloat = 32

    private var overflows: Bool {
        containerWidth > 0 && textWidth > containerWidth + 1
    }

    private var shouldScroll: Bool {
        marqueeActive && overflows && !reduceMotion
    }

    var body: some View {
        ZStack(alignment: .leading) {
            if marqueeActive, !reduceMotion {
                HStack(spacing: gap) {
                    plainLabel
                    if marqueeArmed {
                        plainLabel
                            .accessibilityHidden(true)
                    }
                }
                .fixedSize(horizontal: true, vertical: false)
                .offset(x: scrolling ? -(textWidth + gap) : 0)
            } else {
                plainLabel
                    .lineLimit(1)
                    .truncationMode(.tail)
            }
        }
        .frame(maxWidth: .infinity, minHeight: 22, maxHeight: 22, alignment: .leading)
        .background(
            plainLabel
                .fixedSize(horizontal: true, vertical: false)
                .hidden()
                .background(
                    GeometryReader { proxy in
                        Color.clear.preference(key: LiveStatusWidthKey.self, value: proxy.size.width)
                    }
                )
        )
        .onPreferenceChange(LiveStatusWidthKey.self) { width in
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
                    stops: scrolling
                        ? [
                            .init(color: .clear, location: 0),
                            .init(color: .black, location: 0.06),
                            .init(color: .black, location: 0.92),
                            .init(color: .clear, location: 1)
                        ]
                        : [
                            .init(color: .black, location: 0),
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
            marqueeArmed = false
            guard shouldScroll else { return }
            try? await Task.sleep(for: .milliseconds(1400))
            guard !Task.isCancelled else { return }
            marqueeArmed = true
            let duration = min(22, max(6.0, Double(textWidth + gap) / 34.0))
            let scrollAnimation: Animation? = reduceMotion ? nil : .linear(duration: duration).repeatForever(autoreverses: false)
            withAnimation(scrollAnimation) {
                scrolling = true
            }
        }
    }

    private var plainLabel: some View {
        Text(verbatim: text)
            .font(.subheadline)
            .foregroundStyle(baseColor)
    }
}

private struct LiveExecutionDetailDrawer: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let rows: [LiveStepRow]

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(rows) { step in
                let headline = if let target = step.target, !target.isEmpty {
                    "\(step.title) · \(target)"
                } else {
                    step.title
                }
                stepRow(
                    title: headline,
                    isMilestone: step.kind == "milestone",
                    count: step.count,
                    meta: step.meta,
                    isRunning: step.status == "running",
                    isFailed: step.status == "error"
                )
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: mobileTheme.corner(12), style: .continuous))
        .padding(.leading, 32)
        .accessibilityIdentifier("assistant-live-details")
    }

    private func stepRow(title: String, isMilestone: Bool, count: Int, meta: String?, isRunning: Bool, isFailed: Bool) -> some View {
        let iconName: String = if isFailed {
            "exclamationmark.circle.fill"
        } else if isMilestone {
            isRunning ? "sparkles" : "sparkle"
        } else {
            isRunning ? "circle.dotted" : "checkmark.circle.fill"
        }
        let iconColor: Color = if isFailed {
            mobileTheme.danger
        } else if isRunning {
            mobileTheme.action
        } else if isMilestone {
            mobileTheme.tertiary
        } else {
            mobileTheme.success
        }
        return HStack(spacing: 7) {
            Image(systemName: iconName)
                .font(.caption2)
                .foregroundStyle(iconColor)
                .frame(width: 14)
            Text(verbatim: title)
                .font(.caption)
                .foregroundStyle(isRunning ? mobileTheme.foreground : mobileTheme.secondary)
                .lineLimit(1)
                .truncationMode(.tail)
                .frame(maxWidth: .infinity, alignment: .leading)
            if count > 1 {
                Text(verbatim: "×\(count)")
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(mobileTheme.secondary)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 1)
                    .background(mobileTheme.input, in: Capsule())
            }
            if let meta, !meta.isEmpty {
                Text(verbatim: meta)
                    .font(.caption2)
                    .foregroundStyle(isFailed ? mobileTheme.danger : mobileTheme.tertiary)
                    .lineLimit(1)
            }
        }
    }
}
