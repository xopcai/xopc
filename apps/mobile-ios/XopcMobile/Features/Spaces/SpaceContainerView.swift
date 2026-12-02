import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers

struct SpaceContainerView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    let space: SpaceSummary
    let configuration: GatewayConfiguration
    var buildTracker: SpaceBuildTracker? = nil
    var onRefreshSpaces: (() async -> Void)? = nil
    let isPinnedTabRoot: Bool
    let tabBarInset: CGFloat
    let onOpenSidebar: (() -> Void)?
    let onBack: (() -> Void)?
    let onOpenHub: () -> Void
    var isPinnedToBottomBar: Bool = false
    var onToggleBottomPin: (() -> Void)?
    var onEditBottomTabs: (() -> Void)?

    @State private var entryURL: URL?
    @State private var loading = true
    @State private var loadError: String?
    @State private var isOffline = false
    @State private var pendingMutations = 0
    @State private var conflicts: [SpaceRecordConflictItem] = []
    @State private var showConflictSheet = false
    @State private var showRefineBar = false
    @State private var refineInstruction = ""
    @State private var refineSubmitting = false
    @State private var refineStatus: String?
    @State private var annotatedThumbnail: UIImage?
    @State private var annotatedPayload: MobileAppImagePayload?
    @State private var annotationSnapshot: UIImage?
    @State private var showQuickSettings = false
    @State private var seedBannerDismissed = false
    @State private var seedClearing = false
    @State private var showFirstPinPrompt = false
    @State private var undoRollbackReleaseID: String?
    @State private var undoRollbackMessage: String?
    @State private var undoDismissTask: Task<Void, Never>?
    @State private var swapFeedback = 0
    @State private var pendingApproval: SpacePendingApproval?
    @State private var approvalCallback: (@MainActor (Bool) -> Void)?
    @State private var shareText: String?
    @State private var toastNotification: SpaceToastNotification?
    @State private var showPhotoPicker = false
    @State private var selectedPhotoItem: PhotosPickerItem?
    @State private var imagePickCallback: (@MainActor (SpacePickedImage?) -> Void)?
    @State private var reloadToken = 0
    @State private var bridge: SpaceNativeBridge?

    private var accountScope: String {
        ComposerDraftStore.accountScope(configuration)
    }

    private var activeRefineJob: MobileAppBuildJob? {
        guard let job = buildTracker?.activeJob(forAppID: space.id), job.mode == "refine" else {
            return nil
        }
        return job
    }

    private var readyUpdateJob: MobileAppBuildJob? {
        buildTracker?.pendingUpdateJob(forAppID: space.id, currentReleaseID: space.activeReleaseId)
    }

    private var pinPromptShownKey: String {
        "xopc.space.pinPromptShown.\(accountScope).\(space.extensionId)"
    }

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
                    onRefine: {
                        withAnimation(MobileMotion.animation(MobileMotion.standardDuration, reduceMotion: reduceMotion)) {
                            showRefineBar.toggle()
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
                .padding(.bottom, isPinnedTabRoot ? max(12, tabBarInset) : 12)
                .transition(.move(edge: .bottom).combined(with: .opacity))
            } else if let undoMsg = undoRollbackMessage, let prevRelease = undoRollbackReleaseID {
                MobileUndoBar(message: undoMsg, undoLabel: "撤销回上一版") {
                    Task { await performUndoRollback(to: prevRelease) }
                }
                .padding(.horizontal, 16)
                .padding(.bottom, isPinnedTabRoot ? max(12, tabBarInset) : 16)
                .transition(.move(edge: .bottom).combined(with: .opacity))
            } else if showFirstPinPrompt && !isPinnedToBottomBar && onToggleBottomPin != nil {
                firstPinPromptBanner
                    .padding(.horizontal, 16)
                    .padding(.bottom, isPinnedTabRoot ? max(12, tabBarInset) : 16)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }

            if let toastNotification {
                VStack {
                    HStack(spacing: 10) {
                        Image(systemName: toastNotification.type == "error"
                            ? "exclamationmark.circle.fill"
                            : (toastNotification.type == "success" ? "checkmark.circle.fill" : "info.circle.fill"))
                            .foregroundStyle(toastNotification.type == "error" ? .red : mobileTheme.action)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(toastNotification.title)
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(mobileTheme.foreground)
                            if let msg = toastNotification.message, !msg.isEmpty {
                                Text(msg)
                                    .font(.caption)
                                    .foregroundStyle(mobileTheme.secondary)
                                    .lineLimit(2)
                            }
                        }
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(mobileTheme.panel)
                    .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                    .padding(.horizontal, 16)
                    .padding(.top, 56)
                    Spacer()
                }
                .allowsHitTesting(false)
                .transition(.move(edge: .top).combined(with: .opacity))
            }
        }
        .toolbar(.hidden, for: .navigationBar)
        .photosPicker(isPresented: $showPhotoPicker, selection: $selectedPhotoItem, matching: .images)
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
                onRefreshApp: {
                    reloadToken += 1
                    Task { _ = await bridge?.flushPendingMutations() }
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
            set: { if !$0 { annotationSnapshot = nil } }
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
        .sensoryFeedback(.success, trigger: swapFeedback)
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

    @ViewBuilder
    private var statusStrip: some View {
        VStack(spacing: 0) {
            if let readyJob = readyUpdateJob {
                HStack(spacing: 10) {
                    Image(systemName: "checkmark.circle.fill")
                        .foregroundStyle(mobileTheme.success)
                    Text("新版本已就绪")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(mobileTheme.success)
                    Spacer()
                    Button("立即切换") {
                        Task { await applyReadyUpdate(readyJob) }
                    }
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.onAction)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 5)
                    .background(mobileTheme.success, in: Capsule())
                    .buttonStyle(.plain)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 8)
                .background(mobileTheme.successSoft)
            } else if let refineJob = activeRefineJob {
                HStack(spacing: 8) {
                    ProgressView()
                        .controlSize(.mini)
                        .tint(mobileTheme.action)
                    Text("\(refineJob.label)（当前版本可继续使用）")
                        .font(.caption)
                        .foregroundStyle(mobileTheme.secondary)
                        .lineLimit(1)
                    Spacer()
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 8)
                .background(mobileTheme.accentSoft)
            }

            if !seedBannerDismissed, let count = space.seedRecordCount, count > 0 {
                HStack(spacing: 8) {
                    Image(systemName: "sparkles")
                        .font(.caption)
                        .foregroundStyle(mobileTheme.action)
                    Text("当前含 \(count) 条示例记录供你试用")
                        .font(.caption)
                        .foregroundStyle(mobileTheme.foreground)
                    Spacer()
                    Button(seedClearing ? "清空中…" : "一键清空") {
                        Task { await clearSeedDataInline() }
                    }
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.action)
                    .buttonStyle(.plain)
                    .disabled(seedClearing)

                    Button {
                        seedBannerDismissed = true
                    } label: {
                        Image(systemName: "xmark")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(mobileTheme.secondary)
                    }
                    .buttonStyle(.plain)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 8)
                .background(mobileTheme.accentSoft)
            }

            if !conflicts.isEmpty {
                Button {
                    showConflictSheet = true
                } label: {
                    HStack {
                        Image(systemName: "exclamationmark.triangle.fill")
                        Text("有 \(conflicts.count) 条离线修改与电脑端冲突，点击查看")
                        Spacer()
                        Image(systemName: "chevron.right")
                    }
                    .font(.caption.weight(.medium))
                    .foregroundStyle(mobileTheme.onAction)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 8)
                    .background(mobileTheme.action)
                }
                .buttonStyle(.plain)
            }
        }
    }

    private var firstPinPromptBanner: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text("顺手吗？固定到底栏")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(mobileTheme.foreground)
                Text("下次打开一步直达")
                    .font(.caption)
                    .foregroundStyle(mobileTheme.secondary)
            }
            Spacer()
            Button("暂不") {
                showFirstPinPrompt = false
            }
            .font(.caption.weight(.medium))
            .foregroundStyle(mobileTheme.secondary)
            .buttonStyle(.plain)

            Button("固定到底栏") {
                showFirstPinPrompt = false
                onToggleBottomPin?()
            }
            .font(.caption.weight(.semibold))
            .foregroundStyle(mobileTheme.onAction)
            .padding(.horizontal, 12)
            .frame(minHeight: MobileDesignTokens.buttonHeightSm)
            .background(mobileTheme.action, in: Capsule())
            .buttonStyle(.plain)
        }
        .padding(14)
        .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous))
    }

    @ViewBuilder
    private var contentBody: some View {
        if loading {
            VStack(spacing: 12) {
                ProgressView()
                Text("正在载入应用…")
                    .font(.footnote)
                    .foregroundStyle(mobileTheme.secondary)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if let entryURL, let bridge {
            GeometryReader { proxy in
                SpaceWebView(
                    entryURL: entryURL,
                    accountScope: accountScope,
                    bridge: bridge,
                    tabBarInset: isPinnedTabRoot ? tabBarInset : 0,
                    safeAreaTop: proxy.safeAreaInsets.top,
                    safeAreaBottom: proxy.safeAreaInsets.bottom,
                    isDarkMode: colorScheme == .dark,
                    reloadToken: reloadToken
                )
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            VStack(spacing: 12) {
                Image(systemName: "square.stack.3d.up.slash")
                    .font(.largeTitle)
                    .foregroundStyle(mobileTheme.secondary)
                Text(loadError ?? "该应用尚未发布可用版本")
                    .font(.subheadline)
                    .foregroundStyle(mobileTheme.secondary)
                    .multilineTextAlignment(.center)
                Button("重试") {
                    Task { await prepareSpaceRuntime() }
                }
                .buttonStyle(.borderedProminent)
            }
            .padding(24)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }
}

extension SpaceContainerView {
    private func prepareSpaceRuntime() async {
        loading = true
        loadError = nil
        let releaseID = space.activeReleaseId ?? "v\(space.activeVersion ?? 1)"
        let cache = SpaceBundleCache.shared
        let hasCached = await cache.hasBundle(scope: accountScope, extensionID: space.extensionId, releaseID: releaseID)

        let activeBridge = makeNativeBridge()
        bridge = activeBridge

        if hasCached {
            let cachedEntrypoint = await cache.readEntrypoint(
                scope: accountScope,
                extensionID: space.extensionId,
                releaseID: releaseID
            )
            entryURL = makeBundleURL(extensionID: space.extensionId, releaseID: releaseID, entrypoint: cachedEntrypoint)
            loading = false
            Task {
                _ = await activeBridge.flushPendingMutations()
                conflicts = await SpaceOfflineRecordsStore.shared.conflicts(scope: accountScope, extensionID: space.extensionId)
            }
            return
        }

        guard let activeReleaseID = space.activeReleaseId else {
            loadError = "请先在应用工坊发布一个稳定版本后再在手机打开。"
            loading = false
            return
        }

        do {
            let manifest = try await GatewayClient(configuration: configuration).fetchSpaceBundle(
                appID: space.id,
                releaseID: activeReleaseID
            )
            try await cache.store(bundle: manifest, scope: accountScope)
            entryURL = makeBundleURL(extensionID: manifest.extensionId, releaseID: manifest.releaseId, entrypoint: manifest.entrypoint)
            isOffline = false
            _ = await activeBridge.flushPendingMutations()
            conflicts = await SpaceOfflineRecordsStore.shared.conflicts(scope: accountScope, extensionID: space.extensionId)
        } catch {
            isOffline = true
            loadError = "电脑离线或应用资源暂不可用：\(error.localizedDescription)"
        }
        loading = false
    }

    private func makeNativeBridge() -> SpaceNativeBridge {
        let activeBridge = SpaceNativeBridge(
            space: space,
            configuration: configuration,
            accountScope: accountScope,
            surface: isPinnedTabRoot ? "tab" : "fullscreen",
            tabBarInset: isPinnedTabRoot ? tabBarInset : 0,
            safeAreaTop: 0,
            safeAreaBottom: 0,
            isDarkMode: colorScheme == .dark,
            isOffline: false
        )
        activeBridge.onConnectivityChanged = { offline, pending in
            isOffline = offline
            pendingMutations = pending
        }
        activeBridge.onRequestApproval = { approval, callback in
            pendingApproval = approval
            approvalCallback = callback
        }
        activeBridge.onSharePayload = { text in
            shareText = text
        }
        activeBridge.onShowNotification = { notification in
            withAnimation { toastNotification = notification }
            Task {
                try? await Task.sleep(nanoseconds: 3_000_000_000)
                if toastNotification?.id == notification.id {
                    withAnimation { toastNotification = nil }
                }
            }
        }
        activeBridge.onPickImage = { _, callback in
            finishPendingImagePick(nil)
            selectedPhotoItem = nil
            imagePickCallback = callback
            showPhotoPicker = true
        }
        activeBridge.onUserRecordInteraction = {
            if !isPinnedToBottomBar, onToggleBottomPin != nil, !UserDefaults.standard.bool(forKey: pinPromptShownKey) {
                UserDefaults.standard.set(true, forKey: pinPromptShownKey)
                withAnimation(MobileMotion.animation(MobileMotion.standardDuration, reduceMotion: reduceMotion)) {
                    showFirstPinPrompt = true
                }
            }
        }
        return activeBridge
    }

    @MainActor
    private func finishPendingImagePick(_ image: SpacePickedImage?) {
        let callback = imagePickCallback
        imagePickCallback = nil
        selectedPhotoItem = nil
        callback?(image)
    }

    @MainActor
    private func completeImagePick(item: PhotosPickerItem) async {
        do {
            guard var data = try await item.loadTransferable(type: Data.self), !data.isEmpty else {
                finishPendingImagePick(nil)
                return
            }
            var ext = item.supportedContentTypes.first?.preferredFilenameExtension ?? "jpg"
            var mime = item.supportedContentTypes.first?.preferredMIMEType ?? "image/jpeg"
            // Keep WebView bridge payload compact (< 1.4 MB raw before base64).
            if data.count > 1_400_000, let uiImage = UIImage(data: data),
               let compressed = uiImage.jpegData(compressionQuality: 0.72)
            {
                data = compressed
                ext = "jpg"
                mime = "image/jpeg"
            }
            let name = "photo-\(Int(Date().timeIntervalSince1970)).\(ext)"
            finishPendingImagePick(SpacePickedImage(
                name: name,
                mimeType: mime,
                size: data.count,
                contentBase64: data.base64EncodedString()
            ))
        } catch {
            finishPendingImagePick(nil)
        }
    }

    private func captureScreenForAnnotation() {
        guard let webView = bridge?.webView else { return }
        webView.takeSnapshot(with: nil) { image, _ in
            Task { @MainActor in
                if let image {
                    annotationSnapshot = image
                }
            }
        }
    }

    private func clearSeedDataInline() async {
        seedClearing = true
        defer { seedClearing = false }
        if let _ = try? await GatewayClient(configuration: configuration).clearSpaceSeedRecords(appID: space.id) {
            seedBannerDismissed = true
            reloadToken += 1
            await onRefreshSpaces?()
        }
    }

    private func applyReadyUpdate(_ job: MobileAppBuildJob) async {
        let previousRelease = job.previousReleaseId ?? space.activeReleaseId
        await onRefreshSpaces?()
        reloadToken += 1
        swapFeedback &+= 1
        if let previousRelease, previousRelease != job.releaseId {
            undoDismissTask?.cancel()
            undoRollbackReleaseID = previousRelease
            undoRollbackMessage = "已切换到新版本"
            undoDismissTask = Task {
                try? await Task.sleep(for: .seconds(10))
                guard !Task.isCancelled else { return }
                undoRollbackMessage = nil
                undoRollbackReleaseID = nil
            }
        }
    }

    private func performUndoRollback(to releaseID: String) async {
        undoDismissTask?.cancel()
        undoRollbackMessage = nil
        undoRollbackReleaseID = nil
        if let _ = try? await GatewayClient(configuration: configuration).rollbackSpace(appID: space.id, releaseID: releaseID) {
            await onRefreshSpaces?()
            reloadToken += 1
        }
    }

    private func submitRefine() async {
        let trimmed = refineInstruction.trimmingCharacters(in: .whitespacesAndNewlines)
        let effectiveInstruction = trimmed.isEmpty ? "请优化我圈选区域的排版与交互" : trimmed
        refineSubmitting = true
        refineStatus = nil
        do {
            _ = try await GatewayClient(configuration: configuration).submitSpaceMobileRefine(
                appOrExtensionID: space.id,
                instruction: effectiveInstruction,
                annotatedImage: annotatedPayload,
                selectionHint: annotatedPayload != nil ? "用户已圈选标注重点区域" : nil,
                autoPublishIfSamePermissions: true
            )
            refineInstruction = ""
            annotatedThumbnail = nil
            annotatedPayload = nil
            withAnimation(MobileMotion.animation(MobileMotion.exitDuration, reduceMotion: reduceMotion)) {
                showRefineBar = false
            }
            await buildTracker?.refresh(using: configuration)
        } catch {
            refineStatus = "提交失败（请确认电脑在线）：\(error.localizedDescription)"
        }
        refineSubmitting = false
    }

    private func makeBundleURL(extensionID: String, releaseID: String, entrypoint: String) -> URL? {
        let cleanEntry = entrypoint.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        return URL(string: "\(SpaceURLSchemeHandler.scheme)://\(extensionID)/\(releaseID)/\(cleanEntry)")
    }
}
