import PhotosUI
import SwiftUI
import UIKit

extension SpaceCreatorSheet {
    // MARK: - Blueprint Confirm Card

    private func blueprintHeading(_ job: MobileAppBuildJob) -> some View {
        HStack(spacing: 12) {
            Menu {
                ForEach(iconChoices, id: \.self) { emoji in
                    Button(emoji) { blueprintIcon = emoji }
                }
            } label: {
                Text(blueprintIcon)
                    .font(.title2)
                    .frame(width: 48, height: 48)
                    .background(mobileTheme.accentSoft, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            }
            VStack(alignment: .leading, spacing: 4) {
                TextField("应用名称", text: $blueprintName)
                    .font(.headline)
                    .foregroundStyle(mobileTheme.foreground)
                Text(job.blueprint?.summary ?? job.previewMeta.summary ?? "")
                    .font(.caption)
                    .foregroundStyle(mobileTheme.secondary)
                    .lineLimit(2)
            }
        }
        .padding(14)
        .background(mobileTheme.grouped, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous))
    }

    private var blueprintFeatureControls: some View {
        VStack(spacing: 0) {
            ForEach($blueprintFeatures) { $feature in
                Button {
                    selectionFeedback &+= 1
                    feature.enabled.toggle()
                } label: {
                    HStack(spacing: 12) {
                        Image(systemName: feature.enabled ? "checkmark.circle.fill" : "circle")
                            .font(.title3)
                            .foregroundStyle(feature.enabled ? mobileTheme.action : mobileTheme.tertiary)
                        Text(feature.label)
                            .font(.subheadline)
                            .foregroundStyle(mobileTheme.foreground)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        if let tag = feature.permissionTag {
                            Text(tag)
                                .font(.caption2.weight(.medium))
                                .foregroundStyle(mobileTheme.warningForeground)
                                .padding(.horizontal, 8)
                                .padding(.vertical, 3)
                                .background(mobileTheme.warningFill, in: Capsule())
                        }
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 12)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
            }
        }
        .background(mobileTheme.grouped, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous))
    }

    func blueprintContent(_ job: MobileAppBuildJob) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            blueprintHeading(job)

            Text("首版包含的功能（点击开关调整）")
                .font(.caption.weight(.semibold))
                .foregroundStyle(mobileTheme.secondary)

            blueprintFeatureControls

            if let privacy = job.blueprint?.privacyNote {
                Label(privacy, systemImage: "lock.shield")
                    .font(.caption)
                    .foregroundStyle(mobileTheme.secondary)
            }

            TextField("还想补充一句？（可选）", text: $blueprintExtraNote)
                .font(.subheadline)
                .padding(12)
                .background(mobileTheme.input, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm), style: .continuous))

            Button {
                Task { await confirmBlueprint(job) }
            } label: {
                HStack(spacing: 8) {
                    if submitting {
                        ProgressView().tint(mobileTheme.onAction)
                    } else {
                        Image(systemName: "sparkles")
                    }
                    Text(submitting ? "正在启动制作…" : "立即开始制作")
                        .font(.subheadline.weight(.semibold))
                }
                .foregroundStyle(mobileTheme.onAction)
                .frame(maxWidth: .infinity, minHeight: MobileDesignTokens.buttonHeightLg)
                .background(mobileTheme.action, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous))
            }
            .buttonStyle(.plain)
            .disabled(submitting)
        }
    }

    // MARK: - Build Stage View

    private func buildPreview(_ job: MobileAppBuildJob) -> some View {
        // Instant phone preview card
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 10) {
                Text(job.previewMeta.icon ?? "✨")
                    .font(.title3)
                    .frame(width: 38, height: 38)
                    .background(mobileTheme.accentSoft, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                VStack(alignment: .leading, spacing: 2) {
                    Text(job.previewMeta.name)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(mobileTheme.foreground)
                        .lineLimit(1)
                    if let summary = job.previewMeta.summary, !summary.isEmpty {
                        Text(summary)
                            .font(.caption2)
                            .foregroundStyle(mobileTheme.secondary)
                            .lineLimit(1)
                    }
                }
                Spacer()
            }
            if !job.previewMeta.collections.isEmpty {
                HStack(spacing: 6) {
                    ForEach(job.previewMeta.collections.prefix(3), id: \.self) { col in
                        Text(col)
                            .font(.caption2.weight(.medium))
                            .foregroundStyle(mobileTheme.action)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 3)
                            .background(mobileTheme.accentSoft, in: Capsule())
                    }
                }
            } else {
                MobileListSkeleton(rows: 2)
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(mobileTheme.canvas, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusLg), style: .continuous))
    }

    func buildingContent(_ job: MobileAppBuildJob) -> some View {
        VStack(spacing: 18) {
            buildPreview(job)

            // 4 product-facing stage steps
            VStack(alignment: .leading, spacing: 12) {
                stageRow("设计数据结构与页面布局", state: stepState(for: 0, stage: job.stage))
                stageRow("绘制手机界面与交互按钮", state: stepState(for: 1, stage: job.stage))
                stageRow(job.stage == .autoRepair ? "自动微调手机排版与按钮" : "手机屏幕适配与交互自检", state: stepState(for: 2, stage: job.stage))
                stageRow("准备示例数据并开启", state: stepState(for: 3, stage: job.stage))
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(16)
            .background(mobileTheme.grouped, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous))

            if job.stage == .permissionRequired {
                permissionControls(job)
            } else if job.stage == .failed {
                VStack(spacing: 10) {
                    MobileInlineBanner(
                        message: job.errorSummary ?? "制作过程遇到问题，可尝试简化需求重新制作。",
                        tone: .danger
                    )
                    Button {
                        Task { await retrySimplified(job) }
                    } label: {
                        Text("换个简化方案重试")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(mobileTheme.onAction)
                            .frame(maxWidth: .infinity, minHeight: MobileDesignTokens.buttonHeightMd)
                            .background(mobileTheme.action, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous))
                    }
                    .buttonStyle(.plain)
                }
            } else {
                Text("可以点右上角「后台继续」先去忙别的，做好后会第一时间通知你")
                    .font(.caption)
                    .foregroundStyle(mobileTheme.secondary)
                    .multilineTextAlignment(.center)
            }

            Button(role: .destructive) {
                Task { await cancelJob(job) }
            } label: {
                Text("取消制作")
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(mobileTheme.secondary)
                    .frame(minHeight: MobileDesignTokens.buttonHeightMd)
            }
            .buttonStyle(.plain)
        }
    }

    private func permissionControls(_ job: MobileAppBuildJob) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("确认以下权限后即可立即打开：")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(mobileTheme.foreground)
            ForEach(job.pendingPermissions, id: \.self) { perm in
                Label(perm, systemImage: "checkmark.shield")
                    .font(.caption)
                    .foregroundStyle(mobileTheme.secondary)
            }
            Button {
                Task { await approvePermissionsAndOpen(job) }
            } label: {
                Text(submitting ? "正在开启…" : "同意并立即打开")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(mobileTheme.onAction)
                    .frame(maxWidth: .infinity, minHeight: MobileDesignTokens.buttonHeightLg)
                    .background(mobileTheme.action, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous))
            }
            .buttonStyle(.plain)
            .disabled(submitting)
        }
        .padding(14)
        .background(mobileTheme.warningFill, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous))
    }

    private enum StageStepState { case done, active, pending }

    private func stepState(for index: Int, stage: MobileAppBuildStage) -> StageStepState {
        let currentIndex = switch stage {
        case .analyzing, .blueprintRequired, .structure: 0
        case .composeUI: 1
        case .selfCheck, .autoRepair: 2
        case .permissionRequired, .publishing: 3
        case .ready: 4
        case .failed: 2
        }
        if index < currentIndex {
            return .done
        }
        if index == currentIndex, stage != .failed {
            return .active
        }
        return .pending
    }

    private func stageRow(_ title: String, state: StageStepState) -> some View {
        HStack(spacing: 10) {
            Group {
                switch state {
                case .done:
                    Image(systemName: "checkmark.circle.fill")
                        .foregroundStyle(mobileTheme.success)
                case .active:
                    ProgressView()
                        .controlSize(.small)
                        .tint(mobileTheme.action)
                case .pending:
                    Image(systemName: "circle")
                        .foregroundStyle(mobileTheme.tertiary)
                }
            }
            .frame(width: 20, height: 20)

            Text(title)
                .font(.subheadline.weight(state == .active ? .semibold : .regular))
                .foregroundStyle(state == .pending ? mobileTheme.tertiary : mobileTheme.foreground)
        }
    }

    // MARK: - Actions
}
