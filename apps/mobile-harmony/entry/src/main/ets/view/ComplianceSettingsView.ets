import { common } from '@kit.AbilityKit';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { complianceStore, XopcComplianceStore } from '../service/complianceStore';
import { appSettings } from '../service/settings';

@ComponentV2
export struct XopcComplianceSettingsView {
  @Local colors: XopcThemeColors = appThemeColors;
  @Local store: XopcComplianceStore = complianceStore;
  @Local metadataExpanded: boolean = false;
  @Local disclosureExpanded: boolean = false;
  @Local reportOpen: boolean = false;
  @Local reportCategory: string = 'unlabeled';
  @Local reportDraft: string = '';
  @Local reportSent: boolean = false;

  aboutToAppear(): void {
    void this.store.refresh();
  }

  private isZh(): boolean {
    return appSettings.effectiveLanguage().toLowerCase().startsWith('zh');
  }

  private effectiveTitle(): string {
    const zh = this.isZh();
    const id = this.store.policy.profile;
    if (id === 'cn-gb45438') return zh ? '中国国标合规' : 'China GB 45438';
    if (id === 'minimal') return zh ? '基础透明' : 'Minimal';
    if (id === 'off') return zh ? '已关闭' : 'Off';
    return id;
  }

  private statusBadgeLabel(): string {
    const zh = this.isZh();
    if (this.store.config.locked) return zh ? '已锁定' : 'Locked';
    if (this.store.config.source === 'platform_region') return zh ? '云端区域匹配' : 'Cloud Region';
    if (this.store.config.source === 'env') return zh ? '环境变量' : 'Env Override';
    if (this.store.policy.profile === 'cn-gb45438') return zh ? 'GB 45438 全量' : 'Full GB 45438';
    if (this.store.policy.profile === 'minimal') return zh ? '轻量提示' : 'Subtle';
    if (this.store.config.profile === 'off') return zh ? '私有开发' : 'Local Dev';
    return zh ? '本地默认' : 'Local Default';
  }

  private statusBadgeBg(): ResourceColor {
    if (this.store.config.locked || this.store.policy.profile === 'cn-gb45438') return this.colors.accentSoft;
    if (this.store.policy.profile === 'minimal') return this.colors.successSoft;
    if (this.store.policy.profile === 'off' && this.store.config.profile === 'off') return this.colors.attentionFill;
    return this.colors.input;
  }

  private statusBadgeFg(): ResourceColor {
    if (this.store.config.locked || this.store.policy.profile === 'cn-gb45438') return this.colors.accent;
    if (this.store.policy.profile === 'minimal') return this.colors.success;
    if (this.store.policy.profile === 'off' && this.store.config.profile === 'off') return this.colors.attentionForeground;
    return this.colors.secondary;
  }

  private effectiveSummary(): string {
    const zh = this.isZh();
    if (this.store.config.locked) {
      return zh
        ? `合规策略已由部署环境强制锁定，当前按「${this.effectiveTitle()}」执行。`
        : `Locked by deployment environment under ${this.effectiveTitle()}.`;
    }
    if (this.store.policy.profile === 'cn-gb45438') {
      return zh
        ? '全场景展示显式 AI 标识，导出文件嵌入隐式元数据并启用锁屏语音提示。'
        : 'Explicit AI labels across all surfaces, full implicit metadata, and lockscreen audio cue.';
    }
    if (this.store.policy.profile === 'minimal') {
      return zh
        ? '保留柔和对话提示与媒体预览徽章，不打扰推送通知与语音通话。'
        : 'Subtle chat notice and media preview badges without interrupting push or voice.';
    }
    if (this.store.config.profile === 'auto') {
      return zh
        ? '已选择「自动匹配」，本地安装默认关闭显式与隐式标识。'
        : 'Auto profile selected; local installations keep compliance labels off by default.';
    }
    return zh
      ? '已手动关闭全部显式与隐式合规标识，仅建议用于私有开发调试。'
      : 'All explicit and implicit compliance labels are disabled for private local development.';
  }

  private chatNoticeValue(): string {
    const zh = this.isZh();
    const mode = this.store.policy.chat.persistentNotice;
    if (mode === 'prominent') return zh ? '常驻显式' : 'Prominent';
    if (mode === 'subtle') return zh ? '柔和提示' : 'Subtle';
    return zh ? '关闭' : 'Off';
  }

  private mediaLabelValue(): string {
    const zh = this.isZh();
    const media = this.store.policy.media;
    if (media.explicitPreviewBadge && media.explicitDownloadWatermark) return zh ? '预览 + 水印' : 'Badge + Mark';
    if (media.explicitPreviewBadge) return zh ? '预览徽章' : 'Preview Badge';
    return zh ? '关闭' : 'Off';
  }

  private implicitMetaValue(): string {
    const zh = this.isZh();
    const mode = this.store.policy.media.embedImplicitMetadata;
    if (mode === 'all' || mode === 'full') return zh ? '全量嵌入' : 'Full Embed';
    if (mode === 'cloud-only') return zh ? '云端嵌入' : 'Cloud Only';
    if (mode === 'generated' || mode === 'upstream-only') return zh ? '保留上游' : 'Preserve';
    return zh ? '关闭' : 'Off';
  }

  @Builder
  private capabilityTile(label: string, value: string, enabled: boolean) {
    Row({ space: 8 }) {
      Row()
        .width(7)
        .height(7)
        .borderRadius(99)
        .backgroundColor(enabled ? this.colors.accent : this.colors.tertiary)
      Column({ space: 2 }) {
        Text(label)
          .fontSize(11)
          .fontColor(this.colors.secondary)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        Text(value)
          .fontSize(12)
          .fontWeight(FontWeight.Medium)
          .fontColor(enabled ? this.colors.foreground : this.colors.secondary)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }.alignItems(HorizontalAlign.Start).layoutWeight(1)
    }
    .layoutWeight(1)
    .padding({ left: 10, right: 10, top: 9, bottom: 9 })
    .borderRadius(this.colors.corner(11))
    .backgroundColor(this.colors.input)
  }

  build() {
    Column({ space: 10 }) {
      // 1. Effective Policy Hero Card
      Column({ space: 10 }) {
        Column({ space: 4 }) {
          Text(this.isZh() ? '当前生效策略' : 'Effective Policy')
            .fontSize(11)
            .fontColor(this.colors.secondary)
          Row({ space: 8 }) {
            Text(this.effectiveTitle())
              .fontSize(18)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.foreground)
            Text(this.statusBadgeLabel())
              .fontSize(11)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.statusBadgeFg())
              .padding({ left: 8, right: 8, top: 2, bottom: 2 })
              .borderRadius(99)
              .backgroundColor(this.statusBadgeBg())
          }
        }.width('100%').alignItems(HorizontalAlign.Start)

        Text(this.effectiveSummary())
          .fontSize(12.5)
          .lineHeight(18)
          .fontColor(this.colors.secondary)
          .width('100%')

        // 2x2 Capability Matrix
        Column({ space: 8 }) {
          Row({ space: 8 }) {
            this.capabilityTile(
              this.isZh() ? '对话底部提示' : 'Chat Notice',
              this.chatNoticeValue(),
              this.store.policy.chat.persistentNotice !== 'off',
            )
            this.capabilityTile(
              this.isZh() ? '媒体预览徽章' : 'Media Labels',
              this.mediaLabelValue(),
              this.store.policy.media.explicitPreviewBadge || this.store.policy.media.explicitDownloadWatermark,
            )
          }.width('100%')
          Row({ space: 8 }) {
            this.capabilityTile(
              this.isZh() ? '隐式元数据' : 'Implicit Meta',
              this.implicitMetaValue(),
              this.store.policy.media.embedImplicitMetadata !== 'off',
            )
            this.capabilityTile(
              this.isZh() ? '锁屏语音提示' : 'Lockscreen Cue',
              this.store.policy.voice.audioOnlyCue !== 'off'
                ? (this.isZh() ? '800Hz 播报' : '800Hz Morse')
                : (this.isZh() ? '关闭' : 'Off'),
              this.store.policy.voice.audioOnlyCue !== 'off',
            )
          }.width('100%')
        }.width('100%')

        Text(this.isZh()
          ? '合规策略由服务端统一管理，如需调整请前往 Web 控制台或 Gateway 配置。'
          : 'Compliance policy is managed by your Gateway. Adjust it in the Web console or server config.')
          .fontSize(11)
          .lineHeight(16)
          .fontColor(this.colors.tertiary)
          .width('100%')
      }
      .width('100%')
      .padding(16)
      .borderRadius(this.colors.corner(16))
      .backgroundColor(this.colors.panel)

      // 2. Audio Cue & Collapsible Technical Metadata
      Row() {
        Text(this.isZh() ? '标识参数与听觉提示' : 'Metadata & Audio Cue')
          .fontSize(12)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.colors.secondary)
      }.width('100%').padding({ left: 6, right: 6, top: 6 })

      Column() {
        Row({ space: 12 }) {
          Column({ space: 5 }) {
            Text(this.isZh() ? '锁屏 800Hz "AI" 提示音' : '800Hz "AI" Lockscreen Cue')
              .fontSize(14.5)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.foreground)
            Row({ space: 8 }) {
              Row({ space: 3 }) {
                Row().width(4).height(4).borderRadius(99).backgroundColor(this.store.playingCue ? this.colors.accent : this.colors.tertiary)
                Row().width(12).height(4).borderRadius(99).backgroundColor(this.store.playingCue ? this.colors.accent : this.colors.tertiary)
                Row().width(3).height(4)
                Row().width(4).height(4).borderRadius(99).backgroundColor(this.store.playingCue ? this.colors.accent : this.colors.tertiary)
                Row().width(4).height(4).borderRadius(99).backgroundColor(this.store.playingCue ? this.colors.accent : this.colors.tertiary)
              }
              .padding({ left: 6, right: 6, top: 4, bottom: 4 })
              .borderRadius(6)
              .backgroundColor(this.colors.input)

              Text(this.store.policy.voice.audioOnlyCue !== 'off'
                ? (this.isZh() ? '锁屏语音时自动播报' : 'Active on lockscreen calls')
                : (this.isZh() ? '当前档位未启用自动播报' : 'Inactive in current profile'))
                .fontSize(11.5)
                .fontColor(this.colors.secondary)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
            }
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)

          Button(this.store.playingCue
            ? (this.isZh() ? '播放中' : 'Playing')
            : (this.isZh() ? '试听' : 'Preview'))
            .id('compliance-audio-cue-preview')
            .height(32)
            .fontSize(12.5)
            .fontColor(this.store.playingCue ? this.colors.accent : this.colors.foreground)
            .backgroundColor(this.store.playingCue ? this.colors.accentSoft : this.colors.input)
            .borderRadius(99)
            .padding({ left: 12, right: 12 })
            .onClick((): void => {
              const ctx = this.getUIContext().getHostContext() as common.Context;
              void this.store.playAudioCuePreview(ctx);
            })
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 13, bottom: 13 })

        Divider().color(this.colors.border).margin({ left: 16, right: 16 })

        Button({ type: ButtonType.Normal }) {
          Row() {
            Column({ space: 2 }) {
              Text(this.isZh() ? 'GB 45438 标识元数据' : 'GB 45438 Provenance Metadata')
                .fontSize(14.5)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.foreground)
              Text(`${this.store.policy.identity.contentProducer} · ${this.isZh() ? '隐式策略' : 'Implicit'} ${this.store.policy.media.embedImplicitMetadata}`)
                .fontSize(11.5)
                .fontColor(this.colors.secondary)
            }.alignItems(HorizontalAlign.Start).layoutWeight(1)
            SymbolGlyph(this.metadataExpanded ? $r('sys.symbol.chevron_up') : $r('sys.symbol.chevron_down'))
              .fontSize(15)
              .fontColor([this.colors.secondary])
          }.width('100%').padding({ left: 16, right: 16, top: 12, bottom: 12 })
        }
        .width('100%')
        .padding(0)
        .backgroundColor(Color.Transparent)
        .onClick((): void => { this.metadataExpanded = !this.metadataExpanded; })

        if (this.metadataExpanded) {
          Column({ space: 8 }) {
            Row() {
              Text('ContentProducer').fontSize(12.5).fontColor(this.colors.secondary).layoutWeight(1)
              Text(this.store.policy.identity.contentProducer).fontSize(12.5).fontColor(this.colors.foreground)
            }.width('100%')
            Row() {
              Text('ContentPropagator').fontSize(12.5).fontColor(this.colors.secondary).layoutWeight(1)
              Text(this.store.policy.identity.contentPropagator).fontSize(12.5).fontColor(this.colors.foreground)
            }.width('100%')
            Row() {
              Text(this.isZh() ? '隐式元数据策略' : 'Implicit Metadata').fontSize(12.5).fontColor(this.colors.secondary).layoutWeight(1)
              Text(this.store.policy.media.embedImplicitMetadata).fontSize(12.5).fontColor(this.colors.foreground)
            }.width('100%')
            Row() {
              Text(this.isZh() ? '策略来源' : 'Resolution Source').fontSize(12.5).fontColor(this.colors.secondary).layoutWeight(1)
              Text(this.store.config.source).fontSize(12.5).fontColor(this.colors.foreground)
            }.width('100%')
          }
          .width('100%')
          .padding({ left: 16, right: 16, bottom: 14 })
        }
      }
      .width('100%')
      .borderRadius(this.colors.corner(16))
      .clipShape(this.colors.cornerClip(16))
      .backgroundColor(this.colors.panel)

      // 4. Disclosure & Report Section
      Row() {
        Text(this.isZh() ? '说明与监督' : 'Transparency & Reporting')
          .fontSize(12)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.colors.secondary)
      }.width('100%').padding({ left: 6, right: 6, top: 6 })

      Column() {
        Button({ type: ButtonType.Normal }) {
          Row({ space: 12 }) {
            Row() {
              SymbolGlyph($r('sys.symbol.doc_text'))
                .fontSize(16)
                .fontColor([this.colors.secondary])
            }
            .width(32)
            .height(32)
            .justifyContent(FlexAlign.Center)
            .borderRadius(this.colors.corner(9))
            .backgroundColor(this.colors.input)

            Text(this.isZh() ? 'AI 生成内容标识说明' : 'AIGC Labeling Disclosure')
              .fontSize(14.5)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.foreground)
              .layoutWeight(1)
            SymbolGlyph(this.disclosureExpanded ? $r('sys.symbol.chevron_up') : $r('sys.symbol.chevron_down'))
              .fontSize(15)
              .fontColor([this.colors.secondary])
          }.width('100%').padding({ left: 16, right: 16, top: 12, bottom: 12 })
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
            .fontSize(12.5)
            .lineHeight(19)
            .fontColor(this.colors.secondary)
            .width('100%')
            .padding({ left: 16, right: 16, bottom: 12 })
        }

        Divider().color(this.colors.border).margin({ left: 60, right: 16 })

        Button({ type: ButtonType.Normal }) {
          Row({ space: 12 }) {
            Row() {
              SymbolGlyph($r('sys.symbol.exclamationmark_triangle'))
                .fontSize(16)
                .fontColor([this.colors.attentionForeground])
            }
            .width(32)
            .height(32)
            .justifyContent(FlexAlign.Center)
            .borderRadius(this.colors.corner(9))
            .backgroundColor(this.colors.attentionFill)

            Text(this.isZh() ? '举报不良或未标识 AI 内容' : 'Report Unlabeled / Harmful AI Content')
              .fontSize(14.5)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.foreground)
              .layoutWeight(1)
            SymbolGlyph(this.reportOpen ? $r('sys.symbol.chevron_up') : $r('sys.symbol.chevron_down'))
              .fontSize(15)
              .fontColor([this.colors.secondary])
          }.width('100%').padding({ left: 16, right: 16, top: 12, bottom: 12 })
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
          Column({ space: 10 }) {
            if (this.reportSent) {
              Text(this.isZh() ? '已记录您的反馈，我们会尽快核查处理。' : 'Your report has been recorded.')
                .fontSize(13)
                .fontColor(this.colors.success)
                .width('100%')
            } else {
              Row({ space: 6 }) {
                Button(this.isZh() ? '缺少标识' : 'Unlabeled')
                  .height(28)
                  .fontSize(11.5)
                  .fontColor(this.reportCategory === 'unlabeled' ? this.colors.accent : this.colors.secondary)
                  .backgroundColor(this.reportCategory === 'unlabeled' ? this.colors.accentSoft : this.colors.input)
                  .borderRadius(99)
                  .onClick((): void => { this.reportCategory = 'unlabeled'; })
                Button(this.isZh() ? '违规内容' : 'Harmful')
                  .height(28)
                  .fontSize(11.5)
                  .fontColor(this.reportCategory === 'harmful' ? this.colors.accent : this.colors.secondary)
                  .backgroundColor(this.reportCategory === 'harmful' ? this.colors.accentSoft : this.colors.input)
                  .borderRadius(99)
                  .onClick((): void => { this.reportCategory = 'harmful'; })
                Button(this.isZh() ? '误导信息' : 'Misleading')
                  .height(28)
                  .fontSize(11.5)
                  .fontColor(this.reportCategory === 'misleading' ? this.colors.accent : this.colors.secondary)
                  .backgroundColor(this.reportCategory === 'misleading' ? this.colors.accentSoft : this.colors.input)
                  .borderRadius(99)
                  .onClick((): void => { this.reportCategory = 'misleading'; })
              }.width('100%')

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
          .width('100%')
          .padding({ left: 16, right: 16, bottom: 14 })
        }
      }
      .width('100%')
      .borderRadius(this.colors.corner(16))
      .clipShape(this.colors.cornerClip(16))
      .backgroundColor(this.colors.panel)

      if (this.store.error) {
        Text(this.store.error)
          .fontSize(12)
          .fontColor(this.colors.danger)
          .width('100%')
          .padding({ left: 14, right: 14, top: 10, bottom: 10 })
          .borderRadius(this.colors.corner(14))
          .backgroundColor(this.colors.dangerSoft)
      }
    }
    .id('settings-compliance-section')
    .width('100%')
  }
}
