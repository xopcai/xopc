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
    @Environment(\.mobileTheme) var mobileTheme
    @Environment(\.accessibilityReduceMotion) var reduceMotion
    @Environment(\.locale) var locale

    let configuration: GatewayConfiguration
    let buildTracker: SpaceBuildTracker
    let initialMode: SpaceCreatorInitialMode
    let onRefreshSpaces: () async -> Void
    let onOpenApp: (String) -> Void
    let onDismiss: () -> Void

    enum ScreenPhase {
        case compose
        case recipe(SpaceCreatorRecipePreset)
        case storeMatch(StoreAppItem)
        case blueprint(MobileAppBuildJob)
        case building(MobileAppBuildJob)
    }

    @State var phase: ScreenPhase = .compose
    @State var ideaText = ""
    @State var recipeSelections: [String: Set<String>] = [:]
    @State var recipeExtraNote = ""
    @State var showRecipeExtraField = false
    @State var remixTargetPackage: StoreAppItem?

    @State var selectedPhotoItem: PhotosPickerItem?
    @State var referenceImage: MobileAppImagePayload?
    @State var referencePreviewImage: UIImage?
    @State var showPhotoPicker = false

    @State var blueprintName = ""
    @State var blueprintIcon = "✨"
    @State var blueprintFeatures: [MobileAppBlueprintFeature] = []
    @State var blueprintExtraNote = ""

    @State var submitting = false
    @State var errorMessage: String?
    @State var successFeedback = 0
    @State var selectionFeedback = 0

    @State var voiceRecorder = VoiceRecorder()
    @State var holdingVoice = false
    @State var cancellingVoice = false
    @State var transcribingVoice = false
    @State var voiceTask: Task<Void, Never>?

    let quickAdditiveChips = ["每日提醒", "7天趋势图", "离线打卡", "快捷筛选"]
    let iconChoices = ["✨", "☕️", "💧", "💳", "🔥", "📚", "✈️", "☀️", "🥗", "🌙", "🧠", "🐾"]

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
}
