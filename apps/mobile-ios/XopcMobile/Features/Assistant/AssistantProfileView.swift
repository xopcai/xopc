import PhotosUI
import SwiftUI

// swiftlint:disable:next type_body_length
struct AssistantProfileView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let configuration: GatewayConfiguration
    let conversation: ConversationSelection
    let onSaved: (AssistantRecord) -> Void
    let onModelSaved: (ConversationSelection) -> Void
    let allowsConversationSharing: Bool

    @Environment(\.dismiss) private var dismiss
    @Environment(\.locale) private var locale
    @AppStorage(CallKitPreferences.enabledKey) private var callKitEnabled = CallKitPreferences.defaultEnabled()
    @State private var record: AssistantRecord
    @State private var name: String
    @State private var appearance: String
    @State private var selectedNaturalModel: String
    @State private var selectedHiggsVoice: String
    @State private var bosonSettings: BosonVoiceSettings?
    @State private var loadingVoiceSettings = true
    @State private var voiceSettingsFailed = false
    @State private var avatarItem: PhotosPickerItem?
    @State private var avatarPreview: UIImage?
    @State private var uploadingAvatar = false
    @State private var showingShare = false
    @State private var loadingProfile = true
    @State private var loadedProfile = false
    @State private var saving = false
    @State private var modelOptions = AssistantOptionsState()
    @State private var modelPickerOpen = false
    @State private var nameSaveTask: Task<Void, Never>?
    @State private var error: String?

    init(configuration: GatewayConfiguration, record: AssistantRecord, conversation: ConversationSelection,
         onSaved: @escaping (AssistantRecord) -> Void,
         onModelSaved: @escaping (ConversationSelection) -> Void = { _ in }, allowsConversationSharing: Bool = false)
    {
        self.configuration = configuration
        self.conversation = conversation
        self.onSaved = onSaved
        self.onModelSaved = onModelSaved
        self.allowsConversationSharing = allowsConversationSharing
        _record = State(initialValue: record)
        _name = State(initialValue: record.displayName)
        _appearance = State(initialValue: record.appearance)
        _selectedNaturalModel = State(initialValue: record.voiceCallPreferences?.naturalModel ?? "")
        _selectedHiggsVoice = State(initialValue: record.voiceCallPreferences?.higgsVoice ?? "")
    }

    var body: some View {
        let preview = avatarPreview
        let currentRecord = record
        return NavigationStack {
            Form {
                Section("助手") {
                    PhotosPicker(selection: $avatarItem, matching: .images) {
                        Group {
                            if let preview {
                                Image(uiImage: preview).resizable().scaledToFill().frame(width: 64, height: 64).clipShape(Circle())
                            } else {
                                AssistantAvatar(configuration: configuration, agent: currentRecord, size: 64, active: true)
                            }
                        }.frame(maxWidth: .infinity)
                    }.accessibilityLabel("上传头像")
                        .accessibilityIdentifier("assistant-setting-avatar")
                        .disabled(uploadingAvatar || saving || loadingProfile)
                    TextField("名称", text: $name)
                        .textInputAutocapitalization(.words)
                        .onChange(of: name) { scheduleNameSave() }
                        .onSubmit { saveNow() }
                }
                if allowsConversationSharing {
                    Button("分享会话", systemImage: "square.and.arrow.up") { showingShare = true }
                        .accessibilityIdentifier("assistant-share")
                }
                modelSettings
                callSettings
                if saving {
                    Text("正在保存…").foregroundStyle(.secondary)
                } else if let error {
                    Text(error).foregroundStyle(mobileTheme.danger)
                    Button("重试") { saveNow() }
                }
            }
            .sheet(isPresented: $showingShare) {
                ConversationShareView(configuration: configuration, conversationID: conversation.id)
                    .interactiveDismissDisabled()
                    .mobileSheetPreset(.large)
            }
            .disabled(saving || loadingProfile)
            .redacted(reason: loadingProfile ? .placeholder : [])
            .onChange(of: avatarItem) {
                Task { await uploadAvatar() }
            }
            .task {
                guard !loadedProfile else { return }
                await reloadProfile()
                if !Task.isCancelled {
                    loadedProfile = true
                }
                await loadVoiceSettings()
            }
            .task { await loadModelSettings() }
            .navigationDestination(isPresented: $modelPickerOpen) {
                AssistantOptionPicker(configuration: configuration, conversation: conversation,
                                      state: modelOptions, pickingModel: true,
                                      onSave: onModelSaved)
            }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("关闭", systemImage: "xmark") {
                        nameSaveTask?.cancel()
                        Task {
                            if error != nil {
                                dismiss(); return
                            }
                            if hasProfileChanges {
                                await save()
                            }
                            if error == nil {
                                dismiss()
                            }
                        }
                    }
                    .labelStyle(.iconOnly)
                    .accessibilityIdentifier("assistant-setting-close")
                    .disabled(saving || uploadingAvatar)
                }
            }
            .interactiveDismissDisabled(saving || uploadingAvatar || hasProfileChanges)
        }
    }

    private var isChineseLocale: Bool {
        locale.language.languageCode?.identifier == "zh"
    }

    private var selectedModelID: String? {
        selectedNaturalModel.isEmpty ? nil : selectedNaturalModel
    }

    private var selectedHiggsVoiceID: String? {
        selectedHiggsVoice.isEmpty ? nil : selectedHiggsVoice
    }

    private var effectiveModelID: String? {
        selectedModelID ?? bosonSettings?.defaultModelID
    }

    private var isHiggsEffective: Bool {
        effectiveModelID == AssistantVoiceCallPreferences.higgsRealtimeRef
    }

    private var availableNaturalModels: [BosonNaturalModelOption] {
        bosonSettings?.pickerNaturalModels(selectedModelID: selectedModelID) ?? []
    }

    private var effectiveModelOption: BosonNaturalModelOption? {
        availableNaturalModels.first { $0.id == effectiveModelID }
    }

    private var missingSelectedModel: String? {
        guard let selectedModelID,
              !availableNaturalModels.contains(where: { $0.id == selectedModelID })
        else { return nil }
        return selectedModelID
    }

    private func followSystemModelLabel(_ settings: BosonVoiceSettings) -> String {
        let base = AppLocalization.string("跟随系统", locale: locale)
        guard let defaultModel = settings.defaultModelID, !defaultModel.isEmpty else {
            return base
        }
        let name = defaultModel == AssistantVoiceCallPreferences.higgsRealtimeRef
            ? "Higgs Realtime"
            : (settings.legacyModelLabel ?? defaultModel)
        return "\(base) · \(name)"
    }

    private func higgsVoiceLabel(_ voice: String) -> String {
        if voice == "default" {
            return AppLocalization.string("模型默认", locale: locale)
        }
        return voice
    }

    private var callSettings: some View {
        Section("语音通话") {
            if loadingVoiceSettings {
                Text("通话模型").redacted(reason: .placeholder)
            } else if voiceSettingsFailed, bosonSettings == nil {
                Text(AppLocalization.string("无法读取自然语音模型。", locale: locale))
                    .foregroundStyle(mobileTheme.danger)
                Button("重试") { Task { await loadVoiceSettings() } }
            } else if let settings = bosonSettings {
                Picker("通话模型", selection: $selectedNaturalModel) {
                    Text(followSystemModelLabel(settings)).tag("")
                    ForEach(availableNaturalModels) { model in
                        let suffix = model.tools == false
                            ? (isChineseLocale ? " · 仅对话" : " · Conversation only")
                            : ""
                        Text("\(model.name)\(suffix)").tag(model.id)
                    }
                    if let missing = missingSelectedModel {
                        let unavailable = isChineseLocale ? "不可用" : "Unavailable"
                        Text("\(missing) · \(unavailable)").tag(missing)
                    }
                }
                .accessibilityIdentifier("assistant-setting-call-model")
                .onChange(of: selectedNaturalModel) { saveNow() }

                if effectiveModelOption?.tools == false {
                    Text(AppLocalization.string("此模型仅支持语音交流，不能交办任务。", locale: locale))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }

                if isHiggsEffective {
                    Picker("声音", selection: $selectedHiggsVoice) {
                        let followVoice = AppLocalization.string("跟随系统音色", locale: locale)
                        Text("\(followVoice) · \(higgsVoiceLabel(settings.voice))").tag("")
                        ForEach(AssistantVoiceCallPreferences.higgsVoices, id: \.self) { voice in
                            Text(higgsVoiceLabel(voice)).tag(voice)
                        }
                    }
                    .accessibilityIdentifier("assistant-voice-choice")
                    .onChange(of: selectedHiggsVoice) { saveNow() }
                }
            }
            if CallKitPreferences.isToggleAvailable() {
                Toggle(isOn: $callKitEnabled) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("系统通话集成")
                        Text("支持锁屏通话控制、蓝牙按键与来电保持")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                }
                .accessibilityIdentifier("assistant-setting-voice-callkit")
            }
        }
    }

    private var modelSettings: some View {
        Section("对话模型") {
            if modelOptions.isLoading {
                Text("模型").redacted(reason: .placeholder)
            } else if let error = modelOptions.errorMessage {
                Text(error).foregroundStyle(mobileTheme.danger)
                Button("重试") { Task { await loadModelSettings() } }
            } else {
                Button {
                    modelPickerOpen = true
                } label: {
                    LabeledContent("模型", value: modelOptions.selectedModel?.localizedName(locale)
                        ?? (modelOptions.selectedModelID.isEmpty ? "" : modelOptions.selectedModelID))
                }
                .disabled(modelOptions.models.isEmpty)
                .accessibilityIdentifier("assistant-setting-model")
                if modelOptions.models.isEmpty {
                    Text("暂无可用模型").foregroundStyle(.secondary)
                }
            }
        }
    }

    private func loadModelSettings() async {
        await modelOptions.load(conversation, using: GatewayClient(configuration: configuration))
    }

    private func loadVoiceSettings() async {
        loadingVoiceSettings = true
        voiceSettingsFailed = false
        defer { loadingVoiceSettings = false }
        do {
            bosonSettings = try await GatewayClient(configuration: configuration).fetchBosonVoiceSettings()
        } catch {
            if !Task.isCancelled {
                voiceSettingsFailed = true
            }
        }
    }

    private func reloadProfile() async {
        loadingProfile = true
        defer { loadingProfile = false }
        do {
            if let updated = try await GatewayClient(configuration: configuration).fetchAssistant() {
                record = updated
                name = updated.displayName
                appearance = updated.appearance
                selectedNaturalModel = updated.voiceCallPreferences?.naturalModel ?? ""
                selectedHiggsVoice = updated.voiceCallPreferences?.higgsVoice ?? ""
                onSaved(updated)
                error = nil
            }
        } catch {
            if !Task.isCancelled {
                self.error = error.localizedDescription
            }
        }
    }

    private func uploadAvatar() async {
        guard let avatarItem, !uploadingAvatar else { return }
        uploadingAvatar = true
        defer { uploadingAvatar = false }
        do {
            guard let data = try await avatarItem.loadTransferable(type: Data.self), let image = UIImage(data: data),
                  let jpeg = image.jpegData(compressionQuality: 0.8), jpeg.count <= 512 * 1024
            else { throw GatewayClientError.server("头像不能超过 512 KB") }
            try await GatewayClient(configuration: configuration).uploadAssistantAvatar(data: jpeg)
            avatarPreview = image; appearance = "custom"
            await save()
        } catch { self.error = error.localizedDescription }
    }

    private var trimmedName: String {
        let value = String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(60))
        return value.isEmpty ? record.displayName : value
    }

    private var currentDraft: AssistantProfileDraft {
        AssistantProfileDraft(
            displayName: trimmedName,
            appearance: appearance,
            naturalModel: selectedModelID,
            higgsVoice: selectedHiggsVoiceID
        )
    }

    private var hasProfileChanges: Bool {
        currentDraft.hasChanges(from: record)
    }

    private func scheduleNameSave() {
        nameSaveTask?.cancel()
        guard loadedProfile, trimmedName != record.displayName else { return }
        nameSaveTask = Task {
            do { try await Task.sleep(for: .milliseconds(700)) } catch { return }
            await save()
        }
    }

    private func saveNow() {
        nameSaveTask?.cancel()
        Task { await save() }
    }

    private func applyProfile(record updated: AssistantRecord, draft: AssistantProfileDraft) {
        let shouldUpdateName = trimmedName != draft.displayName
        record = updated
        if shouldUpdateName {
            name = draft.displayName
        }
        appearance = draft.appearance
        selectedNaturalModel = draft.naturalModel ?? ""
        selectedHiggsVoice = draft.higgsVoice ?? ""
        onSaved(updated)
    }

    private func save() async {
        guard !loadingProfile, !saving, hasProfileChanges else { return }
        error = nil
        saving = true
        defer { saving = false }
        let client = GatewayClient(configuration: configuration)
        do {
            let result = try await AssistantProfileSaver.save(
                base: record,
                draft: currentDraft,
                fetchLatest: { try await client.fetchAssistant() },
                onRebased: { latest, rebased in
                    applyProfile(record: latest, draft: rebased)
                },
                update: { target, draft, patch in
                    try await client.updateAssistantProfile(
                        record: target,
                        displayName: draft.displayName,
                        appearance: draft.appearance,
                        voiceCallPreferences: patch
                    )
                }
            )
            applyProfile(record: result.record, draft: result.draft)
        } catch {
            self.error = error.localizedDescription
        }
    }
}
