// swiftlint:disable file_length
import SwiftUI
#if canImport(UIKit)
    import UIKit
#endif

enum MobileBannerTone: Sendable {
    case info
    case warning
    case danger
    case success
}

/// Unified inline feedback banner for errors, warnings, partial loads, and tips.
struct MobileInlineBanner: View {
    @Environment(\.mobileTheme) private var theme
    let message: String
    var tone: MobileBannerTone = .info
    var actionLabel: String?
    var onAction: (() -> Void)?

    private var containerColor: Color {
        switch tone {
        case .info: theme.grouped
        case .warning: theme.warningFill
        case .danger: theme.dangerSoft
        case .success: theme.successSoft
        }
    }

    private var foregroundColor: Color {
        switch tone {
        case .info: theme.secondary
        case .warning: theme.warningForeground
        case .danger: theme.danger
        case .success: theme.success
        }
    }

    var body: some View {
        HStack(spacing: MobileDesignTokens.itemGap) {
            Text(message)
                .font(.footnote)
                .foregroundStyle(foregroundColor)
                .lineLimit(3)
                .frame(maxWidth: .infinity, alignment: .leading)
            if let actionLabel, let onAction {
                Button(actionLabel, action: onAction)
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(tone == .danger ? theme.danger : theme.action)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .background(containerColor, in: .rect(cornerRadius: theme.corner(MobileDesignTokens.radiusSm)))
    }
}

/// Unified floating undo bar for soft-delete and trash actions.
struct MobileUndoBar: View {
    @Environment(\.mobileTheme) private var theme
    let message: String
    let undoLabel: String
    var disabled = false
    let onUndo: () -> Void

    var body: some View {
        HStack(spacing: MobileDesignTokens.itemGap) {
            Text(message)
                .font(.subheadline)
                .foregroundStyle(theme.foreground)
                .lineLimit(2)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button(undoLabel, action: onUndo)
                .font(.subheadline.weight(.medium))
                .foregroundStyle(theme.action)
                .disabled(disabled)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .background(theme.active, in: .rect(cornerRadius: theme.corner(MobileDesignTokens.radiusMd)))
    }
}

/// Unified calm error panel with retry action.
struct MobileErrorView: View {
    @Environment(\.mobileTheme) private var theme
    let message: String
    let retryLabel: String
    let onRetry: () -> Void

    var body: some View {
        VStack(spacing: MobileDesignTokens.groupGap) {
            Text(message)
                .font(.subheadline)
                .foregroundStyle(theme.secondary)
                .multilineTextAlignment(.center)
            Button(retryLabel, action: onRetry)
                .font(.subheadline.weight(.medium))
                .foregroundStyle(theme.action)
        }
        .frame(maxWidth: .infinity)
        .padding(24)
    }
}

/// Unified calm empty state for list views.
struct MobileEmptyState: View {
    @Environment(\.mobileTheme) private var theme
    let message: String
    var systemImage: String?
    var actionLabel: String?
    var onAction: (() -> Void)?

    var body: some View {
        VStack(spacing: MobileDesignTokens.itemGap) {
            if let systemImage {
                Image(systemName: systemImage)
                    .font(.title3)
                    .foregroundStyle(theme.secondary)
            }
            Text(message)
                .font(.subheadline)
                .foregroundStyle(theme.secondary)
                .multilineTextAlignment(.center)
            if let actionLabel, let onAction {
                Button(actionLabel, action: onAction)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(theme.action)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 24)
        .padding(.vertical, 32)
    }
}

/// Unified shimmering list skeleton honoring `accessibilityReduceMotion`.
struct MobileListSkeleton: View {
    @Environment(\.mobileTheme) private var theme
    var rows: Int = 3

    var body: some View {
        VStack(spacing: 18) {
            ForEach(0 ..< rows, id: \.self) { _ in
                HStack(spacing: MobileDesignTokens.groupGap) {
                    RoundedRectangle(cornerRadius: theme.corner(6))
                        .fill(theme.input)
                        .frame(width: 28, height: 28)
                    VStack(alignment: .leading, spacing: 8) {
                        RoundedRectangle(cornerRadius: theme.corner(4))
                            .fill(theme.input)
                            .frame(height: 16)
                            .frame(maxWidth: 220, alignment: .leading)
                        RoundedRectangle(cornerRadius: theme.corner(4))
                            .fill(theme.input)
                            .frame(height: 12)
                            .frame(maxWidth: 150, alignment: .leading)
                    }
                    Spacer(minLength: 0)
                }
            }
        }
        .padding(.vertical, 12)
        .mobileShimmer()
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("加载中")
    }
}

/// Structure-matched shimmering skeleton for connector and capability detail sheets.
struct MobilePanelSkeleton: View {
    @Environment(\.mobileTheme) private var theme

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 10) {
                RoundedRectangle(cornerRadius: theme.corner(6))
                    .fill(theme.input)
                    .frame(height: 12)
                    .frame(maxWidth: 120, alignment: .leading)
                RoundedRectangle(cornerRadius: theme.corner(6))
                    .fill(theme.input)
                    .frame(height: 12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                RoundedRectangle(cornerRadius: theme.corner(6))
                    .fill(theme.input)
                    .frame(height: 12)
                    .frame(maxWidth: 220, alignment: .leading)
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(theme.panel, in: .rect(cornerRadius: theme.corner(16)))

            VStack(alignment: .leading, spacing: 10) {
                RoundedRectangle(cornerRadius: theme.corner(6))
                    .fill(theme.input)
                    .frame(height: 12)
                    .frame(maxWidth: 96, alignment: .leading)
                RoundedRectangle(cornerRadius: theme.corner(12))
                    .fill(theme.input)
                    .frame(height: 42)
                    .frame(maxWidth: .infinity)
                RoundedRectangle(cornerRadius: theme.corner(5))
                    .fill(theme.input)
                    .frame(height: 10)
                    .frame(maxWidth: 180, alignment: .leading)
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(theme.panel, in: .rect(cornerRadius: theme.corner(16)))
        }
        .mobileShimmer()
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("加载中")
        .accessibilityIdentifier("capability-panel-loading")
    }
}

/// Sticky footer CTA pill placeholder paired with `MobilePanelSkeleton` to prevent layout jump.
struct MobilePanelFooterSkeleton: View {
    @Environment(\.mobileTheme) private var theme

    var body: some View {
        Capsule()
            .fill(theme.input)
            .frame(maxWidth: .infinity)
            .frame(height: 44)
            .mobileShimmer()
            .padding(.horizontal, 20)
            .padding(.top, 10)
            .padding(.bottom, 12)
            .background(theme.canvas)
            .overlay(alignment: .top) { Divider().accessibilityHidden(true) }
            .accessibilityHidden(true)
    }
}

/// Calm breathing status dot for live polling / authorization waiting states.
struct MobilePulsingDot: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let color: Color
    @State private var expanded = false

    var body: some View {
        ZStack {
            if !reduceMotion {
                Circle()
                    .stroke(color, lineWidth: 1.5)
                    .frame(width: 8, height: 8)
                    .scaleEffect(expanded ? 1.85 : 1.0)
                    .opacity(expanded ? 0 : 0.55)
                    .animation(.easeOut(duration: 1.5).repeatForever(autoreverses: false), value: expanded)
            }
            Circle()
                .fill(color)
                .frame(width: 8, height: 8)
        }
        .frame(width: 14, height: 14)
        .accessibilityHidden(true)
        .onAppear {
            if !reduceMotion {
                expanded = true
            }
        }
        .onChange(of: reduceMotion) { _, reduced in
            expanded = !reduced
        }
    }
}

/// Subtle 2pt indeterminate accent hairline shown along a sheet footer border while submitting.
struct MobileSubmittingHairline: View {
    @Environment(\.mobileTheme) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var offset: CGFloat = -0.4

    var body: some View {
        GeometryReader { proxy in
            let width = max(proxy.size.width, 1)
            let barWidth = width * 0.35
            ZStack(alignment: .leading) {
                Rectangle()
                    .fill(theme.action.opacity(0.16))
                if reduceMotion {
                    Rectangle()
                        .fill(theme.action.opacity(0.65))
                } else {
                    LinearGradient(
                        colors: [.clear, theme.action, .clear],
                        startPoint: .leading,
                        endPoint: .trailing
                    )
                    .frame(width: barWidth)
                    .offset(x: offset * width)
                    .animation(.linear(duration: 1.15).repeatForever(autoreverses: false), value: offset)
                }
            }
        }
        .frame(height: 2)
        .clipped()
        .accessibilityHidden(true)
        .onAppear {
            if !reduceMotion {
                offset = 1.05
            }
        }
        .onChange(of: reduceMotion) { _, reduced in
            offset = reduced ? -0.4 : 1.05
        }
    }
}

enum MobileButtonVariant: Sendable {
    case primary, secondary, tonal, danger, ghost
}

enum MobileButtonSize: Sendable {
    case small, medium, large

    var minHeight: CGFloat {
        switch self {
        case .small: MobileDesignTokens.buttonHeightSm
        case .medium: MobileDesignTokens.buttonHeightMd
        case .large: MobileDesignTokens.buttonHeightLg
        }
    }
}

/// Unified button hierarchy aligned with three-platform Calm Intelligence spec.
struct MobileButton: View {
    @Environment(\.mobileTheme) private var theme
    let title: String
    var variant: MobileButtonVariant = .primary
    var size: MobileButtonSize = .medium
    var fullWidth = false
    var disabled = false
    let action: () -> Void

    private var background: Color {
        switch variant {
        case .primary: theme.action
        case .secondary: theme.input
        case .tonal: theme.active
        case .danger: theme.dangerSoft
        case .ghost: .clear
        }
    }

    private var foreground: Color {
        switch variant {
        case .primary: theme.onAction
        case .secondary: theme.foreground
        case .tonal: theme.action
        case .danger: theme.danger
        case .ghost: theme.action
        }
    }

    var body: some View {
        let radius = theme.corner(MobileDesignTokens.radiusSm)
        Button(action: action) {
            Text(title)
                .font(.subheadline.weight(variant == .primary ? .semibold : .medium))
                .foregroundStyle(foreground)
                .padding(.horizontal, 16)
                .frame(maxWidth: fullWidth ? .infinity : nil, minHeight: size.minHeight)
        }
        .buttonStyle(MobilePressStyle(radius: radius, restingBackground: background))
        .opacity(disabled ? MobileDesignTokens.disabledOpacity : 1)
        .disabled(disabled)
    }
}

/// Unified borderless layered card surface.
struct MobileCard<Content: View>: View {
    @Environment(\.mobileTheme) private var theme
    var background: Color?
    var padding: CGFloat = MobileDesignTokens.cardPadding
    @ViewBuilder let content: Content

    var body: some View {
        content
            .padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(background ?? theme.grouped, in: .rect(cornerRadius: theme.corner(MobileDesignTokens.radiusMd)))
    }
}

/// Unified semantic status pill badge.
struct MobileBadge: View {
    @Environment(\.mobileTheme) private var theme
    let label: String
    var tone: MobileBannerTone = .info

    private var colors: (bg: Color, fg: Color) {
        switch tone {
        case .info: (theme.active, theme.action)
        case .warning: (theme.warningFill, theme.warningForeground)
        case .danger: (theme.dangerSoft, theme.danger)
        case .success: (theme.successSoft, theme.success)
        }
    }

    var body: some View {
        Text(label)
            .font(.caption2.weight(.medium))
            .foregroundStyle(colors.fg)
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background(colors.bg, in: .capsule)
    }
}

struct ActiveSearchChip: View {
    @Environment(\.mobileTheme) private var theme
    let query: String
    var chipID = "active-search-chip"
    var clearID = "active-search-clear"
    let onEdit: () -> Void
    let onClear: () -> Void

    var body: some View {
        HStack(spacing: 2) {
            Button(action: onEdit) {
                HStack(spacing: 6) {
                    Image(systemName: "magnifyingglass")
                        .font(.caption.weight(.semibold))
                        .accessibilityHidden(true)
                    Text(query.trimmingCharacters(in: .whitespacesAndNewlines))
                        .font(.caption.weight(.medium))
                        .lineLimit(1)
                }
                .foregroundStyle(theme.action)
                .padding(.leading, 12)
                .padding(.trailing, 6)
                .frame(minHeight: 34)
                .contentShape(.capsule)
            }
            .buttonStyle(.plain)
            .frame(maxWidth: 196, alignment: .leading)
            .accessibilityIdentifier(chipID)

            Button(action: onClear) {
                Image(systemName: "xmark")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(theme.action)
                    .frame(width: 28, height: 28)
                    .contentShape(.circle)
            }
            .buttonStyle(.plain)
            .padding(.trailing, 3)
            .accessibilityLabel("清除搜索")
            .accessibilityIdentifier(clearID)
        }
        .background(theme.action.opacity(0.14), in: .capsule)
    }
}

struct BottomActionSearchBar<Actions: View>: View {
    @Environment(\.mobileTheme) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let title: LocalizedStringKey
    var verbatimTitle: String?
    @Binding var expanded: Bool
    @Binding var query: String
    var hasTabBarBelow = false
    var tabBarClearance: CGFloat = 0
    var searchButtonID = "bottom-search-open"
    var inputID = "bottom-search-input"
    var clearID = "bottom-search-clear"
    var closeButtonID = "bottom-search-close"
    var onSubmit: () -> Void = {}
    var onCollapse: () -> Void
    var onClose: () -> Void
    @ViewBuilder let actions: () -> Actions

    @FocusState private var isFocused: Bool
    @State private var keyboardSeenWhileOpen = false

    private var hasActiveQuery: Bool {
        !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var bottomPadding: CGFloat {
        if expanded {
            return MobileDockLayout.keyboardSpacing
        }
        return hasTabBarBelow ? MobileDockLayout.searchTabPadding : 8
    }

    var body: some View {
        HStack(spacing: 8) {
            if expanded {
                expandedInput
                    .transition(.opacity.combined(with: .scale(scale: 0.96, anchor: .leading)))
                closeButton
                    .transition(.opacity.combined(with: .scale(scale: 0.85)))
            } else {
                searchButton
                    .transition(.opacity.combined(with: .scale(scale: 0.88)))
                actions()
                    .background {
                        Capsule()
                            .fill(theme.panel)
                            .shadow(color: .black.opacity(0.09), radius: 6, y: 2)
                    }
                    .transition(.opacity.combined(with: .scale(scale: 0.94, anchor: .trailing)))
            }
        }
        .frame(maxWidth: .infinity, alignment: .center)
        .animation(MobileMotion.animation(MobileMotion.standardDuration, reduceMotion: reduceMotion), value: expanded)
        .padding(.horizontal, MobileDockLayout.horizontalPadding)
        .padding(.top, MobileDockLayout.topPadding)
        .padding(.bottom, bottomPadding + (expanded ? 0 : tabBarClearance))
        .mobileDockBackdrop(theme.canvas, extendsToBottomSafeArea: true)
        .task(id: expanded) {
            if expanded {
                await Task.yield()
                if !Task.isCancelled {
                    isFocused = true
                }
            } else {
                keyboardSeenWhileOpen = false
                isFocused = false
            }
        }
        #if canImport(UIKit)
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in
            if expanded {
                keyboardSeenWhileOpen = true
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in
            if expanded, keyboardSeenWhileOpen {
                keyboardSeenWhileOpen = false
                isFocused = false
                onCollapse()
            }
        }
        #endif
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("bottom-action-search-bar")
    }

    private var searchButton: some View {
        Button {
            MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) {
                expanded = true
            }
        } label: {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 19, weight: .medium))
                .foregroundStyle(hasActiveQuery ? theme.action : theme.foreground)
                .frame(width: MobileDockLayout.controlHeight, height: MobileDockLayout.controlHeight)
                .background {
                    Circle()
                        .fill(hasActiveQuery ? theme.action.opacity(0.14) : theme.panel)
                        .shadow(color: .black.opacity(0.09), radius: 6, y: 2)
                }
                .contentShape(.circle)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(titleText)
        .accessibilityIdentifier(searchButtonID)
    }

    private var titleText: Text {
        if let verbatimTitle {
            Text(verbatim: verbatimTitle)
        } else {
            Text(title)
        }
    }

    @ViewBuilder
    private var rawTextField: some View {
        if let verbatimTitle {
            TextField(verbatimTitle, text: $query)
        } else {
            TextField(title, text: $query)
        }
    }

    private var expandedInput: some View {
        HStack(spacing: 10) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 19, weight: .medium))
                .foregroundStyle(theme.foreground)
                .accessibilityHidden(true)
            rawTextField
                .foregroundStyle(theme.foreground)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .lineLimit(1)
                .submitLabel(.search)
                .focused($isFocused)
                .accessibilityIdentifier(inputID)
                .onSubmit {
                    isFocused = false
                    onSubmit()
                    onCollapse()
                }
                .onChange(of: query) { _, value in
                    if value.count > 160 {
                        query = String(value.prefix(160))
                    }
                }
            if !query.isEmpty {
                Button { query = "" } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.system(size: 16))
                        .foregroundStyle(theme.tertiary)
                        .frame(width: 28, height: 28)
                        .contentShape(.circle)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("清除搜索")
                .accessibilityIdentifier(clearID)
            }
        }
        .frame(height: MobileDockLayout.controlHeight)
        .padding(.leading, 14)
        .padding(.trailing, query.isEmpty ? 14 : 10)
        .mobileDockControlSurface(theme)
    }

    private var closeButton: some View {
        Button {
            isFocused = false
            onClose()
        } label: {
            Image(systemName: "xmark")
                .font(.system(size: 18, weight: .medium))
                .foregroundStyle(theme.foreground)
                .frame(width: MobileDockLayout.controlHeight, height: MobileDockLayout.controlHeight)
                .background {
                    Circle()
                        .fill(theme.panel)
                        .shadow(color: .black.opacity(0.09), radius: 6, y: 2)
                }
                .contentShape(.circle)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("关闭搜索")
        .accessibilityIdentifier(closeButtonID)
    }
}

extension BottomActionSearchBar {
    init(
        verbatim title: String,
        expanded: Binding<Bool>,
        query: Binding<String>,
        hasTabBarBelow: Bool = false,
        tabBarClearance: CGFloat = 0,
        searchButtonID: String = "bottom-search-open",
        inputID: String = "bottom-search-input",
        clearID: String = "bottom-search-clear",
        closeButtonID: String = "bottom-search-close",
        onSubmit: @escaping () -> Void = {},
        onCollapse: @escaping () -> Void,
        onClose: @escaping () -> Void,
        @ViewBuilder actions: @escaping () -> Actions
    ) {
        self.title = LocalizedStringKey(title)
        verbatimTitle = title
        _expanded = expanded
        _query = query
        self.hasTabBarBelow = hasTabBarBelow
        self.tabBarClearance = tabBarClearance
        self.searchButtonID = searchButtonID
        self.inputID = inputID
        self.clearID = clearID
        self.closeButtonID = closeButtonID
        self.onSubmit = onSubmit
        self.onCollapse = onCollapse
        self.onClose = onClose
        self.actions = actions
    }
}

struct DockCreateButton: View {
    @Environment(\.mobileTheme) private var theme
    let title: LocalizedStringKey
    var systemImage = "plus"
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Label(title, systemImage: systemImage)
                .lineLimit(1)
                .padding(.horizontal, 12)
                .frame(height: MobileDockLayout.controlHeight - 8)
                .foregroundStyle(theme.action)
                .background(theme.action.opacity(0.12), in: .capsule)
        }
        .buttonStyle(.plain)
        .font(.subheadline.weight(.semibold))
    }
}
