import { common } from '@kit.AbilityKit';
import { xopcConfirmDialog, xopcToast } from '../common/dialogActions';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { userErrorMessage } from '../common/userError';
import { appSettings } from '../service/settings';
import { gatewaySession } from '../service/gatewaySession';
import { pickChatPhoto } from '../service/chatPhotoPicker';
import {
  XOPC_HIGGS_REALTIME_REF,
  XOPC_HIGGS_REALTIME_VOICES,
  XopcAssistantRecord,
  XopcHiggsVoice,
  XopcNaturalVoiceModelOption,
} from '../model/assistant';
import { XopcAssistantSettingsViewModel } from '../viewmodel/assistantSettingsViewModel';
import { XopcAssistantAvatar } from './AssistantAvatar';
import { storeAssistantAvatarCache } from '../service/assistantAvatar';
import { XopcListSkeleton, XopcSheetHeader } from './MobileComponents';
import { XopcChatOptionsViewModel } from '../viewmodel/chatOptionsViewModel';
import { XopcChatOptions } from './ChatOptions';

interface XopcAppearancePreset {
  id: string;
  zh: string;
  en: string;
}

interface XopcSimpleOption {
  id: string;
  zhTitle: string;
  enTitle: string;
  zhDesc: string;
  enDesc: string;
}

interface XopcRowIconBadge {
  symbol: Resource;
  bg: ResourceColor;
  tint: ResourceColor;
}

type XopcAssistantSubPage = 'none' | 'model' | 'callModel' | 'voice' | 'proactivity' | 'approval';

const APPEARANCE_PRESETS: XopcAppearancePreset[] = [
  { id: 'loopi', zh: 'Loopi', en: 'Loopi' },
  { id: 'loopi-curious', zh: '好奇', en: 'Curious' },
  { id: 'loopi-care', zh: '温和', en: 'Gentle' },
];

const PROACTIVITY_OPTIONS: XopcSimpleOption[] = [
  {
    id: 'off',
    zhTitle: '关闭',
    enTitle: 'Off',
    zhDesc: '仅在需要你决定或任务完成时通知。',
    enDesc: 'Notify only for decisions or completed work.',
  },
  {
    id: 'follow_up',
    zhTitle: '仅跟进',
    enTitle: 'Follow-up',
    zhDesc: '仅跟进你明确交办的事项。',
    enDesc: 'Follow up only on items you asked to track.',
  },
  {
    id: 'balanced',
    zhTitle: '适度',
    enTitle: 'Balanced',
    zhDesc: '关键节点即时通知，日常进展合并摘要。',
    enDesc: 'Key updates live, routine items batched.',
  },
];

const APPROVAL_OPTIONS: XopcSimpleOption[] = [
  {
    id: 'ask',
    zhTitle: '每次询问',
    enTitle: 'Always ask',
    zhDesc: '所有写入与外部动作前确认。',
    enDesc: 'Ask before file writes, external actions, or tools.',
  },
  {
    id: 'auto',
    zhTitle: '智能',
    enTitle: 'Smart',
    zhDesc: '只读自动执行，高风险动作询问。',
    enDesc: 'Run read-only steps automatically; confirm high-risk actions.',
  },
  {
    id: 'full',
    zhTitle: '自动',
    enTitle: 'Automatic',
    zhDesc: '允许自主执行绝大多数操作。',
    enDesc: 'Allow autonomous execution for most actions.',
  },
];

@ComponentV2
export struct XopcAssistantSettings {
  @Param chatOptions: XopcChatOptionsViewModel = new XopcChatOptionsViewModel();
  @Event onReloadModels: () => void = (): void => {};
  @Param record: XopcAssistantRecord | null = null;
  @Event onSaved: (record: XopcAssistantRecord) => void = (_record: XopcAssistantRecord): void => {};
  @Param canShare: boolean = false;
  @Event onOpenMemory: () => void = (): void => {};
  @Param memoryAvailable: boolean = false;
  @Event onClose: () => void = (): void => {};
  @Local colors: XopcThemeColors = appThemeColors;
  @Local model: XopcAssistantSettingsViewModel = new XopcAssistantSettingsViewModel();
  @Local assistantName: string = '';
  @Local appearance: string = 'loopi';
  @Local naturalModel: string = '';
  @Local higgsVoice: string = '';
  @Local messageReactionsEnabled: boolean = true;
  @Local uploading: boolean = false;
  @Local avatarPreview: string = '';
  @Local appearanceExpanded: boolean = false;
  @Local subPage: XopcAssistantSubPage = 'none';
  @Local savedWhisper: boolean = false;
  private nameSaveTimer: number = -1;
  private savedTimer: number = -1;

  private label(zh: string, en: string): string { return appSettings.effectiveLanguage().startsWith('zh') ? zh : en; }
  aboutToAppear(): void { void this.reload(); this.onReloadModels(); }
  aboutToDisappear(): void {
    clearTimeout(this.nameSaveTimer);
    clearTimeout(this.savedTimer);
    this.model.dispose();
  }

  private flashSaved(): void {
    clearTimeout(this.savedTimer);
    this.savedWhisper = true;
    this.savedTimer = setTimeout((): void => { this.savedWhisper = false; }, 1500);
  }

  private syncFromRecord(current: XopcAssistantRecord): void {
    this.assistantName = current.displayName;
    this.appearance = current.appearance;
    this.naturalModel = current.voiceCallPreferences?.naturalModel ?? '';
    this.higgsVoice = current.voiceCallPreferences?.higgsVoice ?? '';
    this.messageReactionsEnabled = current.messageReactionsEnabled ?? true;
  }

  private async reload(): Promise<void> {
    if (!this.record) return;
    await this.model.load(this.record);
    const current = this.model.record;
    if (!current) return;
    this.syncFromRecord(current);
  }

  private scheduleNameSave(): void {
    clearTimeout(this.nameSaveTimer);
    if (!this.assistantName.trim() || this.assistantName.trim() === this.model.record?.displayName) return;
    this.nameSaveTimer = setTimeout((): void => { void this.save(); }, 700);
  }

  private async save(): Promise<void> {
    clearTimeout(this.nameSaveTimer);
    const record = this.model.record;
    if (!record || this.model.loading || this.model.saving) return;
    const name = this.assistantName.trim() || record.displayName;
    const savedModel = record.voiceCallPreferences?.naturalModel ?? '';
    const savedVoice = record.voiceCallPreferences?.higgsVoice ?? '';
    if (name === record.displayName && this.appearance === record.appearance &&
      this.naturalModel === savedModel && this.higgsVoice === savedVoice &&
      this.messageReactionsEnabled === (record.messageReactionsEnabled ?? true)) return;
    const nextModel: string | null = this.naturalModel ? this.naturalModel : null;
    const nextVoice: XopcHiggsVoice | null = this.higgsVoice ? this.higgsVoice as XopcHiggsVoice : null;
    const updated = await this.model.saveProfile(name, this.appearance, nextModel, nextVoice, this.messageReactionsEnabled);
    if (updated) {
      this.syncFromRecord(updated);
      this.onSaved(updated);
      this.flashSaved();
    }
  }

  private async close(): Promise<void> {
    if (this.model.saving || this.uploading || this.model.resetting) return;
    if (this.model.error) { this.onClose(); return; }
    await this.save();
    if (!this.model.error) this.onClose();
  }

  private async uploadAvatar(): Promise<void> {
    if (this.uploading || !this.model.record) return;
    this.uploading = true; this.model.error = '';
    const connection = gatewaySession.connectionRevision();
    try {
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
      const image = await pickChatPhoto(context, [], false);
      if (!image) return;
      if (!image.data || !['image/png', 'image/jpeg', 'image/webp'].includes(image.mimeType) || image.size > 512 * 1024) {
        throw new Error(this.label('请选择不超过 512 KB 的 PNG、JPEG 或 WebP 图片', 'Choose a PNG, JPEG or WebP image up to 512 KB'));
      }
      await gatewaySession.request('/api/assistant/avatar', 'PUT',
        JSON.stringify({ base64: image.data, mimeType: image.mimeType }));
      gatewaySession.assertConnection(connection);
      this.avatarPreview = 'data:' + image.mimeType + ';base64,' + image.data;
      storeAssistantAvatarCache(this.model.record.agentId, this.avatarPreview, this.model.record.revision);
      this.appearance = 'custom';
      this.appearanceExpanded = false;
      await this.save();
    } catch (error) { this.model.error = (error as Error).message; }
    finally { this.uploading = false; }
  }

  private async confirmResetConversation(): Promise<void> {
    const confirmed = await xopcConfirmDialog(this.getUIContext(), {
      title: this.label('开启新对话？', 'Start a fresh conversation?'),
      message: this.label(
        '当前对话记录将被归档，长期记忆与后台任务不受影响。',
        'Your current transcript will be archived. Long-term memory and background tasks are kept.',
      ),
      cancelLabel: this.label('取消', 'Cancel'),
      confirmLabel: this.label('开启', 'Start fresh'),
      destructive: true,
    });
    if (!confirmed) return;
    const updated = await this.model.resetConversation();
    if (updated) {
      this.syncFromRecord(updated);
      this.onSaved(updated);
      xopcToast(this.getUIContext(), this.label('已开启新对话', 'Started a fresh conversation'));
      this.onClose();
    }
  }

  private defaultNaturalModel(): string {
    const settings = this.model.bosonSettings;
    if (!settings) return '';
    return settings.defaultForNatural ? XOPC_HIGGS_REALTIME_REF : (settings.legacyModel ?? '');
  }

  private effectiveNaturalModel(): string {
    return this.naturalModel || this.defaultNaturalModel();
  }

  private isHiggsEffective(): boolean {
    return this.effectiveNaturalModel() === XOPC_HIGGS_REALTIME_REF;
  }

  private naturalModels(): XopcNaturalVoiceModelOption[] {
    const settings = this.model.bosonSettings;
    if (!settings) return [];
    if (settings.naturalModels) return settings.naturalModels;
    if (settings.legacyModel) {
      return [{ id: settings.legacyModel, name: settings.legacyModelLabel ?? settings.legacyModel }];
    }
    return [];
  }

  private callModelValues(): string[] {
    const settings = this.model.bosonSettings;
    const values: string[] = [''];
    const models = this.naturalModels();
    for (const item of models) {
      if (!values.includes(item.id)) values.push(item.id);
    }
    if ((settings?.credentialSource || this.naturalModel === XOPC_HIGGS_REALTIME_REF) && !values.includes(XOPC_HIGGS_REALTIME_REF)) {
      values.push(XOPC_HIGGS_REALTIME_REF);
    }
    if (this.naturalModel && !values.includes(this.naturalModel)) {
      values.push(this.naturalModel);
    }
    return values;
  }

  private callModelTitle(id: string): string {
    if (!id) return this.label('跟随系统', 'Follow system');
    if (id === XOPC_HIGGS_REALTIME_REF) return 'Higgs Realtime';
    const match = this.naturalModels().find((item: XopcNaturalVoiceModelOption): boolean => item.id === id);
    return match ? match.name : id;
  }

  private callModelSubtitle(id: string): string {
    const settings = this.model.bosonSettings;
    if (!id) {
      const def = this.defaultNaturalModel();
      if (!def) return '';
      return def === XOPC_HIGGS_REALTIME_REF ? 'Higgs Realtime' : (settings?.legacyModelLabel ?? def);
    }
    if (id === XOPC_HIGGS_REALTIME_REF) return '';
    const match = this.naturalModels().find((item: XopcNaturalVoiceModelOption): boolean => item.id === id);
    if (!match) return this.label('不可用', 'Unavailable');
    return match.tools === false ? this.label('仅对话', 'Conversation only') : '';
  }

  private selectedCallModelLabel(): string {
    if (!this.naturalModel) {
      const sub = this.callModelSubtitle('');
      return sub ? this.label('跟随系统', 'Follow system') + ' · ' + sub : this.label('跟随系统', 'Follow system');
    }
    const title = this.callModelTitle(this.naturalModel);
    const sub = this.callModelSubtitle(this.naturalModel);
    return sub ? title + ' · ' + sub : title;
  }

  private selectedModelConversationOnly(): boolean {
    const effective = this.effectiveNaturalModel();
    if (!effective || effective === XOPC_HIGGS_REALTIME_REF) return false;
    const match = this.naturalModels().find((item: XopcNaturalVoiceModelOption): boolean => item.id === effective);
    return match?.tools === false;
  }

  private higgsVoiceLabel(voice: string): string {
    if (voice === 'default') return this.label('模型默认', 'Model default');
    return voice;
  }

  private selectedVoiceLabel(): string {
    if (!this.higgsVoice) {
      const systemVoice = this.model.bosonSettings?.voice ?? 'default';
      return this.label('跟随系统音色', 'Follow system voice') + ' · ' + this.higgsVoiceLabel(systemVoice);
    }
    return this.higgsVoiceLabel(this.higgsVoice);
  }

  private proactivityModeLabel(): string {
    const mode = this.model.proactivity?.mode;
    if (mode === 'off') return this.label('关闭', 'Off');
    if (mode === 'follow_up') return this.label('仅跟进', 'Follow-up');
    if (mode === 'balanced') return this.label('适度', 'Balanced');
    return '';
  }

  private approvalTierLabel(): string {
    const tier = this.model.approvalPolicy?.approvalTier;
    if (tier === 'ask') return this.label('每次询问', 'Always ask');
    if (tier === 'full') return this.label('自动', 'Automatic');
    if (tier === 'auto') return this.label('智能', 'Smart');
    return '';
  }

  private leadingWhisper(): string {
    if (this.model.saving || this.uploading) return this.label('保存中…', 'Saving…');
    if (this.savedWhisper) return this.label('已保存', 'Saved');
    return '';
  }

  @Builder
  rowDivider(startMargin: number = 54) {
    Row()
      .width('100%')
      .height(0.5)
      .backgroundColor(this.colors.border)
      .margin({ left: startMargin })
  }

  @Builder
  iconBadge($$: XopcRowIconBadge) {
    Stack({ alignContent: Alignment.Center }) {
      SymbolGlyph($$.symbol).fontSize(15).fontColor([$$.tint])
    }.width(28).height(28).borderRadius(8).backgroundColor($$.bg)
  }

  @Builder
  callModelSubPage() {
    Column() {
      XopcSheetHeader({
        heading: this.label('通话模型', 'Call model'),
        centered: true,
        showBack: true,
        backEnabled: !this.model.saving,
        onBack: (): void => { this.subPage = 'none'; },
        closeId: 'assistant-call-model-close',
        closeEnabled: !this.model.saving,
        onClose: (): void => { void this.close(); },
      })
      Scroll() {
        Column() {
          Column() {
            ForEach(this.callModelValues(), (id: string, index: number) => {
              if (index > 0) {
                this.rowDivider(16)
              }
              Row({ space: 12 }) {
                Column({ space: 2 }) {
                  Text(this.callModelTitle(id)).fontSize(15).fontColor(this.colors.foreground)
                  if (this.callModelSubtitle(id)) {
                    Text(this.callModelSubtitle(id)).fontSize(12).fontColor(this.colors.secondary)
                  }
                }.alignItems(HorizontalAlign.Start).layoutWeight(1)
                if (this.naturalModel === id) {
                  SymbolGlyph($r('sys.symbol.checkmark')).fontSize(16).fontColor([this.colors.accent])
                }
              }.width('100%').constraintSize({ minHeight: 50 }).padding({ left: 16, right: 16, top: 10, bottom: 10 })
                .id('assistant-call-model-' + (id || 'inherit'))
                .enabled(!this.model.saving)
                .onClick((): void => {
                  this.naturalModel = id;
                  this.subPage = 'none';
                  void this.save();
                })
            }, (id: string): string => id || 'inherit')
          }.width('100%').backgroundColor(this.colors.panel).borderRadius(16).clip(true)

          Text(this.label('此模型仅支持语音交流，不能交办任务。', 'Conversation-only models cannot delegate tasks.'))
            .fontSize(12).fontColor(this.colors.secondary).width('100%')
            .padding({ left: 14, right: 14, top: 8 })
        }.width('100%').padding({ left: 16, right: 16, top: 8, bottom: 28 })
      }.layoutWeight(1).width('100%').align(Alignment.Top)
    }.width('100%').height('100%').backgroundColor(this.colors.surface)
  }

  @Builder
  voiceSubPage() {
    Column() {
      XopcSheetHeader({
        heading: this.label('声音', 'Voice'),
        centered: true,
        showBack: true,
        backEnabled: !this.model.saving,
        onBack: (): void => { this.subPage = 'none'; },
        closeId: 'assistant-voice-close',
        closeEnabled: !this.model.saving,
        onClose: (): void => { void this.close(); },
      })
      Scroll() {
        Column() {
          Column() {
            Row({ space: 12 }) {
              Column({ space: 2 }) {
                Text(this.label('跟随系统音色', 'Follow system voice')).fontSize(15).fontColor(this.colors.foreground)
                Text(this.higgsVoiceLabel(this.model.bosonSettings?.voice ?? 'default'))
                  .fontSize(12).fontColor(this.colors.secondary)
              }.alignItems(HorizontalAlign.Start).layoutWeight(1)
              if (!this.higgsVoice) {
                SymbolGlyph($r('sys.symbol.checkmark')).fontSize(16).fontColor([this.colors.accent])
              }
            }.width('100%').constraintSize({ minHeight: 50 }).padding({ left: 16, right: 16, top: 10, bottom: 10 })
              .id('assistant-voice-inherit')
              .enabled(!this.model.saving)
              .onClick((): void => {
                this.higgsVoice = '';
                this.subPage = 'none';
                void this.save();
              })

            ForEach(XOPC_HIGGS_REALTIME_VOICES, (voiceId: XopcHiggsVoice) => {
              this.rowDivider(16)
              Row({ space: 12 }) {
                Text(this.higgsVoiceLabel(voiceId)).fontSize(15).fontColor(this.colors.foreground).layoutWeight(1)
                if (this.higgsVoice === voiceId) {
                  SymbolGlyph($r('sys.symbol.checkmark')).fontSize(16).fontColor([this.colors.accent])
                }
              }.width('100%').constraintSize({ minHeight: 50 }).padding({ left: 16, right: 16, top: 10, bottom: 10 })
                .id('assistant-voice-' + voiceId)
                .enabled(!this.model.saving)
                .onClick((): void => {
                  this.higgsVoice = voiceId;
                  this.subPage = 'none';
                  void this.save();
                })
            }, (voiceId: XopcHiggsVoice): string => voiceId)
          }.width('100%').backgroundColor(this.colors.panel).borderRadius(16).clip(true)
        }.width('100%').padding({ left: 16, right: 16, top: 8, bottom: 28 })
      }.layoutWeight(1).width('100%').align(Alignment.Top)
    }.width('100%').height('100%').backgroundColor(this.colors.surface)
  }

  @Builder
  proactivitySubPage() {
    Column() {
      XopcSheetHeader({
        heading: this.label('主动跟进', 'Proactive follow-up'),
        centered: true,
        showBack: true,
        backEnabled: !this.model.proactivitySaving,
        onBack: (): void => { this.subPage = 'none'; },
        closeId: 'assistant-proactivity-close',
        closeEnabled: !this.model.proactivitySaving,
        onClose: (): void => { void this.close(); },
      })
      if (this.model.proactivityLoading && !this.model.proactivity) {
        XopcListSkeleton()
      } else {
        Scroll() {
          Column({ space: 12 }) {
            if (this.model.proactivityError && !this.model.proactivity) {
              Row({ space: 10 }) {
                Text(this.label('无法读取主动跟进设置。', 'Could not load follow-up settings.'))
                  .fontSize(14).fontColor(this.colors.foreground).layoutWeight(1)
                Button(this.label('重试', 'Retry'))
                  .height(32).fontSize(13).fontColor(this.colors.accent)
                  .backgroundColor(this.colors.accentSoft).borderRadius(16)
                  .onClick((): void => { void this.model.loadProactivity(); })
              }.width('100%').padding({ left: 14, right: 14, top: 12, bottom: 12 })
                .backgroundColor(this.colors.panel).borderRadius(16)
            } else if (this.model.proactivity) {
              Column() {
                ForEach(PROACTIVITY_OPTIONS, (item: XopcSimpleOption, index: number) => {
                  if (index > 0) {
                    this.rowDivider(16)
                  }
                  Row({ space: 12 }) {
                    Column({ space: 3 }) {
                      Text(this.label(item.zhTitle, item.enTitle))
                        .fontSize(15).fontColor(this.colors.foreground)
                      Text(this.label(item.zhDesc, item.enDesc))
                        .fontSize(12).fontColor(this.colors.secondary)
                    }.alignItems(HorizontalAlign.Start).layoutWeight(1)
                    if (this.model.proactivity?.mode === item.id) {
                      SymbolGlyph($r('sys.symbol.checkmark')).fontSize(16).fontColor([this.colors.accent])
                    }
                  }.width('100%').padding({ left: 16, right: 16, top: 12, bottom: 12 })
                    .id('assistant-proactivity-mode-' + item.id)
                    .enabled(!this.model.proactivitySaving)
                    .onClick((): void => {
                      void this.model.saveProactivityMode(item.id).then((ok: boolean): void => {
                        if (ok) {
                          this.flashSaved();
                          this.subPage = 'none';
                        }
                      });
                    })
                }, (item: XopcSimpleOption): string => item.id)
              }.width('100%').backgroundColor(this.colors.panel).borderRadius(16).clip(true)
            }
          }.width('100%').padding({ left: 16, right: 16, top: 8, bottom: 28 })
        }.layoutWeight(1).width('100%').align(Alignment.Top)
      }
    }.width('100%').height('100%').backgroundColor(this.colors.surface)
  }

  @Builder
  approvalSubPage() {
    Column() {
      XopcSheetHeader({
        heading: this.label('操作审批', 'Approval mode'),
        centered: true,
        showBack: true,
        backEnabled: !this.model.approvalSaving,
        onBack: (): void => { this.subPage = 'none'; },
        closeId: 'assistant-approval-close',
        closeEnabled: !this.model.approvalSaving,
        onClose: (): void => { void this.close(); },
      })
      if (this.model.approvalLoading && !this.model.approvalPolicy) {
        XopcListSkeleton()
      } else {
        Scroll() {
          Column({ space: 12 }) {
            if (this.model.approvalError && !this.model.approvalPolicy) {
              Row({ space: 10 }) {
                Text(this.label('无法读取操作审批设置。', 'Could not load approval settings.'))
                  .fontSize(14).fontColor(this.colors.foreground).layoutWeight(1)
                Button(this.label('重试', 'Retry'))
                  .height(32).fontSize(13).fontColor(this.colors.accent)
                  .backgroundColor(this.colors.accentSoft).borderRadius(16)
                  .onClick((): void => { void this.model.loadApprovalPolicy(); })
              }.width('100%').padding({ left: 14, right: 14, top: 12, bottom: 12 })
                .backgroundColor(this.colors.panel).borderRadius(16)
            } else if (this.model.approvalPolicy) {
              Column() {
                ForEach(APPROVAL_OPTIONS, (item: XopcSimpleOption, index: number) => {
                  if (index > 0) {
                    this.rowDivider(16)
                  }
                  Row({ space: 12 }) {
                    Column({ space: 3 }) {
                      Text(this.label(item.zhTitle, item.enTitle))
                        .fontSize(15).fontColor(this.colors.foreground)
                      Text(this.label(item.zhDesc, item.enDesc))
                        .fontSize(12).fontColor(this.colors.secondary)
                    }.alignItems(HorizontalAlign.Start).layoutWeight(1)
                    if (this.model.approvalPolicy?.approvalTier === item.id) {
                      SymbolGlyph($r('sys.symbol.checkmark')).fontSize(16).fontColor([this.colors.accent])
                    }
                  }.width('100%').padding({ left: 16, right: 16, top: 12, bottom: 12 })
                    .id('assistant-approval-tier-' + item.id)
                    .enabled(!this.model.approvalSaving)
                    .onClick((): void => {
                      void this.model.saveApprovalPolicy({ approvalTier: item.id }).then((ok: boolean): void => {
                        if (ok) {
                          this.flashSaved();
                          this.subPage = 'none';
                        }
                      });
                    })
                }, (item: XopcSimpleOption): string => item.id)
              }.width('100%').backgroundColor(this.colors.panel).borderRadius(16).clip(true)

              Text(this.label('仅作用于 Ada 主会话。高风险外部动作默认需要确认。', 'Applies to Ada’s main conversation. High-risk external actions ask by default.'))
                .fontSize(12).fontColor(this.colors.secondary).width('100%')
                .padding({ left: 14, right: 14 })

              Row({ space: 12 }) {
                Text(this.label('只读规划模式 (Plan)', 'Plan mode (read-only)'))
                  .fontSize(15).fontColor(this.colors.foreground).layoutWeight(1)
                Toggle({ type: ToggleType.Switch, isOn: this.model.approvalPolicy?.policy?.mode === 'plan' })
                  .id('assistant-approval-plan-toggle')
                  .enabled(!this.model.approvalSaving)
                  .onChange((enabled: boolean): void => {
                    void this.model.saveApprovalPolicy({ mode: enabled ? 'plan' : 'default' }).then((ok: boolean): void => {
                      if (ok) this.flashSaved();
                    });
                  })
              }.width('100%').constraintSize({ minHeight: 50 }).padding({ left: 16, right: 16 })
                .backgroundColor(this.colors.panel).borderRadius(16)
            }
          }.width('100%').padding({ left: 16, right: 16, top: 8, bottom: 28 })
        }.layoutWeight(1).width('100%').align(Alignment.Top)
      }
    }.width('100%').height('100%').backgroundColor(this.colors.surface)
  }

  build() {
    Column() {
      if (this.subPage === 'model') {
        XopcChatOptions({ model: this.chatOptions, mode: 'model',
          rememberModel: false,
          onClose: (): void => { this.subPage = 'none'; },
          onRetry: (): void => { this.onReloadModels(); } })
      } else if (this.subPage === 'callModel') {
        this.callModelSubPage()
      } else if (this.subPage === 'voice') {
        this.voiceSubPage()
      } else if (this.subPage === 'proactivity') {
        this.proactivitySubPage()
      } else if (this.subPage === 'approval') {
        this.approvalSubPage()
      } else {
        XopcSheetHeader({
          heading: this.label('助手设置', 'Assistant settings'),
          centered: true,
          leadingText: this.leadingWhisper(),
          closeId: 'assistant-setting-close',
          closeEnabled: !this.model.saving && !this.uploading && !this.model.resetting,
          onClose: (): void => { void this.close(); },
        })
        if (this.model.loading) { XopcListSkeleton() }
        else {
          Scroll() {
            Column() {
              // 1. Floating Apple-style Hero
              Column({ space: 8 }) {
                Button({ type: ButtonType.Circle }) {
                  if (this.avatarPreview && this.appearance === 'custom') {
                    Image(this.avatarPreview).width(84).height(84).borderRadius(42).objectFit(ImageFit.Cover)
                  } else {
                    XopcAssistantAvatar({ agentId: this.record?.agentId ?? '', appearance: this.appearance, extent: 84, revision: this.model.record?.revision ?? 0 })
                  }
                }.id('assistant-setting-avatar').width(84).height(84).backgroundColor(Color.Transparent)
                  .accessibilityText(this.label('上传头像', 'Upload avatar')).enabled(!this.uploading)
                  .onClick((): void => { this.appearanceExpanded = !this.appearanceExpanded; })

                Text(this.assistantName.trim() || this.model.record?.displayName || 'Ada')
                  .fontSize(22).fontWeight(FontWeight.Bold).fontColor(this.colors.foreground)
                  .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })

                Button(this.appearanceExpanded ? this.label('完成', 'Done') : this.label('编辑形象', 'Edit appearance'))
                  .id('assistant-edit-appearance')
                  .height(30).fontSize(13).fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.accent).backgroundColor(this.colors.panel)
                  .borderRadius(15).padding({ left: 14, right: 14 })
                  .onClick((): void => { this.appearanceExpanded = !this.appearanceExpanded; })

                if (this.appearanceExpanded) {
                  Row({ space: 4 }) {
                    ForEach(APPEARANCE_PRESETS, (preset: XopcAppearancePreset) => {
                      Column({ space: 5 }) {
                        XopcAssistantAvatar({ agentId: this.record?.agentId ?? '', appearance: preset.id, extent: 34, activePage: false })
                        Text(this.label(preset.zh, preset.en))
                          .fontSize(11)
                          .fontWeight(this.appearance === preset.id ? FontWeight.Medium : FontWeight.Normal)
                          .fontColor(this.appearance === preset.id ? this.colors.accent : this.colors.secondary)
                          .maxLines(1)
                      }.layoutWeight(1).padding({ top: 8, bottom: 8, left: 4, right: 4 })
                        .borderRadius(12)
                        .backgroundColor(this.appearance === preset.id ? this.colors.accentSoft : Color.Transparent)
                        .id('assistant-appearance-' + preset.id)
                        .onClick((): void => {
                          this.appearance = preset.id;
                          this.avatarPreview = '';
                          this.appearanceExpanded = false;
                          void this.save();
                        })
                    }, (preset: XopcAppearancePreset): string => preset.id)

                    Column({ space: 5 }) {
                      Stack({ alignContent: Alignment.Center }) {
                        SymbolGlyph($r('sys.symbol.picture')).fontSize(16)
                          .fontColor([this.appearance === 'custom' ? this.colors.accent : this.colors.secondary])
                      }.width(34).height(34).borderRadius(17).backgroundColor(this.colors.surface)
                      Text(this.label('照片', 'Photo'))
                        .fontSize(11)
                        .fontWeight(this.appearance === 'custom' ? FontWeight.Medium : FontWeight.Normal)
                        .fontColor(this.appearance === 'custom' ? this.colors.accent : this.colors.secondary)
                        .maxLines(1)
                    }.layoutWeight(1).padding({ top: 8, bottom: 8, left: 4, right: 4 })
                      .borderRadius(12)
                      .backgroundColor(this.appearance === 'custom' ? this.colors.accentSoft : Color.Transparent)
                      .id('assistant-appearance-custom')
                      .enabled(!this.uploading)
                      .onClick((): void => { void this.uploadAvatar(); })
                  }.width('100%').padding({ left: 8, right: 8, top: 8, bottom: 8 })
                    .backgroundColor(this.colors.panel).borderRadius(16).margin({ top: 6 })
                }
              }.width('100%').padding({ top: 6, bottom: 20 }).alignItems(HorizontalAlign.Center)

              // 2. Group 1: Name, Chat Model, Message Reactions (with 28vp icon badges)
              Column() {
                Row({ space: 12 }) {
                  this.iconBadge({ symbol: $r('sys.symbol.pencil_line'), bg: this.colors.surface, tint: this.colors.secondary })
                  Text(this.label('名称', 'Name')).fontSize(15).fontColor(this.colors.foreground)
                  TextInput({ text: this.assistantName, placeholder: this.label('助手名称', 'Assistant name') })
                    .maxLength(60).id('assistant-setting-name').layoutWeight(1).height(44)
                    .fontSize(15).fontColor(this.colors.secondary).backgroundColor(Color.Transparent)
                    .textAlign(TextAlign.End)
                    .onChange((text: string): void => { this.assistantName = text; this.scheduleNameSave(); })
                    .onSubmit((): void => { void this.save(); })
                }.width('100%').constraintSize({ minHeight: 50 }).padding({ left: 14, right: 14 })

                this.rowDivider(54)

                if (this.chatOptions.loading) {
                  Column() { XopcListSkeleton() }.padding({ left: 14, right: 14, top: 6, bottom: 6 })
                } else {
                  Row({ space: 12 }) {
                    this.iconBadge({ symbol: $r('sys.symbol.wand_and_stars'), bg: this.colors.accentSoft, tint: this.colors.accent })
                    Text(this.label('对话模型', 'Chat model')).fontSize(15).fontColor(this.colors.foreground).layoutWeight(1)
                    Text(this.chatOptions.modelId ? this.chatOptions.modelName(appSettings.effectiveLanguage()) : '')
                      .fontSize(14).fontColor(this.colors.secondary).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                      .constraintSize({ maxWidth: 150 })
                    SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.colors.secondary])
                  }.width('100%').constraintSize({ minHeight: 50 }).padding({ left: 14, right: 14 })
                    .id('assistant-setting-model').enabled(!this.chatOptions.saving)
                    .onClick((): void => { this.subPage = 'model'; })
                }

                if (this.model.record?.messageReactionsAvailable === true) {
                  this.rowDivider(54)
                  Row({ space: 12 }) {
                    this.iconBadge({ symbol: $r('sys.symbol.lightbulb'), bg: this.colors.surface, tint: this.colors.secondary })
                    Text(this.label('消息表情', 'Message reactions')).fontSize(15).fontColor(this.colors.foreground).layoutWeight(1)
                    Toggle({ type: ToggleType.Switch, isOn: this.messageReactionsEnabled })
                      .id('assistant-setting-message-reactions')
                      .enabled(!this.model.saving).accessibilityText(this.label('消息表情', 'Message reactions'))
                      .onChange((enabled: boolean): void => { this.messageReactionsEnabled = enabled; void this.save(); })
                  }.width('100%').constraintSize({ minHeight: 50 }).padding({ left: 14, right: 14 })
                }
              }.width('100%').backgroundColor(this.colors.panel).borderRadius(16).clip(true)

              // 3. Group 2: Voice calls (clean single-line rows opening sub-pages)
              Text(this.label('语音通话', 'Voice calls'))
                .fontSize(12).fontColor(this.colors.secondary).width('100%')
                .padding({ left: 14, top: 18, bottom: 6 })
              Column() {
                if (this.model.voiceError && !this.model.bosonSettings) {
                  Row({ space: 10 }) {
                    this.iconBadge({ symbol: $r('sys.symbol.exclamationmark_circle'), bg: this.colors.dangerSoft, tint: this.colors.danger })
                    Text(this.label('无法读取自然语音模型。', 'Could not load natural voice models.'))
                      .fontSize(14).fontColor(this.colors.foreground).layoutWeight(1)
                    Button(this.label('重试', 'Retry'))
                      .height(30).fontSize(13).fontWeight(FontWeight.Medium)
                      .fontColor(this.colors.accent).backgroundColor(this.colors.accentSoft)
                      .borderRadius(15).padding({ left: 12, right: 12 })
                      .onClick((): void => { void this.model.reloadVoiceSettings(); })
                  }.width('100%').constraintSize({ minHeight: 52 }).padding({ left: 14, right: 14, top: 8, bottom: 8 })
                } else {
                  Row({ space: 12 }) {
                    this.iconBadge({ symbol: $r('sys.symbol.waveform'), bg: this.colors.successSoft, tint: this.colors.success })
                    Text(this.label('通话模型', 'Call model')).fontSize(15).fontColor(this.colors.foreground).layoutWeight(1)
                    Text(this.selectedCallModelLabel())
                      .fontSize(14).fontColor(this.colors.secondary).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                      .constraintSize({ maxWidth: 150 })
                    SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.colors.secondary])
                  }.width('100%').constraintSize({ minHeight: 50 }).padding({ left: 14, right: 14 })
                    .id('assistant-setting-call-model')
                    .enabled(!!this.model.record && !!this.model.bosonSettings && !this.model.saving)
                    .onClick((): void => { this.subPage = 'callModel'; })

                  if (this.isHiggsEffective()) {
                    this.rowDivider(54)
                    Row({ space: 12 }) {
                      this.iconBadge({ symbol: $r('sys.symbol.speaker_wave_2'), bg: this.colors.surface, tint: this.colors.secondary })
                      Text(this.label('声音', 'Voice')).fontSize(15).fontColor(this.colors.foreground).layoutWeight(1)
                      Text(this.selectedVoiceLabel())
                        .fontSize(14).fontColor(this.colors.secondary).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                        .constraintSize({ maxWidth: 150 })
                      SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.colors.secondary])
                    }.width('100%').constraintSize({ minHeight: 50 }).padding({ left: 14, right: 14 })
                      .id('assistant-setting-voice')
                      .enabled(!!this.model.record && !!this.model.bosonSettings && !this.model.saving)
                      .onClick((): void => { this.subPage = 'voice'; })
                  }
                }
              }.width('100%').backgroundColor(this.colors.panel).borderRadius(16).clip(true)

              if (this.selectedModelConversationOnly()) {
                Text(this.label('此模型仅支持语音交流，不能交办任务。', 'This model supports conversation only and cannot delegate tasks.'))
                  .fontSize(12).fontColor(this.colors.warningForeground).width('100%')
                  .padding({ left: 14, right: 14, top: 6 })
              }

              // 4. Group 3: Preferences & memory (Proactivity, Memory, Approval)
              Text(this.label('偏好与记忆', 'Preferences & memory'))
                .fontSize(12).fontColor(this.colors.secondary).width('100%')
                .padding({ left: 14, top: 18, bottom: 6 })
              Column() {
                Row({ space: 12 }) {
                  this.iconBadge({ symbol: $r('sys.symbol.bell'), bg: this.colors.accentSoft, tint: this.colors.accent })
                  Text(this.label('主动跟进', 'Proactive follow-up')).fontSize(15).fontColor(this.colors.foreground).layoutWeight(1)
                  if (this.proactivityModeLabel()) {
                    Text(this.proactivityModeLabel()).fontSize(14).fontColor(this.colors.secondary)
                  }
                  SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.colors.secondary])
                }.width('100%').constraintSize({ minHeight: 50 }).padding({ left: 14, right: 14 })
                  .id('assistant-setting-proactivity')
                  .onClick((): void => {
                    this.subPage = 'proactivity';
                    if (!this.model.proactivity && !this.model.proactivityLoading) {
                      void this.model.loadProactivity();
                    }
                  })

                if (this.memoryAvailable) {
                  this.rowDivider(54)
                  Row({ space: 12 }) {
                    this.iconBadge({ symbol: $r('sys.symbol.eye'), bg: this.colors.accentSoft, tint: this.colors.accent })
                    Text(this.label('记忆与隐私', 'Memory & privacy')).fontSize(15).fontColor(this.colors.foreground).layoutWeight(1)
                    SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.colors.secondary])
                  }.width('100%').constraintSize({ minHeight: 50 }).padding({ left: 14, right: 14 })
                    .id('assistant-setting-memory')
                    .onClick((): void => { this.onOpenMemory(); })
                }

                this.rowDivider(54)
                Row({ space: 12 }) {
                  this.iconBadge({ symbol: $r('sys.symbol.checkmark_shield_fill'), bg: this.colors.warningFill, tint: this.colors.warningForeground })
                  Text(this.label('操作审批', 'Approval mode')).fontSize(15).fontColor(this.colors.foreground).layoutWeight(1)
                  if (this.approvalTierLabel()) {
                    Text(this.approvalTierLabel()).fontSize(14).fontColor(this.colors.secondary)
                  }
                  SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([this.colors.secondary])
                }.width('100%').constraintSize({ minHeight: 50 }).padding({ left: 14, right: 14 })
                  .id('assistant-setting-approval')
                  .onClick((): void => {
                    this.subPage = 'approval';
                    if (!this.model.approvalPolicy && !this.model.approvalLoading) {
                      void this.model.loadApprovalPolicy();
                    }
                  })
              }.width('100%').backgroundColor(this.colors.panel).borderRadius(16).clip(true)

              // 5. Save error inline row
              if (this.model.error) {
                Row({ space: 10 }) {
                  this.iconBadge({ symbol: $r('sys.symbol.exclamationmark_circle'), bg: this.colors.dangerSoft, tint: this.colors.danger })
                  Text(this.model.error.includes('CONFLICT') || this.model.error.includes('HTTP_409')
                    ? this.label('设置已在其他地方修改，请重新打开设置查看最新值。',
                      'Settings changed elsewhere. Reopen settings to review the latest values.')
                    : userErrorMessage(this.model.error, 'save'))
                    .fontSize(13).fontColor(this.colors.danger).layoutWeight(1)
                  Button(this.label('重试', 'Retry'))
                    .height(30).fontSize(13).fontColor(this.colors.accent)
                    .backgroundColor(this.colors.accentSoft).borderRadius(15)
                    .onClick((): void => { void this.save(); })
                }.width('100%').padding({ left: 14, right: 14, top: 10, bottom: 10 })
                  .backgroundColor(this.colors.panel).borderRadius(16).margin({ top: 14 })
              }

              // 6. Destructive action: Start fresh conversation
              if (this.model.record?.state === 'ready') {
                Button(this.label('开启新对话', 'Start fresh conversation'))
                  .id('assistant-setting-reset')
                  .width('100%').height(48).fontSize(15).fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.danger).backgroundColor(this.colors.panel)
                  .borderRadius(16).margin({ top: 18 })
                  .enabled(!this.model.saving && !this.model.resetting)
                  .onClick((): void => { void this.confirmResetConversation(); })
              }
            }.width('100%').padding({ left: 16, right: 16, bottom: 32 }).enabled(!this.model.saving && !this.uploading && !this.model.resetting)
          }.id('assistant-settings-scroll').layoutWeight(1).width('100%').align(Alignment.Top).scrollBar(BarState.Auto)
        }
      }
    }.id('assistant-profile-sheet').width('100%').height('100%').backgroundColor(this.colors.surface)
      .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
  }
}
