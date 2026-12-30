import SwiftUI

struct BottomTabEditorSlotIcon: View {
    let tab: MobileTab
    let selected: Bool
    let label: String
    var space: SpaceSummary?
    let configuration: GatewayConfiguration
    let assistant: AssistantRecord?

    var body: some View {
        switch tab {
        case .ada:
            AssistantAvatar(configuration: configuration, agent: assistant, size: 19, active: selected, working: false)
        case .conversations:
            Image(systemName: selected ? "bubble.left.and.bubble.right.fill" : "bubble.left.and.bubble.right").font(.caption.weight(.semibold))
        case .notes:
            Image("ChatDockNotes")
                .renderingMode(.template)
                .resizable()
                .scaledToFit()
                .frame(width: 19, height: 19)
        case .automations:
            Image("MoreAutomations")
                .renderingMode(.template)
                .resizable()
                .scaledToFit()
                .frame(width: 19, height: 19)
        case .library:
            Image("ChatDockLibrary")
                .renderingMode(.template)
                .resizable()
                .scaledToFit()
                .frame(width: 19, height: 19)
        case .more:
            Image(systemName: "ellipsis.circle")
        case let .pinnedSpace(spaceID):
            SpaceAppIconView(
                iconUrl: space?.iconUrl,
                icon: space?.icon,
                title: label,
                seed: spaceID,
                size: 20,
                cornerRadius: 6
            )
        }
    }
}
