import Foundation
import Testing
@testable import XopcMobile

struct ChatStarterDeckTests {
    @Test func decodesFullStartersEnvelopeResponse() throws {
        let envelope = try JSONDecoder().decode(
            GatewayEnvelope<MobileChatStartersResponse>.self,
            from: Data(Self.fullResponseJSON.utf8)
        )
        #expect(envelope.isSuccessful)
        let payload = try #require(envelope.payload)
        #expect(payload.greeting.callName == "Michael")
        #expect(payload.greeting.timezone == "Asia/Shanghai")
        #expect(payload.scope.kind == "project")
        #expect(payload.scope.projectId == "proj-xopc")
        #expect(payload.scope.projectName == "XOPC")
        #expect(payload.cards.count == 2)
        #expect(payload.cards[0].citations.count == 1)
        #expect(payload.cards[0].citations[0].href == "/projects/proj-xopc")
        #expect(payload.cards[0].contextBinding?.evidenceCount == 1)
        #expect(payload.cards[0].backgroundAction?.kind == "approve_proactive_item")
        #expect(payload.cards[1].citations.isEmpty)
        #expect(payload.cards[1].localDismissKey == "idea-connect")
        #expect(!payload.isColdStart)
    }

    @Test func filtersExpiredAndDismissedCardsAndCapsAtFive() {
        let nowMs: Int64 = 1_000_000
        let cards = [
            makeCard(id: "expired", expiresAt: 999_999),
            makeCard(id: "dismissed-readiness", feedbackTarget: .init(kind: "readiness_idea", targetId: "idea-1", expectedRevision: nil)),
            makeCard(id: "session-removed"),
            makeCard(id: "valid-1", expiresAt: 1_500_000),
            makeCard(id: "valid-2"),
            makeCard(id: "valid-3"),
            makeCard(id: "valid-4"),
            makeCard(id: "valid-5"),
            makeCard(id: "valid-6")
        ]

        let visible = ChatStarterPresentation.visibleCards(
            from: cards,
            dismissedIDs: ["idea-1"],
            sessionRemovedIDs: ["session-removed"],
            nowMs: nowMs
        )
        #expect(visible.map(\.id) == ["valid-1", "valid-2", "valid-3", "valid-4", "valid-5"])
    }

    @Test func buildsGlobalAndProjectScopedQueryItems() {
        let global = GatewayClient.chatStartersQueryItems(locale: "zh-Hans", projectID: nil, limit: 5)
        #expect(global == [
            URLQueryItem(name: "locale", value: "zh"),
            URLQueryItem(name: "limit", value: "5")
        ])

        let scoped = GatewayClient.chatStartersQueryItems(locale: "en-US", projectID: "  proj-alpha  ", limit: 12)
        #expect(scoped == [
            URLQueryItem(name: "locale", value: "en"),
            URLQueryItem(name: "projectId", value: "proj-alpha"),
            URLQueryItem(name: "limit", value: "5")
        ])

        let blankProject = GatewayClient.chatStartersQueryItems(locale: "zh", projectID: "   ", limit: 0)
        #expect(blankProject == [
            URLQueryItem(name: "locale", value: "zh"),
            URLQueryItem(name: "limit", value: "1")
        ])
    }

    @Test func formatsTimeOfDayGreetingsInChineseAndEnglish() throws {
        var calendar = Calendar(identifier: .gregorian)
        let shanghai = try #require(TimeZone(identifier: "Asia/Shanghai"))
        calendar.timeZone = shanghai

        let morning = try #require(calendar.date(from: DateComponents(year: 2026, month: 12, day: 12, hour: 9, minute: 0)))
        let evening = try #require(calendar.date(from: DateComponents(year: 2026, month: 12, day: 12, hour: 20, minute: 30)))

        let zhLocale = Locale(identifier: "zh-Hans")
        let enLocale = Locale(identifier: "en")

        #expect(
            ChatStarterPresentation.greetingTitle(callName: "Michael", timezone: "Asia/Shanghai", now: evening, locale: zhLocale)
                == "Michael，晚上好"
        )
        #expect(
            ChatStarterPresentation.greetingSubtitle(timezone: "Asia/Shanghai", projectName: nil, now: evening, locale: zhLocale)
                == "今晚想推进什么？"
        )
        #expect(
            ChatStarterPresentation.greetingTitle(callName: nil, timezone: "Asia/Shanghai", now: morning, locale: zhLocale)
                == "早上好"
        )
        #expect(
            ChatStarterPresentation.greetingTitle(callName: "Michael", timezone: "Asia/Shanghai", now: evening, locale: enLocale)
                == "Good evening, Michael"
        )
        #expect(
            ChatStarterPresentation.greetingTitle(callName: "   ", timezone: "Asia/Shanghai", now: morning, locale: enLocale)
                == "Good morning"
        )
        #expect(
            ChatStarterPresentation.greetingSubtitle(timezone: "Asia/Shanghai", projectName: "XOPC", now: evening, locale: enLocale)
                == "What would you like to move forward in XOPC?"
        )
    }

    @Test func mapsAllIconKindsAndResolvesInlineCitations() {
        let expectedIcons: [String: String] = [
            "integration": "puzzlepiece.extension",
            "code_change": "chevron.left.forwardslash.chevron.right",
            "mail": "envelope",
            "calendar": "calendar",
            "risk": "exclamationmark.triangle",
            "research": "magnifyingglass",
            "digest": "sparkles.rectangle.stack",
            "project": "folder",
            "setup": "slider.horizontal.3"
        ]
        for (kind, symbol) in expectedIcons {
            #expect(ChatStarterPresentation.symbolName(for: kind) == symbol)
        }

        let summary = "本周有 2 个关键进展：先处理 PR #42，再同步周五会议。"
        let citations = [
            MobileChatStarterCitation(anchorText: "PR #42", sourceType: "github", sourceLabel: "GitHub", excerpt: "Diff", observedAt: nil, href: nil),
            MobileChatStarterCitation(anchorText: "不存在的锚点", sourceType: "mail", sourceLabel: "Mail", excerpt: "Body", observedAt: nil, href: nil),
            MobileChatStarterCitation(anchorText: "周五会议", sourceType: "calendar", sourceLabel: "Calendar", excerpt: "Agenda", observedAt: nil, href: nil)
        ]
        let result = ChatStarterPresentation.inlineCitationMatches(in: summary, citations: citations)
        #expect(result.matches.map(\.citationIndex) == [0, 2])
        #expect(result.unmatchedIndices == [1])
    }

    @Test @MainActor func deckControllerTransitionsAndPersistsCacheAndDismissals() throws {
        let suiteName = "xopc.tests.starters.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let cache = ChatStarterCacheStore(defaults: defaults)
        let card1 = makeCard(
            id: "c1",
            contextBinding: .init(projectId: "p1", projectName: "XOPC", evidenceCount: 2),
            feedbackTarget: .init(kind: "proactive_item", targetId: "item-1", expectedRevision: 1)
        )
        let card2 = makeCard(
            id: "c2",
            feedbackTarget: .init(kind: "readiness_idea", targetId: "idea-2", expectedRevision: nil)
        )
        let response = MobileChatStartersResponse(
            greeting: .init(callName: "Michael", timezone: "Asia/Shanghai"),
            scope: .init(kind: "global", projectId: nil, projectName: nil),
            cards: [card1, card2],
            isColdStart: false,
            generatedAt: 1_700_000_000_000
        )

        cache.writeResponse(response, accountScope: "acct-1", projectID: nil, locale: "zh")

        let controller = ChatStarterDeckController(cacheStore: cache)
        controller.hydrate(accountScope: "acct-1", projectID: nil, locale: "zh")
        #expect(controller.visibleCards.map(\.id) == ["c1", "c2"])
        #expect(controller.mode == .collapsed)

        controller.expand()
        #expect(controller.mode == .expanded)

        controller.focusCard(card1)
        #expect(controller.mode == .focused(cardID: "c1"))
        #expect(controller.activeContextBinding?.projectName == "XOPC")

        controller.dismissFocusedContextChip()
        #expect(controller.activeContextBinding == nil)

        controller.exitFocus()
        #expect(controller.mode == .expanded)

        controller.focusCard(card1)
        controller.markSent(card: card1, configuration: .local)
        #expect(controller.mode == .collapsed)
        #expect(controller.visibleCards.map(\.id) == ["c2"])

        controller.expand()
        controller.submitFeedback(.alreadyDone, for: card2, configuration: .local)
        #expect(controller.visibleCards.isEmpty)
        #expect(controller.mode == .collapsed)
        #expect(cache.readDismissedReadinessIDs(accountScope: "acct-1").contains("idea-2"))
    }

    @Test func decodesNavigateHrefAndTaskScopeAndResolvesCapabilitiesLink() throws {
        let json = #"""
        {
          "ok": true,
          "payload": {
            "greeting": {},
            "scope": { "kind": "task", "taskId": "task-42", "taskTitle": "Ship release" },
            "cards": [
              {
                "id": "readiness:connect-tools",
                "source": "welcome_readiness",
                "iconKind": "integration",
                "title": "Connect tools",
                "teaser": "Unlock leads",
                "summary": "No MCP services configured yet.",
                "citations": [],
                "ctaLabel": "Open connections",
                "prefillPrompt": "Check my tools",
                "navigateHref": "/capabilities/connections"
              }
            ],
            "isColdStart": false,
            "generatedAt": 1700000000000
          }
        }
        """#
        let envelope = try JSONDecoder().decode(GatewayEnvelope<MobileChatStartersResponse>.self, from: Data(json.utf8))
        let payload = try #require(envelope.payload)
        #expect(payload.scope.kind == "task")
        #expect(payload.scope.taskId == "task-42")
        #expect(payload.scope.taskTitle == "Ship release")
        #expect(payload.cards.first?.navigateHref == "/capabilities/connections")
        #expect(ChatMessageLink.resolve("/capabilities/connections") == .route(page: "capabilities", itemID: "connections"))
        #expect(ChatMessageLink.resolve("/capabilities/connectors") == .route(page: "capabilities", itemID: "connections"))
        #expect(ChatMessageLink.resolve("/capabilities/plugins") == nil)
        #expect(ChatMessageLink.resolve("/tasks?task=task-42") == .route(page: "tasks", itemID: "task-42"))
        let queryItems = GatewayClient.chatStartersQueryItems(locale: "zh-CN", taskID: "task-42", limit: 4)
        #expect(queryItems.contains(URLQueryItem(name: "taskId", value: "task-42")))
    }

    private func makeCard(
        id: String,
        contextBinding: MobileChatStarterContextBinding? = nil,
        feedbackTarget: MobileChatStarterFeedbackTarget? = nil,
        expiresAt: Int64? = nil
    ) -> MobileChatStarterCard {
        MobileChatStarterCard(
            id: id,
            source: "proactive_inbox",
            iconKind: "project",
            title: "Title \(id)",
            teaser: "Teaser \(id)",
            summary: "Summary \(id)",
            citations: [],
            ctaLabel: "Continue",
            prefillPrompt: "Prompt \(id)",
            contextBinding: contextBinding,
            backgroundAction: nil,
            feedbackTarget: feedbackTarget,
            expiresAt: expiresAt
        )
    }
}

private extension ChatStarterDeckTests {
    static let fullResponseJSON = #"""
    {
      "ok": true,
      "payload": {
        "greeting": { "callName": "Michael", "timezone": "Asia/Shanghai" },
        "scope": { "kind": "project", "projectId": "proj-xopc", "projectName": "XOPC" },
        "cards": [
          {
            "id": "card-1",
            "source": "proactive_inbox",
            "iconKind": "code_change",
            "title": "PR #42 尚未合并",
            "teaser": "有 2 条评审意见待处理",
            "summary": "仓库里的 PR #42 已经通过 CI，但还有两条评审意见等待回复。",
            "citations": [
              {
                "anchorText": "PR #42",
                "sourceType": "github",
                "sourceLabel": "xopc / PR #42",
                "excerpt": "Review comments on auth middleware",
                "observedAt": 1797088000000,
                "href": "/projects/proj-xopc"
              }
            ],
            "ctaLabel": "帮我梳理评审意见",
            "prefillPrompt": "帮我梳理 PR #42 的两条评审意见并给出修改建议。",
            "contextBinding": { "projectId": "proj-xopc", "projectName": "XOPC", "evidenceCount": 1 },
            "backgroundAction": {
              "kind": "approve_proactive_item",
              "targetId": "item-42",
              "expectedRevision": 3,
              "label": "后台开始处理"
            },
            "feedbackTarget": {
              "kind": "proactive_item",
              "targetId": "item-42",
              "expectedRevision": 3
            },
            "expiresAt": 1797095200000
          },
          {
            "id": "card-2",
            "source": "welcome_readiness",
            "iconKind": "setup",
            "title": "连接你的常用工具",
            "teaser": "接入日历和邮件以获取更精准提醒",
            "summary": "完成一次轻量连接配置，即可在新建对话时自动整理待办线索。",
            "ctaLabel": "开始配置",
            "prefillPrompt": "帮我配置常用工具连接",
            "feedbackTarget": { "kind": "readiness_idea", "targetId": "idea-connect" }
          }
        ],
        "isColdStart": false,
        "generatedAt": 1797088000000
      }
    }
    """#
}
