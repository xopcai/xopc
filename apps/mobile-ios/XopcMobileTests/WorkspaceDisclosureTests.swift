import XCTest
@testable import XopcMobile

final class WorkspaceDisclosureTests: XCTestCase {
    func testFocusedModeStartsWithTwoCoreTabsAndGrowsOnUnlock() {
        var disclosure = WorkspaceDisclosureState.defaultFocused
        let day0 = SpaceScheduleResolver.resolveMobileTabLayout(
            layout: .empty,
            installedExtensionIDs: [],
            disclosure: disclosure
        )
        XCTAssertEqual(day0.visibleBottomTabs, [.ada, .conversations])

        disclosure.modules.tasks.unlocked = true
        let withWork = SpaceScheduleResolver.resolveMobileTabLayout(
            layout: .empty,
            installedExtensionIDs: [],
            disclosure: disclosure
        )
        XCTAssertEqual(withWork.visibleBottomTabs, [.ada, .conversations, .workbench])

        disclosure.modules.space.unlocked = true
        let withSpace = SpaceScheduleResolver.resolveMobileTabLayout(
            layout: .empty,
            installedExtensionIDs: [],
            disclosure: disclosure
        )
        XCTAssertEqual(withSpace.visibleBottomTabs, [.ada, .conversations, .workbench, .notes, .library])
    }

    func testStandardAndFullPresetsExposeExpectedBottomTabs() {
        let standard = SpaceScheduleResolver.resolveMobileTabLayout(
            layout: .empty,
            installedExtensionIDs: [],
            disclosure: WorkspaceDisclosureState(preset: .standard)
        )
        XCTAssertEqual(standard.visibleBottomTabs, [.ada, .conversations, .workbench, .notes])

        let full = SpaceScheduleResolver.resolveMobileTabLayout(
            layout: .empty,
            installedExtensionIDs: [],
            disclosure: WorkspaceDisclosureState(preset: .full)
        )
        XCTAssertEqual(full.visibleBottomTabs, [.ada, .conversations, .workbench, .notes, .library])
    }
}
