import SwiftUI

struct StreamingMarkdownText: View {
    private static let syncParseLimitUTF16 = 4096

    let source: String
    let streaming: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @State private var prefix = AttributedString()
    @State private var suffix = AttributedString()
    @State private var rendered = ""
    @State private var renderedCount = 0
    @State private var parsedSource: String?
    @State private var pendingSource: String?
    @State private var parseTask: Task<Void, Never>?
    @State private var tailAlpha = 1.0

    var body: some View {
        let needsSyncFallback = (parsedSource == nil || (parsedSource != source && prefix.characters.isEmpty && suffix.characters.isEmpty))
            && source.utf16.count <= Self.syncParseLimitUTF16
        let initialFallback: AttributedString? = needsSyncFallback
            ? Self.parseInline(source).parsed
            : nil
        Group {
            if let initialFallback {
                Text(initialFallback)
            } else {
                Text("\(Text(prefix))\(Text(suffix).foregroundStyle(.primary.opacity(tailAlpha)))")
            }
        }
        .onChange(of: source, initial: true) { _, next in
            updateInline(for: next)
        }
        .onDisappear {
            parseTask?.cancel()
            parseTask = nil
        }
        .onChange(of: streaming) {
            if !streaming {
                tailAlpha = 1
            }
        }
        .onChange(of: reduceMotion) {
            if reduceMotion {
                tailAlpha = 1
            }
        }
        .onChange(of: scenePhase) {
            if scenePhase != .active {
                tailAlpha = 1
            }
        }
    }

    private struct ParsedInline: Sendable {
        let parsed: AttributedString
        let plain: String
        let count: Int
        let bounded: Bool
    }

    nonisolated static func parseInlineAttributedString(_ text: String) -> AttributedString {
        var parsed = (try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
            ?? AttributedString(text)
        for run in parsed.runs where run.inlinePresentationIntent?.contains(.code) == true {
            parsed[run.range].backgroundColor = Color.primary.opacity(0.07)
        }
        return parsed
    }

    private nonisolated static func parseInline(_ text: String) -> ParsedInline {
        let parsed = parseInlineAttributedString(text)
        let plain = String(parsed.characters)
        return ParsedInline(parsed: parsed, plain: plain, count: parsed.characters.count, bounded: text.utf16.count <= 8192)
    }

    private func updateInline(for text: String) {
        guard text != parsedSource else { return }
        if text.utf16.count <= Self.syncParseLimitUTF16 {
            parseTask?.cancel()
            parseTask = nil
            pendingSource = nil
            let result = Self.parseInline(text)
            commit(parsed: result.parsed, plain: result.plain, count: result.count, bounded: result.bounded, rawSource: text)
            return
        }
        pendingSource = text
        guard parseTask == nil else { return }
        parseTask = Task { @MainActor in
            defer { parseTask = nil }
            while !Task.isCancelled, let candidate = pendingSource {
                pendingSource = nil
                let result = await Task.detached(priority: .userInitiated) {
                    Self.parseInline(candidate)
                }.value
                guard !Task.isCancelled else { return }
                commit(parsed: result.parsed, plain: result.plain, count: result.count, bounded: result.bounded, rawSource: candidate)
            }
        }
    }

    private func commit(parsed: AttributedString, plain next: String, count: Int, bounded: Bool, rawSource: String) {
        let added = count - renderedCount
        let fade = bounded && streaming && !reduceMotion && scenePhase == .active && !rendered.isEmpty
            && next.hasPrefix(rendered) && (1 ... 256).contains(added) && renderedCount <= count
        let splitIndex = fade
            ? parsed.characters.index(parsed.startIndex, offsetBy: renderedCount, limitedBy: parsed.endIndex)
            : nil
        if let split = splitIndex {
            prefix = AttributedString(parsed[..<split])
            suffix = AttributedString(parsed[split...])
        } else {
            prefix = parsed
            suffix = AttributedString()
        }
        let didFade = splitIndex != nil
        rendered = next
        renderedCount = count
        parsedSource = rawSource
        tailAlpha = didFade ? 0.45 : 1
        if didFade {
            MobileMotion.perform(MobileMotion.exitDuration, reduceMotion: reduceMotion) { tailAlpha = 1 }
        }
    }
}
