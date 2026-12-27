// swiftlint:disable file_length
import AVFoundation
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

struct GatewayProfilesView: View {
    let profiles: [GatewayProfile]
    let activeProfileID: String?
    let storageError: String?
    let onPair: (String, @escaping @MainActor (String) -> Void) async throws -> Void
    let onRefresh: (String) async throws -> GatewayConfiguration
    let onActivate: (String) -> Bool
    let onRoutes: (String) -> [GatewayConnectionRoute]
    let onSelectRoute: (String, URL) async throws -> Void
    let onRename: (String, String) -> Void
    let onRemove: (String) -> Void
    var onAddCloud: (() -> Void)?
    var onPathSnapshot: (String) async -> XopcLinkPathSnapshot? = {
        await GatewayPairingService.shared.peerPathSnapshot(for: $0)
    }

    var onReprobeNetwork: () async -> Void = {
        await GatewayPairingService.shared.notifyNetworkChanged()
    }

    @Environment(\.dismiss) private var dismiss
    @Environment(\.locale) private var locale
    @Environment(\.mobileTheme) private var mobileTheme
    @State private var probeStates: [String: GatewayProbeState] = [:]
    @State private var probeRequests: [String: UUID] = [:]
    @State private var pathSnapshots: [String: XopcLinkPathSnapshot] = [:]
    @State private var reprobingProfiles: Set<String> = []
    @State private var showingAddSheet = false
    @State private var pendingAddAction: PendingAddConnectionAction?
    @State private var showingCloudAccount = false
    @State private var editorLaunchMode: GatewayPairingLaunchMode?
    @State private var activationProfile: GatewayProfile?
    @State private var deleteProfile: GatewayProfile?
    @State private var detailProfile: GatewayProfile?
    @State private var renameProfile: GatewayProfile?
    @State private var renameText = ""

    private var cloudProfile: GatewayProfile? {
        profiles.first(where: \.isCloud)
    }

    private var selfHostedProfiles: [GatewayProfile] {
        profiles.filter { !$0.isCloud }
    }

    private func localized(_ key: String) -> String {
        AppLocalization.string(key, locale: locale)
    }

    var body: some View {
        profilesContent
    }
}

private extension GatewayProfilesView {
    var profilesContent: some View {
        NavigationStack {
            List {
                Section(localized("connections_section_cloud")) {
                    if let cloudProfile {
                        CloudConnectionRow(
                            profile: cloudProfile,
                            isActive: cloudProfile.id == activeProfileID,
                            isSwitching: activationProfile?.id == cloudProfile.id,
                            probe: probeStates[cloudProfile.id],
                            onSelect: {
                                guard cloudProfile.id != activeProfileID, activationProfile == nil else { return }
                                activationProfile = cloudProfile
                            },
                            onDetails: { showingCloudAccount = true }
                        )
                    } else if let onAddCloud {
                        Button(action: onAddCloud) {
                            HStack(spacing: 12) {
                                Image(systemName: "icloud.fill")
                                    .font(.body.weight(.medium))
                                    .foregroundStyle(mobileTheme.action)
                                    .frame(width: 38, height: 38)
                                    .background(mobileTheme.accentSoft, in: RoundedRectangle(cornerRadius: mobileTheme.corner(11), style: .continuous))
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(localized("登录 XOPC Cloud"))
                                        .font(.subheadline.weight(.semibold))
                                        .foregroundStyle(mobileTheme.action)
                                    Text(localized("connections_cloud_signin_hint"))
                                        .mobileTextStyle(.caption)
                                        .foregroundStyle(mobileTheme.secondary)
                                }
                                Spacer(minLength: 4)
                                Image(systemName: "chevron.right")
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(mobileTheme.tertiary)
                            }
                            .padding(.vertical, 2)
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("connections-inline-cloud-signin")
                    }
                }

                Section {
                    if selfHostedProfiles.isEmpty {
                        VStack(spacing: 6) {
                            Text(localized("connections_self_hosted_empty_title"))
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(mobileTheme.foreground)
                            Text(localized("connections_self_hosted_empty_subtitle"))
                                .mobileTextStyle(.caption)
                                .foregroundStyle(mobileTheme.secondary)
                                .multilineTextAlignment(.center)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 14)
                    } else {
                        ForEach(selfHostedProfiles) { profile in
                            SelfHostedConnectionRow(
                                profile: profile,
                                isActive: profile.id == activeProfileID,
                                isSwitching: activationProfile?.id == profile.id,
                                isP2pActive: isActiveP2pProfile(profile),
                                probe: probeStates[profile.id],
                                pathSnapshot: pathSnapshots[profile.id],
                                onSelect: {
                                    guard profile.id != activeProfileID, activationProfile == nil else { return }
                                    activationProfile = profile
                                },
                                onDetails: { detailProfile = profile },
                                onRename: {
                                    renameText = profile.name
                                    renameProfile = profile
                                },
                                onRemove: { deleteProfile = profile }
                            )
                        }
                    }
                } header: {
                    Text(localized("connections_section_self_hosted"))
                } footer: {
                    Text(localized("connections_footer_note"))
                }

                if let storageError {
                    Section { Label(storageError, systemImage: "exclamationmark.triangle").foregroundStyle(.red) }
                }
            }
            .refreshable {
                await probeAll()
                if let active = profiles.first(where: { $0.id == activeProfileID }) {
                    await refreshPathSnapshot(for: active)
                }
            }
            .mobilePageTitle(Text(localized("connections_title")))
            .navigationDestination(isPresented: $showingCloudAccount) {
                PlatformAccountView()
            }
            .navigationDestination(item: $detailProfile) { profile in
                let currentProfile = profiles.first(where: { $0.id == profile.id }) ?? profile
                GatewayProfileDetailView(
                    profile: currentProfile,
                    isActive: currentProfile.id == activeProfileID,
                    isP2pActive: isActiveP2pProfile(currentProfile),
                    probe: probeStates[currentProfile.id],
                    pathSnapshot: pathSnapshots[currentProfile.id],
                    isReprobingNetwork: reprobingProfiles.contains(currentProfile.id),
                    routes: onRoutes(currentProfile.id),
                    onProbe: { Task { _ = await probe(currentProfile) } },
                    onReprobeNetwork: { Task { await reprobeNetwork(for: currentProfile) } },
                    onSelectRoute: { try await onSelectRoute(currentProfile.id, $0) },
                    onRename: {
                        renameText = currentProfile.name
                        renameProfile = currentProfile
                    },
                    onRemove: currentProfile.isCloud ? nil : { deleteProfile = currentProfile }
                )
            }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button { dismiss() } label: { MobileHeaderTextPill(title: "完成") }
                        .buttonStyle(.plain)
                }
                .mobileTransparentToolbarItem()
                ToolbarItem(placement: .topBarTrailing) {
                    MobileHeaderIconButton("添加", systemImage: "plus", tone: .accent) {
                        showingAddSheet = true
                    }
                    .accessibilityIdentifier("gateways-add")
                }
                .mobileTransparentToolbarItem()
            }
            .sheet(isPresented: $showingAddSheet, onDismiss: {
                guard let action = pendingAddAction else { return }
                pendingAddAction = nil
                switch action {
                case .cloud:
                    onAddCloud?()
                case .standard:
                    editorLaunchMode = .standard
                case .scanQR:
                    editorLaunchMode = .scanQR
                case .pasteLink:
                    editorLaunchMode = .pasteLink
                }
            }) {
                AddConnectionSheet(
                    hasCloudAccount: cloudProfile != nil,
                    canSignInCloud: onAddCloud != nil,
                    onSelectCloud: {
                        pendingAddAction = .cloud
                        showingAddSheet = false
                    },
                    onSelectPairIntro: {
                        pendingAddAction = .standard
                        showingAddSheet = false
                    },
                    onSelectScanQR: {
                        pendingAddAction = .scanQR
                        showingAddSheet = false
                    },
                    onSelectPasteLink: {
                        pendingAddAction = .pasteLink
                        showingAddSheet = false
                    }
                )
                .mobileSheetPreset(.compact)
            }
            .sheet(item: $editorLaunchMode) { mode in
                GatewayProfileEditor(
                    onPair: onPair,
                    canCancel: true,
                    hasCloudAccount: cloudProfile != nil,
                    initialMode: mode
                )
                .mobileSheetPreset(.large)
            }
            .confirmationDialog(
                "移除 Gateway？",
                isPresented: Binding(get: { deleteProfile != nil }, set: {
                    if !$0 {
                        deleteProfile = nil
                    }
                }),
                titleVisibility: .visible
            ) {
                Button("移除", role: .destructive) {
                    if let deleteProfile {
                        if detailProfile?.id == deleteProfile.id {
                            detailProfile = nil
                        }
                        onRemove(deleteProfile.id)
                    }
                    deleteProfile = nil
                }
                Button("取消", role: .cancel) { deleteProfile = nil }
            } message: {
                Text("将从此设备移除连接凭据。若移除当前 Gateway，会切换到其他已保存的 Gateway。")
            }
            .alert("重命名 Gateway", isPresented: Binding(get: { renameProfile != nil }, set: {
                if !$0 {
                    renameProfile = nil
                }
            })) {
                TextField("名称", text: $renameText)
                Button("取消", role: .cancel) { renameProfile = nil }
                Button("保存") {
                    if let renameProfile {
                        onRename(renameProfile.id, renameText)
                    }
                    renameProfile = nil
                }
                .disabled(renameText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
            .task(id: activationProfile?.id) {
                guard let profile = activationProfile else { return }
                defer { activationProfile = nil }
                let reachable = await probe(profile)
                guard !Task.isCancelled else { return }
                if reachable, onActivate(profile.id) {
                    dismiss()
                } else if !reachable {
                    if profile.isCloud {
                        showingCloudAccount = true
                    } else {
                        detailProfile = profile
                    }
                }
            }
            .task(id: profiles.map { "\($0.id)|\($0.baseURL.absoluteString)" }) { await probeAll() }
            .task(id: "\(activeProfileID ?? "")|\(profiles.first(where: { $0.id == activeProfileID })?.baseURL.absoluteString ?? "")") {
                if let active = profiles.first(where: { $0.id == activeProfileID }) {
                    await refreshPathSnapshot(for: active)
                }
            }
        }
    }
}

private extension GatewayProfilesView {
    func isActiveP2pProfile(_ profile: GatewayProfile) -> Bool {
        guard !profile.isCloud, profile.id == activeProfileID else { return false }
        if profile.baseURL.scheme == "xopc-p2p" {
            return true
        }
        return onRoutes(profile.id).first(where: { $0.url == profile.baseURL })?.kind == "p2p"
    }

    @MainActor func refreshPathSnapshot(for profile: GatewayProfile) async {
        guard isActiveP2pProfile(profile) else {
            pathSnapshots.removeValue(forKey: profile.id)
            return
        }
        let snapshot = await onPathSnapshot(profile.id)
        guard !Task.isCancelled else { return }
        if let snapshot {
            pathSnapshots[profile.id] = snapshot
        } else {
            pathSnapshots.removeValue(forKey: profile.id)
        }
    }

    @MainActor func reprobeNetwork(for profile: GatewayProfile) async {
        guard !reprobingProfiles.contains(profile.id) else { return }
        reprobingProfiles.insert(profile.id)
        defer { reprobingProfiles.remove(profile.id) }
        await onReprobeNetwork()
        try? await Task.sleep(for: .milliseconds(350))
        guard !Task.isCancelled else { return }
        await refreshPathSnapshot(for: profile)
        _ = await probe(profile)
        guard !Task.isCancelled else { return }
        await refreshPathSnapshot(for: profile)
    }

    @MainActor func probeAll() async {
        let entries = profiles
        let activeIDs = Set(entries.map(\.id))
        probeStates = probeStates.filter { activeIDs.contains($0.key) }
        probeRequests = probeRequests.filter { activeIDs.contains($0.key) }
        pathSnapshots = pathSnapshots.filter { activeIDs.contains($0.key) }
        let checks = entries.map { profile in Task { await probe(profile) } }
        await withTaskCancellationHandler {
            for check in checks {
                _ = await check.value
            }
        } onCancel: {
            for check in checks {
                check.cancel()
            }
        }
    }

    @MainActor func probe(_ profile: GatewayProfile) async -> Bool {
        let request = UUID()
        probeRequests[profile.id] = request
        probeStates[profile.id] = .checking
        let started = ContinuousClock.now
        do {
            let configuration = try await onRefresh(profile.id)
            try Task.checkCancellation()
            if profile.isCloud {
                let bootstrap = try await CloudAuthClient(baseURL: configuration.baseURL).bootstrap(accessToken: configuration.token)
                try Task.checkCancellation()
                CloudRuntimeStatus.shared.updateBootstrap(bootstrap)
                if probeRequests[profile.id] == request {
                    let stateLabel = bootstrap.cell.lifecycle == "online" ? "Cloud · Online" : "Cloud · Standby"
                    probeStates[profile.id] = .reachable(
                        milliseconds: started.duration(to: .now).milliseconds,
                        checkedAt: .now,
                        version: stateLabel
                    )
                }
                return true
            }
            let status: GatewayStatusResponse = try await GatewayClient(configuration: configuration).request(path: "/api/status")
            try Task.checkCancellation()
            guard !status.status.isEmpty else { throw GatewayClientError.invalidResponse }
            if probeRequests[profile.id] == request {
                let version = status.version?.trimmingCharacters(in: .whitespacesAndNewlines)
                probeStates[profile.id] = .reachable(
                    milliseconds: started.duration(to: .now).milliseconds, checkedAt: .now,
                    version: version?.isEmpty == false ? version : nil
                )
            }
            if isActiveP2pProfile(profile) {
                await refreshPathSnapshot(for: profile)
            }
            return true
        } catch {
            if !Task.isCancelled, probeRequests[profile.id] == request {
                probeStates[profile.id] = .offline(error.localizedDescription, checkedAt: .now)
            }
            if !Task.isCancelled, isActiveP2pProfile(profile) {
                await refreshPathSnapshot(for: profile)
            }
            return false
        }
    }
}

private struct GatewayStatusResponse: Decodable {
    let status: String
    let version: String?
}

private extension Duration {
    var milliseconds: Int {
        Int(components.seconds * 1000) + Int(components.attoseconds / 1_000_000_000_000_000)
    }
}

enum GatewayProbeState: Equatable {
    case checking
    case online(milliseconds: Int, checkedAt: Date, version: String? = nil)
    case warning(milliseconds: Int, checkedAt: Date, version: String? = nil)
    case offline(String, checkedAt: Date)

    static func reachable(milliseconds: Int, checkedAt: Date, version: String? = nil) -> GatewayProbeState {
        milliseconds >= 1500
            ? .warning(milliseconds: milliseconds, checkedAt: checkedAt, version: version)
            : .online(milliseconds: milliseconds, checkedAt: checkedAt, version: version)
    }

    var isOnline: Bool {
        switch self {
        case .online, .warning: true
        case .checking, .offline: false
        }
    }

    var checkedAt: Date? {
        switch self {
        case .checking: nil
        case let .online(_, checkedAt, _), let .warning(_, checkedAt, _), let .offline(_, checkedAt): checkedAt
        }
    }

    var version: String? {
        switch self {
        case let .online(_, _, version), let .warning(_, _, version): version
        case .checking, .offline: nil
        }
    }
}

private enum PendingAddConnectionAction {
    case cloud
    case standard
    case scanQR
    case pasteLink
}

enum GatewayPairingLaunchMode: String, Identifiable {
    case standard
    case scanQR
    case pasteLink

    var id: String {
        rawValue
    }
}

private struct CloudConnectionRow: View {
    let profile: GatewayProfile
    let isActive: Bool
    let isSwitching: Bool
    let probe: GatewayProbeState?
    let onSelect: () -> Void
    let onDetails: () -> Void

    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale

    private var emailText: String? {
        CloudRuntimeStatus.shared.bootstrap?.user.email
    }

    private var statusColor: Color {
        if let lifecycle = CloudRuntimeStatus.shared.bootstrap?.cell.lifecycle {
            return lifecycle == "online" ? mobileTheme.success : mobileTheme.tertiary
        }
        switch probe {
        case .online: return mobileTheme.success
        case .warning: return mobileTheme.warningForeground
        case .offline: return mobileTheme.danger
        case .none, .checking: return mobileTheme.tertiary
        }
    }

    private var statusSummary: String {
        let stateText: String = if let lifecycle = CloudRuntimeStatus.shared.bootstrap?.cell.lifecycle {
            AppLocalization.string(lifecycle == "online" ? "cloud_instance_online" : "cloud_instance_standby", locale: locale)
        } else {
            switch probe {
            case .online, .warning: AppLocalization.string("cloud_instance_online", locale: locale)
            case .offline: AppLocalization.string("离线", locale: locale)
            case .none, .checking: AppLocalization.string("探测中", locale: locale)
            }
        }
        if let emailText, !emailText.isEmpty {
            return "\(emailText) · \(stateText)"
        }
        return stateText
    }

    var body: some View {
        HStack(spacing: 12) {
            Button(action: onSelect) {
                HStack(spacing: 12) {
                    Image(systemName: "icloud.fill")
                        .font(.body.weight(.medium))
                        .foregroundStyle(mobileTheme.action)
                        .frame(width: 38, height: 38)
                        .background(mobileTheme.accentSoft, in: RoundedRectangle(cornerRadius: mobileTheme.corner(11), style: .continuous))
                    VStack(alignment: .leading, spacing: 3) {
                        Text(profile.name)
                            .mobileTextStyle(.rowTitle)
                            .foregroundStyle(mobileTheme.foreground)
                            .lineLimit(1)
                        HStack(spacing: 6) {
                            Circle()
                                .fill(statusColor)
                                .frame(width: 7, height: 7)
                            Text(statusSummary)
                                .mobileTextStyle(.caption)
                                .foregroundStyle(mobileTheme.secondary)
                                .lineLimit(1)
                        }
                    }
                    Spacer(minLength: 4)
                    if isSwitching {
                        ProgressView().controlSize(.small)
                    } else if isActive {
                        Image(systemName: "checkmark")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(mobileTheme.action)
                    }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("gateway-profile-\(profile.id)")

            Button(action: onDetails) {
                Image(systemName: "info.circle")
                    .font(.body)
                    .foregroundStyle(mobileTheme.tertiary)
                    .frame(width: 32, height: 32)
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(AppLocalization.string("platform_account_title", locale: locale))
        }
        .padding(.vertical, 2)
    }
}

private struct SelfHostedConnectionRow: View {
    let profile: GatewayProfile
    let isActive: Bool
    let isSwitching: Bool
    let isP2pActive: Bool
    let probe: GatewayProbeState?
    let pathSnapshot: XopcLinkPathSnapshot?
    let onSelect: () -> Void
    let onDetails: () -> Void
    let onRename: () -> Void
    let onRemove: () -> Void

    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale

    private var isChinese: Bool {
        locale.identifier.hasPrefix("zh")
    }

    private var statusColor: Color {
        switch probe {
        case .online: mobileTheme.success
        case .warning: mobileTheme.warningForeground
        case .offline: mobileTheme.danger
        case .none, .checking: mobileTheme.tertiary
        }
    }

    private var statusSummary: String {
        if isP2pActive, let snapshot = pathSnapshot {
            let base: String = switch snapshot.selectedKind {
            case .directLan: isChinese ? "局域网直连" : "LAN Direct"
            case .directIpv6: isChinese ? "IPv6 直连" : "IPv6 Direct"
            case .directIpv4: isChinese ? "P2P 直连" : "P2P Direct"
            case .relay: isChinese ? "加密中继" : "Encrypted Relay"
            case .unknown: isChinese ? "P2P 连接" : "P2P Link"
            }
            if let rtt = snapshot.rttMs {
                return "\(base) · \(rtt) ms"
            }
            return base
        }
        switch probe {
        case .none, .checking:
            return AppLocalization.string("探测中", locale: locale)
        case let .online(milliseconds, _, _):
            return "\(AppLocalization.string("在线", locale: locale)) · \(milliseconds) ms"
        case let .warning(milliseconds, _, _):
            return "\(AppLocalization.string("高延迟", locale: locale)) · \(milliseconds) ms"
        case .offline:
            return AppLocalization.string("离线", locale: locale)
        }
    }

    var body: some View {
        HStack(spacing: 12) {
            Button(action: onSelect) {
                HStack(spacing: 12) {
                    Image(systemName: "laptopcomputer")
                        .font(.body.weight(.medium))
                        .foregroundStyle(mobileTheme.foreground)
                        .frame(width: 38, height: 38)
                        .background(mobileTheme.input, in: RoundedRectangle(cornerRadius: mobileTheme.corner(11), style: .continuous))
                    VStack(alignment: .leading, spacing: 3) {
                        Text(profile.name)
                            .mobileTextStyle(.rowTitle)
                            .foregroundStyle(mobileTheme.foreground)
                            .lineLimit(1)
                        HStack(spacing: 6) {
                            Circle()
                                .fill(statusColor)
                                .frame(width: 7, height: 7)
                            Text(statusSummary)
                                .mobileTextStyle(.caption)
                                .foregroundStyle(mobileTheme.secondary)
                                .lineLimit(1)
                        }
                    }
                    Spacer(minLength: 4)
                    if isSwitching {
                        ProgressView().controlSize(.small)
                    } else if isActive {
                        Image(systemName: "checkmark")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(mobileTheme.action)
                    }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("gateway-profile-\(profile.id)")

            Button(action: onDetails) {
                Image(systemName: "info.circle")
                    .font(.body)
                    .foregroundStyle(mobileTheme.tertiary)
                    .frame(width: 32, height: 32)
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(AppLocalization.string("详情", locale: locale))
        }
        .padding(.vertical, 2)
        .contextMenu {
            Button(action: onDetails) { Label("详情", systemImage: "info.circle") }
            Button(action: onRename) { Label("重命名", systemImage: "pencil") }
            Divider()
            Button(role: .destructive, action: onRemove) { Label("移除", systemImage: "trash") }
        }
    }
}

private struct AddConnectionSheet: View {
    let hasCloudAccount: Bool
    let canSignInCloud: Bool
    let onSelectCloud: () -> Void
    let onSelectPairIntro: () -> Void
    let onSelectScanQR: () -> Void
    let onSelectPasteLink: () -> Void

    @Environment(\.dismiss) private var dismiss
    @Environment(\.locale) private var locale
    @Environment(\.mobileTheme) private var mobileTheme

    private func localized(_ key: String) -> String {
        AppLocalization.string(key, locale: locale)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            MobileSheetHeader(title: localized(hasCloudAccount ? "add_connection_sheet_title_self_hosted" : "add_connection_sheet_title")) {
                dismiss()
            }

            VStack(spacing: 0) {
                if !hasCloudAccount, canSignInCloud {
                    sheetRow(
                        icon: "icloud.fill",
                        accentIcon: true,
                        label: (localized("登录 XOPC Cloud"), localized("onboarding_recommended_badge")),
                        subtitle: localized("add_connection_cloud_subtitle"),
                        action: onSelectCloud
                    )
                    Divider().padding(.leading, 64)
                    sheetRow(
                        icon: "laptopcomputer",
                        accentIcon: false,
                        label: (localized("add_connection_self_hosted_title"), nil),
                        subtitle: localized("add_connection_self_hosted_subtitle"),
                        action: onSelectPairIntro
                    )
                } else {
                    sheetRow(
                        icon: "qrcode.viewfinder",
                        accentIcon: true,
                        label: (localized("add_connection_scan_title"), nil),
                        subtitle: localized("add_connection_scan_subtitle"),
                        action: onSelectScanQR
                    )
                    Divider().padding(.leading, 64)
                    sheetRow(
                        icon: "link",
                        accentIcon: false,
                        label: (localized("pair_manual"), nil),
                        subtitle: localized("add_connection_link_subtitle"),
                        action: onSelectPasteLink
                    )
                }
            }
            .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: mobileTheme.corner(18), style: .continuous))

            if hasCloudAccount {
                Text(localized("add_connection_companion_note"))
                    .mobileTextStyle(.caption)
                    .foregroundStyle(mobileTheme.tertiary)
                    .padding(.horizontal, 4)
            }

            Spacer(minLength: 0)
        }
        .padding(.horizontal, MobileDesignTokens.sheetPaddingX)
        .padding(.top, 12)
        .padding(.bottom, 20)
        .background(mobileTheme.canvas.ignoresSafeArea())
    }

    private func sheetRow(
        icon: String,
        accentIcon: Bool,
        label: (title: String, badge: String?),
        subtitle: String,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            HStack(spacing: 12) {
                Image(systemName: icon)
                    .font(.body.weight(.medium))
                    .foregroundStyle(accentIcon ? mobileTheme.action : mobileTheme.foreground)
                    .frame(width: 38, height: 38)
                    .background(
                        accentIcon ? mobileTheme.accentSoft : mobileTheme.input,
                        in: RoundedRectangle(cornerRadius: mobileTheme.corner(11), style: .continuous)
                    )
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(label.title)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(mobileTheme.foreground)
                        if let badge = label.badge {
                            Text(badge)
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(mobileTheme.action)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(mobileTheme.accentSoft, in: Capsule())
                        }
                    }
                    Text(subtitle)
                        .mobileTextStyle(.caption)
                        .foregroundStyle(mobileTheme.secondary)
                        .lineLimit(1)
                }
                Spacer(minLength: 4)
                Image(systemName: "chevron.right")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.tertiary)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 13)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

private struct GatewayProfileDetailView: View {
    let profile: GatewayProfile
    let isActive: Bool
    let isP2pActive: Bool
    let probe: GatewayProbeState?
    let pathSnapshot: XopcLinkPathSnapshot?
    let isReprobingNetwork: Bool
    let routes: [GatewayConnectionRoute]
    let onProbe: () -> Void
    let onReprobeNetwork: () -> Void
    let onSelectRoute: (URL) async throws -> Void
    let onRename: () -> Void
    var onRemove: (() -> Void)?
    @Environment(\.locale) private var locale
    @State private var switchingRoute: URL?
    @State private var routeSwitchFailed = false

    private var isChinese: Bool {
        locale.identifier.hasPrefix("zh")
    }

    var body: some View {
        List {
            Section("Gateway") {
                LabeledContent("名称", value: profile.name)
                LabeledContent("地址", value: profile.baseURL.absoluteString)
                LabeledContent("服务端版本", value: probe?.version ?? "—")
                LabeledContent("使用状态") {
                    Text(isActive
                        ? LocalizedStringResource("当前使用")
                        : LocalizedStringResource("未使用"))
                }
                Button("重命名", systemImage: "pencil", action: onRename)
            }
            Section("连接") {
                ProbeLabel(state: probe)
                if isP2pActive, let pathSnapshot {
                    LabeledContent(isChinese ? "当前路径" : "Live Path") {
                        P2pPathBadge(snapshot: pathSnapshot)
                    }
                }
                if let checkedAt = probe?.checkedAt {
                    LabeledContent("上次检查") {
                        Text(checkedAt, format: .dateTime.month().day().hour().minute().second())
                    }
                }
                Button("重新探测", systemImage: "arrow.clockwise", action: onProbe)
                    .disabled(switchingRoute != nil)
                if isP2pActive {
                    Button(action: onReprobeNetwork) {
                        HStack(spacing: 8) {
                            if isReprobingNetwork {
                                ProgressView().controlSize(.mini)
                            } else {
                                Image(systemName: "antenna.radiowaves.left.and.right")
                            }
                            Text(isChinese ? "重新探测网络" : "Re-probe network")
                        }
                    }
                    .disabled(switchingRoute != nil || isReprobingNetwork)
                }
            }
            if isActive, routes.count > 1 {
                Section("连接线路") {
                    ForEach(routes) { route in
                        Button {
                            switchingRoute = route.url
                            routeSwitchFailed = false
                        } label: {
                            HStack {
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(routeLabel(route)).foregroundStyle(.primary)
                                    Text(route.url.absoluteString).mobileTextStyle(.caption).foregroundStyle(.secondary)
                                }
                                Spacer()
                                if switchingRoute == route.url {
                                    ProgressView()
                                } else if route.url == profile.baseURL {
                                    Label("当前线路", systemImage: "checkmark").mobileTextStyle(.caption)
                                }
                            }
                        }
                        .disabled(switchingRoute != nil || route.url == profile.baseURL)
                    }
                    if routeSwitchFailed {
                        Text("无法连接所选线路，仍使用当前线路。").mobileTextStyle(.caption).foregroundStyle(.red)
                    }
                }
            }
            if let onRemove {
                Section {
                    Button(role: .destructive, action: onRemove) {
                        Label("移除此主机", systemImage: "trash")
                    }
                }
            }
            Section {
                Label("连接凭据保存在系统钥匙串中，不会在页面显示。", systemImage: "lock.shield")
                    .mobileTextStyle(.footnote)
                    .foregroundStyle(.secondary)
            }
        }
        .mobilePageTitle(Text("Gateway 详情"))
        .navigationBarTitleDisplayMode(.inline)
        .task(id: switchingRoute) {
            guard let target = switchingRoute else { return }
            defer { switchingRoute = nil }
            do { try await onSelectRoute(target) } catch { routeSwitchFailed = !Task.isCancelled }
        }
    }

    private func routeLabel(_ route: GatewayConnectionRoute) -> LocalizedStringResource {
        switch route.kind {
        case "p2p": "XOPC Link"
        case "tailscale": "Tailscale"
        case "xopc-secure-link": "公网隧道（FRP）"
        case "custom-https": "自定义 HTTPS"
        default: route.url.host?.hasSuffix(".ts.net") == true ? "Tailscale" : "HTTPS"
        }
    }
}

private struct P2pPathBadge: View {
    let snapshot: XopcLinkPathSnapshot
    @Environment(\.locale) private var locale

    private var isChinese: Bool {
        locale.identifier.hasPrefix("zh")
    }

    private var label: String {
        let base: String = switch snapshot.selectedKind {
        case .directLan: isChinese ? "局域网直连" : "LAN Direct"
        case .directIpv6: isChinese ? "IPv6 直连" : "IPv6 Direct"
        case .directIpv4: isChinese ? "P2P 直连" : "P2P Direct"
        case .relay: isChinese ? "加密中继" : "Encrypted Relay"
        case .unknown: isChinese ? "P2P 连接" : "P2P Link"
        }
        if let rttMs = snapshot.rttMs {
            return "\(base) · \(rttMs) ms"
        }
        return base
    }

    private var iconName: String {
        switch snapshot.selectedKind {
        case .directLan: "wifi"
        case .directIpv6: "bolt.fill"
        case .directIpv4: "point.3.connected.trianglepath.dotted"
        case .relay: "lock.shield.fill"
        case .unknown: "network"
        }
    }

    private var tint: Color {
        switch snapshot.selectedKind {
        case .directLan, .directIpv6: .green
        case .directIpv4: .blue
        case .relay: .orange
        case .unknown: .secondary
        }
    }

    var body: some View {
        Label(label, systemImage: iconName)
            .font(.caption2.weight(.medium))
            .foregroundStyle(tint)
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background(tint.opacity(0.12), in: .capsule)
    }
}

private struct ProbeLabel: View {
    let state: GatewayProbeState?

    var body: some View {
        switch state {
        case .none, .some(.checking): Label("探测中", systemImage: "circle.dotted").foregroundStyle(.secondary)
        case let .some(.online(milliseconds, _, _)):
            Label("在线 · \(milliseconds) ms", systemImage: "checkmark.circle.fill").foregroundStyle(.green)
        case let .some(.warning(milliseconds, _, _)):
            Label("高延迟 · \(milliseconds) ms", systemImage: "exclamationmark.triangle.fill").foregroundStyle(.orange)
        case let .some(.offline(message, _)):
            Label("离线", systemImage: "xmark.circle.fill").foregroundStyle(.red).accessibilityHint(message)
        }
    }
}

struct GatewayProfileEditor: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let onPair: (String, @escaping @MainActor (String) -> Void) async throws -> Void
    let canCancel: Bool
    let onOpenSettings: (() -> Void)?
    let hasCloudAccount: Bool
    let initialMode: GatewayPairingLaunchMode
    let autoResumePendingLink: Bool

    @State private var link = ""
    @State private var showingScanner = false
    @State private var showingManualEntry = false
    @State private var showingHelp = false
    @State private var isPairing = false
    @State private var confirmationCode = ""
    @State private var errorMessage: String?
    @State private var pairingTask: Task<Void, Never>?
    @State private var didApplyInitialMode = false
    @FocusState private var linkFocused: Bool

    init(
        onPair: @escaping (String, @escaping @MainActor (String) -> Void) async throws -> Void,
        canCancel: Bool = true,
        onOpenSettings: (() -> Void)? = nil,
        hasCloudAccount: Bool = false,
        initialMode: GatewayPairingLaunchMode = .standard,
        autoResumePendingLink: Bool = false
    ) {
        self.onPair = onPair
        self.canCancel = canCancel
        self.onOpenSettings = onOpenSettings
        self.hasCloudAccount = hasCloudAccount
        self.initialMode = initialMode
        self.autoResumePendingLink = autoResumePendingLink
    }

    private var isSecondaryHeader: Bool {
        showingManualEntry || showingHelp || canCancel
    }

    private var trimmedLink: String {
        link.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var headingText: String {
        if isPairing {
            return localized(confirmationCode.isEmpty ? "pair_connecting" : "pair_waiting")
        }
        if showingHelp {
            return localized("pair_help_title")
        }
        if showingManualEntry {
            return localized("pair_manual_title")
        }
        return localized("pair_title")
    }

    private var subtitleText: String {
        if isPairing {
            return localized(confirmationCode.isEmpty ? "pair_connecting_hint" : "pair_approve_hint")
        }
        if showingHelp {
            return localized("pair_help_steps")
        }
        if showingManualEntry {
            return localized("pair_manual_hint")
        }
        return localized("pair_hint")
    }

    private func localized(_ key: String) -> String {
        AppLocalization.string(key, locale: locale)
    }

    var body: some View {
        VStack(spacing: 0) {
            GatewayPairingHeader(
                isSecondaryHeader: isSecondaryHeader,
                canCancel: canCancel,
                showingSecondaryPage: showingManualEntry || showingHelp,
                disabled: isPairing || showingScanner,
                onBack: handleBack,
                onOpenSettings: onOpenSettings.map { action in { linkFocused = false; action() } }
            )
            GeometryReader { proxy in
                ScrollView {
                    VStack(spacing: 0) {
                        pairingIntro
                        Spacer(minLength: 32)
                        GatewayPairingActions(
                            isPairing: isPairing,
                            hasConfirmationCode: !confirmationCode.isEmpty,
                            showingHelp: showingHelp,
                            showingManualEntry: showingManualEntry,
                            showingScanner: showingScanner,
                            canSubmitManual: !trimmedLink.isEmpty,
                            onCancelPairing: cancelPairing,
                            onReadyFromHelp: closeSecondary,
                            onSubmitManual: { linkFocused = false; connect() },
                            onScan: {
                                errorMessage = nil
                                linkFocused = false
                                showingScanner = true
                            },
                            onOpenManual: {
                                MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) {
                                    errorMessage = nil
                                    showingManualEntry = true
                                }
                            },
                            onOpenHelp: {
                                MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) {
                                    errorMessage = nil
                                    showingHelp = true
                                }
                            }
                        )
                    }
                    .padding(.horizontal, 24)
                    .frame(maxWidth: .infinity, minHeight: proxy.size.height, alignment: .top)
                }
                .scrollIndicators(.hidden)
                .scrollDismissesKeyboard(.interactively)
            }
        }
        .background(mobileTheme.canvas.ignoresSafeArea())
        .interactiveDismissDisabled(isPairing)
        .onDisappear { pairingTask?.cancel() }
        .task {
            if !didApplyInitialMode {
                didApplyInitialMode = true
                switch initialMode {
                case .standard:
                    break
                case .scanQR:
                    showingScanner = true
                case .pasteLink:
                    showingManualEntry = true
                }
            }
            if !canCancel || autoResumePendingLink, let pending = GatewayPairingService.shared.pendingLink() {
                link = pending
                connect()
            }
        }
        .fullScreenCover(isPresented: $showingScanner) {
            GatewayQRScannerSheet(
                onScan: { value in
                    showingScanner = false
                    link = value
                    connect()
                },
                onCancel: { showingScanner = false }
            )
        }
    }
}

private extension GatewayProfileEditor {
    private var pairingIntro: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text(headingText)
                .font(.largeTitle.bold())
                .foregroundStyle(mobileTheme.foreground)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityIdentifier("gateway-pairing-title")
            Text(subtitleText)
                .font(.body)
                .lineSpacing(6)
                .foregroundStyle(mobileTheme.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)

            if hasCloudAccount, !isPairing, !showingManualEntry, !showingHelp {
                HStack(alignment: .top, spacing: 10) {
                    Image(systemName: "info.circle")
                        .font(.subheadline)
                        .foregroundStyle(mobileTheme.action)
                    Text(localized("pair_cloud_companion_callout"))
                        .mobileTextStyle(.caption)
                        .foregroundStyle(mobileTheme.action)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(13)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(mobileTheme.accentSoft, in: RoundedRectangle(cornerRadius: mobileTheme.corner(14), style: .continuous))
            }

            if !confirmationCode.isEmpty {
                VStack(spacing: 12) {
                    Text(confirmationCode)
                        .font(.largeTitle.weight(.medium))
                        .fontDesign(.rounded)
                        .tracking(6)
                        .foregroundStyle(mobileTheme.foreground)
                        .accessibilityIdentifier("gateway-pairing-confirmation-code")
                    Text(localized("pair_compare"))
                        .mobileTextStyle(.footnote)
                        .foregroundStyle(mobileTheme.secondary)
                        .multilineTextAlignment(.center)
                }
                .frame(maxWidth: .infinity)
                .padding(24)
                .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(20)))
                .padding(.top, 16)
            }

            if showingManualEntry, !isPairing {
                TextField(localized("pair_link_placeholder"), text: $link, axis: .vertical)
                    .lineLimit(4 ... 6)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .focused($linkFocused)
                    .padding(16)
                    .frame(minHeight: 112, alignment: .topLeading)
                    .background(mobileTheme.input, in: .rect(cornerRadius: mobileTheme.corner(16)))
                    .foregroundStyle(mobileTheme.foreground)
                    .contentShape(.rect(cornerRadius: mobileTheme.corner(16)))
                    .onTapGesture { linkFocused = true }
                    .accessibilityIdentifier("gateway-pairing-link")
                    .onChange(of: link) { _, _ in
                        if errorMessage != nil {
                            errorMessage = nil
                        }
                    }
            }

            if let errorMessage {
                Text(errorMessage)
                    .mobileTextStyle(.secondary)
                    .foregroundStyle(mobileTheme.danger)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.top, 8)
                    .accessibilityIdentifier("gateway-pairing-error")
            }
        }
        .padding(.top, 40)
        .padding(.bottom, 32)
    }

    private func handleBack() {
        guard !isPairing, !showingScanner else { return }
        if showingManualEntry, initialMode == .pasteLink, canCancel {
            cancelPairing()
        } else if showingManualEntry || showingHelp {
            closeSecondary()
        } else if canCancel {
            cancelPairing()
        }
    }

    private func closeSecondary() {
        linkFocused = false
        MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) {
            showingManualEntry = false
            showingHelp = false
            errorMessage = nil
        }
    }

    private func cancelPairing() {
        linkFocused = false
        pairingTask?.cancel()
        pairingTask = nil
        isPairing = false
        confirmationCode = ""
        errorMessage = nil
        Task { try? await GatewayPairingService.shared.cancelPending() }
        if canCancel {
            dismiss()
        }
    }

    private func connect() {
        guard !isPairing else { return }
        isPairing = true
        errorMessage = nil
        confirmationCode = ""
        let targetLink = link
        pairingTask = Task {
            do {
                try await onPair(targetLink) { confirmationCode = $0 }
                try Task.checkCancellation()
                dismiss()
            } catch is CancellationError {
            } catch let pairingError as GatewayPairingError {
                errorMessage = pairingError.localizedDescription
            } catch {
                errorMessage = localized("pair_error_retry")
            }
            isPairing = false
            confirmationCode = ""
            pairingTask = nil
        }
    }
}

private struct GatewayPairingHeader: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    let isSecondaryHeader: Bool
    let canCancel: Bool
    let showingSecondaryPage: Bool
    let disabled: Bool
    let onBack: () -> Void
    let onOpenSettings: (() -> Void)?

    var body: some View {
        HStack(spacing: 10) {
            if isSecondaryHeader {
                Button(action: onBack) {
                    Image(systemName: "chevron.backward")
                        .font(.body.weight(.medium))
                        .foregroundStyle(mobileTheme.foreground)
                        .frame(width: 44, height: 44)
                        .background(mobileTheme.panel, in: Circle())
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .disabled(disabled)
                .opacity(disabled ? MobileDesignTokens.disabledOpacity : 1)
                .accessibilityIdentifier("gateway-pairing-back")
                .accessibilityLabel(AppLocalization.string(showingSecondaryPage ? "返回" : "取消", locale: locale))
            } else {
                Image("LaunchLogo")
                    .resizable()
                    .scaledToFit()
                    .frame(width: 32, height: 32)
                    .accessibilityHidden(true)
                Text("xopc")
                    .font(.title2.weight(.medium))
                    .foregroundStyle(mobileTheme.foreground)
            }
            Spacer(minLength: 0)
            if !canCancel, let onOpenSettings {
                Button(action: onOpenSettings) {
                    Image("SettingsSliders")
                        .renderingMode(.template)
                        .resizable()
                        .scaledToFit()
                        .frame(width: 22, height: 22)
                        .foregroundStyle(mobileTheme.secondary)
                        .frame(width: 44, height: 44)
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .disabled(disabled)
                .opacity(disabled ? MobileDesignTokens.disabledOpacity : 1)
                .accessibilityIdentifier("gateway-pairing-settings")
                .accessibilityLabel(AppLocalization.string("设置", locale: locale))
            }
        }
        .frame(height: 56)
        .padding(.leading, 24)
        .padding(.trailing, 16)
    }
}

private struct GatewayPairingActions: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    let isPairing: Bool
    let hasConfirmationCode: Bool
    let showingHelp: Bool
    let showingManualEntry: Bool
    let showingScanner: Bool
    let canSubmitManual: Bool
    let onCancelPairing: () -> Void
    let onReadyFromHelp: () -> Void
    let onSubmitManual: () -> Void
    let onScan: () -> Void
    let onOpenManual: () -> Void
    let onOpenHelp: () -> Void

    private func localized(_ key: String) -> String {
        AppLocalization.string(key, locale: locale)
    }

    var body: some View {
        VStack(spacing: 8) {
            if isPairing {
                if !hasConfirmationCode {
                    ProgressView()
                        .tint(mobileTheme.action)
                        .padding(.bottom, 8)
                        .accessibilityIdentifier("gateway-pairing-progress")
                }
                Button(action: onCancelPairing) {
                    Text(localized("取消"))
                        .font(.body.weight(.medium))
                        .foregroundStyle(mobileTheme.secondary)
                        .frame(maxWidth: .infinity)
                        .frame(height: 48)
                        .background(mobileTheme.input, in: .rect(cornerRadius: mobileTheme.corner(16)))
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("gateway-pairing-cancel")
            } else if showingHelp {
                Button(action: onReadyFromHelp) {
                    Text(localized("pair_ready"))
                        .font(.body.weight(.medium))
                        .foregroundStyle(mobileTheme.onAction)
                        .frame(maxWidth: .infinity)
                        .frame(height: 52)
                        .background(mobileTheme.action, in: .rect(cornerRadius: mobileTheme.corner(16)))
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("gateway-pairing-ready")
            } else if showingManualEntry {
                Button(action: onSubmitManual) {
                    Text(localized("pair_connect"))
                        .font(.body.weight(.medium))
                        .foregroundStyle(mobileTheme.onAction)
                        .frame(maxWidth: .infinity)
                        .frame(height: 52)
                        .background(mobileTheme.action, in: .rect(cornerRadius: mobileTheme.corner(16)))
                        .opacity(canSubmitManual ? 1 : MobileDesignTokens.disabledOpacity)
                }
                .buttonStyle(.plain)
                .disabled(!canSubmitManual)
                .accessibilityIdentifier("gateway-pairing-submit")
            } else {
                Button(action: onScan) {
                    HStack(spacing: 10) {
                        Image(systemName: "qrcode.viewfinder")
                            .font(.title3.weight(.medium))
                        Text(localized("pair_scan"))
                            .font(.body.weight(.medium))
                    }
                    .foregroundStyle(mobileTheme.onAction)
                    .frame(maxWidth: .infinity)
                    .frame(height: 52)
                    .background(mobileTheme.action, in: .rect(cornerRadius: mobileTheme.corner(16)))
                }
                .buttonStyle(.plain)
                .disabled(showingScanner)
                .accessibilityIdentifier("gateway-pairing-scan")

                Button(action: onOpenManual) {
                    Text(localized("pair_manual"))
                        .font(.body)
                        .foregroundStyle(mobileTheme.secondary)
                        .frame(maxWidth: .infinity)
                        .frame(height: 48)
                }
                .buttonStyle(.plain)
                .disabled(showingScanner)
                .accessibilityIdentifier("gateway-pairing-manual")

                Button(action: onOpenHelp) {
                    Text(localized("pair_help"))
                        .mobileTextStyle(.secondary)
                        .foregroundStyle(mobileTheme.tertiary)
                        .frame(maxWidth: .infinity)
                        .frame(height: 44)
                }
                .buttonStyle(.plain)
                .disabled(showingScanner)
                .accessibilityIdentifier("gateway-pairing-help")
            }

            Text(localized("pair_requirement"))
                .mobileTextStyle(.caption)
                .foregroundStyle(mobileTheme.tertiary)
                .multilineTextAlignment(.center)
                .frame(maxWidth: .infinity)
                .padding(.top, 20)
        }
        .padding(.bottom, 24)
    }
}

private enum GatewayScannerCameraState {
    case loading
    case ready
    case unavailable
    case denied
}

private struct GatewayQRScannerSheet: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    let onScan: (String) -> Void
    let onCancel: () -> Void

    @State private var showingFileImporter = false
    @State private var selectedPhotoItem: PhotosPickerItem?
    @State private var isDecodingImage = false
    @State private var imageError: String?
    @State private var cameraState: GatewayScannerCameraState = .loading

    private func localized(_ key: String) -> String {
        AppLocalization.string(key, locale: locale)
    }

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()

            GatewayQRScanner(
                onScan: { value in
                    guard !isDecodingImage else { return }
                    onScan(value)
                },
                onCameraStateChange: { state in
                    cameraState = state
                }
            )
            .ignoresSafeArea()

            if cameraState == .ready {
                RoundedRectangle(cornerRadius: mobileTheme.corner(24))
                    .stroke(mobileTheme.action, lineWidth: 3)
                    .frame(width: 260, height: 260)
                    .allowsHitTesting(false)
            } else if cameraState == .unavailable || cameraState == .denied {
                Text(localized(
                    cameraState == .unavailable
                        ? "当前设备没有可用相机，可从下方选择本地图片或相册扫描二维码。"
                        : "请允许相机访问，或从下方选择本地图片或相册扫描二维码。"
                ))
                .font(.body)
                .foregroundStyle(.white.opacity(0.9))
                .multilineTextAlignment(.center)
                .padding(.horizontal, 32)
            }

            VStack(spacing: 0) {
                HStack(alignment: .top, spacing: 12) {
                    Button(action: onCancel) {
                        Image(systemName: "xmark")
                            .font(.body.weight(.medium))
                            .foregroundStyle(.white)
                            .frame(width: 40, height: 40)
                            .background(.black.opacity(0.48), in: Circle())
                            .contentShape(Circle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("gateway-scanner-close")
                    .accessibilityLabel(localized("取消"))

                    VStack(alignment: .leading, spacing: 4) {
                        Text(localized("pair_scan"))
                            .font(.headline)
                            .foregroundStyle(.white)
                        Text(localized("pair_scanner_hint"))
                            .mobileTextStyle(.footnote)
                            .foregroundStyle(.white.opacity(0.82))
                    }
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 20)
                .padding(.top, 12)
                .padding(.bottom, 16)
                .background(
                    LinearGradient(
                        colors: [.black.opacity(0.64), .black.opacity(0)],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                    .ignoresSafeArea(edges: .top)
                )

                Spacer()

                VStack(spacing: 12) {
                    if isDecodingImage {
                        HStack(spacing: 10) {
                            ProgressView()
                                .tint(.white)
                            Text(localized("正在识别图片中的二维码…"))
                                .font(.footnote)
                                .foregroundStyle(.white)
                        }
                        .padding(.horizontal, 16)
                        .padding(.vertical, 10)
                        .background(.black.opacity(0.78), in: Capsule())
                        .accessibilityIdentifier("gateway-scanner-image-decoding")
                    } else if let imageError {
                        Text(imageError)
                            .font(.footnote)
                            .foregroundStyle(.white)
                            .multilineTextAlignment(.center)
                            .padding(.horizontal, 16)
                            .padding(.vertical, 10)
                            .background(Color.red.opacity(0.86), in: RoundedRectangle(cornerRadius: 14))
                            .padding(.horizontal, 20)
                            .accessibilityIdentifier("gateway-scanner-image-error")
                    }

                    HStack(spacing: 40) {
                        PhotosPicker(selection: $selectedPhotoItem, matching: .images) {
                            GatewayScannerCircleAction(title: "相册", systemImage: "photo")
                        }
                        .disabled(isDecodingImage)
                        .opacity(isDecodingImage ? 0.5 : 1)
                        .accessibilityIdentifier("gateway-scanner-pick-photo")

                        Button {
                            imageError = nil
                            showingFileImporter = true
                        } label: {
                            GatewayScannerCircleAction(title: "本地文件", systemImage: "doc")
                        }
                        .buttonStyle(.plain)
                        .disabled(isDecodingImage)
                        .opacity(isDecodingImage ? 0.5 : 1)
                        .accessibilityIdentifier("gateway-scanner-pick-file")
                    }
                    .padding(.bottom, 28)
                }
            }
        }
        .preferredColorScheme(.dark)
        .fileImporter(
            isPresented: $showingFileImporter,
            allowedContentTypes: [.image]
        ) { result in
            switch result {
            case let .success(url):
                decodeImage {
                    GatewayQRImageDecoder.decode(
                        fileURL: url,
                        prefer: GatewayQRImageDecoder.isValidPairingInvitation
                    )
                }
            case .failure:
                imageError = localized("无法读取所选图片，请重新选择或使用相机扫码。")
            }
        }
        .onChange(of: selectedPhotoItem) { _, item in
            guard let item else { return }
            selectedPhotoItem = nil
            decodePhotoItem(item)
        }
    }

    private func decodePhotoItem(_ item: PhotosPickerItem) {
        guard !isDecodingImage else { return }
        isDecodingImage = true
        imageError = nil
        Task {
            let data = try? await item.loadTransferable(type: Data.self)
            let decoded: String? = if let data {
                await Task.detached(priority: .userInitiated) {
                    GatewayQRImageDecoder.decode(
                        imageData: data,
                        prefer: GatewayQRImageDecoder.isValidPairingInvitation
                    )
                }.value
            } else {
                nil
            }
            isDecodingImage = false
            handleDecoded(decoded)
        }
    }

    private func decodeImage(_ decode: @escaping @Sendable () -> String?) {
        guard !isDecodingImage else { return }
        isDecodingImage = true
        imageError = nil
        Task {
            let decoded = await Task.detached(priority: .userInitiated) {
                decode()
            }.value
            isDecodingImage = false
            handleDecoded(decoded)
        }
    }

    private func handleDecoded(_ decoded: String?) {
        guard let decoded, !decoded.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            imageError = localized("未在所选图片中识别到二维码，请重新选择或使用相机扫码。")
            return
        }
        onScan(decoded)
    }
}

private struct GatewayScannerCircleAction: View {
    let title: LocalizedStringKey
    let systemImage: String

    var body: some View {
        VStack(spacing: 6) {
            Image(systemName: systemImage)
                .font(.title3.weight(.medium))
                .foregroundStyle(.white)
                .frame(width: 48, height: 48)
                .background(.black.opacity(0.48), in: Circle())
            Text(title)
                .font(.caption)
                .foregroundStyle(.white.opacity(0.9))
        }
    }
}

private struct GatewayQRScanner: UIViewControllerRepresentable {
    let onScan: (String) -> Void
    let onCameraStateChange: (GatewayScannerCameraState) -> Void

    func makeUIViewController(context _: Context) -> ScannerController {
        let controller = ScannerController()
        controller.onScan = onScan
        controller.onCameraStateChange = onCameraStateChange
        return controller
    }

    func updateUIViewController(_: ScannerController, context _: Context) {}

    final class ScannerController: UIViewController, @preconcurrency AVCaptureMetadataOutputObjectsDelegate {
        var onScan: ((String) -> Void)?
        var onCameraStateChange: ((GatewayScannerCameraState) -> Void)?
        private nonisolated(unsafe) let session = AVCaptureSession()
        private var didScan = false

        override func viewDidLoad() {
            super.viewDidLoad()
            view.backgroundColor = .black
            Task { @MainActor in
                let permission = await AVCaptureDevice.requestAccess(for: .video)
                guard permission else {
                    onCameraStateChange?(.denied)
                    return
                }
                guard let camera = AVCaptureDevice.default(for: .video),
                      let input = try? AVCaptureDeviceInput(device: camera),
                      session.canAddInput(input)
                else {
                    onCameraStateChange?(.unavailable)
                    return
                }
                session.addInput(input)
                let output = AVCaptureMetadataOutput()
                guard session.canAddOutput(output) else {
                    onCameraStateChange?(.unavailable)
                    return
                }
                session.addOutput(output)
                output.setMetadataObjectsDelegate(self, queue: .main)
                output.metadataObjectTypes = [.qr]
                let preview = AVCaptureVideoPreviewLayer(session: session)
                preview.videoGravity = .resizeAspectFill
                preview.frame = view.bounds
                view.layer.addSublayer(preview)
                onCameraStateChange?(.ready)
                DispatchQueue.global(qos: .userInitiated).async { self.session.startRunning() }
            }
        }

        override func viewDidLayoutSubviews() {
            super.viewDidLayoutSubviews()
            (view.layer.sublayers?.first as? AVCaptureVideoPreviewLayer)?.frame = view.bounds
        }

        override func viewWillDisappear(_ animated: Bool) {
            super.viewWillDisappear(animated)
            DispatchQueue.global(qos: .userInitiated).async { self.session.stopRunning() }
        }

        func metadataOutput(
            _: AVCaptureMetadataOutput, didOutput metadataObjects: [AVMetadataObject], from _: AVCaptureConnection
        ) {
            guard !didScan,
                  let value = (metadataObjects.first as? AVMetadataMachineReadableCodeObject)?.stringValue
            else { return }
            didScan = true
            onScan?(value)
        }
    }
}
