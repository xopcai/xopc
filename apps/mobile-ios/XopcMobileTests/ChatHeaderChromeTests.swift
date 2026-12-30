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

struct AssistantAvatarCacheTests {
    private func makeSolidImage(color: UIColor, size: CGSize) throws -> (UIImage, Data) {
        let renderer = UIGraphicsImageRenderer(size: size)
        let image = renderer.image { ctx in
            color.setFill()
            ctx.fill(CGRect(origin: .zero, size: size))
        }
        let data = try #require(image.pngData())
        return (image, data)
    }

    @Test @MainActor func customAssistantAvatarCacheHydratesSynchronouslyAndSurvivesDiskReload() throws {
        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("avatar-cache-test-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let (redImage, pngData) = try makeSolidImage(color: .red, size: CGSize(width: 24, height: 24))
        let baseURL = try #require(URL(string: "http://127.0.0.1:18790"))
        let config = GatewayConfiguration(baseURL: baseURL, token: "tok", localIdentity: "gw-test")
        let key = AssistantAvatarCache.assistantKey(configuration: config, agentID: "assistant-ada")

        let cache1 = AssistantAvatarCache(cacheDirectory: tempDir)
        #expect(cache1.cachedImage(forKey: key) == nil)
        let versionBefore = cache1.version
        cache1.storeUploadedAssistantAvatar(
            image: redImage,
            data: pngData,
            configuration: config,
            agentID: "assistant-ada",
            revision: 3
        )
        #expect(cache1.version > versionBefore)
        #expect(cache1.cachedImage(forKey: key) != nil)
        #expect(cache1.isVerified(forKey: key, token: "rev:3"))
        #expect(!cache1.isVerified(forKey: key, token: "rev:4"))

        // Cold instance hydrates immediately from disk cache without needing network first.
        let cache2 = AssistantAvatarCache(cacheDirectory: tempDir)
        #expect(cache2.cachedImage(forKey: key) != nil)

        // Clearing wipes memory and disk cache.
        cache2.clearAll()
        #expect(cache2.cachedImage(forKey: key) == nil)
    }

    private func centerPixel(of image: UIImage) throws -> [Int] {
        let cgImage = try #require(image.cgImage)
        var pixel = [UInt8](repeating: 0, count: 4)
        let drew = pixel.withUnsafeMutableBytes { buffer -> Bool in
            guard let ctx = CGContext(
                data: buffer.baseAddress,
                width: 1,
                height: 1,
                bitsPerComponent: 8,
                bytesPerRow: 4,
                space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            ) else { return false }
            ctx.draw(
                cgImage,
                in: CGRect(x: -cgImage.width / 2, y: -cgImage.height / 2, width: cgImage.width, height: cgImage.height)
            )
            return true
        }
        #expect(drew)
        return pixel.map(Int.init)
    }

    @Test @MainActor func customAssistantAvatarRendersCachedImageImmediatelyWithoutLoopiFlash() throws {
        let (greenImage, pngData) = try makeSolidImage(color: .systemGreen, size: CGSize(width: 40, height: 40))
        let baseURL = try #require(URL(string: "http://127.0.0.1:18790"))
        let config = GatewayConfiguration(baseURL: baseURL, token: "tok", localIdentity: "gw-render-test")
        let record = AssistantRecord(
            agentId: "assistant-custom-render",
            conversationId: "00000000-0000-0000-0000-000000000001",
            state: "ready",
            displayName: "Ada",
            appearance: "custom",
            revision: 7,
            userCallName: nil,
            voiceCallPreferences: nil,
            errorMessage: nil
        )
        AssistantAvatarCache.shared.storeUploadedAssistantAvatar(
            image: greenImage,
            data: pngData,
            configuration: config,
            agentID: record.agentId,
            revision: record.revision
        )
        defer { AssistantAvatarCache.shared.clearAll() }

        // ImageRenderer captures the synchronous frame-0 render before `.task` ever runs.
        let snapshot = ImageRenderer(content: AssistantAvatar(configuration: config, agent: record, size: 40, active: false))
        snapshot.scale = 1
        let rendered = try #require(snapshot.uiImage)
        let pixel = try centerPixel(of: rendered)
        #expect(pixel[1] > pixel[0] + 40)
        #expect(pixel[1] > pixel[2] + 40)
    }

    @Test @MainActor func staleInFlightLoadDoesNotOverwriteNewerUpload() async throws {
        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("avatar-race-test-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let (redImage, redData) = try makeSolidImage(color: .red, size: CGSize(width: 24, height: 24))
        let (blueImage, blueData) = try makeSolidImage(color: .blue, size: CGSize(width: 24, height: 24))
        let baseURL = try #require(URL(string: "http://127.0.0.1:18790"))
        let config = GatewayConfiguration(baseURL: baseURL, token: "tok", localIdentity: "gw-race-test")
        let key = AssistantAvatarCache.assistantKey(configuration: config, agentID: "assistant-ada")
        let cache = AssistantAvatarCache(cacheDirectory: tempDir)

        let loadTask = Task {
            await cache.load(key: key, verificationToken: "rev:1") {
                try? await Task.sleep(for: .milliseconds(80))
                return redData
            }
        }
        try await Task.sleep(for: .milliseconds(20))
        cache.storeUploadedAssistantAvatar(
            image: blueImage,
            data: blueData,
            configuration: config,
            agentID: "assistant-ada",
            revision: 2
        )
        _ = await loadTask.value

        let finalImage = try #require(cache.cachedImage(forKey: key))
        let pixel = try centerPixel(of: finalImage)
        #expect(pixel[2] > pixel[0] + 40)
        #expect(redImage.size == blueImage.size)
    }
}
