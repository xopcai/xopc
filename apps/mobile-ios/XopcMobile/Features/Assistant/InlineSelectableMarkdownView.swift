import SwiftUI
import UIKit

struct InlineSelectableMarkdownTextView: UIViewRepresentable {
    let segmentID: UUID
    let entries: [MarkdownRenderEntry]
    let config: InlineMarkdownSelectionConfig
    let onOpenLink: (URL) -> Void

    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.locale) private var locale
    @ScaledMetric(relativeTo: .body) private var bodySize = MobileTextStyle.body.size
    @ScaledMetric(relativeTo: .title2) private var heading1Size = MobileTextStyle.heading.size
    @ScaledMetric(relativeTo: .title2) private var heading2Size = MobileTextStyle.heading2.size
    @ScaledMetric(relativeTo: .title3) private var heading3Size = MobileTextStyle.sectionTitle.size
    @ScaledMetric(relativeTo: .headline) private var heading4Size = MobileTextStyle.rowTitle.size

    private var contentSignature: String {
        let blockKey = entries.map { entry -> String in
            switch entry.block {
            case let .paragraph(text): "p:\(text)"
            case let .heading(level, text): "h\(level):\(text)"
            case let .bullet(level, text): "b\(level):\(text)"
            case let .numbered(number, level, text): "n\(level).\(number):\(text)"
            case let .quote(text): "q:\(text)"
            default: ""
            }
        }.joined(separator: "\u{001F}")
        return "\(colorScheme == .dark ? "d" : "l"):\(bodySize):\(heading1Size):\(heading2Size):\(blockKey)"
    }

    func makeUIView(context _: Context) -> InlineMarkdownTextView {
        let view = InlineMarkdownTextView()
        view.backgroundColor = .clear
        view.isEditable = false
        view.isSelectable = true
        view.isScrollEnabled = false
        view.showsVerticalScrollIndicator = false
        view.showsHorizontalScrollIndicator = false
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        view.dataDetectorTypes = []
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        view.setContentHuggingPriority(.required, for: .vertical)
        return view
    }

    func updateUIView(_ view: InlineMarkdownTextView, context _: Context) {
        view.segmentID = segmentID
        view.locale = locale
        view.tintColor = UIColor(mobileTheme.action)
        view.quoteBarColor = UIColor(mobileTheme.action).withAlphaComponent(0.45)
        view.linkTextAttributes = [.foregroundColor: UIColor(mobileTheme.action)]
        view.onSelectionChanged = config.onSelectionChanged
        view.onCopySelection = config.onCopySelection
        view.onAskInSideChat = config.onAskInSideChat
        view.onReply = config.onReply
        view.onShareSelection = config.onShareSelection
        view.onOpenMoreActions = config.onOpenMoreActions
        view.onTapBubble = config.onTapBubble
        view.onOpenLink = onOpenLink

        let signature = contentSignature
        if view.renderedSignature != signature {
            view.renderedSignature = signature
            let typography = InlineProseTypography(
                bodySize: bodySize,
                heading1Size: heading1Size,
                heading2Size: heading2Size,
                heading3Size: heading3Size,
                heading4Size: heading4Size,
                foreground: UIColor(mobileTheme.foreground),
                secondary: UIColor(mobileTheme.secondary),
                linkColor: UIColor(mobileTheme.action),
                codeBackground: UIColor.label.withAlphaComponent(0.07)
            )
            let built = InlineProseDocumentBuilder.build(entries: entries, typography: typography)
            view.blockRanges = built.blockRanges
            view.quoteRanges = built.quoteRanges
            view.attributedText = built.attributed
            view.invalidateIntrinsicContentSize()
            view.setNeedsDisplay()
        }

        if let activeID = config.activeSegmentID, activeID != segmentID, view.selectedRange.length > 0 {
            view.clearSelectionSilently()
        }

        if let command = config.command,
           view.lastHandledCommandID != command.id,
           command.targetSegmentID == nil || command.targetSegmentID == segmentID
        {
            view.lastHandledCommandID = command.id
            view.apply(command: command.kind)
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: InlineMarkdownTextView, context _: Context) -> CGSize? {
        let proposedWidth = proposal.width ?? uiView.bounds.width
        guard proposedWidth.isFinite, proposedWidth > 0 else { return nil }
        let fitted = uiView.sizeThatFits(CGSize(width: proposedWidth, height: .greatestFiniteMagnitude))
        return CGSize(width: proposedWidth, height: ceil(fitted.height))
    }
}

final class InlineMarkdownTextView: UITextView, UITextViewDelegate, UIGestureRecognizerDelegate {
    var segmentID = UUID()
    var renderedSignature: String?
    var blockRanges: [NSRange] = []
    var quoteRanges: [NSRange] = []
    var quoteBarColor: UIColor = .tintColor.withAlphaComponent(0.45)
    var lastHandledCommandID: Int = -1
    var locale = Locale.current
    var onSelectionChanged: (UUID, String, Bool, Bool) -> Void = { _, _, _, _ in }
    var onCopySelection: (String) -> Void = { _ in }
    var onAskInSideChat: ((String) -> Void)?
    var onReply: (() -> Void)?
    var onShareSelection: (String) -> Void = { _ in }
    var onOpenMoreActions: () -> Void = {}
    var onTapBubble: (() -> Void)?
    var onOpenLink: (URL) -> Void = { _ in }

    private var suppressSelectionReport = false
    private var hadSelectionAtTouchDown = false
    private var wasScrollDeceleratingAtTouchDown = false
    private var touchDownWindowPoint: CGPoint?
    private lazy var bubbleTapRecognizer: UITapGestureRecognizer = {
        let tap = UITapGestureRecognizer(target: self, action: #selector(handleBubbleTap(_:)))
        tap.cancelsTouchesInView = false
        tap.delegate = self
        return tap
    }()

    override init(frame: CGRect, textContainer: NSTextContainer?) {
        super.init(frame: frame, textContainer: textContainer)
        delegate = self
        addGestureRecognizer(bubbleTapRecognizer)
    }

    required init?(coder: NSCoder) {
        super.init(coder: coder)
        delegate = self
        addGestureRecognizer(bubbleTapRecognizer)
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        hadSelectionAtTouchDown = selectedRange.length > 0
        wasScrollDeceleratingAtTouchDown = enclosingScrollView()?.isDecelerating == true
        touchDownWindowPoint = touches.first?.location(in: nil)
        super.touchesBegan(touches, with: event)
    }

    func gestureRecognizer(
        _ gestureRecognizer: UIGestureRecognizer,
        shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
    ) -> Bool {
        guard gestureRecognizer === bubbleTapRecognizer else { return false }
        if otherGestureRecognizer is UIPanGestureRecognizer || otherGestureRecognizer is UILongPressGestureRecognizer {
            return false
        }
        return true
    }

    func gestureRecognizer(
        _ gestureRecognizer: UIGestureRecognizer,
        shouldRequireFailureOf otherGestureRecognizer: UIGestureRecognizer
    ) -> Bool {
        guard gestureRecognizer === bubbleTapRecognizer else { return false }
        if otherGestureRecognizer.name == "xopc.swipeToReply.pan"
            || otherGestureRecognizer.name == "xopc.horizontalSwipe.sidebar"
        {
            return true
        }
        if let scroll = otherGestureRecognizer.view as? UIScrollView,
           scroll !== self,
           otherGestureRecognizer === scroll.panGestureRecognizer
        {
            return true
        }
        return false
    }

    @objc private func handleBubbleTap(_ recognizer: UITapGestureRecognizer) {
        guard recognizer.state == .ended,
              let onTapBubble,
              !hadSelectionAtTouchDown,
              !wasScrollDeceleratingAtTouchDown,
              selectedRange.length == 0
        else { return }
        if let start = touchDownWindowPoint {
            let end = recognizer.location(in: nil)
            if hypot(end.x - start.x, end.y - start.y) > 10 {
                return
            }
        }
        if let scroll = enclosingScrollView(), scroll.isDragging || scroll.isDecelerating {
            return
        }
        let point = recognizer.location(in: self)
        guard !hasLink(at: point) else { return }
        onTapBubble()
    }

    private func enclosingScrollView() -> UIScrollView? {
        var current = superview
        while let view = current {
            if let scroll = view as? UIScrollView, scroll.isScrollEnabled {
                return scroll
            }
            current = view.superview
        }
        return nil
    }

    private func hasLink(at point: CGPoint) -> Bool {
        guard let attributed = attributedText, attributed.length > 0 else { return false }
        guard let position = closestPosition(to: point) else { return false }
        let offset = offset(from: beginningOfDocument, to: position)
        let candidateIndices = [offset, offset - 1].filter { $0 >= 0 && $0 < attributed.length }
        for index in candidateIndices {
            guard attributed.attribute(.link, at: index, effectiveRange: nil) != nil else { continue }
            guard let start = self.position(from: beginningOfDocument, offset: index),
                  let end = self.position(from: start, offset: 1),
                  let range = textRange(from: start, to: end)
            else { continue }
            let rect = firstRect(for: range).insetBy(dx: -4, dy: -4)
            if rect.contains(point) {
                return true
            }
        }
        return false
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        if !quoteRanges.isEmpty {
            setNeedsDisplay()
        }
    }

    override func resignFirstResponder() -> Bool {
        let resigned = super.resignFirstResponder()
        if resigned, selectedRange.length > 0 {
            selectedRange = NSRange(location: 0, length: 0)
            if !suppressSelectionReport {
                reportCurrentSelection()
            }
        }
        return resigned
    }

    override func draw(_ rect: CGRect) {
        super.draw(rect)
        guard !quoteRanges.isEmpty, let ctx = UIGraphicsGetCurrentContext() else { return }
        ctx.saveGState()
        quoteBarColor.setFill()
        for range in quoteRanges {
            guard let startPos = position(from: beginningOfDocument, offset: range.location),
                  let endPos = position(from: startPos, offset: range.length),
                  let textRange = textRange(from: startPos, to: endPos)
            else { continue }
            let rects = selectionRects(for: textRange).map(\.rect).filter { !$0.isEmpty }
            guard let minY = rects.map(\.minY).min(), let maxY = rects.map(\.maxY).max() else { continue }
            let barRect = CGRect(x: 0, y: minY + 1, width: 3, height: max(4, maxY - minY - 2))
            UIBezierPath(roundedRect: barRect, cornerRadius: 1.5).fill()
        }
        ctx.restoreGState()
    }

    func clearSelectionSilently() {
        suppressSelectionReport = true
        selectedRange = NSRange(location: 0, length: 0)
        resignFirstResponder()
        accessibilityIdentifier = "chat-markdown-prose-\(segmentID.uuidString)"
        suppressSelectionReport = false
    }

    func apply(command: ChatInlineSelectionCommandKind) {
        let totalLength = (text as NSString).length
        switch command {
        case .selectParagraph:
            guard let expanded = InlineSelectionRangeHelper.enclosingBlockRange(for: selectedRange, in: blockRanges) else { return }
            _ = becomeFirstResponder()
            selectedRange = expanded
            reportCurrentSelection()
        case .selectAll:
            guard totalLength > 0 else { return }
            _ = becomeFirstResponder()
            selectedRange = NSRange(location: 0, length: totalLength)
            reportCurrentSelection()
        case .clearSelection:
            selectedRange = NSRange(location: 0, length: 0)
            resignFirstResponder()
            reportCurrentSelection()
        }
    }

    func textViewDidChangeSelection(_: UITextView) {
        guard !suppressSelectionReport else { return }
        reportCurrentSelection()
    }

    func textView(_: UITextView, primaryActionFor textItem: UITextItem, defaultAction: UIAction) -> UIAction? {
        if case let .link(url) = textItem.content {
            return UIAction { [weak self] _ in
                self?.onOpenLink(url)
            }
        }
        return defaultAction
    }

    func textView(_: UITextView, editMenuForTextIn _: NSRange, suggestedActions _: [UIMenuElement]) -> UIMenu? {
        guard let range = selectedTextRange, let selected = text(in: range), !selected.isEmpty else { return nil }
        return UIMenu(children: buildEditMenuActions(for: selected))
    }

    private func buildEditMenuActions(for selected: String) -> [UIMenuElement] {
        let isZh = locale.language.languageCode?.identifier == "zh"
        var actions: [UIMenuElement] = [
            UIAction(title: AppLocalization.string("复制", locale: locale), image: UIImage(systemName: "doc.on.doc")) { [weak self] _ in
                guard let self else { return }
                UIPasteboard.general.string = selected
                apply(command: .clearSelection)
                onCopySelection(selected)
            }
        ]
        if InlineSelectionRangeHelper.canExpandToParagraph(selectedRange: selectedRange, blockRanges: blockRanges) {
            actions.append(UIAction(title: isZh ? "选此段" : "Paragraph", image: UIImage(systemName: "text.alignleft")) { [weak self] _ in
                self?.apply(command: .selectParagraph)
            })
        }
        if selected != text {
            actions.append(UIAction(title: AppLocalization.string("全选", locale: locale), image: UIImage(systemName: "checkmark.square")) { [weak self] _ in
                self?.apply(command: .selectAll)
            })
        }
        if let onAskInSideChat {
            actions.append(UIAction(title: isZh ? "侧边追问" : "Ask in side chat", image: UIImage(systemName: "bubble.left.and.bubble.right")) { [weak self] _ in
                self?.apply(command: .clearSelection)
                onAskInSideChat(selected)
            })
        }
        if let onReply {
            actions.append(UIAction(title: AppLocalization.string("引用回复", locale: locale), image: UIImage(systemName: "arrowshape.turn.up.left")) { [weak self] _ in
                self?.apply(command: .clearSelection)
                onReply()
            })
        }
        actions.append(UIAction(title: AppLocalization.string("分享", locale: locale), image: UIImage(systemName: "square.and.arrow.up")) { [weak self] _ in
            self?.onShareSelection(selected)
        })
        actions.append(UIAction(title: isZh ? "更多" : "More", image: UIImage(systemName: "ellipsis.circle")) { [weak self] _ in
            self?.apply(command: .clearSelection)
            self?.onOpenMoreActions()
        })
        return actions
    }

    private func reportCurrentSelection() {
        let totalLength = (text as NSString).length
        guard let range = selectedTextRange, let selected = text(in: range), !selected.isEmpty else {
            accessibilityIdentifier = "chat-markdown-prose-\(segmentID.uuidString)"
            onSelectionChanged(segmentID, "", false, false)
            return
        }
        accessibilityIdentifier = "chat-inline-text-selection"
        let canExpand = InlineSelectionRangeHelper.canExpandToParagraph(selectedRange: selectedRange, blockRanges: blockRanges)
        let isAll = totalLength > 0 && selectedRange.location == 0 && selectedRange.length == totalLength
        onSelectionChanged(segmentID, selected, canExpand, isAll)
    }
}
