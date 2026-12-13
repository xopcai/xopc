import SwiftUI

struct StorageSettingsView: View {
    var cacheManager: MobileCacheManager = .shared
    var onCacheCleared: (MobileCacheClearResult) -> Void = { _ in }

    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var snapshot: MobileCacheUsageSnapshot?
    @State private var isScanning = false
    @State private var clearingTarget: ClearTarget?
    @State private var pendingConfirmation: ClearTarget?
    @State private var feedbackBanner: FeedbackBanner?
    @State private var bannerDismissTask: Task<Void, Never>?
    @State private var successFeedbackCount = 0
    @State private var warningFeedbackCount = 0

    fileprivate enum ClearTarget: Equatable, Identifiable {
        case all
        case category(MobileCacheCategory)

        var id: String {
            switch self {
            case .all: "all"
            case let .category(category): category.rawValue
            }
        }
    }

    fileprivate struct FeedbackBanner: Equatable {
        let message: String
        let tone: MobileBannerTone
    }

    private var isBusy: Bool {
        isScanning || clearingTarget != nil
    }

    private var totalBytes: Int64 {
        snapshot?.totalBytes ?? 0
    }

    private var clearAllDisabled: Bool {
        isBusy || totalBytes == 0
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: MobileDesignTokens.sectionGap) {
                if let feedbackBanner {
                    MobileInlineBanner(message: feedbackBanner.message, tone: feedbackBanner.tone)
                        .transition(.opacity)
                        .accessibilityIdentifier("storage-feedback-banner")
                }

                overviewCard
                breakdownSection
                protectedDataSection
            }
            .padding(.horizontal, MobileDesignTokens.pagePaddingX)
            .padding(.vertical, 16)
        }
        .background(mobileTheme.canvas.ignoresSafeArea())
        .mobilePageTitle(Text(verbatim: localized("settings_storage_cache")))
        .refreshable {
            await refreshUsage()
        }
        .task {
            await refreshUsage()
        }
        .onDisappear {
            bannerDismissTask?.cancel()
        }
        .sensoryFeedback(.success, trigger: successFeedbackCount)
        .sensoryFeedback(.warning, trigger: warningFeedbackCount)
        .confirmationDialog(
            confirmationTitle(for: pendingConfirmation),
            isPresented: Binding(
                get: { pendingConfirmation != nil },
                set: { presented in
                    if !presented {
                        pendingConfirmation = nil
                    }
                }
            ),
            titleVisibility: .visible,
            presenting: pendingConfirmation
        ) { target in
            Button(localized("storage_clear_action"), role: .destructive) {
                pendingConfirmation = nil
                Task { await executeClear(target) }
            }
            Button(localized("取消"), role: .cancel) {
                pendingConfirmation = nil
            }
        } message: { target in
            Text(verbatim: confirmationMessage(for: target))
        }
    }

    private var overviewCard: some View {
        VStack(alignment: .leading, spacing: MobileDesignTokens.groupGap) {
            Text(verbatim: localized("storage_clearable_cache"))
                .font(.subheadline)
                .foregroundStyle(mobileTheme.secondary)

            if let snapshot {
                Text(MobileCacheFormatter.formatBytes(snapshot.totalBytes))
                    .font(.largeTitle.weight(.semibold))
                    .monospacedDigit()
                    .foregroundStyle(mobileTheme.foreground)
                    .accessibilityIdentifier("storage-total-size")
            } else {
                StorageSkeletonBar(width: 140, height: 34)
            }

            Text(verbatim: localized("storage_safe_hint"))
                .font(.footnote)
                .foregroundStyle(mobileTheme.secondary)
                .fixedSize(horizontal: false, vertical: true)

            Button {
                pendingConfirmation = .all
            } label: {
                HStack(spacing: MobileDesignTokens.itemGap) {
                    if clearingTarget == .all {
                        ProgressView()
                            .tint(mobileTheme.onAction)
                    }
                    Text(verbatim: localized("storage_clear_all"))
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(mobileTheme.onAction)
                }
                .frame(maxWidth: .infinity, minHeight: MobileDesignTokens.buttonHeightLg)
                .background(
                    mobileTheme.action,
                    in: RoundedRectangle(
                        cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm),
                        style: .continuous
                    )
                )
            }
            .buttonStyle(.plain)
            .opacity(clearAllDisabled ? MobileDesignTokens.disabledOpacity : 1)
            .disabled(clearAllDisabled)
            .accessibilityIdentifier("storage-clear-all")
            .padding(.top, 4)
        }
        .padding(MobileDesignTokens.cardPadding)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            mobileTheme.panel,
            in: RoundedRectangle(
                cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd),
                style: .continuous
            )
        )
    }

    private var breakdownSection: some View {
        VStack(alignment: .leading, spacing: MobileDesignTokens.itemGap) {
            Text(verbatim: localized("storage_breakdown_title"))
                .font(.footnote.weight(.medium))
                .foregroundStyle(mobileTheme.secondary)
                .padding(.horizontal, 4)

            VStack(spacing: MobileDesignTokens.itemGap) {
                ForEach(MobileCacheCategory.allCases) { category in
                    StorageCategoryRow(
                        iconName: iconName(for: category),
                        title: categoryTitle(for: category),
                        description: categoryDescription(for: category),
                        bytes: snapshot?.bytes(for: category),
                        clearLabel: localized("storage_clear_action"),
                        isClearing: clearingTarget == .category(category),
                        isDisabled: isBusy || (snapshot?.bytes(for: category) ?? 0) == 0,
                        buttonID: accessibilityID(for: category),
                        onClear: { pendingConfirmation = .category(category) }
                    )
                }
            }
        }
    }

    private var protectedDataSection: some View {
        VStack(alignment: .leading, spacing: MobileDesignTokens.itemGap) {
            Text(verbatim: localized("storage_protected_title"))
                .font(.footnote.weight(.medium))
                .foregroundStyle(mobileTheme.secondary)
                .padding(.horizontal, 4)

            VStack(alignment: .leading, spacing: 10) {
                ForEach(protectedItemKeys, id: \.self) { key in
                    HStack(alignment: .top, spacing: 10) {
                        Image(systemName: "checkmark.shield")
                            .font(.footnote)
                            .foregroundStyle(mobileTheme.tertiary)
                            .padding(.top, 2)
                            .accessibilityHidden(true)
                        Text(verbatim: localized(key))
                            .font(.footnote)
                            .foregroundStyle(mobileTheme.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
            .padding(MobileDesignTokens.cardPadding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                mobileTheme.grouped,
                in: RoundedRectangle(
                    cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd),
                    style: .continuous
                )
            )
        }
    }

    private var protectedItemKeys: [String] {
        [
            "storage_protected_credentials",
            "storage_protected_preferences",
            "storage_protected_drafts",
            "storage_protected_spaces",
            "storage_protected_transfers"
        ]
    }
}

// MARK: - Actions & Localization Helpers

private extension StorageSettingsView {
    @MainActor
    func refreshUsage() async {
        guard !isScanning else { return }
        isScanning = true
        defer { isScanning = false }
        let scanned = await cacheManager.scanUsage()
        guard !Task.isCancelled else { return }
        snapshot = scanned
    }

    @MainActor
    func executeClear(_ target: ClearTarget) async {
        guard clearingTarget == nil else { return }
        clearingTarget = target
        defer { clearingTarget = nil }

        let result: MobileCacheClearResult = switch target {
        case .all:
            await cacheManager.clearAll()
        case let .category(category):
            await cacheManager.clear(categories: [category])
        }

        snapshot = result.snapshot
        onCacheCleared(result)

        let banner = makeFeedbackBanner(for: result)
        showFeedbackBanner(banner)
        if banner.tone == .warning || banner.tone == .danger {
            warningFeedbackCount += 1
        } else {
            successFeedbackCount += 1
        }
    }

    @MainActor
    func showFeedbackBanner(_ banner: FeedbackBanner) {
        bannerDismissTask?.cancel()
        MobileMotion.perform(MobileMotion.microDuration, reduceMotion: reduceMotion) {
            feedbackBanner = banner
        }
        bannerDismissTask = Task {
            try? await Task.sleep(for: .seconds(3.5))
            guard !Task.isCancelled else { return }
            MobileMotion.perform(MobileMotion.exitDuration, reduceMotion: reduceMotion) {
                if feedbackBanner == banner {
                    feedbackBanner = nil
                }
            }
        }
    }

    func makeFeedbackBanner(for result: MobileCacheClearResult) -> FeedbackBanner {
        if !result.warnings.isEmpty || result.skippedActiveCount > 0 {
            let message = result.freedBytes > 0
                ? formatLocalized("storage_cleared_partial_toast", MobileCacheFormatter.formatBytes(result.freedBytes))
                : localized("storage_cleared_partial_minimal_toast")
            return FeedbackBanner(message: message, tone: .warning)
        }
        if result.freedBytes > 0 {
            let message = formatLocalized("storage_cleared_toast", MobileCacheFormatter.formatBytes(result.freedBytes))
            return FeedbackBanner(message: message, tone: .success)
        }
        return FeedbackBanner(message: localized("storage_cleared_minimal_toast"), tone: .success)
    }

    func localized(_ key: String) -> String {
        AppLocalization.string(key, locale: locale)
    }

    func formatLocalized(_ key: String, _ argument: String) -> String {
        String(format: localized(key), locale: locale, argument)
    }

    func iconName(for category: MobileCacheCategory) -> String {
        switch category {
        case .mediaAndTemp: "photo.on.rectangle.angled"
        case .chatAndMetadata: "bubble.left.and.text.bubble.right"
        case .spaceBundles: "square.grid.2x2"
        }
    }

    func categoryTitle(for category: MobileCacheCategory) -> String {
        switch category {
        case .mediaAndTemp: localized("storage_cat_media_title")
        case .chatAndMetadata: localized("storage_cat_chat_title")
        case .spaceBundles: localized("storage_cat_spaces_title")
        }
    }

    func categoryDescription(for category: MobileCacheCategory) -> String {
        switch category {
        case .mediaAndTemp: localized("storage_cat_media_desc")
        case .chatAndMetadata: localized("storage_cat_chat_desc")
        case .spaceBundles: localized("storage_cat_spaces_desc")
        }
    }

    func accessibilityID(for category: MobileCacheCategory) -> String {
        switch category {
        case .mediaAndTemp: "storage-clear-media"
        case .chatAndMetadata: "storage-clear-chat"
        case .spaceBundles: "storage-clear-spaces"
        }
    }

    func confirmationTitle(for target: ClearTarget?) -> String {
        switch target {
        case .all, .none:
            localized("storage_confirm_all_title")
        case let .category(category):
            switch category {
            case .mediaAndTemp: localized("storage_confirm_media_title")
            case .chatAndMetadata: localized("storage_confirm_chat_title")
            case .spaceBundles: localized("storage_confirm_spaces_title")
            }
        }
    }

    func confirmationMessage(for target: ClearTarget) -> String {
        switch target {
        case .all:
            return formatLocalized("storage_confirm_all_msg", MobileCacheFormatter.formatBytes(totalBytes))
        case let .category(category):
            let formatted = MobileCacheFormatter.formatBytes(snapshot?.bytes(for: category) ?? 0)
            switch category {
            case .mediaAndTemp: return formatLocalized("storage_confirm_media_msg", formatted)
            case .chatAndMetadata: return formatLocalized("storage_confirm_chat_msg", formatted)
            case .spaceBundles: return formatLocalized("storage_confirm_spaces_msg", formatted)
            }
        }
    }
}

private struct StorageCategoryRow: View {
    @Environment(\.mobileTheme) private var mobileTheme

    let iconName: String
    let title: String
    let description: String
    let bytes: Int64?
    let clearLabel: String
    let isClearing: Bool
    let isDisabled: Bool
    let buttonID: String
    let onClear: () -> Void

    var body: some View {
        HStack(alignment: .center, spacing: MobileDesignTokens.groupGap) {
            MobileListGlyph(systemImage: iconName)

            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: title)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(mobileTheme.foreground)
                Text(verbatim: description)
                    .font(.footnote)
                    .foregroundStyle(mobileTheme.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            VStack(alignment: .trailing, spacing: 6) {
                if let bytes {
                    Text(MobileCacheFormatter.formatBytes(bytes))
                        .font(.subheadline)
                        .monospacedDigit()
                        .foregroundStyle(mobileTheme.secondary)
                } else {
                    StorageSkeletonBar(width: 54, height: 15)
                }

                Button(action: onClear) {
                    Group {
                        if isClearing {
                            ProgressView()
                                .controlSize(.small)
                                .tint(mobileTheme.action)
                        } else {
                            Text(verbatim: clearLabel)
                                .font(.footnote.weight(.medium))
                                .foregroundStyle(mobileTheme.action)
                        }
                    }
                    .padding(.horizontal, 12)
                    .frame(minWidth: 52, minHeight: MobileDesignTokens.buttonHeightSm)
                    .background(
                        mobileTheme.input,
                        in: RoundedRectangle(
                            cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusXs),
                            style: .continuous
                        )
                    )
                }
                .buttonStyle(.plain)
                .opacity(isDisabled ? MobileDesignTokens.disabledOpacity : 1)
                .disabled(isDisabled)
                .accessibilityIdentifier(buttonID)
            }
        }
        .padding(MobileDesignTokens.cardPadding)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            mobileTheme.panel,
            in: RoundedRectangle(
                cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd),
                style: .continuous
            )
        )
    }
}

/// Compact pulsing skeleton bar for cache size placeholders, respecting `accessibilityReduceMotion`.
struct StorageSkeletonBar: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let width: CGFloat
    let height: CGFloat
    @State private var pulsing = false

    var body: some View {
        RoundedRectangle(cornerRadius: mobileTheme.corner(6), style: .continuous)
            .fill(mobileTheme.input)
            .frame(width: width, height: height)
            .opacity(reduceMotion ? 0.72 : (pulsing ? 0.90 : 0.45))
            .animation(
                reduceMotion ? nil : .easeInOut(duration: MobileMotion.skeletonDuration).repeatForever(autoreverses: true),
                value: pulsing
            )
            .onAppear {
                if !reduceMotion {
                    pulsing = true
                }
            }
            .accessibilityHidden(true)
    }
}
