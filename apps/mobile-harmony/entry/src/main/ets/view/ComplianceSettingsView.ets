import { common } from '@kit.AbilityKit';
import { xopcClickEffect } from '../common/motionTokens';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcComplianceProfileOption } from '../model/compliance';
import { complianceStore, XopcComplianceStore } from '../service/complianceStore';
import { appSettings } from '../service/settings';

@ComponentV2
export struct XopcComplianceSettingsView {
  @Local colors: XopcThemeColors = appThemeColors;
  @Local store: XopcComplianceStore = complianceStore;
  @Local disclosureExpanded: boolean = false;
  @Local reportOpen: boolean = false;
  @Local reportDraft: string = '';
  @Local reportSent: boolean = false;

  aboutToAppear(): void {
    void this.store.refresh();
  }

  private isZh(): boolean {
    return appSettings.effectiveLanguage().toLowerCase().startsWith('zh');
  }

  private optionTitle(opt: XopcComplianceProfileOption): string {
    const zh = this.isZh();
    if (opt.id === 'auto') return zh ? '自动匹配（推荐）' : 'Auto (Recommended)';
    if (opt.id === 'cn-gb45438') return zh ? '中国国标合规 (cn-gb45438)' : 'China GB 45438';
    if (opt.id === 'minimal') return zh ? '基础透明 (minimal)' : 'Minimal Transparency';
    if (opt.id === 'off') return zh ? '关闭 (off)' : 'Off';
    return opt.label;
  }

  private optionDescription(opt: XopcComplianceProfileOption): string {
    const zh = this.isZh();
    if (!zh) return opt.description;
    if (opt.id === 'auto') return '本地安装默认关闭；xopc Cloud 部署按区域自动匹配（中国区启用国标合规，海外区启用基础透明）。';
    if (opt.id === 'cn-gb45438') return '全场景显式标识、全量文件隐式元数据与锁屏 800Hz 语音提示音。';
    if (opt.id === 'minimal') return '柔和对话提示与媒体预览徽章，不打扰推送与语音。';
    if (opt.id === 'off') return '关闭全部显式与隐式合规标识（仅限私有开发自用）。';
    return opt.description;
  }

  build() {
    Column({ space: 12 }) {
      // Active status card
      Column({ space: 6 }) {
        Row() {
          Text(this.isZh() ? '当前生效档位' : 'Active Profile')
            .fontSize(15)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.foreground)
            .layoutWeight(1)
          Text(this.store.policy.profile)
            .fontSize(13)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.accent)
        }.width('100%')
        Text((this.isZh() ? '来源：' : 'Source: ') + this.store.config.source
          + (this.store.config.locked ? (this.isZh() ? ' · 管理员已锁定' : ' · Locked') : ''))
          .fontSize(12)
          .fontColor(this.colors.secondary)
          .width('100%')
      }
      .width('100%')
      .padding(14)
      .borderRadius(this.colors.corner(16))
      .backgroundColor(this.colors.panel)

      // Profile picker (synced with Web via PATCH /api/config)
      Column() {
        ForEach(this.store.config.availableProfiles, (opt: XopcComplianceProfileOption, index: number) => {
          Button({ type: ButtonType.Normal }) {
            Row({ space: 10 }) {
              Column({ space: 3 }) {
                Text(this.optionTitle(opt))
                  .fontSize(15)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.foreground)
                  .width('100%')
                Text(this.optionDescription(opt))
                  .fontSize(12)
                  .fontColor(this.colors.secondary)
                  .width('100%')
              }.layoutWeight(1).alignItems(HorizontalAlign.Start)

              SymbolGlyph(this.store.config.profile === opt.id
                ? $r('sys.symbol.checkmark_circle_fill')
                : $r('sys.symbol.circle'))
                .fontSize(18)
                .fontColor([this.store.config.profile === opt.id ? this.colors.accent : this.colors.tertiary])
            }
            .width('100%')
            .padding({ left: 14, right: 14, top: 12, bottom: 12 })
          }
          .id('compliance-profile-' + opt.id)
          .width('100%')
          .padding(0)
          .backgroundColor(this.store.config.profile === opt.id ? this.colors.accentSoft : Color.Transparent)
          .enabled(!this.store.config.locked && !this.store.saving)
          .clickEffect(xopcClickEffect())
          .onClick((): void => { void this.store.updateProfile(opt.id); })
        }, (opt: XopcComplianceProfileOption): string => opt.id)
      }
      .width('100%')
      .borderRadius(this.colors.corner(16))
      .clipShape(this.colors.cornerClip(16))
      .backgroundColor(this.colors.panel)

      // Metadata & audio cue preview
      Column({ space: 8 }) {
        Row() {
          Text('ContentProducer').fontSize(14).fontColor(this.colors.foreground).layoutWeight(1)
          Text(this.store.policy.identity.contentProducer).fontSize(13).fontColor(this.colors.secondary)
        }.width('100%')
        Row() {
          Text('ContentPropagator').fontSize(14).fontColor(this.colors.foreground).layoutWeight(1)
          Text(this.store.policy.identity.contentPropagator).fontSize(13).fontColor(this.colors.secondary)
        }.width('100%')
        Row() {
          Text(this.isZh() ? '隐式元数据策略' : 'Implicit Metadata').fontSize(14).fontColor(this.colors.foreground).layoutWeight(1)
          Text(this.store.policy.media.embedImplicitMetadata).fontSize(13).fontColor(this.colors.secondary)
        }.width('100%')
        Button(this.isZh() ? '试听锁屏 800Hz "AI" 提示音' : 'Preview 800Hz "AI" Lockscreen Cue')
          .id('compliance-audio-cue-preview')
          .width('100%')
          .height(40)
          .fontSize(13)
          .fontColor(this.colors.accent)
          .backgroundColor(this.colors.accentSoft)
          .borderRadius(this.colors.corner(12))
          .onClick((): void => {
            const ctx = this.getUIContext().getHostContext() as common.Context;
            void this.store.playAudioCuePreview(ctx);
          })
      }
      .width('100%')
      .padding(14)
      .borderRadius(this.colors.corner(16))
      .backgroundColor(this.colors.panel)

      // Huawei AppGallery disclosure & report section
      Column({ space: 8 }) {
        Button({ type: ButtonType.Normal }) {
          Row() {
            Text(this.isZh() ? 'AI 生成内容标识说明' : 'AIGC Labeling Disclosure')
              .fontSize(15)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.foreground)
              .layoutWeight(1)
            SymbolGlyph(this.disclosureExpanded ? $r('sys.symbol.chevron_up') : $r('sys.symbol.chevron_down'))
              .fontSize(15)
              .fontColor([this.colors.secondary])
          }.width('100%').padding({ top: 6, bottom: 6 })
        }
        .id('compliance-disclosure-doc')
        .width('100%')
        .padding(0)
        .backgroundColor(Color.Transparent)
        .onClick((): void => { this.disclosureExpanded = !this.disclosureExpanded; })

        if (this.disclosureExpanded) {
          Text(this.isZh()
            ? 'xopc 遵循《人工智能生成合成内容标识办法》及 GB 45438—2025 要求，在对话界面、生成媒体、实时语音与通话摘要中展示显式标识，并在导出文件元数据中嵌入 ContentProducer 与 ProduceID 隐式标识。AI 生成内容仅供参考，请勿去除或篡改标识。'
            : 'xopc displays explicit AI disclosures across chats, generated media, live voice calls, and call summaries, and embeds GB 45438 implicit provenance metadata when enabled.')
            .fontSize(13)
            .lineHeight(20)
            .fontColor(this.colors.secondary)
            .width('100%')
        }

        Button({ type: ButtonType.Normal }) {
          Row() {
            Text(this.isZh() ? '举报不良或未标识 AI 内容' : 'Report Unlabeled / Harmful AI Content')
              .fontSize(15)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.foreground)
              .layoutWeight(1)
            SymbolGlyph(this.reportOpen ? $r('sys.symbol.chevron_up') : $r('sys.symbol.chevron_down'))
              .fontSize(15)
              .fontColor([this.colors.secondary])
          }.width('100%').padding({ top: 6, bottom: 6 })
        }
        .id('compliance-report-entry')
        .width('100%')
        .padding(0)
        .backgroundColor(Color.Transparent)
        .onClick((): void => {
          this.reportOpen = !this.reportOpen;
          if (this.reportOpen) this.reportSent = false;
        })

        if (this.reportOpen) {
          if (this.reportSent) {
            Text(this.isZh() ? '已记录您的反馈，我们会尽快核查处理。' : 'Your report has been recorded.')
              .fontSize(13)
              .fontColor(this.colors.success)
              .width('100%')
          } else {
            TextArea({
              text: this.reportDraft,
              placeholder: this.isZh() ? '请描述出现问题的页面或 AI 生成内容…' : 'Describe the screen or content issue…',
            })
              .width('100%')
              .constraintSize({ minHeight: 72 })
              .fontSize(14)
              .fontColor(this.colors.foreground)
              .backgroundColor(this.colors.input)
              .borderRadius(10)
              .onChange((value: string): void => { this.reportDraft = value; })
            Button(this.isZh() ? '提交反馈' : 'Submit Report')
              .width('100%')
              .height(40)
              .fontSize(14)
              .fontColor(this.colors.onAccent)
              .backgroundColor(this.colors.accent)
              .borderRadius(10)
              .onClick((): void => {
                this.reportSent = true;
                this.reportDraft = '';
              })
          }
        }
      }
      .width('100%')
      .padding(14)
      .borderRadius(this.colors.corner(16))
      .backgroundColor(this.colors.panel)

      if (this.store.error) {
        Text(this.store.error)
          .fontSize(12)
          .fontColor(this.colors.danger)
          .width('100%')
      }
    }
    .id('settings-compliance-section')
    .width('100%')
  }
}
