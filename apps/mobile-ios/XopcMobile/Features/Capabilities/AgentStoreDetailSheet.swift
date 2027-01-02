import SwiftUI

struct AgentStoreAvatar: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let iconUrl: String?
    let emoji: String?
    let origin: URL
    let label: String
    let extent: CGFloat

    var body: some View {
        if let iconUrl, !iconUrl.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            CapabilityLogo(reference: iconUrl, origin: origin, label: label, symbol: "sparkles", extent: extent)
        } else {
            let trimmedEmoji = emoji?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            Text(trimmedEmoji.isEmpty ? "🤖" : trimmedEmoji)
                .font(.system(size: extent * 0.48))
                .frame(width: extent, height: extent)
                .background(mobileTheme.accentSoft, in: .rect(cornerRadius: extent * 0.3))
                .accessibilityHidden(true)
        }
    }
}

struct AgentStoreDetailSheet: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    @Environment(\.dismiss) private var dismiss

    let configuration: GatewayConfiguration
    let item: StoreAgentCatalogItem
    let onInstalled: (String, String?) -> Void
    let onViewInstalled: () -> Void
    let onStartChat: (String) -> Void

    @State private var detail: StoreAgentDetail?
    @State private var loading = false
    @State private var installing = false
    @State private var errorMessage: String?
    @State private var installedAgentId: String?

    private var effectiveInstalled: Bool {
        installedAgentId != nil || detail?.isInstalled == true || item.isInstalled
    }

    private var effectiveAgentId: String? {
        installedAgentId ?? detail?.installedAgentId ?? item.installedAgentId
    }

    private var effectiveMeta: StoreAgentPackageMeta? {
        detail?.agentMeta ?? item.agentMeta
    }

    private var effectiveTitle: String {
        detail?.localizedTitle(locale) ?? item.localizedTitle(locale)
    }

    private var effectiveDescription: String {
        detail?.localizedDescription(locale) ?? item.localizedDescription(locale)
    }

    private var effectiveVerified: Bool {
        detail?.isVerified ?? item.isVerified
    }

    var body: some View {
        VStack(spacing: 0) {
            header
            Divider().overlay(mobileTheme.border)
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    if let errorMessage {
                        MobileInlineBanner(message: errorMessage, tone: .danger)
                    }
                    responsibilityCard
                    if let antiJobs = effectiveMeta?.antiJobs, !antiJobs.isEmpty {
                        antiJobsCard(antiJobs)
                    }
                    if let playbooks = effectiveMeta?.playbooks, !playbooks.isEmpty {
                        playbooksCard(playbooks)
                    }
                    if let dependencies = detail?.dependencyStatus, !dependencies.isEmpty {
                        dependenciesCard(dependencies)
                    }
                    trustBanner
                }
                .padding(.horizontal, 18)
                .padding(.vertical, 14)
            }
            Divider().overlay(mobileTheme.border)
            footer
        }
        .background(mobileTheme.canvas)
        .task(id: item.name) {
            await loadDetail()
        }
    }
}

private extension AgentStoreDetailSheet {
    var header: some View {
        HStack(alignment: .center, spacing: 12) {
            AgentStoreAvatar(
                iconUrl: detail?.branding?.iconUrl ?? item.branding?.iconUrl,
                emoji: effectiveMeta?.emoji,
                origin: configuration.baseURL,
                label: effectiveTitle,
                extent: 50
            )
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 5) {
                    Text(verbatim: effectiveTitle)
                        .font(.headline)
                        .foregroundStyle(mobileTheme.foreground)
                        .lineLimit(1)
                    if effectiveVerified {
                        Image(systemName: "checkmark.seal.fill")
                            .font(.subheadline)
                            .foregroundStyle(mobileTheme.action)
                            .accessibilityLabel(Text("agent_store_verified"))
                    }
                }
                Text(verbatim: subtitleText)
                    .font(.caption)
                    .foregroundStyle(mobileTheme.secondary)
                    .lineLimit(1)
            }
            Spacer(minLength: 8)
            Button {
                dismiss()
            } label: {
                Image(systemName: "xmark")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(mobileTheme.secondary)
                    .frame(width: 30, height: 30)
                    .background(mobileTheme.grouped, in: Circle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("agent-store-detail-close")
        }
        .padding(.horizontal, 18)
        .padding(.top, 18)
        .padding(.bottom, 14)
    }

    var subtitleText: String {
        var parts: [String] = []
        if effectiveVerified {
            parts.append(AppLocalization.string("agent_store_official", locale: locale))
        } else if let author = detail?.author?.username ?? item.author?.username, !author.isEmpty {
            parts.append(author)
        }
        if let version = detail?.versionLabel ?? item.latestVersion, !version.isEmpty {
            parts.append("v\(version)")
        }
        if let downloads = detail?.downloads ?? item.downloads, downloads > 0 {
            parts.append(String(format: AppLocalization.string("agent_store_downloads_fmt", locale: locale), downloads))
        }
        return parts.joined(separator: " · ")
    }

    var responsibilityCard: some View {
        let oneJob = effectiveMeta?.oneJob?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let text = oneJob.isEmpty ? effectiveDescription : oneJob
        return sectionCard(titleKey: "agent_store_one_job") {
            Text(verbatim: text)
                .font(.subheadline)
                .foregroundStyle(mobileTheme.foreground)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    func antiJobsCard(_ items: [String]) -> some View {
        sectionCard(titleKey: "agent_store_anti_jobs") {
            VStack(alignment: .leading, spacing: 6) {
                ForEach(items, id: \.self) { entry in
                    HStack(alignment: .top, spacing: 8) {
                        Text("•")
                            .font(.subheadline)
                            .foregroundStyle(mobileTheme.secondary)
                        Text(verbatim: entry)
                            .font(.footnote)
                            .foregroundStyle(mobileTheme.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
        }
    }

    func playbooksCard(_ playbooks: [StoreAgentPlaybook]) -> some View {
        sectionCard(titleKey: "agent_store_playbooks") {
            VStack(alignment: .leading, spacing: 8) {
                ForEach(Array(playbooks.enumerated()), id: \.element.id) { index, playbook in
                    if index > 0 {
                        Divider().overlay(mobileTheme.border)
                    }
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: playbook.displayTitle)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(mobileTheme.foreground)
                        if let summary = playbook.summary, !summary.isEmpty {
                            Text(verbatim: summary)
                                .font(.footnote)
                                .foregroundStyle(mobileTheme.secondary)
                        }
                    }
                }
            }
        }
    }

    func dependenciesCard(_ dependencies: [StoreAgentDependencyStatus]) -> some View {
        sectionCard(titleKey: "agent_store_dependencies") {
            VStack(alignment: .leading, spacing: 8) {
                ForEach(Array(dependencies.enumerated()), id: \.element.id) { index, dep in
                    if index > 0 {
                        Divider().overlay(mobileTheme.border)
                    }
                    HStack(alignment: .center, spacing: 10) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: dep.title)
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(mobileTheme.foreground)
                            if let reason = dep.reason, !reason.isEmpty {
                                Text(verbatim: reason)
                                    .font(.caption)
                                    .foregroundStyle(mobileTheme.secondary)
                            }
                        }
                        Spacer(minLength: 6)
                        dependencyPill(dep.status)
                    }
                }
            }
        }
    }

    func dependencyPill(_ status: String) -> some View {
        let isReady = status == "installed"
        let key: LocalizedStringKey = switch status {
        case "installed": "capability_state_ready"
        case "needs_auth": "agent_store_dep_needs_auth"
        default: "agent_store_dep_optional"
        }
        return Text(key)
            .font(.caption2.weight(.semibold))
            .foregroundStyle(isReady ? mobileTheme.success : mobileTheme.warningForeground)
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background(isReady ? mobileTheme.successSoft : mobileTheme.warningFill, in: Capsule())
    }

    var trustBanner: some View {
        let hasRoutines = !(effectiveMeta?.routines?.isEmpty ?? true)
        let key: LocalizedStringKey = if !effectiveVerified {
            "agent_store_unverified_notice"
        } else if hasRoutines {
            "agent_store_routine_notice"
        } else {
            "agent_store_safety_notice"
        }
        return HStack(alignment: .top, spacing: 8) {
            Image(systemName: effectiveVerified ? "checkmark.shield.fill" : "exclamationmark.shield.fill")
                .font(.subheadline)
                .foregroundStyle(effectiveVerified ? mobileTheme.actionFg : mobileTheme.warningForeground)
            Text(key)
                .font(.caption)
                .foregroundStyle(effectiveVerified ? mobileTheme.actionFg : mobileTheme.warningForeground)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(effectiveVerified ? mobileTheme.accentSoft : mobileTheme.warningFill, in: .rect(cornerRadius: mobileTheme.corner(14)))
    }

    var footer: some View {
        HStack(spacing: 10) {
            if effectiveInstalled {
                Button {
                    dismiss()
                    onViewInstalled()
                } label: {
                    Text("agent_store_view_installed")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(mobileTheme.foreground)
                        .frame(maxWidth: .infinity)
                        .frame(height: 44)
                        .background(mobileTheme.grouped, in: .rect(cornerRadius: mobileTheme.corner(14)))
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("agent-store-view-installed")

                if let agentId = effectiveAgentId {
                    Button {
                        dismiss()
                        onStartChat(agentId)
                    } label: {
                        Text("agent_store_start_chat")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(mobileTheme.onAction)
                            .frame(maxWidth: .infinity)
                            .frame(height: 44)
                            .background(mobileTheme.action, in: .rect(cornerRadius: mobileTheme.corner(14)))
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("agent-store-start-chat")
                }
            } else {
                Button {
                    Task { await performInstall() }
                } label: {
                    HStack(spacing: 8) {
                        if installing {
                            ProgressView()
                                .tint(mobileTheme.onAction)
                                .scaleEffect(0.85)
                        }
                        Text(installing ? "agent_store_installing" : "agent_store_install_confirm")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(mobileTheme.onAction)
                    }
                    .frame(maxWidth: .infinity)
                    .frame(height: 44)
                    .background(mobileTheme.action, in: .rect(cornerRadius: mobileTheme.corner(14)))
                }
                .buttonStyle(.plain)
                .disabled(installing || loading)
                .opacity(installing || loading ? 0.72 : 1)
                .accessibilityIdentifier("agent-store-install-confirm")
            }
        }
        .padding(.horizontal, 18)
        .padding(.vertical, 12)
        .background(mobileTheme.panel)
    }

    func sectionCard<Content: View>(titleKey: LocalizedStringKey, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(titleKey)
                .font(.caption.weight(.semibold))
                .foregroundStyle(mobileTheme.secondary)
            content()
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(16)))
    }

    func loadDetail() async {
        loading = true
        defer { loading = false }
        do {
            detail = try await GatewayClient(configuration: configuration).fetchAgentStoreDetail(packageName: item.name)
        } catch {
            if !Task.isCancelled {
                // Keep card metadata preview even if detail refresh fails.
            }
        }
    }

    func performInstall() async {
        guard !installing else { return }
        installing = true
        errorMessage = nil
        defer { installing = false }
        do {
            let result = try await GatewayClient(configuration: configuration).installAgentFromStore(
                packageName: item.name,
                locale: locale.identifier,
                includeRoutines: false
            )
            installedAgentId = result.agent.id
            onInstalled(result.agent.id, result.agent.storeVersion)
        } catch {
            if !Task.isCancelled {
                errorMessage = error.localizedDescription
            }
        }
    }
}
