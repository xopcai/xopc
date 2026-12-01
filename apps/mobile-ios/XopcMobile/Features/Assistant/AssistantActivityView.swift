import SwiftUI

struct AssistantActivityView: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.locale) private var locale
    var connected = true
    var ambientStatus: PersonalAmbientStatus?

    private var animateDots: Bool {
        connected && !reduceMotion && scenePhase == .active
    }

    var body: some View {
        HStack(spacing: 8) {
            HStack(spacing: 6) {
                ForEach(0 ..< 3, id: \.self) { index in
                    WaitingReplyDot(index: index, animate: animateDots)
                }
            }
            if let ambientStatus {
                HStack(spacing: 5) {
                    Text(verbatim: ambientStatus.emoji)
                        .accessibilityHidden(true)
                    Text(LocalizedStringKey(ambientStatus.labelKey))
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                .transition(.opacity)
            }
        }
        .padding(.horizontal, ambientStatus == nil ? 12 : 14)
        .frame(minWidth: 72, minHeight: 44)
        .background(Color.secondary.opacity(0.1), in: .capsule)
        .animation(MobileMotion.animation(MobileMotion.emphasisDuration, reduceMotion: reduceMotion), value: ambientStatus)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(ambientStatus.map { AppLocalization.string($0.labelKey, locale: locale) }
            ?? AppLocalization.string("助手正在处理", locale: locale))
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityIdentifier("assistant-waiting")
    }
}

struct AssistantStagesView: View {
    let progress: AssistantRunProgress
    let answerStarted: Bool
    let paused: Bool
    var connected = true
    var onOpenExecution: (() -> Void)?
    @State private var expanded = false

    private var status: String? {
        paused ? "suspended" : progress.terminalStatus
    }

    private var stages: [ExecutionActivityItem] {
        progress.visibleStages(answerStarted: answerStarted)
    }

    private var statusLabel: LocalizedStringKey {
        switch status {
        case "error": "助手执行失败，请重试。"
        case "suspended": "等待你的操作，完成确认或补充信息后继续。"
        default: "执行已中断，已完成的操作会保留。"
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if stages.count > 3 {
                Button {
                    expanded.toggle()
                } label: {
                    if expanded {
                        Text("收起较早进展")
                    } else {
                        Text("展开前 \(stages.count - 3) 条进展")
                    }
                }
                .font(.subheadline)
                .frame(minHeight: 44)
                .accessibilityIdentifier("assistant-stages-toggle")
            }
            ForEach(expanded ? stages : Array(stages.suffix(3))) { stage in
                Text(verbatim: stage.title)
                    .font(.subheadline).foregroundStyle(.secondary).lineLimit(2)
                    .accessibilityIdentifier("assistant-stage-\(stage.id)")
            }
            if status != nil {
                Text(statusLabel).font(.subheadline)
                    .foregroundStyle(status == "error" ? Color.red : Color.secondary)
                    .accessibilityIdentifier("assistant-stages-status")
            } else {
                AgentLiveStatusCapsule(progress: progress, connected: connected, onOpenExecution: onOpenExecution)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityIdentifier("assistant-stages")
    }
}

private struct AgentLiveStatusCapsule: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.locale) private var locale
    let progress: AssistantRunProgress
    let connected: Bool
    let onOpenExecution: (() -> Void)?

    private var animateDots: Bool {
        connected && !reduceMotion && scenePhase == .active
    }

    private var statusText: String {
        let base = AppLocalization.string(progress.agentStatusKey, locale: locale)
        guard progress.completedToolCount > 0 else { return base }
        let format = AppLocalization.string("已完成 %lld 步", locale: locale)
        let countText = String(format: format, locale: locale, Int64(progress.completedToolCount))
        return "\(base) · \(countText)"
    }

    var body: some View {
        Group {
            if let onOpenExecution {
                Button(action: onOpenExecution) {
                    capsuleContent(showChevron: true)
                }
                .buttonStyle(.plain)
            } else {
                capsuleContent(showChevron: false)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(statusText)
        .accessibilityHint(onOpenExecution != nil ? AppLocalization.string("查看执行过程", locale: locale) : "")
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityIdentifier("assistant-waiting")
    }

    private func capsuleContent(showChevron: Bool) -> some View {
        HStack(spacing: 8) {
            HStack(spacing: 5) {
                ForEach(0 ..< 3, id: \.self) { index in
                    WaitingReplyDot(index: index, animate: animateDots, size: 6)
                }
            }
            Text(verbatim: statusText)
                .font(.footnote.weight(.medium))
                .foregroundStyle(.secondary)
                .lineLimit(1)
            if showChevron {
                Image(systemName: "chevron.right")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(.tertiary)
                    .accessibilityHidden(true)
            }
        }
        .padding(.horizontal, 14)
        .frame(minHeight: 44)
        .background(Color.secondary.opacity(0.1), in: .capsule)
        .contentShape(.capsule)
    }
}

private struct WaitingReplyDot: View {
    let index: Int
    let animate: Bool
    var size: CGFloat = 7
    @State private var lifted = false

    var body: some View {
        Circle().fill(.secondary)
            .frame(width: size, height: size)
            .opacity(animate && lifted ? 0.85 : 0.4)
            .scaleEffect(animate && lifted ? 1.08 : 0.92)
            .offset(y: animate && lifted ? -3 : 0)
            .animation(animate ? .easeInOut(duration: 0.6).repeatForever(autoreverses: true)
                .delay(Double(index) * 0.15) : nil, value: lifted)
            .onChange(of: animate, initial: true) { lifted = animate }
            .accessibilityHidden(true)
    }
}

struct ExecutionActivityPresentation: Identifiable {
    let id = UUID()
    let conversationID: String?
    let runID: String?
    let items: [ExecutionActivityItem]
}

struct AssistantExecutionSheet: View {
    let presentation: ExecutionActivityPresentation
    let configuration: GatewayConfiguration
    let assistantState: AssistantState
    let onDismiss: () -> Void

    var body: some View {
        NavigationStack {
            Group {
                if let conversationID = presentation.conversationID, let runID = presentation.runID {
                    ExecutionProcessView(
                        configuration: configuration,
                        conversationID: conversationID,
                        turnID: runID,
                        assistantState: assistantState
                    )
                } else {
                    List(presentation.items) { item in
                        Label {
                            Text(item.title)
                        } icon: {
                            Image(systemName: symbol(for: item.status))
                                .foregroundStyle(color(for: item.status))
                        }
                    }
                    .navigationTitle("执行步骤")
                }
            }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("完成", action: onDismiss)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .mobileSheetPreset(.immersive)
        .presentationContentInteraction(.scrolls)
    }

    private func symbol(for status: String) -> String {
        switch status {
        case "done": "checkmark.circle.fill"
        case "error": "xmark.circle.fill"
        default: "circle.dotted"
        }
    }

    private func color(for status: String) -> Color {
        switch status {
        case "done": .green
        case "error": .red
        default: .blue
        }
    }
}
