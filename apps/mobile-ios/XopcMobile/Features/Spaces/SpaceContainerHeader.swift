import SwiftUI

struct SpaceContainerHeader: View {
    @Environment(\.mobileTheme) private var mobileTheme

    let title: String
    let isOffline: Bool
    let pendingMutations: Int
    let isPinnedTabRoot: Bool
    let onOpenSidebar: (() -> Void)?
    let onBack: (() -> Void)?
    let onRefresh: () -> Void
    let onOpenSettings: () -> Void

    var body: some View {
        ChatHeaderBarLayout(spacing: 8) {
            Group {
                if isPinnedTabRoot, let onOpenSidebar {
                    MobileHeaderIconButton("打开导航", systemImage: "line.3.horizontal", size: 44, action: onOpenSidebar)
                } else if let onBack {
                    MobileHeaderIconButton("返回", systemImage: "chevron.left", size: 44, action: onBack)
                } else {
                    Color.clear.frame(width: 0, height: 0)
                }
            }

            VStack(alignment: .center, spacing: 1) {
                Text(title)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(mobileTheme.foreground)
                    .lineLimit(1)
                if isOffline {
                    Text(pendingMutations > 0 ? "离线模式 · 待同步 \(pendingMutations) 项" : "离线缓存")
                        .font(.caption2)
                        .foregroundStyle(mobileTheme.secondary)
                        .lineLimit(1)
                } else if pendingMutations > 0 {
                    Text("正在同步 \(pendingMutations) 项…")
                        .font(.caption2)
                        .foregroundStyle(mobileTheme.action)
                        .lineLimit(1)
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 4)
            .frame(minHeight: 44)
            .background(mobileTheme.panel, in: Capsule())

            HStack(spacing: 6) {
                MobileHeaderIconButton("刷新应用", systemImage: "arrow.clockwise", size: 44, action: onRefresh)
                    .accessibilityIdentifier("space-reload")

                MobileHeaderIconButton("应用设置", systemImage: "gearshape", size: 44, action: onOpenSettings)
                    .accessibilityIdentifier("space-settings")
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(Color.clear)
    }
}
