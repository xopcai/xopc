import {
  formatScheduleCadence,
  stripSkillWireTokensForPreview,
} from '../common/chatScheduleHelpers';
import { xopcClickEffect } from '../common/motionTokens';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import {
  XopcChatSchedule,
  XopcChatSchedulePrefill,
  XopcChatScheduleProposal,
} from '../model/chatSchedule';
import { appSettings } from '../service/settings';

const EMPTY_PROPOSAL: XopcChatScheduleProposal = {
  scheduleId: '',
  conversationId: '',
  mode: 'watch',
  prompt: '',
  schedule: { kind: 'interval', everyMs: 900_000 },
};

@ComponentV2
export struct XopcChatScheduleProposalCard {
  @Local colors: XopcThemeColors = appThemeColors;
  @Param proposal: XopcChatScheduleProposal = EMPTY_PROPOSAL;
  @Param activeSchedule: XopcChatSchedule | null = null;
  @Param draftSchedule: XopcChatSchedule | null = null;
  @Param scheduleLoaded: boolean = false;
  @Param busy: boolean = false;
  @Param skillLabels: Map<string, string> = new Map<string, string>();
  @Event onActivate: (scheduleId: string) => void = (_scheduleId: string): void => {};
  @Event onEdit: (prefill: XopcChatSchedulePrefill) => void = (_prefill: XopcChatSchedulePrefill): void => {};
  @Event onCancel: (scheduleId: string) => void = (_scheduleId: string): void => {};
  @Local localAction: string = '';

  @Monitor('proposal')
  onProposalChanged(): void {
    this.localAction = '';
  }

  private effectiveState(): string {
    const id = this.proposal.scheduleId;
    if (this.activeSchedule && this.activeSchedule.id === id) {
      return this.activeSchedule.status === 'active' ? 'activated' : 'stopped';
    }
    if (this.draftSchedule && this.draftSchedule.id === id && this.draftSchedule.status === 'draft') {
      return 'pending';
    }
    if (this.localAction === 'activated') return 'activated';
    if (this.localAction === 'cancelled') return 'cancelled';
    if (this.scheduleLoaded) return 'cancelled';
    return 'pending';
  }

  private buildPrefill(): XopcChatSchedulePrefill {
    return {
      scheduleId: this.proposal.scheduleId,
      mode: this.proposal.mode,
      prompt: this.proposal.prompt,
      watchPrompt: this.proposal.watchPrompt,
      watcherAgentId: this.proposal.watcherAgentId,
      watcherModel: this.proposal.watcherModel,
      schedule: this.proposal.schedule,
      stopCondition: this.proposal.stopCondition,
      maxRuns: this.proposal.maxRuns,
      expiresInHours: this.proposal.expiresInHours,
    };
  }

  @Builder
  private detailLine(label: Resource, value: string) {
    Column({ space: 2 }) {
      Text(label)
        .fontSize(11)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.colors.secondary)
        .width('100%')
      Text(stripSkillWireTokensForPreview(value, this.skillLabels))
        .fontSize(13)
        .fontColor(this.colors.foreground)
        .maxLines(3)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .width('100%')
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding({ left: 10, right: 10, top: 7, bottom: 7 })
    .borderRadius(this.colors.corner(10))
    .backgroundColor(this.colors.grouped)
  }

  build() {
    Column({ space: 10 }) {
      Row({ space: 8 }) {
        SymbolGlyph($r('sys.symbol.clock'))
          .fontSize(16)
          .fontColor([this.colors.accent])
          .flexShrink(0)
        Text(this.proposal.mode === 'watch'
          ? $r('app.string.chat_schedule_proposal_watch_title')
          : $r('app.string.chat_schedule_proposal_direct_title'))
          .fontSize(14)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.colors.foreground)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
        if (this.effectiveState() === 'activated') {
          Text($r('app.string.chat_schedule_proposal_enabled'))
            .fontSize(11)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.success)
            .backgroundColor(this.colors.successSoft)
            .padding({ left: 8, right: 8, top: 3, bottom: 3 })
            .borderRadius(999)
        } else if (this.effectiveState() === 'stopped') {
          Text($r('app.string.chat_schedule_proposal_stopped'))
            .fontSize(11)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.secondary)
            .backgroundColor(this.colors.input)
            .padding({ left: 8, right: 8, top: 3, bottom: 3 })
            .borderRadius(999)
        } else if (this.effectiveState() === 'cancelled') {
          Text($r('app.string.chat_schedule_proposal_cancelled'))
            .fontSize(11)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.secondary)
            .backgroundColor(this.colors.input)
            .padding({ left: 8, right: 8, top: 3, bottom: 3 })
            .borderRadius(999)
        }
      }.width('100%').alignItems(VerticalAlign.Center)

      Row({ space: 6 }) {
        Text(formatScheduleCadence(this.proposal.schedule, appSettings.effectiveLanguage()))
          .fontSize(11)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.colors.secondary)
          .backgroundColor(this.colors.input)
          .padding({ left: 8, right: 8, top: 3, bottom: 3 })
          .borderRadius(6)
        if (this.proposal.hasBaseline) {
          Text($r('app.string.chat_schedule_baseline_synced'))
            .fontSize(11)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.success)
            .backgroundColor(this.colors.successSoft)
            .padding({ left: 8, right: 8, top: 3, bottom: 3 })
            .borderRadius(6)
        }
      }.width('100%')

      if (this.proposal.missingDetails && this.proposal.missingDetails.length > 0) {
        Row({ space: 6 }) {
          SymbolGlyph($r('sys.symbol.exclamationmark_triangle'))
            .fontSize(14)
            .fontColor([this.colors.warningForeground])
            .flexShrink(0)
          Text(this.proposal.missingDetails.join(' · '))
            .fontSize(12)
            .fontColor(this.colors.warningForeground)
            .layoutWeight(1)
            .maxLines(3)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        .width('100%')
        .padding({ left: 10, right: 10, top: 7, bottom: 7 })
        .borderRadius(this.colors.corner(10))
        .backgroundColor(this.colors.warningFill)
        .alignItems(VerticalAlign.Center)
      }

      if (this.proposal.mode === 'watch' && this.proposal.watchPrompt && this.proposal.watchPrompt.trim().length > 0) {
        this.detailLine($r('app.string.chat_schedule_watch_prompt_label'), this.proposal.watchPrompt)
      }
      if (this.proposal.prompt.trim().length > 0) {
        this.detailLine(
          this.proposal.mode === 'watch'
            ? $r('app.string.chat_schedule_dispatch_prompt_label')
            : $r('app.string.chat_schedule_direct_prompt_label'),
          this.proposal.prompt,
        )
      }
      if (this.proposal.stopCondition && this.proposal.stopCondition.trim().length > 0) {
        this.detailLine($r('app.string.chat_schedule_stop_condition_label'), this.proposal.stopCondition)
      }

      if (this.effectiveState() === 'pending') {
        Row({ space: 8 }) {
          Button($r('app.string.chat_schedule_enable'), { type: ButtonType.Normal })
            .id('chat-schedule-proposal-activate-' + this.proposal.scheduleId)
            .height(36)
            .layoutWeight(1)
            .fontSize(13)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.onAccent)
            .backgroundColor(this.colors.accent)
            .borderRadius(this.colors.corner(10))
            .clipShape(this.colors.cornerClip(10))
            .enabled(!this.busy)
            .clickEffect(xopcClickEffect())
            .onClick((): void => {
              this.localAction = 'activated';
              this.onActivate(this.proposal.scheduleId);
            })
          Button($r('app.string.chat_schedule_edit'), { type: ButtonType.Normal })
            .id('chat-schedule-proposal-edit-' + this.proposal.scheduleId)
            .height(36)
            .padding({ left: 12, right: 12 })
            .fontSize(13)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.foreground)
            .backgroundColor(this.colors.input)
            .borderRadius(this.colors.corner(10))
            .clipShape(this.colors.cornerClip(10))
            .enabled(!this.busy)
            .clickEffect(xopcClickEffect())
            .onClick((): void => {
              this.onEdit(this.buildPrefill());
            })
          Button($r('app.string.cancel'), { type: ButtonType.Normal })
            .id('chat-schedule-proposal-cancel-' + this.proposal.scheduleId)
            .height(36)
            .padding({ left: 10, right: 10 })
            .fontSize(13)
            .fontColor(this.colors.secondary)
            .backgroundColor(Color.Transparent)
            .borderRadius(this.colors.corner(10))
            .enabled(!this.busy)
            .clickEffect(xopcClickEffect())
            .onClick((): void => {
              this.localAction = 'cancelled';
              this.onCancel(this.proposal.scheduleId);
            })
        }.width('100%')
      }
    }
    .id('chat-schedule-proposal-' + this.proposal.scheduleId)
    .width('100%')
    .padding(12)
    .borderRadius(this.colors.corner(14))
    .backgroundColor(this.colors.chat.card)
    .alignItems(HorizontalAlign.Start)
  }
}
