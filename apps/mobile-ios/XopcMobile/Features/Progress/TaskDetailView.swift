import SwiftUI

struct TaskConversationView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let configuration: GatewayConfiguration
    let taskID: String
    var returnLabel: LocalizedStringKey?
    var opensDetails = false
    var onOpenTaskChat: ((String) -> Void)?

    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @Environment(RealtimeVoiceCall.self) private var voiceCall
    @State private var detail: TaskDetailEnvelope?
    @State private var conversation: ConversationSelection?
    @State private var nestedTaskID: String?
    @State private var error: String?
    @State private var showingDetails = false
    @State private var showingConversation = false
    @State private var confirmsCancelInChat = false
    @State private var confirmsCancelInDetails = false
    @State private var optionsRevision = 0
    @State private var searchRevision = 0
    @State private var readAloudOwner = UUID()
    @State private var editingTask: TaskRecord?
    @State private var projectName: String?
    @State private var actionBusy = false
    @State private var taskComposerFocused = false
    @State private var runningDotPulse = false
    @Environment(\.locale) private var locale
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        if opensDetails {
            taskDetailsPage
        } else {
            conversationBody
        }
    }

    private var taskDetailsPage: some View {
        detailsContent
            .mobilePageTitle(Text("任务详情"))
            .task(id: taskID) { await refresh() }
            .navigationDestination(isPresented: $showingConversation) {
                TaskConversationView(configuration: configuration, taskID: taskID, opensDetails: false)
            }
    }

    private var detailsContent: some View {
        VStack(spacing: 0) {
            if let detail {
                TaskDetailOverview(configuration: configuration, detail: detail, projectName: projectName)
                taskActions(detail)
            } else if let error {
                ContentUnavailableView {
                    Label("无法读取任务", systemImage: "exclamationmark.triangle")
                } description: { Text(error) } actions: {
                    Button("重试") { Task { await refresh() } }
                }
            } else {
                ProgressListSkeleton()
            }
        }
        .sheet(item: $editingTask, onDismiss: { Task { await refresh() } }) { task in
            TaskEditorView(configuration: configuration, task: task)
                .mobileSheetPreset(.large)
        }
        .confirmationDialog("取消任务？", isPresented: $confirmsCancelInDetails, titleVisibility: .visible) {
            if let task = detail?.task {
                Button("取消任务", role: .destructive) { Task { await runCancel(task) } }
            }
            Button("保留任务", role: .cancel) {}
        } message: {
            Text("结束此任务，不标记为完成。之后可以重新打开。")
        }
    }

    private var taskStatusLower: String {
        detail?.displayStatus.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
    }

    private var taskNeedsAttention: Bool {
        ["waiting_user", "failed"].contains(taskStatusLower)
    }

    private var taskIsActive: Bool {
        ["queued", "running"].contains(taskStatusLower)
    }

    private var isChineseLocale: Bool {
        locale.language.languageCode?.identifier == "zh"
    }

    private var localizedTaskStatus: String? {
        ChatHeaderPresentation.localizedTaskStatus(
            detail?.displayStatus,
            isZh: isChineseLocale
        )
    }

    private var statusAccentColor: Color {
        switch taskStatusLower {
        case "failed": mobileTheme.danger
        case "waiting_user": mobileTheme.onAttention
        case "completed": mobileTheme.success
        case "running", "queued": mobileTheme.action
        default: mobileTheme.secondary
        }
    }

    private var hasActionableTray: Bool {
        detail != nil && ["running", "queued", "waiting_user", "failed", "completed"].contains(taskStatusLower)
    }

    private var trimmedPresentationReason: String? {
        let trimmed = detail?.presentation?.reason?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return trimmed.isEmpty ? nil : trimmed
    }

    private var conversationBody: some View {
        VStack(spacing: 0) {
            taskHeader
            if let conversation {
                AssistantView(
                    configuration: configuration, isActive: true, realtimeVoiceCall: voiceCall,
                    conversation: conversation, assistantRecord: nil,
                    onStartConversation: { _ in }, onStartScopedConversation: { _, _, _ in },
                    onConversationUpdated: { self.conversation = $0 },
                    onOpenSettings: { optionsRevision += 1 },
                    onInputFocusChanged: { taskComposerFocused = $0 },
                    showsFloatingHeader: false, sessionActionsRequest: optionsRevision, messageSearchRequest: searchRevision,
                    externalReadAloudOwner: readAloudOwner
                ) { composer in
                    taskComposerDock(composer)
                }
            } else if let error {
                ContentUnavailableView {
                    Label("无法读取任务", systemImage: "exclamationmark.triangle")
                } description: { Text(error) } actions: {
                    Button("重试") { Task { await load() } }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                VStack(spacing: 20) {
                    ForEach(0 ..< 4) { _ in
                        RoundedRectangle(cornerRadius: 8).fill(.quaternary).frame(height: 64)
                    }
                    Spacer()
                }.padding(.horizontal, 20).padding(.top, 24).redacted(reason: .placeholder)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .background(mobileTheme.canvas.ignoresSafeArea())
        .environment(\.openURL, OpenURLAction { url in
            if case let .route("tasks", id) = ChatMessageLink.resolve(url.absoluteString) {
                if id != taskID {
                    if let onOpenTaskChat {
                        onOpenTaskChat(id)
                    } else {
                        nestedTaskID = id
                    }
                }
            } else {
                openURL(url)
            }
            return .handled
        })
        .navigationDestination(item: $nestedTaskID) { id in
            TaskConversationView(configuration: configuration, taskID: id)
        }
        .navigationTitle(Text("任务对话"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(.hidden, for: .navigationBar)
        .toolbar {
            ToolbarItem(placement: .principal) {
                Color.clear.frame(width: 1, height: 1).accessibilityHidden(true)
            }
            .mobileTransparentToolbarItem()
        }
        .mobileTransparentHeaderScrollEdge()
        .toolbar(returnLabel == nil ? .visible : .hidden, for: .navigationBar)
        .task(id: taskID) { await load() }
        .task(id: conversation?.id) {
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(8)) } catch { return }
                guard editingTask == nil else { continue }
                await refresh()
            }
        }
        .sheet(isPresented: $showingDetails) {
            NavigationStack {
                detailsContent
                    .navigationTitle("任务详情")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button("关闭") { showingDetails = false }.accessibilityIdentifier("task-chat-details-close")
                        }
                    }
            }
            .mobileSheetPreset(.large)
        }
        .confirmationDialog("取消任务？", isPresented: $confirmsCancelInChat, titleVisibility: .visible) {
            if let task = detail?.task {
                Button("取消任务", role: .destructive) { Task { await runCancel(task) } }
            }
            Button("保留任务", role: .cancel) {}
        } message: {
            Text("结束此任务，不标记为完成。之后可以重新打开。")
        }
        .alert("操作失败", isPresented: Binding(get: { conversation != nil && error != nil }, set: {
            if !$0 {
                error = nil
            }
        })) { Button("好", role: .cancel) { error = nil } } message: { Text(error ?? "") }
    }
}

extension TaskConversationView {
    private func canCancel(_ detail: TaskDetailEnvelope) -> Bool {
        let allowed = detail.allowedCommands ?? []
        if allowed.contains("cancel") {
            return true
        }
        return allowed.isEmpty && ["queued", "running", "waiting_user", "failed"].contains(taskStatusLower)
    }

    private func canReopen(_ detail: TaskDetailEnvelope) -> Bool {
        let allowed = detail.allowedCommands ?? []
        if allowed.contains("reopen") {
            return true
        }
        return allowed.isEmpty && detail.isClosed
    }

    private func canComplete(_ detail: TaskDetailEnvelope) -> Bool {
        (detail.allowedCommands ?? []).contains("complete") && !detail.isClosed
    }

    private func taskComposerDock(_ composer: AssistantComposer) -> some View {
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

            Text(verbatim: liveLabel)
                .font(.caption.weight(.medium))
                .foregroundStyle(mobileTheme.actionFg)
                .lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading)

            Button {
                Task { await runCancel(detail.task) }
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
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(mobileTheme.accentSoft, in: RoundedRectangle(cornerRadius: mobileTheme.corner(14), style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("task-action-tray-running")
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
                if let pausedWaitID = detail.pausedWaitID, allowed.isEmpty || allowed.contains("resolve_wait") {
                    trayPrimaryButton(
                        title: "继续执行",
                        systemImage: "play.fill",
                        foreground: mobileTheme.onAction,
                        background: mobileTheme.onAttention,
                        accessibilityID: "task-tray-continue"
                    ) {
                        Task { await runResolveWait(detail.task, waitID: pausedWaitID) }
                    }
                } else if allowed.contains("resume") {
                    trayPrimaryButton(
                        title: "继续执行",
                        systemImage: "play.fill",
                        foreground: mobileTheme.onAction,
                        background: mobileTheme.onAttention,
                        accessibilityID: "task-tray-continue"
                    ) {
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

                Spacer(minLength: 4)

                Button {
                    showingDetails = true
                } label: {
                    Text("查看详情")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(mobileTheme.onAttention)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(mobileTheme.card.opacity(0.85), in: Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("task-tray-details")
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
        .background(mobileTheme.attention, in: RoundedRectangle(cornerRadius: mobileTheme.corner(14), style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("task-action-tray-waiting")
    }

    private func failedActionTray(_ detail: TaskDetailEnvelope) -> some View {
        let reason = trimmedPresentationReason ?? detail.activeWaitReason ?? AppLocalization.resolve("执行失败")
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

            trayPrimaryButton(
                title: "断点续跑",
                systemImage: "arrow.clockwise",
                foreground: mobileTheme.onAction,
                background: mobileTheme.danger,
                accessibilityID: "task-tray-resume"
            ) {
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

            Button {
                showingDetails = true
            } label: {
                Text("查看详情")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.success)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(mobileTheme.card, in: Capsule())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("task-tray-details")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(mobileTheme.successSoft, in: RoundedRectangle(cornerRadius: mobileTheme.corner(14), style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("task-action-tray-completed")
    }

    private func trayPrimaryButton(
        title: LocalizedStringKey,
        systemImage: String,
        foreground: Color,
        background: Color,
        accessibilityID: String,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            HStack(spacing: 4) {
                if actionBusy {
                    ProgressView()
                        .controlSize(.mini)
                        .tint(foreground)
                } else {
                    Image(systemName: systemImage)
                        .font(.caption2.weight(.semibold))
                }
                Text(title)
                    .font(.caption.weight(.semibold))
                    .lineLimit(1)
            }
            .foregroundStyle(foreground)
            .padding(.horizontal, 11)
            .padding(.vertical, 5)
            .background(background, in: Capsule())
        }
        .buttonStyle(.plain)
        .disabled(actionBusy)
        .accessibilityIdentifier(accessibilityID)
    }

    private var taskHeader: some View {
        let trimmedProject = projectName?.trimmingCharacters(in: .whitespacesAndNewlines)
        let projectLabel = (trimmedProject?.isEmpty == false) ? trimmedProject : nil
        return VStack(spacing: 0) {
            HStack(spacing: 6) {
                if let returnLabel {
                    Button { dismiss() } label: {
                        Image(systemName: "chevron.backward").font(.title3).frame(width: 44, height: 44)
                            .contentShape(Circle())
                    }
                    .buttonStyle(MobilePressStyle(radius: 22, restingBackground: .clear))
                    .accessibilityLabel(Text(returnLabel)).accessibilityIdentifier("task-chat-close")
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(detail?.task.title ?? AppLocalization.resolve("任务对话"))
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(mobileTheme.foreground)
                        .lineLimit(1)
                    if localizedTaskStatus != nil || projectLabel != nil {
                        HStack(spacing: 5) {
                            if let status = localizedTaskStatus {
                                Circle()
                                    .fill(statusAccentColor)
                                    .frame(width: 6, height: 6)
                                    .accessibilityHidden(true)
                                Text(verbatim: status)
                                    .font(.caption.weight(.medium))
                                    .foregroundStyle(statusAccentColor)
                                    .lineLimit(1)
                            }
                            if let projectLabel {
                                if localizedTaskStatus != nil {
                                    Text(verbatim: "·")
                                        .font(.caption)
                                        .foregroundStyle(mobileTheme.secondary)
                                        .accessibilityHidden(true)
                                }
                                Text(verbatim: projectLabel)
                                    .font(.caption)
                                    .foregroundStyle(mobileTheme.secondary)
                                    .lineLimit(1)
                            }
                        }
                    }
                }
                .padding(.horizontal, 6)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)

                ChatContinuousReadButton(readAloud: ChatReadAloud.shared, owner: readAloudOwner)

                Button { showingDetails = true } label: {
                    Image(systemName: "info.circle").font(.title3).frame(width: 44, height: 44)
                        .contentShape(Circle())
                }
                .buttonStyle(MobilePressStyle(radius: 22, restingBackground: .clear))
                .accessibilityLabel("任务详情")
                .accessibilityIdentifier("task-chat-details-tip")

                Menu {
                    Button("搜索消息") { searchRevision += 1 }
                    Button("会话选项") { optionsRevision += 1 }
                    if let detail {
                        if canComplete(detail) {
                            Divider()
                            Button("标记完成") {
                                Task { await runCommand(detail.task, command: "complete") }
                            }
                            .accessibilityIdentifier("task-menu-complete")
                        }
                        if canCancel(detail) {
                            if !canComplete(detail) { Divider() }
                            Button("取消任务", role: .destructive) {
                                confirmsCancelInChat = true
                            }
                            .accessibilityIdentifier("task-menu-cancel")
                        } else if canReopen(detail) {
                            Divider()
                            Button("重新打开") {
                                Task { await runCommand(detail.task, command: "reopen") }
                            }
                            .accessibilityIdentifier("task-menu-reopen")
                        }
                    }
                } label: {
                    Image(systemName: "ellipsis.circle").font(.title3).frame(width: 44, height: 44)
                        .contentShape(Circle())
                }
                .accessibilityLabel("更多").accessibilityIdentifier("task-chat-menu")
            }
            .buttonStyle(.plain)
            .foregroundStyle(mobileTheme.foreground)
            .padding(.horizontal, 12)
            .padding(.top, 4)
            .padding(.bottom, 8)
            Rectangle()
                .fill(mobileTheme.border)
                .frame(height: 0.5)
                .accessibilityHidden(true)
        }
        .background(mobileTheme.canvas.ignoresSafeArea(edges: .top))
    }

    private func taskActions(_ detail: TaskDetailEnvelope) -> some View {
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
        .padding(10)
        .background(mobileTheme.panel, in: Capsule())
        .padding(.horizontal, 16)
        .padding(.top, 8)
        .padding(.bottom, 10)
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
        let fg: Color = destructive ? mobileTheme.danger : (emphasized ? mobileTheme.action : mobileTheme.foreground)
        let bg: Color = destructive ? mobileTheme.dangerSoft : (emphasized ? mobileTheme.accentSoft : mobileTheme.card)
        return Button(action: action) {
            Image(systemName: systemImage)
                .font(.body.weight(.medium))
                .foregroundStyle(fg)
                .frame(width: 48, height: 48)
                .background(bg, in: Circle())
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

    private struct PrimaryTaskAction {
        let title: LocalizedStringKey
        let systemImage: String
        let accessibilityID: String
        let action: () -> Void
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

    @MainActor private func runCommand(_ task: TaskRecord, command: String, agentID: String? = nil,
                                       waitID: String? = nil) async
    {
        guard !actionBusy else { return }
        actionBusy = true
        defer { actionBusy = false }
        do {
            try await GatewayClient(configuration: configuration).commandTask(
                task, command: command, agentID: agentID, waitID: waitID
            )
            await refresh()
        } catch {
            self.error = error.localizedDescription
        }
    }

    @MainActor private func runResume(_ task: TaskRecord) async {
        guard !actionBusy else { return }
        actionBusy = true
        defer { actionBusy = false }
        do {
            try await GatewayClient(configuration: configuration).resumeTask(id: task.id)
            await refresh()
        } catch {
            self.error = error.localizedDescription
        }
    }

    @MainActor private func runCancel(_ task: TaskRecord) async {
        guard !actionBusy else { return }
        actionBusy = true
        defer { actionBusy = false }
        do {
            try await GatewayClient(configuration: configuration).cancelTask(id: task.id)
            await refresh()
        } catch {
            self.error = error.localizedDescription
        }
    }

    @MainActor private func runResolveWait(_ task: TaskRecord, waitID: String, decision: String? = nil, note: String? = nil) async {
        guard !actionBusy else { return }
        actionBusy = true
        defer { actionBusy = false }
        do {
            try await GatewayClient(configuration: configuration).resolveTaskWait(
                taskID: task.id, waitID: waitID, decision: decision, note: note
            )
            await refresh()
        } catch {
            self.error = error.localizedDescription
        }
    }

    @MainActor private func refresh() async {
        do {
            let fetched = try await GatewayClient(configuration: configuration).fetchTask(id: taskID)
            detail = fetched
            await loadProjectNameIfNeeded(fetched.task.projectId)
        } catch is CancellationError {} catch { self.error = error.localizedDescription }
    }

    @MainActor private func load() async {
        do {
            let client = GatewayClient(configuration: configuration)
            let detail = try await client.fetchTask(id: taskID)
            self.detail = detail
            await loadProjectNameIfNeeded(detail.task.projectId)
            let id = try await client.ensureTaskConversation(taskID: taskID)
            try Task.checkCancellation()
            conversation = .existing(id: id, title: detail.task.title, agentId: detail.task.delegateAgentId ?? "main", taskID: taskID)
            error = nil
        } catch is CancellationError {} catch { self.error = error.localizedDescription }
    }

    @MainActor private func loadProjectNameIfNeeded(_ projectID: String?) async {
        guard let projectID, !projectID.isEmpty, projectName == nil else { return }
        if let projects = try? await GatewayClient(configuration: configuration).fetchProjects().items,
           let matched = projects.first(where: { $0.id == projectID })
        {
            projectName = matched.name
        }
    }
}
