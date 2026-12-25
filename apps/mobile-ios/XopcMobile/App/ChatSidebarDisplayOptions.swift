import SwiftUI

struct SidebarActiveFilterChip: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let filter: SidebarSessionFilter
    let onClear: () -> Void

    var body: some View {
        if filter != .all {
            let label: LocalizedStringKey = filter == .automation ? "筛选：自动化" : "筛选：对话"
            HStack(spacing: 4) {
                Text(label).font(.caption.weight(.medium)).foregroundStyle(mobileTheme.action)
                Button(action: onClear) {
                    Image(systemName: "xmark")
                        .font(.system(size: 10, weight: .bold))
                        .foregroundStyle(mobileTheme.action)
                        .frame(width: 18, height: 18)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("清除筛选")
                .accessibilityIdentifier("chat-sidebar-filter-clear")
            }
            .padding(.leading, 10)
            .padding(.trailing, 4)
            .padding(.vertical, 4)
            .background(mobileTheme.accentSoft, in: Capsule())
            .padding(.horizontal, 10)
            .padding(.bottom, 4)
        }
    }
}

struct SidebarDisplayOptionsButton: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let isActiveFilter: Bool
    let isOpen: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: "slider.horizontal.3")
                .font(.system(size: 14, weight: .medium))
                .foregroundStyle(isActiveFilter ? mobileTheme.action : mobileTheme.secondary)
                .frame(width: 30, height: 30)
                .background(
                    isActiveFilter ? mobileTheme.accentSoft : (isOpen ? mobileTheme.active : .clear),
                    in: RoundedRectangle(cornerRadius: mobileTheme.corner(8))
                )
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("显示选项")
        .accessibilityIdentifier("chat-sidebar-display-options")
    }
}

struct SidebarDisplayOptionsMenu: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let groupBy: SidebarGroupBy
    let sortBy: SidebarSortBy
    let filter: SidebarSessionFilter
    let archivedOnly: Bool
    let canToggleCollapseAll: Bool
    let allProjectsCollapsed: Bool
    let onSelectGroupBy: (SidebarGroupBy) -> Void
    let onSelectSortBy: (SidebarSortBy) -> Void
    let onSelectFilter: (SidebarSessionFilter) -> Void
    let onToggleArchivedOnly: (Bool) -> Void
    let onToggleCollapseAll: () -> Void
    let onDismiss: () -> Void

    @State private var expandedSection: String?

    private var filterValueLabel: LocalizedStringKey {
        switch filter {
        case .all: "全部"
        case .chat: "对话"
        case .automation: "自动化"
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            expandableRow(
                title: "分组方式",
                value: groupBy == .projects ? "项目" : "时间",
                sectionID: "group"
            )
            if expandedSection == "group" {
                VStack(alignment: .leading, spacing: 2) {
                    optionRow(title: "项目", selected: groupBy == .projects, identifier: "chat-sidebar-group-projects") {
                        onSelectGroupBy(.projects)
                        expandedSection = nil
                    }
                    optionRow(title: "时间", selected: groupBy == .recent, identifier: "chat-sidebar-group-recent") {
                        onSelectGroupBy(.recent)
                        expandedSection = nil
                    }
                }
                .padding(.leading, 12)
                .overlay(alignment: .leading) {
                    Rectangle().fill(mobileTheme.border).frame(width: 1).padding(.leading, 6)
                }
            }

            if groupBy == .projects, !archivedOnly {
                expandableRow(
                    title: "排序方式",
                    value: sortBy == .manual ? "手动排序" : "最近活动",
                    sectionID: "sort"
                )
                if expandedSection == "sort" {
                    VStack(alignment: .leading, spacing: 2) {
                        optionRow(title: "手动排序", selected: sortBy == .manual, identifier: "chat-sidebar-sort-manual") {
                            onSelectSortBy(.manual)
                            expandedSection = nil
                        }
                        optionRow(title: "最近活动", selected: sortBy == .recent, identifier: "chat-sidebar-sort-recent") {
                            onSelectSortBy(.recent)
                            expandedSection = nil
                        }
                    }
                    .padding(.leading, 12)
                    .overlay(alignment: .leading) {
                        Rectangle().fill(mobileTheme.border).frame(width: 1).padding(.leading, 6)
                    }
                }
            }

            expandableRow(
                title: "筛选",
                value: filterValueLabel,
                sectionID: "filter"
            )
            if expandedSection == "filter" {
                VStack(alignment: .leading, spacing: 2) {
                    optionRow(title: "全部", selected: filter == .all, identifier: "chat-sidebar-filter-all") {
                        onSelectFilter(.all)
                        expandedSection = nil
                    }
                    optionRow(title: "对话", selected: filter == .chat, identifier: "chat-sidebar-filter-chat") {
                        onSelectFilter(.chat)
                        expandedSection = nil
                    }
                    optionRow(title: "自动化", selected: filter == .automation, identifier: "chat-sidebar-filter-automation") {
                        onSelectFilter(.automation)
                        expandedSection = nil
                    }
                }
                .padding(.leading, 12)
                .overlay(alignment: .leading) {
                    Rectangle().fill(mobileTheme.border).frame(width: 1).padding(.leading, 6)
                }
            }

            HStack {
                Text("仅看已归档")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(mobileTheme.foreground)
                Spacer(minLength: 8)
                Toggle("", isOn: Binding(get: { archivedOnly }, set: { onToggleArchivedOnly($0) }))
                    .labelsHidden()
                    .tint(mobileTheme.action)
                    .accessibilityLabel("仅看已归档")
                    .accessibilityIdentifier("chat-sidebar-archived-only")
            }
            .padding(.horizontal, 12)
            .frame(minHeight: 40)

            if groupBy == .projects, !archivedOnly, canToggleCollapseAll {
                Divider().padding(.horizontal, 10).padding(.vertical, 2)
                Button {
                    onToggleCollapseAll()
                    onDismiss()
                } label: {
                    HStack(spacing: 8) {
                        Image(systemName: allProjectsCollapsed ? "chevron.up.chevron.down" : "chevron.down.chevron.up")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(mobileTheme.secondary)
                            .frame(width: 16)
                        Text(allProjectsCollapsed ? "全部展开" : "全部折叠")
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(mobileTheme.foreground)
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, 12)
                    .frame(minHeight: 38)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("chat-sidebar-toggle-collapse-all")
            }
        }
        .padding(.vertical, 6)
        .frame(width: 232)
        .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: mobileTheme.corner(14)))
        .overlay {
            RoundedRectangle(cornerRadius: mobileTheme.corner(14))
                .stroke(mobileTheme.border, lineWidth: 1)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("chat-sidebar-display-options-menu")
    }

    private func expandableRow(title: LocalizedStringKey, value: LocalizedStringKey, sectionID: String) -> some View {
        let isExpanded = expandedSection == sectionID
        return Button {
            expandedSection = isExpanded ? nil : sectionID
        } label: {
            HStack(spacing: 6) {
                Text(title)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(mobileTheme.foreground)
                Spacer(minLength: 8)
                Text(value)
                    .font(.caption)
                    .foregroundStyle(mobileTheme.secondary)
                Image(systemName: "chevron.right")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(mobileTheme.secondary)
                    .rotationEffect(.degrees(isExpanded ? 90 : 0))
            }
            .padding(.horizontal, 12)
            .frame(minHeight: 38)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
    }

    private func optionRow(
        title: LocalizedStringKey, selected: Bool, identifier: String, action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            HStack {
                Text(title)
                    .font(.footnote.weight(selected ? .semibold : .regular))
                    .foregroundStyle(selected ? mobileTheme.foreground : mobileTheme.secondary)
                Spacer(minLength: 8)
                if selected {
                    Image(systemName: "checkmark")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(mobileTheme.action)
                }
            }
            .padding(.horizontal, 10)
            .frame(minHeight: 34)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(identifier)
    }
}

struct SidebarProjectHeaderView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let project: ProjectRecord
    let isCollapsed: Bool
    let hasActiveSession: Bool
    let totalCount: Int
    let hasRunning: Bool
    let hasUnread: Bool
    let onToggle: () -> Void

    var body: some View {
        Button(action: onToggle) {
            HStack(spacing: 6) {
                Image(systemName: "chevron.right")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(mobileTheme.secondary)
                    .rotationEffect(.degrees(isCollapsed ? 0 : 90))
                    .frame(width: 12)
                Image(systemName: isCollapsed ? "folder" : "folder.fill")
                    .font(.system(size: 13))
                    .foregroundStyle(hasActiveSession ? mobileTheme.foreground : mobileTheme.secondary)
                    .frame(width: 16)
                Text(verbatim: project.name)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(hasActiveSession ? mobileTheme.foreground : mobileTheme.secondary)
                    .lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if project.pinnedAt != nil {
                    Image(systemName: "pin.fill")
                        .font(.system(size: 9))
                        .foregroundStyle(mobileTheme.secondary.opacity(0.75))
                }
                if isCollapsed {
                    if hasRunning || hasUnread {
                        Circle()
                            .fill(mobileTheme.action)
                            .frame(width: 7, height: 7)
                    }
                    if totalCount > 0 {
                        Text("\(totalCount)")
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(mobileTheme.secondary)
                    }
                }
            }
            .frame(minHeight: 38)
            .padding(.horizontal, 8)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("chat-sidebar-project-\(project.id)")
    }
}
