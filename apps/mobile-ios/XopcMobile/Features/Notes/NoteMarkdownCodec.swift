import Foundation

/// Canonical lossless GFM Markdown + semantic highlights/callouts/attachments codec for iOS Notes.
enum NoteMarkdownCodec: Sendable {
    static let attachmentURIPrefix = "xopc-attachment://notes/"
}

extension NoteMarkdownCodec {
    // MARK: - Block Document Parsing

    // swiftlint:disable:next cyclomatic_complexity function_body_length
    static func parseNoteDocument(_ markdown: String) -> [NoteDocBlock] {
        let normalized = markdown
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
        guard !normalized.isEmpty else {
            return [.empty(kind: .paragraph)]
        }
        let lines = normalized.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        var blocks: [NoteDocBlock] = []
        var lineIndex = 0

        while lineIndex < lines.count {
            let line = lines[lineIndex]

            // Fenced code block
            if let fence = matchCodeFenceOpen(line) {
                var codeLines: [String] = []
                lineIndex += 1
                while lineIndex < lines.count {
                    if isMatchingCodeFenceClose(lines[lineIndex], fence: fence.marker) {
                        lineIndex += 1
                        break
                    }
                    codeLines.append(lines[lineIndex])
                    lineIndex += 1
                }
                blocks.append(NoteDocBlock(
                    kind: .code,
                    language: fence.language,
                    text: codeLines.joined(separator: "\n")
                ))
                continue
            }

            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if trimmed.isEmpty {
                lineIndex += 1
                continue
            }

            // GFM Pipe Table
            if line.contains("|"), lineIndex + 1 < lines.count {
                let headers = splitTableLine(line)
                let separatorCells = splitTableLine(lines[lineIndex + 1])
                if isTableSeparator(separatorCells, expectedCount: headers.count) {
                    let alignments = parseTableAlignments(separatorCells)
                    var rows: [[String]] = []
                    lineIndex += 2
                    while lineIndex < lines.count {
                        let rowLine = lines[lineIndex]
                        if rowLine.trimmingCharacters(in: .whitespaces).isEmpty || !rowLine.contains("|") {
                            break
                        }
                        let cells = splitTableLine(rowLine)
                        rows.append((0 ..< headers.count).map { $0 < cells.count ? cells[$0] : "" })
                        lineIndex += 1
                    }
                    blocks.append(NoteDocBlock(
                        kind: .table,
                        headers: headers,
                        alignments: alignments,
                        rows: rows.isEmpty ? [Array(repeating: "", count: headers.count)] : rows
                    ))
                    continue
                }
            }

            // Standalone inline image: ![alt](href) or ![alt|thumb](href)
            if let image = matchStandaloneImage(trimmed) {
                blocks.append(NoteDocBlock(
                    kind: .image,
                    alt: image.alt,
                    href: image.href,
                    compactImage: image.compact
                ))
                lineIndex += 1
                continue
            }

            // Standalone note attachment capsule: [label](xopc-attachment://notes/{noteId}/{attachmentId})
            if let attachment = matchStandaloneAttachment(trimmed) {
                blocks.append(NoteDocBlock(
                    kind: .attachment,
                    text: attachment.label,
                    alt: attachment.label,
                    href: attachment.href
                ))
                lineIndex += 1
                continue
            }

            // Horizontal divider
            if isHorizontalDivider(line) {
                blocks.append(.empty(kind: .divider))
                lineIndex += 1
                continue
            }

            // Heading H1–H3 (clamp H4–H6 to H3)
            if let heading = matchHeading(line) {
                blocks.append(NoteDocBlock(
                    kind: .heading,
                    level: min(3, max(1, heading.level)),
                    text: heading.text
                ))
                lineIndex += 1
                continue
            }

            // Indented Checklist: - [ ] / - [x] (0..3 levels)
            if let todo = matchTodo(line) {
                blocks.append(NoteDocBlock(
                    kind: .todo,
                    level: todo.level,
                    checked: todo.checked,
                    text: todo.text
                ))
                lineIndex += 1
                continue
            }

            // Bullet list item
            if let bullet = matchBullet(line) {
                blocks.append(NoteDocBlock(
                    kind: .bullet,
                    level: bullet.level,
                    text: bullet.text
                ))
                lineIndex += 1
                continue
            }

            // Numbered list item
            if let numbered = matchNumbered(line) {
                blocks.append(NoteDocBlock(
                    kind: .numbered,
                    level: numbered.level,
                    order: numbered.order,
                    text: numbered.text
                ))
                lineIndex += 1
                continue
            }

            // Callout block: > [!NOTE|TIP|IMPORTANT|WARNING|CAUTION]
            if let calloutHeader = matchCalloutHeader(line) {
                var bodyLines: [String] = []
                if !calloutHeader.trailing.isEmpty {
                    bodyLines.append(calloutHeader.trailing)
                }
                lineIndex += 1
                while lineIndex < lines.count, let quoted = stripQuotePrefix(lines[lineIndex]) {
                    bodyLines.append(quoted)
                    lineIndex += 1
                }
                blocks.append(NoteDocBlock(
                    kind: .callout,
                    calloutKind: calloutHeader.kind,
                    text: bodyLines.joined(separator: "\n")
                ))
                continue
            }

            // Blockquote
            if let firstQuote = stripQuotePrefix(line) {
                var quoteLines: [String] = [firstQuote]
                lineIndex += 1
                while lineIndex < lines.count,
                      matchCalloutHeader(lines[lineIndex]) == nil,
                      let quoted = stripQuotePrefix(lines[lineIndex])
                {
                    quoteLines.append(quoted)
                    lineIndex += 1
                }
                blocks.append(NoteDocBlock(kind: .quote, text: quoteLines.joined(separator: "\n")))
                continue
            }

            // Paragraph (single line per block for crisp mobile editing)
            blocks.append(NoteDocBlock(kind: .paragraph, text: line))
            lineIndex += 1
        }

        return blocks.isEmpty ? [.empty(kind: .paragraph)] : blocks
    }

    // MARK: - Block Document Serialization

    static func serializeNoteDocument(_ blocks: [NoteDocBlock]) -> String {
        var parts: [String] = []
        for (index, block) in blocks.enumerated() {
            let previous = index > 0 ? blocks[index - 1] : nil
            let serialized = serializeBlock(block)
            if index == 0 {
                parts.append(serialized)
            } else if block.kind.isListLike, previous?.kind.isListLike == true {
                parts.append("\n" + serialized)
            } else if block.kind == .paragraph, previous?.kind == .paragraph {
                parts.append("\n" + serialized)
            } else {
                parts.append("\n\n" + serialized)
            }
        }
        return parts.joined()
    }

    private static func serializeBlock(_ block: NoteDocBlock) -> String {
        switch block.kind {
        case .heading:
            let level = min(3, max(1, block.level == 0 ? 1 : block.level))
            return String(repeating: "#", count: level) + " " + block.text
        case .bullet, .numbered, .todo:
            return serializeListItem(block)
        case .quote:
            return block.text.split(separator: "\n", omittingEmptySubsequences: false)
                .map { "> \($0)" }
                .joined(separator: "\n")
        case .callout:
            let body = block.text.split(separator: "\n", omittingEmptySubsequences: false)
                .map { "> \($0)" }
                .joined(separator: "\n")
            return "> [!\(block.calloutKind.rawValue)]\n\(body)"
        case .code:
            return "```\(block.language)\n\(block.text)\n```"
        case .table:
            return serializeTable(block)
        case .divider:
            return "---"
        case .image:
            let rawAlt = escapeBracketText(block.alt.isEmpty ? "image" : block.alt) + (block.compactImage ? "|thumb" : "")
            return "![\(rawAlt)](\(block.href))"
        case .attachment:
            let label = escapeBracketText(!block.alt.isEmpty ? block.alt : (!block.text.isEmpty ? block.text : "file"))
            return "[\(label)](\(block.href))"
        case .paragraph:
            return block.text
        }
    }

    private static func serializeTable(_ block: NoteDocBlock) -> String {
        let colCount = max(1, block.headers.count)
        let headers = (0 ..< colCount).map { col in
            escapeTableCell(col < block.headers.count ? block.headers[col] : "")
        }
        let seps = (0 ..< colCount).map { col -> String in
            let align = col < block.alignments.count ? block.alignments[col] : .left
            switch align {
            case .center: return ":---:"
            case .right: return "---:"
            case .left: return "---"
            }
        }
        var lines = [
            "| " + headers.joined(separator: " | ") + " |",
            "| " + seps.joined(separator: " | ") + " |"
        ]
        for row in block.rows {
            let cells = (0 ..< colCount).map { col in
                escapeTableCell(col < row.count ? row[col] : "")
            }
            lines.append("| " + cells.joined(separator: " | ") + " |")
        }
        return lines.joined(separator: "\n")
    }

    private static func serializeListItem(_ block: NoteDocBlock) -> String {
        let indent = String(repeating: "  ", count: min(3, max(0, block.level)))
        switch block.kind {
        case .numbered:
            return "\(indent)\(max(1, block.order)). \(block.text)"
        case .todo:
            return indent + (block.checked ? "- [x] " : "- [ ] ") + block.text
        default:
            return indent + "- " + block.text
        }
    }
}
