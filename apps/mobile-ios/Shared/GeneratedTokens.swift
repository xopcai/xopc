// GENERATED FILE — DO NOT EDIT. Run `pnpm run generate:tokens` from packages/design-tokens.
import SwiftUI

struct GeneratedMobileColorHexPalette: Sendable {
    let canvas: UInt32
    let panel: UInt32
    let grouped: UInt32
    let input: UInt32
    let active: UInt32
    let border: UInt32
    let foreground: UInt32
    let secondary: UInt32
    let tertiary: UInt32
    let action: UInt32
    let actionFg: UInt32
    let accentSoft: UInt32
    let onAction: UInt32
    let danger: UInt32
    let bubble: UInt32
    let assistantBubble: UInt32
    let card: UInt32
    let reaction: UInt32
}

enum GeneratedDesignTokens {
    static let radiusXs: CGFloat = 8
    static let radiusSm: CGFloat = 12
    static let radiusMd: CGFloat = 16
    static let radiusLg: CGFloat = 20
    static let radiusComposer: CGFloat = 24
    static let radiusPill: CGFloat = 999

    static func cornerScale(for schemeId: String) -> CGFloat {
        switch schemeId {
        case "emerald": return 0.8
        case "clay": return 1.2
        default: return 1.0
        }
    }

    static let dangerSoftLight: UInt32 = 0xFDECEC
    static let dangerSoftDark: UInt32 = 0x382124
    static let attentionLight: UInt32 = 0xFFF2D2
    static let attentionDark: UInt32 = 0x352C22
    static let onAttentionLight: UInt32 = 0x734600
    static let onAttentionDark: UInt32 = 0xFFBC63
    static let successLight: UInt32 = 0x176141
    static let successDark: UInt32 = 0x66D89A
    static let successSoftLight: UInt32 = 0xE6F5EC
    static let successSoftDark: UInt32 = 0x1A2F24
    static let scrimLightAlpha: Double = 0.38
    static let scrimDarkAlpha: Double = 0.48

    static func palette(schemeId: String, dark: Bool) -> GeneratedMobileColorHexPalette {
        switch (schemeId, dark) {
        case ("porcelain", false):
            return GeneratedMobileColorHexPalette(
                canvas: 0xF5EFE6,
                panel: 0xFFFCF7,
                grouped: 0xF1EAE0,
                input: 0xE5D9CC,
                active: 0xE3D4C6,
                border: 0xDFD5CA,
                foreground: 0x352E2A,
                secondary: 0x5F544D,
                tertiary: 0x63554B,
                action: 0x8C4D3B,
                actionFg: 0x7D4231,
                accentSoft: 0xEFE1D7,
                onAction: 0xFFFCF7,
                danger: 0xA12632,
                bubble: 0xE7DDD1,
                assistantBubble: 0xFFFCF7,
                card: 0xF7F1E8,
                reaction: 0xFFFCF7
            )
        case ("porcelain", true):
            return GeneratedMobileColorHexPalette(
                canvas: 0x211C19,
                panel: 0x2B2420,
                grouped: 0x251F1B,
                input: 0x3A3029,
                active: 0x4E3E34,
                border: 0x4A3E35,
                foreground: 0xF3EAE1,
                secondary: 0xC5B5A8,
                tertiary: 0xB09F92,
                action: 0xD8A38F,
                actionFg: 0xE6B4A0,
                accentSoft: 0x47372F,
                onAction: 0x211C19,
                danger: 0xFF8383,
                bubble: 0x4B382D,
                assistantBubble: 0x3A3029,
                card: 0x302822,
                reaction: 0x614A3E
            )
        case ("emerald", false):
            return GeneratedMobileColorHexPalette(
                canvas: 0xEBF6EF,
                panel: 0xFFFFFF,
                grouped: 0xF0FAF3,
                input: 0xD4EBDC,
                active: 0xC8EAD5,
                border: 0xB8E4C7,
                foreground: 0x052E16,
                secondary: 0x166534,
                tertiary: 0x2D6A4A,
                action: 0x087446,
                actionFg: 0x06663D,
                accentSoft: 0xD3F4E2,
                onAction: 0xFFFFFF,
                danger: 0xA12632,
                bubble: 0xD8EAE0,
                assistantBubble: 0xFFFFFF,
                card: 0xF4FBF6,
                reaction: 0xFFFFFF
            )
        case ("emerald", true):
            return GeneratedMobileColorHexPalette(
                canvas: 0x070D0A,
                panel: 0x121A16,
                grouped: 0x0C130F,
                input: 0x1F2B24,
                active: 0x1A4736,
                border: 0x1F4230,
                foreground: 0xD8FBE7,
                secondary: 0x74E3B4,
                tertiary: 0x59C598,
                action: 0x3AD296,
                actionFg: 0x78E4B8,
                accentSoft: 0x0E3C2D,
                onAction: 0x04160E,
                danger: 0xFF8383,
                bubble: 0x1E3A2D,
                assistantBubble: 0x1F2B24,
                card: 0x16241D,
                reaction: 0x2A4F3E
            )
        case ("clay", false):
            return GeneratedMobileColorHexPalette(
                canvas: 0xF5EDE1,
                panel: 0xFFFFFF,
                grouped: 0xF8F1E7,
                input: 0xE6DBCA,
                active: 0xE5D8C5,
                border: 0xDFD5C7,
                foreground: 0x141210,
                secondary: 0x544D42,
                tertiary: 0x5E5549,
                action: 0x6E502C,
                actionFg: 0x634726,
                accentSoft: 0xEFE6D6,
                onAction: 0xFFFFFF,
                danger: 0xA12632,
                bubble: 0xE6DDD0,
                assistantBubble: 0xFFFFFF,
                card: 0xF8F2E8,
                reaction: 0xFFFFFF
            )
        case ("clay", true):
            return GeneratedMobileColorHexPalette(
                canvas: 0x0C1A1A,
                panel: 0x172828,
                grouped: 0x122121,
                input: 0x233737,
                active: 0x335751,
                border: 0x294040,
                foreground: 0xFFF9EE,
                secondary: 0xA6D4C6,
                tertiary: 0x8EB8AC,
                action: 0xFFB084,
                actionFg: 0xFFC29E,
                accentSoft: 0x223E3D,
                onAction: 0x0C1A1A,
                danger: 0xFF8383,
                bubble: 0x27433E,
                assistantBubble: 0x233737,
                card: 0x1B2E2D,
                reaction: 0x365C55
            )
        case (_, false):
            return GeneratedMobileColorHexPalette(
                canvas: 0xF2F4F7,
                panel: 0xFFFFFF,
                grouped: 0xF7F9FC,
                input: 0xE0E6EF,
                active: 0xDCE3EE,
                border: 0xDCE2EC,
                foreground: 0x111827,
                secondary: 0x475569,
                tertiary: 0x526074,
                action: 0x2F5EF6,
                actionFg: 0x224FE0,
                accentSoft: 0xE8F0FF,
                onAction: 0xFFFFFF,
                danger: 0xA12632,
                bubble: 0xD3E0F2,
                assistantBubble: 0xFFFFFF,
                card: 0xFFFFFF,
                reaction: 0xFFFFFF
            )
        case (_, true):
            return GeneratedMobileColorHexPalette(
                canvas: 0x14171C,
                panel: 0x1B1F26,
                grouped: 0x171B21,
                input: 0x242933,
                active: 0x323B4A,
                border: 0x323844,
                foreground: 0xF4F6F8,
                secondary: 0xB8BEC8,
                tertiary: 0x9099A8,
                action: 0x6F91FF,
                actionFg: 0xA8BCFF,
                accentSoft: 0x1E2A48,
                onAction: 0x0E1320,
                danger: 0xFF8383,
                bubble: 0x2A364B,
                assistantBubble: 0x242933,
                card: 0x222730,
                reaction: 0x384660
            )
        }
    }
}
