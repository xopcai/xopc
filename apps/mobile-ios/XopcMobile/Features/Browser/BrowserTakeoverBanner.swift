import SwiftUI

/// Compact circular chat-header entry button for an active managed/extension browser session,
/// featuring an amber attention badge when `status == .needsUser`.
struct BrowserLiveHeaderButton: View {
    @Environment(\.mobileTheme) private var mobileTheme

    let status: BrowserPreviewStatus
    let action: () -> Void

    private var needsUser: Bool {
        status.resolvedStatus == .needsUser || status.isApprovalPending
    }

    private var badgeColor: Color {
        if status.isPrivacyPaused || status.isStopped {
            return mobileTheme.secondary
        }
        if needsUser {
            return mobileTheme.onAttention
        }
        switch status.resolvedStatus {
        case .needsUser: return mobileTheme.onAttention
        case .human: return mobileTheme.success
        case .running: return mobileTheme.action
        case .ended: return mobileTheme.secondary
        }
    }

    var body: some View {
        Button(action: action) {
            ZStack(alignment: .topTrailing) {
                Image(systemName: status.isPrivacyPaused ? "eye.slash" : "globe")
                    .font(.title3)
                    .foregroundStyle(needsUser ? mobileTheme.onAttention : mobileTheme.foreground)
                    .frame(width: 44, height: 44)
                    .contentShape(Circle())

                Circle()
                    .fill(badgeColor)
                    .frame(width: 9, height: 9)
                    .padding(.top, 8)
                    .padding(.trailing, 8)
                    .accessibilityHidden(true)
            }
        }
        .buttonStyle(MobilePressStyle(
            radius: 22,
            restingBackground: needsUser ? mobileTheme.attention : mobileTheme.panel
        ))
        .accessibilityLabel(needsUser ? String(localized: "需要你操作网页") : String(localized: "查看实时画面"))
        .accessibilityIdentifier("chat-header-browser-live")
    }
}

/// Neutral-at-rest stop pill with a square icon that highlights soft red on press.
struct BrowserSubtleStopButtonStyle: ButtonStyle {
    let mobileTheme: MobileTheme
    var darkSurface = false

    func makeBody(configuration: Configuration) -> some View {
        let pressed = configuration.isPressed
        configuration.label
            .foregroundStyle(
                pressed
                    ? mobileTheme.danger
                    : (darkSurface ? Color.white.opacity(0.78) : mobileTheme.secondary)
            )
            .padding(.horizontal, 10)
            .frame(minHeight: 30)
            .background(
                pressed
                    ? mobileTheme.dangerSoft
                    : (darkSurface ? Color.white.opacity(0.12) : Color.primary.opacity(0.06)),
                in: Capsule()
            )
            .animation(.easeOut(duration: 0.12), value: pressed)
    }
}
