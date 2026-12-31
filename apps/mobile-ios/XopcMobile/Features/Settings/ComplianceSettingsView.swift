import SwiftUI

struct ComplianceSettingsView: View {
    let configuration: GatewayConfiguration

    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    @State private var showDisclosureSheet = false
    @State private var showReportSheet = false
    @State private var reportCategory = "unlabeled"
    @State private var reportDetail = ""
    @State private var reportSubmitted = false

    private var store: ComplianceStore {
        ComplianceStore.shared
    }

    private var isChinese: Bool {
        locale.language.languageCode?.identifier == "zh"
    }

    var body: some View {
        let config = store.config
        let policy = store.policy

        List {
            Section {
                LabeledContent(isChinese ? "当前生效档位" : "Active Profile") {
                    Text(verbatim: profileTitle(policy.profile))
                        .fontWeight(.semibold)
                        .foregroundStyle(mobileTheme.action)
                }
                LabeledContent(isChinese ? "生效来源" : "Resolution Source") {
                    Text(verbatim: sourceTitle(config.source))
                        .foregroundStyle(.secondary)
                }
                if config.locked {
                    Label(
                        isChinese ? "管理员已通过环境变量锁定合规档位" : "Profile is locked by administrator policy",
                        systemImage: "lock.fill"
                    )
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                }
            } header: {
                Text(isChinese ? "合规状态" : "Status")
            }

            Section {
                ForEach(config.availableProfiles) { option in
                    Button {
                        Task { await store.updateProfile(option.id, configuration: configuration) }
                    } label: {
                        HStack(alignment: .top, spacing: 12) {
                            VStack(alignment: .leading, spacing: 3) {
                                Text(verbatim: profileOptionTitle(option))
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(mobileTheme.foreground)
                                Text(verbatim: profileOptionDescription(option))
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                            Spacer(minLength: 8)
                            if config.profile == option.id {
                                Image(systemName: "checkmark.circle.fill")
                                    .foregroundStyle(mobileTheme.action)
                            } else {
                                Image(systemName: "circle")
                                    .foregroundStyle(.tertiary)
                            }
                        }
                        .padding(.vertical, 2)
                    }
                    .buttonStyle(.plain)
                    .disabled(config.locked || store.saving)
                    .accessibilityIdentifier("compliance-profile-\(option.id)")
                }
            } header: {
                Text(isChinese ? "合规档位（与 Web 实时同步）" : "Compliance Profile (Synced with Web)")
            } footer: {
                Text(isChinese
                    ? "修改会同步写入 Gateway 配置，并通过实时事件推送到所有已连接设备。"
                    : "Changes update Gateway config and sync immediately to all connected clients.")
            }

            Section {
                LabeledContent("ContentProducer") {
                    Text(verbatim: policy.identity.contentProducer)
                        .font(.footnote.monospaced())
                        .foregroundStyle(.secondary)
                }
                LabeledContent("ContentPropagator") {
                    Text(verbatim: policy.identity.contentPropagator)
                        .font(.footnote.monospaced())
                        .foregroundStyle(.secondary)
                }
                LabeledContent(isChinese ? "隐式元数据" : "Implicit Metadata") {
                    Text(verbatim: policy.media.embedImplicitMetadata)
                        .font(.footnote.monospaced())
                        .foregroundStyle(.secondary)
                }
                Button {
                    store.playAudioCuePreview()
                } label: {
                    Label(
                        isChinese ? "试听锁屏 800Hz \"AI\" 提示音" : "Preview 800Hz \"AI\" Lockscreen Cue",
                        systemImage: "waveform"
                    )
                }
                .accessibilityIdentifier("compliance-audio-cue-preview")
            } header: {
                Text(isChinese ? "GB 45438 标识参数" : "GB 45438 Metadata & Cue")
            }

            Section {
                Button {
                    showDisclosureSheet = true
                } label: {
                    Label(
                        isChinese ? "AI 生成内容标识说明" : "AIGC Labeling Disclosure",
                        systemImage: "doc.text.magnifyingglass"
                    )
                }
                .accessibilityIdentifier("compliance-disclosure-doc")

                Button {
                    reportSubmitted = false
                    showReportSheet = true
                } label: {
                    Label(
                        isChinese ? "举报不良或未标识 AI 内容" : "Report Unlabeled / Harmful AI Content",
                        systemImage: "exclamationmark.bubble"
                    )
                }
                .accessibilityIdentifier("compliance-report-entry")
            } header: {
                Text(isChinese ? "透明与监督" : "Transparency & Reporting")
            }

            if let error = store.lastError {
                Section {
                    Text(verbatim: error)
                        .font(.footnote)
                        .foregroundStyle(mobileTheme.danger)
                }
            }
        }
        .listSectionSpacing(16)
        .mobilePageTitle(Text(verbatim: isChinese ? "内容标识与合规" : "Content Compliance"))
        .task(id: configuration) {
            await store.refresh(configuration: configuration)
        }
        .sheet(isPresented: $showDisclosureSheet) {
            disclosureSheet
        }
        .sheet(isPresented: $showReportSheet) {
            reportSheet
        }
    }

    private var disclosureSheet: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    Text(isChinese ? "人工智能生成合成内容标识说明" : "AI-Generated Content Labeling Disclosure")
                        .font(.headline)
                    Text(disclosureSummary)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                    Text(isChinese
                        ? "AI 生成内容仅供参考，请勿直接将其作为医疗、法律或财务等关键决策的唯一依据。禁止恶意去除、篡改或隐匿生成合成标识。"
                        : "AI-generated outputs are for reference only. Please verify critical information before acting and do not strip or tamper with provenance metadata.")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
                .padding(20)
            }
            .navigationTitle(isChinese ? "标识说明" : "Disclosure")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(isChinese ? "关闭" : "Close") { showDisclosureSheet = false }
                }
            }
        }
        .presentationDetents([.medium])
    }

    private var reportSheet: some View {
        NavigationStack {
            Form {
                Section(isChinese ? "问题类型" : "Category") {
                    Picker(isChinese ? "类型" : "Type", selection: $reportCategory) {
                        Text(isChinese ? "缺少或错误的 AI 标识" : "Missing or incorrect AI label").tag("unlabeled")
                        Text(isChinese ? "有害或违规生成内容" : "Harmful or policy-violating output").tag("harmful")
                        Text(isChinese ? "虚假信息或误导" : "Misinformation or misleading output").tag("misleading")
                    }
                }
                Section(isChinese ? "补充说明" : "Details") {
                    TextField(isChinese ? "请描述出现问题的页面或内容…" : "Describe the screen or content…", text: $reportDetail, axis: .vertical)
                        .lineLimit(3 ... 6)
                }
                Section {
                    Button {
                        reportSubmitted = true
                        reportDetail = ""
                    } label: {
                        Text(reportSubmitted
                            ? (isChinese ? "已记录反馈" : "Report Recorded")
                            : (isChinese ? "提交反馈" : "Submit Report"))
                            .frame(maxWidth: .infinity)
                    }
                    .disabled(reportSubmitted)
                }
            }
            .navigationTitle(isChinese ? "举报与反馈" : "Report & Feedback")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(isChinese ? "关闭" : "Close") { showReportSheet = false }
                }
            }
        }
        .presentationDetents([.medium])
    }
}

private extension ComplianceSettingsView {
    var disclosureSummary: String {
        if isChinese {
            return "xopc 遵循《人工智能生成合成内容标识办法》及 GB 45438—2025 要求，在对话界面、生成图片/视频/音乐、实时语音与通话摘要中展示显式标识，并在导出文件元数据中嵌入包含 ContentProducer 与 ProduceID 的隐式标识。"
        }
        return [
            "xopc displays explicit labels across chats, generated media, live voice calls, and call summaries,",
            "and embeds GB 45438 implicit metadata in exported files when enabled by the active compliance profile."
        ].joined(separator: " ")
    }

    func profileTitle(_ id: String) -> String {
        switch id {
        case "cn-gb45438": isChinese ? "中国国标 (cn-gb45438)" : "China GB 45438"
        case "minimal": isChinese ? "基础透明 (minimal)" : "Minimal"
        case "off": isChinese ? "已关闭 (off)" : "Off"
        default: isChinese ? "自动 (auto)" : "Auto"
        }
    }

    func sourceTitle(_ source: String) -> String {
        switch source {
        case "env_locked": isChinese ? "环境变量锁定" : "Env locked"
        case "env": isChinese ? "环境变量" : "Environment"
        case "config": isChinese ? "配置文件" : "Config"
        case "platform_region": isChinese ? "云端区域自动匹配" : "Platform region"
        default: isChinese ? "默认值" : "Default"
        }
    }

    func profileOptionTitle(_ option: ComplianceProfileOption) -> String {
        switch option.id {
        case "auto": isChinese ? "自动匹配（推荐）" : "Auto (Recommended)"
        case "cn-gb45438": isChinese ? "中国国标合规 (cn-gb45438)" : "China GB 45438 (cn-gb45438)"
        case "minimal": isChinese ? "基础透明 (minimal)" : "Minimal (minimal)"
        case "off": isChinese ? "关闭 (off)" : "Off (off)"
        default: option.label
        }
    }

    func profileOptionDescription(_ option: ComplianceProfileOption) -> String {
        switch option.id {
        case "auto":
            isChinese ? "本地安装默认关闭；xopc Cloud 部署按区域自动匹配（中国区启用国标合规，海外区启用基础透明）。" : option.description
        case "cn-gb45438":
            isChinese ? "全场景显式标识、全量文件隐式元数据与锁屏 800Hz 语音提示音。" : option.description
        case "minimal":
            isChinese ? "柔和对话提示与生成媒体预览徽章，不打扰推送与语音。" : option.description
        case "off":
            isChinese ? "关闭全部显式与隐式合规标识（仅限私有开发自用）。" : option.description
        default:
            option.description
        }
    }
}
