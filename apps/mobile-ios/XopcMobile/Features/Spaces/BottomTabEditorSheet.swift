import SwiftUI

struct EditorPillFrameKey: PreferenceKey {
    static let defaultValue: CGRect = .zero
    static func reduce(value: inout CGRect, nextValue: () -> CGRect) {
        let next = nextValue()
        if next != .zero {
            value = next
        }
    }
}

enum EditorDragSource: Equatable {
    case barTab(tab: MobileTab, fromIndex: Int, label: String)
    case relocatedNative(tab: ReplaceableMobileTab, label: String)
    case space(space: SpaceSummary, label: String)

    var label: String {
        switch self {
        case let .barTab(_, _, label), let .relocatedNative(_, label), let .space(_, label):
            label
        }
    }
}

struct BottomTabEditorSheet: View {
    @Environment(\.mobileTheme) var mobileTheme
    @Environment(\.colorScheme) var colorScheme
    @Environment(\.locale) var locale
    @Environment(\.dismiss) var dismiss

    let configuration: GatewayConfiguration
    let spaces: [SpaceSummary]
    let layout: SpacesLayout
    let assistant: AssistantRecord?
    let initialSelectedTab: MobileTab?
    let pendingExtensionID: String?
    let onApplyLayout: (SpacesLayout) async throws -> Void

    @State var selectedTab: MobileTab?
    @State var pendingPinSpaceID: String?
    @State var statusBanner: String?
    @State var undoLayout: SpacesLayout?
    @State var undoMessage: String?
    @State var errorMessage: String?
    @State var saving = false

    // Interactive drag state (reorder, drag-in add/replace, drag-out remove)
    @State var dragSource: EditorDragSource?
    @State var dragLocation: CGPoint = .zero
    @State var hoverPillIndex: Int = -1
    @State var hoverRemoveZone = false
    @State var pillFrame: CGRect = .zero

    @State var dragStartFeedback = 0
    @State var dropSuccessFeedback = 0

    var isZh: Bool {
        locale.language.languageCode?.identifier == "zh"
    }

    var installedSpaces: [SpaceSummary] {
        spaces.filter { $0.enabled && $0.installationState == "installed" }
    }

    var installedIDs: Set<String> {
        BottomTabLayoutEditor.installedExtensionIDs(from: spaces)
    }

    var resolved: ResolvedMobileTabLayout {
        SpaceScheduleResolver.resolveMobileTabLayout(layout: layout, installedExtensionIDs: installedIDs)
    }

    var spaceLabels: [String: String] {
        Dictionary(spaces.map { ($0.extensionId, $0.name) }, uniquingKeysWith: { _, latest in latest })
    }

    var activePinnedEntries: [SpaceMobilePinEntry] {
        layout.mobilePins.sorted { $0.slot < $1.slot }.filter { installedIDs.contains($0.extensionId) }
    }

    var hasCustomization: Bool {
        BottomTabLayoutEditor.hasCustomization(layout)
    }

    var body: some View {
        NavigationStack {
            ZStack(alignment: .topLeading) {
                VStack(alignment: .leading, spacing: 14) {
                    VStack(alignment: .leading, spacing: 12) {
                        if let errorMessage {
                            feedbackBanner(text: errorMessage, isError: true)
                        } else if let undoMessage, let previous = undoLayout, dragSource == nil {
                            undoBanner(text: undoMessage, previousLayout: previous)
                        }

                        previewSection
                    }
                    .padding(.horizontal, 16)
                    .padding(.top, 10)

                    ScrollView {
                        VStack(alignment: .leading, spacing: 16) {
                            if let pendingID = pendingPinSpaceID,
                               let pendingSpace = installedSpaces.first(where: { $0.extensionId == pendingID })
                            {
                                replaceSlotPrompt(for: pendingSpace)
                            }

                            if !resolved.relocatedCoreTabs.isEmpty {
                                relocatedNativeSection
                            }

                            installedSpacesSection
                        }
                        .padding(.horizontal, 16)
                        .padding(.bottom, 28)
                    }
                    .scrollDisabled(dragSource != nil)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                .background(mobileTheme.canvas)

                if let dragSource {
                    floatingDragPill(for: dragSource)
                        .position(x: dragLocation.x, y: max(48, dragLocation.y - 36))
                        .allowsHitTesting(false)
                        .zIndex(20)
                }
            }
            .coordinateSpace(name: "bottom-tab-editor-root")
            .onPreferenceChange(EditorPillFrameKey.self) { pillFrame = $0 }
            .sensoryFeedback(.impact(weight: .medium), trigger: dragStartFeedback)
            .sensoryFeedback(.selection, trigger: hoverPillIndex)
            .sensoryFeedback(.success, trigger: dropSuccessFeedback)
            .navigationTitle(isZh ? "编辑底部导航" : "Edit Bottom Bar")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    if hasCustomization {
                        Button(isZh ? "重置" : "Reset") {
                            let next = BottomTabLayoutEditor.resetToDefault(layout: layout)
                            commit(next, summary: isZh ? "已恢复默认底部导航" : "Restored default bottom bar")
                        }
                        .disabled(saving)
                        .accessibilityIdentifier("bottom-tab-editor-reset")
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button(isZh ? "完成" : "Done") { dismiss() }
                        .fontWeight(.semibold)
                        .accessibilityIdentifier("bottom-tab-editor-done")
                }
            }
        }
        .interactiveDismissDisabled(dragSource != nil)
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
        .onAppear(perform: initializeSelection)
    }
}
