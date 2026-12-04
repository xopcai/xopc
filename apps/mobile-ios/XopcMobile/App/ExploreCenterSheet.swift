import SwiftUI

struct ExploreCenterSheet: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    @Environment(\.dismiss) private var dismiss

    let disclosure: WorkspaceDisclosureState
    let visibleTabCount: Int
    let onSelectPreset: (ExperiencePreset) -> Void
    let onToggleModule: (DisclosureModuleID, Bool) -> Void
    let onManageBottomTabs: () -> Void
    let onNavigate: (HomeDestination) -> Void

    private var isZh: Bool {
        locale.language.languageCode?.identifier == "zh"
    }

    var body: some View {
        VStack(spacing: 0) {
            MobileSheetHeader(
                title: isZh ? "探索中心" : "Explore & Modules",
                subtitle: isZh
                    ? "底栏当前 \(visibleTabCount)/5 格 · 按需开启模块或切换密度"
                    : "\(visibleTabCount)/5 tabs visible · Reveal modules on demand",
                closeID: "explore-center-close"
            ) {
                dismiss()
            }

            ScrollView {
                VStack(alignment: .leading, spacing: MobileDesignTokens.sectionGap) {
                    presetSection
                    modulesSection
                    discoverySection
                }
                .padding(.horizontal, MobileDesignTokens.pagePaddingX)
                .padding(.top, 8)
                .padding(.bottom, 28)
            }
            .scrollIndicators(.hidden)
        }
        .background(mobileTheme.canvas)
        .mobileSheetPreset(.large, background: mobileTheme.canvas)
        .accessibilityIdentifier("explore-center-sheet")
    }

    private var presetSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(isZh ? "界面模式" : "Workspace Density")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(mobileTheme.secondary)
                Spacer()
                Button(isZh ? "自定义底栏" : "Edit Tab Bar") {
                    dismiss()
                    onManageBottomTabs()
                }
                .font(.caption.weight(.semibold))
                .foregroundStyle(mobileTheme.action)
                .buttonStyle(.plain)
                .accessibilityIdentifier("explore-edit-bottom-tabs")
            }

            VStack(spacing: 8) {
                ForEach(ExperiencePreset.allCases, id: \.self) { preset in
                    let active = disclosure.preset == preset
                    Button {
                        onSelectPreset(preset)
                    } label: {
                        HStack(spacing: 12) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(preset.label(isZh: isZh))
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(active ? mobileTheme.action : mobileTheme.foreground)
                                Text(preset.description(isZh: isZh))
                                    .font(.caption)
                                    .foregroundStyle(mobileTheme.secondary)
                            }
                            Spacer(minLength: 8)
                            Image(systemName: active ? "checkmark.circle.fill" : "circle")
                                .font(.body)
                                .foregroundStyle(active ? mobileTheme.action : mobileTheme.tertiary)
                        }
                        .padding(MobileDesignTokens.cardPaddingCompact)
                        .background(
                            active ? mobileTheme.accentSoft : mobileTheme.panel,
                            in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous)
                        )
                    }
                    .buttonStyle(MobilePressStyle(radius: mobileTheme.corner(MobileDesignTokens.radiusMd)))
                    .accessibilityIdentifier("explore-preset-\(preset.rawValue)")
                }
            }
        }
    }

    private var modulesSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(isZh ? "导航模块（用到时也会自动点亮）" : "Modules (auto-revealed on use)")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(mobileTheme.secondary)

            VStack(spacing: 0) {
                moduleRow(
                    id: .tasks,
                    title: isZh ? "工作台与任务" : "Workbench & Tasks",
                    subtitle: isZh ? "跟进后台持久任务与待审批事项" : "Track durable tasks and approvals",
                    symbol: "checklist",
                    isOn: disclosure.isCoreTabUnlocked(.workbench)
                )
                moduleRow(
                    id: .space,
                    title: isZh ? "笔记与资料库" : "Notes & Library",
                    subtitle: isZh ? "沉淀会议纪要、调研报告与多媒体" : "Notes, reports, and generated media",
                    symbol: "note.text",
                    isOn: disclosure.isCoreTabUnlocked(.notes)
                )
                moduleRow(
                    id: .projects,
                    title: isZh ? "项目空间" : "Projects",
                    subtitle: isZh ? "将相关对话与目录归档为独立项目" : "Organize related chats and folders",
                    symbol: "folder",
                    isOn: disclosure.preset == .full || disclosure.preset == .standard || disclosure.modules.projects.unlocked
                )
                moduleRow(
                    id: .automations,
                    title: isZh ? "自动化总控" : "Automations",
                    subtitle: isZh ? "集中管理多条定时与自动执行规则" : "Manage recurring schedules and rules",
                    symbol: "clock.badge.checkmark",
                    isOn: disclosure.preset == .full || disclosure.modules.automations.unlocked
                )
            }
            .background(
                mobileTheme.panel,
                in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous)
            )
        }
    }

    private func moduleRow(
        id: DisclosureModuleID,
        title: String,
        subtitle: String,
        symbol: String,
        isOn: Bool
    ) -> some View {
        HStack(spacing: 12) {
            Image(systemName: symbol)
                .font(.body)
                .foregroundStyle(mobileTheme.action)
                .frame(width: 28, height: 28)
                .background(mobileTheme.accentSoft, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(mobileTheme.foreground)
                Text(subtitle)
                    .font(.caption)
                    .foregroundStyle(mobileTheme.secondary)
            }
            Spacer(minLength: 8)
            Toggle("", isOn: Binding(
                get: { isOn },
                set: { next in onToggleModule(id, next) }
            ))
            .labelsHidden()
            .tint(mobileTheme.action)
            .accessibilityIdentifier("explore-toggle-\(id.rawValue)")
        }
        .padding(.horizontal, MobileDesignTokens.cardPaddingCompact)
        .padding(.vertical, 10)
    }

    private var discoverySection: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(isZh ? "发现专家、应用与外部连接" : "Discover Specialists, Apps & Connections")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(mobileTheme.secondary)

            VStack(spacing: 8) {
                discoveryRow(
                    title: isZh ? "应用工坊与小工具" : "Apps & Tools",
                    subtitle: isZh ? "安装商店应用或打开你生成的轻应用" : "Browse apps or open tools built in chat",
                    symbol: "square.grid.2x2",
                    destination: .spacesHub
                )
                discoveryRow(
                    title: isZh ? "专家与智能体商店" : "Specialists & Agent Store",
                    subtitle: isZh ? "安装专业智能体、管理技能与插件" : "Install specialist agents, skills, and plugins",
                    symbol: "sparkles",
                    destination: .capabilities(initialCategory: "agents")
                )
                discoveryRow(
                    title: isZh ? "连接器、设备与消息通道" : "Connectors, Devices & Channels",
                    subtitle: isZh ? "接入邮件、日历、企业微信、Slack 与设备" : "Connect Mail, Calendar, WeCom, Slack, and devices",
                    symbol: "link",
                    destination: .capabilities(initialCategory: "connections")
                )
                discoveryRow(
                    title: isZh ? "关于我与个人目标" : "About You & Goals",
                    subtitle: isZh ? "查看和校准助理记住的偏好与节奏" : "Review and calibrate what your assistant remembers",
                    symbol: "person.crop.circle",
                    destination: .aboutYou
                )
            }
        }
    }

    private func discoveryRow(
        title: String,
        subtitle: String,
        symbol: String,
        destination: HomeDestination
    ) -> some View {
        Button {
            dismiss()
            onNavigate(destination)
        } label: {
            HStack(spacing: 12) {
                Image(systemName: symbol)
                    .font(.body)
                    .foregroundStyle(mobileTheme.action)
                    .frame(width: 32, height: 32)
                    .background(mobileTheme.accentSoft, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(mobileTheme.foreground)
                    Text(subtitle)
                        .font(.caption)
                        .foregroundStyle(mobileTheme.secondary)
                }
                Spacer(minLength: 4)
                Image(systemName: "chevron.right")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.tertiary)
            }
            .padding(MobileDesignTokens.cardPaddingCompact)
            .background(
                mobileTheme.panel,
                in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous)
            )
        }
        .buttonStyle(MobilePressStyle(radius: mobileTheme.corner(MobileDesignTokens.radiusMd)))
    }
}
