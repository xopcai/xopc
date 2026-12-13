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
    var onPathSnapshot: (String) async -> XopcLinkPathSnapshot? = {
        await GatewayPairingService.shared.peerPathSnapshot(for: $0)
    }

    var onReprobeNetwork: () async -> Void = {
        await GatewayPairingService.shared.notifyNetworkChanged()
    }

    @Environment(\.dismiss) private var dismiss
    @State private var probeStates: [String: GatewayProbeState] = [:]
    @State private var probeRequests: [String: UUID] = [:]
    @State private var pathSnapshots: [String: XopcLinkPathSnapshot] = [:]
    @State private var reprobingProfiles: Set<String> = []
    @State private var editing = false
    @State private var activationProfile: GatewayProfile?
    @State private var deleteProfile: GatewayProfile?
    @State private var detailProfile: GatewayProfile?
    @State private var renameProfile: GatewayProfile?
    @State private var renameText = ""

    var body: some View {
        NavigationStack {
            List {
                Section {
                    if profiles.isEmpty {
                        ContentUnavailableView {
                            Label("还没有连接 Gateway", systemImage: "network")
                        } description: {
                            Text("在电脑上生成连接二维码后，点右上角添加。")
                        }
                    } else {
                        ForEach(profiles) { profile in
                            GatewayProfileRow(
                                profile: profile,
                                isActive: profile.id == activeProfileID,
                                isP2pActive: isActiveP2pProfile(profile),
                                probe: probeStates[profile.id],
                                pathSnapshot: pathSnapshots[profile.id],
                                isReprobingNetwork: reprobingProfiles.contains(profile.id),
                                onProbe: { Task { _ = await probe(profile) } },
                                onReprobeNetwork: { Task { await reprobeNetwork(for: profile) } },
                                onActivate: {
                                    guard activationProfile == nil else { return }
                                    activationProfile = profile
                                },
                                onRename: {
                                    renameText = profile.name
                                    renameProfile = profile
                                },
                                onDetails: { detailProfile = profile },
                                onRemove: { deleteProfile = profile }
                            )
                        }
                    }
                }
                if let storageError {
                    Section { Label(storageError, systemImage: "exclamationmark.triangle").foregroundStyle(.red) }
                }
            }
            .mobilePageTitle(Text("Gateway 管理"))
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
                    }
                )
            }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button { dismiss() } label: { MobileHeaderTextPill(title: "完成") }
                        .buttonStyle(.plain)
                }
                .mobileTransparentToolbarItem()
                ToolbarItem(placement: .topBarTrailing) {
                    MobileHeaderIconButton("添加", systemImage: "plus", tone: .accent) { editing = true }
                }
                .mobileTransparentToolbarItem()
            }
            .sheet(isPresented: $editing) {
                GatewayProfileEditor(onPair: onPair)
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
                if await probe(profile), !Task.isCancelled, onActivate(profile.id) {
                    dismiss()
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

    private func isActiveP2pProfile(_ profile: GatewayProfile) -> Bool {
        guard profile.id == activeProfileID else { return false }
        if profile.baseURL.scheme == "xopc-p2p" {
            return true
        }
        return onRoutes(profile.id).first(where: { $0.url == profile.baseURL })?.kind == "p2p"
    }

    @MainActor private func refreshPathSnapshot(for profile: GatewayProfile) async {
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

    @MainActor private func reprobeNetwork(for profile: GatewayProfile) async {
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

    @MainActor private func probeAll() async {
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

    @MainActor private func probe(_ profile: GatewayProfile) async -> Bool {
        let request = UUID()
        probeRequests[profile.id] = request
        probeStates[profile.id] = .checking
        let started = ContinuousClock.now
        do {
            let configuration = try await onRefresh(profile.id)
            try Task.checkCancellation()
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

private struct GatewayProfileRow: View {
    let profile: GatewayProfile
    let isActive: Bool
    let isP2pActive: Bool
    let probe: GatewayProbeState?
    let pathSnapshot: XopcLinkPathSnapshot?
    let isReprobingNetwork: Bool
    let onProbe: () -> Void
    let onReprobeNetwork: () -> Void
    let onActivate: () -> Void
    let onRename: () -> Void
    let onDetails: () -> Void
    let onRemove: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.locale) private var locale
    @State private var expanded = false

    private var isChinese: Bool {
        locale.identifier.hasPrefix("zh")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Button {
                MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) { expanded.toggle() }
            } label: {
                HStack(spacing: 12) {
                    Image(systemName: "link")
                        .mobileTextStyle(.sectionTitle)
                        .foregroundStyle(.tint)
                        .frame(width: 44, height: 44)
                        .background(.blue.opacity(0.1), in: .rect(cornerRadius: 14))
                    VStack(alignment: .leading, spacing: 4) {
                        Text(profile.name).mobileTextStyle(.rowTitle).foregroundStyle(.primary)
                        Text(profile.baseURL.host ?? profile.baseURL.absoluteString)
                            .mobileTextStyle(.caption).foregroundStyle(.secondary).lineLimit(1)
                        HStack(spacing: 4) {
                            Text("服务端版本")
                            Text(verbatim: probe?.version ?? "—")
                        }
                        .mobileTextStyle(.caption).foregroundStyle(.secondary).lineLimit(1)
                    }
                    Spacer(minLength: 6)
                    if isActive {
                        Text("当前")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.tint)
                    }
                    Image(systemName: expanded ? "chevron.up" : "chevron.down")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.tertiary)
                }
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("gateway-profile-\(profile.id)")
            HStack {
                ProbeLabel(state: probe)
                Spacer()
                Button("探测", action: onProbe)
            }
            .mobileTextStyle(.caption)
            if isP2pActive {
                HStack(spacing: 8) {
                    if let pathSnapshot {
                        P2pPathBadge(snapshot: pathSnapshot)
                    }
                    Spacer()
                    Button(action: onReprobeNetwork) {
                        HStack(spacing: 4) {
                            if isReprobingNetwork {
                                ProgressView().controlSize(.mini)
                            } else {
                                Image(systemName: "antenna.radiowaves.left.and.right")
                            }
                            Text(isChinese ? "重新探测网络" : "Re-probe network")
                        }
                    }
                    .disabled(isReprobingNetwork)
                }
                .mobileTextStyle(.caption)
            }
            if expanded {
                Divider()
                Text(profile.baseURL.absoluteString)
                    .mobileTextStyle(.caption)
                    .foregroundStyle(.secondary)
                    .textSelection(.enabled)
                HStack(spacing: 12) {
                    Button("详情", action: onDetails)
                    Button("重命名", action: onRename)
                    Spacer()
                    Button("移除", role: .destructive, action: onRemove)
                }
                .mobileTextStyle(.secondary)
                if !isActive {
                    Button("切换", action: onActivate)
                        .mobileTextStyle(.secondary)
                        .disabled(probe?.isOnline != true)
                }
            }
        }
        .padding(.vertical, 8)
        .buttonStyle(.borderless)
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
    let onPair: (String, @escaping @MainActor (String) -> Void) async throws -> Void
    let canCancel: Bool
    let onManage: (() -> Void)?

    @Environment(\.dismiss) private var dismiss
    @State private var link = ""
    @State private var showingScanner = false
    @State private var showingManualEntry = false
    @State private var showingPairingFileImporter = false
    @State private var showingPairingPhotoPicker = false
    @State private var pairingPhotoItem: PhotosPickerItem?
    @State private var isDecodingPairingImage = false
    @State private var isPairing = false
    @State private var confirmationCode = ""
    @State private var errorMessage: String?
    @State private var pairingTask: Task<Void, Never>?

    init(
        onPair: @escaping (String, @escaping @MainActor (String) -> Void) async throws -> Void,
        canCancel: Bool = true,
        onManage: (() -> Void)? = nil
    ) {
        self.onPair = onPair
        self.canCancel = canCancel
        self.onManage = onManage
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 22) {
                    Text(isPairing ? "等待电脑确认" : "连接你的 Gateway")
                        .font(.largeTitle.bold())
                    Text(isPairing
                        ? "请在电脑上核对并批准这台 iPhone 的连接请求。"
                        : "在电脑的 xopc 中打开设备配对，扫描二维码即可连接。")
                        .foregroundStyle(.secondary)

                    if !confirmationCode.isEmpty {
                        VStack(spacing: 10) {
                            Text(confirmationCode)
                                .font(.largeTitle.weight(.semibold))
                                .fontDesign(.rounded)
                                .tracking(5)
                            Text("确认电脑上显示相同的核对码后批准连接。")
                                .mobileTextStyle(.footnote)
                                .foregroundStyle(.secondary)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(24)
                        .background(Color.secondary.opacity(0.1), in: .rect(cornerRadius: 18))
                    }

                    if let errorMessage {
                        Label(errorMessage, systemImage: "exclamationmark.triangle.fill")
                            .mobileTextStyle(.footnote)
                            .foregroundStyle(.red)
                            .accessibilityIdentifier("gateway-pairing-error")
                    }

                    if isPairing {
                        ProgressView("正在等待批准…")
                            .frame(maxWidth: .infinity)
                    } else if showingManualEntry {
                        TextField("粘贴电脑生成的连接链接", text: $link, axis: .vertical)
                            .lineLimit(3 ... 5)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .padding(14)
                            .background(Color.secondary.opacity(0.1), in: .rect(cornerRadius: 14))
                            .accessibilityIdentifier("gateway-pairing-link")
                        Button("连接 Gateway") { connect() }
                            .accessibilityIdentifier("gateway-pairing-submit")
                            .buttonStyle(.borderedProminent)
                            .frame(maxWidth: .infinity)
                            .disabled(link.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        Button("返回扫码") { showingManualEntry = false }
                            .frame(maxWidth: .infinity)
                    } else {
                        Button {
                            errorMessage = nil
                            showingScanner = true
                        } label: {
                            Label("扫描连接二维码", systemImage: "qrcode.viewfinder")
                                .foregroundStyle(mobileTheme.onAction)
                                .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.borderedProminent)
                        .disabled(isDecodingPairingImage)
                        .accessibilityIdentifier("gateway-pairing-scan")

                        Menu {
                            Button {
                                errorMessage = nil
                                showingPairingFileImporter = true
                            } label: {
                                Label("选择本地文件", systemImage: "doc")
                            }
                            .accessibilityIdentifier("gateway-pairing-pick-file")

                            Button {
                                errorMessage = nil
                                showingPairingPhotoPicker = true
                            } label: {
                                Label("从相册选择", systemImage: "photo")
                            }
                            .accessibilityIdentifier("gateway-pairing-pick-photo")
                        } label: {
                            Label(
                                isDecodingPairingImage ? "正在识别二维码图片…" : "从本地图片扫码",
                                systemImage: "photo.on.rectangle"
                            )
                            .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.bordered)
                        .disabled(isDecodingPairingImage)
                        .accessibilityIdentifier("gateway-pairing-scan-image")

                        Button("粘贴连接链接") { showingManualEntry = true }
                            .frame(maxWidth: .infinity)
                            .disabled(isDecodingPairingImage)
                            .accessibilityIdentifier("gateway-pairing-manual")
                    }
                }
                .padding(24)
            }
            .navigationTitle(canCancel ? "添加 Gateway" : "连接 Gateway")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if canCancel {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("取消") {
                            pairingTask?.cancel()
                            Task { try? await GatewayPairingService.shared.cancelPending() }
                            dismiss()
                        }
                    }
                } else if let onManage {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button(action: onManage) { Label("Gateway 管理", systemImage: "link") }
                    }
                }
            }
            .interactiveDismissDisabled(isPairing)
            .onDisappear { pairingTask?.cancel() }
            .task {
                if let pending = GatewayPairingService.shared.pendingLink() {
                    link = pending
                    showingManualEntry = true
                }
            }
            .fileImporter(
                isPresented: $showingPairingFileImporter,
                allowedContentTypes: [.image]
            ) { result in
                switch result {
                case let .success(url):
                    decodePairingImage {
                        GatewayQRImageDecoder.decode(
                            fileURL: url,
                            prefer: GatewayQRImageDecoder.isValidPairingInvitation
                        )
                    }
                case .failure:
                    errorMessage = AppLocalization.string(
                        "无法读取所选图片，请重试或粘贴连接链接。",
                        locale: AppLocalization.selectedLocale
                    )
                }
            }
            .photosPicker(
                isPresented: $showingPairingPhotoPicker,
                selection: $pairingPhotoItem,
                matching: .images
            )
            .onChange(of: pairingPhotoItem) { _, item in
                guard let item else { return }
                pairingPhotoItem = nil
                decodePairingPhotoItem(item)
            }
            .sheet(isPresented: $showingScanner) {
                GatewayQRScannerSheet(
                    onScan: { value in
                        showingScanner = false
                        link = value
                        connect()
                    },
                    onCancel: { showingScanner = false }
                )
                .mobileSheetPreset(.large)
            }
        }
    }

    private func decodePairingPhotoItem(_ item: PhotosPickerItem) {
        guard !isDecodingPairingImage, !isPairing else { return }
        isDecodingPairingImage = true
        errorMessage = nil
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
            isDecodingPairingImage = false
            handleDecodedPairingImage(decoded)
        }
    }

    private func decodePairingImage(_ decode: @escaping @Sendable () -> String?) {
        guard !isDecodingPairingImage, !isPairing else { return }
        isDecodingPairingImage = true
        errorMessage = nil
        Task {
            let decoded = await Task.detached(priority: .userInitiated) {
                decode()
            }.value
            isDecodingPairingImage = false
            handleDecodedPairingImage(decoded)
        }
    }

    private func handleDecodedPairingImage(_ decoded: String?) {
        guard let decoded, !decoded.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            errorMessage = AppLocalization.string(
                "未在所选图片中识别到有效的 xopc 配对二维码，请重试或粘贴连接链接。",
                locale: AppLocalization.selectedLocale
            )
            return
        }
        link = decoded
        connect()
    }

    private func connect() {
        guard !isPairing else { return }
        isPairing = true
        errorMessage = nil
        confirmationCode = ""
        pairingTask = Task {
            do {
                try await onPair(link) { confirmationCode = $0 }
                try Task.checkCancellation()
                dismiss()
            } catch is CancellationError {
            } catch {
                errorMessage = error.localizedDescription
            }
            isPairing = false
            pairingTask = nil
        }
    }
}

private struct GatewayQRScannerSheet: View {
    let onScan: (String) -> Void
    let onCancel: () -> Void

    @State private var showingFileImporter = false
    @State private var selectedPhotoItem: PhotosPickerItem?
    @State private var isDecodingImage = false
    @State private var imageError: String?

    var body: some View {
        NavigationStack {
            ZStack(alignment: .bottom) {
                GatewayQRScanner { value in
                    guard !isDecodingImage else { return }
                    onScan(value)
                }
                .ignoresSafeArea(edges: .bottom)

                VStack(spacing: 12) {
                    if isDecodingImage {
                        HStack(spacing: 10) {
                            ProgressView()
                                .tint(.white)
                            Text("正在识别图片中的二维码…")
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

                    HStack(spacing: 12) {
                        Button {
                            imageError = nil
                            showingFileImporter = true
                        } label: {
                            Label("本地文件", systemImage: "doc")
                                .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.borderedProminent)
                        .tint(.white.opacity(0.22))
                        .foregroundStyle(.white)
                        .disabled(isDecodingImage)
                        .accessibilityIdentifier("gateway-scanner-pick-file")

                        PhotosPicker(selection: $selectedPhotoItem, matching: .images) {
                            Label("相册", systemImage: "photo")
                                .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.borderedProminent)
                        .tint(.white.opacity(0.22))
                        .foregroundStyle(.white)
                        .disabled(isDecodingImage)
                        .accessibilityIdentifier("gateway-scanner-pick-photo")
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 14)
                    .background(.black.opacity(0.72))
                }
            }
            .navigationTitle("扫描连接二维码")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { onCancel() }
                }
            }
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
                    imageError = AppLocalization.string(
                        "无法读取所选图片，请重新选择或使用相机扫码。",
                        locale: AppLocalization.selectedLocale
                    )
                }
            }
            .onChange(of: selectedPhotoItem) { _, item in
                guard let item else { return }
                selectedPhotoItem = nil
                decodePhotoItem(item)
            }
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
            imageError = AppLocalization.string(
                "未在所选图片中识别到二维码，请重新选择或使用相机扫码。",
                locale: AppLocalization.selectedLocale
            )
            return
        }
        onScan(decoded)
    }
}

private struct GatewayQRScanner: UIViewControllerRepresentable {
    let onScan: (String) -> Void

    func makeUIViewController(context _: Context) -> ScannerController {
        let controller = ScannerController()
        controller.onScan = onScan
        return controller
    }

    func updateUIViewController(_: ScannerController, context _: Context) {}

    final class ScannerController: UIViewController, @preconcurrency AVCaptureMetadataOutputObjectsDelegate {
        var onScan: ((String) -> Void)?
        private nonisolated(unsafe) let session = AVCaptureSession()
        private var didScan = false

        override func viewDidLoad() {
            super.viewDidLoad()
            view.backgroundColor = .black
            Task { @MainActor in
                let permission = await AVCaptureDevice.requestAccess(for: .video)
                guard permission, let camera = AVCaptureDevice.default(for: .video),
                      let input = try? AVCaptureDeviceInput(device: camera),
                      session.canAddInput(input)
                else {
                    let message = UILabel()
                    message.text = AppLocalization.string(
                        permission
                            ? "当前设备没有可用相机，可从下方选择本地图片或相册扫描二维码。"
                            : "请允许相机访问，或从下方选择本地图片或相册扫描二维码。",
                        locale: AppLocalization.selectedLocale
                    )
                    message.textColor = .white
                    message.textAlignment = .center
                    message.numberOfLines = 0
                    message.translatesAutoresizingMaskIntoConstraints = false
                    view.addSubview(message)
                    NSLayoutConstraint.activate([
                        message.centerXAnchor.constraint(equalTo: view.centerXAnchor),
                        message.centerYAnchor.constraint(equalTo: view.centerYAnchor),
                        message.leadingAnchor.constraint(greaterThanOrEqualTo: view.leadingAnchor, constant: 24),
                        message.trailingAnchor.constraint(lessThanOrEqualTo: view.trailingAnchor, constant: -24)
                    ])
                    return
                }
                session.addInput(input)
                let output = AVCaptureMetadataOutput()
                guard session.canAddOutput(output) else { return }
                session.addOutput(output)
                output.setMetadataObjectsDelegate(self, queue: .main)
                output.metadataObjectTypes = [.qr]
                let preview = AVCaptureVideoPreviewLayer(session: session)
                preview.videoGravity = .resizeAspectFill
                preview.frame = view.bounds
                view.layer.addSublayer(preview)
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
