import SwiftUI
import UIKit

extension NoteRichCanvasView {
    // MARK: - Document State & Mutations

    func hydrate(from source: String, resetHistory: Bool) {
        let hadBlockFocus = if case .block = focusedField {
            true
        } else {
            false
        }
        lastSerialized = source
        blocks = NoteMarkdownCodec.parseNoteDocument(source)
        if activeBlockIndex >= blocks.count {
            activeBlockIndex = max(0, blocks.count - 1)
        }
        if resetHistory {
            undoStack = []
            redoStack = []
            onHistoryChange(false, false)
        } else if hadBlockFocus, blocks.indices.contains(activeBlockIndex), blocks[activeBlockIndex].isTextEditable {
            pendingBlockFocus = blocks[activeBlockIndex].id
        }
        onActiveBlockChange(activeBlockIndex)
    }

    func commit(_ nextBlocks: [NoteDocBlock], recordUndo: Bool) {
        let ensured = nextBlocks.isEmpty ? [NoteDocBlock.empty(kind: .paragraph)] : nextBlocks
        let serialized = NoteMarkdownCodec.serializeNoteDocument(ensured)
        blocks = ensured
        if serialized == lastSerialized {
            return
        }
        if recordUndo {
            undoStack.append(lastSerialized)
            if undoStack.count > 80 {
                undoStack.removeFirst()
            }
            redoStack.removeAll()
            onHistoryChange(!undoStack.isEmpty, !redoStack.isEmpty)
        }
        lastSerialized = serialized
        markdown = serialized
    }

    func performUndo() {
        guard let previous = undoStack.popLast() else { return }
        redoStack.append(lastSerialized)
        onHistoryChange(!undoStack.isEmpty, !redoStack.isEmpty)
        hydrate(from: previous, resetHistory: false)
        markdown = previous
    }

    func performRedo() {
        guard let next = redoStack.popLast() else { return }
        undoStack.append(lastSerialized)
        onHistoryChange(!undoStack.isEmpty, !redoStack.isEmpty)
        hydrate(from: next, resetHistory: false)
        markdown = next
    }

    func focusBlock(at index: Int, deferred: Bool = false) {
        guard blocks.indices.contains(index) else { return }
        activeBlockIndex = index
        let block = blocks[index]
        if block.kind == .table {
            focusedField = .tableCell(block.id, 0, 0)
        } else if block.kind != .divider, block.kind != .image, block.kind != .attachment {
            if !deferred, block.kind == .code || block.text.isEmpty || focusedField == .block(block.id) {
                focusedField = .block(block.id)
            } else {
                // Mount the text field before asking SwiftUI to transfer focus.
                pendingBlockFocus = block.id
            }
        } else {
            focusedField = nil
        }
    }

    /// Focuses the last block when entering editing from reading-mode trailing blank tap;
    /// appends a clean local paragraph (without dirtying `markdown`) if the last block is non-text.
    func focusOrAppendAtEndOnAppear() {
        if let last = blocks.last, last.isTextEditable {
            focusBlock(at: blocks.count - 1, deferred: true)
            return
        }
        let newBlock = NoteDocBlock.empty(kind: .paragraph)
        blocks.append(newBlock)
        focusBlock(at: blocks.count - 1, deferred: true)
    }

    func focusOrAppendTrailingParagraph() {
        if let last = blocks.last, last.kind == .paragraph {
            focusBlock(at: blocks.count - 1)
            return
        }
        let newBlock = NoteDocBlock.empty(kind: .paragraph)
        blocks.append(newBlock)
        focusBlock(at: blocks.count - 1, deferred: true)
    }

    func bindingForBlockText(index: Int) -> Binding<String> {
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
                // Apply Markdown line-start shortcuts (e.g. "# ", "- ", "1. ", "[] ", "> ", "--- ")
                if currentKind == .paragraph,
                   let shortcut = NoteBlockEditing.applyLineStartShortcut(to: blocks[index], newText: newValue)
                {
                    var next = blocks
                    next[index] = shortcut.block
                    if let trailing = shortcut.trailingParagraph {
                        next.insert(trailing, at: index + 1)
                        commit(next, recordUndo: true)
                        focusBlock(at: index + 1, deferred: true)
                    } else {
                        commit(next, recordUndo: true)
                        focusBlock(at: index, deferred: true)
                    }
                    return
                }
                var next = blocks
                next[index].text = newValue
                commit(next, recordUndo: true)
            }
        )
    }

    func handleEmptyBlockBackspace(at index: Int) -> Bool {
        let outcome = NoteBlockEditing.handleBackspaceOnEmptyBlock(blocks: blocks, at: index)
        guard outcome.changed else { return false }
        commit(outcome.blocks, recordUndo: true)
        focusBlock(at: outcome.focusIndex, deferred: true)
        return true
    }

    func bindingForRawMultilineText(index: Int) -> Binding<String> {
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

        // Pressing Enter after typing "---" creates a divider + focused trailing paragraph
        if let dividerOutcome = NoteBlockEditing.applyDividerOnEnter(to: current, before: before, after: after) {
            next[index] = dividerOutcome.block
            if let trailing = dividerOutcome.trailingParagraph {
                next.insert(trailing, at: index + 1)
                commit(next, recordUndo: true)
                focusBlock(at: index + 1, deferred: true)
            } else {
                commit(next, recordUndo: true)
                focusBlock(at: index, deferred: true)
            }
            return
        }

        // Pressing Enter on an empty list item exits the list back to paragraph
        if current.kind.isListLike, before.trimmingCharacters(in: .whitespaces).isEmpty, after.isEmpty {
            next[index].kind = .paragraph
            next[index].level = 0
            next[index].text = ""
            commit(next, recordUndo: true)
            focusBlock(at: index, deferred: true)
            return
        }

        next[index].text = before
        let nextBlock = switch current.kind {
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
        focusBlock(at: index + 1, deferred: true)
    }

    func applyBlockStyle(kind: NoteBlockKind, level: Int) {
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
        focusBlock(at: activeBlockIndex, deferred: true)
    }

    func toggleTodoOnActiveBlock() {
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
        focusBlock(at: activeBlockIndex, deferred: true)
    }

    func applyInlineWrap(prefix: String, suffix: String, placeholder: String) {
        guard blocks.indices.contains(activeBlockIndex) else { return }
        var next = blocks
        let current = next[activeBlockIndex].text
        if current.isEmpty {
            next[activeBlockIndex].text = prefix + placeholder + suffix
        } else {
            next[activeBlockIndex].text = NoteMarkdownCodec.wrapInlineMarkdown(
                current,
                selection: (start: 0, end: current.count),
                prefix: prefix,
                suffix: suffix,
                placeholder: placeholder
            )
        }
        commit(next, recordUndo: true)
    }

    func applyHighlight(tone: NoteHighlightTone?) {
        guard blocks.indices.contains(activeBlockIndex) else { return }
        var next = blocks
        next[activeBlockIndex].text = NoteMarkdownCodec.applyHighlight(next[activeBlockIndex].text, tone: tone)
        commit(next, recordUndo: true)
    }

    func adjustIndent(delta: Int) {
        guard blocks.indices.contains(activeBlockIndex) else { return }
        var next = blocks
        guard next[activeBlockIndex].kind.isListLike else { return }
        next[activeBlockIndex].level = min(3, max(0, next[activeBlockIndex].level + delta))
        commit(next, recordUndo: true)
    }

    func insertStructuredBlock(_ kind: NoteBlockKind) {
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

    func insertLinkIntoActiveBlock() {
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

    func deleteBlock(at index: Int) {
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

    func bindingForTableHeader(blockIndex: Int, col: Int) -> Binding<String> {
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

    func bindingForTableCell(blockIndex: Int, row: Int, col: Int) -> Binding<String> {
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

    func mutateActiveTable(_ transform: (inout NoteDocBlock) -> Void) {
        guard blocks.indices.contains(activeBlockIndex), blocks[activeBlockIndex].kind == .table else { return }
        var next = blocks
        transform(&next[activeBlockIndex])
        commit(next, recordUndo: true)
    }

    func addTableRow(_ block: inout NoteDocBlock) {
        let cols = max(1, block.headers.count)
        block.rows.append(Array(repeating: "", count: cols))
    }

    func removeTableRow(_ block: inout NoteDocBlock) {
        guard block.rows.count > 1 else { return }
        block.rows.removeLast()
    }

    func addTableColumn(_ block: inout NoteDocBlock) {
        block.headers.append("列 \(block.headers.count + 1)")
        block.alignments.append(.left)
        for idx in block.rows.indices {
            block.rows[idx].append("")
        }
    }

    func removeTableColumn(_ block: inout NoteDocBlock) {
        guard block.headers.count > 1 else { return }
        block.headers.removeLast()
        if !block.alignments.isEmpty {
            block.alignments.removeLast()
        }
        for idx in block.rows.indices where !block.rows[idx].isEmpty {
            block.rows[idx].removeLast()
        }
    }
}
