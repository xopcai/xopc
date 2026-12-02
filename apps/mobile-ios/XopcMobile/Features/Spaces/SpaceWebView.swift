import SwiftUI
import WebKit

struct SpaceWebView: UIViewRepresentable {
    let entryURL: URL
    let accountScope: String
    let bridge: SpaceNativeBridge
    let tabBarInset: CGFloat
    let safeAreaTop: CGFloat
    let safeAreaBottom: CGFloat
    let isDarkMode: Bool
    let reloadToken: Int

    func makeCoordinator() -> Coordinator {
        Coordinator(bridge: bridge, schemeHandler: SpaceURLSchemeHandler(scope: accountScope))
    }

    func makeUIView(context: Context) -> WKWebView {
        let controller = WKUserContentController()
        let userScript = WKUserScript(
            source: SpaceNativeBridge.injectionScriptSource,
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        )
        controller.addUserScript(userScript)
        controller.add(bridge, name: SpaceNativeBridge.handlerName)

        let config = WKWebViewConfiguration()
        config.userContentController = controller
        config.websiteDataStore = .nonPersistent()
        config.allowsInlineMediaPlayback = true
        config.setURLSchemeHandler(context.coordinator.schemeHandler, forURLScheme: SpaceURLSchemeHandler.scheme)

        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.isOpaque = false
        webView.backgroundColor = .clear
        webView.scrollView.backgroundColor = .clear
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        bridge.webView = webView
        context.coordinator.lastLoadedURL = entryURL
        context.coordinator.lastReloadToken = reloadToken
        webView.load(URLRequest(url: entryURL))
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        bridge.webView = webView
        let envChanged = bridge.tabBarInset != tabBarInset
            || bridge.safeAreaTop != safeAreaTop
            || bridge.safeAreaBottom != safeAreaBottom
            || bridge.isDarkMode != isDarkMode
        bridge.tabBarInset = tabBarInset
        bridge.safeAreaTop = safeAreaTop
        bridge.safeAreaBottom = safeAreaBottom
        bridge.isDarkMode = isDarkMode
        if envChanged {
            bridge.pushEnvironmentUpdate()
        }
        if context.coordinator.lastLoadedURL != entryURL || context.coordinator.lastReloadToken != reloadToken {
            context.coordinator.lastLoadedURL = entryURL
            context.coordinator.lastReloadToken = reloadToken
            webView.load(URLRequest(url: entryURL))
        }
    }

    static func dismantleUIView(_ webView: WKWebView, coordinator: Coordinator) {
        webView.configuration.userContentController.removeScriptMessageHandler(forName: SpaceNativeBridge.handlerName)
        coordinator.bridge.webView = nil
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate {
        let bridge: SpaceNativeBridge
        let schemeHandler: SpaceURLSchemeHandler
        var lastLoadedURL: URL?
        var lastReloadToken: Int = 0

        init(bridge: SpaceNativeBridge, schemeHandler: SpaceURLSchemeHandler) {
            self.bridge = bridge
            self.schemeHandler = schemeHandler
        }

        func webView(_: WKWebView, didFinish _: WKNavigation!) {
            bridge.sendInit()
        }

        func webView(
            _: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction,
            decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void
        ) {
            guard let url = navigationAction.request.url else {
                decisionHandler(.cancel)
                return
            }
            if url.scheme == SpaceURLSchemeHandler.scheme || url.scheme == "about" {
                decisionHandler(.allow)
                return
            }
            if navigationAction.navigationType == .linkActivated,
               url.scheme == "https" || url.scheme == "http"
            {
                UIApplication.shared.open(url)
            }
            decisionHandler(.cancel)
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            if let lastLoadedURL {
                webView.load(URLRequest(url: lastLoadedURL))
            }
        }
    }
}
