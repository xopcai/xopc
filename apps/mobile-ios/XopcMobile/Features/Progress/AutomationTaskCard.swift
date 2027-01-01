import SwiftUI

struct AutomationTaskCard: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale

    let automation: AutomationRecord
    let busy: Bool
    let onOpen: () -> Void
    let onRunNow: () -> Void
    let onEditRules: () -> Void
    let onToggle: () -> Void
    let onDelete: () -> Void

    @State private var confirmingDelete = false

    private var previewText: String {
        AutomationPreviewSanitizer.preview(for: automation)
    }

    var body: some View {
        ZStack(alignment: .topTrailing) {
            Button(action: onOpen) {
                VStack(alignment: .leading, spacing: 0) {
                    Text(verbatim: automationFrequencyCategory(automation, locale: locale))
                        .font(.caption.weight(.medium))
                        .foregroundStyle(automation.enabled ? mobileTheme.action : mobileTheme.secondary)
                        .padding(.trailing, 34)
                        .padding(.bottom, 5)

                    Text(verbatim: automation.name)
                        .font(.body.weight(.semibold))
                        .foregroundStyle(mobileTheme.foreground)
                        .lineLimit(2)
                        .multilineTextAlignment(.leading)
                        .padding(.trailing, 28)

                    if !previewText.isEmpty {
                        Text(verbatim: previewText)
                            .mobileTextStyle(.secondary)
                            .foregroundStyle(mobileTheme.secondary)
                            .lineLimit(3)
                            .multilineTextAlignment(.leading)
                            .padding(.top, 6)
                    }

                    Rectangle()
                        .fill(mobileTheme.border.opacity(0.6))
                        .frame(height: 0.5)
                        .padding(.top, 12)
                        .padding(.bottom, 9)
                        .accessibilityHidden(true)

                    HStack(spacing: 8) {
                        Text(verbatim: automationFooterSchedule(automation, locale: locale))
                            .mobileTextStyle(.caption)
                            .foregroundStyle(mobileTheme.secondary)
                            .lineLimit(1)
                            .frame(maxWidth: .infinity, alignment: .leading)

                        statusView
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 14)
                .padding(.bottom, 13)
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(.rect(cornerRadius: mobileTheme.corner(20)))
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("automation-\(automation.id)")

            cardMenu
                .padding(.top, 4)
                .padding(.trailing, 4)
        }
        .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(20)))
        .confirmationDialog("删除定时任务？", isPresented: $confirmingDelete, titleVisibility: .visible) {
            Button("删除", role: .destructive, action: onDelete)
            Button("取消", role: .cancel) {}
        }
    }

    @ViewBuilder
    private var statusView: some View {
        if automation.isRunningNow {
            Text("执行中")
                .font(.caption.weight(.medium))
                .foregroundStyle(mobileTheme.action)
        } else if automation.needsAttention {
            HStack(spacing: 4) {
                Circle()
                    .fill(mobileTheme.danger)
                    .frame(width: 6, height: 6)
                    .accessibilityHidden(true)
                Text("需关注")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(mobileTheme.danger)
            }
        } else if automation.enabled {
            Text("已启用")
                .font(.caption.weight(.medium))
                .foregroundStyle(mobileTheme.secondary)
        } else if automation.isCompletedOneTimeTask {
            Text("已完成")
                .font(.caption.weight(.medium))
                .foregroundStyle(mobileTheme.tertiary)
        } else {
            Text("已暂停")
                .font(.caption.weight(.medium))
                .foregroundStyle(mobileTheme.tertiary)
        }
    }

    private var cardMenu: some View {
        Menu {
            if automation.canRunFromMobile {
                Button("立即运行", systemImage: "play.fill", action: onRunNow)
                    .accessibilityIdentifier("automation-menu-run")
            }
            Button("编辑规则", systemImage: "pencil", action: onEditRules)
                .accessibilityIdentifier("automation-menu-edit")
            if automation.canToggleFromMobile {
                Button(
                    automation.enabled ? LocalizedStringKey("暂停任务") : LocalizedStringKey("恢复任务"),
                    systemImage: automation.enabled ? "pause.circle" : "play.circle",
                    action: onToggle
                )
                .accessibilityIdentifier("automation-menu-toggle")
            }
            if automation.canDeleteFromMobile {
                Button("删除", systemImage: "trash", role: .destructive) {
                    confirmingDelete = true
                }
                .accessibilityIdentifier("automation-menu-delete")
            }
        } label: {
            Label("定时任务操作", systemImage: "ellipsis.circle")
                .labelStyle(.iconOnly)
                .foregroundStyle(mobileTheme.secondary)
                .frame(width: 40, height: 40)
                .contentShape(Rectangle())
        }
        .accessibilityLabel("定时任务操作")
        .buttonStyle(.plain)
        .disabled(busy)
        .accessibilityIdentifier("automation-card-menu-\(automation.id)")
    }
}
