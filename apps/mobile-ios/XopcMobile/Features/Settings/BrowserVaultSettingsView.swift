import SwiftUI

private enum BrowserVaultTab: Hashable {
    case credentials
    case audit

    @MainActor static let options = [
        SegmentOption(id: Self.credentials, title: "已保存凭据", accessibilityID: "browser-vault-credentials"),
        SegmentOption(id: Self.audit, title: "使用审计", accessibilityID: "browser-vault-audit")
    ]
}

struct BrowserVaultSettingsView: View {
    let configuration: GatewayConfiguration

    @State private var unlocked = false
    @State private var unlockError: String?
    @State private var selectedTab = BrowserVaultTab.credentials
    @State private var entries: [BrowserVaultLogin] = []
    @State private var auditEntries: [BrowserVaultAuditEntry] = []
    @State private var keyProtection: BrowserVaultKeyProtection?
    @State private var canManage = false
    @State private var permissionDenied = false
    @State private var searchText = ""
    @State private var loading = false
    @State private var errorMessage: String?
    @State private var showingAddSheet = false

    private var filteredEntries: [BrowserVaultLogin] {
        let query = searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !query.isEmpty else { return entries }
        return entries.filter {
            $0.label.lowercased().contains(query)
                || $0.origin.lowercased().contains(query)
                || $0.usernameHint.lowercased().contains(query)
        }
    }

    var body: some View {
        Group {
            if !unlocked {
                lockView
            } else {
                contentList
            }
        }
        .navigationTitle("浏览器凭据库")
        .navigationBarTitleDisplayMode(.inline)
        .privacySensitive()
        .task {
            if !unlocked {
                await unlockAndLoad()
            }
        }
        .sheet(isPresented: $showingAddSheet) {
            BrowserVaultAddEntrySheet { request in
                let created = try await GatewayClient(configuration: configuration).browserVaultCreate(request)
                entries.insert(created, at: 0)
            }
        }
    }

    private var lockView: some View {
        VStack(spacing: 16) {
            Image(systemName: "lock.shield.fill")
                .font(.system(size: 44))
                .foregroundStyle(.blue)
            Text("验证身份以管理浏览器凭据库")
                .font(.headline)
            Text("密码全程加密存储，AI 无法读取任何明文密码或 2FA 密钥。")
                .font(.footnote)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 28)
            if let unlockError {
                Text(verbatim: unlockError)
                    .font(.caption)
                    .foregroundStyle(.red)
            }
            Button("使用面容 / 密码解锁") {
                Task { await unlockAndLoad() }
            }
            .buttonStyle(.borderedProminent)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var contentList: some View {
        List {
            Section {
                SegmentedTabs(options: BrowserVaultTab.options, selected: selectedTab, label: "视图") { tab in
                    selectedTab = tab
                }
                if let keyProtection {
                    Label(keyProtection.detail, systemImage: "checkmark.shield")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }

            if let errorMessage {
                Section {
                    Text(verbatim: errorMessage)
                        .font(.footnote)
                        .foregroundStyle(permissionDenied ? Color.secondary : Color.red)
                    if !permissionDenied {
                        Button("重试") {
                            Task { await loadVaultData() }
                        }
                    }
                }
            }

            if selectedTab == .credentials {
                if loading {
                    ProgressView()
                } else if !canManage, errorMessage == nil {
                    Section {
                        Text("当前移动设备仅启用了接管期安全填充与即时保存。如需在手机端全局管理凭据库，请在桌面端为该设备授予 vault.manage 权限。")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                } else if canManage, filteredEntries.isEmpty {
                    Section {
                        Text(entries.isEmpty ? "暂无保存的网站凭据" : "未找到匹配的凭据")
                            .foregroundStyle(.secondary)
                    }
                } else if canManage {
                    Section("凭据 (\(filteredEntries.count))") {
                        ForEach(filteredEntries) { entry in
                            VStack(alignment: .leading, spacing: 4) {
                                HStack {
                                    Text(verbatim: entry.label).font(.headline)
                                    Spacer()
                                    if entry.hasTotp {
                                        Text("2FA")
                                            .font(.caption2.weight(.semibold))
                                            .padding(.horizontal, 6)
                                            .padding(.vertical, 2)
                                            .background(Color.blue.opacity(0.14), in: Capsule())
                                    }
                                    Menu {
                                        ForEach(BrowserVaultPolicy.allCases, id: \.self) { nextPolicy in
                                            if !(entry.sensitiveOrigin == true && nextPolicy == .auto) {
                                                Button {
                                                    Task { await updateEntryPolicy(entry, policy: nextPolicy) }
                                                } label: {
                                                    if entry.policy == nextPolicy {
                                                        Label(nextPolicy.displayName, systemImage: "checkmark")
                                                    } else {
                                                        Text(nextPolicy.displayName)
                                                    }
                                                }
                                            }
                                        }
                                    } label: {
                                        Text((entry.policy ?? .ask).displayName)
                                            .font(.caption2)
                                            .foregroundStyle(.blue)
                                    }
                                }
                                Text(verbatim: entry.origin)
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                                Text(verbatim: entry.usernameHint)
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                            .swipeActions(edge: .trailing) {
                                Button(role: .destructive) {
                                    Task { await deleteEntry(entry) }
                                } label: {
                                    Label("删除", systemImage: "trash")
                                }
                            }
                        }
                    }
                }
            } else {
                if loading {
                    ProgressView()
                } else if auditEntries.isEmpty {
                    Section {
                        Text("暂无凭据使用审计记录")
                            .foregroundStyle(.secondary)
                    }
                } else {
                    Section("最近操作 (\(auditEntries.count))") {
                        ForEach(auditEntries) { item in
                            BrowserVaultAuditRow(item: item)
                        }
                    }
                }
            }
        }
        .searchable(text: $searchText, prompt: "搜索站点或账号")
        .refreshable { await loadVaultData() }
        .toolbar {
            if canManage {
                ToolbarItem(placement: .primaryAction) {
                    Button {
                        showingAddSheet = true
                    } label: {
                        Image(systemName: "plus")
                    }
                    .accessibilityLabel("新增凭据")
                }
            }
        }
    }

    private func unlockAndLoad() async {
        unlockError = nil
        let result = await BiometricAuth.authenticate(reason: String(localized: "解锁浏览器凭据库"))
        switch result {
        case .authenticated:
            unlocked = true
            await loadVaultData()
        case .cancelled:
            break
        case let .failed(message):
            unlockError = message
        }
    }

    private func loadVaultData() async {
        loading = true
        errorMessage = nil
        permissionDenied = false
        defer { loading = false }
        let client = GatewayClient(configuration: configuration)
        do {
            let list = try await client.browserVaultListAll()
            entries = list.entries
            canManage = list.canManage == true
            keyProtection = list.keyProtection
            if canManage {
                auditEntries = await (try? client.browserVaultAudit(limit: 50)) ?? []
            }
        } catch let GatewayClientError.http(statusCode, _) where statusCode == 403 || statusCode == 409 {
            canManage = false
            permissionDenied = true
            errorMessage = "当前设备暂无全局凭据库管理权限（vault.manage），接管浏览器时仍可使用一键填充与保存。"
        } catch {
            canManage = false
            permissionDenied = false
            errorMessage = "无法连接网关加载凭据库，请检查网络后重试。"
        }
    }

    private func updateEntryPolicy(_ entry: BrowserVaultLogin, policy: BrowserVaultPolicy) async {
        do {
            let updated = try await GatewayClient(configuration: configuration).browserVaultUpdate(
                id: entry.id,
                BrowserVaultUpdateRequest(label: nil, username: nil, password: nil, totpSecret: nil, policy: policy, notes: nil)
            )
            if let idx = entries.firstIndex(where: { $0.id == entry.id }) {
                entries[idx] = updated
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func deleteEntry(_ entry: BrowserVaultLogin) async {
        do {
            try await GatewayClient(configuration: configuration).browserVaultDelete(id: entry.id)
            entries.removeAll { $0.id == entry.id }
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}

private struct BrowserVaultAuditRow: View {
    let item: BrowserVaultAuditEntry

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack {
                Text(verbatim: auditActionLabel(item.action))
                    .font(.subheadline.weight(.semibold))
                Spacer()
                Text(Date(timeIntervalSince1970: item.timestamp / 1000.0), style: .relative)
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
            if let origin = item.origin {
                Text(verbatim: origin)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            if let actor = item.actorLabel {
                Text(verbatim: actor)
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
        }
    }

    private func auditActionLabel(_ action: String) -> String {
        switch action {
        case "fill_password": "填充账号密码"
        case "fill_totp": "填入 2FA 验证码"
        case "takeover_save": "接管期保存凭据"
        case "create": "新增凭据"
        case "update": "更新凭据"
        case "delete": "删除凭据"
        case "import_csv": "CSV 批量导入"
        default: action
        }
    }
}

private struct BrowserVaultAddEntrySheet: View {
    @Environment(\.dismiss) private var dismiss
    let onCreate: (BrowserVaultCreateRequest) async throws -> Void

    @State private var origin = "https://"
    @State private var label = ""
    @State private var username = ""
    @State private var password = ""
    @State private var totpSecret = ""
    @State private var policy: BrowserVaultPolicy = .ask
    @State private var saving = false
    @State private var errorMessage: String?

    var body: some View {
        NavigationStack {
            Form {
                Section("站点与账号") {
                    TextField("网站地址 (https://...)", text: $origin)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.URL)
                    TextField("名称（可选）", text: $label)
                    TextField("用户名 / 邮箱", text: $username)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    SecureField("密码", text: $password)
                    TextField("2FA TOTP 密钥（可选）", text: $totpSecret)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                }
                Section("自动填充策略") {
                    Picker("策略", selection: $policy) {
                        ForEach(BrowserVaultPolicy.allCases, id: \.self) { item in
                            Text(item.displayName).tag(item)
                        }
                    }
                }
                if let errorMessage {
                    Text(verbatim: errorMessage).foregroundStyle(.red)
                }
            }
            .navigationTitle("新增凭据")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { dismiss() }.disabled(saving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") {
                        Task { await submit() }
                    }
                    .disabled(saving || username.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || password.isEmpty)
                }
            }
        }
        .privacySensitive()
        .onDisappear {
            password = ""
            totpSecret = ""
        }
    }

    private func submit() async {
        saving = true
        errorMessage = nil
        defer { saving = false }
        let trimmedOrigin = origin.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedUser = username.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedLabel = label.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedTotp = totpSecret.trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            try await onCreate(BrowserVaultCreateRequest(
                origin: trimmedOrigin,
                label: trimmedLabel.isEmpty ? nil : trimmedLabel,
                username: trimmedUser,
                password: password,
                totpSecret: trimmedTotp.isEmpty ? nil : trimmedTotp,
                policy: policy,
                notes: nil
            ))
            dismiss()
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
