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
    @State private var record: AssistantRecord
    @State private var name: String
    @State private var appearance: String
    @State private var callMode: AssistantCallMode
    @State private var voiceExpanded = false
    @State private var choosingCallMode = false
    @State private var greetingEnabled: Bool
    @State private var selectedVoice: String
    @State private var voiceProvider: String?
    @State private var voiceModel: String?
    @State private var voiceOptions: [AssistantVoiceOption] = []
    @State private var avatarItem: PhotosPickerItem?
    @State private var avatarPreview: UIImage?
    @State private var uploadingAvatar = false
    @State private var showingShare = false
    @State private var loadingVoices = true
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
        _callMode = State(initialValue: record.voiceCallPreferences?.enginePreference ?? .auto)
        _greetingEnabled = State(initialValue: record.voiceCallPreferences?.openingGreetingEnabled ?? true)
        _selectedVoice = State(initialValue: record.voicePreference?.voice == "default" ? "" : record.voicePreference?.voice ?? "")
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
                await loadVoices()
            }
            .task { await loadModelSettings() }
            .navigationDestination(isPresented: $choosingCallMode) {
                List {
                    ForEach(AssistantCallMode.allCases) { mode in
                        Button {
                            callMode = mode
                            choosingCallMode = false
                            saveNow()
                        } label: {
                            HStack {
                                Text(callModeTitle(mode))
                                Spacer()
                                if mode == callMode {
                                    Image(systemName: "checkmark")
                                }
                            }
                        }
                    }
                }
                .navigationTitle("通话模式")
                .navigationBarTitleDisplayMode(.inline)
            }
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

    private func callModeTitle(_ mode: AssistantCallMode) -> LocalizedStringKey {
        switch mode {
        case .auto: "自动选择"
        case .natural: "直接对话"
        case .assistant: "语音助手"
        }
    }

    private var callSettings: some View {
        Section("语音通话") {
            Button {
                choosingCallMode = true
            } label: {
                LabeledContent("通话模式") { Text(callModeTitle(callMode)) }
            }
            .accessibilityIdentifier("assistant-setting-call-mode")
            if callMode != .natural {
                DisclosureGroup("声音与问候", isExpanded: $voiceExpanded) {
                    if loadingVoices {
                        Text("音色").redacted(reason: .placeholder)
                    } else if voiceOptions.isEmpty {
                        Button("刷新音色") { Task { await loadVoices() } }
                    } else {
                        Picker("音色", selection: $selectedVoice) {
                            Text("默认声音").tag("")
                            ForEach(voiceOptions.filter { $0.id != "default" }) { option in
                                Text(option.displayNames?[locale.language.languageCode?.identifier == "zh" ? "zh-CN" : "en"] ?? option.name)
                                    .tag(option.id)
                            }
                            if let current = record.voicePreference, current.voice != "default", !voiceOptions.contains(where: { $0.id == current.voice }) {
                                Text(current.voice).tag(current.voice)
                            }
                        }
                        .accessibilityIdentifier("assistant-voice-choice")
                        .onChange(of: selectedVoice) { saveNow() }
                    }
                    if record.voiceCallPreferences != nil {
                        Toggle(locale.language.languageCode?.identifier == "zh" ? "连接时打招呼" : "Greet me when connected",
                               isOn: $greetingEnabled)
                            .onChange(of: greetingEnabled) { saveNow() }
                    }
                }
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

    private func loadVoices() async {
        loadingVoices = true
        defer { loadingVoices = false }
        do {
            if let options = try await GatewayClient(configuration: configuration).assistantVoiceOptions() {
                voiceProvider = options.provider
                voiceModel = options.model
                voiceOptions = options.voices
            }
        } catch { self.error = error.localizedDescription }
    }

    private func reloadProfile() async {
        loadingProfile = true
        defer { loadingProfile = false }
        do {
            if let updated = try await GatewayClient(configuration: configuration).fetchAssistant() {
                record = updated
                name = updated.displayName
                appearance = updated.appearance
                callMode = updated.voiceCallPreferences?.enginePreference ?? .auto
                greetingEnabled = updated.voiceCallPreferences?.openingGreetingEnabled ?? true
                selectedVoice = updated.voicePreference?.voice == "default" ? "" : updated.voicePreference?.voice ?? ""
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

    private var hasProfileChanges: Bool {
        trimmedName != record.displayName || appearance != record.appearance
            || callMode != (record.voiceCallPreferences?.enginePreference ?? .auto)
            || greetingEnabled != (record.voiceCallPreferences?.openingGreetingEnabled ?? true)
            || selectedVoice != savedVoice
    }

    private var savedVoice: String {
        record.voicePreference?.voice == "default" ? "" : record.voicePreference?.voice ?? ""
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

    private func save() async {
        guard !loadingProfile, !saving, hasProfileChanges else { return }
        error = nil
        saving = true
        defer { saving = false }
        let voicePreference: AssistantVoicePreference? = if selectedVoice == record.voicePreference?.voice
            || (selectedVoice.isEmpty && record.voicePreference?.voice == "default")
        {
            record.voicePreference
        } else if let voiceProvider, let voiceModel {
            selectedVoice.isEmpty ? nil : AssistantVoicePreference(
                provider: voiceProvider, model: voiceModel, voice: selectedVoice
            )
        } else {
            record.voicePreference
        }
        do {
            let updated = try await GatewayClient(configuration: configuration).updateAssistantProfile(
                record: record,
                displayName: trimmedName,
                appearance: appearance,
                voicePreference: voicePreference,
                openingGreetingEnabled: greetingEnabled,
                callMode: callMode
            )
            record = updated
            onSaved(updated)
        } catch {
            self.error = error.localizedDescription
        }
    }
}
