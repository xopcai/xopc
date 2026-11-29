import CoreGraphics

/// Shared spatial, radius, height, and iconography tokens aligned across iOS, Android, and HarmonyOS.
enum MobileDesignTokens {
    static let pagePaddingX: CGFloat = 16
    static let contentPaddingX: CGFloat = 20
    static let sheetPaddingX: CGFloat = 20
    static let cardPadding: CGFloat = 16
    static let cardPaddingCompact: CGFloat = 14
    static let itemGap: CGFloat = 8
    static let groupGap: CGFloat = 12
    static let sectionGap: CGFloat = 24

    static let radiusXs: CGFloat = GeneratedDesignTokens.radiusXs
    static let radiusSm: CGFloat = GeneratedDesignTokens.radiusSm
    static let radiusMd: CGFloat = GeneratedDesignTokens.radiusMd
    static let radiusLg: CGFloat = GeneratedDesignTokens.radiusLg
    static let radiusComposer: CGFloat = GeneratedDesignTokens.radiusComposer

    static let buttonHeightSm: CGFloat = 36
    static let buttonHeightMd: CGFloat = 44
    static let buttonHeightLg: CGFloat = 48

    static let iconHeader: CGFloat = 20
    static let iconRow: CGFloat = 18
    static let iconChevron: CGFloat = 14

    static let disabledOpacity: Double = 0.42
}
