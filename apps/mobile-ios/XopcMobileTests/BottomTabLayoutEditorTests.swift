import XCTest
@testable import XopcMobile

final class BottomTabLayoutEditorTests: XCTestCase {
    private let installed: Set<String> = ["brief", "bills", "habits"]

    func testPinReplacingSpecificNativeTabDisplacesThatTab() {
        let updated = BottomTabLayoutEditor.pinSpace(
            layout: .empty,
            extensionID: "brief",
            displacedNativeTab: .notes
        )
        XCTAssertEqual(updated.mobilePins.map(\.extensionId), ["brief"])
        XCTAssertEqual(updated.replacedMobileTabs, [.notes])

        let resolved = SpaceScheduleResolver.resolveMobileTabLayout(
            layout: updated,
            installedExtensionIDs: installed
        )
        XCTAssertEqual(resolved.visibleBottomTabs, [.ada, .conversations, .automations, .library, .pinnedSpace("brief")])
        XCTAssertEqual(resolved.relocatedCoreTabs, [.notes])
    }

    func testDropEvaluationProtectsAdaHandlesFullSlotsAndReplacesPinned() {
        let twoPins = BottomTabLayoutEditor.pinSpace(
            layout: BottomTabLayoutEditor.pinSpace(layout: .empty, extensionID: "brief", displacedNativeTab: .library),
            extensionID: "bills",
            displacedNativeTab: .notes
        )

        XCTAssertEqual(
            BottomTabLayoutEditor.evaluateDrop(layout: twoPins, draggedExtensionID: "habits", hoveredTab: .ada, installedExtensionIDs: installed),
            .lockedAda
        )
        XCTAssertEqual(
            BottomTabLayoutEditor.evaluateDrop(layout: twoPins, draggedExtensionID: "habits", hoveredTab: .conversations, installedExtensionIDs: installed),
            .slotsFull
        )
        XCTAssertEqual(
            BottomTabLayoutEditor.evaluateDrop(layout: twoPins, draggedExtensionID: "habits", hoveredTab: .pinnedSpace("brief"), installedExtensionIDs: installed),
            .replacePinned(slot: 0, existingExtensionID: "brief")
        )
        XCTAssertEqual(
            BottomTabLayoutEditor.evaluateDrop(layout: twoPins, draggedExtensionID: "brief", hoveredTab: .pinnedSpace("bills"), installedExtensionIDs: installed),
            .swapPinned
        )

        let replaced = BottomTabLayoutEditor.applyDrop(
            layout: twoPins,
            draggedExtensionID: "habits",
            hoveredTab: .pinnedSpace("brief"),
            installedExtensionIDs: installed
        )
        XCTAssertEqual(replaced?.mobilePins.map(\.extensionId), ["habits", "bills"])
        XCTAssertEqual(replaced?.replacedMobileTabs, [.library, .notes])

        let swapped = BottomTabLayoutEditor.applyDrop(
            layout: twoPins,
            draggedExtensionID: "brief",
            hoveredTab: .pinnedSpace("bills"),
            installedExtensionIDs: installed
        )
        XCTAssertEqual(swapped?.mobilePins.map(\.extensionId), ["bills", "brief"])
    }

    func testRestoreRelocatedNativeTabSwapsOrUnpinsCleanly() {
        let twoPins = BottomTabLayoutEditor.pinSpace(
            layout: BottomTabLayoutEditor.pinSpace(layout: .empty, extensionID: "brief", displacedNativeTab: .library),
            extensionID: "bills",
            displacedNativeTab: .notes
        )

        // Swap relocated .library back in by moving .conversations to sidebar (keeps both pinned spaces)
        let swappedNative = BottomTabLayoutEditor.restoreRelocatedNativeTab(
            layout: twoPins,
            nativeTab: .library,
            replaceVisibleNativeTab: .conversations
        )
        XCTAssertEqual(swappedNative.mobilePins.map(\.extensionId), ["brief", "bills"])
        XCTAssertEqual(swappedNative.replacedMobileTabs, [.conversations, .notes])

        // Restore without selecting another native tab -> unpins last space and restores .library
        let restored = BottomTabLayoutEditor.restoreRelocatedNativeTab(
            layout: twoPins,
            nativeTab: .library,
            replaceVisibleNativeTab: nil
        )
        XCTAssertEqual(restored.mobilePins.map(\.extensionId), ["brief"])
        XCTAssertEqual(restored.replacedMobileTabs, [.notes])
    }

    func testUnpinAndResetRestoreDefaults() {
        let twoPins = BottomTabLayoutEditor.pinSpace(
            layout: BottomTabLayoutEditor.pinSpace(layout: .empty, extensionID: "brief", displacedNativeTab: .library),
            extensionID: "bills",
            displacedNativeTab: .notes
        )
        let afterUnpin = BottomTabLayoutEditor.unpinSpace(layout: twoPins, extensionID: "brief")
        XCTAssertEqual(afterUnpin.mobilePins.map(\.extensionId), ["bills"])
        XCTAssertEqual(afterUnpin.mobilePins.map(\.slot), [0])
        XCTAssertEqual(afterUnpin.replacedMobileTabs, [.library])

        let reset = BottomTabLayoutEditor.resetToDefault(layout: twoPins)
        XCTAssertTrue(reset.mobilePins.isEmpty)
        XCTAssertTrue(reset.replacedMobileTabs.isEmpty)
        XCTAssertTrue(reset.mobileTabOrder.isEmpty)
    }

    func testDragReordersNativeTabs() {
        XCTAssertFalse(BottomTabLayoutEditor.hasCustomization(.empty))

        let reorderedNative = BottomTabLayoutEditor.reorderVisibleTab(
            layout: .empty,
            draggedTab: .notes,
            targetIndex: 1,
            installedExtensionIDs: installed
        )
        XCTAssertTrue(BottomTabLayoutEditor.hasCustomization(reorderedNative))
        XCTAssertEqual(
            SpaceScheduleResolver.resolveMobileTabLayout(layout: reorderedNative, installedExtensionIDs: installed).visibleBottomTabs,
            [.ada, .notes, .conversations, .automations, .library]
        )
    }

    func testDragInAddsAndDragOutShrinksWithinBounds() throws {
        // Drag out shrinks 5 -> 4 -> 3 -> 2 and refuses < 2
        let four = BottomTabLayoutEditor.removeVisibleTabFromBottomBar(layout: .empty, draggedTab: .library, installedExtensionIDs: installed)
        XCTAssertNotNil(four)
        XCTAssertEqual(
            try SpaceScheduleResolver.resolveMobileTabLayout(layout: XCTUnwrap(four), installedExtensionIDs: installed).visibleBottomTabs,
            [.ada, .conversations, .notes, .automations]
        )
        let three = try XCTUnwrap(BottomTabLayoutEditor.removeVisibleTabFromBottomBar(layout: XCTUnwrap(four), draggedTab: .automations, installedExtensionIDs: installed))
        XCTAssertEqual(
            SpaceScheduleResolver.resolveMobileTabLayout(layout: three, installedExtensionIDs: installed).visibleBottomTabs,
            [.ada, .conversations, .notes]
        )
        let two = try XCTUnwrap(BottomTabLayoutEditor.removeVisibleTabFromBottomBar(layout: three, draggedTab: .notes, installedExtensionIDs: installed))
        XCTAssertEqual(
            SpaceScheduleResolver.resolveMobileTabLayout(layout: two, installedExtensionIDs: installed).visibleBottomTabs,
            [.ada, .conversations]
        )
        XCTAssertNil(BottomTabLayoutEditor.removeVisibleTabFromBottomBar(layout: two, draggedTab: .conversations, installedExtensionIDs: installed))

        // Drag in adds when < 5
        let threeWithApp = try XCTUnwrap(BottomTabLayoutEditor.insertSpaceIntoBottomBar(
            layout: two,
            extensionID: "brief",
            insertIndex: 1,
            installedExtensionIDs: installed
        ))
        XCTAssertEqual(
            SpaceScheduleResolver.resolveMobileTabLayout(layout: threeWithApp, installedExtensionIDs: installed).visibleBottomTabs,
            [.ada, .pinnedSpace("brief"), .conversations]
        )
        let fourWithNative = try XCTUnwrap(BottomTabLayoutEditor.insertRelocatedNativeTabIntoBottomBar(
            layout: threeWithApp,
            nativeTab: .notes,
            insertIndex: 3,
            installedExtensionIDs: installed
        ))
        let fiveWithSecondApp = try XCTUnwrap(BottomTabLayoutEditor.dropSpaceIntoBottomBar(
            layout: fourWithNative,
            extensionID: "bills",
            targetTab: .conversations,
            installedExtensionIDs: installed
        ))
        XCTAssertEqual(
            SpaceScheduleResolver.resolveMobileTabLayout(layout: fiveWithSecondApp, installedExtensionIDs: installed).visibleBottomTabs,
            [.ada, .pinnedSpace("brief"), .pinnedSpace("bills"), .conversations, .notes]
        )

        try assertFullBarReplacement(fiveWithSecondApp)
    }

    private func assertFullBarReplacement(_ fiveWithSecondApp: SpacesLayout) throws {
        let replacedAtFull = try XCTUnwrap(BottomTabLayoutEditor.dropRelocatedNativeTabIntoBottomBar(
            layout: fiveWithSecondApp,
            nativeTab: .library,
            targetTab: .pinnedSpace("brief"),
            installedExtensionIDs: installed
        ))
        XCTAssertEqual(
            SpaceScheduleResolver.resolveMobileTabLayout(layout: replacedAtFull, installedExtensionIDs: installed).visibleBottomTabs,
            [.ada, .library, .pinnedSpace("bills"), .conversations, .notes]
        )

        // Dragging pinned app out shrinks 5 -> 4
        let shrunk = try XCTUnwrap(BottomTabLayoutEditor.removeVisibleTabFromBottomBar(
            layout: replacedAtFull,
            draggedTab: .pinnedSpace("bills"),
            installedExtensionIDs: installed
        ))
        XCTAssertEqual(
            SpaceScheduleResolver.resolveMobileTabLayout(layout: shrunk, installedExtensionIDs: installed).visibleBottomTabs,
            [.ada, .library, .conversations, .notes]
        )
        XCTAssertTrue(shrunk.mobilePins.isEmpty)
    }

    func testTabDisplayLabelNormalizesWhitespaceAndFallback() {
        XCTAssertEqual(BottomTabLayoutEditor.tabDisplayLabel("  晨间\n  简报  ", fallback: "brief"), "晨间 简报")
        XCTAssertEqual(BottomTabLayoutEditor.tabDisplayLabel("   ", fallback: "  my-app  "), "my-app")
        XCTAssertEqual(BottomTabLayoutEditor.tabDisplayLabel(nil, fallback: "  "), "App")
    }
}
