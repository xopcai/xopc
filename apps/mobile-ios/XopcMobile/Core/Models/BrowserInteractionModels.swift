// swiftlint:disable file_length
import Foundation

enum BrowserInputPurpose: String, Codable, Equatable, CaseIterable, Sendable {
    case account
    case password
    case newPassword = "new_password"
    case otp
    case verification
    case name
    case phone
    case email
    case address
    case idNumber = "id_number"
    case birthDate = "birth_date"
    case custom
    case choice
    case date

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        let raw = try container.decode(String.self)
        self = BrowserInputPurpose(rawValue: raw) ?? .custom
    }

    var preservesWhitespace: Bool {
        self == .password || self == .newPassword || self == .account
    }
}

enum BrowserInputControl: String, Codable, Equatable, Sendable {
    case text
    case secret
    case choice
    case date

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        let raw = try container.decode(String.self)
        self = BrowserInputControl(rawValue: raw) ?? .text
    }
}

enum BrowserInputKeyboard: String, Codable, Equatable, Sendable {
    case `default`
    case number
    case phone
    case email
    case url

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        let raw = try container.decode(String.self)
        self = BrowserInputKeyboard(rawValue: raw) ?? .default
    }
}

enum BrowserInputCategory: String, Codable, Equatable, Sendable {
    case credential
    case personalInfo = "personal_info"

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        let raw = try container.decode(String.self)
        self = BrowserInputCategory(rawValue: raw) ?? .credential
    }
}

enum BrowserInputMode: String, Codable, Equatable, Sendable {
    case form
    case selection

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        let raw = try container.decode(String.self)
        self = BrowserInputMode(rawValue: raw) ?? .form
    }
}

enum BrowserInputFormStatus: String, Codable, Equatable, Sendable {
    case initial = "init"
    case submitting
    case filled
    case invalid
    case expired

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        let raw = try container.decode(String.self)
        self = BrowserInputFormStatus(rawValue: raw) ?? .expired
    }
}

enum BrowserInputFormOutcome: String, Codable, Equatable, Sendable {
    case submitted
    case notFilled = "not_filled"
    case stale
    case cancelled

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        let raw = try container.decode(String.self)
        self = BrowserInputFormOutcome(rawValue: raw) ?? .stale
    }
}

struct BrowserInputFieldDefinition: Codable, Equatable, Identifiable, Sendable {
    let key: String
    let purpose: BrowserInputPurpose
    let control: BrowserInputControl
    let label: String
    let required: Bool
    let keyboard: BrowserInputKeyboard?
    let maxLength: Int?
    let options: [String]?
    let prefill: String?

    var id: String {
        key
    }

    init(
        key: String,
        purpose: BrowserInputPurpose,
        control: BrowserInputControl,
        label: String,
        required: Bool,
        keyboard: BrowserInputKeyboard? = nil,
        maxLength: Int? = nil,
        options: [String]? = nil,
        prefill: String? = nil
    ) {
        self.key = key
        self.purpose = purpose
        self.control = control
        self.label = label
        self.required = required
        self.keyboard = keyboard
        self.maxLength = maxLength
        self.options = options
        self.prefill = prefill
    }
}

struct BrowserInputPickedSummaryItem: Codable, Equatable, Sendable {
    let label: String
    let hint: String
    let detail: String?

    init(label: String, hint: String, detail: String? = nil) {
        self.label = label
        self.hint = hint
        self.detail = detail
    }
}

struct BrowserInputFormView: Codable, Equatable, Identifiable, Sendable {
    let formId: String
    let conversationId: String
    let runId: String
    let toolCallId: String
    let revision: Int
    let title: String
    let message: String?
    let siteOrigin: String
    let siteHost: String
    let category: BrowserInputCategory
    let mode: BrowserInputMode
    let status: BrowserInputFormStatus
    let outcome: BrowserInputFormOutcome?
    let saveOffered: Bool
    let pickedSummary: [BrowserInputPickedSummaryItem]?
    let expiresAt: Int64
    let createdAt: Int64
    let updatedAt: Int64

    var id: String {
        formId
    }

    var isInit: Bool {
        status == .initial
    }

    var isActive: Bool {
        status == .initial || status == .submitting
    }

    var isFilled: Bool {
        status == .filled
    }

    var isExpired: Bool {
        status == .expired || status == .invalid
    }

    var isTerminal: Bool {
        isFilled || isExpired
    }

    func withStatus(_ nextStatus: BrowserInputFormStatus, revision nextRevision: Int? = nil) -> BrowserInputFormView {
        BrowserInputFormView(
            formId: formId,
            conversationId: conversationId,
            runId: runId,
            toolCallId: toolCallId,
            revision: nextRevision ?? (revision + 1),
            title: title,
            message: message,
            siteOrigin: siteOrigin,
            siteHost: siteHost,
            category: category,
            mode: mode,
            status: nextStatus,
            outcome: outcome,
            saveOffered: saveOffered,
            pickedSummary: pickedSummary,
            expiresAt: expiresAt,
            createdAt: createdAt,
            updatedAt: updatedAt
        )
    }
}

enum BrowserTakeoverKind: String, Codable, Equatable, Sendable {
    case captcha
    case login
    case payment
    case other

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        let raw = try container.decode(String.self)
        self = BrowserTakeoverKind(rawValue: raw) ?? .other
    }
}

enum BrowserTakeoverPhase: String, Codable, Equatable, Sendable {
    case pending
    case controlling
    case inProgress = "in_progress"
    case completed
    case expired

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        let raw = try container.decode(String.self)
        self = BrowserTakeoverPhase(rawValue: raw) ?? .expired
    }
}

struct BrowserTakeoverView: Codable, Equatable, Identifiable, Sendable {
    let assistanceId: String
    let conversationId: String
    let runId: String
    let toolCallId: String
    let revision: Int
    let kind: BrowserTakeoverKind
    let title: String
    let message: String
    let amountText: String?
    let phase: BrowserTakeoverPhase
    let site: String?
    let url: String?
    let driver: String?
    let browserSessionId: String
    let expiresAt: Int64
    let createdAt: Int64
    let updatedAt: Int64

    var id: String {
        assistanceId
    }

    var isTerminal: Bool {
        phase == .completed || phase == .expired
    }

    var isActive: Bool {
        phase == .controlling
    }

    var isInProgress: Bool {
        phase == .inProgress
    }

    var isOpen: Bool {
        !isTerminal
    }

    func withPhase(_ nextPhase: BrowserTakeoverPhase, revision nextRevision: Int? = nil) -> BrowserTakeoverView {
        BrowserTakeoverView(
            assistanceId: assistanceId,
            conversationId: conversationId,
            runId: runId,
            toolCallId: toolCallId,
            revision: nextRevision ?? (revision + 1),
            kind: kind,
            title: title,
            message: message,
            amountText: amountText,
            phase: nextPhase,
            site: site,
            url: url,
            driver: driver,
            browserSessionId: browserSessionId,
            expiresAt: expiresAt,
            createdAt: createdAt,
            updatedAt: updatedAt
        )
    }

    var previewStatus: BrowserPreviewStatus {
        let assistanceCategory: BrowserAssistanceCategory = switch kind {
        case .captcha: .captcha
        case .login: .login
        case .payment: .payment
        case .other: .other
        }
        return BrowserPreviewStatus(
            available: true,
            mode: driver == "extension" ? .extension : .managed,
            interactive: driver != "extension",
            status: .needsUser,
            runId: runId,
            conversationId: conversationId,
            browserSessionId: browserSessionId,
            assistanceId: assistanceId,
            assistanceCategory: assistanceCategory,
            driver: driver,
            reason: message,
            url: url
        )
    }
}

struct BrowserInputSavedAccountOption: Codable, Equatable, Identifiable, Sendable {
    let itemId: String
    let revision: Int
    let label: String
    let hint: String
    let hasTotp: Bool?
    let policy: BrowserVaultPolicy?

    var id: String {
        itemId
    }
}

struct BrowserInputGenericCredentialOption: Codable, Equatable, Identifiable, Sendable {
    let itemId: String
    let revision: Int
    let title: String
    let accountHint: String?
    let website: String?
    let owner: String?
    let hasTotp: Bool?

    var id: String {
        itemId
    }
}

struct BrowserInputSelectionOption: Codable, Equatable, Identifiable, Sendable {
    let optionId: String
    let hint: String
    let detail: String?
    let staged: Bool?

    var id: String {
        optionId
    }
}

struct BrowserInputSelectionPage: Codable, Equatable, Identifiable, Sendable {
    let pageId: String
    let purpose: BrowserInputPurpose
    let prompt: String
    let otherLabel: String
    let fieldKeys: [String]
    let options: [BrowserInputSelectionOption]
    let staged: BrowserInputSelectionOption?

    var id: String {
        pageId
    }
}

struct BrowserInputFormStartData: Codable, Equatable, Sendable {
    let formId: String
    let revision: Int
    let title: String
    let message: String?
    let siteOrigin: String
    let siteHost: String
    let category: BrowserInputCategory
    let mode: BrowserInputMode
    let saveOffered: Bool
    let sensitiveOrigin: Bool
    let expiresAt: Int64
    let fields: [BrowserInputFieldDefinition]
    let savedAccountsPrompt: String?
    let savedAccounts: [BrowserInputSavedAccountOption]?
    let vaultCredentials: [BrowserInputGenericCredentialOption]?
    let selectionIntro: String?
    let selectionPages: [BrowserInputSelectionPage]?
}

struct ConversationBrowserInteractionsPayload: Codable, Equatable, Sendable {
    let inputForms: [BrowserInputFormView]
    let takeovers: [BrowserTakeoverView]

    static let empty = ConversationBrowserInteractionsPayload(inputForms: [], takeovers: [])
}

struct BrowserInputStageResponse: Codable, Equatable, Sendable {
    let pageId: String
    let optionId: String
    let hint: String
}

struct BrowserInputSubmitFieldStatus: Codable, Equatable, Sendable {
    let key: String
    let status: String
}

struct BrowserInputSubmitResponse: Codable, Equatable, Sendable {
    let state: String
    let view: BrowserInputFormView
    let fields: [BrowserInputSubmitFieldStatus]
    let pickerAnswers: [String: String]?
}

struct BrowserTakeoverOpenResponse: Codable, Equatable, Sendable {
    let takeover: BrowserTakeoverView
    let controlStatus: BrowserPreviewStatus?
}

struct BrowserTakeoverActionResponse: Codable, Equatable, Sendable {
    let takeover: BrowserTakeoverView?
}

struct BrowserInputSelectionChoice: Codable, Equatable, Sendable {
    let pageId: String
    let optionId: String
}

enum BrowserInputSubmitPayload: Encodable, Equatable, Sendable {
    case direct(values: [String: String], saveToVault: Bool?)
    case saved(itemId: String, expectedRevision: Int?, isTotp: Bool?)
    case bindCredential(credentialId: String, expectedRevision: Int?)
    case selections([BrowserInputSelectionChoice])

    private enum CodingKeys: String, CodingKey {
        case mode
        case values
        case saveToVault
        case itemId
        case expectedRevision
        case isTotp
        case credentialId
        case selections
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case let .direct(values, saveToVault):
            try container.encode("direct", forKey: .mode)
            try container.encode(values, forKey: .values)
            try container.encodeIfPresent(saveToVault, forKey: .saveToVault)
        case let .saved(itemId, expectedRevision, isTotp):
            try container.encode("saved", forKey: .mode)
            try container.encode(itemId, forKey: .itemId)
            try container.encodeIfPresent(expectedRevision, forKey: .expectedRevision)
            try container.encodeIfPresent(isTotp, forKey: .isTotp)
        case let .bindCredential(credentialId, expectedRevision):
            try container.encode("bind_credential", forKey: .mode)
            try container.encode(credentialId, forKey: .credentialId)
            try container.encodeIfPresent(expectedRevision, forKey: .expectedRevision)
        case let .selections(selections):
            try container.encode("selections", forKey: .mode)
            try container.encode(selections, forKey: .selections)
        }
    }
}

enum BrowserInputFieldValidationCode: String, Equatable, Sendable {
    case required
    case invalidEmail = "invalid_email"
    case invalidDate = "invalid_date"
    case invalidChoice = "invalid_choice"
    case valueTooLong = "value_too_long"
    case invalidChars = "invalid_chars"
}

struct BrowserInputFieldValidationResult: Equatable, Sendable {
    let ok: Bool
    let code: BrowserInputFieldValidationCode?
    let message: String?

    static let valid = BrowserInputFieldValidationResult(ok: true, code: nil, message: nil)

    static func invalid(_ code: BrowserInputFieldValidationCode, message: String) -> Self {
        Self(ok: false, code: code, message: message)
    }

    func localizedMessage(locale: Locale) -> String? {
        guard !ok else { return nil }
        switch code {
        case .required:
            return AppLocalization.string("请填写此项。", locale: locale)
        case .invalidEmail:
            return AppLocalization.string("请输入有效的电子邮箱地址。", locale: locale)
        case .invalidDate:
            return AppLocalization.string("请输入有效的日期 (YYYY-MM-DD)。", locale: locale)
        case .invalidChoice:
            return AppLocalization.string("请从可选项中选择。", locale: locale)
        case .valueTooLong:
            return AppLocalization.string("输入内容超出长度限制。", locale: locale)
        case .invalidChars:
            return AppLocalization.string("输入包含无效字符。", locale: locale)
        case nil:
            return message ?? AppLocalization.string("输入格式无效。", locale: locale)
        }
    }
}

/// Shared client validation matching `packages/gateway-contract/src/browser-interactions.ts`.
/// Never trims `account`, `password`, or `new_password` because whitespace may be significant.
enum BrowserInputFieldValidator {
    private static let emailPattern = #"^[^\s@]+@[^\s@]+\.[^\s@]+$"#
    private static let isoDatePattern = #"^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$"#

    static func validate(
        field: BrowserInputFieldDefinition,
        value rawValue: String
    ) -> BrowserInputFieldValidationResult {
        if rawValue.contains("\0") {
            return .invalid(.invalidChars, message: "Input contains invalid characters.")
        }

        let effective = field.purpose.preservesWhitespace
            ? rawValue
            : rawValue.trimmingCharacters(in: .whitespacesAndNewlines)

        if effective.isEmpty {
            if !field.required {
                return .valid
            }
            return .invalid(.required, message: "This field is required.")
        }

        if rawValue.count > 4096 {
            return .invalid(.valueTooLong, message: "Value exceeds the maximum length of 4096 characters.")
        }

        if let maxLength = field.maxLength, rawValue.count > maxLength {
            return .invalid(.valueTooLong, message: "Value exceeds the maximum length of \(maxLength) characters.")
        }

        if field.purpose == .email {
            let trimmed = rawValue.trimmingCharacters(in: .whitespacesAndNewlines)
            let parts = trimmed.split(separator: "@", omittingEmptySubsequences: false)
            let matchesEmail = trimmed.range(of: emailPattern, options: .regularExpression) != nil
            let hasWhitespace = trimmed.rangeOfCharacter(from: .whitespacesAndNewlines) != nil
            if parts.count != 2
                || !matchesEmail
                || trimmed != rawValue
                || hasWhitespace
                || parts[1].hasPrefix(".")
                || parts[1].hasSuffix(".")
                || parts[1].contains("..")
            {
                return .invalid(.invalidEmail, message: "Enter a valid email address.")
            }
        }

        if field.purpose == .date {
            let trimmed = rawValue.trimmingCharacters(in: .whitespacesAndNewlines)
            if trimmed.range(of: isoDatePattern, options: .regularExpression) == nil {
                return .invalid(.invalidDate, message: "Enter a valid date (YYYY-MM-DD).")
            }
        }

        if field.purpose == .choice {
            guard let options = field.options, options.contains(rawValue) else {
                return .invalid(.invalidChoice, message: "Select one of the available options.")
            }
        }

        return .valid
    }
}

enum BrowserInteractionClientError: LocalizedError, Equatable, Sendable {
    case api(statusCode: Int, code: String, fieldKey: String?, message: String)

    var errorDescription: String? {
        switch self {
        case let .api(_, _, _, message):
            message
        }
    }

    var code: String {
        switch self {
        case let .api(_, code, _, _):
            code
        }
    }

    var statusCode: Int {
        switch self {
        case let .api(statusCode, _, _, _):
            statusCode
        }
    }

    var fieldKey: String? {
        switch self {
        case let .api(_, _, fieldKey, _):
            fieldKey
        }
    }

    var isStaleVaultOption: Bool {
        code == "VAULT_REVISION_CONFLICT"
            || code == "SAVED_ACCOUNT_UNAVAILABLE"
            || code == "SAVED_DETAIL_UNAVAILABLE"
    }

    static func formattedMessage(for error: Error, locale: Locale) -> String {
        if let apiError = error as? BrowserInteractionClientError {
            if apiError.code == "STALE_REF"
                || apiError.code == "FORM_EXPIRED"
                || apiError.code == "FORM_CLOSED"
                || apiError.code == "FORM_STALE"
                || apiError.code == "TAKEOVER_CLOSED"
            {
                return AppLocalization.string("页面已变化或表单已过期，请让助手重试。", locale: locale)
            }
            if apiError.isStaleVaultOption {
                return AppLocalization.string("保险箱中的账号已更新，请重新选择。", locale: locale)
            }
            if !apiError.errorDescription.isNilOrEmpty {
                return apiError.errorDescription ?? ""
            }
        }
        let desc = error.localizedDescription.trimmingCharacters(in: .whitespacesAndNewlines)
        return desc.isEmpty ? AppLocalization.string("操作失败，请稍后重试。", locale: locale) : desc
    }
}

private extension Optional where Wrapped == String {
    var isNilOrEmpty: Bool {
        self?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true
    }
}
