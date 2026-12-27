// swiftlint:disable file_length
import CoreGraphics
import Foundation

enum BrowserViewportPreset: String, Codable, Equatable, Sendable {
    case mobile
    case desktop

    var toggled: Self {
        self == .mobile ? .desktop : .mobile
    }
}

struct BrowserViewportInfo: Codable, Equatable, Sendable {
    let width: Int
    let height: Int
    let dpr: Double?
    let preset: BrowserViewportPreset?
    let isMobile: Bool?
    let hasTouch: Bool?

    init(
        width: Int,
        height: Int,
        dpr: Double? = nil,
        preset: BrowserViewportPreset? = nil,
        isMobile: Bool? = nil,
        hasTouch: Bool? = nil
    ) {
        self.width = width
        self.height = height
        self.dpr = dpr
        self.preset = preset
        self.isMobile = isMobile
        self.hasTouch = hasTouch
    }

    var resolvedPreset: BrowserViewportPreset {
        if let preset {
            return preset
        }
        if isMobile == true {
            return .mobile
        }
        if height > width, width > 0 {
            return .mobile
        }
        return .desktop
    }

    var size: CGSize {
        if width > 0, height > 0 {
            return CGSize(width: width, height: height)
        }
        return resolvedPreset == .mobile
            ? CGSize(width: 390, height: 844)
            : CGSize(width: 1280, height: 720)
    }

    var aspectRatio: CGFloat {
        let resolved = size
        guard resolved.height > 0 else { return 16.0 / 9.0 }
        return resolved.width / resolved.height
    }
}

struct RemoteFocusRect: Codable, Equatable, Sendable {
    // swiftlint:disable identifier_name
    let x: Double
    let y: Double
    // swiftlint:enable identifier_name
    let width: Double
    let height: Double
}

struct RemoteFocusInfo: Codable, Equatable, Sendable {
    let editable: Bool
    let inputType: String?
    let autocomplete: String?
    let rect: RemoteFocusRect?

    init(
        editable: Bool,
        inputType: String? = nil,
        autocomplete: String? = nil,
        rect: RemoteFocusRect? = nil
    ) {
        self.editable = editable
        self.inputType = inputType
        self.autocomplete = autocomplete
        self.rect = rect
    }

    var isPasswordField: Bool {
        inputType == "password" || autocomplete == "current-password" || autocomplete == "new-password"
    }
}

enum BrowserLiveMode: String, Codable, Equatable, Sendable {
    case managed
    case `extension`
}

enum BrowserLiveRunStatus: String, Codable, Equatable, Sendable {
    case running
    case needsUser = "needs_user"
    case human
    case ended
}

enum BrowserAssistanceCategory: String, Codable, Equatable, Sendable {
    case login
    case form
    case captcha
    case mfa
    case payment
    case confirmation
    case other

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        let raw = try container.decode(String.self)
        self = BrowserAssistanceCategory(rawValue: raw) ?? .other
    }
}

struct BrowserTabSummary: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let title: String
    let url: String
    let active: Bool

    var displayLabel: String {
        if let parsed = URL(string: url), let host = parsed.host, !host.isEmpty {
            return host.replacingOccurrences(of: "^www\\.", with: "", options: .regularExpression)
        }
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? "Browser" : trimmed
    }
}

struct BrowserLoginFormHints: Codable, Equatable, Sendable {
    let hasPasswordInput: Bool
    let hasOtpInput: Bool
    let hasQrLoginCue: Bool
}

struct BrowserPreviewStatus: Codable, Equatable, Sendable {
    let available: Bool
    let mode: BrowserLiveMode?
    let interactive: Bool?
    let webrtcAvailable: Bool?
    let vaultOrigin: String?
    let status: BrowserLiveRunStatus?
    let outcome: String?
    let runId: String?
    let conversationId: String?
    let browserSessionId: String?
    let assistanceId: String?
    let assistanceCategory: BrowserAssistanceCategory?
    let assistanceStatus: String?
    let assistanceVaultAvailable: Bool?
    let assistanceFormHints: BrowserLoginFormHints?
    let approvalPending: Bool?
    let takeoverPending: Bool?
    let sourceDevice: String?
    let driver: String?
    let stopped: Bool?
    let hasThumbnail: Bool?
    let handoffBrowser: String?
    let reason: String?
    let actionLabel: String?
    let url: String?
    let title: String?
    let viewport: BrowserViewportInfo?
    let ownControl: Bool?
    let controlOwner: String?
    let controlEpoch: Int?
    let privacyPaused: Bool?
    let looksResolved: Bool?
    let focus: RemoteFocusInfo?
    let tabs: [BrowserTabSummary]?

    init(
        available: Bool,
        mode: BrowserLiveMode? = nil,
        interactive: Bool? = nil,
        webrtcAvailable: Bool? = nil,
        vaultOrigin: String? = nil,
        status: BrowserLiveRunStatus? = nil,
        outcome: String? = nil,
        runId: String? = nil,
        conversationId: String? = nil,
        browserSessionId: String? = nil,
        assistanceId: String? = nil,
        assistanceCategory: BrowserAssistanceCategory? = nil,
        assistanceStatus: String? = nil,
        assistanceVaultAvailable: Bool? = nil,
        assistanceFormHints: BrowserLoginFormHints? = nil,
        approvalPending: Bool? = nil,
        takeoverPending: Bool? = nil,
        sourceDevice: String? = nil,
        driver: String? = nil,
        stopped: Bool? = nil,
        hasThumbnail: Bool? = nil,
        handoffBrowser: String? = nil,
        reason: String? = nil,
        actionLabel: String? = nil,
        url: String? = nil,
        title: String? = nil,
        viewport: BrowserViewportInfo? = nil,
        ownControl: Bool? = nil,
        controlOwner: String? = nil,
        controlEpoch: Int? = nil,
        privacyPaused: Bool? = nil,
        looksResolved: Bool? = nil,
        focus: RemoteFocusInfo? = nil,
        tabs: [BrowserTabSummary]? = nil
    ) {
        self.available = available
        self.mode = mode
        self.interactive = interactive
        self.webrtcAvailable = webrtcAvailable
        self.vaultOrigin = vaultOrigin
        self.status = status
        self.outcome = outcome
        self.runId = runId
        self.conversationId = conversationId
        self.browserSessionId = browserSessionId
        self.assistanceId = assistanceId
        self.assistanceCategory = assistanceCategory
        self.assistanceStatus = assistanceStatus
        self.assistanceVaultAvailable = assistanceVaultAvailable
        self.assistanceFormHints = assistanceFormHints
        self.approvalPending = approvalPending
        self.takeoverPending = takeoverPending
        self.sourceDevice = sourceDevice
        self.driver = driver
        self.stopped = stopped
        self.hasThumbnail = hasThumbnail
        self.handoffBrowser = handoffBrowser
        self.reason = reason
        self.actionLabel = actionLabel
        self.url = url
        self.title = title
        self.viewport = viewport
        self.ownControl = ownControl
        self.controlOwner = controlOwner
        self.controlEpoch = controlEpoch
        self.privacyPaused = privacyPaused
        self.looksResolved = looksResolved
        self.focus = focus
        self.tabs = tabs
    }

    /// The actor-neutral broadcast for our own takeover can arrive before the HTTP response.
    func acceptsTakeover(_ reply: BrowserPreviewStatus, sessionID: String) -> Bool {
        guard available, resolvedStatus != .ended, browserSessionId == sessionID,
              reply.available, reply.browserSessionId == sessionID, reply.isOwnControl, !reply.isPrivacyPaused,
              let epoch = reply.controlEpoch, epoch > 0 else { return false }
        let current = controlEpoch ?? 0
        return epoch > current || (epoch == current && resolvedStatus == .human)
    }

    var isManaged: Bool {
        mode == .managed
    }

    var isInteractive: Bool {
        interactive == true && isManaged
    }

    var isWebRtcAvailable: Bool {
        if let webrtcAvailable {
            return webrtcAvailable
        }
        return available
    }

    var resolvedStatus: BrowserLiveRunStatus {
        status ?? (available ? .running : .ended)
    }

    var isOwnControl: Bool {
        ownControl == true
    }

    var isPrivacyPaused: Bool {
        privacyPaused == true
    }

    var isStopped: Bool {
        stopped == true || outcome == "stopped"
    }

    var isApprovalPending: Bool {
        approvalPending == true
    }

    var isTakeoverPending: Bool {
        takeoverPending == true
    }

    var isResumingAssistance: Bool {
        assistanceStatus == "queued" || assistanceStatus == "resuming"
    }

    var isChromeExtension: Bool {
        mode == .extension || driver == "extension"
    }

    var canResumeManagedWait: Bool {
        mode == .managed
            && resolvedStatus == .needsUser
            && assistanceId?.isEmpty == false
            && !isStopped
            && !isApprovalPending
            && !isTakeoverPending
            && !isPrivacyPaused
            && !isResumingAssistance
    }

    var canResumeExtensionWait: Bool {
        mode == .extension
            && handoffBrowser != "embedded"
            && resolvedStatus == .needsUser
            && !isStopped
            && !isApprovalPending
            && !isTakeoverPending
            && !isResumingAssistance
    }

    var resolvedPreset: BrowserViewportPreset {
        viewport?.resolvedPreset ?? .desktop
    }

    var isHTTPS: Bool {
        guard let url, let parsed = URL(string: url) else { return false }
        return parsed.scheme?.lowercased() == "https"
    }

    var displayDomain: String {
        if let url, let parsed = URL(string: url), let host = parsed.host, !host.isEmpty {
            return host
        }
        if let title = title?.trimmingCharacters(in: .whitespacesAndNewlines), !title.isEmpty {
            return title
        }
        return url ?? ""
    }

    func updatingOwnControl(
        ownControl: Bool,
        privacyPaused: Bool,
        focus: RemoteFocusInfo?
    ) -> BrowserPreviewStatus {
        BrowserPreviewStatus(
            available: available,
            mode: mode,
            interactive: interactive,
            webrtcAvailable: webrtcAvailable,
            vaultOrigin: ownControl ? vaultOrigin : nil,
            status: status,
            outcome: outcome,
            runId: runId,
            conversationId: conversationId,
            browserSessionId: browserSessionId,
            assistanceId: assistanceId,
            assistanceCategory: assistanceCategory,
            assistanceStatus: assistanceStatus,
            approvalPending: approvalPending,
            takeoverPending: takeoverPending,
            sourceDevice: sourceDevice,
            driver: driver,
            stopped: stopped,
            hasThumbnail: hasThumbnail,
            handoffBrowser: handoffBrowser,
            reason: reason,
            actionLabel: actionLabel,
            url: url,
            title: title,
            viewport: viewport,
            ownControl: ownControl,
            controlOwner: controlOwner,
            controlEpoch: controlEpoch,
            privacyPaused: privacyPaused,
            focus: focus,
            tabs: tabs
        )
    }
}

struct BrowserLiveUpdatedEvent: Equatable, Sendable {
    let conversationId: String
    let status: BrowserPreviewStatus

    static func decode(fromFrameData data: Data) -> BrowserLiveUpdatedEvent? {
        struct Frame: Decodable {
            let kind: String?
            let payload: Payload?
        }

        struct Payload: Decodable {
            let event: String?
            let data: BrowserPreviewStatus?
        }

        guard let frame = try? JSONDecoder().decode(Frame.self, from: data),
              frame.kind == "realtime.event",
              frame.payload?.event == "browser.live.updated",
              let status = frame.payload?.data,
              let conversationId = status.conversationId,
              !conversationId.isEmpty
        else {
            return nil
        }
        return BrowserLiveUpdatedEvent(conversationId: conversationId, status: status)
    }
}

struct BrowserPreviewFrameMessage: Equatable, Sendable {
    let type: String
    let requestId: String?
    let quality: String?
    let snapshotToken: String?
    let reason: String?
    let origin: String?
    let mode: String?
    let dataChannel: Bool?
    let rawPayloadJSON: String

    static func decode(fromFrameData data: Data) -> BrowserPreviewFrameMessage? {
        guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              root["kind"] as? String == "browser.preview",
              let payload = root["payload"] as? [String: Any],
              let type = payload["type"] as? String,
              let payloadData = try? JSONSerialization.data(withJSONObject: payload, options: []),
              let rawJSON = String(data: payloadData, encoding: .utf8)
        else {
            return nil
        }
        return BrowserPreviewFrameMessage(
            type: type,
            requestId: payload["requestId"] as? String,
            quality: payload["quality"] as? String,
            snapshotToken: payload["snapshotToken"] as? String,
            reason: payload["reason"] as? String,
            origin: payload["origin"] as? String,
            mode: payload["mode"] as? String,
            dataChannel: payload["dataChannel"] as? Bool,
            rawPayloadJSON: rawJSON
        )
    }
}

enum BrowserInteractiveEvent: Encodable, Equatable, Sendable {
    enum PointerPhase: String, Encodable, Equatable, Sendable {
        case down
        case move
        // swiftlint:disable:next identifier_name
        case up
        case cancel
        case click
    }

    enum PointerButton: String, Encodable, Equatable, Sendable {
        case left
        case right
        case middle
    }

    enum PointerInputMode: String, Encodable, Equatable, Sendable {
        case touch
        case mouse
    }

    enum NavigateAction: String, Encodable, Equatable, Sendable {
        case back
        case forward
        case reload
    }

    enum TabAction: String, Encodable, Equatable, Sendable {
        case activate
        case close
    }

    // Coordinate labels and coding keys mirror the realtime protocol.
    // swiftlint:disable identifier_name
    case pointer(
        phase: PointerPhase,
        x: Double,
        y: Double,
        button: PointerButton? = nil,
        inputMode: PointerInputMode? = nil,
        clickCount: Int? = nil,
        modifiers: [String]? = nil
    )
    case wheel(x: Double, y: Double, deltaX: Double, deltaY: Double)
    case text(String)
    case key(String, modifiers: [String]? = nil)
    case navigate(NavigateAction)
    case navigateGoto(String)
    case tab(action: TabAction, tabId: String)

    private enum CodingKeys: String, CodingKey {
        case kind, phase, x, y, button, inputMode, clickCount, modifiers, deltaX, deltaY, text, key, action, url, tabId
    }

    // swiftlint:enable identifier_name

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case let .pointer(phase, pointX, pointY, button, inputMode, clickCount, modifiers):
            try container.encode("pointer", forKey: .kind)
            try container.encode(phase, forKey: .phase)
            try container.encode(min(1, max(0, pointX)), forKey: .x)
            try container.encode(min(1, max(0, pointY)), forKey: .y)
            try container.encodeIfPresent(button, forKey: .button)
            try container.encodeIfPresent(inputMode, forKey: .inputMode)
            if let clickCount, clickCount > 1 {
                try container.encode(min(3, clickCount), forKey: .clickCount)
            }
            if let modifiers, !modifiers.isEmpty {
                try container.encode(modifiers, forKey: .modifiers)
            }
        case let .wheel(pointX, pointY, deltaX, deltaY):
            try container.encode("wheel", forKey: .kind)
            try container.encode(min(1, max(0, pointX)), forKey: .x)
            try container.encode(min(1, max(0, pointY)), forKey: .y)
            try container.encode(min(2000, max(-2000, deltaX)), forKey: .deltaX)
            try container.encode(min(2000, max(-2000, deltaY)), forKey: .deltaY)
        case let .text(text):
            try container.encode("text", forKey: .kind)
            try container.encode(String(text.prefix(1024)), forKey: .text)
        case let .key(key, modifiers):
            try container.encode("key", forKey: .kind)
            try container.encode(key, forKey: .key)
            if let modifiers, !modifiers.isEmpty {
                try container.encode(modifiers, forKey: .modifiers)
            }
        case let .navigate(action):
            try container.encode("navigate", forKey: .kind)
            try container.encode(action, forKey: .action)
        case let .navigateGoto(url):
            try container.encode("navigate", forKey: .kind)
            try container.encode("goto", forKey: .action)
            try container.encode(String(url.prefix(2048)), forKey: .url)
        case let .tab(action, tabId):
            try container.encode("tab", forKey: .kind)
            try container.encode(action, forKey: .action)
            try container.encode(tabId, forKey: .tabId)
        }
    }
}
