import CoreGraphics
import Foundation
import Testing
@testable import XopcMobile

struct BrowserCoordinateMapperTests {
    @Test func coordinateMapperIdentityAtOneXZoom() throws {
        let container = CGSize(width: 400, height: 800)
        let content = CGSize(width: 400, height: 800)

        let center = try #require(BrowserCoordinateMapper.normalizedPoint(
            viewPoint: CGPoint(x: 200, y: 400),
            containerSize: container,
            contentSize: content,
            zoomScale: 1.0,
            panOffset: .zero
        ))
        #expect(abs(center.x - 0.5) < 0.0001)
        #expect(abs(center.y - 0.5) < 0.0001)

        let topLeft = try #require(BrowserCoordinateMapper.normalizedPoint(
            viewPoint: CGPoint(x: 0, y: 0),
            containerSize: container,
            contentSize: content
        ))
        #expect(abs(topLeft.x) < 0.0001)
        #expect(abs(topLeft.y) < 0.0001)

        let bottomRight = try #require(BrowserCoordinateMapper.normalizedPoint(
            viewPoint: CGPoint(x: 400, y: 800),
            containerSize: container,
            contentSize: content
        ))
        #expect(abs(bottomRight.x - 1.0) < 0.0001)
        #expect(abs(bottomRight.y - 1.0) < 0.0001)
    }

    @Test func coordinateMapperHandlesLandscapeLetterboxingInPortraitContainer() throws {
        // 16:9 desktop viewport (1280x720) inside a 360x800 portrait screen:
        // scale = min(360/1280, 800/720) = 0.28125 -> fitted size = 360 x 202.5
        // vertical letterbox bar top/bottom = (800 - 202.5) / 2 = 298.75
        let container = CGSize(width: 360, height: 800)
        let content = CGSize(width: 1280, height: 720)
        let fitted = BrowserCoordinateMapper.fittedRect(containerSize: container, contentSize: content)

        #expect(abs(fitted.width - 360.0) < 0.01)
        #expect(abs(fitted.height - 202.5) < 0.01)
        #expect(abs(fitted.minY - 298.75) < 0.01)

        // Tap in top letterbox bar returns nil when unclamped, clamps to y = 0 when clamped.
        let topBarUnclamped = BrowserCoordinateMapper.normalizedPoint(
            viewPoint: CGPoint(x: 180, y: 100),
            containerSize: container,
            contentSize: content,
            clamped: false
        )
        #expect(topBarUnclamped == nil)

        let topBarClamped = try #require(BrowserCoordinateMapper.normalizedPoint(
            viewPoint: CGPoint(x: 180, y: 100),
            containerSize: container,
            contentSize: content,
            clamped: true
        ))
        #expect(abs(topBarClamped.x - 0.5) < 0.001)
        #expect(abs(topBarClamped.y - 0.0) < 0.001)

        // Tap at bottom-right corner of fitted video maps to (1, 1).
        let videoBottomRight = try #require(BrowserCoordinateMapper.normalizedPoint(
            viewPoint: CGPoint(x: 360, y: 298.75 + 202.5),
            containerSize: container,
            contentSize: content
        ))
        #expect(abs(videoBottomRight.x - 1.0) < 0.001)
        #expect(abs(videoBottomRight.y - 1.0) < 0.001)
    }

    @Test func coordinateMapperHandlesPortraitLetterboxingInWiderContainer() throws {
        // 390x844 mobile viewport inside 800x844 iPad/landscape container:
        // fitted width = 390, height = 844, horizontal margin = (800 - 390) / 2 = 205
        let container = CGSize(width: 800, height: 844)
        let content = CGSize(width: 390, height: 844)
        let fitted = BrowserCoordinateMapper.fittedRect(containerSize: container, contentSize: content)

        #expect(abs(fitted.minX - 205.0) < 0.01)
        #expect(abs(fitted.width - 390.0) < 0.01)

        // Left letterbox margin returns nil when unclamped.
        #expect(BrowserCoordinateMapper.normalizedPoint(
            viewPoint: CGPoint(x: 100, y: 422),
            containerSize: container,
            contentSize: content,
            clamped: false
        ) == nil)

        // Left edge of fitted portrait video maps to x = 0, y = 0.5.
        let leftEdge = try #require(BrowserCoordinateMapper.normalizedPoint(
            viewPoint: CGPoint(x: 205, y: 422),
            containerSize: container,
            contentSize: content
        ))
        #expect(abs(leftEdge.x - 0.0) < 0.001)
        #expect(abs(leftEdge.y - 0.5) < 0.001)
    }

    @Test func coordinateMapperInvertsZoomAndPanRoundTrip() throws {
        let container = CGSize(width: 390, height: 700)
        let content = CGSize(width: 1280, height: 720)
        let zoom: CGFloat = 2.5
        let pan = CGSize(width: 85, height: -42)

        let samples: [CGPoint] = [
            CGPoint(x: 0.12, y: 0.18),
            CGPoint(x: 0.5, y: 0.5),
            CGPoint(x: 0.87, y: 0.74),
            CGPoint(x: 0.0, y: 1.0),
            CGPoint(x: 1.0, y: 0.0)
        ]

        for expected in samples {
            let screenPoint = BrowserCoordinateMapper.viewPoint(
                normalizedPoint: expected,
                containerSize: container,
                contentSize: content,
                zoomScale: zoom,
                panOffset: pan
            )
            let recovered = try #require(BrowserCoordinateMapper.normalizedPoint(
                viewPoint: screenPoint,
                containerSize: container,
                contentSize: content,
                zoomScale: zoom,
                panOffset: pan
            ))
            #expect(abs(recovered.x - expected.x) < 0.0001)
            #expect(abs(recovered.y - expected.y) < 0.0001)
        }
    }

    @Test func coordinateMapperClampsPanOffsetsByZoomBounds() {
        let container = CGSize(width: 400, height: 800)
        let content = CGSize(width: 400, height: 800)

        // At 1x zoom, pan must clamp to zero.
        let atOneX = BrowserCoordinateMapper.clampedPanOffset(
            CGSize(width: 120, height: -90),
            containerSize: container,
            contentSize: content,
            zoomScale: 1.0
        )
        #expect(atOneX == .zero)

        // At 2x zoom on matching container/content, max pan is (200, 400).
        let atTwoX = BrowserCoordinateMapper.clampedPanOffset(
            CGSize(width: 500, height: -600),
            containerSize: container,
            contentSize: content,
            zoomScale: 2.0
        )
        #expect(abs(atTwoX.width - 200.0) < 0.01)
        #expect(abs(atTwoX.height - -400.0) < 0.01)
    }
}

struct BrowserLiveTests {
    @Test func takeoverAcceptsNeutralBroadcastButNotAReleasedOrReplacedLease() {
        let owner = BrowserPreviewStatus(available: true, status: .human, browserSessionId: "a", ownControl: true, controlEpoch: 4)
        let neutral = owner.updatingOwnControl(ownControl: false, privacyPaused: true, focus: nil)
        #expect(neutral.acceptsTakeover(owner, sessionID: "a"))
        #expect(!neutral.acceptsTakeover(neutral, sessionID: "a"))
        #expect(!neutral.acceptsTakeover(owner, sessionID: "b"))
        let released = BrowserPreviewStatus(available: true, status: .needsUser, browserSessionId: "a", controlEpoch: 4)
        #expect(!released.acceptsTakeover(owner, sessionID: "a"))
        let newer = BrowserPreviewStatus(available: true, status: .human, browserSessionId: "a", controlEpoch: 5)
        #expect(!newer.acceptsTakeover(owner, sessionID: "a"))
    }

    @Test func vaultRequiresAnActivePrivateLease() throws {
        let raw = #"{"available":true,"mode":"managed","ownControl":true,"controlEpoch":4,"vaultOrigin":"https://example.test"}"#
        let status = try JSONDecoder().decode(BrowserPreviewStatus.self, from: Data(raw.utf8))
        let lease = try #require(BrowserVaultLease(status: status, conversationID: "qa", clientID: "phone"))
        #expect(lease.epoch == 4)
        #expect(lease.origin == "https://example.test")
        let lost = status.updatingOwnControl(ownControl: false, privacyPaused: true, focus: nil)
        #expect(BrowserVaultLease(status: lost, conversationID: "qa", clientID: "phone") == nil)
    }

    @Test func decodesAssistanceVaultAvailabilityAndFormHints() throws {
        let raw = """
        {
          "available": true,
          "mode": "extension",
          "status": "needs_user",
          "assistanceId": "wait-12306",
          "assistanceCategory": "login",
          "assistanceVaultAvailable": true,
          "assistanceFormHints": {
            "hasPasswordInput": true,
            "hasOtpInput": false,
            "hasQrLoginCue": true
          },
          "url": "https://kyfw.12306.cn/otn/leftTicket/init"
        }
        """
        let status = try JSONDecoder().decode(BrowserPreviewStatus.self, from: Data(raw.utf8))
        #expect(status.assistanceVaultAvailable == true)
        #expect(status.assistanceFormHints?.hasPasswordInput == true)
        #expect(status.assistanceFormHints?.hasOtpInput == false)
        #expect(status.assistanceFormHints?.hasQrLoginCue == true)
    }

    @Test func browserOutcomeStaysWithItsOriginalTurnAfterAnotherMessage() throws {
        let status = try JSONDecoder().decode(
            BrowserPreviewStatus.self,
            from: Data(#"{"available":false,"outcome":"completed","runId":"browser-run"}"#.utf8)
        )
        let prompt = TimelineMessage(id: "prompt", role: "user", text: "Read the fixture page", isPending: false, turnId: "browser-run")
        let reply = TimelineMessage(id: "reply", role: "assistant", text: "Done", isPending: false, turnId: "browser-run")
        let followUp = TimelineMessage(id: "follow-up", role: "user", text: "Summarize this", isPending: true, turnId: "new-run")
        #expect(AssistantState.browserActivityMessageID(in: [prompt, reply, followUp], runID: status.runId) == reply.scrollID)
        #expect(AssistantState.browserActivityMessageID(in: [prompt, followUp], runID: status.runId) == prompt.scrollID)
        #expect(AssistantState.browserActivityMessageID(in: [followUp], runID: status.runId) == nil)
    }

    private static let managedStatusJSON = """
    {
      "available": true,
      "mode": "managed",
      "interactive": true,
      "webrtcAvailable": true,
      "status": "needs_user",
      "browserSessionId": "session-abc",
      "assistanceId": "wait-123",
      "reason": "Complete 2FA login",
      "url": "https://accounts.example.com/verify",
      "title": "Sign In - Example",
      "viewport": {
        "width": 390,
        "height": 844,
        "dpr": 2,
        "preset": "mobile",
        "isMobile": true,
        "hasTouch": true
      },
      "ownControl": true,
      "controlOwner": "iPhone 17 Pro",
      "controlEpoch": 4,
      "privacyPaused": false,
      "focus": {
        "editable": true,
        "inputType": "password",
        "autocomplete": "one-time-code",
        "rect": {
          "x": 0.1,
          "y": 0.42,
          "width": 0.8,
          "height": 0.06
        }
      }
    }
    """

    @Test func decodesFullManagedBrowserPreviewStatusAndRemoteFocusInfo() throws {
        let status = try JSONDecoder().decode(BrowserPreviewStatus.self, from: Data(Self.managedStatusJSON.utf8))

        #expect(status.available)
        #expect(status.mode == .managed)
        #expect(status.isInteractive)
        #expect(status.isWebRtcAvailable)
        #expect(status.resolvedStatus == .needsUser)
        #expect(status.assistanceId == "wait-123")
        #expect(status.reason == "Complete 2FA login")
        #expect(status.isHTTPS)
        #expect(status.displayDomain == "accounts.example.com")
        #expect(status.resolvedPreset == .mobile)
        #expect(status.viewport?.width == 390)
        #expect(status.viewport?.height == 844)
        #expect(status.isOwnControl)
        #expect(status.controlEpoch == 4)
        #expect(!status.isPrivacyPaused)

        let focus = try #require(status.focus)
        #expect(focus.editable)
        #expect(focus.inputType == "password")
        #expect(focus.autocomplete == "one-time-code")
        #expect(focus.isPasswordField)
        #expect(focus.rect?.x == 0.1)
        #expect(focus.rect?.y == 0.42)
        #expect(focus.rect?.width == 0.8)
        #expect(focus.rect?.height == 0.06)
    }

    @Test func decodesUnavailableAndExtensionBrowserPreviewStatus() throws {
        let unavailable = try JSONDecoder().decode(
            BrowserPreviewStatus.self,
            from: Data(#"{"available":false}"#.utf8)
        )
        #expect(!unavailable.available)
        #expect(!unavailable.isManaged)
        #expect(unavailable.resolvedStatus == .ended)

        let ext = try JSONDecoder().decode(
            BrowserPreviewStatus.self,
            from: Data(#"{"available":true,"mode":"extension"}"#.utf8)
        )
        #expect(ext.available)
        #expect(ext.mode == .extension)
        #expect(!ext.isInteractive)
        #expect(ext.resolvedStatus == .running)
    }

    @Test func decodesBrowserLiveUpdatedAndPreviewSignalingFrames() throws {
        let liveFrame = """
        {
          "protocolVersion": 2,
          "kind": "realtime.event",
          "payload": {
            "topic": "sessions",
            "seq": 12,
            "event": "browser.live.updated",
            "data": {
              "conversationId": "conv-live-1",
              "available": true,
              "mode": "managed",
              "interactive": true,
              "webrtcAvailable": true,
              "status": "needs_user",
              "url": "https://shop.example.org/checkout",
              "title": "Checkout",
              "viewport": { "width": 1280, "height": 720, "preset": "desktop" },
              "ownControl": false,
              "controlEpoch": 2,
              "privacyPaused": false
            }
          }
        }
        """
        let liveEvent = try #require(BrowserLiveUpdatedEvent.decode(fromFrameData: Data(liveFrame.utf8)))
        #expect(liveEvent.conversationId == "conv-live-1")
        #expect(liveEvent.status.resolvedStatus == .needsUser)
        #expect(liveEvent.status.resolvedPreset == .desktop)
        #expect(liveEvent.status.displayDomain == "shop.example.org")

        let previewFrame = """
        {
          "protocolVersion": 2,
          "kind": "browser.preview",
          "payload": {
            "type": "accepted",
            "requestId": "req-1",
            "mode": "managed",
            "dataChannel": true,
            "ice": { "iceServers": [], "iceTransportPolicy": "all" }
          }
        }
        """
        let preview = try #require(BrowserPreviewFrameMessage.decode(fromFrameData: Data(previewFrame.utf8)))
        #expect(preview.type == "accepted")
        #expect(preview.requestId == "req-1")
        #expect(preview.mode == "managed")
        #expect(preview.dataChannel == true)
        #expect(preview.rawPayloadJSON.contains("iceTransportPolicy"))
    }

    @Test func encodesBrowserInteractiveEventsMatchingGatewaySchema() throws {
        let pointerData = try JSONEncoder().encode(
            BrowserInteractiveEvent.pointer(phase: .click, x: 0.42, y: 0.73, button: .left, inputMode: .touch)
        )
        let pointerObject = try #require(try JSONSerialization.jsonObject(with: pointerData) as? [String: Any])
        #expect(pointerObject["kind"] as? String == "pointer")
        #expect(pointerObject["phase"] as? String == "click")
        #expect(pointerObject["x"] as? Double == 0.42)
        #expect(pointerObject["y"] as? Double == 0.73)
        #expect(pointerObject["button"] as? String == "left")
        #expect(pointerObject["inputMode"] as? String == "touch")

        let wheelData = try JSONEncoder().encode(
            BrowserInteractiveEvent.wheel(x: 0.5, y: 0.5, deltaX: 0, deltaY: 240)
        )
        let wheelObject = try #require(try JSONSerialization.jsonObject(with: wheelData) as? [String: Any])
        #expect(wheelObject["kind"] as? String == "wheel")
        #expect(wheelObject["deltaY"] as? Double == 240)

        let navData = try JSONEncoder().encode(BrowserInteractiveEvent.navigate(.reload))
        let navObject = try #require(try JSONSerialization.jsonObject(with: navData) as? [String: Any])
        #expect(navObject["kind"] as? String == "navigate")
        #expect(navObject["action"] as? String == "reload")
    }

    @Test @MainActor func browserTakeoverPushTargetOpensConversation() {
        let state = AppState()
        let target = MobilePushTarget(kind: "browser_takeover", conversationId: "conv-takeover-42")
        #expect(target.isBrowserTakeover)

        state.openPushTarget(target, assistantConversationID: "ada-conv-1")
        #expect(state.selectedTab == .conversations)
        #expect(state.activeSessionConversation?.id == "conv-takeover-42")
    }

    @Test @MainActor func gatewayBrowserWaitPushRefreshesOriginalChat() throws {
        let data = Data(#"{"kind":"chat","conversationId":"conv-takeover-42","browserWaitId":"wait-1"}"#.utf8)
        let target = try JSONDecoder().decode(MobilePushTarget.self, from: data)
        #expect(target.isBrowserTakeover)
        #expect(!MobilePushTarget(kind: "chat", conversationId: "conv-takeover-42").isBrowserTakeover)
        let state = AppState()
        state.openPushTarget(target, assistantConversationID: nil)
        #expect(state.activeSessionConversation?.id == "conv-takeover-42")
    }

    @Test @MainActor func bridgeIgnoresMalformedSignalAndNonFiniteVideoSizeWithoutCrashing() {
        let bridge = BrowserLiveWebBridge()
        var received: [BrowserWebBridgeEvent] = []
        bridge.onEvent = { received.append($0) }

        bridge.handleJSMessageString(#"{"type":"signal","signal":"primitive-not-object"}"#)
        bridge.handleJSMessageString(#"{"type":"dc_message","payload":12345}"#)
        bridge.handleJSMessageString(#"{"type":"video_size","width":1e300,"height":1e300}"#)
        bridge.handleJSMessageString(#"{"type":"video_size","width":1280.0,"height":720.0}"#)

        #expect(received.count == 1)
        if case let .videoSize(width, height) = received.first {
            #expect(width == 1280)
            #expect(height == 720)
        } else {
            Issue.record("Expected single valid videoSize event")
        }
    }
}

struct BrowserPreviewStatusTests {
    @Test func decodesExtendedBrowserPreviewStatusFieldsAndUnknownCategory() throws {
        let json = """
        {
          "available": true,
          "mode": "managed",
          "status": "needs_user",
          "browserSessionId": "sess-9",
          "assistanceId": "wait-9",
          "assistanceCategory": "login",
          "assistanceStatus": "open",
          "approvalPending": true,
          "takeoverPending": false,
          "sourceDevice": "MacBook Pro",
          "driver": "playwright",
          "stopped": false,
          "hasThumbnail": true
        }
        """
        let status = try JSONDecoder().decode(BrowserPreviewStatus.self, from: Data(json.utf8))
        #expect(status.assistanceCategory == .login)
        #expect(status.assistanceStatus == "open")
        #expect(status.approvalPending == true)
        #expect(status.isApprovalPending)
        #expect(status.takeoverPending == false)
        #expect(!status.isTakeoverPending)
        #expect(status.sourceDevice == "MacBook Pro")
        #expect(status.driver == "playwright")
        #expect(status.stopped == false)
        #expect(!status.isStopped)
        #expect(status.hasThumbnail == true)

        let futureCategoryJSON = #"{"available":true,"mode":"managed","assistanceCategory":"future_custom_kind"}"#
        let futureStatus = try JSONDecoder().decode(BrowserPreviewStatus.self, from: Data(futureCategoryJSON.utf8))
        #expect(futureStatus.assistanceCategory == .other)
    }

    @Test func detectsSensitiveFinancialOrigins() {
        #expect(BrowserVaultSecurity.isSensitiveFinancialOrigin("https://auth.alipay.com"))
        #expect(BrowserVaultSecurity.isSensitiveFinancialOrigin("https://ebank.xinghe.cn"))
        #expect(BrowserVaultSecurity.isSensitiveFinancialOrigin("https://dashboard.stripe.com"))
        #expect(BrowserVaultSecurity.isSensitiveFinancialOrigin("https://pay.vendor.example"))
        #expect(!BrowserVaultSecurity.isSensitiveFinancialOrigin("https://drive.beichen.cn"))
        #expect(!BrowserVaultSecurity.isSensitiveFinancialOrigin("https://github.com"))
    }
}
