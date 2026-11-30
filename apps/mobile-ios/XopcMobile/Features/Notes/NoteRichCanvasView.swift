import SwiftUI
import UIKit

/// Native WYSIWYG block + inline note editor canvas with floating 5-slot accessory capsule,
/// compact Aa formatting half-sheet, contextual table bar, and cursor-accurate block insertion.
struct NoteRichCanvasView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @Binding var title: String
    @Binding var markdown: String
    let configuration: GatewayConfiguration
    let noteID: String?
    let attachments: [NoteAttachment]
    var initialFocusBlock: Int?
    var externalRevision: Int = 0
    var undoTrigger: Int = 0
    var redoTrigger: Int = 0
    var onHistoryChange: (Bool, Bool) -> Void = { _, _ in }
    var onActiveBlockChange: (Int) -> Void = { _ in }
    var onRequestPhoto: () -> Void = {}
    var onRequestScan: () -> Void = {}
    var onRequestVoiceClip: () -> Void = {}
    var onRequestFile: () -> Void = {}
    var onOpenAttachment: (NoteAttachment) -> Void = { _ in }
    var onDismissEditing: () -> Void = {}

    private enum FocusField: Hashable {
        case title
        case block(String)
        case tableCell(String, Int, Int) // blockId, row (-1 = header), col
    }

    @State private var blocks: [NoteDocBlock] = []
    @State private var activeBlockIndex = 0
    @State private var lastSerialized = ""
    @State private var undoStack: [String] = []
    @State private var redoStack: [String] = []
    @State private var formatSheetOpen = false
    @State private var linkAlertOpen = false
    @State private var linkLabelDraft = ""
    @State private var linkURLDraft = ""
    @FocusState private var focusedField: FocusField?

    private var activeBlock: NoteDocBlock? {
        blocks.indices.contains(activeBlockIndex) ? blocks[activeBlockIndex] : nil
    }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    TextField("标题", text: $title, axis: .vertical)
                        .font(.title.bold())
                        .foregroundStyle(mobileTheme.foreground)
                        .focused($focusedField, equals: .title)
                        .submitLabel(.next)
                        .accessibilityIdentifier("note-canvas-title")
                        .onChange(of: title) { _, newValue in
                            if newValue.contains("\n") {
                                title = newValue.replacingOccurrences(of: "\n", with: "")
                                focusBlock(at: 0)
                            }
                        }

                    ForEach(Array(blocks.enumerated()), id: \.element.id) { index, block in
                        blockRow(block: block, index: index)
                            .id(block.id)
                    }

                    // Tap canvas bottom whitespace to focus/create trailing paragraph
                    Color.clear
                        .frame(maxWidth: .infinity, minHeight: 140)
                        .contentShape(Rectangle())
                        .onTapGesture {
                            focusOrAppendTrailingParagraph()
                        }
                }
                .padding(.horizontal, 20)
                .padding(.top, 10)
                .padding(.bottom, 32)
                .frame(maxWidth: 740, alignment: .leading)
                .frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: activeBlockIndex) { _, newIndex in
                onActiveBlockChange(newIndex)
                if blocks.indices.contains(newIndex) {
                    let id = blocks[newIndex].id
                    MobileMotion.perform(MobileMotion.microDuration, reduceMotion: reduceMotion) {
                        proxy.scrollTo(id, anchor: .center)
                    }
                }
            }
        }
        .background(mobileTheme.canvas)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            floatingAccessoryCapsule
        }
        .sheet(isPresented: $formatSheetOpen) {
            NoteFormatHalfSheet(
                activeBlock: activeBlock,
                onApplyBlockKind: { kind, level in applyBlockStyle(kind: kind, level: level) },
                onToggleInline: { prefix, suffix, placeholder in applyInlineWrap(prefix: prefix, suffix: suffix, placeholder: placeholder) },
                onApplyHighlight: { tone in applyHighlight(tone: tone) },
                onInsertLink: {
                    formatSheetOpen = false
                    linkLabelDraft = ""
                    linkURLDraft = ""
                    linkAlertOpen = true
                },
                onAdjustIndent: { delta in adjustIndent(delta: delta) }
            )
            .presentationDetents([.height(300)])
            .presentationDragIndicator(.visible)
        }
        .alert("插入链接", isPresented: $linkAlertOpen) {
            TextField("显示文字", text: $linkLabelDraft)
            TextField("https://example.com", text: $linkURLDraft)
                .keyboardType(.URL)
                .textInputAutocapitalization(.never)
            Button("取消", role: .cancel) {}
            Button("插入") { insertLinkIntoActiveBlock() }
        } message: {
            Text("链接将插入到当前段落末尾。")
        }
        .onAppear {
            hydrate(from: markdown, resetHistory: true)
            if let initialFocusBlock, blocks.indices.contains(initialFocusBlock) {
                focusBlock(at: initialFocusBlock)
            } else if title.isEmpty, markdown.isEmpty {
                focusedField = .title
            } else if !blocks.isEmpty {
                focusBlock(at: min(max(0, initialFocusBlock ?? 0), blocks.count - 1))
            }
        }
        .onChange(of: externalRevision) { _, _ in
            if markdown != lastSerialized {
                hydrate(from: markdown, resetHistory: false)
            }
        }
        .onChange(of: markdown) { _, newValue in
            if newValue != lastSerialized {
                hydrate(from: newValue, resetHistory: false)
            }
        }
        .onChange(of: undoTrigger) { _, newValue in
            if newValue > 0 { performUndo() }
        }
        .onChange(of: redoTrigger) { _, newValue in
            if newValue > 0 { performRedo() }
        }
    }

    // MARK: - Block Views

    @ViewBuilder
    private func blockRow(block: NoteDocBlock, index: Int) -> some View {
        let isFocused = focusedField == .block(block.id)
        switch block.kind {
        case .paragraph:
            editableTextBlock(block: block, index: index, isFocused: isFocused, font: .body, placeholder: index == 0 ? "开始记录…" : "输入内容…")
        case .heading:
            let style: MobileTextStyle = block.level == 1 ? .heading : block.level == 2 ? .heading2 : .sectionTitle
            editableTextBlock(
                block: block,
                index: index,
                isFocused: isFocused,
                font: .system(size: style.size, weight: style.weight),
                placeholder: "标题 \(max(1, block.level))"
            )
            .padding(.top, block.level <= 2 ? 6 : 2)
        case .todo:
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Button {
                    let generator = UIImpactFeedbackGenerator(style: .light)
                    generator.impactOccurred()
                    var next = blocks
                    guard next.indices.contains(index) else { return }
                    next[index].checked.toggle()
                    commit(next, recordUndo: true)
                } label: {
                    Image(systemName: block.checked ? "checkmark.circle.fill" : "circle")
                        .font(.body)
                        .foregroundStyle(block.checked ? mobileTheme.action : mobileTheme.secondary)
                        .frame(width: 24, height: 24)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(block.checked ? "已完成" : "未完成")

                editableTextBlock(
                    block: block,
                    index: index,
                    isFocused: isFocused,
                    font: .body,
                    placeholder: "待办事项…",
                    strikethrough: block.checked,
                    dimmed: block.checked
                )
            }
            .padding(.leading, CGFloat(min(max(block.level, 0), 3)) * 16)
        case .bullet:
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text("•")
                    .font(.body.weight(.semibold))
                    .foregroundStyle(mobileTheme.secondary)
                    .frame(width: 14, alignment: .center)
                editableTextBlock(block: block, index: index, isFocused: isFocused, font: .body, placeholder: "列表项…")
            }
            .padding(.leading, CGFloat(min(max(block.level, 0), 3)) * 16)
        case .numbered:
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text("\(max(1, block.order)).")
                    .font(.body.monospacedDigit())
                    .foregroundStyle(mobileTheme.secondary)
                editableTextBlock(block: block, index: index, isFocused: isFocused, font: .body, placeholder: "编号项…")
            }
            .padding(.leading, CGFloat(min(max(block.level, 0), 3)) * 16)
        case .quote:
            HStack(alignment: .top, spacing: 10) {
                RoundedRectangle(cornerRadius: 2)
                    .fill(mobileTheme.action.opacity(0.55))
                    .frame(width: 3)
                editableTextBlock(block: block, index: index, isFocused: isFocused, font: .body, placeholder: "引用内容…", dimmed: true)
            }
            .padding(.vertical, 2)
        case .callout:
            calloutBlockView(block: block, index: index, isFocused: isFocused)
        case .code:
            codeBlockView(block: block, index: index)
        case .table:
            tableBlockView(block: block, index: index)
        case .divider:
            HStack(spacing: 10) {
                Divider()
                if activeBlockIndex == index {
                    Button {
                        deleteBlock(at: index)
                    } label: {
                        Image(systemName: "trash")
                            .font(.caption)
                            .foregroundStyle(mobileTheme.danger)
                            .padding(6)
                            .background(mobileTheme.dangerSoft, in: .circle)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("删除分割线")
                }
            }
            .padding(.vertical, 8)
            .contentShape(Rectangle())
            .onTapGesture {
                activeBlockIndex = index
                focusedField = nil
            }
        case .image:
            imageBlockView(block: block, index: index)
        case .attachment:
            attachmentBlockView(block: block, index: index)
        }
    }

    @ViewBuilder
    private func editableTextBlock(
        block: NoteDocBlock,
        index: Int,
        isFocused: Bool,
        font: Font,
        placeholder: String,
        strikethrough: Bool = false,
        dimmed: Bool = false
    ) -> some View {
        if isFocused {
            TextField(placeholder, text: bindingForBlockText(index: index), axis: .vertical)
                .font(font)
                .foregroundStyle(dimmed ? mobileTheme.secondary : mobileTheme.foreground)
                .strikethrough(strikethrough)
                .focused($focusedField, equals: .block(block.id))
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityIdentifier("note-block-editor-\(index)")
        } else {
            Group {
                if block.text.isEmpty {
                    Text(placeholder)
                        .font(font)
                        .foregroundStyle(mobileTheme.tertiary)
                } else {
                    Text(NoteMarkdownCodec.renderInlineAttributedString(
                        block.text,
                        dark: colorScheme == .dark,
                        accentColor: mobileTheme.action,
                        codeBackground: mobileTheme.grouped
                    ))
                    .font(font)
                    .strikethrough(strikethrough)
                    .foregroundStyle(dimmed ? mobileTheme.secondary : mobileTheme.foreground)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
            .onTapGesture {
                focusBlock(at: index)
            }
            .accessibilityIdentifier("note-block-preview-\(index)")
        }
    }

    private func calloutBlockView(block: NoteDocBlock, index: Int, isFocused: Bool) -> some View {
        let dark = colorScheme == .dark
        let tint = block.calloutKind.tintColor(dark: dark)
        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Menu {
                    ForEach(NoteCalloutKind.allCases) { kind in
                        Button {
                            var next = blocks
                            guard next.indices.contains(index) else { return }
                            next[index].calloutKind = kind
                            commit(next, recordUndo: true)
                        } label: {
                            Label(kind.title, systemImage: kind.systemImage)
                        }
                    }
                } label: {
                    HStack(spacing: 5) {
                        Image(systemName: block.calloutKind.systemImage)
                            .font(.subheadline.weight(.semibold))
                        Text(block.calloutKind.title)
                            .font(.subheadline.weight(.semibold))
                        Image(systemName: "chevron.down")
                            .font(.caption2)
                    }
                    .foregroundStyle(tint)
                }
                Spacer()
                if activeBlockIndex == index {
                    Button {
                        deleteBlock(at: index)
                    } label: {
                        Image(systemName: "trash")
                            .font(.caption)
                            .foregroundStyle(mobileTheme.secondary)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("删除提示卡片")
                }
            }
            editableTextBlock(block: block, index: index, isFocused: isFocused, font: .body, placeholder: "输入提示内容…")
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(block.calloutKind.backgroundColor(dark: dark), in: .rect(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm)))
        .onTapGesture {
            focusBlock(at: index)
        }
    }

    private func codeBlockView(block: NoteDocBlock, index: Int) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                TextField("语言", text: Binding(
                    get: { blocks.indices.contains(index) ? blocks[index].language : "" },
                    set: { newValue in
                        var next = blocks
                        guard next.indices.contains(index) else { return }
                        next[index].language = newValue.trimmingCharacters(in: .whitespacesAndNewlines)
                        commit(next, recordUndo: true)
                    }
                ))
                .font(.caption.monospaced())
                .foregroundStyle(mobileTheme.secondary)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .frame(maxWidth: 120)

                Spacer()

                Button {
                    UIPasteboard.general.string = block.text
                } label: {
                    Image(systemName: "doc.on.doc")
                        .font(.caption)
                        .foregroundStyle(mobileTheme.secondary)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("复制代码")

                Button {
                    deleteBlock(at: index)
                } label: {
                    Image(systemName: "trash")
                        .font(.caption)
                        .foregroundStyle(mobileTheme.danger)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("删除代码块")
            }

            TextField("输入代码…", text: bindingForRawMultilineText(index: index), axis: .vertical)
                .font(.system(.footnote, design: .monospaced))
                .foregroundStyle(mobileTheme.foreground)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .focused($focusedField, equals: .block(block.id))
                .onTapGesture { activeBlockIndex = index }
        }
        .padding(12)
        .background(mobileTheme.grouped, in: .rect(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm)))
        .onTapGesture { activeBlockIndex = index }
    }

    private func tableBlockView(block: NoteDocBlock, index: Int) -> some View {
        let colCount = max(1, block.headers.count)
        return VStack(alignment: .leading, spacing: 6) {
            ScrollView(.horizontal, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 4) {
                    // Header Row
                    HStack(spacing: 4) {
                        ForEach(0 ..< colCount, id: \.self) { col in
                            TextField("列 \(col + 1)", text: bindingForTableHeader(blockIndex: index, col: col))
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(mobileTheme.foreground)
                                .focused($focusedField, equals: .tableCell(block.id, -1, col))
                                .padding(.horizontal, 10)
                                .padding(.vertical, 8)
                                .frame(minWidth: 110, alignment: .leading)
                                .background(mobileTheme.active.opacity(0.65), in: .rect(cornerRadius: 6))
                                .onTapGesture { activeBlockIndex = index }
                        }
                    }

                    // Body Rows
                    ForEach(Array(block.rows.enumerated()), id: \.offset) { rowIdx, _ in
                        HStack(spacing: 4) {
                            ForEach(0 ..< colCount, id: \.self) { col in
                                TextField("内容", text: bindingForTableCell(blockIndex: index, row: rowIdx, col: col))
                                    .font(.subheadline)
                                    .foregroundStyle(mobileTheme.foreground)
                                    .focused($focusedField, equals: .tableCell(block.id, rowIdx, col))
                                    .padding(.horizontal, 10)
                                    .padding(.vertical, 8)
                                    .frame(minWidth: 110, alignment: .leading)
                                    .background(mobileTheme.panel, in: .rect(cornerRadius: 6))
                                    .onTapGesture { activeBlockIndex = index }
                            }
                        }
                    }
                }
                .padding(8)
            }
            .background(mobileTheme.grouped, in: .rect(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm)))
            .onTapGesture { activeBlockIndex = index }
        }
        .accessibilityIdentifier("note-table-editor-\(index)")
    }

    private func imageBlockView(block: NoteDocBlock, index: Int) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            MarkdownImageView(
                alt: block.alt,
                source: block.href,
                configuration: configuration,
                conversationID: nil,
                compact: block.compactImage
            )
            HStack(spacing: 8) {
                Button {
                    var next = blocks
                    guard next.indices.contains(index) else { return }
                    next[index].compactImage.toggle()
                    commit(next, recordUndo: true)
                } label: {
                    Label(block.compactImage ? "切换大图" : "切换缩略图",
                          systemImage: block.compactImage ? "arrow.up.left.and.arrow.down.right" : "arrow.down.right.and.arrow.up.left")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(mobileTheme.action)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(mobileTheme.active, in: .capsule)
                }
                .buttonStyle(.plain)

                Button {
                    deleteBlock(at: index)
                } label: {
                    Label("删除", systemImage: "trash")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(mobileTheme.danger)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(mobileTheme.dangerSoft, in: .capsule)
                }
                .buttonStyle(.plain)
            }
        }
        .onTapGesture {
            activeBlockIndex = index
            focusedField = nil
        }
    }

    private func attachmentBlockView(block: NoteDocBlock, index: Int) -> some View {
        let attachmentID = NoteMarkdownCodec.noteAttachmentID(from: block.href)
        let matched = attachmentID.flatMap { id in attachments.first(where: { $0.id == id }) }
        return HStack(spacing: 8) {
            if let matched, let noteID {
                if matched.mimeType.hasPrefix("audio/") || matched.type == "audio" {
                    NoteAudioPlayerView(
                        configuration: configuration,
                        noteID: noteID,
                        attachment: matched,
                        showsFileName: true
                    )
                } else {
                    Button {
                        onOpenAttachment(matched)
                    } label: {
                        HStack(spacing: 10) {
                            Image(systemName: "paperclip")
                                .foregroundStyle(mobileTheme.action)
                            Text(matched.fileName)
                                .mobileTextStyle(.rowTitle)
                                .foregroundStyle(mobileTheme.foreground)
                                .lineLimit(1)
                            Spacer()
                        }
                        .padding(.horizontal, 12)
                        .padding(.vertical, 10)
                        .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(12)))
                    }
                    .buttonStyle(.plain)
                }
            } else {
                HStack(spacing: 8) {
                    Image(systemName: "paperclip")
                        .foregroundStyle(mobileTheme.action)
                    Text(verbatim: block.alt.isEmpty ? block.text : block.alt)
                        .mobileTextStyle(.secondary)
                        .foregroundStyle(mobileTheme.foreground)
                        .lineLimit(1)
                    Spacer()
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 10)
                .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(12)))
            }

            Button {
                deleteBlock(at: index)
            } label: {
                Image(systemName: "xmark.circle.fill")
                    .font(.body)
                    .foregroundStyle(mobileTheme.secondary)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("移除附件引用")
        }
        .onTapGesture {
            activeBlockIndex = index
            focusedField = nil
        }
    }

    // MARK: - Floating 5-Slot Keyboard Accessory Capsule / Table Context Bar

    @ViewBuilder
    private var floatingAccessoryCapsule: some View {
        Group {
            if activeBlock?.kind == .table {
                tableContextCapsule
            } else {
                fiveSlotAccessoryCapsule
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
    }

    private var fiveSlotAccessoryCapsule: some View {
        HStack(spacing: 4) {
            // Slot 1: Aa (tap opens half-sheet, long press quick-style menu)
            Button {
                formatSheetOpen = true
            } label: {
                Text("Aa")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(mobileTheme.foreground)
                    .frame(minWidth: 44, minHeight: 38)
                    .contentShape(.capsule)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("文字格式")
            .accessibilityIdentifier("note-accessory-format")
            .contextMenu {
                Button("一级标题 (H1)") { applyBlockStyle(kind: .heading, level: 1) }
                Button("二级标题 (H2)") { applyBlockStyle(kind: .heading, level: 2) }
                Button("三级标题 (H3)") { applyBlockStyle(kind: .heading, level: 3) }
                Button("正文") { applyBlockStyle(kind: .paragraph, level: 0) }
                Divider()
                Button("粗体", systemImage: "bold") { applyInlineWrap(prefix: "**", suffix: "**", placeholder: "粗体") }
                Button("斜体", systemImage: "italic") { applyInlineWrap(prefix: "*", suffix: "*", placeholder: "斜体") }
                Button("暖黄高亮", systemImage: "highlighter") { applyHighlight(tone: .amber) }
                Divider()
                Button("引用", systemImage: "quote.opening") { applyBlockStyle(kind: .quote, level: 0) }
                Button("提示卡片", systemImage: "info.circle") { applyBlockStyle(kind: .callout, level: 0) }
            }

            // Slot 2: ☑ Checklist toggle
            Button {
                let generator = UIImpactFeedbackGenerator(style: .light)
                generator.impactOccurred()
                toggleTodoOnActiveBlock()
            } label: {
                Image(systemName: activeBlock?.kind == .todo ? "checkmark.circle.fill" : "checklist")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(activeBlock?.kind == .todo ? mobileTheme.action : mobileTheme.foreground)
                    .frame(minWidth: 44, minHeight: 38)
                    .contentShape(.capsule)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("待办清单")
            .accessibilityIdentifier("note-accessory-todo")

            // Slot 3: ⊞ Table insert
            Button {
                insertStructuredBlock(.table)
            } label: {
                Image(systemName: "tablecells")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(mobileTheme.foreground)
                    .frame(minWidth: 44, minHeight: 38)
                    .contentShape(.capsule)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("插入表格")
            .accessibilityIdentifier("note-accessory-table")

            // Slot 4: ＋ Insert Menu (Photos, Scan, Voice Clip, File, Table, Callout, Code, Link, Divider)
            Menu {
                Section("媒体与附件") {
                    Button("照片", systemImage: "photo") { onRequestPhoto() }
                    if NoteDocumentScannerView.isSupported {
                        Button("扫描文档 / 拍照", systemImage: "doc.viewfinder") { onRequestScan() }
                    }
                    Button("语音片段", systemImage: "mic") { onRequestVoiceClip() }
                    Button("本地文件", systemImage: "paperclip") { onRequestFile() }
                }
                Section("内容块") {
                    Button("表格 (2×2)", systemImage: "tablecells") { insertStructuredBlock(.table) }
                    Button("提示卡片", systemImage: "info.circle") { insertStructuredBlock(.callout) }
                    Button("代码块", systemImage: "chevron.left.forwardslash.chevron.right") { insertStructuredBlock(.code) }
                    Button("链接", systemImage: "link") {
                        linkLabelDraft = ""
                        linkURLDraft = ""
                        linkAlertOpen = true
                    }
                    Button("分割线", systemImage: "minus") { insertStructuredBlock(.divider) }
                }
            } label: {
                Image(systemName: "plus")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(mobileTheme.action)
                    .frame(minWidth: 44, minHeight: 38)
                    .background(mobileTheme.active, in: .circle)
            }
            .accessibilityLabel("插入内容")
            .accessibilityIdentifier("note-accessory-insert")

            Rectangle()
                .fill(mobileTheme.tertiary.opacity(0.35))
                .frame(width: 1, height: 20)
                .padding(.horizontal, 4)

            // Slot 5: ⌨↓ Dismiss keyboard & exit editing
            Button {
                focusedField = nil
                onDismissEditing()
            } label: {
                Image(systemName: "keyboard.chevron.compact.down")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(mobileTheme.secondary)
                    .frame(minWidth: 44, minHeight: 38)
                    .contentShape(.capsule)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("收起键盘")
            .accessibilityIdentifier("note-accessory-dismiss")
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 5)
        .background(.ultraThinMaterial, in: .capsule)
        .accessibilityIdentifier("note-accessory-capsule")
    }

    private var tableContextCapsule: some View {
        HStack(spacing: 4) {
            tableActionButton("+行") { mutateActiveTable { addTableRow(&$0) } }
            tableActionButton("+列") { mutateActiveTable { addTableColumn(&$0) } }
            tableActionButton("-行") { mutateActiveTable { removeTableRow(&$0) } }
            tableActionButton("-列") { mutateActiveTable { removeTableColumn(&$0) } }
            tableActionButton("删表", destructive: true) { deleteBlock(at: activeBlockIndex) }

            Rectangle()
                .fill(mobileTheme.tertiary.opacity(0.35))
                .frame(width: 1, height: 20)
                .padding(.horizontal, 2)

            Button {
                focusedField = nil
                onDismissEditing()
            } label: {
                Image(systemName: "keyboard.chevron.compact.down")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(mobileTheme.secondary)
                    .frame(minWidth: 36, minHeight: 36)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("收起键盘")
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 5)
        .background(.ultraThinMaterial, in: .capsule)
        .accessibilityIdentifier("note-table-context-capsule")
    }

    private func tableActionButton(_ title: String, destructive: Bool = false, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.caption.weight(.semibold))
                .foregroundStyle(destructive ? mobileTheme.danger : mobileTheme.foreground)
                .padding(.horizontal, 10)
                .frame(minHeight: 36)
                .background(destructive ? mobileTheme.dangerSoft : mobileTheme.panel, in: .capsule)
        }
        .buttonStyle(.plain)
    }

    // MARK: - Document State & Mutations

    private func hydrate(from source: String, resetHistory: Bool) {
        lastSerialized = source
        blocks = NoteMarkdownCodec.parseNoteDocument(source)
        if activeBlockIndex >= blocks.count {
            activeBlockIndex = max(0, blocks.count - 1)
        }
        if resetHistory {
            undoStack = []
            redoStack = []
            onHistoryChange(false, false)
        }
        onActiveBlockChange(activeBlockIndex)
    }

    private func commit(_ nextBlocks: [NoteDocBlock], recordUndo: Bool) {
        let ensured = nextBlocks.isEmpty ? [NoteDocBlock.empty(kind: .paragraph)] : nextBlocks
        let serialized = NoteMarkdownCodec.serializeNoteDocument(ensured)
        blocks = ensured
        if serialized == lastSerialized { return }
        if recordUndo {
            undoStack.append(lastSerialized)
            if undoStack.count > 80 { undoStack.removeFirst() }
            redoStack.removeAll()
            onHistoryChange(!undoStack.isEmpty, !redoStack.isEmpty)
        }
        lastSerialized = serialized
        markdown = serialized
    }

    private func performUndo() {
        guard let previous = undoStack.popLast() else { return }
        redoStack.append(lastSerialized)
        onHistoryChange(!undoStack.isEmpty, !redoStack.isEmpty)
        hydrate(from: previous, resetHistory: false)
        markdown = previous
    }

    private func performRedo() {
        guard let next = redoStack.popLast() else { return }
        undoStack.append(lastSerialized)
        onHistoryChange(!undoStack.isEmpty, !redoStack.isEmpty)
        hydrate(from: next, resetHistory: false)
        markdown = next
    }

    private func focusBlock(at index: Int) {
        guard blocks.indices.contains(index) else { return }
        activeBlockIndex = index
        let block = blocks[index]
        if block.kind == .table {
            focusedField = .tableCell(block.id, 0, 0)
        } else if block.kind != .divider, block.kind != .image, block.kind != .attachment {
            focusedField = .block(block.id)
        } else {
            focusedField = nil
        }
    }

    private func focusOrAppendTrailingParagraph() {
        if let last = blocks.last, last.kind == .paragraph {
            focusBlock(at: blocks.count - 1)
            return
        }
        var next = blocks
        let newBlock = NoteDocBlock.empty(kind: .paragraph)
        next.append(newBlock)
        commit(next, recordUndo: true)
        focusBlock(at: next.count - 1)
    }

    private func bindingForBlockText(index: Int) -> Binding<String> {
        Binding(
            get: { blocks.indices.contains(index) ? blocks[index].text : "" },
            set: { newValue in
                guard blocks.indices.contains(index) else { return }
                let currentKind = blocks[index].kind
                // Split on newline for non-callout/quote blocks so Return naturally creates the next block
                if currentKind != .callout, currentKind != .quote, newValue.contains("\n") {
                    handleEnterSplit(at: index, newText: newValue)
                    return
                }
                var next = blocks
                next[index].text = newValue
                commit(next, recordUndo: true)
            }
        )
    }

    private func bindingForRawMultilineText(index: Int) -> Binding<String> {
        Binding(
            get: { blocks.indices.contains(index) ? blocks[index].text : "" },
            set: { newValue in
                var next = blocks
                guard next.indices.contains(index) else { return }
                next[index].text = newValue
                commit(next, recordUndo: true)
            }
        )
    }

    private func handleEnterSplit(at index: Int, newText: String) {
        guard blocks.indices.contains(index),
              let breakIdx = newText.firstIndex(of: "\n")
        else { return }
        let before = String(newText[..<breakIdx])
        let after = String(newText[newText.index(after: breakIdx)...])
        var next = blocks
        let current = next[index]

        // Pressing Enter on an empty list item exits the list back to paragraph
        if current.kind.isListLike, before.trimmingCharacters(in: .whitespaces).isEmpty, after.isEmpty {
            next[index].kind = .paragraph
            next[index].level = 0
            next[index].text = ""
            commit(next, recordUndo: true)
            focusBlock(at: index)
            return
        }

        next[index].text = before
        let nextBlock: NoteDocBlock = switch current.kind {
        case .todo:
            NoteDocBlock(kind: .todo, level: current.level, checked: false, text: after)
        case .bullet:
            NoteDocBlock(kind: .bullet, level: current.level, text: after)
        case .numbered:
            NoteDocBlock(kind: .numbered, level: current.level, order: current.order + 1, text: after)
        default:
            NoteDocBlock(kind: .paragraph, text: after)
        }
        next.insert(nextBlock, at: index + 1)
        commit(next, recordUndo: true)
        focusBlock(at: index + 1)
    }

    private func applyBlockStyle(kind: NoteBlockKind, level: Int) {
        guard blocks.indices.contains(activeBlockIndex) else { return }
        var next = blocks
        if kind == .code, next[activeBlockIndex].kind != .code {
            next[activeBlockIndex].kind = .code
            next[activeBlockIndex].language = ""
        } else if next[activeBlockIndex].kind == kind, kind != .heading || next[activeBlockIndex].level == level {
            next[activeBlockIndex].kind = .paragraph
            next[activeBlockIndex].level = 0
        } else {
            next[activeBlockIndex].kind = kind
            next[activeBlockIndex].level = level
            if kind == .callout {
                next[activeBlockIndex].calloutKind = .note
            }
        }
        commit(next, recordUndo: true)
        focusBlock(at: activeBlockIndex)
    }

    private func toggleTodoOnActiveBlock() {
        guard blocks.indices.contains(activeBlockIndex) else {
            insertStructuredBlock(.todo)
            return
        }
        var next = blocks
        if next[activeBlockIndex].kind == .todo {
            next[activeBlockIndex].kind = .paragraph
            next[activeBlockIndex].level = 0
        } else if next[activeBlockIndex].kind == .image || next[activeBlockIndex].kind == .table
            || next[activeBlockIndex].kind == .divider || next[activeBlockIndex].kind == .attachment
        {
            insertStructuredBlock(.todo)
            return
        } else {
            next[activeBlockIndex].kind = .todo
            next[activeBlockIndex].checked = false
        }
        commit(next, recordUndo: true)
        focusBlock(at: activeBlockIndex)
    }

    private func applyInlineWrap(prefix: String, suffix: String, placeholder: String) {
        guard blocks.indices.contains(activeBlockIndex) else { return }
        var next = blocks
        let current = next[activeBlockIndex].text
        if current.isEmpty {
            next[activeBlockIndex].text = prefix + placeholder + suffix
        } else {
            next[activeBlockIndex].text = NoteMarkdownCodec.wrapInlineMarkdown(
                current,
                start: 0,
                end: current.count,
                prefix: prefix,
                suffix: suffix,
                placeholder: placeholder
            )
        }
        commit(next, recordUndo: true)
    }

    private func applyHighlight(tone: NoteHighlightTone?) {
        guard blocks.indices.contains(activeBlockIndex) else { return }
        var next = blocks
        next[activeBlockIndex].text = NoteMarkdownCodec.applyHighlight(next[activeBlockIndex].text, tone: tone)
        commit(next, recordUndo: true)
    }

    private func adjustIndent(delta: Int) {
        guard blocks.indices.contains(activeBlockIndex) else { return }
        var next = blocks
        guard next[activeBlockIndex].kind.isListLike else { return }
        next[activeBlockIndex].level = min(3, max(0, next[activeBlockIndex].level + delta))
        commit(next, recordUndo: true)
    }

    private func insertStructuredBlock(_ kind: NoteBlockKind) {
        var next = blocks
        let inserted = NoteDocBlock.empty(kind: kind)
        let insertionIndex = min(activeBlockIndex + 1, next.count)
        next.insert(inserted, at: insertionIndex)
        if kind == .divider || kind == .table || kind == .code {
            let needsTrailing = insertionIndex == next.count - 1
            if needsTrailing {
                next.append(.empty(kind: .paragraph))
            }
        }
        commit(next, recordUndo: true)
        focusBlock(at: insertionIndex)
    }

    private func insertLinkIntoActiveBlock() {
        let url = linkURLDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !url.isEmpty else { return }
        let label = linkLabelDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        let markdownLink = "[\(label.isEmpty ? url : label)](\(url))"
        var next = blocks
        if next.indices.contains(activeBlockIndex),
           next[activeBlockIndex].kind != .table,
           next[activeBlockIndex].kind != .image,
           next[activeBlockIndex].kind != .divider
        {
            let existing = next[activeBlockIndex].text
            next[activeBlockIndex].text = existing.isEmpty ? markdownLink : "\(existing) \(markdownLink)"
        } else {
            let insertAt = min(activeBlockIndex + 1, next.count)
            next.insert(NoteDocBlock(kind: .paragraph, text: markdownLink), at: insertAt)
            activeBlockIndex = insertAt
        }
        commit(next, recordUndo: true)
    }

    private func deleteBlock(at index: Int) {
        guard blocks.indices.contains(index) else { return }
        var next = blocks
        next.remove(at: index)
        if next.isEmpty {
            next = [.empty(kind: .paragraph)]
        }
        let targetIndex = min(index, next.count - 1)
        commit(next, recordUndo: true)
        focusBlock(at: targetIndex)
    }

    // MARK: - Table Mutations

    private func bindingForTableHeader(blockIndex: Int, col: Int) -> Binding<String> {
        Binding(
            get: {
                guard blocks.indices.contains(blockIndex), col < blocks[blockIndex].headers.count else { return "" }
                return blocks[blockIndex].headers[col]
            },
            set: { newValue in
                var next = blocks
                guard next.indices.contains(blockIndex), col < next[blockIndex].headers.count else { return }
                next[blockIndex].headers[col] = newValue
                commit(next, recordUndo: true)
            }
        )
    }

    private func bindingForTableCell(blockIndex: Int, row: Int, col: Int) -> Binding<String> {
        Binding(
            get: {
                guard blocks.indices.contains(blockIndex),
                      row < blocks[blockIndex].rows.count,
                      col < blocks[blockIndex].rows[row].count
                else { return "" }
                return blocks[blockIndex].rows[row][col]
            },
            set: { newValue in
                var next = blocks
                guard next.indices.contains(blockIndex),
                      row < next[blockIndex].rows.count,
                      col < next[blockIndex].rows[row].count
                else { return }
                next[blockIndex].rows[row][col] = newValue
                commit(next, recordUndo: true)
            }
        )
    }

    private func mutateActiveTable(_ transform: (inout NoteDocBlock) -> Void) {
        guard blocks.indices.contains(activeBlockIndex), blocks[activeBlockIndex].kind == .table else { return }
        var next = blocks
        transform(&next[activeBlockIndex])
        commit(next, recordUndo: true)
    }

    private func addTableRow(_ block: inout NoteDocBlock) {
        let cols = max(1, block.headers.count)
        block.rows.append(Array(repeating: "", count: cols))
    }

    private func removeTableRow(_ block: inout NoteDocBlock) {
        guard block.rows.count > 1 else { return }
        block.rows.removeLast()
    }

    private func addTableColumn(_ block: inout NoteDocBlock) {
        block.headers.append("列 \(block.headers.count + 1)")
        block.alignments.append(.left)
        for idx in block.rows.indices {
            block.rows[idx].append("")
        }
    }

    private func removeTableColumn(_ block: inout NoteDocBlock) {
        guard block.headers.count > 1 else { return }
        block.headers.removeLast()
        if !block.alignments.isEmpty { block.alignments.removeLast() }
        for idx in block.rows.indices where !block.rows[idx].isEmpty {
            block.rows[idx].removeLast()
        }
    }
}

// MARK: - Compact Formatting Half-Sheet

private struct NoteFormatHalfSheet: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.dismiss) private var dismiss

    let activeBlock: NoteDocBlock?
    let onApplyBlockKind: (NoteBlockKind, Int) -> Void
    let onToggleInline: (String, String, String) -> Void
    let onApplyHighlight: (NoteHighlightTone?) -> Void
    let onInsertLink: () -> Void
    let onAdjustIndent: (Int) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Text("格式")
                    .font(.headline)
                    .foregroundStyle(mobileTheme.foreground)
                Spacer()
                Button("完成") { dismiss() }
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(mobileTheme.action)
            }

            // Row 1: Block styles (H1 / H2 / H3 / 正文 / 代码块)
            HStack(spacing: 8) {
                blockPill("H1", selected: activeBlock?.kind == .heading && activeBlock?.level == 1) {
                    onApplyBlockKind(.heading, 1)
                }
                blockPill("H2", selected: activeBlock?.kind == .heading && activeBlock?.level == 2) {
                    onApplyBlockKind(.heading, 2)
                }
                blockPill("H3", selected: activeBlock?.kind == .heading && activeBlock?.level == 3) {
                    onApplyBlockKind(.heading, 3)
                }
                blockPill("正文", selected: activeBlock?.kind == .paragraph) {
                    onApplyBlockKind(.paragraph, 0)
                }
                blockPill("代码", selected: activeBlock?.kind == .code) {
                    onApplyBlockKind(.code, 0)
                }
            }

            // Row 2: Inline styles (B / I / S / Code / Link)
            HStack(spacing: 8) {
                inlineButton("bold", label: "粗体") { onToggleInline("**", "**", "粗体") }
                inlineButton("italic", label: "斜体") { onToggleInline("*", "*", "斜体") }
                inlineButton("strikethrough", label: "删除线") { onToggleInline("~~", "~~", "删除线") }
                inlineButton("chevron.left.forwardslash.chevron.right", label: "行内代码") { onToggleInline("`", "`", "code") }
                inlineButton("link", label: "链接") { onInsertLink() }
            }

            // Row 3: 5 Two-Tone Semantic Highlights + Clear
            HStack(spacing: 10) {
                Text("高亮")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(mobileTheme.secondary)
                ForEach(NoteHighlightTone.allCases) { tone in
                    Button {
                        onApplyHighlight(tone)
                    } label: {
                        Circle()
                            .fill(tone.swatchColor)
                            .frame(width: 28, height: 28)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("\(tone.displayName)高亮")
                }
                Button {
                    onApplyHighlight(nil)
                } label: {
                    Image(systemName: "slash.circle")
                        .font(.subheadline)
                        .foregroundStyle(mobileTheme.secondary)
                        .frame(width: 28, height: 28)
                        .background(mobileTheme.grouped, in: .circle)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("清除高亮")
                Spacer()
            }

            // Row 4: Lists, Quote, Callout, Indent
            HStack(spacing: 8) {
                inlineButton("list.bullet", label: "无序列表", selected: activeBlock?.kind == .bullet) {
                    onApplyBlockKind(.bullet, 0)
                }
                inlineButton("list.number", label: "有序列表", selected: activeBlock?.kind == .numbered) {
                    onApplyBlockKind(.numbered, 0)
                }
                inlineButton("quote.opening", label: "引用", selected: activeBlock?.kind == .quote) {
                    onApplyBlockKind(.quote, 0)
                }
                inlineButton("info.circle", label: "提示卡片", selected: activeBlock?.kind == .callout) {
                    onApplyBlockKind(.callout, 0)
                }
                inlineButton("decrease.indent", label: "减少缩进") {
                    onAdjustIndent(-1)
                }
                inlineButton("increase.indent", label: "增加缩进") {
                    onAdjustIndent(1)
                }
            }
        }
        .padding(20)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(mobileTheme.panel)
    }

    private func blockPill(_ title: String, selected: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(selected ? mobileTheme.onAction : mobileTheme.foreground)
                .frame(maxWidth: .infinity, minHeight: 38)
                .background(selected ? mobileTheme.action : mobileTheme.grouped, in: .rect(cornerRadius: 10))
        }
        .buttonStyle(.plain)
    }

    private func inlineButton(_ systemImage: String, label: LocalizedStringKey, selected: Bool = false, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: systemImage)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(selected ? mobileTheme.onAction : mobileTheme.foreground)
                .frame(maxWidth: .infinity, minHeight: 38)
                .background(selected ? mobileTheme.action : mobileTheme.grouped, in: .rect(cornerRadius: 10))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }
}
