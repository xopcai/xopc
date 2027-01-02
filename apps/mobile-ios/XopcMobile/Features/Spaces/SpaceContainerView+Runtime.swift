import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers

extension SpaceContainerView {
    var accountScope: String {
        ComposerDraftStore.accountScope(configuration)
    }

    var activeRefineJob: MobileAppBuildJob? {
        guard let job = buildTracker?.activeJob(forAppID: space.id), job.mode == "refine" else {
            return nil
        }
        return job
    }

    var readyUpdateJob: MobileAppBuildJob? {
        buildTracker?.pendingUpdateJob(forAppID: space.id, currentReleaseID: space.activeReleaseId)
    }

    var pinPromptShownKey: String {
        "xopc.space.pinPromptShown.\(accountScope).\(space.extensionId)"
    }

    func prepareSpaceRuntime() async {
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
            loadError = "请先在应用中发布一个稳定版本后再在手机打开。"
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

    // swiftlint:disable:next function_body_length
    func makeNativeBridge() -> SpaceNativeBridge {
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
            approvalCallback?(false)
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
        activeBridge.onOpenSpace = { targetExtensionID in
            onOpenSpace?(targetExtensionID)
        }
        activeBridge.onNavigatePath = { path in
            onNavigatePath?(path)
        }
        return activeBridge
    }

    @MainActor
    func finishPendingImagePick(_ image: SpacePickedImage?) {
        let callback = imagePickCallback
        imagePickCallback = nil
        selectedPhotoItem = nil
        callback?(image)
    }

    @MainActor
    func completeImagePick(item: PhotosPickerItem) async {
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

    func captureScreenForAnnotation() {
        guard let webView = bridge?.webView else { return }
        webView.takeSnapshot(with: nil) { image, _ in
            Task { @MainActor in
                if let image {
                    annotationSnapshot = image
                }
            }
        }
    }

    func clearSeedDataInline() async {
        seedClearing = true
        defer { seedClearing = false }
        if await (try? GatewayClient(configuration: configuration).clearSpaceSeedRecords(appID: space.id)) != nil {
            seedBannerDismissed = true
            reloadToken += 1
            await onRefreshSpaces?()
        }
    }

    func applyReadyUpdate(_ job: MobileAppBuildJob) async {
        let previousRelease = job.previousReleaseId ?? space.activeReleaseId
        await onRefreshSpaces?()
        reloadToken += 1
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

    func performUndoRollback(to releaseID: String) async {
        undoDismissTask?.cancel()
        undoRollbackMessage = nil
        undoRollbackReleaseID = nil
        if await (try? GatewayClient(configuration: configuration).rollbackSpace(appID: space.id, releaseID: releaseID)) != nil {
            await onRefreshSpaces?()
            reloadToken += 1
        }
    }

    func submitRefine() async {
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

    func makeBundleURL(extensionID: String, releaseID: String, entrypoint: String) -> URL? {
        let cleanEntry = entrypoint.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        return URL(string: "\(SpaceURLSchemeHandler.scheme)://\(extensionID)/\(releaseID)/\(cleanEntry)")
    }
}
