// swiftlint:disable file_length
import SwiftUI

private enum BrowserInputCardSheet: Identifiable {
    case directForm(BrowserInputFormStartData)
    case stagePage(pageID: String, pageTitle: String, data: BrowserInputFormStartData)
    case bindCredential(BrowserInputGenericCredentialOption)

    var id: String {
        switch self {
        case let .directForm(data):
            "direct:\(data.formId):\(data.revision)"
        case let .stagePage(pageID, _, data):
            "stage:\(data.formId):\(pageID):\(data.revision)"
        case let .bindCredential(cred):
            "bind:\(cred.itemId):\(cred.revision)"
        }
    }
}

// Interactive chat card for `browser_request_input` supporting terminal pills,
// compact direct-form pills, and inline Vault selection / multi-page personal info cards.
// swiftlint:disable:next type_body_length
struct BrowserInputCard: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    let form: BrowserInputFormView
    let conversation: ConversationSelection
    let state: AssistantState
    let configuration: GatewayConfiguration
    let onDismissKeyboard: () -> Void

    @State private var peekData: BrowserInputFormStartData?
    @State private var peeking = false
    @State private var starting = false
    @State private var submittingID: String?
    @State private var errorMessage: String?
    @State private var activeSheet: BrowserInputCardSheet?

    @State private var pageIndex = 0
    @State private var selectedByPage: [String: String] = [:]
    @State private var stagedByPage: [String: BrowserInputSelectionOption] = [:]

    private var isCredential: Bool {
        form.category == .credential
    }

    private var selectionPages: [BrowserInputSelectionPage] {
        peekData?.selectionPages ?? []
    }

    private var activePage: BrowserInputSelectionPage? {
        guard !selectionPages.isEmpty else { return nil }
        return selectionPages[min(pageIndex, selectionPages.count - 1)]
    }

    private var selectedPageCount: Int {
        selectionPages.filter { selectedByPage[$0.pageId] != nil }.count
    }

    private var requiredFieldKeys: Set<String> {
        Set((peekData?.fields ?? []).filter(\.required).map(\.key))
    }

    private func isPageRequired(_ page: BrowserInputSelectionPage) -> Bool {
        let requiredKeys = requiredFieldKeys
        guard !requiredKeys.isEmpty else { return false }
        return page.fieldKeys.contains { requiredKeys.contains($0) }
    }

    private var canSubmitSelections: Bool {
        guard !selectionPages.isEmpty, !selectedByPage.isEmpty else { return false }
        return selectionPages.allSatisfy { page in
            !isPageRequired(page) || selectedByPage[page.pageId] != nil
        }
    }

    var body: some View {
        Group {
            if form.isFilled || form.isExpired {
                terminalPill
            } else if form.mode == .form {
                directFormPill
            } else {
                selectionCard
            }
        }
        .task(id: "\(form.formId):\(form.mode.rawValue):\(form.status.rawValue)") {
            guard form.isInit, form.mode == .selection else { return }
            await loadPeek()
        }
        .onChange(of: form.status) { _, newStatus in
            if newStatus != .initial {
                activeSheet = nil
            }
        }
        .sheet(item: $activeSheet) { sheet in
            switch sheet {
            case let .directForm(data):
                BrowserInputFormSheet(
                    mode: .directForm,
                    formID: form.formId,
                    data: data,
                    conversation: conversation,
                    state: state,
                    configuration: configuration,
                    onStaged: nil
                )
            case let .stagePage(pageID, pageTitle, data):
                BrowserInputFormSheet(
                    mode: .stagePage(pageID: pageID, pageTitle: pageTitle),
                    formID: form.formId,
                    data: data,
                    conversation: conversation,
                    state: state,
                    configuration: configuration,
                    onStaged: { staged in
                        let option = BrowserInputSelectionOption(
                            optionId: staged.optionId,
                            hint: staged.hint,
                            detail: nil,
                            staged: true
                        )
                        stagedByPage[staged.pageId] = option
                        selectedByPage[staged.pageId] = staged.optionId
                    }
                )
            case let .bindCredential(credential):
                BrowserBindCredentialSheet(
                    formID: form.formId,
                    siteHost: form.siteHost,
                    credential: credential,
                    conversation: conversation,
                    state: state,
                    configuration: configuration,
                    onRefreshPeek: { message in
                        errorMessage = message
                        await loadPeek(preserveErrorMessage: true)
                    }
                )
            }
        }
    }

    // MARK: - Terminal Pill

    private var terminalPill: some View {
        let summaryText = form.pickedSummary?
            .map(\.hint)
            .filter { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
            .joined(separator: " · ")

        return HStack(spacing: 10) {
            Image(systemName: form.isFilled ? "checkmark.circle.fill" : (isCredential ? "key.fill" : "person.fill"))
                .font(.caption.weight(.semibold))
                .foregroundStyle(form.isFilled ? mobileTheme.success : mobileTheme.secondary)
                .frame(width: 28, height: 28)
                .background(
                    form.isFilled ? mobileTheme.successSoft : mobileTheme.grouped,
                    in: Circle()
                )
                .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: form.title)
                    .font(.caption.weight(.medium))
                    .foregroundStyle(mobileTheme.foreground)
                    .lineLimit(1)
                let subtitle = (summaryText?.isEmpty == false ? summaryText : nil) ?? form.siteHost
                Text(verbatim: subtitle)
                    .font(.caption2)
                    .foregroundStyle(mobileTheme.secondary)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }

            Spacer(minLength: 4)

            HStack(spacing: 4) {
                Image(systemName: form.isFilled ? "checkmark.circle.fill" : "clock")
                    .font(.caption2)
                    .accessibilityHidden(true)
                Text(AppLocalization.string(form.isFilled ? "已填写" : "已失效", locale: locale))
                    .font(.caption.weight(.medium))
            }
            .foregroundStyle(form.isFilled ? mobileTheme.success : mobileTheme.secondary)
            .padding(.horizontal, 10)
            .frame(height: 28)
            .background(
                form.isFilled ? mobileTheme.successSoft : mobileTheme.grouped,
                in: Capsule()
            )
        }
        .padding(.vertical, 6)
        .padding(.leading, 8)
        .padding(.trailing, 6)
        .background(form.isFilled ? mobileTheme.panel : mobileTheme.grouped, in: Capsule())
        .opacity(form.isFilled ? 1 : 0.78)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("browser-input-card-\(form.formId)")
    }

    // MARK: - Direct Form Pill

    private var directFormPill: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 10) {
                Image(systemName: isCredential ? "key.fill" : "person.fill")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.action)
                    .frame(width: 28, height: 28)
                    .background(mobileTheme.accentSoft, in: Circle())
                    .accessibilityHidden(true)

                VStack(alignment: .leading, spacing: 1) {
                    Text(verbatim: form.title)
                        .font(.caption.weight(.medium))
                        .foregroundStyle(mobileTheme.foreground)
                        .lineLimit(1)
                    Text(verbatim: form.siteHost)
                        .font(.caption2)
                        .foregroundStyle(mobileTheme.secondary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }

                Spacer(minLength: 4)

                Button {
                    Task { await openDirectForm() }
                } label: {
                    HStack(spacing: 5) {
                        if starting {
                            ProgressView()
                                .controlSize(.mini)
                                .tint(mobileTheme.onAction)
                        }
                        Text(AppLocalization.string("去填写", locale: locale))
                            .font(.caption.weight(.semibold))
                    }
                    .foregroundStyle(mobileTheme.onAction)
                    .padding(.horizontal, 12)
                    .frame(height: 30)
                    .background(mobileTheme.action, in: Capsule())
                }
                .buttonStyle(.plain)
                .disabled(starting || !form.isInit)
                .accessibilityIdentifier("browser-input-open-form-\(form.formId)")
            }
            .padding(.vertical, 6)
            .padding(.leading, 8)
            .padding(.trailing, 6)
            .background(mobileTheme.panel, in: Capsule())

            if let message = form.message?.trimmingCharacters(in: .whitespacesAndNewlines), !message.isEmpty {
                Text(verbatim: message)
                    .font(.caption2)
                    .foregroundStyle(mobileTheme.secondary)
                    .padding(.horizontal, 12)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if let errorMessage, !errorMessage.isEmpty {
                Text(verbatim: errorMessage)
                    .font(.caption2)
                    .foregroundStyle(mobileTheme.danger)
                    .padding(.horizontal, 12)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("browser-input-card-\(form.formId)")
    }

    // MARK: - Selection Card

    private var selectionCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            selectionHeader

            if peeking, peekData == nil {
                VStack(spacing: 8) {
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(mobileTheme.grouped)
                        .frame(height: 40)
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(mobileTheme.grouped)
                        .frame(height: 40)
                }
            } else if isCredential {
                credentialSelectionBody
            } else if let page = activePage {
                personalInfoSelectionBody(page: page)
            } else {
                HStack {
                    Spacer()
                    Button {
                        Task { await openDirectForm() }
                    } label: {
                        HStack(spacing: 5) {
                            if starting {
                                ProgressView()
                                    .controlSize(.mini)
                                    .tint(mobileTheme.onAction)
                            }
                            Text(AppLocalization.string("去填写", locale: locale))
                                .font(.caption.weight(.semibold))
                        }
                        .foregroundStyle(mobileTheme.onAction)
                        .padding(.horizontal, 14)
                        .frame(height: 32)
                        .background(mobileTheme.action, in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .disabled(starting || !form.isInit)
                }
            }

            if let errorMessage, !errorMessage.isEmpty {
                Text(verbatim: errorMessage)
                    .font(.caption)
                    .foregroundStyle(mobileTheme.danger)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(14)
        .background(
            mobileTheme.panel,
            in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous)
        )
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("browser-input-card-\(form.formId)")
    }

    private var selectionHeader: some View {
        HStack(spacing: 8) {
            Image(systemName: isCredential ? "key.fill" : "person.fill")
                .font(.caption.weight(.semibold))
                .foregroundStyle(mobileTheme.action)
                .frame(width: 28, height: 28)
                .background(mobileTheme.accentSoft, in: Circle())
                .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: form.title)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(mobileTheme.foreground)
                    .lineLimit(1)
                Text(verbatim: form.siteHost)
                    .font(.caption2)
                    .foregroundStyle(mobileTheme.secondary)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }

            Spacer(minLength: 4)

            if !isCredential, selectionPages.count > 1 {
                HStack(spacing: 4) {
                    Button {
                        MobileMotion.perform(MobileMotion.microDuration, reduceMotion: reduceMotion) {
                            pageIndex = max(0, pageIndex - 1)
                        }
                    } label: {
                        Image(systemName: "chevron.left")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(pageIndex > 0 ? mobileTheme.foreground : mobileTheme.secondary.opacity(0.4))
                            .frame(width: 26, height: 26)
                            .contentShape(Circle())
                    }
                    .buttonStyle(.plain)
                    .disabled(pageIndex <= 0)
                    .accessibilityLabel(AppLocalization.string("上一项", locale: locale))

                    Text("\(pageIndex + 1) / \(selectionPages.count)")
                        .font(.caption.weight(.medium))
                        .monospacedDigit()
                        .foregroundStyle(mobileTheme.secondary)

                    Button {
                        MobileMotion.perform(MobileMotion.microDuration, reduceMotion: reduceMotion) {
                            pageIndex = min(selectionPages.count - 1, pageIndex + 1)
                        }
                    } label: {
                        Image(systemName: "chevron.right")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(pageIndex < selectionPages.count - 1 ? mobileTheme.foreground : mobileTheme.secondary.opacity(0.4))
                            .frame(width: 26, height: 26)
                            .contentShape(Circle())
                    }
                    .buttonStyle(.plain)
                    .disabled(pageIndex >= selectionPages.count - 1)
                    .accessibilityLabel(AppLocalization.string("下一项", locale: locale))
                }
            }
        }
    }

    // MARK: - Credential Selection Body

    private var credentialSelectionBody: some View {
        let savedAccounts = peekData?.savedAccounts ?? []
        let vaultCredentials = peekData?.vaultCredentials ?? []

        return VStack(alignment: .leading, spacing: 8) {
            if let prompt = peekData?.savedAccountsPrompt, !prompt.isEmpty {
                Text(verbatim: prompt)
                    .font(.caption)
                    .foregroundStyle(mobileTheme.secondary)
            }

            if !savedAccounts.isEmpty {
                VStack(spacing: 6) {
                    ForEach(Array(savedAccounts.enumerated()), id: \.element.id) { index, account in
                        savedAccountRow(account, index: index)
                    }
                }
            }

            if !vaultCredentials.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    HStack(spacing: 4) {
                        Image(systemName: "checkmark.shield")
                            .font(.caption2)
                            .accessibilityHidden(true)
                        Text(AppLocalization.string("从保险箱选择（需确认绑定当前网站）", locale: locale))
                            .font(.caption2.weight(.medium))
                    }
                    .foregroundStyle(mobileTheme.secondary)
                    .padding(.top, 2)

                    ForEach(Array(vaultCredentials.enumerated()), id: \.element.id) { index, credential in
                        genericCredentialRow(credential, displayNumber: savedAccounts.count + index + 1)
                    }
                }
            }

            Button {
                Task { await openDirectForm() }
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: "plus")
                        .font(.caption.weight(.semibold))
                    Text(AppLocalization.string("使用其他账号登录", locale: locale))
                        .font(.caption.weight(.medium))
                    Spacer(minLength: 4)
                    if starting {
                        ProgressView().controlSize(.mini)
                    }
                }
                .foregroundStyle(mobileTheme.secondary)
                .padding(.horizontal, 12)
                .frame(minHeight: 40)
                .background(mobileTheme.grouped, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
            .buttonStyle(.plain)
            .disabled(starting || submittingID != nil || !form.isInit)
            .accessibilityIdentifier("browser-input-use-another-\(form.formId)")
        }
    }

    private func savedAccountRow(_ account: BrowserInputSavedAccountOption, index: Int) -> some View {
        let busy = submittingID == account.itemId
        return Button {
            Task { await selectSavedAccount(account) }
        } label: {
            HStack(spacing: 10) {
                Text("\(index + 1)")
                    .font(.caption2.weight(.semibold))
                    .monospacedDigit()
                    .foregroundStyle(mobileTheme.secondary)
                    .frame(width: 22, height: 22)
                    .background(mobileTheme.panel, in: Circle())

                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 5) {
                        Text(verbatim: account.label)
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(mobileTheme.foreground)
                            .lineLimit(1)
                        if account.hasTotp == true {
                            Text("2FA")
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(mobileTheme.action)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 1)
                                .background(mobileTheme.accentSoft, in: Capsule())
                        }
                    }
                    Text(verbatim: account.hint)
                        .font(.caption2)
                        .foregroundStyle(mobileTheme.secondary)
                        .lineLimit(1)
                }

                Spacer(minLength: 4)

                if busy {
                    ProgressView().controlSize(.mini)
                } else {
                    Text(AppLocalization.string("填入", locale: locale))
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(mobileTheme.action)
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 9)
            .background(mobileTheme.grouped, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        }
        .buttonStyle(.plain)
        .disabled(submittingID != nil || !form.isInit)
        .accessibilityIdentifier("browser-input-saved-\(account.itemId)")
    }

    private func genericCredentialRow(_ credential: BrowserInputGenericCredentialOption, displayNumber: Int) -> some View {
        let subtitle = [credential.accountHint, credential.website, credential.owner]
            .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
            .joined(separator: " · ")

        return Button {
            onDismissKeyboard()
            activeSheet = .bindCredential(credential)
        } label: {
            HStack(spacing: 10) {
                Text("\(displayNumber)")
                    .font(.caption2.weight(.semibold))
                    .monospacedDigit()
                    .foregroundStyle(mobileTheme.secondary)
                    .frame(width: 22, height: 22)
                    .background(mobileTheme.panel, in: Circle())

                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 5) {
                        Text(verbatim: credential.title)
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(mobileTheme.foreground)
                            .lineLimit(1)
                        if credential.hasTotp == true {
                            Text("2FA")
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(mobileTheme.action)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 1)
                                .background(mobileTheme.accentSoft, in: Capsule())
                        }
                    }
                    if !subtitle.isEmpty {
                        Text(verbatim: subtitle)
                            .font(.caption2)
                            .foregroundStyle(mobileTheme.secondary)
                            .lineLimit(1)
                    }
                }

                Spacer(minLength: 4)

                Text(AppLocalization.string("确认绑定", locale: locale))
                    .font(.caption.weight(.medium))
                    .foregroundStyle(mobileTheme.secondary)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 9)
            .background(mobileTheme.grouped, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        }
        .buttonStyle(.plain)
        .disabled(submittingID != nil || !form.isInit)
        .accessibilityIdentifier("browser-input-generic-\(credential.itemId)")
    }

    // MARK: - Personal Info Multi-Page Selection Body

    private func personalInfoSelectionBody(page: BrowserInputSelectionPage) -> some View {
        let extraStaged = stagedByPage[page.pageId] ?? page.staged
        let allOptions: [BrowserInputSelectionOption] = if let extraStaged,
                                                           !page.options.contains(where: { $0.optionId == extraStaged.optionId })
        {
            page.options + [extraStaged]
        } else {
            page.options
        }

        return VStack(alignment: .leading, spacing: 8) {
            Text(verbatim: page.prompt)
                .font(.caption)
                .foregroundStyle(mobileTheme.secondary)

            VStack(spacing: 6) {
                ForEach(Array(allOptions.enumerated()), id: \.element.id) { index, option in
                    personalInfoOptionRow(page: page, option: option, index: index)
                }
            }

            if page.purpose != .choice {
                personalInfoStageOtherButton(page: page, emphasizeOther: allOptions.isEmpty)
            }

            personalInfoFooter(page: page)
        }
    }

    private func personalInfoOptionRow(
        page: BrowserInputSelectionPage,
        option: BrowserInputSelectionOption,
        index: Int
    ) -> some View {
        let isSelected = selectedByPage[page.pageId] == option.optionId
        return Button {
            MobileMotion.perform(MobileMotion.microDuration, reduceMotion: reduceMotion) {
                selectedByPage[page.pageId] = option.optionId
                errorMessage = nil
            }
        } label: {
            HStack(spacing: 10) {
                Group {
                    if isSelected {
                        Image(systemName: "checkmark")
                            .font(.caption2.weight(.bold))
                            .foregroundStyle(mobileTheme.onAction)
                    } else {
                        Text("\(index + 1)")
                            .font(.caption2.weight(.semibold))
                            .monospacedDigit()
                            .foregroundStyle(mobileTheme.secondary)
                    }
                }
                .frame(width: 22, height: 22)
                .background(isSelected ? mobileTheme.action : mobileTheme.panel, in: Circle())

                VStack(alignment: .leading, spacing: 1) {
                    Text(verbatim: option.hint)
                        .font(.caption.weight(.medium))
                        .foregroundStyle(mobileTheme.foreground)
                        .lineLimit(2)
                    if let detail = option.detail, !detail.isEmpty {
                        Text(verbatim: detail)
                            .font(.caption2)
                            .foregroundStyle(mobileTheme.secondary)
                            .lineLimit(1)
                    } else if option.staged == true {
                        Text(AppLocalization.string("本次临时填写", locale: locale))
                            .font(.caption2)
                            .foregroundStyle(mobileTheme.action)
                    }
                }

                Spacer(minLength: 4)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 9)
            .background(
                isSelected ? mobileTheme.accentSoft : mobileTheme.grouped,
                in: RoundedRectangle(cornerRadius: 12, style: .continuous)
            )
        }
        .buttonStyle(.plain)
        .disabled(submittingID != nil || !form.isInit)
    }

    private func personalInfoStageOtherButton(
        page: BrowserInputSelectionPage,
        emphasizeOther: Bool
    ) -> some View {
        Button {
            Task { await openStagePage(pageID: page.pageId, pageTitle: page.prompt) }
        } label: {
            HStack(spacing: 8) {
                Image(systemName: "plus")
                    .font(.caption.weight(.semibold))
                Text(verbatim: page.otherLabel)
                    .font(.caption.weight(emphasizeOther ? .semibold : .medium))
                Spacer(minLength: 4)
                if starting {
                    ProgressView().controlSize(.mini)
                }
            }
            .foregroundStyle(emphasizeOther ? mobileTheme.action : mobileTheme.secondary)
            .padding(.horizontal, 12)
            .frame(minHeight: 40)
            .background(
                emphasizeOther ? mobileTheme.accentSoft : mobileTheme.grouped,
                in: RoundedRectangle(cornerRadius: 12, style: .continuous)
            )
        }
        .buttonStyle(.plain)
        .disabled(starting || submittingID != nil || !form.isInit)
    }

    private func personalInfoFooter(page: BrowserInputSelectionPage) -> some View {
        let pageHasSelection = selectedByPage[page.pageId] != nil
        let pageRequired = isPageRequired(page)
        let canAdvance = pageHasSelection || !pageRequired
        let advanceLabel = !pageHasSelection && !pageRequired ? "跳过" : "下一个"

        return HStack {
            Text(String(
                format: AppLocalization.string("已选 %lld / %lld", locale: locale),
                selectedPageCount,
                selectionPages.count
            ))
            .font(.caption2)
            .monospacedDigit()
            .foregroundStyle(mobileTheme.secondary)

            Spacer()

            if pageIndex < selectionPages.count - 1 {
                Button {
                    MobileMotion.perform(MobileMotion.microDuration, reduceMotion: reduceMotion) {
                        pageIndex = min(selectionPages.count - 1, pageIndex + 1)
                    }
                } label: {
                    Text(AppLocalization.string(advanceLabel, locale: locale))
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(mobileTheme.onAction)
                        .padding(.horizontal, 14)
                        .frame(height: 30)
                        .background(
                            mobileTheme.action.opacity(canAdvance ? 1 : 0.45),
                            in: Capsule()
                        )
                }
                .buttonStyle(.plain)
                .disabled(!canAdvance)
            } else {
                submitSelectionsButton
            }
        }
        .padding(.top, 2)
    }

    private var submitSelectionsButton: some View {
        Button {
            Task { await submitSelections() }
        } label: {
            HStack(spacing: 5) {
                if submittingID == "selections" {
                    ProgressView()
                        .controlSize(.mini)
                        .tint(mobileTheme.onAction)
                }
                Text(AppLocalization.string("提交并填入", locale: locale))
                    .font(.caption.weight(.semibold))
            }
            .foregroundStyle(mobileTheme.onAction)
            .padding(.horizontal, 14)
            .frame(height: 30)
            .background(
                mobileTheme.action.opacity(!canSubmitSelections || submittingID != nil ? 0.45 : 1),
                in: Capsule()
            )
        }
        .buttonStyle(.plain)
        .disabled(!canSubmitSelections || submittingID != nil || !form.isInit)
        .accessibilityIdentifier("browser-input-submit-selections-\(form.formId)")
    }

    // MARK: - Actions

    private func loadPeek(preserveErrorMessage: Bool = false) async {
        peeking = true
        if !preserveErrorMessage {
            errorMessage = nil
        }
        defer { peeking = false }
        let client = GatewayClient(configuration: configuration)
        do {
            let data = try await state.peekBrowserInputForm(formID: form.formId, using: client)
            peekData = data
            if let pages = data.selectionPages {
                for page in pages where selectedByPage[page.pageId] == nil {
                    if let staged = page.staged {
                        selectedByPage[page.pageId] = staged.optionId
                    }
                }
            }
        } catch let error as BrowserInteractionClientError
            where error.statusCode == 409 || error.statusCode == 410
            || error.code == "FORM_EXPIRED" || error.code == "FORM_CLOSED" || error.code == "FORM_STALE"
        {
            await state.refreshBrowserInteractions(for: conversation, using: client)
        } catch is CancellationError {
            return
        } catch {
            errorMessage = BrowserInteractionClientError.formattedMessage(for: error, locale: locale)
        }
    }

    private func openDirectForm() async {
        guard form.isInit, !starting else { return }
        onDismissKeyboard()
        starting = true
        errorMessage = nil
        defer { starting = false }
        let client = GatewayClient(configuration: configuration)
        do {
            let data = try await state.startBrowserInputForm(formID: form.formId, using: client)
            activeSheet = .directForm(data)
        } catch {
            errorMessage = BrowserInteractionClientError.formattedMessage(for: error, locale: locale)
        }
    }

    private func openStagePage(pageID: String, pageTitle: String) async {
        guard form.isInit, !starting else { return }
        onDismissKeyboard()
        starting = true
        errorMessage = nil
        defer { starting = false }
        let client = GatewayClient(configuration: configuration)
        do {
            let data = try await state.startBrowserInputForm(formID: form.formId, using: client)
            activeSheet = .stagePage(pageID: pageID, pageTitle: pageTitle, data: data)
        } catch {
            errorMessage = BrowserInteractionClientError.formattedMessage(for: error, locale: locale)
        }
    }

    private func selectSavedAccount(_ account: BrowserInputSavedAccountOption) async {
        guard form.isInit, submittingID == nil else { return }
        onDismissKeyboard()
        submittingID = account.itemId
        errorMessage = nil
        defer { submittingID = nil }
        let isTotp = peekData?.fields.count == 1 && peekData?.fields.first?.purpose == .otp
        let client = GatewayClient(configuration: configuration)
        do {
            _ = try await state.submitBrowserInputForm(
                formID: form.formId,
                payload: .saved(
                    itemId: account.itemId,
                    expectedRevision: account.revision,
                    isTotp: isTotp ? true : nil
                ),
                in: conversation,
                using: client
            )
        } catch {
            errorMessage = BrowserInteractionClientError.formattedMessage(for: error, locale: locale)
            if (error as? BrowserInteractionClientError)?.isStaleVaultOption == true {
                await loadPeek(preserveErrorMessage: true)
            }
        }
    }

    private func submitSelections() async {
        guard form.isInit, submittingID == nil, canSubmitSelections else { return }
        onDismissKeyboard()
        submittingID = "selections"
        errorMessage = nil
        defer { submittingID = nil }
        let selections = selectionPages.compactMap { page -> BrowserInputSelectionChoice? in
            guard let optionID = selectedByPage[page.pageId] else { return nil }
            return BrowserInputSelectionChoice(pageId: page.pageId, optionId: optionID)
        }
        guard !selections.isEmpty else { return }
        let client = GatewayClient(configuration: configuration)
        do {
            _ = try await state.submitBrowserInputForm(
                formID: form.formId,
                payload: .selections(selections),
                in: conversation,
                using: client
            )
        } catch {
            errorMessage = BrowserInteractionClientError.formattedMessage(for: error, locale: locale)
            if (error as? BrowserInteractionClientError)?.isStaleVaultOption == true {
                selectedByPage.removeAll()
                await loadPeek(preserveErrorMessage: true)
            }
        }
    }
}

// MARK: - Direct Form & Stage Page Secure Sheet

private enum BrowserInputSheetMode {
    case directForm
    case stagePage(pageID: String, pageTitle: String)
}

private struct BrowserInputFormSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale

    let mode: BrowserInputSheetMode
    let formID: String
    let data: BrowserInputFormStartData
    let conversation: ConversationSelection
    let state: AssistantState
    let configuration: GatewayConfiguration
    let onStaged: ((BrowserInputStageResponse) -> Void)?

    @State private var values: [String: String] = [:]
    @State private var revealed: [String: Bool] = [:]
    @State private var fieldErrors: [String: String] = [:]
    @State private var saveToVault = false
    @State private var submitting = false
    @State private var formError: String?
    @State private var idempotencyKey: UUID?

    private var visibleFields: [BrowserInputFieldDefinition] {
        switch mode {
        case .directForm:
            return data.fields
        case let .stagePage(pageID, _):
            guard let page = data.selectionPages?.first(where: { $0.pageId == pageID }) else {
                return data.fields
            }
            let keySet = Set(page.fieldKeys)
            return data.fields.filter { keySet.contains($0.key) }
        }
    }

    private var navigationTitleText: String {
        switch mode {
        case .directForm:
            data.title
        case let .stagePage(_, pageTitle):
            pageTitle
        }
    }

    private var submitButtonTitle: String {
        switch mode {
        case .directForm:
            AppLocalization.string("填入并继续", locale: locale)
        case .stagePage:
            AppLocalization.string("确认此项", locale: locale)
        }
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    privacyBanner

                    ForEach(visibleFields) { field in
                        fieldRow(field)
                    }

                    if data.saveOffered {
                        saveToVaultCard
                    }

                    if let formError, !formError.isEmpty {
                        HStack(alignment: .top, spacing: 8) {
                            Image(systemName: "exclamationmark.triangle.fill")
                                .font(.caption)
                                .foregroundStyle(mobileTheme.danger)
                                .padding(.top, 2)
                                .accessibilityHidden(true)
                            Text(verbatim: formError)
                                .font(.caption)
                                .foregroundStyle(mobileTheme.danger)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        .padding(10)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(mobileTheme.dangerSoft, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    }
                }
                .padding(MobileDesignTokens.sheetPaddingX)
            }
            .background(mobileTheme.canvas.ignoresSafeArea())
            .navigationTitle(navigationTitleText)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(AppLocalization.string("取消", locale: locale)) {
                        wipeSecrets()
                        dismiss()
                    }
                    .disabled(submitting)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button {
                        Task { await submit() }
                    } label: {
                        if submitting {
                            ProgressView().controlSize(.small)
                        } else {
                            Text(submitButtonTitle)
                                .fontWeight(.semibold)
                        }
                    }
                    .disabled(submitting)
                }
            }
        }
        .mobileSheetPreset(.medium)
        .privacySensitive()
        .onAppear {
            var initial: [String: String] = [:]
            for field in visibleFields {
                initial[field.key] = field.prefill ?? ""
            }
            values = initial
            saveToVault = data.saveOffered && !data.sensitiveOrigin
        }
        .onDisappear {
            wipeSecrets()
        }
    }
}

private extension BrowserInputFormSheet {
    var privacyBanner: some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: "lock.fill")
                .font(.caption)
                .foregroundStyle(mobileTheme.action)
                .padding(.top, 2)
                .accessibilityHidden(true)
            Text(String(
                format: AppLocalization.string("内容将直接安全填入 %@，不会进入模型上下文或聊天记录。", locale: locale),
                data.siteHost
            ))
            .font(.caption)
            .foregroundStyle(mobileTheme.secondary)
            .fixedSize(horizontal: false, vertical: true)
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    func fieldRow(_ field: BrowserInputFieldDefinition) -> some View {
        let error = fieldErrors[field.key]
        let binding = Binding<String>(
            get: { values[field.key] ?? "" },
            set: { next in
                values[field.key] = next
                fieldErrors.removeValue(forKey: field.key)
                idempotencyKey = nil
            }
        )

        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 3) {
                Text(verbatim: field.label)
                    .font(.caption.weight(.medium))
                    .foregroundStyle(mobileTheme.foreground)
                if field.required {
                    Text("*")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(mobileTheme.danger)
                }
            }

            if field.control == .choice, let options = field.options, !options.isEmpty {
                choiceFieldControl(field: field, options: options, binding: binding)
            } else if field.control == .secret {
                secretFieldControl(field: field, binding: binding)
            } else {
                textFieldControl(field: field, binding: binding)
            }

            if let error, !error.isEmpty {
                Text(verbatim: error)
                    .font(.caption2)
                    .foregroundStyle(mobileTheme.danger)
            }
        }
    }

    func choiceFieldControl(
        field: BrowserInputFieldDefinition,
        options: [String],
        binding: Binding<String>
    ) -> some View {
        Menu {
            if !field.required {
                Button(AppLocalization.string("清空选择", locale: locale)) {
                    binding.wrappedValue = ""
                }
            }
            ForEach(options, id: \.self) { option in
                Button {
                    binding.wrappedValue = option
                } label: {
                    if binding.wrappedValue == option {
                        Label(option, systemImage: "checkmark")
                    } else {
                        Text(verbatim: option)
                    }
                }
            }
        } label: {
            HStack {
                Text(verbatim: binding.wrappedValue.isEmpty ? AppLocalization.string("请选择", locale: locale) : binding.wrappedValue)
                    .font(.subheadline)
                    .foregroundStyle(binding.wrappedValue.isEmpty ? mobileTheme.secondary : mobileTheme.foreground)
                Spacer()
                Image(systemName: "chevron.up.chevron.down")
                    .font(.caption)
                    .foregroundStyle(mobileTheme.secondary)
            }
            .padding(.horizontal, 12)
            .frame(minHeight: 44)
            .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        }
    }

    func secretFieldControl(
        field: BrowserInputFieldDefinition,
        binding: Binding<String>
    ) -> some View {
        let isVisible = revealed[field.key] == true
        return HStack(spacing: 8) {
            Group {
                if isVisible {
                    TextField(field.label, text: binding)
                } else {
                    SecureField(field.label, text: binding)
                }
            }
            .font(.subheadline)
            .foregroundStyle(mobileTheme.foreground)
            .textContentType(.none)
            .autocorrectionDisabled(true)
            .textInputAutocapitalization(.never)
            .disabled(submitting)

            Button {
                revealed[field.key] = !isVisible
            } label: {
                Image(systemName: isVisible ? "eye.slash" : "eye")
                    .font(.footnote)
                    .foregroundStyle(mobileTheme.secondary)
                    .frame(width: 30, height: 30)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(submitting)
            .accessibilityLabel(AppLocalization.string(isVisible ? "隐藏密码" : "显示密码", locale: locale))
        }
        .padding(.horizontal, 12)
        .frame(minHeight: 44)
        .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    func textFieldControl(
        field: BrowserInputFieldDefinition,
        binding: Binding<String>
    ) -> some View {
        TextField(
            field.control == .date ? "YYYY-MM-DD" : field.label,
            text: binding
        )
        .font(.subheadline)
        .foregroundStyle(mobileTheme.foreground)
        .keyboardType(keyboardType(for: field))
        .textContentType(.none)
        .autocorrectionDisabled(field.purpose == .account || field.purpose == .email || field.purpose == .otp || field.control == .date)
        .textInputAutocapitalization(autocapitalization(for: field))
        .disabled(submitting)
        .padding(.horizontal, 12)
        .frame(minHeight: 44)
        .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    var saveToVaultCard: some View {
        VStack(alignment: .leading, spacing: 4) {
            Toggle(isOn: Binding(
                get: { saveToVault },
                set: { next in
                    saveToVault = next
                    idempotencyKey = nil
                }
            )) {
                Text(AppLocalization.string("加密保存到保险箱，下次可一键选用", locale: locale))
                    .font(.caption.weight(.medium))
                    .foregroundStyle(mobileTheme.foreground)
            }
            .tint(mobileTheme.action)

            if data.sensitiveOrigin {
                Text(AppLocalization.string("敏感/金融站点仅限人工确认填入。", locale: locale))
                    .font(.caption2)
                    .foregroundStyle(mobileTheme.secondary)
            }
        }
        .padding(12)
        .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    func keyboardType(for field: BrowserInputFieldDefinition) -> UIKeyboardType {
        if field.control == .date {
            return .numbersAndPunctuation
        }
        switch field.keyboard {
        case .number: return .numberPad
        case .phone: return .phonePad
        case .email: return .emailAddress
        case .url: return .URL
        case .default, nil:
            switch field.purpose {
            case .otp: return .numberPad
            case .phone: return .phonePad
            case .email: return .emailAddress
            default: return .default
            }
        }
    }

    func autocapitalization(for field: BrowserInputFieldDefinition) -> TextInputAutocapitalization {
        switch field.purpose {
        case .account, .email, .otp, .password, .newPassword, .verification, .date:
            .never
        default:
            .sentences
        }
    }

    private func validatedValues() -> [String: String]? {
        var nextErrors: [String: String] = [:]
        var submittedValues: [String: String] = [:]
        for field in visibleFields {
            let raw = values[field.key] ?? ""
            let check = BrowserInputFieldValidator.validate(field: field, value: raw)
            if !check.ok {
                nextErrors[field.key] = check.localizedMessage(locale: locale)
                    ?? AppLocalization.string("输入格式无效。", locale: locale)
            } else {
                submittedValues[field.key] = raw
            }
        }
        if !nextErrors.isEmpty {
            fieldErrors = nextErrors
            return nil
        }
        return submittedValues
    }

    func submit() async {
        guard !submitting else { return }
        formError = nil

        guard let submittedValues = validatedValues() else { return }
        submitting = true
        defer { submitting = false }

        let client = GatewayClient(configuration: configuration)
        do {
            switch mode {
            case .directForm:
                let key = idempotencyKey ?? UUID()
                idempotencyKey = key
                _ = try await state.submitBrowserInputForm(
                    formID: formID,
                    payload: .direct(
                        values: submittedValues,
                        saveToVault: data.saveOffered ? saveToVault : false
                    ),
                    idempotencyKey: key,
                    in: conversation,
                    using: client
                )
            case let .stagePage(pageID, _):
                let staged = try await state.stageBrowserInputFormPage(
                    formID: formID,
                    pageID: pageID,
                    values: submittedValues,
                    saveToVault: data.saveOffered ? saveToVault : false,
                    using: client
                )
                onStaged?(staged)
            }
            wipeSecrets()
            dismiss()
        } catch let error as BrowserInteractionClientError {
            if let fieldKey = error.fieldKey, !fieldKey.isEmpty {
                fieldErrors[fieldKey] = error.localizedDescription
            } else {
                formError = BrowserInteractionClientError.formattedMessage(for: error, locale: locale)
            }
        } catch {
            formError = BrowserInteractionClientError.formattedMessage(for: error, locale: locale)
        }
    }

    func wipeSecrets() {
        values.removeAll()
        revealed.removeAll()
        idempotencyKey = nil
    }
}

// MARK: - Anti-Phishing Generic Credential Binding Sheet

private struct BrowserBindCredentialSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale

    let formID: String
    let siteHost: String
    let credential: BrowserInputGenericCredentialOption
    let conversation: ConversationSelection
    let state: AssistantState
    let configuration: GatewayConfiguration
    let onRefreshPeek: (String) async -> Void

    @State private var submitting = false
    @State private var errorMessage: String?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    HStack(alignment: .top, spacing: 10) {
                        Image(systemName: "exclamationmark.shield.fill")
                            .font(.callout.weight(.semibold))
                            .foregroundStyle(mobileTheme.onAttention)
                            .padding(.top, 2)
                            .accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 4) {
                            Text(AppLocalization.string("请核对当前网站域名以防钓鱼", locale: locale))
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(mobileTheme.foreground)
                            Text(String(
                                format: AppLocalization.string("确认后，将把保险箱中的「%@」绑定至 %@ 并直接填入当前页面。", locale: locale),
                                credential.title,
                                siteHost
                            ))
                            .font(.caption)
                            .foregroundStyle(mobileTheme.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    .padding(14)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(mobileTheme.attention, in: RoundedRectangle(cornerRadius: 14, style: .continuous))

                    VStack(spacing: 10) {
                        summaryRow(AppLocalization.string("目标网站", locale: locale), value: siteHost, monospaced: true)
                        summaryRow(AppLocalization.string("保险箱条目", locale: locale), value: credential.title)
                        if let accountHint = credential.accountHint, !accountHint.isEmpty {
                            summaryRow(AppLocalization.string("账号", locale: locale), value: accountHint)
                        }
                        if let website = credential.website, !website.isEmpty {
                            summaryRow(AppLocalization.string("登记网址", locale: locale), value: website)
                        }
                    }
                    .padding(14)
                    .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: 14, style: .continuous))

                    if let errorMessage, !errorMessage.isEmpty {
                        Text(verbatim: errorMessage)
                            .font(.caption)
                            .foregroundStyle(mobileTheme.danger)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .padding(MobileDesignTokens.sheetPaddingX)
            }
            .background(mobileTheme.canvas.ignoresSafeArea())
            .navigationTitle(AppLocalization.string("确认绑定保险箱账号", locale: locale))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(AppLocalization.string("取消", locale: locale)) {
                        dismiss()
                    }
                    .disabled(submitting)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button {
                        Task { await confirmBind() }
                    } label: {
                        if submitting {
                            ProgressView().controlSize(.small)
                        } else {
                            Text(AppLocalization.string("确认绑定并填入", locale: locale))
                                .fontWeight(.semibold)
                        }
                    }
                    .disabled(submitting)
                }
            }
        }
        .mobileSheetPreset(.compact)
        .privacySensitive()
    }

    private func summaryRow(_ label: String, value: String, monospaced: Bool = false) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(verbatim: label)
                .font(.caption)
                .foregroundStyle(mobileTheme.secondary)
            Spacer(minLength: 8)
            Text(verbatim: value)
                .font(monospaced ? .caption.monospaced().weight(.semibold) : .caption.weight(.medium))
                .foregroundStyle(mobileTheme.foreground)
                .multilineTextAlignment(.trailing)
        }
    }

    private func confirmBind() async {
        guard !submitting else { return }
        submitting = true
        errorMessage = nil
        defer { submitting = false }
        let client = GatewayClient(configuration: configuration)
        do {
            _ = try await state.submitBrowserInputForm(
                formID: formID,
                payload: .bindCredential(
                    credentialId: credential.itemId,
                    expectedRevision: credential.revision
                ),
                in: conversation,
                using: client
            )
            dismiss()
        } catch {
            let formatted = BrowserInteractionClientError.formattedMessage(for: error, locale: locale)
            if (error as? BrowserInteractionClientError)?.isStaleVaultOption == true {
                dismiss()
                await onRefreshPeek(formatted)
            } else {
                errorMessage = formatted
            }
        }
    }
}

// MARK: - Browser Takeover Card

/// Compact capsule card for `browser_takeover` (payment, CAPTCHA, QR login, manual steps).
struct BrowserTakeoverCard: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale

    let takeover: BrowserTakeoverView
    let conversation: ConversationSelection
    let state: AssistantState
    let configuration: GatewayConfiguration
    let browserLive: BrowserLiveStore?
    let onDismissKeyboard: () -> Void

    @State private var opening = false
    @State private var errorMessage: String?

    private var isPayment: Bool {
        takeover.kind == .payment
    }

    private var iconName: String {
        if takeover.phase == .completed {
            return "checkmark.circle.fill"
        }
        switch takeover.kind {
        case .payment: return "creditcard"
        case .captcha: return "checkmark.shield"
        case .login: return "key.fill"
        case .other: return "globe"
        }
    }

    private var iconForeground: Color {
        switch takeover.phase {
        case .completed:
            mobileTheme.success
        case .expired:
            mobileTheme.secondary
        default:
            isPayment ? mobileTheme.onAttention : mobileTheme.action
        }
    }

    private var iconBackground: Color {
        switch takeover.phase {
        case .completed:
            mobileTheme.successSoft
        case .expired:
            mobileTheme.grouped
        default:
            isPayment ? mobileTheme.attention : mobileTheme.accentSoft
        }
    }

    private var actionLabel: String {
        if takeover.isActive {
            return AppLocalization.string("接管中", locale: locale)
        }
        if takeover.isInProgress {
            return AppLocalization.string(isPayment ? "继续支付" : "继续接管", locale: locale)
        }
        return AppLocalization.string(isPayment ? "去支付" : "去接管", locale: locale)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 10) {
                Image(systemName: iconName)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(iconForeground)
                    .frame(width: 28, height: 28)
                    .background(iconBackground, in: Circle())
                    .accessibilityHidden(true)

                VStack(alignment: .leading, spacing: 1) {
                    HStack(spacing: 6) {
                        Text(verbatim: takeover.title)
                            .font(.caption.weight(.medium))
                            .foregroundStyle(mobileTheme.foreground)
                            .lineLimit(1)
                        if let amount = takeover.amountText, !amount.isEmpty {
                            Text(verbatim: amount)
                                .font(.caption.weight(.semibold))
                                .monospacedDigit()
                                .foregroundStyle(mobileTheme.foreground)
                                .lineLimit(1)
                        }
                    }
                    if let site = takeover.site, !site.isEmpty {
                        Text(verbatim: site)
                            .font(.caption2)
                            .foregroundStyle(mobileTheme.secondary)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }
                }

                Spacer(minLength: 4)

                trailingPill
            }
            .padding(.vertical, 6)
            .padding(.leading, 8)
            .padding(.trailing, 6)
            .background(
                takeover.phase == .expired ? mobileTheme.grouped : mobileTheme.panel,
                in: Capsule()
            )
            .opacity(takeover.phase == .expired ? 0.78 : 1)

            if !takeover.isTerminal,
               !takeover.message.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            {
                Text(verbatim: takeover.message)
                    .font(.caption2)
                    .foregroundStyle(mobileTheme.secondary)
                    .padding(.horizontal, 12)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if let errorMessage, !errorMessage.isEmpty {
                Text(verbatim: errorMessage)
                    .font(.caption2)
                    .foregroundStyle(mobileTheme.danger)
                    .padding(.horizontal, 12)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("browser-takeover-card-\(takeover.assistanceId)")
    }

    @ViewBuilder
    private var trailingPill: some View {
        switch takeover.phase {
        case .completed:
            HStack(spacing: 4) {
                Image(systemName: "checkmark.circle.fill")
                    .font(.caption2)
                    .accessibilityHidden(true)
                Text(AppLocalization.string("已完成", locale: locale))
                    .font(.caption.weight(.medium))
            }
            .foregroundStyle(mobileTheme.success)
            .padding(.horizontal, 10)
            .frame(height: 28)
            .background(mobileTheme.successSoft, in: Capsule())

        case .expired:
            HStack(spacing: 4) {
                Image(systemName: "clock")
                    .font(.caption2)
                    .accessibilityHidden(true)
                Text(AppLocalization.string("已失效", locale: locale))
                    .font(.caption.weight(.medium))
            }
            .foregroundStyle(mobileTheme.secondary)
            .padding(.horizontal, 10)
            .frame(height: 28)
            .background(mobileTheme.grouped, in: Capsule())

        case .pending, .controlling, .inProgress:
            Button {
                Task { await handleOpen() }
            } label: {
                HStack(spacing: 5) {
                    if opening {
                        ProgressView()
                            .controlSize(.mini)
                            .tint(takeover.isActive ? mobileTheme.foreground : mobileTheme.onAction)
                    }
                    Text(verbatim: actionLabel)
                        .font(.caption.weight(.semibold))
                }
                .foregroundStyle(takeover.isActive ? mobileTheme.foreground : mobileTheme.onAction)
                .padding(.horizontal, 12)
                .frame(height: 30)
                .background(
                    takeover.isActive ? mobileTheme.grouped : mobileTheme.action,
                    in: Capsule()
                )
            }
            .buttonStyle(.plain)
            .disabled(opening)
            .accessibilityIdentifier("browser-takeover-open-\(takeover.assistanceId)")
        }
    }

    private func handleOpen() async {
        guard !takeover.isTerminal, !opening else { return }
        onDismissKeyboard()
        opening = true
        errorMessage = nil
        defer { opening = false }

        let client = GatewayClient(configuration: configuration)
        do {
            let response = try await state.openBrowserTakeover(
                takeover,
                clientID: browserLive?.clientID,
                using: client
            )
            let updated = response.takeover
            browserLive?.registerActiveTakeover(assistanceID: updated.assistanceId, for: updated.conversationId)
            if updated.driver == "extension" {
                browserLive?.openViewer(conversationID: updated.conversationId, preferMiniPiP: false)
            } else {
                let target = response.controlStatus ?? browserLive?.status(for: updated.conversationId) ?? updated.previewStatus
                browserLive?.openTakeoverDirectly(conversationID: updated.conversationId, target: target)
            }
        } catch let error as BrowserInteractionClientError
            where error.code == "TAKEOVER_CLOSED" || error.statusCode == 409 || error.statusCode == 410
        {
            errorMessage = BrowserInteractionClientError.formattedMessage(for: error, locale: locale)
            await state.refreshBrowserInteractions(for: conversation, using: client)
        } catch {
            errorMessage = BrowserInteractionClientError.formattedMessage(for: error, locale: locale)
        }
    }
}
