import CoreGraphics
import Testing
@testable import XopcMobile

struct CapabilityElevatorTests {
    @Test func connectionSectionsGroupInstalledFirstAndKeepCustomLast() {
        let items = [
            CapabilityCatalogItem(
                id: "custom-mcp", name: "Custom MCP", description: nil, group: "available",
                avatar: nil, storeCategory: "custom", storeCategoryLabel: "其他"
            ),
            CapabilityCatalogItem(
                id: "docs-1", name: "腾讯文档", description: nil, group: "available",
                avatar: nil, storeCategory: "docs", storeCategoryLabel: "知识文档"
            ),
            CapabilityCatalogItem(
                id: "prod-1", name: "滴答清单", description: nil, group: "available",
                avatar: nil, storeCategory: "productivity", storeCategoryLabel: "效率工具"
            ),
            CapabilityCatalogItem(
                id: "docs-2", name: "扫描全能王", description: nil, group: "available",
                avatar: nil, storeCategory: "docs", storeCategoryLabel: "知识文档"
            ),
            CapabilityCatalogItem(
                id: "gmail-connected", name: "Gmail", description: nil, group: "connected",
                avatar: nil, storeCategory: "productivity", storeCategoryLabel: "效率工具"
            ),
            CapabilityCatalogItem(
                id: "slack-attention", name: "Slack", description: nil, group: "attention",
                avatar: nil, storeCategory: "productivity", storeCategoryLabel: "效率工具"
            ),
            CapabilityCatalogItem(
                id: "uncat", name: "Legacy Tool", description: nil, group: "available",
                avatar: nil
            )
        ]

        let sections = CapabilityElevatorLogic.connectionSections(
            items: items,
            includeInstalledSection: true,
            installedTitle: "我的应用",
            fallbackCategoryTitle: "其他"
        )

        #expect(sections.map(\.id) == ["mine", "docs", "productivity", "custom"])
        #expect(sections[0].title == "我的应用")
        #expect(sections[0].items.map(\.id) == ["slack-attention", "gmail-connected"])
        #expect(sections[1].items.map(\.id) == ["docs-1", "docs-2"])
        #expect(sections[2].items.map(\.id) == ["prod-1"])
        #expect(sections[3].items.map(\.id) == ["custom-mcp", "uncat"])
    }

    @Test func connectionSectionsFallBackToEmptyForLegacyCatalogWithoutStoreCategory() {
        let legacy = [
            CapabilityCatalogItem(id: "gmail", name: "Gmail", description: nil, group: "available", avatar: nil),
            CapabilityCatalogItem(id: "github", name: "GitHub", description: nil, group: "connected", avatar: nil)
        ]
        let sections = CapabilityElevatorLogic.connectionSections(
            items: legacy,
            includeInstalledSection: true,
            installedTitle: "My apps",
            fallbackCategoryTitle: "Other"
        )
        #expect(sections.isEmpty)
    }

    @Test func skillStoreSectionsFollowCanonicalCategoryOrderAndAppendExtras() {
        let categories = [
            SkillStorePage.Category(id: "agents", label: "AI 智能体"),
            SkillStorePage.Category(id: "ops", label: "商业运营"),
            SkillStorePage.Category(id: "content", label: "内容创作")
        ]
        let items = [
            CapabilityCatalogItem(
                id: "s-content", name: "写作", description: nil, group: "available",
                avatar: nil, storeCategory: "content", storeCategoryLabel: "内容创作"
            ),
            CapabilityCatalogItem(
                id: "s-agents", name: "智能体", description: nil, group: "available",
                avatar: nil, storeCategory: "agents", storeCategoryLabel: "AI 智能体"
            ),
            CapabilityCatalogItem(
                id: "s-extra", name: "扩展", description: nil, group: "available",
                avatar: nil, storeCategory: "extra", storeCategoryLabel: "其他工具"
            ),
            CapabilityCatalogItem(
                id: "s-none", name: "未分类", description: nil, group: "available",
                avatar: nil
            )
        ]

        let sections = CapabilityElevatorLogic.skillStoreSections(
            items: items,
            categories: categories,
            fallbackCategoryTitle: "其他"
        )

        #expect(sections.map(\.id) == ["agents", "content", "extra", "custom"])
        #expect(sections.map(\.title) == ["AI 智能体", "内容创作", "其他工具", "其他"])
    }

    @Test func resolveActiveSectionTracksStraddlingTopOverscrollAndBottomReachability() {
        let order = ["docs", "productivity", "design", "device"]

        let atTop: [String: ElevatorSectionFrame] = [
            CapabilityElevatorLogic.contentBoundsID: ElevatorSectionFrame(minY: 0, maxY: 1600),
            "docs": ElevatorSectionFrame(minY: 12, maxY: 420),
            "productivity": ElevatorSectionFrame(minY: 430, maxY: 900)
        ]
        #expect(CapabilityElevatorLogic.resolveActiveSection(orderedIDs: order, frames: atTop, viewportHeight: 700) == "docs")

        let midScroll: [String: ElevatorSectionFrame] = [
            CapabilityElevatorLogic.contentBoundsID: ElevatorSectionFrame(minY: -500, maxY: 1100),
            "docs": ElevatorSectionFrame(minY: -490, maxY: -80),
            "productivity": ElevatorSectionFrame(minY: -70, maxY: 360),
            "design": ElevatorSectionFrame(minY: 370, maxY: 780)
        ]
        #expect(CapabilityElevatorLogic.resolveActiveSection(orderedIDs: order, frames: midScroll, viewportHeight: 700) == "productivity")

        let atBottomWithShortLastSection: [String: ElevatorSectionFrame] = [
            CapabilityElevatorLogic.contentBoundsID: ElevatorSectionFrame(minY: -900, maxY: 700),
            "design": ElevatorSectionFrame(minY: -50, maxY: 480),
            "device": ElevatorSectionFrame(minY: 490, maxY: 690)
        ]
        #expect(CapabilityElevatorLogic.resolveActiveSection(orderedIDs: order, frames: atBottomWithShortLastSection, viewportHeight: 700) == "device")

        let nonScrollableShortList: [String: ElevatorSectionFrame] = [
            CapabilityElevatorLogic.contentBoundsID: ElevatorSectionFrame(minY: 0, maxY: 400),
            "docs": ElevatorSectionFrame(minY: 0, maxY: 200),
            "device": ElevatorSectionFrame(minY: 210, maxY: 400)
        ]
        #expect(CapabilityElevatorLogic.resolveActiveSection(orderedIDs: order, frames: nonScrollableShortList, viewportHeight: 700) == "docs")
    }

    @Test func agentStoreSectionsFollowCanonicalCategoryOrderAndAppendExtras() {
        let categories = [
            StoreAgentCategory(id: "engineering", label: "工程研发"),
            StoreAgentCategory(id: "research", label: "研究分析"),
            StoreAgentCategory(id: "personal", label: "个人助理")
        ]
        let items = [
            StoreAgentCatalogItem(
                id: "1", name: "daily-briefing", description: "Briefing", localizations: nil, downloads: 10,
                author: nil, latestVersion: "1.0.0", category: "personal", categories: ["personal"],
                branding: nil, agentMeta: nil, verified: true, installed: false,
                installedAgentId: nil, installedVersion: nil, updateAvailable: false
            ),
            StoreAgentCatalogItem(
                id: "2", name: "pr-reviewer", description: "Review PRs", localizations: nil, downloads: 50,
                author: nil, latestVersion: "1.2.0", category: "engineering", categories: ["engineering"],
                branding: nil, agentMeta: nil, verified: true, installed: true,
                installedAgentId: "pr-reviewer", installedVersion: "1.2.0", updateAvailable: false
            ),
            StoreAgentCatalogItem(
                id: "3", name: "extra-agent", description: "Extra", localizations: nil, downloads: 5,
                author: nil, latestVersion: "1.0.0", category: "legal", categories: ["legal"],
                branding: nil, agentMeta: nil, verified: false, installed: false,
                installedAgentId: nil, installedVersion: nil, updateAvailable: false
            ),
            StoreAgentCatalogItem(
                id: "4", name: "uncat-agent", description: "Uncat", localizations: nil, downloads: 1,
                author: nil, latestVersion: "1.0.0", category: nil, categories: nil,
                branding: nil, agentMeta: nil, verified: true, installed: false,
                installedAgentId: nil, installedVersion: nil, updateAvailable: false
            )
        ]

        let sections = AgentStoreElevatorLogic.sections(
            items: items,
            categories: categories,
            fallbackCategoryTitle: "其他"
        )

        #expect(sections.map(\.id) == ["engineering", "personal", "legal", "custom"])
        #expect(sections.map(\.title) == ["工程研发", "个人助理", "legal", "其他"])
        #expect(sections[0].items.map(\.name) == ["pr-reviewer"])
        #expect(sections[1].items.map(\.name) == ["daily-briefing"])
    }
}
