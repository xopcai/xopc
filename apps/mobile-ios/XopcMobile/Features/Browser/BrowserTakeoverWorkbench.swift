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
    @State private var vaultErrorMessage: String?
    @State private var codeExpiry: Date?
    @State private var preloadedVaultLogins: [BrowserVaultLogin] = []
    @State private var isEditingAddress = false
    @State private var addressDraft = ""
    @State private var copiedURL = false
    @State private var takeoverPulse = false
    @State private var takeoverPulseTask: Task<Void, Never>?
    @State private var keyboardHeight: CGFloat = 0
    @State private var canvasHeight: CGFloat = 0
    @State private var otpCodeDraft = ""
    @State private var qrSavedNotice = false
    @FocusState private var addressFieldFocused: Bool
    @FocusState private var otpFieldFocused: Bool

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
            return String(localized: "快捷填入 2FA")
        }
        let isCredentialField = focus.isPasswordField
            || focus.inputType == "email"
            || focus.autocomplete == "username"
            || focus.autocomplete == "email"
        guard isCredentialField, let first = preloadedVaultLogins.first else { return nil }
        return String(localized: "快捷填入 \(first.usernameHint)")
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
                if store.isSliderDragMode, isTakeover {
                    sliderDragModeBar
                }
                if isTakeover, showQuickOtpBar {
                    quickOtpInputBar
                }
                gestureCanvas
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .clipped()
                if isTakeover, showQrHelperBar {
                    quickQrHelperBar
                }
                if let codeExpiry {
                    TimelineView(.periodic(from: .now, by: 1)) { tick in
                        let seconds = Int(ceil(codeExpiry.timeIntervalSince(tick.date)))
                        Text(seconds > 0 ? String(format: String(localized: "browser_vault_code"), seconds)
                            : String(localized: "browser_vault_expired")).monospacedDigit()
                    }
                    .font(.footnote).foregroundStyle(.white).padding(.vertical, 6)
                } else if let vaultErrorMessage {
                    HStack(spacing: 6) {
                        Image(systemName: "exclamationmark.triangle.fill")
                            .font(.caption)
                        Text(verbatim: vaultErrorMessage)
                            .font(.footnote)
                            .lineLimit(2)
                    }
                    .foregroundStyle(mobileTheme.danger)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 6)
                } else if let vaultNotice {
                    Text(vaultNotice).font(.footnote).foregroundStyle(.white).padding(.vertical, 6)
                }
            }

            if isTakeover {
                BrowserHiddenTextInput(
                    isFocused: !showingVault && !isEditingAddress && !otpFieldFocused && store.shouldActivateKeyboard,
                    focusInfo: store.remoteFocus,
                    vaultQuickFillLabel: quickFillVaultLabel,
                    onVaultQuickFill: { handleKeyboardVaultQuickFill() },
                    vaultMoreLabel: quickFillVaultLabel != nil ? String(localized: "更多账号") : nil,
                    onVaultMore: {
                        store.isKeyboardForcedOpen = false
                        showingVault = true
                    },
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
            } else if store.backgroundReleasedForPrivacy {
                backgroundPrivacyRecoveryOverlay
            }
        }
        .privacySensitive()
        .onDisappear {
            takeoverPulseTask?.cancel()
            takeoverPulseTask = nil
        }
        .onChange(of: store.activeViewportPreset) { _, _ in
            resetZoomAndPan()
        }
        .onChange(of: vaultLease) { _, _ in
            showingVault = false
            codeExpiry = nil
            vaultNotice = nil
            vaultErrorMessage = nil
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
                    loadAudit: { try await GatewayClient(configuration: configuration).browserVaultAudit(limit: 20) },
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
                        vaultErrorMessage = nil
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
        guard let primary = candidates.first else {
            store.isKeyboardForcedOpen = false
            showingVault = true
            return
        }
        vaultErrorMessage = nil
        vaultNotice = nil
        Task {
            let auth = await BiometricAuth.authenticate(
                reason: isOtp
                    ? String(localized: "验证身份以向 \(lease.origin) 填入 2FA 验证码")
                    : String(localized: "验证身份以向 \(lease.origin) 填入账号密码")
            )
            switch auth {
            case .authenticated:
                break
            case .cancelled:
                return
            case let .failed(reason):
                vaultErrorMessage = reason
                return
            }
            guard vaultLease == lease else { return }
            let start = Date()
            do {
                let result = try await GatewayClient(configuration: configuration).browserVaultFill(lease, login: primary.id, otp: isOtp)
                guard vaultLease == lease else { return }
                applyKeyboardVaultFill(result, otp: isOtp, startedAt: start)
            } catch {
                if !Task.isCancelled {
                    vaultErrorMessage = error.localizedDescription
                }
            }
        }
    }

    private func applyKeyboardVaultFill(_ result: BrowserVaultResult, otp: Bool, startedAt: Date) {
        if otp {
            if result.filled == true {
                codeExpiry = startedAt.addingTimeInterval(Double(result.remainingSeconds ?? 30))
                vaultErrorMessage = nil
            } else {
                vaultErrorMessage = String(localized: "browser_vault_missing_code")
            }
        } else if result.filledPassword == true || result.filledUsername == true {
            vaultNotice = result.filledPassword == true ? "browser_vault_filled" : "browser_vault_user"
            vaultErrorMessage = nil
            codeExpiry = nil
        } else {
            vaultErrorMessage = String(localized: "browser_vault_missing")
        }
    }

    // MARK: - Muse Top Action Header, Multi-Tab Strip & Address Bar

    private var museHeaderTitle: String {
        if isTakeover {
            return String(localized: "由你操作中")
        }
        if status?.resolvedStatus == .needsUser {
            return String(localized: "等待你操作")
        }
        if status?.resolvedStatus == .ended {
            return String(localized: "已结束")
        }
        return String(localized: "助手正在浏览")
    }

    private var museHeaderSubtitle: String {
        let domain = displayTitle
        if isTakeover {
            return String(localized: "已开启防截屏保护")
        }
        if status?.resolvedStatus == .needsUser {
            return domain.isEmpty ? String(localized: "完成后自动继续") : domain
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
                        MobileHaptics.light()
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

            if status?.isManaged == true,
               status?.resolvedStatus != .ended,
               !isTakeover,
               status?.isApprovalPending != true
            {
                Button {
                    guard let id = store.activeConversationID, let status else { return }
                    Task { await store.stopTask(conversationID: id, target: status) }
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "stop.fill")
                            .font(.caption2.weight(.semibold))
                        Text("停止")
                            .font(.caption.weight(.medium))
                    }
                }
                .buttonStyle(BrowserSubtleStopButtonStyle(mobileTheme: mobileTheme, darkSurface: true))
                .disabled(store.isBusy || status?.browserSessionId?.isEmpty != false)
                .accessibilityIdentifier("browser-takeover-stop")
            }

            if isTakeover {
                let resolvedReady = store.looksResolved || status?.looksResolved == true
                Button {
                    MobileHaptics.medium()
                    Task { await store.handback() }
                } label: {
                    HStack(spacing: 5) {
                        if store.isBusy {
                            ProgressView().controlSize(.mini).tint(mobileTheme.onAction)
                        } else if resolvedReady {
                            Image(systemName: "checkmark.circle.fill")
                                .font(.caption2.weight(.semibold))
                        }
                        Text(store.isBusy ? "正在交还…" : (resolvedReady ? "已完成，交还助手" : "交给助手"))
                            .font(.caption.weight(.semibold))
                            .lineLimit(1)
                    }
                    .foregroundStyle(mobileTheme.onAction)
                    .padding(.horizontal, 12)
                    .frame(minHeight: 32)
                    .background(resolvedReady ? Color.green : mobileTheme.action, in: Capsule())
                }
                .buttonStyle(.plain)
                .disabled(store.isBusy)
                .accessibilityIdentifier("browser-takeover-handback")
            } else if status?.isInteractive == true {
                Button {
                    MobileHaptics.medium()
                    Task { await store.takeover() }
                } label: {
                    HStack(spacing: 5) {
                        if store.isBusy {
                            ProgressView().controlSize(.mini).tint(mobileTheme.onAction)
                        }
                        Text("我来操作")
                            .font(.caption.weight(.semibold))
                            .lineLimit(1)
                    }
                    .foregroundStyle(mobileTheme.onAction)
                    .padding(.horizontal, 12)
                    .frame(minHeight: 32)
                    .background(mobileTheme.action, in: Capsule())
                    .scaleEffect(takeoverPulse && !reduceMotion ? 1.08 : 1.0)
                }
                .buttonStyle(.plain)
                .disabled(store.isBusy || !store.hasControlFrame)
                .animation(MobileMotion.composerSpring(reduceMotion: reduceMotion), value: takeoverPulse)
                .accessibilityIdentifier("browser-watch-takeover")
            }

            Button {
                MobileHaptics.selection()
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
            .disabled(isTakeover && store.isBusy)
            .opacity(isTakeover && store.isBusy ? 0.4 : 1)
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

    private var showQuickOtpBar: Bool {
        status?.assistanceCategory == .mfa
            || status?.assistanceFormHints?.hasOtpInput == true
            || store.remoteFocus?.autocomplete == "one-time-code"
    }

    private var showQrHelperBar: Bool {
        status?.assistanceFormHints?.hasQrLoginCue == true
    }

    private var quickOtpInputBar: some View {
        HStack(spacing: 8) {
            Image(systemName: "key.horizontal.fill")
                .font(.caption)
                .foregroundStyle(mobileTheme.action)
            TextField("短信/动态验证码（支持自动填充）", text: $otpCodeDraft)
                .font(.subheadline.monospacedDigit())
                .foregroundStyle(.white)
                .textContentType(.oneTimeCode)
                .keyboardType(.asciiCapableNumberPad)
                .focused($otpFieldFocused)
                .submitLabel(.send)
                .onSubmit { sendOtpDraft() }
            Button {
                sendOtpDraft()
            } label: {
                Text("填入")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.onAction)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 6)
                    .background(mobileTheme.action, in: Capsule())
            }
            .buttonStyle(.plain)
            .disabled(otpCodeDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(Color.white.opacity(0.08))
    }

    private var quickQrHelperBar: some View {
        HStack(spacing: 10) {
            Image(systemName: "qrcode")
                .font(.caption)
                .foregroundStyle(Color.white.opacity(0.85))
            Text(qrSavedNotice ? "已保存到相册，可前往微信/App 相册扫码" : "手机无法直扫本机二维码？可存图扫码")
                .font(.caption)
                .foregroundStyle(Color.white.opacity(0.85))
                .lineLimit(1)
            Spacer(minLength: 4)
            Button {
                Task {
                    let ok = await store.saveCurrentFrameToPhotos()
                    if ok {
                        MobileHaptics.medium()
                        qrSavedNotice = true
                        try? await Task.sleep(for: .seconds(4))
                        qrSavedNotice = false
                    }
                }
            } label: {
                Text(qrSavedNotice ? "已保存" : "保存二维码")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(Color.white.opacity(0.18), in: Capsule())
            }
            .buttonStyle(.plain)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 7)
        .background(Color.white.opacity(0.08))
    }

    private func sendOtpDraft() {
        let code = otpCodeDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !code.isEmpty else { return }
        store.sendInput(.text(code))
        otpCodeDraft = ""
        otpFieldFocused = false
        MobileHaptics.medium()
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

            if status?.isManaged == true, !isEditingAddress {
                Button {
                    Task { await store.toggleViewportPreset() }
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: store.activeViewportPreset == .mobile ? "desktopcomputer" : "iphone")
                            .font(.caption2.weight(.semibold))
                        Text(store.activeViewportPreset == .mobile ? "桌面版" : "手机版")
                            .font(.caption2.weight(.semibold))
                            .lineLimit(1)
                    }
                    .foregroundStyle(.white)
                    .padding(.horizontal, 8)
                    .frame(minHeight: 32)
                    .background(
                        store.activeViewportPreset == .desktop ? mobileTheme.action.opacity(0.32) : Color.white.opacity(0.14),
                        in: Capsule()
                    )
                }
                .buttonStyle(.plain)
                .disabled(store.isBusy)
                .accessibilityLabel(store.activeViewportPreset == .mobile ? "切换为桌面版" : "切换为手机版")
                .accessibilityIdentifier("browser-viewport-toggle")
            }

            if !isEditingAddress {
                Button {
                    toggleQuickZoom()
                } label: {
                    HStack(spacing: 3) {
                        Image(systemName: "plus.magnifyingglass")
                            .font(.caption2.weight(.semibold))
                        Text(verbatim: zoomScale > 1.05 ? "1.5×" : "1×")
                            .font(.caption2.weight(.semibold))
                            .monospacedDigit()
                            .lineLimit(1)
                    }
                    .foregroundStyle(.white)
                    .padding(.horizontal, 8)
                    .frame(minHeight: 32)
                    .background(
                        zoomScale > 1.05 ? mobileTheme.action.opacity(0.32) : Color.white.opacity(0.14),
                        in: Capsule()
                    )
                }
                .buttonStyle(.plain)
                .accessibilityLabel(zoomScale > 1.05 ? "恢复 1 倍视图" : "放大至 1.5 倍")
                .accessibilityIdentifier("browser-zoom-toggle")
            }

            if vaultLease != nil, !isEditingAddress {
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
                    .padding(.horizontal, 9)
                    .frame(minHeight: 32)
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
        return String(localized: "网页画面")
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

    private var sliderDragModeBar: some View {
        HStack(spacing: 8) {
            Image(systemName: "slider.horizontal.3")
                .font(.caption.weight(.semibold))
                .foregroundStyle(mobileTheme.onAction)
            Text("滑块拖拽模式")
                .font(.caption.weight(.semibold))
                .foregroundStyle(mobileTheme.onAction)
            Spacer(minLength: 4)
            Button {
                store.isSliderDragMode = false
            } label: {
                Text("滑块拖拽模式 · 完成")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.action)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 4)
                    .background(Color.white, in: Capsule())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("browser-slider-mode-done")
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 7)
        .background(mobileTheme.action)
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
        if !isTakeover {
            if status?.isInteractive == true, store.hasControlFrame, !store.isBusy {
                pulseTakeoverButton()
            }
            return
        }
        guard let normalized = BrowserCoordinateMapper.normalizedPoint(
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

    private func pulseTakeoverButton() {
        MobileHaptics.light()
        guard !reduceMotion else { return }
        takeoverPulseTask?.cancel()
        takeoverPulse = true
        takeoverPulseTask = Task {
            try? await Task.sleep(for: .milliseconds(320))
            guard !Task.isCancelled else { return }
            takeoverPulse = false
        }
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

    private func toggleQuickZoom() {
        MobileMotion.perform(MobileMotion.microDuration, reduceMotion: reduceMotion) {
            if zoomScale > 1.05 {
                zoomScale = 1.0
                gestureBaseZoom = 1.0
                panOffset = .zero
                gestureBasePan = .zero
            } else {
                zoomScale = 1.5
                gestureBaseZoom = 1.5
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

    // MARK: - Privacy Shield & Background Recovery

    private var privacyShieldOverlay: some View {
        ZStack {
            Rectangle()
                .fill(.ultraThinMaterial)
                .ignoresSafeArea()
            VStack(spacing: 10) {
                Image(systemName: store.isScreenCaptured ? "record.circle" : "lock.shield.fill")
                    .font(.largeTitle)
                    .foregroundStyle(mobileTheme.action)
                if store.isScreenCaptured {
                    Text("正在录屏或投屏，画面已自动隐藏")
                        .font(.headline)
                        .foregroundStyle(.white)
                        .multilineTextAlignment(.center)
                    Text("停止录屏或投屏后，网页画面将自动恢复。")
                        .font(.caption)
                        .foregroundStyle(Color.white.opacity(0.75))
                        .multilineTextAlignment(.center)
                } else if store.isAppInactive {
                    Text("隐私保护已开启")
                        .font(.headline)
                        .foregroundStyle(.white)
                    Text("画面已自动模糊遮罩，保护账号与密码安全。")
                        .font(.caption)
                        .foregroundStyle(Color.white.opacity(0.75))
                        .multilineTextAlignment(.center)
                } else {
                    Text("画面已自动隐藏")
                        .font(.headline)
                        .foregroundStyle(.white)
                    let owner = status?.controlOwner?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                    let actor = owner.isEmpty ? String(localized: "另一台设备") : owner
                    Text("\(actor)正在操作此页面，完成后这里会自动恢复显示。")
                        .font(.caption)
                        .foregroundStyle(Color.white.opacity(0.75))
                        .multilineTextAlignment(.center)
                }
            }
            .padding(24)
        }
        .accessibilityIdentifier("browser-privacy-shield")
    }

    private var backgroundPrivacyRecoveryOverlay: some View {
        ZStack {
            Rectangle()
                .fill(.ultraThinMaterial)
                .ignoresSafeArea()
            VStack(spacing: 12) {
                Image(systemName: "eye.slash")
                    .font(.largeTitle)
                    .foregroundStyle(mobileTheme.action)
                Text("应用已切到后台")
                    .font(.headline)
                    .foregroundStyle(.white)
                Text("系统已自动模糊画面、开启防截屏保护并暂停输入控制，防止切换应用时泄露密码。")
                    .font(.caption)
                    .foregroundStyle(Color.white.opacity(0.78))
                    .multilineTextAlignment(.center)
                Button {
                    Task { await store.resumeFromBackgroundPrivacy() }
                } label: {
                    HStack(spacing: 6) {
                        if store.isBusy {
                            ProgressView().controlSize(.mini).tint(mobileTheme.onAction)
                        }
                        Text("回到前台继续操作")
                            .font(.subheadline.weight(.semibold))
                    }
                    .foregroundStyle(mobileTheme.onAction)
                    .padding(.horizontal, 18)
                    .frame(minHeight: 42)
                    .background(mobileTheme.action, in: Capsule())
                }
                .buttonStyle(.plain)
                .disabled(store.isBusy)
                .padding(.top, 4)
                .accessibilityIdentifier("browser-background-recovery-button")
            }
            .padding(24)
        }
        .accessibilityIdentifier("browser-background-recovery")
    }
}

private enum BrowserVaultSheetTab: Hashable {
    case saved
    case audit
}

struct BrowserVaultSheet: View {
    @Environment(\.dismiss) private var dismiss
    let lease: BrowserVaultLease
    let load: () async throws -> [BrowserVaultLogin]
    let loadAudit: () async throws -> [BrowserVaultAuditEntry]
    let fill: (String, Bool) async throws -> BrowserVaultResult
    let save: (BrowserVaultLoginDraft) async throws -> BrowserVaultLogin
    let onSuccess: (LocalizedStringKey?, Date?) -> Void

    @State private var selectedTab: BrowserVaultSheetTab = .saved
    @State private var entries: [BrowserVaultLogin]?
    @State private var auditEntries: [BrowserVaultAuditEntry]?
    @State private var auditLoading = false
    @State private var error: LocalizedStringKey?
    @State private var customErrorMessage: String?
    @State private var noticeMessage: String?
    @State private var revision = 0
    @State private var pending: String?
    @State private var operation: Task<Void, Never>?
    @State private var showingSaveForm = false
    @State private var saveLabel = ""
    @State private var saveUsername = ""
    @State private var savePassword = ""
    @State private var saveTotp = ""
    @State private var savePolicy: BrowserVaultPolicy = .ask

    private var isFinancialOrigin: Bool {
        BrowserVaultSecurity.isSensitiveFinancialOrigin(lease.origin)
            || (entries?.contains(where: { $0.sensitiveOrigin == true }) == true)
    }

    private var allowedSavePolicies: [BrowserVaultPolicy] {
        isFinancialOrigin
            ? BrowserVaultPolicy.allCases.filter { $0 != .auto }
            : BrowserVaultPolicy.allCases
    }

    private var tabOptions: [SegmentOption<BrowserVaultSheetTab>] {
        let count = entries?.count ?? 0
        return [
            SegmentOption(id: .saved, title: LocalizedStringResource("已保存 (\(count))"), accessibilityID: "vault-sheet-tab-saved"),
            SegmentOption(id: .audit, title: "使用记录", accessibilityID: "vault-sheet-tab-audit")
        ]
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Label(lease.origin, systemImage: "lock.shield").font(.subheadline.weight(.medium))
                    Text("browser_vault_hint").font(.footnote).foregroundStyle(.secondary)
                    if !showingSaveForm {
                        SegmentedTabs(options: tabOptions, selected: selectedTab, label: "密码本视图") { next in
                            selectedTab = next
                            if next == .audit, auditEntries == nil {
                                Task { await fetchAudit() }
                            }
                        }
                    }
                }

                if let noticeMessage {
                    Section {
                        Text(verbatim: noticeMessage)
                            .font(.footnote)
                            .foregroundStyle(.blue)
                    }
                }

                if let customErrorMessage {
                    Section {
                        Text(verbatim: customErrorMessage).font(.footnote).foregroundStyle(.red)
                    }
                } else if let error {
                    Section {
                        Text(error).font(.footnote).foregroundStyle(.red)
                        Button("browser_vault_retry") { revision += 1 }
                    }
                }

                if selectedTab == .audit, !showingSaveForm {
                    auditSection
                } else {
                    savedAccountsSections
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
            do {
                let loaded = try await load()
                entries = loaded
                if isFinancialOrigin, savePolicy == .auto {
                    savePolicy = .manualOnly
                }
            } catch {
                if !Task.isCancelled {
                    self.error = "browser_vault_error"
                }
            }
        }
    }
}

private extension BrowserVaultSheet {
    @ViewBuilder
    var savedAccountsSections: some View {
        if let entries {
            if !showingSaveForm {
                if entries.isEmpty {
                    Section {
                        Text("browser_vault_empty").foregroundStyle(.secondary)
                    }
                } else {
                    Section {
                        ForEach(entries) { entry in
                            accountRow(entry)
                        }
                    }
                }
            }

            Section {
                if showingSaveForm {
                    saveAccountForm
                } else {
                    Button {
                        if isFinancialOrigin {
                            savePolicy = .manualOnly
                        }
                        showingSaveForm = true
                        noticeMessage = nil
                        customErrorMessage = nil
                        error = nil
                    } label: {
                        Label("保存新账号到密码本", systemImage: "plus.circle")
                    }
                    .disabled(pending != nil)
                }
            }
        } else if error == nil {
            Section {
                Text("browser_vault_loading").redacted(reason: .placeholder)
            }
        }
    }

    func accountRow(_ entry: BrowserVaultLogin) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Text(verbatim: entry.label).font(.headline)
                Text((entry.policy ?? .ask).displayName)
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2)
                    .background(Color.primary.opacity(0.07), in: Capsule())
                Spacer(minLength: 4)
                if entry.sensitiveOrigin == true {
                    Text("金融保护")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(.orange)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(Color.orange.opacity(0.14), in: Capsule())
                }
                if entry.hasTotp {
                    Text("2FA")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(.blue)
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

    @ViewBuilder
    var saveAccountForm: some View {
        TextField("备注名称（选填）", text: $saveLabel)
        TextField("账号 / 邮箱 / 手机号", text: $saveUsername)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
        SecureField("密码", text: $savePassword)
        TextField("2FA 密钥（选填）", text: $saveTotp)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
        Picker("填充策略", selection: $savePolicy) {
            ForEach(allowedSavePolicies, id: \.self) { policy in
                Text(policy.displayName).tag(policy)
            }
        }
        if isFinancialOrigin {
            Label("金融网站仅支持人工接管时手动填入", systemImage: "exclamationmark.shield")
                .font(.caption)
                .foregroundStyle(.orange)
        } else {
            Text(verbatim: savePolicy.explanationHint)
                .font(.caption)
                .foregroundStyle(.secondary)
        }
        HStack(spacing: 8) {
            Button("保存并填入") { submitSave(fillAfter: true) }
                .buttonStyle(.borderedProminent)
                .disabled(pending != nil || saveUsername.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || savePassword.isEmpty)
            Button("仅保存") { submitSave(fillAfter: false) }
                .buttonStyle(.bordered)
                .disabled(pending != nil || saveUsername.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || savePassword.isEmpty)
            Spacer(minLength: 4)
            Button("取消", role: .cancel) {
                showingSaveForm = false
                savePassword = ""
                saveTotp = ""
            }
            .disabled(pending != nil)
        }
    }

    @ViewBuilder
    var auditSection: some View {
        if auditLoading {
            Section {
                Text("正在加载使用记录…").redacted(reason: .placeholder)
            }
        } else if let auditEntries, !auditEntries.isEmpty {
            Section {
                ForEach(auditEntries) { item in
                    VStack(alignment: .leading, spacing: 3) {
                        HStack {
                            Text(verbatim: sheetAuditActionLabel(item.action))
                                .font(.subheadline.weight(.semibold))
                            Spacer()
                            Text(verbatim: sheetAuditOutcomeLabel(item.outcome))
                                .font(.caption2.weight(.medium))
                                .foregroundStyle(item.outcome == "ok" ? Color.secondary : Color.orange)
                        }
                        let detailLine = [item.origin, item.detail]
                            .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
                            .filter { !$0.isEmpty }
                            .joined(separator: " · ")
                        if !detailLine.isEmpty {
                            Text(verbatim: detailLine)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                        Text(Date(timeIntervalSince1970: item.timestamp / 1000.0), style: .relative)
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                    }
                }
            }
        } else {
            Section {
                Text("暂无使用记录")
                    .foregroundStyle(.secondary)
            }
        }
    }

    func fetchAudit() async {
        auditLoading = true
        defer { auditLoading = false }
        do {
            auditEntries = try await loadAudit()
        } catch {
            auditEntries = []
        }
    }

    func sheetAuditActionLabel(_ action: String) -> String {
        switch action {
        case "fill_password": String(localized: "填入账号密码")
        case "fill_totp": String(localized: "填入 2FA 动态码")
        case "takeover_save", "create": String(localized: "保存新账号")
        case "update": String(localized: "更新账号策略")
        case "delete": String(localized: "删除账号")
        case "import_csv": String(localized: "批量导入账号")
        case "denied": String(localized: "已拦截填入")
        default: action
        }
    }

    func sheetAuditOutcomeLabel(_ outcome: String) -> String {
        switch outcome.lowercased() {
        case "ok", "success": String(localized: "已完成")
        case "denied", "blocked": String(localized: "已拦截")
        default: String(localized: "未完成")
        }
    }

    func submit(_ entry: BrowserVaultLogin, otp: Bool) {
        guard pending == nil else { return }
        pending = entry.id
        error = nil
        customErrorMessage = nil
        noticeMessage = nil
        operation = Task {
            defer { pending = nil }
            let auth = await BiometricAuth.authenticate(
                reason: otp
                    ? String(localized: "验证身份以填入 \(entry.label) 的 2FA 验证码")
                    : String(localized: "验证身份以填入 \(entry.label) 的账号密码")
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
                    customErrorMessage = error.localizedDescription
                }
            }
        }
    }

    func applyFillResult(_ result: BrowserVaultResult, otp: Bool, startedAt: Date) {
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

    func submitSave(fillAfter: Bool) {
        guard pending == nil else { return }
        let username = saveUsername.trimmingCharacters(in: .whitespacesAndNewlines)
        let password = savePassword
        let label = saveLabel.trimmingCharacters(in: .whitespacesAndNewlines)
        let totp = saveTotp.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !username.isEmpty, !password.isEmpty else { return }
        let effectivePolicy: BrowserVaultPolicy = (isFinancialOrigin && savePolicy == .auto) ? .manualOnly : savePolicy
        pending = "__save__"
        error = nil
        customErrorMessage = nil
        noticeMessage = nil
        operation = Task {
            defer { pending = nil }
            let auth = await BiometricAuth.authenticate(reason: String(localized: "验证身份以保存 \(lease.origin) 的账号到密码本"))
            switch auth {
            case .authenticated:
                break
            case .cancelled:
                return
            case let .failed(reason):
                customErrorMessage = reason
                return
            }
            do {
                let created = try await save(BrowserVaultLoginDraft(
                    label: label.isEmpty ? nil : label,
                    username: username,
                    password: password,
                    totpSecret: totp.isEmpty ? nil : totp,
                    policy: effectivePolicy
                ))
                guard !Task.isCancelled else { return }
                saveLabel = ""
                saveUsername = ""
                savePassword = ""
                saveTotp = ""
                showingSaveForm = false
                entries = [created] + (entries ?? [])
                if fillAfter {
                    await fillSavedLogin(created.id)
                } else {
                    noticeMessage = String(localized: "已保存到密码本。")
                }
            } catch {
                if !Task.isCancelled {
                    customErrorMessage = error.localizedDescription
                }
            }
        }
    }

    func fillSavedLogin(_ loginID: String) async {
        let start = Date()
        do {
            let result = try await fill(loginID, false)
            guard !Task.isCancelled else { return }
            applyFillResult(result, otp: false, startedAt: start)
        } catch {
            if !Task.isCancelled {
                customErrorMessage = String(localized: "已保存到密码本，但填入未完成：\(error.localizedDescription)")
            }
        }
    }
}
