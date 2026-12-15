import Foundation
import SwiftUI
import Testing
import UIKit
@testable import XopcMobile

@MainActor
struct AppRootTests {
    @Test func applicationModuleLoads() {
        _ = AppRootView()
    }

    @Test func pairedRootViewRendersAndRelaunchesWithSavedProfile() throws {
        let suiteName = "ai.xopc.tests.app-root.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let tokenStore = InMemoryGatewayTokenStore()
        let store = GatewayConfigurationStore(defaults: defaults, tokenStore: tokenStore)
        let savedConfiguration = try GatewayConfiguration(
            baseURL: #require(URL(string: "https://gateway.example.invalid")),
            token: "paired-session-token"
        )
        let savedProfile = try store.saveProfile(name: "Paired Gateway", configuration: savedConfiguration)
        _ = try store.activateProfile(id: savedProfile.id)

        // Initial paired render (immediately after pairing completes).
        let initialState = AppState(configurationStore: store, launchEnvironment: [:])
        #expect(!initialState.gatewayConfiguration.token.isEmpty)
        renderRootView(appState: initialState) { state in
            state.switchTab(.ada)
            RunLoop.main.run(until: Date().addingTimeInterval(0.05))
            state.switchTab(.more)
            RunLoop.main.run(until: Date().addingTimeInterval(0.05))
            state.switchTab(.conversations)
            RunLoop.main.run(until: Date().addingTimeInterval(0.05))
        }

        // Cold relaunch loading the saved profile from persistent storage.
        let relaunchedState = AppState(configurationStore: store, launchEnvironment: [:])
        #expect(relaunchedState.activeGatewayProfileID == savedProfile.id)
        #expect(relaunchedState.gatewayConfiguration.token == "paired-session-token")
        renderRootView(appState: relaunchedState)
    }

    private func renderRootView(appState: AppState, afterInitialLayout: ((AppState) -> Void)? = nil) {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 393, height: 852))
        let host = UIHostingController(rootView: AppRootView(appState: appState))
        window.rootViewController = host
        window.makeKeyAndVisible()
        host.view.setNeedsLayout()
        host.view.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.05))
        afterInitialLayout?(appState)
        host.view.setNeedsLayout()
        host.view.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.05))
        #expect(host.view.bounds.size == CGSize(width: 393, height: 852))
        window.isHidden = true
        window.rootViewController = nil
    }
}

@MainActor
private final class InMemoryGatewayTokenStore: GatewayTokenStoring {
    private var tokens: [String: String] = [:]

    func load(account: String) -> String? {
        tokens[account]
    }

    func save(_ token: String, account: String) throws {
        if token.isEmpty {
            tokens.removeValue(forKey: account)
        } else {
            tokens[account] = token
        }
    }
}
