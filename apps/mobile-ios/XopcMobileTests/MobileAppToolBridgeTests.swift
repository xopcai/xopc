import XCTest
@testable import XopcMobile

final class MobileAppToolBridgeTests: XCTestCase {
    func testCatalogContainsAllFirstBatchMobileAppTools() {
        let expected = [
            "provider_mobile_app.check_interactive",
            "provider_mobile_app.get_ui_state",
            "provider_mobile_app.open_ui",
            "provider_mobile_app.set_appearance",
            "provider_mobile_app.clipboard_write",
            "provider_mobile_app.share_content",
            "provider_mobile_app.schedule_reminder",
            "provider_mobile_app.scan_document"
        ]
        for name in expected {
            XCTAssertNotNil(DeviceToolCatalog.appToolRevisions[name], "Missing revision for \(name)")
        }
    }

    @MainActor
    func testBridgeExecutesUIStateOpenAndAppearanceHooks() async throws {
        var openedTargets: [String] = []
        var appearance = "system"
        var colorPreset = "default"

        MobileAppToolBridge.shared.register(.init(
            readUIState: {
                MobileAppUIStateSnapshot(
                    activeTab: "workbench",
                    visibleTabs: ["ada", "conversations", "workbench", "notes", "library"],
                    appearance: appearance,
                    colorPreset: colorPreset,
                    language: "zh-Hans"
                )
            },
            openUI: { target, _, _ in
                openedTargets.append(target)
                return true
            },
            setAppearance: { nextAppearance, nextPreset in
                if let nextAppearance {
                    appearance = nextAppearance
                }
                if let nextPreset {
                    colorPreset = nextPreset
                }
                return (appearance, colorPreset)
            }
        ))

        let state = try await MobileAppToolBridge.shared.execute(
            toolName: "provider_mobile_app.get_ui_state",
            arguments: [:]
        )
        XCTAssertEqual(state["activeTab"] as? String, "workbench")

        let opened = try await MobileAppToolBridge.shared.execute(
            toolName: "provider_mobile_app.open_ui",
            arguments: ["target": "bottom_tab_editor"]
        )
        XCTAssertEqual(opened["opened"] as? Bool, true)
        XCTAssertEqual(openedTargets, ["bottom_tab_editor"])

        let updated = try await MobileAppToolBridge.shared.execute(
            toolName: "provider_mobile_app.set_appearance",
            arguments: ["appearance": "dark", "colorPreset": "emerald"]
        )
        XCTAssertEqual(updated["appearance"] as? String, "dark")
        XCTAssertEqual(updated["colorPreset"] as? String, "emerald")
    }
}
