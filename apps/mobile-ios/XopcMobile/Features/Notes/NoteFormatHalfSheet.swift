import SwiftUI

struct NoteFormatHalfSheet: View {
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

    private func blockPill(_ title: LocalizedStringKey, selected: Bool, action: @escaping () -> Void) -> some View {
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
