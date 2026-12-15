import Foundation
import SwiftUI
import UIKit
import WebKit

enum BrowserWebBridgeEvent: Sendable {
    case ready
    case signal(Data)
    case playing
    case mediaState(String)
    case presented
    case health
    case failed
    case videoSize(width: Int, height: Int)
    case quality(String)
    case dataChannelOpen
    case dataChannelClose
    case dataChannelMessage(Data)
    case processTerminated
}

@MainActor
final class BrowserLiveWebBridge: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
    private(set) var retainedWebView: WKWebView?
    private(set) var isReady = false
    private var pendingMessages: [String] = []
    var onEvent: ((BrowserWebBridgeEvent) -> Void)?
    var acceptsTouches = false {
        didSet { retainedWebView?.isUserInteractionEnabled = acceptsTouches }
    }

    /// Returns the single live `WKWebView` for the active browser session, creating and loading
    /// `BrowserLive/managed-browser-rtc.html` once so Mini PiP <-> Full Watch <-> Takeover
    /// transitions reparent the same live H.264 WebRTC connection with zero teardown.
    func ensureWebView() -> WKWebView {
        if let existing = retainedWebView {
            return existing
        }

        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.allowsInlineMediaPlayback = true
        configuration.mediaTypesRequiringUserActionForPlayback = []
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        configuration.userContentController.add(
            WeakBrowserScriptMessageHandler(delegate: self),
            name: "xopcBrowserLive"
        )

        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.translatesAutoresizingMaskIntoConstraints = false
        webView.isUserInteractionEnabled = acceptsTouches
        webView.isOpaque = true
        let surfaceColor = UIColor(red: 11.0 / 255.0, green: 13.0 / 255.0, blue: 16.0 / 255.0, alpha: 1.0)
        webView.backgroundColor = surfaceColor
        webView.scrollView.backgroundColor = surfaceColor
        webView.scrollView.isScrollEnabled = false
        webView.scrollView.bounces = false
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.navigationDelegate = self

        retainedWebView = webView
        isReady = false
        loadPlayer(into: webView)
        return webView
    }

    func tearDown() {
        pendingMessages.removeAll()
        if isReady, let webView = retainedWebView {
            dispatchRawJSON("{\"type\":\"stop\"}", on: webView)
        }
        if let webView = retainedWebView {
            webView.configuration.userContentController.removeScriptMessageHandler(forName: "xopcBrowserLive")
            webView.navigationDelegate = nil
            webView.stopLoading()
            webView.removeFromSuperview()
        }
        retainedWebView = nil
        isReady = false
    }

    func sendRawJSON(_ rawJSON: String) {
        guard isReady, let webView = retainedWebView else {
            if pendingMessages.count < 64 {
                pendingMessages.append(rawJSON)
            }
            return
        }
        dispatchRawJSON(rawJSON, on: webView)
    }

    func sendPrivacy(active: Bool) {
        sendRawJSON("{\"type\":\"privacy\",\"active\":\(active ? "true" : "false")}")
    }

    func sendStop() {
        pendingMessages.removeAll()
        if isReady, let webView = retainedWebView {
            dispatchRawJSON("{\"type\":\"stop\"}", on: webView)
        }
    }

    func sendDataChannelPayload(_ payloadData: Data) {
        guard let payloadString = String(data: payloadData, encoding: .utf8) else { return }
        sendRawJSON("{\"type\":\"dc_send\",\"payload\":\(payloadString)}")
    }

    private func markReady() {
        isReady = true
        guard let webView = retainedWebView else { return }
        let queued = pendingMessages
        pendingMessages.removeAll()
        for raw in queued {
            dispatchRawJSON(raw, on: webView)
        }
        onEvent?(.ready)
    }

    private func dispatchRawJSON(_ rawJSON: String, on webView: WKWebView) {
        let escaped = Self.jsStringLiteral(rawJSON)
        webView.evaluateJavaScript("window.__xopcReceive(\(escaped))", completionHandler: nil)
    }

    private func loadPlayer(into webView: WKWebView) {
        guard let resourceURL = Bundle.main.resourceURL else { return }
        let folder = resourceURL.appendingPathComponent("BrowserLive", isDirectory: true)
        let htmlURL = folder.appendingPathComponent("managed-browser-rtc.html", isDirectory: false)
        guard FileManager.default.fileExists(atPath: htmlURL.path) else { return }
        webView.loadFileURL(htmlURL, allowingReadAccessTo: folder)
    }

    static func jsStringLiteral(_ value: String) -> String {
        guard let data = try? JSONEncoder().encode(value),
              let encoded = String(data: data, encoding: .utf8)
        else {
            return "\"\""
        }
        return encoded
            .replacingOccurrences(of: "\u{2028}", with: "\\u2028")
            .replacingOccurrences(of: "\u{2029}", with: "\\u2029")
    }

    // swiftlint:disable:next cyclomatic_complexity
    func handleJSMessageString(_ raw: String) {
        guard raw.utf8.count <= 256 * 1024,
              let data = raw.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let type = object["type"] as? String
        else {
            return
        }
        switch type {
        case "ready":
            markReady()
        case "media_state":
            if let state = object["state"] as? String { onEvent?(.mediaState(state)) }
        case "playing":
            onEvent?(.playing)
        case "presented":
            onEvent?(.presented)
        case "health":
            onEvent?(.health)
        case "failed":
            onEvent?(.failed)
        case "video_size":
            if let size = Self.parseVideoSize(from: object) {
                onEvent?(.videoSize(width: size.width, height: size.height))
            }
        case "quality":
            if let quality = object["quality"] as? String {
                onEvent?(.quality(quality))
            }
        case "dc_open":
            onEvent?(.dataChannelOpen)
        case "dc_close":
            onEvent?(.dataChannelClose)
        case "signal":
            if let signal = object["signal"],
               JSONSerialization.isValidJSONObject(signal),
               let signalData = try? JSONSerialization.data(withJSONObject: signal, options: [])
            {
                onEvent?(.signal(signalData))
            }
        case "dc_message":
            if let payload = object["payload"],
               JSONSerialization.isValidJSONObject(payload),
               let payloadData = try? JSONSerialization.data(withJSONObject: payload, options: [])
            {
                onEvent?(.dataChannelMessage(payloadData))
            }
        default:
            break
        }
    }

    private static func parseVideoSize(from object: [String: Any]) -> (width: Int, height: Int)? {
        if let width = object["width"] as? Int, let height = object["height"] as? Int, width > 0, height > 0 {
            return (width, height)
        }
        if let width = object["width"] as? Double, let height = object["height"] as? Double,
           width.isFinite, height.isFinite, width > 0, height > 0,
           width <= Double(Int32.max), height <= Double(Int32.max)
        {
            return (Int(width), Int(height))
        }
        return nil
    }

    // MARK: - WKScriptMessageHandler & WKNavigationDelegate

    func userContentController(_: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "xopcBrowserLive", message.frameInfo.isMainFrame,
              let retainedWebView, message.webView === retainedWebView,
              let raw = message.body as? String else { return }
        handleJSMessageString(raw)
    }

    func webView(
        _: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void
    ) {
        guard let resourceURL = Bundle.main.resourceURL else {
            decisionHandler(.cancel)
            return
        }
        let expected = resourceURL
            .appendingPathComponent("BrowserLive/managed-browser-rtc.html", isDirectory: false)
            .standardizedFileURL
        decisionHandler(navigationAction.request.url?.standardizedFileURL == expected ? .allow : .cancel)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard webView === retainedWebView else { return }
        isReady = false
        onEvent?(.processTerminated)
    }
}

/// Zero-interaction H.264 WebRTC WKWebView host container. All touch/pinch/drag gestures are handled natively in SwiftUI.
struct BrowserLiveWebView: UIViewRepresentable {
    let bridge: BrowserLiveWebBridge
    var allowsTouches = false

    func makeUIView(context _: Context) -> BrowserWebViewContainer {
        let container = BrowserWebViewContainer()
        container.isUserInteractionEnabled = allowsTouches
        container.attach(bridge.ensureWebView())
        return container
    }

    func updateUIView(_ container: BrowserWebViewContainer, context _: Context) {
        container.isUserInteractionEnabled = allowsTouches
        container.attach(bridge.ensureWebView())
    }

    static func dismantleUIView(_ container: BrowserWebViewContainer, coordinator _: ()) {
        container.detachIfOwned()
    }
}

final class BrowserWebViewContainer: UIView {
    private weak var hostedWebView: WKWebView?

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        backgroundColor = UIColor(red: 11.0 / 255.0, green: 13.0 / 255.0, blue: 16.0 / 255.0, alpha: 1.0)
    }

    @available(*, unavailable)
    required init?(coder _: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func attach(_ webView: WKWebView) {
        hostedWebView = webView
        guard webView.superview !== self else { return }
        webView.removeFromSuperview()
        addSubview(webView)
        NSLayoutConstraint.activate([
            webView.leadingAnchor.constraint(equalTo: leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: trailingAnchor),
            webView.topAnchor.constraint(equalTo: topAnchor),
            webView.bottomAnchor.constraint(equalTo: bottomAnchor)
        ])
    }

    func detachIfOwned() {
        if let hostedWebView, hostedWebView.superview === self {
            hostedWebView.removeFromSuperview()
        }
        hostedWebView = nil
    }
}

private final class WeakBrowserScriptMessageHandler: NSObject, WKScriptMessageHandler {
    weak var delegate: WKScriptMessageHandler?

    init(delegate: WKScriptMessageHandler) {
        self.delegate = delegate
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        delegate?.userContentController(userContentController, didReceive: message)
    }
}
