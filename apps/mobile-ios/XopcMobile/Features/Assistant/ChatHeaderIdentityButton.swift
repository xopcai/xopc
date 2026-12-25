import SwiftUI

struct ChatHeaderIdentityButton: View {
    let identity: ChatHeaderIdentityModel
    let avatar: ConfiguredAgentAvatar
    let action: () -> Void

    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                avatar
                Text(verbatim: identity.primaryText)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(mobileTheme.foreground)
                    .lineLimit(dynamicTypeSize.isAccessibilitySize ? 3 : 2)
                    .fixedSize(horizontal: false, vertical: true)
                    .truncationMode(.tail)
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
