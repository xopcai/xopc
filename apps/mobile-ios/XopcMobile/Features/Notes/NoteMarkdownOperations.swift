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
}
