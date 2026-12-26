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
                let generator = UIImpactFeedbackGenerator(style: .light)
                generator.impactOccurred()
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

            // Slot 3: ⊞ Table insert
            Button {
                insertStructuredBlock(.table)
            } label: {
                Image(systemName: "tablecells")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(mobileTheme.foreground)
                    .frame(maxWidth: .infinity, minHeight: 40)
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
                    .foregroundStyle(mobileTheme.foreground)
                    .frame(maxWidth: .infinity, minHeight: 40)
                    .contentShape(.capsule)
            }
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
}
