import SwiftUI
import UIKit

enum MobileThemePreset: String, CaseIterable, Identifiable {
    case `default`, porcelain, emerald, clay

    var id: String {
        rawValue
    }

    var title: LocalizedStringResource {
        switch self {
        case .default: "color_scheme_default"
        case .porcelain: "color_scheme_porcelain"
        case .emerald: "color_scheme_emerald"
        case .clay: "color_scheme_clay"
        }
    }

    fileprivate var cornerScale: CGFloat {
        GeneratedDesignTokens.cornerScale(for: rawValue)
    }
}

struct MobileTheme: Sendable {
    let preset: MobileThemePreset
    let canvas: Color
    let panel: Color
    let foreground: Color
    let secondary: Color
    let tertiary: Color
    let grouped: Color
    let input: Color
    let active: Color
    let border: Color
    let accentSoft: Color
    let danger: Color
    let dangerSoft: Color
    let attention: Color
    let onAttention: Color
    let success: Color
    let successSoft: Color
    let scrim: Color
    let assistantBubble: Color
    let reaction: Color
    let action: Color
    let actionFg: Color
    let onAction: Color
    let bubble: Color
    let card: Color

    var warningFill: Color {
        attention
    }

    var warningForeground: Color {
        onAttention
    }

    init(preset: MobileThemePreset = .default, dark: Bool = false) {
        self.preset = preset
        let values = GeneratedDesignTokens.palette(schemeId: preset.rawValue, dark: dark)
        canvas = Self.color(values.canvas)
        panel = Self.color(values.panel)
        foreground = Self.color(values.foreground)
        secondary = Self.color(values.secondary)
        tertiary = Self.color(values.tertiary)
        grouped = Self.color(values.grouped)
        input = Self.color(values.input)
        active = Self.color(values.active)
        border = Self.color(values.border)
        accentSoft = Self.color(values.accentSoft)
        danger = Self.color(values.danger)
        dangerSoft = Self.color(dark ? GeneratedDesignTokens.dangerSoftDark : GeneratedDesignTokens.dangerSoftLight)
        attention = Self.color(dark ? GeneratedDesignTokens.attentionDark : GeneratedDesignTokens.attentionLight)
        onAttention = Self.color(dark ? GeneratedDesignTokens.onAttentionDark : GeneratedDesignTokens.onAttentionLight)
        success = Self.color(dark ? GeneratedDesignTokens.successDark : GeneratedDesignTokens.successLight)
        successSoft = Self.color(dark ? GeneratedDesignTokens.successSoftDark : GeneratedDesignTokens.successSoftLight)
        scrim = Color.black.opacity(dark ? GeneratedDesignTokens.scrimDarkAlpha : GeneratedDesignTokens.scrimLightAlpha)
        assistantBubble = Self.color(values.assistantBubble)
        reaction = Self.color(values.reaction)
        action = Self.color(values.action)
        actionFg = Self.color(values.actionFg)
        onAction = Self.color(values.onAction)
        bubble = Self.color(values.bubble)
        card = Self.color(values.card)
    }

    func corner(_ base: CGFloat) -> CGFloat {
        (base * preset.cornerScale).rounded()
    }

    private static func color(_ rgb: UInt32) -> Color {
        Color(red: Double((rgb >> 16) & 255) / 255, green: Double((rgb >> 8) & 255) / 255, blue: Double(rgb & 255) / 255)
    }
}

extension EnvironmentValues {
    @Entry var mobileTheme: MobileTheme = .init()
}

struct MobileListGlyph: View {
    @Environment(\.mobileTheme) private var theme
    let systemImage: String

    var body: some View {
        Image(systemName: systemImage)
            .font(.system(size: 19, weight: .medium))
            .foregroundStyle(theme.secondary)
            .frame(width: 36, height: 36)
            .background(theme.input, in: .rect(cornerRadius: theme.corner(10)))
            .accessibilityHidden(true)
    }
}

struct MobileHeaderTitlePill: View {
    @Environment(\.mobileTheme) private var theme
    let title: Text

    var body: some View {
        title
            .font(.headline)
            .foregroundStyle(theme.foreground)
            .lineLimit(1)
            .padding(.horizontal, 16)
            .frame(minHeight: 44)
            .background(theme.panel, in: Capsule())
    }
}

enum MobileHeaderPillTone: Sendable {
    case neutral
    case accent
}

struct MobileHeaderIconLabel: View {
    @Environment(\.mobileTheme) private var theme
    let systemImage: String
    var tone: MobileHeaderPillTone = .neutral
    var size: CGFloat = 44

    private var fill: Color {
        tone == .accent ? theme.active : theme.panel
    }

    private var foreground: Color {
        tone == .accent ? theme.action : theme.foreground
    }

    var body: some View {
        Image(systemName: systemImage)
            .font(.body.weight(.medium))
            .foregroundStyle(foreground)
            .frame(width: size, height: size)
            .background(fill, in: Circle())
            .contentShape(Circle())
    }
}

struct MobileHeaderIconButton: View {
    let title: LocalizedStringKey
    let systemImage: String
    var tone: MobileHeaderPillTone = .neutral
    var size: CGFloat = 44
    let action: () -> Void

    init(
        _ title: LocalizedStringKey,
        systemImage: String,
        tone: MobileHeaderPillTone = .neutral,
        size: CGFloat = 44,
        action: @escaping () -> Void
    ) {
        self.title = title
        self.systemImage = systemImage
        self.tone = tone
        self.size = size
        self.action = action
    }

    var body: some View {
        Button(action: action) {
            MobileHeaderIconLabel(systemImage: systemImage, tone: tone, size: size)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
    }
}

struct MobileHeaderTextPill: View {
    @Environment(\.mobileTheme) private var theme
    let title: LocalizedStringKey
    var tone: MobileHeaderPillTone = .neutral

    var body: some View {
        Text(title)
            .font(.subheadline.weight(.medium))
            .foregroundStyle(tone == .accent ? theme.action : theme.foreground)
            .lineLimit(1)
            .padding(.horizontal, 14)
            .frame(minHeight: 44)
            .background(tone == .accent ? theme.active : theme.panel, in: Capsule())
            .contentShape(Capsule())
    }
}

extension ToolbarContent {
    @ToolbarContentBuilder
    func mobileTransparentToolbarItem() -> some ToolbarContent {
        if #available(iOS 26, *) {
            sharedBackgroundVisibility(.hidden)
        } else {
            self
        }
    }
}

enum MobileDockLayout {
    static let controlHeight: CGFloat = 48
    static let horizontalPadding: CGFloat = 12
    static let topPadding: CGFloat = 4
    static let composerVerticalPadding: CGFloat = 2
    static let tabTopPadding: CGFloat = 2
    static let tabSpacing: CGFloat = 8
    static let keyboardSpacing: CGFloat = 6
    static let searchTabPadding = tabSpacing - tabTopPadding
    static let searchHeight = topPadding + controlHeight + searchTabPadding

    static func controlShape(_ theme: MobileTheme) -> RoundedRectangle {
        RoundedRectangle(cornerRadius: theme.corner(MobileDesignTokens.radiusComposer))
    }
}

private struct MobileDockSurfaceModifier: ViewModifier {
    let theme: MobileTheme
    let elevated: Bool

    func body(content: Content) -> some View {
        let shape = MobileDockLayout.controlShape(theme)
        content.background {
            shape
                .fill(theme.panel)
                .shadow(color: .black.opacity(elevated ? 0.08 : 0), radius: 6, y: 2)
        }
    }
}

extension View {
    func mobileDockControlSurface(_ theme: MobileTheme, elevated: Bool = true) -> some View {
        modifier(MobileDockSurfaceModifier(theme: theme, elevated: elevated))
    }

    func mobileDockBackdrop(_ canvas: Color, extendsToBottomSafeArea: Bool = true) -> some View {
        background(alignment: .top) {
            GeometryReader { proxy in
                let fadeAbove: CGFloat = 16
                let fieldMidpoint = min(MobileDockLayout.topPadding + MobileDockLayout.controlHeight / 2, proxy.size.height)
                let span = fadeAbove + fieldMidpoint
                VStack(spacing: 0) {
                    LinearGradient(stops: [
                        .init(color: canvas.opacity(0), location: 0),
                        .init(color: canvas.opacity(0.64), location: fadeAbove / span),
                        .init(color: canvas, location: 1)
                    ], startPoint: .top, endPoint: .bottom)
                        .frame(height: span)
                    canvas
                }
                .frame(height: proxy.size.height + fadeAbove)
                .offset(y: -fadeAbove)
            }
            .ignoresSafeArea(.container, edges: extendsToBottomSafeArea ? .bottom : [])
            .allowsHitTesting(false)
            .accessibilityHidden(true)
        }
    }

    @ViewBuilder
    func mobileTransparentHeaderScrollEdge() -> some View {
        if #available(iOS 26, *) {
            scrollEdgeEffectHidden(true, for: .top)
        } else {
            self
        }
    }

    func mobilePlainPageTitle(_ title: Text) -> some View {
        mobilePageTitle(title)
    }

    func mobileInteractivePopEnabled() -> some View {
        background(MobileInteractivePopEnabler())
    }

    @ViewBuilder
    func mobileSearchBack(_ active: Bool, close: @escaping () -> Void) -> some View {
        if active {
            navigationBarBackButtonHidden()
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) {
                        MobileHeaderIconButton("返回", systemImage: "chevron.left", action: close)
                            .accessibilityIdentifier("secondary-search-back")
                    }
                    .mobileTransparentToolbarItem()
                }
        } else {
            self
        }
    }

    func mobilePageTitle(_ title: Text) -> some View {
        navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(.hidden, for: .navigationBar)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    MobileHeaderTitlePill(title: title)
                }
                .mobileTransparentToolbarItem()
            }
            .mobileTransparentHeaderScrollEdge()
    }

    func mobilePageTitle(_ title: Text, @ViewBuilder switcher: () -> some View) -> some View {
        navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(.hidden, for: .navigationBar)
            .toolbar {
                ToolbarItem(placement: .principal, content: switcher)
                    .mobileTransparentToolbarItem()
            }
            .mobileTransparentHeaderScrollEdge()
    }
}

struct MobilePressStyle: ButtonStyle {
    @Environment(\.mobileTheme) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let radius: CGFloat
    var restingBackground = Color.clear

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(
                configuration.isPressed ? theme.active : restingBackground,
                in: RoundedRectangle(cornerRadius: radius, style: .continuous)
            )
            .animation(reduceMotion ? nil : .easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

private struct MobileInteractivePopEnabler: UIViewControllerRepresentable {
    func makeUIViewController(context _: Context) -> UIViewController {
        EnablerController()
    }

    func updateUIViewController(_ uiViewController: UIViewController, context _: Context) {
        (uiViewController as? EnablerController)?.enableInteractivePop()
    }

    private final class PopGestureDelegate: NSObject, UIGestureRecognizerDelegate {
        weak var navigationController: UINavigationController?

        func gestureRecognizerShouldBegin(_: UIGestureRecognizer) -> Bool {
            (navigationController?.viewControllers.count ?? 0) > 1
        }
    }

    private final class EnablerController: UIViewController {
        private let popDelegate = PopGestureDelegate()
        private weak var previousDelegate: (any UIGestureRecognizerDelegate)?
        private var installedDelegate = false

        override func viewDidAppear(_ animated: Bool) {
            super.viewDidAppear(animated)
            enableInteractivePop()
        }

        override func viewWillDisappear(_ animated: Bool) {
            super.viewWillDisappear(animated)
            restoreInteractivePop()
        }

        func enableInteractivePop() {
            guard let nav = navigationController, nav.viewControllers.count > 1,
                  let recognizer = nav.interactivePopGestureRecognizer else { return }
            if !installedDelegate {
                previousDelegate = recognizer.delegate
                installedDelegate = true
            }
            popDelegate.navigationController = nav
            recognizer.isEnabled = true
            recognizer.delegate = popDelegate
        }

        private func restoreInteractivePop() {
            guard installedDelegate, let recognizer = navigationController?.interactivePopGestureRecognizer else { return }
            if recognizer.delegate === popDelegate {
                recognizer.delegate = previousDelegate
            }
            installedDelegate = false
        }
    }
}
