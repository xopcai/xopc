import SwiftUI

extension SpaceContainerView {
    var statusStrip: some View {
        VStack(spacing: 0) {
            if let readyJob = readyUpdateJob {
                HStack(spacing: 10) {
                    Image(systemName: "checkmark.circle.fill")
                        .foregroundStyle(mobileTheme.success)
                    Text("新版本已就绪")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(mobileTheme.success)
                    Spacer()
                    Button("立即切换") {
                        Task { await applyReadyUpdate(readyJob) }
                    }
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.onAction)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 5)
                    .background(mobileTheme.success, in: Capsule())
                    .buttonStyle(.plain)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 8)
                .background(mobileTheme.successSoft)
            } else if let refineJob = activeRefineJob {
                HStack(spacing: 8) {
                    ProgressView()
                        .controlSize(.mini)
                        .tint(mobileTheme.action)
                    Text("\(refineJob.label)（当前版本可继续使用）")
                        .font(.caption)
                        .foregroundStyle(mobileTheme.secondary)
                        .lineLimit(1)
                    Spacer()
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 8)
                .background(mobileTheme.accentSoft)
            }

            if !seedBannerDismissed, let count = space.seedRecordCount, count > 0 {
                HStack(spacing: 8) {
                    Image(systemName: "sparkles")
                        .font(.caption)
                        .foregroundStyle(mobileTheme.action)
                    Text("当前含 \(count) 条示例记录供你试用")
                        .font(.caption)
                        .foregroundStyle(mobileTheme.foreground)
                    Spacer()
                    Button(seedClearing ? "清空中…" : "一键清空") {
                        Task { await clearSeedDataInline() }
                    }
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.action)
                    .buttonStyle(.plain)
                    .disabled(seedClearing)

                    Button {
                        seedBannerDismissed = true
                    } label: {
                        Image(systemName: "xmark")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(mobileTheme.secondary)
                    }
                    .buttonStyle(.plain)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 8)
                .background(mobileTheme.accentSoft)
            }

            if !conflicts.isEmpty {
                Button {
                    showConflictSheet = true
                } label: {
                    HStack {
                        Image(systemName: "exclamationmark.triangle.fill")
                        Text("有 \(conflicts.count) 条离线修改与电脑端冲突，点击查看")
                        Spacer()
                        Image(systemName: "chevron.right")
                    }
                    .font(.caption.weight(.medium))
                    .foregroundStyle(mobileTheme.warningForeground)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 8)
                    .background(mobileTheme.warningFill)
                }
                .buttonStyle(.plain)
            }
        }
    }

    var firstPinPromptBanner: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text("顺手吗？固定到底栏")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(mobileTheme.foreground)
                Text("下次打开一步直达")
                    .font(.caption)
                    .foregroundStyle(mobileTheme.secondary)
            }
            Spacer()
            Button("固定到底栏") {
                showFirstPinPrompt = false
                onToggleBottomPin?()
            }
            .font(.caption.weight(.semibold))
            .foregroundStyle(mobileTheme.onAction)
            .padding(.horizontal, 12)
            .frame(minHeight: MobileDesignTokens.buttonHeightSm)
            .background(mobileTheme.action, in: Capsule())
            .buttonStyle(.plain)

            Button("暂不") {
                showFirstPinPrompt = false
            }
            .font(.caption.weight(.medium))
            .foregroundStyle(mobileTheme.secondary)
            .buttonStyle(.plain)
        }
        .padding(14)
        .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous))
    }

    @ViewBuilder
    var contentBody: some View {
        if loading {
            VStack(spacing: 12) {
                ProgressView()
                Text("正在载入应用…")
                    .font(.footnote)
                    .foregroundStyle(mobileTheme.secondary)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if let entryURL, let bridge {
            GeometryReader { proxy in
                SpaceWebView(
                    entryURL: entryURL,
                    accountScope: accountScope,
                    bridge: bridge,
                    tabBarInset: isPinnedTabRoot ? tabBarInset : 0,
                    safeAreaTop: proxy.safeAreaInsets.top,
                    safeAreaBottom: proxy.safeAreaInsets.bottom,
                    isDarkMode: colorScheme == .dark,
                    reloadToken: reloadToken,
                    findInPage: findInPage
                )
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .ignoresSafeArea(.container, edges: isPinnedTabRoot ? .bottom : [])
        } else {
            VStack(spacing: 12) {
                Image(systemName: "square.stack.3d.up.slash")
                    .font(.largeTitle)
                    .foregroundStyle(mobileTheme.secondary)
                Text(loadError ?? "这个应用还在准备中，完成后即可打开")
                    .font(.subheadline)
                    .foregroundStyle(mobileTheme.secondary)
                    .multilineTextAlignment(.center)
                Button("重试") {
                    Task { await prepareSpaceRuntime() }
                }
                .buttonStyle(.borderedProminent)
            }
            .padding(24)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    @ViewBuilder var toastOverlay: some View {
        if let toastNotification {
            VStack {
                HStack(spacing: 10) {
                    Image(systemName: toastNotification.type == "error"
                        ? "exclamationmark.circle.fill"
                        : (toastNotification.type == "success" ? "checkmark.circle.fill" : "info.circle.fill"))
                        .foregroundStyle(toastNotification.type == "error" ? mobileTheme.danger : mobileTheme.action)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(toastNotification.title)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(mobileTheme.foreground)
                        if let msg = toastNotification.message, !msg.isEmpty {
                            Text(msg)
                                .font(.caption)
                                .foregroundStyle(mobileTheme.secondary)
                                .lineLimit(2)
                        }
                    }
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .background(mobileTheme.panel)
                .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                .padding(.horizontal, 16)
                .padding(.top, 56)
                Spacer()
            }
            .allowsHitTesting(false)
            .transition(.move(edge: .top).combined(with: .opacity))
        }
    }
}
