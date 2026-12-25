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

struct NoteAiEditSheet: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.dismiss) private var dismiss

    let configuration: GatewayConfiguration
    let noteID: String?
    let markdown: String
    let onEnsureNoteSaved: () async -> String?
    let onApply: (String) -> Void

    @State private var instruction = ""
    @State private var isLoading = false
    @State private var proposal: NoteAiEditResult?
    @State private var errorMessage: String?

    private let quickPrompts = ["润色文字并保持原意", "整理成清晰的要点结构", "提取待办清单", "总结核心结论"]

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            ForEach(quickPrompts, id: \.self) { prompt in
                                Button(prompt) {
                                    instruction = prompt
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
                                onApply(previewMarkdown)
                            } label: {
                                Text("应用修改")
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(mobileTheme.onAction)
                                    .frame(maxWidth: .infinity, minHeight: 44)
                                    .background(mobileTheme.action, in: .capsule)
                            }
                            .buttonStyle(.plain)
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
            errorMessage = "请先输入笔记内容再使用 AI 编辑"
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
}

// MARK: - Tags Sheet

struct NoteTagsSheet: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.dismiss) private var dismiss

    @State private var tagsText: String
    let onSave: ([String]) -> Void

    init(initialTags: [String], onSave: @escaping ([String]) -> Void) {
        _tagsText = State(initialValue: initialTags.joined(separator: ", "))
        self.onSave = onSave
    }

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 14) {
                Text("使用逗号或空格分隔多个标签")
                    .font(.caption)
                    .foregroundStyle(mobileTheme.secondary)
                TextField("例如：产品, 灵感, 待跟进", text: $tagsText)
                    .padding(12)
                    .background(mobileTheme.input, in: .rect(cornerRadius: mobileTheme.corner(12)))
                Spacer()
            }
            .padding(20)
            .background(mobileTheme.canvas)
            .navigationTitle("管理标签")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") {
                        let parsed = tagsText
                            .replacingOccurrences(of: "，", with: ",")
                            .split(whereSeparator: { $0 == "," || $0.isWhitespace })
                            .map { $0.trimmingCharacters(in: CharacterSet(charactersIn: "#")) }
                            .filter { !$0.isEmpty }
                        var unique: [String] = []
                        for tag in parsed where !unique.contains(tag) {
                            unique.append(tag)
                        }
                        onSave(unique)
                    }
                    .fontWeight(.semibold)
                }
            }
        }
    }
}
