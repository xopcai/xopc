// swiftlint:disable file_length
import PhotosUI
import SwiftUI

// swiftlint:disable:next type_body_length
struct AssistantProfileView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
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
    @State private var messageReactionsEnabled: Bool
    @State private var bosonSettings: BosonVoiceSettings?
    @State private var loadingVoiceSettings = true
    @State private var voiceSettingsFailed = false
    @State private var proactivitySettings: ProactivitySettings?
    @State private var avatarItem: PhotosPickerItem?
    @State private var avatarPreview: UIImage?
    @State private var uploadingAvatar = false
    @State private var appearanceExpanded = false
    @State private var loadingProfile = true
    @State private var loadedProfile = false
    @State private var saving = false
    @State private var savedWhisper = false
    @State private var savedWhisperTask: Task<Void, Never>?
    @State private var confirmingReset = false
    @State private var resetting = false
    @State private var modelOptions = AssistantOptionsState()
    @State private var modelPickerOpen = false
    @State private var nameSaveTask: Task<Void, Never>?
    @State private var error: String?

    init(
        configuration: GatewayConfiguration,
        record: AssistantRecord,
        conversation: ConversationSelection,
        onSaved: @escaping (AssistantRecord) -> Void,
        onModelSaved: @escaping (ConversationSelection) -> Void = { _ in },
        allowsConversationSharing: Bool = false
    ) {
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
        _messageReactionsEnabled = State(initialValue: record.messageReactionsEnabled == true)
    }

    var body: some View {
        NavigationStack {
            List {
                heroSection
                basicSection
                callSettings
                preferencesSection
                if let error {
                    errorSection(error)
                }
                if record.isReady {
                    resetSection
                }
            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden)
            .background(mobileTheme.canvas)
            .disabled(saving || loadingProfile || resetting)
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
                async let voiceTask: Void = loadVoiceSettings()
                async let proactivityTask: Void = loadProactivity()
                _ = await (voiceTask, proactivityTask)
            }
            .task {
                async let modelsTask: Void = loadModelSettings()
                async let policyTask: Void = modelOptions.loadInteractionPolicy(
                    for: conversation,
                    using: GatewayClient(configuration: configuration)
                )
                _ = await (modelsTask, policyTask)
            }
            .navigationDestination(isPresented: $modelPickerOpen) {
                AssistantOptionPicker(
                    configuration: configuration,
                    conversation: conversation,
                    state: modelOptions,
                    pickingModel: true,
                    onSave: { updated in
                        onModelSaved(updated)
                        flashSaved()
                    }
                )
            }
            .alert("开启新对话？", isPresented: $confirmingReset) {
                Button("取消", role: .cancel) {}
                Button("开启", role: .destructive) {
                    Task { await resetConversation() }
                }
            } message: {
                Text("当前对话记录将被归档，长期记忆与后台任务不受影响。")
            }
            .navigationTitle("助手设置")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    if saving || uploadingAvatar {
                        Text("正在保存…")
                            .mobileTextStyle(.caption)
                            .foregroundStyle(mobileTheme.secondary)
                    } else if savedWhisper {
                        Text("已保存")
                            .mobileTextStyle(.caption)
                            .foregroundStyle(mobileTheme.secondary)
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    MobileCloseButton(accessibilityID: "assistant-setting-close") {
                        nameSaveTask?.cancel()
                        Task {
                            if error != nil {
                                dismiss()
                                return
                            }
                            if hasProfileChanges {
                                await save()
                            }
                            if error == nil {
                                dismiss()
                            }
                        }
                    }
                    .disabled(saving || uploadingAvatar || resetting)
                }
            }
            .interactiveDismissDisabled(saving || uploadingAvatar || resetting || hasProfileChanges)
        }
    }

    private var previewRecord: AssistantRecord {
        AssistantRecord(
            agentId: record.agentId,
            conversationId: record.conversationId,
            state: record.state,
            displayName: trimmedName,
            appearance: appearance,
            revision: record.revision,
            userCallName: record.userCallName,
            voiceCallPreferences: record.voiceCallPreferences,
            errorMessage: record.errorMessage,
            transcriptId: record.transcriptId,
            messageReactionsEnabled: messageReactionsEnabled,
            messageReactionsAvailable: record.messageReactionsAvailable
        )
    }

    private var heroSection: some View {
        Section {
            VStack(spacing: 10) {
                Button {
                    MobileMotion.perform(reduceMotion: reduceMotion) {
                        appearanceExpanded.toggle()
                    }
                } label: {
                    Group {
                        if let avatarPreview, appearance == "custom" {
                            Image(uiImage: avatarPreview)
                                .resizable()
                                .scaledToFill()
                                .frame(width: 84, height: 84)
                                .clipShape(Circle())
                        } else {
                            AssistantAvatar(configuration: configuration, agent: previewRecord, size: 84, active: !reduceMotion)
                        }
                    }
                }
                .buttonStyle(.plain)
                .accessibilityLabel("上传头像")
                .accessibilityIdentifier("assistant-setting-avatar")
                .disabled(uploadingAvatar || saving || loadingProfile)

                Text(trimmedName)
                    .font(.title2.weight(.bold))
                    .foregroundStyle(mobileTheme.foreground)
                    .lineLimit(1)

                Button {
                    MobileMotion.perform(reduceMotion: reduceMotion) {
                        appearanceExpanded.toggle()
                    }
                } label: {
                    Text(appearanceExpanded ? "完成" : "编辑形象")
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(Color.accentColor)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 6)
                        .background(mobileTheme.panel, in: Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("assistant-edit-appearance")

                if appearanceExpanded {
                    appearanceStrip
                        .padding(.top, 6)
                }
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 6)
            .listRowBackground(Color.clear)
            .listRowInsets(EdgeInsets(top: 4, leading: 0, bottom: 4, trailing: 0))
        }
    }

    private var appearanceStrip: some View {
        let presets: [(id: String, title: String)] = [
            ("loopi", "Loopi"),
            ("loopi-curious", "好奇"),
            ("loopi-care", "温和")
        ]
        return HStack(spacing: 6) {
            ForEach(presets, id: \.id) { preset in
                let selected = appearance == preset.id
                Button {
                    appearance = preset.id
                    avatarPreview = nil
                    MobileMotion.perform(reduceMotion: reduceMotion) {
                        appearanceExpanded = false
                    }
                    saveNow()
                } label: {
                    VStack(spacing: 5) {
                        AssistantAvatar(
                            configuration: configuration,
                            agent: AssistantRecord(
                                agentId: record.agentId,
                                conversationId: record.conversationId,
                                state: record.state,
                                displayName: record.displayName,
                                appearance: preset.id,
                                revision: record.revision,
                                userCallName: nil,
                                voiceCallPreferences: nil,
                                errorMessage: nil
                            ),
                            size: 34,
                            active: false
                        )
                        Text(LocalizedStringKey(preset.title))
                            .font(.caption2.weight(selected ? .semibold : .regular))
                            .foregroundStyle(selected ? Color.accentColor : mobileTheme.secondary)
                            .lineLimit(1)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 8)
                    .background(
                        selected ? mobileTheme.accentSoft : Color.clear,
                        in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm), style: .continuous)
                    )
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("assistant-appearance-\(preset.id)")
            }

            PhotosPicker(selection: $avatarItem, matching: .images) {
                let selected = appearance == "custom"
                VStack(spacing: 5) {
                    Image(systemName: "photo")
                        .font(.subheadline)
                        .foregroundStyle(selected ? Color.accentColor : mobileTheme.secondary)
                        .frame(width: 34, height: 34)
                        .background(mobileTheme.canvas, in: Circle())
                    Text("照片")
                        .font(.caption2.weight(selected ? .semibold : .regular))
                        .foregroundStyle(selected ? Color.accentColor : mobileTheme.secondary)
                        .lineLimit(1)
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 8)
                .background(
                    selected ? mobileTheme.accentSoft : Color.clear,
                    in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm), style: .continuous)
                )
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("assistant-appearance-custom")
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 8)
        .background(
            mobileTheme.panel,
            in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous)
        )
    }

    private var basicSection: some View {
        Section {
            HStack(spacing: 12) {
                settingIcon("pencil", fill: mobileTheme.canvas, tint: mobileTheme.secondary)
                Text("名称")
                    .foregroundStyle(mobileTheme.foreground)
                Spacer(minLength: 12)
                TextField("名称", text: $name)
                    .multilineTextAlignment(.trailing)
                    .foregroundStyle(mobileTheme.secondary)
                    .textInputAutocapitalization(.words)
                    .onChange(of: name) { scheduleNameSave() }
                    .onSubmit { saveNow() }
                    .accessibilityIdentifier("assistant-setting-name")
            }

            if modelOptions.isLoading {
                HStack(spacing: 12) {
                    settingIcon("sparkles", fill: mobileTheme.accentSoft, tint: Color.accentColor)
                    Text("对话模型").redacted(reason: .placeholder)
                }
            } else if let modelError = modelOptions.errorMessage {
                inlineErrorRow(message: modelError) {
                    Task { await loadModelSettings() }
                }
            } else {
                Button {
                    modelPickerOpen = true
                } label: {
                    HStack(spacing: 12) {
                        settingIcon("sparkles", fill: mobileTheme.accentSoft, tint: Color.accentColor)
                        Text("对话模型")
                            .foregroundStyle(mobileTheme.foreground)
                        Spacer(minLength: 8)
                        Text(
                            modelOptions.models.isEmpty
                                ? AppLocalization.string("暂无可用模型", locale: locale)
                                : (modelOptions.selectedModel?.localizedName(locale)
                                    ?? (modelOptions.selectedModelID.isEmpty ? "" : modelOptions.selectedModelID))
                        )
                        .foregroundStyle(mobileTheme.secondary)
                        .lineLimit(1)
                        Image(systemName: "chevron.right")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.tertiary)
                    }
                }
                .disabled(modelOptions.models.isEmpty)
                .accessibilityIdentifier("assistant-setting-model")
            }

            if record.messageReactionsAvailable == true {
                Toggle(isOn: $messageReactionsEnabled) {
                    HStack(spacing: 12) {
                        settingIcon("face.smiling", fill: mobileTheme.canvas, tint: mobileTheme.secondary)
                        Text("消息表情")
                            .foregroundStyle(mobileTheme.foreground)
                    }
                }
                .onChange(of: messageReactionsEnabled) { saveNow() }
                .accessibilityIdentifier("assistant-setting-message-reactions")
            }
        }
    }

    private var preferencesSection: some View {
        Section("偏好与记忆") {
            NavigationLink {
                AssistantProactivityView(
                    configuration: configuration,
                    settings: $proactivitySettings,
                    onSaved: { flashSaved() }
                )
            } label: {
                HStack(spacing: 12) {
                    settingIcon("bell", fill: mobileTheme.accentSoft, tint: Color.accentColor)
                    Text("主动跟进")
                        .foregroundStyle(mobileTheme.foreground)
                    Spacer(minLength: 8)
                    if let mode = proactivitySettings?.mode {
                        Text(proactivityModeLabel(mode))
                            .foregroundStyle(mobileTheme.secondary)
                    }
                }
            }
            .accessibilityIdentifier("assistant-setting-proactivity")

            NavigationLink {
                UserUnderstandingView(configuration: configuration, initialSection: 2)
            } label: {
                HStack(spacing: 12) {
                    settingIcon("brain", fill: mobileTheme.accentSoft, tint: Color.accentColor)
                    Text("记忆与隐私")
                        .foregroundStyle(mobileTheme.foreground)
                }
            }
            .accessibilityIdentifier("assistant-setting-memory")

            NavigationLink {
                AssistantApprovalPolicyView(
                    configuration: configuration,
                    conversation: conversation,
                    options: modelOptions,
                    isRunBusy: false
                )
            } label: {
                HStack(spacing: 12) {
                    settingIcon("checkmark.shield", fill: mobileTheme.warningFill, tint: mobileTheme.warningForeground)
                    Text("操作审批")
                        .foregroundStyle(mobileTheme.foreground)
                    Spacer(minLength: 8)
                    Text(approvalTierShortLabel(modelOptions.approvalTier))
                        .foregroundStyle(mobileTheme.secondary)
                }
            }
            .accessibilityIdentifier("assistant-setting-approval")
        }
    }

    private var resetSection: some View {
        Section {
            Button(role: .destructive) {
                confirmingReset = true
            } label: {
                Text("开启新对话")
                    .frame(maxWidth: .infinity, alignment: .center)
            }
            .disabled(resetting || saving)
            .accessibilityIdentifier("assistant-setting-reset")
        }
    }

    private func errorSection(_ message: String) -> some View {
        Section {
            inlineErrorRow(message: message) { saveNow() }
        }
    }

    private func settingIcon(_ systemName: String, fill: Color, tint: Color) -> some View {
        Image(systemName: systemName)
            .font(.footnote.weight(.semibold))
            .foregroundStyle(tint)
            .frame(width: 28, height: 28)
            .background(fill, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
            .accessibilityHidden(true)
    }

    private func inlineErrorRow(message: String, onRetry: @escaping () -> Void) -> some View {
        HStack(spacing: 10) {
            settingIcon("exclamationmark.circle", fill: mobileTheme.dangerSoft, tint: mobileTheme.danger)
            Text(message)
                .font(.subheadline)
                .foregroundStyle(mobileTheme.foreground)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 8)
            Button("重试", action: onRetry)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Color.accentColor)
                .padding(.horizontal, 12)
                .padding(.vertical, 5)
                .background(mobileTheme.accentSoft, in: Capsule())
                .buttonStyle(.plain)
        }
    }

    private func proactivityModeLabel(_ mode: String) -> String {
        switch mode {
        case "off": AppLocalization.string("关闭", locale: locale)
        case "follow_up": AppLocalization.string("仅跟进", locale: locale)
        default: AppLocalization.string("适度", locale: locale)
        }
    }

    private func approvalTierShortLabel(_ tier: ApprovalTier) -> String {
        switch tier {
        case .ask: isChineseLocale ? "每次询问" : "Always ask"
        case .auto: isChineseLocale ? "智能" : "Smart"
        case .full: isChineseLocale ? "自动" : "Automatic"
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
        let modelName = defaultModel == AssistantVoiceCallPreferences.higgsRealtimeRef
            ? "Higgs Realtime"
            : (settings.legacyModelLabel ?? defaultModel)
        return "\(base) · \(modelName)"
    }

    private func higgsVoiceLabel(_ voice: String) -> String {
        if voice == "default" {
            return AppLocalization.string("模型默认", locale: locale)
        }
        return voice
    }

    private var voiceSectionFooter: String? {
        if effectiveModelOption?.tools == false {
            return AppLocalization.string("此模型仅支持语音交流，不能交办任务。", locale: locale)
        }
        if CallKitPreferences.isToggleAvailable() {
            return AppLocalization.string("支持锁屏通话控制、蓝牙按键与来电保持", locale: locale)
        }
        return nil
    }

    private var callSettings: some View {
        Section {
            if loadingVoiceSettings {
                HStack(spacing: 12) {
                    settingIcon("waveform", fill: mobileTheme.successSoft, tint: mobileTheme.success)
                    Text("通话模型").redacted(reason: .placeholder)
                }
            } else if voiceSettingsFailed, bosonSettings == nil {
                inlineErrorRow(message: AppLocalization.string("无法读取自然语音模型。", locale: locale)) {
                    Task { await loadVoiceSettings() }
                }
            } else if let settings = bosonSettings {
                Picker(selection: $selectedNaturalModel) {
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
                } label: {
                    HStack(spacing: 12) {
                        settingIcon("waveform", fill: mobileTheme.successSoft, tint: mobileTheme.success)
                        Text("通话模型")
                            .foregroundStyle(mobileTheme.foreground)
                    }
                }
                .accessibilityIdentifier("assistant-setting-call-model")
                .onChange(of: selectedNaturalModel) { saveNow() }

                if isHiggsEffective {
                    Picker(selection: $selectedHiggsVoice) {
                        let followVoice = AppLocalization.string("跟随系统音色", locale: locale)
                        Text("\(followVoice) · \(higgsVoiceLabel(settings.voice))").tag("")
                        ForEach(AssistantVoiceCallPreferences.higgsVoices, id: \.self) { voice in
                            Text(higgsVoiceLabel(voice)).tag(voice)
                        }
                    } label: {
                        HStack(spacing: 12) {
                            settingIcon("speaker.wave.2", fill: mobileTheme.canvas, tint: mobileTheme.secondary)
                            Text("声音")
                                .foregroundStyle(mobileTheme.foreground)
                        }
                    }
                    .accessibilityIdentifier("assistant-voice-choice")
                    .onChange(of: selectedHiggsVoice) { saveNow() }
                }
            }
            if CallKitPreferences.isToggleAvailable() {
                Toggle(isOn: $callKitEnabled) {
                    HStack(spacing: 12) {
                        settingIcon("phone", fill: mobileTheme.canvas, tint: mobileTheme.secondary)
                        Text("系统通话集成")
                            .foregroundStyle(mobileTheme.foreground)
                    }
                }
                .accessibilityIdentifier("assistant-setting-voice-callkit")
            }
        } header: {
            Text("语音通话")
        } footer: {
            if let voiceSectionFooter {
                Text(voiceSectionFooter)
                    .foregroundStyle(effectiveModelOption?.tools == false ? mobileTheme.warningForeground : mobileTheme.secondary)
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

    private func loadProactivity() async {
        do {
            proactivitySettings = try await GatewayClient(configuration: configuration).fetchProactivitySettings()
        } catch {
            // Proactivity settings remain optional and reloadable inside the detail view.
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
                messageReactionsEnabled = updated.messageReactionsEnabled == true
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
            guard let data = try await avatarItem.loadTransferable(type: Data.self),
                  let image = UIImage(data: data),
                  let jpeg = image.jpegData(compressionQuality: 0.8),
                  jpeg.count <= 512 * 1024
            else {
                throw GatewayClientError.server("头像不能超过 512 KB")
            }
            try await GatewayClient(configuration: configuration).uploadAssistantAvatar(data: jpeg)
            AssistantAvatarCache.shared.storeUploadedAssistantAvatar(
                image: image,
                data: jpeg,
                configuration: configuration,
                agentID: record.agentId,
                revision: record.revision
            )
            avatarPreview = image
            appearance = "custom"
            MobileMotion.perform(reduceMotion: reduceMotion) {
                appearanceExpanded = false
            }
            await save()
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func resetConversation() async {
        guard !resetting else { return }
        resetting = true
        error = nil
        defer { resetting = false }
        do {
            let updated = try await GatewayClient(configuration: configuration)
                .resetAssistantConversation(expectedTranscriptId: record.transcriptId)
            if let updated {
                record = updated
                onSaved(updated)
            }
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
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
            higgsVoice: selectedHiggsVoiceID,
            messageReactionsEnabled: record.messageReactionsAvailable == true ? messageReactionsEnabled : nil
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

    private func flashSaved() {
        savedWhisperTask?.cancel()
        savedWhisper = true
        savedWhisperTask = Task {
            do { try await Task.sleep(for: .milliseconds(1500)) } catch { return }
            savedWhisper = false
        }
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
        if let reactions = updated.messageReactionsEnabled {
            messageReactionsEnabled = reactions
        }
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
                        voiceCallPreferences: patch,
                        messageReactionsEnabled: draft.messageReactionsEnabled
                    )
                }
            )
            applyProfile(record: result.record, draft: result.draft)
            flashSaved()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

private struct ProactivityOption: Identifiable {
    let id: String
    let title: String
    let subtitle: String
}

private struct AssistantProactivityView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.dismiss) private var dismiss
    @Environment(\.locale) private var locale
    let configuration: GatewayConfiguration
    @Binding var settings: ProactivitySettings?
    let onSaved: () -> Void

    @State private var loading = false
    @State private var saving = false
    @State private var errorMessage: String?

    private var isZh: Bool {
        locale.language.languageCode?.identifier == "zh"
    }

    private var options: [ProactivityOption] {
        [
            ProactivityOption(id: "off", title: isZh ? "关闭" : "Off", subtitle: isZh ? "仅在需要你决定或任务完成时通知。" : "Notify only for decisions or completed work."),
            ProactivityOption(id: "follow_up", title: isZh ? "仅跟进" : "Follow-Up", subtitle: isZh ? "仅跟进你明确交办的事项。" : "Follow up only on items you asked to track."),
            ProactivityOption(id: "balanced", title: isZh ? "适度" : "Balanced", subtitle: isZh ? "关键节点即时通知，日常进展合并摘要。" : "Key updates live, routine items batched.")
        ]
    }

    var body: some View {
        List {
            if loading, settings == nil {
                Section {
                    Text("主动跟进").redacted(reason: .placeholder)
                }
            } else if let current = settings {
                Section {
                    ForEach(options) { item in
                        Button {
                            Task { await select(mode: item.id, base: current) }
                        } label: {
                            HStack(spacing: 12) {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(item.title)
                                        .foregroundStyle(mobileTheme.foreground)
                                    Text(item.subtitle)
                                        .mobileTextStyle(.footnote)
                                        .foregroundStyle(mobileTheme.secondary)
                                }
                                Spacer(minLength: 8)
                                if current.mode == item.id {
                                    Image(systemName: "checkmark")
                                        .font(.body.weight(.semibold))
                                        .foregroundStyle(Color.accentColor)
                                }
                            }
                            .padding(.vertical, 2)
                        }
                        .disabled(saving)
                        .accessibilityIdentifier("assistant-proactivity-mode-\(item.id)")
                    }
                }
            } else if let errorMessage {
                Section {
                    Text(errorMessage).foregroundStyle(mobileTheme.danger)
                    Button("重试") { Task { await load() } }
                }
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background(mobileTheme.canvas)
        .navigationTitle("主动跟进")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            if settings == nil {
                await load()
            }
        }
    }

    private func load() async {
        loading = true
        errorMessage = nil
        defer { loading = false }
        do {
            settings = try await GatewayClient(configuration: configuration).fetchProactivitySettings()
        } catch {
            if !Task.isCancelled {
                errorMessage = error.localizedDescription
            }
        }
    }

    private func select(mode: String, base: ProactivitySettings) async {
        guard !saving else { return }
        if base.mode == mode {
            dismiss()
            return
        }
        saving = true
        errorMessage = nil
        defer { saving = false }
        do {
            var next = base
            next.mode = mode
            settings = try await GatewayClient(configuration: configuration).updateProactivitySettings(next)
            onSaved()
            dismiss()
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
