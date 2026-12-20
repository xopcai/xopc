import SwiftUI
import UIKit

struct ClarificationPalette {
    let surface, grouped, divider, primaryText, secondaryText, tertiaryText: Color
    let accent, onAccent, accentSoft, accentText, tonalFill, tonalText, inputFill, badgeAmberFill, badgeAmberTint, danger: Color
    init(theme: MobileTheme, dark: Bool) {
        surface = theme.panel
        grouped = theme.grouped
        divider = dark ? Color.white.opacity(0.07) : Color.black.opacity(0.06)
        primaryText = theme.foreground
        secondaryText = theme.secondary
        tertiaryText = theme.secondary.opacity(0.75)
        accent = theme.action
        onAccent = theme.onAction
        accentSoft = theme.active
        accentText = theme.action
        tonalFill = theme.input
        tonalText = theme.foreground
        inputFill = theme.canvas
        badgeAmberFill = theme.warningFill
        badgeAmberTint = theme.warningForeground
        danger = theme.danger
    }
}

func clarificationHaptic() {
    UIImpactFeedbackGenerator(style: .light).impactOccurred()
}

struct ClarificationCardShell<Content: View>: View {
    let palette: ClarificationPalette; let cornerRadius: CGFloat; @ViewBuilder let content: Content
    var body: some View {
        content.background(palette.surface, in: .rect(cornerRadius: cornerRadius))
            .accessibilityElement(children: .contain)
    }
}

struct ClarificationCollapsedBar: View {
    let title: String; let progress: String?; let palette: ClarificationPalette; let cornerRadius: CGFloat; let onExpand: () -> Void
    var body: some View {
        HStack(spacing: 10) {
            Circle().fill(palette.accent).frame(width: 8, height: 8)
            Text(title).font(.subheadline.weight(.medium)).foregroundStyle(palette.primaryText).lineLimit(1)
            if let progress {
                Text(progress).font(.caption.monospacedDigit()).foregroundStyle(palette.secondaryText)
            }
            Spacer(minLength: 4)
            Button(action: onExpand) {
                HStack(spacing: 4) { Text("继续").font(.caption.weight(.semibold)); Image(systemName: "chevron.up").font(.caption2.weight(.semibold)) }
                    .foregroundStyle(palette.tonalText).padding(.horizontal, 12).padding(.vertical, 7).background(palette.tonalFill, in: Capsule())
            }.buttonStyle(.plain)
        }.padding(.horizontal, 14).padding(.vertical, 10).frame(maxWidth: .infinity, minHeight: 48)
            .background(palette.surface, in: .rect(cornerRadius: cornerRadius))
    }
}

struct ClarificationOptionsGroup: View {
    let choices: [ClarificationChoice]; let recommendedID, selectedID: String?; let customExpanded, disabled: Bool
    let palette: ClarificationPalette; let onPick: (String) -> Void; let onToggleCustom: () -> Void
    var body: some View {
        VStack(spacing: 0) {
            ForEach(Array(choices.enumerated()), id: \.element.id) { index, choice in
                if index > 0 {
                    Rectangle().fill(palette.divider).frame(height: 0.5).padding(.leading, 14)
                }
                choiceRow(choice)
            }
            Rectangle().fill(palette.divider).frame(height: 0.5).padding(.leading, 14)
            Button(action: onToggleCustom) {
                HStack(spacing: 10) {
                    Image(systemName: "pencil").font(.caption).foregroundStyle(palette.tertiaryText)
                    Text(selectedID == nil ? "其他…" : "补充说明…").font(.subheadline).foregroundStyle(palette.secondaryText)
                    Spacer()
                    Image(systemName: "chevron.right").font(.caption2.weight(.semibold)).foregroundStyle(palette.tertiaryText)
                        .rotationEffect(.degrees(customExpanded ? 90 : 0))
                }.padding(.horizontal, 14).padding(.vertical, 12).frame(maxWidth: .infinity, minHeight: 46).contentShape(.rect)
            }.buttonStyle(.plain).disabled(disabled)
        }.background(palette.grouped, in: .rect(cornerRadius: 14))
    }

    private func choiceRow(_ choice: ClarificationChoice) -> some View {
        let selected = selectedID == choice.id
        return Button { onPick(choice.id) } label: {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(choice.label).font(.subheadline.weight(.medium))
                            .foregroundStyle(selected ? palette.accentText : palette.primaryText).multilineTextAlignment(.leading)
                        if choice.id == recommendedID {
                            Text("推荐").font(.caption2.weight(.medium)).foregroundStyle(palette.accentText)
                                .padding(.horizontal, 7).padding(.vertical, 2).background(palette.accentSoft, in: Capsule())
                        }
                    }
                    if let description = choice.description, !description.isEmpty {
                        Text(description).font(.caption).foregroundStyle(palette.secondaryText).multilineTextAlignment(.leading)
                    }
                }
                Spacer(minLength: 4)
                ZStack {
                    if selected {
                        Circle().fill(palette.accent).frame(width: 20, height: 20)
                        Image(systemName: "checkmark").font(.caption2.weight(.bold)).foregroundStyle(palette.onAccent)
                    } else {
                        Circle().stroke(palette.tertiaryText.opacity(0.55), lineWidth: 1.5).frame(width: 20, height: 20)
                    }
                }.accessibilityHidden(true)
            }.padding(.horizontal, 14).padding(.vertical, 12).frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
                .background(selected ? palette.accentSoft : Color.clear).contentShape(.rect)
        }.buttonStyle(.plain).disabled(disabled).accessibilityAddTraits(selected ? .isSelected : [])
    }
}

struct ClarificationCustomEditor: View {
    let selectedLabel: String?; @Binding var text: String; let limit: Int; let disabled: Bool; let palette: ClarificationPalette; let onClearSelection: () -> Void
    var body: some View {
        let count = text.trimmingCharacters(in: .whitespacesAndNewlines).utf16.count
        VStack(alignment: .leading, spacing: 6) {
            if let selectedLabel {
                HStack {
                    Text(selectedLabel).font(.caption).foregroundStyle(palette.secondaryText).lineLimit(1); Spacer()
                    Button("清除", action: onClearSelection).font(.caption).foregroundStyle(palette.tertiaryText).disabled(disabled)
                }
            }
            TextField(selectedLabel == nil ? "输入回答…" : "补充说明…", text: $text, axis: .vertical)
                .font(.subheadline).foregroundStyle(palette.primaryText).lineLimit(2 ... 5)
                .padding(11).background(palette.inputFill, in: .rect(cornerRadius: 12))
                .disabled(disabled)
            if count >= (limit * 4) / 5 {
                Text("\(count)/\(limit)").font(.caption2.monospacedDigit()).foregroundStyle(count > limit ? palette.danger : palette.tertiaryText)
            }
        }
    }
}

struct ClarificationHeaderActions: View {
    let showMenu, disabled: Bool; let palette: ClarificationPalette; let onAgentDecide, onCancel, onCollapse: () -> Void
    var body: some View {
        HStack(spacing: 2) {
            if showMenu {
                Menu {
                    Button("交给助手", systemImage: "sparkles", action: onAgentDecide)
                    Button("取消", systemImage: "xmark", role: .destructive, action: onCancel)
                } label: {
                    Image(systemName: "ellipsis.circle").font(.callout).foregroundStyle(palette.secondaryText)
                        .frame(width: 30, height: 30).contentShape(.rect)
                }.disabled(disabled).accessibilityLabel("更多操作")
            }
            Button(action: onCollapse) {
                Image(systemName: "chevron.down").font(.footnote.weight(.semibold)).foregroundStyle(palette.secondaryText)
                    .frame(width: 30, height: 30).contentShape(.rect)
            }.buttonStyle(.plain).accessibilityLabel("收起")
        }
    }
}

struct ClarificationCard: View {
    @Environment(\.mobileTheme) private var mobileTheme; @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let clarification: ClarificationRequest; let isSubmitting: Bool; let errorMessage: String?
    let onRespond: (String, ClarificationSubmission?) -> Void
    var onTakeoverBrowser: (() -> Void)?
    @State private var draft = ""; @State private var selectedID: String?
    @State private var editing = false; @State private var collapsed = false; @State private var paramsExpanded = false
    @State private var auditExpanded = false; @State private var denyGuidanceOpen = false; @State private var denyGuidance = ""
    private var palette: ClarificationPalette {
        ClarificationPalette(theme: mobileTheme, dark: colorScheme == .dark)
    }

    private var trimmed: String {
        draft.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var choices: [ClarificationChoice] {
        clarification.choiceDetails ?? []
    }

    private var compose: Bool {
        editing || choices.isEmpty
    }

    var body: some View {
        if clarification.schemaVersion == 2 {
            ClarificationWizard(clarification: clarification, isSubmitting: isSubmitting, errorMessage: errorMessage, onRespond: onRespond)
                .id("\(clarification.scope ?? "").\(clarification.id).\(clarification.version)")
        } else if clarification.expiresAt != nil {
            TimelineView(.periodic(from: .now, by: 1)) { legacyBody(now: $0.date) }
        } else {
            legacyBody(now: .now)
        }
    }

    private func remainingSeconds(at date: Date) -> Int? {
        clarification.expiresAt.map { max(0, Int((Double($0) / 1000 - date.timeIntervalSince1970 - Double(clarification.clockOffset ?? 0) / 1000).rounded(.up))) }
    }

    @ViewBuilder private func legacyBody(now: Date) -> some View {
        let remaining = remainingSeconds(at: now), expired = remaining == 0, disabled = isSubmitting || expired
        if collapsed, clarification.kind != "approval" {
            ClarificationCollapsedBar(title: clarification.question, progress: nil, palette: palette, cornerRadius: mobileTheme.corner(18)) {
                MobileMotion.perform(MobileMotion.exitDuration, reduceMotion: reduceMotion) { collapsed = false }
            }
        } else if clarification.kind == "approval" {
            approvalBody(remaining: remaining, disabled: disabled)
        } else {
            inputBody(remaining: remaining, expired: expired, disabled: disabled)
        }
    }

    private func inputBody(remaining: Int?, expired: Bool, disabled: Bool) -> some View {
        let canSend = !disabled && (selectedID != nil || !trimmed.isEmpty) && trimmed.utf16.count <= 8000
        return ClarificationCardShell(palette: palette, cornerRadius: mobileTheme.corner(20)) {
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 8) {
                    if let remaining {
                        Text(remaining == 0 ? AppLocalization.resolve("已过期") : String(format: "%d:%02d", remaining / 60, remaining % 60))
                            .font(.caption2.monospacedDigit()).foregroundStyle(expired ? palette.danger : palette.secondaryText)
                    }
                    Spacer()
                    ClarificationHeaderActions(showMenu: true, disabled: disabled, palette: palette, onAgentDecide: { onRespond("agent_decide", nil) },
                                               onCancel: { onRespond("cancel", nil) }, onCollapse: { MobileMotion.perform(MobileMotion.exitDuration, reduceMotion: reduceMotion) { collapsed = true } })
                }.padding(.horizontal, 14).padding(.top, 10).padding(.bottom, 4)

                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        Text(clarification.question).font(.subheadline.weight(.semibold)).foregroundStyle(palette.primaryText)
                            .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                        if !choices.isEmpty {
                            ClarificationOptionsGroup(choices: choices, recommendedID: clarification.recommendedChoiceId, selectedID: selectedID,
                                                      customExpanded: compose, disabled: disabled, palette: palette,
                                                      onPick: { choiceID in
                                                          clarificationHaptic()
                                                          if compose || !draft.isEmpty {
                                                              editing = true; selectedID = choiceID
                                                          } else {
                                                              selectedID = choiceID; onRespond("answer", .input(choiceId: choiceID))
                                                          }
                                                      },
                                                      onToggleCustom: { MobileMotion.perform(MobileMotion.microDuration, reduceMotion: reduceMotion) { editing.toggle() } })
                        }
                        if compose {
                            ClarificationCustomEditor(selectedLabel: choices.first { $0.id == selectedID }?.label,
                                                      text: Binding(get: { draft }, set: {
                                                          draft = $0; if !$0.isEmpty {
                                                              editing = true
                                                          }
                                                      }),
                                                      limit: 8000, disabled: disabled, palette: palette, onClearSelection: { selectedID = nil })
                        }
                        if let errorMessage, !errorMessage.isEmpty {
                            Text(errorMessage).font(.caption).foregroundStyle(palette.danger)
                        }
                    }.padding(.horizontal, 16).padding(.bottom, 12)
                }.scrollBounceBehavior(.basedOnSize).frame(maxHeight: 320)

                if compose || isSubmitting {
                    inputFooter(canSend: canSend)
                }
            }
        }
    }

    @ViewBuilder
    private func inputFooter(canSend: Bool) -> some View {
        Rectangle().fill(palette.divider).frame(height: 0.5)
        HStack {
            Spacer()
            Button { clarificationHaptic(); onRespond("answer", .input(choiceId: selectedID, text: trimmed.isEmpty ? nil : trimmed)) } label: {
                Group {
                    if isSubmitting {
                        ProgressView().tint(palette.onAccent)
                    } else {
                        Text("发送").font(.subheadline.weight(.semibold))
                    }
                }
                .foregroundStyle(palette.onAccent).padding(.horizontal, 20).frame(minHeight: 38)
                .background(palette.accent.opacity(canSend ? 1 : 0.4), in: Capsule())
            }.buttonStyle(.plain).disabled(!canSend)
        }.padding(.horizontal, 16).padding(.vertical, 10)
    }
}

private extension ClarificationCard {
    private static let boilerplateRationales: Set<String> = [
        "Unclassified shell command.",
        "Command working directory is outside the workspace.",
        "Command may access the internet or external services.",
        "Approval required before running this action.",
        "Tool policy requires confirmation.",
    ]

    private func approvalBody(remaining: Int?, disabled: Bool) -> some View {
        let approval = clarification.approval
        let command = approval?.commandPreview
        let actionKind = inferredActionKind(command)
        let removesFiles = actionKind == "delete" || command?.removalTargets != nil
        let isHighRisk = removesFiles || approval?.riskTier == "tier3"
        let rawOp = approval?.operation
        let isVaultFillApproval = rawOp == "Fill saved login"
        let isBrowserApproval = isVaultFillApproval
            || rawOp == "Open website"
            || rawOp == "Submit form"
            || rawOp == "Upload files"
        let eyebrow: String = if isHighRisk, command != nil {
            AppLocalization.resolve("高危不可逆操作 · 请核对下方目标与原始命令")
        } else if command?.outsideWorkspace == true {
            AppLocalization.resolve("确认操作 · 需要访问工作区以外的目录")
        } else if isBrowserApproval {
            AppLocalization.resolve("确认后继续")
        } else {
            AppLocalization.resolve("确认操作")
        }
        let iconName = isVaultFillApproval
            ? "key.fill"
            : removesFiles
                ? "trash.fill"
                : actionKind == "read"
                    ? "doc.text.magnifyingglass"
                    : "exclamationmark.shield"
        let approveLabel: LocalizedStringKey = isVaultFillApproval
            ? "允许本次填入"
            : isBrowserApproval
                ? "允许这次"
                : removesFiles ? "确认删除" : "仅允许本次"
        let denyLabel: LocalizedStringKey = isVaultFillApproval
            ? "我自己填"
            : (isBrowserApproval || isHighRisk) ? "取消" : "拒绝"

        return ClarificationCardShell(palette: palette, cornerRadius: mobileTheme.corner(20)) {
            VStack(alignment: .leading, spacing: 12) {
                approvalHeader(
                    eyebrow: eyebrow,
                    operation: approvalTitle(operation: rawOp, command: command, actionKind: actionKind),
                    iconName: iconName,
                    remaining: remaining,
                    caution: isHighRisk
                )
                approvalContext(approval, actionKind: actionKind, isHighRisk: isHighRisk)
                if denyGuidanceOpen {
                    HStack(spacing: 8) {
                        TextField("告诉助手如何调整范围或改用其他方式…", text: $denyGuidance)
                            .font(.subheadline).foregroundStyle(palette.primaryText)
                            .padding(.horizontal, 11).padding(.vertical, 9)
                            .background(palette.inputFill, in: .rect(cornerRadius: 12))
                            .disabled(disabled)
                        Button {
                            clarificationHaptic()
                            onRespond("answer", .approval("deny", guidance: denyGuidance))
                        } label: {
                            Text("拒绝").font(.caption.weight(.semibold))
                                .foregroundStyle(palette.tonalText)
                                .padding(.horizontal, 12).frame(minHeight: 36)
                                .background(palette.tonalFill, in: .rect(cornerRadius: 10))
                        }.buttonStyle(.plain).disabled(disabled)
                    }
                }
                if let errorMessage, !errorMessage.isEmpty {
                    Text(errorMessage).font(.caption).foregroundStyle(palette.danger)
                }
                Rectangle().fill(palette.divider).frame(height: 1).accessibilityHidden(true)
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(isHighRisk
                        ? "仅本次生效 · 高危操作不支持本会话自动通过"
                        : (command != nil && approval?.canApproveForSession == true
                            ? "会话授权仅适用于相同命令和运行目录。" : "仅本次生效"))
                        .font(.caption).foregroundStyle(palette.secondaryText)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 4)
                    if !denyGuidanceOpen {
                        Button {
                            MobileMotion.perform(MobileMotion.microDuration, reduceMotion: reduceMotion) {
                                denyGuidanceOpen = true
                            }
                        } label: {
                            Text("说明原因").font(.caption.weight(.medium)).foregroundStyle(palette.accentText)
                        }.buttonStyle(.plain).disabled(disabled)
                    }
                }
                if let approval, approval.canApproveForSession, !isHighRisk {
                    approvalButton("本会话内允许", decision: "approve_session", disabled: disabled)
                        .accessibilityIdentifier("clarification-approve-session")
                }
                HStack(spacing: 8) {
                    approvalButton(approveLabel, decision: "approve", disabled: disabled, destructive: removesFiles)
                        .accessibilityIdentifier("clarification-approve")
                    approvalButton(denyLabel, decision: "deny", disabled: disabled, guidance: denyGuidance,
                                   afterAction: isVaultFillApproval ? onTakeoverBrowser : nil)
                        .accessibilityIdentifier("clarification-deny")
                }
            }.padding(16)
        }
    }

    private func inferredActionKind(_ command: ClarificationApprovalCommand?) -> String? {
        guard let command else { return nil }
        if let kind = command.actionKind, !kind.isEmpty { return kind }
        if command.removalTargets != nil { return "delete" }
        if command.mayAccessNetwork == true { return "network" }
        return "exec"
    }

    private func friendlyLocations(_ paths: [String]?) -> String? {
        guard let paths, !paths.isEmpty else { return nil }
        let known: [String: String] = [
            "desktop": AppLocalization.resolve("桌面"),
            "downloads": AppLocalization.resolve("下载"),
            "documents": AppLocalization.resolve("文档"),
            "pictures": AppLocalization.resolve("图片"),
            "movies": AppLocalization.resolve("影片"),
            "videos": AppLocalization.resolve("视频"),
            "music": AppLocalization.resolve("音乐"),
        ]
        var labels: [String] = []
        var hasPublic = false
        for raw in paths {
            let norm = raw.replacingOccurrences(of: "\\", with: "/").trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            if norm.lowercased().contains("/users/public") { hasPublic = true }
            let parts = norm.split(separator: "/").map(String.init)
            guard let leaf = parts.last else { continue }
            let label: String
            if let mapped = known[leaf.lowercased()] {
                label = mapped
            } else if parts.count >= 2, let parentMapped = known[parts[parts.count - 2].lowercased()] {
                label = "\(parentMapped) / \(leaf)"
            } else if parts.count >= 2 {
                label = "\(parts[parts.count - 2])/\(leaf)"
            } else {
                label = leaf
            }
            if !labels.contains(label) { labels.append(label) }
        }
        guard !labels.isEmpty else { return nil }
        let joined = labels.prefix(4).joined(separator: "、")
        let publicNote = hasPublic ? AppLocalization.resolve("（含公共目录）") : ""
        return "\(joined)\(publicNote)"
    }

    private func synthesizedIntent(command: ClarificationApprovalCommand, actionKind: String?, locations: String?, rationale: String?) -> String {
        if let summary = command.summary?.trimmingCharacters(in: .whitespacesAndNewlines), !summary.isEmpty {
            return summary
        }
        if let rationale = rationale?.trimmingCharacters(in: .whitespacesAndNewlines), !rationale.isEmpty,
           !Self.boilerplateRationales.contains(rationale)
        {
            return rationale
        }
        let isDelete = actionKind == "delete" || command.removalTargets != nil
        if isDelete {
            if let locations {
                return String(format: AppLocalization.resolve("将直接删除「%@」中的目标文件，删除后可能无法恢复。"), locations)
            }
            return AppLocalization.resolve("命令会直接删除文件，可能无法恢复。")
        }
        if actionKind == "read" {
            if let locations {
                return String(format: AppLocalization.resolve("将在「%@」中仅读取文件信息，不会修改或删除原文件。"), locations)
            }
            return AppLocalization.resolve("仅读取本地文件或目录信息，不会修改原文件。")
        }
        if actionKind == "write" {
            if let locations {
                return String(format: AppLocalization.resolve("将修改或写入「%@」中的本地文件。"), locations)
            }
            return AppLocalization.resolve("将创建或修改本地文件，请确认目标范围无误。")
        }
        if actionKind == "network" || command.mayAccessNetwork == true {
            return AppLocalization.resolve("将执行可能连接网络或外部服务的本地命令，请确认后继续。")
        }
        if command.outsideWorkspace == true, let locations {
            return String(format: AppLocalization.resolve("将在工作区以外的「%@」执行本地命令，请确认后继续。"), locations)
        }
        return AppLocalization.resolve("将在本机执行一条终端命令，可展开下方技术详情查看完整内容。")
    }

    @ViewBuilder
    private func approvalContext(_ approval: ClarificationApproval?, actionKind: String?, isHighRisk: Bool) -> some View {
        if let command = approval?.commandPreview {
            approvalCommandDetails(command, approval: approval, actionKind: actionKind, isHighRisk: isHighRisk)
        } else {
            if let rationale = approval?.rationale, !rationale.isEmpty {
                Text(rationale).font(.footnote).foregroundStyle(palette.secondaryText)
            } else if let operation = approval?.operation, !clarification.question.isEmpty,
                      clarification.question.trimmingCharacters(in: .whitespacesAndNewlines) != operation.trimmingCharacters(in: .whitespacesAndNewlines)
            {
                Text(clarification.question).font(.footnote).foregroundStyle(palette.secondaryText)
            }
            if let approval, approval.target != nil || approval.impact != nil || approval.preview != nil {
                approvalDetails(approval)
            }
        }
    }

    private func approvalTitle(operation: String?, command: ClarificationApprovalCommand?, actionKind: String?) -> String {
        if let command {
            let outside = command.outsideWorkspace == true
            if actionKind == "delete" || command.removalTargets != nil {
                return AppLocalization.resolve("确认删除本地文件")
            }
            if actionKind == "read" {
                return AppLocalization.resolve(outside ? "读取工作区外的本地文件" : "读取本地文件信息")
            }
            if actionKind == "write" {
                return AppLocalization.resolve(outside ? "修改工作区外的文件" : "修改本地文件")
            }
            if actionKind == "network" {
                return AppLocalization.resolve("执行联网操作")
            }
            return AppLocalization.resolve("运行本地命令")
        }
        return switch operation {
        case "Fill saved login": AppLocalization.resolve("确认使用密码本填入")
        case "Open website": AppLocalization.resolve("确认打开网页")
        case "Submit form": AppLocalization.resolve("确认提交网页表单")
        case "Upload files": AppLocalization.resolve("确认上传文件")
        default: operation ?? clarification.question
        }
    }

    private func approvalButton(
        _ title: LocalizedStringKey,
        decision: String,
        disabled: Bool,
        destructive: Bool = false,
        guidance: String? = nil,
        afterAction: (() -> Void)? = nil
    ) -> some View {
        let primary = decision == "approve"
        let bgColor = primary
            ? (destructive ? palette.danger : palette.accent).opacity(disabled ? 0.45 : 1)
            : palette.tonalFill
        return Button {
            clarificationHaptic()
            onRespond("answer", .approval(decision, guidance: guidance))
            afterAction?()
        } label: {
            Group {
                if primary, isSubmitting {
                    ProgressView().tint(palette.onAccent)
                } else {
                    Text(title).font(.subheadline.weight(primary ? .semibold : .medium))
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(.horizontal, 8)
            .foregroundStyle(primary ? palette.onAccent : palette.tonalText)
            .frame(maxWidth: .infinity, minHeight: 44)
            .background(bgColor, in: .rect(cornerRadius: 12))
        }.buttonStyle(.plain).disabled(disabled)
    }

    private func approvalHeader(
        eyebrow: String,
        operation: String,
        iconName: String,
        remaining: Int?,
        caution: Bool
    ) -> some View {
        let expired = remaining == 0
        let urgent = (remaining ?? 999) > 0 && (remaining ?? 999) <= 60
        let countdown = remaining.map { $0 == 0 ? AppLocalization.resolve("已过期") : String(format: "%d:%02d", $0 / 60, $0 % 60) }
        return HStack(spacing: 10) {
            ZStack {
                RoundedRectangle(cornerRadius: 10).fill(caution ? palette.danger.opacity(0.12) : palette.badgeAmberFill)
                    .frame(width: 34, height: 34)
                Image(systemName: iconName).font(.callout.weight(.semibold))
                    .foregroundStyle(caution ? palette.danger : palette.badgeAmberTint)
            }.accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(eyebrow).font(.caption.weight(.medium)).foregroundStyle(palette.secondaryText)
                Text(operation).font(.subheadline.weight(.semibold)).foregroundStyle(palette.primaryText).fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 4)
            if let countdown {
                Text(countdown).font(.caption.monospacedDigit().weight(.medium))
                    .foregroundStyle(expired ? palette.danger : urgent ? palette.badgeAmberTint : palette.secondaryText)
                    .padding(.horizontal, 9).padding(.vertical, 4)
                    .background(expired ? palette.danger.opacity(0.12) : urgent ? palette.badgeAmberFill : palette.grouped, in: Capsule())
            }
        }
    }

    private func approvalTag(_ text: String, bg: Color, fg: Color) -> some View {
        Text(text)
            .font(.caption2.weight(.semibold))
            .foregroundStyle(fg)
            .padding(.horizontal, 9).padding(.vertical, 4)
            .background(bg, in: Capsule())
    }

    private func approvalDetails(_ approval: ClarificationApproval) -> some View {
        VStack(spacing: 0) {
            if let target = approval.target, !target.isEmpty {
                approvalRow(label: "目标", value: target)
            }
            if let impact = approval.impact, !impact.isEmpty {
                if approval.target?.isEmpty == false {
                    Rectangle().fill(palette.divider).frame(height: 0.5).padding(.leading, 14)
                }
                approvalRow(label: "影响", value: impact)
            }
            if let preview = approval.preview {
                if approval.target?.isEmpty == false || approval.impact?.isEmpty == false {
                    Rectangle().fill(palette.divider).frame(height: 0.5).padding(.leading, 14)
                }
                Button { MobileMotion.perform(MobileMotion.microDuration, reduceMotion: reduceMotion) { paramsExpanded.toggle() } } label: {
                    HStack(spacing: 10) {
                        Text("参数").font(.caption).foregroundStyle(palette.tertiaryText).frame(width: 40, alignment: .leading)
                        Text(String(format: AppLocalization.resolve("%lld 项"), approval.argumentsPreview?.count ?? 0)).font(.caption).foregroundStyle(palette.secondaryText)
                        Spacer()
                        Image(systemName: "chevron.right").font(.caption2.weight(.semibold)).foregroundStyle(palette.tertiaryText)
                            .rotationEffect(.degrees(paramsExpanded ? 90 : 0))
                    }.padding(.horizontal, 14).padding(.vertical, 10).contentShape(.rect)
                }.buttonStyle(.plain)
                if paramsExpanded {
                    ScrollView { Text(preview).font(.caption2.monospaced()).foregroundStyle(palette.secondaryText).frame(maxWidth: .infinity, alignment: .leading).textSelection(.enabled) }
                        .frame(maxHeight: 130).padding(.horizontal, 14).padding(.bottom, 10)
                }
            }
        }.background(palette.grouped, in: .rect(cornerRadius: 14))
    }

    private func approvalRow(label: LocalizedStringKey, value: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text(label).font(.caption).foregroundStyle(palette.tertiaryText).frame(width: 52, alignment: .leading)
            Text(value).font(.caption).foregroundStyle(palette.primaryText).frame(maxWidth: .infinity, alignment: .leading).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
        }.padding(.horizontal, 14).padding(.vertical, 10)
    }

    func approvalCommandDetails(_ command: ClarificationApprovalCommand, approval: ClarificationApproval?, actionKind: String?, isHighRisk: Bool) -> some View {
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
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    if isDelete {
                        approvalTag(AppLocalization.resolve("永久删除 · 不可恢复"), bg: palette.danger.opacity(0.12), fg: palette.danger)
                    } else if actionKind == "read" {
                        approvalTag(AppLocalization.resolve("仅读取 · 不修改文件"), bg: palette.accentSoft, fg: palette.accentText)
                    } else if actionKind == "write" {
                        approvalTag(AppLocalization.resolve("修改本地文件"), bg: palette.badgeAmberFill, fg: palette.badgeAmberTint)
                    }
                    if outside {
                        approvalTag(AppLocalization.resolve("工作区外目录"), bg: palette.badgeAmberFill, fg: palette.badgeAmberTint)
                    }
                    if network {
                        approvalTag(AppLocalization.resolve("可能访问网络"), bg: palette.badgeAmberFill, fg: palette.badgeAmberTint)
                    } else if actionKind == "read" {
                        approvalTag(AppLocalization.resolve("不访问网络"), bg: palette.grouped, fg: palette.secondaryText)
                    }
                }
            }

            // Slot 3b: Target list (delete) or friendly locations row
            if let targets = command.removalTargets, !targets.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    Text(String(format: AppLocalization.resolve("待删除目标 (%lld)"), targets.count))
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
                    approvalRow(label: "涉及目录", value: locations)
                }.background(palette.grouped, in: .rect(cornerRadius: 12))
            }

            // Slot 4: Layer 2 Audit Details (collapsed by default for Tier 2, always expanded for Tier 3)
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
                        if let rationale = approval?.rationale, !rationale.isEmpty, rationale != intent {
                            HStack(alignment: .top, spacing: 6) {
                                Text("审校依据").font(.caption2).foregroundStyle(palette.tertiaryText)
                                Text(rationale).font(.caption2).foregroundStyle(palette.secondaryText)
                                    .fixedSize(horizontal: false, vertical: true)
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
            }.background(palette.grouped, in: .rect(cornerRadius: 12))
        }
    }
}
