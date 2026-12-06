import { agentDisplayName } from '../common/agentPresentation';
import {
  buildCronRule,
  buildIntervalRule,
  formatScheduleCadence,
  formatScheduleStatusLabel,
  formatScheduleTimeShort,
  formatSkipReason,
  formatWatcherStateSummary,
  insertScheduleSkillToken,
  isScheduleTerminalStatus,
  stripSkillWireTokensForPreview,
} from '../common/chatScheduleHelpers';
import { XopcPaletteItem } from '../common/composerTokens';
import { xopcConfirmDialog, xopcToast } from '../common/dialogActions';
import { xopcClickEffect, xopcPagerAnimated, xopcPagerDuration } from '../common/motionTokens';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { layoutState, XopcLayoutState } from '../service/layoutState';
import { XopcChatAgent, XopcChatModel } from '../model/chat';
import {
  XopcChatSchedule,
  XopcChatScheduleCreateInput,
  XopcChatScheduleMode,
  XopcChatSchedulePrefill,
  XopcChatScheduleRule,
  XopcChatScheduleRun,
} from '../model/chatSchedule';
import { appSettings } from '../service/settings';
import { XopcChatOptionsViewModel } from '../viewmodel/chatOptionsViewModel';
import { XopcChatPaletteViewModel } from '../viewmodel/chatPaletteViewModel';
import { XopcChatScheduleViewModel } from '../viewmodel/chatScheduleViewModel';
import { XopcSheetHeader } from './MobileComponents';
import { XopcPagerProgress, XopcSegmentedTabs, XopcSegmentOption } from './SegmentedTabs';

interface XopcCadencePreset {
  minutes: number;
  labelZh: string;
  labelEn: string;
}

const CADENCE_PRESETS: XopcCadencePreset[] = [
  { minutes: 5, labelZh: '5 分钟', labelEn: '5m' },
  { minutes: 10, labelZh: '10 分钟', labelEn: '10m' },
  { minutes: 15, labelZh: '15 分钟', labelEn: '15m' },
  { minutes: 30, labelZh: '30 分钟', labelEn: '30m' },
  { minutes: 60, labelZh: '1 小时', labelEn: '1h' },
];

@ComponentV2
export struct XopcChatScheduleSheet {
  @Local colors: XopcThemeColors = appThemeColors;
  @Local layout: XopcLayoutState = layoutState;
  @Param model: XopcChatScheduleViewModel = new XopcChatScheduleViewModel();
  @Param options: XopcChatOptionsViewModel = new XopcChatOptionsViewModel();
  @Param conversationId: string = '';
  @Param initialTab: string = 'config';
  @Param prefill?: XopcChatSchedulePrefill = undefined;
  @Param skillLabels: Map<string, string> = new Map<string, string>();
  @Event onClose: () => void = (): void => {};

  @Local selectedTab: string = 'config';
  private pager: SwiperController = new SwiperController();
  private pagerProgress: XopcPagerProgress = new XopcPagerProgress();
  @Local subView: string = 'main';
  @Local editingScheduleId: string = '';
  @Local editingIsDraft: boolean = false;
  @Local mode: XopcChatScheduleMode = 'watch';
  @Local ruleKind: string = 'interval';
  @Local intervalValueText: string = '15';
  @Local intervalUnit: string = 'minutes';
  @Local cronExpr: string = '*/15 * * * *';
  @Local cronTz: string = '';
  @Local watchPrompt: string = '';
  @Local prompt: string = '';
  @Local stopCondition: string = '';
  @Local watcherAgentId: string = '';
  @Local watcherModel: string = '';
  @Local maxRunsText: string = '';
  @Local expiresInHoursText: string = '';
  @Local maxFailuresText: string = '3';
  @Local guardrailsOpen: boolean = false;
  @Local localError: string = '';

  @Local editorField: string = 'prompt';
  @Local editorText: string = '';
  @Local editorCursor: number = 0;
  @Local skillPalette: XopcChatPaletteViewModel = new XopcChatPaletteViewModel();
  private editorController: TextAreaController = new TextAreaController();

  aboutToAppear(): void {
    this.selectedTab = this.initialTab === 'runs' ? 'runs' : 'config';
    this.hydrateForm();
  }

  aboutToDisappear(): void {
    this.skillPalette.dispose();
  }

  private isZh(): boolean {
    return appSettings.effectiveLanguage().toLowerCase().startsWith('zh');
  }

  @Computed get tabOptions(): XopcSegmentOption[] {
    return [
      { key: 'config', label: $r('app.string.chat_schedule_tab_setup'), testId: 'chat-schedule-tab-config' },
      {
        key: 'runs',
        label: $r('app.string.chat_schedule_tab_logs'),
        count: this.model.runs.length,
        testId: 'chat-schedule-tab-runs',
      },
    ];
  }

  @Computed get filteredSkills(): XopcPaletteItem[] {
    return this.skillPalette.items.filter((item: XopcPaletteItem): boolean => item.kind === 'skill');
  }

  private hydrateForm(): void {
    this.localError = '';
    const pre = this.prefill;
    const draft = this.model.draft;
    const existing = this.model.schedule;
    const source: XopcChatSchedule | null = draft ?? existing;

    if (pre) {
      this.editingScheduleId = pre.scheduleId?.trim() || (draft?.id ?? existing?.id ?? '');
      this.editingIsDraft = !!draft && draft.id === this.editingScheduleId;
      this.mode = pre.mode ?? 'watch';
      this.prompt = pre.prompt ?? '';
      this.watchPrompt = pre.watchPrompt ?? '';
      this.stopCondition = pre.stopCondition ?? '';
      this.watcherAgentId = pre.watcherAgentId ?? '';
      this.watcherModel = pre.watcherModel ?? '';
      this.maxRunsText = pre.maxRuns !== undefined && pre.maxRuns !== null ? String(pre.maxRuns) : '';
      this.expiresInHoursText = pre.expiresInHours !== undefined && pre.expiresInHours !== null ? String(pre.expiresInHours) : '';
      this.maxFailuresText = '3';
      this.applyRuleToForm(pre.schedule);
      return;
    }

    if (source) {
      this.editingScheduleId = source.id;
      this.editingIsDraft = source.status === 'draft';
      this.mode = source.mode;
      this.prompt = source.prompt;
      this.watchPrompt = source.watchPrompt ?? '';
      this.stopCondition = source.stopCondition ?? '';
      this.watcherAgentId = source.watcherAgentId ?? '';
      this.watcherModel = source.watcherModel ?? '';
      this.maxRunsText = source.maxRuns !== undefined && source.maxRuns !== null ? String(source.maxRuns) : '';
      if (source.expiresAtMs && source.expiresAtMs > Date.now()) {
        const remainingHours = Math.max(1, Math.ceil((source.expiresAtMs - Date.now()) / 3_600_000));
        this.expiresInHoursText = String(remainingHours);
      } else {
        this.expiresInHoursText = '';
      }
      this.maxFailuresText = String(source.maxConsecutiveFailures || 3);
      this.applyRuleToForm(source.schedule);
      return;
    }

    this.editingScheduleId = '';
    this.editingIsDraft = false;
    this.mode = 'watch';
    this.ruleKind = 'interval';
    this.intervalValueText = '15';
    this.intervalUnit = 'minutes';
    this.cronExpr = '*/15 * * * *';
    this.cronTz = '';
    this.watchPrompt = '';
    this.prompt = '';
    this.stopCondition = '';
    this.watcherAgentId = '';
    this.watcherModel = '';
    this.maxRunsText = '';
    this.expiresInHoursText = '';
    this.maxFailuresText = '3';
  }

  private applyRuleToForm(rule?: XopcChatScheduleRule): void {
    if (!rule) {
      this.ruleKind = 'interval';
      this.intervalValueText = '15';
      this.intervalUnit = 'minutes';
      return;
    }
    if (rule.kind === 'cron') {
      this.ruleKind = 'cron';
      this.cronExpr = rule.expr?.trim() || '*/15 * * * *';
      this.cronTz = rule.tz?.trim() || '';
      return;
    }
    this.ruleKind = 'interval';
    const minutes = Math.max(1, Math.round((rule.everyMs ?? 900_000) / 60_000));
    if (minutes >= 60 && minutes % 60 === 0) {
      this.intervalUnit = 'hours';
      this.intervalValueText = String(minutes / 60);
    } else {
      this.intervalUnit = 'minutes';
      this.intervalValueText = String(minutes);
    }
  }

  private currentIntervalMinutes(): number {
    const parsed = Number.parseInt(this.intervalValueText.trim(), 10);
    if (!Number.isFinite(parsed) || parsed <= 0) return 0;
    return this.intervalUnit === 'hours' ? parsed * 60 : parsed;
  }

  private selectPresetMinutes(minutes: number): void {
    this.ruleKind = 'interval';
    if (minutes >= 60 && minutes % 60 === 0) {
      this.intervalUnit = 'hours';
      this.intervalValueText = String(minutes / 60);
    } else {
      this.intervalUnit = 'minutes';
      this.intervalValueText = String(minutes);
    }
  }

  private openFieldEditor(field: string): void {
    this.editorField = field;
    if (field === 'watchPrompt') this.editorText = this.watchPrompt;
    else if (field === 'stopCondition') this.editorText = this.stopCondition;
    else this.editorText = this.prompt;
    this.editorCursor = this.editorText.length;
    this.skillPalette.close();
    this.subView = 'editor';
  }

  private commitFieldEditor(): void {
    if (this.editorField === 'watchPrompt') this.watchPrompt = this.editorText;
    else if (this.editorField === 'stopCondition') this.stopCondition = this.editorText;
    else this.prompt = this.editorText;
    this.skillPalette.close();
    this.subView = 'main';
  }

  private editorHeading(): Resource {
    if (this.editorField === 'watchPrompt') return $r('app.string.chat_schedule_watch_prompt_label');
    if (this.editorField === 'stopCondition') return $r('app.string.chat_schedule_stop_condition_label');
    return this.mode === 'watch'
      ? $r('app.string.chat_schedule_dispatch_prompt_label')
      : $r('app.string.chat_schedule_direct_prompt_label');
  }

  private editorPlaceholder(): Resource {
    if (this.editorField === 'watchPrompt') return $r('app.string.chat_schedule_watch_prompt_hint');
    if (this.editorField === 'stopCondition') return $r('app.string.chat_schedule_stop_condition_hint');
    return this.mode === 'watch'
      ? $r('app.string.chat_schedule_dispatch_prompt_hint')
      : $r('app.string.chat_schedule_direct_prompt_hint');
  }

  private triggerSkillPicker(): void {
    const safeCursor = Math.min(this.editorText.length, Math.max(0, this.editorCursor));
    const before = this.editorText.slice(0, safeCursor);
    const after = this.editorText.slice(safeCursor);
    const needsSpace = before.length > 0 && !/\s$/.test(before) && !before.endsWith('/');
    if (!before.endsWith('/')) {
      const insert = (needsSpace ? ' ' : '') + '/';
      this.editorText = before + insert + after;
      this.editorCursor = before.length + insert.length;
    }
    this.skillPalette.update(
      this.editorText,
      this.editorCursor,
      this.conversationId || 'schedule',
      appSettings.effectiveLanguage(),
    );
    this.editorController.caretPosition(this.editorCursor);
  }

  private applySkillItem(item: XopcPaletteItem): void {
    const skillName = item.id.startsWith('skill:') ? item.id.slice('skill:'.length) : item.name;
    const inserted = insertScheduleSkillToken(this.editorText, this.editorCursor, skillName);
    this.editorText = inserted.text;
    this.editorCursor = inserted.cursor;
    this.skillPalette.close();
    this.editorController.caretPosition(this.editorCursor);
  }

  private agentLabel(agentId: string): ResourceStr {
    const trimmed = agentId.trim();
    if (!trimmed) return $r('app.string.chat_schedule_follow_default');
    const matched = this.options.agents.find((item: XopcChatAgent): boolean => item.id === trimmed);
    return matched ? agentDisplayName(matched) : trimmed;
  }

  private modelLabel(modelId: string): ResourceStr {
    const trimmed = modelId.trim();
    if (!trimmed) return $r('app.string.chat_schedule_follow_default');
    const matched = this.options.models.find((item: XopcChatModel): boolean => item.id === trimmed);
    if (!matched) return trimmed;
    const key = this.isZh() ? 'zh-CN' : 'en';
    return matched.displayNames?.[key] || matched.name || matched.id;
  }

  private modelOptionTitle(item: XopcChatModel): string {
    const key = this.isZh() ? 'zh-CN' : 'en';
    return item.displayNames?.[key] || item.name || item.id;
  }

  private parseOptionalPositiveInt(raw: string): number | null {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const n = Number.parseInt(trimmed, 10);
    if (!Number.isFinite(n) || n <= 0) return null;
    return n;
  }

  private async handleSave(): Promise<void> {
    this.localError = '';
    const trimmedPrompt = this.prompt.trim();
    const trimmedWatchPrompt = this.watchPrompt.trim();
    if (this.mode === 'watch' && !trimmedWatchPrompt) {
      this.localError = this.isZh() ? '请填写后台检查说明' : 'Please enter what to check in the background';
      return;
    }
    if (!trimmedPrompt) {
      this.localError = this.isZh() ? '请填写发送给对话的内容' : 'Please enter the prompt to send to this chat';
      return;
    }
    let rule = buildIntervalRule(900_000);
    if (this.ruleKind === 'cron') {
      if (!this.cronExpr.trim()) {
        this.localError = this.isZh() ? '请填写 Cron 表达式' : 'Please enter a Cron expression';
        return;
      }
      const cron = buildCronRule(this.cronExpr, this.cronTz);
      const maxRuns = this.parseOptionalPositiveInt(this.maxRunsText);
      const expiresInHours = this.parseOptionalPositiveInt(this.expiresInHoursText);
      const maxFailures = this.parseOptionalPositiveInt(this.maxFailuresText) ?? 3;
      const input: XopcChatScheduleCreateInput = {
        mode: this.mode,
        prompt: trimmedPrompt,
        watchPrompt: this.mode === 'watch' ? trimmedWatchPrompt : undefined,
        watcherAgentId: this.mode === 'watch' && this.watcherAgentId.trim() ? this.watcherAgentId.trim() : undefined,
        watcherModel: this.mode === 'watch' && this.watcherModel.trim() ? this.watcherModel.trim() : undefined,
        schedule: cron,
        stopCondition: this.stopCondition.trim() || undefined,
        maxRuns,
        maxConsecutiveFailures: maxFailures,
        expiresInHours,
      };
      await this.submitSave(input);
      return;
    }

    const minutes = this.currentIntervalMinutes();
    if (minutes < 1) {
      this.localError = this.isZh() ? '检查间隔至少为 1 分钟' : 'Interval must be at least 1 minute';
      return;
    }
    rule = buildIntervalRule(minutes * 60_000);
    const maxRuns = this.parseOptionalPositiveInt(this.maxRunsText);
    const expiresInHours = this.parseOptionalPositiveInt(this.expiresInHoursText);
    const maxFailures = this.parseOptionalPositiveInt(this.maxFailuresText) ?? 3;
    const input: XopcChatScheduleCreateInput = {
      mode: this.mode,
      prompt: trimmedPrompt,
      watchPrompt: this.mode === 'watch' ? trimmedWatchPrompt : undefined,
      watcherAgentId: this.mode === 'watch' && this.watcherAgentId.trim() ? this.watcherAgentId.trim() : undefined,
      watcherModel: this.mode === 'watch' && this.watcherModel.trim() ? this.watcherModel.trim() : undefined,
      schedule: rule,
      stopCondition: this.stopCondition.trim() || undefined,
      maxRuns,
      maxConsecutiveFailures: maxFailures,
      expiresInHours,
    };
    await this.submitSave(input);
  }

  private async submitSave(input: XopcChatScheduleCreateInput): Promise<void> {
    const existingId = this.editingScheduleId.trim();
    const shouldActivate = this.editingIsDraft || isScheduleTerminalStatus(this.model.schedule?.status);
    const ok = await this.model.save(input, existingId || undefined, shouldActivate);
    if (ok) {
      xopcToast(this.getUIContext(), $r('app.string.chat_schedule_saved_toast'));
      this.onClose();
    }
  }

  private async handleTriggerNow(): Promise<void> {
    const result = await this.model.triggerNow();
    if (!result) {
      if (this.model.error) xopcToast(this.getUIContext(), this.model.error);
      return;
    }
    if (result.triggered) {
      xopcToast(this.getUIContext(), $r('app.string.chat_schedule_triggered_toast'));
    } else {
      const reason = formatSkipReason(result.skipReason, appSettings.effectiveLanguage());
      xopcToast(
        this.getUIContext(),
        (this.isZh() ? '本次已跳过：' : 'Skipped: ') + reason,
      );
    }
  }

  private async handleTogglePause(): Promise<void> {
    const wasActive = this.model.schedule?.status === 'active';
    const ok = await this.model.togglePause();
    if (ok) {
      xopcToast(
        this.getUIContext(),
        wasActive ? $r('app.string.chat_schedule_paused_toast') : $r('app.string.chat_schedule_resumed_toast'),
      );
    }
  }

  private async handleDelete(): Promise<void> {
    const confirmed = await xopcConfirmDialog(this.getUIContext(), {
      title: $r('app.string.chat_schedule_delete_title'),
      message: $r('app.string.chat_schedule_delete_confirm'),
      confirmLabel: $r('app.string.delete'),
      destructive: true,
    });
    if (!confirmed) return;
    const ok = await this.model.remove();
    if (ok) {
      xopcToast(this.getUIContext(), $r('app.string.chat_schedule_deleted_toast'));
      this.onClose();
    }
  }

  private runStatusColor(status: string): ResourceColor {
    if (status === 'succeeded') return this.colors.success;
    if (status === 'failed') return this.colors.danger;
    if (status === 'skipped' || status === 'running') return this.colors.warningForeground;
    return this.colors.secondary;
  }

  private runStatusBg(status: string): ResourceColor {
    if (status === 'succeeded') return this.colors.successSoft;
    if (status === 'failed') return this.colors.dangerSoft;
    if (status === 'skipped' || status === 'running') return this.colors.warningFill;
    return this.colors.input;
  }

  private runStatusText(run: XopcChatScheduleRun): string {
    const zh = this.isZh();
    if (run.status === 'succeeded') {
      if (run.decision === 'dispatch') return zh ? '已触发对话' : 'Dispatched';
      if (run.decision === 'stop') return zh ? '已自动停止' : 'Auto-stopped';
      return zh ? '执行成功' : 'Succeeded';
    }
    if (run.status === 'noop') return zh ? '无变化' : 'No change';
    if (run.status === 'skipped') return zh ? '忙碌跳过' : 'Skipped';
    if (run.status === 'failed') return zh ? '执行失败' : 'Failed';
    if (run.status === 'running') return zh ? '检查中' : 'Running';
    return zh ? '已取消' : 'Cancelled';
  }

  private runDetailText(run: XopcChatScheduleRun): string {
    if (run.error) return run.error;
    if (run.status === 'skipped') return formatSkipReason(run.skipReason, appSettings.effectiveLanguage());
    if (run.stopReason) {
      return run.stopEvidence ? run.stopReason + ' · ' + run.stopEvidence : run.stopReason;
    }
    if (run.watcherSummary) return run.watcherSummary;
    if (run.summary) return run.summary;
    return '';
  }

  @Builder
  private promptSummaryCard(field: string, label: Resource, placeholder: Resource, value: string, required: boolean) {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 10 }) {
        Column({ space: 4 }) {
          Row({ space: 4 }) {
            Text(label)
              .fontSize(13)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.foreground)
            if (required) {
              Text('*').fontSize(13).fontColor(this.colors.danger)
            }
          }
          if (value.trim().length > 0) {
            Text(stripSkillWireTokensForPreview(value, this.skillLabels))
              .fontSize(13)
              .fontColor(this.colors.secondary)
              .maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .width('100%')
          } else {
            Text(placeholder)
              .fontSize(13)
              .fontColor(this.colors.tertiary)
              .maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .width('100%')
          }
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        SymbolGlyph($r('sys.symbol.chevron_right'))
          .fontSize(14)
          .fontColor([this.colors.tertiary])
          .flexShrink(0)
      }
      .width('100%')
      .padding(12)
      .alignItems(VerticalAlign.Center)
    }
    .id('chat-schedule-field-' + field)
    .width('100%')
    .padding(0)
    .borderRadius(this.colors.corner(14))
    .clipShape(this.colors.cornerClip(14))
    .backgroundColor(this.colors.grouped)
    .clickEffect(xopcClickEffect())
    .onClick((): void => {
      this.openFieldEditor(field);
    })
  }

  @Builder
  private pickerRow(id: string, label: Resource, value: ResourceStr, onTap: () => void) {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 10 }) {
        Text(label)
          .fontSize(14)
          .fontColor(this.colors.foreground)
          .layoutWeight(1)
        Text(value)
          .fontSize(13)
          .fontColor(this.colors.secondary)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .constraintSize({ maxWidth: '55%' })
        SymbolGlyph($r('sys.symbol.chevron_right'))
          .fontSize(13)
          .fontColor([this.colors.tertiary])
          .flexShrink(0)
      }
      .width('100%')
      .padding({ left: 12, right: 12, top: 12, bottom: 12 })
      .alignItems(VerticalAlign.Center)
    }
    .id(id)
    .width('100%')
    .padding(0)
    .borderRadius(this.colors.corner(14))
    .clipShape(this.colors.cornerClip(14))
    .backgroundColor(this.colors.grouped)
    .clickEffect(xopcClickEffect())
    .onClick((): void => {
      onTap();
    })
  }

  @Builder
  private setupTab() {
    Column() {
      Scroll() {
        Column({ space: 14 }) {
          if (this.model.schedule) {
            Column({ space: 10 }) {
              Row({ space: 8 }) {
                Column()
                  .width(8)
                  .height(8)
                  .borderRadius(4)
                  .backgroundColor(this.model.schedule.status === 'active'
                    ? this.colors.success
                    : this.model.schedule.status === 'paused'
                      ? this.colors.warningForeground
                      : this.colors.tertiary)
                Text(formatScheduleStatusLabel(
                  this.model.schedule.status,
                  this.model.schedule.mode,
                  appSettings.effectiveLanguage(),
                ))
                  .fontSize(13)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.foreground)
                  .layoutWeight(1)
                if (this.model.schedule.status === 'active' && this.model.schedule.nextRunAtMs) {
                  Text((this.isZh() ? '下次 ' : 'Next ')
                    + formatScheduleTimeShort(this.model.schedule.nextRunAtMs, appSettings.effectiveLanguage()))
                    .fontSize(12)
                    .fontColor(this.colors.secondary)
                }
              }.width('100%').alignItems(VerticalAlign.Center)

              Row({ space: 8 }) {
                if (this.model.schedule.status === 'active' || this.model.schedule.status === 'paused') {
                  Button($r('app.string.chat_schedule_trigger_now'), { type: ButtonType.Normal })
                    .id('chat-schedule-action-trigger')
                    .height(34)
                    .layoutWeight(1)
                    .fontSize(12)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.colors.accent)
                    .backgroundColor(this.colors.accentSoft)
                    .borderRadius(this.colors.corner(10))
                    .enabled(!this.model.busy && !this.model.saving)
                    .clickEffect(xopcClickEffect())
                    .onClick((): void => {
                      void this.handleTriggerNow();
                    })
                  Button(
                    this.model.schedule.status === 'active' ? $r('app.string.pause') : $r('app.string.resume'),
                    { type: ButtonType.Normal },
                  )
                    .id('chat-schedule-action-toggle-pause')
                    .height(34)
                    .layoutWeight(1)
                    .fontSize(12)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.colors.foreground)
                    .backgroundColor(this.colors.input)
                    .borderRadius(this.colors.corner(10))
                    .enabled(!this.model.busy && !this.model.saving)
                    .clickEffect(xopcClickEffect())
                    .onClick((): void => {
                      void this.handleTogglePause();
                    })
                }
                Button($r('app.string.delete'), { type: ButtonType.Normal })
                  .id('chat-schedule-action-delete')
                  .height(34)
                  .padding({ left: 12, right: 12 })
                  .fontSize(12)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.danger)
                  .backgroundColor(this.colors.dangerSoft)
                  .borderRadius(this.colors.corner(10))
                  .enabled(!this.model.busy && !this.model.saving)
                  .clickEffect(xopcClickEffect())
                  .onClick((): void => {
                    void this.handleDelete();
                  })
              }.width('100%')
            }
            .width('100%')
            .padding(12)
            .borderRadius(this.colors.corner(14))
            .backgroundColor(this.colors.grouped)
          }

          Column({ space: 8 }) {
            Text($r('app.string.chat_schedule_mode_label'))
              .fontSize(12)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.secondary)
              .width('100%')
            Row({ space: 8 }) {
              Button({ type: ButtonType.Normal }) {
                Column({ space: 3 }) {
                  Row({ space: 6 }) {
                    SymbolGlyph($r('sys.symbol.eye'))
                      .fontSize(15)
                      .fontColor([this.mode === 'watch' ? this.colors.accent : this.colors.secondary])
                    Text($r('app.string.chat_schedule_mode_watch'))
                      .fontSize(13)
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.mode === 'watch' ? this.colors.accent : this.colors.foreground)
                  }
                  Text($r('app.string.chat_schedule_mode_watch_desc'))
                    .fontSize(11)
                    .fontColor(this.colors.secondary)
                    .maxLines(2)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                }.width('100%').padding(10).alignItems(HorizontalAlign.Start)
              }
              .id('chat-schedule-mode-watch')
              .layoutWeight(1)
              .padding(0)
              .borderRadius(this.colors.corner(14))
              .clipShape(this.colors.cornerClip(14))
              .backgroundColor(this.mode === 'watch' ? this.colors.accentSoft : this.colors.grouped)
              .onClick((): void => {
                this.mode = 'watch';
              })

              Button({ type: ButtonType.Normal }) {
                Column({ space: 3 }) {
                  Row({ space: 6 }) {
                    SymbolGlyph($r('sys.symbol.bolt'))
                      .fontSize(15)
                      .fontColor([this.mode === 'direct' ? this.colors.accent : this.colors.secondary])
                    Text($r('app.string.chat_schedule_mode_direct'))
                      .fontSize(13)
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.mode === 'direct' ? this.colors.accent : this.colors.foreground)
                  }
                  Text($r('app.string.chat_schedule_mode_direct_desc'))
                    .fontSize(11)
                    .fontColor(this.colors.secondary)
                    .maxLines(2)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                }.width('100%').padding(10).alignItems(HorizontalAlign.Start)
              }
              .id('chat-schedule-mode-direct')
              .layoutWeight(1)
              .padding(0)
              .borderRadius(this.colors.corner(14))
              .clipShape(this.colors.cornerClip(14))
              .backgroundColor(this.mode === 'direct' ? this.colors.accentSoft : this.colors.grouped)
              .onClick((): void => {
                this.mode = 'direct';
              })
            }.width('100%')
          }.width('100%')

          Column({ space: 8 }) {
            Row() {
              Text($r('app.string.chat_schedule_cadence_label'))
                .fontSize(12)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.secondary)
                .layoutWeight(1)
              Button(
                this.ruleKind === 'cron'
                  ? $r('app.string.chat_schedule_use_interval')
                  : $r('app.string.chat_schedule_use_cron'),
                { type: ButtonType.Normal },
              )
                .id('chat-schedule-toggle-cron')
                .height(28)
                .padding({ left: 10, right: 10 })
                .fontSize(12)
                .fontColor(this.colors.accent)
                .backgroundColor(Color.Transparent)
                .onClick((): void => {
                  this.ruleKind = this.ruleKind === 'cron' ? 'interval' : 'cron';
                })
            }.width('100%').alignItems(VerticalAlign.Center)

            if (this.ruleKind === 'interval') {
              Scroll() {
                Row({ space: 6 }) {
                  ForEach(CADENCE_PRESETS, (preset: XopcCadencePreset) => {
                    Button(this.isZh() ? preset.labelZh : preset.labelEn, { type: ButtonType.Capsule })
                      .height(32)
                      .padding({ left: 12, right: 12 })
                      .fontSize(12)
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.currentIntervalMinutes() === preset.minutes
                        ? this.colors.onAccent
                        : this.colors.foreground)
                      .backgroundColor(this.currentIntervalMinutes() === preset.minutes
                        ? this.colors.accent
                        : this.colors.input)
                      .onClick((): void => {
                        this.selectPresetMinutes(preset.minutes);
                      })
                  }, (preset: XopcCadencePreset): string => preset.minutes.toString())
                }
              }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).width('100%')

              Row({ space: 8 }) {
                TextInput({ text: this.intervalValueText, placeholder: '15' })
                  .id('chat-schedule-interval-value')
                  .type(InputType.Number)
                  .layoutWeight(1)
                  .height(40)
                  .fontSize(14)
                  .fontColor(this.colors.foreground)
                  .backgroundColor(this.colors.input)
                  .borderRadius(this.colors.corner(10))
                  .onChange((value: string): void => {
                    this.intervalValueText = value.replace(/[^0-9]/g, '');
                  })
                Button($r('app.string.chat_schedule_unit_minutes'), { type: ButtonType.Normal })
                  .height(40)
                  .padding({ left: 12, right: 12 })
                  .fontSize(13)
                  .fontColor(this.intervalUnit === 'minutes' ? this.colors.onAccent : this.colors.foreground)
                  .backgroundColor(this.intervalUnit === 'minutes' ? this.colors.accent : this.colors.input)
                  .borderRadius(this.colors.corner(10))
                  .onClick((): void => {
                    this.intervalUnit = 'minutes';
                  })
                Button($r('app.string.chat_schedule_unit_hours'), { type: ButtonType.Normal })
                  .height(40)
                  .padding({ left: 12, right: 12 })
                  .fontSize(13)
                  .fontColor(this.intervalUnit === 'hours' ? this.colors.onAccent : this.colors.foreground)
                  .backgroundColor(this.intervalUnit === 'hours' ? this.colors.accent : this.colors.input)
                  .borderRadius(this.colors.corner(10))
                  .onClick((): void => {
                    this.intervalUnit = 'hours';
                  })
              }.width('100%')
            } else {
              TextInput({ text: this.cronExpr, placeholder: '*/15 * * * *' })
                .id('chat-schedule-cron-expr')
                .width('100%')
                .height(40)
                .fontSize(14)
                .fontFamily('monospace')
                .fontColor(this.colors.foreground)
                .backgroundColor(this.colors.input)
                .borderRadius(this.colors.corner(10))
                .onChange((value: string): void => {
                  this.cronExpr = value;
                })
              TextInput({ text: this.cronTz, placeholder: $r('app.string.chat_schedule_cron_tz_hint') })
                .id('chat-schedule-cron-tz')
                .width('100%')
                .height(40)
                .fontSize(13)
                .fontColor(this.colors.foreground)
                .backgroundColor(this.colors.input)
                .borderRadius(this.colors.corner(10))
                .onChange((value: string): void => {
                  this.cronTz = value;
                })
            }
          }.width('100%')

          Column({ space: 8 }) {
            Text($r('app.string.chat_schedule_prompts_section'))
              .fontSize(12)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.secondary)
              .width('100%')
            if (this.mode === 'watch') {
              this.promptSummaryCard(
                'watchPrompt',
                $r('app.string.chat_schedule_watch_prompt_label'),
                $r('app.string.chat_schedule_watch_prompt_hint'),
                this.watchPrompt,
                true,
              )
            }
            this.promptSummaryCard(
              'prompt',
              this.mode === 'watch'
                ? $r('app.string.chat_schedule_dispatch_prompt_label')
                : $r('app.string.chat_schedule_direct_prompt_label'),
              this.mode === 'watch'
                ? $r('app.string.chat_schedule_dispatch_prompt_hint')
                : $r('app.string.chat_schedule_direct_prompt_hint'),
              this.prompt,
              true,
            )
            this.promptSummaryCard(
              'stopCondition',
              $r('app.string.chat_schedule_stop_condition_label'),
              $r('app.string.chat_schedule_stop_condition_hint'),
              this.stopCondition,
              false,
            )
          }.width('100%')

          if (this.mode === 'watch') {
            Column({ space: 8 }) {
              Text($r('app.string.chat_schedule_watcher_section'))
                .fontSize(12)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.secondary)
                .width('100%')
              this.pickerRow(
                'chat-schedule-watcher-agent',
                $r('app.string.chat_schedule_watcher_agent_label'),
                this.agentLabel(this.watcherAgentId),
                (): void => { this.subView = 'agent'; },
              )
              this.pickerRow(
                'chat-schedule-watcher-model',
                $r('app.string.chat_schedule_watcher_model_label'),
                this.modelLabel(this.watcherModel),
                (): void => { this.subView = 'model'; },
              )
            }.width('100%')
          }

          Column({ space: 8 }) {
            Button({ type: ButtonType.Normal }) {
              Row() {
                Text($r('app.string.chat_schedule_guardrails_title'))
                  .fontSize(13)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.foreground)
                  .layoutWeight(1)
                SymbolGlyph(this.guardrailsOpen ? $r('sys.symbol.chevron_up') : $r('sys.symbol.chevron_down'))
                  .fontSize(14)
                  .fontColor([this.colors.secondary])
              }
              .width('100%')
              .padding({ left: 12, right: 12, top: 10, bottom: 10 })
              .alignItems(VerticalAlign.Center)
            }
            .id('chat-schedule-guardrails-toggle')
            .width('100%')
            .padding(0)
            .borderRadius(this.colors.corner(14))
            .backgroundColor(this.colors.grouped)
            .onClick((): void => {
              this.guardrailsOpen = !this.guardrailsOpen;
            })

            if (this.guardrailsOpen) {
              Column({ space: 10 }) {
                Row({ space: 10 }) {
                  Text($r('app.string.chat_schedule_max_runs_label'))
                    .fontSize(13)
                    .fontColor(this.colors.foreground)
                    .layoutWeight(1)
                  TextInput({ text: this.maxRunsText, placeholder: $r('app.string.chat_schedule_unlimited') })
                    .id('chat-schedule-max-runs')
                    .type(InputType.Number)
                    .width(120)
                    .height(36)
                    .fontSize(13)
                    .fontColor(this.colors.foreground)
                    .backgroundColor(this.colors.input)
                    .borderRadius(this.colors.corner(8))
                    .onChange((value: string): void => {
                      this.maxRunsText = value.replace(/[^0-9]/g, '');
                    })
                }.width('100%').alignItems(VerticalAlign.Center)

                Row({ space: 10 }) {
                  Text($r('app.string.chat_schedule_expires_hours_label'))
                    .fontSize(13)
                    .fontColor(this.colors.foreground)
                    .layoutWeight(1)
                  TextInput({ text: this.expiresInHoursText, placeholder: $r('app.string.chat_schedule_unlimited') })
                    .id('chat-schedule-expires-hours')
                    .type(InputType.Number)
                    .width(120)
                    .height(36)
                    .fontSize(13)
                    .fontColor(this.colors.foreground)
                    .backgroundColor(this.colors.input)
                    .borderRadius(this.colors.corner(8))
                    .onChange((value: string): void => {
                      this.expiresInHoursText = value.replace(/[^0-9]/g, '');
                    })
                }.width('100%').alignItems(VerticalAlign.Center)

                Row({ space: 10 }) {
                  Text($r('app.string.chat_schedule_max_failures_label'))
                    .fontSize(13)
                    .fontColor(this.colors.foreground)
                    .layoutWeight(1)
                  TextInput({ text: this.maxFailuresText, placeholder: '3' })
                    .id('chat-schedule-max-failures')
                    .type(InputType.Number)
                    .width(120)
                    .height(36)
                    .fontSize(13)
                    .fontColor(this.colors.foreground)
                    .backgroundColor(this.colors.input)
                    .borderRadius(this.colors.corner(8))
                    .onChange((value: string): void => {
                      this.maxFailuresText = value.replace(/[^0-9]/g, '');
                    })
                }.width('100%').alignItems(VerticalAlign.Center)
              }
              .width('100%')
              .padding(12)
              .borderRadius(this.colors.corner(14))
              .backgroundColor(this.colors.grouped)
            }
          }.width('100%')

          if (this.localError || this.model.error) {
            Text(this.localError || this.model.error)
              .fontSize(12)
              .fontColor(this.colors.danger)
              .width('100%')
          }
        }
        .width('100%')
        .padding({ left: 20, right: 20, top: 8, bottom: 20 })
        .alignItems(HorizontalAlign.Start)
      }
      .layoutWeight(1)
      .width('100%')
      .scrollBar(BarState.Off)

      Column() {
        Button(
          this.editingIsDraft
            ? $r('app.string.chat_schedule_save_and_enable')
            : this.editingScheduleId
              ? $r('app.string.chat_schedule_save_changes')
              : $r('app.string.chat_schedule_create_enable'),
          { type: ButtonType.Normal },
        )
          .id('chat-schedule-submit')
          .width('100%')
          .height(46)
          .fontSize(15)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.colors.onAccent)
          .backgroundColor(this.colors.accent)
          .borderRadius(this.colors.corner(14))
          .clipShape(this.colors.cornerClip(14))
          .enabled(!this.model.saving && !this.model.busy)
          .clickEffect(xopcClickEffect())
          .onClick((): void => {
            void this.handleSave();
          })
      }
      .width('100%')
      .padding({ left: 20, right: 20, top: 8, bottom: 18 })
      .backgroundColor(this.colors.panel)
    }.width('100%').layoutWeight(1)
  }

  @Builder
  private logsTab() {
    Column({ space: 10 }) {
      if (this.model.schedule) {
        Column({ space: 6 }) {
          Row({ space: 8 }) {
            Text(formatScheduleStatusLabel(
              this.model.schedule.status,
              this.model.schedule.mode,
              appSettings.effectiveLanguage(),
            ))
              .fontSize(13)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.foreground)
            Text(formatScheduleCadence(this.model.schedule.schedule, appSettings.effectiveLanguage()))
              .fontSize(11)
              .fontColor(this.colors.secondary)
              .backgroundColor(this.colors.input)
              .padding({ left: 7, right: 7, top: 2, bottom: 2 })
              .borderRadius(6)
            Blank().layoutWeight(1)
            Button({ type: ButtonType.Circle }) {
              SymbolGlyph($r('sys.symbol.arrow_clockwise'))
                .fontSize(15)
                .fontColor([this.colors.secondary])
            }
            .id('chat-schedule-logs-refresh')
            .width(32)
            .height(32)
            .padding(0)
            .backgroundColor(Color.Transparent)
            .accessibilityText($r('app.string.refresh'))
            .onClick((): void => {
              void this.model.refresh();
            })
          }.width('100%').alignItems(VerticalAlign.Center)

          Text(this.isZh()
            ? this.model.schedule.runCount.toString() + ' 次检查 · ' + this.model.schedule.skipCount.toString() + ' 次跳过'
            : this.model.schedule.runCount.toString() + ' checks · ' + this.model.schedule.skipCount.toString() + ' skipped')
            .fontSize(12)
            .fontColor(this.colors.secondary)
            .width('100%')

          if (this.model.schedule.watcherState && formatWatcherStateSummary(this.model.schedule.watcherState)) {
            Column().width('100%').height(0.5).backgroundColor(this.colors.border)
            Text(formatWatcherStateSummary(this.model.schedule.watcherState))
              .fontSize(12)
              .fontColor(this.colors.secondary)
              .maxLines(3)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .width('100%')
              .padding({ top: 4 })
          }

          if (this.model.schedule.stoppedReason) {
            Text(this.model.schedule.stoppedEvidence
              ? this.model.schedule.stoppedReason + ' · ' + this.model.schedule.stoppedEvidence
              : this.model.schedule.stoppedReason)
              .fontSize(12)
              .fontColor(this.colors.secondary)
              .width('100%')
          }
        }
        .width('100%')
        .padding(12)
        .borderRadius(this.colors.corner(14))
        .backgroundColor(this.colors.grouped)
        .alignItems(HorizontalAlign.Start)
      }

      if (this.model.runs.length === 0) {
        Column({ space: 6 }) {
          SymbolGlyph($r('sys.symbol.clock')).fontSize(26).fontColor([this.colors.tertiary])
          Text($r('app.string.chat_schedule_logs_empty'))
            .fontSize(13)
            .fontColor(this.colors.secondary)
        }
        .width('100%')
        .layoutWeight(1)
        .justifyContent(FlexAlign.Center)
        .alignItems(HorizontalAlign.Center)
      } else {
        List({ space: 8 }) {
          ForEach(this.model.runs, (run: XopcChatScheduleRun) => {
            ListItem() {
              Column({ space: 6 }) {
                Row({ space: 8 }) {
                  Text('#' + run.roundNumber.toString())
                    .fontSize(12)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.colors.secondary)
                  Text(this.runStatusText(run))
                    .fontSize(11)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.runStatusColor(run.status))
                    .backgroundColor(this.runStatusBg(run.status))
                    .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                    .borderRadius(999)
                  Blank().layoutWeight(1)
                  Text(formatScheduleTimeShort(run.triggeredAtMs, appSettings.effectiveLanguage()))
                    .fontSize(11)
                    .fontColor(this.colors.tertiary)
                }.width('100%').alignItems(VerticalAlign.Center)

                if (this.runDetailText(run)) {
                  Text(this.runDetailText(run))
                    .fontSize(12)
                    .fontColor(run.error ? this.colors.danger : this.colors.foreground)
                    .maxLines(4)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .width('100%')
                }
              }
              .width('100%')
              .padding(12)
              .borderRadius(this.colors.corner(12))
              .backgroundColor(this.colors.grouped)
              .alignItems(HorizontalAlign.Start)
            }
          }, (run: XopcChatScheduleRun): string => run.id)
        }
        .width('100%')
        .layoutWeight(1)
        .scrollBar(BarState.Off)
      }
    }
    .width('100%')
    .layoutWeight(1)
    .padding({ left: 20, right: 20, top: 8, bottom: 18 })
  }

  @Builder
  private focusedEditorView() {
    Column() {
      XopcSheetHeader({
        heading: this.editorHeading(),
        showBack: true,
        backId: 'chat-schedule-editor-back',
        onBack: (): void => {
          this.commitFieldEditor();
        },
        onClose: (): void => {
          this.onClose();
        },
      })
      Column({ space: 8 }) {
        Row({ space: 8 }) {
          Text($r('app.string.chat_schedule_skill_tip'))
            .fontSize(12)
            .fontColor(this.colors.secondary)
            .layoutWeight(1)
          Button($r('app.string.chat_schedule_insert_skill'), { type: ButtonType.Capsule })
            .id('chat-schedule-editor-insert-skill')
            .height(28)
            .padding({ left: 10, right: 10 })
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.accent)
            .backgroundColor(this.colors.accentSoft)
            .onClick((): void => {
              this.triggerSkillPicker();
            })
        }.width('100%').alignItems(VerticalAlign.Center)

        if (this.skillPalette.range && (this.skillPalette.loading || this.filteredSkills.length > 0)) {
          Column({ space: 4 }) {
            if (this.skillPalette.loading) {
              Text($r('app.string.loading'))
                .fontSize(12)
                .fontColor(this.colors.secondary)
                .padding(8)
            } else {
              List({ space: 4 }) {
                ForEach(this.filteredSkills, (item: XopcPaletteItem) => {
                  ListItem() {
                    Button({ type: ButtonType.Normal }) {
                      Column({ space: 2 }) {
                        Text(item.name)
                          .fontSize(13)
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.colors.foreground)
                          .maxLines(1)
                          .width('100%')
                        if (item.description) {
                          Text(item.description)
                            .fontSize(11)
                            .fontColor(this.colors.secondary)
                            .maxLines(1)
                            .textOverflow({ overflow: TextOverflow.Ellipsis })
                            .width('100%')
                        }
                      }.alignItems(HorizontalAlign.Start).width('100%')
                    }
                    .width('100%')
                    .padding({ left: 10, right: 10, top: 8, bottom: 8 })
                    .borderRadius(this.colors.corner(10))
                    .backgroundColor(Color.Transparent)
                    .onClick((): void => {
                      this.applySkillItem(item);
                    })
                  }
                }, (item: XopcPaletteItem): string => item.id)
              }
              .width('100%')
              .height(Math.min(3, this.filteredSkills.length) * 48)
            }
          }
          .id('chat-schedule-skill-palette')
          .width('100%')
          .padding(6)
          .borderRadius(this.colors.corner(12))
          .backgroundColor(this.colors.grouped)
        }

        TextArea({
          text: this.editorText,
          placeholder: this.editorPlaceholder(),
          controller: this.editorController,
        })
          .id('chat-schedule-editor-textarea')
          .width('100%')
          .layoutWeight(1)
          .padding(12)
          .fontSize(15)
          .lineHeight(22)
          .fontColor(this.colors.foreground)
          .placeholderColor(this.colors.tertiary)
          .backgroundColor(this.colors.input)
          .borderRadius(this.colors.corner(14))
          .onChange((value: string): void => {
            this.editorText = value;
            if (this.editorCursor > value.length) this.editorCursor = value.length;
            this.skillPalette.update(
              value,
              this.editorCursor,
              this.conversationId || 'schedule',
              appSettings.effectiveLanguage(),
            );
          })
          .onTextSelectionChange((start: number, end: number): void => {
            this.editorCursor = end;
            if (start === end) {
              this.skillPalette.update(
                this.editorText,
                end,
                this.conversationId || 'schedule',
                appSettings.effectiveLanguage(),
              );
            } else {
              this.skillPalette.close();
            }
          })

        Button($r('app.string.chat_schedule_editor_done'), { type: ButtonType.Normal })
          .id('chat-schedule-editor-done')
          .width('100%')
          .height(44)
          .fontSize(15)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.colors.onAccent)
          .backgroundColor(this.colors.accent)
          .borderRadius(this.colors.corner(14))
          .clickEffect(xopcClickEffect())
          .onClick((): void => {
            this.commitFieldEditor();
          })
      }
      .width('100%')
      .layoutWeight(1)
      .padding({ left: 20, right: 20, top: 4, bottom: 18 })
    }.width('100%').height('100%').backgroundColor(this.colors.panel)
  }

  @Builder
  private agentPickerView() {
    Column() {
      XopcSheetHeader({
        heading: $r('app.string.chat_schedule_watcher_agent_label'),
        showBack: true,
        onBack: (): void => { this.subView = 'main'; },
        onClose: (): void => { this.onClose(); },
      })
      List({ space: 8 }) {
        ListItem() {
          Button({ type: ButtonType.Normal }) {
            Row() {
              Text($r('app.string.chat_schedule_follow_default'))
                .fontSize(15)
                .fontColor(this.colors.foreground)
                .layoutWeight(1)
              if (!this.watcherAgentId) {
                SymbolGlyph($r('sys.symbol.checkmark')).fontSize(16).fontColor([this.colors.accent])
              }
            }.width('100%').padding(12)
          }
          .width('100%')
          .padding(0)
          .borderRadius(this.colors.corner(12))
          .backgroundColor(this.colors.grouped)
          .onClick((): void => {
            this.watcherAgentId = '';
            this.subView = 'main';
          })
        }
        ForEach(this.options.agents, (agent: XopcChatAgent) => {
          ListItem() {
            Button({ type: ButtonType.Normal }) {
              Row() {
                Text(agentDisplayName(agent))
                  .fontSize(15)
                  .fontColor(this.colors.foreground)
                  .layoutWeight(1)
                if (this.watcherAgentId === agent.id) {
                  SymbolGlyph($r('sys.symbol.checkmark')).fontSize(16).fontColor([this.colors.accent])
                }
              }.width('100%').padding(12)
            }
            .width('100%')
            .padding(0)
            .borderRadius(this.colors.corner(12))
            .backgroundColor(this.colors.grouped)
            .onClick((): void => {
              this.watcherAgentId = agent.id;
              this.subView = 'main';
            })
          }
        }, (agent: XopcChatAgent): string => agent.id)
      }
      .width('100%')
      .layoutWeight(1)
      .padding({ left: 20, right: 20, bottom: 20 })
    }.width('100%').height('100%').backgroundColor(this.colors.panel)
  }

  @Builder
  private modelPickerView() {
    Column() {
      XopcSheetHeader({
        heading: $r('app.string.chat_schedule_watcher_model_label'),
        showBack: true,
        onBack: (): void => { this.subView = 'main'; },
        onClose: (): void => { this.onClose(); },
      })
      List({ space: 8 }) {
        ListItem() {
          Button({ type: ButtonType.Normal }) {
            Row() {
              Text($r('app.string.chat_schedule_follow_default'))
                .fontSize(15)
                .fontColor(this.colors.foreground)
                .layoutWeight(1)
              if (!this.watcherModel) {
                SymbolGlyph($r('sys.symbol.checkmark')).fontSize(16).fontColor([this.colors.accent])
              }
            }.width('100%').padding(12)
          }
          .width('100%')
          .padding(0)
          .borderRadius(this.colors.corner(12))
          .backgroundColor(this.colors.grouped)
          .onClick((): void => {
            this.watcherModel = '';
            this.subView = 'main';
          })
        }
        ForEach(this.options.models, (item: XopcChatModel) => {
          ListItem() {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 8 }) {
                Column({ space: 2 }) {
                  Text(this.modelOptionTitle(item))
                    .fontSize(14)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.colors.foreground)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                  Text(item.id)
                    .fontSize(11)
                    .fontColor(this.colors.secondary)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                }.layoutWeight(1).alignItems(HorizontalAlign.Start)
                if (this.watcherModel === item.id) {
                  SymbolGlyph($r('sys.symbol.checkmark')).fontSize(16).fontColor([this.colors.accent])
                }
              }.width('100%').padding(12)
            }
            .width('100%')
            .padding(0)
            .borderRadius(this.colors.corner(12))
            .backgroundColor(this.colors.grouped)
            .onClick((): void => {
              this.watcherModel = item.id;
              this.subView = 'main';
            })
          }
        }, (item: XopcChatModel): string => item.id)
      }
      .width('100%')
      .layoutWeight(1)
      .padding({ left: 20, right: 20, bottom: 20 })
    }.width('100%').height('100%').backgroundColor(this.colors.panel)
  }

  build() {
    if (this.subView === 'editor') {
      this.focusedEditorView()
    } else if (this.subView === 'agent') {
      this.agentPickerView()
    } else if (this.subView === 'model') {
      this.modelPickerView()
    } else {
      Column() {
        XopcSheetHeader({
          heading: $r('app.string.chat_schedule_sheet_title'),
          onClose: (): void => { this.onClose(); },
        })
        Column() {
          XopcSegmentedTabs({
            options: this.tabOptions,
            selectedKey: this.selectedTab,
            pagerProgress: this.pagerProgress,
            swipeToSelect: true,
            onSelect: (key: string): void => {
              const previous = this.selectedTab === 'runs' ? 1 : 0;
              const target = key === 'runs' ? 1 : 0;
              this.selectedTab = key;
              if (key === 'runs') void this.model.refresh();
              if (target !== previous) {
                this.pager.changeIndex(target, xopcPagerAnimated(this.layout.reduceMotion, target - previous));
              }
            },
          })
        }.width('100%').padding({ left: 20, right: 20, bottom: 8 })

        Swiper(this.pager) {
          Column() { this.setupTab() }.width('100%').height('100%')
            .accessibilityLevel(this.selectedTab === 'config' ? 'auto' : 'no-hide-descendants')
          Column() { this.logsTab() }.width('100%').height('100%')
            .accessibilityLevel(this.selectedTab === 'runs' ? 'auto' : 'no-hide-descendants')
        }.id('chat-schedule-pager').index(this.selectedTab === 'runs' ? 1 : 0)
          .loop(false).indicator(false).cachedCount(1)
          .duration(xopcPagerDuration(this.layout.reduceMotion))
          .onContentDidScroll((_selected: number, index: number, position: number, length: number): void => {
            this.pagerProgress.update(index, position, length);
          })
          .onAnimationEnd((): void => { this.pagerProgress.reset(); })
          .onChange((index: number): void => {
            const next = index === 1 ? 'runs' : 'config';
            if (next !== this.selectedTab) {
              this.selectedTab = next;
              if (next === 'runs') void this.model.refresh();
            }
          })
          .layoutWeight(1).width('100%').clip(true)
      }.id('chat-schedule-sheet').width('100%').height('100%').backgroundColor(this.colors.panel)
    }
  }
}
