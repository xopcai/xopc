import { common } from '@kit.AbilityKit';
import { xopcSheetOptions } from '../common/dialogActions';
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
import { XopcHubRow, XopcListSkeleton, XopcSheetHeader } from './MobileComponents';
import { XopcChatOptionsViewModel } from '../viewmodel/chatOptionsViewModel';
import { XopcChatOptions } from './ChatOptions';
import { XopcConversationShare } from './ConversationShare';

interface XopcAssistantSettingChoice {
  heading: string;
  options: SelectOption[];
  selectedIndex: number;
  controlId: string;
  available: boolean;
  onSelect: (index: number) => void;
}

@ComponentV2
export struct XopcAssistantSettings {
  @Param chatOptions: XopcChatOptionsViewModel = new XopcChatOptionsViewModel();
  @Event onReloadModels: () => void = (): void => {};
  @Param record: XopcAssistantRecord | null = null;
  @Event onSaved: (record: XopcAssistantRecord) => void = (_record: XopcAssistantRecord): void => {};
  @Param canShare: boolean = false;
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
  @Local modelPickerOpen: boolean = false;
  @Local shareOpen: boolean = false;
  private nameSaveTimer: number = -1;

  private label(zh: string, en: string): string { return appSettings.effectiveLanguage().startsWith('zh') ? zh : en; }
  aboutToAppear(): void { void this.reload(); this.onReloadModels(); }
  aboutToDisappear(): void { clearTimeout(this.nameSaveTimer); this.model.dispose(); }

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
    }
  }

  private async close(): Promise<void> {
    if (this.model.saving || this.uploading) return;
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
      this.appearance = 'custom';
      await this.save();
    } catch (error) { this.model.error = (error as Error).message; }
    finally { this.uploading = false; }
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

  private callModelOptions(): SelectOption[] {
    const settings = this.model.bosonSettings;
    const defaultModel = this.defaultNaturalModel();
    const defaultName = defaultModel === XOPC_HIGGS_REALTIME_REF
      ? 'Higgs Realtime'
      : (settings?.legacyModelLabel ?? defaultModel);
    const followLabel = defaultName
      ? this.label('跟随系统', 'Follow system') + ' · ' + defaultName
      : this.label('跟随系统', 'Follow system');
    const models = this.naturalModels();
    return this.callModelValues().map((id: string): SelectOption => {
      if (!id) return { value: followLabel };
      if (id === XOPC_HIGGS_REALTIME_REF) return { value: 'Higgs Realtime' };
      const match = models.find((item: XopcNaturalVoiceModelOption): boolean => item.id === id);
      if (match) {
        return {
          value: match.tools === false
            ? match.name + this.label(' · 仅对话', ' · Conversation only')
            : match.name,
        };
      }
      return { value: id + ' · ' + this.label('不可用', 'Unavailable') };
    });
  }

  private selectedModelConversationOnly(): boolean {
    const effective = this.effectiveNaturalModel();
    if (!effective || effective === XOPC_HIGGS_REALTIME_REF) return false;
    const match = this.naturalModels().find((item: XopcNaturalVoiceModelOption): boolean => item.id === effective);
    return match?.tools === false;
  }

  private higgsVoiceValues(): string[] {
    const values: string[] = [''];
    for (const id of XOPC_HIGGS_REALTIME_VOICES) values.push(id);
    return values;
  }

  private higgsVoiceLabel(voice: string): string {
    if (voice === 'default') return this.label('模型默认', 'Model default');
    return voice;
  }

  private higgsVoiceOptions(): SelectOption[] {
    const systemVoice = this.model.bosonSettings?.voice ?? 'default';
    const followLabel = this.label('跟随系统音色', 'Follow system voice') + ' · ' + this.higgsVoiceLabel(systemVoice);
    return this.higgsVoiceValues().map((id: string): SelectOption => {
      if (!id) return { value: followLabel };
      return { value: this.higgsVoiceLabel(id) };
    });
  }

  @Builder
  settingChoice($$: XopcAssistantSettingChoice) {
    Row({ space: 12 }) {
      Text($$.heading).fontSize(14).fontColor(this.colors.foreground).layoutWeight(1)
      Select($$.options).selected($$.selectedIndex)
        .value($$.options[$$.selectedIndex]?.value ?? $$.options[0]?.value ?? '')
        .id($$.controlId).width('58%').height(44).font({ size: 14 })
        .fontColor(this.colors.foreground).backgroundColor(this.colors.input)
        .optionFontColor(this.colors.foreground).optionBgColor(this.colors.panel)
        .selectedOptionFontColor(this.colors.accent).selectedOptionBgColor(this.colors.accentSoft)
        .enabled($$.available).onSelect((index: number): void => { $$.onSelect(index); })
    }.width('100%').constraintSize({ minHeight: 48 })
  }

  @Builder
  shareSheet() {
    XopcConversationShare({ conversationId: this.record?.conversationId ?? '',
      onClose: (): void => { this.shareOpen = false; } })
  }

  build() {
    Column() {
      if (this.modelPickerOpen) {
        XopcChatOptions({ model: this.chatOptions, mode: 'model',
          rememberModel: false,
          onClose: (): void => { this.modelPickerOpen = false; },
          onRetry: (): void => { this.onReloadModels(); } })
      } else {
        XopcSheetHeader({
          heading: this.label('助手设置', 'Assistant settings'),
          closeId: 'assistant-setting-close',
          closeEnabled: !this.model.saving && !this.uploading,
          onClose: (): void => { void this.close(); },
        })
        if (this.model.loading) { XopcListSkeleton() }
        else {
          Scroll() {
            Column({ space: 12 }) {
              Button({ type: ButtonType.Circle }) {
                if (this.avatarPreview && this.appearance === 'custom') {
                  Image(this.avatarPreview).width(72).height(72).borderRadius(36).objectFit(ImageFit.Cover)
                } else {
                  XopcAssistantAvatar({ agentId: this.record?.agentId ?? '', appearance: this.appearance, extent: 72, revision: this.model.record?.revision ?? 0 })
                }
              }.id('assistant-setting-avatar').width(72).height(72).backgroundColor(Color.Transparent)
                .accessibilityText(this.label('上传头像', 'Upload avatar')).enabled(!this.uploading)
                .onClick((): void => { void this.uploadAvatar(); })
              Text(this.label('助手名称', 'Assistant name')).fontSize(13).fontColor(this.colors.secondary).width('100%')
              TextInput({ text: this.assistantName, placeholder: this.label('助手名称', 'Assistant name') }).maxLength(60)
                .id('assistant-setting-name').width('100%').height(44).fontSize(15).fontColor(this.colors.foreground).backgroundColor(this.colors.input)
                .onChange((text: string): void => { this.assistantName = text; this.scheduleNameSave(); })
                .onSubmit((): void => { void this.save(); })
              if (this.canShare) {
                XopcHubRow({ heading: $r('app.string.share_session_title'), compact: true,
                  symbol: $r('sys.symbol.link'), onOpen: (): void => {
                    if (!this.model.saving && !this.uploading) {
                      void this.save().then((): void => { if (!this.model.error) this.shareOpen = true; });
                    }
                  } }).enabled(!this.model.saving && !this.uploading)
              }
              if (this.chatOptions.loading) {
                XopcListSkeleton()
              } else {
                XopcHubRow({ heading: $r('app.string.chat_model'),
                  trailingValue: this.chatOptions.modelId ? this.chatOptions.modelName(appSettings.effectiveLanguage()) : '',
                  compact: true, onOpen: (): void => { this.modelPickerOpen = true; } })
                  .id('assistant-setting-model').enabled(!this.chatOptions.saving)
              }
              if (this.model.record?.messageReactionsAvailable === true) {
                Row() {
                  Text(this.label('消息表情', 'Message reactions')).fontSize(14).fontColor(this.colors.foreground).layoutWeight(1)
                  Toggle({ type: ToggleType.Switch, isOn: this.messageReactionsEnabled }).id('assistant-setting-message-reactions')
                    .enabled(!this.model.saving).accessibilityText(this.label('消息表情', 'Message reactions'))
                    .onChange((enabled: boolean): void => { this.messageReactionsEnabled = enabled; void this.save(); })
                }.width('100%')
              }
              Text(this.label('语音通话', 'Voice calls')).fontSize(13).fontColor(this.colors.secondary).width('100%')
              this.settingChoice({
                heading: this.label('通话模型', 'Call model'),
                options: this.callModelOptions(),
                selectedIndex: Math.max(0, this.callModelValues().indexOf(this.naturalModel)),
                controlId: 'assistant-setting-call-model',
                available: !!this.model.record && !!this.model.bosonSettings,
                onSelect: (index: number): void => {
                  this.naturalModel = this.callModelValues()[index] ?? '';
                  void this.save();
                },
              })
              if (this.selectedModelConversationOnly()) {
                Text(this.label('此模型仅支持语音交流，不能交办任务。', 'This model supports conversation only and cannot delegate tasks.'))
                  .fontSize(12).fontColor(this.colors.secondary).width('100%')
              }
              if (this.isHiggsEffective()) {
                this.settingChoice({
                  heading: this.label('声音', 'Voice'),
                  options: this.higgsVoiceOptions(),
                  selectedIndex: Math.max(0, this.higgsVoiceValues().indexOf(this.higgsVoice)),
                  controlId: 'assistant-setting-voice',
                  available: !!this.model.record && !!this.model.bosonSettings,
                  onSelect: (index: number): void => {
                    this.higgsVoice = this.higgsVoiceValues()[index] ?? '';
                    void this.save();
                  },
                })
              }
              if (this.model.voiceError) {
                Text(this.label('无法读取自然语音模型。', 'Could not load natural voice models.'))
                  .fontSize(13).fontColor(this.colors.danger).width('100%')
              }
              if (this.model.error) {
                Text(this.model.error.includes('CONFLICT') || this.model.error.includes('HTTP_409')
                  ? this.label('设置已在其他地方修改，请重新打开设置查看最新值。',
                    'Settings changed elsewhere. Reopen settings to review the latest values.')
                  : userErrorMessage(this.model.error, 'save'))
                  .fontSize(13).fontColor(this.colors.danger).width('100%')
                Button(this.label('重试', 'Retry')).fontColor(this.colors.accent).backgroundColor(Color.Transparent)
                  .onClick((): void => { void this.save(); })
              } else if (this.model.saving) {
                Text(this.label('正在保存…', 'Saving…')).fontSize(13).fontColor(this.colors.secondary).width('100%')
              }
            }.width('100%').padding(20).enabled(!this.model.saving && !this.uploading)
          }.id('assistant-settings-scroll').layoutWeight(1).width('100%').align(Alignment.Top).scrollBar(BarState.Auto)
        }
      }
    }.id('assistant-profile-sheet').width('100%').height('100%').backgroundColor(this.colors.panel)
      .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
      .bindSheet($$this.shareOpen, this.shareSheet, xopcSheetOptions('immersive', { backgroundColor: this.colors.panel }))
  }
}
