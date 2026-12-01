import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers

struct SpaceContainerView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.colorScheme) private var colorScheme

    let space: SpaceSummary
    let configuration: GatewayConfiguration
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

    var body: some View {
        ZStack(alignment: .bottom) {
            VStack(spacing: 0) {
                headerBar
                statusStrip
                contentBody
            }
            .background(mobileTheme.canvas)

            if showRefineBar {
                SpaceRefineBar(
                    instruction: $refineInstruction,
                    isSubmitting: refineSubmitting,
                    statusMessage: refineStatus,
                    onSubmit: { Task { await submitRefine() } },
                    onClose: { withAnimation { showRefineBar = false } }
                )
                .padding(.bottom, isPinnedTabRoot ? max(12, tabBarInset) : 12)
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
                    .shadow(color: .black.opacity(0.12), radius: 10, y: 4)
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
            if !presented && selectedPhotoItem == nil {
                finishPendingImagePick(nil)
            }
        }
        .task(id: "\(space.id)-\(space.activeReleaseId ?? "draft")-\(accountScope)") {
            await prepareSpaceRuntime()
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

    private var headerBar: some View {
        HStack(spacing: 10) {
            if isPinnedTabRoot, let onOpenSidebar {
                Button(action: onOpenSidebar) {
                    Image(systemName: "line.3.horizontal")
                        .font(.body.weight(.semibold))
                        .frame(width: 40, height: 40)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("打开导航")
            } else if let onBack {
                Button(action: onBack) {
                    Image(systemName: "chevron.left")
                        .font(.body.weight(.semibold))
                        .frame(width: 40, height: 40)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("返回")
            }

            VStack(alignment: .leading, spacing: 1) {
                Text(space.name)
                    .font(.headline)
                    .foregroundStyle(mobileTheme.foreground)
                    .lineLimit(1)
                if isOffline {
                    Text(pendingMutations > 0 ? "离线模式 · 待同步 \(pendingMutations) 项" : "离线缓存")
                        .font(.caption2)
                        .foregroundStyle(mobileTheme.secondary)
                } else if pendingMutations > 0 {
                    Text("正在同步 \(pendingMutations) 项…")
                        .font(.caption2)
                        .foregroundStyle(mobileTheme.action)
                }
            }

            Spacer()

            Button {
                withAnimation { showRefineBar.toggle() }
            } label: {
                Image(systemName: "sparkles")
                    .font(.body.weight(.semibold))
                    .foregroundStyle(mobileTheme.action)
                    .frame(width: 38, height: 38)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("微调这个应用")

            Menu {
                if let onToggleBottomPin {
                    Button(
                        isPinnedToBottomBar ? "取消底栏固定" : "固定到底栏",
                        systemImage: isPinnedToBottomBar ? "pin.slash" : "pin"
                    ) {
                        onToggleBottomPin()
                    }
                }
                if let onEditBottomTabs {
                    Button("编辑底部导航", systemImage: "rectangle.grid.1x2") {
                        onEditBottomTabs()
                    }
                }
                if onToggleBottomPin != nil || onEditBottomTabs != nil {
                    Divider()
                }
                Button("刷新应用", systemImage: "arrow.clockwise") {
                    reloadToken += 1
                    Task { _ = await bridge?.flushPendingMutations() }
                }
                Button("管理全部应用", systemImage: "square.stack") {
                    onOpenHub()
                }
            } label: {
                Image(systemName: "ellipsis.circle")
                    .font(.body)
                    .foregroundStyle(mobileTheme.secondary)
                    .frame(width: 38, height: 38)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .background(mobileTheme.panel)
    }

    @ViewBuilder
    private var statusStrip: some View {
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
            SpaceWebView(
                entryURL: entryURL,
                accountScope: accountScope,
                bridge: bridge,
                tabBarInset: isPinnedTabRoot ? tabBarInset : 0,
                isDarkMode: colorScheme == .dark,
                reloadToken: reloadToken
            )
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
            entryURL = makeBundleURL(extensionID: space.extensionId, releaseID: releaseID, entrypoint: "ui/index.html")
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

    private func submitRefine() async {
        let trimmed = refineInstruction.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        refineSubmitting = true
        refineStatus = nil
        do {
            _ = try await GatewayClient(configuration: configuration).submitSpaceMobileRefine(
                appOrExtensionID: space.id,
                instruction: trimmed
            )
            refineInstruction = ""
            refineStatus = "已发送给 Ada 在后台改版，构建通过后可刷新预览。"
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
