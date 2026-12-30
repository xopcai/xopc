import SwiftUI

enum ProjectCreationSheet: String, Identifiable {
    case task
    case note

    var id: String {
        rawValue
    }

    var actionTitle: LocalizedStringKey {
        switch self {
        case .task: "新建项目任务"
        case .note: "新建项目笔记"
        }
    }
}

enum ProjectSection: String, CaseIterable, Identifiable {
    case overview
    case conversations
    case tasks
    case notes
    case automations

    var id: String {
        rawValue
    }

    var title: LocalizedStringResource {
        switch self {
        case .overview: "概览"
        case .conversations: "对话"
        case .tasks: "任务"
        case .notes: "笔记"
        case .automations: "自动化"
        }
    }
}

struct ProjectOverviewCard: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let project: ProjectRecord
    let agentName: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .top, spacing: 8) {
                if project.pinnedAt != nil {
                    Image(systemName: "pin.fill")
                        .font(.caption)
                        .foregroundStyle(mobileTheme.action)
                        .padding(.top, 5)
                        .accessibilityHidden(true)
                }
                Text(project.name)
                    .mobileTextStyle(.detailTitle)
                    .foregroundStyle(mobileTheme.foreground)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 4)
                if project.status == "archived" {
                    Text("已归档")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(mobileTheme.secondary)
                        .padding(.horizontal, 10).padding(.vertical, 4)
                        .background(mobileTheme.input, in: Capsule())
                }
            }
            if let desc = project.resolvedDescription {
                Text(desc)
                    .font(.subheadline)
                    .foregroundStyle(mobileTheme.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            if agentName != nil || project.workspaceFolderName != nil {
                HStack(spacing: 8) {
                    if let agentName {
                        Label(agentName, systemImage: "sparkles")
                            .font(.caption.weight(.medium))
                            .foregroundStyle(mobileTheme.actionFg)
                            .padding(.horizontal, 8).padding(.vertical, 4)
                            .background(mobileTheme.accentSoft, in: .rect(cornerRadius: mobileTheme.corner(8)))
                    }
                    if let folder = project.workspaceFolderName {
                        Label(folder, systemImage: "folder")
                            .font(.caption.weight(.medium))
                            .foregroundStyle(mobileTheme.secondary)
                            .lineLimit(1)
                            .padding(.horizontal, 8).padding(.vertical, 4)
                            .background(mobileTheme.canvas, in: .rect(cornerRadius: mobileTheme.corner(8)))
                    }
                }
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(18)))
    }
}

struct ProjectSessionCard: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let title: String
    let subtitle: String?
    let symbol: String

    var body: some View {
        HStack(spacing: 10) {
            MobileListGlyph(systemImage: symbol)
            VStack(alignment: .leading, spacing: 3) {
                Text(title).mobileTextStyle(.rowTitle).foregroundStyle(mobileTheme.foreground).lineLimit(1)
                if let subtitle {
                    Text(subtitle).mobileTextStyle(.caption).foregroundStyle(mobileTheme.secondary)
                }
            }
            Spacer(minLength: 4)
            Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(mobileTheme.secondary)
        }
        .padding(.horizontal, 14).padding(.vertical, 12)
        .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(18)))
    }
}

enum ProjectLoadResult: Sendable {
    case project(ProjectRecord)
    case projectFailed(String)
    case sessions([ConversationSummary])
    case tasks([TaskListItem])
    case notes([NoteSummary])
    case automations([AutomationRecord])
    case agents([AgentSummary])
    case failed(String)
}
