import SwiftUI
import UIKit

/// Native hidden UITextField proxy that dynamically adapts to `RemoteFocusInfo`
/// (enabling iOS Keychain password autofill and SMS `.oneTimeCode` autofill)
/// without retaining any entered secrets in local memory.
struct BrowserHiddenTextInput: UIViewRepresentable {
    let isFocused: Bool
    let focusInfo: RemoteFocusInfo?
    var vaultQuickFillLabel: String?
    var onVaultQuickFill: (() -> Void)?
    var vaultMoreLabel: String?
    var onVaultMore: (() -> Void)?
    let onText: (String) -> Void
    let onKey: (String) -> Void
    let onDismiss: () -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(self)
    }

    func makeUIView(context: Context) -> BrowserProxyTextField {
        let field = BrowserProxyTextField(frame: CGRect(x: 0, y: 0, width: 1, height: 1))
        field.delegate = context.coordinator
        field.onDeleteBackward = { [weak coordinator = context.coordinator] in
            coordinator?.handleDeleteBackward()
        }
        field.tintColor = .clear
        field.textColor = .clear
        field.backgroundColor = .clear
        field.borderStyle = .none
        field.alpha = 0.01
        field.autocorrectionType = .no
        field.spellCheckingType = .no
        field.smartQuotesType = .no
        field.smartDashesType = .no
        field.smartInsertDeleteType = .no
        field.inputAccessoryView = context.coordinator.makeAccessoryToolbar()
        field.addTarget(
            context.coordinator,
            action: #selector(Coordinator.editingChanged(_:)),
            for: .editingChanged
        )
        applyFocusConfiguration(to: field, focus: focusInfo)
        return field
    }

    func updateUIView(_ field: BrowserProxyTextField, context: Context) {
        context.coordinator.parent = self
        context.coordinator.updateAccessoryToolbar(vaultLabel: vaultQuickFillLabel, moreLabel: vaultMoreLabel)
        let configChanged = applyFocusConfiguration(to: field, focus: focusInfo)
        if configChanged, field.isFirstResponder {
            field.reloadInputViews()
        }
        if isFocused {
            if !field.isFirstResponder, field.window != nil {
                DispatchQueue.main.async {
                    if context.coordinator.parent.isFocused, !field.isFirstResponder, field.window != nil {
                        field.becomeFirstResponder()
                    }
                }
            }
        } else if field.isFirstResponder {
            DispatchQueue.main.async {
                if !context.coordinator.parent.isFocused, field.isFirstResponder {
                    field.resignFirstResponder()
                }
            }
        }
    }

    static func dismantleUIView(_ field: BrowserProxyTextField, coordinator _: Coordinator) {
        if field.isFirstResponder {
            field.resignFirstResponder()
        }
        field.text = ""
    }

    @MainActor
    final class Coordinator: NSObject, UITextFieldDelegate {
        var parent: BrowserHiddenTextInput
        private var suppressNextDeleteBackward = false
        private weak var accessoryToolbar: UIToolbar?
        private var renderedVaultLabel: String?
        private var renderedMoreLabel: String?

        init(_ parent: BrowserHiddenTextInput) {
            self.parent = parent
        }

        func makeAccessoryToolbar() -> UIToolbar {
            let toolbar = UIToolbar(frame: CGRect(x: 0, y: 0, width: 320, height: 44))
            toolbar.barStyle = .default
            toolbar.sizeToFit()
            accessoryToolbar = toolbar
            rebuildToolbarItems(toolbar: toolbar, vaultLabel: parent.vaultQuickFillLabel, moreLabel: parent.vaultMoreLabel)
            return toolbar
        }

        func updateAccessoryToolbar(vaultLabel: String?, moreLabel: String?) {
            guard vaultLabel != renderedVaultLabel || moreLabel != renderedMoreLabel,
                  let toolbar = accessoryToolbar else { return }
            rebuildToolbarItems(toolbar: toolbar, vaultLabel: vaultLabel, moreLabel: moreLabel)
        }

        private func rebuildToolbarItems(toolbar: UIToolbar, vaultLabel: String?, moreLabel: String?) {
            renderedVaultLabel = vaultLabel
            renderedMoreLabel = moreLabel
            var items: [UIBarButtonItem] = []

            if let vaultLabel, !vaultLabel.isEmpty {
                let button = UIButton(type: .system)
                var config = UIButton.Configuration.filled()
                config.baseBackgroundColor = .systemBlue
                config.baseForegroundColor = .white
                config.cornerStyle = .capsule
                config.contentInsets = NSDirectionalEdgeInsets(top: 5, leading: 10, bottom: 5, trailing: 10)
                config.image = UIImage(systemName: "key.fill")
                config.imagePadding = 5
                config.preferredSymbolConfigurationForImage = UIImage.SymbolConfiguration(pointSize: 11, weight: .semibold)
                var titleAttr = AttributedString(vaultLabel)
                titleAttr.font = .systemFont(ofSize: 12, weight: .semibold)
                config.attributedTitle = titleAttr
                button.configuration = config
                button.addTarget(self, action: #selector(tapVaultQuickFill), for: .touchUpInside)
                button.sizeToFit()
                items.append(UIBarButtonItem(customView: button))

                if let moreLabel, !moreLabel.isEmpty {
                    let moreBtn = UIButton(type: .system)
                    var moreConfig = UIButton.Configuration.tinted()
                    moreConfig.cornerStyle = .capsule
                    moreConfig.contentInsets = NSDirectionalEdgeInsets(top: 5, leading: 9, bottom: 5, trailing: 9)
                    var moreTitle = AttributedString(moreLabel)
                    moreTitle.font = .systemFont(ofSize: 12, weight: .medium)
                    moreConfig.attributedTitle = moreTitle
                    moreBtn.configuration = moreConfig
                    moreBtn.addTarget(self, action: #selector(tapVaultMore), for: .touchUpInside)
                    moreBtn.sizeToFit()
                    items.append(UIBarButtonItem(customView: moreBtn))
                }
            }

            let tabItem = UIBarButtonItem(title: "Tab", style: .plain, target: self, action: #selector(tapTab))
            let backspaceItem = UIBarButtonItem(
                image: UIImage(systemName: "delete.left"),
                style: .plain,
                target: self,
                action: #selector(tapBackspace)
            )
            let enterItem = UIBarButtonItem(title: "回车", style: .plain, target: self, action: #selector(tapEnter))
            let pasteItem = UIBarButtonItem(title: "粘贴", style: .plain, target: self, action: #selector(tapPaste))
            let spacer = UIBarButtonItem(barButtonSystemItem: .flexibleSpace, target: nil, action: nil)
            let dismissItem = UIBarButtonItem(title: "收起", style: .done, target: self, action: #selector(tapDismiss))

            items.append(contentsOf: [tabItem, backspaceItem, enterItem, pasteItem, spacer, dismissItem])
            toolbar.items = items
        }

        @objc private func tapVaultQuickFill() {
            parent.onVaultQuickFill?()
        }

        @objc private func tapVaultMore() {
            parent.onVaultMore?()
        }

        @objc private func tapTab() {
            parent.onKey("Tab")
        }

        @objc private func tapBackspace() {
            parent.onKey("Backspace")
        }

        @objc private func tapEnter() {
            parent.onKey("Enter")
        }

        @objc private func tapPaste() {
            guard let text = UIPasteboard.general.string, !text.isEmpty else { return }
            parent.onText(String(text.prefix(1024)))
        }

        @objc private func tapDismiss() {
            parent.onDismiss()
        }

        func handleDeleteBackward() {
            if suppressNextDeleteBackward {
                suppressNextDeleteBackward = false
                return
            }
            parent.onKey("Backspace")
        }

        @objc func editingChanged(_ textField: UITextField) {
            // Wait for Chinese/Japanese/Korean IME composition to finalize before committing text.
            guard textField.markedTextRange == nil, let committed = textField.text, !committed.isEmpty else { return }
            // Immediately clear local field so secrets/OTPs are never retained.
            textField.text = ""
            parent.onText(committed)
        }

        func textField(
            _ textField: UITextField,
            shouldChangeCharactersIn range: NSRange,
            replacementString string: String
        ) -> Bool {
            if textField.markedTextRange != nil {
                return true
            }
            // Empty string deletion when field has no uncommitted composition text.
            if string.isEmpty, range.length == 0 {
                suppressNextDeleteBackward = true
                parent.onKey("Backspace")
                return false
            }
            // Handle newline directly as Enter.
            if string == "\n" {
                parent.onKey("Enter")
                return false
            }
            return true
        }

        func textFieldShouldReturn(_: UITextField) -> Bool {
            parent.onKey("Enter")
            return false
        }
    }
}

private extension BrowserHiddenTextInput {
    @discardableResult
    private func applyFocusConfiguration(to field: UITextField, focus: RemoteFocusInfo?) -> Bool {
        let targetKeyboard = keyboardType(for: focus)
        let targetSecure = focus?.isPasswordField == true
        let targetContentType = textContentType(for: focus)

        let targetReturnKey: UIReturnKeyType = switch focus?.inputType {
        case "search": .search
        case "url": .go
        default: .default
        }

        let disableAuto = targetSecure
            || focus?.inputType == "email"
            || focus?.inputType == "url"
            || focus?.autocomplete == "username"
            || focus?.autocomplete == "one-time-code"
        let targetAutocap: UITextAutocapitalizationType = disableAuto ? .none : .sentences

        var changed = false
        if field.keyboardType != targetKeyboard {
            field.keyboardType = targetKeyboard
            changed = true
        }
        if field.isSecureTextEntry != targetSecure {
            field.isSecureTextEntry = targetSecure
            changed = true
        }
        if field.textContentType != targetContentType {
            field.textContentType = targetContentType
            changed = true
        }
        if field.returnKeyType != targetReturnKey {
            field.returnKeyType = targetReturnKey
            changed = true
        }
        if field.autocapitalizationType != targetAutocap {
            field.autocapitalizationType = targetAutocap
            changed = true
        }
        return changed
    }

    private func keyboardType(for focus: RemoteFocusInfo?) -> UIKeyboardType {
        switch focus?.inputType {
        case "email": .emailAddress
        case "tel": .phonePad
        case "number": .decimalPad
        case "url": .URL
        case "search": .webSearch
        default:
            switch focus?.autocomplete {
            case "one-time-code": .numberPad
            case "email": .emailAddress
            case "tel": .phonePad
            default: .default
            }
        }
    }

    private func textContentType(for focus: RemoteFocusInfo?) -> UITextContentType? {
        switch (focus?.autocomplete, focus?.inputType) {
        case ("one-time-code", _): .oneTimeCode
        case ("username", _): .username
        case ("current-password", _): .password
        case ("new-password", _): .newPassword
        case ("email", _): .emailAddress
        case ("tel", _): .telephoneNumber
        case (_, "password"): .password
        case (_, "email"): .emailAddress
        case (_, "tel"): .telephoneNumber
        default: nil
        }
    }
}

final class BrowserProxyTextField: UITextField {
    var onDeleteBackward: (() -> Void)?

    override func deleteBackward() {
        let hadText = !(text?.isEmpty ?? true)
        super.deleteBackward()
        if !hadText {
            onDeleteBackward?()
        }
    }
}
