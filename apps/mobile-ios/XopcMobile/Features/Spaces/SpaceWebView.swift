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
    var findInPage = ""

    private static func spaceIdentity(from url: URL) -> (extensionID: String, releaseID: String) {
        let extensionID = url.host ?? ""
        let releaseID = url.pathComponents.filter { $0 != "/" }.first ?? ""
        return (extensionID, releaseID)
    }

    func makeCoordinator() -> Coordinator {
        let identity = Self.spaceIdentity(from: entryURL)
        return Coordinator(
            bridge: bridge,
            schemeHandler: SpaceURLSchemeHandler(
                scope: accountScope,
                allowedExtensionID: identity.extensionID,
                allowedReleaseID: identity.releaseID
            )
        )
    }

    func makeUIView(context: Context) -> WKWebView {
        let controller = WKUserContentController()
        let userScript = WKUserScript(
            source: SpaceNativeBridge.injectionScriptSource,
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        )
        controller.addUserScript(userScript)
        controller.add(WeakSpaceScriptMessageHandler(delegate: bridge), name: SpaceNativeBridge.handlerName)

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
        context.coordinator.updateFind(findInPage, in: webView)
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
            let identity = Self.spaceIdentity(from: entryURL)
            context.coordinator.schemeHandler.updateAllowedSpace(
                extensionID: identity.extensionID,
                releaseID: identity.releaseID
            )
            context.coordinator.lastLoadedURL = entryURL
            context.coordinator.lastReloadToken = reloadToken
            webView.load(URLRequest(url: entryURL))
        }
    }

    static func dismantleUIView(_ webView: WKWebView, coordinator: Coordinator) {
        coordinator.schemeHandler.cancelAll()
        webView.configuration.userContentController.removeScriptMessageHandler(forName: SpaceNativeBridge.handlerName)
        webView.navigationDelegate = nil
        webView.stopLoading()
        coordinator.bridge.webView = nil
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate {
        let bridge: SpaceNativeBridge
        let schemeHandler: SpaceURLSchemeHandler
        var lastLoadedURL: URL?
        var lastReloadToken: Int = 0
        private var query = ""

        init(bridge: SpaceNativeBridge, schemeHandler: SpaceURLSchemeHandler) {
            self.bridge = bridge
            self.schemeHandler = schemeHandler
        }

        func updateFind(_ value: String, in webView: WKWebView) {
            let normalized = value.trimmingCharacters(in: .whitespacesAndNewlines)
            guard query != normalized else { return }
            query = normalized
            if query.isEmpty {
                webView.evaluateJavaScript("window.getSelection()?.removeAllRanges()")
            } else {
                find(in: webView)
            }
        }

        private func find(in webView: WKWebView) {
            guard !query.isEmpty else { return }
            let configuration = WKFindConfiguration()
            configuration.caseSensitive = false
            webView.find(query, configuration: configuration) { _ in }
        }

        func webView(_ webView: WKWebView, didFinish _: WKNavigation!) {
            bridge.sendInit()
            find(in: webView)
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
            if schemeHandler.isAllowedSpaceURL(url) || url.scheme == "about" {
                decisionHandler(.allow)
                return
            }
            if url.scheme == SpaceURLSchemeHandler.scheme {
                decisionHandler(.cancel)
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

private final class WeakSpaceScriptMessageHandler: NSObject, WKScriptMessageHandler {
    weak var delegate: WKScriptMessageHandler?

    init(delegate: WKScriptMessageHandler) {
        self.delegate = delegate
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        delegate?.userContentController(userContentController, didReceive: message)
    }
}
