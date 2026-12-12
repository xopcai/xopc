import SwiftUI

struct ChatHeaderIdentityButton: View {
    let identity: ChatHeaderIdentityModel
    let avatar: ConfiguredAgentAvatar
    let action: () -> Void

    @Environment(\.mobileTheme) private var mobileTheme

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                avatar
                VStack(spacing: 1) {
                    Text(verbatim: identity.primaryText)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(mobileTheme.foreground)
                        .lineLimit(1)
                        .truncationMode(.tail)
                    if let secondaryText = identity.secondaryText, !secondaryText.isEmpty {
                        HStack(spacing: 4) {
                            Text(verbatim: secondaryText)
                                .font(.caption.weight(.medium))
                                .foregroundStyle(mobileTheme.secondary)
                                .lineLimit(1)
                                .truncationMode(.tail)
                            Image(systemName: "chevron.down")
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(mobileTheme.secondary)
                                .fixedSize()
                                .accessibilityHidden(true)
                        }
                    }
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 4)
            .frame(minHeight: 44)
            .contentShape(Capsule())
        }
        .buttonStyle(MobilePressStyle(radius: 22, restingBackground: mobileTheme.panel))
        .accessibilityElement(children: .combine)
        .accessibilityLabel(Text(verbatim: identity.accessibilitySummary))
        .accessibilityIdentifier("chat-header-identity")
    }
}
