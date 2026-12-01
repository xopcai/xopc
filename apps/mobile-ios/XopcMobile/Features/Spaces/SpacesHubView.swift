import SwiftUI

struct SpacesHubView: View {
    @Environment(\.mobileTheme) private var mobileTheme

    let configuration: GatewayConfiguration
    let spaces: [SpaceSummary]
    let layout: SpacesLayout
    let onRefresh: () async -> Void
    let onOpenSpace: (SpaceSummary) -> Void
    let onUpdateLayout: (SpacesLayout) -> Void

    @State private var showCreateSheet = false
    @State private var newName = ""
    @State private var newIdea = ""
    @State private var creating = false
    @State private var errorMessage: String?
    @State private var storeApps: [StoreAppItem] = []
    @State private var installingPackage: String?

    private let starterTemplates: [(String, String)] = [
        ("晨间简报", "做一个清爽的晨间简报个人应用：顶部显示今日问候和完成进度，中间列出今日 3 件最重要的待办并支持一键离线勾选。"),
        ("饮水与运动打卡", "做一个简洁的每日饮水与运动打卡小应用，记录每次喝水毫升数与运动分钟数，展示今日目标进度和最近 7 天趋势。"),
        ("阅读清单与摘录", "做一个阅读清单与灵感摘录应用，支持添加文章标题、链接、主题标签和笔记，并按待读/在读/已读筛选。"),
        ("订阅与账单管家", "做一个个人订阅与月度账单追踪小应用，记录续费日期、金额和分类，高亮即将续费项。"),
        ("微习惯连续打卡", "做一个极简微习惯打卡应用，展示每日核心习惯、连续天数和本周热力点，点击即可离线打卡。"),
        ("旅行行程与预算", "做一个旅行行程与预算追踪小应用，按日期分组展示行程项、是否已预订状态以及总预算汇总。")
    ]

    var body: some View {
        List {
            if let errorMessage {
                Section {
                    Text(errorMessage)
                        .font(.footnote)
                        .foregroundStyle(.red)
                }
            }

            Section("我的应用") {
                if spaces.isEmpty {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("还没有自定义应用")
                            .font(.subheadline.weight(.semibold))
                        Text("用一句话告诉 Ada，生成一个可在手机离线使用的个人看板或追踪器。")
                            .font(.caption)
                            .foregroundStyle(mobileTheme.secondary)
                    }
                    .padding(.vertical, 8)
                } else {
                    ForEach(spaces) { space in
                        let pinEntry = layout.mobilePins.first { $0.extensionId == space.extensionId }
                        HStack(spacing: 12) {
                            VStack(alignment: .leading, spacing: 3) {
                                Text(space.name)
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(mobileTheme.foreground)
                                Text(space.description ?? space.idea)
                                    .font(.caption)
                                    .foregroundStyle(mobileTheme.secondary)
                                    .lineLimit(2)
                            }
                            Spacer()
                            if let pinEntry {
                                Text("底栏 #\(pinEntry.slot + 1)")
                                    .font(.caption2.weight(.semibold))
                                    .padding(.horizontal, 8)
                                    .padding(.vertical, 4)
                                    .background(mobileTheme.action.opacity(0.14), in: Capsule())
                                    .foregroundStyle(mobileTheme.action)
                            }
                        }
                        .contentShape(.rect)
                        .onTapGesture { onOpenSpace(space) }
                        .swipeActions(edge: .trailing) {
                            if pinEntry != nil {
                                Button("取消底栏固定") {
                                    Task { await unpinFromMobile(extensionID: space.extensionId) }
                                }
                                .tint(.orange)
                            } else {
                                Button("固定到底栏") {
                                    Task { await pinToMobile(extensionID: space.extensionId) }
                                }
                                .tint(.blue)
                            }
                        }
                    }
                }
            }

            if !storeApps.isEmpty {
                Section("应用商店 · 一键安装即用") {
                    ForEach(storeApps) { item in
                        HStack(spacing: 12) {
                            if let iconUrl = item.iconUrl, let url = URL(string: iconUrl) {
                                AsyncImage(url: url) { phase in
                                    if let image = phase.image {
                                        image
                                            .resizable()
                                            .scaledToFill()
                                    } else {
                                        RoundedRectangle(cornerRadius: 10)
                                            .fill(mobileTheme.action.opacity(0.14))
                                            .overlay(
                                                Text(String(item.displayName.prefix(1)))
                                                    .font(.subheadline.weight(.semibold))
                                                    .foregroundStyle(mobileTheme.action)
                                            )
                                    }
                                }
                                .frame(width: 40, height: 40)
                                .clipShape(RoundedRectangle(cornerRadius: 10))
                            }
                            VStack(alignment: .leading, spacing: 3) {
                                HStack(spacing: 6) {
                                    Text(item.displayName)
                                        .font(.subheadline.weight(.semibold))
                                        .foregroundStyle(mobileTheme.foreground)
                                    if item.verified {
                                        Text("官方")
                                            .font(.caption2.weight(.semibold))
                                            .padding(.horizontal, 6)
                                            .padding(.vertical, 2)
                                            .background(mobileTheme.action.opacity(0.14), in: Capsule())
                                            .foregroundStyle(mobileTheme.action)
                                    }
                                }
                                Text(item.description)
                                    .font(.caption)
                                    .foregroundStyle(mobileTheme.secondary)
                                    .lineLimit(2)
                                Text("v\(item.latestVersion) · 仅本地离线")
                                    .font(.caption2)
                                    .foregroundStyle(mobileTheme.secondary)
                            }
                            Spacer()
                            if let installedId = item.installedAppId, item.updateAvailable {
                                Button(installingPackage == item.name ? "升级中…" : "升级") {
                                    Task { await upgradeFromStore(item: item, appID: installedId) }
                                }
                                .buttonStyle(.borderedProminent)
                                .controlSize(.small)
                                .disabled(installingPackage != nil)
                            } else if let installedId = item.installedAppId {
                                Button("打开") {
                                    if let space = spaces.first(where: { $0.id == installedId }) {
                                        onOpenSpace(space)
                                    }
                                }
                                .buttonStyle(.bordered)
                                .controlSize(.small)
                            } else {
                                Button(installingPackage == item.name ? "安装中…" : "安装") {
                                    Task { await installFromStore(item: item) }
                                }
                                .buttonStyle(.borderedProminent)
                                .controlSize(.small)
                                .disabled(installingPackage != nil)
                            }
                        }
                        .padding(.vertical, 2)
                    }
                }
            } else {
                Section("快速起手模板") {
                    ForEach(starterTemplates, id: \.0) { title, idea in
                        Button {
                            newName = title
                            newIdea = idea
                            showCreateSheet = true
                        } label: {
                            HStack {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(title).font(.subheadline.weight(.medium))
                                    Text(idea).font(.caption).foregroundStyle(mobileTheme.secondary).lineLimit(2)
                                }
                                Spacer()
                                Image(systemName: "plus.circle").foregroundStyle(mobileTheme.action)
                            }
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
        }
        .navigationTitle("我的应用")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    newName = ""
                    newIdea = ""
                    showCreateSheet = true
                } label: {
                    Image(systemName: "plus")
                }
                .accessibilityLabel("新建应用")
            }
        }
        .task { await loadStoreApps() }
        .refreshable {
            await onRefresh()
            await loadStoreApps()
        }
        .sheet(isPresented: $showCreateSheet) {
            NavigationStack {
                Form {
                    Section("应用名称（可选，留空自动命名）") {
                        TextField("例如：每日饮水追踪（可不填）", text: $newName)
                    }
                    Section("告诉 Ada 你想要什么") {
                        TextEditor(text: $newIdea)
                            .frame(minHeight: 120)
                    }
                }
                .navigationTitle("新建应用")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("取消") { showCreateSheet = false }
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        Button(creating ? "创建中…" : "创建") {
                            Task { await createNewSpace() }
                        }
                        .disabled(creating || newIdea.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                }
            }
            .presentationDetents([.medium, .large])
        }
    }
}

private extension SpacesHubView {
    func loadStoreApps() async {
        do {
            storeApps = try await GatewayClient(configuration: configuration).fetchStoreApps()
        } catch {
            // Fall back to starter templates when store catalog is unreachable.
        }
    }

    func installFromStore(item: StoreAppItem) async {
        installingPackage = item.name
        errorMessage = nil
        do {
            let installed = try await GatewayClient(configuration: configuration).installStoreApp(packageName: item.name)
            await onRefresh()
            await loadStoreApps()
            onOpenSpace(installed)
        } catch {
            errorMessage = error.localizedDescription
        }
        installingPackage = nil
    }

    func upgradeFromStore(item: StoreAppItem, appID: String) async {
        installingPackage = item.name
        errorMessage = nil
        do {
            _ = try await GatewayClient(configuration: configuration).upgradeStoreApp(appID: appID)
            await onRefresh()
            await loadStoreApps()
        } catch {
            errorMessage = error.localizedDescription
        }
        installingPackage = nil
    }

    func createNewSpace() async {
        creating = true
        errorMessage = nil
        do {
            let trimmedName = newName.trimmingCharacters(in: .whitespacesAndNewlines)
            let created = try await GatewayClient(configuration: configuration).createSpace(
                name: trimmedName.isEmpty ? nil : trimmedName,
                idea: newIdea.trimmingCharacters(in: .whitespacesAndNewlines)
            )
            showCreateSheet = false
            await onRefresh()
            onOpenSpace(created)
        } catch {
            errorMessage = error.localizedDescription
        }
        creating = false
    }

    func pinToMobile(extensionID: String) async {
        var nextPins = layout.mobilePins.filter { $0.extensionId != extensionID }
        let slot = nextPins.contains(where: { $0.slot == 0 }) ? 1 : 0
        nextPins.removeAll { $0.slot == slot }
        nextPins.append(SpaceMobilePinEntry(slot: slot, extensionId: extensionID, mode: "fixed"))
        do {
            let updated = try await GatewayClient(configuration: configuration).patchSpacesLayout(
                SpacesLayoutPatch(mobilePins: nextPins)
            )
            onUpdateLayout(updated)
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func unpinFromMobile(extensionID: String) async {
        let nextPins = layout.mobilePins.filter { $0.extensionId != extensionID }
        do {
            let updated = try await GatewayClient(configuration: configuration).patchSpacesLayout(
                SpacesLayoutPatch(mobilePins: nextPins)
            )
            onUpdateLayout(updated)
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
