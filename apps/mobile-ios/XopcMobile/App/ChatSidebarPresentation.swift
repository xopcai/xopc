import SwiftUI
import UIKit

struct ChatSidebarPresentation<Sidebar: View>: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    @Environment(\.openURL) private var openURL
    @Environment(\.colorScheme) private var colorScheme
    let isOpen: Bool
    let canOpenBySwipe: Bool
    var isMenuOpen: Bool = false
    let onSetOpen: (Bool) -> Void
    @ViewBuilder let sidebar: () -> Sidebar

    func body(content: Content) -> some View {
        content
            .accessibilityHidden(isOpen)
            .overlay {
                ChatSidebarOverlayRepresentable(
                    config: ChatSidebarOverlayConfig(
                        isOpen: isOpen, canOpenBySwipe: canOpenBySwipe, isMenuOpen: isMenuOpen,
                        reduceMotion: reduceMotion, colorScheme: colorScheme, onSetOpen: onSetOpen
                    ),
                    content: ChatSidebarHostedContent(
                        sidebar: sidebar(), mobileTheme: mobileTheme, locale: locale, openURL: openURL
                    )
                )
                .ignoresSafeArea()
                .accessibilityHidden(!isOpen)
            }
    }
}

struct ChatSidebarSlide {
    let from, target: CGFloat
    let start, duration: TimeInterval

    init(from: CGFloat, target: CGFloat, velocity: CGFloat, reduceMotion: Bool, start: TimeInterval) {
        self.from = from; self.target = target; self.start = start
        let remaining = target - from
        let base = MobileMotion.standardDuration * sqrt(abs(remaining))
        let flick = remaining * velocity > 0 ? 1.6 * abs(remaining / velocity) : base
        duration = reduceMotion || remaining == 0 ? 0 : max(0.08, min(base, flick))
    }

    /// Sample the same ease-out curve only when another gesture interrupts the slide.
    func position(at time: TimeInterval) -> CGFloat {
        guard duration > 0, time < start + duration else { return target }
        return from + (target - from) * UnitCurve.easeOut.value(at: max(0, time - start) / duration)
    }

    static func shouldSwitch(travel: CGFloat, speed: CGFloat, width: CGFloat) -> Bool {
        width > 0 && speed > -550 && (travel >= min(width * 0.32, 96) || (travel >= 24 && speed >= 550))
    }
}

enum SidebarConversationAction: String {
    case markRead = "mark-read", pin, unpin, rename, share, archive, unarchive, delete
}

func sidebarGlyph(_ icon: String, size: CGFloat) -> some View {
    Image(icon).renderingMode(.template).resizable().frame(width: size, height: size).accessibilityHidden(true)
}

struct SidebarActionRow: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let title: LocalizedStringKey
    let symbol: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 10) {
                Image(systemName: symbol).font(.body.weight(.medium)).foregroundStyle(mobileTheme.secondary)
                    .frame(width: 24, height: 24).accessibilityHidden(true)
                Text(title).lineLimit(1)
                Spacer(minLength: 0)
            }.frame(minHeight: 44).padding(.horizontal, 10).contentShape(.rect)
        }.buttonStyle(.plain)
    }
}
