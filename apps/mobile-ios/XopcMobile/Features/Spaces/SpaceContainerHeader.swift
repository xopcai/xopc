import SwiftUI

struct SpaceContainerHeader: View {
    @Environment(\.mobileTheme) private var mobileTheme

    let title: String
    let isOffline: Bool
    let pendingMutations: Int
    let isPinnedTabRoot: Bool
    let isPinnedToBottomBar: Bool
    let onOpenSidebar: (() -> Void)?
    let onBack: (() -> Void)?
    let onRefine: () -> Void
    let onToggleBottomPin: (() -> Void)?
    let onEditBottomTabs: (() -> Void)?
    let onRefresh: () -> Void
    let onOpenHub: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            if isPinnedTabRoot, let onOpenSidebar {
                Button(action: onOpenSidebar) {
                    Image(systemName: "line.3.horizontal")
                        .font(.body.weight(.semibold))
                        .frame(width: 40, height: 40)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("打开导航")
            } else if let onBack {
                Button(action: onBack) {
                    Image(systemName: "chevron.left")
                        .font(.body.weight(.semibold))
                        .frame(width: 40, height: 40)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("返回")
            }

            VStack(alignment: .leading, spacing: 1) {
                Text(title)
                    .font(.headline)
                    .foregroundStyle(mobileTheme.foreground)
                    .lineLimit(1)
                if isOffline {
                    Text(pendingMutations > 0 ? "离线模式 · 待同步 \(pendingMutations) 项" : "离线缓存")
                        .font(.caption2)
                        .foregroundStyle(mobileTheme.secondary)
                } else if pendingMutations > 0 {
                    Text("正在同步 \(pendingMutations) 项…")
                        .font(.caption2)
                        .foregroundStyle(mobileTheme.action)
                }
            }

            Spacer()

            Button(action: onRefine) {
                Image(systemName: "sparkles")
                    .font(.body.weight(.semibold))
                    .foregroundStyle(mobileTheme.action)
                    .frame(width: 38, height: 38)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("微调这个应用")

            Menu {
                if let onToggleBottomPin {
                    Button(
                        isPinnedToBottomBar ? "取消底栏固定" : "固定到底栏",
                        systemImage: isPinnedToBottomBar ? "pin.slash" : "pin"
                    ) {
                        onToggleBottomPin()
                    }
                }
                if let onEditBottomTabs {
                    Button("编辑底部导航", systemImage: "rectangle.grid.1x2") {
                        onEditBottomTabs()
                    }
                }
                if onToggleBottomPin != nil || onEditBottomTabs != nil {
                    Divider()
                }
                Button("刷新应用", systemImage: "arrow.clockwise") {
                    onRefresh()
                }
                Button("管理全部应用", systemImage: "square.stack") {
                    onOpenHub()
                }
            } label: {
                Image(systemName: "ellipsis.circle")
                    .font(.body)
                    .foregroundStyle(mobileTheme.secondary)
                    .frame(width: 38, height: 38)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .background(mobileTheme.panel)
    }
}
