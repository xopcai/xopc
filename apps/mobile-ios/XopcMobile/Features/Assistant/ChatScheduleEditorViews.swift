import SwiftUI

struct ChatScheduleStopSuggestion: Identifiable {
    let id: String
    let label: String
    let value: String
}

struct ChatSchedulePromptEditorView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.dismiss) private var dismiss
    @Environment(\.locale) private var locale
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    let title: LocalizedStringKey
    let subtitle: LocalizedStringKey
    let placeholder: LocalizedStringKey
    let allowsSkills: Bool
    let suggestions: [ChatScheduleStopSuggestion]
    let skills: [ComposerPaletteItem]
    @Binding var text: String

    @FocusState private var isFocused: Bool
    @State private var showingAllSkills = false

    private var skillDisplayNames: [String: String] {
        var map: [String: String] = [:]
        for item in skills where item.id.hasPrefix("skill:") {
            map[String(item.id.dropFirst(6))] = item.title
        }
        return map
    }

    private var extracted: (skills: [String], body: String) {
        ChatScheduleFormatting.extractSkills(from: text)
    }

    private var activeSlashRange: (range: Range<String.Index>, query: String)? {
        guard allowsSkills, let token = ComposerPaletteToken.atCaret(in: text, utf16Offset: text.utf16.count) else {
            return nil
        }
        return (token.range, token.query)
    }

    private var filteredSkills: [ComposerPaletteItem] {
        guard allowsSkills else { return [] }
        let chosen = Set(extracted.skills)
        let query = activeSlashRange?.query ?? ""
        return Array(
            skills.compactMap { item -> (ComposerPaletteItem, Int)? in
                guard item.id.hasPrefix("skill:") else { return nil }
                let canonical = String(item.id.dropFirst(6))
                guard !chosen.contains(canonical), let score = item.rank(for: query) else { return nil }
                return (item, score)
            }
            .sorted { $0.1 < $1.1 }
            .prefix(12)
            .map(\.0)
        )
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(subtitle)
                .font(.footnote)
                .foregroundStyle(mobileTheme.secondary)
                .fixedSize(horizontal: false, vertical: true)

            if allowsSkills, !extracted.skills.isEmpty {
                ChatScheduleSkillPillsView(
                    skills: extracted.skills,
                    displayNames: skillDisplayNames,
                    onRemove: removeSkill
                )
            }

            if !suggestions.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(suggestions) { item in
                            Button {
                                text = item.value
                            } label: {
                                Text(verbatim: item.label)
                                    .font(.caption.weight(.medium))
                                    .foregroundStyle(mobileTheme.actionFg)
                                    .padding(.horizontal, 10)
                                    .frame(minHeight: 32)
                                    .background(mobileTheme.accentSoft, in: Capsule())
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
            }

            ZStack(alignment: .topLeading) {
                TextEditor(text: $text)
                    .font(.body)
                    .foregroundStyle(mobileTheme.foreground)
                    .scrollContentBackground(.hidden)
                    .focused($isFocused)
                    .padding(10)
                if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    Text(placeholder)
                        .font(.body)
                        .foregroundStyle(mobileTheme.tertiary)
                        .padding(.horizontal, 15)
                        .padding(.vertical, 18)
                        .allowsHitTesting(false)
                }
            }
            .frame(maxWidth: .infinity, minHeight: 160, maxHeight: .infinity)
            .background(
                mobileTheme.panel,
                in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous)
            )

            if allowsSkills {
                skillPickerBar
            }
        }
        .padding(.horizontal, MobileDesignTokens.sheetPaddingX)
        .padding(.vertical, 12)
        .background(mobileTheme.canvas)
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button("完成") {
                    isFocused = false
                    dismiss()
                }
                .fontWeight(.semibold)
            }
        }
        .onAppear {
            isFocused = true
        }
    }

    private var skillPickerBar: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Button {
                    MobileMotion.perform(MobileMotion.microDuration, reduceMotion: reduceMotion) {
                        showingAllSkills.toggle()
                    }
                } label: {
                    HStack(spacing: 5) {
                        Image(systemName: "sparkles")
                            .font(.caption)
                        Text("chat_schedule_insert_skill")
                            .font(.caption.weight(.semibold))
                    }
                    .foregroundStyle(mobileTheme.actionFg)
                    .padding(.horizontal, 10)
                    .frame(minHeight: 32)
                    .background(mobileTheme.accentSoft, in: Capsule())
                }
                .buttonStyle(.plain)
                .disabled(filteredSkills.isEmpty)

                Text("chat_schedule_skill_slash_hint")
                    .font(.caption)
                    .foregroundStyle(mobileTheme.tertiary)
                    .lineLimit(1)
            }

            if activeSlashRange != nil || showingAllSkills, !filteredSkills.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(filteredSkills) { item in
                            Button {
                                insertSkill(item)
                            } label: {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(verbatim: item.title)
                                        .font(.caption.weight(.semibold))
                                        .foregroundStyle(mobileTheme.foreground)
                                        .lineLimit(1)
                                    if !item.detail.isEmpty {
                                        Text(verbatim: item.detail)
                                            .font(.caption2)
                                            .foregroundStyle(mobileTheme.secondary)
                                            .lineLimit(1)
                                    }
                                }
                                .frame(maxWidth: 180, alignment: .leading)
                                .padding(.horizontal, 10)
                                .padding(.vertical, 7)
                                .background(
                                    mobileTheme.panel,
                                    in: RoundedRectangle(
                                        cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm),
                                        style: .continuous
                                    )
                                )
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
            }
        }
    }

    private func insertSkill(_ item: ComposerPaletteItem) {
        if let slash = activeSlashRange {
            text.replaceSubrange(slash.range, with: item.token)
        } else if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            text = item.token
        } else if text.hasPrefix("/skill:") {
            let separator = text.hasSuffix(" ") ? "" : " "
            text += "\(separator)\(item.token)"
        } else {
            text = "\(item.token)\(text)"
        }
        showingAllSkills = false
    }

    private func removeSkill(_ canonicalName: String) {
        let escaped = NSRegularExpression.escapedPattern(for: canonicalName)
        let pattern = #"(?:^|\s)/skill:\#(escaped)(?=\s|$)"#
        guard let regex = try? NSRegularExpression(pattern: pattern) else { return }
        let fullRange = NSRange(text.startIndex..., in: text)
        text = regex.stringByReplacingMatches(in: text, range: fullRange, withTemplate: " ")
            .replacingOccurrences(of: #"\s{2,}"#, with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

struct ChatScheduleAgentPickerView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.dismiss) private var dismiss
    @Environment(\.locale) private var locale

    let agents: [AgentSummary]
    @Binding var selectedAgentID: String

    var body: some View {
        List {
            Button {
                selectedAgentID = ""
                dismiss()
            } label: {
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("chat_schedule_watcher_agent_default")
                            .font(.body)
                            .foregroundStyle(mobileTheme.foreground)
                        Text("chat_schedule_watcher_agent_default_hint")
                            .font(.caption)
                            .foregroundStyle(mobileTheme.secondary)
                    }
                    Spacer()
                    if selectedAgentID.isEmpty {
                        Image(systemName: "checkmark")
                            .foregroundStyle(mobileTheme.action)
                    }
                }
                .frame(minHeight: MobileDesignTokens.buttonHeightMd)
            }
            .listRowBackground(mobileTheme.panel)

            ForEach(agents) { agent in
                Button {
                    selectedAgentID = agent.id
                    dismiss()
                } label: {
                    HStack {
                        Text(verbatim: agent.localizedName(locale))
                            .font(.body)
                            .foregroundStyle(mobileTheme.foreground)
                        Spacer()
                        if selectedAgentID == agent.id {
                            Image(systemName: "checkmark")
                                .foregroundStyle(mobileTheme.action)
                        }
                    }
                    .frame(minHeight: MobileDesignTokens.buttonHeightMd)
                }
                .listRowBackground(mobileTheme.panel)
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background(mobileTheme.canvas)
        .navigationTitle("chat_schedule_watcher_agent_label")
        .navigationBarTitleDisplayMode(.inline)
    }
}

struct ChatScheduleModelPickerView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.dismiss) private var dismiss
    @Environment(\.locale) private var locale

    let models: [ChatModel]
    @Binding var selectedModelID: String
    @State private var query = ""

    private var matchingModels: [ChatModel] {
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !needle.isEmpty else { return models }
        return models.filter { model in
            [model.localizedName(locale), model.name, model.id, model.provider ?? ""].contains {
                $0.localizedCaseInsensitiveContains(needle)
            }
        }
    }

    var body: some View {
        List {
            Button {
                selectedModelID = ""
                dismiss()
            } label: {
                HStack {
                    Text("chat_schedule_watcher_model_default")
                        .font(.body)
                        .foregroundStyle(mobileTheme.foreground)
                    Spacer()
                    if selectedModelID.isEmpty {
                        Image(systemName: "checkmark")
                            .foregroundStyle(mobileTheme.action)
                    }
                }
                .frame(minHeight: MobileDesignTokens.buttonHeightMd)
            }
            .listRowBackground(mobileTheme.panel)

            ForEach(matchingModels) { model in
                Button {
                    selectedModelID = model.id
                    dismiss()
                } label: {
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: model.localizedName(locale))
                                .font(.body)
                                .foregroundStyle(mobileTheme.foreground)
                            if let provider = model.provider, !provider.isEmpty {
                                Text(verbatim: provider)
                                    .font(.caption)
                                    .foregroundStyle(mobileTheme.secondary)
                            }
                        }
                        Spacer()
                        if selectedModelID == model.id {
                            Image(systemName: "checkmark")
                                .foregroundStyle(mobileTheme.action)
                        }
                    }
                    .frame(minHeight: MobileDesignTokens.buttonHeightMd)
                }
                .listRowBackground(mobileTheme.panel)
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background(mobileTheme.canvas)
        .searchable(text: $query, prompt: "搜索")
        .navigationTitle("chat_schedule_watcher_model_label")
        .navigationBarTitleDisplayMode(.inline)
    }
}
