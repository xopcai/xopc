import SwiftUI
import UIKit

enum ChatSelectionCommandKind: Equatable {
    case selectAll
    case clearSelection
}

struct ChatSelectionCommand: Equatable {
    let id: Int
    let kind: ChatSelectionCommandKind
}

struct ChatTextSelectionSheet: View {
    let sourceText: String
    var markdownParts: [MarkdownPart] = []
    var initialAnchorFraction: CGFloat?
    var onAskInSideChat: ((String) -> Void)?
    var onCopied: (() -> Void)?
    let onDismiss: () -> Void

    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    @State private var selectedText = ""
    @State private var plainDocumentText = ""
    @State private var command: ChatSelectionCommand?
    @State private var commandSeq = 0

    private var isZh: Bool {
        locale.language.languageCode?.identifier == "zh"
    }

    private var hasSelection: Bool {
        !selectedText.isEmpty
    }

    private var isAllSelected: Bool {
        !plainDocumentText.isEmpty && selectedText == plainDocumentText
    }

    private var activeCopyText: String {
        hasSelection ? selectedText : (plainDocumentText.isEmpty ? sourceText : plainDocumentText)
    }

    private var subtitleText: String {
        if hasSelection {
            let count = selectedText.count
            return isZh ? "已选 \(count) 字" : "\(count) selected"
        }
        return isZh ? "拖动或长按文字选择" : "Drag handles or long-press to select"
    }

    var body: some View {
        VStack(spacing: 0) {
            MobileSheetHeader(
                title: isZh ? "选择文本" : "Select text",
                subtitle: subtitleText,
                closeID: "chat-select-text-close",
                onClose: onDismiss
            )

            Divider()
                .overlay(mobileTheme.border)

            ChatSelectableDocumentView(
                sourceText: sourceText,
                markdownParts: markdownParts,
                initialAnchorFraction: initialAnchorFraction,
                command: command,
                onDocumentReady: { plain in
                    if plainDocumentText != plain {
                        plainDocumentText = plain
                    }
                },
                onSelectionChanged: { selected in
                    if selectedText != selected {
                        selectedText = selected
                    }
                },
                onCopySelection: { text in
                    performCopy(text)
                },
                onAskInSideChat: onAskInSideChat.map { handler in
                    { text in
                        handler(text)
                        onDismiss()
                    }
                }
            )
            .frame(maxWidth: .infinity, maxHeight: .infinity)

            Divider()
                .overlay(mobileTheme.border)

            bottomActionBar
        }
        .background(mobileTheme.panel)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("chat-text-selection-sheet")
        .mobileSheetPreset(.large)
        .interactiveDismissDisabled(true)
    }

    private var bottomActionBar: some View {
        HStack(spacing: 10) {
            Button {
                commandSeq += 1
                command = ChatSelectionCommand(
                    id: commandSeq,
                    kind: isAllSelected ? .clearSelection : .selectAll
                )
            } label: {
                Label(
                    isAllSelected
                        ? (isZh ? "取消全选" : "Clear")
                        : (isZh ? "全选" : "All"),
                    systemImage: isAllSelected ? "xmark.square" : "checkmark.square"
                )
                .font(.subheadline.weight(.medium))
                .foregroundStyle(mobileTheme.foreground)
                .padding(.horizontal, 12)
                .frame(height: 40)
                .background(mobileTheme.input, in: .rect(cornerRadius: mobileTheme.corner(12)))
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("chat-select-text-toggle-all")

            if let onAskInSideChat {
                Button {
                    onAskInSideChat(activeCopyText)
                    onDismiss()
                } label: {
                    Image(systemName: "bubble.left.and.bubble.right")
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(mobileTheme.foreground)
                        .frame(width: 40, height: 40)
                        .background(mobileTheme.input, in: .rect(cornerRadius: mobileTheme.corner(12)))
                }
                .buttonStyle(.plain)
                .accessibilityLabel(isZh ? "侧边追问" : "Ask in side chat")
                .accessibilityIdentifier("chat-select-text-side-chat")
            }

            ShareLink(item: activeCopyText) {
                Image(systemName: "square.and.arrow.up")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(mobileTheme.foreground)
                    .frame(width: 40, height: 40)
                    .background(mobileTheme.input, in: .rect(cornerRadius: mobileTheme.corner(12)))
            }
            .buttonStyle(.plain)
            .accessibilityLabel(isZh ? "分享" : "Share")
            .accessibilityIdentifier("chat-select-text-share")

            Spacer(minLength: 4)

            Button {
                performCopy(activeCopyText)
            } label: {
                Label(
                    hasSelection
                        ? (isZh ? "复制所选" : "Copy")
                        : (isZh ? "复制全文" : "Copy all"),
                    systemImage: "doc.on.doc"
                )
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(mobileTheme.onAction)
                .padding(.horizontal, 16)
                .frame(height: 40)
                .background(mobileTheme.action, in: .rect(cornerRadius: mobileTheme.corner(12)))
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("chat-select-text-copy")
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .background(mobileTheme.panel)
    }

    private func performCopy(_ text: String) {
        guard !text.isEmpty else { return }
        UIPasteboard.general.string = text
        onCopied?()
        onDismiss()
    }
}

private struct ChatSelectableDocumentView: UIViewRepresentable {
    let sourceText: String
    let markdownParts: [MarkdownPart]
    let initialAnchorFraction: CGFloat?
    let command: ChatSelectionCommand?
    let onDocumentReady: (String) -> Void
    let onSelectionChanged: (String) -> Void
    let onCopySelection: (String) -> Void
    var onAskInSideChat: ((String) -> Void)?

    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    @ScaledMetric(relativeTo: .body) private var fontSize = MobileTextStyle.body.size

    func makeUIView(context _: Context) -> ChatSelectionTextView {
        let view = ChatSelectionTextView()
        view.accessibilityIdentifier = "chat-inline-text-selection"
        view.backgroundColor = .clear
        view.isEditable = false
        view.isSelectable = true
        view.isScrollEnabled = true
        view.alwaysBounceVertical = true
        view.showsVerticalScrollIndicator = true
        view.textContainerInset = UIEdgeInsets(top: 18, left: 18, bottom: 28, right: 18)
        view.textContainer.lineFragmentPadding = 0
        view.dataDetectorTypes = []
        return view
    }

    func updateUIView(_ view: ChatSelectionTextView, context _: Context) {
        view.locale = locale
        view.tintColor = UIColor(mobileTheme.action)
        view.onSelectionChanged = onSelectionChanged
        view.onCopySelection = onCopySelection
        view.onAskInSideChat = onAskInSideChat
        view.initialAnchorFraction = initialAnchorFraction

        if view.source != sourceText || view.renderedFontSize != fontSize {
            view.source = sourceText
            view.renderedFontSize = fontSize
            let built = buildDocument(
                foreground: UIColor(mobileTheme.foreground),
                secondary: UIColor(mobileTheme.secondary),
                codeBackground: UIColor(mobileTheme.input)
            )
            view.blockRanges = built.blockRanges
            view.attributedText = built.attributed
            let plain = built.attributed.string
            Task { @MainActor in
                onDocumentReady(plain)
            }
        }

        if let command, view.lastHandledCommandID != command.id {
            view.lastHandledCommandID = command.id
            view.apply(command: command.kind)
        }
    }

    private func buildDocument(
        foreground: UIColor,
        secondary: UIColor,
        codeBackground: UIColor
    ) -> (attributed: NSAttributedString, blockRanges: [NSRange]) {
        let result = NSMutableAttributedString()
        var blockRanges: [NSRange] = []
        let parsed = markdownParts.isEmpty ? MarkdownBlock.parse(sourceText) : markdownParts.map(\.block)
        for (index, block) in parsed.enumerated() {
            if index + 1 < parsed.count, MarkdownBlock.redundantImageLink(block, followedBy: parsed[index + 1]) {
                continue
            }
            let rendered = formattedBlock(block, foreground: foreground, secondary: secondary, codeBackground: codeBackground)
            guard rendered.length > 0 else { continue }
            if result.length > 0 {
                result.append(NSAttributedString(string: "\n"))
            }
            let start = result.length
            result.append(rendered)
            blockRanges.append(NSRange(location: start, length: rendered.length))
        }
        if result.string.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            let paragraph = NSMutableParagraphStyle()
            paragraph.minimumLineHeight = fontSize + 10
            paragraph.paragraphSpacing = 12
            let fallback = NSAttributedString(string: sourceText, attributes: [
                .font: UIFont.systemFont(ofSize: fontSize),
                .foregroundColor: foreground,
                .paragraphStyle: paragraph
            ])
            result.setAttributedString(fallback)
            if fallback.length > 0 {
                blockRanges = [NSRange(location: 0, length: fallback.length)]
            }
        }
        return (result, blockRanges)
    }

    private struct BlockStyle {
        let size: CGFloat
        let weight: UIFont.Weight
        let monospaced: Bool
        let isQuote: Bool
        let headIndent: CGFloat
        let baseColor: UIColor
        let codeBackground: UIColor
    }

    private func formattedBlock(
        _ block: MarkdownBlock,
        foreground: UIColor,
        secondary: UIColor,
        codeBackground: UIColor
    ) -> NSAttributedString {
        var text: String
        var size = fontSize
        var weight: UIFont.Weight = .regular
        var monospaced = false
        var isQuote = false
        var headIndent: CGFloat = 0

        switch block {
        case let .paragraph(source):
            text = source
        case let .quote(source):
            text = source
            isQuote = true
            headIndent = 12
        case let .heading(level, source):
            text = source
            size += level == 1 ? 4 : level == 2 ? 2 : 0
            weight = .semibold
        case let .bullet(level, source):
            let clamped = min(max(level, 0), 3)
            text = String(repeating: "  ", count: clamped) + "• " + source
            headIndent = CGFloat(clamped) * 12 + 14
        case let .numbered(number, level, source):
            let clamped = min(max(level, 0), 3)
            text = String(repeating: "  ", count: clamped) + "\(number). " + source
            headIndent = CGFloat(clamped) * 12 + 18
        case let .code(source), let .math(source), let .chart(source, _):
            text = source
            monospaced = true
        case let .image(alt, _):
            text = alt
        case let .table(rows, _):
            text = rows.map { $0.cells.map(\.text).joined(separator: "  ") }.joined(separator: "\n")
        case .divider:
            return NSAttributedString(string: "")
        }

        let style = BlockStyle(
            size: size, weight: weight, monospaced: monospaced, isQuote: isQuote, headIndent: headIndent,
            baseColor: isQuote ? secondary : foreground, codeBackground: codeBackground
        )
        return renderBlock(text, style: style)
    }

    private func renderBlock(_ text: String, style: BlockStyle) -> NSAttributedString {
        let parsed = style.monospaced ? AttributedString(text) :
            (try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
            ?? AttributedString(text)
        let result = NSMutableAttributedString()
        let paragraph = NSMutableParagraphStyle()
        paragraph.minimumLineHeight = style.size + 10
        paragraph.paragraphSpacing = 12
        if style.headIndent > 0 {
            paragraph.headIndent = style.headIndent
            if style.isQuote {
                paragraph.firstLineHeadIndent = style.headIndent
            }
        }
        for run in parsed.runs {
            let intent = run.inlinePresentationIntent ?? []
            let code = style.monospaced || intent.contains(.code)
            var font = code
                ? UIFont.monospacedSystemFont(ofSize: max(13, style.size - 1), weight: style.weight)
                : UIFont.systemFont(ofSize: style.size, weight: intent.contains(.stronglyEmphasized) ? .semibold : style.weight)
            if intent.contains(.emphasized),
               let descriptor = font.fontDescriptor.withSymbolicTraits(font.fontDescriptor.symbolicTraits.union(.traitItalic))
            {
                font = UIFont(descriptor: descriptor, size: style.size)
            }
            var attributes: [NSAttributedString.Key: Any] = [
                .font: font,
                .foregroundColor: style.baseColor,
                .paragraphStyle: paragraph
            ]
            if code {
                attributes[.backgroundColor] = style.codeBackground.withAlphaComponent(0.7)
            }
            if run.link != nil {
                attributes[.underlineStyle] = NSUnderlineStyle.single.rawValue
            }
            if intent.contains(.strikethrough) {
                attributes[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
            }
            result.append(NSAttributedString(string: String(parsed[run.range].characters), attributes: attributes))
        }
        return result
    }
}

final class ChatSelectionTextView: UITextView, UITextViewDelegate {
    var source: String?
    var renderedFontSize: CGFloat?
    var blockRanges: [NSRange] = []
    var initialAnchorFraction: CGFloat?
    var lastHandledCommandID: Int = -1
    var locale = Locale.current
    var onSelectionChanged: (String) -> Void = { _ in }
    var onCopySelection: (String) -> Void = { _ in }
    var onAskInSideChat: ((String) -> Void)?

    private var didScheduleInitialSelection = false

    override func layoutSubviews() {
        super.layoutSubviews()
        guard !didScheduleInitialSelection, bounds.width > 0, window != nil, !text.isEmpty else { return }
        didScheduleInitialSelection = true
        delegate = self
        Task { @MainActor [weak self] in
            // Wait a brief moment for the sheet presentation transition to settle so first responder succeeds reliably.
            try? await Task.sleep(for: .milliseconds(120))
            self?.applyInitialSelection()
        }
    }

    func apply(command: ChatSelectionCommandKind) {
        let totalLength = (text as NSString).length
        switch command {
        case .selectAll:
            guard totalLength > 0 else { return }
            _ = becomeFirstResponder()
            selectedRange = NSRange(location: 0, length: totalLength)
            reportCurrentSelection()
        case .clearSelection:
            selectedRange = NSRange(location: 0, length: 0)
            reportCurrentSelection()
        }
    }

    private func applyInitialSelection() {
        let nsText = text as NSString
        let totalLength = nsText.length
        guard totalLength > 0, window != nil else { return }
        _ = becomeFirstResponder()

        let targetRange: NSRange
        if totalLength <= 160 || blockRanges.isEmpty {
            targetRange = NSRange(location: 0, length: totalLength)
        } else if let anchor = initialAnchorFraction {
            let fraction = min(max(anchor, 0), 1)
            let targetIndex = min(blockRanges.count - 1, max(0, Int(floor(fraction * CGFloat(blockRanges.count)))))
            targetRange = blockRanges[targetIndex]
        } else {
            // Avoid forcefully jumping to paragraph 0 on long messages when no anchor was provided.
            return
        }

        selectedRange = targetRange
        scrollRangeToVisible(targetRange)
        reportCurrentSelection()
    }

    func textViewDidChangeSelection(_: UITextView) {
        reportCurrentSelection()
    }

    func textView(_: UITextView, editMenuForTextIn _: NSRange, suggestedActions _: [UIMenuElement]) -> UIMenu? {
        guard let range = selectedTextRange, let selected = text(in: range), !selected.isEmpty else { return nil }
        let isZh = locale.language.languageCode?.identifier == "zh"
        let copy = UIAction(title: AppLocalization.string("复制", locale: locale), image: UIImage(systemName: "doc.on.doc")) { [weak self] _ in
            self?.onCopySelection(selected)
        }
        let selectAll = UIAction(title: AppLocalization.string("全选", locale: locale), image: UIImage(systemName: "checkmark.square")) { [weak self] _ in
            self?.apply(command: .selectAll)
        }
        var actions: [UIMenuElement] = selected == text ? [copy] : [copy, selectAll]
        if let onAskInSideChat {
            actions.append(UIAction(
                title: isZh ? "侧边追问" : "Ask in side chat",
                image: UIImage(systemName: "bubble.left.and.bubble.right")
            ) { _ in
                onAskInSideChat(selected)
            })
        }
        return UIMenu(children: actions)
    }

    private func reportCurrentSelection() {
        guard let range = selectedTextRange, let selected = text(in: range), !selected.isEmpty else {
            onSelectionChanged("")
            return
        }
        onSelectionChanged(selected)
    }
}
