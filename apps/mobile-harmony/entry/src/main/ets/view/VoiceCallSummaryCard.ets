import { xopcClickEffect } from '../common/motionTokens';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import {
  cleanVoiceCallArtifactTitle,
  isVoiceCallSummaryZh,
  voiceCallApprovalDecisionLabel,
  voiceCallSummaryHeaderText,
  voiceCallTaskDisplayTitle,
  voiceCallTaskStatusLabel,
} from '../common/voiceCallSummary';
import {
  XopcVoiceCallSummary,
  XopcVoiceCallSummaryApproval,
  XopcVoiceCallSummaryArtifact,
  XopcVoiceCallSummaryTask,
} from '../model/chat';
import { appSettings } from '../service/settings';
import { XopcAigcBadgePill } from './ComplianceDisclosure';

@ComponentV2
export struct XopcVoiceCallSummaryCard {
  @Param summary: XopcVoiceCallSummary = {
    callId: '',
    durationMs: 0,
    tasks: [],
    approvals: [],
    artifacts: [],
    attachmentsCount: 0,
  };
  @Event onOpenTask: (taskId: string) => void = (_taskId: string): void => {};

  @Local colors: XopcThemeColors = appThemeColors;

  private isZh(): boolean {
    return isVoiceCallSummaryZh(this.summary, appSettings.effectiveLanguage());
  }

  private headerTitle(): string {
    return voiceCallSummaryHeaderText(this.summary, appSettings.effectiveLanguage());
  }

  private taskCountSubtitle(): string {
    const count = this.summary.tasks.length;
    if (this.isZh()) {
      return `委派了 ${count} 项后台任务`;
    }
    return `${count} background ${count === 1 ? 'task' : 'tasks'}`;
  }

  private taskStatusSymbol(status: string): Resource {
    if (status === 'completed') return $r('sys.symbol.checkmark_circle_fill');
    if (status === 'suspended') return $r('sys.symbol.exclamationmark_circle');
    if (status === 'failed' || status === 'cancelled') return $r('sys.symbol.xmark_circle_fill');
    return $r('sys.symbol.clock');
  }

  private taskStatusForeground(status: string): Resource {
    if (status === 'running') return this.colors.accent;
    if (status === 'completed') return this.colors.success;
    if (status === 'suspended') return this.colors.attentionForeground;
    if (status === 'failed') return this.colors.danger;
    return this.colors.secondary;
  }

  private taskStatusBackground(status: string): Resource {
    if (status === 'running') return this.colors.accentSoft;
    if (status === 'completed') return this.colors.successSoft;
    if (status === 'suspended') return this.colors.attentionFill;
    if (status === 'failed') return this.colors.dangerSoft;
    return this.colors.input;
  }

  private approvalBadgeText(approval: XopcVoiceCallSummaryApproval): string {
    const zh = this.isZh();
    const prefix = approval.riskLevel === 'high' ? (zh ? '高风险 · ' : 'High risk · ') : '';
    return prefix + voiceCallApprovalDecisionLabel(approval.decision, zh);
  }

  private sharedImagesText(): string {
    const count = this.summary.attachmentsCount;
    if (this.isZh()) {
      return `通话中共享了 ${count} 张图片`;
    }
    return count === 1 ? '1 image shared during the call' : `${count} images shared during the call`;
  }

  build() {
    Column({ space: 0 }) {
      Row({ space: 10 }) {
        Row() {
          SymbolGlyph($r('sys.symbol.mic'))
            .fontSize(15)
            .fontColor([this.colors.accent])
            .accessibilityLevel('no')
        }
        .width(28)
        .height(28)
        .justifyContent(FlexAlign.Center)
        .alignItems(VerticalAlign.Center)
        .borderRadius(this.colors.corner(8))
        .backgroundColor(this.colors.accentSoft)

        Column({ space: 2 }) {
          Text(this.headerTitle())
            .fontSize(13)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.foreground)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          if (this.summary.tasks.length > 0) {
            Text(this.taskCountSubtitle())
              .fontSize(11)
              .fontColor(this.colors.secondary)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start)

        XopcAigcBadgePill({ variant: 'call-summary' })
      }
      .width('100%')
      .padding({ left: 12, right: 12, top: 10, bottom: 10 })
      .alignItems(VerticalAlign.Center)

      if (this.summary.tasks.length > 0) {
        Column().width('100%').height(0.5).backgroundColor(this.colors.border).accessibilityLevel('no')
        Column({ space: 6 }) {
          ForEach(this.summary.tasks, (task: XopcVoiceCallSummaryTask, index: number) => {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 8 }) {
                SymbolGlyph(this.taskStatusSymbol(task.status))
                  .fontSize(15)
                  .fontColor([this.taskStatusForeground(task.status)])
                  .accessibilityLevel('no')
                Column({ space: 2 }) {
                  Text(voiceCallTaskDisplayTitle(task, index, this.summary.tasks.length, this.isZh()))
                    .fontSize(13)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.colors.foreground)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                  Text(this.isZh() ? '点击查看进展或继续追问' : 'View progress or follow up')
                    .fontSize(11)
                    .fontColor(this.colors.secondary)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                }
                .layoutWeight(1)
                .alignItems(HorizontalAlign.Start)
                Text(voiceCallTaskStatusLabel(task.status, this.isZh()))
                  .fontSize(11)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.taskStatusForeground(task.status))
                  .backgroundColor(this.taskStatusBackground(task.status))
                  .borderRadius(this.colors.corner(8))
                  .padding({ left: 7, right: 7, top: 3, bottom: 3 })
                  .maxLines(1)
                SymbolGlyph($r('sys.symbol.chevron_right'))
                  .fontSize(12)
                  .fontColor([this.colors.tertiary])
                  .accessibilityLevel('no')
              }
              .width('100%')
              .padding({ left: 10, right: 10, top: 9, bottom: 9 })
              .alignItems(VerticalAlign.Center)
            }
            .id('voice-call-summary-task-' + task.taskId)
            .width('100%')
            .constraintSize({ minHeight: 48 })
            .padding(0)
            .backgroundColor(this.colors.panel)
            .borderRadius(this.colors.corner(11))
            .clipShape(this.colors.cornerClip(11))
            .clickEffect(xopcClickEffect())
            .onClick((): void => {
              this.onOpenTask(task.taskId);
            })
          }, (task: XopcVoiceCallSummaryTask, index: number): string => task.taskId + ':' + index.toString())
        }
        .width('100%')
        .padding({ left: 10, right: 10, top: 8, bottom: 8 })
      }

      if (this.summary.approvals.length > 0) {
        Column().width('100%').height(0.5).backgroundColor(this.colors.border).accessibilityLevel('no')
        Column({ space: 6 }) {
          Text(this.isZh() ? '确认记录' : 'Approvals')
            .fontSize(11)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.secondary)
          ForEach(this.summary.approvals, (approval: XopcVoiceCallSummaryApproval) => {
            Row({ space: 8 }) {
              Text(approval.title)
                .fontSize(12)
                .fontColor(this.colors.foreground)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1)
              Text(this.approvalBadgeText(approval))
                .fontSize(11)
                .fontWeight(FontWeight.Medium)
                .fontColor(approval.riskLevel === 'high' ? this.colors.attentionForeground : this.colors.secondary)
                .backgroundColor(approval.riskLevel === 'high' ? this.colors.attentionFill : this.colors.input)
                .borderRadius(this.colors.corner(7))
                .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                .maxLines(1)
            }
            .width('100%')
            .alignItems(VerticalAlign.Center)
          }, (approval: XopcVoiceCallSummaryApproval): string => approval.requestId)
        }
        .width('100%')
        .padding({ left: 12, right: 12, top: 8, bottom: 8 })
        .alignItems(HorizontalAlign.Start)
      }

      if (this.summary.artifacts.length > 0) {
        Column().width('100%').height(0.5).backgroundColor(this.colors.border).accessibilityLevel('no')
        Column({ space: 6 }) {
          Text(this.isZh() ? '生成内容' : 'Artifacts')
            .fontSize(11)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.secondary)
          ForEach(this.summary.artifacts, (artifact: XopcVoiceCallSummaryArtifact) => {
            Row({ space: 7 }) {
              SymbolGlyph($r('sys.symbol.doc_text'))
                .fontSize(13)
                .fontColor([this.colors.secondary])
                .accessibilityLevel('no')
              Text(cleanVoiceCallArtifactTitle(artifact.title))
                .fontSize(12)
                .fontColor(this.colors.foreground)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1)
            }
            .width('100%')
            .alignItems(VerticalAlign.Center)
          }, (artifact: XopcVoiceCallSummaryArtifact): string => artifact.artifactId)
        }
        .width('100%')
        .padding({ left: 12, right: 12, top: 8, bottom: 8 })
        .alignItems(HorizontalAlign.Start)
      }

      if (this.summary.attachmentsCount > 0) {
        Column().width('100%').height(0.5).backgroundColor(this.colors.border).accessibilityLevel('no')
        Row({ space: 7 }) {
          SymbolGlyph($r('sys.symbol.picture'))
            .fontSize(13)
            .fontColor([this.colors.secondary])
            .accessibilityLevel('no')
          Text(this.sharedImagesText())
            .fontSize(12)
            .fontColor(this.colors.secondary)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1)
        }
        .width('100%')
        .padding({ left: 12, right: 12, top: 8, bottom: 8 })
        .alignItems(VerticalAlign.Center)
      }
    }
    .id('voice-call-summary-' + this.summary.callId)
    .width('100%')
    .borderRadius(this.colors.corner(14))
    .clipShape(this.colors.cornerClip(14))
    .backgroundColor(this.colors.chat.card)
    .accessibilityText($r('app.string.voice_call_summary_title'))
  }
}
