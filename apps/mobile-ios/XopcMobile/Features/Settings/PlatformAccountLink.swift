import SwiftUI

struct PlatformAccountLink: View {
    @Environment(\.locale) private var locale
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(AppState.self) private var appState
    @Environment(PlatformAccountSession.self) private var session

    static var isAvailable: Bool {
        true
    }

    static var supportsAppleSignIn: Bool {
        Bundle.main.bundleIdentifier == "ai.xopc.xopc"
    }

    private var isSignedIn: Bool {
        appState.cloudProfile != nil || session.account != nil
    }

    private var titleText: String {
        if let name = CloudRuntimeStatus.shared.bootstrap?.user.name, !name.isEmpty {
            return name
        }
        if let name = session.account?.name, !name.isEmpty {
            return name
        }
        if let email = CloudRuntimeStatus.shared.bootstrap?.user.email ?? session.account?.email, !email.isEmpty {
            return email
        }
        return "XOPC Cloud"
    }

    private var subtitleText: String {
        let email = CloudRuntimeStatus.shared.bootstrap?.user.email ?? session.account?.email
        if let credits = CloudRuntimeStatus.shared.bootstrap?.credits {
            if let email, !email.isEmpty, email != titleText {
                return "\(email) · \(credits.availableFormatted) Credits"
            }
            return "\(credits.availableFormatted) Credits"
        }
        if let email, !email.isEmpty, email != titleText {
            return email
        }
        return AppLocalization.string("cloud_account_instance_status", locale: locale)
    }

    private var initials: String {
        String(titleText.trimmingCharacters(in: .whitespacesAndNewlines).prefix(1)).uppercased()
    }

    var body: some View {
        NavigationLink {
            PlatformAccountView()
        } label: {
            HStack(spacing: 13) {
                if isSignedIn {
                    Text(initials.isEmpty ? "X" : initials)
                        .font(.headline.weight(.semibold))
                        .foregroundStyle(mobileTheme.action)
                        .frame(width: 44, height: 44)
                        .background(mobileTheme.accentSoft, in: Circle())
                    VStack(alignment: .leading, spacing: 3) {
                        HStack(spacing: 6) {
                            Text(verbatim: titleText)
                                .font(.body.weight(.semibold))
                                .foregroundStyle(mobileTheme.foreground)
                                .lineLimit(1)
                            Text("XOPC Cloud")
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(mobileTheme.action)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(mobileTheme.accentSoft, in: Capsule())
                        }
                        Text(verbatim: subtitleText)
                            .mobileTextStyle(.caption)
                            .foregroundStyle(mobileTheme.secondary)
                            .lineLimit(1)
                    }
                } else {
                    Image(systemName: "icloud.fill")
                        .font(.title3)
                        .foregroundStyle(mobileTheme.action)
                        .frame(width: 44, height: 44)
                        .background(mobileTheme.accentSoft, in: Circle())
                    VStack(alignment: .leading, spacing: 3) {
                        Text(AppLocalization.string("settings_account_signin_title", locale: locale))
                            .font(.body.weight(.semibold))
                            .foregroundStyle(mobileTheme.action)
                        Text(AppLocalization.string("settings_account_signin_subtitle", locale: locale))
                            .mobileTextStyle(.caption)
                            .foregroundStyle(mobileTheme.secondary)
                            .lineLimit(1)
                    }
                }
            }
            .padding(.vertical, 3)
        }
        .accessibilityIdentifier("settings-platform-account")
    }
}
