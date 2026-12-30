import SwiftUI

enum ConnectAppsPage: Sendable {
    case discover
    case installed
}

struct ConnectAppsDetailTarget: Identifiable {
    let id: String
    let category: CapabilityCategory
    let itemID: String
    let name: String
    let summary: String
    let iconUrl: String?
}

struct ConnectAppsSheet: View {
    let configuration: GatewayConfiguration
    @ObservedObject var store: SidebarConnectSummaryStore
    let onClose: () -> Void
    var onUseInChat: (String) -> Void = { _ in }

    @Environment(\.mobileTheme) var mobileTheme
    @Environment(\.locale) var locale
    @Environment(\.accessibilityReduceMotion) var reduceMotion
    @Environment(\.openURL) var openURL

    @State var page: ConnectAppsPage = .discover
    @State var selectedCategory: ConnectAppsCategory = .all
    @State var query = ""
    @State var installedQuery = ""
    @State var activeDetail: ConnectAppsDetailTarget?
    @State var pendingChatPrompt: String?
    @FocusState var searchFocused: Bool

    var isZh: Bool {
        locale.identifier.lowercased().hasPrefix("zh")
    }

    var activeSearchBinding: Binding<String> {
        page == .discover ? $query : $installedQuery
    }

    var trimmedDiscoverQuery: String {
        query.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var trimmedInstalledQuery: String {
        installedQuery.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var body: some View {
        VStack(spacing: 0) {
            if page == .discover {
                discoverHeader
                categoryChipsBar
                discoverScrollContent
            } else {
                installedHeader
                installedScrollContent
            }
        }
        .background(mobileTheme.canvas.ignoresSafeArea())
        .safeAreaInset(edge: .bottom, spacing: 0) {
            stickyBottomSearchBar
        }
        .task(id: "\(ComposerDraftStore.accountScope(configuration))|\(locale.identifier)") {
            await store.refresh(using: configuration, locale: locale)
        }
        .sheet(item: $activeDetail, onDismiss: {
            guard let prompt = pendingChatPrompt else { return }
            pendingChatPrompt = nil
            onUseInChat(prompt)
        }) { target in
            CapabilitySettingsPanel(
                configuration: configuration,
                category: target.category.id,
                itemID: target.itemID,
                name: target.name,
                summary: target.summary,
                onChanged: {
                    Task { await store.refresh(using: configuration, locale: locale) }
                },
                onClose: { activeDetail = nil },
                onUseInChat: { prompt in
                    pendingChatPrompt = prompt
                    activeDetail = nil
                }
            ) {
                CapabilityLogo(
                    reference: target.iconUrl,
                    origin: configuration.baseURL,
                    label: target.itemID == "mcp:setup" ? "" : target.name,
                    symbol: target.category.symbol,
                    extent: 44
                )
            }
            .mobileSheetPreset(.large)
        }
    }
}

extension ConnectAppsSheet {
    func switchPage(to target: ConnectAppsPage, category: ConnectAppsCategory? = nil) {
        searchFocused = false
        query = ""
        installedQuery = ""
        MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) {
            if let category {
                selectedCategory = category
            }
            page = target
        }
    }

    var discoverHeader: some View {
        ZStack {
            Text("connect_apps_title")
                .font(.headline.weight(.semibold))
                .foregroundStyle(mobileTheme.foreground)
                .lineLimit(1)
                .padding(.horizontal, 112)
                .accessibilityAddTraits(.isHeader)

            HStack(spacing: 10) {
                Button(action: onClose) {
                    Image(systemName: "xmark")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(mobileTheme.foreground)
                        .frame(width: 36, height: 36)
                        .background(mobileTheme.grouped, in: Circle())
                        .frame(width: 44, height: 44)
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("关闭")
                .accessibilityIdentifier("connect-apps-close")

                Spacer(minLength: 4)

                Button {
                    switchPage(to: .installed)
                } label: {
                    Text(String(format: AppLocalization.string("connect_apps_connected_count", locale: locale), store.totalConnectedCount))
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(mobileTheme.foreground)
                        .lineLimit(1)
                        .padding(.horizontal, 12)
                        .frame(minHeight: 34)
                        .background(mobileTheme.grouped, in: Capsule())
                        .frame(minHeight: 44)
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("connect-apps-installed-pill")
            }
        }
        .padding(.horizontal, 14)
        .padding(.top, 10)
        .padding(.bottom, 8)
    }

    var installedHeader: some View {
        HStack(spacing: 10) {
            Button {
                switchPage(to: .discover)
            } label: {
                Image(systemName: "chevron.left")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(mobileTheme.foreground)
                    .frame(width: 36, height: 36)
                    .background(mobileTheme.grouped, in: Circle())
                    .frame(width: 44, height: 44)
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("返回")
            .accessibilityIdentifier("connect-apps-back")

            Spacer(minLength: 4)

            Text("connect_apps_installed_title")
                .font(.headline.weight(.semibold))
                .foregroundStyle(mobileTheme.foreground)
                .lineLimit(1)
                .accessibilityAddTraits(.isHeader)

            Spacer(minLength: 4)

            Color.clear
                .frame(width: 44, height: 44)
                .accessibilityHidden(true)
        }
        .padding(.horizontal, 14)
        .padding(.top, 10)
        .padding(.bottom, 8)
    }

    var categoryChipsBar: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(ConnectAppsCategory.allCases) { category in
                    let isSelected = selectedCategory == category
                    Button {
                        MobileMotion.perform(MobileMotion.microDuration, reduceMotion: reduceMotion) {
                            selectedCategory = category
                        }
                    } label: {
                        HStack(spacing: 6) {
                            Text(categoryTitle(category))
                                .font(.subheadline.weight(.medium))
                                .lineLimit(1)
                            if category == .device, store.hasEnabledDeviceCapability {
                                Circle()
                                    .fill(mobileTheme.success)
                                    .frame(width: 6, height: 6)
                                    .accessibilityHidden(true)
                            }
                        }
                        .foregroundStyle(isSelected ? mobileTheme.panel : mobileTheme.foreground)
                        .padding(.horizontal, 14)
                        .frame(minHeight: 34)
                        .background(isSelected ? mobileTheme.foreground : mobileTheme.grouped, in: Capsule())
                        .contentShape(Capsule())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(isSelected ? .isSelected : [])
                    .accessibilityIdentifier("connect-apps-tab-\(category.rawValue)")
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 6)
        }
    }

    func categoryTitle(_ category: ConnectAppsCategory) -> LocalizedStringKey {
        switch category {
        case .all: "connect_apps_tab_all"
        case .device: "connect_apps_tab_device"
        case .connections: "connect_apps_tab_connections"
        case .plugins: "connect_apps_tab_plugins"
        }
    }

    var stickyBottomSearchBar: some View {
        HStack(spacing: 10) {
            Image(systemName: "magnifyingglass")
                .font(.body.weight(.medium))
                .foregroundStyle(mobileTheme.secondary)
                .accessibilityHidden(true)
            TextField(
                AppLocalization.string(
                    page == .discover ? "connect_apps_search_placeholder" : "connect_apps_search_installed_placeholder",
                    locale: locale
                ),
                text: activeSearchBinding
            )
            .focused($searchFocused)
            .font(.subheadline)
            .foregroundStyle(mobileTheme.foreground)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .submitLabel(.search)
            .accessibilityIdentifier(page == .discover ? "connect-apps-search-input" : "connect-apps-installed-search-input")
            if !activeSearchBinding.wrappedValue.isEmpty {
                Button {
                    activeSearchBinding.wrappedValue = ""
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.subheadline)
                        .foregroundStyle(mobileTheme.tertiary)
                        .frame(width: 40, height: 40)
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("清除搜索")
                .accessibilityIdentifier("connect-apps-search-clear")
            }
        }
        .padding(.leading, 14)
        .padding(.trailing, activeSearchBinding.wrappedValue.isEmpty ? 14 : 4)
        .frame(height: 44)
        .background(mobileTheme.panel, in: Capsule())
        .padding(.horizontal, 16)
        .padding(.top, 8)
        .padding(.bottom, 10)
        .background(mobileTheme.canvas.ignoresSafeArea(edges: .bottom))
    }
}
