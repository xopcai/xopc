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
        let key = switch self {
        case .amber: "暖黄"
        case .mint: "薄荷"
        case .blue: "浅蓝"
        case .purple: "柔紫"
        case .coral: "珊瑚"
        }
        return AppLocalization.string(key, locale: AppLocalization.selectedLocale)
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
        let key = switch self {
        case .note: "提示"
        case .tip: "技巧"
        case .important: "重要"
        case .warning: "注意"
        case .caution: "警示"
        }
        return AppLocalization.string(key, locale: AppLocalization.selectedLocale)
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

    var isTextEditable: Bool {
        switch kind {
        case .paragraph, .heading, .bullet, .numbered, .todo, .quote, .callout:
            true
        case .code, .table, .divider, .image, .attachment:
            false
        }
    }

    var isStyledDemotable: Bool {
        switch kind {
        case .heading, .bullet, .numbered, .todo, .quote, .callout:
            true
        default:
            false
        }
    }
}

/// Pure editing helpers for line-start Markdown shortcuts and smart empty-block backspace.
enum NoteBlockEditing: Sendable {
    struct ShortcutOutcome: Equatable, Sendable {
        let block: NoteDocBlock
        let trailingParagraph: NoteDocBlock?
    }

    struct BackspaceOutcome: Equatable, Sendable {
        let blocks: [NoteDocBlock]
        let focusIndex: Int
        let changed: Bool
    }

    /// Detects Markdown line-start shortcuts typed at the beginning of a paragraph block.
    static func applyLineStartShortcut(to block: NoteDocBlock, newText: String) -> ShortcutOutcome? {
        guard block.kind == .paragraph else { return nil }
        return matchHeadingOrBulletShortcut(blockID: block.id, newText: newText)
            ?? matchChecklistOrBlockShortcut(blockID: block.id, newText: newText)
            ?? matchNumberedShortcut(blockID: block.id, newText: newText)
    }

    private static func matchHeadingOrBulletShortcut(blockID: String, newText: String) -> ShortcutOutcome? {
        if newText.hasPrefix("### ") {
            return ShortcutOutcome(block: NoteDocBlock(id: blockID, kind: .heading, level: 3, text: String(newText.dropFirst(4))), trailingParagraph: nil)
        }
        if newText.hasPrefix("## ") {
            return ShortcutOutcome(block: NoteDocBlock(id: blockID, kind: .heading, level: 2, text: String(newText.dropFirst(3))), trailingParagraph: nil)
        }
        if newText.hasPrefix("# ") {
            return ShortcutOutcome(block: NoteDocBlock(id: blockID, kind: .heading, level: 1, text: String(newText.dropFirst(2))), trailingParagraph: nil)
        }
        if newText.hasPrefix("- ") || newText.hasPrefix("* ") {
            return ShortcutOutcome(block: NoteDocBlock(id: blockID, kind: .bullet, level: 0, text: String(newText.dropFirst(2))), trailingParagraph: nil)
        }
        return nil
    }

    private static func matchChecklistOrBlockShortcut(blockID: String, newText: String) -> ShortcutOutcome? {
        if newText.hasPrefix("[] ") {
            return ShortcutOutcome(block: NoteDocBlock(id: blockID, kind: .todo, level: 0, checked: false, text: String(newText.dropFirst(3))), trailingParagraph: nil)
        }
        if newText.hasPrefix("[ ] ") {
            return ShortcutOutcome(block: NoteDocBlock(id: blockID, kind: .todo, level: 0, checked: false, text: String(newText.dropFirst(4))), trailingParagraph: nil)
        }
        if newText.hasPrefix("[x] ") || newText.hasPrefix("[X] ") {
            return ShortcutOutcome(block: NoteDocBlock(id: blockID, kind: .todo, level: 0, checked: true, text: String(newText.dropFirst(4))), trailingParagraph: nil)
        }
        if newText.hasPrefix("> ") {
            return ShortcutOutcome(block: NoteDocBlock(id: blockID, kind: .quote, level: 0, text: String(newText.dropFirst(2))), trailingParagraph: nil)
        }
        if newText.hasPrefix("--- ") {
            return ShortcutOutcome(
                block: NoteDocBlock(id: blockID, kind: .divider),
                trailingParagraph: NoteDocBlock(kind: .paragraph, text: String(newText.dropFirst(4)))
            )
        }
        return nil
    }

    /// Converts a paragraph whose line before Return is `---` into a divider + trailing paragraph.
    static func applyDividerOnEnter(to block: NoteDocBlock, before: String, after: String) -> ShortcutOutcome? {
        guard block.kind == .paragraph,
              before.trimmingCharacters(in: .whitespaces) == "---"
        else { return nil }
        return ShortcutOutcome(
            block: NoteDocBlock(id: block.id, kind: .divider),
            trailingParagraph: NoteDocBlock(kind: .paragraph, text: after)
        )
    }

    private static func matchNumberedShortcut(blockID: String, newText: String) -> ShortcutOutcome? {
        let digits = newText.prefix { $0.isNumber }
        guard !digits.isEmpty, digits.count < 6, let order = Int(digits), order >= 1 else { return nil }
        let afterDigits = newText.dropFirst(digits.count)
        guard afterDigits.hasPrefix(". ") else { return nil }
        return ShortcutOutcome(
            block: NoteDocBlock(id: blockID, kind: .numbered, level: 0, order: order, text: String(afterDigits.dropFirst(2))),
            trailingParagraph: nil
        )
    }

    /// Demotes an empty styled block back to a paragraph, or removes an empty paragraph at `index > 0`
    /// and focuses the preceding block.
    static func handleBackspaceOnEmptyBlock(blocks: [NoteDocBlock], at index: Int) -> BackspaceOutcome {
        guard blocks.indices.contains(index), blocks[index].text.isEmpty else {
            return BackspaceOutcome(blocks: blocks, focusIndex: index, changed: false)
        }
        var next = blocks
        let target = next[index]
        if target.isStyledDemotable {
            next[index].kind = .paragraph
            next[index].level = 0
            next[index].checked = false
            next[index].order = 1
            return BackspaceOutcome(blocks: next, focusIndex: index, changed: true)
        }
        if target.kind == .paragraph, index > 0 {
            next.remove(at: index)
            return BackspaceOutcome(blocks: next, focusIndex: index - 1, changed: true)
        }
        return BackspaceOutcome(blocks: blocks, focusIndex: index, changed: false)
    }
}
