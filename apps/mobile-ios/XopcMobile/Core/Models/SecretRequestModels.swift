import Foundation

enum SecretRequestDelivery: String, Codable, Equatable, Sendable {
    case tool
    case file
}

enum SecretRequestStatus: String, Codable, Equatable, Sendable {
    case pending
    case saved
    case declined
    case cancelled
}

struct SecretRequestField: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let label: String
    let placeholder: String?
    let required: Bool?
    let secret: Bool?

    var isRequired: Bool {
        required != false
    }

    var isSecret: Bool {
        secret != false
    }
}

struct SecretRequestPageLink: Equatable, Sendable {
    let url: URL
    let host: String
}

struct SecretRequestView: Codable, Equatable, Identifiable, Sendable {
    let requestId: String
    let conversationId: String
    let runId: String
    let toolCallId: String
    let label: String
    let reason: String
    let url: String?
    let placeholder: String?
    let delivery: SecretRequestDelivery
    let fields: [SecretRequestField]?
    let status: SecretRequestStatus
    let supportsReference: Bool
    let createdAt: Int
    let updatedAt: Int
    let expiresAt: Int?

    var id: String {
        requestId
    }

    var isPending: Bool {
        status == .pending
    }

    var hasMultipleFields: Bool {
        !(fields ?? []).isEmpty
    }

    var canUseReference: Bool {
        supportsReference && !hasMultipleFields
    }

    var validatedPageURL: URL? {
        guard let url else { return nil }
        return Self.validatePageURL(url)
    }

    var pageLink: SecretRequestPageLink? {
        let resolved: URL? = if let url {
            Self.validatePageURL(url)
        } else if let extracted = Self.extractSingleReasonURL(from: reason) {
            Self.validatePageURL(extracted)
        } else {
            nil
        }
        guard let resolved, let host = resolved.host, !host.isEmpty else { return nil }
        let displayHost = resolved.port.map { "\(host):\($0)" } ?? host
        return SecretRequestPageLink(url: resolved, host: displayHost)
    }

    static func validatePageURL(_ raw: String) -> URL? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              !trimmed.contains(where: \.isNewline),
              let components = URLComponents(string: trimmed),
              let scheme = components.scheme?.lowercased(),
              scheme == "https" || scheme == "http",
              components.user == nil,
              components.password == nil,
              let host = components.host,
              !host.isEmpty,
              let schemeSeparator = trimmed.range(of: "://")
        else {
            return nil
        }
        let afterScheme = trimmed[schemeSeparator.upperBound...]
        let authorityEnd = afterScheme.firstIndex(where: { $0 == "/" || $0 == "?" || $0 == "#" }) ?? afterScheme.endIndex
        let authority = afterScheme[..<authorityEnd]
        guard !authority.isEmpty,
              !authority.contains("@"),
              !authority.contains("\\"),
              let url = components.url,
              url.user == nil,
              url.password == nil
        else {
            return nil
        }
        return url
    }

    static func extractSingleReasonURL(from reason: String) -> String? {
        let pattern = #"`(https?://[^`\s]+)`|<(https?://[^>\s]+)>|\]\((https?://(?:[^()\s]|\([^()\s]*\))+)\)|(https?://[^\s<>"'`\[\]]+)"#
        guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else {
            return nil
        }
        let nsReason = reason as NSString
        let matches = regex.matches(in: reason, range: NSRange(location: 0, length: nsReason.length))
        var candidates: [String] = []
        var canonicalSeen: Set<String> = []
        for match in matches {
            let extracted: String? = if match.range(at: 1).location != NSNotFound {
                nsReason.substring(with: match.range(at: 1))
            } else if match.range(at: 2).location != NSNotFound {
                nsReason.substring(with: match.range(at: 2))
            } else if match.range(at: 3).location != NSNotFound {
                nsReason.substring(with: match.range(at: 3))
            } else if match.range(at: 4).location != NSNotFound {
                trimTrailingPunctuation(nsReason.substring(with: match.range(at: 4)))
            } else {
                nil
            }
            guard let extracted, let validated = validatePageURL(extracted) else { continue }
            let key = validated.absoluteString
            if canonicalSeen.insert(key).inserted {
                candidates.append(key)
            }
        }
        return candidates.count == 1 ? candidates[0] : nil
    }

    private static func trimTrailingPunctuation(_ raw: String) -> String {
        var result = raw
        let punctuation: Set<Character> = [".", ",", ";", ":", "!", "?", ")"]
        while let last = result.last, punctuation.contains(last) {
            if last == ")" {
                let openCount = result.filter { $0 == "(" }.count
                let closeCount = result.filter { $0 == ")" }.count
                if openCount >= closeCount {
                    break
                }
            }
            result.removeLast()
        }
        return result
    }
}

struct SecretReference: Codable, Equatable, Sendable {
    static let onePasswordProviderID = "one_password"
    static let onePasswordPlaceholder = "op://vault/item/field"

    let provider: String
    let reference: String

    static func isValidOnePasswordReference(_ raw: String) -> Bool {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.utf8.count <= 1024,
              !trimmed.contains("\r"), !trimmed.contains("\n")
        else {
            return false
        }
        let pattern = #"^op://[^/\r\n]+(?:/[^/\r\n]+){2,3}(?:\?[a-z-]+=[A-Za-z0-9_-]+)?$"#
        return trimmed.range(of: pattern, options: .regularExpression) != nil
    }
}

struct SecretSubmissionPayload: Encodable, Equatable, Sendable {
    let action: String
    let value: String?
    let values: [String: String]?
    let reference: SecretReference?

    static func save(value: String) -> Self {
        Self(action: "save", value: value, values: nil, reference: nil)
    }

    static func save(values: [String: String]) -> Self {
        Self(action: "save", value: nil, values: values, reference: nil)
    }

    static func save(reference: SecretReference) -> Self {
        Self(action: "save", value: nil, values: nil, reference: reference)
    }

    static let decline = Self(action: "decline", value: nil, values: nil, reference: nil)
}

enum SecretInputValidationError: Error, Equatable, Sendable {
    case missingRequiredValue
    case invalidOnePasswordReference
    case referenceNotAllowed

    var localizedMessage: String {
        switch self {
        case .missingRequiredValue:
            AppLocalization.resolve("请填写必填凭据")
        case .invalidOnePasswordReference:
            AppLocalization.resolve("请输入有效的 1Password 引用，例如 op://vault/item/field")
        case .referenceNotAllowed:
            AppLocalization.resolve("当前请求不支持引用输入")
        }
    }
}

enum SecretRequestInputValidator {
    static func canSubmitSave(
        for request: SecretRequestView,
        singleValue: String,
        fieldValues: [String: String],
        referenceText: String,
        useReference: Bool
    ) -> Bool {
        if useReference {
            return request.canUseReference && !referenceText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
        if let fields = request.fields, !fields.isEmpty {
            let hasRequired = fields.allSatisfy { field in
                guard field.isRequired else { return true }
                let raw = fieldValues[field.id] ?? ""
                return !raw.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            }
            let hasAny = fields.contains { field in
                let raw = fieldValues[field.id] ?? ""
                return !raw.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            }
            return hasRequired && hasAny
        }
        return !singleValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    static func buildSavePayload(
        for request: SecretRequestView,
        singleValue: String,
        fieldValues: [String: String],
        referenceText: String,
        useReference: Bool
    ) -> Result<SecretSubmissionPayload, SecretInputValidationError> {
        if useReference {
            guard request.canUseReference else {
                return .failure(.referenceNotAllowed)
            }
            let trimmed = referenceText.trimmingCharacters(in: .whitespacesAndNewlines)
            guard SecretReference.isValidOnePasswordReference(trimmed) else {
                return .failure(.invalidOnePasswordReference)
            }
            return .success(.save(reference: SecretReference(
                provider: SecretReference.onePasswordProviderID,
                reference: trimmed
            )))
        }
        if let fields = request.fields, !fields.isEmpty {
            var resolved: [String: String] = [:]
            for field in fields {
                let raw = fieldValues[field.id] ?? ""
                if raw.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    if field.isRequired {
                        return .failure(.missingRequiredValue)
                    }
                    continue
                }
                resolved[field.id] = raw
            }
            guard !resolved.isEmpty else {
                return .failure(.missingRequiredValue)
            }
            return .success(.save(values: resolved))
        }
        guard !singleValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            return .failure(.missingRequiredValue)
        }
        return .success(.save(value: singleValue))
    }
}

struct SecretRequestsListResponse: Decodable, Equatable, Sendable {
    let requests: [SecretRequestView]
}

struct SecretRequestResponseResult: Decodable, Equatable, Sendable {
    let ok: Bool
    let request: SecretRequestView
}
