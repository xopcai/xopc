// swiftlint:disable file_length
import OSLog
import SwiftUI

struct PlatformAccountView: View {
    @Environment(\.locale) private var locale
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.openURL) private var openURL
    @Environment(PlatformAccountSession.self) private var session
    @Environment(AppState.self) private var appState
    @State private var showingCloudSignIn = false
    @State private var confirmingSignOut = false
    @State private var confirmingDeleteAccount = false
    @State private var deleteBusy = false
    @State private var refreshCreditsBusy = false
    @State private var companionDevices: [CloudCompanionDeviceSummary] = []
    @State private var companionBusy = false
    @State private var companionsLoadedOnce = false
    @State private var companionGuideExpanded = false
    @State private var togglingCompanionID: String?
    @State private var actionError: String?

    private static let billingConsoleURL = URL(string: "https://console.xopc.ai/models/billing")!

    private var cloudStatus: CloudRuntimeStatus {
        CloudRuntimeStatus.shared
    }

    private var hasCloudProfile: Bool {
        appState.cloudProfile != nil
    }

    private var displayName: String? {
        if let name = cloudStatus.bootstrap?.user.name, !name.isEmpty {
            return name
        }
        if let name = session.account?.name, !name.isEmpty {
            return name
        }
        return nil
    }

    private var displayEmail: String? {
        if let email = cloudStatus.bootstrap?.user.email, !email.isEmpty {
            return email
        }
        if let email = session.account?.email, !email.isEmpty {
            return email
        }
        return nil
    }

    private var resolvedName: String {
        if let name = displayName, !name.isEmpty {
            return name
        }
        if let email = displayEmail, let prefix = email.split(separator: "@").first, !prefix.isEmpty {
            return String(prefix)
        }
        return "XOPC Cloud"
    }

    private var avatarInitial: String {
        let source = resolvedName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let first = source.first else { return "X" }
        return String(first).uppercased()
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                if hasCloudProfile || session.account != nil {
                    identityCard
                } else {
                    signedOutCard
                }

                if hasCloudProfile {
                    creditsSection
                    companionsSection
                }

                if hasCloudProfile || session.account != nil {
                    accountManagementSection
                }

                if hasCloudProfile {
                    dangerZoneSection
                }

                if let errorMessage = actionError ?? session.errorKey.map(localized) {
                    Text(verbatim: errorMessage)
                        .font(.footnote)
                        .foregroundStyle(mobileTheme.danger)
                        .padding(14)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(mobileTheme.dangerSoft, in: .rect(cornerRadius: mobileTheme.corner(14)))
                        .padding(.top, 12)
                        .accessibilityIdentifier("platform-account-error")
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 10)
            .padding(.bottom, 28)
        }
        .background(mobileTheme.canvas.ignoresSafeArea())
        .mobilePageTitle(Text(verbatim: localized("platform_account_title")))
        .task {
            if PlatformAccountLink.supportsAppleSignIn {
                await session.restore()
            }
            if hasCloudProfile {
                await refreshCredits()
                await refreshCompanions()
            }
        }
        .sheet(isPresented: $showingCloudSignIn) {
            CloudAuthEntryView(appState: appState, canCancel: true, showSelfHostedOption: false)
                .mobileSheetPreset(.large)
        }
        .confirmationDialog(
            localized("cloud_sign_out_confirm_title"),
            isPresented: $confirmingSignOut,
            titleVisibility: .visible
        ) {
            Button(localized("platform_account_sign_out"), role: .destructive) {
                Task { await signOutAll() }
            }
            Button(localized("取消"), role: .cancel) {}
        } message: {
            if let fallback = appState.gatewayProfiles.first(where: { !$0.isCloud }) {
                Text(String(format: localized("cloud_sign_out_fallback_message"), fallback.name))
            } else {
                Text(localized("cloud_sign_out_empty_message"))
            }
        }
        .confirmationDialog(
            localized("cloud_account_delete_confirm_title"),
            isPresented: $confirmingDeleteAccount,
            titleVisibility: .visible
        ) {
            Button(localized("cloud_account_delete_confirm_action"), role: .destructive) {
                Task { await performDeleteAccount() }
            }
            Button(localized("取消"), role: .cancel) {}
        } message: {
            Text(localized("cloud_account_delete_confirm_message"))
        }
        .interactiveDismissDisabled(session.busy || deleteBusy)
    }
}

private extension PlatformAccountView {
    private var identityCard: some View {
        let cell = cloudStatus.bootstrap?.cell
        let isOnline = cell?.lifecycle == "online" || cell?.lifecycle == "running"
        return HStack(spacing: 12) {
            Text(verbatim: avatarInitial)
                .font(.system(size: 17, weight: .semibold))
                .foregroundStyle(mobileTheme.actionFg)
                .frame(width: 44, height: 44)
                .background(mobileTheme.accentSoft, in: Circle())

            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(verbatim: resolvedName)
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundStyle(mobileTheme.foreground)
                        .lineLimit(1)
                    Text(verbatim: "Cloud")
                        .font(.system(size: 10, weight: .medium))
                        .foregroundStyle(mobileTheme.secondary)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(mobileTheme.canvas, in: Capsule())
                        .overlay(Capsule().stroke(mobileTheme.border, lineWidth: 0.5))
                }
                if let displayEmail, !displayEmail.isEmpty {
                    Text(verbatim: displayEmail)
                        .font(.footnote)
                        .foregroundStyle(mobileTheme.secondary)
                        .lineLimit(1)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            if cell != nil {
                statusPill(
                    label: localized(isOnline ? "cloud_instance_online" : "cloud_instance_standby"),
                    background: isOnline ? mobileTheme.successSoft : mobileTheme.canvas,
                    foreground: isOnline ? mobileTheme.success : mobileTheme.secondary
                )
            }
        }
        .padding(14)
        .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(16)))
    }

    private var signedOutCard: some View {
        Group {
            if session.busy {
                HStack {
                    ProgressView()
                }
                .frame(maxWidth: .infinity)
                .padding(20)
            } else {
                Button {
                    showingCloudSignIn = true
                } label: {
                    HStack(spacing: 12) {
                        Image(systemName: "icloud.fill")
                            .font(.system(size: 18, weight: .medium))
                            .foregroundStyle(mobileTheme.actionFg)
                            .frame(width: 44, height: 44)
                            .background(mobileTheme.accentSoft, in: Circle())
                        Text(localized("登录 XOPC Cloud"))
                            .font(.body.weight(.semibold))
                            .foregroundStyle(mobileTheme.actionFg)
                        Spacer()
                        Image(systemName: "chevron.right")
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(mobileTheme.tertiary)
                    }
                    .padding(14)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("platform-account-email-sign-in")
            }
        }
        .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(16)))
    }

    private var creditsSection: some View {
        let credits = cloudStatus.bootstrap?.credits
        return VStack(alignment: .leading, spacing: 0) {
            sectionHeader(
                title: localized("cloud_credits_section_title"),
                refreshing: refreshCreditsBusy,
                onRefresh: { Task { await refreshCredits() } }
            )

            VStack(alignment: .leading, spacing: 12) {
                HStack(alignment: .top, spacing: 8) {
                    VStack(alignment: .leading, spacing: 3) {
                        Text(localized("cloud_credits_available"))
                            .font(.caption)
                            .foregroundStyle(mobileTheme.secondary)
                        if refreshCreditsBusy, credits == nil {
                            RoundedRectangle(cornerRadius: mobileTheme.corner(7))
                                .fill(mobileTheme.input)
                                .frame(width: 128, height: 28)
                        } else {
                            HStack(alignment: .lastTextBaseline, spacing: 6) {
                                Text(verbatim: credits?.availableDisplayFormatted ?? "—")
                                    .font(.system(size: 26, weight: .semibold))
                                    .monospacedDigit()
                                    .foregroundStyle(mobileTheme.foreground)
                                if credits != nil {
                                    Text(verbatim: "Credits")
                                        .font(.caption.weight(.medium))
                                        .foregroundStyle(mobileTheme.tertiary)
                                }
                            }
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)

                    Button {
                        openURL(Self.billingConsoleURL)
                    } label: {
                        HStack(spacing: 2) {
                            Text(localized("cloud_credits_billing_link"))
                            Image(systemName: "arrow.up.right")
                                .font(.system(size: 11, weight: .semibold))
                        }
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(mobileTheme.actionFg)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                    }
                    .buttonStyle(.plain)
                }

                if let credits {
                    HStack(spacing: 8) {
                        creditBreakdownCell(
                            label: localized("cloud_credits_monthly_granted"),
                            value: credits.grantedDisplayFormatted
                        )
                        creditBreakdownCell(
                            label: localized("cloud_credits_purchased"),
                            value: credits.purchasedDisplayFormatted
                        )
                    }
                }

                Text(verbatim: localized("cloud_credits_section_footer"))
                    .font(.caption2)
                    .foregroundStyle(mobileTheme.tertiary)
            }
            .padding(.horizontal, 15)
            .padding(.vertical, 14)
            .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(16)))
        }
    }

    private func creditBreakdownCell(label: String, value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(verbatim: label)
                .font(.caption2)
                .foregroundStyle(mobileTheme.tertiary)
            Text(verbatim: value)
                .font(.subheadline.weight(.semibold))
                .monospacedDigit()
                .foregroundStyle(mobileTheme.foreground)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 11)
        .padding(.vertical, 8)
        .background(mobileTheme.canvas, in: .rect(cornerRadius: mobileTheme.corner(10)))
    }

    private var companionsSection: some View {
        let onlineCount = companionDevices.filter { !$0.paused }.count
        let baseTitle = isZhLocale ? "已关联电脑" : "Connected Computers"
        let headerTitle = companionDevices.isEmpty ? baseTitle : "\(baseTitle) (\(onlineCount)/\(companionDevices.count))"

        return VStack(alignment: .leading, spacing: 0) {
            sectionHeader(
                title: headerTitle,
                refreshing: companionBusy,
                onRefresh: { Task { await refreshCompanions() } }
            )

            VStack(spacing: 0) {
                if companionBusy, !companionsLoadedOnce {
                    VStack(alignment: .leading, spacing: 10) {
                        RoundedRectangle(cornerRadius: mobileTheme.corner(12))
                            .fill(mobileTheme.input)
                            .frame(height: 64)
                        RoundedRectangle(cornerRadius: mobileTheme.corner(6))
                            .fill(mobileTheme.input)
                            .frame(width: 180, height: 14)
                    }
                    .padding(14)
                } else if companionDevices.isEmpty {
                    companionsEmptyState
                } else {
                    ForEach(Array(companionDevices.enumerated()), id: \.element.id) { idx, device in
                        if idx > 0 {
                            Divider()
                                .overlay(mobileTheme.border)
                                .padding(.horizontal, 14)
                        }
                        companionDeviceRow(device)
                    }
                }
            }
            .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(16)))
        }
    }

    private var companionsEmptyState: some View {
        VStack(spacing: 8) {
            Image(systemName: "laptopcomputer")
                .font(.system(size: 20, weight: .medium))
                .foregroundStyle(mobileTheme.secondary)
                .frame(width: 44, height: 44)
                .background(mobileTheme.canvas, in: .rect(cornerRadius: mobileTheme.corner(14)))

            Text(verbatim: isZhLocale ? "暂无在线电脑" : "No computers online")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(mobileTheme.foreground)

            Text(verbatim: isZhLocale
                ? "在 Mac、Windows 或 Linux 桌面端登录同一账号，即可远程调用本地项目与编码工具。"
                : "Sign in with the same account on Mac, Windows, or Linux Desktop to access local projects and coding tools.")
                .font(.caption)
                .foregroundStyle(mobileTheme.secondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 8)

            Button {
                MobileMotion.perform(0.2, reduceMotion: reduceMotion) {
                    companionGuideExpanded.toggle()
                }
            } label: {
                HStack(spacing: 4) {
                    Text(verbatim: isZhLocale ? "如何关联电脑" : "How to connect")
                    Image(systemName: companionGuideExpanded ? "chevron.up" : "chevron.down")
                        .font(.system(size: 11, weight: .semibold))
                }
                .font(.caption.weight(.medium))
                .foregroundStyle(mobileTheme.foreground)
                .padding(.horizontal, 14)
                .padding(.vertical, 7)
                .background(mobileTheme.panel, in: Capsule())
                .overlay(Capsule().stroke(mobileTheme.border, lineWidth: 0.8))
            }
            .buttonStyle(.plain)
            .padding(.top, 4)

            if companionGuideExpanded {
                VStack(alignment: .leading, spacing: 8) {
                    guideStepRow(
                        number: "1",
                        text: isZhLocale ? "在电脑上打开 XOPC Desktop 客户端" : "Open XOPC Desktop on your computer"
                    )
                    guideStepRow(
                        number: "2",
                        text: {
                            if let email = displayEmail, !email.isEmpty {
                                return isZhLocale ? "使用 \(email) 登录同一云端账号" : "Sign in with \(email)"
                            }
                            return isZhLocale ? "使用同一 XOPC 云端账号登录" : "Sign in with the same XOPC Cloud account"
                        }()
                    )
                    guideStepRow(
                        number: "3",
                        text: isZhLocale ? "保持电脑联网，点击右上角刷新即可查看并控制" : "Keep your computer online and tap Refresh above"
                    )
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(12)
                .background(mobileTheme.canvas, in: .rect(cornerRadius: mobileTheme.corner(12)))
                .padding(.top, 4)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 16)
        .padding(.vertical, 20)
    }

    private func guideStepRow(number: String, text: String) -> some View {
        HStack(alignment: .top, spacing: 8) {
            Text(verbatim: number)
                .font(.system(size: 10, weight: .semibold))
                .foregroundStyle(mobileTheme.foreground)
                .frame(width: 18, height: 18)
                .background(mobileTheme.panel, in: Circle())
                .overlay(Circle().stroke(mobileTheme.border, lineWidth: 0.5))
            Text(verbatim: text)
                .font(.caption)
                .foregroundStyle(mobileTheme.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    // swiftlint:disable:next cyclomatic_complexity function_body_length
    private func companionDeviceRow(_ device: CloudCompanionDeviceSummary) -> some View {
        let isLocked = device.screenLocked == true && device.unattendedMode != "locked_projects_only"
        let isRunning = !device.paused && !isLocked && !(device.activeToolLabel?.isEmpty ?? true)
        let badgeBg: Color = if device.paused {
            mobileTheme.warningFill
        } else if isLocked {
            mobileTheme.canvas
        } else if isRunning {
            mobileTheme.accentSoft
        } else {
            mobileTheme.successSoft
        }
        let badgeFg: Color = if device.paused {
            mobileTheme.warningForeground
        } else if isLocked {
            mobileTheme.secondary
        } else if isRunning {
            mobileTheme.actionFg
        } else {
            mobileTheme.success
        }

        return VStack(alignment: .leading, spacing: 9) {
            HStack(spacing: 10) {
                Image(systemName: device.kind == "browser_extension" ? "globe" : "laptopcomputer")
                    .font(.system(size: 15, weight: .medium))
                    .foregroundStyle(device.paused ? mobileTheme.tertiary : mobileTheme.foreground)
                    .frame(width: 34, height: 34)
                    .background(mobileTheme.canvas, in: .rect(cornerRadius: mobileTheme.corner(10)))

                VStack(alignment: .leading, spacing: 1) {
                    Text(verbatim: device.displayName)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(mobileTheme.foreground)
                        .lineLimit(1)
                    Text(verbatim: isRunning
                        ? (isZhLocale ? "正在运行 \(device.activeToolLabel ?? "")" : "Running \(device.activeToolLabel ?? "")")
                        : (isZhLocale ? "\(device.platform) · 桌面端" : "\(device.platform) · Desktop"))
                        .font(.caption2)
                        .foregroundStyle(mobileTheme.tertiary)
                        .lineLimit(1)
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                statusPill(
                    label: companionStatusLabel(for: device),
                    background: badgeBg,
                    foreground: badgeFg
                )
            }

            if let projects = device.projects, !projects.isEmpty {
                Text(verbatim: projects.map { project in
                    if let branch = project.gitBranch, !branch.isEmpty {
                        return "\(project.label) (\(branch))"
                    }
                    return project.label
                }.joined(separator: " · "))
                    .font(.caption)
                    .foregroundStyle(mobileTheme.secondary)
                    .lineLimit(2)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(mobileTheme.canvas, in: .rect(cornerRadius: mobileTheme.corner(7)))
            }

            if (device.codingAgents?.isEmpty == false) || device.kind == "desktop" {
                HStack(spacing: 8) {
                    if let agents = device.codingAgents, !agents.isEmpty {
                        Text(verbatim: (isZhLocale ? "编码工具：" : "Tools: ") + agents.joined(separator: " · "))
                            .font(.caption2)
                            .foregroundStyle(mobileTheme.tertiary)
                            .lineLimit(1)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    } else {
                        Spacer()
                    }
                    if device.kind == "desktop" {
                        let busy = togglingCompanionID == device.deviceId
                        Button {
                            Task { await toggleCompanionPause(device) }
                        } label: {
                            HStack(spacing: 5) {
                                if busy {
                                    ProgressView().controlSize(.mini)
                                } else {
                                    Image(systemName: device.paused ? "play.fill" : "pause.fill")
                                        .font(.system(size: 10, weight: .semibold))
                                }
                                Text(verbatim: device.paused
                                    ? (isZhLocale ? "恢复访问" : "Resume access")
                                    : (isZhLocale ? "暂停访问" : "Pause access"))
                                    .font(.caption.weight(.medium))
                            }
                            .foregroundStyle(device.paused ? mobileTheme.actionFg : mobileTheme.foreground)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 6)
                            .background(
                                device.paused ? mobileTheme.accentSoft : mobileTheme.panel,
                                in: .rect(cornerRadius: mobileTheme.corner(8))
                            )
                            .overlay(
                                RoundedRectangle(cornerRadius: mobileTheme.corner(8))
                                    .stroke(device.paused ? Color.clear : mobileTheme.border, lineWidth: 0.8)
                            )
                        }
                        .buttonStyle(.plain)
                        .disabled(busy)
                    }
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 13)
    }

    private var accountManagementSection: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(verbatim: localized("cloud_account_management_section"))
                .font(.caption.weight(.medium))
                .foregroundStyle(mobileTheme.tertiary)
                .padding(.leading, 4)
                .padding(.top, 20)
                .padding(.bottom, 6)

            Button {
                confirmingSignOut = true
            } label: {
                HStack(spacing: 12) {
                    Text(localized("platform_account_sign_out"))
                        .font(.body.weight(.medium))
                        .foregroundStyle(mobileTheme.foreground)
                    Spacer()
                    Image(systemName: "chevron.right")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(mobileTheme.tertiary)
                }
                .padding(.horizontal, 16)
                .frame(minHeight: 52)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(session.busy || deleteBusy)
            .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(16)))
        }
    }

    private var dangerZoneSection: some View {
        VStack(spacing: 6) {
            Button {
                confirmingDeleteAccount = true
            } label: {
                HStack(spacing: 6) {
                    if deleteBusy {
                        ProgressView().controlSize(.small)
                    } else {
                        Image(systemName: "trash")
                            .font(.system(size: 13, weight: .medium))
                    }
                    Text(localized("cloud_account_delete_button"))
                        .font(.subheadline.weight(.medium))
                }
                .foregroundStyle(mobileTheme.danger)
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
            }
            .buttonStyle(.plain)
            .disabled(deleteBusy || session.busy)
            .accessibilityIdentifier("platform-account-delete-button")

            Text(verbatim: localized("cloud_account_delete_footer"))
                .font(.caption2)
                .foregroundStyle(mobileTheme.tertiary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 24)
        }
        .frame(maxWidth: .infinity)
        .padding(.top, 20)
    }

    private func sectionHeader(title: String, refreshing: Bool, onRefresh: @escaping () -> Void) -> some View {
        HStack {
            Text(verbatim: title)
                .font(.caption.weight(.medium))
                .foregroundStyle(mobileTheme.tertiary)
            Spacer()
            Button(action: onRefresh) {
                HStack(spacing: 4) {
                    if refreshing {
                        ProgressView().controlSize(.mini)
                    } else {
                        Image(systemName: "arrow.clockwise")
                            .font(.system(size: 11, weight: .medium))
                    }
                    Text(verbatim: localized(refreshing ? "cloud_credits_refreshing" : "cloud_credits_refresh"))
                        .font(.caption.weight(.medium))
                }
                .foregroundStyle(mobileTheme.secondary)
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
            }
            .buttonStyle(.plain)
            .disabled(refreshing)
        }
        .padding(.leading, 4)
        .padding(.trailing, 2)
        .padding(.top, 16)
        .padding(.bottom, 6)
    }

    private func statusPill(label: String, background: Color, foreground: Color) -> some View {
        HStack(spacing: 5) {
            Circle()
                .fill(foreground)
                .frame(width: 6, height: 6)
            Text(verbatim: label)
                .font(.caption2.weight(.medium))
                .foregroundStyle(foreground)
                .lineLimit(1)
        }
        .padding(.horizontal, 9)
        .padding(.vertical, 4)
        .background(background, in: Capsule())
    }

    private var isZhLocale: Bool {
        locale.identifier.lowercased().hasPrefix("zh")
    }

    private func companionStatusLabel(for device: CloudCompanionDeviceSummary) -> String {
        if device.paused {
            return isZhLocale ? "已暂停" : "Paused"
        }
        if device.screenLocked == true, device.unattendedMode != "locked_projects_only" {
            return isZhLocale ? "锁屏拦截" : "Locked"
        }
        if let active = device.activeToolLabel, !active.isEmpty {
            return isZhLocale ? "执行中" : "Running"
        }
        return isZhLocale ? "在线" : "Online"
    }

    private func refreshCompanions() async {
        guard !companionBusy, let profile = appState.cloudProfile else { return }
        companionBusy = true
        defer {
            companionBusy = false
            companionsLoadedOnce = true
        }
        do {
            let config = try await appState.refreshCloudProfile(id: profile.id, force: false)
            companionDevices = try await CloudAuthClient(baseURL: config.baseURL).fetchCompanionDevices(accessToken: config.token)
        } catch {
            // Non-fatal: keep previous snapshot
        }
    }

    private func toggleCompanionPause(_ device: CloudCompanionDeviceSummary) async {
        guard togglingCompanionID == nil, let profile = appState.cloudProfile else { return }
        togglingCompanionID = device.deviceId
        defer { togglingCompanionID = nil }
        do {
            let config = try await appState.refreshCloudProfile(id: profile.id, force: false)
            try await CloudAuthClient(baseURL: config.baseURL).setCompanionPaused(
                accessToken: config.token,
                deviceId: device.deviceId,
                paused: !device.paused
            )
            await refreshCompanions()
        } catch {
            actionError = error.localizedDescription
        }
    }

    private func refreshCredits() async {
        guard !refreshCreditsBusy else { return }
        refreshCreditsBusy = true
        defer { refreshCreditsBusy = false }
        _ = await appState.refreshCloudBootstrap()
    }

    private func signOutAll() async {
        actionError = nil
        await appState.signOutCloudProfile()
        if session.account != nil {
            await session.signOut()
            await session.clearLocalSession()
        }
    }

    private func performDeleteAccount() async {
        guard !deleteBusy else { return }
        deleteBusy = true
        actionError = nil
        defer { deleteBusy = false }
        do {
            try await appState.deleteCloudAccount()
            await session.clearLocalSession()
        } catch {
            actionError = error.localizedDescription
        }
    }

    private func localized(_ key: String) -> String {
        AppLocalization.string(key, locale: locale)
    }
}

@MainActor
@Observable
final class PlatformAccountSession {
    private(set) var account: PlatformAccount?
    private(set) var busy = false
    var errorKey: String?

    private let client = PlatformAuthClient()
    private let cloudClient = CloudAuthClient()
    private let tokenStore = SystemGatewayTokenStore(service: "platform")
    private let cookieAccount = "console-session"
    private let logger = Logger(subsystem: "ai.xopc.xopc", category: "PlatformAccount")

    func signIn(with identity: PlatformAuthClient.AppleIdentity) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            let cookie = try await client.signIn(with: identity)
            guard let session = try await client.session(cookie: cookie) else {
                throw PlatformAuthClient.Failure.unexpectedResponse
            }
            try tokenStore.save(session.cookie, account: cookieAccount)
            account = session.account
            logger.notice("Apple sign-in established a platform session")
        } catch PlatformAuthClient.Failure.rateLimited {
            errorKey = "platform_account_rate_limited"
        } catch {
            errorKey = "platform_account_sign_in_failed"
        }
    }

    func signInAndExchangeForCloud(
        with identity: PlatformAuthClient.AppleIdentity,
        deviceName: String?
    ) async throws -> CloudMobileTokenResponse {
        guard !busy else { throw CloudAuthError.invalidResponse }
        busy = true
        errorKey = nil
        defer { busy = false }
        do {
            let cookie = try await client.signIn(with: identity)
            let verifiedSession = try await client.session(cookie: cookie)
            let effectiveCookie = verifiedSession?.cookie ?? cookie
            try tokenStore.save(effectiveCookie, account: cookieAccount)
            account = verifiedSession?.account
            let tokens = try await cloudClient.exchangeSessionCookie(effectiveCookie, deviceName: deviceName)
            logger.notice("Apple sign-in exchanged for XOPC Cloud mobile tokens")
            return tokens
        } catch PlatformAuthClient.Failure.rateLimited {
            errorKey = "platform_account_rate_limited"
            throw CloudAuthError.rateLimited
        } catch let cloudError as CloudAuthError {
            throw cloudError
        } catch {
            errorKey = "platform_account_sign_in_failed"
            throw CloudAuthError.server(AppLocalization.resolve("platform_account_sign_in_failed"))
        }
    }

    func restore() async {
        guard !busy, let cookie = tokenStore.load(account: cookieAccount) else { return }
        busy = true
        errorKey = nil
        defer { busy = false }
        do {
            let session = try await client.session(cookie: cookie)
            try tokenStore.save(session?.cookie ?? "", account: cookieAccount)
            account = session?.account
            if session != nil {
                logger.notice("Verified restored platform session with Console")
            }
        } catch is CancellationError {
            return
        } catch {
            errorKey = "platform_account_session_failed"
        }
    }

    func signOut() async {
        guard !busy else { return }
        busy = true
        errorKey = nil
        defer { busy = false }
        do {
            if let cookie = tokenStore.load(account: cookieAccount) {
                try await client.signOut(cookie: cookie)
            }
            try tokenStore.save("", account: cookieAccount)
            account = nil
            logger.notice("Platform session signed out")
        } catch {
            errorKey = "platform_account_sign_out_failed"
        }
    }

    func clearLocalSession() async {
        try? tokenStore.save("", account: cookieAccount)
        account = nil
        errorKey = nil
    }
}
