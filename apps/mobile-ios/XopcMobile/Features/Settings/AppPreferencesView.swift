// swiftlint:disable file_length
import CoreImage.CIFilterBuiltins
import SwiftUI
import UIKit

struct AppSettingsView: View {
    let configuration: GatewayConfiguration
    let gatewayName: String
    let onOpenGatewaySettings: () -> Void
    let assistant: AssistantRecord?
    let assistantBusy: Bool
    let assistantError: String?
    let onOpenAssistant: () -> Void
    let onAssistantSaved: (AssistantRecord) -> Void
    var onOpenBottomBar: (() -> Void)?
    var onCacheCleared: (MobileCacheClearResult) -> Void = { _ in }
    @Environment(\.locale) private var locale
    @Environment(\.mobileTheme) private var mobileTheme
    @AppStorage(ChatAppearance.collapseLongMessagesKey) private var collapseLongMessages = ChatAppearance.defaultCollapseLongMessages
    @AppStorage(CallKitPreferences.enabledKey) private var callKitEnabled = CallKitPreferences.defaultEnabled()
    @State private var cacheTotalBytes: Int64?
    @State private var scanningCache = false

    private var isChinese: Bool {
        locale.language.languageCode?.identifier == "zh"
    }

    private func complianceShortLabel(_ profile: String) -> String {
        switch profile {
        case "auto": isChinese ? "自动匹配" : "Auto"
        case "cn-gb45438": isChinese ? "国标合规" : "GB 45438"
        case "minimal": isChinese ? "基础透明" : "Minimal"
        case "off": isChinese ? "已关闭" : "Off"
        default: profile
        }
    }

    var body: some View {
        List {
            if PlatformAccountLink.isAvailable {
                Section { PlatformAccountLink() }
            }
            Section("运行与助手") {
                Button {
                    onOpenGatewaySettings()
                } label: {
                    LabeledContent {
                        HStack(spacing: 6) {
                            Circle()
                                .fill(mobileTheme.success)
                                .frame(width: 7, height: 7)
                            Text(gatewayName)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }
                    } label: {
                        Label(AppLocalization.string("connections_title", locale: locale), systemImage: "desktopcomputer")
                            .foregroundStyle(mobileTheme.foreground)
                    }
                }
                .accessibilityLabel(AppLocalization.string("connections_title", locale: locale))
                .accessibilityIdentifier("settings-gateways")
                AssistantSettingsRow(configuration: configuration, assistant: assistant,
                                     busy: assistantBusy, error: assistantError, onOpenAssistant: onOpenAssistant, onSaved: onAssistantSaved)
                NavigationLink {
                    ModelSettingsView(configuration: configuration)
                } label: {
                    Label("模型设置", systemImage: "rectangle.stack")
                }
                .accessibilityIdentifier("settings-models")
            }
            Section("隐私与安全") {
                NavigationLink {
                    UserUnderstandingView(configuration: configuration, initialSection: 2)
                } label: {
                    Label("记忆与理解设置", systemImage: "brain")
                }
                .accessibilityIdentifier("settings-privacy-memory")
                NavigationLink {
                    BrowserVaultSettingsView(configuration: configuration)
                } label: {
                    Label("密码本", systemImage: "key.fill")
                }
                .accessibilityIdentifier("settings-browser-vault")
                NavigationLink {
                    ComplianceSettingsView(configuration: configuration)
                } label: {
                    LabeledContent {
                        Text(verbatim: complianceShortLabel(ComplianceStore.shared.policy.profile))
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    } label: {
                        Label(
                            isChinese ? "内容标识与合规" : "Content Compliance",
                            systemImage: "checkmark.shield"
                        )
                    }
                }
                .accessibilityIdentifier("settings-compliance")
            }
            Section("应用偏好") {
                NavigationLink {
                    SettingsSectionView(configuration: configuration, section: .notifications)
                } label: {
                    Label("通知", systemImage: "bell")
                }
                NavigationLink {
                    SettingsSectionView(configuration: configuration, section: .appearance)
                } label: {
                    Label("外观", systemImage: "sun.max")
                }
                NavigationLink {
                    SettingsSectionView(configuration: configuration, section: .language)
                } label: {
                    Label("语言", systemImage: "globe")
                }
                if let onOpenBottomBar {
                    Button {
                        onOpenBottomBar()
                    } label: {
                        LabeledContent {
                            Image(systemName: "chevron.right")
                                .font(.footnote.weight(.semibold))
                                .foregroundStyle(.tertiary)
                        } label: {
                            Label("底部导航栏", systemImage: "dock.rectangle")
                                .foregroundStyle(mobileTheme.foreground)
                        }
                    }
                    .accessibilityIdentifier("settings-bottom-bar")
                }
                Toggle(isOn: $collapseLongMessages) {
                    VStack(alignment: .leading, spacing: 4) {
                        Label("折叠长消息", systemImage: "rectangle.compress.vertical")
                        Text("历史消息超过一定行数时折叠显示")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                }
                .accessibilityIdentifier("settings-collapse-long-messages")
                if CallKitPreferences.isToggleAvailable() {
                    Toggle(isOn: $callKitEnabled) {
                        VStack(alignment: .leading, spacing: 4) {
                            Label("系统通话集成", systemImage: "phone.badge.waveform")
                            Text("支持锁屏通话控制、蓝牙按键与来电保持")
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                        }
                    }
                    .accessibilityIdentifier("settings-voice-callkit")
                }
            }
            Section("本机存储") {
                NavigationLink {
                    SettingsSectionView(configuration: configuration, section: .storage) { result in
                        cacheTotalBytes = result.remainingBytes
                        onCacheCleared(result)
                    }
                } label: {
                    LabeledContent {
                        if let cacheTotalBytes {
                            Text(MobileCacheFormatter.formatBytes(cacheTotalBytes))
                                .monospacedDigit()
                                .foregroundStyle(.secondary)
                        } else {
                            StorageSkeletonBar(width: 52, height: 14)
                        }
                    } label: {
                        Label(AppLocalization.string("settings_storage_cache", locale: locale), systemImage: "internaldrive")
                    }
                }
                .accessibilityIdentifier("settings-storage")
            }
            Section("关于") {
                NavigationLink {
                    SettingsSectionView(configuration: configuration, section: .about)
                } label: {
                    Label("关于 xopc", systemImage: "info.circle")
                }
                .accessibilityIdentifier("settings-about")
            }
        }
        .listSectionSpacing(16)
        .mobilePageTitle(Text(verbatim: AppLocalization.string("设置", locale: locale)))
        .onAppear {
            Task { await refreshCacheSummary() }
        }
        .task(id: configuration) {
            await ComplianceStore.shared.refresh(configuration: configuration)
        }
    }

    @MainActor
    private func refreshCacheSummary() async {
        guard !scanningCache else { return }
        scanningCache = true
        defer { scanningCache = false }
        let snapshot = await MobileCacheManager.shared.scanUsage()
        guard !Task.isCancelled else { return }
        cacheTotalBytes = snapshot.totalBytes
    }
}

struct DisconnectedSettingsView: View {
    let configuration: GatewayConfiguration
    let onOpenGatewaySettings: () -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.locale) private var locale
    @Environment(\.mobileTheme) private var mobileTheme
    @AppStorage(ChatAppearance.collapseLongMessagesKey) private var collapseLongMessages = ChatAppearance.defaultCollapseLongMessages
    @AppStorage(CallKitPreferences.enabledKey) private var callKitEnabled = CallKitPreferences.defaultEnabled()
    @State private var cacheTotalBytes: Int64?
    @State private var scanningCache = false

    var body: some View {
        NavigationStack {
            List {
                if PlatformAccountLink.isAvailable {
                    Section { PlatformAccountLink() }
                }
                Section("运行与助手") {
                    Button {
                        onOpenGatewaySettings()
                    } label: {
                        Label(AppLocalization.string("connections_title", locale: locale), systemImage: "desktopcomputer")
                            .foregroundStyle(mobileTheme.foreground)
                    }
                    .accessibilityLabel(AppLocalization.string("connections_title", locale: locale))
                    .accessibilityIdentifier("settings-gateways")
                }
                Section("本机存储") {
                    NavigationLink {
                        SettingsSectionView(configuration: configuration, section: .storage) { result in
                            cacheTotalBytes = result.remainingBytes
                        }
                    } label: {
                        LabeledContent {
                            if let cacheTotalBytes {
                                Text(MobileCacheFormatter.formatBytes(cacheTotalBytes))
                                    .monospacedDigit()
                                    .foregroundStyle(.secondary)
                            } else {
                                StorageSkeletonBar(width: 52, height: 14)
                            }
                        } label: {
                            Label(AppLocalization.string("settings_storage_cache", locale: locale), systemImage: "internaldrive")
                        }
                    }
                    .accessibilityIdentifier("settings-storage")
                }
                Section("应用偏好") {
                    NavigationLink {
                        SettingsSectionView(configuration: configuration, section: .language)
                    } label: {
                        Label("语言", systemImage: "globe")
                    }
                    NavigationLink {
                        SettingsSectionView(configuration: configuration, section: .appearance)
                    } label: {
                        Label("外观", systemImage: "sun.max")
                    }
                    Toggle(isOn: $collapseLongMessages) {
                        VStack(alignment: .leading, spacing: 4) {
                            Label("折叠长消息", systemImage: "rectangle.compress.vertical")
                            Text("历史消息超过一定行数时折叠显示")
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                        }
                    }
                    .accessibilityIdentifier("settings-collapse-long-messages")
                    if CallKitPreferences.isToggleAvailable() {
                        Toggle(isOn: $callKitEnabled) {
                            VStack(alignment: .leading, spacing: 4) {
                                Label("系统通话集成", systemImage: "phone.badge.waveform")
                                Text("支持锁屏通话控制、蓝牙按键与来电保持")
                                    .font(.footnote)
                                    .foregroundStyle(.secondary)
                            }
                        }
                        .accessibilityIdentifier("settings-voice-callkit")
                    }
                }
                Section("关于") {
                    NavigationLink {
                        SettingsSectionView(configuration: configuration, section: .about)
                    } label: {
                        Label("关于 xopc", systemImage: "info.circle")
                    }
                    .accessibilityIdentifier("settings-about")
                }
            }
            .listSectionSpacing(16)
            .mobilePageTitle(Text(verbatim: AppLocalization.string("设置", locale: locale)))
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button { dismiss() } label: { MobileHeaderTextPill(title: "完成") }
                        .buttonStyle(.plain)
                }
                .mobileTransparentToolbarItem()
            }
            .onAppear {
                Task { await refreshCacheSummary() }
            }
        }
    }

    @MainActor
    private func refreshCacheSummary() async {
        guard !scanningCache else { return }
        scanningCache = true
        defer { scanningCache = false }
        let snapshot = await MobileCacheManager.shared.scanUsage()
        guard !Task.isCancelled else { return }
        cacheTotalBytes = snapshot.totalBytes
    }
}

struct SettingsSectionView: View {
    let configuration: GatewayConfiguration
    let section: MobileSettingsSection
    var onCacheCleared: (MobileCacheClearResult) -> Void = { _ in }

    var body: some View {
        switch section {
        case .language: LanguageSettingsView()
        case .appearance: AppearanceSettingsView()
        case .notifications: NotificationSettingsView(configuration: configuration)
        case .storage: StorageSettingsView(onCacheCleared: onCacheCleared)
        case .about: AboutView()
        }
    }
}

struct ShareCenterView: View {
    let configuration: GatewayConfiguration
    @State private var shares: [MobileShare] = []
    @State private var activeOnly = false
    @State private var pagerProgress = PageScrollProgress()
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var loaded = false
    @State private var hostedConnected = true
    @State private var busy = false
    @State private var failed = false
    @State private var revokeTarget: MobileShare?
    @State private var qrShare: MobileShare?

    private let filters = [
        SegmentOption(id: false, title: "全部", accessibilityID: "share-filter-all"),
        SegmentOption(id: true, title: "仅有效", accessibilityID: "share-filter-active")
    ]

    var body: some View {
        ZStack(alignment: .top) {
            MobilePagePager(pages: filters.map(\.id), selection: $activeOnly, progress: pagerProgress) { page in
                shareList(activeOnly: page)
            }
            SegmentedTabs(options: filters, selected: activeOnly, label: "筛选", pagerProgress: pagerProgress) { next in
                withAnimation(reduceMotion ? nil : .easeOut(duration: 0.23)) { activeOnly = next }
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 8)
        }
        .mobilePageTitle(Text("分享记录"))
        .task(id: configuration) {
            shares = []
            loaded = false
            failed = false
            hostedConnected = true
            await load()
        }
        .confirmationDialog("撤销链接", isPresented: Binding(get: { revokeTarget != nil }, set: {
            if !$0 {
                revokeTarget = nil
            }
        }), titleVisibility: .visible, presenting: revokeTarget) { share in
            Button("撤销", role: .destructive) {
                Task { await update(share) { client in try await client.revokeShare(share) } }
            }
        } message: { _ in
            Text("该链接将立即停止访问。")
        }
        .sheet(item: $qrShare) { share in
            ShareQRCodeSheet(share: share)
        }
    }

    private func shareList(activeOnly: Bool) -> some View {
        let visibleShares = activeOnly ? shares.filter(\.isActive) : shares
        return List {
            if failed {
                Section {
                    Text("暂时无法读取分享记录。").foregroundStyle(.secondary)
                    Button("重试") { Task { await load() } }
                }
            } else if !loaded {
                Text("正在读取分享记录").redacted(reason: .placeholder)
            } else {
                if !hostedConnected {
                    Section {
                        if configuration.isCloud {
                            Text("云端托管分享暂不可用，请刷新重试。")
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                        } else {
                            Text("未连接公网托管分享，请在电脑端「设置 → 分享」中连接 XOPC Hosted Share 以查看托管链接。")
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                        }
                        Button("刷新") { Task { await load() } }
                            .disabled(busy)
                    }
                }
                if visibleShares.isEmpty {
                    Section {
                        Text(activeOnly ? "没有有效的分享链接" : "暂无分享记录").font(.headline)
                    }
                }
            }
            Section {
                ForEach(visibleShares) { share in
                    shareRow(share)
                }
            }
        }
        .listStyle(.insetGrouped)
        .listSectionSpacing(12)
        .contentMargins(.top, 52, for: .scrollContent)
        .refreshable { await load() }
    }

    private func shareRow(_ share: MobileShare) -> some View {
        HStack(spacing: 12) {
            Image(systemName: shareIcon(share.kind)).foregroundStyle(.secondary).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 5) {
                Text(share.fileName).mobileTextStyle(.rowTitle).lineLimit(2)
                Text(share.revoked ? "已撤销" : share.expired ? "已过期" : "有效")
                    .font(.footnote).foregroundStyle(share.isActive ? Color.green : Color.secondary)
                if let created = share.createdAt {
                    Text("分享于 \(displayDate(created))").font(.caption).foregroundStyle(.secondary)
                }
                Text("有效期至 \(displayDate(share.expiresAt))").font(.caption).foregroundStyle(.secondary)
            }
            Spacer(minLength: 0)
            if share.isActive {
                Menu {
                    if let link = share.shareUrl, let url = URL(string: link),
                       ChatMessageLink.externalURL(url)
                    {
                        Link("打开链接", destination: url)
                        Button {
                            UIPasteboard.general.string = link
                        } label: { Label("复制链接", systemImage: "doc.on.doc") }
                        Button {
                            qrShare = share
                        } label: { Label("二维码", systemImage: "qrcode") }
                        ShareLink(item: url) { Label("分享链接", systemImage: "square.and.arrow.up") }
                    }
                    Menu("延长有效期") {
                        ForEach([1, 3, 7], id: \.self) { days in
                            Button("\(days) 天") {
                                Task { await update(share) { client in try await client.extendShare(share, days: days) } }
                            }
                        }
                    }
                    Button("撤销链接", role: .destructive) { revokeTarget = share }
                } label: {
                    Image(systemName: "ellipsis.circle").frame(minWidth: 44, minHeight: 44)
                }
                .accessibilityLabel("分享操作")
                .disabled(busy || failed)
            }
        }
        .padding(.vertical, 6)
        .accessibilityIdentifier("share-record-\(share.id)")
    }

    private func shareIcon(_ kind: String?) -> String {
        switch kind {
        case "directory": "folder"
        case "session": "bubble.left"
        case "note": "note.text"
        case "site": "globe"
        case "living_space": "square.grid.2x2"
        default: "doc"
        }
    }

    private func displayDate(_ value: String) -> String {
        let date = (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(value))
            ?? (try? Date.ISO8601FormatStyle().parse(value))
        return date?.formatted(date: .abbreviated, time: .shortened) ?? value
    }

    @MainActor private func load() async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        await fetch()
    }

    @MainActor private func fetch() async {
        do {
            let result = try await GatewayClient(configuration: configuration).fetchShareList()
            try Task.checkCancellation()
            shares = result.shares
            hostedConnected = result.hostedConnected
            loaded = true
            failed = false
        } catch {
            if !Task.isCancelled {
                failed = true
            }
        }
    }

    @MainActor private func update(_ share: MobileShare, action: (GatewayClient) async throws -> Void) async {
        guard !busy, !failed, share.isActive else { return }
        busy = true
        defer { busy = false }
        do {
            try await action(GatewayClient(configuration: configuration))
            await fetch()
        } catch {
            if !Task.isCancelled {
                failed = true
            }
        }
    }
}

private struct ShareQRCodeSheet: View {
    let share: MobileShare
    @Environment(\.dismiss) private var dismiss
    @State private var copied = false

    var body: some View {
        NavigationStack {
            VStack(spacing: 18) {
                Text(share.fileName)
                    .font(.headline)
                    .multilineTextAlignment(.center)
                if let link = share.shareUrl, let qrImage = generateQRCode(from: link) {
                    Image(uiImage: qrImage)
                        .interpolation(.none)
                        .resizable()
                        .scaledToFit()
                        .frame(width: 220, height: 220)
                        .padding(14)
                        .background(Color.white, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                    Text(link)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .textSelection(.enabled)
                        .multilineTextAlignment(.center)
                    HStack(spacing: 12) {
                        Button {
                            UIPasteboard.general.string = link
                            copied = true
                        } label: {
                            Label(copied ? "已复制" : "复制链接", systemImage: "doc.on.doc")
                        }
                        .buttonStyle(.bordered)
                        if let url = URL(string: link) {
                            ShareLink(item: url) {
                                Label("系统分享", systemImage: "square.and.arrow.up")
                            }
                            .buttonStyle(.borderedProminent)
                        }
                    }
                }
                Spacer()
            }
            .padding(24)
            .navigationTitle("分享二维码")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("关闭") { dismiss() }
                }
            }
        }
        .presentationDetents([.medium])
    }

    private func generateQRCode(from string: String) -> UIImage? {
        let context = CIContext()
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(string.utf8)
        filter.correctionLevel = "M"
        guard let outputImage = filter.outputImage else { return nil }
        let transformed = outputImage.transformed(by: CGAffineTransform(scaleX: 8, y: 8))
        guard let cgImage = context.createCGImage(transformed, from: transformed.extent) else { return nil }
        return UIImage(cgImage: cgImage)
    }
}

private struct NotificationSettingsView: View {
    let configuration: GatewayConfiguration
    @State private var push = MobilePush.shared
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        let scope = configuration.localIdentity ?? ""
        let busy = push.busy.contains(scope) || push.awaitingToken[scope] != nil
        let blocked = push.permissionBlocked.contains(scope)
        Form {
            if !scope.isEmpty {
                Section {
                    Toggle(isOn: Binding(get: { push.enabled.contains(scope) && !blocked }, set: { value in
                        Task { await push.setEnabled(value, configuration: configuration) }
                    })) {
                        VStack(alignment: .leading, spacing: 4) {
                            Label("推送通知", systemImage: "bell")
                            Text("接收对话、任务和自动化提醒")
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                        }
                    }
                    .disabled(busy)
                    .accessibilityIdentifier("push-switch")
                    if busy {
                        ProgressView("正在更新通知")
                            .font(.footnote)
                    } else if blocked {
                        Text("系统通知权限已关闭。").font(.footnote).foregroundStyle(.secondary)
                        if let url = URL(string: UIApplication.openNotificationSettingsURLString) {
                            Link("去系统设置", destination: url)
                        }
                    } else if let error = push.errors[scope] {
                        Text(error).font(.footnote).foregroundStyle(.secondary)
                        Button("重试") {
                            Task { await push.setEnabled(push.retryValue[scope] ?? true, configuration: configuration) }
                        }
                    }
                }
            }
        }
        .mobilePageTitle(Text("通知"))
        .task(id: scenePhase) {
            if scenePhase == .active {
                await push.refreshPermission(configuration)
            }
        }
    }
}

private struct LanguageSettingsView: View {
    @Environment(\.locale) private var locale
    @AppStorage("app.language") private var language = AppLanguage.system.rawValue

    var body: some View {
        Form {
            Section {
                Picker("应用语言", selection: $language) {
                    ForEach(AppLanguage.allCases) { item in Text(item.title).tag(item.rawValue) }
                }
                .pickerStyle(.inline)
            }
        }
        .mobilePageTitle(Text(verbatim: AppLocalization.string("语言", locale: locale)))
    }
}

private struct AppearanceSettingsView: View {
    @Environment(\.locale) private var locale
    @Environment(\.mobileTheme) private var mobileTheme
    @AppStorage("app.appearance") private var appearance = AppAppearance.system.rawValue
    @AppStorage("app.colorPreset") private var colorPreset = MobileThemePreset.default.rawValue

    private var selectedColorPreset: Binding<String> {
        Binding(
            get: { (MobileThemePreset(rawValue: colorPreset) ?? .default).rawValue },
            set: { colorPreset = $0 }
        )
    }

    var body: some View {
        Form {
            Section("display_mode") {
                Picker("主题", selection: $appearance) {
                    ForEach(AppAppearance.allCases) { item in Text(item.title).tag(item.rawValue) }
                }
                .pickerStyle(.inline)
                .listRowBackground(mobileTheme.panel)
            }
            Section("color_scheme") {
                Picker("color_scheme", selection: selectedColorPreset) {
                    ForEach(MobileThemePreset.allCases) { preset in
                        HStack(spacing: 12) {
                            Text(preset.title)
                            Spacer()
                            themeSwatch(preset, dark: false)
                            themeSwatch(preset, dark: true)
                        }
                        .tag(preset.rawValue)
                        .accessibilityIdentifier("color-scheme-\(preset.rawValue)")
                    }
                }
                .pickerStyle(.inline)
                .listRowBackground(mobileTheme.panel)
            }
        }
        .scrollContentBackground(.hidden)
        .background(mobileTheme.canvas)
        .mobilePageTitle(Text(verbatim: AppLocalization.string("外观", locale: locale)))
    }

    private func themeSwatch(_ preset: MobileThemePreset, dark: Bool) -> some View {
        let preview = MobileTheme(preset: preset, dark: dark)
        let shape = RoundedRectangle(cornerRadius: preview.corner(6))
        return shape.fill(preview.canvas)
            .overlay {
                RoundedRectangle(cornerRadius: preview.corner(4))
                    .fill(preview.panel)
                    .overlay { Circle().fill(preview.action).frame(width: 7, height: 7) }
                    .padding(3)
            }
            .frame(width: 28, height: 20)
            .accessibilityHidden(true)
    }
}

enum AppLanguage: String, CaseIterable, Identifiable {
    case system
    case chinese
    case english

    var id: String {
        rawValue
    }

    var title: LocalizedStringResource {
        switch self {
        case .system: "跟随系统"
        case .chinese: "简体中文"
        case .english: "English"
        }
    }

    var locale: Locale {
        switch self {
        case .system: .autoupdatingCurrent
        case .chinese: Locale(identifier: "zh-Hans")
        case .english: Locale(identifier: "en")
        }
    }
}

enum AppAppearance: String, CaseIterable, Identifiable {
    case system
    case light
    case dark

    var id: String {
        rawValue
    }

    var title: LocalizedStringResource {
        switch self {
        case .system: "跟随系统"
        case .light: "浅色"
        case .dark: "深色"
        }
    }

    var colorScheme: ColorScheme? {
        switch self {
        case .system: nil
        case .light: .light
        case .dark: .dark
        }
    }
}
