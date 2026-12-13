import Foundation
import Testing
@testable import XopcMobile

struct AssistantOverviewTests {
    @Test func decodesProactiveFollowingSnapshot() throws {
        let envelope = try JSONDecoder().decode(GatewayEnvelope<ProactiveFollowingSnapshot>.self, from: Self.followingData)
        let payload = try #require(envelope.payload)

        #expect(envelope.isSuccessful)
        #expect(payload.matters.count == 1)
        #expect(payload.matters[0].isWaitingUser)
        #expect(payload.matters[0].lastSummary == "Found a fare at 2380.")
        #expect(payload.oneShot.count == 2)
        #expect(payload.oneShot[0].displayTitle == "Review Q4 budget")
        #expect(payload.oneShot[1].displayTitle == "Direct subject")
        #expect(payload.recurring.count == 2)
        #expect(!payload.recurring[0].isPaused)
        #expect(payload.recurring[1].isPaused)
        #expect(payload.waitingMatterCount == 1)
        #expect(payload.inboxPendingCount == 2)
        #expect(payload.digestBufferedCount == 1)
        #expect(payload.activeCount == 4)
    }

    @Test func decodesAutonomyPromotions() throws {
        let promoEnvelope = try JSONDecoder().decode(GatewayEnvelope<ProactiveAutonomyPromotionsPayload>.self, from: Self.promotionsData)
        let promos = try #require(promoEnvelope.payload?.items)

        #expect(promos.count == 1)
        #expect(promos[0].id == "promo-1")
        #expect(promos[0].consecutiveApprovals == 3)
        #expect(promos[0].safetyBoundary == "Drafts only, never sends externally.")
    }

    @Test func decodesFocusRulesAndResolvesModeLabels() throws {
        let rulesEnvelope = try JSONDecoder().decode(GatewayEnvelope<ProactiveFocusRulesPayload>.self, from: Self.focusRulesData)
        let rules = try #require(rulesEnvelope.payload?.rules)

        #expect(rules.map(\.resolvedMode) == [.watch, .mute, .briefingTopic])
        #expect(rules[2].enabled == false)
        #expect(rules[2].revision == 5)

        let chinese = Locale(identifier: "zh-Hans")
        let english = Locale(identifier: "en")
        #expect(AppLocalization.resolve(ProactiveFocusRuleMode.watch.labelKey, locale: chinese) == "盯紧")
        #expect(AppLocalization.resolve(ProactiveFocusRuleMode.watch.labelKey, locale: english) == "Watch")
        #expect(AppLocalization.resolve(ProactiveFocusRuleMode.mute.labelKey, locale: chinese) == "静音")
        #expect(AppLocalization.resolve(ProactiveFocusRuleMode.mute.labelKey, locale: english) == "Mute")
        #expect(AppLocalization.resolve(ProactiveFocusRuleMode.briefingTopic.labelKey, locale: chinese) == "简报")
        #expect(AppLocalization.resolve(ProactiveFocusRuleMode.briefingTopic.labelKey, locale: english) == "Briefing")
    }

    @Test func computesOverviewTabOrderAndBadgeCounts() throws {
        #expect(AssistantOverviewTab.allCases == [.tasks, .following, .library])

        let schedules = try JSONDecoder().decode([AutomationRecord].self, from: Self.schedulesData)
        let following = ProactiveFollowingSnapshot(
            matters: [],
            oneShot: [],
            recurring: [],
            waitingMatterCount: 0,
            inboxPendingCount: 0,
            digestBufferedCount: 0,
            activeCount: 3
        )
        let promotions = [
            ProactiveAutonomyPromotion(
                id: "p1", title: "Pending", summary: "S", safetyBoundary: "B",
                consecutiveApprovals: 3, status: "pending", kind: nil, projectId: nil
            ),
            ProactiveAutonomyPromotion(
                id: "p2", title: "Dismissed", summary: "S", safetyBoundary: "B",
                consecutiveApprovals: 3, status: "dismissed", kind: nil, projectId: nil
            )
        ]

        let badge = AssistantOverviewMetrics.followingBadgeCount(
            following: following,
            promotions: promotions,
            schedules: schedules
        )
        // 3 active following + 1 pending promotion + 1 enabled schedule = 5
        #expect(badge == 5)
    }

    @Test func producesLocalizedChatFirstDraftsAndStarterChips() {
        let chinese = Locale(identifier: "zh-Hans")
        let english = Locale(identifier: "en")

        #expect(AssistantOverviewDrafts.newTask(locale: chinese) == "帮我完成一件事：")
        #expect(AssistantOverviewDrafts.newTask(locale: english) == "Help me get this done: ")
        #expect(AssistantOverviewDrafts.newFollowUp(locale: chinese) == "帮我持续跟进一下「」，有进展或到时间再提醒我")
        #expect(AssistantOverviewDrafts.newFollowUp(locale: english) == "Keep following up on \"\", and remind me when there is an update or when it is due")
        #expect(AssistantOverviewDrafts.newSchedule(locale: chinese) == "帮我设一个定时任务：每")
        #expect(AssistantOverviewDrafts.newSchedule(locale: english) == "Set up a scheduled task for me: every ")
        #expect(AssistantOverviewDrafts.addFocusRule(locale: chinese) == "以后重点帮我盯着「」相关的动态")
        #expect(AssistantOverviewDrafts.addFocusRule(locale: english) == "Keep a close watch on updates about \"\" for me")
        #expect(AssistantOverviewDrafts.adjustFollowUp(title: "合同审批", locale: chinese) == "关于「合同审批」的跟进，我想调整为：")
        #expect(AssistantOverviewDrafts.adjustFollowUp(title: "Contract review", locale: english) == "For the follow-up \"Contract review\", please update it to: ")
        #expect(AssistantOverviewDrafts.adjustSchedule(name: "晨间汇总", locale: chinese) == "关于定时任务「晨间汇总」，我想调整为：")
        #expect(AssistantOverviewDrafts.adjustSchedule(name: "Morning digest", locale: english) == "For the scheduled task \"Morning digest\", please update it to: ")
        #expect(AssistantOverviewDrafts.taskStarterChips(locale: chinese).count == 2)
        #expect(AssistantOverviewDrafts.taskStarterChips(locale: english).count == 2)
        #expect(AssistantOverviewDrafts.followingStarterChips(locale: chinese).count == 3)
        #expect(AssistantOverviewDrafts.followingStarterChips(locale: english).count == 3)
    }

    @Test @MainActor func handoffAssistantDraftPopsOverviewAndConsumesCleanly() throws {
        let defaults = try #require(UserDefaults(suiteName: "test-\(UUID().uuidString)"))
        let state = AppState(configurationStore: GatewayConfigurationStore(defaults: defaults))
        state.selectedTab = .ada
        state.push(.assistantOverview(allowsConversationSharing: true), in: .ada)
        #expect(!state.path(for: .ada).isEmpty)

        state.handoffAssistantDraft("帮我完成一件事：")
        #expect(state.selectedTab == .ada)
        #expect(state.path(for: .ada).isEmpty)
        let handoff = state.assistantDraftHandoff
        #expect(handoff?.text == "帮我完成一件事：")
        #expect(handoff?.caretOffset == nil)

        if let id = handoff?.id {
            state.consumeAssistantDraftHandoff(id: id)
        }
        #expect(state.assistantDraftHandoff == nil)

        let zhFollowUp = AssistantOverviewDrafts.newFollowUp(locale: Locale(identifier: "zh-Hans"))
        state.handoffAssistantDraft(zhFollowUp)
        #expect(state.assistantDraftHandoff?.text == zhFollowUp)
        #expect(state.assistantDraftHandoff?.caretOffset == "帮我持续跟进一下「".utf16.count)

        let enFollowUp = AssistantOverviewDrafts.newFollowUp(locale: Locale(identifier: "en"))
        #expect(AssistantOverviewDrafts.caretOffset(for: enFollowUp) == "Keep following up on \"".utf16.count)
        #expect(
            AssistantOverviewDrafts.caretOffset(for: AssistantOverviewDrafts.addFocusRule(locale: Locale(identifier: "zh-Hans")))
                == "以后重点帮我盯着「".utf16.count
        )
        #expect(
            AssistantOverviewDrafts.caretOffset(for: AssistantOverviewDrafts.addFocusRule(locale: Locale(identifier: "en")))
                == "Keep a close watch on updates about \"".utf16.count
        )
    }
}

private extension AssistantOverviewTests {
    static let followingData = Data(#"""
    {
      "ok": true,
      "payload": {
        "matters": [
          {
            "id": "matter-1",
            "title": "Flight price drop",
            "goal": "Track Tokyo tickets",
            "notifyWhen": "Below 2500",
            "status": "waiting_user",
            "nextCheckAt": 1760000000000,
            "lastSummary": "Found a fare at 2380.",
            "revision": 3
          }
        ],
        "oneShot": [
          {
            "followUpId": "oneshot-1",
            "status": "active",
            "displayState": "scheduled",
            "revision": 2,
            "subject": "Fallback subject",
            "taskId": "task-1",
            "taskTitle": "Review Q4 budget",
            "waitSummary": "Waiting for approval",
            "checkAt": 1760003600000
          },
          {
            "followUpId": "oneshot-2",
            "status": "active",
            "revision": 1,
            "subject": "Direct subject",
            "taskId": "task-2",
            "checkAt": 1760007200000
          }
        ],
        "recurring": [
          {"id": "rec-1", "subject": "Watch PR CI", "summary": "Checking every 30m", "status": "active", "revision": 4},
          {"id": "rec-2", "subject": "Paused monitor", "status": "paused", "revision": 2}
        ],
        "waitingMatterCount": 1,
        "inboxPendingCount": 2,
        "digestBufferedCount": 1,
        "activeCount": 4
      }
    }
    """#.utf8)

    static let promotionsData = Data(#"""
    {
      "ok": true,
      "payload": {
        "items": [
          {
            "id": "promo-1",
            "title": "Auto-prepare weekly brief",
            "summary": "You approved this 3 times in a row.",
            "safetyBoundary": "Drafts only, never sends externally.",
            "consecutiveApprovals": 3,
            "status": "pending"
          }
        ]
      }
    }
    """#.utf8)

    static let focusRulesData = Data(#"""
    {
      "ok": true,
      "payload": {
        "rules": [
          {"id": "focus-1", "title": "Release blockers", "instruction": "Alert immediately", "mode": "watch", "enabled": true, "revision": 2},
          {"id": "focus-2", "title": "Newsletters", "instruction": "Do not interrupt", "mode": "mute", "enabled": true, "revision": 1},
          {"id": "focus-3", "title": "AI research", "instruction": "Include in digest", "mode": "briefing_topic", "enabled": false, "revision": 5}
        ]
      }
    }
    """#.utf8)

    static let schedulesData = Data(#"""
    [
      {"id": "sched-1", "name": "Morning review", "enabled": true, "trigger": {"kind": "schedule"}, "action": {"kind": "agent"}, "createdAtMs": 1000, "updatedAtMs": 2000},
      {"id": "sched-2", "name": "Paused sync", "enabled": false, "trigger": {"kind": "schedule"}, "action": {"kind": "agent"}, "createdAtMs": 1000, "updatedAtMs": 3000}
    ]
    """#.utf8)
}
