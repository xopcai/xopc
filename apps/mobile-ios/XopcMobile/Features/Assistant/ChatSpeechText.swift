import Foundation

enum ChatSpeechText {
    private static let firstChunkLimit = 160
    private static let chunkLimit = 420
    private static let breaks = [
        #"[。！？!?]+["'”’」』）)]*|\.+["'”’」』）)]*(?=\s)|\n+"#,
        #"[，、；：]|[,;:](?=\s)"#,
        #"\s"#
    ].compactMap { try? NSRegularExpression(pattern: $0) }

    static func chunks(from markdown: String) -> [String] {
        let patterns = [
            "(?s)```.*?```|~~~.*?~~~",
            "xopc-product-delivery:\\S+",
            "!\\[([^]]*)\\]\\([^)]*\\)",
            "\\[([^]]+)\\]\\([^)]*\\)",
            "https?://\\S+",
            "(?m)^#{1,6}\\s+|^\\s*[-*+]\\s+|^\\s*\\d+[.)]\\s+",
            "[|`*_~>]"
        ]
        var text = markdown
        for (index, pattern) in patterns.enumerated() {
            text = text.replacingOccurrences(
                of: pattern,
                with: index == 2 || index == 3 ? "$1" : " ",
                options: .regularExpression
            )
        }
        text = text.replacingOccurrences(of: "<[^>]+>", with: " ", options: .regularExpression)
            .replacingOccurrences(of: "[\\t ]+", with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)

        var chunks: [String] = []
        var rest = text as NSString
        var limit = firstChunkLimit
        while rest.length > limit {
            let window = rest.substring(to: limit + 1)
            let range = NSRange(location: 0, length: window.utf16.count)
            var end = breaks.lazy.compactMap { pattern in
                pattern.matches(in: window, range: range).last {
                    (limit / 2 ... limit).contains($0.range.upperBound)
                }?.range.upperBound
            }.first ?? limit
            if (0xD800 ... 0xDBFF).contains(rest.character(at: end - 1)) {
                end -= 1
            }
            chunks.append(rest.substring(to: end).trimmingCharacters(in: .whitespacesAndNewlines))
            rest = rest.substring(from: end).trimmingCharacters(in: .whitespacesAndNewlines) as NSString
            limit = chunkLimit
        }
        if rest.length > 0 {
            chunks.append(rest as String)
        }
        return chunks
    }

    static func language(for text: String, fallback: Locale) -> String {
        let han = text.unicodeScalars.filter { (0x3400 ... 0x9FFF).contains($0.value) }.count
        let latin = text.unicodeScalars.filter { (0x41 ... 0x5A).contains($0.value) || (0x61 ... 0x7A).contains($0.value) }.count
        if han == 0, latin == 0 {
            return fallback.language.languageCode?.identifier == "zh" ? "zh-CN" : "en-US"
        }
        return han * 2 >= latin ? "zh-CN" : "en-US"
    }
}

struct ChatSpeechScope: Hashable {
    let configuration: GatewayConfiguration
    let conversationID: String
    let transcriptID: String?
}

struct ChatSpeechReply: Equatable {
    let id: String
    let text: String
}

struct ChatSpeechObservation: Equatable {
    let scope: ChatSpeechScope
    let replies: [ChatSpeechReply]
    var rowIDs: [String] = []
    var playbackAllowed: Bool = true
    var canEnableContinuous: Bool = true
}
