import SwiftUI
import UIKit

/// Global top-level overlay host mounted in `AppRootView` so the H.264 WebRTC `WKWebView`
/// stays alive across chat switches and seamless Mini PiP <-> Full Watch <-> Takeover transitions.
struct BrowserLiveHost: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    let store: BrowserLiveStore

    private enum PiPCorner: CaseIterable {
        case topLeft, topRight, bottomLeft, bottomRight
    }

    @State private var corner: PiPCorner = .bottomRight
    @State private var dragTranslation: CGSize = .zero

    var body: some View {
        ZStack {
            if store.isPresented {
                GeometryReader { proxy in
                    let size = proxy.size
                    let safeInsets = proxy.safeAreaInsets

                    ZStack {
                        if store.isFullScreen {
                            BrowserTakeoverWorkbench(store: store) {
                                persistentMediaLayer
                            }
                            .frame(width: size.width, height: size.height)
                            .transition(.opacity)
                        } else {
                            miniPiPCard(containerSize: size, safeInsets: safeInsets)
                                .transition(reduceMotion ? .opacity : .scale(scale: 0.92).combined(with: .opacity))
                        }
                    }
                    .animation(MobileMotion.spring(reduceMotion: reduceMotion), value: store.isFullScreen)
                    .frame(width: size.width, height: size.height)
                }
                .privacySensitive()
                .onReceive(NotificationCenter.default.publisher(for: UIScreen.capturedDidChangeNotification)) { _ in
                    store.updateScreenCaptured(UIScreen.main.isCaptured)
                }
                .zIndex(50)
            }
        }
        .sheet(
            item: Binding(
                get: { store.assistanceVaultSheetTarget },
                set: { store.assistanceVaultSheetTarget = $0 }
            )
        ) { target in
            if let configuration = store.configuration {
                BrowserAssistanceVaultSheet(
                    configuration: configuration,
                    target: target,
                    onResumed: {
                        Task { await store.completeAssistanceVaultResume(for: target.conversationID) }
                    },
                    onFallbackBrowser: {
                        store.dismissAssistanceVault()
                        if target.mode == .extension {
                            store.openViewer(conversationID: target.conversationID, preferMiniPiP: false)
                        } else {
                            store.openTakeoverDirectly(conversationID: target.conversationID, target: target.status)
                        }
                    }
                )
            }
        }
    }

    /// Single persistent media layer shared between Mini PiP and Full-Screen Workbench
    /// so transitioning presentation modes never tears down the WebRTC PeerConnection.
    private var persistentMediaLayer: some View {
        ZStack {
            BrowserLiveWebView(bridge: store.webBridge)
                .id(store.webViewSessionID)

            if store.streamPhase != .playing || store.shouldShowPrivacyShield {
                Color.black
            }
            if store.streamPhase == .snapshot, !store.shouldShowPrivacyShield, let image = store.fallbackFrameImage {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFit()
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(Color(red: 11.0 / 255.0, green: 13.0 / 255.0, blue: 16.0 / 255.0))
            }
        }
    }

    // MARK: - Mini PiP

    private func miniPiPSize(for containerSize: CGSize) -> CGSize {
        if store.activeViewportPreset == .mobile {
            // Adaptive 9:19.5 portrait card for mobile viewport preset.
            let width = min(132.0, max(108.0, containerSize.width * 0.30))
            let height = (width * (19.5 / 9.0)).rounded()
            return CGSize(width: width, height: min(height, containerSize.height * 0.42))
        } else {
            // Adaptive 16:9 landscape card for desktop viewport preset.
            let width = min(232.0, max(188.0, containerSize.width * 0.54))
            let height = (width * (9.0 / 16.0)).rounded()
            return CGSize(width: width, height: height)
        }
    }

    private func cornerCenter(
        _ target: PiPCorner,
        pipSize: CGSize,
        containerSize: CGSize,
        safeInsets: EdgeInsets
    ) -> CGPoint {
        let margin: CGFloat = 14
        let topClearance = max(62, safeInsets.top + 56)
        let bottomClearance = max(92, safeInsets.bottom + 84)

        let minX = margin + pipSize.width / 2
        let maxX = max(minX, containerSize.width - margin - pipSize.width / 2)
        let minY = topClearance + pipSize.height / 2
        let maxY = max(minY, containerSize.height - bottomClearance - pipSize.height / 2)

        switch target {
        case .topLeft: return CGPoint(x: minX, y: minY)
        case .topRight: return CGPoint(x: maxX, y: minY)
        case .bottomLeft: return CGPoint(x: minX, y: maxY)
        case .bottomRight: return CGPoint(x: maxX, y: maxY)
        }
    }

    private func nearestCorner(
        to point: CGPoint,
        pipSize: CGSize,
        containerSize: CGSize,
        safeInsets: EdgeInsets
    ) -> PiPCorner {
        var best = corner
        var bestDistance = CGFloat.greatestFiniteMagnitude
        for candidate in PiPCorner.allCases {
            let center = cornerCenter(candidate, pipSize: pipSize, containerSize: containerSize, safeInsets: safeInsets)
            let deltaX = point.x - center.x
            let deltaY = point.y - center.y
            let dist = deltaX * deltaX + deltaY * deltaY
            if dist < bestDistance {
                bestDistance = dist
                best = candidate
            }
        }
        return best
    }

    // swiftlint:disable:next function_body_length
    private func miniPiPCard(containerSize: CGSize, safeInsets: EdgeInsets) -> some View {
        let pipSize = miniPiPSize(for: containerSize)
        let baseCenter = cornerCenter(corner, pipSize: pipSize, containerSize: containerSize, safeInsets: safeInsets)
        let currentPosition = CGPoint(
            x: baseCenter.x + dragTranslation.width,
            y: baseCenter.y + dragTranslation.height
        )
        let needsUser = store.activeStatus?.resolvedStatus == .needsUser
        let canTakeover = store.activeStatus?.isInteractive == true && store.hasControlFrame

        return ZStack {
            persistentMediaLayer
                .frame(width: pipSize.width, height: pipSize.height)

            if store.shouldShowPrivacyShield {
                Rectangle()
                    .fill(.ultraThinMaterial)
                Image(systemName: "lock.fill")
                    .font(.title3)
                    .foregroundStyle(.white)
            } else if store.streamPhase == .connecting {
                ProgressView()
                    .tint(.white)
            }

            VStack(spacing: 0) {
                HStack(spacing: 6) {
                    BrowserLiveStatusDot(
                        color: needsUser ? mobileTheme.onAttention : mobileTheme.action,
                        pulsing: needsUser && !reduceMotion
                    )
                    Spacer(minLength: 4)
                    Button {
                        MobileHaptics.light()
                        MobileMotion.performSpring(MobileMotion.spring(reduceMotion: reduceMotion)) {
                            store.expandToFullWatch()
                        }
                    } label: {
                        Image(systemName: "arrow.up.left.and.arrow.down.right")
                            .font(.caption2.weight(.bold))
                            .foregroundStyle(.white)
                            .frame(width: 26, height: 26)
                            .background(Color.black.opacity(0.58), in: Circle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("放大浏览器画面")
                    .accessibilityIdentifier("browser-pip-expand")

                    Button {
                        store.closeViewer()
                    } label: {
                        Image(systemName: "xmark")
                            .font(.caption2.weight(.bold))
                            .foregroundStyle(.white)
                            .frame(width: 26, height: 26)
                            .background(Color.black.opacity(0.58), in: Circle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("关闭浏览器预览")
                    .accessibilityIdentifier("browser-pip-close")
                }
                .padding(6)

                Spacer(minLength: 4)

                if canTakeover {
                    Button {
                        MobileHaptics.medium()
                        Task { await store.takeover() }
                    } label: {
                        Text("我来操作")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(needsUser ? mobileTheme.onAttention : mobileTheme.onAction)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 5)
                            .background(needsUser ? mobileTheme.attention : mobileTheme.action, in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .padding(.bottom, 7)
                    .accessibilityIdentifier("browser-pip-takeover")
                }
            }
        }
        .frame(width: pipSize.width, height: pipSize.height)
        .background(Color(red: 11.0 / 255.0, green: 13.0 / 255.0, blue: 16.0 / 255.0))
        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        .padding(2)
        .background(
            needsUser ? mobileTheme.onAttention.opacity(0.85) : Color.white.opacity(0.18),
            in: RoundedRectangle(cornerRadius: 16, style: .continuous)
        )
        .position(currentPosition)
        .gesture(
            DragGesture(minimumDistance: 4)
                .onChanged { value in
                    dragTranslation = value.translation
                }
                .onEnded { value in
                    let finalPoint = CGPoint(
                        x: baseCenter.x + value.predictedEndTranslation.width,
                        y: baseCenter.y + value.predictedEndTranslation.height
                    )
                    let snapped = nearestCorner(
                        to: finalPoint,
                        pipSize: pipSize,
                        containerSize: containerSize,
                        safeInsets: safeInsets
                    )
                    MobileHaptics.selection()
                    MobileMotion.performSpring(MobileMotion.pipSnapSpring(reduceMotion: reduceMotion)) {
                        corner = snapped
                        dragTranslation = .zero
                    }
                }
        )
        .onTapGesture {
            MobileHaptics.light()
            MobileMotion.performSpring(MobileMotion.spring(reduceMotion: reduceMotion)) {
                store.expandToFullWatch()
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("browser-live-pip")
    }
}

private struct BrowserLiveStatusDot: View {
    let color: Color
    let pulsing: Bool

    var body: some View {
        TimelineView(.animation(paused: !pulsing)) { timeline in
            let angle = (timeline.date.timeIntervalSinceReferenceDate / 1.1) * (.pi * 2)
            let wave = pulsing ? CGFloat((sin(angle) + 1) * 0.5) : 0
            Circle()
                .fill(color)
                .frame(width: 7, height: 7)
                .scaleEffect(pulsing ? (1.0 + wave * 0.42) : 1.0)
                .opacity(pulsing ? (0.58 + wave * 0.42) : 1.0)
        }
    }
}
