import Foundation
import SwiftUI
import WebKit

struct ChatMcpAppPanel: View {
    @Environment(\.mobileTheme) private var theme
    @Environment(\.locale) private var locale
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let surface: ChatMcpAppSurface
    let configuration: GatewayConfiguration
    let conversationID: String?

    @State private var bridge: ChatMcpAppBridge?
    @State private var isExpandedSheetPresented = false

    private var effectiveTitle: String {
        let trimmed = surface.title.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? AppLocalization.string("rich_ui_app_default_title", locale: locale) : trimmed
    }

    private var inlineHeight: CGFloat {
        let raw = bridge?.measuredHeight ?? CGFloat(surface.clampedPreferredHeight)
        return min(480, max(200, raw))
    }

    private var localeCode: String {
        locale.identifier.hasPrefix("zh") ? "zh" : "en"
    }

    var body: some View {
        observedCard
            .sheet(isPresented: $isExpandedSheetPresented, onDismiss: {
                bridge?.setDisplayMode(expanded: false)
            }) {
                expandedSheet
            }
            .alert(
                AppLocalization.string("rich_ui_approval_title", locale: locale),
                isPresented: approvalAlertPresented
            ) {
                Button(AppLocalization.string("rich_ui_approval_ok", locale: locale), role: .cancel) {
                    bridge?.pendingApprovalNotice = nil
                }
            } message: {
                if let notice = bridge?.pendingApprovalNotice {
                    Text(verbatim: approvalMessage(for: notice))
                }
            }
    }

    private var observedCard: some View {
        cardContainer
            .task(id: surface.id) { await loadBridge() }
            .onChange(of: colorScheme) { _, nextScheme in
                bridge?.updateEnvironment(isDark: nextScheme == .dark, localeCode: localeCode)
            }
            .onChange(of: localeCode) { _, nextLocale in
                bridge?.updateEnvironment(isDark: colorScheme == .dark, localeCode: nextLocale)
            }
            .onChange(of: bridge?.requestedExpandedSheet ?? false) { _, requested in
                if requested != isExpandedSheetPresented {
                    isExpandedSheetPresented = requested
                }
            }
    }

    private var cardContainer: some View {
        VStack(alignment: .leading, spacing: 10) {
            headerRow
            panelContent(expanded: false)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(theme.card, in: .rect(cornerRadius: theme.corner(MobileDesignTokens.radiusLg)))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("chat-mcp-app-\(surface.id)")
    }

    private func loadBridge() async {
        let activeBridge: ChatMcpAppBridge
        if let existing = bridge, existing.surface.id == surface.id, existing.configuration == configuration {
            activeBridge = existing
        } else {
            activeBridge = ChatMcpAppBridge(surface: surface, configuration: configuration)
            bridge = activeBridge
        }
        activeBridge.updateEnvironment(isDark: colorScheme == .dark, localeCode: localeCode)
        await activeBridge.load()
    }

    private var approvalAlertPresented: Binding<Bool> {
        Binding(
            get: { bridge?.pendingApprovalNotice != nil },
            set: { presented in
                if !presented {
                    bridge?.pendingApprovalNotice = nil
                }
            }
        )
    }

    private var headerRow: some View {
        HStack(spacing: 8) {
            Text(verbatim: effectiveTitle)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(theme.foreground)
                .lineLimit(2)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button {
                bridge?.setDisplayMode(expanded: true)
                isExpandedSheetPresented = true
            } label: {
                HStack(spacing: 4) {
                    Image(systemName: "arrow.up.left.and.arrow.down.right")
                        .font(.caption2.weight(.semibold))
                    Text(verbatim: AppLocalization.string("rich_ui_expand", locale: locale))
                        .font(.caption.weight(.medium))
                }
                .foregroundStyle(theme.secondary)
                .padding(.horizontal, 10)
                .frame(minHeight: 32)
                .background(theme.input, in: Capsule())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("chat-mcp-app-expand-\(surface.id)")
        }
    }

    @ViewBuilder
    private func panelContent(expanded: Bool) -> some View {
        if let bridge, let html = bridge.html, !bridge.useFallback {
            ChatMcpAppWebView(
                html: html,
                isDark: colorScheme == .dark,
                bridge: bridge,
                isInteractiveScrollingEnabled: expanded
            )
            .frame(height: expanded ? nil : inlineHeight)
            .frame(maxWidth: .infinity, maxHeight: expanded ? .infinity : nil)
            .clipShape(.rect(cornerRadius: theme.corner(MobileDesignTokens.radiusMd)))
        } else if bridge?.useFallback == true {
            fallbackView
        } else {
            RichUiSkeletonCard(reduceMotion: reduceMotion)
        }
    }

    private var fallbackView: some View {
        VStack(alignment: .leading, spacing: 8) {
            let trimmed = surface.fallbackMarkdown.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty {
                MarkdownBodyView(
                    parts: MarkdownPart.project(MarkdownBlock.parse(trimmed), previous: []),
                    configuration: configuration,
                    conversationID: conversationID
                )
            } else {
                Text(verbatim: AppLocalization.string("rich_ui_app_unavailable", locale: locale))
                    .font(.footnote)
                    .foregroundStyle(theme.secondary)
            }
            Button {
                Task { await bridge?.load(force: true) }
            } label: {
                Text(verbatim: AppLocalization.string("rich_ui_retry", locale: locale))
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(theme.action)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("chat-mcp-app-retry-\(surface.id)")
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12)
        .background(theme.grouped, in: .rect(cornerRadius: theme.corner(MobileDesignTokens.radiusMd)))
        .accessibilityIdentifier("chat-mcp-app-fallback-\(surface.id)")
    }

    private var expandedSheet: some View {
        VStack(spacing: 0) {
            MobileSheetHeader(
                title: effectiveTitle,
                closeID: "chat-mcp-app-sheet-close-\(surface.id)",
                onClose: { isExpandedSheetPresented = false }
            )
            panelContent(expanded: true)
                .padding(.horizontal, MobileDesignTokens.sheetPaddingX)
                .padding(.vertical, 12)
        }
        .background(theme.panel)
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        .presentationCornerRadius(theme.corner(MobileDesignTokens.radiusLg))
        .presentationBackground(theme.panel)
    }

    private func approvalMessage(for notice: ChatMcpAppApprovalNotice) -> String {
        let formatKey = notice.destructiveHint
            ? "rich_ui_approval_message_destructive"
            : "rich_ui_approval_message_standard"
        let format = AppLocalization.string(formatKey, locale: locale)
        return String(format: format, locale: locale, notice.toolName)
    }
}

private struct ChatMcpAppWebView: UIViewRepresentable {
    let html: String
    let isDark: Bool
    let bridge: ChatMcpAppBridge
    let isInteractiveScrollingEnabled: Bool

    func makeCoordinator() -> Coordinator {
        Coordinator(bridge: bridge)
    }

    func makeUIView(context: Context) -> WKWebView {
        let controller = WKUserContentController()
        let userScript = WKUserScript(
            source: ChatMcpAppBridgeLogic.injectionScript(isDark: isDark),
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        )
        controller.addUserScript(userScript)
        controller.add(WeakMcpAppScriptMessageHandler(delegate: context.coordinator), name: ChatMcpAppBridgeLogic.handlerName)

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
        bridge.attachWebView(webView)
        context.coordinator.lastHTML = html
        webView.loadHTMLString(html, baseURL: nil)
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        bridge.attachWebView(webView)
        webView.scrollView.isScrollEnabled = isInteractiveScrollingEnabled
        if context.coordinator.lastHTML != html {
            context.coordinator.lastHTML = html
            webView.loadHTMLString(html, baseURL: nil)
        }
    }

    static func dismantleUIView(_ webView: WKWebView, coordinator: Coordinator) {
        webView.configuration.userContentController.removeScriptMessageHandler(forName: ChatMcpAppBridgeLogic.handlerName)
        webView.configuration.userContentController.removeAllUserScripts()
        webView.navigationDelegate = nil
        webView.uiDelegate = nil
        webView.stopLoading()
        coordinator.bridge.detachWebView(webView)
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
        let bridge: ChatMcpAppBridge
        var lastHTML = ""

        init(bridge: ChatMcpAppBridge) {
            self.bridge = bridge
        }

        func userContentController(_: WKUserContentController, didReceive message: WKScriptMessage) {
            bridge.handleScriptMessage(message.body, from: message.webView)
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

        func webView(_: WKWebView, didFailProvisionalNavigation _: WKNavigation!, withError _: Error) {
            bridge.markRenderFailure()
        }

        func webView(_: WKWebView, didFail _: WKNavigation!, withError _: Error) {
            bridge.markRenderFailure()
        }

        func webViewWebContentProcessDidTerminate(_: WKWebView) {
            bridge.markRenderFailure()
        }
    }
}

private final class WeakMcpAppScriptMessageHandler: NSObject, WKScriptMessageHandler {
    weak var delegate: (any WKScriptMessageHandler)?

    init(delegate: any WKScriptMessageHandler) {
        self.delegate = delegate
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        delegate?.userContentController(userContentController, didReceive: message)
    }
}
