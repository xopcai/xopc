import SwiftUI

private struct TrayPrimaryButtonConfig {
    let title: LocalizedStringKey
    let systemImage: String
    let foreground: Color
    let background: Color
    let accessibilityID: String
}

private struct PrimaryTaskAction {
    let title: LocalizedStringKey
    let systemImage: String
    let accessibilityID: String
    let action: () -> Void
}

extension TaskConversationView {
    func canCancel(_ detail: TaskDetailEnvelope) -> Bool {
        let allowed = detail.allowedCommands ?? []
        if allowed.contains("cancel") {
            return true
        }
        return allowed.isEmpty && ["queued", "running", "waiting_user", "failed"].contains(taskStatusLower)
    }

    func canReopen(_ detail: TaskDetailEnvelope) -> Bool {
        let allowed = detail.allowedCommands ?? []
        if allowed.contains("reopen") {
            return true
        }
        return allowed.isEmpty && detail.isClosed
    }

    func canComplete(_ detail: TaskDetailEnvelope) -> Bool {
        (detail.allowedCommands ?? []).contains("complete") && !detail.isClosed
    }

    func taskComposerDock(_ composer: AssistantComposer) -> some View {
        let showTray = hasActionableTray && (!taskComposerFocused || taskNeedsAttention)
        return ChatComposerContextDock(showsCollar: showTray, fullWidth: true) {
            if let detail, hasActionableTray {
                thumbZoneActionTray(detail)
            }
        } composer: {
            composer
        }
        .animation(MobileMotion.animation(MobileMotion.microDuration, reduceMotion: reduceMotion), value: showTray)
    }

    @ViewBuilder
    private func thumbZoneActionTray(_ detail: TaskDetailEnvelope) -> some View {
        switch taskStatusLower {
        case "running", "queued":
            runningActionTray(detail)
        case "waiting_user":
            waitingUserActionTray(detail)
        case "failed":
            failedActionTray(detail)
        case "completed":
            completedActionTray
        default:
            EmptyView()
        }
    }

    private func runningActionTray(_ detail: TaskDetailEnvelope) -> some View {
        let liveLabel = trimmedPresentationReason
            ?? localizedTaskStatus
            ?? AppLocalization.resolve(taskStatusLower == "queued" ? "排队中" : "进行中")
        return HStack(spacing: 8) {
            runningPulseDot
            Text(verbatim: liveLabel)
                .font(.caption.weight(.medium))
                .foregroundStyle(mobileTheme.actionFg)
                .lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading)
            runningStopButton(for: detail.task)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(mobileTheme.accentSoft, in: RoundedRectangle(cornerRadius: mobileTheme.corner(14), style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("task-action-tray-running")
    }

    private var runningPulseDot: some View {
        Circle()
            .fill(mobileTheme.action)
            .frame(width: 7, height: 7)
            .opacity(taskStatusLower == "running" && runningDotPulse && !reduceMotion ? 0.35 : 1)
            .animation(
                taskStatusLower == "running" && !reduceMotion
                    ? .easeInOut(duration: 1.0).repeatForever(autoreverses: true)
                    : nil,
                value: runningDotPulse
            )
            .onAppear {
                if taskStatusLower == "running", !reduceMotion {
                    runningDotPulse = true
                }
            }
            .accessibilityHidden(true)
    }

    private func runningStopButton(for task: TaskRecord) -> some View {
        Button {
            Task { await runCancel(task) }
        } label: {
            HStack(spacing: 4) {
                if actionBusy {
                    ProgressView()
                        .controlSize(.mini)
                        .tint(mobileTheme.actionFg)
                } else {
                    Image(systemName: "stop.fill")
                        .font(.caption2.weight(.semibold))
                }
                Text("停止")
                    .font(.caption.weight(.semibold))
            }
            .foregroundStyle(mobileTheme.actionFg)
            .padding(.horizontal, 10)
            .padding(.vertical, 5)
            .background(mobileTheme.card, in: Capsule())
        }
        .buttonStyle(.plain)
        .disabled(actionBusy)
        .accessibilityIdentifier("task-tray-stop")
    }

    private func waitingUserActionTray(_ detail: TaskDetailEnvelope) -> some View {
        let allowed = detail.allowedCommands ?? []
        let waitMessage = detail.activeWaitReason ?? AppLocalization.resolve("需要你处理")
        return VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top, spacing: 7) {
                Image(systemName: "exclamationmark.circle.fill")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.onAttention)
                    .padding(.top, 1)
                    .accessibilityHidden(true)
                Text(verbatim: waitMessage)
                    .font(.caption.weight(.medium))
                    .foregroundStyle(mobileTheme.onAttention)
                    .lineLimit(2)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }

            HStack(spacing: 8) {
                waitingUserLeadingControl(detail, allowed: allowed)
                Spacer(minLength: 4)
                trayDetailsButton(
                    foreground: mobileTheme.onAttention,
                    background: mobileTheme.card.opacity(0.85)
                )
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
        .background(mobileTheme.attention, in: RoundedRectangle(cornerRadius: mobileTheme.corner(14), style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("task-action-tray-waiting")
    }

    @ViewBuilder
    private func waitingUserLeadingControl(_ detail: TaskDetailEnvelope, allowed: [String]) -> some View {
        let continueConfig = TrayPrimaryButtonConfig(
            title: "继续执行",
            systemImage: "play.fill",
            foreground: mobileTheme.onAction,
            background: mobileTheme.onAttention,
            accessibilityID: "task-tray-continue"
        )
        if let pausedWaitID = detail.pausedWaitID, allowed.isEmpty || allowed.contains("resolve_wait") {
            trayPrimaryButton(continueConfig) {
                Task { await runResolveWait(detail.task, waitID: pausedWaitID) }
            }
        } else if allowed.contains("resume") {
            trayPrimaryButton(continueConfig) {
                Task { await runResume(detail.task) }
            }
        } else {
            let isUserInput = detail.activeWait?.kind == "user_input"
            Text(isUserInput
                ? (isChineseLocale ? "可直接在下方回复继续" : "Reply below to continue")
                : (isChineseLocale ? "点击查看详情处理" : "Open details to review"))
                .font(.caption2)
                .foregroundStyle(mobileTheme.onAttention.opacity(0.85))
                .lineLimit(1)
        }
    }

    private func trayDetailsButton(foreground: Color, background: Color) -> some View {
        Button {
            showingDetails = true
        } label: {
            Text("查看详情")
                .font(.caption.weight(.semibold))
                .foregroundStyle(foreground)
                .padding(.horizontal, 10)
                .padding(.vertical, 5)
                .background(background, in: Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("task-tray-details")
    }

    private func failedActionTray(_ detail: TaskDetailEnvelope) -> some View {
        let reason = trimmedPresentationReason ?? detail.activeWaitReason ?? AppLocalization.resolve("执行失败")
        let config = TrayPrimaryButtonConfig(
            title: "断点续跑",
            systemImage: "arrow.clockwise",
            foreground: mobileTheme.onAction,
            background: mobileTheme.danger,
            accessibilityID: "task-tray-resume"
        )
        return HStack(spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.caption.weight(.semibold))
                .foregroundStyle(mobileTheme.danger)
                .accessibilityHidden(true)

            Text(verbatim: reason)
                .font(.caption.weight(.medium))
                .foregroundStyle(mobileTheme.danger)
                .lineLimit(2)
                .frame(maxWidth: .infinity, alignment: .leading)

            trayPrimaryButton(config) {
                Task { await runResume(detail.task) }
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(mobileTheme.dangerSoft, in: RoundedRectangle(cornerRadius: mobileTheme.corner(14), style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("task-action-tray-failed")
    }

    private var completedActionTray: some View {
        HStack(spacing: 8) {
            Image(systemName: "checkmark.circle.fill")
                .font(.caption.weight(.semibold))
                .foregroundStyle(mobileTheme.success)
                .accessibilityHidden(true)

            Text("已完成")
                .font(.caption.weight(.semibold))
                .foregroundStyle(mobileTheme.success)
                .lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading)

            trayDetailsButton(foreground: mobileTheme.success, background: mobileTheme.card)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(mobileTheme.successSoft, in: RoundedRectangle(cornerRadius: mobileTheme.corner(14), style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("task-action-tray-completed")
    }

    private func trayPrimaryButton(
        _ config: TrayPrimaryButtonConfig,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            HStack(spacing: 4) {
                if actionBusy {
                    ProgressView()
                        .controlSize(.mini)
                        .tint(config.foreground)
                } else {
                    Image(systemName: config.systemImage)
                        .font(.caption2.weight(.semibold))
                }
                Text(config.title)
                    .font(.caption.weight(.semibold))
                    .lineLimit(1)
            }
            .foregroundStyle(config.foreground)
            .padding(.horizontal, 11)
            .padding(.vertical, 5)
            .background(config.background, in: Capsule())
        }
        .buttonStyle(.plain)
        .disabled(actionBusy)
        .accessibilityIdentifier(config.accessibilityID)
    }

    func taskActions(_ detail: TaskDetailEnvelope) -> some View {
        let allowed = detail.allowedCommands ?? []
        let primary = contextualPrimaryAction(detail, allowed: allowed)
        let showComplete = canComplete(detail) && primary.accessibilityID != "task-complete"
        let showCancel = canCancel(detail)
        let showReopen = canReopen(detail) && primary.accessibilityID != "task-primary-reopen"

        return HStack(spacing: 10) {
            primaryActionButton(primary)

            if opensDetails, primary.accessibilityID != "task-detail-open-chat" {
                dockIconButton(
                    systemImage: "bubble.left.and.bubble.right",
                    label: "任务对话",
                    accessibilityID: "task-detail-open-chat",
                    emphasized: true
                ) {
                    openTaskChat()
                }
            }

            if primary.accessibilityID != "task-chat-edit" {
                dockIconButton(
                    systemImage: "pencil",
                    label: "编辑任务",
                    accessibilityID: "task-chat-edit"
                ) {
                    editingTask = detail.task
                }
            }

            lifecycleDockControl(
                detail: detail,
                showComplete: showComplete,
                showCancel: showCancel,
                showReopen: showReopen
            )
        }
        .padding(10)
        .background(mobileTheme.panel, in: Capsule())
        .padding(.horizontal, 16)
        .padding(.top, 8)
        .padding(.bottom, 10)
    }

    @ViewBuilder
    private func lifecycleDockControl(
        detail: TaskDetailEnvelope,
        showComplete: Bool,
        showCancel: Bool,
        showReopen: Bool
    ) -> some View {
        if showComplete, showCancel {
            Menu {
                Button("标记完成", systemImage: "checkmark.circle") {
                    Task { await runCommand(detail.task, command: "complete") }
                }
                .accessibilityIdentifier("task-complete")
                Button("取消任务", systemImage: "xmark.circle", role: .destructive) {
                    confirmsCancelInDetails = true
                }
                .accessibilityIdentifier("task-cancel")
            } label: {
                Image(systemName: "ellipsis.circle")
                    .font(.body.weight(.medium))
                    .foregroundStyle(mobileTheme.foreground)
                    .frame(width: 48, height: 48)
                    .background(mobileTheme.card, in: Circle())
                    .contentShape(Circle())
            }
            .disabled(actionBusy)
            .accessibilityLabel("更多操作")
            .accessibilityIdentifier("task-detail-lifecycle-menu")
        } else if showCancel {
            dockIconButton(
                systemImage: "xmark.circle",
                label: "取消任务",
                accessibilityID: "task-cancel",
                destructive: true
            ) {
                confirmsCancelInDetails = true
            }
        } else if showComplete {
            dockIconButton(
                systemImage: "checkmark.circle",
                label: "标记完成",
                accessibilityID: "task-complete"
            ) {
                Task { await runCommand(detail.task, command: "complete") }
            }
        } else if showReopen {
            dockIconButton(
                systemImage: "arrow.counterclockwise",
                label: "重新打开",
                accessibilityID: "task-reopen"
            ) {
                Task { await runCommand(detail.task, command: "reopen") }
            }
        }
    }

    private func primaryActionButton(_ primary: PrimaryTaskAction) -> some View {
        Button {
            primary.action()
        } label: {
            HStack(spacing: 8) {
                if actionBusy {
                    ProgressView()
                        .controlSize(.small)
                        .tint(mobileTheme.onAction)
                } else {
                    Image(systemName: primary.systemImage)
                        .font(.subheadline.weight(.semibold))
                }
                Text(primary.title)
                    .font(.subheadline.weight(.semibold))
                    .lineLimit(1)
            }
            .foregroundStyle(mobileTheme.onAction)
            .frame(maxWidth: .infinity)
            .frame(height: 48)
            .background(mobileTheme.action, in: Capsule())
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .disabled(actionBusy)
        .opacity(actionBusy ? 0.72 : 1)
        .accessibilityIdentifier(primary.accessibilityID)
    }

    private func dockIconButton(
        systemImage: String,
        label: LocalizedStringKey,
        accessibilityID: String,
        emphasized: Bool = false,
        destructive: Bool = false,
        action: @escaping () -> Void
    ) -> some View {
        let foregroundColor: Color = destructive ? mobileTheme.danger : (emphasized ? mobileTheme.action : mobileTheme.foreground)
        let backgroundColor: Color = destructive ? mobileTheme.dangerSoft : (emphasized ? mobileTheme.accentSoft : mobileTheme.card)
        return Button(action: action) {
            Image(systemName: systemImage)
                .font(.body.weight(.medium))
                .foregroundStyle(foregroundColor)
                .frame(width: 48, height: 48)
                .background(backgroundColor, in: Circle())
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .disabled(actionBusy)
        .accessibilityLabel(Text(label))
        .accessibilityIdentifier(accessibilityID)
    }

    private func openTaskChat() {
        if let onOpenTaskChat {
            onOpenTaskChat(taskID)
        } else {
            showingConversation = true
        }
    }

    private func contextualPrimaryAction(_ detail: TaskDetailEnvelope, allowed: [String]) -> PrimaryTaskAction {
        if taskStatusLower == "failed" || allowed.contains("resume") {
            let label: LocalizedStringKey = taskStatusLower == "failed" ? "断点续跑" : "继续执行"
            return PrimaryTaskAction(title: label, systemImage: "play.fill", accessibilityID: "task-primary-resume") {
                Task { await runResume(detail.task) }
            }
        }
        if let pausedWaitID = detail.pausedWaitID, allowed.contains("resolve_wait") {
            return PrimaryTaskAction(title: "继续执行", systemImage: "play.fill", accessibilityID: "task-primary-resume") {
                Task { await runResolveWait(detail.task, waitID: pausedWaitID) }
            }
        }
        if let activeWait = detail.activeWait, allowed.contains("resolve_wait") {
            return PrimaryTaskAction(title: "确认继续", systemImage: "checkmark", accessibilityID: "task-primary-resolve-wait") {
                Task { await runResolveWait(detail.task, waitID: activeWait.id, decision: "approved") }
            }
        }
        let displayStatus = detail.displayStatus
        if opensDetails, ["running", "queued"].contains(displayStatus) {
            return PrimaryTaskAction(title: "查看执行对话", systemImage: "bubble.left.and.bubble.right.fill", accessibilityID: "task-detail-open-chat") {
                openTaskChat()
            }
        }
        if detail.isClosed, canReopen(detail) {
            return PrimaryTaskAction(title: "重新打开", systemImage: "arrow.counterclockwise", accessibilityID: "task-primary-reopen") {
                Task { await runCommand(detail.task, command: "reopen") }
            }
        }
        if allowed.contains("start"), let agentID = detail.conversation?.currentExecutorAgentId ?? detail.task.delegateAgentId, !agentID.isEmpty {
            return PrimaryTaskAction(title: "开始执行", systemImage: "play.fill", accessibilityID: "task-primary-start") {
                Task { await runCommand(detail.task, command: "start", agentID: agentID) }
            }
        }
        if opensDetails {
            return PrimaryTaskAction(title: "进入任务对话", systemImage: "bubble.left.and.bubble.right.fill", accessibilityID: "task-detail-open-chat") {
                openTaskChat()
            }
        }
        if canComplete(detail) {
            return PrimaryTaskAction(title: "标记完成", systemImage: "checkmark.circle", accessibilityID: "task-complete") {
                Task { await runCommand(detail.task, command: "complete") }
            }
        }
        return PrimaryTaskAction(title: "编辑任务", systemImage: "pencil", accessibilityID: "task-chat-edit") {
            editingTask = detail.task
        }
    }
}
