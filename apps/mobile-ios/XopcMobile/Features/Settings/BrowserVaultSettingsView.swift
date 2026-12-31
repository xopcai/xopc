// swiftlint:disable file_length
import SwiftUI

private enum BrowserVaultTab: Hashable {
    case credentials
    case personal
    case audit

    @MainActor static let options = [
        SegmentOption(id: Self.credentials, title: "密码箱", accessibilityID: "browser-vault-credentials"),
        SegmentOption(id: Self.personal, title: "个人资料", accessibilityID: "browser-vault-personal"),
        SegmentOption(id: Self.audit, title: "使用记录", accessibilityID: "browser-vault-audit")
    ]
}

private enum BrowserVaultEditorSheet: Identifiable {
    case addLogin
    case addGenericCredential
    case editGenericCredential(BrowserVaultGenericCredential)
    case addPersonalInfo
    case editPersonalInfo(BrowserVaultPersonalInfo)

    var id: String {
        switch self {
        case .addLogin: "add-login"
        case .addGenericCredential: "add-generic"
        case let .editGenericCredential(item): "edit-generic-\(item.id)-\(item.revision)"
        case .addPersonalInfo: "add-personal"
        case let .editPersonalInfo(item): "edit-personal-\(item.id)-\(item.revision)"
        }
    }
}

struct BrowserVaultSettingsView: View {
    let configuration: GatewayConfiguration

    @State private var unlocked = false
    @State private var unlockError: String?
    @State private var selectedTab = BrowserVaultTab.credentials
    @State private var entries: [BrowserVaultLogin] = []
    @State private var genericCredentials: [BrowserVaultGenericCredential] = []
    @State private var personalInfos: [BrowserVaultPersonalInfo] = []
    @State private var auditEntries: [BrowserVaultAuditEntry] = []
    @State private var keyProtection: BrowserVaultKeyProtection?
    @State private var canManage = false
    @State private var permissionDenied = false
    @State private var searchText = ""
    @State private var loading = false
    @State private var errorMessage: String?
    @State private var activeSheet: BrowserVaultEditorSheet?

    private var normalizedQuery: String {
        searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }

    private var filteredEntries: [BrowserVaultLogin] {
        let query = normalizedQuery
        guard !query.isEmpty else { return entries }
        return entries.filter {
            $0.label.lowercased().contains(query)
                || $0.origin.lowercased().contains(query)
                || $0.usernameHint.lowercased().contains(query)
        }
    }

    private var filteredGenericCredentials: [BrowserVaultGenericCredential] {
        let query = normalizedQuery
        guard !query.isEmpty else { return genericCredentials }
        return genericCredentials.filter {
            $0.title.lowercased().contains(query)
                || $0.owner.lowercased().contains(query)
                || ($0.accountHint?.lowercased().contains(query) == true)
                || ($0.website?.lowercased().contains(query) == true)
                || ($0.boundOrigin?.lowercased().contains(query) == true)
        }
    }

    private var filteredPersonalInfos: [BrowserVaultPersonalInfo] {
        let query = normalizedQuery
        guard !query.isEmpty else { return personalInfos }
        return personalInfos.filter {
            $0.resolvedTitle.lowercased().contains(query)
                || $0.resolvedOwner.lowercased().contains(query)
                || $0.valueHint.lowercased().contains(query)
                || ($0.fieldLabel?.lowercased().contains(query) == true)
        }
    }

    private var personalInfoGroups: [(owner: String, items: [BrowserVaultPersonalInfo])] {
        let defaultOwner = String(localized: "本人")
        let grouped = Dictionary(grouping: filteredPersonalInfos) { item -> String in
            BrowserVaultPersonalInfo.isSelfOwner(item.owner) ? defaultOwner : item.resolvedOwner
        }
        return grouped.keys.sorted { lhs, rhs in
            let lhsIsSelf = lhs == defaultOwner || BrowserVaultPersonalInfo.isSelfOwner(lhs)
            let rhsIsSelf = rhs == defaultOwner || BrowserVaultPersonalInfo.isSelfOwner(rhs)
            if lhsIsSelf != rhsIsSelf {
                return lhsIsSelf
            }
            return lhs.localizedCompare(rhs) == .orderedAscending
        }.map { owner in
            (owner: owner, items: grouped[owner] ?? [])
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
        .navigationTitle("保险箱")
        .navigationBarTitleDisplayMode(.inline)
        .privacySensitive()
        .task {
            if !unlocked {
                await unlockAndLoad()
            }
        }
        .sheet(item: $activeSheet) { sheet in
            switch sheet {
            case .addLogin:
                BrowserVaultAddEntrySheet { request in
                    let created = try await GatewayClient(configuration: configuration).browserVaultCreate(request)
                    entries.insert(created, at: 0)
                }
            case .addGenericCredential:
                BrowserVaultGenericCredentialSheet(existing: nil) { draft in
                    let created = try await GatewayClient(configuration: configuration)
                        .browserVaultCreateGenericCredential(draft)
                    genericCredentials.insert(created, at: 0)
                }
            case let .editGenericCredential(existing):
                BrowserVaultGenericCredentialSheet(existing: existing) { draft in
                    do {
                        let updated = try await GatewayClient(configuration: configuration)
                            .browserVaultUpdateGenericCredential(id: existing.id, draft)
                        if let idx = genericCredentials.firstIndex(where: { $0.id == existing.id }) {
                            genericCredentials[idx] = updated
                        }
                    } catch {
                        if Self.isVaultConflictOrMissingError(error) {
                            await loadVaultData()
                        }
                        throw error
                    }
                }
            case .addPersonalInfo:
                BrowserVaultPersonalInfoSheet(existing: nil) { draft in
                    let created = try await GatewayClient(configuration: configuration)
                        .browserVaultCreatePersonalInfo(draft)
                    personalInfos.insert(created, at: 0)
                }
            case let .editPersonalInfo(existing):
                BrowserVaultPersonalInfoSheet(existing: existing) { draft in
                    do {
                        let updated = try await GatewayClient(configuration: configuration)
                            .browserVaultUpdatePersonalInfo(id: existing.id, draft)
                        if let idx = personalInfos.firstIndex(where: { $0.id == existing.id }) {
                            personalInfos[idx] = updated
                        }
                    } catch {
                        if Self.isVaultConflictOrMissingError(error) {
                            await loadVaultData()
                        }
                        throw error
                    }
                }
            }
        }
    }

    private var lockView: some View {
        VStack(spacing: 16) {
            Image(systemName: "lock.shield.fill")
                .font(.system(size: 44))
                .foregroundStyle(.blue)
            Text("验证身份以管理保险箱")
                .font(.headline)
            Text("密码与个人资料全程加密存储，助手无法读取任何明文内容或 2FA 密钥。")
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

            switch selectedTab {
            case .credentials:
                credentialsSections
            case .personal:
                personalSections
            case .audit:
                auditSections
            }
        }
        .searchable(text: $searchText, prompt: "搜索站点、账号或个人资料")
        .refreshable { await loadVaultData() }
        .toolbar {
            if canManage {
                ToolbarItem(placement: .primaryAction) {
                    if selectedTab == .personal {
                        Button {
                            activeSheet = .addPersonalInfo
                        } label: {
                            Image(systemName: "plus")
                        }
                        .accessibilityLabel("添加个人资料")
                    } else {
                        Menu {
                            Button {
                                activeSheet = .addLogin
                            } label: {
                                Label("添加站点登录", systemImage: "globe")
                            }
                            Button {
                                activeSheet = .addGenericCredential
                            } label: {
                                Label("添加通用账密", systemImage: "key.fill")
                            }
                            Button {
                                activeSheet = .addPersonalInfo
                            } label: {
                                Label("添加个人资料", systemImage: "person.text.rectangle")
                            }
                        } label: {
                            Image(systemName: "plus")
                        }
                        .accessibilityLabel("添加保险箱条目")
                    }
                }
            }
        }
    }
}

private extension BrowserVaultSettingsView {
    @ViewBuilder
    private var credentialsSections: some View {
        if loading {
            ProgressView()
        } else if !canManage, errorMessage == nil {
            Section {
                Text("当前移动设备仅启用了接管期安全填入与即时保存。如需在手机端全局管理保险箱，请在桌面端为这台设备开启管理权限。")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        } else if canManage {
            if filteredEntries.isEmpty, filteredGenericCredentials.isEmpty {
                Section {
                    Text(entries.isEmpty && genericCredentials.isEmpty ? "暂无保存的账号或账密" : "未找到匹配的条目")
                        .foregroundStyle(.secondary)
                }
            } else {
                if !filteredEntries.isEmpty {
                    Section("站点登录 (\(filteredEntries.count))") {
                        ForEach(filteredEntries) { entry in
                            accountRow(entry)
                        }
                    }
                }
                if !filteredGenericCredentials.isEmpty {
                    Section("通用账密（未绑定） (\(filteredGenericCredentials.count))") {
                        ForEach(filteredGenericCredentials) { cred in
                            genericCredentialRow(cred)
                        }
                    }
                }
            }
        }
    }

    @ViewBuilder
    private var personalSections: some View {
        if loading {
            ProgressView()
        } else if !canManage, errorMessage == nil {
            Section {
                Text("当前移动设备暂未开启保险箱管理权限。")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        } else if canManage, personalInfoGroups.isEmpty {
            Section {
                Text(personalInfos.isEmpty ? "暂无保存的个人资料" : "未找到匹配的个人资料")
                    .foregroundStyle(.secondary)
            }
        } else if canManage {
            ForEach(personalInfoGroups, id: \.owner) { group in
                Section("\(group.owner) (\(group.items.count))") {
                    ForEach(group.items) { item in
                        personalInfoRow(item)
                    }
                }
            }
        }
    }

    @ViewBuilder
    private var auditSections: some View {
        if loading {
            ProgressView()
        } else if auditEntries.isEmpty {
            Section {
                Text("暂无保险箱使用记录")
                    .foregroundStyle(.secondary)
            }
        } else {
            Section("最近使用记录 (\(auditEntries.count))") {
                ForEach(auditEntries) { item in
                    BrowserVaultAuditRow(item: item)
                }
            }
        }
    }
}

private extension BrowserVaultSettingsView {
    private func accountRow(_ entry: BrowserVaultLogin) -> some View {
        let isFinancial = entry.sensitiveOrigin == true || BrowserVaultSecurity.isSensitiveFinancialOrigin(entry.origin)
        return VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                Text(verbatim: entry.label).font(.headline)
                if isFinancial {
                    Text("金融保护")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(.orange)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(Color.orange.opacity(0.14), in: Capsule())
                }
                if entry.hasTotp {
                    Text("2FA")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(.blue)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(Color.blue.opacity(0.14), in: Capsule())
                }
                Spacer(minLength: 4)
                policyMenu(for: entry, isFinancial: isFinancial)
            }
            Text(verbatim: entry.origin)
                .font(.caption)
                .foregroundStyle(.secondary)
            Text(verbatim: entry.usernameHint)
                .font(.caption)
                .foregroundStyle(.secondary)
            if isFinancial {
                Text("金融网站仅支持人工接管时手动填入")
                    .font(.caption2)
                    .foregroundStyle(.orange)
                    .padding(.top, 2)
            }
        }
        .swipeActions(edge: .trailing) {
            Button(role: .destructive) {
                Task { await deleteEntry(entry) }
            } label: {
                Label("删除", systemImage: "trash")
            }
        }
    }

    private func genericCredentialRow(_ cred: BrowserVaultGenericCredential) -> some View {
        Button {
            activeSheet = .editGenericCredential(cred)
        } label: {
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                    Text(verbatim: cred.title)
                        .font(.headline)
                        .foregroundStyle(.primary)
                    if !cred.owner.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        Text(verbatim: cred.owner)
                            .font(.caption2.weight(.medium))
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(Color.primary.opacity(0.08), in: Capsule())
                    }
                    if cred.hasTotp {
                        Text("2FA")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(.blue)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(Color.blue.opacity(0.14), in: Capsule())
                    }
                    Spacer(minLength: 4)
                }
                if let accountHint = cred.accountHint, !accountHint.isEmpty {
                    Text(verbatim: accountHint)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                if let boundOrigin = cred.boundOrigin, !boundOrigin.isEmpty {
                    Text("已绑定：\(boundOrigin)")
                        .font(.caption2)
                        .foregroundStyle(.green)
                } else if let website = cred.website, !website.isEmpty {
                    Text(verbatim: website)
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
            }
        }
        .buttonStyle(.plain)
        .swipeActions(edge: .trailing) {
            Button(role: .destructive) {
                Task { await deleteGenericCredential(cred) }
            } label: {
                Label("删除", systemImage: "trash")
            }
        }
    }

    private func personalInfoRow(_ item: BrowserVaultPersonalInfo) -> some View {
        Button {
            activeSheet = .editPersonalInfo(item)
        } label: {
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(verbatim: item.resolvedTitle)
                        .font(.headline)
                        .foregroundStyle(.primary)
                    if item.detailKind != .custom,
                       let fieldLabel = item.fieldLabel?.trimmingCharacters(in: .whitespacesAndNewlines),
                       !fieldLabel.isEmpty
                    {
                        Text(verbatim: fieldLabel)
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(Color.primary.opacity(0.08), in: Capsule())
                    }
                    Spacer(minLength: 4)
                }
                Text(verbatim: item.valueHint)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
        .buttonStyle(.plain)
        .swipeActions(edge: .trailing) {
            Button(role: .destructive) {
                Task { await deletePersonalInfo(item) }
            } label: {
                Label("删除", systemImage: "trash")
            }
        }
    }

    private func policyMenu(for entry: BrowserVaultLogin, isFinancial: Bool) -> some View {
        Menu {
            ForEach(BrowserVaultPolicy.allCases, id: \.self) { nextPolicy in
                if !(isFinancial && nextPolicy == .auto) {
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
                .font(.caption2.weight(.medium))
                .foregroundStyle(.blue)
        }
    }

    private static func isVaultConflictOrMissingError(_ error: Error) -> Bool {
        if let apiError = error as? BrowserInteractionClientError {
            return apiError.statusCode == 409
                || apiError.statusCode == 404
                || apiError.code == "VAULT_ITEM_CHANGED"
                || apiError.code == "VAULT_ENTRY_NOT_FOUND"
        }
        if case let GatewayClientError.http(statusCode, message) = error {
            if statusCode == 409 || statusCode == 404 {
                return true
            }
            if let message,
               message.contains("VAULT_ITEM_CHANGED") || message.contains("VAULT_ENTRY_NOT_FOUND")
            {
                return true
            }
        }
        return false
    }

    private func unlockAndLoad() async {
        unlockError = nil
        let result = await BiometricAuth.authenticate(reason: String(localized: "解锁保险箱"))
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
            let items = try await client.browserVaultListItems()
            entries = items.logins
            genericCredentials = items.credentials
            personalInfos = items.personalInfo
            canManage = items.canManage ?? true
            keyProtection = items.keyProtection
            if canManage {
                auditEntries = await (try? client.browserVaultAudit(limit: 50)) ?? []
            }
        } catch let GatewayClientError.http(statusCode, _) where statusCode == 403 || statusCode == 409 {
            canManage = false
            permissionDenied = true
            errorMessage = String(localized: "当前设备暂未开启保险箱全局管理权限，接管网页时仍可使用快捷填入与保存。")
        } catch {
            canManage = false
            permissionDenied = false
            errorMessage = String(localized: "暂时连不上电脑端，请检查网络后重试。")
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
            if Self.isVaultConflictOrMissingError(error) {
                await loadVaultData()
            }
            errorMessage = error.localizedDescription
        }
    }

    private func deleteEntry(_ entry: BrowserVaultLogin) async {
        do {
            try await GatewayClient(configuration: configuration).browserVaultDeleteItem(kind: .login, id: entry.id)
            entries.removeAll { $0.id == entry.id }
        } catch {
            if Self.isVaultConflictOrMissingError(error) {
                await loadVaultData()
            }
            errorMessage = error.localizedDescription
        }
    }

    private func deleteGenericCredential(_ cred: BrowserVaultGenericCredential) async {
        do {
            try await GatewayClient(configuration: configuration)
                .browserVaultDeleteItem(kind: .credential, id: cred.id, revision: cred.revision)
            genericCredentials.removeAll { $0.id == cred.id }
        } catch {
            if Self.isVaultConflictOrMissingError(error) {
                await loadVaultData()
            }
            errorMessage = error.localizedDescription
        }
    }

    private func deletePersonalInfo(_ item: BrowserVaultPersonalInfo) async {
        do {
            try await GatewayClient(configuration: configuration)
                .browserVaultDeleteItem(kind: .personalInfo, id: item.id, revision: item.revision)
            personalInfos.removeAll { $0.id == item.id }
        } catch {
            if Self.isVaultConflictOrMissingError(error) {
                await loadVaultData()
            }
            errorMessage = error.localizedDescription
        }
    }
}

private struct BrowserVaultAuditRow: View {
    let item: BrowserVaultAuditEntry

    private var isSuccessOutcome: Bool {
        let lower = item.outcome.lowercased()
        return lower == "ok" || lower == "success"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 6) {
                Text(verbatim: auditActionLabel(item.action))
                    .font(.subheadline.weight(.semibold))
                Text(verbatim: auditOutcomeLabel(item.outcome))
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(isSuccessOutcome ? Color.secondary : Color.orange)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 1)
                    .background((isSuccessOutcome ? Color.primary : Color.orange).opacity(0.08), in: Capsule())
                Spacer()
                Text(Date(timeIntervalSince1970: item.timestamp / 1000.0), style: .relative)
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
            if let origin = item.origin, !origin.isEmpty {
                Text(verbatim: origin)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            if let detail = item.detail?.trimmingCharacters(in: .whitespacesAndNewlines), !detail.isEmpty {
                Text(verbatim: detail)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            if let actor = item.actorLabel, !actor.isEmpty {
                Text(verbatim: actor)
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
        }
    }

    private func auditActionLabel(_ action: String) -> String {
        switch action {
        case "fill_password": String(localized: "填入账号密码")
        case "fill_totp": String(localized: "填入 2FA 动态码")
        case "auto_fill_password": String(localized: "自动填入账号密码")
        case "auto_fill_totp": String(localized: "自动填入 2FA 动态码")
        case "bind_credential": String(localized: "绑定并填入通用账密")
        case "takeover_save": String(localized: "接管期保存账号")
        default: auditChangeLabel(action)
        }
    }

    private func auditChangeLabel(_ action: String) -> String {
        switch action {
        case "fill_personal_info": String(localized: "填入个人资料")
        case "create_personal_info": String(localized: "保存个人资料")
        case "update_personal_info": String(localized: "更新个人资料")
        case "delete_personal_info": String(localized: "删除个人资料")
        case "create": String(localized: "保存新账号")
        case "update": String(localized: "更新账号策略")
        case "delete": String(localized: "删除账号")
        case "import_csv": String(localized: "CSV 批量导入")
        case "denied": String(localized: "已拦截填入")
        default: action
        }
    }

    private func auditOutcomeLabel(_ outcome: String) -> String {
        switch outcome.lowercased() {
        case "ok", "success": String(localized: "已完成")
        case "denied", "blocked": String(localized: "已拦截")
        default: String(localized: "未完成")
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

    private var isFinancialOrigin: Bool {
        BrowserVaultSecurity.isSensitiveFinancialOrigin(origin)
    }

    private var allowedPolicies: [BrowserVaultPolicy] {
        isFinancialOrigin
            ? BrowserVaultPolicy.allCases.filter { $0 != .auto }
            : BrowserVaultPolicy.allCases
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("站点与账号") {
                    TextField("网站地址 (https://...)", text: $origin)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.URL)
                        .onChange(of: origin) { _, _ in
                            if isFinancialOrigin, policy == .auto {
                                policy = .manualOnly
                            }
                        }
                    TextField("备注名称（选填）", text: $label)
                    TextField("账号 / 邮箱 / 手机号", text: $username)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    SecureField("密码", text: $password)
                    TextField("2FA 密钥（选填）", text: $totpSecret)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                }
                Section("填充策略") {
                    Picker("策略", selection: $policy) {
                        ForEach(allowedPolicies, id: \.self) { item in
                            Text(item.displayName).tag(item)
                        }
                    }
                    if isFinancialOrigin {
                        Label("金融网站仅支持人工接管时手动填入", systemImage: "exclamationmark.shield")
                            .font(.caption)
                            .foregroundStyle(.orange)
                    } else {
                        Text(verbatim: policy.explanationHint)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
                if let errorMessage {
                    Text(verbatim: errorMessage).foregroundStyle(.red)
                }
            }
            .navigationTitle("添加站点登录")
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
        let effectivePolicy: BrowserVaultPolicy = (isFinancialOrigin && policy == .auto) ? .manualOnly : policy
        do {
            try await onCreate(BrowserVaultCreateRequest(
                origin: trimmedOrigin,
                label: trimmedLabel.isEmpty ? nil : trimmedLabel,
                username: trimmedUser,
                password: password,
                totpSecret: trimmedTotp.isEmpty ? nil : trimmedTotp,
                policy: effectivePolicy,
                notes: nil
            ))
            dismiss()
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}

private struct BrowserVaultGenericCredentialSheet: View {
    @Environment(\.dismiss) private var dismiss
    let existing: BrowserVaultGenericCredential?
    let onSave: (BrowserVaultGenericCredentialDraft) async throws -> Void

    @State private var title = ""
    @State private var owner = "我"
    @State private var account = ""
    @State private var password = ""
    @State private var totpSecret = ""
    @State private var website = ""
    @State private var notes = ""
    @State private var saving = false
    @State private var errorMessage: String?

    var body: some View {
        NavigationStack {
            Form {
                Section("通用账密信息") {
                    TextField("名称（如：公司 VPN / 12306）", text: $title)
                    TextField("归属人（默认本人）", text: $owner)
                    TextField(existing == nil ? "账号（选填）" : "新账号（留空保持不变）", text: $account)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    SecureField(existing == nil ? "密码（选填）" : "新密码（留空保持不变）", text: $password)
                    TextField(existing == nil ? "2FA 密钥（选填）" : "新 2FA 密钥（留空保持不变）", text: $totpSecret)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    TextField("网站（选填）", text: $website)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.URL)
                    TextField("备注（选填）", text: $notes)
                }
                if let errorMessage {
                    Text(verbatim: errorMessage).foregroundStyle(.red)
                }
            }
            .navigationTitle(existing == nil ? "添加通用账密" : "编辑通用账密")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { dismiss() }.disabled(saving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") {
                        Task { await submit() }
                    }
                    .disabled(saving || title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
        }
        .privacySensitive()
        .onAppear {
            if let existing {
                title = existing.title
                owner = existing.owner
                website = existing.website ?? ""
                notes = existing.notes ?? ""
            } else {
                owner = "我"
            }
        }
        .onDisappear {
            password = ""
            totpSecret = ""
            account = ""
        }
    }

    private func submit() async {
        saving = true
        errorMessage = nil
        defer { saving = false }
        let trimmedOwner = owner.trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            try await onSave(BrowserVaultGenericCredentialDraft(
                revision: existing?.revision,
                title: title.trimmingCharacters(in: .whitespacesAndNewlines),
                owner: existing == nil && trimmedOwner.isEmpty ? "我" : trimmedOwner,
                account: account.isEmpty ? nil : account,
                password: password.isEmpty ? nil : password,
                totpSecret: totpSecret.isEmpty ? nil : totpSecret,
                website: website.trimmingCharacters(in: .whitespacesAndNewlines),
                notes: notes.trimmingCharacters(in: .whitespacesAndNewlines)
            ))
            dismiss()
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}

private struct BrowserVaultPersonalInfoSheet: View {
    @Environment(\.dismiss) private var dismiss
    let existing: BrowserVaultPersonalInfo?
    let onSave: (BrowserVaultPersonalInfoDraft) async throws -> Void

    @State private var detailKind: BrowserVaultPersonalDetailKind = .name
    @State private var owner = ""
    @State private var fieldLabel = ""
    @State private var value = ""
    @State private var saving = false
    @State private var errorMessage: String?

    var body: some View {
        NavigationStack {
            Form {
                Section("个人资料") {
                    if existing == nil {
                        Picker("类型", selection: $detailKind) {
                            ForEach(BrowserVaultPersonalDetailKind.allCases, id: \.self) { kind in
                                Text(kind.displayName).tag(kind)
                            }
                        }
                    } else {
                        LabeledContent("类型", value: existing?.detailKind.displayName ?? "")
                    }
                    TextField("归属人（默认本人）", text: $owner)
                    if detailKind == .custom || existing?.detailKind == .custom {
                        TextField("字段名称（如：工号 / 邮编）", text: $fieldLabel)
                    } else {
                        TextField("标签备注（选填）", text: $fieldLabel)
                    }
                    TextField(
                        existing == nil ? "内容" : "新内容（留空保持不变）",
                        text: $value
                    )
                    .textInputAutocapitalization(detailKind == .email ? .never : .sentences)
                    .autocorrectionDisabled(detailKind == .email || detailKind == .phone || detailKind == .idNumber)
                    .keyboardType(personalKeyboardType)
                }
                if let errorMessage {
                    Text(verbatim: errorMessage).foregroundStyle(.red)
                }
            }
            .navigationTitle(existing == nil ? "添加个人资料" : "编辑个人资料")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { dismiss() }.disabled(saving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") {
                        Task { await submit() }
                    }
                    .disabled(saving || (existing == nil && value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty))
                }
            }
        }
        .privacySensitive()
        .onAppear {
            if let existing {
                detailKind = existing.detailKind
                owner = existing.owner ?? ""
                fieldLabel = existing.fieldLabel ?? ""
            } else {
                owner = ""
            }
        }
        .onDisappear {
            value = ""
        }
    }

    private var personalKeyboardType: UIKeyboardType {
        switch detailKind {
        case .phone: .phonePad
        case .email: .emailAddress
        case .birthDate: .numbersAndPunctuation
        default: .default
        }
    }

    private func submit() async {
        saving = true
        errorMessage = nil
        defer { saving = false }
        let trimmedValue = value.trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            try await onSave(BrowserVaultPersonalInfoDraft(
                revision: existing?.revision,
                detailKind: existing == nil ? detailKind : nil,
                value: trimmedValue.isEmpty ? nil : trimmedValue,
                owner: owner.trimmingCharacters(in: .whitespacesAndNewlines),
                fieldLabel: fieldLabel.trimmingCharacters(in: .whitespacesAndNewlines)
            ))
            dismiss()
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
