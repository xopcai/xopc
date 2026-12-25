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

            Button(action: onRefresh) {
                Image(systemName: "arrow.clockwise")
                    .font(.body.weight(.semibold))
                    .foregroundStyle(mobileTheme.foreground)
                    .frame(width: 38, height: 38)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("刷新应用")
            .accessibilityIdentifier("space-reload")

            Button(action: onOpenSettings) {
                Image(systemName: "gearshape")
                    .font(.body.weight(.semibold))
                    .foregroundStyle(mobileTheme.foreground)
                    .frame(width: 38, height: 38)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("应用设置")
            .accessibilityIdentifier("space-settings")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .background(mobileTheme.panel)
    }
}
