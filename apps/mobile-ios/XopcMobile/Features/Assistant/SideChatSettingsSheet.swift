import SwiftUI

struct SideChatSettingsSheet: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    @Bindable var store: SideChatStore
    let configuration: GatewayConfiguration
    let sideChatID: String
    let parentConversationID: String
    var quotaMode = false
    let onClose: () -> Void
    let onOpenSideChat: (String) -> Void
    let onPromoted: (String) -> Void

    @State private var showingAllManager = false
    @State private var showingDeleteConfirm = false
    @State private var showingPromoteDraftConfirm = false
    @State private var pendingDeleteID: String?
    @State private var isBusy = false
    @State private var now = Date()

    private let thinkingLevels = ["off", "minimal", "low", "medium", "high", "xhigh", "max"]

    private var isZh: Bool {
        locale.language.languageCode?.identifier == "zh"
    }

    private var item: SideChatView? {
        store.item(for: sideChatID)
    }

    private var activeList: [SideChatView] {
        store.activeItems
    }

    private var currentParentItems: [SideChatView] {
        activeList.filter { $0.parentConversationId == parentConversationID }
    }

    private var otherParentItems: [SideChatView] {
        activeList.filter { $0.parentConversationId != parentConversationID }
    }

    private var idleCount: Int {
        activeList.filter { !$0.isRunning && !$0.needsAttention }.count
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                if quotaMode || showingAllManager {
                    managerContent
                } else {
                    settingsContent
                }
            }
            .background(mobileTheme.panel)
            .navigationTitle(quotaMode || showingAllManager
                ? "\(isZh ? "全部临时对话" : "Temporary chats") (\(activeList.count)/\(store.limit))"
                : (isZh ? "侧边对话设置" : "Side chat settings"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if showingAllManager, !quotaMode {
                    ToolbarItem(placement: .topBarLeading) {
                        Button(isZh ? "返回" : "Back") { showingAllManager = false }
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    MobileCloseButton(accessibilityID: "side-chat-settings-close", action: onClose)
                }
            }
            .confirmationDialog(
                confirmDeleteTitle,
                isPresented: $showingDeleteConfirm,
                titleVisibility: .visible
            ) {
                Button(confirmDeleteActionTitle, role: .destructive) {
                    if let targetID = pendingDeleteID {
                        Task { await performDelete(targetID) }
                    }
                }
                Button(isZh ? "取消" : "Cancel", role: .cancel) { pendingDeleteID = nil }
            } message: {
                Text(confirmDeleteMessage)
            }
            .alert(
                isZh ? "保存已发送的内容？" : "Save sent messages?",
                isPresented: $showingPromoteDraftConfirm
            ) {
                Button(isZh ? "仍然保存" : "Save anyway") {
                    Task { await performPromote() }
                }
                Button(isZh ? "取消" : "Cancel", role: .cancel) {}
            } message: {
                Text(isZh ? "当前未发送草稿不会保存。你可以取消并先发送草稿。"
                    : "The current unsent draft will not be saved. Cancel if you want to send it first.")
            }
        }
        .mobileSheetPreset(.medium)
    }

    private var settingsContent: some View {
        VStack(spacing: 14) {
            if let item, store.endedByID[sideChatID] == nil {
                VStack(alignment: .leading, spacing: 10) {
                    HStack(spacing: 8) {
                        Text(isZh ? "临时" : "Temporary")
                            .font(.caption.weight(.medium))
                            .foregroundStyle(mobileTheme.action)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 3)
                            .background(mobileTheme.accentSoft, in: Capsule())
                        Text(SideChatPresentation.formattedRemaining(
                            SideChatPresentation.remainingSeconds(for: item, now: now, clockOffset: store.clockOffset),
                            locale: locale
                        ))
                        .font(.footnote)
                        .foregroundStyle(mobileTheme.secondary)
                        Spacer()
                    }
                    Text(isZh ? "连续 6 小时无对话后自动结束。重要内容可保存为正式对话或笔记。"
                        : "Ends after 6 hours of inactivity. Save as a regular chat or note to keep important content.")
                        .font(.caption)
                        .foregroundStyle(mobileTheme.secondary)
                    if !item.isRunning {
                        Button {
                            Task {
                                isBusy = true
                                defer { isBusy = false }
                                if await store.extend(id: sideChatID, using: configuration) {
                                    now = Date()
                                }
                            }
                        } label: {
                            Text(isZh ? "继续保留 6 小时" : "Keep for 6 more hours")
                                .font(.footnote.weight(.medium))
                                .foregroundStyle(mobileTheme.action)
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 9)
                                .background(mobileTheme.accentSoft, in: .rect(cornerRadius: 10))
                        }
                        .disabled(isBusy)
                    }
                }
                .padding(14)
                .background(mobileTheme.input, in: .rect(cornerRadius: 14))

                // Thinking Level picker
                VStack(spacing: 0) {
                    HStack {
                        Text(isZh ? "模型" : "Model")
                            .font(.subheadline)
                            .foregroundStyle(mobileTheme.foreground)
                        Spacer()
                        Text(shortModelName(item.config.modelRef))
                            .font(.subheadline)
                            .foregroundStyle(mobileTheme.secondary)
                            .lineLimit(1)
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 12)

                    Rectangle().fill(mobileTheme.border).frame(height: 0.5)

                    Menu {
                        ForEach(thinkingLevels, id: \.self) { level in
                            Button {
                                Task {
                                    await store.updateConfig(
                                        id: sideChatID,
                                        patch: SideChatConfigPatch(thinkingLevel: level),
                                        using: configuration
                                    )
                                }
                            } label: {
                                if level == item.config.thinkingLevel {
                                    Label(thinkingLabel(level), systemImage: "checkmark")
                                } else {
                                    Text(thinkingLabel(level))
                                }
                            }
                        }
                    } label: {
                        HStack {
                            Text(isZh ? "思考深度" : "Thinking")
                                .font(.subheadline)
                                .foregroundStyle(mobileTheme.foreground)
                            Spacer()
                            Text(thinkingLabel(item.config.thinkingLevel))
                                .font(.subheadline)
                                .foregroundStyle(mobileTheme.secondary)
                            Image(systemName: "chevron.up.chevron.down")
                                .font(.caption2)
                                .foregroundStyle(mobileTheme.secondary)
                        }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 12)
                    }
                }
                .background(mobileTheme.input, in: .rect(cornerRadius: 14))
            }

            // Save as formal chat & Manage all temporary chats
            VStack(spacing: 0) {
                if item != nil, store.endedByID[sideChatID] == nil {
                    let hasMessages = store.hasMessages(for: sideChatID)
                    let isPromoting = store.promotingIDs.contains(sideChatID)
                    let isPromoteBusy = store.isBusyForPromote(sideChatID)
                    let canSave = !isBusy && !isPromoting && !isPromoteBusy && hasMessages
                    let statusHint: String? = isPromoting
                        ? (isZh ? "正在保存…" : "Saving…")
                        : isPromoteBusy
                            ? (isZh ? "回答完成后可保存" : "Save after the response finishes")
                            : (!hasMessages ? (isZh ? "发送消息后可保存" : "Send a message first") : nil)
                    Button {
                        if store.hasDraft(for: sideChatID) {
                            showingPromoteDraftConfirm = true
                        } else {
                            Task { await performPromote() }
                        }
                    } label: {
                        HStack(spacing: 8) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(isZh ? "保存为正式对话" : "Save as regular chat")
                                    .font(.subheadline)
                                    .foregroundStyle(canSave ? mobileTheme.foreground : mobileTheme.secondary)
                                if let statusHint {
                                    Text(statusHint)
                                        .font(.caption)
                                        .foregroundStyle(mobileTheme.secondary)
                                }
                            }
                            Spacer()
                            if isPromoting {
                                ProgressView()
                                    .controlSize(.small)
                            } else {
                                Image(systemName: "chevron.right")
                                    .font(.caption)
                                    .foregroundStyle(mobileTheme.secondary)
                            }
                        }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 13)
                    }
                    .disabled(!canSave)
                    .opacity(canSave ? 1 : 0.65)
                    .accessibilityIdentifier("side-chat-settings-save")

                    Rectangle().fill(mobileTheme.border).frame(height: 0.5)
                }

                Button {
                    showingAllManager = true
                } label: {
                    HStack {
                        Text(isZh ? "全部临时对话" : "All temporary chats")
                            .font(.subheadline)
                            .foregroundStyle(mobileTheme.foreground)
                        Spacer()
                        Text("\(activeList.count)/\(store.limit)")
                            .font(.footnote)
                            .foregroundStyle(mobileTheme.secondary)
                        Image(systemName: "chevron.right")
                            .font(.caption)
                            .foregroundStyle(mobileTheme.secondary)
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 13)
                }
            }
            .background(mobileTheme.input, in: .rect(cornerRadius: 14))

            // Delete side chat
            Button {
                requestDelete(sideChatID)
            } label: {
                Text(item?.isRunning == true
                    ? (isZh ? "停止并删除" : "Stop and delete")
                    : (isZh ? "删除侧边对话" : "Delete side chat"))
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(mobileTheme.danger)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 13)
                    .background(mobileTheme.danger.opacity(0.12), in: .rect(cornerRadius: 14))
            }
            .disabled(isBusy)
            .accessibilityIdentifier("side-chat-settings-delete")
        }
        .padding(16)
    }
}

private extension SideChatSettingsSheet {
    private var confirmDeleteTitle: String {
        let running = pendingDeleteID.flatMap { store.item(for: $0)?.isRunning } == true
        if isZh {
            return running ? "停止并删除侧边对话？" : "删除这段侧边对话？"
        }
        return running ? "Stop and delete side chat?" : "Delete this side chat?"
    }

    private var confirmDeleteMessage: String {
        isZh ? "未保存的对话和草稿将被清除，且无法恢复。" : "Unsaved messages and drafts will be removed and cannot be recovered."
    }

    private var confirmDeleteActionTitle: String {
        let running = pendingDeleteID.flatMap { store.item(for: $0)?.isRunning } == true
        if isZh {
            return running ? "停止并删除" : "删除侧边对话"
        }
        return running ? "Stop and delete" : "Delete side chat"
    }

    private var managerContent: some View {
        VStack(alignment: .leading, spacing: 14) {
            if quotaMode {
                Text(isZh ? "已有 100 个临时对话，删除一个即可新建。" : "You already have 100 temporary side chats. Delete one to create a new one.")
                    .font(.footnote)
                    .foregroundStyle(mobileTheme.secondary)
            }
            if !currentParentItems.isEmpty {
                groupSection(title: isZh ? "当前对话" : "Current chat", items: currentParentItems, isCurrentParent: true)
            }
            if !otherParentItems.isEmpty {
                groupSection(title: isZh ? "其他对话" : "Other chats", items: otherParentItems, isCurrentParent: false)
            }
            if idleCount > 0 {
                Button {
                    Task {
                        isBusy = true
                        defer { isBusy = false }
                        await store.clearAllIdle(using: configuration)
                        if quotaMode, store.activeItems.count < store.limit {
                            await store.retryPendingCreateAfterCleanup(using: configuration)
                        }
                    }
                } label: {
                    Text(isZh ? "清理所有空闲对话" : "Clear all idle side chats")
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(mobileTheme.foreground)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 12)
                        .background(mobileTheme.input, in: .rect(cornerRadius: 12))
                }
                .disabled(isBusy)
            }
        }
        .padding(16)
    }

    private func groupSection(title: String, items: [SideChatView], isCurrentParent: Bool) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title)
                .font(.caption.weight(.medium))
                .foregroundStyle(mobileTheme.secondary)
            VStack(spacing: 0) {
                ForEach(Array(items.enumerated()), id: \.element.id) { index, entry in
                    if index > 0 {
                        Rectangle().fill(mobileTheme.border).frame(height: 0.5)
                    }
                    groupEntry(entry, isCurrentParent: isCurrentParent)
                }
            }
            .background(mobileTheme.input, in: .rect(cornerRadius: 14))
        }
    }

    private func groupEntry(_ entry: SideChatView, isCurrentParent: Bool) -> some View {
        HStack(spacing: 10) {
            Circle()
                .fill(entry.needsAttention ? mobileTheme.warningForeground
                    : entry.isRunning ? mobileTheme.action : mobileTheme.secondary.opacity(0.5))
                .frame(width: 8, height: 8)
            VStack(alignment: .leading, spacing: 2) {
                Text(SideChatPresentation.pillTitle(for: entry, locale: locale, maxChars: 24))
                    .font(.subheadline.weight(entry.id == sideChatID ? .medium : .regular))
                    .foregroundStyle(mobileTheme.foreground)
                    .lineLimit(1)
                let prefix = (!isCurrentParent && !(entry.parentTitle ?? "").isEmpty) ? "\(entry.parentTitle ?? "") · " : ""
                let ttl = SideChatPresentation.formattedRemaining(
                    SideChatPresentation.remainingSeconds(for: entry, now: now, clockOffset: store.clockOffset),
                    locale: locale
                )
                Text(prefix + ttl)
                    .font(.caption)
                    .foregroundStyle(mobileTheme.secondary)
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(.rect)
            .onTapGesture {
                if !quotaMode, isCurrentParent {
                    onClose()
                    onOpenSideChat(entry.id)
                }
            }
            Button {
                requestDelete(entry.id)
            } label: {
                Image(systemName: "trash")
                    .font(.footnote)
                    .foregroundStyle(mobileTheme.danger)
                    .frame(width: 34, height: 34)
                    .background(mobileTheme.danger.opacity(0.12), in: Circle())
            }
            .disabled(isBusy)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
    }

    private func performPromote() async {
        isBusy = true
        defer { isBusy = false }
        if let cid = await store.promote(id: sideChatID, using: configuration) {
            onClose()
            onPromoted(cid)
        }
    }

    private func requestDelete(_ targetID: String) {
        if store.isEmpty(targetID) {
            Task { await performDelete(targetID) }
        } else {
            pendingDeleteID = targetID
            showingDeleteConfirm = true
        }
    }

    private func performDelete(_ targetID: String) async {
        isBusy = true
        defer { isBusy = false }
        let ok = await store.dispose(id: targetID, using: configuration)
        if ok {
            if quotaMode, store.activeItems.count < store.limit {
                await store.retryPendingCreateAfterCleanup(using: configuration)
            } else if targetID == sideChatID, !quotaMode {
                onClose()
            }
        }
    }

    private func shortModelName(_ ref: String) -> String {
        if ref.isEmpty {
            return isZh ? "默认" : "Default"
        }
        if let slash = ref.lastIndex(of: "/") {
            return String(ref[ref.index(after: slash)...])
        }
        return ref
    }

    private func thinkingLabel(_ level: String) -> String {
        switch level {
        case "off": isZh ? "关闭" : "Off"
        case "minimal": isZh ? "极低" : "Minimal"
        case "low": isZh ? "低" : "Low"
        case "medium": isZh ? "中" : "Medium"
        case "high": isZh ? "高" : "High"
        case "xhigh": isZh ? "极高" : "XHigh"
        case "max": isZh ? "最高" : "Max"
        default: level
        }
    }
}
