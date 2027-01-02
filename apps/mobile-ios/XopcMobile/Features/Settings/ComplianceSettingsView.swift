import SwiftUI

// swiftlint:disable:next type_body_length
struct ComplianceSettingsView: View {
    let configuration: GatewayConfiguration

    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    @State private var showDisclosureSheet = false
    @State private var showReportSheet = false
    @State private var metadataExpanded = false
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
            // 1. Effective Policy Hero Card
            Section {
                VStack(alignment: .leading, spacing: 12) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(isChinese ? "当前生效策略" : "Effective Policy")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        HStack(spacing: 8) {
                            Text(verbatim: effectiveTitle(policy.profile))
                                .font(.title3.weight(.semibold))
                                .foregroundStyle(mobileTheme.foreground)
                            Text(verbatim: statusBadgeTitle(config: config, policy: policy))
                                .font(.caption2.weight(.medium))
                                .padding(.horizontal, 8)
                                .padding(.vertical, 3)
                                .background(statusBadgeFill(config: config, policy: policy), in: Capsule())
                                .foregroundStyle(statusBadgeForeground(config: config, policy: policy))
                        }
                    }

                    Text(verbatim: effectiveSummary(config: config, policy: policy))
                        .font(.footnote)
                        .foregroundStyle(.secondary)

                    // 2x2 Capability Matrix
                    let columns = [GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8)]
                    LazyVGrid(columns: columns, spacing: 8) {
                        capabilityTile(
                            label: isChinese ? "对话底部提示" : "Chat Notice",
                            value: chatNoticeValue(policy.chat.persistentNotice),
                            enabled: policy.chat.persistentNotice != "off"
                        )
                        capabilityTile(
                            label: isChinese ? "媒体预览徽章" : "Media Labels",
                            value: mediaLabelValue(policy.media),
                            enabled: policy.media.explicitPreviewBadge || policy.media.explicitDownloadWatermark
                        )
                        capabilityTile(
                            label: isChinese ? "隐式元数据" : "Implicit Meta",
                            value: implicitMetaValue(policy.media.embedImplicitMetadata),
                            enabled: policy.media.embedImplicitMetadata != "off"
                        )
                        capabilityTile(
                            label: isChinese ? "锁屏语音提示" : "Lockscreen Cue",
                            value: policy.voice.audioOnlyCue != "off"
                                ? (isChinese ? "800Hz 播报" : "800Hz Morse")
                                : (isChinese ? "关闭" : "Off"),
                            enabled: policy.voice.audioOnlyCue != "off"
                        )
                    }

                    Text(
                        isChinese
                            ? "合规策略由服务端统一管理，如需调整请前往 Web 控制台或 Gateway 配置。"
                            : "Compliance policy is managed by your Gateway. Adjust it in the Web console or server config."
                    )
                    .font(.caption2)
                    .foregroundStyle(.tertiary)
                }
                .padding(.vertical, 4)
            }

            // 2. Audio Cue & Collapsible Technical Metadata
            Section {
                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 5) {
                        Text(isChinese ? "锁屏 800Hz \"AI\" 提示音" : "800Hz \"AI\" Lockscreen Cue")
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(mobileTheme.foreground)
                        HStack(spacing: 8) {
                            HStack(spacing: 3) {
                                Capsule().fill(store.playingCue ? mobileTheme.action : mobileTheme.tertiary).frame(width: 4, height: 4)
                                Capsule().fill(store.playingCue ? mobileTheme.action : mobileTheme.tertiary).frame(width: 12, height: 4)
                                Spacer().frame(width: 2)
                                Capsule().fill(store.playingCue ? mobileTheme.action : mobileTheme.tertiary).frame(width: 4, height: 4)
                                Capsule().fill(store.playingCue ? mobileTheme.action : mobileTheme.tertiary).frame(width: 4, height: 4)
                            }
                            .padding(.horizontal, 6)
                            .padding(.vertical, 4)
                            .background(mobileTheme.input, in: RoundedRectangle(cornerRadius: 6))

                            Text(policy.voice.audioOnlyCue != "off"
                                ? (isChinese ? "锁屏语音时自动播报" : "Active on lockscreen calls")
                                : (isChinese ? "当前档位未启用自动播报" : "Inactive in current profile"))
                                .font(.caption2)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }
                    }
                    Spacer(minLength: 4)
                    Button {
                        store.playAudioCuePreview()
                    } label: {
                        HStack(spacing: 4) {
                            Image(systemName: store.playingCue ? "waveform" : "play.fill")
                                .font(.caption2)
                            Text(store.playingCue
                                ? (isChinese ? "播放中" : "Playing")
                                : (isChinese ? "试听" : "Preview"))
                                .font(.caption.weight(.medium))
                        }
                        .padding(.horizontal, 12)
                        .padding(.vertical, 6)
                        .background(store.playingCue ? mobileTheme.accentSoft : mobileTheme.input, in: Capsule())
                        .foregroundStyle(store.playingCue ? mobileTheme.actionFg : mobileTheme.foreground)
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("compliance-audio-cue-preview")
                }
                .padding(.vertical, 2)

                DisclosureGroup(isExpanded: $metadataExpanded) {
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
                    LabeledContent(isChinese ? "隐式元数据策略" : "Implicit Metadata") {
                        Text(verbatim: policy.media.embedImplicitMetadata)
                            .font(.footnote.monospaced())
                            .foregroundStyle(.secondary)
                    }
                    LabeledContent(isChinese ? "策略来源" : "Resolution Source") {
                        Text(verbatim: config.source)
                            .font(.footnote.monospaced())
                            .foregroundStyle(.secondary)
                    }
                } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(isChinese ? "GB 45438 标识元数据" : "GB 45438 Provenance Metadata")
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(mobileTheme.foreground)
                        Text(verbatim: "\(policy.identity.contentProducer) · \(isChinese ? "隐式策略" : "Implicit") \(policy.media.embedImplicitMetadata)")
                            .font(.caption2.monospaced())
                            .foregroundStyle(.secondary)
                    }
                }
            } header: {
                Text(isChinese ? "标识参数与听觉提示" : "Metadata & Audio Cue")
            }

            // 4. Transparency & Reporting
            Section {
                Button {
                    showDisclosureSheet = true
                } label: {
                    HStack(spacing: 12) {
                        Image(systemName: "doc.text")
                            .font(.subheadline)
                            .frame(width: 30, height: 30)
                            .background(mobileTheme.input, in: RoundedRectangle(cornerRadius: 8))
                            .foregroundStyle(mobileTheme.secondary)
                        Text(isChinese ? "AI 生成内容标识说明" : "AIGC Labeling Disclosure")
                            .foregroundStyle(mobileTheme.foreground)
                        Spacer()
                        Image(systemName: "chevron.right")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.tertiary)
                    }
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("compliance-disclosure-doc")

                Button {
                    reportSubmitted = false
                    showReportSheet = true
                } label: {
                    HStack(spacing: 12) {
                        Image(systemName: "exclamationmark.shield")
                            .font(.subheadline)
                            .frame(width: 30, height: 30)
                            .background(mobileTheme.attention, in: RoundedRectangle(cornerRadius: 8))
                            .foregroundStyle(mobileTheme.onAttention)
                        Text(isChinese ? "举报不良或未标识 AI 内容" : "Report Unlabeled / Harmful AI Content")
                            .foregroundStyle(mobileTheme.foreground)
                        Spacer()
                        Image(systemName: "chevron.right")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.tertiary)
                    }
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("compliance-report-entry")
            } header: {
                Text(isChinese ? "说明与监督" : "Transparency & Reporting")
            }

            if let error = store.lastError {
                Section {
                    Label(error, systemImage: "info.circle")
                        .font(.footnote)
                        .foregroundStyle(mobileTheme.danger)
                        .listRowBackground(mobileTheme.dangerSoft)
                }
            }
        }
        .listSectionSpacing(14)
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

    private func capabilityTile(label: String, value: String, enabled: Bool) -> some View {
        HStack(spacing: 8) {
            Circle()
                .fill(enabled ? mobileTheme.action : mobileTheme.tertiary.opacity(0.45))
                .frame(width: 7, height: 7)
            VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: label)
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                Text(verbatim: value)
                    .font(.caption.weight(.medium))
                    .foregroundStyle(enabled ? mobileTheme.foreground : .secondary)
                    .lineLimit(1)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .background(mobileTheme.input, in: RoundedRectangle(cornerRadius: 11))
    }

    func effectiveTitle(_ id: String) -> String {
        switch id {
        case "cn-gb45438": isChinese ? "中国国标合规" : "China GB 45438"
        case "minimal": isChinese ? "基础透明" : "Minimal"
        case "off": isChinese ? "已关闭" : "Off"
        default: id
        }
    }

    func statusBadgeTitle(config: ComplianceConfigState, policy: CompliancePolicySnapshot) -> String {
        if config.locked {
            return isChinese ? "已锁定" : "Locked"
        }
        if config.source == "platform_region" {
            return isChinese ? "云端区域匹配" : "Cloud Region"
        }
        if config.source == "env" {
            return isChinese ? "环境变量" : "Env Override"
        }
        if policy.profile == "cn-gb45438" {
            return isChinese ? "GB 45438 全量" : "Full GB 45438"
        }
        if policy.profile == "minimal" {
            return isChinese ? "轻量提示" : "Subtle"
        }
        if config.profile == "off" {
            return isChinese ? "私有开发" : "Local Dev"
        }
        return isChinese ? "本地默认" : "Local Default"
    }

    func statusBadgeFill(config: ComplianceConfigState, policy: CompliancePolicySnapshot) -> Color {
        if config.locked || policy.profile == "cn-gb45438" {
            return mobileTheme.accentSoft
        }
        if policy.profile == "minimal" {
            return mobileTheme.successSoft
        }
        if policy.profile == "off", config.profile == "off" {
            return mobileTheme.attention
        }
        return mobileTheme.input
    }

    func statusBadgeForeground(config: ComplianceConfigState, policy: CompliancePolicySnapshot) -> Color {
        if config.locked || policy.profile == "cn-gb45438" {
            return mobileTheme.actionFg
        }
        if policy.profile == "minimal" {
            return mobileTheme.success
        }
        if policy.profile == "off", config.profile == "off" {
            return mobileTheme.onAttention
        }
        return mobileTheme.secondary
    }

    func effectiveSummary(config: ComplianceConfigState, policy: CompliancePolicySnapshot) -> String {
        if config.locked {
            return isChinese
                ? "合规策略已由部署环境强制锁定，当前按「\(effectiveTitle(policy.profile))」执行。"
                : "Locked by deployment environment under \(effectiveTitle(policy.profile))."
        }
        switch policy.profile {
        case "cn-gb45438":
            return isChinese
                ? "全场景展示显式 AI 标识，导出文件嵌入隐式元数据并启用锁屏语音提示。"
                : "Explicit AI labels across all surfaces, full implicit metadata, and lockscreen audio cue."
        case "minimal":
            return isChinese
                ? "保留柔和对话提示与媒体预览徽章，不打扰推送通知与语音通话。"
                : "Subtle chat notice and media preview badges without interrupting push or voice."
        default:
            if config.profile == "auto" {
                return isChinese
                    ? "已选择「自动匹配」，本地安装默认关闭显式与隐式标识。"
                    : "Auto profile selected; local installations keep compliance labels off by default."
            }
            return isChinese
                ? "已手动关闭全部显式与隐式合规标识，仅建议用于私有开发调试。"
                : "All explicit and implicit compliance labels are disabled for private local development."
        }
    }

    func chatNoticeValue(_ mode: String) -> String {
        switch mode {
        case "prominent": isChinese ? "常驻显式" : "Prominent"
        case "subtle": isChinese ? "柔和提示" : "Subtle"
        default: isChinese ? "关闭" : "Off"
        }
    }

    func mediaLabelValue(_ media: ComplianceMediaPolicy) -> String {
        if media.explicitPreviewBadge && media.explicitDownloadWatermark {
            return isChinese ? "预览 + 水印" : "Badge + Mark"
        }
        if media.explicitPreviewBadge {
            return isChinese ? "预览徽章" : "Preview Badge"
        }
        return isChinese ? "关闭" : "Off"
    }

    func implicitMetaValue(_ mode: String) -> String {
        switch mode {
        case "all", "full": isChinese ? "全量嵌入" : "Full Embed"
        case "cloud-only": isChinese ? "云端嵌入" : "Cloud Only"
        case "generated", "upstream-only": isChinese ? "保留上游" : "Preserve"
        default: isChinese ? "关闭" : "Off"
        }
    }
}
