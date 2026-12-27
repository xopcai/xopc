import SwiftUI

struct ClarificationCommandDetails: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.locale) private var locale

    private var isZh: Bool {
        ClarificationApprovalLocalizer.isZh(locale)
    }

    let command: ClarificationApprovalCommand
    let approval: ClarificationApproval?
    let actionKind: String?
    let isHighRisk: Bool
    let palette: ClarificationPalette
    @Binding var auditExpanded: Bool

    private static let boilerplateRationales: Set<String> = [
        "Unclassified shell command.",
        "Command working directory is outside the workspace.",
        "Command may access the internet or external services.",
        "Approval required before running this action.",
        "Tool policy requires confirmation."
    ]

    var body: some View {
        let isDelete = actionKind == "delete" || command.removalTargets != nil
        let outside = command.outsideWorkspace == true
        let network = command.mayAccessNetwork == true
        let rawPaths = (command.accessedPaths?.isEmpty == false)
            ? command.accessedPaths
            : (outside ? command.workingDirectory.map { [$0] } : nil)
        let locations = friendlyLocations(rawPaths)
        let intent = synthesizedIntent(command: command, actionKind: actionKind, locations: locations, rationale: approval?.rationale)
        let showAudit = isHighRisk || auditExpanded

        return VStack(alignment: .leading, spacing: 10) {
            // Slot 2: Plain-language intent
            Text(intent)
                .font(.subheadline)
                .foregroundStyle(palette.primaryText)
                .fixedSize(horizontal: false, vertical: true)

            // Slot 3a: Nature tags
            natureTags(isDelete: isDelete, outside: outside, network: network)

            // Slot 3b: Target list (delete) or friendly locations row
            if let targets = command.removalTargets, !targets.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    Text(String(format: AppLocalization.resolve("待删除目标 (%lld)", locale: locale), targets.count))
                        .font(.caption.weight(.semibold)).foregroundStyle(palette.danger)
                    ForEach(targets, id: \.self) { path in
                        Text(path).font(.caption.monospaced()).foregroundStyle(palette.primaryText)
                            .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                    }
                }
                .padding(11).frame(maxWidth: .infinity, alignment: .leading)
                .background(palette.danger.opacity(0.08), in: .rect(cornerRadius: 12))
            } else if let locations {
                VStack(spacing: 0) {
                    clarificationApprovalRow(label: "涉及目录", value: locations, palette: palette)
                }.background(palette.grouped, in: .rect(cornerRadius: 12))
            }

            // Slot 4: Layer 2 Audit Details (collapsed by default for Tier 2, always expanded for Tier 3)
            auditDetails(showAudit: showAudit, intent: intent)
        }
    }

    private func natureTags(isDelete: Bool, outside: Bool, network: Bool) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                if isDelete {
                    approvalTag(AppLocalization.resolve("永久删除 · 不可恢复", locale: locale), background: palette.danger.opacity(0.12), foreground: palette.danger)
                } else if actionKind == "read" {
                    approvalTag(AppLocalization.resolve("仅读取 · 不修改文件", locale: locale), background: palette.accentSoft, foreground: palette.accentText)
                } else if actionKind == "write" {
                    approvalTag(AppLocalization.resolve("修改本地文件", locale: locale), background: palette.badgeAmberFill, foreground: palette.badgeAmberTint)
                }
                if outside {
                    approvalTag(AppLocalization.resolve("工作区外目录", locale: locale), background: palette.badgeAmberFill, foreground: palette.badgeAmberTint)
                }
                if network {
                    approvalTag(AppLocalization.resolve("可能访问网络", locale: locale), background: palette.badgeAmberFill, foreground: palette.badgeAmberTint)
                } else if actionKind == "read" {
                    approvalTag(AppLocalization.resolve("不访问网络", locale: locale), background: palette.grouped, foreground: palette.secondaryText)
                }
            }
        }
    }

    private func auditDetails(showAudit: Bool, intent: String) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            if isHighRisk {
                HStack(spacing: 6) {
                    Image(systemName: "terminal").font(.caption).foregroundStyle(palette.secondaryText)
                    Text("原始命令（高危操作默认展开）").font(.caption.weight(.medium)).foregroundStyle(palette.secondaryText)
                    Spacer()
                    if let shell = command.shell {
                        Text(shell).font(.caption2).foregroundStyle(palette.tertiaryText)
                    }
                }.padding(.horizontal, 12).padding(.vertical, 9)
            } else {
                Button {
                    MobileMotion.perform(MobileMotion.microDuration, reduceMotion: reduceMotion) {
                        auditExpanded.toggle()
                    }
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "terminal").font(.caption).foregroundStyle(palette.secondaryText)
                        Text("查看原始命令与技术详情").font(.caption.weight(.medium)).foregroundStyle(palette.secondaryText)
                        Spacer()
                        if let shell = command.shell {
                            Text(shell).font(.caption2).foregroundStyle(palette.tertiaryText)
                        }
                        Image(systemName: "chevron.right").font(.caption2.weight(.semibold)).foregroundStyle(palette.tertiaryText)
                            .rotationEffect(.degrees(auditExpanded ? 90 : 0))
                    }.padding(.horizontal, 12).padding(.vertical, 10).contentShape(.rect)
                }.buttonStyle(.plain)
            }

            if showAudit {
                auditContent(intent: intent)
            }
        }.background(palette.grouped, in: .rect(cornerRadius: 12))
    }

    @ViewBuilder
    private func auditContent(intent: String) -> some View {
        Rectangle().fill(palette.divider).frame(height: 0.5)
        VStack(alignment: .leading, spacing: 8) {
            ScrollView {
                Text(command.text).font(.caption.monospaced()).foregroundStyle(palette.primaryText)
                    .textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
            }.frame(maxHeight: 160)
                .padding(9).background(palette.surface, in: .rect(cornerRadius: 8))

            if command.truncated == true {
                Text("命令预览已截断。").font(.caption).foregroundStyle(palette.badgeAmberTint)
            }
            if let directory = command.workingDirectory, !directory.isEmpty {
                HStack(alignment: .top, spacing: 6) {
                    Text("运行目录").font(.caption2).foregroundStyle(palette.tertiaryText)
                    Text(directory).font(.caption2.monospaced()).foregroundStyle(palette.secondaryText)
                        .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                }
            }
            if let rationale = approval?.rationale, !rationale.isEmpty {
                let localizedRationale = ClarificationApprovalLocalizer.rationale(rationale, isZh: isZh)
                if localizedRationale != intent {
                    HStack(alignment: .top, spacing: 6) {
                        Text("审校依据").font(.caption2).foregroundStyle(palette.tertiaryText)
                        Text(localizedRationale).font(.caption2).foregroundStyle(palette.secondaryText)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
            if let extra = approval?.extraCommandArgumentsPreview {
                VStack(alignment: .leading, spacing: 3) {
                    Text("其他参数").font(.caption2).foregroundStyle(palette.tertiaryText)
                    ScrollView {
                        Text(extra).font(.caption2.monospaced()).foregroundStyle(palette.secondaryText)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }.frame(maxHeight: 90)
                }
            }
        }.padding(10)
    }

    private func friendlyLocations(_ paths: [String]?) -> String? {
        guard let paths, !paths.isEmpty else { return nil }
        let known: [String: String] = [
            "desktop": AppLocalization.resolve("桌面", locale: locale),
            "downloads": AppLocalization.resolve("下载", locale: locale),
            "documents": AppLocalization.resolve("文档", locale: locale),
            "pictures": AppLocalization.resolve("图片", locale: locale),
            "movies": AppLocalization.resolve("影片", locale: locale),
            "videos": AppLocalization.resolve("视频", locale: locale),
            "music": AppLocalization.resolve("音乐", locale: locale)
        ]
        var labels: [String] = []
        var hasPublic = false
        for raw in paths {
            let norm = raw.replacingOccurrences(of: "\\", with: "/").trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            if norm.lowercased().contains("/users/public") {
                hasPublic = true
            }
            let parts = norm.split(separator: "/").map(String.init)
            guard let leaf = parts.last else { continue }
            let label: String = if let mapped = known[leaf.lowercased()] {
                mapped
            } else if parts.count >= 2, let parentMapped = known[parts[parts.count - 2].lowercased()] {
                "\(parentMapped) / \(leaf)"
            } else if parts.count >= 2 {
                "\(parts[parts.count - 2])/\(leaf)"
            } else {
                leaf
            }
            if !labels.contains(label) {
                labels.append(label)
            }
        }
        guard !labels.isEmpty else { return nil }
        let joined = labels.prefix(4).joined(separator: isZh ? "、" : ", ")
        let publicNote = hasPublic ? AppLocalization.resolve("（含公共目录）", locale: locale) : ""
        return "\(joined)\(publicNote)"
    }

    private func synthesizedIntent(command: ClarificationApprovalCommand, actionKind: String?, locations: String?, rationale: String?) -> String {
        if let summary = command.summary?.trimmingCharacters(in: .whitespacesAndNewlines), !summary.isEmpty {
            return summary
        }
        if let rationale = rationale?.trimmingCharacters(in: .whitespacesAndNewlines), !rationale.isEmpty,
           !Self.boilerplateRationales.contains(rationale)
        {
            return ClarificationApprovalLocalizer.rationale(rationale, isZh: isZh)
        }
        let isDelete = actionKind == "delete" || command.removalTargets != nil
        if isDelete {
            if let locations {
                return String(format: AppLocalization.resolve("将直接删除「%@」中的目标文件，删除后可能无法恢复。", locale: locale), locations)
            }
            return AppLocalization.resolve("命令会直接删除文件，可能无法恢复。", locale: locale)
        }
        if actionKind == "read" {
            if let locations {
                return String(format: AppLocalization.resolve("将在「%@」中仅读取文件信息，不会修改或删除原文件。", locale: locale), locations)
            }
            return AppLocalization.resolve("仅读取本地文件或目录信息，不会修改原文件。", locale: locale)
        }
        if actionKind == "write" {
            if let locations {
                return String(format: AppLocalization.resolve("将修改或写入「%@」中的本地文件。", locale: locale), locations)
            }
            return AppLocalization.resolve("将创建或修改本地文件，请确认目标范围无误。", locale: locale)
        }
        if actionKind == "network" || command.mayAccessNetwork == true {
            return AppLocalization.resolve("将执行可能连接网络或外部服务的本地命令，请确认后继续。", locale: locale)
        }
        if command.outsideWorkspace == true, let locations {
            return String(format: AppLocalization.resolve("将在工作区以外的「%@」执行本地命令，请确认后继续。", locale: locale), locations)
        }
        return AppLocalization.resolve("将在本机执行一条终端命令，可展开下方技术详情查看完整内容。", locale: locale)
    }

    private func approvalTag(_ text: String, background: Color, foreground: Color) -> some View {
        Text(text)
            .font(.caption2.weight(.semibold))
            .foregroundStyle(foreground)
            .padding(.horizontal, 9).padding(.vertical, 4)
            .background(background, in: Capsule())
    }
}
