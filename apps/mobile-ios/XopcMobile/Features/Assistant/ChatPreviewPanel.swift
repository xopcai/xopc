// swiftlint:disable file_length
import Foundation
import SwiftUI
import WebKit

enum RichUiWebViewPolicy {
    static func shouldAllowNavigation(
        url: URL?,
        navigationType: WKNavigationType,
        isMainFrame: Bool
    ) -> Bool {
        guard isMainFrame, navigationType == .other, let url else { return false }
        return url.absoluteString.lowercased() == "about:blank"
    }

    static func finitePositiveCGFloat(from raw: Any?) -> CGFloat? {
        guard let number = raw as? NSNumber,
              CFGetTypeID(number) != CFBooleanGetTypeID()
        else { return nil }
        let value = number.doubleValue
        guard value.isFinite, value > 0 else { return nil }
        return CGFloat(value)
    }
}

enum ChatPreviewHTMLBuilder {
    static let handlerName = "xopcChatPreview"

    static func escapeClosingTag(_ value: String, tag: String) -> String {
        guard let regex = try? NSRegularExpression(pattern: "</\(tag)", options: [.caseInsensitive]) else {
            return value
        }
        let range = NSRange(value.startIndex ..< value.endIndex, in: value)
        return regex.stringByReplacingMatches(in: value, options: [], range: range, withTemplate: "<\\\\/\(tag)")
    }

    static func themeCSS(isDark: Bool) -> String {
        let mode = isDark ? "dark" : "light"
        let panel = isDark ? "#1B1F27" : "#FFFFFF"
        let base = isDark ? "#14171C" : "#F5F7FA"
        let foreground = isDark ? "#F3F4F6" : "#111827"
        let muted = isDark ? "#94A3B8" : "#475569"
        let edge = isDark ? "#2B3240" : "#DCE2EC"
        let accent = isDark ? "#4F7BFF" : "#2F5EF6"
        return [
            ":root{color-scheme:\(mode);",
            "--color-surface-panel:\(panel);--color-surface-base:\(base);",
            "--color-fg:\(foreground);--color-fg-muted:\(muted);",
            "--color-edge:\(edge);--color-accent:\(accent);",
            "--font-sans:-apple-system,BlinkMacSystemFont,'SF Pro Text','PingFang SC',sans-serif}",
            "html{max-width:100%;overflow-x:auto}",
            "html,body{margin:0;min-height:100%;background:var(--color-surface-panel);",
            "color:var(--color-fg);font-family:var(--font-sans)}*{box-sizing:border-box}"
        ].joined()
    }

    static func buildDocument(revision: ChatPreviewRevisionPayload, isDark: Bool) -> String {
        let safeStyles = escapeClosingTag(revision.styles, tag: "style")
        let safeScript = escapeClosingTag(revision.script, tag: "script")
        let runtime = """
        (() => {
          const post = (payload) => {
            try { window.webkit?.messageHandlers?.\(handlerName)?.postMessage(payload); } catch (_) {}
          };
          const resize = () => {
            const h = Math.ceil(document.documentElement.getBoundingClientRect().height || document.body?.scrollHeight || 0);
            if (h > 0) post({ type: 'resize', height: Math.max(180, Math.min(1600, h)) });
          };
          addEventListener('DOMContentLoaded', () => {
            resize();
            if (typeof ResizeObserver !== 'undefined') new ResizeObserver(resize).observe(document.documentElement);
            setTimeout(() => { resize(); post({ type: 'ready' }); }, 80);
          });
        })();
        """
        let csp = [
            "default-src 'none'",
            "script-src 'unsafe-inline'",
            "style-src 'unsafe-inline'",
            "img-src data: blob:",
            "font-src data:",
            "connect-src 'none'",
            "frame-src 'none'",
            "object-src 'none'",
            "base-uri 'none'",
            "form-action 'none'"
        ].joined(separator: "; ")
        return """
        <!doctype html>
        <html data-theme="\(isDark ? "dark" : "light")"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
        <meta http-equiv="Content-Security-Policy" content="\(csp)">
        <style>\(themeCSS(isDark: isDark))\(safeStyles)</style>
        </head><body>\(revision.markup)
        <script>\(escapeClosingTag(runtime, tag: "script"))</script>
        <script>\(safeScript)</script>
        </body></html>
        """
    }
}

@MainActor
@Observable
final class ChatPreviewLoader {
    private(set) var revision: ChatPreviewRevisionPayload?
    private(set) var isLoading = true
    private(set) var loadFailed = false
    private(set) var isPromoting = false
    private(set) var promotedApp: ChatPreviewPromotedApp?
    private(set) var promoteError: String?
    private(set) var isSubmitting = false
    private(set) var isCompleted = false
    let preview: ChatPreviewSurface
    let configuration: GatewayConfiguration
    private let gateway: GatewayClient

    init(preview: ChatPreviewSurface, configuration: GatewayConfiguration, session: URLSession = .shared) {
        self.preview = preview
        self.configuration = configuration
        gateway = GatewayClient(configuration: configuration, session: session)
    }

    func load(force: Bool = false) async {
        if revision != nil, !force {
            isLoading = false
            return
        }
        isLoading = true
        loadFailed = false
        do {
            let encodedID = try gateway.pathSegment(preview.id)
            let encodedHash = try gateway.pathSegment(preview.sourceHash)
            let response: ChatPreviewRevisionResponse = try await gateway.request(
                path: "/api/chat-previews/\(encodedID)/revisions/\(encodedHash)"
            )
            guard !Task.isCancelled else { return }
            revision = response.revision
            isLoading = false
        } catch is CancellationError {
            return
        } catch {
            guard !Task.isCancelled else { return }
            loadFailed = true
            isLoading = false
        }
    }

    func promote() async {
        guard !isPromoting, promotedApp == nil else { return }
        isPromoting = true
        promoteError = nil
        defer { isPromoting = false }
        do {
            let encodedID = try gateway.pathSegment(preview.id)
            let body = try JSONEncoder().encode(["sourceHash": preview.sourceHash])
            let response: ChatPreviewPromoteResponse = try await gateway.request(
                path: "/api/chat-previews/\(encodedID)/promote",
                method: "POST",
                body: body
            )
            guard !Task.isCancelled else { return }
            promotedApp = response.app
        } catch is CancellationError {
            return
        } catch {
            guard !Task.isCancelled else { return }
            promoteError = error.localizedDescription
        }
    }

    func complete(title: String) async {
        guard !isSubmitting, !isCompleted else { return }
        isSubmitting = true
        defer { isSubmitting = false }
        do {
            let encodedID = try gateway.pathSegment(preview.id)
            let body = try JSONEncoder().encode(["summary": "Completed \"\(title)\"."])
            let _: EmptyGatewayResponse = try await gateway.request(
                path: "/api/chat-previews/\(encodedID)/submit",
                method: "POST",
                body: body
            )
            guard !Task.isCancelled else { return }
            isCompleted = true
        } catch is CancellationError {
            return
        } catch {
            // Keep preview active if submission fails transiently.
        }
    }
}

private struct EmptyGatewayResponse: Decodable {}

// swiftlint:disable:next type_body_length
struct ChatPreviewPanel: View {
    @Environment(\.mobileTheme) private var theme
    @Environment(\.locale) private var locale
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let preview: ChatPreviewSurface
    let configuration: GatewayConfiguration

    @State private var loader: ChatPreviewLoader?
    @State private var measuredHeight: CGFloat?
    @State private var isExpandedSheetPresented = false

    private var effectiveTitle: String {
        let trimmed = preview.title.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? AppLocalization.string("rich_ui_preview_default_title", locale: locale) : trimmed
    }

    private var inlineHeight: CGFloat {
        let raw = measuredHeight ?? CGFloat(preview.clampedPreferredHeight)
        return min(460, max(220, raw))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            headerRow
                .padding(.horizontal, 12)
                .padding(.vertical, 10)
            Divider()
                .overlay(theme.border.opacity(0.6))
            previewContent(expanded: false)
            Divider()
                .overlay(theme.border.opacity(0.6))
            footerRow
                .padding(.horizontal, 12)
                .padding(.vertical, 10)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(theme.card)
        .clipShape(.rect(cornerRadius: theme.corner(MobileDesignTokens.radiusLg)))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("chat-preview-\(preview.id)")
        .task(id: preview.uniqueKey) {
            let activeLoader: ChatPreviewLoader
            if let existing = loader, existing.preview.uniqueKey == preview.uniqueKey, existing.configuration == configuration {
                activeLoader = existing
            } else {
                measuredHeight = nil
                activeLoader = ChatPreviewLoader(preview: preview, configuration: configuration)
                loader = activeLoader
            }
            await activeLoader.load()
        }
        .fullScreenCover(isPresented: $isExpandedSheetPresented) {
            expandedSheet
        }
    }

    private var headerRow: some View {
        HStack(spacing: 8) {
            Text(verbatim: effectiveTitle)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(theme.foreground)
                .lineLimit(2)
                .frame(maxWidth: .infinity, alignment: .leading)
            if loader?.isCompleted != true {
                Button {
                    Task { await loader?.load(force: true) }
                } label: {
                    Image(systemName: "arrow.clockwise")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(theme.secondary)
                        .frame(width: 32, height: 32)
                        .background(theme.input, in: Circle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(AppLocalization.string("rich_ui_reload", locale: locale))
                .accessibilityIdentifier("chat-preview-reload-\(preview.id)")
                if loader?.revision != nil {
                    Button {
                        isExpandedSheetPresented = true
                    } label: {
                        HStack(spacing: 4) {
                            Image(systemName: "arrow.up.left.and.arrow.down.right")
                                .font(.caption2.weight(.semibold))
                            Text(verbatim: AppLocalization.string("rich_ui_expand", locale: locale))
                                .font(.caption.weight(.medium))
                        }
                        .foregroundStyle(theme.action)
                        .padding(.horizontal, 10)
                        .frame(minHeight: 32)
                        .background(theme.input, in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("chat-preview-expand-\(preview.id)")
                }
            }
        }
    }

    @ViewBuilder
    private func previewContent(expanded: Bool) -> some View {
        if let loader, let revision = loader.revision {
            let html = ChatPreviewHTMLBuilder.buildDocument(revision: revision, isDark: colorScheme == .dark)
            ChatPreviewWebView(
                html: html,
                isInteractiveScrollingEnabled: expanded,
                onHeightChange: { nextHeight in
                    if !expanded {
                        measuredHeight = nextHeight
                    }
                }
            )
            .frame(height: expanded ? nil : inlineHeight)
            .frame(maxWidth: .infinity, maxHeight: expanded ? .infinity : nil)
        } else if loader?.loadFailed == true {
            VStack(alignment: .leading, spacing: 8) {
                Text(verbatim: AppLocalization.string("rich_ui_preview_load_failed", locale: locale))
                    .font(.footnote)
                    .foregroundStyle(theme.secondary)
                Button {
                    Task { await loader?.load(force: true) }
                } label: {
                    Text(verbatim: AppLocalization.string("rich_ui_retry", locale: locale))
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(theme.action)
                }
                .buttonStyle(.plain)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(12)
            .background(theme.grouped)
        } else {
            RichUiSkeletonCard(reduceMotion: reduceMotion)
                .padding(12)
        }
    }

    private var footerRow: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                if loader?.isCompleted == true {
                    HStack(spacing: 6) {
                        Image(systemName: "checkmark.circle.fill")
                            .font(.subheadline)
                            .foregroundStyle(theme.success)
                            .accessibilityHidden(true)
                        Text(verbatim: AppLocalization.string("rich_ui_completed", locale: locale))
                            .font(.footnote.weight(.medium))
                            .foregroundStyle(theme.success)
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .background(theme.successSoft, in: Capsule())
                    .accessibilityIdentifier("chat-preview-completed-\(preview.id)")
                } else {
                    Button {
                        Task {
                            await loader?.complete(title: effectiveTitle)
                            if loader?.isCompleted == true {
                                isExpandedSheetPresented = false
                            }
                        }
                    } label: {
                        HStack(spacing: 6) {
                            if loader?.isSubmitting == true {
                                ProgressView()
                                    .controlSize(.small)
                                    .tint(theme.onAction)
                            } else {
                                Image(systemName: "checkmark.circle")
                                    .font(.footnote.weight(.semibold))
                            }
                            Text(verbatim: AppLocalization.string("rich_ui_complete", locale: locale))
                                .font(.footnote.weight(.semibold))
                        }
                        .foregroundStyle(theme.onAction)
                        .padding(.horizontal, 14)
                        .frame(minHeight: MobileDesignTokens.buttonHeightSm)
                        .background(theme.action, in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .disabled(loader?.isSubmitting == true || loader?.revision == nil)
                    .accessibilityIdentifier("chat-preview-complete-\(preview.id)")
                }
                if loader?.promotedApp != nil {
                    HStack(spacing: 6) {
                        Image(systemName: "checkmark.circle.fill")
                            .font(.subheadline)
                            .foregroundStyle(theme.success)
                            .accessibilityHidden(true)
                        Text(verbatim: AppLocalization.string("rich_ui_saved_as_app", locale: locale))
                            .font(.footnote.weight(.medium))
                            .foregroundStyle(theme.success)
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .background(theme.successSoft, in: Capsule())
                    .accessibilityIdentifier("chat-preview-saved-\(preview.id)")
                } else {
                    Button {
                        Task { await loader?.promote() }
                    } label: {
                        HStack(spacing: 6) {
                            if loader?.isPromoting == true {
                                ProgressView()
                                    .controlSize(.small)
                                    .tint(theme.onAction)
                            } else {
                                Image(systemName: "square.and.arrow.down")
                                    .font(.footnote.weight(.semibold))
                            }
                            Text(verbatim: AppLocalization.string("rich_ui_save_as_app", locale: locale))
                                .font(.footnote.weight(.semibold))
                        }
                        .foregroundStyle(theme.onAction)
                        .padding(.horizontal, 14)
                        .frame(minHeight: MobileDesignTokens.buttonHeightSm)
                        .background(theme.action, in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .disabled(loader?.isPromoting == true || loader?.revision == nil)
                    .accessibilityIdentifier("chat-preview-save-\(preview.id)")
                }
                Spacer(minLength: 0)
            }
            if loader?.promoteError != nil {
                Text(verbatim: AppLocalization.string("rich_ui_save_as_app_failed", locale: locale))
                    .font(.caption)
                    .foregroundStyle(theme.danger)
            }
        }
    }

    private var expandedSheet: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                MobileSheetHeader(
                    title: effectiveTitle,
                    closeID: "chat-preview-sheet-close-\(preview.id)",
                    onClose: { isExpandedSheetPresented = false }
                )
                Button {
                    Task { await loader?.load(force: true) }
                } label: {
                    Image(systemName: "arrow.clockwise")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(theme.secondary)
                        .frame(width: 36, height: 36)
                        .background(theme.input, in: Circle())
                }
                .buttonStyle(.plain)
                .padding(.trailing, MobileDesignTokens.sheetPaddingX)
                .accessibilityLabel(AppLocalization.string("rich_ui_reload", locale: locale))
                .accessibilityIdentifier("chat-preview-sheet-reload-\(preview.id)")
            }
            previewContent(expanded: true)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            Divider()
            footerRow
                .padding(.horizontal, MobileDesignTokens.sheetPaddingX)
                .padding(.vertical, 12)
        }
        .background(theme.panel.ignoresSafeArea())
    }
}

struct RichUiSkeletonCard: View {
    @Environment(\.mobileTheme) private var theme
    let reduceMotion: Bool
    @State private var pulsing = false

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            RoundedRectangle(cornerRadius: theme.corner(6))
                .fill(theme.input)
                .frame(height: 14)
                .frame(maxWidth: 160, alignment: .leading)
            RoundedRectangle(cornerRadius: theme.corner(MobileDesignTokens.radiusSm))
                .fill(theme.input)
                .frame(height: 120)
            RoundedRectangle(cornerRadius: theme.corner(6))
                .fill(theme.input)
                .frame(height: 14)
                .frame(maxWidth: 220, alignment: .leading)
        }
        .padding(12)
        .background(theme.grouped, in: .rect(cornerRadius: theme.corner(MobileDesignTokens.radiusMd)))
        .opacity(reduceMotion ? 1 : (pulsing ? 0.55 : 1))
        .onAppear {
            guard !reduceMotion else { return }
            MobileMotion.perform(MobileMotion.skeletonDuration, reduceMotion: reduceMotion) {
                pulsing = true
            }
        }
    }
}

private struct ChatPreviewWebView: UIViewRepresentable {
    let html: String
    let isInteractiveScrollingEnabled: Bool
    let onHeightChange: @MainActor (CGFloat) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(onHeightChange: onHeightChange)
    }

    func makeUIView(context: Context) -> WKWebView {
        let controller = WKUserContentController()
        controller.add(WeakChatPreviewMessageHandler(delegate: context.coordinator), name: ChatPreviewHTMLBuilder.handlerName)
        let config = WKWebViewConfiguration()
        config.userContentController = controller
        config.websiteDataStore = .nonPersistent()
        config.allowsInlineMediaPlayback = true

        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        webView.isOpaque = false
        webView.backgroundColor = .clear
        webView.scrollView.backgroundColor = .clear
        webView.scrollView.isScrollEnabled = isInteractiveScrollingEnabled
        context.coordinator.lastHTML = html
        webView.loadHTMLString(html, baseURL: nil)
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        context.coordinator.onHeightChange = onHeightChange
        webView.scrollView.isScrollEnabled = isInteractiveScrollingEnabled
        if context.coordinator.lastHTML != html {
            context.coordinator.lastHTML = html
            webView.loadHTMLString(html, baseURL: nil)
        }
    }

    static func dismantleUIView(_ webView: WKWebView, coordinator _: Coordinator) {
        webView.configuration.userContentController.removeScriptMessageHandler(forName: ChatPreviewHTMLBuilder.handlerName)
        webView.configuration.userContentController.removeAllUserScripts()
        webView.navigationDelegate = nil
        webView.uiDelegate = nil
        webView.stopLoading()
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
        var onHeightChange: @MainActor (CGFloat) -> Void
        var lastHTML = ""

        init(onHeightChange: @escaping @MainActor (CGFloat) -> Void) {
            self.onHeightChange = onHeightChange
        }

        func userContentController(_: WKUserContentController, didReceive message: WKScriptMessage) {
            guard let body = message.body as? [String: Any],
                  let type = body["type"] as? String
            else { return }
            if type == "resize", let value = RichUiWebViewPolicy.finitePositiveCGFloat(from: body["height"]) {
                onHeightChange(value)
            }
        }

        func webView(
            _: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction,
            decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void
        ) {
            let allowed = RichUiWebViewPolicy.shouldAllowNavigation(
                url: navigationAction.request.url,
                navigationType: navigationAction.navigationType,
                isMainFrame: navigationAction.targetFrame?.isMainFrame == true
            )
            decisionHandler(allowed ? .allow : .cancel)
        }

        func webView(
            _: WKWebView,
            createWebViewWith _: WKWebViewConfiguration,
            for _: WKNavigationAction,
            windowFeatures _: WKWindowFeatures
        ) -> WKWebView? {
            nil
        }
    }
}

private final class WeakChatPreviewMessageHandler: NSObject, WKScriptMessageHandler {
    weak var delegate: (any WKScriptMessageHandler)?

    init(delegate: any WKScriptMessageHandler) {
        self.delegate = delegate
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        delegate?.userContentController(userContentController, didReceive: message)
    }
}
