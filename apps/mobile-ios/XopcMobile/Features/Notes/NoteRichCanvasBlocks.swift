import SwiftUI
import UIKit

extension NoteRichCanvasView {
    // MARK: - Block Views

    @ViewBuilder
    func blockRow(block: NoteDocBlock, index: Int) -> some View {
        let isFocused = focusedField == .block(block.id) || pendingBlockFocus == block.id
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
        case .todo, .bullet, .numbered:
            listBlockView(block: block, index: index, isFocused: isFocused)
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
            dividerBlockView(index: index)
        case .image:
            imageBlockView(block: block, index: index)
        case .attachment:
            attachmentBlockView(block: block, index: index)
        }
    }

    private func dividerBlockView(index: Int) -> some View {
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
    }

    @ViewBuilder
    private func listBlockView(block: NoteDocBlock, index: Int, isFocused: Bool) -> some View {
        switch block.kind {
        case .todo:
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Button {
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
        default:
            EmptyView()
        }
    }

    @ViewBuilder
    private func editableTextBlock(
        block: NoteDocBlock,
        index: Int,
        isFocused: Bool,
        font: Font,
        placeholder: LocalizedStringKey,
        strikethrough: Bool = false,
        dimmed: Bool = false
    ) -> some View {
        if isFocused || block.text.isEmpty {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                TextField(placeholder, text: bindingForBlockText(index: index), axis: .vertical)
                    .font(font)
                    .foregroundStyle(dimmed ? mobileTheme.secondary : mobileTheme.foreground)
                    .strikethrough(strikethrough)
                    .focused($focusedField, equals: .block(block.id))
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityIdentifier("note-block-editor-\(index)")
                    .onKeyPress(.delete) {
                        handleEmptyBlockBackspace(at: index) ? .handled : .ignored
                    }
                    .task(id: pendingBlockFocus) {
                        guard pendingBlockFocus == block.id else { return }
                        await Task.yield()
                        guard !Task.isCancelled, pendingBlockFocus == block.id else { return }
                        focusedField = .block(block.id)
                        try? await Task.sleep(for: .milliseconds(60))
                        guard !Task.isCancelled, pendingBlockFocus == block.id, focusedField != .block(block.id) else { return }
                        focusedField = .block(block.id)
                    }
                if isFocused, block.text.isEmpty, block.isStyledDemotable {
                    demoteBlockButton(index: index)
                }
            }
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
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
            .onTapGesture {
                focusBlock(at: index)
            }
            .accessibilityIdentifier("note-block-preview-\(index)")
        }
    }

    private func demoteBlockButton(index: Int) -> some View {
        Button {
            _ = handleEmptyBlockBackspace(at: index)
        } label: {
            Image(systemName: "arrow.uturn.backward")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(mobileTheme.tertiary)
                .frame(width: 24, height: 24)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("恢复为正文")
        .accessibilityIdentifier("note-block-demote-\(index)")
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
}

private extension NoteRichCanvasView {
    func imageBlockView(block: NoteDocBlock, index: Int) -> some View {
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

    func attachmentBlockView(block: NoteDocBlock, index: Int) -> some View {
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
                    attachmentButton(matched)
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

    func attachmentButton(_ attachment: NoteAttachment) -> some View {
        Button {
            onOpenAttachment(attachment)
        } label: {
            HStack(spacing: 10) {
                Image(systemName: "paperclip")
                    .foregroundStyle(mobileTheme.action)
                Text(attachment.fileName)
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
}
