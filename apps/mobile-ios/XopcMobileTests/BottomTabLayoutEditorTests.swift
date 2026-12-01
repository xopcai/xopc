import XCTest
@testable import XopcMobile

final class BottomTabLayoutEditorTests: XCTestCase {
    private let installed: Set<String> = ["brief", "bills", "habits"]

    func testPinReplacingSpecificNativeTabDisplacesThatTab() {
        let updated = BottomTabLayoutEditor.pinSpace(
            layout: .empty,
            extensionID: "brief",
            displacedNativeTab: .workbench
        )
        XCTAssertEqual(updated.mobilePins.map(\.extensionId), ["brief"])
        XCTAssertEqual(updated.replacedMobileTabs, [.workbench])

        let resolved = SpaceScheduleResolver.resolveMobileTabLayout(
            layout: updated,
            installedExtensionIDs: installed
        )
        XCTAssertEqual(resolved.visibleBottomTabs, [.ada, .conversations, .notes, .library, .pinnedSpace("brief")])
        XCTAssertEqual(resolved.relocatedCoreTabs, [.workbench])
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
            BottomTabLayoutEditor.evaluateDrop(layout: twoPins, draggedExtensionID: "habits", hoveredTab: .workbench, installedExtensionIDs: installed),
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

        // Swap relocated .library back in by moving .workbench to sidebar (keeps both pinned spaces)
        let swappedNative = BottomTabLayoutEditor.restoreRelocatedNativeTab(
            layout: twoPins,
            nativeTab: .library,
            replaceVisibleNativeTab: .workbench
        )
        XCTAssertEqual(swappedNative.mobilePins.map(\.extensionId), ["brief", "bills"])
        XCTAssertEqual(swappedNative.replacedMobileTabs, [.workbench, .notes])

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
    }
}
