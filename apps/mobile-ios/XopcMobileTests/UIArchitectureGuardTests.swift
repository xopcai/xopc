// swiftlint:disable file_length
import Foundation
import SwiftUI
import Testing
@testable import XopcMobile

/// Architecture guard tests for the unified three-platform mobile design system on iOS.
/// Mirrors HarmonyOS uiInteractionConsistency.test.ts and Android UiArchitectureGuardTest.kt.
struct UIArchitectureGuardTests {
    private static var iosSourceRoot: URL {
        URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent() // XopcMobileTests
            .deletingLastPathComponent() // apps/mobile-ios
            .appendingPathComponent("XopcMobile", isDirectory: true)
    }

    private static func swiftFiles(under relativePath: String) -> [URL] {
        let dir = iosSourceRoot.appendingPathComponent(relativePath, isDirectory: true)
        guard let enumerator = FileManager.default.enumerator(
            at: dir,
            includingPropertiesForKeys: nil,
            options: [.skipsHiddenFiles]
        ) else {
            return []
        }
        return enumerator.compactMap { $0 as? URL }.filter { $0.pathExtension == "swift" }
    }

    @Test func designTokensMatchThreePlatformSpec() {
        #expect(MobileDesignTokens.pagePaddingX == 16)
        #expect(MobileDesignTokens.sheetPaddingX == 20)
        #expect(MobileDesignTokens.radiusXs == 8)
        #expect(MobileDesignTokens.radiusSm == 12)
        #expect(MobileDesignTokens.radiusMd == 16)
        #expect(MobileDesignTokens.radiusLg == 20)
        #expect(MobileDesignTokens.radiusComposer == 24)
        #expect(MobileDesignTokens.buttonHeightSm == 36)
        #expect(MobileDesignTokens.buttonHeightMd == 44)
        #expect(MobileDesignTokens.buttonHeightLg == 48)
    }

    @Test func motionTokensMatchThreePlatformSpecAndRespectReduceMotion() {
        #expect(MobileMotion.microDuration == 0.14)
        #expect(MobileMotion.exitDuration == 0.18)
        #expect(MobileMotion.standardDuration == 0.22)
        #expect(MobileMotion.pagerDuration == 0.23)
        #expect(MobileMotion.emphasisDuration == 0.28)
        #expect(MobileMotion.skeletonDuration == 1.2)

        #expect(MobileMotion.duration(MobileMotion.standardDuration, reduceMotion: false) == 0.22)
        #expect(MobileMotion.duration(MobileMotion.standardDuration, reduceMotion: true) == 0)
        #expect(MobileMotion.animation(MobileMotion.standardDuration, reduceMotion: true) == nil)
        #expect(MobileMotion.animation(MobileMotion.standardDuration, reduceMotion: false) != nil)

        #expect(MobileMotion.pagerAnimated(reduceMotion: false, distance: 1))
        #expect(MobileMotion.pagerAnimated(reduceMotion: false, distance: -1))
        #expect(!MobileMotion.pagerAnimated(reduceMotion: false, distance: 2))
        #expect(!MobileMotion.pagerAnimated(reduceMotion: true, distance: 1))
    }

    @Test func sheetPresetsCoverFourCanonicalLevels() {
        #expect(MobileSheetPreset.allCases.count == 4)
        #expect(MobileSheetPreset.compact.dragIndicator == .visible)
        #expect(MobileSheetPreset.medium.dragIndicator == .visible)
        #expect(MobileSheetPreset.large.dragIndicator == .visible)
        #expect(MobileSheetPreset.immersive.dragIndicator == .hidden)
    }

    @Test func themePresetsInitializeAllSemanticRoles() {
        for preset in MobileThemePreset.allCases {
            for dark in [false, true] {
                let theme = MobileTheme(preset: preset, dark: dark)
                #expect(theme.corner(16) > 0)
                _ = (theme.scrim, theme.dangerSoft, theme.success, theme.successSoft, theme.warningFill, theme.warningForeground)
            }
        }
    }

    @Test func clarificationCardUsesSemanticThemeWithoutHexOrBorderStroke() throws {
        let url = Self.iosSourceRoot.appendingPathComponent("Features/Assistant/ClarificationCard.swift")
        let source = try String(contentsOf: url, encoding: .utf8)
        #expect(!source.contains("Self.hex("), "ClarificationCard must not use hardcoded hex colors")
        #expect(!source.contains(".stroke(palette.border"), "ClarificationCard outer surface must stay borderless")
        #expect(!source.contains(".shadow("), "ClarificationCard must stay shadowless")
    }

    @Test func noResidualNativeSegmentedPickerInFeatures() throws {
        let offenders = try Self.swiftFiles(under: "Features").filter { url in
            let text = try String(contentsOf: url, encoding: .utf8)
            return text.contains(".pickerStyle(.segmented)")
        }.map(\.lastPathComponent)
        #expect(offenders.isEmpty, "Use SegmentedTabs instead of native .pickerStyle(.segmented) in: \(offenders)")
    }

    @Test func noUnguardedDirectEaseWithAnimationInAppOrFeatures() throws {
        let files = Self.swiftFiles(under: "Features") + Self.swiftFiles(under: "App")
        let pattern = try Regex(#"withAnimation\(\.(ease|spring|linear)"#)
        let offenders = try files.filter { url in
            let text = try String(contentsOf: url, encoding: .utf8)
            return text.contains(pattern)
        }.map(\.lastPathComponent)
        #expect(offenders.isEmpty, "Guard animations with MobileMotion.perform or reduceMotion in: \(offenders)")
    }

    @Test func migratedCoreScreensAndSheetsSubscribeToMobileTheme() throws {
        let required = [
            "Features/Profile/FilesView.swift",
            "Features/Assistant/MessageDetailView.swift",
            "Features/Assistant/AgentPicker.swift",
            "Features/Assistant/ReferencePickerView.swift",
            "Features/Assistant/ConversationContextView.swift",
            "Features/Assistant/ExternalIntakeSheet.swift",
            "Features/Assistant/ChatImageGalleryView.swift",
            "Features/Notes/NoteEditorView.swift",
            "Features/Progress/AutomationEditorView.swift",
            "Features/Progress/AutomationConversationView.swift",
            "Features/Progress/AutomationControlSheet.swift",
            "Features/Progress/ProjectManageView.swift",
            "Features/Progress/TaskEditorView.swift",
            "Features/Progress/TaskStatusView.swift"
        ]
        for relative in required {
            let url = Self.iosSourceRoot.appendingPathComponent(relative)
            let text = try String(contentsOf: url, encoding: .utf8)
            #expect(text.contains("mobileTheme"), "\(relative) must subscribe to @Environment(\\.mobileTheme)")
        }
    }

    @Test func unifiedOverflowIconographyAcrossFeaturesAndApp() throws {
        let files = Self.swiftFiles(under: "Features") + Self.swiftFiles(under: "App")
        let offenders = try files.filter { url in
            let text = try String(contentsOf: url, encoding: .utf8)
            return text.contains("\"ellipsis\"")
        }.map(\.lastPathComponent)
        #expect(offenders.isEmpty, "Use \"ellipsis.circle\" instead of bare \"ellipsis\" in: \(offenders)")
    }

    @Test func capabilitiesPlacesSearchAndCreateAtBottom() throws {
        let url = Self.iosSourceRoot.appendingPathComponent("Features/Capabilities/CapabilitiesView.swift")
        let source = try String(contentsOf: url, encoding: .utf8)
        let topSearchPattern = try Regex(#"\.safeAreaInset\(edge:\s*\.top,\s*spacing:\s*0\)\s*\{[\s\S]{0,120}(?:searchField|PageBottomSearchBar|BottomActionSearchBar)"#)
        #expect(!source.contains(topSearchPattern), "CapabilitiesView must not pin search at top")
        #expect(source.contains("BottomActionSearchBar("), "CapabilitiesView skills/connections/agents must dock search + create via BottomActionSearchBar")
        #expect(source.contains("PageBottomSearchBar("), "CapabilitiesView channels must dock search via PageBottomSearchBar")
        #expect(!source.contains(".toolbar {"), "CapabilitiesView must not place create actions in the top navigation bar")
        #expect(!source.contains("MobilePageTitleMenu("), "CapabilitiesView must use a static header title without category menu switching")
        #expect(!source.contains(".tabViewStyle(.page"), "CapabilitiesView must not use horizontal swipe paging across categories")
        let skillSection = try String(source[#require(source.range(of: "var skillDock:")).lowerBound ..< #require(source.range(of: "private struct CapabilityPanelPayload")).lowerBound])
        #expect(!skillSection.contains("SegmentedTabs(") && !skillSection.contains("\"skill-mine\""), "Skills screen must not render top SegmentedTabs or skill-mine tab")
        #expect(
            !skillSection.contains("Button(\"skill_prev\")") && !skillSection.contains("Button(\"skill_next\")"),
            "Skill store must auto-load on scroll instead of showing prev/next buttons"
        )
        #expect(skillSection.contains(".onAppear { loadMoreMarket() }"), "Skill store must auto-load next page when scrolling near bottom")
        let skillDockSection = try String(skillSection[..<#require(skillSection.range(of: "var skillLibrary:")).lowerBound])
        #expect(skillDockSection.contains("\"capability-add-skills\""), "Skills screen must dock skill store button in BottomActionSearchBar")
    }

    @Test func skillStorePageMergesAndDeduplicatesAcrossPages() {
        let itemA = CapabilityCatalogItem(id: "skill-a", name: "Skill A", description: nil, group: "available", avatar: nil)
        let itemB = CapabilityCatalogItem(id: "skill-b", name: "Skill B", description: nil, group: "available", avatar: nil)
        let itemBDupe = CapabilityCatalogItem(id: "skill-b", name: "Skill B Dup", description: nil, group: "available", avatar: nil)
        let itemC = CapabilityCatalogItem(id: "skill-c", name: "Skill C", description: nil, group: "installed", avatar: nil)
        let ops = SkillStorePage.Category(id: "ops", label: "Operations")

        let page1 = SkillStorePage(items: [itemA, itemB], categories: [ops], totalPages: 3, incomplete: false)
        let page2 = SkillStorePage(items: [itemBDupe, itemC], categories: [], totalPages: 3, incomplete: true)

        let first = SkillStorePage.merge(current: nil, incoming: page1, page: 1)
        #expect(first.items.map(\.id) == ["skill-a", "skill-b"])
        #expect(SkillStorePage.hasMore(incoming: page1, page: 1))

        let second = SkillStorePage.merge(current: first, incoming: page2, page: 2)
        #expect(second.items.map(\.id) == ["skill-a", "skill-b", "skill-c"])
        #expect(second.categories == [ops])
        #expect(second.incomplete)
        #expect(SkillStorePage.hasMore(incoming: page2, page: 2))
        #expect(!SkillStorePage.hasMore(incoming: page2, page: 3))
        #expect(!SkillStorePage.hasMore(incoming: SkillStorePage(items: [], categories: [], totalPages: 3, incomplete: false), page: 2))

        let reset = SkillStorePage.merge(
            current: second,
            incoming: SkillStorePage(items: [itemA], categories: [], totalPages: 1, incomplete: false),
            page: 1
        )
        #expect(reset.items.map(\.id) == ["skill-a"])
        #expect(reset.categories == [ops])
        #expect(!reset.incomplete)
    }

    @Test func sharedSkeletonHapticsAndSheetPresetAdoption() throws {
        let progressRow = try String(
            contentsOf: Self.iosSourceRoot.appendingPathComponent("Features/Progress/ProgressRow.swift"),
            encoding: .utf8
        )
        #expect(progressRow.contains("MobileListSkeleton("), "ProgressListSkeleton must delegate to MobileListSkeleton")

        let segmentedTabs = try String(
            contentsOf: Self.iosSourceRoot.appendingPathComponent("Core/Views/SegmentedTabs.swift"),
            encoding: .utf8
        )
        #expect(!segmentedTabs.contains(".sensoryFeedback("), "SegmentedTabs must stay haptic-free on routine tab switches")

        let files = Self.swiftFiles(under: "Features") + Self.swiftFiles(under: "App")
        let presetCalls = try files.reduce(0) { count, url in
            let text = try String(contentsOf: url, encoding: .utf8)
            return count + text.components(separatedBy: "mobileSheetPreset(").count - 1
        }
        #expect(presetCalls >= 30, "Expected at least 30 mobileSheetPreset call sites, found \(presetCalls)")
    }

    @Test func auxiliarySemanticColorsAndSheetDetentsMatchThreePlatformSpec() throws {
        let generatedTokensSource = try String(
            contentsOf: Self.iosSourceRoot.deletingLastPathComponent().appendingPathComponent("Shared/GeneratedTokens.swift"),
            encoding: .utf8
        )
        for hex in ["0x382124", "0xFDECEC", "0x352C22", "0xFFF2D2", "0xFFBC63", "0x734600", "0x66D89A", "0x176141", "0x1A2F24", "0xE6F5EC"] {
            #expect(generatedTokensSource.contains(hex), "GeneratedTokens must define canonical cross-platform RGB \(hex)")
        }

        let sheetSource = try String(
            contentsOf: Self.iosSourceRoot.appendingPathComponent("Core/Views/MobileSheet.swift"),
            encoding: .utf8
        )
        #expect(sheetSource.contains(".fraction(0.72)"), "MobileSheetPreset.medium must align to 0.72")
        #expect(sheetSource.contains(".fraction(0.88)"), "MobileSheetPreset.large must align to 0.88")
        #expect(sheetSource.contains(".fraction(0.94)"), "MobileSheetPreset.immersive must align to 0.94")

        for rel in [
            "Features/Progress/TaskStatusView.swift",
            "Features/Assistant/AssistantActivityView.swift",
            "Features/Assistant/AssistantOptionsView.swift",
            "Features/Assistant/ChatAttachmentPreview.swift"
        ] {
            let text = try String(contentsOf: Self.iosSourceRoot.appendingPathComponent(rel), encoding: .utf8)
            #expect(!text.contains(".presentationDetents("), "\(rel) must use mobileSheetPreset instead of raw .presentationDetents")
        }
    }

    @Test func spaceLibraryAdoptsSharedNavigationAndStates() throws {
        let spaceLibrary = try String(
            contentsOf: Self.iosSourceRoot.appendingPathComponent("Features/Profile/SpaceLibraryView.swift"),
            encoding: .utf8
        )
        #expect(spaceLibrary.contains("MobilePageTitleMenu("), "SpaceLibraryView must switch scopes via top header menu")
        #expect(!spaceLibrary.contains("SegmentedTabs(") && !spaceLibrary.contains("MobilePagePager("), "SpaceLibraryView must not render SegmentedTabs or MobilePagePager")
        #expect(!spaceLibrary.contains(".tabViewStyle(.page"), "SpaceLibraryView must not allow horizontal swipe switching")
        #expect(!spaceLibrary.contains(".pageSelectionSwipe("), "SpaceLibraryView must not fall back to discrete pageSelectionSwipe")
        for rel in [
            "Features/Conversations/ConversationsView.swift",
            "Features/Notes/NotesView.swift",
            "Features/Profile/SpaceLibraryView.swift"
        ] {
            let text = try String(contentsOf: Self.iosSourceRoot.appendingPathComponent(rel), encoding: .utf8)
            #expect(text.contains("MobilePageTitleMenu("), "\(rel) must use MobilePageTitleMenu for manual header switching")
            #expect(!text.contains(".tabViewStyle(.page"), "\(rel) must disable horizontal swipe switching")
        }
        let conversations = try String(
            contentsOf: Self.iosSourceRoot.appendingPathComponent("Features/Conversations/ConversationsView.swift"),
            encoding: .utf8
        )
        #expect(!conversations.contains("case .experts"), "ConversationsView top filter must only expose recent and projects")
        #expect(!conversations.contains("case recent, projects, experts"), "ConversationsView top filter must not expose experts")
        #expect(spaceLibrary.contains("MobileUndoBar("), "SpaceLibraryView must use MobileUndoBar")
        #expect(spaceLibrary.contains("MobileErrorView("), "SpaceLibraryView must use MobileErrorView")
        #expect(spaceLibrary.contains("MobileEmptyState("), "SpaceLibraryView must use MobileEmptyState")
        #expect(spaceLibrary.contains("MobileListSkeleton("), "SpaceLibraryView must use MobileListSkeleton")
        #expect(!spaceLibrary.contains(".sensoryFeedback("), "SpaceLibraryView must stay haptic-free on routine scope switches")
    }
}

extension UIArchitectureGuardTests {
    @Test func auxiliaryViewsAdoptSkeletonsSheetHeadersDynamicTypeAndHaptics() throws {
        for rel in [
            "Features/Profile/ProfileView.swift",
            "Features/Conversations/ConversationsView.swift",
            "Features/Assistant/AssistantOverview.swift",
            "Features/Progress/ProgressRow.swift"
        ] {
            let text = try String(contentsOf: Self.iosSourceRoot.appendingPathComponent(rel), encoding: .utf8)
            #expect(text.contains("MobileListSkeleton("), "\(rel) must delegate skeletons to MobileListSkeleton")
        }

        for rel in [
            "Features/Assistant/ChatAttachmentPreview.swift",
            "Features/Assistant/MessageDetailView.swift"
        ] {
            let text = try String(contentsOf: Self.iosSourceRoot.appendingPathComponent(rel), encoding: .utf8)
            #expect(text.contains("MobileSheetHeader("), "\(rel) must adopt MobileSheetHeader")
        }

        let dynamicTypeFiles = [
            "Features/Assistant/ClarificationCard.swift",
            "Features/Assistant/ClarificationWizard.swift",
            "Features/Assistant/AssistantOptionsView.swift",
            "Features/Assistant/AssistantComposer.swift",
            "Features/Assistant/ChatResultCapsuleLabel.swift",
            "Features/Assistant/MessageBubble.swift",
            "Features/Progress/ProgressView.swift",
            "Features/Conversations/ConversationsView.swift",
            "Features/Settings/GatewayProfilesView.swift"
        ]
        for rel in dynamicTypeFiles {
            let text = try String(contentsOf: Self.iosSourceRoot.appendingPathComponent(rel), encoding: .utf8)
            #expect(!text.contains(".font(.system(size:"), "\(rel) must use semantic Dynamic Type styles instead of fixed .font(.system(size:))")
        }

        let bubble = try String(
            contentsOf: Self.iosSourceRoot.appendingPathComponent("Features/Assistant/MessageBubble.swift"),
            encoding: .utf8
        )
        #expect(!bubble.contains(".sensoryFeedback("), "MessageBubble must stay haptic-free on routine tap actions like copy")
    }

    @Test func transparentHeadersWithCapsuleChromeAcrossPages() throws {
        let theme = try String(
            contentsOf: Self.iosSourceRoot.appendingPathComponent("Core/Views/MobileTheme.swift"),
            encoding: .utf8
        )
        #expect(theme.contains("struct MobileHeaderTitlePill"), "MobileTheme must define capsule MobileHeaderTitlePill")
        #expect(theme.contains("struct MobileHeaderIconButton"), "MobileTheme must define circular capsule MobileHeaderIconButton")
        #expect(theme.contains(".frame(minHeight: 44)"), "MobileTheme header capsules must align to 44pt height")
        #expect(theme.contains("var size: CGFloat = 44"), "MobileTheme circular header icons must default to 44pt")
        #expect(theme.contains(".toolbarBackground(.hidden, for: .navigationBar)"), "mobilePageTitle must keep navigation bar transparent")
        #expect(theme.contains("scrollEdgeEffectHidden(true, for: .top)"), "mobilePageTitle must hide top scroll edge effect on iOS 26+")

        let segmented = try String(
            contentsOf: Self.iosSourceRoot.appendingPathComponent("Core/Views/SegmentedTabs.swift"),
            encoding: .utf8
        )
        #expect(segmented.contains(".frame(minHeight: 44).background(theme.panel, in: Capsule())"), "MobilePageTitleMenu must render inside a 44pt capsule pill")

        let assistantSources = try [
            "Features/Assistant/AssistantView.swift",
            "Features/Assistant/AssistantView+Lifecycle.swift",
            "Features/Assistant/AssistantView+HeaderAndComposer.swift"
        ].map {
            try String(contentsOf: Self.iosSourceRoot.appendingPathComponent($0), encoding: .utf8)
        }.joined(separator: "\n")
        #expect(!assistantSources.contains("mobileTheme.canvas.ignoresSafeArea(edges: .top)"), "AssistantView floating header must remain transparent")
        #expect(assistantSources.contains("ChatComposerContextDock("), "AssistantView must dock context chips above the composer")

        let taskDetail = try [
            "Features/Progress/TaskDetailView.swift",
            "Features/Progress/TaskDetailView+Actions.swift"
        ].map { try String(contentsOf: Self.iosSourceRoot.appendingPathComponent($0), encoding: .utf8) }.joined(separator: "\n")
        #expect(!taskDetail.contains("mobileTheme.canvas.ignoresSafeArea(edges: .top)"), "TaskDetailView chat header must stay transparent and floating")
        #expect(taskDetail.contains("ChatHeaderBarLayout("), "TaskDetailView chat header must use ChatHeaderBarLayout")
        #expect(taskDetail.contains("task-chat-title-pill"), "TaskDetailView chat header must render its title inside a floating capsule")
        #expect(taskDetail.contains("extraTopClearance: 60"), "TaskDetailView must pass top clearance for the floating header")
        #expect(taskDetail.contains("ChatComposerContextDock("), "TaskDetailView must dock task details above the composer")
    }

    @Test func secondaryPagesAdoptUnifiedCapsuleHeaders() throws {
        let automations = try String(
            contentsOf: Self.iosSourceRoot.appendingPathComponent("Features/Progress/AutomationsView.swift"),
            encoding: .utf8
        )
        #expect(!automations.contains(".mobilePlainPageTitle("), "AutomationsView must use capsule mobilePageTitle instead of plain text")

        let spaceHeader = try String(
            contentsOf: Self.iosSourceRoot.appendingPathComponent("Features/Spaces/SpaceContainerHeader.swift"),
            encoding: .utf8
        )
        #expect(spaceHeader.contains("ChatHeaderBarLayout(") && spaceHeader.contains("in: Capsule()"), "SpaceContainerHeader must use centered capsule chrome")

        let vault = try String(
            contentsOf: Self.iosSourceRoot.appendingPathComponent("Features/Settings/BrowserVaultSettingsView.swift"),
            encoding: .utf8
        )
        #expect(vault.contains(".mobilePageTitle("), "BrowserVaultSettingsView must adopt mobilePageTitle")

        let noteDetail = try String(
            contentsOf: Self.iosSourceRoot.appendingPathComponent("Features/Notes/NoteDetailView.swift"),
            encoding: .utf8
        )
        #expect(noteDetail.contains(".mobilePageTitle("), "NoteDetailView must adopt mobilePageTitle")

        let cloudSignIn = try String(
            contentsOf: Self.iosSourceRoot.appendingPathComponent("Features/Settings/CloudSignInScreen.swift"),
            encoding: .utf8
        )
        #expect(cloudSignIn.contains("MobileHeaderTitlePill(") && cloudSignIn.contains("ChatHeaderBarLayout("), "CloudSignInScreen must use floating capsule header chrome")
    }

    @Test func collectionHeadersUsePageTitleFilters() throws {
        let progress = try [
            "Features/Progress/ProgressView.swift",
            "Features/Progress/ProjectsView.swift"
        ].map { try String(contentsOf: Self.iosSourceRoot.appendingPathComponent($0), encoding: .utf8) }.joined(separator: "\n")
        #expect(progress.contains("identifier: \"tasks-filter-menu\""), "TasksView must switch filters via header MobilePageTitleMenu")
        #expect(progress.contains("identifier: \"projects-filter-menu\""), "ProjectsView must switch filters via header MobilePageTitleMenu")
        #expect(!progress.contains("SegmentedTabs(") && !progress.contains("MobilePagePager("), "TasksView and ProjectsView must not render SegmentedTabs or MobilePagePager")

        let notes = try String(
            contentsOf: Self.iosSourceRoot.appendingPathComponent("Features/Notes/NotesView.swift"),
            encoding: .utf8
        )
        #expect(notes.contains("identifier: \"notes-page-menu\""), "NotesView must switch status filters via header MobilePageTitleMenu")
        #expect(!notes.contains("SegmentedTabs(") && !notes.contains("MobilePagePager("), "NotesView must not render SegmentedTabs or MobilePagePager")

        let automations = try String(
            contentsOf: Self.iosSourceRoot.appendingPathComponent("Features/Progress/AutomationsView.swift"),
            encoding: .utf8
        )
        #expect(automations.contains("accessibilityIdentifier(\"automation-filter-button\")"), "AutomationsView must switch filters via header filter popover")
        #expect(automations.contains("DockCreateButton("), "AutomationsView must dock create action in BottomActionSearchBar")
        #expect(!automations.contains("trailingHeaderCapsule"), "AutomationsView must not combine create button into top-right header capsule")
        #expect(!automations.contains("SegmentedTabs(") && !automations.contains("MobilePagePager("), "AutomationsView must not render SegmentedTabs or MobilePagePager")

        let schedule = try String(
            contentsOf: Self.iosSourceRoot.appendingPathComponent("Features/Assistant/ChatScheduleSheetView.swift"),
            encoding: .utf8
        )
        #expect(schedule.contains("accessibilityIdentifier(\"chat-schedule-pager\")"), "ChatScheduleSheetView must support horizontal swipe tab switching")
    }

    @Test func subPagesAdoptPageBottomSearchBar() throws {
        for rel in [
            "Features/Profile/FilesView.swift",
            "Features/Capabilities/CapabilitiesView.swift",
            "Features/Profile/SpaceLibraryView.swift",
            "Features/Profile/ProfileView.swift",
            "App/AppRootView.swift"
        ] {
            let text = try String(contentsOf: Self.iosSourceRoot.appendingPathComponent(rel), encoding: .utf8)
            #expect(text.contains("PageBottomSearchBar("), "\(rel) must adopt bottom PageBottomSearchBar")
            #expect(!text.contains("PageSearchField("), "\(rel) must not render top PageSearchField")
            #expect(!text.contains("PageSearchButton("), "\(rel) must not render top PageSearchButton")
        }

        let allFeatureAndApp = Self.swiftFiles(under: "Features") + Self.swiftFiles(under: "App")
        for url in allFeatureAndApp {
            let text = try String(contentsOf: url, encoding: .utf8)
            #expect(!text.contains("struct PageSearchField"), "Legacy PageSearchField must be removed from \(url.lastPathComponent)")
            #expect(!text.contains("struct PageSearchButton"), "Legacy PageSearchButton must be removed from \(url.lastPathComponent)")
        }

        let profile = try String(
            contentsOf: Self.iosSourceRoot.appendingPathComponent("Features/Profile/ProfileView.swift"),
            encoding: .utf8
        )
        #expect(!profile.contains("topSearchBar"), "ProfileView must not render topSearchBar")
        #expect(profile.contains("openID: \"about-you-search-toggle\""), "ProfileView must dock bottom PageBottomSearchBar")

        let library = try String(
            contentsOf: Self.iosSourceRoot.appendingPathComponent("Features/Profile/SpaceLibraryView.swift"),
            encoding: .utf8
        )
        #expect(!library.contains("if onOpenSidebar == nil {\n                        PageBottomSearchBar"),
                "SpaceLibraryView must render PageBottomSearchBar in both root-tab and standalone modes")
        #expect(library.contains("hasTabBarBelow: onOpenSidebar != nil"),
                "SpaceLibraryView must pass hasTabBarBelow to PageBottomSearchBar")

        let pageSearch = try String(
            contentsOf: Self.iosSourceRoot.appendingPathComponent("Core/Views/PageBottomSearchBar.swift"),
            encoding: .utf8
        )
        #expect(pageSearch.contains("var hasTabBarBelow = false"), "PageBottomSearchBar must support root-tab mode")
        #expect(pageSearch.contains("var tabBarClearance: CGFloat = 0"), "PageBottomSearchBar must accept tabBarClearance")
    }

    @Test func collectionPagesAdoptUnifiedBottomActionSearchBar() throws {
        let dockActionPages = [
            "Features/Conversations/ConversationsView.swift",
            "Features/Notes/NotesView.swift",
            "Features/Progress/ProjectsView.swift",
            "Features/Progress/ProgressView.swift",
            "Features/Progress/AutomationsView.swift",
            "Features/Spaces/SpacesHubView.swift",
            "Features/Capabilities/CapabilitiesView.swift",
            "Features/Profile/FilesView.swift"
        ]
        for rel in dockActionPages {
            let text = try String(contentsOf: Self.iosSourceRoot.appendingPathComponent(rel), encoding: .utf8)
            #expect(text.contains("BottomActionSearchBar("), "\(rel) must adopt BottomActionSearchBar")
            #expect(text.contains("ActiveSearchChip("), "\(rel) must adopt ActiveSearchChip")
        }

        for rel in ["Features/Progress/ProjectsView.swift", "Features/Progress/ProgressView.swift",
                    "Features/Spaces/SpacesHubView.swift", "Features/Capabilities/CapabilitiesView.swift"]
        {
            let text = try String(contentsOf: Self.iosSourceRoot.appendingPathComponent(rel), encoding: .utf8)
            #expect(!text.contains("ToolbarItem(placement: .topBarTrailing)"), "\(rel) must not place create actions in top-right toolbar")
            #expect(!text.contains("ToolbarItemGroup(placement: .topBarTrailing)"), "\(rel) must not place create actions in top-right toolbar")
        }

        let filesSource = try String(contentsOf: Self.iosSourceRoot.appendingPathComponent("Features/Profile/FilesView.swift"), encoding: .utf8)
        let filesListSection = filesSource.components(separatedBy: "struct FilePreviewView").first ?? filesSource
        #expect(!filesListSection.contains("ToolbarItem(placement: .topBarTrailing)"), "FilesView/FileFolderView must dock upload at bottom")

        let appRoot = try String(contentsOf: Self.iosSourceRoot.appendingPathComponent("App/AppRootView.swift"), encoding: .utf8)
        #expect(appRoot.contains("tabSearchDismissToken"), "AppRootView must sync tab search dismissal via tabSearchDismissToken")
        #expect(appRoot.contains("librarySearchOpen"), "AppRootView must track librarySearchOpen for root Library tab")
        #expect(appRoot.contains("appState.selectedTab != .library"), "AppRootView must exclude .library from dockSearchAvailable")

        let states = try String(contentsOf: Self.iosSourceRoot.appendingPathComponent("Core/Views/MobileStates.swift"), encoding: .utf8)
        let barSection = try String(states[#require(states.range(of: "struct BottomActionSearchBar")).lowerBound...])
        #expect(barSection.contains(".frame(maxWidth: .infinity, alignment: .center)"))
        #expect(!barSection.contains("Spacer("))
        #expect(barSection.contains("var clearID = \"bottom-search-clear\""))
        #expect(barSection.contains("var tabBarClearance: CGFloat = 0"))
        #expect(barSection.contains("var systemImage = \"plus\""))
    }

    @Test func morePageFlattensCapabilitiesWithDedicatedIcons() throws {
        let rootSource = try String(
            contentsOf: Self.iosSourceRoot.appendingPathComponent("App/AppRootView.swift"),
            encoding: .utf8
        )
        #expect(!rootSource.contains("more-capabilities"), "More page must not collapse capabilities into a single card")
        #expect(!rootSource.contains("MoreCapabilities"), "More page must not reference removed MoreCapabilities icon")
        let assetsDir = Self.iosSourceRoot.appendingPathComponent("Resources/Assets.xcassets", isDirectory: true)
        for (entryID, iconName) in [
            ("more-capability-skills", "MoreSkills"),
            ("more-capability-connections", "MoreConnections"),
            ("more-capability-devices", "MoreDevices"),
            ("more-capability-agents", "MoreAgents"),
            ("more-capability-channels", "MoreChannels")
        ] {
            #expect(rootSource.contains(entryID), "More page must flatten \(entryID)")
            #expect(rootSource.contains("\"\(iconName)\""), "More page must use dedicated \(iconName) icon")
            let glyphURL = assetsDir.appendingPathComponent("\(iconName).imageset/glyph.svg")
            #expect(FileManager.default.fileExists(atPath: glyphURL.path), "\(iconName) asset must exist")
        }
        #expect(!rootSource.contains("more-goals"), "More page must merge goals into about-you")
        #expect(!rootSource.contains("more-edit-tabs"), "More page must move bottom bar customization to Settings")

        let settingsSource = try String(
            contentsOf: Self.iosSourceRoot.appendingPathComponent("Features/Settings/AppPreferencesView.swift"),
            encoding: .utf8
        )
        #expect(!settingsSource.contains("settings-share-history"), "Settings must not duplicate ShareCenter from More")
        #expect(!settingsSource.contains("FilesView(configuration: configuration)"), "Settings must not duplicate Files from Library")
        #expect(settingsSource.contains("settings-bottom-bar"), "Settings must host Bottom Navigation Bar customization")
        #expect(settingsSource.contains("initialSection: 2"), "Settings memory entry must open Memory settings tab directly")
    }

    @Test func markdownPartViewStaysBorderless() throws {
        let markdownPart = try String(
            contentsOf: Self.iosSourceRoot.appendingPathComponent("Features/Assistant/MarkdownPartView.swift"),
            encoding: .utf8
        )
        #expect(!markdownPart.contains(".border("), "MarkdownPartView must stay free of decorative .border() strokes")
        #expect(!markdownPart.contains(".stroke("), "MarkdownPartView must stay free of decorative .stroke() outlines")
    }

    @Test func sideChatAlignsTimelineAndComposerWithMainChat() throws {
        let sideChat = try String(
            contentsOf: Self.iosSourceRoot.appendingPathComponent("Features/Assistant/SideChatSheetView.swift"),
            encoding: .utf8
        )
        #expect(sideChat.contains("MessageBubble("), "SideChatSheetView must reuse MessageBubble for message rendering")
        #expect(sideChat.contains("LiveExecutionStatusBar("), "SideChatSheetView must reuse LiveExecutionStatusBar for running state")
        #expect(sideChat.contains("ClarificationCard("), "SideChatSheetView must reuse ClarificationCard for clarifications")
        #expect(sideChat.contains("AttachmentPickerModifier("), "SideChatSheetView must support attachments like main chat")
        #expect(sideChat.contains("ChatComposerShell("), "SideChatSheetView must share ChatComposerShell with main chat")
        #expect(sideChat.contains("ComposerAttachmentStrip("), "SideChatSheetView must share ComposerAttachmentStrip with main chat")
        #expect(sideChat.contains("ComposerSendButton("), "SideChatSheetView must share ComposerSendButton with main chat")
        #expect(sideChat.contains("ComposerStopButton("), "SideChatSheetView must share ComposerStopButton with main chat")
        let sideShellRange = try #require(sideChat.range(of: "ChatComposerShell("))
        let sideAttachmentRange = try #require(sideChat.range(of: "ComposerAttachmentStrip("))
        #expect(sideAttachmentRange.lowerBound > sideShellRange.lowerBound,
                "SideChatSheetView must host ComposerAttachmentStrip inside ChatComposerShell header")

        let composer = try String(
            contentsOf: Self.iosSourceRoot.appendingPathComponent("Features/Assistant/AssistantComposer.swift"),
            encoding: .utf8
        )
        #expect(composer.contains("ComposerStopButton("),
                "AssistantComposer must render ComposerStopButton as the active-run abort control")
        let activity = try String(
            contentsOf: Self.iosSourceRoot.appendingPathComponent("Features/Assistant/AssistantActivityView.swift"),
            encoding: .utf8
        )
        #expect(!activity.contains("assistant-live-stop"),
                "LiveExecutionStatusBar must remain display-only without a duplicate stop pill")
        #expect(composer.contains("header: { composerHeader }"),
                "AssistantComposer must render composerHeader inside ChatComposerShell")
        let composerHeaderRange = try #require(composer.range(of: "private var composerHeader"))
        let composerAttachmentRange = try #require(composer.range(of: "ComposerAttachmentStrip(attachments: $attachments)"))
        #expect(composerAttachmentRange.lowerBound > composerHeaderRange.lowerBound,
                "AssistantComposer must host ComposerAttachmentStrip inside composerHeader, not above the shell")
    }

    @Test func liveExecutionDrawerRevealsInPlaceWithoutTopEdgeSlide() throws {
        let activity = try String(
            contentsOf: Self.iosSourceRoot.appendingPathComponent("Features/Assistant/AssistantActivityView.swift"),
            encoding: .utf8
        )
        #expect(activity.contains("MobileDisclosureReveal("),
                "LiveExecutionStatusBar must expand LiveExecutionDetailDrawer via MobileDisclosureReveal")
        #expect(!activity.contains(".move(edge: .top)"),
                "LiveExecutionDetailDrawer must not use .move(edge: .top), which slides in from the enclosing container's top")
    }

    @Test func chatComposerFocusPathAvoidsTimelineRebuildAndControlTeardown() throws {
        let composer = try String(
            contentsOf: Self.iosSourceRoot.appendingPathComponent("Features/Assistant/AssistantComposer.swift"),
            encoding: .utf8
        )
        #expect(composer.contains("ComposerShellLayout("),
                "ChatComposerShell must use ComposerShellLayout to keep leading/input/trailing identities stable across focus")
        #expect(!composer.contains("AnyLayout(VStackLayout"),
                "ChatComposerShell must not tear down and recreate controls via AnyLayout + conditional branches on focus")

        let timeline = try String(
            contentsOf: Self.iosSourceRoot.appendingPathComponent("Features/Assistant/AssistantView+Timeline.swift"),
            encoding: .utf8
        )
        #expect(timeline.contains("TimelineMessageBubbleHost"),
                "Timeline must guard MessageBubble behind an Equatable host to skip unchanged rows on composer focus")
        #expect(timeline.contains(".equatable()"),
                "TimelineMessageBubbleHost must be wrapped with .equatable()")

        let assistantView = try String(
            contentsOf: Self.iosSourceRoot.appendingPathComponent("Features/Assistant/AssistantView.swift"),
            encoding: .utf8
        )
        #expect(!assistantView.contains("@State var timelineHeight"),
                "timelineHeight must live in ChatReadingHistory instead of @State to avoid full timeline rebuilds on keyboard resize")
    }

    @Test func customFloatingMenusUseUnifiedProposalAChrome() throws {
        let sheet = try String(
            contentsOf: Self.iosSourceRoot.appendingPathComponent("Core/Views/MobileSheet.swift"),
            encoding: .utf8
        )
        #expect(sheet.contains("struct MobileFloatingMenuScrim"), "MobileSheet must define MobileFloatingMenuScrim")
        #expect(sheet.contains("struct MobileFloatingMenuDangerDivider"), "MobileSheet must define MobileFloatingMenuDangerDivider")
        #expect(sheet.contains("func mobileFloatingMenuSurface()"), "MobileSheet must define mobileFloatingMenuSurface()")

        let sidebarSections = try String(
            contentsOf: Self.iosSourceRoot.appendingPathComponent("App/ChatSidebarView+Sections.swift"),
            encoding: .utf8
        )
        #expect(sidebarSections.contains("MobileFloatingMenuScrim("), "Sidebar overlays must use MobileFloatingMenuScrim")
        #expect(sidebarSections.contains(".mobileFloatingMenuSurface()"), "Sidebar menu must use mobileFloatingMenuSurface()")
        #expect(!sidebarSections.contains("Color.clear.contentShape(Rectangle())"), "Sidebar overlays must not use clear unframed scrims")

        let displayOptions = try String(
            contentsOf: Self.iosSourceRoot.appendingPathComponent("App/ChatSidebarDisplayOptions.swift"),
            encoding: .utf8
        )
        #expect(displayOptions.contains(".mobileFloatingMenuSurface()"), "SidebarDisplayOptionsMenu must use mobileFloatingMenuSurface()")

        let appRoot = try String(
            contentsOf: Self.iosSourceRoot.appendingPathComponent("App/AppRootView.swift"),
            encoding: .utf8
        )
        let moreOverlay = appRoot.components(separatedBy: "private func moreMenuOverlay").dropFirst().first ?? ""
        #expect(moreOverlay.contains("MobileFloatingMenuScrim("), "moreMenuOverlay must use MobileFloatingMenuScrim")
        #expect(moreOverlay.contains(".mobileFloatingMenuSurface()"), "moreMenuOverlay must use mobileFloatingMenuSurface()")
    }

    @Test func capabilityPanelUsesStructuredSkeletonAndInlineLoading() throws {
        let capabilities = try String(
            contentsOf: Self.iosSourceRoot.appendingPathComponent("Features/Capabilities/CapabilitiesView.swift"),
            encoding: .utf8
        )
        let panelSection = try String(capabilities[#require(capabilities.range(of: "struct CapabilitySettingsPanel")).lowerBound...])
        #expect(panelSection.contains("MobilePanelSkeleton()"), "CapabilitySettingsPanel must use MobilePanelSkeleton")
        #expect(panelSection.contains("MobilePanelFooterSkeleton()"), "CapabilitySettingsPanel must use MobilePanelFooterSkeleton")
        #expect(panelSection.contains("MobilePulsingDot("), "CapabilitySettingsPanel must use MobilePulsingDot for polling")
        #expect(panelSection.contains("MobileSubmittingHairline()"), "CapabilitySettingsPanel must show submitting hairline")
        #expect(!panelSection.contains("ProgressListSkeleton()"), "CapabilitySettingsPanel must not use generic ProgressListSkeleton")
        #expect(!panelSection.contains("LoopiIcon("), "CapabilitySettingsPanel must not render LoopiIcon")
    }

    @Test func conversationsListRendersIndividualSpacedRowCards() throws {
        let conversations = try String(
            contentsOf: Self.iosSourceRoot.appendingPathComponent("Features/Conversations/ConversationsView.swift"),
            encoding: .utf8
        )
        #expect(conversations.contains("let rowIsLast = !isExpanded"), "ConversationsView must give each conversation its own card bottom")
        #expect(conversations.contains("groupRowShape(isFirst: true, isLast: rowIsLast)"), "ConversationsView must give each conversation rounded top corners")
        #expect(conversations.contains("bottom: isExpanded || isLastInSection ? 0 : MobileDesignTokens.itemGap"), "ConversationsView must separate conversation rows with itemGap")
        #expect(!conversations.contains("isFirst: itemIndex == 0"), "ConversationsView must not fuse sibling conversations across a section")
    }
}

extension UIArchitectureGuardTests {
    @Test func noDecorativeBordersOrShadowsInAppOrFeatures() throws {
        let dockCoreFiles = [
            "Core/Views/MobileTheme.swift",
            "Core/Views/MobileStates.swift",
            "Core/Views/PageBottomSearchBar.swift"
        ].map { Self.iosSourceRoot.appendingPathComponent($0) }
        let files = Self.swiftFiles(under: "Features") + Self.swiftFiles(under: "App")
        let shadowOffenders = try (files + dockCoreFiles).filter { url in
            try String(contentsOf: url, encoding: .utf8).contains(".shadow(")
        }.map(\.lastPathComponent)
        #expect(shadowOffenders.isEmpty, "Use flat layered surface colors instead of .shadow() in: \(shadowOffenders)")

        let borderOffenders = try files.filter { url in
            let text = try String(contentsOf: url, encoding: .utf8)
            return text.contains(".strokeBorder(") || text.contains(".textFieldStyle(.roundedBorder)")
        }.map(\.lastPathComponent)
        #expect(borderOffenders.isEmpty, "Use borderless layered surface colors instead of decorative borders in: \(borderOffenders)")
    }

    @Test func notesAndSkillFilterStripsScrollInsideListBehindFloatingHeader() throws {
        let notes = try String(
            contentsOf: Self.iosSourceRoot.appendingPathComponent("Features/Notes/NotesView.swift"),
            encoding: .utf8
        )
        let listRange = try #require(notes.range(of: "List {"))
        let tagStripRange = try #require(notes.range(of: "NotesTagFilterStrip("))
        #expect(tagStripRange.lowerBound > listRange.lowerBound,
                "NotesView must render NotesTagFilterStrip inside List so content scrolls behind the floating header")

        let capabilities = try String(
            contentsOf: Self.iosSourceRoot.appendingPathComponent("Features/Capabilities/CapabilitiesView.swift"),
            encoding: .utf8
        )
        let skillSection = try String(
            capabilities[#require(capabilities.range(of: "var skillLibrary: some View")).lowerBound...]
        )
        #expect(skillSection.contains("ElevatorCategoryBar("),
                "CapabilitiesView.skillLibrary must render pinned ElevatorCategoryBar for elevator category navigation")
        #expect(capabilities.contains("\"capability-connections-elevator-bar\""),
                "CapabilitiesView must render pinned ElevatorCategoryBar for connections")
        let connectApps = try String(
            contentsOf: Self.iosSourceRoot.appendingPathComponent("Features/Capabilities/ConnectAppsSheet.swift"),
            encoding: .utf8
        )
        #expect(connectApps.contains("ElevatorCategoryBar("),
                "ConnectAppsSheet must render pinned ElevatorCategoryBar for elevator category navigation")
    }

    @Test func adaChatUsesThinkingBubbleWithoutAbortControls() throws {
        let timeline = try String(
            contentsOf: Self.iosSourceRoot.appendingPathComponent("Features/Assistant/AssistantView+Timeline.swift"),
            encoding: .utf8
        )
        #expect(timeline.contains("AdaThinkingBubbleView("),
                "Ada chat must render AdaThinkingBubbleView instead of LiveExecutionStatusBar")
        #expect(!timeline.contains("isAssistantConversation: true"),
                "Ada chat must not render LiveExecutionStatusBar or thinking/execution steps")
        #expect(timeline.contains("canStopRun: !isAssistantConversation &&"),
                "Ada chat message menu must not expose stop/abort action")

        let headerAndComposer = try String(
            contentsOf: Self.iosSourceRoot.appendingPathComponent("Features/Assistant/AssistantView+HeaderAndComposer.swift"),
            encoding: .utf8
        )
        #expect(headerAndComposer.contains("onStop: isAssistantConversation ? nil :"),
                "Ada composer must disable abort/stop button while keeping stop for ordinary agents")
    }
}
