import { xopcSheetOptions } from '../common/dialogActions';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { browserLiveAccess, BrowserVaultLogin, XopcBrowserLiveController } from '../service/browserLiveAccess';

@ComponentV2
export struct BrowserVaultButton {
  @Require @Param live: XopcBrowserLiveController;
  @Event onOpen: () => void = (): void => {};
  @Event onNotice: (notice?: Resource) => void = (_notice?: Resource): void => {};
  @Local colors: XopcThemeColors = appThemeColors;
  @Local open: boolean = false;
  @Local busy: boolean = false;
  @Local loading: boolean = false;
  @Local error?: Resource = undefined;
  @Local rows: BrowserVaultLogin[] = [];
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
    this.clearNotice();
  }

  aboutToDisappear(): void {
    this.generation++;
    clearInterval(this.expiryTimer);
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
    const start = Date.now();
    try {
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

  @Builder
  sheet() {
    Column({ space: 12 }) {
      Row() {
        Text($r('app.string.browser_vault_title')).fontSize(20).fontWeight(FontWeight.Bold).fontColor(this.colors.foreground)
        Blank()
        Button($r('app.string.browser_vault_close')).height(44).enabled(!this.busy)
          .backgroundColor(this.colors.surface).fontColor(this.colors.foreground)
          .onClick((): void => { this.open = false; })
      }.width('100%')
      Text(this.live.status?.vaultOrigin ?? '').fontColor(this.colors.foreground).fontWeight(FontWeight.Medium)
      Text($r('app.string.browser_vault_hint')).fontSize(14).fontColor(this.colors.secondary)
      if (this.error) {
        Text(this.error).fontColor(this.colors.danger)
        Button($r('app.string.browser_vault_retry')).onClick((): void => { void this.load(); })
      }
      if (this.loading || this.busy) {
        Text(this.loading ? $r('app.string.browser_vault_loading') : $r('app.string.browser_vault_wait'))
          .fontColor(this.colors.secondary)
      } else if (this.rows.length === 0 && !this.error) {
        Text($r('app.string.browser_vault_empty')).fontColor(this.colors.secondary)
      }
      List({ space: 16 }) {
        ForEach(this.rows, (login: BrowserVaultLogin) => {
          ListItem() {
            Column({ space: 6 }) {
              Text(login.label).fontWeight(FontWeight.Medium)
                .fontColor(this.colors.foreground)
              Text(login.usernameHint).fontSize(14).fontColor(this.colors.secondary)
              Row({ space: 12 }) {
                Button($r('app.string.browser_vault_fill')).height(44).id('browser-vault-fill')
                  .backgroundColor(this.colors.accent).fontColor(this.colors.onAccent).enabled(!this.busy)
                  .onClick((): void => { void this.fill(login, false); })
                if (login.hasTotp) {
                  Button($r('app.string.browser_vault_otp')).height(44).id('browser-vault-otp')
                    .backgroundColor(this.colors.surface).fontColor(this.colors.foreground).enabled(!this.busy)
                    .onClick((): void => { void this.fill(login, true); })
                }
              }
            }.width('100%').alignItems(HorizontalAlign.Start)
          }
        }, (login: BrowserVaultLogin): string => login.id)
      }.layoutWeight(1).width('100%')
    }.padding(20).alignItems(HorizontalAlign.Start).height('100%').width('100%')
  }

  build() {
    if (this.lease) {
      Button($r('app.string.browser_vault_title')).id('browser-vault').height(44)
        .backgroundColor(this.colors.panel).fontColor(this.colors.foreground)
        .enabled(!this.busy && !this.live.busyAction)
        .onClick((): void => {
          this.onOpen();
          this.open = true;
          void this.load();
        })
        .bindSheet($$this.open, this.sheet, xopcSheetOptions('medium', {
          onWillDismiss: (action: DismissSheetAction): void => { if (!this.busy || !this.lease) action.dismiss(); },
          onDisappear: (): void => { this.rows = []; }
        }))
    }
  }
}
