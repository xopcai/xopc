import SwiftUI
import UIKit

struct ClarificationPalette {
    let surface, grouped, divider, primaryText, secondaryText, tertiaryText: Color
    let accent, onAccent, accentSoft, accentText, tonalFill, tonalText, inputFill, badgeAmberFill, badgeAmberTint, danger: Color
    init(theme: MobileTheme, dark: Bool) {
        surface = theme.panel
        grouped = theme.grouped
        divider = dark ? Color.white.opacity(0.07) : Color.black.opacity(0.06)
        primaryText = theme.foreground
        secondaryText = theme.secondary
        tertiaryText = theme.secondary.opacity(0.75)
        accent = theme.action
        onAccent = theme.onAction
        accentSoft = theme.active
        accentText = theme.action
        tonalFill = theme.input
        tonalText = theme.foreground
        inputFill = theme.canvas
        badgeAmberFill = theme.warningFill
        badgeAmberTint = theme.warningForeground
        danger = theme.danger
    }
}

func clarificationHaptic() {
    UIImpactFeedbackGenerator(style: .light).impactOccurred()
}

struct ClarificationCardShell<Content: View>: View {
    let palette: ClarificationPalette; let cornerRadius: CGFloat; @ViewBuilder let content: Content
    var body: some View {
        content.background(palette.surface, in: .rect(cornerRadius: cornerRadius))
            .accessibilityElement(children: .contain)
    }
}

struct ClarificationCollapsedBar: View {
    let title: String; let progress: String?; let palette: ClarificationPalette; let cornerRadius: CGFloat; let onExpand: () -> Void
    var body: some View {
        HStack(spacing: 10) {
            Circle().fill(palette.accent).frame(width: 8, height: 8)
            Text(title).font(.subheadline.weight(.medium)).foregroundStyle(palette.primaryText).lineLimit(1)
            if let progress {
                Text(progress).font(.caption.monospacedDigit()).foregroundStyle(palette.secondaryText)
            }
            Spacer(minLength: 4)
            Button(action: onExpand) {
                HStack(spacing: 4) { Text("继续").font(.caption.weight(.semibold)); Image(systemName: "chevron.up").font(.caption2.weight(.semibold)) }
                    .foregroundStyle(palette.tonalText).padding(.horizontal, 12).padding(.vertical, 7).background(palette.tonalFill, in: Capsule())
            }.buttonStyle(.plain)
        }.padding(.horizontal, 14).padding(.vertical, 10).frame(maxWidth: .infinity, minHeight: 48)
            .background(palette.surface, in: .rect(cornerRadius: cornerRadius))
    }
}

struct ClarificationOptionsGroup: View {
    let choices: [ClarificationChoice]; let recommendedID, selectedID: String?; let customExpanded, disabled: Bool
    let palette: ClarificationPalette; let onPick: (String) -> Void; let onToggleCustom: () -> Void
    var body: some View {
        VStack(spacing: 0) {
            ForEach(Array(choices.enumerated()), id: \.element.id) { index, choice in
                if index > 0 {
                    Rectangle().fill(palette.divider).frame(height: 0.5).padding(.leading, 14)
                }
                choiceRow(choice)
            }
            Rectangle().fill(palette.divider).frame(height: 0.5).padding(.leading, 14)
            Button(action: onToggleCustom) {
                HStack(spacing: 10) {
                    Image(systemName: "pencil").font(.caption).foregroundStyle(palette.tertiaryText)
                    Text(selectedID == nil ? "其他…" : "补充说明…").font(.subheadline).foregroundStyle(palette.secondaryText)
                    Spacer()
                    Image(systemName: "chevron.right").font(.caption2.weight(.semibold)).foregroundStyle(palette.tertiaryText)
                        .rotationEffect(.degrees(customExpanded ? 90 : 0))
                }.padding(.horizontal, 14).padding(.vertical, 12).frame(maxWidth: .infinity, minHeight: 46).contentShape(.rect)
            }.buttonStyle(.plain).disabled(disabled)
        }.background(palette.grouped, in: .rect(cornerRadius: 14))
    }

    private func choiceRow(_ choice: ClarificationChoice) -> some View {
        let selected = selectedID == choice.id
        return Button { onPick(choice.id) } label: {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(choice.label).font(.subheadline.weight(.medium))
                            .foregroundStyle(selected ? palette.accentText : palette.primaryText).multilineTextAlignment(.leading)
                        if choice.id == recommendedID {
                            Text("推荐").font(.caption2.weight(.medium)).foregroundStyle(palette.accentText)
                                .padding(.horizontal, 7).padding(.vertical, 2).background(palette.accentSoft, in: Capsule())
                        }
                    }
                    if let description = choice.description, !description.isEmpty {
                        Text(description).font(.caption).foregroundStyle(palette.secondaryText).multilineTextAlignment(.leading)
                    }
                }
                Spacer(minLength: 4)
                ZStack {
                    if selected {
                        Circle().fill(palette.accent).frame(width: 20, height: 20)
                        Image(systemName: "checkmark").font(.caption2.weight(.bold)).foregroundStyle(palette.onAccent)
                    } else {
                        Circle().stroke(palette.tertiaryText.opacity(0.55), lineWidth: 1.5).frame(width: 20, height: 20)
                    }
                }.accessibilityHidden(true)
            }.padding(.horizontal, 14).padding(.vertical, 12).frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
                .background(selected ? palette.accentSoft : Color.clear).contentShape(.rect)
        }.buttonStyle(.plain).disabled(disabled).accessibilityAddTraits(selected ? .isSelected : [])
    }
}

struct ClarificationCustomEditor: View {
    let selectedLabel: String?; @Binding var text: String; let limit: Int; let disabled: Bool; let palette: ClarificationPalette; let onClearSelection: () -> Void
    var body: some View {
        let count = text.trimmingCharacters(in: .whitespacesAndNewlines).utf16.count
        VStack(alignment: .leading, spacing: 6) {
            if let selectedLabel {
                HStack {
                    Text(selectedLabel).font(.caption).foregroundStyle(palette.secondaryText).lineLimit(1); Spacer()
                    Button("清除", action: onClearSelection).font(.caption).foregroundStyle(palette.tertiaryText).disabled(disabled)
                }
            }
            TextField(selectedLabel == nil ? "输入回答…" : "补充说明…", text: $text, axis: .vertical)
                .font(.subheadline).foregroundStyle(palette.primaryText).lineLimit(2 ... 5)
                .padding(11).background(palette.inputFill, in: .rect(cornerRadius: 12))
                .disabled(disabled)
            if count >= (limit * 4) / 5 {
                Text("\(count)/\(limit)").font(.caption2.monospacedDigit()).foregroundStyle(count > limit ? palette.danger : palette.tertiaryText)
            }
        }
    }
}

struct ClarificationHeaderActions: View {
    let showMenu, disabled: Bool; let palette: ClarificationPalette; let onAgentDecide, onCancel, onCollapse: () -> Void
    var body: some View {
        HStack(spacing: 2) {
            if showMenu {
                Menu {
                    Button("交给助手", systemImage: "sparkles", action: onAgentDecide)
                    Button("取消", systemImage: "xmark", role: .destructive, action: onCancel)
                } label: {
                    Image(systemName: "ellipsis.circle").font(.callout).foregroundStyle(palette.secondaryText)
                        .frame(width: 30, height: 30).contentShape(.rect)
                }.disabled(disabled).accessibilityLabel("更多操作")
            }
            Button(action: onCollapse) {
                Image(systemName: "chevron.down").font(.footnote.weight(.semibold)).foregroundStyle(palette.secondaryText)
                    .frame(width: 30, height: 30).contentShape(.rect)
            }.buttonStyle(.plain).accessibilityLabel("收起")
        }
    }
}

func clarificationApprovalRow(label: LocalizedStringKey, value: String, palette: ClarificationPalette) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: 10) {
        Text(label).font(.caption).foregroundStyle(palette.tertiaryText).frame(width: 52, alignment: .leading)
        Text(value).font(.caption).foregroundStyle(palette.primaryText).frame(maxWidth: .infinity, alignment: .leading).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
    }.padding(.horizontal, 14).padding(.vertical, 10)
}
