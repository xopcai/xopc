import Foundation

extension NoteMarkdownCodec {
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

        for lineIndex in lines.indices {
            let line = lines[lineIndex]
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
            if activeFence != nil {
                continue
            }

            guard let match = matchTaskToggleLine(line) else { continue }
            if currentIndex == taskIndex {
                lines[lineIndex] = match.prefix + (checked ? "x" : " ") + match.suffix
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

    // MARK: - AI Patch Application

    static func applyNotePatch(markdown: String, operations: [NotePatchOperation]) -> String {
        var result = markdown
        let rangeOps = operations
            .filter { $0.type == "replaceRange" || $0.type == "insertAt" }
            .sorted { operationOffset($0) > operationOffset($1) }

        for operation in rangeOps {
            let chars = Array(result)
            if operation.type == "replaceRange", let from = operation.from, let upperOffset = operation.toOffset {
                let start = max(0, min(from, chars.count))
                let end = max(start, min(upperOffset, chars.count))
                result = String(chars[0 ..< start]) + (operation.markdown ?? "") + String(chars[end ..< chars.count])
            } else if operation.type == "insertAt", let offset = operation.offset {
                let pos = max(0, min(offset, chars.count))
                result = String(chars[0 ..< pos]) + (operation.markdown ?? "") + String(chars[pos ..< chars.count])
            }
        }

        for operation in operations {
            switch operation.type {
            case "prependSection":
                let section = formatSection(heading: operation.heading ?? "", markdown: operation.markdown ?? "")
                result = result.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? section : section + "\n\n" + result
            case "appendSection":
                let section = formatSection(heading: operation.heading ?? "", markdown: operation.markdown ?? "")
                let trimmed = result.replacingOccurrences(of: #"\s+$"#, with: "", options: .regularExpression)
                result = trimmed.isEmpty ? section : trimmed + "\n\n" + section
            case "replaceSection":
                if let sectionId = operation.sectionId {
                    result = replaceSection(in: result, sectionID: sectionId, replacement: operation.markdown ?? "")
                }
            default:
                break
            }
        }
        return result
    }

    /// Merges an AI edit proposal into `original` according to `mode` without duplicating
    /// existing content when the patch operations are additive or section-scoped.
    static func mergeAiProposal(
        original: String,
        operations: [NotePatchOperation],
        mode: NoteAiApplyMode
    ) -> String {
        let patched = applyNotePatch(markdown: original, operations: operations)
        switch mode {
        case .replace, .saveAsNew:
            return patched
        case .append:
            return mergeAiAppend(original: original, patched: patched, operations: operations)
        }
    }

    static func deriveAiNewNoteTitle(
        currentTitle: String,
        noteTitle: String?,
        updatedMarkdown: String,
        locale: Locale = AppLocalization.selectedLocale
    ) -> String {
        let trimmedCurrent = currentTitle.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedSaved = noteTitle?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let baseTitle = !trimmedCurrent.isEmpty ? trimmedCurrent : trimmedSaved
        if !baseTitle.isEmpty {
            return baseTitle.hasSuffix("(AI)") ? baseTitle : "\(baseTitle) (AI)"
        }
        if let firstHeading = parseNoteDocument(updatedMarkdown).first(where: { $0.kind == .heading }) {
            let headingText = stripInlineMarkdown(firstHeading.text).trimmingCharacters(in: .whitespacesAndNewlines)
            if !headingText.isEmpty {
                return headingText
            }
        }
        return NotePresentation.isChineseLocale(locale) ? "AI 整理笔记" : "AI Note"
    }

    private static func mergeAiAppend(
        original: String,
        patched: String,
        operations: [NotePatchOperation]
    ) -> String {
        let trimmedExisting = original.replacingOccurrences(of: #"\s+$"#, with: "", options: .regularExpression)
        let trimmedPatched = patched.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmedExisting.isEmpty {
            return trimmedPatched
        }
        if trimmedPatched.isEmpty || trimmedPatched == trimmedExisting {
            return original
        }

        let appendBody: String
        if trimmedPatched.hasPrefix(trimmedExisting) {
            let suffix = String(trimmedPatched.dropFirst(trimmedExisting.count))
                .trimmingCharacters(in: .whitespacesAndNewlines)
            appendBody = suffix
        } else if trimmedPatched.hasSuffix(trimmedExisting) {
            let prefix = String(trimmedPatched.dropLast(trimmedExisting.count))
                .trimmingCharacters(in: .whitespacesAndNewlines)
            appendBody = prefix
        } else if let extracted = extractScopedOperationPayload(from: operations) {
            appendBody = extracted
        } else {
            appendBody = trimmedPatched
        }

        guard !appendBody.isEmpty else { return original }
        return "\(trimmedExisting)\n\n---\n\n\(appendBody)"
    }

    private static func extractScopedOperationPayload(from operations: [NotePatchOperation]) -> String? {
        guard !operations.isEmpty else { return nil }
        let scopedTypes: Set<String> = ["appendSection", "prependSection", "insertAt", "replaceSection"]
        guard operations.allSatisfy({ scopedTypes.contains($0.type) }) else { return nil }
        let fragments: [String] = operations.compactMap { operation in
            switch operation.type {
            case "appendSection", "prependSection":
                let formatted = formatSection(heading: operation.heading ?? "", markdown: operation.markdown ?? "")
                return formatted.isEmpty ? nil : formatted
            case "insertAt", "replaceSection":
                let body = (operation.markdown ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                return body.isEmpty ? nil : body
            default:
                return nil
            }
        }
        let joined = fragments.joined(separator: "\n\n")
        return joined.isEmpty ? nil : joined
    }

    private static func operationOffset(_ operation: NotePatchOperation) -> Int {
        if operation.type == "replaceRange" {
            return operation.from ?? -1
        }
        if operation.type == "insertAt" {
            return operation.offset ?? -1
        }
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
}
