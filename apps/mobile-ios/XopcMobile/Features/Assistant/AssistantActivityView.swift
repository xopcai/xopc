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
    var onStop: (() -> Void)? = nil

    @State private var displayedText = ""
    @State private var displayedToken = 0
    @State private var lastSwitchAt: Date = .distantPast
    @State private var hasShownServerStatus = false
    @State private var carouselIndex = 0

    private let minDwellSeconds: TimeInterval = 0.65
    private let carouselIntervalSeconds: TimeInterval = 3.2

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

    var body: some View {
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
            if isActivelyRunning, let onStop {
                Button(action: onStop) {
                    if isStopping {
                        ProgressView()
                            .controlSize(.mini)
                            .frame(minWidth: 36, minHeight: 28)
                    } else {
                        Text(AppLocalization.string("停止", locale: locale))
                            .font(.caption.weight(.medium))
                            .foregroundStyle(mobileTheme.secondary)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 5)
                            .background(mobileTheme.panel, in: Capsule())
                    }
                }
                .buttonStyle(.plain)
                .disabled(isStopping)
                .accessibilityLabel(AppLocalization.string(isStopping ? "正在停止" : "停止", locale: locale))
                .accessibilityIdentifier("assistant-live-stop")
            }
        }
        .padding(.vertical, 6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: isActivelyRunning && onStop != nil ? .contain : .ignore)
        .accessibilityLabel(displayedText.isEmpty ? targetPrimaryLine : displayedText)
        .accessibilityIdentifier(isAssistantConversation ? "assistant-waiting" : "assistant-stages")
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
        guard !trimmed.isEmpty, trimmed != displayedText else {
            if markServerStatus {
                hasShownServerStatus = true
            }
            return
        }
        if !immediate {
            let elapsed = Date().timeIntervalSince(lastSwitchAt)
            if elapsed < minDwellSeconds {
                let remaining = minDwellSeconds - elapsed
                try? await Task.sleep(for: .seconds(remaining))
                guard !Task.isCancelled else { return }
            }
        }
        guard trimmed != displayedText else { return }
        if markServerStatus {
            hasShownServerStatus = true
            lastSwitchAt = Date()
        } else if hasShownServerStatus {
            lastSwitchAt = Date()
        }
        let transitionAnimation = MobileMotion.animation(MobileMotion.standardDuration, reduceMotion: reduceMotion)
        withAnimation(transitionAnimation) {
            displayedText = trimmed
            displayedToken += 1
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
                shimmerActive: shimmerActive,
                marqueeActive: marqueeActive,
                baseColor: baseColor,
                highlightColor: highlightColor,
                reduceMotion: reduceMotion
            )
            .id(token)
            .transition(
                reduceMotion
                    ? .opacity
                    : .asymmetric(
                        insertion: .offset(y: 8).combined(with: .opacity),
                        removal: .offset(y: -8).combined(with: .opacity)
                    )
            )
        }
        .frame(maxWidth: .infinity, minHeight: 22, alignment: .leading)
        .clipped()
    }
}

private struct LiveStatusMarqueeLine: View {
    let text: String
    let shimmerActive: Bool
    let marqueeActive: Bool
    let baseColor: Color
    let highlightColor: Color
    let reduceMotion: Bool

    @State private var containerWidth: CGFloat = 0
    @State private var textWidth: CGFloat = 0
    @State private var scrolling = false
    @State private var shimmerPhase: CGFloat = -0.7

    private let gap: CGFloat = 32

    private var overflows: Bool {
        containerWidth > 0 && textWidth > containerWidth + 1
    }

    private var shouldScroll: Bool {
        marqueeActive && overflows && !reduceMotion
    }

    var body: some View {
        ZStack(alignment: .leading) {
            if shouldScroll {
                HStack(spacing: gap) {
                    shimmeringText
                    shimmeringText
                        .accessibilityHidden(true)
                }
                .fixedSize(horizontal: true, vertical: false)
                .offset(x: scrolling ? -(textWidth + gap) : 0)
            } else {
                shimmeringText
                    .lineLimit(1)
                    .truncationMode(.tail)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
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
                    stops: [
                        .init(color: .clear, location: 0),
                        .init(color: .black, location: 0.06),
                        .init(color: .black, location: 0.92),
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
            try? await Task.sleep(for: .milliseconds(1200))
            guard !Task.isCancelled else { return }
            let duration = min(20, max(5.5, Double(textWidth + gap) / 36.0))
            withAnimation(reduceMotion ? nil : .linear(duration: duration).repeatForever(autoreverses: false)) {
                scrolling = true
            }
        }
        .task(id: "\(shimmerActive)|\(reduceMotion)") {
            shimmerPhase = -0.7
            guard shimmerActive, !reduceMotion else { return }
            withAnimation(reduceMotion ? nil : .linear(duration: 2.0).repeatForever(autoreverses: false)) {
                shimmerPhase = 1.7
            }
        }
    }

    @ViewBuilder
    private var shimmeringText: some View {
        if shimmerActive, !reduceMotion {
            plainLabel
                .overlay {
                    GeometryReader { proxy in
                        let width = max(proxy.size.width, 60)
                        let band = max(width * 0.42, 48)
                        LinearGradient(
                            stops: [
                                .init(color: .clear, location: 0),
                                .init(color: highlightColor.opacity(0.68), location: 0.5),
                                .init(color: .clear, location: 1)
                            ],
                            startPoint: .leading,
                            endPoint: .trailing
                        )
                        .frame(width: band)
                        .offset(x: shimmerPhase * width - band * 0.5)
                    }
                    .allowsHitTesting(false)
                }
                .mask(plainLabel)
        } else {
            plainLabel
        }
    }

    private var plainLabel: some View {
        Text(verbatim: text)
            .font(.subheadline)
            .foregroundStyle(baseColor)
    }
}
