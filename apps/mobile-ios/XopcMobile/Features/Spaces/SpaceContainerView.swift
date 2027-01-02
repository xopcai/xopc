import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers

struct SpaceContainerView: View {
    @Environment(\.mobileTheme) var mobileTheme
    @Environment(\.colorScheme) var colorScheme
    @Environment(\.accessibilityReduceMotion) var reduceMotion

    let space: SpaceSummary
    let configuration: GatewayConfiguration
    var buildTracker: SpaceBuildTracker?
    var onRefreshSpaces: (() async -> Void)?
    let isPinnedTabRoot: Bool
    let tabBarInset: CGFloat
    var findInPage = ""
    let onOpenSidebar: (() -> Void)?
    let onBack: (() -> Void)?
    let onOpenHub: () -> Void
    var isPinnedToBottomBar: Bool = false
    var onToggleBottomPin: (() -> Void)?
    var onEditBottomTabs: (() -> Void)?
    var onOpenSpace: ((String) -> Void)?
    var onNavigatePath: ((String) -> Void)?
    var externalReloadToken: Int = 0

    @State var entryURL: URL?
    @State var loading = true
    @State var loadError: String?
    @State var isOffline = false
    @State var pendingMutations = 0
    @State var conflicts: [SpaceRecordConflictItem] = []
    @State var showConflictSheet = false
    @State var showRefineBar = false
    @State var refineInstruction = ""
    @State var refineSubmitting = false
    @State var refineStatus: String?
    @State var annotatedThumbnail: UIImage?
    @State var annotatedPayload: MobileAppImagePayload?
    @State var annotationSnapshot: UIImage?
    @State var showQuickSettings = false
    @State var seedBannerDismissed = false
    @State var seedClearing = false
    @State var showFirstPinPrompt = false
    @State var undoRollbackReleaseID: String?
    @State var undoRollbackMessage: String?
    @State var undoDismissTask: Task<Void, Never>?
    @State var pendingApproval: SpacePendingApproval?
    @State var approvalCallback: (@MainActor (Bool) -> Void)?
    @State var shareText: String?
    @State var toastNotification: SpaceToastNotification?
    @State var showPhotoPicker = false
    @State var selectedPhotoItem: PhotosPickerItem?
    @State var imagePickCallback: (@MainActor (SpacePickedImage?) -> Void)?
    @State var reloadToken = 0
    @State var bridge: SpaceNativeBridge?

    var body: some View {
        ZStack(alignment: .bottom) {
            VStack(spacing: 0) {
                SpaceContainerHeader(
                    title: space.name,
                    isOffline: isOffline,
                    pendingMutations: pendingMutations,
                    isPinnedTabRoot: isPinnedTabRoot,
                    onOpenSidebar: onOpenSidebar,
                    onBack: onBack,
                    onRefresh: {
                        if entryURL == nil {
                            Task { await prepareSpaceRuntime() }
                        } else {
                            reloadToken += 1
                            Task { _ = await bridge?.flushPendingMutations() }
                        }
                    },
                    onOpenSettings: { showQuickSettings = true }
                )
                statusStrip
                contentBody
            }
            .background(mobileTheme.canvas)

            if showRefineBar {
                SpaceRefineBar(
                    configuration: configuration,
                    appName: space.name,
                    dynamicSuggestions: space.suggestedRefinements ?? [],
                    instruction: $refineInstruction,
                    annotatedThumbnail: annotatedThumbnail,
                    isSubmitting: refineSubmitting,
                    statusMessage: refineStatus,
                    onStartAnnotate: { captureScreenForAnnotation() },
                    onClearAnnotation: {
                        annotatedThumbnail = nil
                        annotatedPayload = nil
                    },
                    onSubmit: { Task { await submitRefine() } },
                    onClose: {
                        withAnimation(MobileMotion.animation(MobileMotion.exitDuration, reduceMotion: reduceMotion)) {
                            showRefineBar = false
                        }
                    }
                )
                .padding(.bottom, 12)
                .transition(.move(edge: .bottom).combined(with: .opacity))
            } else if let undoMsg = undoRollbackMessage, let prevRelease = undoRollbackReleaseID {
                MobileUndoBar(message: undoMsg, undoLabel: "撤销回上一版") {
                    Task { await performUndoRollback(to: prevRelease) }
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 16)
                .transition(.move(edge: .bottom).combined(with: .opacity))
            } else if showFirstPinPrompt, !isPinnedToBottomBar, onToggleBottomPin != nil {
                firstPinPromptBanner
                    .padding(.horizontal, 16)
                    .padding(.bottom, 16)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }

            toastOverlay
        }
        .toolbar(.hidden, for: .navigationBar)
        .photosPicker(isPresented: $showPhotoPicker, selection: $selectedPhotoItem, matching: .images)
        .onChange(of: externalReloadToken) { _, token in
            if token > 0 {
                reloadToken += 1
            }
        }
        .onChange(of: selectedPhotoItem) { _, item in
            guard let item else { return }
            Task { await completeImagePick(item: item) }
        }
        .onChange(of: showPhotoPicker) { _, presented in
            if !presented, selectedPhotoItem == nil {
                finishPendingImagePick(nil)
            }
        }
        .task(id: "\(space.id)-\(space.activeReleaseId ?? "draft")-\(accountScope)") {
            await prepareSpaceRuntime()
        }
        .sheet(isPresented: $showQuickSettings) {
            SpaceQuickSettingsSheet(
                space: space,
                configuration: configuration,
                isPinnedToBottomBar: isPinnedToBottomBar,
                onToggleBottomPin: onToggleBottomPin,
                onEditBottomTabs: onEditBottomTabs,
                onRefine: {
                    withAnimation(MobileMotion.animation(MobileMotion.standardDuration, reduceMotion: reduceMotion)) {
                        showRefineBar = true
                    }
                },
                onOpenHub: onOpenHub,
                onAppearanceApplied: { updated in
                    bridge?.accentPreset = updated.accentPreset
                    bridge?.pushEnvironmentUpdate()
                    Task { await onRefreshSpaces?() }
                },
                onRolledBack: { _ in
                    Task {
                        await onRefreshSpaces?()
                        reloadToken += 1
                    }
                },
                onSeedCleared: {
                    seedBannerDismissed = true
                    reloadToken += 1
                    Task { await onRefreshSpaces?() }
                },
                onClose: { showQuickSettings = false }
            )
        }
        .fullScreenCover(isPresented: Binding(
            get: { annotationSnapshot != nil },
            set: {
                if !$0 {
                    annotationSnapshot = nil
                }
            }
        )) {
            if let snap = annotationSnapshot {
                SpaceVisualAnnotationOverlay(
                    snapshot: snap,
                    onCancel: { annotationSnapshot = nil },
                    onComplete: { rendered, payload in
                        annotatedThumbnail = rendered
                        annotatedPayload = payload
                        annotationSnapshot = nil
                    }
                )
            }
        }
        .sheet(item: $pendingApproval) { approval in
            SpaceApprovalSheet(approval: approval) { decision in
                let callback = approvalCallback
                approvalCallback = nil
                pendingApproval = nil
                callback?(decision)
            }
        }
        .sheet(isPresented: $showConflictSheet) {
            SpaceConflictResolutionSheet(
                conflicts: conflicts,
                onKeepServer: { item in
                    Task {
                        await SpaceOfflineRecordsStore.shared.resolveConflictKeepServer(
                            scope: accountScope,
                            extensionID: space.extensionId,
                            clientMutationID: item.clientMutationId
                        )
                        conflicts = await SpaceOfflineRecordsStore.shared.conflicts(scope: accountScope, extensionID: space.extensionId)
                    }
                },
                onKeepClient: { item in
                    Task {
                        await SpaceOfflineRecordsStore.shared.resolveConflictKeepClient(
                            scope: accountScope,
                            extensionID: space.extensionId,
                            conflict: item
                        )
                        _ = await bridge?.flushPendingMutations()
                        conflicts = await SpaceOfflineRecordsStore.shared.conflicts(scope: accountScope, extensionID: space.extensionId)
                    }
                }
            )
        }
        .sheet(isPresented: Binding(
            get: { shareText != nil },
            set: {
                if !$0 {
                    shareText = nil
                }
            }
        )) {
            if let shareText {
                ShareLink(item: shareText) {
                    Label("分享内容", systemImage: "square.and.arrow.up")
                }
                .presentationDetents([.height(160)])
            }
        }
    }
}
