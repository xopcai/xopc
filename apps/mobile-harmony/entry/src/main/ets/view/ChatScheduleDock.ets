import {
  formatScheduleCadence,
  formatScheduleStatusLabel,
  formatScheduleTimeShort,
} from '../common/chatScheduleHelpers';
import { xopcClickEffect } from '../common/motionTokens';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcChatSchedule } from '../model/chatSchedule';
import { appSettings } from '../service/settings';
import { XopcChatScheduleViewModel } from '../viewmodel/chatScheduleViewModel';

@ComponentV2
export struct XopcChatScheduleDock {
  @Local colors: XopcThemeColors = appThemeColors;
  @Param model: XopcChatScheduleViewModel = new XopcChatScheduleViewModel();
  @Event onOpenSheet: (tab: string) => void = (_tab: string): void => {};
  @Event onActivateDraft: () => void = (): void => {};
  @Event onCancelDraft: () => void = (): void => {};

  private dotColor(schedule: XopcChatSchedule): ResourceColor {
    if (schedule.status === 'active') return this.colors.success;
    if (schedule.status === 'paused' || schedule.status === 'draft') return this.colors.warningForeground;
    if (schedule.status === 'failed') return this.colors.danger;
    return this.colors.tertiary;
  }

  private statusLine(schedule: XopcChatSchedule): string {
    const lang = appSettings.effectiveLanguage();
    const zh = lang.toLowerCase().startsWith('zh');
    const parts: string[] = [
      formatScheduleStatusLabel(schedule.status, schedule.mode, lang),
      formatScheduleCadence(schedule.schedule, lang),
    ];
    if (schedule.status === 'active' && schedule.nextRunAtMs) {
      const timeText = formatScheduleTimeShort(schedule.nextRunAtMs, lang);
      parts.push((zh ? '下次 ' : 'Next ') + timeText);
    } else if (schedule.status !== 'active' && schedule.status !== 'paused' && schedule.stoppedReason) {
      parts.push(schedule.stoppedReason);
    }
    return parts.join(' · ');
  }

  private draftSummary(draft: XopcChatSchedule): string {
    const lang = appSettings.effectiveLanguage();
    const zh = lang.toLowerCase().startsWith('zh');
    const modeLabel = draft.mode === 'watch'
      ? (zh ? formatScheduleStatusLabel('draft', draft.mode, lang) : 'Draft sidecar watch')
      : (zh ? '待确认定时发送' : 'Draft schedule');
    return modeLabel + ' · ' + formatScheduleCadence(draft.schedule, lang);
  }

  build() {
    if (this.model.draft) {
      Row({ space: 6 }) {
        Button({ type: ButtonType.Normal }) {
          Row({ space: 8 }) {
            Column()
              .width(7)
              .height(7)
              .borderRadius(4)
              .backgroundColor(this.colors.warningForeground)
              .flexShrink(0)
            Text(this.draftSummary(this.model.draft))
              .fontSize(12)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.foreground)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1)
          }
          .width('100%')
          .height('100%')
          .alignItems(VerticalAlign.Center)
        }
        .id('chat-schedule-dock-draft-edit')
        .layoutWeight(1)
        .height(38)
        .padding({ left: 10, right: 6 })
        .backgroundColor(Color.Transparent)
        .borderRadius(this.colors.corner(12))
        .onClick((): void => {
          this.onOpenSheet('config');
        })

        Button($r('app.string.chat_schedule_enable'), { type: ButtonType.Capsule })
          .id('chat-schedule-dock-draft-enable')
          .height(28)
          .padding({ left: 11, right: 11 })
          .fontSize(12)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.colors.onAccent)
          .backgroundColor(this.colors.accent)
          .enabled(!this.model.busy)
          .clickEffect(xopcClickEffect())
          .onClick((): void => {
            this.onActivateDraft();
          })

        Button($r('app.string.cancel'), { type: ButtonType.Normal })
          .id('chat-schedule-dock-draft-cancel')
          .height(28)
          .padding({ left: 8, right: 8 })
          .fontSize(12)
          .fontColor(this.colors.secondary)
          .backgroundColor(Color.Transparent)
          .borderRadius(this.colors.corner(8))
          .enabled(!this.model.busy)
          .clickEffect(xopcClickEffect())
          .onClick((): void => {
            this.onCancelDraft();
          })
      }
      .id('chat-schedule-dock-draft')
      .width('calc(100% - 24vp)')
      .height(40)
      .padding({ right: 6 })
      .borderRadius(this.colors.corner(14))
      .backgroundColor(this.colors.panel)
      .margin({ top: 4, bottom: 4 })
      .alignItems(VerticalAlign.Center)
    } else if (this.model.schedule) {
      Button({ type: ButtonType.Normal }) {
        Row({ space: 8 }) {
          Column()
            .width(7)
            .height(7)
            .borderRadius(4)
            .backgroundColor(this.dotColor(this.model.schedule))
            .flexShrink(0)
          Text(this.statusLine(this.model.schedule))
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.foreground)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1)
          SymbolGlyph($r('sys.symbol.chevron_right'))
            .fontSize(12)
            .fontColor([this.colors.tertiary])
            .flexShrink(0)
        }
        .width('100%')
        .height('100%')
        .alignItems(VerticalAlign.Center)
      }
      .id('chat-schedule-dock')
      .width('calc(100% - 24vp)')
      .height(38)
      .padding({ left: 12, right: 10 })
      .borderRadius(this.colors.corner(19))
      .clipShape(this.colors.cornerClip(19))
      .backgroundColor(this.colors.panel)
      .margin({ top: 4, bottom: 4 })
      .clickEffect(xopcClickEffect())
      .accessibilityText($r('app.string.chat_schedule_sheet_title'))
      .onClick((): void => {
        this.onOpenSheet('config');
      })
    }
  }
}
