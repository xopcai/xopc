import SwiftUI
import UIKit

struct ConnectAppRowCTA {
    let label: LocalizedStringKey
    let foreground: Color
    let background: Color
}

extension ConnectAppsSheet {
    func capabilityRow(_ item: CapabilityCatalogItem, category: CapabilityCategory, showKindBadge: Bool) -> some View {
        let cta = rowCTA(for: item, category: category)
        return Button {
            openCapabilityDetail(item, category: category)
        } label: {
            HStack(spacing: 12) {
                CapabilityLogo(
                    reference: item.iconUrl,
                    origin: configuration.baseURL,
                    label: item.name,
                    symbol: category.symbol,
                    extent: 42
                )
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 6) {
                        Text(verbatim: item.name)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(mobileTheme.foreground)
                            .lineLimit(1)
                        if showKindBadge {
                            Text(category == .connections ? "connect_apps_badge_connector" : "connect_apps_badge_plugin")
                                .font(.caption2.weight(.medium))
                                .foregroundStyle(mobileTheme.secondary)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(mobileTheme.grouped, in: Capsule())
                                .lineLimit(1)
                        }
                    }
                    if let description = item.description, !description.isEmpty {
                        Text(verbatim: description)
                            .font(.footnote)
                            .foregroundStyle(mobileTheme.secondary)
                            .lineLimit(2)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                Text(cta.label)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(cta.foreground)
                    .padding(.horizontal, 12)
                    .frame(minHeight: 30)
                    .background(cta.background, in: Capsule())
                    .lineLimit(1)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 12)
            .contentShape(.rect)
        }
        .buttonStyle(MobilePressStyle(radius: mobileTheme.corner(16), restingBackground: mobileTheme.panel))
        .accessibilityIdentifier("connect-apps-item-\(category.rawValue)-\(item.id)")
    }

    func deviceCapabilityRow(_ capability: ReportedDeviceCapability) -> some View {
        let title = isZh ? capability.titleZh : capability.title
        let isBusy = store.mutatingCapabilityName == capability.name
        return HStack(spacing: 12) {
            CapabilityLogo(
                reference: nil,
                origin: configuration.baseURL,
                label: "",
                symbol: capability.symbolName,
                extent: 42
            )
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: title)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(mobileTheme.foreground)
                    .lineLimit(1)
                Text(capability.allowed ? "connect_apps_device_enabled" : "connect_apps_device_ask_when_needed")
                    .font(.footnote)
                    .foregroundStyle(mobileTheme.secondary)
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            deviceCapabilityToggleButton(capability, isBusy: isBusy)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(16)))
    }

    private func deviceCapabilityToggleButton(_ capability: ReportedDeviceCapability, isBusy: Bool) -> some View {
        Button {
            Task {
                await store.toggleDeviceCapability(
                    capability,
                    allowed: !capability.allowed,
                    configuration: configuration,
                    locale: locale
                )
            }
        } label: {
            Group {
                if isBusy {
                    ProgressView().controlSize(.small)
                        .frame(minWidth: 52, minHeight: 30)
                } else {
                    Text(capability.allowed ? "connect_apps_device_enabled" : "connect_apps_device_allow")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(capability.allowed ? mobileTheme.secondary : mobileTheme.onAction)
                        .padding(.horizontal, 14)
                        .frame(minHeight: 30)
                        .background(capability.allowed ? mobileTheme.grouped : mobileTheme.action, in: Capsule())
                }
            }
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .disabled(store.mutatingCapabilityName != nil)
        .accessibilityIdentifier("connect-apps-device-cap-\(capability.name)")
    }

    func installedDeviceCapabilityRow(_ capability: ReportedDeviceCapability) -> some View {
        let title = isZh ? capability.titleZh : capability.title
        let isBusy = store.mutatingCapabilityName == capability.name
        return HStack(spacing: 12) {
            Button {
                switchPage(to: .discover, category: .device)
            } label: {
                HStack(spacing: 12) {
                    CapabilityLogo(
                        reference: nil,
                        origin: configuration.baseURL,
                        label: "",
                        symbol: capability.symbolName,
                        extent: 42
                    )
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: title)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(mobileTheme.foreground)
                            .lineLimit(1)
                        Text(verbatim: store.currentDevice?.name ?? UIDevice.current.name)
                            .font(.footnote)
                            .foregroundStyle(mobileTheme.secondary)
                            .lineLimit(1)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .contentShape(.rect)
            }
            .buttonStyle(.plain)

            installedDeviceDisableButton(capability, isBusy: isBusy)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(16)))
    }

    private func installedDeviceDisableButton(_ capability: ReportedDeviceCapability, isBusy: Bool) -> some View {
        Button {
            Task {
                await store.toggleDeviceCapability(
                    capability,
                    allowed: false,
                    configuration: configuration,
                    locale: locale
                )
            }
        } label: {
            if isBusy {
                ProgressView().controlSize(.small)
                    .frame(minWidth: 52, minHeight: 30)
            } else {
                Text("connect_apps_device_disable")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.secondary)
                    .padding(.horizontal, 12)
                    .frame(minHeight: 30)
                    .background(mobileTheme.grouped, in: Capsule())
            }
        }
        .buttonStyle(.plain)
        .disabled(store.mutatingCapabilityName != nil)
        .accessibilityIdentifier("connect-apps-installed-device-\(capability.name)")
    }

    var addCustomMcpRow: some View {
        Button {
            activeDetail = ConnectAppsDetailTarget(
                id: "connections:mcp:setup",
                category: .connections,
                itemID: "mcp:setup",
                name: AppLocalization.string("connect_apps_add_custom_mcp", locale: locale),
                summary: "",
                iconUrl: nil
            )
        } label: {
            HStack(spacing: 12) {
                Image(systemName: "plus")
                    .font(.body.weight(.semibold))
                    .foregroundStyle(mobileTheme.action)
                    .frame(width: 42, height: 42)
                    .background(mobileTheme.accentSoft, in: .rect(cornerRadius: mobileTheme.corner(14)))
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text("connect_apps_add_custom_mcp")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(mobileTheme.foreground)
                        .lineLimit(1)
                    Text("connect_apps_add_custom_mcp_subtitle")
                        .font(.footnote)
                        .foregroundStyle(mobileTheme.secondary)
                        .lineLimit(1)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.right")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.secondary)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 12)
            .contentShape(.rect)
        }
        .buttonStyle(MobilePressStyle(radius: mobileTheme.corner(16), restingBackground: mobileTheme.panel))
        .accessibilityIdentifier("connect-apps-add-custom-mcp")
    }

    func sectionTitle(_ key: LocalizedStringKey) -> some View {
        Text(key)
            .font(.caption.weight(.semibold))
            .foregroundStyle(mobileTheme.secondary)
            .accessibilityAddTraits(.isHeader)
            .padding(.top, 6)
            .padding(.leading, 4)
    }

    func emptySearchState(hasQuery: Bool, onClear: @escaping () -> Void) -> some View {
        MobileEmptyState(
            message: AppLocalization.string(hasQuery ? "capability_no_matches" : "capability_empty", locale: locale),
            systemImage: "magnifyingglass",
            actionLabel: hasQuery ? AppLocalization.string("capability_clear", locale: locale) : nil,
            onAction: hasQuery ? onClear : nil
        )
    }

    func openCapabilityDetail(_ item: CapabilityCatalogItem, category: CapabilityCategory) {
        let resolvedID = category == .connections ? item.id : (item.targetId ?? item.id)
        activeDetail = ConnectAppsDetailTarget(
            id: "\(category.rawValue):\(resolvedID)",
            category: category,
            itemID: resolvedID,
            name: item.name,
            summary: item.description ?? "",
            iconUrl: item.iconUrl
        )
    }

    func filteredItems(_ items: [CapabilityCatalogItem], query needle: String) -> [CapabilityCatalogItem] {
        guard !needle.isEmpty else { return items }
        return items.filter { item in
            item.name.localizedCaseInsensitiveContains(needle)
                || item.id.localizedCaseInsensitiveContains(needle)
                || (item.description ?? "").localizedCaseInsensitiveContains(needle)
        }
    }

    func filteredDeviceCapabilities(
        _ items: [ReportedDeviceCapability],
        query needle: String
    ) -> [ReportedDeviceCapability] {
        guard !needle.isEmpty else { return items }
        return items.filter { cap in
            cap.title.localizedCaseInsensitiveContains(needle)
                || cap.titleZh.localizedCaseInsensitiveContains(needle)
                || cap.name.localizedCaseInsensitiveContains(needle)
        }
    }

    func matchesCustomMCP(query needle: String) -> Bool {
        guard !needle.isEmpty else { return false }
        return "mcp".localizedCaseInsensitiveContains(needle)
            || "custom mcp".localizedCaseInsensitiveContains(needle)
            || AppLocalization.string("connect_apps_add_custom_mcp", locale: locale).localizedCaseInsensitiveContains(needle)
            || AppLocalization.string("connect_apps_add_custom_mcp_subtitle", locale: locale).localizedCaseInsensitiveContains(needle)
    }

    func rowCTA(
        for item: CapabilityCatalogItem,
        category: CapabilityCategory
    ) -> ConnectAppRowCTA {
        switch SidebarConnectSummaryStore.classify(item, category: category) {
        case .disabled:
            ConnectAppRowCTA(label: "capability_disabled", foreground: mobileTheme.secondary, background: mobileTheme.grouped)
        case .attention:
            ConnectAppRowCTA(label: "connect_apps_cta_attention", foreground: mobileTheme.warningForeground, background: mobileTheme.warningFill)
        case .ready:
            ConnectAppRowCTA(
                label: category == .connections ? "connect_apps_cta_connected" : "connect_apps_cta_installed",
                foreground: mobileTheme.secondary,
                background: mobileTheme.grouped
            )
        case .configured:
            ConnectAppRowCTA(label: "capability_configured", foreground: mobileTheme.secondary, background: mobileTheme.grouped)
        case .available:
            ConnectAppRowCTA(
                label: category == .connections ? "connect_apps_cta_connect" : "connect_apps_cta_install",
                foreground: mobileTheme.foreground,
                background: mobileTheme.grouped
            )
        }
    }
}
