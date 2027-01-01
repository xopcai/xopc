import Foundation

enum GatewayClientError: LocalizedError, Equatable {
    case invalidURL
    case invalidResponse
    case invalidPayload(String)
    case http(statusCode: Int, message: String?)
    case hostedShareAuthRequired(message: String?)
    case insufficientCredits(message: String?)
    case voiceSessionConflict(message: String?)
    case voiceError(code: String, message: String?)
    case server(String)
    case transport

    var isConnectionInterruption: Bool {
        switch self {
        case .transport, .http(statusCode: 502 ... 504, message: _): true
        default: false
        }
    }

    var errorDescription: String? {
        switch self {
        case .invalidURL:
            AppLocalization.resolve("Gateway 地址无效")
        case .invalidResponse:
            AppLocalization.resolve("Gateway 返回了无效响应")
        case let .invalidPayload(message):
            AppLocalization.resolve("无法解析 Gateway 响应：\(message)")
        case let .http(statusCode, message):
            message ?? AppLocalization.resolve("Gateway 请求失败（\(statusCode)）")
        case let .hostedShareAuthRequired(message):
            message ?? AppLocalization.resolve("未连接公网托管分享")
        case let .insufficientCredits(message):
            message ?? AppLocalization.resolve("cloud_credits_insufficient_message")
        case let .voiceSessionConflict(message):
            message ?? AppLocalization.resolve("Gateway 请求失败（\(409)）")
        case let .voiceError(_, message):
            message ?? AppLocalization.resolve("语音通话失败，请重试")
        case let .server(message):
            NSLocalizedString(message, comment: "Gateway error returned or generated at runtime")
        case .transport:
            AppLocalization.resolve("无法连接 Gateway，请检查地址、网络和服务状态")
        }
    }
}

enum SecretRequestClientError: LocalizedError, Equatable, Sendable {
    case api(statusCode: Int, code: String?, message: String?)

    private static let safeErrorCodes: Set<String> = [
        "not_found",
        "already_answered",
        "fields_mismatch",
        "agent_stopped",
        "store_failed",
        "reference_unreadable",
        "record_failed",
        "invalid_ref",
        "bad_request",
        "forbidden"
    ]

    var statusCode: Int {
        switch self {
        case let .api(statusCode, _, _): statusCode
        }
    }

    var code: String? {
        switch self {
        case let .api(_, code, _): code
        }
    }

    var errorDescription: String? {
        switch self {
        case let .api(_, code, message):
            let trimmed = message?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            if let code, Self.safeErrorCodes.contains(code), !trimmed.isEmpty {
                return trimmed
            }
            return AppLocalization.resolve("无法提交凭据，请重试")
        }
    }

    static func safeFailureMessage(for error: Error) -> String {
        if let secretError = error as? SecretRequestClientError {
            return secretError.errorDescription ?? AppLocalization.resolve("无法提交凭据，请重试")
        }
        return AppLocalization.resolve("无法提交凭据，请重试")
    }
}
