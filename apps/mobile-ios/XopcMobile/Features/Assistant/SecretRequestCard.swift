import SwiftUI

enum SecretInputMode: String, Hashable {
    case value
    case onePassword
}

struct SecretRequestCard: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.openURL) private var openURL
    @Environment(\.locale) private var locale

    let request: SecretRequestView
    let isSubmitting: Bool
    let errorMessage: String?
    let onSubmit: (SecretSubmissionPayload) async -> Bool

    @State private var inputMode: SecretInputMode = .value
    @State private var singleValue = ""
    @State private var fieldValues: [String: String] = [:]
    @State private var referenceText = ""
    @State private var localError: String?
    @State private var localSubmitting = false

    private var palette: ClarificationPalette {
        ClarificationPalette(theme: mobileTheme, dark: colorScheme == .dark)
    }

    private var busy: Bool {
        isSubmitting || localSubmitting
    }

    private var useReference: Bool {
        request.canUseReference && inputMode == .onePassword
    }

    private var canSubmitSave: Bool {
        SecretRequestInputValidator.canSubmitSave(
            for: request,
            singleValue: singleValue,
            fieldValues: fieldValues,
            referenceText: referenceText,
            useReference: useReference
        )
    }

    private var activeError: String? {
        if let localError, !localError.isEmpty {
            return localError
        }
        if let errorMessage, !errorMessage.isEmpty {
            return errorMessage
        }
        return nil
    }

    private var privacyNote: String {
        switch (request.delivery, request.hasMultipleFields) {
        case (.tool, _):
            AppLocalization.string("secret_privacy_tool", locale: locale)
        case (.file, false):
            AppLocalization.string("secret_privacy_file_single", locale: locale)
        case (.file, true):
            AppLocalization.string("secret_privacy_file_multi", locale: locale)
        }
    }

    var body: some View {
        if request.isPending {
            pendingCard
                .onChange(of: request.canUseReference) { _, allowed in
                    if !allowed && inputMode == .onePassword {
                        inputMode = .value
                        referenceText = ""
                        localError = nil
                    }
                }
        } else {
            SecretRequestAnsweredRow(request: request)
        }
    }

    private var pendingCard: some View {
        ClarificationCardShell(palette: palette, cornerRadius: mobileTheme.corner(20)) {
            VStack(alignment: .leading, spacing: 14) {
                headerSection
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        if let link = request.pageLink {
                            externalLinkSection(link)
                        }
                        if request.canUseReference {
                            SegmentedTabs(
                                options: [
                                    SegmentOption(
                                        id: SecretInputMode.value,
                                        title: "secret_input_mode_value",
                                        accessibilityID: "secret-request-mode-value"
                                    ),
                                    SegmentOption(
                                        id: SecretInputMode.onePassword,
                                        title: "secret_input_mode_one_password",
                                        accessibilityID: "secret-request-mode-onepassword"
                                    )
                                ],
                                selected: inputMode,
                                label: "secret_input_mode_label"
                            ) { selected in
                                MobileMotion.perform(MobileMotion.microDuration, reduceMotion: reduceMotion) {
                                    inputMode = selected
                                    localError = nil
                                }
                            }
                            .disabled(busy)
                        }
                        inputsSection
                        if let activeError {
                            errorBanner(activeError)
                        }
                    }
                }
                .scrollBounceBehavior(.basedOnSize)
                .frame(maxHeight: 320)

                actionSection
            }
            .padding(16)
        }
        .accessibilityIdentifier("secret-request-card")
    }

    @ViewBuilder
    private var inputsSection: some View {
        if useReference {
            VStack(alignment: .leading, spacing: 6) {
                TextField(
                    SecretReference.onePasswordPlaceholder,
                    text: Binding(
                        get: { referenceText },
                        set: { newValue in
                            referenceText = newValue
                            localError = nil
                        }
                    )
                )
                .font(.subheadline.monospaced())
                .foregroundStyle(palette.primaryText)
                .textContentType(.none)
                .autocorrectionDisabled(true)
                .textInputAutocapitalization(.never)
                .padding(.horizontal, 12)
                .padding(.vertical, 11)
                .background(palette.inputFill, in: .rect(cornerRadius: 12))
                .disabled(busy)
                .accessibilityLabel(Text(String(
                    format: AppLocalization.string("%@ 1Password 引用", locale: locale),
                    request.label
                )))
                .accessibilityIdentifier("secret-request-reference-input")
            }
        } else if let fields = request.fields, !fields.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                ForEach(fields) { field in
                    VStack(alignment: .leading, spacing: 5) {
                        HStack(spacing: 4) {
                            Text(field.label)
                                .font(.caption.weight(.medium))
                                .foregroundStyle(palette.secondaryText)
                            if !field.isRequired {
                                Text(AppLocalization.string("可选", locale: locale))
                                    .font(.caption2)
                                    .foregroundStyle(palette.tertiaryText)
                            }
                        }
                        SecretValueInputRow(
                            placeholder: field.placeholder ?? AppLocalization.string("粘贴凭据", locale: locale),
                            accessibilityLabel: field.label,
                            accessibilityID: "secret-request-field-\(field.id)",
                            isSecret: field.isSecret,
                            disabled: busy,
                            palette: palette,
                            text: Binding(
                                get: { fieldValues[field.id] ?? "" },
                                set: { newValue in
                                    fieldValues[field.id] = newValue
                                    localError = nil
                                }
                            ),
                            onSubmitEditing: submitSave
                        )
                    }
                }
            }
        } else {
            SecretValueInputRow(
                placeholder: request.placeholder ?? AppLocalization.string("粘贴凭据", locale: locale),
                accessibilityLabel: request.label,
                accessibilityID: "secret-request-single-input",
                isSecret: true,
                disabled: busy,
                palette: palette,
                text: Binding(
                    get: { singleValue },
                    set: { newValue in
                        singleValue = newValue
                        localError = nil
                    }
                ),
                onSubmitEditing: submitSave
            )
        }
    }

    private var actionSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            Button(action: submitSave) {
                Group {
                    if busy {
                        ProgressView().tint(palette.onAccent)
                    } else {
                        Text(AppLocalization.string("安全保存", locale: locale))
                            .font(.subheadline.weight(.semibold))
                    }
                }
                .foregroundStyle(palette.onAccent)
                .frame(maxWidth: .infinity, minHeight: 44)
                .background(palette.accent.opacity(!canSubmitSave || busy ? 0.45 : 1), in: .rect(cornerRadius: 12))
            }
            .buttonStyle(.plain)
            .disabled(!canSubmitSave || busy)
            .accessibilityIdentifier("secret-request-save")

            HStack(alignment: .center, spacing: 10) {
                HStack(alignment: .top, spacing: 6) {
                    Image(systemName: "checkmark.shield")
                        .font(.caption)
                        .foregroundStyle(palette.tertiaryText)
                        .padding(.top, 1)
                        .accessibilityHidden(true)
                    Text(privacyNote)
                        .font(.caption)
                        .foregroundStyle(palette.secondaryText)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                Button(action: submitDecline) {
                    Text(AppLocalization.string("拒绝", locale: locale))
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(palette.secondaryText)
                        .padding(.horizontal, 10)
                        .frame(minHeight: 36)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .disabled(busy)
                .accessibilityIdentifier("secret-request-decline")
            }
        }
    }
}

private extension SecretRequestCard {
    var headerSection: some View {
        HStack(alignment: .top, spacing: 10) {
            ZStack {
                RoundedRectangle(cornerRadius: 10)
                    .fill(palette.accentSoft)
                    .frame(width: 34, height: 34)
                Image(systemName: "lock.shield.fill")
                    .font(.callout.weight(.semibold))
                    .foregroundStyle(palette.accent)
            }
            .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: 3) {
                Text(request.label)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(palette.primaryText)
                    .fixedSize(horizontal: false, vertical: true)
                let trimmedReason = request.reason.trimmingCharacters(in: .whitespacesAndNewlines)
                if !trimmedReason.isEmpty {
                    Text(trimmedReason)
                        .font(.footnote)
                        .foregroundStyle(palette.secondaryText)
                        .fixedSize(horizontal: false, vertical: true)
                        .textSelection(.enabled)
                }
            }
            Spacer(minLength: 0)
        }
    }

    func externalLinkSection(_ link: SecretRequestPageLink) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Button {
                openURL(link.url)
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "arrow.up.right.square")
                        .font(.subheadline.weight(.medium))
                    Text(String(format: AppLocalization.string("打开 %@", locale: locale), link.host))
                        .font(.subheadline.weight(.medium))
                        .lineLimit(1)
                }
                .foregroundStyle(palette.tonalText)
                .frame(maxWidth: .infinity, minHeight: 40)
                .background(palette.tonalFill, in: .rect(cornerRadius: 12))
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("secret-request-open-url")

            if request.url != nil {
                Text(link.url.absoluteString)
                    .font(.caption2.monospaced())
                    .foregroundStyle(palette.secondaryText)
                    .lineLimit(2)
                    .textSelection(.enabled)
            }
        }
    }

    func errorBanner(_ message: String) -> some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.caption)
                .foregroundStyle(palette.danger)
                .padding(.top, 2)
                .accessibilityHidden(true)
            Text(message)
                .font(.caption)
                .foregroundStyle(palette.danger)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(mobileTheme.dangerSoft, in: .rect(cornerRadius: 10))
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("secret-request-error")
    }

    func submitSave() {
        guard !busy else { return }
        switch SecretRequestInputValidator.buildSavePayload(
            for: request,
            singleValue: singleValue,
            fieldValues: fieldValues,
            referenceText: referenceText,
            useReference: useReference
        ) {
        case let .failure(validationError):
            localError = validationError.localizedMessage
        case let .success(payload):
            submitClearingInputs(payload)
        }
    }

    func submitDecline() {
        guard !busy else { return }
        submitClearingInputs(.decline)
    }

    func submitClearingInputs(_ payload: SecretSubmissionPayload) {
        // Clear in-memory inputs immediately before awaiting so iOS AutoFill does not offer to save a password.
        let savedSingle = singleValue
        let savedFields = fieldValues
        let savedReference = referenceText
        singleValue = ""
        fieldValues = [:]
        referenceText = ""
        localError = nil
        localSubmitting = true
        clarificationHaptic()

        Task { @MainActor in
            let accepted = await onSubmit(payload)
            localSubmitting = false
            if !accepted {
                singleValue = savedSingle
                fieldValues = savedFields
                referenceText = savedReference
            }
        }
    }
}

private struct SecretValueInputRow: View {
    @Environment(\.locale) private var locale
    let placeholder: String
    let accessibilityLabel: String
    let accessibilityID: String
    let isSecret: Bool
    let disabled: Bool
    let palette: ClarificationPalette
    @Binding var text: String
    let onSubmitEditing: () -> Void

    @State private var revealed = false

    var body: some View {
        HStack(spacing: 8) {
            Group {
                if isSecret && !revealed {
                    SecureField(placeholder, text: $text)
                } else {
                    TextField(placeholder, text: $text)
                }
            }
            .font(.subheadline)
            .foregroundStyle(palette.primaryText)
            .textContentType(.none)
            .autocorrectionDisabled(true)
            .textInputAutocapitalization(.never)
            .disabled(disabled)
            .onSubmit(onSubmitEditing)
            .accessibilityLabel(accessibilityLabel)
            .accessibilityIdentifier(accessibilityID)

            if isSecret {
                Button {
                    revealed.toggle()
                } label: {
                    Image(systemName: revealed ? "eye.slash" : "eye")
                        .font(.footnote)
                        .foregroundStyle(palette.secondaryText)
                        .frame(width: 30, height: 30)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .disabled(disabled)
                .accessibilityLabel(Text(AppLocalization.string(
                    revealed ? "隐藏凭据" : "显示凭据",
                    locale: locale
                )))
                .accessibilityIdentifier("\(accessibilityID)-toggle")
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .frame(minHeight: 44)
        .background(palette.inputFill, in: .rect(cornerRadius: 12))
    }
}

struct SecretRequestAnsweredRow: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.locale) private var locale

    let request: SecretRequestView

    private var palette: ClarificationPalette {
        ClarificationPalette(theme: mobileTheme, dark: colorScheme == .dark)
    }

    private var iconName: String {
        request.status == .saved ? "checkmark" : "minus"
    }

    private var statusText: String {
        switch request.status {
        case .saved:
            AppLocalization.string("已安全保存并保持私密", locale: locale)
        case .declined:
            AppLocalization.string("已拒绝", locale: locale)
        case .cancelled, .pending:
            AppLocalization.string("请求已结束", locale: locale)
        }
    }

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: iconName)
                .font(.caption.weight(.semibold))
                .foregroundStyle(request.status == .saved ? mobileTheme.success : palette.secondaryText)
                .accessibilityHidden(true)
            Text("\(request.label) · \(statusText)")
                .font(.caption)
                .foregroundStyle(palette.secondaryText)
                .lineLimit(2)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
        .background(palette.grouped, in: .rect(cornerRadius: mobileTheme.corner(12)))
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("secret-request-answered-\(request.requestId)")
    }
}
