import Foundation

enum CloudSocialProvider: String, Codable, Equatable, Hashable, CaseIterable, Sendable, Identifiable {
    case apple
    case google
    case github
    case oidc

    var id: String {
        rawValue
    }
}

struct CloudAuthProvidersResponse: Decodable, Equatable, Sendable {
    let ok: Bool?
    let emailOtp: Bool?
    let passkey: Bool?
    let providers: [String]
    let accessMode: String?

    var socialProviders: [CloudSocialProvider] {
        providers.compactMap { CloudSocialProvider(rawValue: $0.lowercased()) }
    }
}

struct CloudUserSummary: Codable, Equatable, Sendable {
    let id: String
    let email: String?
    let name: String?
}

struct CloudTenantSummary: Codable, Equatable, Sendable {
    let organizationId: String
    let workspaceId: String
    let principalId: String
    let roles: [String]?
}

struct CloudMobileTokenResponse: Decodable, Equatable, Sendable {
    let ok: Bool
    let accessToken: String
    let refreshToken: String
    let tokenType: String
    let expiresIn: Int
    let refreshExpiresAt: Int64
    let grantId: String
    let baseUrl: String
    let user: CloudUserSummary?
    let tenant: CloudTenantSummary?
    let bootstrap: CloudBootstrapPayload?

    var resolvedBaseURL: URL {
        URL(string: baseUrl) ?? CloudAuthClient.defaultBaseURL
    }

    var accessTokenExpiresAt: Date {
        Date().addingTimeInterval(TimeInterval(max(60, expiresIn)))
    }
}

struct CloudExpiringCreditLot: Codable, Equatable, Sendable {
    let creditMicro: String
    let expiresAt: Int64
}

struct CloudCreditsSummary: Codable, Equatable, Sendable {
    let availableCreditMicro: String
    let reservedCreditMicro: String
    let grantedCreditMicro: String?
    let purchasedCreditMicro: String?
    let minWakeCreditMicro: String?
    let monthlyFreeCreditMicro: String?
    let expiring: [CloudExpiringCreditLot]?
    let isPaid: Bool?

    static let microPerCredit: Double = 10000.0
    private static let posixLocale = Locale(identifier: "en_US_POSIX")

    static func formatCredits(microString: String?) -> String {
        guard let microString,
              let micro = Int64(microString.trimmingCharacters(in: .whitespacesAndNewlines))
        else { return "0.00" }
        let credits = Double(micro) / Self.microPerCredit
        return String(format: "%.2f", locale: Self.posixLocale, max(0, credits))
    }

    static func formatDisplayCredits(microString: String?) -> String {
        guard let microString,
              let micro = Int64(microString.trimmingCharacters(in: .whitespacesAndNewlines))
        else { return "0" }
        let credits = max(0, Double(micro) / Self.microPerCredit)
        let formatter = NumberFormatter()
        formatter.locale = Self.posixLocale
        formatter.numberStyle = .decimal
        formatter.maximumFractionDigits = credits < 10 && credits.truncatingRemainder(dividingBy: 1) != 0 ? 2 : 0
        formatter.minimumFractionDigits = 0
        return formatter.string(from: NSNumber(value: credits)) ?? "0"
    }

    var availableDisplayFormatted: String {
        Self.formatDisplayCredits(microString: availableCreditMicro)
    }

    var grantedDisplayFormatted: String {
        Self.formatDisplayCredits(microString: grantedCreditMicro)
    }

    var purchasedDisplayFormatted: String {
        Self.formatDisplayCredits(microString: purchasedCreditMicro)
    }

    var availableFormatted: String {
        Self.formatCredits(microString: availableCreditMicro)
    }

    var grantedFormatted: String {
        Self.formatCredits(microString: grantedCreditMicro)
    }

    var purchasedFormatted: String {
        Self.formatCredits(microString: purchasedCreditMicro)
    }

    var monthlyFreeFormatted: String {
        Self.formatCredits(microString: monthlyFreeCreditMicro)
    }

    var isDepleted: Bool {
        let available = Int64(availableCreditMicro) ?? 0
        let minWake = Int64(minWakeCreditMicro ?? "0") ?? 0
        return available < max(1, minWake)
    }
}

struct CloudCellSummary: Codable, Equatable, Sendable {
    let endpointId: String
    let lifecycle: String
    let activeGeneration: Int
    let onlineSince: Int64?
    let hibernatedAt: Int64?
    let nextWakeAtMs: Int64?
    let wakeRequired: Bool
}

struct CloudAccessSummary: Codable, Equatable, Sendable {
    let allowed: Bool
    let mode: String?
    let status: String
    let source: String?
    let waitlistStatus: String?
    let reason: String?
}

struct CloudCompanionProjectSummary: Decodable, Equatable, Sendable, Identifiable {
    let id: String
    let label: String
    let tier: String
    let gitBranch: String?
    let allowCodingAgent: Bool?
}

struct CloudCompanionDeviceSummary: Decodable, Equatable, Sendable, Identifiable {
    let deviceId: String
    let kind: String
    let displayName: String
    let platform: String
    let paused: Bool
    let screenLocked: Bool?
    let unattendedMode: String?
    let activeToolLabel: String?
    let chromeConnected: Bool?
    let projects: [CloudCompanionProjectSummary]?
    let codingAgents: [String]?

    var id: String {
        deviceId
    }
}

struct CloudCompanionDevicesResponse: Decodable, Equatable, Sendable {
    let ok: Bool
    let online: [CloudCompanionDeviceSummary]
}

struct CloudBootstrapPayload: Decodable, Equatable, Sendable {
    let ok: Bool
    let user: CloudUserSummary
    let tenant: CloudTenantSummary
    let access: CloudAccessSummary?
    let credits: CloudCreditsSummary
    let cell: CloudCellSummary
    let consoleUrl: String?
}

enum CloudAuthError: LocalizedError, Equatable, Sendable {
    case invalidResponse
    case rateLimited
    case invalidOTP(String?)
    case unauthorized(String?)
    case server(String)
    case transport
    case socialUnsupported(String)

    var errorDescription: String? {
        switch self {
        case .invalidResponse:
            AppLocalization.resolve("cloud_auth_error_unexpected")
        case .rateLimited:
            AppLocalization.resolve("platform_account_rate_limited")
        case let .invalidOTP(message):
            message ?? AppLocalization.resolve("cloud_auth_error_invalid_otp")
        case let .unauthorized(message):
            message ?? AppLocalization.resolve("cloud_auth_error_session_expired")
        case let .server(message):
            message
        case .transport:
            AppLocalization.resolve("cloud_auth_error_network")
        case let .socialUnsupported(message):
            message
        }
    }
}
