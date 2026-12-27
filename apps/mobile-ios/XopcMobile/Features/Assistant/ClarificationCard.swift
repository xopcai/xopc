import SwiftUI
import UIKit

struct ClarificationCard: View {
    @Environment(\.mobileTheme) private var mobileTheme; @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.locale) private var locale
    let clarification: ClarificationRequest; let isSubmitting: Bool; let errorMessage: String?
    let onRespond: (String, ClarificationSubmission?) -> Void
    var onTakeoverBrowser: (() -> Void)?
    @State private var draft = ""; @State private var selectedID: String?
    @State private var editing = false; @State private var collapsed = false; @State private var paramsExpanded = false
    @State private var auditExpanded = false; @State private var denyGuidanceOpen = false; @State private var denyGuidance = ""
    private var isZh: Bool {
        ClarificationApprovalLocalizer.isZh(locale)
    }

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
        let (eyebrow, iconName) = approvalHeading(command: command, actionKind: actionKind, isHighRisk: isHighRisk, isBrowserApproval: isBrowserApproval, isVaultFillApproval: isVaultFillApproval)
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
                let resolvedTitle = approvalTitle(operation: rawOp, command: command, actionKind: actionKind)
                approvalHeader(
                    eyebrow: eyebrow,
                    operation: resolvedTitle,
                    iconName: iconName,
                    remaining: remaining,
                    caution: isHighRisk
                )
                approvalContext(approval, actionKind: actionKind, isHighRisk: isHighRisk, resolvedTitle: resolvedTitle)
                denialGuidance(disabled: disabled)

                if let errorMessage, !errorMessage.isEmpty {
                    Text(errorMessage).font(.caption).foregroundStyle(palette.danger)
                }
                approvalScope(disabled: disabled, isHighRisk: isHighRisk, allowsSession: command != nil && approval?.canApproveForSession == true)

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

    private func approvalHeading(command: ClarificationApprovalCommand?, actionKind: String?, isHighRisk: Bool, isBrowserApproval: Bool, isVaultFillApproval: Bool) -> (String, String) {
        let removesFiles = actionKind == "delete" || command?.removalTargets != nil
        let eyebrow: String = if isHighRisk, command != nil {
            AppLocalization.resolve("高危不可逆操作 · 请核对下方目标与原始命令", locale: locale)
        } else if command?.outsideWorkspace == true {
            AppLocalization.resolve("确认操作 · 需要访问工作区以外的目录", locale: locale)
        } else if isBrowserApproval {
            AppLocalization.resolve("确认后继续", locale: locale)
        } else {
            AppLocalization.resolve("确认操作", locale: locale)
        }
        let iconName = isVaultFillApproval
            ? "key.fill"
            : removesFiles
            ? "trash.fill"
            : actionKind == "read"
            ? "doc.text.magnifyingglass"
            : "exclamationmark.shield"
        return (eyebrow, iconName)
    }

    @ViewBuilder
    private func denialGuidance(disabled: Bool) -> some View {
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
    }

    @ViewBuilder
    private func approvalScope(disabled: Bool, isHighRisk: Bool, allowsSession: Bool) -> some View {
        Rectangle().fill(palette.divider).frame(height: 1).accessibilityHidden(true)
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(isHighRisk
                ? "仅本次生效 · 高危操作不支持本会话自动通过"
                : (allowsSession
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
    }

    private func inferredActionKind(_ command: ClarificationApprovalCommand?) -> String? {
        guard let command else { return nil }
        if let kind = command.actionKind, !kind.isEmpty {
            return kind
        }
        if command.removalTargets != nil {
            return "delete"
        }
        if command.mayAccessNetwork == true {
            return "network"
        }
        return "exec"
    }

    @ViewBuilder
    private func approvalContext(_ approval: ClarificationApproval?, actionKind: String?, isHighRisk: Bool, resolvedTitle: String) -> some View {
        if let command = approval?.commandPreview {
            ClarificationCommandDetails(command: command, approval: approval, actionKind: actionKind, isHighRisk: isHighRisk, palette: palette, auditExpanded: $auditExpanded)
        } else {
            if let rationale = approval?.rationale, !rationale.isEmpty {
                Text(ClarificationApprovalLocalizer.rationale(rationale, isZh: isZh))
                    .font(.footnote).foregroundStyle(palette.secondaryText)
            } else if let operation = approval?.operation, !clarification.question.isEmpty,
                      clarification.question.trimmingCharacters(in: .whitespacesAndNewlines) != operation.trimmingCharacters(in: .whitespacesAndNewlines)
            {
                let localizedQuestion = ClarificationApprovalLocalizer.question(clarification.question, isZh: isZh)
                if localizedQuestion != resolvedTitle.trimmingCharacters(in: .whitespacesAndNewlines) {
                    Text(localizedQuestion)
                        .font(.footnote).foregroundStyle(palette.secondaryText)
                }
            }
            if let approval, approval.target != nil || approval.impact != nil || approval.preview != nil {
                approvalDetails(approval)
            }
        }
    }

    private func approvalTitle(operation: String?, command: ClarificationApprovalCommand?, actionKind: String?) -> String {
        if let command {
            return commandTitle(command, actionKind: actionKind)
        }
        return switch operation {
        case "Fill saved login": AppLocalization.resolve("确认使用密码本填入", locale: locale)
        case "Open website": AppLocalization.resolve("确认打开网页", locale: locale)
        case "Submit form": AppLocalization.resolve("确认提交网页表单", locale: locale)
        case "Upload files": AppLocalization.resolve("确认上传文件", locale: locale)
        case let value?: ClarificationApprovalLocalizer.operation(value, isZh: isZh)
        case nil: ClarificationApprovalLocalizer.question(clarification.question, isZh: isZh)
        }
    }

    private func commandTitle(_ command: ClarificationApprovalCommand, actionKind: String?) -> String {
        let outside = command.outsideWorkspace == true
        if actionKind == "delete" || command.removalTargets != nil {
            return AppLocalization.resolve("确认删除本地文件", locale: locale)
        }
        if actionKind == "read" {
            return AppLocalization.resolve(outside ? "读取工作区外的本地文件" : "读取本地文件信息", locale: locale)
        }
        if actionKind == "write" {
            return AppLocalization.resolve(outside ? "修改工作区外的文件" : "修改本地文件", locale: locale)
        }
        if actionKind == "network" {
            return AppLocalization.resolve("执行联网操作", locale: locale)
        }
        return AppLocalization.resolve("运行本地命令", locale: locale)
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
        let countdown = remaining.map { $0 == 0 ? AppLocalization.resolve("已过期", locale: locale) : String(format: "%d:%02d", $0 / 60, $0 % 60) }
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

    private func approvalDetails(_ approval: ClarificationApproval) -> some View {
        VStack(spacing: 0) {
            if let target = approval.target, !target.isEmpty {
                clarificationApprovalRow(label: "目标", value: ClarificationApprovalLocalizer.target(target, isZh: isZh), palette: palette)
            }
            if let impact = approval.impact, !impact.isEmpty {
                if approval.target?.isEmpty == false {
                    Rectangle().fill(palette.divider).frame(height: 0.5).padding(.leading, 14)
                }
                clarificationApprovalRow(label: "影响", value: ClarificationApprovalLocalizer.impact(impact, isZh: isZh), palette: palette)
            }
            if let preview = approval.preview {
                if approval.target?.isEmpty == false || approval.impact?.isEmpty == false {
                    Rectangle().fill(palette.divider).frame(height: 0.5).padding(.leading, 14)
                }
                Button { MobileMotion.perform(MobileMotion.microDuration, reduceMotion: reduceMotion) { paramsExpanded.toggle() } } label: {
                    HStack(spacing: 10) {
                        Text("参数").font(.caption).foregroundStyle(palette.tertiaryText).frame(width: 40, alignment: .leading)
                        Text(String(format: AppLocalization.resolve("%lld 项", locale: locale), approval.argumentsPreview?.count ?? 0)).font(.caption).foregroundStyle(palette.secondaryText)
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
}
