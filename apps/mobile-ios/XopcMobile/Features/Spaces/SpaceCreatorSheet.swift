import PhotosUI
import SwiftUI
import UIKit

enum SpaceCreatorInitialMode: Identifiable, Hashable {
    case freeCompose(initialIdea: String = "", autoSubmit: Bool = false)
    case recipe(SpaceCreatorRecipePreset)
    case remix(StoreAppItem)
    case resumeJob(MobileAppBuildJob)

    var id: String {
        switch self {
        case let .freeCompose(idea, auto): "free-\(idea)-\(auto)"
        case let .recipe(preset): "recipe-\(preset.id)"
        case let .remix(item): "remix-\(item.name)"
        case let .resumeJob(job): "job-\(job.jobId)"
        }
    }
}

struct SpaceCreatorSheet: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.locale) private var locale

    let configuration: GatewayConfiguration
    let buildTracker: SpaceBuildTracker
    let initialMode: SpaceCreatorInitialMode
    let onRefreshSpaces: () async -> Void
    let onOpenApp: (String) -> Void
    let onDismiss: () -> Void

    private enum ScreenPhase {
        case compose
        case recipe(SpaceCreatorRecipePreset)
        case storeMatch(StoreAppItem)
        case blueprint(MobileAppBuildJob)
        case building(MobileAppBuildJob)
    }

    @State private var phase: ScreenPhase = .compose
    @State private var ideaText = ""
    @State private var recipeSelections: [String: Set<String>] = [:]
    @State private var recipeExtraNote = ""
    @State private var showRecipeExtraField = false
    @State private var remixTargetPackage: StoreAppItem?

    @State private var selectedPhotoItem: PhotosPickerItem?
    @State private var referenceImage: MobileAppImagePayload?
    @State private var referencePreviewImage: UIImage?
    @State private var showPhotoPicker = false

    @State private var blueprintName = ""
    @State private var blueprintIcon = "✨"
    @State private var blueprintFeatures: [MobileAppBlueprintFeature] = []
    @State private var blueprintExtraNote = ""

    @State private var submitting = false
    @State private var errorMessage: String?
    @State private var successFeedback = 0
    @State private var selectionFeedback = 0

    @State private var voiceRecorder = VoiceRecorder()
    @State private var holdingVoice = false
    @State private var cancellingVoice = false
    @State private var transcribingVoice = false
    @State private var voiceTask: Task<Void, Never>?

    private let quickAdditiveChips = ["每日提醒", "7天趋势图", "离线打卡", "快捷筛选"]
    private let iconChoices = ["✨", "☕️", "💧", "💳", "🔥", "📚", "✈️", "☀️", "🥗", "🌙", "🧠", "🐾"]

    private var activeTrackedJob: MobileAppBuildJob? {
        switch phase {
        case let .building(job), let .blueprint(job):
            buildTracker.latestJob(forAppID: job.appId) ?? job
        default:
            nil
        }
    }

    private var sheetTitle: String {
        switch phase {
        case .compose:
            remixTargetPackage != nil ? "按我的习惯改版" : "新建应用"
        case let .recipe(preset):
            "\(preset.icon) \(preset.title)"
        case .storeMatch:
            "发现现成好用的应用"
        case .blueprint:
            "确认应用方案"
        case .building:
            "正在制作应用"
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            MobileSheetHeader(
                title: sheetTitle,
                closeID: "space-creator-close",
                onClose: {
                    buildTracker.watchingJobID = nil
                    onDismiss()
                }
            ) {
                if case .building = phase {
                    Button("后台继续") {
                        buildTracker.watchingJobID = nil
                        onDismiss()
                    }
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(mobileTheme.action)
                }
            }

            if let errorMessage {
                MobileInlineBanner(message: errorMessage, tone: .danger)
                    .padding(.horizontal, MobileDesignTokens.sheetPaddingX)
                    .padding(.bottom, 8)
            }

            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    switch phase {
                    case .compose:
                        composeContent
                    case let .recipe(preset):
                        recipeContent(preset)
                    case let .storeMatch(item):
                        storeMatchContent(item)
                    case let .blueprint(job):
                        blueprintContent(job)
                    case let .building(job):
                        buildingContent(activeTrackedJob ?? job)
                    }
                }
                .padding(.horizontal, MobileDesignTokens.sheetPaddingX)
                .padding(.top, 6)
                .padding(.bottom, 24)
            }
        }
        .background(mobileTheme.panel)
        .mobileSheetPreset(.large)
        .photosPicker(isPresented: $showPhotoPicker, selection: $selectedPhotoItem, matching: .images)
        .onChange(of: selectedPhotoItem) { _, item in
            guard let item else { return }
            Task { await loadPickedPhoto(item) }
        }
        .onChange(of: activeTrackedJob?.stage) { _, nextStage in
            guard let job = activeTrackedJob, let nextStage else { return }
            if nextStage == .ready {
                successFeedback &+= 1
                Task {
                    await onRefreshSpaces()
                    buildTracker.watchingJobID = nil
                    onDismiss()
                    onOpenApp(job.extensionId)
                }
            } else if nextStage == .blueprintRequired, case .building = phase {
                hydrateBlueprint(job)
                transitionPhase(.blueprint(job))
            }
        }
        .sensoryFeedback(.success, trigger: successFeedback)
        .sensoryFeedback(.selection, trigger: selectionFeedback)
        .onAppear { bootstrapInitialMode() }
        .onDisappear {
            voiceTask?.cancel()
            voiceRecorder.cancel()
            buildTracker.watchingJobID = nil
        }
    }

    // MARK: - Compose View

    private var composeContent: some View {
        VStack(alignment: .leading, spacing: 14) {
            if let remixTargetPackage {
                HStack(spacing: 8) {
                    Image(systemName: "wand.and.stars")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(mobileTheme.action)
                    Text("基于「\(remixTargetPackage.displayName)」二次定制")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(mobileTheme.foreground)
                    Spacer()
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .background(mobileTheme.accentSoft, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm), style: .continuous))
            }

            VStack(alignment: .leading, spacing: 10) {
                TextField(
                    remixTargetPackage == nil
                        ? "描述你想做的小应用，例如：每天记喝了多少杯咖啡，算有没有超过 400mg…"
                        : "告诉 Ada 你想怎么改，例如：增加每周统计图、默认按人民币显示…",
                    text: $ideaText,
                    axis: .vertical
                )
                .lineLimit(4 ... 8)
                .font(.body)
                .foregroundStyle(mobileTheme.foreground)

                if let referencePreviewImage {
                    HStack(spacing: 10) {
                        ZStack(alignment: .topTrailing) {
                            Image(uiImage: referencePreviewImage)
                                .resizable()
                                .scaledToFill()
                                .frame(width: 64, height: 64)
                                .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                            Button {
                                referenceImage = nil
                                self.referencePreviewImage = nil
                                selectedPhotoItem = nil
                            } label: {
                                Image(systemName: "xmark.circle.fill")
                                    .font(.caption)
                                    .foregroundStyle(mobileTheme.panel)
                                    .background(mobileTheme.foreground, in: Circle())
                            }
                            .buttonStyle(.plain)
                            .offset(x: 5, y: -5)
                        }
                        Text("已附带参考图，Ada 会参考排版与核心功能生成手机应用")
                            .font(.caption)
                            .foregroundStyle(mobileTheme.secondary)
                    }
                }
            }
            .padding(14)
            .frame(minHeight: 132, alignment: .topLeading)
            .background(mobileTheme.input, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusLg), style: .continuous))

            VStack(alignment: .leading, spacing: 8) {
                Text("快捷补充（点选即拼入）")
                    .font(.caption)
                    .foregroundStyle(mobileTheme.secondary)
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(quickAdditiveChips, id: \.self) { chip in
                            Button {
                                selectionFeedback &+= 1
                                let trimmed = ideaText.trimmingCharacters(in: .whitespacesAndNewlines)
                                ideaText = trimmed.isEmpty ? "需要\(chip)" : "\(trimmed)，加上\(chip)"
                            } label: {
                                Text("+ \(chip)")
                                    .font(.caption.weight(.medium))
                                    .foregroundStyle(mobileTheme.foreground)
                                    .padding(.horizontal, 12)
                                    .padding(.vertical, 7)
                                    .background(mobileTheme.grouped, in: Capsule())
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
            }

            HStack(spacing: 10) {
                Button {
                    showPhotoPicker = true
                } label: {
                    Image(systemName: "photo")
                        .font(.body.weight(.medium))
                        .foregroundStyle(mobileTheme.foreground)
                        .frame(width: MobileDesignTokens.buttonHeightLg, height: MobileDesignTokens.buttonHeightLg)
                        .background(mobileTheme.input, in: Circle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("选择参考图")

                holdToSpeakControl

                Button {
                    Task { await submitFreeCompose(skipStoreMatch: false) }
                } label: {
                    Group {
                        if submitting {
                            ProgressView().tint(mobileTheme.onAction)
                        } else {
                            Image(systemName: "arrow.up")
                                .font(.body.weight(.bold))
                        }
                    }
                    .frame(width: MobileDesignTokens.buttonHeightLg, height: MobileDesignTokens.buttonHeightLg)
                    .foregroundStyle(mobileTheme.onAction)
                    .background(canSubmitCompose ? mobileTheme.action : mobileTheme.input, in: Circle())
                }
                .buttonStyle(.plain)
                .disabled(!canSubmitCompose || submitting)
                .accessibilityLabel("开始制作")
            }
            .padding(.top, 4)
        }
    }

    private var canSubmitCompose: Bool {
        !ideaText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || referenceImage != nil
    }

    private var holdToSpeakControl: some View {
        let label: String = if transcribingVoice {
            "正在识别语音…"
        } else if holdingVoice {
            cancellingVoice ? "松开取消录音" : String(format: "正在聆听 %.0fs · 松开填入", voiceRecorder.duration)
        } else {
            "按住说话"
        }

        return HStack(spacing: 8) {
            Image(systemName: holdingVoice ? "waveform" : "mic.fill")
                .font(.subheadline.weight(.semibold))
            Text(label)
                .font(.subheadline.weight(.semibold))
                .lineLimit(1)
        }
        .foregroundStyle(cancellingVoice ? mobileTheme.danger : (holdingVoice ? mobileTheme.onAction : mobileTheme.foreground))
        .frame(maxWidth: .infinity, minHeight: MobileDesignTokens.buttonHeightLg)
        .background(
            cancellingVoice
                ? mobileTheme.dangerSoft
                : (holdingVoice ? mobileTheme.action : mobileTheme.input),
            in: Capsule()
        )
        .contentShape(Capsule())
        .gesture(
            DragGesture(minimumDistance: 0)
                .onChanged { value in
                    if !holdingVoice {
                        startVoiceCapture()
                    }
                    cancellingVoice = value.translation.height < -60
                }
                .onEnded { value in
                    finishVoiceCapture(cancelled: value.translation.height < -60)
                }
        )
    }

    // MARK: - Micro-Recipe View

    private func recipeContent(_ preset: SpaceCreatorRecipePreset) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("点选你的习惯，2 秒开始制作")
                .font(.footnote)
                .foregroundStyle(mobileTheme.secondary)

            ForEach(preset.groups) { group in
                VStack(alignment: .leading, spacing: 8) {
                    Text(group.title)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(mobileTheme.foreground)

                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            ForEach(group.options, id: \.self) { option in
                                let selected = recipeSelections[group.id]?.contains(option) ?? false
                                Button {
                                    selectionFeedback &+= 1
                                    var set = recipeSelections[group.id] ?? []
                                    if group.multiSelect {
                                        if selected { set.remove(option) } else { set.insert(option) }
                                    } else {
                                        set = [option]
                                    }
                                    recipeSelections[group.id] = set
                                } label: {
                                    HStack(spacing: 5) {
                                        if selected {
                                            Image(systemName: "checkmark")
                                                .font(.caption2.weight(.bold))
                                        }
                                        Text(option)
                                            .font(.footnote.weight(selected ? .semibold : .regular))
                                    }
                                    .foregroundStyle(selected ? mobileTheme.action : mobileTheme.foreground)
                                    .padding(.horizontal, 14)
                                    .frame(minHeight: MobileDesignTokens.buttonHeightSm)
                                    .background(selected ? mobileTheme.accentSoft : mobileTheme.input, in: Capsule())
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }
                }
            }

            if showRecipeExtraField {
                TextField("补充你的特殊想法（可选）…", text: $recipeExtraNote, axis: .vertical)
                    .lineLimit(2 ... 4)
                    .padding(12)
                    .background(mobileTheme.input, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous))
                    .font(.subheadline)
            } else {
                Button {
                    showRecipeExtraField = true
                } label: {
                    Label("还有额外想法？点此补充一句", systemImage: "plus.circle")
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(mobileTheme.secondary)
                }
                .buttonStyle(.plain)
            }

            Button {
                Task { await submitRecipe(preset) }
            } label: {
                HStack(spacing: 8) {
                    if submitting {
                        ProgressView().tint(mobileTheme.onAction)
                    } else {
                        Image(systemName: "sparkles")
                    }
                    Text(submitting ? "正在启动制作…" : "立即生成应用")
                        .font(.subheadline.weight(.semibold))
                }
                .foregroundStyle(mobileTheme.onAction)
                .frame(maxWidth: .infinity, minHeight: MobileDesignTokens.buttonHeightLg)
                .background(mobileTheme.action, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous))
            }
            .buttonStyle(.plain)
            .disabled(submitting)
        }
    }

    // MARK: - Store High-Match Card

    private func storeMatchContent(_ item: StoreAppItem) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 12) {
                HStack(spacing: 12) {
                    Text("✨")
                        .font(.title2)
                        .frame(width: 48, height: 48)
                        .background(mobileTheme.accentSoft, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    VStack(alignment: .leading, spacing: 3) {
                        HStack(spacing: 5) {
                            Text(item.displayName)
                                .font(.headline)
                                .foregroundStyle(mobileTheme.foreground)
                            if item.verified {
                                Image(systemName: "checkmark.seal.fill")
                                    .font(.caption)
                                    .foregroundStyle(mobileTheme.action)
                            }
                        }
                        Text(item.description)
                            .font(.caption)
                            .foregroundStyle(mobileTheme.secondary)
                            .lineLimit(2)
                    }
                }

                Text("仅本地数据 · 离线可用 · 已完成手机深浅色适配")
                    .font(.caption2)
                    .foregroundStyle(mobileTheme.tertiary)

                Button {
                    Task { await installMatchedStoreApp(item, withCustomIdea: false) }
                } label: {
                    HStack(spacing: 8) {
                        if submitting {
                            ProgressView().tint(mobileTheme.onAction)
                        }
                        Text("直接装好并打开（约 2 秒）")
                            .font(.subheadline.weight(.semibold))
                    }
                    .foregroundStyle(mobileTheme.onAction)
                    .frame(maxWidth: .infinity, minHeight: MobileDesignTokens.buttonHeightLg)
                    .background(mobileTheme.action, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous))
                }
                .buttonStyle(.plain)
                .disabled(submitting)

                Button {
                    Task { await installMatchedStoreApp(item, withCustomIdea: true) }
                } label: {
                    Text("基于它按我刚才的要求改版 (Remix)")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(mobileTheme.action)
                        .frame(maxWidth: .infinity, minHeight: MobileDesignTokens.buttonHeightMd)
                        .background(mobileTheme.accentSoft, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous))
                }
                .buttonStyle(.plain)
                .disabled(submitting)
            }
            .padding(16)
            .background(mobileTheme.grouped, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusLg), style: .continuous))

            Button {
                Task { await submitFreeCompose(skipStoreMatch: true) }
            } label: {
                Text("不需要模板，按我的想法从零全新制作 ›")
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(mobileTheme.secondary)
                    .frame(maxWidth: .infinity, minHeight: MobileDesignTokens.buttonHeightMd)
            }
            .buttonStyle(.plain)
            .disabled(submitting)
        }
    }

    // MARK: - Blueprint Confirm Card

    private func blueprintContent(_ job: MobileAppBuildJob) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 12) {
                Menu {
                    ForEach(iconChoices, id: \.self) { emoji in
                        Button(emoji) { blueprintIcon = emoji }
                    }
                } label: {
                    Text(blueprintIcon)
                        .font(.title2)
                        .frame(width: 48, height: 48)
                        .background(mobileTheme.accentSoft, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                }
                VStack(alignment: .leading, spacing: 4) {
                    TextField("应用名称", text: $blueprintName)
                        .font(.headline)
                        .foregroundStyle(mobileTheme.foreground)
                    Text(job.blueprint?.summary ?? job.previewMeta.summary ?? "")
                        .font(.caption)
                        .foregroundStyle(mobileTheme.secondary)
                        .lineLimit(2)
                }
            }
            .padding(14)
            .background(mobileTheme.grouped, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous))

            Text("首版包含的功能（点击开关调整）")
                .font(.caption.weight(.semibold))
                .foregroundStyle(mobileTheme.secondary)

            VStack(spacing: 0) {
                ForEach($blueprintFeatures) { $feature in
                    Button {
                        selectionFeedback &+= 1
                        feature.enabled.toggle()
                    } label: {
                        HStack(spacing: 12) {
                            Image(systemName: feature.enabled ? "checkmark.circle.fill" : "circle")
                                .font(.title3)
                                .foregroundStyle(feature.enabled ? mobileTheme.action : mobileTheme.tertiary)
                            Text(feature.label)
                                .font(.subheadline)
                                .foregroundStyle(mobileTheme.foreground)
                                .frame(maxWidth: .infinity, alignment: .leading)
                            if let tag = feature.permissionTag {
                                Text(tag)
                                    .font(.caption2.weight(.medium))
                                    .foregroundStyle(mobileTheme.warningForeground)
                                    .padding(.horizontal, 8)
                                    .padding(.vertical, 3)
                                    .background(mobileTheme.warningFill, in: Capsule())
                            }
                        }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 12)
                        .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                }
            }
            .background(mobileTheme.grouped, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous))

            if let privacy = job.blueprint?.privacyNote {
                Label(privacy, systemImage: "lock.shield")
                    .font(.caption)
                    .foregroundStyle(mobileTheme.secondary)
            }

            TextField("还想补充一句？（可选）", text: $blueprintExtraNote)
                .font(.subheadline)
                .padding(12)
                .background(mobileTheme.input, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm), style: .continuous))

            Button {
                Task { await confirmBlueprint(job) }
            } label: {
                HStack(spacing: 8) {
                    if submitting {
                        ProgressView().tint(mobileTheme.onAction)
                    } else {
                        Image(systemName: "sparkles")
                    }
                    Text(submitting ? "正在启动制作…" : "立即开始制作")
                        .font(.subheadline.weight(.semibold))
                }
                .foregroundStyle(mobileTheme.onAction)
                .frame(maxWidth: .infinity, minHeight: MobileDesignTokens.buttonHeightLg)
                .background(mobileTheme.action, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous))
            }
            .buttonStyle(.plain)
            .disabled(submitting)
        }
    }

    // MARK: - Build Stage View

    private func buildingContent(_ job: MobileAppBuildJob) -> some View {
        VStack(spacing: 18) {
            // Instant phone preview card
            VStack(alignment: .leading, spacing: 12) {
                HStack(spacing: 10) {
                    Text(job.previewMeta.icon ?? "✨")
                        .font(.title3)
                        .frame(width: 38, height: 38)
                        .background(mobileTheme.accentSoft, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                    VStack(alignment: .leading, spacing: 2) {
                        Text(job.previewMeta.name)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(mobileTheme.foreground)
                            .lineLimit(1)
                        if let summary = job.previewMeta.summary, !summary.isEmpty {
                            Text(summary)
                                .font(.caption2)
                                .foregroundStyle(mobileTheme.secondary)
                                .lineLimit(1)
                        }
                    }
                    Spacer()
                }
                if !job.previewMeta.collections.isEmpty {
                    HStack(spacing: 6) {
                        ForEach(job.previewMeta.collections.prefix(3), id: \.self) { col in
                            Text(col)
                                .font(.caption2.weight(.medium))
                                .foregroundStyle(mobileTheme.action)
                                .padding(.horizontal, 8)
                                .padding(.vertical, 3)
                                .background(mobileTheme.accentSoft, in: Capsule())
                        }
                    }
                } else {
                    MobileListSkeleton(rows: 2)
                }
            }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(mobileTheme.canvas, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusLg), style: .continuous))

            // 4 product-facing stage steps
            VStack(alignment: .leading, spacing: 12) {
                stageRow("设计数据结构与页面布局", state: stepState(for: 0, stage: job.stage))
                stageRow("绘制手机界面与交互按钮", state: stepState(for: 1, stage: job.stage))
                stageRow(job.stage == .autoRepair ? "自动微调手机排版与按钮" : "手机屏幕适配与交互自检", state: stepState(for: 2, stage: job.stage))
                stageRow("准备示例数据并开启", state: stepState(for: 3, stage: job.stage))
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(16)
            .background(mobileTheme.grouped, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous))

            if job.stage == .permissionRequired {
                VStack(alignment: .leading, spacing: 10) {
                    Text("确认以下权限后即可立即打开：")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(mobileTheme.foreground)
                    ForEach(job.pendingPermissions, id: \.self) { perm in
                        Label(perm, systemImage: "checkmark.shield")
                            .font(.caption)
                            .foregroundStyle(mobileTheme.secondary)
                    }
                    Button {
                        Task { await approvePermissionsAndOpen(job) }
                    } label: {
                        Text(submitting ? "正在开启…" : "同意并立即打开")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(mobileTheme.onAction)
                            .frame(maxWidth: .infinity, minHeight: MobileDesignTokens.buttonHeightLg)
                            .background(mobileTheme.action, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous))
                    }
                    .buttonStyle(.plain)
                    .disabled(submitting)
                }
                .padding(14)
                .background(mobileTheme.warningFill, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous))
            } else if job.stage == .failed {
                VStack(spacing: 10) {
                    MobileInlineBanner(
                        message: job.errorSummary ?? "制作过程遇到问题，可尝试简化需求重新制作。",
                        tone: .danger
                    )
                    Button {
                        Task { await retrySimplified(job) }
                    } label: {
                        Text("换个简化方案重试")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(mobileTheme.onAction)
                            .frame(maxWidth: .infinity, minHeight: MobileDesignTokens.buttonHeightMd)
                            .background(mobileTheme.action, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous))
                    }
                    .buttonStyle(.plain)
                }
            } else {
                Text("可以点右上角「后台继续」先去忙别的，做好后会第一时间通知你")
                    .font(.caption)
                    .foregroundStyle(mobileTheme.secondary)
                    .multilineTextAlignment(.center)
            }

            Button(role: .destructive) {
                Task { await cancelJob(job) }
            } label: {
                Text("取消制作")
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(mobileTheme.secondary)
                    .frame(minHeight: MobileDesignTokens.buttonHeightMd)
            }
            .buttonStyle(.plain)
        }
    }

    private enum StageStepState { case done, active, pending }

    private func stepState(for index: Int, stage: MobileAppBuildStage) -> StageStepState {
        let currentIndex: Int = switch stage {
        case .analyzing, .blueprintRequired, .structure: 0
        case .ui: 1
        case .selfCheck, .autoRepair: 2
        case .permissionRequired, .publishing: 3
        case .ready: 4
        case .failed: 2
        }
        if index < currentIndex { return .done }
        if index == currentIndex && stage != .failed { return .active }
        return .pending
    }

    private func stageRow(_ title: String, state: StageStepState) -> some View {
        HStack(spacing: 10) {
            Group {
                switch state {
                case .done:
                    Image(systemName: "checkmark.circle.fill")
                        .foregroundStyle(mobileTheme.success)
                case .active:
                    ProgressView()
                        .controlSize(.small)
                        .tint(mobileTheme.action)
                case .pending:
                    Image(systemName: "circle")
                        .foregroundStyle(mobileTheme.tertiary)
                }
            }
            .frame(width: 20, height: 20)

            Text(title)
                .font(.subheadline.weight(state == .active ? .semibold : .regular))
                .foregroundStyle(state == .pending ? mobileTheme.tertiary : mobileTheme.foreground)
        }
    }

    // MARK: - Actions

    private func bootstrapInitialMode() {
        switch initialMode {
        case let .freeCompose(initialIdea, autoSubmit):
            ideaText = initialIdea
            phase = .compose
            if autoSubmit && !initialIdea.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                Task { await submitFreeCompose(skipStoreMatch: false) }
            }
        case let .recipe(preset):
            var initial: [String: Set<String>] = [:]
            for group in preset.groups {
                initial[group.id] = Set(group.defaultSelected)
            }
            recipeSelections = initial
            phase = .recipe(preset)
        case let .remix(item):
            remixTargetPackage = item
            phase = .compose
        case let .resumeJob(job):
            buildTracker.watchingJobID = job.jobId
            if job.stage == .blueprintRequired {
                hydrateBlueprint(job)
                phase = .blueprint(job)
            } else {
                phase = .building(job)
            }
        }
    }

    private func hydrateBlueprint(_ job: MobileAppBuildJob) {
        blueprintName = job.blueprint?.name ?? job.previewMeta.name
        blueprintIcon = job.blueprint?.icon ?? job.previewMeta.icon ?? "✨"
        blueprintFeatures = job.blueprint?.features ?? []
    }

    private func transitionPhase(_ next: ScreenPhase) {
        withAnimation(MobileMotion.animation(MobileMotion.standardDuration, reduceMotion: reduceMotion)) {
            phase = next
        }
    }

    private func submitFreeCompose(skipStoreMatch: Bool) async {
        let trimmed = ideaText.trimmingCharacters(in: .whitespacesAndNewlines)
        let effectiveIdea = trimmed.isEmpty ? "参考这张图片做一个适合手机使用的微应用" : trimmed
        submitting = true
        errorMessage = nil
        defer { submitting = false }

        do {
            let response = try await GatewayClient(configuration: configuration).mobileCreateApp(
                idea: effectiveIdea,
                referenceImage: referenceImage,
                remixFromPackage: remixTargetPackage?.name,
                skipStoreMatch: skipStoreMatch,
                locale: locale.identifier
            )
            await handleCreateResponse(response)
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func submitRecipe(_ preset: SpaceCreatorRecipePreset) async {
        submitting = true
        errorMessage = nil
        defer { submitting = false }

        let selectionsPayload = recipeSelections.mapValues { Array($0).sorted() }
        let summaryParts = preset.groups.compactMap { group -> String? in
            let picked = selectionsPayload[group.id] ?? []
            return picked.isEmpty ? nil : "\(group.title)：\(picked.joined(separator: "、"))"
        }
        var fullIdea = "\(preset.baseIdea)。\(summaryParts.joined(separator: "；"))"
        let extra = recipeExtraNote.trimmingCharacters(in: .whitespacesAndNewlines)
        if !extra.isEmpty {
            fullIdea += "。补充：\(extra)"
        }

        do {
            let response = try await GatewayClient(configuration: configuration).mobileCreateApp(
                idea: fullIdea,
                name: preset.title,
                icon: preset.icon,
                recipeID: preset.id,
                recipeTitle: preset.title,
                recipeSelections: selectionsPayload,
                skipStoreMatch: true,
                locale: locale.identifier
            )
            await handleCreateResponse(response)
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func installMatchedStoreApp(_ item: StoreAppItem, withCustomIdea: Bool) async {
        submitting = true
        errorMessage = nil
        defer { submitting = false }

        do {
            if !withCustomIdea {
                let installed = try await GatewayClient(configuration: configuration).installStoreApp(packageName: item.name)
                await onRefreshSpaces()
                successFeedback &+= 1
                onDismiss()
                onOpenApp(installed.extensionId)
                return
            }
            let response = try await GatewayClient(configuration: configuration).mobileCreateApp(
                idea: ideaText.trimmingCharacters(in: .whitespacesAndNewlines),
                remixFromPackage: item.name,
                skipStoreMatch: true,
                locale: locale.identifier
            )
            await handleCreateResponse(response)
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func confirmBlueprint(_ job: MobileAppBuildJob) async {
        submitting = true
        errorMessage = nil
        defer { submitting = false }

        do {
            let enabledIds = blueprintFeatures.filter(\.enabled).map(\.id)
            let updated = try await GatewayClient(configuration: configuration).confirmMobileBlueprint(
                appID: job.appId,
                name: blueprintName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : blueprintName,
                icon: blueprintIcon,
                enabledFeatureIds: enabledIds,
                extraNote: blueprintExtraNote.trimmingCharacters(in: .whitespacesAndNewlines)
            )
            buildTracker.watchingJobID = updated.jobId
            buildTracker.upsertLocalJob(updated, configuration: configuration)
            transitionPhase(.building(updated))
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func approvePermissionsAndOpen(_ job: MobileAppBuildJob) async {
        submitting = true
        errorMessage = nil
        defer { submitting = false }

        do {
            let published = try await GatewayClient(configuration: configuration).confirmMobilePublish(appID: job.appId)
            buildTracker.upsertLocalJob(published, configuration: configuration)
            await onRefreshSpaces()
            successFeedback &+= 1
            buildTracker.watchingJobID = nil
            onDismiss()
            onOpenApp(published.extensionId)
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func retrySimplified(_ job: MobileAppBuildJob) async {
        ideaText = "\(job.previewMeta.name)：\(job.previewMeta.summary ?? "")，请先做简洁单页版本"
        _ = try? await GatewayClient(configuration: configuration).cancelMobileBuildJob(appID: job.appId)
        buildTracker.removeJob(appID: job.appId)
        await submitFreeCompose(skipStoreMatch: true)
    }

    private func cancelJob(_ job: MobileAppBuildJob) async {
        _ = try? await GatewayClient(configuration: configuration).cancelMobileBuildJob(appID: job.appId)
        buildTracker.removeJob(appID: job.appId)
        buildTracker.watchingJobID = nil
        await onRefreshSpaces()
        onDismiss()
    }

    private func handleCreateResponse(_ response: MobileAppCreateResponse) async {
        switch response.status {
        case "store_match":
            if let match = response.storeMatch {
                transitionPhase(.storeMatch(match))
            }
        case "blueprint_required":
            if let job = response.job {
                buildTracker.watchingJobID = job.jobId
                buildTracker.upsertLocalJob(job, configuration: configuration)
                hydrateBlueprint(job)
                transitionPhase(.blueprint(job))
            }
        case "ready":
            if let job = response.job {
                await onRefreshSpaces()
                successFeedback &+= 1
                onDismiss()
                onOpenApp(job.extensionId)
            }
        default:
            if let job = response.job {
                buildTracker.watchingJobID = job.jobId
                buildTracker.upsertLocalJob(job, configuration: configuration)
                transitionPhase(.building(job))
            }
        }
    }

    // MARK: - Voice & Photo Helpers

    private func startVoiceCapture() {
        guard !holdingVoice, !transcribingVoice else { return }
        holdingVoice = true
        cancellingVoice = false
        errorMessage = nil
        selectionFeedback &+= 1
        voiceTask?.cancel()
        voiceTask = Task {
            await voiceRecorder.start()
            if holdingVoice, let err = voiceRecorder.errorMessage {
                errorMessage = err
            }
        }
    }

    private func finishVoiceCapture(cancelled: Bool) {
        guard holdingVoice else { return }
        holdingVoice = false
        cancellingVoice = false
        voiceTask?.cancel()
        guard !cancelled, voiceRecorder.isRecording else {
            voiceRecorder.cancel()
            return
        }
        let audio = voiceRecorder.finishRecording()
        voiceRecorder.cancel()
        guard let audio, audio.duration >= 0.35 else { return }
        transcribingVoice = true
        voiceTask = Task {
            defer { transcribingVoice = false }
            do {
                let text = try await GatewayClient(configuration: configuration)
                    .transcribeVoice(audio, language: locale.language.languageCode?.identifier)
                let cleaned = text.trimmingCharacters(in: .whitespacesAndNewlines)
                if !cleaned.isEmpty {
                    ideaText = ideaText.isEmpty ? cleaned : "\(ideaText) \(cleaned)"
                }
            } catch {
                errorMessage = error.localizedDescription
            }
        }
    }

    private func loadPickedPhoto(_ item: PhotosPickerItem) async {
        guard let raw = try? await item.loadTransferable(type: Data.self),
              let uiImage = UIImage(data: raw)
        else { return }
        let compressed = resizeAndCompressJPEG(uiImage, maxDimension: 1024, quality: 0.72)
        referencePreviewImage = uiImage
        referenceImage = MobileAppImagePayload(
            mimeType: "image/jpeg",
            base64: compressed.base64EncodedString(),
            fileName: "reference.jpg"
        )
    }
}

func resizeAndCompressJPEG(_ image: UIImage, maxDimension: CGFloat, quality: CGFloat) -> Data {
    let size = image.size
    let scale = min(1, maxDimension / max(size.width, size.height, 1))
    let targetSize = CGSize(width: floor(size.width * scale), height: floor(size.height * scale))
    let renderer = UIGraphicsImageRenderer(size: targetSize)
    let rendered = renderer.image { _ in
        image.draw(in: CGRect(origin: .zero, size: targetSize))
    }
    return rendered.jpegData(compressionQuality: quality) ?? Data()
}
