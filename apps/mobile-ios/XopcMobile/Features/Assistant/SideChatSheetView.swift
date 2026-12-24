import SwiftUI
import UIKit

struct SideChatSheetView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Bindable var store: SideChatStore
    let configuration: GatewayConfiguration
    let sideChatID: String
    let parentConversationID: String
    let onCollapse: () -> Void
    let onQuoteToMainChat: (String) -> Void
    let onOpenPromotedChat: (String) -> Void

    @State private var showingSettings = false
    @State private var selectionExpanded = false
    @State private var selectingTextSnapshot: String?
    @State private var now = Date()
    @FocusState private var isComposerFocused: Bool

    private var isZh: Bool {
        locale.language.languageCode?.identifier == "zh"
    }

    private var item: SideChatView? {
        store.item(for: sideChatID)
    }

    private var siblings: [SideChatView] {
        store.items(for: parentConversationID)
    }

    private var rows: [SideChatMessageRow] {
        store.rows(for: sideChatID)
    }

    private var endedReason: SideChatEndedReason? {
        store.endedByID[sideChatID]
    }

    private var draftBinding: Binding<String> {
        Binding(
            get: { store.draftsByID[sideChatID]?.text ?? "" },
            set: { store.draftsByID[sideChatID] = SideChatDraft(text: $0) }
        )
    }

    var body: some View {
        VStack(spacing: 0) {
            header
            Rectangle().fill(mobileTheme.border).frame(height: 0.5)

            if let selection = item?.context.selections.first, !selection.summaryText.isEmpty {
                Button {
                    selectionExpanded.toggle()
                } label: {
                    HStack(alignment: .top, spacing: 6) {
                        Image(systemName: "text.quote")
                            .font(.caption)
                            .foregroundStyle(mobileTheme.action)
                            .padding(.top, 2)
                        Text(selection.summaryText)
                            .font(.caption)
                            .foregroundStyle(mobileTheme.secondary)
                            .lineLimit(selectionExpanded ? 8 : 1)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 8)
                    .background(mobileTheme.panel)
                }
                .buttonStyle(.plain)
                Rectangle().fill(mobileTheme.border).frame(height: 0.5)
            }

            ScrollViewReader { proxy in
                ScrollView {
                    if rows.isEmpty, endedReason == nil {
                        emptyState
                    } else {
                        LazyVStack(spacing: 12) {
                            ForEach(rows) { row in
                                rowBubble(row)
                                    .id(row.id)
                            }
                        }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 12)
                    }
                }
                .onChange(of: rows.count) {
                    if let lastID = rows.last?.id {
                        MobileMotion.perform(0.2, reduceMotion: reduceMotion) {
                            proxy.scrollTo(lastID, anchor: .bottom)
                        }
                    }
                }
            }

            if let item, endedReason == nil,
               SideChatPresentation.isExpiringSoon(item, now: now, clockOffset: store.clockOffset)
            {
                HStack(spacing: 8) {
                    Text(SideChatPresentation.formattedRemaining(
                        SideChatPresentation.remainingSeconds(for: item, now: now, clockOffset: store.clockOffset),
                        locale: locale
                    ))
                    .font(.caption)
                    .foregroundStyle(mobileTheme.secondary)
                    Spacer()
                    Button(isZh ? "继续保留" : "Keep alive") {
                        Task {
                            if await store.extend(id: sideChatID, using: configuration) {
                                now = Date()
                            }
                        }
                    }
                    .font(.caption.weight(.medium))
                    .foregroundStyle(mobileTheme.action)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(mobileTheme.accentSoft, in: Capsule())
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 8)
                .background(mobileTheme.panel)
            }

            if let error = store.errorByID[sideChatID], !error.isEmpty {
                Text(error)
                    .font(.caption)
                    .foregroundStyle(mobileTheme.danger)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 6)
            }

            if item?.isRunning == true, endedReason == nil {
                sideChatRunningBar
            }

            bottomBar
        }
        .background(mobileTheme.canvas)
        .sheet(isPresented: Binding(
            get: { selectingTextSnapshot != nil },
            set: { if !$0 { selectingTextSnapshot = nil } }
        )) {
            if let snapshot = selectingTextSnapshot {
                ChatTextSelectionSheet(
                    sourceText: snapshot,
                    onDismiss: { selectingTextSnapshot = nil }
                )
            }
        }
        .sheet(isPresented: $showingSettings) {
            SideChatSettingsSheet(
                store: store,
                configuration: configuration,
                sideChatID: sideChatID,
                parentConversationID: parentConversationID,
                quotaMode: false,
                onClose: { showingSettings = false },
                onOpenSideChat: { nextID in store.open(nextID, using: configuration) },
                onPromoted: { cid in
                    showingSettings = false
                    onCollapse()
                    onOpenPromotedChat(cid)
                }
            )
        }
        .task {
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(30))
                now = Date()
            }
        }
        .mobileSheetPreset(.immersive, background: mobileTheme.canvas)
        .presentationDragIndicator(.visible)
    }

    private var header: some View {
        HStack(spacing: 8) {
            Button(action: onCollapse) {
                Image(systemName: "chevron.down")
                    .font(.body.weight(.medium))
                    .foregroundStyle(mobileTheme.foreground)
                    .frame(width: 38, height: 38)
                    .background(mobileTheme.panel, in: Circle())
            }
            .accessibilityIdentifier("side-chat-collapse")

            Spacer(minLength: 4)

            if siblings.count > 1 {
                Menu {
                    ForEach(Array(siblings.enumerated()), id: \.element.id) { index, entry in
                        Button {
                            store.open(entry.id, using: configuration)
                        } label: {
                            let label = SideChatPresentation.pillTitle(for: entry, locale: locale, emptyOrdinal: index + 1, maxChars: 20)
                            if entry.id == sideChatID {
                                Label(label, systemImage: "checkmark")
                            } else {
                                Text(label)
                            }
                        }
                    }
                } label: {
                    headerTitleContent(showChevron: true)
                }
            } else {
                headerTitleContent(showChevron: false)
            }

            Spacer(minLength: 4)

            Button {
                showingSettings = true
            } label: {
                Image(systemName: "gearshape")
                    .font(.body.weight(.medium))
                    .foregroundStyle(mobileTheme.foreground)
                    .frame(width: 38, height: 38)
                    .background(mobileTheme.panel, in: Circle())
            }
            .accessibilityLabel(isZh ? "侧边对话设置" : "Side chat settings")
            .accessibilityIdentifier("side-chat-settings-button")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
    }

    private func headerTitleContent(showChevron: Bool) -> some View {
        HStack(spacing: 6) {
            Text(item.map { SideChatPresentation.pillTitle(for: $0, locale: locale, maxChars: 14) }
                ?? (isZh ? "侧边对话" : "Side chat"))
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(mobileTheme.foreground)
                .lineLimit(1)
            Text(isZh ? "临时" : "Temp")
                .font(.caption2.weight(.medium))
                .foregroundStyle(mobileTheme.secondary)
                .padding(.horizontal, 6)
                .padding(.vertical, 2)
                .background(mobileTheme.panel, in: Capsule())
            if showChevron {
                Image(systemName: "chevron.down")
                    .font(.caption2)
                    .foregroundStyle(mobileTheme.secondary)
            }
        }
    }

    private var emptyState: some View {
        VStack(spacing: 8) {
            Image(systemName: "bubble.left.and.bubble.right")
                .font(.largeTitle)
                .foregroundStyle(mobileTheme.secondary.opacity(0.6))
            Text(isZh ? "侧边对话" : "Side chat")
                .font(.headline)
                .foregroundStyle(mobileTheme.foreground)
            Text(isZh ? "无需打断主任务，随时在这里追问。" : "Ask side questions without interrupting your main task.")
                .font(.subheadline)
                .foregroundStyle(mobileTheme.secondary)
                .multilineTextAlignment(.center)
            Text(isZh ? "连续 6 小时无对话后自动结束。重要内容可保存为正式对话或笔记。"
                : "Ends after 6 hours of inactivity. Save as a regular chat or note to keep important content.")
                .font(.caption)
                .foregroundStyle(mobileTheme.secondary.opacity(0.8))
                .multilineTextAlignment(.center)
                .frame(maxWidth: 280)
        }
        .padding(.top, 72)
        .padding(.horizontal, 24)
    }
}

private extension SideChatSheetView {
    @ViewBuilder
    private func rowBubble(_ row: SideChatMessageRow) -> some View {
        if row.role == "user" {
            HStack {
                Spacer(minLength: 48)
                Text(row.text)
                    .font(.body)
                    .foregroundStyle(mobileTheme.foreground)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(mobileTheme.bubble, in: .rect(cornerRadius: 16))
                    .contextMenu {
                        Button(isZh ? "复制" : "Copy", systemImage: "doc.on.doc") {
                            UIPasteboard.general.string = row.text
                        }
                        if !row.text.isEmpty {
                            Button(isZh ? "选择文本" : "Select text", systemImage: "text.cursor") {
                                selectingTextSnapshot = row.text
                            }
                        }
                    }
            }
        } else {
            MarkdownBodyView(
                parts: [],
                configuration: configuration,
                conversationID: sideChatID,
                markdown: row.text
            )
            .environment(\.chatTextSelectionEnabled, false)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .background(mobileTheme.assistantBubble, in: .rect(cornerRadius: 16))
            .contextMenu {
                Button(isZh ? "复制" : "Copy", systemImage: "doc.on.doc") {
                    UIPasteboard.general.string = row.text
                }
                if !row.text.isEmpty {
                    Button(isZh ? "选择文本" : "Select text", systemImage: "text.cursor") {
                        selectingTextSnapshot = row.text
                    }
                }
                Button(isZh ? "引用到主对话" : "Quote to main chat", systemImage: "arrow.uturn.left") {
                    onQuoteToMainChat(row.text)
                    onCollapse()
                }
                if item?.isRunning == true {
                    Button(role: .destructive) {
                        Task { await store.abort(id: sideChatID, using: configuration) }
                    } label: {
                        Label(
                            store.stoppingIDs.contains(sideChatID)
                                ? (isZh ? "正在停止" : "Stopping")
                                : (isZh ? "停止回答" : "Stop"),
                            systemImage: "stop.circle"
                        )
                    }
                    .disabled(store.stoppingIDs.contains(sideChatID))
                }
            }
        }
    }

    @ViewBuilder
    private var bottomBar: some View {
        if endedReason == .promoted, let cid = store.promotedConversationByID[sideChatID] {
            VStack(alignment: .leading, spacing: 10) {
                Text(isZh ? "已保存为正式对话" : "Saved as regular chat")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(mobileTheme.foreground)
                Text(isZh ? "这段侧边对话已保存，可以独立继续。主任务不会被修改。"
                    : "This side chat is now saved as an independent conversation.")
                    .font(.footnote)
                    .foregroundStyle(mobileTheme.secondary)
                Button {
                    onCollapse()
                    onOpenPromotedChat(cid)
                } label: {
                    Text(isZh ? "打开对话" : "Open chat")
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(mobileTheme.onAction)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 11)
                        .background(mobileTheme.action, in: .rect(cornerRadius: 12))
                }
            }
            .padding(16)
            .background(mobileTheme.panel)
        } else if endedReason != nil {
            VStack(alignment: .leading, spacing: 10) {
                Text(endedReason == .unavailable
                    ? (isZh ? "此临时对话已不可用" : "Side chat unavailable")
                    : (isZh ? "临时对话已结束" : "Temporary chat ended"))
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(mobileTheme.foreground)
                Text(isZh ? "长时间没有新对话，此临时对话已结束。本页已显示的内容仍可复制或保存。"
                    : "Ended after inactivity. You can still copy or save messages shown here.")
                    .font(.footnote)
                    .foregroundStyle(mobileTheme.secondary)
                let hasDraft = !(store.draftsByID[sideChatID]?.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
                Button {
                    Task { await store.recreateFromEnded(oldID: sideChatID, using: configuration) }
                } label: {
                    Text(hasDraft
                        ? (isZh ? "新建并带入草稿" : "New side chat with draft")
                        : (isZh ? "新建侧边对话" : "New side chat"))
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(mobileTheme.onAction)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 11)
                        .background(mobileTheme.action, in: .rect(cornerRadius: 12))
                }
            }
            .padding(16)
            .background(mobileTheme.panel)
        } else {
            composerBar
        }
    }

    private var sideChatRunningBar: some View {
        let isStopping = store.stoppingIDs.contains(sideChatID)
        return HStack(spacing: 8) {
            ProgressView()
                .controlSize(.mini)
            Text(isZh ? "正在回复…" : "Replying…")
                .font(.caption)
                .foregroundStyle(mobileTheme.secondary)
            Spacer(minLength: 8)
            Button {
                Task { await store.abort(id: sideChatID, using: configuration) }
            } label: {
                if isStopping {
                    ProgressView()
                        .controlSize(.mini)
                        .frame(minWidth: 36, minHeight: 24)
                } else {
                    Text(isZh ? "停止" : "Stop")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(mobileTheme.secondary)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 4)
                        .background(mobileTheme.panel, in: Capsule())
                }
            }
            .buttonStyle(.plain)
            .disabled(isStopping)
            .accessibilityLabel(isStopping ? (isZh ? "正在停止" : "Stopping") : (isZh ? "停止" : "Stop"))
            .accessibilityIdentifier("side-chat-stop")
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 6)
    }

    private var composerBar: some View {
        let hasText = !draftBinding.wrappedValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        let expanded = hasText
        let layout = expanded
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
            : AnyLayout(HStackLayout(spacing: 4))

        return layout {
            TextField(
                isZh ? "围绕主任务追问…" : "Ask a side question…",
                text: draftBinding,
                axis: .vertical
            )
            .focused($isComposerFocused)
            .foregroundStyle(.primary)
            .lineLimit(1 ... 5)
            .submitLabel(.send)
            .onSubmit {
                if hasText {
                    Task { await store.sendMessage(id: sideChatID, using: configuration) }
                }
            }
            .padding(.horizontal, expanded ? 6 : 8)
            .frame(minHeight: 40)
            .layoutPriority(1)
            .accessibilityIdentifier("side-chat-composer-input")

            if expanded {
                HStack(spacing: 4) {
                    Spacer(minLength: 0)
                    composerTrailingActions(hasText: hasText)
                }
            } else {
                composerTrailingActions(hasText: hasText)
            }
        }
        .foregroundStyle(mobileTheme.action)
        .padding(.horizontal, 8)
        .padding(.vertical, MobileDockLayout.composerVerticalPadding)
        .frame(minHeight: MobileDockLayout.controlHeight)
        .mobileDockControlSurface(mobileTheme, elevated: true)
        .padding(.horizontal, MobileDockLayout.horizontalPadding)
        .padding(.top, MobileDockLayout.topPadding)
        .padding(.bottom, MobileDockLayout.keyboardSpacing)
        .mobileDockBackdrop(mobileTheme.canvas, extendsToBottomSafeArea: false)
    }

    @ViewBuilder
    private func composerTrailingActions(hasText: Bool) -> some View {
        if hasText {
            Button {
                Task { await store.sendMessage(id: sideChatID, using: configuration) }
            } label: {
                Image(systemName: "arrow.up.circle.fill")
                    .font(.title)
                    .frame(width: 40, height: 44)
            }
            .accessibilityLabel(isZh ? "发送" : "Send")
            .accessibilityIdentifier("side-chat-send")
        }
    }
}
