import Foundation
import SwiftUI

/// Five calibrated two-tone semantic highlight palettes shared across mobile platforms.
enum NoteHighlightTone: String, CaseIterable, Codable, Hashable, Identifiable, Sendable {
    case amber
    case mint
    case blue
    case purple
    case coral

    var id: String {
        rawValue
    }

    static func normalize(_ raw: String?) -> NoteHighlightTone {
        guard let raw else { return .amber }
        return NoteHighlightTone(rawValue: raw.lowercased()) ?? .amber
    }

    var displayName: String {
        switch self {
        case .amber: "暖黄"
        case .mint: "薄荷"
        case .blue: "浅蓝"
        case .purple: "柔紫"
        case .coral: "珊瑚"
        }
    }

    /// Two-tone background fill calibrated for light and dark surfaces.
    func backgroundColor(dark: Bool) -> Color {
        switch (self, dark) {
        case (.amber, false): Color(red: 1.00, green: 0.94, blue: 0.72)
        case (.amber, true): Color(red: 0.34, green: 0.27, blue: 0.12)
        case (.mint, false): Color(red: 0.84, green: 0.96, blue: 0.89)
        case (.mint, true): Color(red: 0.12, green: 0.28, blue: 0.20)
        case (.blue, false): Color(red: 0.84, green: 0.92, blue: 1.00)
        case (.blue, true): Color(red: 0.13, green: 0.24, blue: 0.38)
        case (.purple, false): Color(red: 0.92, green: 0.87, blue: 1.00)
        case (.purple, true): Color(red: 0.26, green: 0.18, blue: 0.38)
        case (.coral, false): Color(red: 1.00, green: 0.88, blue: 0.87)
        case (.coral, true): Color(red: 0.36, green: 0.17, blue: 0.18)
        }
    }

    /// Two-tone ink color calibrated for high contrast over `backgroundColor(dark:)`.
    func foregroundColor(dark: Bool) -> Color {
        switch (self, dark) {
        case (.amber, false): Color(red: 0.45, green: 0.28, blue: 0.00)
        case (.amber, true): Color(red: 1.00, green: 0.82, blue: 0.45)
        case (.mint, false): Color(red: 0.08, green: 0.36, blue: 0.22)
        case (.mint, true): Color(red: 0.56, green: 0.90, blue: 0.71)
        case (.blue, false): Color(red: 0.09, green: 0.30, blue: 0.58)
        case (.blue, true): Color(red: 0.58, green: 0.80, blue: 1.00)
        case (.purple, false): Color(red: 0.34, green: 0.17, blue: 0.58)
        case (.purple, true): Color(red: 0.82, green: 0.69, blue: 1.00)
        case (.coral, false): Color(red: 0.58, green: 0.16, blue: 0.16)
        case (.coral, true): Color(red: 1.00, green: 0.66, blue: 0.64)
        }
    }

    var swatchColor: Color {
        switch self {
        case .amber: Color(red: 0.95, green: 0.71, blue: 0.22)
        case .mint: Color(red: 0.26, green: 0.72, blue: 0.49)
        case .blue: Color(red: 0.26, green: 0.56, blue: 0.92)
        case .purple: Color(red: 0.58, green: 0.42, blue: 0.88)
        case .coral: Color(red: 0.90, green: 0.40, blue: 0.38)
        }
    }
}

/// Supported GitHub-style callout categories.
enum NoteCalloutKind: String, CaseIterable, Codable, Hashable, Identifiable, Sendable {
    case note = "NOTE"
    case tip = "TIP"
    case important = "IMPORTANT"
    case warning = "WARNING"
    case caution = "CAUTION"

    var id: String {
        rawValue
    }

    var title: String {
        switch self {
        case .note: "提示"
        case .tip: "技巧"
        case .important: "重要"
        case .warning: "注意"
        case .caution: "警示"
        }
    }

    var systemImage: String {
        switch self {
        case .note: "info.circle.fill"
        case .tip: "lightbulb.fill"
        case .important: "exclamationmark.bubble.fill"
        case .warning: "exclamationmark.triangle.fill"
        case .caution: "flame.fill"
        }
    }

    var highlightTone: NoteHighlightTone {
        switch self {
        case .note: .blue
        case .tip: .mint
        case .important: .purple
        case .warning: .amber
        case .caution: .coral
        }
    }

    func backgroundColor(dark: Bool) -> Color {
        highlightTone.backgroundColor(dark: dark).opacity(dark ? 0.72 : 0.62)
    }

    func tintColor(dark: Bool) -> Color {
        highlightTone.foregroundColor(dark: dark)
    }
}

enum NoteBlockKind: String, Codable, Hashable, Sendable {
    case paragraph
    case heading
    case bullet
    case numbered
    case todo
    case quote
    case callout
    case code
    case table
    case divider
    case image
    case attachment

    var isListLike: Bool {
        self == .bullet || self == .numbered || self == .todo
    }
}

enum NoteTableAlignment: String, Codable, Hashable, Sendable {
    case left
    case center
    case right
}

struct NoteInlineRun: Equatable, Hashable, Sendable {
    var text: String
    var bold: Bool = false
    var italic: Bool = false
    var strike: Bool = false
    var code: Bool = false
    var href: String = ""
    var highlight: NoteHighlightTone?
}

struct NoteDocBlock: Equatable, Identifiable, Sendable {
    let id: String
    var kind: NoteBlockKind
    var level: Int
    var order: Int
    var checked: Bool
    var calloutKind: NoteCalloutKind
    var language: String
    var text: String
    var headers: [String]
    var alignments: [NoteTableAlignment]
    var rows: [[String]]
    var alt: String
    var href: String
    var compactImage: Bool

    init(
        id: String = UUID().uuidString,
        kind: NoteBlockKind = .paragraph,
        level: Int = 0,
        order: Int = 1,
        checked: Bool = false,
        calloutKind: NoteCalloutKind = .note,
        language: String = "",
        text: String = "",
        headers: [String] = [],
        alignments: [NoteTableAlignment] = [],
        rows: [[String]] = [],
        alt: String = "",
        href: String = "",
        compactImage: Bool = false
    ) {
        self.id = id
        self.kind = kind
        self.level = level
        self.order = order
        self.checked = checked
        self.calloutKind = calloutKind
        self.language = language
        self.text = text
        self.headers = headers
        self.alignments = alignments
        self.rows = rows
        self.alt = alt
        self.href = href
        self.compactImage = compactImage
    }

    static func empty(kind: NoteBlockKind = .paragraph, text: String = "") -> NoteDocBlock {
        switch kind {
        case .heading:
            NoteDocBlock(kind: .heading, level: 1, text: text)
        case .callout:
            NoteDocBlock(kind: .callout, calloutKind: .note, text: text)
        case .table:
            NoteDocBlock(
                kind: .table,
                headers: ["列 1", "列 2"],
                alignments: [.left, .left],
                rows: [["", ""], ["", ""]]
            )
        default:
            NoteDocBlock(kind: kind, text: text)
        }
    }
}

/// Canonical lossless GFM Markdown + semantic highlights/callouts/attachments codec for iOS Notes.
enum NoteMarkdownCodec: Sendable {
    static let attachmentURIPrefix = "xopc-attachment://notes/"

    private static let inlinePattern: NSRegularExpression? = try? NSRegularExpression(
        pattern: #"(`+)[^\n]*?\1(?!`)|==(?:\{(amber|mint|blue|purple|coral)\})?([^\n=]+?)==|\[(?:\\.|[^\]\\])*\]\((?:\\.|[^()\\]|\([^()]*\))*\)|\*\*[^*\n]+\*\*|__[^_\n]+__|~~[^~\n]+~~|\*[^*\n]+\*|_[^_\n]+_"#
    )

    private static let highlightStripPattern: NSRegularExpression? = try? NSRegularExpression(
        pattern: #"==(?:\{(?:amber|mint|blue|purple|coral)\})?([^\n=]+?)=="#
    )

    // MARK: - Inline Runs

    static func parseInlineRuns(_ source: String) -> [NoteInlineRun] {
        guard !source.isEmpty else { return [] }
        guard let pattern = inlinePattern else {
            return [NoteInlineRun(text: source)]
        }
        let nsSource = source as NSString
        let matches = pattern.matches(in: source, range: NSRange(location: 0, length: nsSource.length))
        var runs: [NoteInlineRun] = []
        var cursor = 0

        for match in matches {
            if match.range.location > cursor {
                let plain = nsSource.substring(with: NSRange(location: cursor, length: match.range.location - cursor))
                runs.append(NoteInlineRun(text: plain))
            }
            let token = nsSource.substring(with: match.range)
            if token.hasPrefix("`") {
                let ticks = String(token.prefix { $0 == "`" })
                let inner = token.hasSuffix(ticks) && token.count > ticks.count * 2
                    ? String(token.dropFirst(ticks.count).dropLast(ticks.count))
                    : token
                runs.append(NoteInlineRun(text: inner, code: true))
            } else if token.hasPrefix("==") {
                let toneRaw = match.range(at: 2).location != NSNotFound
                    ? nsSource.substring(with: match.range(at: 2))
                    : nil
                let inner = match.range(at: 3).location != NSNotFound
                    ? nsSource.substring(with: match.range(at: 3))
                    : ""
                runs.append(NoteInlineRun(text: inner, highlight: NoteHighlightTone.normalize(toneRaw)))
            } else if token.hasPrefix("[") {
                if let split = token.range(of: "]("), token.hasSuffix(")") {
                    let rawLabel = String(token[token.index(after: token.startIndex) ..< split.lowerBound])
                    let rawHref = String(token[split.upperBound ..< token.index(before: token.endIndex)])
                    let label = unescapeBracketText(rawLabel)
                    let href = unescapeParenText(rawHref)
                    runs.append(NoteInlineRun(text: label.isEmpty ? href : label, href: href))
                } else {
                    runs.append(NoteInlineRun(text: token))
                }
            } else if token.hasPrefix("**") || token.hasPrefix("__") {
                runs.append(NoteInlineRun(text: String(token.dropFirst(2).dropLast(2)), bold: true))
            } else if token.hasPrefix("~~") {
                runs.append(NoteInlineRun(text: String(token.dropFirst(2).dropLast(2)), strike: true))
            } else {
                runs.append(NoteInlineRun(text: String(token.dropFirst().dropLast()), italic: true))
            }
            cursor = NSMaxRange(match.range)
        }

        if cursor < nsSource.length {
            runs.append(NoteInlineRun(text: nsSource.substring(from: cursor)))
        }
        return runs
    }

    static func serializeInlineRuns(_ runs: [NoteInlineRun]) -> String {
        var out = ""
        for run in runs where !run.text.isEmpty {
            var value = run.text
            if !run.href.isEmpty {
                value = "[\(escapeBracketText(value))](\(run.href))"
            } else if run.code {
                value = "`\(value)`"
            } else {
                if run.bold { value = "**\(value)**" }
                if run.italic { value = "*\(value)*" }
                if run.strike { value = "~~\(value)~~" }
                if let tone = run.highlight {
                    value = tone == .amber ? "==\(value)==" : "=={\(tone.rawValue)}\(value)=="
                }
            }
            out += value
        }
        return out
    }

    static func stripInlineMarkdown(_ source: String) -> String {
        parseInlineRuns(source).map(\.text).joined()
    }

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
        var i = 0

        while i < lines.count {
            let line = lines[i]

            // Fenced code block
            if let fence = matchCodeFenceOpen(line) {
                var codeLines: [String] = []
                i += 1
                while i < lines.count {
                    if isMatchingCodeFenceClose(lines[i], fence: fence.marker) {
                        i += 1
                        break
                    }
                    codeLines.append(lines[i])
                    i += 1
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
                i += 1
                continue
            }

            // GFM Pipe Table
            if line.contains("|"), i + 1 < lines.count {
                let headers = splitTableLine(line)
                let separatorCells = splitTableLine(lines[i + 1])
                if isTableSeparator(separatorCells, expectedCount: headers.count) {
                    let alignments = parseTableAlignments(separatorCells)
                    var rows: [[String]] = []
                    i += 2
                    while i < lines.count {
                        let rowLine = lines[i]
                        if rowLine.trimmingCharacters(in: .whitespaces).isEmpty || !rowLine.contains("|") {
                            break
                        }
                        let cells = splitTableLine(rowLine)
                        rows.append((0 ..< headers.count).map { $0 < cells.count ? cells[$0] : "" })
                        i += 1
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
                i += 1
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
                i += 1
                continue
            }

            // Horizontal divider
            if isHorizontalDivider(line) {
                blocks.append(.empty(kind: .divider))
                i += 1
                continue
            }

            // Heading H1–H3 (clamp H4–H6 to H3)
            if let heading = matchHeading(line) {
                blocks.append(NoteDocBlock(
                    kind: .heading,
                    level: min(3, max(1, heading.level)),
                    text: heading.text
                ))
                i += 1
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
                i += 1
                continue
            }

            // Bullet list item
            if let bullet = matchBullet(line) {
                blocks.append(NoteDocBlock(
                    kind: .bullet,
                    level: bullet.level,
                    text: bullet.text
                ))
                i += 1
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
                i += 1
                continue
            }

            // Callout block: > [!NOTE|TIP|IMPORTANT|WARNING|CAUTION]
            if let calloutHeader = matchCalloutHeader(line) {
                var bodyLines: [String] = []
                if !calloutHeader.trailing.isEmpty {
                    bodyLines.append(calloutHeader.trailing)
                }
                i += 1
                while i < lines.count, let quoted = stripQuotePrefix(lines[i]) {
                    bodyLines.append(quoted)
                    i += 1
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
                i += 1
                while i < lines.count,
                      matchCalloutHeader(lines[i]) == nil,
                      let quoted = stripQuotePrefix(lines[i])
                {
                    quoteLines.append(quoted)
                    i += 1
                }
                blocks.append(NoteDocBlock(kind: .quote, text: quoteLines.joined(separator: "\n")))
                continue
            }

            // Paragraph (single line per block for crisp mobile editing)
            blocks.append(NoteDocBlock(kind: .paragraph, text: line))
            i += 1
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
        case .bullet:
            let indent = String(repeating: "  ", count: min(3, max(0, block.level)))
            return indent + "- " + block.text
        case .numbered:
            let indent = String(repeating: "  ", count: min(3, max(0, block.level)))
            let order = max(1, block.order)
            return "\(indent)\(order). \(block.text)"
        case .todo:
            let indent = String(repeating: "  ", count: min(3, max(0, block.level)))
            return indent + (block.checked ? "- [x] " : "- [ ] ") + block.text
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

    // MARK: - Task Toggle & Media Insertion

    /// Toggles the Nth GFM task list checkbox in Markdown while skipping fenced code blocks.
    static func toggleMarkdownTask(in markdown: String, at taskIndex: Int, checked: Bool) -> String {
        guard taskIndex >= 0 else { return markdown }
        let normalized = markdown
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
        var lines = normalized.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        var activeFence: String?
        var currentIndex = 0

        for i in lines.indices {
            let line = lines[i]
            if let openFence = matchCodeFenceOpen(line) {
                if let active = activeFence {
                    if isMatchingCodeFenceClose(line, fence: active) {
                        activeFence = nil
                    }
                } else {
                    activeFence = openFence.marker
                }
                continue
            }
            if activeFence != nil { continue }

            guard let match = matchTaskToggleLine(line) else { continue }
            if currentIndex == taskIndex {
                lines[i] = match.prefix + (checked ? "x" : " ") + match.suffix
                return lines.joined(separator: "\n")
            }
            currentIndex += 1
        }
        return markdown
    }

    /// Formats canonical Markdown for an uploaded attachment (image vs audio/file capsule).
    static func attachmentMarkdown(noteID: String, attachment: NoteAttachment) -> String {
        let encodedNote = noteID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? noteID
        let encodedID = attachment.id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? attachment.id
        let uri = "\(attachmentURIPrefix)\(encodedNote)/\(encodedID)"
        let safeName = escapeBracketText(attachment.fileName.isEmpty ? "attachment" : attachment.fileName)
        if attachment.type == "image" || attachment.mimeType.hasPrefix("image/") {
            return "![\(safeName)](\(uri))"
        }
        return "[\(safeName)](\(uri))"
    }

    /// Inserts attachment Markdown right after `afterBlock` (or at the end when out of bounds).
    static func insertAttachmentMarkdown(in markdown: String, attachment attachmentMarkdown: String, afterBlock: Int) -> String {
        if markdown.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return attachmentMarkdown
        }
        let blocks = parseNoteDocument(markdown)
        let inserted = parseNoteDocument(attachmentMarkdown)
        if afterBlock < 0 || afterBlock >= blocks.count {
            let trimmedEnd = markdown.replacingOccurrences(of: #"\s+$"#, with: "", options: .regularExpression)
            return trimmedEnd + "\n\n" + attachmentMarkdown
        }
        var next: [NoteDocBlock] = []
        next.append(contentsOf: blocks[...afterBlock])
        next.append(contentsOf: inserted)
        if afterBlock + 1 < blocks.count {
            next.append(contentsOf: blocks[(afterBlock + 1)...])
        }
        return serializeNoteDocument(next)
    }

    static func insertAttachmentMarkdown(in markdown: String, noteID: String, attachment: NoteAttachment, afterBlock: Int) -> String {
        insertAttachmentMarkdown(
            in: markdown,
            attachment: attachmentMarkdown(noteID: noteID, attachment: attachment),
            afterBlock: afterBlock
        )
    }

    // MARK: - Inline Formatting Helpers

    static func wrapInlineMarkdown(
        _ source: String,
        start: Int,
        end: Int,
        prefix: String,
        suffix: String,
        placeholder: String
    ) -> String {
        let chars = Array(source)
        let safeStart = max(0, min(start, chars.count))
        let safeEnd = max(safeStart, min(end, chars.count))
        let head = String(chars[0 ..< safeStart])
        let selected = String(chars[safeStart ..< safeEnd])
        let tail = String(chars[safeEnd ..< chars.count])

        if selected.hasPrefix(prefix), selected.hasSuffix(suffix),
           selected.count >= prefix.count + suffix.count
        {
            let unwrapped = String(selected.dropFirst(prefix.count).dropLast(suffix.count))
            return head + unwrapped + tail
        }
        let inner = selected.isEmpty ? placeholder : selected
        return head + prefix + inner + suffix + tail
    }

    static func applyHighlight(
        _ source: String,
        start: Int = 0,
        end: Int? = nil,
        tone: NoteHighlightTone?
    ) -> String {
        let chars = Array(source)
        let rawEnd = end ?? chars.count
        let safeStart = max(0, min(start, chars.count))
        let safeEnd = max(safeStart, min(rawEnd, chars.count))
        let hasSelection = safeEnd > safeStart
        let targetStart = hasSelection ? safeStart : 0
        let targetEnd = hasSelection ? safeEnd : chars.count

        let head = String(chars[0 ..< targetStart])
        let target = String(chars[targetStart ..< targetEnd])
        let tail = String(chars[targetEnd ..< chars.count])

        let stripped: String = if let pattern = highlightStripPattern {
            pattern.stringByReplacingMatches(
                in: target,
                range: NSRange(target.startIndex ..< target.endIndex, in: target),
                withTemplate: "$1"
            )
        } else {
            target
        }

        guard let tone else {
            return head + stripped + tail
        }
        let content = stripped.isEmpty ? "高亮内容" : stripped
        let wrapped = tone == .amber ? "==\(content)==" : "=={\(tone.rawValue)}\(content)=="
        return head + wrapped + tail
    }

    // MARK: - Attachment URI Helpers

    static func isNoteAttachmentURI(_ href: String) -> Bool {
        href.hasPrefix(attachmentURIPrefix)
    }

    static func noteAttachmentID(from href: String) -> String? {
        guard href.hasPrefix(attachmentURIPrefix) else { return nil }
        let tail = String(href.dropFirst(attachmentURIPrefix.count))
        guard let slash = tail.firstIndex(of: "/") else { return nil }
        let rawID = String(tail[tail.index(after: slash)...])
        let decoded = rawID.removingPercentEncoding ?? rawID
        return decoded.isEmpty ? nil : decoded
    }

    // MARK: - Rich AttributedString Rendering

    static func renderInlineAttributedString(
        _ source: String,
        dark: Bool,
        accentColor: Color,
        codeBackground: Color
    ) -> AttributedString {
        let runs = parseInlineRuns(source)
        var result = AttributedString()
        for run in runs where !run.text.isEmpty {
            var segment = AttributedString(run.text)
            if run.code {
                segment.font = .system(.callout, design: .monospaced)
                segment.backgroundColor = codeBackground
            } else {
                if run.bold, run.italic {
                    segment.inlinePresentationIntent = [.stronglyEmphasized, .emphasized]
                } else if run.bold {
                    segment.inlinePresentationIntent = .stronglyEmphasized
                } else if run.italic {
                    segment.inlinePresentationIntent = .emphasized
                }
                if run.strike {
                    segment.strikethroughStyle = .single
                }
                if let tone = run.highlight {
                    segment.backgroundColor = tone.backgroundColor(dark: dark)
                    segment.foregroundColor = tone.foregroundColor(dark: dark)
                }
                if !run.href.isEmpty {
                    segment.foregroundColor = accentColor
                    segment.underlineStyle = .single
                    if let url = URL(string: run.href) {
                        segment.link = url
                    }
                }
            }
            result.append(segment)
        }
        return result
    }

    // MARK: - AI Patch Application

    static func applyNotePatch(markdown: String, operations: [NotePatchOperation]) -> String {
        var result = markdown
        let rangeOps = operations
            .filter { $0.type == "replaceRange" || $0.type == "insertAt" }
            .sorted { operationOffset($0) > operationOffset($1) }

        for op in rangeOps {
            let chars = Array(result)
            if op.type == "replaceRange", let from = op.from, let to = op.to {
                let start = max(0, min(from, chars.count))
                let end = max(start, min(to, chars.count))
                result = String(chars[0 ..< start]) + (op.markdown ?? "") + String(chars[end ..< chars.count])
            } else if op.type == "insertAt", let offset = op.offset {
                let pos = max(0, min(offset, chars.count))
                result = String(chars[0 ..< pos]) + (op.markdown ?? "") + String(chars[pos ..< chars.count])
            }
        }

        for op in operations {
            switch op.type {
            case "prependSection":
                let section = formatSection(heading: op.heading ?? "", markdown: op.markdown ?? "")
                result = result.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? section : section + "\n\n" + result
            case "appendSection":
                let section = formatSection(heading: op.heading ?? "", markdown: op.markdown ?? "")
                let trimmed = result.replacingOccurrences(of: #"\s+$"#, with: "", options: .regularExpression)
                result = trimmed.isEmpty ? section : trimmed + "\n\n" + section
            case "replaceSection":
                if let sectionId = op.sectionId {
                    result = replaceSection(in: result, sectionID: sectionId, replacement: op.markdown ?? "")
                }
            default:
                break
            }
        }
        return result
    }

    private static func operationOffset(_ op: NotePatchOperation) -> Int {
        if op.type == "replaceRange" { return op.from ?? -1 }
        if op.type == "insertAt" { return op.offset ?? -1 }
        return -1
    }

    private static func formatSection(heading: String, markdown: String) -> String {
        let title = heading.trimmingCharacters(in: .whitespacesAndNewlines)
        let body = markdown.trimmingCharacters(in: .whitespacesAndNewlines)
        return title.isEmpty ? body : "## \(title)\n\n\(body)"
    }

    private static func replaceSection(in markdown: String, sectionID: String, replacement: String) -> String {
        let normalized = sectionID.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !normalized.isEmpty else { return markdown }
        let lines = markdown.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        var start = -1
        var end = lines.count
        for (idx, line) in lines.enumerated() {
            guard let heading = matchHeading(line) else { continue }
            let slug = heading.text.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
                .replacingOccurrences(of: #"[^a-z0-9\u4e00-\u9fff]+"#, with: "-", options: .regularExpression)
                .trimmingCharacters(in: CharacterSet(charactersIn: "-"))
            if start < 0, slug == normalized {
                start = idx
            } else if start >= 0 {
                end = idx
                break
            }
        }
        guard start >= 0 else { return markdown }
        let replacementLines = replacement.trimmingCharacters(in: .whitespacesAndNewlines)
            .split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        return (Array(lines[...start]) + replacementLines + Array(lines[end...])).joined(separator: "\n")
    }

    // MARK: - Private Line Matchers

    private static func escapeBracketText(_ value: String) -> String {
        value
            .replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "[", with: "\\[")
            .replacingOccurrences(of: "]", with: "\\]")
    }

    private static func unescapeBracketText(_ value: String) -> String {
        var result = ""
        var escaped = false
        for ch in value {
            if escaped {
                result.append(ch)
                escaped = false
            } else if ch == "\\" {
                escaped = true
            } else {
                result.append(ch)
            }
        }
        if escaped { result.append("\\") }
        return result
    }

    private static func unescapeParenText(_ value: String) -> String {
        value.replacingOccurrences(of: "\\(", with: "(")
            .replacingOccurrences(of: "\\)", with: ")")
    }

    private static func escapeTableCell(_ value: String) -> String {
        let singleLine = value
            .replacingOccurrences(of: "\r\n", with: " ")
            .replacingOccurrences(of: "\n", with: " ")
            .trimmingCharacters(in: .whitespaces)
        let chars = Array(singleLine)
        var out = ""
        var backticks = 0
        var i = 0
        while i < chars.count {
            let ch = chars[i]
            if ch == "`" {
                var end = i
                while end < chars.count, chars[end] == "`" { end += 1 }
                let count = end - i
                if backticks == 0 { backticks = count } else if backticks == count { backticks = 0 }
                out.append(String(repeating: "`", count: count))
                i = end
                continue
            }
            if ch == "|", backticks == 0 {
                out.append("\\|")
            } else {
                out.append(ch)
            }
            i += 1
        }
        return out
    }

    private static func splitTableLine(_ line: String) -> [String] {
        var source = line.trimmingCharacters(in: .whitespaces)
        if source.hasPrefix("|") { source.removeFirst() }
        if source.hasSuffix("|"), !source.hasSuffix(#"\|"#) { source.removeLast() }
        var cells: [String] = []
        var cell = ""
        var backticks = 0
        let chars = Array(source)
        var i = 0
        while i < chars.count {
            let ch = chars[i]
            if ch == "\\", i + 1 < chars.count, chars[i + 1] == "|" {
                cell.append("|")
                i += 2
                continue
            }
            if ch == "`" {
                var end = i
                while end < chars.count, chars[end] == "`" { end += 1 }
                let count = end - i
                if backticks == 0 { backticks = count } else if backticks == count { backticks = 0 }
                cell.append(String(repeating: "`", count: count))
                i = end
                continue
            }
            if ch == "|", backticks == 0 {
                cells.append(cell.trimmingCharacters(in: .whitespaces))
                cell = ""
            } else {
                cell.append(ch)
            }
            i += 1
        }
        cells.append(cell.trimmingCharacters(in: .whitespaces))
        return cells
    }

    private static func isTableSeparator(_ cells: [String], expectedCount: Int) -> Bool {
        guard !cells.isEmpty, cells.count == expectedCount else { return false }
        return cells.allSatisfy { $0.range(of: #"^:?-{3,}:?$"#, options: .regularExpression) != nil }
    }

    private static func parseTableAlignments(_ cells: [String]) -> [NoteTableAlignment] {
        cells.map { cell in
            let left = cell.hasPrefix(":")
            let right = cell.hasSuffix(":")
            if left, right { return .center }
            if right { return .right }
            return .left
        }
    }

    private static func matchCodeFenceOpen(_ line: String) -> (marker: String, language: String)? {
        let leadingSpaces = line.prefix { $0 == " " }.count
        guard leadingSpaces <= 3 else { return nil }
        let rest = line.dropFirst(leadingSpaces)
        guard let first = rest.first, first == "`" || first == "~" else { return nil }
        let marker = String(rest.prefix { $0 == first })
        guard marker.count >= 3 else { return nil }
        let tail = String(rest.dropFirst(marker.count)).trimmingCharacters(in: .whitespaces)
        let language = tail.split(whereSeparator: \.isWhitespace).first.map(String.init) ?? ""
        return (marker, language)
    }

    private static func isMatchingCodeFenceClose(_ line: String, fence: String) -> Bool {
        let leadingSpaces = line.prefix { $0 == " " }.count
        guard leadingSpaces <= 3 else { return false }
        let rest = line.dropFirst(leadingSpaces)
        guard let fenceChar = fence.first, rest.first == fenceChar else { return false }
        let marker = rest.prefix { $0 == fenceChar }
        guard marker.count >= fence.count else { return false }
        return rest.dropFirst(marker.count).trimmingCharacters(in: .whitespaces).isEmpty
    }

    private static func isHorizontalDivider(_ line: String) -> Bool {
        line.range(of: #"^\s{0,3}(---+|\*\*\*+|___+)\s*$"#, options: .regularExpression) != nil
    }

    private static func matchHeading(_ line: String) -> (level: Int, text: String)? {
        let marks = line.prefix { $0 == "#" }.count
        guard (1 ... 6).contains(marks), line.dropFirst(marks).hasPrefix(" ") else { return nil }
        return (marks, String(line.dropFirst(marks + 1)))
    }

    private static func matchTodo(_ line: String) -> (level: Int, checked: Bool, text: String)? {
        let indent = line.prefix { $0 == " " }.count
        let rest = line.dropFirst(indent)
        guard let first = rest.first, "-+*".contains(first) else { return nil }
        let afterMarker = rest.dropFirst()
        let spacesAfter = afterMarker.prefix { $0 == " " }.count
        guard spacesAfter >= 1 else { return nil }
        let box = afterMarker.dropFirst(spacesAfter)
        guard box.count >= 3,
              box[box.startIndex] == "[",
              box[box.index(box.startIndex, offsetBy: 2)] == "]"
        else { return nil }
        let stateChar = box[box.index(after: box.startIndex)]
        guard stateChar == " " || stateChar == "x" || stateChar == "X" else { return nil }
        let afterBox = box.dropFirst(3)
        let text = afterBox.hasPrefix(" ") ? String(afterBox.dropFirst()) : String(afterBox)
        return (min(3, indent / 2), stateChar == "x" || stateChar == "X", text)
    }

    private static func matchBullet(_ line: String) -> (level: Int, text: String)? {
        let indent = line.prefix { $0 == " " }.count
        let rest = line.dropFirst(indent)
        guard let first = rest.first, "-+*".contains(first) else { return nil }
        let afterMarker = rest.dropFirst()
        let spacesAfter = afterMarker.prefix { $0 == " " }.count
        guard spacesAfter >= 1 else { return nil }
        return (min(3, indent / 2), String(afterMarker.dropFirst(spacesAfter)))
    }

    private static func matchNumbered(_ line: String) -> (level: Int, order: Int, text: String)? {
        let indent = line.prefix { $0 == " " }.count
        let rest = line.dropFirst(indent)
        let digits = rest.prefix { $0.isNumber }
        guard !digits.isEmpty, digits.count < 6, let order = Int(digits) else { return nil }
        let afterDigits = rest.dropFirst(digits.count)
        guard afterDigits.hasPrefix(". ") || afterDigits.hasPrefix(") ") else { return nil }
        return (min(3, indent / 2), max(1, order), String(afterDigits.dropFirst(2)))
    }

    private static func matchCalloutHeader(_ line: String) -> (kind: NoteCalloutKind, trailing: String)? {
        guard let stripped = stripQuotePrefix(line) else { return nil }
        let trimmed = stripped.trimmingCharacters(in: .whitespaces)
        guard trimmed.hasPrefix("[!"), let close = trimmed.firstIndex(of: "]") else { return nil }
        let rawKind = String(trimmed[trimmed.index(trimmed.startIndex, offsetBy: 2) ..< close]).uppercased()
        guard let kind = NoteCalloutKind(rawValue: rawKind) else { return nil }
        let trailing = String(trimmed[trimmed.index(after: close)...]).trimmingCharacters(in: .whitespaces)
        return (kind, trailing)
    }

    private static func stripQuotePrefix(_ line: String) -> String? {
        let trimmedLeading = line.drop { $0 == " " || $0 == "\t" }
        guard trimmedLeading.hasPrefix(">") else { return nil }
        let afterAngle = trimmedLeading.dropFirst()
        return afterAngle.hasPrefix(" ") ? String(afterAngle.dropFirst()) : String(afterAngle)
    }

    private static func matchStandaloneImage(_ trimmed: String) -> (alt: String, href: String, compact: Bool)? {
        guard trimmed.hasPrefix("!["), trimmed.hasSuffix(")") else { return nil }
        // Find matching unescaped ](
        let chars = Array(trimmed)
        var splitIndex: Int?
        var i = 2
        while i + 1 < chars.count {
            if chars[i] == "\\" {
                i += 2
                continue
            }
            if chars[i] == "]", chars[i + 1] == "(" {
                splitIndex = i
                break
            }
            i += 1
        }
        guard let split = splitIndex else { return nil }
        let rawAlt = unescapeBracketText(String(chars[2 ..< split]))
        let href = String(chars[(split + 2) ..< (chars.count - 1)])
        guard !href.isEmpty, !href.contains(where: { $0.isWhitespace || $0 == ")" }) else { return nil }
        if rawAlt.hasSuffix("|thumb") {
            return (String(rawAlt.dropLast(6)), href, true)
        }
        return (rawAlt, href, false)
    }

    private static func matchStandaloneAttachment(_ trimmed: String) -> (label: String, href: String)? {
        guard trimmed.hasPrefix("["), trimmed.hasSuffix(")") else { return nil }
        let chars = Array(trimmed)
        var splitIndex: Int?
        var i = 1
        while i + 1 < chars.count {
            if chars[i] == "\\" {
                i += 2
                continue
            }
            if chars[i] == "]", chars[i + 1] == "(" {
                splitIndex = i
                break
            }
            i += 1
        }
        guard let split = splitIndex else { return nil }
        let label = unescapeBracketText(String(chars[1 ..< split]))
        let href = String(chars[(split + 2) ..< (chars.count - 1)])
        guard href.hasPrefix(attachmentURIPrefix),
              !href.contains(where: { $0.isWhitespace || $0 == ")" })
        else { return nil }
        return (label, href)
    }

    private static func matchTaskToggleLine(_ line: String) -> (prefix: String, suffix: String)? {
        guard let regex = try? NSRegularExpression(pattern: #"^(\s*(?:[-+*]|\d+[.)])\s+\[)([ xX])(\]\s*.*)$"#),
              let match = regex.firstMatch(in: line, range: NSRange(line.startIndex ..< line.endIndex, in: line)),
              let pRange = Range(match.range(at: 1), in: line),
              let sRange = Range(match.range(at: 3), in: line)
        else { return nil }
        return (String(line[pRange]), String(line[sRange]))
    }
}
