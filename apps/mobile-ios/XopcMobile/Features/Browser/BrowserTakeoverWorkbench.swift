// swiftlint:disable file_length
import SwiftUI
import UIKit

// Full-screen browser workbench with the native gesture canvas, input proxy and privacy shield.
// swiftlint:disable:next type_body_length
struct BrowserTakeoverWorkbench<MediaContent: View>: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    let store: BrowserLiveStore
    let mediaContent: () -> MediaContent

    @State private var zoomScale: CGFloat = 1.0
    @State private var gestureBaseZoom: CGFloat = 1.0
    @State private var panOffset: CGSize = .zero
    @State private var gestureBasePan: CGSize = .zero
    @State private var lastDragLocation: CGPoint?
    @State private var lastMoveSentAt: CFTimeInterval = 0
    @State private var sliderDragActive = false
    @State private var sliderReticlePoint: CGPoint?
    @State private var tapIndicatorPoint: CGPoint?
    @State private var tapIndicatorToken = UUID()
    @State private var showingVault = false
    @State private var vaultNotice: LocalizedStringKey?
    @State private var codeExpiry: Date?
    @State private var preloadedVaultLogins: [BrowserVaultLogin] = []
    @State private var isEditingAddress = false
    @State private var addressDraft = ""
    @State private var copiedURL = false
    @State private var keyboardHeight: CGFloat = 0
    @State private var canvasHeight: CGFloat = 0
    @FocusState private var addressFieldFocused: Bool

    private var vaultLease: BrowserVaultLease? {
        guard isTakeover, store.hasControlFrame else { return nil }
        return BrowserVaultLease(status: status, conversationID: store.activeConversationID, clientID: store.clientID)
    }

    private var keyboardAutoPanY: CGFloat {
        guard keyboardHeight > 0, canvasHeight > 0,
              let focus = store.remoteFocus, focus.editable,
              let rect = focus.rect
        else { return 0 }
        let targetBottomY = CGFloat(rect.y + rect.height) * canvasHeight + panOffset.height
        let visibleBottomY = max(120, canvasHeight - keyboardHeight - 24)
        let overlap = targetBottomY - visibleBottomY
        return overlap > 0 ? -min(overlap, keyboardHeight) : 0
    }

    private var effectivePanOffset: CGSize {
        CGSize(width: panOffset.width, height: panOffset.height + keyboardAutoPanY)
    }

    private var quickFillVaultLabel: String? {
        guard vaultLease != nil, !preloadedVaultLogins.isEmpty,
              let focus = store.remoteFocus, focus.editable
        else { return nil }
        let isOtp = focus.autocomplete == "one-time-code"
        if isOtp {
            guard preloadedVaultLogins.contains(where: \.hasTotp) else { return nil }
            return String(localized: "填入 2FA")
        }
        let isCredentialField = focus.isPasswordField
            || focus.inputType == "email"
            || focus.autocomplete == "username"
            || focus.autocomplete == "email"
        guard isCredentialField else { return nil }
        if preloadedVaultLogins.count == 1, let first = preloadedVaultLogins.first {
            return first.usernameHint
        }
        return String(localized: "凭据库 (\(preloadedVaultLogins.count))")
    }

    private let sliderFingerOffsetY: CGFloat = -48.0

    private var isTakeover: Bool {
        store.presentation == .takeover && store.ownsControlLease
    }

    private var status: BrowserPreviewStatus? {
        store.activeStatus
    }

    private var pointerInputMode: BrowserInteractiveEvent.PointerInputMode {
        store.activeViewportPreset == .mobile ? .touch : .mouse
    }

    var body: some View {
        ZStack {
            Color(red: 11.0 / 255.0, green: 13.0 / 255.0, blue: 16.0 / 255.0)
                .ignoresSafeArea()

            VStack(spacing: 0) {
                museActionHeader
                if let tabs = status?.tabs, !tabs.isEmpty {
                    museTabStrip(tabs)
                }
                addressToolbar
                if let error = store.errorMessage, !error.isEmpty {
                    errorBanner(error)
                }
                gestureCanvas
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .clipped()
                if let codeExpiry {
                    TimelineView(.periodic(from: .now, by: 1)) { tick in
                        let seconds = Int(ceil(codeExpiry.timeIntervalSince(tick.date)))
                        Text(seconds > 0 ? String(format: String(localized: "browser_vault_code"), seconds)
                            : String(localized: "browser_vault_expired")).monospacedDigit()
                    }
                    .font(.footnote).foregroundStyle(.white).padding(.vertical, 6)
                } else if let vaultNotice {
                    Text(vaultNotice).font(.footnote).foregroundStyle(.white).padding(.vertical, 6)
                }
            }

            if isTakeover {
                BrowserHiddenTextInput(
                    isFocused: !showingVault && !isEditingAddress && store.shouldActivateKeyboard,
                    focusInfo: store.remoteFocus,
                    vaultQuickFillLabel: quickFillVaultLabel,
                    onVaultQuickFill: { handleKeyboardVaultQuickFill() },
                    onText: { text in
                        store.sendInput(.text(text))
                    },
                    onKey: { key in
                        store.sendInput(.key(key))
                    },
                    onDismiss: {
                        store.isKeyboardForcedOpen = false
                    }
                )
                .frame(width: 1, height: 1)
                .allowsHitTesting(false)
                .accessibilityHidden(true)
            }

            if store.shouldShowPrivacyShield {
                privacyShieldOverlay
            }
        }
        .onChange(of: store.activeViewportPreset) { _, _ in
            resetZoomAndPan()
        }
        .onChange(of: vaultLease) { _, _ in
            showingVault = false
            codeExpiry = nil
            vaultNotice = nil
            preloadedVaultLogins = []
        }
        .task(id: vaultLease) {
            if let lease = vaultLease {
                await preloadVaultLogins(for: lease)
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { note in
            if let frame = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect {
                keyboardHeight = frame.height
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in
            keyboardHeight = 0
        }
        .sheet(isPresented: $showingVault) {
            if let lease = vaultLease, let configuration = store.configuration {
                BrowserVaultSheet(
                    lease: lease,
                    load: { try await GatewayClient(configuration: configuration).browserVaultLogins(lease) },
                    fill: { id, otp in
                        guard vaultLease == lease else { throw CancellationError() }
                        return try await GatewayClient(configuration: configuration).browserVaultFill(lease, login: id, otp: otp)
                    },
                    save: { draft in
                        guard vaultLease == lease else { throw CancellationError() }
                        let saved = try await GatewayClient(configuration: configuration).browserVaultSaveDuringTakeover(
                            lease, draft: draft
                        )
                        preloadedVaultLogins.insert(saved, at: 0)
                        return saved
                    },
                    onSuccess: { notice, expiry in
                        guard vaultLease == lease else { return }
                        vaultNotice = notice
                        codeExpiry = expiry
                        showingVault = false
                    }
                )
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
                .presentationBackground(Color(uiColor: .systemGroupedBackground))
            }
        }
    }

    private func preloadVaultLogins(for lease: BrowserVaultLease) async {
        guard let configuration = store.configuration else { return }
        if let list = try? await GatewayClient(configuration: configuration).browserVaultLogins(lease),
           vaultLease == lease
        {
            preloadedVaultLogins = list
        }
    }

    private func handleKeyboardVaultQuickFill() {
        guard let lease = vaultLease, let configuration = store.configuration else { return }
        let isOtp = store.remoteFocus?.autocomplete == "one-time-code"
        let candidates = isOtp ? preloadedVaultLogins.filter(\.hasTotp) : preloadedVaultLogins
        guard candidates.count == 1, let single = candidates.first else {
            store.isKeyboardForcedOpen = false
            showingVault = true
            return
        }
        Task {
            let auth = await BiometricAuth.authenticate(
                reason: isOtp
                    ? String(localized: "验证身份以向 \(lease.origin) 填入 2FA 验证码")
                    : String(localized: "验证身份以向 \(lease.origin) 自动填充账号密码")
            )
            guard auth == .authenticated, vaultLease == lease else { return }
            let start = Date()
            if let result = try? await GatewayClient(configuration: configuration).browserVaultFill(lease, login: single.id, otp: isOtp) {
                if isOtp, result.filled == true {
                    codeExpiry = start.addingTimeInterval(Double(result.remainingSeconds ?? 30))
                } else if result.filledPassword == true || result.filledUsername == true {
                    vaultNotice = result.filledPassword == true ? "browser_vault_filled" : "browser_vault_user"
                    codeExpiry = nil
                }
            }
        }
    }

    // MARK: - Muse Top Action Header, Multi-Tab Strip & Address Bar

    private var museHeaderTitle: String {
        if isTakeover {
            return String(localized: "已接管浏览器")
        }
        if status?.resolvedStatus == .needsUser {
            return String(localized: "需要操作")
        }
        if status?.resolvedStatus == .ended {
            return String(localized: "已结束")
        }
        return String(localized: "运行中")
    }

    private var museHeaderSubtitle: String {
        let domain = displayTitle
        if isTakeover {
            return String(localized: "你正在控制 · \(domain)")
        }
        if status?.resolvedStatus == .needsUser {
            return String(localized: "等待你的操作 · \(domain)")
        }
        return domain
    }

    private var museActionHeader: some View {
        HStack(spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    statusBadge
                    Text(verbatim: museHeaderTitle)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.white)
                        .lineLimit(1)
                }
                Button {
                    if let url = status?.url, !url.isEmpty {
                        UIPasteboard.general.string = url
                        copiedURL = true
                        Task {
                            try? await Task.sleep(for: .seconds(1.5))
                            copiedURL = false
                        }
                    }
                } label: {
                    HStack(spacing: 4) {
                        Text(verbatim: copiedURL ? String(localized: "已复制链接") : museHeaderSubtitle)
                            .font(.caption)
                            .foregroundStyle(Color.white.opacity(0.65))
                            .lineLimit(1)
                            .truncationMode(.middle)
                        Image(systemName: copiedURL ? "checkmark" : "doc.on.doc")
                            .font(.system(size: 10, weight: .medium))
                            .foregroundStyle(Color.white.opacity(0.5))
                    }
                }
                .buttonStyle(.plain)
            }

            Spacer(minLength: 4)

            if status?.isManaged == true, status?.resolvedStatus != .ended {
                Button {
                    guard let id = store.activeConversationID, let status else { return }
                    Task { await store.stopTask(conversationID: id, target: status) }
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "record.circle")
                            .font(.caption2.weight(.semibold))
                        Text("停止")
                            .font(.caption.weight(.semibold))
                    }
                    .foregroundStyle(mobileTheme.danger)
                    .padding(.horizontal, 10)
                    .frame(minHeight: 32)
                    .background(mobileTheme.danger.opacity(0.16), in: Capsule())
                }
                .buttonStyle(.plain)
                .disabled(store.isBusy || status?.browserSessionId?.isEmpty != false)
                .accessibilityIdentifier("browser-takeover-stop")
            }

            if isTakeover {
                Button {
                    Task { await store.handback() }
                } label: {
                    HStack(spacing: 5) {
                        if store.isBusy {
                            ProgressView().controlSize(.mini).tint(mobileTheme.onAction)
                        }
                        Text("交还控制权")
                            .font(.caption.weight(.semibold))
                            .lineLimit(1)
                    }
                    .foregroundStyle(mobileTheme.onAction)
                    .padding(.horizontal, 12)
                    .frame(minHeight: 32)
                    .background(mobileTheme.action, in: Capsule())
                }
                .buttonStyle(.plain)
                .disabled(store.isBusy)
                .accessibilityIdentifier("browser-takeover-handback")
            } else if status?.isInteractive == true {
                Button {
                    Task { await store.takeover() }
                } label: {
                    HStack(spacing: 5) {
                        if store.isBusy {
                            ProgressView().controlSize(.mini).tint(mobileTheme.onAction)
                        }
                        Text("接管浏览器")
                            .font(.caption.weight(.semibold))
                            .lineLimit(1)
                    }
                    .foregroundStyle(mobileTheme.onAction)
                    .padding(.horizontal, 12)
                    .frame(minHeight: 32)
                    .background(mobileTheme.action, in: Capsule())
                }
                .buttonStyle(.plain)
                .disabled(store.isBusy || !store.hasControlFrame)
                .accessibilityIdentifier("browser-watch-takeover")
            }

            Button {
                if isTakeover {
                    Task { await store.release(minimizeAfter: true) }
                } else {
                    store.minimizeToPiP()
                }
            } label: {
                Image(systemName: "xmark")
                    .font(.caption.weight(.bold))
                    .foregroundStyle(Color.white.opacity(0.75))
                    .frame(width: 30, height: 30)
                    .background(Color.white.opacity(0.1), in: Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("关闭")
            .accessibilityIdentifier("browser-watch-minimize")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(Color(red: 18.0 / 255.0, green: 20.0 / 255.0, blue: 24.0 / 255.0))
    }

    private func museTabStrip(_ tabs: [BrowserTabSummary]) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                ForEach(tabs) { tab in
                    HStack(spacing: 6) {
                        Button {
                            if isTakeover {
                                store.sendInput(.tab(action: .activate, tabId: tab.id))
                            }
                        } label: {
                            HStack(spacing: 5) {
                                Image(systemName: "globe")
                                    .font(.system(size: 10))
                                    .foregroundStyle(tab.active ? .white : Color.white.opacity(0.55))
                                Text(verbatim: tab.displayLabel)
                                    .font(.caption2.weight(tab.active ? .semibold : .regular))
                                    .foregroundStyle(tab.active ? .white : Color.white.opacity(0.65))
                                    .lineLimit(1)
                            }
                        }
                        .buttonStyle(.plain)

                        if isTakeover, tabs.count > 1 {
                            Button {
                                store.sendInput(.tab(action: .close, tabId: tab.id))
                            } label: {
                                Image(systemName: "xmark")
                                    .font(.system(size: 9, weight: .bold))
                                    .foregroundStyle(Color.white.opacity(0.55))
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("关闭标签页")
                        }
                    }
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(tab.active ? Color.white.opacity(0.16) : Color.white.opacity(0.06), in: Capsule())
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 5)
        }
        .background(Color(red: 14.0 / 255.0, green: 16.0 / 255.0, blue: 20.0 / 255.0))
    }

    private var addressToolbar: some View {
        HStack(spacing: 6) {
            if isTakeover {
                workbenchIconButton("后退", systemImage: "chevron.left") {
                    store.sendInput(.navigate(.back))
                }
                .accessibilityIdentifier("browser-takeover-back")

                workbenchIconButton("刷新", systemImage: "arrow.clockwise") {
                    store.sendInput(.navigate(.reload))
                }
                .accessibilityIdentifier("browser-takeover-reload")
            }

            if isEditingAddress, isTakeover {
                HStack(spacing: 6) {
                    TextField("输入网址...", text: $addressDraft)
                        .font(.caption)
                        .foregroundStyle(.white)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.URL)
                        .submitLabel(.go)
                        .focused($addressFieldFocused)
                        .onSubmit {
                            let trimmed = addressDraft.trimmingCharacters(in: .whitespacesAndNewlines)
                            if !trimmed.isEmpty {
                                let target = trimmed.contains("://") ? trimmed : "https://\(trimmed)"
                                store.sendInput(.navigateGoto(target))
                            }
                            isEditingAddress = false
                            addressFieldFocused = false
                        }
                    Button {
                        isEditingAddress = false
                        addressFieldFocused = false
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .font(.caption)
                            .foregroundStyle(Color.white.opacity(0.55))
                    }
                    .buttonStyle(.plain)
                }
                .padding(.horizontal, 10)
                .frame(minHeight: 34)
                .background(Color.white.opacity(0.14), in: Capsule())
            } else {
                Button {
                    guard isTakeover else { return }
                    addressDraft = status?.url ?? ""
                    isEditingAddress = true
                    store.isKeyboardForcedOpen = false
                    DispatchQueue.main.async { addressFieldFocused = true }
                } label: {
                    addressPill
                }
                .buttonStyle(.plain)
                .frame(maxWidth: .infinity)
            }

            if vaultLease != nil {
                Button {
                    store.isKeyboardForcedOpen = false
                    showingVault = true
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "key.fill")
                            .font(.caption.weight(.semibold))
                        if !preloadedVaultLogins.isEmpty {
                            Text("\(preloadedVaultLogins.count)")
                                .font(.caption2.weight(.bold))
                                .monospacedDigit()
                        }
                    }
                    .foregroundStyle(.white)
                    .padding(.horizontal, 10)
                    .frame(minHeight: 34)
                    .background(
                        preloadedVaultLogins.isEmpty ? Color.white.opacity(0.14) : mobileTheme.action,
                        in: Capsule()
                    )
                }
                .buttonStyle(.plain)
                .disabled(store.isBusy)
                .accessibilityLabel("browser_vault_title")
                .accessibilityIdentifier("browser-vault")
            }

            Menu {
                if status?.isManaged == true {
                    Button {
                        Task { await store.toggleViewportPreset() }
                    } label: {
                        Label(
                            store.activeViewportPreset == .mobile ? "切换为桌面视图" : "切换为移动视图",
                            systemImage: store.activeViewportPreset == .mobile ? "desktopcomputer" : "iphone"
                        )
                    }
                }
                if isTakeover {
                    Button {
                        store.isKeyboardForcedOpen.toggle()
                    } label: {
                        Label(store.shouldActivateKeyboard ? "收起键盘" : "呼出键盘", systemImage: "keyboard")
                    }
                    Button {
                        store.isSliderDragMode.toggle()
                    } label: {
                        Label(store.isSliderDragMode ? "关闭滑块拖拽模式" : "开启滑块拖拽模式", systemImage: "slider.horizontal.3")
                    }
                    Button {
                        Task { await store.release(minimizeAfter: true) }
                    } label: {
                        Label("暂离并最小化", systemImage: "arrow.down.right.and.arrow.up.left")
                    }
                }
                if zoomScale > 1.01 {
                    Button {
                        resetZoomAndPan()
                    } label: {
                        Label(String(format: "重置缩放 (%.1fx)", zoomScale), systemImage: "arrow.counterclockwise")
                    }
                }
            } label: {
                Image(systemName: "ellipsis.circle")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.white)
                    .frame(width: 34, height: 34)
                    .background(Color.white.opacity(0.14), in: Circle())
            }
            .accessibilityLabel("更多浏览器选项")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .background(Color(red: 16.0 / 255.0, green: 18.0 / 255.0, blue: 22.0 / 255.0))
    }

    private var addressPill: some View {
        HStack(spacing: 6) {
            Image(systemName: status?.isHTTPS == true ? "lock.fill" : "globe")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(status?.isHTTPS == true ? mobileTheme.success : Color.white.opacity(0.65))
                .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: displayTitle)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.white)
                    .lineLimit(1)
                    .truncationMode(.middle)
                if let subtitle = displaySubtitle {
                    Text(verbatim: subtitle)
                        .font(.caption2)
                        .foregroundStyle(Color.white.opacity(0.6))
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
            }
            Spacer(minLength: 0)
            statusBadge
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .frame(minHeight: 36)
        .background(Color.white.opacity(0.1), in: Capsule())
    }

    private var displayTitle: String {
        let domain = status?.displayDomain.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !domain.isEmpty {
            return domain
        }
        return String(localized: "受管浏览器")
    }

    private var displaySubtitle: String? {
        let title = status?.title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let domain = status?.displayDomain.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !title.isEmpty, title != domain {
            return title
        }
        if let reason = status?.reason?.trimmingCharacters(in: .whitespacesAndNewlines), !reason.isEmpty {
            return reason
        }
        return nil
    }

    @ViewBuilder
    private var statusBadge: some View {
        if isTakeover {
            Circle()
                .fill(mobileTheme.success)
                .frame(width: 7, height: 7)
                .accessibilityLabel("接管中")
        } else if status?.resolvedStatus == .needsUser {
            Circle()
                .fill(mobileTheme.onAttention)
                .frame(width: 7, height: 7)
                .accessibilityLabel("等待接管")
        } else {
            Circle()
                .fill(mobileTheme.action)
                .frame(width: 7, height: 7)
                .accessibilityLabel("运行中")
        }
    }

    private func errorBanner(_ message: String) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.caption)
                .foregroundStyle(mobileTheme.onAttention)
            Text(verbatim: message)
                .font(.caption)
                .foregroundStyle(mobileTheme.onAttention)
                .lineLimit(2)
            Spacer(minLength: 4)
            Button("关闭") {
                store.clearError()
            }
            .font(.caption.weight(.semibold))
            .foregroundStyle(mobileTheme.onAttention)
            .buttonStyle(.plain)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
        .background(mobileTheme.attention)
    }

    // MARK: - Native GPU Gesture Canvas

    private var gestureCanvas: some View {
        GeometryReader { geometry in
            let containerSize = geometry.size
            let contentSize = store.effectiveContentSize

            ZStack {
                mediaContent()
                    .frame(width: containerSize.width, height: containerSize.height)
                    .scaleEffect(zoomScale, anchor: .center)
                    .offset(effectivePanOffset)
                    .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: keyboardAutoPanY)

                if store.streamPhase == .connecting {
                    ProgressView()
                        .tint(.white)
                        .padding(14)
                        .background(Color.black.opacity(0.55), in: Circle())
                }

                if let tapPoint = tapIndicatorPoint {
                    Circle()
                        .fill(mobileTheme.action.opacity(0.32))
                        .frame(width: 34, height: 34)
                        .position(tapPoint)
                        .allowsHitTesting(false)
                }

                if sliderDragActive, let reticle = sliderReticlePoint {
                    sliderReticleOverlay(at: reticle)
                        .allowsHitTesting(false)
                }
            }
            .frame(width: containerSize.width, height: containerSize.height)
            .onAppear { canvasHeight = containerSize.height }
            .onChange(of: containerSize.height) { _, newHeight in canvasHeight = newHeight }
            .contentShape(Rectangle())
            .gesture(
                SpatialTapGesture()
                    .onEnded { value in
                        handleTap(at: value.location, containerSize: containerSize, contentSize: contentSize)
                    }
            )
            .simultaneousGesture(
                MagnifyGesture()
                    .onChanged { value in
                        let nextZoom = min(
                            BrowserCoordinateMapper.maxZoomScale,
                            max(BrowserCoordinateMapper.minZoomScale, gestureBaseZoom * value.magnification)
                        )
                        zoomScale = nextZoom
                        panOffset = BrowserCoordinateMapper.clampedPanOffset(
                            panOffset,
                            containerSize: containerSize,
                            contentSize: contentSize,
                            zoomScale: nextZoom
                        )
                    }
                    .onEnded { _ in
                        gestureBaseZoom = zoomScale
                        gestureBasePan = panOffset
                    }
            )
            .simultaneousGesture(
                DragGesture(minimumDistance: 6, coordinateSpace: .local)
                    .onChanged { value in
                        handleDragChanged(value, containerSize: containerSize, contentSize: contentSize)
                    }
                    .onEnded { value in
                        handleDragEnded(value, containerSize: containerSize, contentSize: contentSize)
                    }
            )
        }
    }

    private func sliderReticleOverlay(at point: CGPoint) -> some View {
        ZStack {
            Circle()
                .fill(mobileTheme.action.opacity(0.24))
                .frame(width: 44, height: 44)
            Rectangle()
                .fill(Color.white.opacity(0.92))
                .frame(width: 18, height: 1.5)
            Rectangle()
                .fill(Color.white.opacity(0.92))
                .frame(width: 1.5, height: 18)
            Circle()
                .fill(mobileTheme.action)
                .frame(width: 7, height: 7)
        }
        .position(point)
    }

    private func handleTap(at location: CGPoint, containerSize: CGSize, contentSize: CGSize) {
        guard isTakeover, let normalized = BrowserCoordinateMapper.normalizedPoint(
            viewPoint: location,
            containerSize: containerSize,
            contentSize: contentSize,
            zoomScale: zoomScale,
            panOffset: effectivePanOffset,
            clamped: false
        ) else {
            return
        }
        store.sendInput(.pointer(
            phase: .click,
            x: normalized.x,
            y: normalized.y,
            button: .left,
            inputMode: pointerInputMode
        ))
        showTapRipple(at: location)
    }

    // swiftlint:disable:next function_body_length
    private func handleDragChanged(_ value: DragGesture.Value, containerSize: CGSize, contentSize: CGSize) {
        if store.isSliderDragMode, isTakeover {
            let targetPoint = CGPoint(
                x: value.location.x,
                y: max(0, value.location.y + sliderFingerOffsetY)
            )
            sliderReticlePoint = targetPoint
            guard let normalized = BrowserCoordinateMapper.normalizedPoint(
                viewPoint: targetPoint,
                containerSize: containerSize,
                contentSize: contentSize,
                zoomScale: zoomScale,
                panOffset: effectivePanOffset,
                clamped: true
            ) else { return }

            if !sliderDragActive {
                sliderDragActive = true
                lastMoveSentAt = CACurrentMediaTime()
                store.sendInput(.pointer(
                    phase: .down,
                    x: normalized.x,
                    y: normalized.y,
                    button: .left,
                    inputMode: pointerInputMode
                ))
            } else {
                let now = CACurrentMediaTime()
                if now - lastMoveSentAt >= (1.0 / 45.0) {
                    lastMoveSentAt = now
                    store.sendInput(.pointer(
                        phase: .move,
                        x: normalized.x,
                        y: normalized.y,
                        button: .left,
                        inputMode: pointerInputMode
                    ))
                }
            }
            return
        }

        if zoomScale > 1.01 {
            let proposed = CGSize(
                width: gestureBasePan.width + value.translation.width,
                height: gestureBasePan.height + value.translation.height
            )
            panOffset = BrowserCoordinateMapper.clampedPanOffset(
                proposed,
                containerSize: containerSize,
                contentSize: contentSize,
                zoomScale: zoomScale
            )
            return
        }

        guard isTakeover else { return }
        let previous = lastDragLocation ?? value.startLocation
        let deltaX = value.location.x - previous.x
        let deltaY = value.location.y - previous.y
        lastDragLocation = value.location

        let now = CACurrentMediaTime()
        guard now - lastMoveSentAt >= (1.0 / 30.0), abs(deltaX) + abs(deltaY) >= 2 else { return }
        lastMoveSentAt = now

        guard let normalized = BrowserCoordinateMapper.normalizedPoint(
            viewPoint: value.location,
            containerSize: containerSize,
            contentSize: contentSize,
            zoomScale: zoomScale,
            panOffset: effectivePanOffset,
            clamped: true
        ) else { return }

        // Invert touch drag into natural scroll deltas (finger up => scroll down => positive deltaY).
        store.sendInput(.wheel(
            x: normalized.x,
            y: normalized.y,
            deltaX: Double(-deltaX * 2.2),
            deltaY: Double(-deltaY * 2.2)
        ))
    }

    private func handleDragEnded(_ value: DragGesture.Value, containerSize: CGSize, contentSize: CGSize) {
        lastDragLocation = nil
        if sliderDragActive {
            let targetPoint = CGPoint(
                x: value.location.x,
                y: max(0, value.location.y + sliderFingerOffsetY)
            )
            if let normalized = BrowserCoordinateMapper.normalizedPoint(
                viewPoint: targetPoint,
                containerSize: containerSize,
                contentSize: contentSize,
                zoomScale: zoomScale,
                panOffset: effectivePanOffset,
                clamped: true
            ) {
                store.sendInput(.pointer(
                    phase: .up,
                    x: normalized.x,
                    y: normalized.y,
                    button: .left,
                    inputMode: pointerInputMode
                ))
            }
            sliderDragActive = false
            sliderReticlePoint = nil
            return
        }

        if zoomScale > 1.01 {
            gestureBasePan = panOffset
        }
    }

    private func showTapRipple(at point: CGPoint) {
        let token = UUID()
        tapIndicatorToken = token
        tapIndicatorPoint = point
        Task {
            try? await Task.sleep(for: .milliseconds(220))
            guard tapIndicatorToken == token else { return }
            MobileMotion.perform(MobileMotion.microDuration, reduceMotion: reduceMotion) {
                tapIndicatorPoint = nil
            }
        }
    }

    private func resetZoomAndPan() {
        MobileMotion.perform(MobileMotion.microDuration, reduceMotion: reduceMotion) {
            zoomScale = 1.0
            gestureBaseZoom = 1.0
            panOffset = .zero
            gestureBasePan = .zero
        }
    }

    // MARK: - Helpers

    private func workbenchIconButton(_ title: String, systemImage: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: systemImage)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.white)
                .frame(width: 34, height: 34)
                .background(Color.white.opacity(0.14), in: Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(LocalizedStringKey(title))
    }

    // MARK: - Privacy Shield

    private var privacyShieldOverlay: some View {
        ZStack {
            Rectangle()
                .fill(.ultraThinMaterial)
                .ignoresSafeArea()
            VStack(spacing: 10) {
                Image(systemName: "lock.shield.fill")
                    .font(.largeTitle)
                    .foregroundStyle(mobileTheme.action)
                Text(store.isAppInactive ? String(localized: "隐私保护已开启") : String(localized: "其他设备正在接管"))
                    .font(.headline)
                    .foregroundStyle(.white)
                if !store.isAppInactive, let owner = status?.controlOwner, !owner.isEmpty {
                    Text("\(owner) 正在操作此浏览器，画面已自动隐藏")
                        .font(.caption)
                        .foregroundStyle(Color.white.opacity(0.75))
                        .multilineTextAlignment(.center)
                }
            }
            .padding(24)
        }
        .accessibilityIdentifier("browser-privacy-shield")
    }
}

struct BrowserVaultSheet: View {
    @Environment(\.dismiss) private var dismiss
    let lease: BrowserVaultLease
    let load: () async throws -> [BrowserVaultLogin]
    let fill: (String, Bool) async throws -> BrowserVaultResult
    let save: (BrowserVaultLoginDraft) async throws -> BrowserVaultLogin
    let onSuccess: (LocalizedStringKey?, Date?) -> Void

    @State private var entries: [BrowserVaultLogin]?
    @State private var error: LocalizedStringKey?
    @State private var customErrorMessage: String?
    @State private var revision = 0
    @State private var pending: String?
    @State private var operation: Task<Void, Never>?
    @State private var showingSaveForm = false
    @State private var saveLabel = ""
    @State private var saveUsername = ""
    @State private var savePassword = ""
    @State private var saveTotp = ""
    @State private var savePolicy: BrowserVaultPolicy = .ask

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Label(lease.origin, systemImage: "lock.shield").font(.subheadline.weight(.medium))
                    Text("browser_vault_hint").font(.footnote).foregroundStyle(.secondary)
                }
                if let customErrorMessage {
                    Text(verbatim: customErrorMessage).foregroundStyle(.red)
                } else if let error {
                    Text(error).foregroundStyle(.red)
                    Button("browser_vault_retry") { revision += 1 }
                }
                if let entries {
                    if entries.isEmpty {
                        Text("browser_vault_empty").foregroundStyle(.secondary)
                    }
                    ForEach(entries) { entry in
                        VStack(alignment: .leading, spacing: 6) {
                            HStack {
                                Text(verbatim: entry.label).font(.headline)
                                Spacer()
                                if entry.hasTotp {
                                    Text("2FA")
                                        .font(.caption2.weight(.semibold))
                                        .padding(.horizontal, 6)
                                        .padding(.vertical, 2)
                                        .background(Color.blue.opacity(0.14), in: Capsule())
                                }
                            }
                            Text(verbatim: entry.usernameHint).foregroundStyle(.secondary)
                            HStack {
                                Button("browser_vault_fill") { submit(entry, otp: false) }
                                    .buttonStyle(.borderedProminent)
                                if entry.hasTotp {
                                    Button("browser_vault_otp") { submit(entry, otp: true) }
                                        .buttonStyle(.bordered)
                                }
                                if pending == entry.id {
                                    ProgressView()
                                }
                            }
                            .controlSize(.large)
                        }
                        .disabled(pending != nil)
                    }

                    Section {
                        if showingSaveForm {
                            TextField("备注名称（可选）", text: $saveLabel)
                            TextField("账号 / 邮箱 / 手机号", text: $saveUsername)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                            SecureField("密码", text: $savePassword)
                            TextField("2FA TOTP 密钥（可选）", text: $saveTotp)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                            Picker("填充策略", selection: $savePolicy) {
                                ForEach(BrowserVaultPolicy.allCases, id: \.self) { policy in
                                    Text(policy.displayName).tag(policy)
                                }
                            }
                            HStack {
                                Button("保存到凭据库") { submitSave() }
                                    .buttonStyle(.borderedProminent)
                                    .disabled(pending != nil || saveUsername.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || savePassword.isEmpty)
                                Button("取消", role: .cancel) {
                                    showingSaveForm = false
                                    savePassword = ""
                                    saveTotp = ""
                                }
                                .disabled(pending != nil)
                            }
                        } else {
                            Button {
                                showingSaveForm = true
                            } label: {
                                Label("保存当前站点登录到凭据库", systemImage: "plus.circle")
                            }
                            .disabled(pending != nil)
                        }
                    }
                } else if error == nil {
                    Text("browser_vault_loading").redacted(reason: .placeholder)
                }
            }
            .navigationTitle("browser_vault_title")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                Button("browser_vault_close") { dismiss() }.disabled(pending != nil)
            }
        }
        .privacySensitive()
        .interactiveDismissDisabled(pending != nil)
        .onDisappear {
            operation?.cancel()
            savePassword = ""
            saveTotp = ""
        }
        .task(id: revision) {
            entries = nil
            error = nil
            customErrorMessage = nil
            do { entries = try await load() }
            catch {
                if !Task.isCancelled {
                    self.error = "browser_vault_error"
                }
            }
        }
    }

    private func submit(_ entry: BrowserVaultLogin, otp: Bool) {
        guard pending == nil else { return }
        pending = entry.id
        error = nil
        customErrorMessage = nil
        operation = Task {
            defer { pending = nil }
            let auth = await BiometricAuth.authenticate(
                reason: otp
                    ? String(localized: "验证身份以填入 \(entry.label) 的 2FA 验证码")
                    : String(localized: "验证身份以自动填充 \(entry.label) 的账号密码")
            )
            switch auth {
            case .authenticated:
                break
            case .cancelled:
                return
            case let .failed(reason):
                customErrorMessage = reason
                return
            }
            let start = Date()
            do {
                let result = try await fill(entry.id, otp)
                guard !Task.isCancelled else { return }
                applyFillResult(result, otp: otp, startedAt: start)
            } catch {
                if !Task.isCancelled {
                    self.error = "browser_vault_error"
                }
            }
        }
    }

    private func applyFillResult(_ result: BrowserVaultResult, otp: Bool, startedAt: Date) {
        if otp {
            guard result.filled == true else {
                error = "browser_vault_missing_code"
                return
            }
            onSuccess(nil, startedAt.addingTimeInterval(Double(result.remainingSeconds ?? 0)))
        } else if result.filledPassword == true {
            onSuccess(result.filledUsername == true ? "browser_vault_filled" : "browser_vault_password", nil)
        } else if result.filledUsername == true {
            onSuccess("browser_vault_user", nil)
        } else {
            error = "browser_vault_missing"
        }
    }

    private func submitSave() {
        guard pending == nil else { return }
        let username = saveUsername.trimmingCharacters(in: .whitespacesAndNewlines)
        let password = savePassword
        let label = saveLabel.trimmingCharacters(in: .whitespacesAndNewlines)
        let totp = saveTotp.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !username.isEmpty, !password.isEmpty else { return }
        pending = "__save__"
        error = nil
        customErrorMessage = nil
        operation = Task {
            defer { pending = nil }
            let auth = await BiometricAuth.authenticate(reason: String(localized: "验证身份以保存 \(lease.origin) 的登录凭据"))
            guard auth == .authenticated else { return }
            do {
                let created = try await save(BrowserVaultLoginDraft(
                    label: label.isEmpty ? nil : label,
                    username: username,
                    password: password,
                    totpSecret: totp.isEmpty ? nil : totp,
                    policy: savePolicy
                ))
                guard !Task.isCancelled else { return }
                saveLabel = ""
                saveUsername = ""
                savePassword = ""
                saveTotp = ""
                showingSaveForm = false
                entries = [created] + (entries ?? [])
            } catch {
                if !Task.isCancelled {
                    customErrorMessage = error.localizedDescription
                }
            }
        }
    }
}
