// swiftlint:disable file_length
import ImageIO
import QuickLook
import SwiftUI

struct ChatComposerContextDock<Chips: View, Composer: View>: View {
    let showsCollar: Bool
    @ViewBuilder let chips: () -> Chips
    @ViewBuilder let composer: () -> Composer

    var body: some View {
        VStack(spacing: 0) {
            if showsCollar {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        chips()
                    }
                    .padding(.top, MobileDockLayout.topPadding)
                }
                .defaultScrollAnchor(.leading)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, MobileDockLayout.horizontalPadding)
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("chat-context-collar")
            }
            composer()
        }
    }
}

// swiftlint:disable:next type_body_length
struct AssistantComposer: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let configuration: GatewayConfiguration
    var isActive = true
    var rootChat = false
    var focusAllowed = true
    var connectionReady = true
    var isRunActive = false
    var isStopping = false
    var importingPhotos = false
    var assistantName: String?
    @Environment(\.locale) private var locale
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @Binding var draft: String
    @Binding var attachments: [MessageAttachment]
    @Binding var references: [ContextReference]
    @Binding var replyTo: ComposerReplyDraft?
    @Binding var showingPhotoPicker: Bool
    @Binding var showingFilePicker: Bool
    @Binding var showingCameraPicker: Bool
    @Binding var voiceMode: Bool
    @Binding var showingReferencePicker: Bool
    @Binding var referenceKind: ContextReferenceKind
    @Binding var isActionPanelExpanded: Bool

    @Binding var attachmentError: String?
    let onSwitchAgent: (() -> Void)?
    var onOpenChatSchedule: (() -> Void)?
    var onOpenSideChat: (() -> Void)?
    var showsVoiceCallInPanel = false
    var canStartVoiceCall = false
    var onStartVoiceCall: (() -> Void)?
    let onInputFocusChanged: (Bool) -> Void
    let onSend: () -> Void
    var onStop: (() -> Void)?
    let onVoiceStart: () -> Void
    let onVoiceAttachment: (MessageAttachment) -> Void
    var externalCaretRequest: ComposerCaretRequest?

    @FocusState.Binding var isComposerFocused: Bool
    @State private var palette: [ComposerPaletteItem] = []
    @State private var paletteError: String?

    @State private var caretOffset: Int?
    @State private var caretRequest: ComposerCaretRequest?
    @State private var paletteSource: ComposerPaletteSource?
    @State private var paletteLoadedAt: Date?
    @State private var paletteReloadRevision = 0
    @State private var dismissedDraft: String?

    private var paletteToken: ComposerPaletteToken? {
        guard isComposerFocused, draft != dismissedDraft else { return nil }
        return ComposerPaletteToken.atCaret(in: draft, utf16Offset: caretOffset)
    }

    private var activePaletteSource: ComposerPaletteSource? {
        guard paletteToken != nil else { return nil }
        return ComposerPaletteSource(
            configuration: configuration,
            language: locale.identifier,
            reloadRevision: paletteReloadRevision
        )
    }

    private var paletteMatches: [ComposerPaletteItem] {
        guard let token = paletteToken,
              let active = activePaletteSource,
              paletteSource?.configuration == active.configuration,
              paletteSource?.language == active.language
        else { return [] }
        let allowsCommands = token.range.lowerBound == draft.startIndex
        return Array(
            palette.compactMap { item -> (ComposerPaletteItem, Int)? in
                guard allowsCommands || item.id.hasPrefix("skill:"),
                      let score = item.rank(for: token.query) else { return nil }
                return (item, score)
            }
            .sorted { $0.1 < $1.1 }
            .prefix(12)
            .map(\.0)
        )
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if !references.isEmpty {
                referenceStrip
            }
            if importingPhotos {
                ProgressView()
                    .controlSize(.small)
                    .accessibilityIdentifier("assistant-photo-import-progress")
            }
            if let attachmentError {
                TransientComposerFeedback(message: attachmentError) { self.attachmentError = nil }
                    .accessibilityLabel(AppLocalization.resolve("附件错误：\(attachmentError)", locale: locale))
            }
            if paletteToken != nil, !isActionPanelExpanded {
                paletteSuggestions
                    .transition(reduceMotion ? .opacity : .move(edge: .bottom).combined(with: .opacity))
            }
            controls
            if isActionPanelExpanded {
                AssistantActionPanel(
                    canSwitchAgent: onSwitchAgent != nil,
                    showsChatSchedule: onOpenChatSchedule != nil,
                    showsVoiceCall: showsVoiceCallInPanel,
                    canStartVoiceCall: canStartVoiceCall,
                    showsSideChat: onOpenSideChat != nil,
                    onSelect: selectAction
                )
                .transition(reduceMotion ? .opacity : .move(edge: .bottom).combined(with: .opacity))
            }
        }
        .padding(.horizontal, MobileDockLayout.horizontalPadding)
        .padding(.top, MobileDockLayout.topPadding)
        .animation(MobileMotion.animation(MobileMotion.standardDuration, reduceMotion: reduceMotion), value: paletteToken != nil)
        .onChange(of: focusAllowed) {
            if !focusAllowed {
                isComposerFocused = false; isActionPanelExpanded = false
            }
        }
        .onChange(of: isComposerFocused) {
            onInputFocusChanged(isComposerFocused || voiceMode)
            if isComposerFocused {
                isActionPanelExpanded = false
            }
        }
        .onChange(of: voiceMode) { onInputFocusChanged(isComposerFocused || voiceMode) }
        .onChange(of: externalCaretRequest, initial: true) {
            if let externalCaretRequest {
                caretRequest = externalCaretRequest
            }
        }
        .task(id: activePaletteSource) {
            guard let source = activePaletteSource else { return }
            if paletteSource == source, ComposerPaletteCachePolicy.isFresh(loadedAt: paletteLoadedAt) {
                return
            }
            await loadPalette(source)
        }
        .task(id: configuration) {
            do {
                let client = GatewayClient(configuration: configuration)
                for try await event in client.gatewayUpdates() {
                    guard ComposerPaletteCachePolicy.shouldInvalidate(for: event) else { continue }
                    paletteLoadedAt = nil
                    paletteReloadRevision &+= 1
                }
            } catch {}
        }
    }

    @ViewBuilder private var paletteSuggestions: some View {
        if let paletteError {
            Text(paletteError).font(.caption).foregroundStyle(.secondary)
                .padding(.horizontal, 12)
        } else if !paletteMatches.isEmpty {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(paletteMatches) { item in
                        Button {
                            applyPaletteItem(item)
                        } label: {
                            VStack(alignment: .leading, spacing: 3) {
                                Text(item.title).font(.subheadline.weight(.semibold))
                                Text(item.detail).font(.caption).foregroundStyle(.secondary)
                                    .lineLimit(2)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 8)
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("composer-palette-\(item.id)")
                    }
                }
            }
            .frame(maxHeight: 240)
            .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(14)))
        }
    }

    private func applyPaletteItem(_ item: ComposerPaletteItem) {
        guard let token = paletteToken else { return }
        let offset = draft[..<token.range.lowerBound].utf16.count + item.token.utf16.count
        draft.replaceSubrange(token.range, with: item.token)
        dismissedDraft = item.token.hasSuffix(" ") ? nil : draft
        caretOffset = offset
        caretRequest = ComposerCaretRequest(offset: offset)
        isActionPanelExpanded = false
        isComposerFocused = true
    }

    @MainActor private func loadPalette(_ source: ComposerPaletteSource) async {
        paletteError = nil
        do {
            let rows = try await GatewayClient(configuration: source.configuration)
                .fetchComposerPalette(language: source.language)
            guard !Task.isCancelled, activePaletteSource == source else { return }
            palette = rows
            paletteSource = source
            paletteLoadedAt = Date()
        } catch is CancellationError {
        } catch {
            if !Task.isCancelled, activePaletteSource == source {
                paletteError = error.localizedDescription
            }
        }
    }

    @ViewBuilder
    private var controls: some View {
        if rootChat {
            let expanded = isExpandedRootLayout
            ChatComposerShell(
                expanded: expanded,
                elevated: !isActionPanelExpanded,
                header: { composerHeader },
                leading: { addAction },
                input: { inputArea },
                trailing: { rootTrailingActions }
            )
            .animation(MobileMotion.composerSpring(reduceMotion: reduceMotion), value: replyTo)
            .animation(MobileMotion.composerSpring(reduceMotion: reduceMotion), value: attachments.isEmpty)
            .animation(MobileMotion.composerSpring(reduceMotion: reduceMotion), value: expanded)
            .animation(MobileMotion.composerSpring(reduceMotion: reduceMotion), value: hasPayload)
            .animation(MobileMotion.composerSpring(reduceMotion: reduceMotion), value: showsStopAction)
        } else {
            VStack(alignment: .leading, spacing: 0) {
                composerHeader
                HStack(spacing: 8) {
                    voiceToggle
                    inputArea
                    addAction
                    if hasPayload {
                        sendAction
                            .transition(reduceMotion ? .opacity : .scale(scale: 0.78).combined(with: .opacity))
                    } else if showsStopAction {
                        stopAction
                            .transition(reduceMotion ? .opacity : .scale(scale: 0.78).combined(with: .opacity))
                    }
                }
                .foregroundStyle(mobileTheme.action)
                .padding(.horizontal, 8)
                .padding(.vertical, MobileDockLayout.composerVerticalPadding)
            }
            .clipped()
            .animation(MobileMotion.composerSpring(reduceMotion: reduceMotion), value: replyTo)
            .animation(MobileMotion.composerSpring(reduceMotion: reduceMotion), value: attachments.isEmpty)
            .animation(MobileMotion.composerSpring(reduceMotion: reduceMotion), value: hasPayload)
            .animation(MobileMotion.composerSpring(reduceMotion: reduceMotion), value: showsStopAction)
            .mobileDockControlSurface(mobileTheme, elevated: false)
        }
    }

    @ViewBuilder
    private var composerHeader: some View {
        replyHeader
        if !attachments.isEmpty {
            ComposerAttachmentStrip(attachments: $attachments)
        }
    }

    @ViewBuilder
    private var replyHeader: some View {
        if let replyTo {
            replyPreviewBar(replyTo)
                .transition(
                    reduceMotion
                        ? .opacity
                        : .asymmetric(
                            insertion: .move(edge: .bottom).combined(with: .opacity),
                            removal: .opacity
                        )
                )
        }
    }

    private func replyPreviewBar(_ target: ComposerReplyDraft) -> some View {
        HStack(spacing: 8) {
            Capsule()
                .fill(mobileTheme.action)
                .frame(width: 3)
                .padding(.vertical, 2)
                .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 4) {
                    Image(systemName: "arrowshape.turn.up.left.fill")
                        .font(.caption2)
                        .foregroundStyle(mobileTheme.action)
                        .accessibilityHidden(true)
                    Text(replyHeaderTitle(for: target))
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(mobileTheme.action)
                        .lineLimit(1)
                }
                Text(replyPreviewText(for: target))
                    .font(.caption)
                    .foregroundStyle(mobileTheme.secondary)
                    .lineLimit(1)
                    .truncationMode(.tail)
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            Button {
                MobileMotion.perform(MobileMotion.microDuration, reduceMotion: reduceMotion) {
                    replyTo = nil
                }
            } label: {
                Image(systemName: "xmark")
                    .font(.caption2.weight(.bold))
                    .foregroundStyle(mobileTheme.secondary)
                    .frame(width: 24, height: 24)
                    .background(mobileTheme.panel, in: Circle())
                    .frame(width: 32, height: 32)
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(AppLocalization.string("取消引用", locale: locale))
            .accessibilityIdentifier("assistant-reply-dismiss")
        }
        .padding(.leading, 10)
        .padding(.trailing, 6)
        .padding(.vertical, 7)
        .background(mobileTheme.input, in: RoundedRectangle(cornerRadius: mobileTheme.corner(14), style: .continuous))
        .padding(.horizontal, 8)
        .padding(.top, 8)
        .padding(.bottom, 2)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("assistant-reply-bar")
    }

    private func replyHeaderTitle(for target: ComposerReplyDraft) -> String {
        let isChinese = locale.language.languageCode?.identifier == "zh"
        let trimmedAuthor = target.authorName?.trimmingCharacters(in: .whitespacesAndNewlines)
        let author: String = if let trimmedAuthor, !trimmedAuthor.isEmpty {
            trimmedAuthor
        } else if target.role == "user" {
            isChinese ? "我" : "You"
        } else {
            assistantName ?? (isChinese ? "助手" : "Assistant")
        }
        return String(format: AppLocalization.string("回复 %@", locale: locale), locale: locale, author)
    }

    private func replyPreviewText(for target: ComposerReplyDraft) -> String {
        let trimmed = target.preview.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty {
            return trimmed
        }
        if let media = target.mediaSummary?.trimmingCharacters(in: .whitespacesAndNewlines), !media.isEmpty {
            return media
        }
        return AppLocalization.string("原消息", locale: locale)
    }

    private var isExpandedRootLayout: Bool {
        !voiceMode && (isComposerFocused || hasPayload)
    }

    private var showsStopAction: Bool {
        isRunActive && onStop != nil && !voiceMode
    }

    private var rootTrailingActions: some View {
        HStack(spacing: 4) {
            if voiceMode || !hasPayload {
                voiceToggle
                    .transition(reduceMotion ? .opacity : .scale(scale: 0.85).combined(with: .opacity))
            }
            if hasPayload {
                sendAction
                    .transition(reduceMotion ? .opacity : .scale(scale: 0.78).combined(with: .opacity))
            } else if showsStopAction {
                stopAction
                    .transition(reduceMotion ? .opacity : .scale(scale: 0.78).combined(with: .opacity))
            }
        }
    }

    private var voiceToggle: some View {
        Button {
            MobileHaptics.selection()
            isComposerFocused = false
            isActionPanelExpanded = false
            MobileMotion.performSpring(MobileMotion.composerSpring(reduceMotion: reduceMotion)) {
                voiceMode.toggle()
            }
        } label: {
            Image(systemName: voiceMode ? "keyboard" : "mic")
                .font(.title3).frame(width: 44, height: 44)
        }
        .accessibilityLabel(voiceMode ? "键盘输入" : "语音输入")
        .accessibilityIdentifier(isActive ? "assistant-voice-toggle" : "inactive-assistant-voice-toggle")
    }

    @ViewBuilder private var inputArea: some View {
        if voiceMode {
            HoldToSpeakBar(configuration: configuration, onStart: onVoiceStart, onAttachment: onVoiceAttachment,
                           onText: { text in
                               draft += draft.isEmpty ? text : "\n" + text
                               voiceMode = false
                               Task { @MainActor in
                                   await Task.yield()
                                   if focusAllowed, !voiceMode {
                                       isComposerFocused = true
                                   }
                               }
                           },
                           onError: { attachmentError = $0.isEmpty ? nil : $0 })
        } else {
            messageField
        }
    }

    private var addAction: some View {
        Button {
            MobileHaptics.selection()
            isComposerFocused = false
            withAnimation(panelAnimation) {
                isActionPanelExpanded.toggle()
            }
        } label: {
            Image(systemName: "plus.circle")
                .font(.title2)
                .rotationEffect(.degrees(isActionPanelExpanded ? 45 : 0))
                .animation(MobileMotion.composerSpring(reduceMotion: reduceMotion), value: isActionPanelExpanded)
                .frame(width: 44, height: 44)
        }
        .accessibilityLabel(AppLocalization.string(
            isActionPanelExpanded ? "关闭添加面板" : "添加附件或引用", locale: locale
        ))
        .disabled(importingPhotos)
        .accessibilityIdentifier(isActive ? "assistant-actions-toggle" : "inactive-assistant-actions-toggle")
    }

    private var sendAction: some View {
        ComposerSendButton(
            enabled: sendEnabled,
            accessibilityID: isActive ? "assistant-chat-send" : "inactive-assistant-chat-send",
            action: {
                MobileHaptics.light()
                onSend()
            }
        )
    }

    private var stopAction: some View {
        Button {
            MobileHaptics.medium()
            onStop?()
        } label: {
            ZStack {
                Circle()
                    .fill(isStopping ? mobileTheme.secondary.opacity(0.45) : mobileTheme.action)
                    .frame(width: 32, height: 32)
                RoundedRectangle(cornerRadius: 3, style: .continuous)
                    .fill(mobileTheme.onAction)
                    .frame(width: 11, height: 11)
            }
            .frame(width: 40, height: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(isStopping)
        .accessibilityLabel(AppLocalization.string(isStopping ? "正在停止" : "停止生成", locale: locale))
        .accessibilityIdentifier(isActive ? "assistant-chat-stop" : "inactive-assistant-chat-stop")
    }

    private var messageField: some View {
        composerInput
            .foregroundStyle(.primary)
            .lineLimit(1 ... 6)
            .submitLabel(.send)
            .onSubmit {
                if sendEnabled {
                    MobileHaptics.light()
                    onSend()
                }
            }
            .accessibilityHidden(!isActive)
            .accessibilityIdentifier(isActive ? "assistant-chat-composer" : "inactive-chat-composer")
    }

    @ViewBuilder private var composerInput: some View {
        if #available(iOS 18, *) {
            ComposerCaretField(placeholder: placeholder, prompt: nil, draft: $draft, caretOffset: $caretOffset,
                               request: caretRequest, focused: $isComposerFocused)
        } else {
            TextField(placeholder, text: $draft, prompt: nil, axis: .vertical)
                .focused($isComposerFocused)
        }
    }

    private var referenceStrip: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                ForEach(references) { reference in
                    HStack(spacing: 6) {
                        Image(systemName: reference.kind.systemImage)
                        Text(reference.title)
                            .lineLimit(1)
                        Button {
                            references.removeAll { $0.id == reference.id }
                        } label: {
                            Image(systemName: "xmark.circle.fill")
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("移除引用 \(reference.title)")
                    }
                    .font(.caption.weight(.medium))
                    .foregroundStyle(mobileTheme.actionFg)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 7)
                    .background(mobileTheme.accentSoft, in: .capsule)
                }
            }
        }
        .scrollIndicators(.hidden)
    }

    private var sendEnabled: Bool {
        hasPayload && connectionReady && !importingPhotos
    }

    private func selectAction(_ action: AssistantAction) {
        withAnimation(panelAnimation) {
            isActionPanelExpanded = false
        }
        switch action {
        case .photo:
            guard attachments.count < AttachmentPolicy.maximumCount else {
                attachmentError = AttachmentImportError.tooMany.localizedDescription
                return
            }
            showingPhotoPicker = true
        case .camera: showingCameraPicker = true
        case .localFile: showingFilePicker = true
        case .chatSchedule: onOpenChatSchedule?()
        case .switchAgent: onSwitchAgent?()
        case .voiceCall: onStartVoiceCall?()
        case .sideChat: onOpenSideChat?()
        case .reference:
            referenceKind = .note
            showingReferencePicker = true
        }
    }

    private var hasPayload: Bool {
        !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            || !attachments.isEmpty
            || !references.isEmpty
    }

    private var panelAnimation: Animation? {
        reduceMotion ? nil : .easeInOut(duration: 0.2)
    }

    private var placeholder: String {
        if replyTo != nil {
            return AppLocalization.string("回复消息…", locale: locale)
        }
        if let assistantName {
            return String(format: AppLocalization.string("问问 %@", locale: locale), assistantName)
        }
        return AppLocalization.string("给助手发送消息", locale: locale)
    }
}

/// Shared adaptive composer pill shell reused by main chat and side chat.
struct ChatComposerShell<Header: View, Leading: View, Input: View, Trailing: View>: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let expanded: Bool
    var elevated = true
    var minHeight: CGFloat? = MobileDockLayout.controlHeight
    @ViewBuilder let header: () -> Header
    @ViewBuilder let leading: () -> Leading
    @ViewBuilder let input: () -> Input
    @ViewBuilder let trailing: () -> Trailing

    var body: some View {
        let layout = expanded
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
            : AnyLayout(HStackLayout(spacing: 4))
        VStack(alignment: .leading, spacing: 0) {
            header()
            layout {
                if !expanded {
                    leading()
                }
                input()
                    .frame(minHeight: 40)
                    .layoutPriority(1)
                if expanded {
                    HStack(spacing: 4) {
                        leading()
                        Spacer(minLength: 0)
                        trailing()
                    }
                } else {
                    trailing()
                }
            }
            .foregroundStyle(mobileTheme.action)
            .padding(.horizontal, 8)
            .padding(.vertical, MobileDockLayout.composerVerticalPadding)
            .frame(minHeight: minHeight)
        }
        .clipped()
        .mobileDockControlSurface(mobileTheme, elevated: elevated)
    }
}

extension ChatComposerShell where Header == EmptyView {
    init(
        expanded: Bool,
        elevated: Bool = true,
        minHeight: CGFloat? = MobileDockLayout.controlHeight,
        @ViewBuilder leading: @escaping () -> Leading,
        @ViewBuilder input: @escaping () -> Input,
        @ViewBuilder trailing: @escaping () -> Trailing
    ) {
        self.init(
            expanded: expanded,
            elevated: elevated,
            minHeight: minHeight,
            header: { EmptyView() },
            leading: leading,
            input: input,
            trailing: trailing
        )
    }
}

/// Shared send button reused by main chat and side chat composers.
struct ComposerSendButton: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    let enabled: Bool
    let accessibilityID: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: "arrow.up.circle.fill")
                .font(.title)
                .foregroundStyle(enabled ? mobileTheme.action : mobileTheme.action.opacity(0.32))
                .frame(width: 40, height: 44)
        }
        .disabled(!enabled)
        .accessibilityLabel(AppLocalization.string("发送", locale: locale))
        .accessibilityIdentifier(accessibilityID)
    }
}

/// Shared horizontal draft attachment strip with image thumbnails, full-screen preview, and QuickLook file preview.
struct ComposerAttachmentStrip: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    @Binding var attachments: [MessageAttachment]
    var imagePreviewIdentifier = "assistant-attachment-preview"
    var imageRemoveIdentifier = "assistant-attachment-remove"
    var filePreviewIdentifier = "assistant-file-preview"

    @State private var previewAttachment: MessageAttachment?
    @State private var previewFileURL: URL?
    @State private var previewFileDirectory: URL?
    @State private var previewFileError: String?

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                ForEach(attachments) { attachment in
                    if attachment.type == "image" {
                        imageItem(attachment)
                    } else {
                        fileItem(attachment)
                    }
                }
            }
            .padding(.horizontal, 12)
            .padding(.top, 10)
            .padding(.bottom, 6)
        }
        .scrollIndicators(.hidden)
        .sheet(item: $previewAttachment) { attachment in
            NavigationStack {
                ComposerAttachmentImage(attachment: attachment, maxPointSize: 900)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(mobileTheme.panel)
                    .navigationTitle(attachment.name)
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .topBarTrailing) {
                            Button("关闭", systemImage: "xmark") { previewAttachment = nil }
                        }
                    }
            }
            .mobileSheetPreset(.large)
        }
        .quickLookPreview($previewFileURL)
        .onChange(of: previewFileURL) { _, value in
            if value == nil, let previewFileDirectory {
                try? FileManager.default.removeItem(at: previewFileDirectory)
                self.previewFileDirectory = nil
            }
        }
        .alert("无法预览文件", isPresented: Binding(
            get: { previewFileError != nil },
            set: {
                if !$0 {
                    previewFileError = nil
                }
            }
        )) {
            Button("好", role: .cancel) {}
        } message: {
            Text(previewFileError ?? "未知错误")
        }
    }

    private func imageItem(_ attachment: MessageAttachment) -> some View {
        ZStack(alignment: .topTrailing) {
            Button {
                previewAttachment = attachment
            } label: {
                ComposerAttachmentImage(attachment: attachment, maxPointSize: 96)
                    .frame(width: 96, height: 96)
                    .clipped()
            }
            .buttonStyle(.plain)
            .accessibilityLabel(String(
                format: AppLocalization.string("预览图片：%@", locale: locale),
                locale: locale,
                attachment.name
            ))
            .accessibilityIdentifier(imagePreviewIdentifier)

            Button {
                attachments.removeAll { $0.id == attachment.id }
            } label: {
                Image(systemName: "xmark")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(.white)
                    .frame(width: 28, height: 28)
                    .background(.black.opacity(0.75), in: .circle)
                    .frame(width: 44, height: 44)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(String(
                format: AppLocalization.string("移除 %@", locale: locale),
                locale: locale,
                attachment.name
            ))
            .accessibilityIdentifier(imageRemoveIdentifier)
        }
        .frame(width: 96, height: 96)
        .background(Color.secondary.opacity(0.12))
        .clipShape(.rect(cornerRadius: mobileTheme.corner(12)))
    }

    private func fileItem(_ attachment: MessageAttachment) -> some View {
        HStack(spacing: 6) {
            Image(systemName: "doc")
            Button(attachment.name) { previewFile(attachment) }
                .lineLimit(1)
                .accessibilityIdentifier(filePreviewIdentifier)
            Button {
                attachments.removeAll { $0.id == attachment.id }
            } label: {
                Image(systemName: "xmark.circle.fill")
            }
            .buttonStyle(.plain)
            .accessibilityLabel(String(
                format: AppLocalization.string("移除 %@", locale: locale),
                locale: locale,
                attachment.name
            ))
        }
        .font(.caption)
        .padding(.horizontal, 10)
        .padding(.vertical, 7)
        .background(Color.secondary.opacity(0.12), in: .capsule)
    }

    private func previewFile(_ attachment: MessageAttachment) {
        guard let bytes = Data(base64Encoded: attachment.data), !bytes.isEmpty else {
            previewFileError = "文件内容无法读取"
            return
        }
        do {
            let directory = FileManager.default.temporaryDirectory
                .appending(path: "xopc-draft-preview-\(UUID().uuidString)", directoryHint: .isDirectory)
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
            let name = URL(fileURLWithPath: attachment.name).lastPathComponent
            let fileURL = directory.appending(path: name.isEmpty ? "attachment" : name)
            do {
                try bytes.write(to: fileURL, options: .atomic)
            } catch {
                try? FileManager.default.removeItem(at: directory)
                throw error
            }
            previewFileDirectory = directory
            previewFileURL = fileURL
        } catch {
            previewFileError = error.localizedDescription
        }
    }
}

private struct ComposerAttachmentImage: View {
    let attachment: MessageAttachment
    let maxPointSize: CGFloat

    @Environment(\.displayScale) private var displayScale
    @State private var image: UIImage?
    @State private var failed = false

    var body: some View {
        Group {
            if let image {
                Image(uiImage: image)
                    .resizable()
                    .aspectRatio(contentMode: maxPointSize <= 96 ? .fill : .fit)
            } else if failed {
                Image(systemName: "photo.badge.exclamationmark")
                    .foregroundStyle(.secondary)
            } else {
                ProgressView()
            }
        }
        .task(id: displayScale) {
            failed = false
            let encoded = attachment.data
            let maxPixel = Int(maxPointSize * displayScale)
            let thumbnail = await Task.detached(priority: .utility) {
                guard let data = Data(base64Encoded: encoded),
                      let source = CGImageSourceCreateWithData(
                          data as CFData,
                          [kCGImageSourceShouldCache: false] as CFDictionary
                      ) else { return nil as CGImage? }
                let options: [CFString: Any] = [
                    kCGImageSourceCreateThumbnailFromImageAlways: true,
                    kCGImageSourceCreateThumbnailWithTransform: true,
                    kCGImageSourceThumbnailMaxPixelSize: maxPixel,
                    kCGImageSourceShouldCacheImmediately: true
                ]
                return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
            }.value
            guard !Task.isCancelled else { return }
            image = thumbnail.map(UIImage.init(cgImage:))
            failed = thumbnail == nil
        }
    }
}

private struct ComposerPaletteSource: Equatable {
    let configuration: GatewayConfiguration
    let language: String
    let reloadRevision: Int
}

struct ComposerCaretRequest: Equatable, Sendable {
    let id = UUID()
    let offset: Int
}

@available(iOS 18, *)
private struct ComposerCaretField: View {
    let placeholder: String
    let prompt: Text?
    @Binding var draft: String
    @Binding var caretOffset: Int?
    let request: ComposerCaretRequest?
    @FocusState.Binding var focused: Bool
    @State private var selection: TextSelection?

    var body: some View {
        TextField(placeholder, text: $draft, selection: $selection, prompt: prompt, axis: .vertical)
            .focused($focused)
            .onChange(of: draft) {
                if draft.isEmpty {
                    caretOffset = nil
                }
            }
            .onChange(of: selection) {
                guard let selection, case let .selection(range) = selection.indices,
                      range.isEmpty,
                      range.upperBound <= draft.endIndex,
                      range.upperBound.samePosition(in: draft.unicodeScalars) != nil
                else {
                    caretOffset = nil
                    return
                }
                caretOffset = range.upperBound.utf16Offset(in: draft)
            }
            .onChange(of: request, initial: true) {
                guard let request else { return }
                applyCaretRequest(request)
            }
    }

    private func applyCaretRequest(_ request: ComposerCaretRequest) {
        let clamped = min(max(0, request.offset), draft.utf16.count)
        let utf16Index = draft.utf16.index(draft.utf16.startIndex, offsetBy: clamped)
        let index = utf16Index.samePosition(in: draft) ?? draft.endIndex
        selection = .init(insertionPoint: index)
        caretOffset = clamped
    }
}
