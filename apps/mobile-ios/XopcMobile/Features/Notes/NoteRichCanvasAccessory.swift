import SwiftUI
import UIKit

extension NoteRichCanvasView {
    // MARK: - Floating 5-Slot Keyboard Accessory Capsule / Table Context Bar

    var floatingAccessoryCapsule: some View {
        Group {
            if activeBlock?.kind == .table {
                tableContextCapsule
            } else {
                fiveSlotAccessoryCapsule
            }
        }
        .frame(maxWidth: 520)
        .padding(.horizontal, 20)
        .padding(.top, 4)
        .padding(.bottom, 8)
    }

    private var fiveSlotAccessoryCapsule: some View {
        HStack(spacing: 6) {
            // Slot 1: Aa (tap opens half-sheet, long press quick-style menu)
            Button {
                formatSheetOpen = true
            } label: {
                Text("Aa")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(formatSheetOpen ? mobileTheme.action : mobileTheme.foreground)
                    .frame(maxWidth: .infinity, minHeight: 40)
                    .background(formatSheetOpen ? mobileTheme.accentSoft : .clear, in: .capsule)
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
                toggleTodoOnActiveBlock()
            } label: {
                Image(systemName: activeBlock?.kind == .todo ? "checkmark.circle.fill" : "checkmark.circle")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(activeBlock?.kind == .todo ? mobileTheme.action : mobileTheme.foreground)
                    .frame(maxWidth: .infinity, minHeight: 40)
                    .background(activeBlock?.kind == .todo ? mobileTheme.accentSoft : .clear, in: .capsule)
                    .contentShape(.capsule)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("待办清单")
            .accessibilityIdentifier("note-accessory-todo")

            // Slot 3: Direct photo insert (replaces Table in primary capsule)
            Button {
                onRequestPhoto()
            } label: {
                Image(systemName: "photo")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(mobileTheme.foreground)
                    .frame(maxWidth: .infinity, minHeight: 40)
                    .contentShape(.capsule)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("插入照片")
            .accessibilityIdentifier("note-accessory-photo")

            // Slot 4: ＋ Visual Insert Sheet (Media & Attachments + Structured Blocks including Table)
            Button {
                insertSheetOpen = true
            } label: {
                Image(systemName: "plus")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(insertSheetOpen ? mobileTheme.action : mobileTheme.foreground)
                    .frame(maxWidth: .infinity, minHeight: 40)
                    .background(insertSheetOpen ? mobileTheme.accentSoft : .clear, in: .capsule)
                    .contentShape(.capsule)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("插入内容")
            .accessibilityIdentifier("note-accessory-insert")

            // Slot 5: Dismiss keyboard & exit editing (matches HarmonyOS 40x40 circular chevron_down)
            Button {
                focusedField = nil
                onDismissEditing()
            } label: {
                Image(systemName: "chevron.down")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(mobileTheme.secondary)
                    .frame(width: 40, height: 40)
                    .background(mobileTheme.grouped, in: .circle)
                    .contentShape(.circle)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("收起键盘")
            .accessibilityIdentifier("note-accessory-dismiss")
        }
        .padding(.leading, 8)
        .padding(.trailing, 4)
        .frame(height: 48)
        .background {
            Capsule()
                .fill(.ultraThinMaterial)
                .overlay { Capsule().fill(mobileTheme.panel.opacity(0.84)) }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("note-accessory-capsule")
    }

    private var tableContextCapsule: some View {
        HStack(spacing: 6) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    tableActionButton("+行") { mutateActiveTable { addTableRow(&$0) } }
                    tableActionButton("+列") { mutateActiveTable { addTableColumn(&$0) } }
                    tableActionButton("-行") { mutateActiveTable { removeTableRow(&$0) } }
                    tableActionButton("-列") { mutateActiveTable { removeTableColumn(&$0) } }
                    tableActionButton("删表", destructive: true) { deleteBlock(at: activeBlockIndex) }
                }
            }

            Button {
                focusedField = nil
                onDismissEditing()
            } label: {
                Image(systemName: "chevron.down")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(mobileTheme.secondary)
                    .frame(width: 40, height: 40)
                    .background(mobileTheme.grouped, in: .circle)
                    .contentShape(.circle)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("收起键盘")
        }
        .padding(.leading, 8)
        .padding(.trailing, 4)
        .frame(height: 48)
        .background {
            Capsule()
                .fill(.ultraThinMaterial)
                .overlay { Capsule().fill(mobileTheme.panel.opacity(0.84)) }
        }
        .accessibilityIdentifier("note-table-context-capsule")
    }

    private func tableActionButton(_ title: LocalizedStringKey, destructive: Bool = false, action: @escaping () -> Void) -> some View {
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

    func dismissInsertSheetThen(_ action: @escaping @MainActor () -> Void) {
        insertSheetOpen = false
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(160))
            action()
        }
    }
}

/// Visual 2-section insert sheet opened from the `+` slot of the floating accessory capsule.
struct NoteInsertSheet: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.dismiss) private var dismiss

    let supportsScan: Bool
    let onSelectPhoto: () -> Void
    let onSelectScan: () -> Void
    let onSelectVoiceClip: () -> Void
    let onSelectFile: () -> Void
    let onSelectBlock: (NoteBlockKind) -> Void
    let onSelectLink: () -> Void

    private let gridColumns = [
        GridItem(.flexible(), spacing: 10),
        GridItem(.flexible(), spacing: 10),
        GridItem(.flexible(), spacing: 10),
        GridItem(.flexible(), spacing: 10)
    ]

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            MobileSheetHeader(title: AppLocalization.string("插入内容", locale: AppLocalization.selectedLocale)) {
                dismiss()
            }

            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    sectionHeader("媒体与附件")
                    LazyVGrid(columns: gridColumns, spacing: 10) {
                        insertTile("照片", systemImage: "photo", action: onSelectPhoto)
                        if supportsScan {
                            insertTile("扫描文档", systemImage: "doc.viewfinder", action: onSelectScan)
                        }
                        insertTile("语音片段", systemImage: "mic", action: onSelectVoiceClip)
                        insertTile("本地文件", systemImage: "paperclip", action: onSelectFile)
                    }

                    sectionHeader("内容块")
                    LazyVGrid(columns: gridColumns, spacing: 10) {
                        insertTile("表格", systemImage: "tablecells") { onSelectBlock(.table) }
                        insertTile("提示卡片", systemImage: "info.circle") { onSelectBlock(.callout) }
                        insertTile("代码块", systemImage: "chevron.left.forwardslash.chevron.right") { onSelectBlock(.code) }
                        insertTile("链接", systemImage: "link", action: onSelectLink)
                        insertTile("分割线", systemImage: "minus") { onSelectBlock(.divider) }
                    }
                }
                .padding(.horizontal, MobileDesignTokens.sheetPaddingX)
                .padding(.top, 4)
                .padding(.bottom, 20)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(mobileTheme.panel)
        .accessibilityIdentifier("note-insert-sheet")
    }

    private func sectionHeader(_ title: LocalizedStringKey) -> some View {
        Text(title)
            .font(.caption.weight(.semibold))
            .foregroundStyle(mobileTheme.secondary)
    }

    private func insertTile(_ title: LocalizedStringKey, systemImage: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            VStack(spacing: 6) {
                Image(systemName: systemImage)
                    .font(.title3.weight(.medium))
                    .foregroundStyle(mobileTheme.action)
                    .frame(width: 40, height: 40)
                    .background(mobileTheme.active, in: .rect(cornerRadius: mobileTheme.corner(10)))
                Text(title)
                    .font(.caption.weight(.medium))
                    .foregroundStyle(mobileTheme.foreground)
                    .lineLimit(1)
                    .minimumScaleFactor(0.85)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 10)
            .background(mobileTheme.grouped, in: .rect(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm)))
        }
        .buttonStyle(.plain)
    }
}
