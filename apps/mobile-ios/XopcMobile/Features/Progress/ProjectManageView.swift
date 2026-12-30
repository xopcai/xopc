import SwiftUI

private struct ProjectWrite: Encodable {
    var name: String?
    var description: String?
    var clearLegacyBrief = false
    var defaultAgentId: String?
    var clearDefaultAgent = false
    var status: String?
    var expectedVersion: Int?

    private enum CodingKeys: String, CodingKey {
        case name, description, brief, defaultAgentId, status, expectedVersion
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encodeIfPresent(name, forKey: .name)
        try container.encodeIfPresent(description, forKey: .description)
        if clearLegacyBrief {
            try container.encodeNil(forKey: .brief)
        }
        if clearDefaultAgent {
            try container.encodeNil(forKey: .defaultAgentId)
        } else {
            try container.encodeIfPresent(defaultAgentId, forKey: .defaultAgentId)
        }
        try container.encodeIfPresent(status, forKey: .status)
        try container.encodeIfPresent(expectedVersion, forKey: .expectedVersion)
    }
}

private struct ProjectDeleteBody: Encodable {
    let expectedVersion: Int?
}

private struct ProjectDeleteEnvelope: Decodable {
    let ok: Bool
}

extension GatewayClient {
    func saveProject(
        _ project: ProjectRecord?,
        name: String,
        description: String,
        defaultAgentId: String?,
        key: UUID
    ) async throws -> ProjectRecord {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.count <= 160, description.count <= 4000 else {
            throw GatewayClientError.invalidResponse
        }
        let cleanAgent = defaultAgentId?.trimmingCharacters(in: .whitespacesAndNewlines)
        let body = ProjectWrite(
            name: trimmed,
            description: description,
            clearLegacyBrief: project != nil,
            defaultAgentId: (cleanAgent?.isEmpty == false) ? cleanAgent : nil,
            clearDefaultAgent: project != nil && (cleanAgent?.isEmpty != false),
            expectedVersion: project?.version
        )
        return try await writeProject(project, body: body, key: key)
    }

    func changeProjectStatus(_ project: ProjectRecord, archived: Bool) async throws -> ProjectRecord {
        try await writeProject(project, body: ProjectWrite(status: archived ? "archived" : "active",
                                                           expectedVersion: project.version))
    }

    func changeProjectPin(_ project: ProjectRecord, pinned: Bool) async throws -> ProjectRecord {
        try await writeProject(project, body: ProjectWrite(expectedVersion: project.version), action: pinned ? "pin" : "unpin")
    }

    func deleteProject(_ project: ProjectRecord) async throws {
        let body = try encoder.encode(ProjectDeleteBody(expectedVersion: project.version))
        let response: ProjectDeleteEnvelope = try await request(
            path: "/api/projects/\(project.id)",
            method: "DELETE",
            body: body
        )
        guard response.ok else { throw GatewayClientError.invalidResponse }
    }

    private func writeProject(_ project: ProjectRecord?, body: ProjectWrite, action: String? = nil,
                              key: UUID? = nil) async throws -> ProjectRecord
    {
        let path = "/api/projects" + (project.map { "/\($0.id)" } ?? "") + (action.map { "/\($0)" } ?? "")
        let response: ProjectDetailEnvelope = try await request(path: path, method: project == nil || action != nil ? "POST" : "PATCH",
                                                                body: encoder.encode(body), idempotencyKey: project == nil ? key : nil)
        guard response.ok, project == nil || response.project.id == project?.id else { throw GatewayClientError.invalidResponse }
        return response.project
    }
}

struct ProjectManageView: View {
    let configuration: GatewayConfiguration
    let project: ProjectRecord?
    let onSaved: (ProjectRecord) -> Void
    var onDeleted: (() -> Void)?

    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    @Environment(\.dismiss) private var dismiss
    @State private var name: String
    @State private var description: String
    @State private var defaultAgentId: String
    @State private var agents: [AgentSummary] = []
    @State private var busy = false
    @State private var savingKey = UUID()
    @State private var confirmsDelete = false
    @State private var error: String?

    init(
        configuration: GatewayConfiguration,
        project: ProjectRecord? = nil,
        onSaved: @escaping (ProjectRecord) -> Void,
        onDeleted: (() -> Void)? = nil
    ) {
        self.configuration = configuration
        self.project = project
        self.onSaved = onSaved
        self.onDeleted = onDeleted
        _name = State(initialValue: project?.name ?? "")
        _description = State(initialValue: project?.resolvedDescription ?? "")
        _defaultAgentId = State(initialValue: project?.defaultAgentId ?? "")
    }

    private var initialDescription: String {
        project?.resolvedDescription ?? ""
    }

    private var hasChanges: Bool {
        guard let project else { return !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        return name != project.name
            || description != initialDescription
            || defaultAgentId != (project.defaultAgentId ?? "")
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("基本信息") {
                    TextField("项目名称", text: $name)
                        .accessibilityIdentifier("project-edit-name")
                    TextField("项目说明（可选）", text: $description, axis: .vertical)
                        .lineLimit(3 ... 8)
                        .accessibilityIdentifier("project-edit-description")
                }

                Section("智能体与工作区") {
                    Picker("默认智能体", selection: $defaultAgentId) {
                        Text("跟随默认").tag("")
                        if !defaultAgentId.isEmpty, !agents.contains(where: { $0.id == defaultAgentId }) {
                            Text(defaultAgentId).tag(defaultAgentId)
                        }
                        ForEach(agents) { agent in
                            Text(agent.localizedName(locale)).tag(agent.id)
                        }
                    }
                    .accessibilityIdentifier("project-edit-agent")

                    if let project {
                        LabeledContent("桌面工作区") {
                            Text(project.workspaceFolderName ?? "未绑定")
                                .foregroundStyle(mobileTheme.secondary)
                                .lineLimit(1)
                        }
                    }
                }

                if let project {
                    Section("项目生命周期") {
                        Button(project.pinnedAt == nil ? "置顶项目" : "取消置顶", systemImage: project.pinnedAt == nil ? "pin" : "pin.slash") {
                            perform { try await $0.changeProjectPin(project, pinned: project.pinnedAt == nil) }
                        }
                        .accessibilityIdentifier("project-edit-pin")

                        Button(project.status == "archived" ? "恢复项目" : "归档项目", systemImage: "archivebox") {
                            perform { try await $0.changeProjectStatus(project, archived: project.status != "archived") }
                        }
                        .accessibilityIdentifier("project-edit-archive")

                        Button("删除项目", systemImage: "trash", role: .destructive) {
                            confirmsDelete = true
                        }
                        .accessibilityIdentifier("project-edit-delete")
                    }
                }

                if let error {
                    Section {
                        Text(error).foregroundStyle(mobileTheme.danger)
                    }
                }
            }
            .scrollContentBackground(.hidden)
            .background(mobileTheme.panel.ignoresSafeArea())
            .disabled(busy)
            .navigationTitle(project == nil ? "新建项目" : "项目设置")
            .navigationBarTitleDisplayMode(.inline)
            .task(id: configuration) { await loadAgents() }
            .onChange(of: name) { savingKey = UUID() }
            .onChange(of: description) { savingKey = UUID() }
            .onChange(of: defaultAgentId) { savingKey = UUID() }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("关闭") { dismiss() }.disabled(busy) }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") {
                        perform {
                            try await $0.saveProject(
                                project,
                                name: name,
                                description: description,
                                defaultAgentId: defaultAgentId,
                                key: savingKey
                            )
                        }
                    }
                    .disabled(busy || name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                        || name.count > 160 || description.count > 4000 || !hasChanges)
                    .accessibilityIdentifier("project-edit-save")
                }
            }
            .confirmationDialog("删除项目？", isPresented: $confirmsDelete, titleVisibility: .visible) {
                if let project {
                    Button("删除项目", role: .destructive) { performDelete(project) }
                }
                Button("取消", role: .cancel) {}
            } message: {
                Text("将解除关联对话、任务和笔记的项目归属，不会删除本地文件。")
            }
        }
        .interactiveDismissDisabled(busy)
        .mobileSheetPreset(.medium)
    }

    @MainActor private func loadAgents() async {
        agents = (try? await GatewayClient(configuration: configuration).fetchAgents().agents) ?? []
    }

    private func perform(_ operation: @escaping (GatewayClient) async throws -> ProjectRecord) {
        guard !busy else { return }
        busy = true
        error = nil
        Task {
            defer { busy = false }
            do {
                try await onSaved(operation(GatewayClient(configuration: configuration)))
                dismiss()
            } catch { self.error = error.localizedDescription }
        }
    }

    private func performDelete(_ project: ProjectRecord) {
        guard !busy else { return }
        busy = true
        error = nil
        Task {
            defer { busy = false }
            do {
                try await GatewayClient(configuration: configuration).deleteProject(project)
                dismiss()
                onDeleted?()
            } catch { self.error = error.localizedDescription }
        }
    }
}
