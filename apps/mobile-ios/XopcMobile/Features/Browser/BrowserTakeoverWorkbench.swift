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
    @State private var showingStopConfirm = false
    @State private var showingVault = false
    @State private var vaultNotice: LocalizedStringKey?
    @State private var codeExpiry: Date?

    private var vaultLease: BrowserVaultLease? {
        guard isTakeover, store.hasControlFrame else { return nil }
        return BrowserVaultLease(status: status, conversationID: store.activeConversationID, clientID: store.clientID)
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
                topBar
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
                    .font(.footnote).foregroundStyle(.white).padding(6)
                } else if let vaultNotice {
                    Text(vaultNotice).font(.footnote).foregroundStyle(.white).padding(6)
                }
                bottomBar
            }

            if isTakeover {
                BrowserHiddenTextInput(
                    isFocused: !showingVault && store.shouldActivateKeyboard,
                    focusInfo: store.remoteFocus,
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
        .onChange(of: [store.activeConversationID, status?.browserSessionId, status?.runId, status?.assistanceId]) { _, _ in
            showingStopConfirm = false
        }
        .onChange(of: vaultLease) { _, _ in
            showingVault = false
            codeExpiry = nil
            vaultNotice = nil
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
        .confirmationDialog(
            "终止浏览器任务？",
            isPresented: $showingStopConfirm,
            titleVisibility: .visible
        ) {
            Button("终止任务", role: .destructive) {
                guard let id = store.activeConversationID, let status else { return }
                Task { await store.stopTask(conversationID: id, target: status) }
            }
            Button("取消", role: .cancel) {}
        } message: {
            Text("将立即停止当前代理执行的浏览器操作并关闭预览。")
        }
    }

    // MARK: - Top Bar

    private var topBar: some View {
        HStack(spacing: 8) {
            if isTakeover {
                workbenchIconButton("后退", systemImage: "chevron.left") {
                    store.sendInput(.navigate(.back))
                }
                .accessibilityIdentifier("browser-takeover-back")

                workbenchIconButton("刷新", systemImage: "arrow.clockwise") {
                    store.sendInput(.navigate(.reload))
                }
                .accessibilityIdentifier("browser-takeover-reload")
            } else {
                workbenchIconButton("收起浮窗", systemImage: "chevron.down") {
                    store.minimizeToPiP()
                }
                .accessibilityIdentifier("browser-watch-minimize")
            }

            addressPill
                .frame(maxWidth: .infinity)

            if isTakeover {
                Button {
                    Task { await store.release(minimizeAfter: true) }
                } label: {
                    Text("暂离")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.white)
                        .padding(.horizontal, 10)
                        .frame(minHeight: 36)
                        .background(Color.white.opacity(0.14), in: Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("browser-takeover-pause")
            }

            Button {
                showingStopConfirm = true
            } label: {
                Text("终止")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.danger)
                    .padding(.horizontal, 10)
                    .frame(minHeight: 36)
                    .background(mobileTheme.danger.opacity(0.18), in: Capsule())
            }
            .buttonStyle(.plain)
            .disabled(store.isBusy || status?.browserSessionId?.isEmpty != false)
            .accessibilityIdentifier("browser-takeover-stop")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(Color(red: 18.0 / 255.0, green: 20.0 / 255.0, blue: 24.0 / 255.0))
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
                    .offset(panOffset)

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
            panOffset: panOffset,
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
                panOffset: panOffset,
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
            panOffset: panOffset,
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
                panOffset: panOffset,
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

    // MARK: - Bottom Bar

    private var bottomBar: some View {
        VStack(spacing: 8) {
            ScrollView(.horizontal) {
                toolRow
            }
            .scrollIndicators(.hidden)
            HStack(spacing: 8) {
                if vaultLease != nil {
                    Button {
                        store.isKeyboardForcedOpen = false
                        showingVault = true
                    } label: {
                        Label("browser_vault_title", systemImage: "key.fill")
                            .font(.subheadline.weight(.semibold)).foregroundStyle(.white)
                            .padding(.horizontal, 16).frame(minHeight: 44)
                            .background(.white.opacity(0.14), in: Capsule())
                    }
                    .disabled(store.isBusy)
                    .accessibilityIdentifier("browser-vault")
                }
                primaryAction
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .background(Color(red: 18.0 / 255.0, green: 20.0 / 255.0, blue: 24.0 / 255.0))
    }

    private var toolRow: some View {
        HStack(spacing: 8) {
            if status?.isManaged == true {
                toolbarChip(
                    title: store.activeViewportPreset == .mobile ? "移动" : "桌面",
                    systemImage: store.activeViewportPreset == .mobile ? "iphone" : "desktopcomputer",
                    active: false
                ) {
                    Task { await store.toggleViewportPreset() }
                }
                .disabled(store.isBusy)
                .accessibilityIdentifier("browser-toggle-viewport")
            }

            if isTakeover {
                toolbarChip(
                    title: "滑块",
                    systemImage: "slider.horizontal.3",
                    active: store.isSliderDragMode
                ) {
                    store.isSliderDragMode.toggle()
                }
                .accessibilityIdentifier("browser-toggle-slider-drag")

                toolbarChip(
                    title: "键盘",
                    systemImage: "keyboard",
                    active: store.shouldActivateKeyboard
                ) {
                    store.isKeyboardForcedOpen.toggle()
                }
                .accessibilityIdentifier("browser-toggle-keyboard")
            }

            if zoomScale > 1.01 {
                Button {
                    resetZoomAndPan()
                } label: {
                    Text(String(format: "%.1fx", zoomScale))
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.white)
                        .padding(.horizontal, 10)
                        .frame(minHeight: 38)
                        .background(Color.white.opacity(0.16), in: Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("重置缩放")
            }
        }
    }

    @ViewBuilder
    private var primaryAction: some View {
        if isTakeover {
            Button {
                Task { await store.handback() }
            } label: {
                HStack(spacing: 6) {
                    if store.isBusy {
                        ProgressView().tint(mobileTheme.onAction)
                    }
                    Text("完成，继续任务")
                        .font(.subheadline.weight(.semibold))
                        .lineLimit(1)
                }
                .foregroundStyle(mobileTheme.onAction)
                .padding(.horizontal, 16)
                .frame(maxWidth: .infinity, minHeight: 44)
                .background(mobileTheme.action, in: Capsule())
            }
            .buttonStyle(.plain)
            .disabled(store.isBusy)
            .accessibilityIdentifier("browser-takeover-handback")
        } else if status?.isInteractive == true {
            Button {
                Task { await store.takeover() }
            } label: {
                HStack(spacing: 6) {
                    if store.isBusy {
                        ProgressView().tint(mobileTheme.onAction)
                    }
                    Text("接管浏览器")
                        .font(.subheadline.weight(.semibold))
                        .lineLimit(1)
                }
                .foregroundStyle(mobileTheme.onAction)
                .padding(.horizontal, 16)
                .frame(maxWidth: .infinity, minHeight: 44)
                .background(mobileTheme.action, in: Capsule())
            }
            .buttonStyle(.plain)
            .disabled(store.isBusy || !store.hasControlFrame)
            .accessibilityIdentifier("browser-watch-takeover")
        }
    }

    private func toolbarChip(
        title: String,
        systemImage: String,
        active: Bool,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            HStack(spacing: 5) {
                Image(systemName: systemImage)
                    .font(.caption.weight(.semibold))
                Text(LocalizedStringKey(title))
                    .font(.caption.weight(.semibold))
                    .lineLimit(1)
            }
            .foregroundStyle(active ? mobileTheme.onAction : .white)
            .padding(.horizontal, 11)
            .frame(minHeight: 44)
            .background(active ? mobileTheme.action : Color.white.opacity(0.14), in: Capsule())
        }
        .buttonStyle(.plain)
    }

    private func workbenchIconButton(_ title: String, systemImage: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: systemImage)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.white)
                .frame(width: 36, height: 36)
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
    let onSuccess: (LocalizedStringKey?, Date?) -> Void

    @State private var entries: [BrowserVaultLogin]?
    @State private var error: LocalizedStringKey?
    @State private var revision = 0
    @State private var pending: String?
    @State private var operation: Task<Void, Never>?

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Label(lease.origin, systemImage: "lock").font(.subheadline.weight(.medium))
                    Text("browser_vault_hint").font(.footnote).foregroundStyle(.secondary)
                }
                if let error {
                    Text(error).foregroundStyle(.red)
                    Button("browser_vault_retry") { revision += 1 }
                }
                if let entries {
                    if entries.isEmpty {
                        Text("browser_vault_empty").foregroundStyle(.secondary)
                    }
                    ForEach(entries) { entry in
                        VStack(alignment: .leading, spacing: 6) {
                            Text(verbatim: entry.label).font(.headline)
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
        .onDisappear { operation?.cancel() }
        .task(id: revision) {
            entries = nil
            error = nil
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
        let start = Date()
        operation = Task {
            defer { pending = nil }
            do {
                let result = try await fill(entry.id, otp)
                guard !Task.isCancelled else { return }
                if otp {
                    guard result.filled == true else { error = "browser_vault_missing_code"; return }
                    onSuccess(nil, start.addingTimeInterval(Double(result.remainingSeconds ?? 0)))
                } else if result.filledPassword == true {
                    onSuccess(result.filledUsername == true ? "browser_vault_filled" : "browser_vault_password", nil)
                } else if result.filledUsername == true {
                    onSuccess("browser_vault_user", nil)
                } else {
                    error = "browser_vault_missing"
                }
            } catch {
                if !Task.isCancelled {
                    self.error = "browser_vault_error"
                }
            }
        }
    }
}
