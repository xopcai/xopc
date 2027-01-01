import SwiftUI

extension String {
    var noteStatusLabel: String {
        let key = switch self {
        case "inbox": "收件箱"
        case "processed": "已处理"
        case "archived": "已归档"
        case "trashed": "已删除"
        default: self
        }
        return AppLocalization.string(key, locale: AppLocalization.selectedLocale)
    }
}

// MARK: - Reading Outline & Search Sheet

struct NoteReadingTools: View {
    let parts: [MarkdownPart]
    let select: (UUID) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""

    private var entries: [NoteReadingEntry] {
        let search = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return parts.compactMap { part in
            switch part.block {
            case let .heading(level, text) where search.isEmpty:
                return NoteReadingEntry(id: part.id, text: NoteMarkdownCodec.stripInlineMarkdown(text), level: level)
            default:
                guard !search.isEmpty, let text = searchableText(part.block),
                      let match = text.range(of: search, options: [.caseInsensitive, .diacriticInsensitive])
                else { return nil }
                let leading = text[..<match.lowerBound].suffix(48)
                let trailing = text[match.upperBound...].prefix(72)
                let snippet = (leading.count < text.distance(from: text.startIndex, to: match.lowerBound) ? "…" : "")
                    + leading + text[match] + trailing
                return NoteReadingEntry(id: part.id, text: String(snippet), level: 0)
            }
        }
    }

    var body: some View {
        NavigationStack {
            List(entries) { entry in
                Button {
                    select(entry.id)
                } label: {
                    Text(entry.text)
                        .lineLimit(3)
                        .padding(.leading, CGFloat(max(0, entry.level - 1) * 10))
                }
            }
            .overlay {
                if entries.isEmpty {
                    ContentUnavailableView(query.isEmpty ? "暂无标题" : "没有匹配内容", systemImage: "doc.text.magnifyingglass")
                }
            }
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "搜索笔记正文")
            .navigationTitle(query.isEmpty ? "目录" : "查找结果")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("关闭") { dismiss() } } }
        }
    }

    private func searchableText(_ block: MarkdownBlock) -> String? {
        switch block {
        case let .heading(_, text), let .paragraph(text), let .bullet(_, text), let .numbered(_, _, text),
             let .quote(text), let .code(text), let .image(text, _): text
        case let .table(rows, _): rows.flatMap(\.cells).map(\.text).joined(separator: " ")
        case .math, .chart, .divider: nil
        }
    }
}

private struct NoteReadingEntry: Identifiable {
    let id: UUID
    let text: String
    let level: Int
}

// MARK: - AI Edit Sheet

enum NoteAiApplyMode: Equatable, Sendable {
    case replace
    case append
    case saveAsNew
}

struct NoteAiEditSheet: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.dismiss) private var dismiss

    let configuration: GatewayConfiguration
    let noteID: String?
    let markdown: String
    let onEnsureNoteSaved: () async -> String?
    let onApply: ([NotePatchOperation], NoteAiApplyMode) async throws -> Void

    @State private var instruction = ""
    @State private var isLoading = false
    @State private var applyingMode: NoteAiApplyMode?
    @State private var proposal: NoteAiEditResult?
    @State private var errorMessage: String?

    private let quickPrompts = ["润色文字并保持原意", "整理成清晰的要点结构", "提取待办清单", "总结核心结论"]

    var body: some View {
        let locale = AppLocalization.selectedLocale
        return NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            ForEach(quickPrompts, id: \.self) { promptKey in
                                let localizedPrompt = AppLocalization.string(promptKey, locale: locale)
                                Button(localizedPrompt) {
                                    instruction = localizedPrompt
                                }
                                .font(.caption.weight(.medium))
                                .foregroundStyle(mobileTheme.action)
                                .padding(.horizontal, 12)
                                .padding(.vertical, 7)
                                .background(mobileTheme.active, in: .capsule)
                                .buttonStyle(.plain)
                            }
                        }
                    }

                    TextField("告诉 AI 如何修改这篇笔记…", text: $instruction, axis: .vertical)
                        .lineLimit(2 ... 5)
                        .padding(12)
                        .background(mobileTheme.input, in: .rect(cornerRadius: mobileTheme.corner(12)))

                    Button {
                        Task { await runPreview() }
                    } label: {
                        HStack {
                            if isLoading {
                                ProgressView().controlSize(.small).tint(mobileTheme.onAction)
                            } else {
                                Image(systemName: "sparkles")
                            }
                            Text(isLoading ? "正在生成修改建议…" : "生成建议")
                                .font(.subheadline.weight(.semibold))
                        }
                        .foregroundStyle(mobileTheme.onAction)
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .background(mobileTheme.action, in: .capsule)
                    }
                    .buttonStyle(.plain)
                    .disabled(isLoading || instruction.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)

                    if let errorMessage {
                        Text(errorMessage)
                            .font(.caption)
                            .foregroundStyle(mobileTheme.danger)
                    }

                    if let proposal {
                        VStack(alignment: .leading, spacing: 10) {
                            Text(proposal.patch.summary.isEmpty ? proposal.message : proposal.patch.summary)
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(mobileTheme.foreground)

                            let previewMarkdown = NoteMarkdownCodec.applyNotePatch(
                                markdown: markdown,
                                operations: proposal.patch.operations
                            )
                            Text(previewMarkdown)
                                .font(.footnote)
                                .foregroundStyle(mobileTheme.secondary)
                                .lineLimit(12)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(12)
                                .background(mobileTheme.grouped, in: .rect(cornerRadius: mobileTheme.corner(10)))

                            Button {
                                Task { await apply(proposal.patch.operations, mode: .replace) }
                            } label: {
                                HStack(spacing: 6) {
                                    if applyingMode == .replace {
                                        ProgressView().controlSize(.small).tint(mobileTheme.onAction)
                                    }
                                    Text("替换原文")
                                        .font(.subheadline.weight(.semibold))
                                }
                                .foregroundStyle(mobileTheme.onAction)
                                .frame(maxWidth: .infinity, minHeight: 44)
                                .background(mobileTheme.action, in: .capsule)
                            }
                            .buttonStyle(.plain)
                            .disabled(applyingMode != nil)
                            .accessibilityIdentifier("note-ai-apply-replace")

                            HStack(spacing: 10) {
                                Button {
                                    Task { await apply(proposal.patch.operations, mode: .append) }
                                } label: {
                                    HStack(spacing: 6) {
                                        if applyingMode == .append {
                                            ProgressView().controlSize(.small)
                                        }
                                        Text("追加到末尾")
                                            .font(.subheadline.weight(.medium))
                                    }
                                    .foregroundStyle(mobileTheme.foreground)
                                    .frame(maxWidth: .infinity, minHeight: 40)
                                    .background(mobileTheme.grouped, in: .capsule)
                                }
                                .buttonStyle(.plain)
                                .disabled(applyingMode != nil)
                                .accessibilityIdentifier("note-ai-apply-append")

                                Button {
                                    Task { await apply(proposal.patch.operations, mode: .saveAsNew) }
                                } label: {
                                    HStack(spacing: 6) {
                                        if applyingMode == .saveAsNew {
                                            ProgressView().controlSize(.small)
                                        }
                                        Text("存为新笔记")
                                            .font(.subheadline.weight(.medium))
                                    }
                                    .foregroundStyle(mobileTheme.foreground)
                                    .frame(maxWidth: .infinity, minHeight: 40)
                                    .background(mobileTheme.grouped, in: .capsule)
                                }
                                .buttonStyle(.plain)
                                .disabled(applyingMode != nil)
                                .accessibilityIdentifier("note-ai-apply-save-new")
                            }
                        }
                        .padding(14)
                        .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(14)))
                    }
                }
                .padding(20)
            }
            .background(mobileTheme.canvas)
            .navigationTitle("AI 编辑")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("关闭") { dismiss() }
                }
            }
        }
    }

    @MainActor
    private func runPreview() async {
        let trimmed = instruction.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        isLoading = true
        errorMessage = nil
        defer { isLoading = false }
        let resolvedID: String? = if let noteID {
            noteID
        } else {
            await onEnsureNoteSaved()
        }
        guard let targetID = resolvedID else {
            errorMessage = AppLocalization.string("请先输入笔记内容再使用 AI 编辑", locale: AppLocalization.selectedLocale)
            return
        }
        do {
            proposal = try await GatewayClient(configuration: configuration).previewNoteAiEdit(
                noteID: targetID,
                instruction: trimmed,
                markdown: markdown
            )
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    @MainActor
    private func apply(_ operations: [NotePatchOperation], mode: NoteAiApplyMode) async {
        guard applyingMode == nil else { return }
        applyingMode = mode
        errorMessage = nil
        defer { applyingMode = nil }
        do {
            try await onApply(operations, mode)
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}

// MARK: - Chip-Based Tags Sheet

struct NoteTagsSheet: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.dismiss) private var dismiss

    @State private var activeTags: [String]
    @State private var draftTag = ""
    let suggestedTags: [String]
    let onSave: ([String]) -> Void

    init(initialTags: [String], suggestedTags: [String] = [], onSave: @escaping ([String]) -> Void) {
        _activeTags = State(initialValue: Self.deduplicated(initialTags))
        self.suggestedTags = Self.deduplicated(suggestedTags)
        self.onSave = onSave
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("已选标签")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(mobileTheme.secondary)
                        if activeTags.isEmpty {
                            Text("暂未添加标签，输入或轻点下方已有标签添加")
                                .font(.caption)
                                .foregroundStyle(mobileTheme.tertiary)
                                .padding(.vertical, 4)
                        } else {
                            NoteTagFlowLayout(spacing: 8) {
                                ForEach(activeTags, id: \.self) { tag in
                                    Button {
                                        activeTags.removeAll { $0 == tag }
                                    } label: {
                                        HStack(spacing: 4) {
                                            Text("#\(tag)")
                                                .font(.caption.weight(.medium))
                                            Image(systemName: "xmark")
                                                .font(.caption2.weight(.semibold))
                                        }
                                        .foregroundStyle(mobileTheme.action)
                                        .padding(.horizontal, 10)
                                        .frame(minHeight: 30)
                                        .background(mobileTheme.active, in: .capsule)
                                    }
                                    .buttonStyle(.plain)
                                    .accessibilityLabel("移除标签 \(tag)")
                                    .accessibilityIdentifier("note-tag-active-\(tag)")
                                }
                            }
                        }
                    }

                    HStack(spacing: 8) {
                        TextField("输入标签，支持逗号分隔…", text: $draftTag)
                            .submitLabel(.done)
                            .onSubmit { addDraftTags() }
                            .padding(.horizontal, 12)
                            .frame(minHeight: 40)
                            .background(mobileTheme.input, in: .rect(cornerRadius: mobileTheme.corner(12)))
                            .accessibilityIdentifier("note-tags-input")

                        Button {
                            addDraftTags()
                        } label: {
                            Text("添加")
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(mobileTheme.onAction)
                                .padding(.horizontal, 14)
                                .frame(minHeight: 40)
                                .background(mobileTheme.action, in: .capsule)
                        }
                        .buttonStyle(.plain)
                        .disabled(Self.parseTagTokens(draftTag).isEmpty)
                        .opacity(Self.parseTagTokens(draftTag).isEmpty ? MobileDesignTokens.disabledOpacity : 1)
                        .accessibilityIdentifier("note-tags-add")
                    }

                    let remainingSuggested = Self.unselectedSuggestedTags(
                        suggestedTags: suggestedTags,
                        activeTags: activeTags
                    )
                    if !remainingSuggested.isEmpty {
                        VStack(alignment: .leading, spacing: 8) {
                            Text("常用标签")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(mobileTheme.secondary)
                            NoteTagFlowLayout(spacing: 8) {
                                ForEach(remainingSuggested, id: \.self) { tag in
                                    Button {
                                        if !activeTags.contains(tag) {
                                            activeTags.append(tag)
                                        }
                                    } label: {
                                        HStack(spacing: 4) {
                                            Image(systemName: "plus")
                                                .font(.caption2.weight(.semibold))
                                            Text("#\(tag)")
                                                .font(.caption.weight(.medium))
                                        }
                                        .foregroundStyle(mobileTheme.foreground)
                                        .padding(.horizontal, 10)
                                        .frame(minHeight: 30)
                                        .background(mobileTheme.panel, in: .capsule)
                                    }
                                    .buttonStyle(.plain)
                                    .accessibilityIdentifier("note-tag-suggested-\(tag)")
                                }
                            }
                        }
                    }
                }
                .padding(20)
            }
            .background(mobileTheme.canvas)
            .navigationTitle("管理标签")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") {
                        let finalTags = Self.mergedTags(existing: activeTags, pendingDraft: draftTag)
                        activeTags = finalTags
                        draftTag = ""
                        onSave(finalTags)
                    }
                    .fontWeight(.semibold)
                    .accessibilityIdentifier("note-tags-save")
                }
            }
        }
    }

    private func addDraftTags() {
        activeTags = Self.mergedTags(existing: activeTags, pendingDraft: draftTag)
        draftTag = ""
    }

    nonisolated static func mergedTags(existing: [String], pendingDraft: String) -> [String] {
        deduplicated(existing + parseTagTokens(pendingDraft))
    }

    nonisolated static func unselectedSuggestedTags(suggestedTags: [String], activeTags: [String]) -> [String] {
        let activeSet = Set(deduplicated(activeTags))
        return deduplicated(suggestedTags).filter { !activeSet.contains($0) }
    }

    nonisolated static func parseTagTokens(_ raw: String) -> [String] {
        let tokens = raw
            .replacingOccurrences(of: "，", with: ",")
            .replacingOccurrences(of: "、", with: ",")
            .split(whereSeparator: { $0 == "," || $0.isWhitespace })
            .map { token -> String in
                let stripped = token.drop(while: { $0 == "#" || $0 == "＃" })
                return String(stripped).trimmingCharacters(in: .whitespacesAndNewlines)
            }
            .filter { !$0.isEmpty }
        return deduplicated(tokens)
    }

    private nonisolated static func deduplicated(_ tags: [String]) -> [String] {
        var unique: [String] = []
        for tag in tags {
            let trimmed = tag.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty, !unique.contains(trimmed) {
                unique.append(trimmed)
            }
        }
        return unique
    }
}
