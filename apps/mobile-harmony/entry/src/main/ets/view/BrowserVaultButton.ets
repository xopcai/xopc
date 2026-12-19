import { authenticateBrowserVaultBiometric } from '../common/biometricGate';
import { xopcSheetOptions } from '../common/dialogActions';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { browserLiveAccess, BrowserVaultLogin, XopcBrowserLiveController } from '../service/browserLiveAccess';

@ComponentV2
export struct BrowserVaultButton {
  @Require @Param live: XopcBrowserLiveController;
  @Param matchedCount: number = 0;
  @Param openTrigger: number = 0;
  @Event onOpen: () => void = (): void => {};
  @Event onNotice: (notice?: Resource) => void = (_notice?: Resource): void => {};
  @Event onSaved: (entry: BrowserVaultLogin) => void = (_entry: BrowserVaultLogin): void => {};
  @Local colors: XopcThemeColors = appThemeColors;
  @Local open: boolean = false;
  @Local busy: boolean = false;
  @Local loading: boolean = false;
  @Local error?: Resource = undefined;
  @Local customError: string = '';
  @Local rows: BrowserVaultLogin[] = [];
  @Local showingSaveForm: boolean = false;
  @Local saveLabel: string = '';
  @Local saveUsername: string = '';
  @Local savePassword: string = '';
  @Local saveTotp: string = '';
  @Local savePolicy: string = 'ask';
  private generation: number = 0;
  private expiryTimer: number = -1;

  @Computed
  get lease(): string {
    const st = this.live.status;
    if (!this.live.hasControlFrame || this.live.displayMode !== 'takeover' || !st?.ownControl || !st.vaultOrigin) return '';
    return this.live.conversationId + ':' + st.controlEpoch + ':' + st.vaultOrigin;
  }

  @Monitor('lease')
  reset(): void {
    this.generation++;
    this.open = false;
    this.busy = false;
    this.rows = [];
    this.showingSaveForm = false;
    this.savePassword = '';
    this.saveTotp = '';
    this.clearNotice();
  }

  @Monitor('openTrigger')
  onOpenTriggerChanged(): void {
    if (this.openTrigger > 0 && this.lease && !this.open && !this.busy) {
      this.onOpen();
      this.open = true;
      void this.load();
    }
  }

  aboutToDisappear(): void {
    this.generation++;
    clearInterval(this.expiryTimer);
    this.savePassword = '';
    this.saveTotp = '';
  }

  private clearNotice(): void {
    clearInterval(this.expiryTimer);
    this.onNotice(undefined);
  }

  private async load(): Promise<void> {
    const st = this.live.status;
    if (!this.lease || !st?.vaultOrigin || this.busy) return;
    const token = ++this.generation;
    this.rows = [];
    this.error = undefined;
    this.customError = '';
    this.loading = true;
    try {
      const rows = await browserLiveAccess.vaultLogins(this.live.conversationId, this.live.clientId(), st.controlEpoch, st.vaultOrigin);
      if (this.generation === token) this.rows = rows;
    } catch (_) {
      if (this.generation === token) this.error = $r('app.string.browser_vault_error');
    } finally {
      if (this.generation === token) this.loading = false;
    }
  }

  private async fill(login: BrowserVaultLogin, otp: boolean): Promise<void> {
    const st = this.live.status;
    if (!this.lease || st?.vaultOrigin !== login.origin || !st || this.busy || !this.open) return;
    const token = this.generation;
    this.busy = true;
    this.error = undefined;
    this.customError = '';
    try {
      const auth = await authenticateBrowserVaultBiometric(
        otp ? '验证身份以填入 2FA 验证码' : '验证身份以填充账号密码'
      );
      if (token !== this.generation) return;
      if (auth.status !== 'authenticated') {
        if (auth.status === 'failed' && auth.message) this.customError = auth.message;
        return;
      }
      const start = Date.now();
      const result = await browserLiveAccess.vaultFill(this.live.conversationId, this.live.clientId(), st.controlEpoch, login.id, otp);
      if (token !== this.generation) return;
      if (otp ? !result.filled : !result.filledPassword && !result.filledUsername) {
        this.error = otp ? $r('app.string.browser_vault_missing_code') : $r('app.string.browser_vault_missing');
        return;
      }
      this.clearNotice();
      if (otp) {
        const end = start + (result.remainingSeconds ?? 0) * 1000;
        const tick = (): void => {
          const seconds = Math.ceil((end - Date.now()) / 1000);
          if (seconds <= 0) clearInterval(this.expiryTimer);
          this.onNotice(seconds > 0 ? $r('app.string.browser_vault_code', seconds) : $r('app.string.browser_vault_expired'));
        };
        this.expiryTimer = setInterval(tick, 1000);
        tick();
      } else {
        this.onNotice(result.filledPassword && result.filledUsername ? $r('app.string.browser_vault_filled')
          : result.filledUsername ? $r('app.string.browser_vault_user') : $r('app.string.browser_vault_password'));
      }
      this.open = false;
    } catch (_) {
      if (token === this.generation) this.error = $r('app.string.browser_vault_error');
    } finally {
      if (token === this.generation) this.busy = false;
    }
  }

  private async saveCurrentSite(): Promise<void> {
    const st = this.live.status;
    if (!this.lease || !st?.vaultOrigin || this.busy) return;
    const username = this.saveUsername.trim();
    const password = this.savePassword;
    if (!username || !password) return;
    const token = this.generation;
    this.busy = true;
    this.error = undefined;
    this.customError = '';
    try {
      const auth = await authenticateBrowserVaultBiometric('验证身份以保存网站登录凭据');
      if (token !== this.generation) return;
      if (auth.status !== 'authenticated') {
        if (auth.status === 'failed' && auth.message) this.customError = auth.message;
        return;
      }
      const created = await browserLiveAccess.vaultSaveDuringTakeover(
        this.live.conversationId,
        this.live.clientId(),
        st.controlEpoch,
        username,
        password,
        this.savePolicy,
        this.saveLabel.trim() || undefined,
        this.saveTotp.trim() || undefined
      );
      if (token !== this.generation) return;
      this.saveLabel = '';
      this.saveUsername = '';
      this.savePassword = '';
      this.saveTotp = '';
      this.showingSaveForm = false;
      this.rows = [created, ...this.rows];
      this.onSaved(created);
    } catch (err) {
      if (token === this.generation) {
        this.customError = (err as Error).message || '保存失败';
      }
    } finally {
      if (token === this.generation) this.busy = false;
    }
  }

  @Builder
  sheet() {
    Column({ space: 12 }) {
      Row() {
        Text($r('app.string.browser_vault_title')).fontSize(20).fontWeight(FontWeight.Bold).fontColor(this.colors.foreground)
        Blank()
        Button($r('app.string.browser_vault_close')).height(40).enabled(!this.busy)
          .backgroundColor(this.colors.surface).fontColor(this.colors.foreground)
          .onClick((): void => { this.open = false; })
      }.width('100%')
      Text(this.live.status?.vaultOrigin ?? '').fontColor(this.colors.foreground).fontWeight(FontWeight.Medium)
      Text($r('app.string.browser_vault_hint')).fontSize(13).fontColor(this.colors.secondary)
      if (this.customError) {
        Text(this.customError).fontSize(13).fontColor(this.colors.danger)
      } else if (this.error) {
        Text(this.error).fontColor(this.colors.danger)
        Button($r('app.string.browser_vault_retry')).onClick((): void => { void this.load(); })
      }
      if (this.loading || this.busy) {
        Text(this.loading ? $r('app.string.browser_vault_loading') : $r('app.string.browser_vault_wait'))
          .fontColor(this.colors.secondary)
      } else if (this.rows.length === 0 && !this.error) {
        Text($r('app.string.browser_vault_empty')).fontColor(this.colors.secondary)
      }
      List({ space: 14 }) {
        ForEach(this.rows, (login: BrowserVaultLogin) => {
          ListItem() {
            Column({ space: 6 }) {
              Text(login.label).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
              Text(login.usernameHint).fontSize(13).fontColor(this.colors.secondary)
              Row({ space: 10 }) {
                Button($r('app.string.browser_vault_fill')).height(40).id('browser-vault-fill')
                  .backgroundColor(this.colors.accent).fontColor(this.colors.onAccent).enabled(!this.busy)
                  .onClick((): void => { void this.fill(login, false); })
                if (login.hasTotp) {
                  Button($r('app.string.browser_vault_otp')).height(40).id('browser-vault-otp')
                    .backgroundColor(this.colors.surface).fontColor(this.colors.foreground).enabled(!this.busy)
                    .onClick((): void => { void this.fill(login, true); })
                }
              }
            }.width('100%').alignItems(HorizontalAlign.Start)
          }
        }, (login: BrowserVaultLogin): string => login.id)

        ListItem() {
          Column({ space: 8 }) {
            if (!this.showingSaveForm) {
              Button('保存当前站点登录到凭据库', { type: ButtonType.Normal })
                .width('100%').height(42).borderRadius(10)
                .backgroundColor(this.colors.input).fontColor(this.colors.foreground)
                .enabled(!this.busy)
                .onClick((): void => { this.showingSaveForm = true; })
            } else {
              Text('保存到凭据库').fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
              TextInput({ text: this.saveLabel, placeholder: '名称（可选）' })
                .height(40).backgroundColor(this.colors.input).fontColor(this.colors.foreground)
                .onChange((v: string): void => { this.saveLabel = v; })
              TextInput({ text: this.saveUsername, placeholder: '账号 / 邮箱 / 手机号' })
                .height(40).backgroundColor(this.colors.input).fontColor(this.colors.foreground)
                .onChange((v: string): void => { this.saveUsername = v; })
              TextInput({ text: this.savePassword, placeholder: '密码' })
                .type(InputType.Password).height(40).backgroundColor(this.colors.input).fontColor(this.colors.foreground)
                .onChange((v: string): void => { this.savePassword = v; })
              TextInput({ text: this.saveTotp, placeholder: '2FA TOTP 密钥（可选）' })
                .height(40).backgroundColor(this.colors.input).fontColor(this.colors.foreground)
                .onChange((v: string): void => { this.saveTotp = v; })
              Row({ space: 6 }) {
                Button('仅手动', { type: ButtonType.Normal }).height(32).padding({ left: 10, right: 10 }).borderRadius(16)
                  .backgroundColor(this.savePolicy === 'manual_only' ? this.colors.accent : this.colors.input)
                  .fontColor(this.savePolicy === 'manual_only' ? this.colors.onAccent : this.colors.foreground)
                  .onClick((): void => { this.savePolicy = 'manual_only'; })
                Button('填充前询问', { type: ButtonType.Normal }).height(32).padding({ left: 10, right: 10 }).borderRadius(16)
                  .backgroundColor(this.savePolicy === 'ask' ? this.colors.accent : this.colors.input)
                  .fontColor(this.savePolicy === 'ask' ? this.colors.onAccent : this.colors.foreground)
                  .onClick((): void => { this.savePolicy = 'ask'; })
                Button('自动', { type: ButtonType.Normal }).height(32).padding({ left: 10, right: 10 }).borderRadius(16)
                  .backgroundColor(this.savePolicy === 'auto' ? this.colors.accent : this.colors.input)
                  .fontColor(this.savePolicy === 'auto' ? this.colors.onAccent : this.colors.foreground)
                  .onClick((): void => { this.savePolicy = 'auto'; })
              }
              Row({ space: 8 }) {
                Button('保存', { type: ButtonType.Normal }).height(40).padding({ left: 16, right: 16 }).borderRadius(10)
                  .backgroundColor(this.colors.accent).fontColor(this.colors.onAccent)
                  .enabled(!this.busy && this.saveUsername.trim().length > 0 && this.savePassword.length > 0)
                  .onClick((): void => { void this.saveCurrentSite(); })
                Button('取消', { type: ButtonType.Normal }).height(40).padding({ left: 14, right: 14 }).borderRadius(10)
                  .backgroundColor(this.colors.surface).fontColor(this.colors.foreground)
                  .enabled(!this.busy)
                  .onClick((): void => {
                    this.showingSaveForm = false;
                    this.savePassword = '';
                    this.saveTotp = '';
                  })
              }
            }
          }.width('100%').alignItems(HorizontalAlign.Start).padding({ top: 8 })
        }
      }.layoutWeight(1).width('100%')
    }.padding(20).alignItems(HorizontalAlign.Start).height('100%').width('100%')
  }

  build() {
    if (this.lease) {
      Button({ type: ButtonType.Normal }) {
        Text(this.matchedCount > 0 ? ('🔑 ' + this.matchedCount) : '🔑')
          .fontSize(13)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.matchedCount > 0 ? this.colors.onAccent : this.colors.foreground)
      }
      .id('browser-vault')
      .height(34)
      .padding({ left: 10, right: 10 })
      .borderRadius(17)
      .backgroundColor(this.matchedCount > 0 ? this.colors.accent : this.colors.panel)
      .enabled(!this.busy && !this.live.busyAction)
      .onClick((): void => {
        this.onOpen();
        this.open = true;
        void this.load();
      })
      .bindSheet($$this.open, this.sheet, xopcSheetOptions('large', {
        onWillDismiss: (action: DismissSheetAction): void => { if (!this.busy || !this.lease) action.dismiss(); },
        onDisappear: (): void => {
          this.rows = [];
          this.savePassword = '';
          this.saveTotp = '';
        }
      }))
    }
  }
}
