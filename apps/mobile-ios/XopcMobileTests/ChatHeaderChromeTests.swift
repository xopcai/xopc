import Foundation
import SwiftUI
import Testing
@testable import XopcMobile

struct ChatHeaderChromeTests {
    @Test @MainActor func starterAvatarAnimatesWorkAndHoldsWhenWaiting() async throws {
        try await verifyAvatar(["id": "researcher"])
    }

    @Test @MainActor func runtimeAvatarFollowsReferenceForRenamedAgents() async throws {
        for kind in ["codex", "agy", "claude"] {
            try await verifyAvatar(["id": "my-agent", "avatar": "xopc:runtime:" + kind])
        }
    }

    @MainActor private func verifyAvatar(_ record: [String: String]) async throws {
        let agent = try JSONDecoder().decode(AgentSummary.self, from: JSONEncoder().encode(record))
        func avatar(waiting: Bool) -> some View {
            ConfiguredAgentAvatar(configuration: .local, agent: agent, size: 96,
                                  active: true, working: true, waiting: waiting)
                .environment(\.scenePhase, .active)
        }
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let host = UIHostingController(rootView: avatar(waiting: false))
        window.rootViewController = host
        window.frame = CGRect(x: 0, y: 0, width: 96, height: 96)
        window.isHidden = false
        defer { window.isHidden = true }
        func capture() -> Data? {
            UIGraphicsImageRenderer(size: host.view.bounds.size).image { _ in
                host.view.drawHierarchy(in: host.view.bounds, afterScreenUpdates: true)
            }.pngData()
        }
        try await Task.sleep(for: .milliseconds(110))
        let first = try #require(capture())
        try await Task.sleep(for: .milliseconds(370))
        if UIAccessibility.isReduceMotionEnabled {
            #expect(capture() == first)
        } else {
            #expect(capture() != first)
        }
        host.rootView = avatar(waiting: true)
        try await Task.sleep(for: .milliseconds(100))
        let waiting = try #require(capture())
        try await Task.sleep(for: .milliseconds(370))
        #expect(capture() == waiting)
    }

    @Test func formatsModelSubtitleWithThinkingAndFastMode() {
        let zhLocale = Locale(identifier: "zh-Hans")
        let enLocale = Locale(identifier: "en-US")

        #expect(ChatHeaderPresentation.modelSubtitle(
            modelName: "Claude Sonnet 4.5",
            thinkingMode: "levels",
            thinkingLevel: "high",
            isFastEnabled: true,
            locale: zhLocale
        ) == "Claude Sonnet 4.5 · 高 ⚡")

        #expect(ChatHeaderPresentation.modelSubtitle(
            modelName: "GPT-5",
            thinkingMode: "levels",
            thinkingLevel: "off",
            isFastEnabled: false,
            locale: enLocale
        ) == "GPT-5")

        #expect(ChatHeaderPresentation.modelSubtitle(
            modelName: "GPT-5",
            thinkingMode: "toggle",
            thinkingLevel: "medium",
            isFastEnabled: false,
            locale: enLocale
        ) == "GPT-5 · Med")

        #expect(ChatHeaderPresentation.modelSubtitle(
            modelName: nil,
            thinkingMode: "levels",
            thinkingLevel: "high",
            isFastEnabled: true,
            locale: zhLocale
        ) == nil)
    }

    @Test func contextStripHidesForCasualChatAndFormatsProjectTask() {
        let zhLocale = Locale(identifier: "zh-Hans")

        #expect(ChatHeaderPresentation.contextStrip(.init(
            projectTitle: nil,
            taskTitle: nil,
            taskStatus: nil,
            delegatedTaskCount: 0,
            delegatedTasks: nil,
            environmentKind: "local_checkout",
            branch: "main",
            locale: zhLocale
        )) == nil)

        let projectTask = ChatHeaderPresentation.contextStrip(.init(
            projectTitle: "xopc",
            taskTitle: "优化顶栏",
            taskStatus: "waiting_user",
            delegatedTaskCount: 0,
            delegatedTasks: nil,
            environmentKind: "managed_worktree",
            branch: "feat/header",
            locale: zhLocale
        ))
        #expect(projectTask?.icon == "folder")
        #expect(projectTask?.projectTitle == "xopc")
        #expect(projectTask?.taskText == "优化顶栏 · 待处理")
        #expect(projectTask?.needsAttention == true)
        #expect(projectTask?.environmentTag == nil)
    }

    @Test func contextStripFormatsDelegatedTasksAndWorktree() {
        let zhLocale = Locale(identifier: "zh-Hans")
        let enLocale = Locale(identifier: "en-US")

        let delegated = ChatHeaderPresentation.contextStrip(.init(
            projectTitle: "xopc",
            taskTitle: nil,
            taskStatus: nil,
            delegatedTaskCount: 2,
            delegatedTasks: [
                ContextDelegatedTask(id: "t1", title: "A", status: "running", runStatus: "running"),
                ContextDelegatedTask(id: "t2", title: "B", status: "waiting_user", runStatus: nil)
            ],
            environmentKind: nil,
            branch: nil,
            locale: zhLocale
        ))
        #expect(delegated?.taskText == "2 项任务 · 1 待处理")
        #expect(delegated?.needsAttention == true)
        #expect(delegated?.isTaskActive == true)

        let worktree = ChatHeaderPresentation.contextStrip(.init(
            projectTitle: "xopc",
            taskTitle: nil,
            taskStatus: nil,
            delegatedTaskCount: 0,
            delegatedTasks: nil,
            environmentKind: "managed_worktree",
            branch: "feat/mobile",
            locale: enLocale
        ))
        #expect(worktree?.projectTitle == "xopc")
        #expect(worktree?.taskText == nil)
        #expect(worktree?.environmentTag == "Worktree · feat/mobile")
    }

    @Test func deduplicatesRuntimeBadgeWhenIncludedInAgentName() {
        #expect(!ChatHeaderPresentation.shouldShowRuntimeBadge(agentName: "Claude Code", badge: "Claude"))
        #expect(ChatHeaderPresentation.shouldShowRuntimeBadge(agentName: "前端专家", badge: "Claude"))
        #expect(!ChatHeaderPresentation.shouldShowRuntimeBadge(agentName: "主助理", badge: nil))
    }

    @Test func splitsModelSubtitleParts() {
        let zhLocale = Locale(identifier: "zh-Hans")
        let parts = ChatHeaderPresentation.modelSubtitleParts(
            modelName: "Claude Sonnet 4.6",
            thinkingMode: "levels",
            thinkingLevel: "medium",
            isFastEnabled: true,
            locale: zhLocale
        )
        #expect(parts == ChatHeaderModelParts(name: "Claude Sonnet 4.6", suffix: "· 中 ⚡"))

        let fastOnly = ChatHeaderPresentation.modelSubtitleParts(
            modelName: "GPT-5.4",
            thinkingMode: "levels",
            thinkingLevel: "off",
            isFastEnabled: true,
            locale: zhLocale
        )
        #expect(fastOnly == ChatHeaderModelParts(name: "GPT-5.4", suffix: "⚡"))
        #expect(fastOnly?.fullText == "GPT-5.4 ⚡")
    }

    @Test func shortensModelNamesForCompactHeader() {
        #expect(ChatHeaderPresentation.shortModelName("Claude Sonnet 4.6") == "Sonnet 4.6")
        #expect(ChatHeaderPresentation.shortModelName("Claude Opus 4.5 (20250514)") == "Opus 4.5")
        #expect(ChatHeaderPresentation.shortModelName("Claude 3.7 Sonnet (Thinking)") == "Sonnet 3.7")
        #expect(ChatHeaderPresentation.shortModelName("Anthropic: Claude Sonnet 4.5") == "Sonnet 4.5")
        #expect(ChatHeaderPresentation.shortModelName("anthropic/claude-sonnet-4-6-20260514") == "sonnet-4-6")
        #expect(ChatHeaderPresentation.shortModelName("openrouter/anthropic/claude-3.5-sonnet:free") == "sonnet-3.5")
        #expect(ChatHeaderPresentation.shortModelName("GPT-5.4") == "GPT-5.4")
        #expect(ChatHeaderPresentation.shortModelName("OpenAI GPT-5.4 Mini (Preview)") == "GPT-5.4 Mini")
        #expect(ChatHeaderPresentation.shortModelName("openai/gpt-5.4-2025-04-14") == "gpt-5.4")
        #expect(ChatHeaderPresentation.shortModelName("Google Gemini 2.5 Pro Preview") == "Gemini 2.5 Pro")
        #expect(ChatHeaderPresentation.shortModelName("google/gemini-2.5-pro-preview-06-05") == "gemini-2.5-pro")
        #expect(ChatHeaderPresentation.shortModelName("xAI Grok 4") == "Grok 4")
        #expect(ChatHeaderPresentation.shortModelName("MiniMax M2.5") == "MiniMax M2.5")
        #expect(ChatHeaderPresentation.shortModelName("标准") == "标准")
        #expect(ChatHeaderPresentation.shortModelName("Standard") == "Standard")
        #expect(ChatHeaderPresentation.shortModelName("   ") == nil)
        #expect(ChatHeaderPresentation.shortModelName(nil) == nil)
    }

    @Test func formatsHeaderIdentityWithTitleOnlyAcrossStates() {
        let zhLocale = Locale(identifier: "zh-Hans")
        let enLocale = Locale(identifier: "en-US")
        let parts = ChatHeaderModelParts(name: "Claude Sonnet 4.6", suffix: "· 中 ⚡")

        let defaultTitled = ChatHeaderPresentation.headerIdentity(.init(
            conversationTitle: "重构移动端导航方案", isDraft: false,
            agentID: "main", defaultAgentID: "main", agentName: "主助理",
            runtimeBadge: nil, modelParts: parts, locale: zhLocale
        ))
        #expect(defaultTitled.primaryText == "重构移动端导航方案")
        #expect(defaultTitled.secondaryText == nil)
        #expect(defaultTitled.modelName == "Sonnet 4.6")
        #expect(defaultTitled.accessibilitySummary == "重构移动端导航方案")

        let expertTitled = ChatHeaderPresentation.headerIdentity(.init(
            conversationTitle: "重构移动端导航方案", isDraft: false,
            agentID: "architect", defaultAgentID: "main", agentName: "架构专家",
            runtimeBadge: "Claude", modelParts: parts, locale: zhLocale
        ))
        #expect(expertTitled.primaryText == "重构移动端导航方案")
        #expect(expertTitled.secondaryText == nil)
        #expect(expertTitled.modelName == "Sonnet 4.6")
        #expect(expertTitled.accessibilitySummary == "重构移动端导航方案")

        let draft = ChatHeaderPresentation.headerIdentity(.init(
            conversationTitle: "新对话", isDraft: true,
            agentID: "architect", defaultAgentID: "main", agentName: "架构专家",
            runtimeBadge: "Claude", modelParts: parts, locale: zhLocale
        ))
        #expect(draft.primaryText == "架构专家")
        #expect(draft.secondaryText == nil)
        #expect(draft.modelName == "Sonnet 4.6")
        #expect(draft.accessibilitySummary == "架构专家")

        let fallbackZh = ChatHeaderPresentation.headerIdentity(.init(
            conversationTitle: nil, isDraft: true,
            agentID: "main", defaultAgentID: "main", agentName: "主助理",
            runtimeBadge: nil, modelParts: nil, locale: zhLocale
        ))
        #expect(fallbackZh.primaryText == "新对话")
        #expect(fallbackZh.secondaryText == nil)
        #expect(fallbackZh.modelName == nil)
        #expect(fallbackZh.accessibilitySummary == "新对话")

        let fallbackEn = ChatHeaderPresentation.headerIdentity(.init(
            conversationTitle: nil, isDraft: true,
            agentID: "main", defaultAgentID: "main", agentName: "Main",
            runtimeBadge: nil, modelParts: nil, locale: enLocale
        ))
        #expect(fallbackEn.primaryText == "New chat")
        #expect(fallbackEn.secondaryText == nil)
        #expect(fallbackEn.modelName == nil)
        #expect(fallbackEn.accessibilitySummary == "New chat")
    }
}
