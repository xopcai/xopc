import SwiftUI

struct TaskDetailResult: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.openURL) private var openURL
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var showAllEvidence = false
    let configuration: GatewayConfiguration
    let conversationID: String?
    let result: TaskDetailResultData

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("交付结果与依据")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(mobileTheme.foreground)

            if !result.summary.isEmpty {
                markdown(result.summary, conversationID: conversationID)
            }

            if !result.deliverables.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    Text("交付物")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(.secondary)
                    ForEach(result.deliverables) { item in
                        deliverableRow(item)
                    }
                }
                .padding(.top, result.summary.isEmpty ? 0 : 4)
            }

            if !result.evidenceItems.isEmpty {
                evidenceSection(result.evidenceItems, conversationID: conversationID)
                    .padding(.top, (result.summary.isEmpty && result.deliverables.isEmpty) ? 0 : 6)
            }

            if !result.remainingWork.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    Text("待继续事项")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(.secondary)
                    markdown(
                        result.remainingWork.map { "- \($0)" }.joined(separator: "\n"),
                        conversationID: conversationID
                    )
                }
                .padding(.top, 4)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .background(mobileTheme.card, in: RoundedRectangle(cornerRadius: mobileTheme.corner(16)))
    }

    @ViewBuilder
    private func deliverableRow(_ item: TaskDeliverableDisplay) -> some View {
        let externalURL: URL? = {
            guard let uri = item.uri, let url = URL(string: uri),
                  let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https"
            else { return nil }
            return url
        }()
        let rowContent = HStack(spacing: 10) {
            Image(systemName: externalURL != nil ? "arrow.up.right.square" : "doc.text")
                .font(.subheadline)
                .foregroundStyle(mobileTheme.action)
                .frame(width: 28, height: 28)
                .background(mobileTheme.accentSoft, in: RoundedRectangle(cornerRadius: 8))
            VStack(alignment: .leading, spacing: 2) {
                Text(item.title)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(mobileTheme.foreground)
                    .lineLimit(2)
                if let uri = item.uri, uri != item.title {
                    Text(uri)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
            }
            Spacer(minLength: 0)
            if externalURL != nil {
                Image(systemName: "chevron.right")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.tertiary)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .background(mobileTheme.input, in: RoundedRectangle(cornerRadius: mobileTheme.corner(12)))

        if let externalURL {
            Button { openURL(externalURL) } label: { rowContent }
                .buttonStyle(.plain)
        } else {
            rowContent
        }
    }

    @ViewBuilder
    private func evidenceSection(_ items: [TaskEvidenceDisplay], conversationID: String?) -> some View {
        let visible = showAllEvidence ? items : Array(items.prefix(3))
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("验证依据")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(.secondary)
                Spacer()
                Text("\(items.count)")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2)
                    .background(mobileTheme.input, in: Capsule())
            }
            ForEach(visible) { item in
                evidenceCard(item, conversationID: conversationID)
            }
            if items.count > 3 {
                Button {
                    withAnimation(MobileMotion.animation(0.2, reduceMotion: reduceMotion)) {
                        showAllEvidence.toggle()
                    }
                } label: {
                    HStack(spacing: 4) {
                        Text(showAllEvidence ? "收起部分依据" : "展开其余 \(items.count - 3) 条依据")
                        Image(systemName: showAllEvidence ? "chevron.up" : "chevron.down")
                    }
                    .font(.caption.weight(.medium))
                    .foregroundStyle(mobileTheme.action)
                    .padding(.vertical, 4)
                }
                .buttonStyle(.plain)
            }
        }
    }

    private func evidenceCard(_ item: TaskEvidenceDisplay, conversationID: String?) -> some View {
        let verified = item.strength == "verified"
        let externalURL: URL? = {
            guard let uri = item.uri, let url = URL(string: uri),
                  let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https"
            else { return nil }
            return url
        }()
        let iconName = switch item.kind {
        case "artifact": "doc.text"
        case "test": "checkmark.shield"
        case "source": "link"
        default: "sparkles"
        }

        return VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top, spacing: 8) {
                Image(systemName: iconName)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(verified ? mobileTheme.success : mobileTheme.action)
                    .padding(.top, 2)
                evidenceTitle(item, externalURL: externalURL)
                Spacer(minLength: 6)
                Text(verified ? "已验证" : "待核验")
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(verified ? mobileTheme.success : mobileTheme.secondary)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 3)
                    .background(verified ? mobileTheme.successSoft : mobileTheme.card, in: Capsule())
            }
            if !item.summary.isEmpty {
                markdown(item.summary, conversationID: conversationID)
            }
            if externalURL == nil, let uri = item.uri, !uri.isEmpty, uri != item.title {
                Text(uri)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12)
        .background(mobileTheme.input, in: RoundedRectangle(cornerRadius: mobileTheme.corner(12)))
    }

    @ViewBuilder
    private func evidenceTitle(_ item: TaskEvidenceDisplay, externalURL: URL?) -> some View {
        if let externalURL {
            Button { openURL(externalURL) } label: {
                Text(item.title.isEmpty ? (item.uri ?? "查看来源") : item.title)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(mobileTheme.action)
                    .multilineTextAlignment(.leading)
            }
            .buttonStyle(.plain)
        } else {
            Text(item.title.isEmpty ? "执行依据" : item.title)
                .font(.subheadline.weight(.medium))
                .foregroundStyle(mobileTheme.foreground)
                .multilineTextAlignment(.leading)
        }
    }

    private func markdown(_ text: String, conversationID: String?) -> some View {
        TaskDetailMarkdown(configuration: configuration, conversationID: conversationID, text: text)
    }
}

struct TaskDetailMarkdown: View {
    let configuration: GatewayConfiguration
    let conversationID: String?
    let text: String

    var body: some View {
        MarkdownBodyView(
            parts: MarkdownBlock.parse(text).map(MarkdownPart.init),
            configuration: configuration,
            conversationID: conversationID,
            markdown: text
        )
    }
}

struct TaskDetailResultData {
    let summary: String
    let remainingWork: [String]
    let deliverables: [TaskDeliverableDisplay]
    let evidenceItems: [TaskEvidenceDisplay]

    var isEmpty: Bool {
        summary.isEmpty && remainingWork.isEmpty && deliverables.isEmpty && evidenceItems.isEmpty
    }

    init(_ detail: TaskDetailEnvelope) {
        let latestReceipt = detail.receipts?.max(by: { ($0.finalizedAt ?? 0) < ($1.finalizedAt ?? 0) })
        summary = latestReceipt?.summary?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        remainingWork = latestReceipt?.remainingWork ?? []
        deliverables = Self.resolvedDeliverables(detail)
        evidenceItems = Self.resolvedEvidence(latestReceipt)
    }

    private static func resolvedDeliverables(_ detail: TaskDetailEnvelope) -> [TaskDeliverableDisplay] {
        var items: [TaskDeliverableDisplay] = []
        var seen = Set<String>()
        for deliverable in detail.deliverables ?? [] {
            let key = deliverable.displayURI ?? deliverable.displayTitle
            if seen.insert(key).inserted {
                items.append(TaskDeliverableDisplay(
                    id: "del:\(deliverable.id)",
                    title: deliverable.displayTitle,
                    uri: deliverable.displayURI
                ))
            }
        }
        for edge in detail.context ?? [] where edge.role == "deliverable" || edge.role == "evidence" {
            let title = edge.title?.trimmingCharacters(in: .whitespacesAndNewlines)
            let resolvedTitle = (title?.isEmpty == false) ? title! : edge.targetId
            let uri = ["file", "url"].contains(edge.targetKind) ? edge.targetId : nil
            let key = uri ?? resolvedTitle
            if seen.insert(key).inserted {
                items.append(TaskDeliverableDisplay(
                    id: "ctx:\(edge.id)",
                    title: resolvedTitle,
                    uri: uri
                ))
            }
        }
        return items
    }

    private static func resolvedEvidence(_ latestReceipt: TaskReceipt?) -> [TaskEvidenceDisplay] {
        let source = latestReceipt?.evidence ?? []
        return source.enumerated().map { index, item in
            TaskEvidenceDisplay(
                id: "\(index):\(item.title):\(item.uri ?? "")",
                kind: item.kind,
                title: item.title.trimmingCharacters(in: .whitespacesAndNewlines),
                summary: item.summary?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "",
                strength: item.strength,
                provenance: item.provenance,
                uri: item.uri?.trimmingCharacters(in: .whitespacesAndNewlines)
            )
        }.filter { !$0.title.isEmpty || !$0.summary.isEmpty }
    }
}

struct TaskDeliverableDisplay: Identifiable {
    let id: String
    let title: String
    let uri: String?
}

struct TaskEvidenceDisplay: Identifiable {
    let id: String
    let kind: String
    let title: String
    let summary: String
    let strength: String
    let provenance: String?
    let uri: String?
}
