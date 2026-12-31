import SwiftUI

struct PageBottomSearchBar: View {
    @Environment(\.mobileTheme) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    let placeholder: String
    @Binding var expanded: Bool
    @Binding var query: String
    var maxLength = 160
    var hasTabBarBelow = false
    var tabBarClearance: CGFloat = 0
    var openID = "page-search-open"
    var inputID = "page-search-input"
    var clearID = "page-search-clear"
    var closeID = "page-search-close"
    var onSubmit: () -> Void = {}
    var onCollapse: (() -> Void)?
    var onClose: (() -> Void)?

    @FocusState private var isFocused: Bool
    @State private var keyboardSeenWhileOpen = false

    init(
        _ title: String,
        expanded: Binding<Bool>,
        query: Binding<String>,
        maxLength: Int = 160,
        hasTabBarBelow: Bool = false,
        tabBarClearance: CGFloat = 0,
        openID: String = "page-search-open",
        inputID: String = "page-search-input",
        clearID: String? = nil,
        closeID: String? = nil,
        onSubmit: @escaping () -> Void = {},
        onCollapse: (() -> Void)? = nil,
        onClose: (() -> Void)? = nil
    ) {
        placeholder = AppLocalization.string(title, locale: AppLocalization.selectedLocale)
        _expanded = expanded
        _query = query
        self.maxLength = maxLength
        self.hasTabBarBelow = hasTabBarBelow
        self.tabBarClearance = tabBarClearance
        self.openID = openID
        self.inputID = inputID
        self.clearID = clearID ?? "\(inputID)-clear"
        self.closeID = closeID ?? "\(openID)-close"
        self.onSubmit = onSubmit
        self.onCollapse = onCollapse
        self.onClose = onClose
    }

    init(
        verbatim placeholder: String,
        expanded: Binding<Bool>,
        query: Binding<String>,
        maxLength: Int = 160,
        hasTabBarBelow: Bool = false,
        tabBarClearance: CGFloat = 0,
        openID: String = "page-search-open",
        inputID: String = "page-search-input",
        clearID: String? = nil,
        closeID: String? = nil,
        onSubmit: @escaping () -> Void = {},
        onCollapse: (() -> Void)? = nil,
        onClose: (() -> Void)? = nil
    ) {
        self.placeholder = placeholder
        _expanded = expanded
        _query = query
        self.maxLength = maxLength
        self.hasTabBarBelow = hasTabBarBelow
        self.tabBarClearance = tabBarClearance
        self.openID = openID
        self.inputID = inputID
        self.clearID = clearID ?? "\(inputID)-clear"
        self.closeID = closeID ?? "\(openID)-close"
        self.onSubmit = onSubmit
        self.onCollapse = onCollapse
        self.onClose = onClose
    }

    private var trimmedQuery: String {
        query.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var hasActiveQuery: Bool {
        !trimmedQuery.isEmpty
    }

    private var bottomPadding: CGFloat {
        if expanded {
            return MobileDockLayout.keyboardSpacing
        }
        return hasTabBarBelow ? MobileDockLayout.searchTabPadding : 8
    }

    private func performCollapse() {
        isFocused = false
        if let onCollapse {
            onCollapse()
        } else {
            if !hasActiveQuery {
                query = ""
            }
            expanded = false
        }
    }

    private func performClose() {
        isFocused = false
        if let onClose {
            onClose()
        } else {
            query = ""
            expanded = false
        }
    }

    var body: some View {
        HStack(spacing: 8) {
            if expanded {
                expandedInput
                    .transition(.opacity.combined(with: .scale(scale: 0.96, anchor: .leading)))
                closeButton
                    .transition(.opacity.combined(with: .scale(scale: 0.85)))
            } else if hasActiveQuery {
                activeQueryPill
                    .transition(.opacity.combined(with: .scale(scale: 0.96)))
            } else {
                collapsedPill
                    .transition(.opacity.combined(with: .scale(scale: 0.96)))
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
                performCollapse()
            }
        }
        #endif
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("page-bottom-search-bar")
    }
}

private extension PageBottomSearchBar {
    var collapsedPill: some View {
        Button {
            MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) {
                expanded = true
            }
        } label: {
            ZStack(alignment: .leading) {
                Text(verbatim: placeholder)
                    .foregroundStyle(theme.secondary)
                    .lineLimit(1)
                    .padding(.horizontal, 44)
                    .frame(maxWidth: .infinity)
                Image(systemName: "magnifyingglass")
                    .font(.system(size: 19, weight: .medium))
                    .foregroundStyle(theme.secondary)
                    .padding(.leading, 14)
                    .accessibilityHidden(true)
            }
            .frame(height: MobileDockLayout.controlHeight)
            .mobileDockControlSurface(theme)
            .contentShape(MobileDockLayout.controlShape(theme))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(verbatim: placeholder))
        .accessibilityIdentifier(openID)
    }

    var activeQueryPill: some View {
        HStack(spacing: 10) {
            Button {
                MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) {
                    expanded = true
                }
            } label: {
                HStack(spacing: 10) {
                    Image(systemName: "magnifyingglass")
                        .font(.system(size: 19, weight: .medium))
                        .foregroundStyle(theme.action)
                        .accessibilityHidden(true)
                    Text(verbatim: trimmedQuery)
                        .font(.body.weight(.medium))
                        .foregroundStyle(theme.foreground)
                        .lineLimit(1)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .frame(height: MobileDockLayout.controlHeight)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text(verbatim: trimmedQuery))
            .accessibilityIdentifier(openID)

            Button {
                performClose()
            } label: {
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
        .frame(height: MobileDockLayout.controlHeight)
        .padding(.leading, 14)
        .padding(.trailing, 10)
        .mobileDockControlSurface(theme)
    }

    var expandedInput: some View {
        HStack(spacing: 10) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 19, weight: .medium))
                .foregroundStyle(theme.foreground)
                .accessibilityHidden(true)
            TextField(placeholder, text: $query)
                .foregroundStyle(theme.foreground)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .lineLimit(1)
                .submitLabel(.search)
                .focused($isFocused)
                .accessibilityIdentifier(inputID)
                .onSubmit {
                    onSubmit()
                    performCollapse()
                }
                .onChange(of: query) { _, value in
                    if value.count > maxLength {
                        query = String(value.prefix(maxLength))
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

    var closeButton: some View {
        Button {
            performClose()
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
        .accessibilityIdentifier(closeID)
    }
}
