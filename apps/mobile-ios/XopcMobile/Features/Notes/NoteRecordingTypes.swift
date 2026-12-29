import Foundation
import SwiftUI

enum NoteRecordingLiveFrameCodec {
    static let trackMix: UInt8 = 0
    static let codecPCM16LE: UInt8 = 1

    /// Encodes a binary audio frame matching `parseLiveAudioBinaryFrame` on the gateway:
    /// `[0] uint8 track`, `[1] uint8 codec`, `[2..9] f64 LE audioOffsetMs`, `[10..] PCM16 16kHz mono`.
    static func encodePCM16Frame(track: UInt8 = trackMix, audioOffsetMs: Double, pcm16: Data) -> Data {
        var frame = Data(capacity: 10 + pcm16.count)
        frame.append(track)
        frame.append(codecPCM16LE)
        var bits = max(0, audioOffsetMs).bitPattern.littleEndian
        withUnsafeBytes(of: &bits) { frame.append(contentsOf: $0) }
        frame.append(pcm16)
        return frame
    }

    /// Finds the byte offset where raw PCM16 sample bytes begin in a WAV file.
    static func wavDataOffset(in headerPrefix: Data) -> Int? {
        guard headerPrefix.count >= 12,
              String(bytes: headerPrefix[0 ..< 4], encoding: .ascii) == "RIFF",
              String(bytes: headerPrefix[8 ..< 12], encoding: .ascii) == "WAVE"
        else { return nil }
        var offset = 12
        while offset + 8 <= headerPrefix.count {
            let chunkID = String(bytes: headerPrefix[offset ..< (offset + 4)], encoding: .ascii)
            let size = headerPrefix.withUnsafeBytes { raw -> Int in
                let value = raw.loadUnaligned(fromByteOffset: offset + 4, as: UInt32.self)
                return Int(UInt32(littleEndian: value))
            }
            let contentOffset = offset + 8
            if chunkID == "data" {
                return contentOffset
            }
            offset = contentOffset + size + (size % 2)
        }
        return nil
    }
}

enum NoteRecordingSuggestionAction: String, CaseIterable, Identifiable, Sendable {
    case synthesizeWithNotes
    case extractKeyPointsAndTodos
    case openDirectChat

    var id: String {
        rawValue
    }

    var title: LocalizedStringResource {
        switch self {
        case .synthesizeWithNotes: "结合手记整理成笔记"
        case .extractKeyPointsAndTodos: "提炼要点与待办"
        case .openDirectChat: "直接对话梳理"
        }
    }

    var systemImage: String {
        switch self {
        case .synthesizeWithNotes: "sparkles"
        case .extractKeyPointsAndTodos: "checklist"
        case .openDirectChat: "bubble.left.and.bubble.right"
        }
    }

    func initialPrompt(locale: Locale = AppLocalization.selectedLocale) -> String? {
        let isEnglish = locale.language.languageCode?.identifier == "en"
        switch self {
        case .synthesizeWithNotes:
            return isEnglish
                ? "Combine my handwritten notes with the attached voice recordings into a clean, structured note. Preserve my own points and fold in key details from the recordings."
                : "请结合我在这篇笔记中的手记和附带的语音录音，整理成一份结构清晰的笔记。保留我的原始观点，并补充录音中的关键细节。"
        case .extractKeyPointsAndTodos:
            return isEnglish
                ? "Extract the core takeaways, key decisions, and an actionable to-do list from this note and its attached voice recordings."
                : "请从这篇笔记及附带的语音录音中提炼核心要点、关键结论与可执行待办清单。"
        case .openDirectChat:
            return nil
        }
    }
}

struct CapturedNoteRecordingFile: Sendable {
    let fileURL: URL
    let fileName: String
    let mimeType: String
    let duration: Double
}
