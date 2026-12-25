import { common } from '@kit.AbilityKit';
import { xopcToast } from '../common/dialogActions';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import {
  SECRET_REQUEST_SINGLE_KEY,
  XopcSecretRequestField,
  XopcSecretRequestView,
  XopcSecretSubmission,
  XopcValidatedSecretUrl,
  buildSecretSubmission,
  canSaveSecretRequest,
  canUseSecretReference,
  secretValuesFromMap,
  validateSecretPageUrl,
  validateSecretReference,
} from '../model/chat';
import { ClarifyPalette, resolveClarifyPalette } from './ClarificationCard';

@ComponentV2
export struct XopcSecretRequestCard {
  @Local colors: XopcThemeColors = appThemeColors;
  @Require @Param request: XopcSecretRequestView;
  @Param submitting: boolean = false;
  @Param errorMessage: string = '';
  @Param zh: boolean = false;
  @Event onSubmit: (requestId: string, submission: XopcSecretSubmission) => Promise<boolean> =
    async (_requestId: string, _submission: XopcSecretSubmission): Promise<boolean> => false;
  @Event onClearError: () => void = (): void => {};

  @Local useReference: boolean = false;
  @Local values: Map<string, string> = new Map<string, string>();
  @Local referenceInput: string = '';
  @Local revealed: Map<string, boolean> = new Map<string, boolean>();
  @Local localSubmitting: boolean = false;
  @Local localError: string = '';
  private activeRequestId: string = '';

  aboutToAppear(): void {
    this.activeRequestId = this.request.requestId;
  }

  @Monitor('request')
  onRequestChange(): void {
    if (this.activeRequestId !== this.request.requestId) {
      this.activeRequestId = this.request.requestId;
      this.useReference = false;
      this.values = new Map<string, string>();
      this.referenceInput = '';
      this.revealed = new Map<string, boolean>();
      this.localSubmitting = false;
      this.localError = '';
      return;
    }
    if (this.useReference && !canUseSecretReference(this.request)) {
      this.useReference = false;
    }
  }

  private isBusy(): boolean {
    return this.submitting || this.localSubmitting;
  }

  private setFieldValue(key: string, value: string): void {
    if ((this.values.get(key) ?? '') === value) return;
    const next = new Map<string, string>(this.values);
    next.set(key, value);
    this.values = next;
    if (this.localError) this.localError = '';
    if (this.errorMessage) this.onClearError();
  }

  private toggleReveal(key: string): void {
    const next = new Map<string, boolean>(this.revealed);
    next.set(key, !(this.revealed.get(key) === true));
    this.revealed = next;
  }

  private valuesRecord(source: Map<string, string> = this.values): Record<string, string> {
    return secretValuesFromMap(source);
  }

  private canSave(): boolean {
    if (this.isBusy()) return false;
    return canSaveSecretRequest(this.request, this.useReference, this.valuesRecord(), this.referenceInput);
  }

  private async openExternalUrl(target: XopcValidatedSecretUrl): Promise<void> {
    try {
      await (this.getUIContext().getHostContext() as common.UIAbilityContext).openLink(target.href, { appLinkingOnly: false });
    } catch (_error) {
      xopcToast(this.getUIContext(), this.zh ? '无法打开链接' : 'Unable to open link');
    }
  }

  private async submitSave(): Promise<void> {
    if (this.isBusy()) return;
    const submission = buildSecretSubmission(
      this.request,
      this.useReference,
      this.valuesRecord(),
      this.referenceInput,
    );
    if (!submission) return;

    const targetId = this.request.requestId;
    const savedValues = new Map<string, string>(this.values);
    const savedReference = this.referenceInput;
    const savedUseReference = this.useReference;

    // Clear sensitive inputs before awaiting the network request to prevent OS autofill prompts.
    this.values = new Map<string, string>();
    this.referenceInput = '';
    this.revealed = new Map<string, boolean>();
    this.localError = '';
    this.localSubmitting = true;

    try {
      const ok = await this.onSubmit(targetId, submission);
      if (!ok && this.request.requestId === targetId && this.request.status === 'pending') {
        this.values = savedValues;
        this.referenceInput = savedReference;
        this.useReference = savedUseReference;
      }
    } catch (_error) {
      if (this.request.requestId === targetId && this.request.status === 'pending') {
        this.values = savedValues;
        this.referenceInput = savedReference;
        this.useReference = savedUseReference;
        this.localError = this.zh ? '安全保存失败，请重试。' : 'Failed to save secret. Please try again.';
      }
    } finally {
      this.localSubmitting = false;
    }
  }

  private async submitDecline(): Promise<void> {
    if (this.isBusy()) return;
    const targetId = this.request.requestId;
    const savedValues = new Map<string, string>(this.values);
    const savedReference = this.referenceInput;

    this.values = new Map<string, string>();
    this.referenceInput = '';
    this.revealed = new Map<string, boolean>();
    this.localError = '';
    this.localSubmitting = true;

    const declineSubmission: XopcSecretSubmission = { action: 'decline' };
    try {
      const ok = await this.onSubmit(targetId, declineSubmission);
      if (!ok && this.request.requestId === targetId && this.request.status === 'pending') {
        this.values = savedValues;
        this.referenceInput = savedReference;
      }
    } catch (_error) {
      if (this.request.requestId === targetId && this.request.status === 'pending') {
        this.values = savedValues;
        this.referenceInput = savedReference;
        this.localError = this.zh ? '操作失败，请重试。' : 'Failed to decline secret request. Please try again.';
      }
    } finally {
      this.localSubmitting = false;
    }
  }

  private answeredStatusText(): string {
    if (this.request.status === 'saved') return this.zh ? '已安全保存' : 'Saved securely';
    if (this.request.status === 'declined') return this.zh ? '已拒绝' : 'Declined';
    return this.zh ? '已取消' : 'Cancelled';
  }

  private privacyNoticeText(): string {
    if (this.request.delivery === 'file') {
      return this.zh
        ? '仅写入 24 小时临时私有文件，不会进入对话记录或模型上下文。'
        : 'Saved to a 24-hour temporary private file. Never enters conversation history or model context.';
    }
    return this.zh
      ? '仅直接注入本次工具调用，不会进入对话记录或模型上下文。'
      : 'Injected directly into the tool. Never enters conversation history or model context.';
  }

  build() {
    if (this.request.status !== 'pending') {
      this.answeredRow(resolveClarifyPalette(this.colors))
    } else {
      this.pendingCard(resolveClarifyPalette(this.colors))
    }
  }

  @Builder
  answeredRow(p: ClarifyPalette) {
    Row({ space: 8 }) {
      Text(this.request.status === 'saved' ? '✓' : '—')
        .fontSize(13)
        .fontWeight(FontWeight.Bold)
        .fontColor(this.request.status === 'saved' ? this.colors.success : p.tertiaryText)
      Text(this.request.label + ' · ' + this.answeredStatusText())
        .fontSize(13)
        .fontColor(p.secondaryText)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1)
    }
    .id('secret-request-answered-' + this.request.requestId)
    .width('100%')
    .padding({ left: 12, right: 12, top: 8, bottom: 8 })
    .borderRadius(this.colors.corner(12))
    .backgroundColor(this.colors.chat.card)
  }

  @Builder
  passwordField(fieldKey: string, placeholderText: string, secret: boolean, isLast: boolean) {
    Row({ space: 8 }) {
      TextInput({
        text: this.values.get(fieldKey) ?? '',
        placeholder: placeholderText,
      })
        .id('secret-request-input-' + fieldKey)
        .layoutWeight(1)
        .height(44)
        .maxLength(32768)
        .type(secret ? InputType.Password : InputType.Normal)
        .showPassword(secret ? (this.revealed.get(fieldKey) === true) : true)
        .showPasswordIcon(false)
        .enableAutoFill(false)
        .enterKeyType(isLast ? EnterKeyType.Done : EnterKeyType.Next)
        .fontSize(14)
        .fontColor(pTextColor(this.colors))
        .backgroundColor(Color.Transparent)
        .enabled(!this.isBusy())
        .onChange((value: string): void => {
          this.setFieldValue(fieldKey, value);
        })
        .onSubmit((): void => {
          if (isLast && this.canSave()) {
            void this.submitSave();
          }
        })
      if (secret) {
        Button({ type: ButtonType.Normal }) {
          SymbolGlyph($r('sys.symbol.eye'))
            .fontSize(16)
            .fontColor([this.revealed.get(fieldKey) === true ? this.colors.accent : this.colors.tertiary])
        }
        .id('secret-request-reveal-' + fieldKey)
        .width(36)
        .height(36)
        .borderRadius(10)
        .backgroundColor(Color.Transparent)
        .accessibilityText(this.revealed.get(fieldKey) === true
          ? (this.zh ? '隐藏密钥' : 'Hide secret')
          : (this.zh ? '显示密钥' : 'Reveal secret'))
        .onClick((): void => {
          this.toggleReveal(fieldKey);
        })
      }
    }
    .width('100%')
    .padding({ left: 10, right: 6 })
    .borderRadius(12)
    .backgroundColor(this.colors.input)
    .alignItems(VerticalAlign.Center)
  }

  @Builder
  pendingCard(p: ClarifyPalette) {
    Column({ space: 12 }) {
      Row({ space: 10 }) {
        Column() {
          SymbolGlyph($r('sys.symbol.lock')).fontSize(16).fontColor([p.accentText])
        }
        .width(34)
        .height(34)
        .borderRadius(10)
        .backgroundColor(p.accentSoft)
        .justifyContent(FlexAlign.Center)
        .alignItems(HorizontalAlign.Center)

        Column({ space: 2 }) {
          Text(this.zh ? '需要安全凭证' : 'Secret required')
            .fontSize(12)
            .fontColor(p.secondaryText)
            .width('100%')
          Text(this.request.label)
            .fontSize(15)
            .fontWeight(FontWeight.Medium)
            .fontColor(p.primaryText)
            .width('100%')
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start)
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)

      Text(this.request.reason)
        .fontSize(13)
        .lineHeight(18)
        .fontColor(p.secondaryText)
        .copyOption(CopyOptions.LocalDevice)
        .width('100%')

      if (validateSecretPageUrl(this.request.url)) {
        Column({ space: 4 }) {
          Button({ type: ButtonType.Normal }) {
            Row({ space: 6 }) {
              SymbolGlyph($r('sys.symbol.link')).fontSize(14).fontColor([p.accentText])
              Text((this.zh ? '打开 ' : 'Open ') + (validateSecretPageUrl(this.request.url)?.host ?? ''))
                .fontSize(13)
                .fontWeight(FontWeight.Medium)
                .fontColor(p.accentText)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
            }
          }
          .id('secret-request-open-url')
          .height(36)
          .padding({ left: 12, right: 12 })
          .borderRadius(10)
          .backgroundColor(p.accentSoft)
          .onClick((): void => {
            const safeUrl = validateSecretPageUrl(this.request.url);
            if (safeUrl) {
              void this.openExternalUrl(safeUrl);
            }
          })

          Text(validateSecretPageUrl(this.request.url)?.href ?? '')
            .fontSize(11)
            .fontFamily('monospace')
            .fontColor(p.tertiaryText)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .width('100%')
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
      }

      if (canUseSecretReference(this.request)) {
        Row({ space: 8 }) {
          Button({ type: ButtonType.Normal }) {
            Text(this.zh ? '直接输入' : 'Value')
              .fontSize(13)
              .fontWeight(FontWeight.Medium)
              .fontColor(!this.useReference ? p.accentText : p.secondaryText)
          }
          .id('secret-request-mode-value')
          .height(34)
          .padding({ left: 12, right: 12 })
          .borderRadius(17)
          .backgroundColor(!this.useReference ? p.accentSoft : p.grouped)
          .enabled(!this.isBusy())
          .onClick((): void => {
            this.useReference = false;
            this.localError = '';
            if (this.errorMessage) this.onClearError();
          })

          Button({ type: ButtonType.Normal }) {
            Text('1Password')
              .fontSize(13)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.useReference ? p.accentText : p.secondaryText)
          }
          .id('secret-request-mode-reference')
          .height(34)
          .padding({ left: 12, right: 12 })
          .borderRadius(17)
          .backgroundColor(this.useReference ? p.accentSoft : p.grouped)
          .enabled(!this.isBusy())
          .onClick((): void => {
            this.useReference = true;
            this.localError = '';
            if (this.errorMessage) this.onClearError();
          })
        }
        .width('100%')
      }

      if (this.useReference && canUseSecretReference(this.request)) {
        Column({ space: 4 }) {
          TextInput({
            text: this.referenceInput,
            placeholder: 'op://vault/item/field',
          })
            .id('secret-request-reference-input')
            .width('100%')
            .height(44)
            .maxLength(1024)
            .type(InputType.Normal)
            .enableAutoFill(false)
            .enterKeyType(EnterKeyType.Done)
            .fontFamily('monospace')
            .fontSize(13)
            .fontColor(p.primaryText)
            .backgroundColor(p.inputFill)
            .borderRadius(12)
            .enabled(!this.isBusy())
            .onChange((value: string): void => {
              if (this.referenceInput === value) return;
              this.referenceInput = value;
              if (this.localError) this.localError = '';
              if (this.errorMessage) this.onClearError();
            })
            .onSubmit((): void => {
              if (this.canSave()) {
                void this.submitSave();
              }
            })

          if (this.referenceInput.trim().length > 0 && !validateSecretReference(this.referenceInput)) {
            Text(this.zh ? '请输入有效的 op://vault/item/field 引用路径' : 'Enter a valid op://vault/item/field reference')
              .fontSize(11)
              .fontColor(p.danger)
              .width('100%')
          }
        }
        .width('100%')
      } else if (this.request.fields && this.request.fields.length > 0) {
        Column({ space: 10 }) {
          ForEach(this.request.fields, (field: XopcSecretRequestField, index: number) => {
            Column({ space: 4 }) {
              Text(field.label + (field.required !== false ? ' *' : ''))
                .fontSize(12)
                .fontWeight(FontWeight.Medium)
                .fontColor(p.secondaryText)
                .width('100%')
              this.passwordField(
                field.id,
                field.placeholder ?? '',
                field.secret !== false,
                index === (this.request.fields?.length ?? 1) - 1,
              )
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)
          }, (field: XopcSecretRequestField): string => field.id)
        }
        .width('100%')
      } else {
        this.passwordField(
          SECRET_REQUEST_SINGLE_KEY,
          this.request.placeholder ?? (this.zh ? '输入密钥' : 'Enter secret'),
          true,
          true,
        )
      }

      if (this.localError || this.errorMessage) {
        Text(this.localError || this.errorMessage)
          .id('secret-request-error')
          .fontSize(12)
          .fontColor(p.danger)
          .width('100%')
      }

      Row({ space: 6 }) {
        SymbolGlyph($r('sys.symbol.checkmark_shield_fill')).fontSize(14).fontColor([p.tertiaryText])
        Text(this.privacyNoticeText())
          .fontSize(12)
          .lineHeight(16)
          .fontColor(p.tertiaryText)
          .layoutWeight(1)
      }
      .width('100%')
      .alignItems(VerticalAlign.Top)

      Row({ space: 10 }) {
        Button({ type: ButtonType.Normal }) {
          Text(this.zh ? '拒绝' : 'Decline')
            .fontSize(14)
            .fontWeight(FontWeight.Medium)
            .fontColor(p.tonalText)
        }
        .id('secret-request-decline')
        .layoutWeight(1)
        .height(44)
        .borderRadius(12)
        .backgroundColor(p.tonalFill)
        .enabled(!this.isBusy())
        .opacity(this.isBusy() ? 0.45 : 1)
        .onClick((): void => {
          void this.submitDecline();
        })

        Button({ type: ButtonType.Normal }) {
          Text(this.isBusy()
            ? (this.zh ? '保存中…' : 'Saving…')
            : (this.zh ? '安全保存' : 'Save securely'))
            .fontSize(14)
            .fontWeight(FontWeight.Medium)
            .fontColor(p.onAccent)
        }
        .id('secret-request-save')
        .layoutWeight(1)
        .height(44)
        .borderRadius(12)
        .backgroundColor(p.accent)
        .enabled(this.canSave())
        .opacity(this.canSave() ? 1 : 0.45)
        .onClick((): void => {
          void this.submitSave();
        })
      }
      .width('100%')
    }
    .id('secret-request-card-' + this.request.requestId)
    .padding(16)
    .width('100%')
    .backgroundColor(p.surface)
    .borderRadius(this.colors.corner(20))
  }
}

function pTextColor(colors: XopcThemeColors): Resource {
  return colors.foreground;
}
