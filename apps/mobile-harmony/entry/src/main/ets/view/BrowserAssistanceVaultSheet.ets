import { authenticateBrowserVaultBiometric } from '../common/biometricGate';
import {
  extractDisplayDomain,
  isSensitiveFinancialOrigin,
} from '../common/browserLiveCoordinate';
import { xopcSheetOptions } from '../common/dialogActions';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import {
  AssistanceBrowserVaultContext,
  browserLiveAccess,
  BrowserVaultLogin,
  XopcBrowserLiveController,
} from '../service/browserLiveAccess';

@ComponentV2
export struct BrowserAssistanceVaultSheet {
  @Require @Param live: XopcBrowserLiveController;
  @Local colors: XopcThemeColors = appThemeColors;
  @Local loading: boolean = false;
  @Local loadError: string = '';
  @Local context?: AssistanceBrowserVaultContext = undefined;
  @Local showDirectForm: boolean = false;
  @Local username: string = '';
  @Local password: string = '';
  @Local saveToVault: boolean = true;
  @Local policy: string = 'ask';
  @Local otpCode: string = '';
  @Local busyKey: string = '';
  @Local errorText: string = '';
  private generation: number = 0;

  @Computed
  get targetKey(): string {
    if (!this.live.assistanceVaultOpen) return '';
    return this.live.assistanceVaultConversationId + ':' + this.live.assistanceVaultId + ':' + this.live.assistanceVaultCategory;
  }

  @Monitor('targetKey')
  onTargetChanged(): void {
    this.generation++;
    this.username = '';
    this.password = '';
    this.otpCode = '';
    this.busyKey = '';
    this.errorText = '';
    this.loadError = '';
    this.context = undefined;
    if (this.targetKey) {
      void this.loadContext();
    }
  }

  aboutToDisappear(): void {
    this.generation++;
    this.password = '';
    this.otpCode = '';
  }

  private isBusy(): boolean {
    return this.busyKey.length > 0;
  }

  private hostLabel(): string {
    const origin = this.context?.origin ?? '';
    return extractDisplayDomain(origin) || this.live.assistanceVaultSite || origin;
  }

  private isFinancial(): boolean {
    const origin = this.context?.origin ?? '';
    return this.context?.sensitiveOrigin === true || isSensitiveFinancialOrigin(origin);
  }

  private isQrOnlyCollapsed(): boolean {
    const entries = this.context?.entries ?? [];
    const hints = this.context?.formHints;
    return this.live.assistanceVaultCategory === 'login'
      && entries.length === 0
      && !this.showDirectForm
      && hints !== undefined
      && !hints.hasPasswordInput
      && hints.hasQrLoginCue;
  }

  private async loadContext(): Promise<void> {
    const convId = this.live.assistanceVaultConversationId;
    const assistanceId = this.live.assistanceVaultId;
    if (!convId || !assistanceId) return;
    const token = ++this.generation;
    this.loading = true;
    this.loadError = '';
    this.errorText = '';
    try {
      const loaded = await browserLiveAccess.assistanceVault(convId, assistanceId);
      if (this.generation !== token) return;
      this.context = loaded;
      const financial = loaded.sensitiveOrigin === true || isSensitiveFinancialOrigin(loaded.origin);
      this.policy = financial ? 'manual_only' : 'ask';
      const qrOnly = loaded.entries.length === 0
        && loaded.formHints !== undefined
        && !loaded.formHints.hasPasswordInput
        && loaded.formHints.hasQrLoginCue;
      this.showDirectForm = loaded.entries.length === 0 && !qrOnly;
    } catch (_) {
      if (this.generation === token) {
        this.loadError = '无法加载密码本，请检查连接后重试。';
      }
    } finally {
      if (this.generation === token) this.loading = false;
    }
  }

  private async runSavedLogin(entry: BrowserVaultLogin): Promise<void> {
    if (this.isBusy()) return;
    const token = this.generation;
    this.busyKey = 'saved:' + entry.id;
    this.errorText = '';
    try {
      const auth = await authenticateBrowserVaultBiometric('验证身份以使用密码本登录 ' + this.hostLabel());
      if (this.generation !== token) return;
      if (auth.status !== 'authenticated') {
        if (auth.status === 'failed' && auth.message) this.errorText = auth.message;
        return;
      }
      const result = await browserLiveAccess.assistanceVaultLoginSaved(
        this.live.assistanceVaultConversationId,
        this.live.assistanceVaultId,
        entry.id,
      );
      if (this.generation !== token) return;
      if (!result.filledUsername && !result.filledPassword) {
        this.errorText = '当前网页未检测到账号密码输入框，请先切到密码登录页或改用浏览器操作。';
        return;
      }
      await this.live.completeAssistanceVaultResume(this.live.assistanceVaultConversationId);
    } catch (_) {
      if (this.generation === token) this.errorText = '填入失败，请检查网页状态后重试。';
    } finally {
      if (this.generation === token) this.busyKey = '';
    }
  }

  private async runDirectLogin(): Promise<void> {
    const trimmedUser = this.username.trim();
    const rawPass = this.password;
    if (this.isBusy() || !trimmedUser || !rawPass) return;
    const token = this.generation;
    this.busyKey = 'direct';
    this.errorText = '';
    this.password = '';
    try {
      const effectivePolicy = this.isFinancial() ? 'manual_only' : this.policy;
      const result = await browserLiveAccess.assistanceVaultLoginDirect(
        this.live.assistanceVaultConversationId,
        this.live.assistanceVaultId,
        trimmedUser,
        rawPass,
        this.saveToVault,
        effectivePolicy,
      );
      if (this.generation !== token) return;
      if (!result.filledUsername && !result.filledPassword) {
        this.password = rawPass;
        this.errorText = '当前网页未检测到账号密码输入框，请先切到密码登录页或改用浏览器操作。';
        return;
      }
      this.username = '';
      await this.live.completeAssistanceVaultResume(this.live.assistanceVaultConversationId);
    } catch (_) {
      if (this.generation === token) {
        this.password = rawPass;
        this.errorText = '登录填入失败，请稍后重试。';
      }
    } finally {
      if (this.generation === token) this.busyKey = '';
    }
  }

  private async runSavedTotp(entry: BrowserVaultLogin): Promise<void> {
    if (this.isBusy()) return;
    const token = this.generation;
    this.busyKey = 'totp:' + entry.id;
    this.errorText = '';
    try {
      const auth = await authenticateBrowserVaultBiometric('验证身份以填入动态码 ' + this.hostLabel());
      if (this.generation !== token) return;
      if (auth.status !== 'authenticated') {
        if (auth.status === 'failed' && auth.message) this.errorText = auth.message;
        return;
      }
      const result = await browserLiveAccess.assistanceVaultOtpTotp(
        this.live.assistanceVaultConversationId,
        this.live.assistanceVaultId,
        entry.id,
      );
      if (this.generation !== token) return;
      if (!result.filled) {
        this.errorText = '当前网页未检测到验证码输入框，请打开验证框或改用浏览器操作。';
        return;
      }
      await this.live.completeAssistanceVaultResume(this.live.assistanceVaultConversationId);
    } catch (_) {
      if (this.generation === token) this.errorText = '填入动态码失败，请稍后重试。';
    } finally {
      if (this.generation === token) this.busyKey = '';
    }
  }

  private async runDirectOtp(): Promise<void> {
    const trimmed = this.otpCode.trim();
    if (this.isBusy() || !trimmed) return;
    const token = this.generation;
    this.busyKey = 'otp-code';
    this.errorText = '';
    this.otpCode = '';
    try {
      const result = await browserLiveAccess.assistanceVaultOtpCode(
        this.live.assistanceVaultConversationId,
        this.live.assistanceVaultId,
        trimmed,
      );
      if (this.generation !== token) return;
      if (!result.filled) {
        this.otpCode = trimmed;
        this.errorText = '当前网页未检测到验证码输入框，请改用浏览器操作。';
        return;
      }
      await this.live.completeAssistanceVaultResume(this.live.assistanceVaultConversationId);
    } catch (_) {
      if (this.generation === token) {
        this.otpCode = trimmed;
        this.errorText = '验证码填入失败，请稍后重试。';
      }
    } finally {
      if (this.generation === token) this.busyKey = '';
    }
  }

  private fallbackToBrowser(): void {
    if (this.isBusy()) return;
    const convId = this.live.assistanceVaultConversationId;
    const mode = this.live.assistanceVaultMode;
    const st = this.live.assistanceVaultStatus;
    this.live.closeAssistanceVault();
    if (mode === 'extension') {
      void this.live.openWatch(convId);
    } else if (st) {
      void this.live.startTakeover(convId, st);
    }
  }

  @Builder
  sheetContent() {
    Column({ space: 12 }) {
      Row({ space: 8 }) {
        Column({ space: 2 }) {
          Text(this.live.assistanceVaultCategory === 'mfa' ? '安全填入验证码' : '密码本安全登录')
            .fontSize(18)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.foreground)
          Text((this.hostLabel() ? (this.hostLabel() + ' · ') : '') + '直填网页，助手不可见')
            .fontSize(12)
            .fontColor(this.colors.secondary)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)

        Button('关闭', { type: ButtonType.Normal })
          .height(32)
          .padding({ left: 10, right: 10 })
          .borderRadius(8)
          .backgroundColor(Color.Transparent)
          .fontColor(this.colors.secondary)
          .enabled(!this.isBusy())
          .onClick((): void => { this.live.closeAssistanceVault(); })
      }.width('100%').alignItems(VerticalAlign.Center)

      if (this.loading) {
        Row() {
          LoadingProgress().width(24).height(24).color(this.colors.accent)
        }.width('100%').height(80).justifyContent(FlexAlign.Center)
      } else if (this.loadError) {
        Column({ space: 10 }) {
          Text(this.loadError).fontSize(13).fontColor(this.colors.danger)
          Button('重试', { type: ButtonType.Normal })
            .height(38)
            .borderRadius(10)
            .backgroundColor(this.colors.input)
            .fontColor(this.colors.foreground)
            .onClick((): void => { void this.loadContext(); })
        }.width('100%').alignItems(HorizontalAlign.Start)
      } else if (this.live.assistanceVaultCategory === 'login') {
        if (this.isQrOnlyCollapsed()) {
          Column({ space: 10 }) {
            Text('当前网页为扫码登录，可直接扫码后在聊天中点击继续，或切换为账号密码登录。')
              .fontSize(13)
              .fontColor(this.colors.secondary)
            Button('改用账号密码登录', { type: ButtonType.Normal })
              .height(38)
              .borderRadius(10)
              .backgroundColor(this.colors.input)
              .fontColor(this.colors.foreground)
              .enabled(!this.isBusy())
              .onClick((): void => { this.showDirectForm = true; })
          }
          .width('100%')
          .padding(14)
          .borderRadius(12)
          .backgroundColor(this.colors.panel)
          .alignItems(HorizontalAlign.Start)
        } else if (!this.showDirectForm && (this.context?.entries.length ?? 0) > 0) {
          Column({ space: 8 }) {
            ForEach(this.context?.entries ?? [], (entry: BrowserVaultLogin) => {
              Row({ space: 10 }) {
                Column({ space: 2 }) {
                  Text(entry.label)
                    .fontSize(14)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.colors.foreground)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                  Text(entry.hasTotp ? (entry.usernameHint + ' · 2FA') : entry.usernameHint)
                    .fontSize(12)
                    .fontColor(this.colors.secondary)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                }.layoutWeight(1).alignItems(HorizontalAlign.Start)

                Button(this.busyKey === ('saved:' + entry.id) ? '填入中…' : '一键登录', { type: ButtonType.Normal })
                  .height(34)
                  .padding({ left: 14, right: 14 })
                  .borderRadius(9)
                  .backgroundColor(this.colors.accent)
                  .fontColor(this.colors.onAccent)
                  .fontSize(13)
                  .enabled(!this.isBusy())
                  .onClick((): void => { void this.runSavedLogin(entry); })
              }
              .width('100%')
              .padding(12)
              .borderRadius(12)
              .backgroundColor(this.colors.panel)
              .alignItems(VerticalAlign.Center)
            }, (entry: BrowserVaultLogin): string => entry.id)

            Button('+ 使用其他账号登录', { type: ButtonType.Normal })
              .height(34)
              .borderRadius(this.colors.corner(8))
              .backgroundColor(Color.Transparent)
              .fontColor(this.colors.accent)
              .fontSize(13)
              .enabled(!this.isBusy())
              .onClick((): void => {
                this.showDirectForm = true;
                this.errorText = '';
              })
          }.width('100%').alignItems(HorizontalAlign.Start)
        } else {
          Column({ space: 10 }) {
            TextInput({ placeholder: '用户名、手机号或邮箱', text: this.username })
              .type(InputType.USER_NAME)
              .height(44)
              .borderRadius(10)
              .backgroundColor(this.colors.panel)
              .enabled(!this.isBusy())
              .onChange((val: string): void => {
                this.username = val;
                if (this.errorText) this.errorText = '';
              })

            TextInput({ placeholder: '密码（直填网页，助手不可见）', text: this.password })
              .type(InputType.Password)
              .height(44)
              .borderRadius(10)
              .backgroundColor(this.colors.panel)
              .enabled(!this.isBusy())
              .onChange((val: string): void => {
                this.password = val;
                if (this.errorText) this.errorText = '';
              })

            Row({ space: 8 }) {
              Checkbox()
                .select(this.saveToVault)
                .enabled(!this.isBusy())
                .onChange((checked: boolean): void => { this.saveToVault = checked; })
              Text('安全保存到密码本（下次免输）')
                .fontSize(13)
                .fontColor(this.colors.foreground)
            }
            .width('100%')
            .alignItems(VerticalAlign.Center)

            if (this.saveToVault && !this.isFinancial()) {
              Row({ space: 8 }) {
                ForEach(['ask', 'manual_only', 'auto'], (item: string) => {
                  Button(item === 'ask' ? '每次询问' : (item === 'manual_only' ? '仅手动' : '自动填'), { type: ButtonType.Normal })
                    .layoutWeight(1)
                    .height(32)
                    .borderRadius(8)
                    .fontSize(12)
                    .backgroundColor(this.policy === item ? this.colors.accentSoft : this.colors.panel)
                    .fontColor(this.policy === item ? this.colors.accent : this.colors.secondary)
                    .enabled(!this.isBusy())
                    .onClick((): void => { this.policy = item; })
                }, (item: string): string => item)
              }.width('100%')
            } else if (this.saveToVault && this.isFinancial()) {
              Text('敏感金融站点将自动设为「仅手动」保护策略。')
                .fontSize(12)
                .fontColor(this.colors.secondary)
            }

            Row({ space: 8 }) {
              Button(this.busyKey === 'direct' ? '安全填入中…' : '安全填入并登录', { type: ButtonType.Normal })
                .layoutWeight(1)
                .height(42)
                .borderRadius(10)
                .backgroundColor(this.colors.accent)
                .fontColor(this.colors.onAccent)
                .fontSize(14)
                .enabled(!this.isBusy() && this.username.trim().length > 0 && this.password.length > 0)
                .onClick((): void => { void this.runDirectLogin(); })

              if ((this.context?.entries.length ?? 0) > 0) {
                Button('已存账号', { type: ButtonType.Normal })
                  .height(42)
                  .padding({ left: 14, right: 14 })
                  .borderRadius(10)
                  .backgroundColor(this.colors.input)
                  .fontColor(this.colors.foreground)
                  .fontSize(13)
                  .enabled(!this.isBusy())
                  .onClick((): void => {
                    this.showDirectForm = false;
                    this.password = '';
                    this.errorText = '';
                  })
              }
            }.width('100%')
          }.width('100%').alignItems(HorizontalAlign.Start)
        }
      } else {
        Column({ space: 10 }) {
          ForEach((this.context?.entries ?? []).filter((e: BrowserVaultLogin): boolean => e.hasTotp), (entry: BrowserVaultLogin) => {
            Row({ space: 10 }) {
              Column({ space: 2 }) {
                Text(entry.label).fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
                Text(entry.usernameHint).fontSize(12).fontColor(this.colors.secondary)
              }.layoutWeight(1).alignItems(HorizontalAlign.Start)

              Button(this.busyKey === ('totp:' + entry.id) ? '填入中…' : '填入 2FA', { type: ButtonType.Normal })
                .height(34)
                .padding({ left: 14, right: 14 })
                .borderRadius(9)
                .backgroundColor(this.colors.accent)
                .fontColor(this.colors.onAccent)
                .fontSize(13)
                .enabled(!this.isBusy())
                .onClick((): void => { void this.runSavedTotp(entry); })
            }
            .width('100%')
            .padding(12)
            .borderRadius(12)
            .backgroundColor(this.colors.panel)
          }, (entry: BrowserVaultLogin): string => entry.id)

          TextInput({ placeholder: '短信 / 邮箱 / 动态验证码', text: this.otpCode })
            .type(InputType.Number)
            .height(44)
            .borderRadius(10)
            .backgroundColor(this.colors.panel)
            .enabled(!this.isBusy())
            .onChange((val: string): void => {
              this.otpCode = val;
              if (this.errorText) this.errorText = '';
            })

          Button(this.busyKey === 'otp-code' ? '安全填入中…' : '填入验证码并继续', { type: ButtonType.Normal })
            .width('100%')
            .height(42)
            .borderRadius(10)
            .backgroundColor(this.colors.accent)
            .fontColor(this.colors.onAccent)
            .fontSize(14)
            .enabled(!this.isBusy() && this.otpCode.trim().length > 0)
            .onClick((): void => { void this.runDirectOtp(); })
        }.width('100%').alignItems(HorizontalAlign.Start)
      }

      if (this.errorText) {
        Text(this.errorText)
          .fontSize(12)
          .fontColor(this.colors.danger)
          .width('100%')
      }

      Row() {
        Blank().layoutWeight(1)
        Button(this.live.assistanceVaultMode === 'extension' ? '查看电脑 Chrome 画面' : '改去浏览器手动操作', { type: ButtonType.Normal })
          .height(34)
          .borderRadius(this.colors.corner(8))
          .backgroundColor(Color.Transparent)
          .fontColor(this.colors.secondary)
          .fontSize(12)
          .enabled(!this.isBusy())
          .onClick((): void => { this.fallbackToBrowser(); })
      }.width('100%')
    }
    .padding(20)
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  build() {
    Row()
      .width(0)
      .height(0)
      .bindSheet(this.live.assistanceVaultOpen, this.sheetContent, xopcSheetOptions('large', {
        onWillDismiss: (action: DismissSheetAction): void => {
          if (!this.isBusy()) {
            this.live.closeAssistanceVault();
            action.dismiss();
          }
        },
        onDisappear: (): void => {
          this.live.closeAssistanceVault();
          this.password = '';
          this.otpCode = '';
        }
      }))
  }
}
