import { authenticateBrowserVaultBiometric } from '../common/biometricGate';
import {
  isSensitiveFinancialOrigin,
  vaultPolicyHint,
  vaultPolicyLabel,
} from '../common/browserLiveCoordinate';
import { xopcSheetOptions } from '../common/dialogActions';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import {
  browserLiveAccess,
  BrowserVaultAuditEntry,
  BrowserVaultLogin,
  XopcBrowserLiveController,
} from '../service/browserLiveAccess';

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
  @Local activeTab: number = 0;
  @Local auditLoading: boolean = false;
  @Local auditEntries: BrowserVaultAuditEntry[] = [];
  @Local auditUnavailable: boolean = false;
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

  private isFinancialSite(): boolean {
    const origin = this.live.status?.vaultOrigin ?? '';
    if (isSensitiveFinancialOrigin(origin)) return true;
    return this.rows.some((row: BrowserVaultLogin): boolean => row.sensitiveOrigin === true);
  }

  @Monitor('lease')
  reset(): void {
    this.generation++;
    this.open = false;
    this.busy = false;
    this.rows = [];
    this.auditEntries = [];
    this.activeTab = 0;
    this.showingSaveForm = false;
    this.savePassword = '';
    this.saveTotp = '';
    this.clearNotice();
  }

  @Monitor('openTrigger')
  onOpenTriggerChanged(): void {
    if (this.openTrigger > 0 && this.lease && !this.open && !this.busy) {
      this.onOpen();
      this.activeTab = 0;
      this.showingSaveForm = false;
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

  private async loadAudit(): Promise<void> {
    const token = this.generation;
    this.auditLoading = true;
    this.auditUnavailable = false;
    try {
      const items = await browserLiveAccess.vaultAudit(20);
      if (this.generation === token) {
        this.auditEntries = items;
      }
    } catch (_) {
      if (this.generation === token) {
        this.auditEntries = [];
        this.auditUnavailable = true;
      }
    } finally {
      if (this.generation === token) this.auditLoading = false;
    }
  }

  private auditActionLabel(action: string): string {
    switch (action) {
      case 'fill_password': return '填入账号密码';
      case 'fill_totp': return '填入 2FA 动态码';
      case 'takeover_save':
      case 'create': return '保存新账号';
      case 'update': return '更新填充策略';
      case 'delete': return '删除账号';
      case 'import_csv': return '批量导入账号';
      case 'denied': return '已拦截填入';
      default: return action;
    }
  }

  private async fill(login: BrowserVaultLogin, otp: boolean, skipBiometric: boolean = false): Promise<void> {
    const st = this.live.status;
    if (!this.lease || st?.vaultOrigin !== login.origin || !st || (this.busy && !skipBiometric) || !this.open) return;
    const token = this.generation;
    const manageBusy = !skipBiometric;
    if (manageBusy) this.busy = true;
    this.error = undefined;
    this.customError = '';
    try {
      if (!skipBiometric) {
        const auth = await authenticateBrowserVaultBiometric(
          otp ? '验证身份以填入 2FA 动态码' : '验证身份以填入账号密码'
        );
        if (token !== this.generation) return;
        if (auth.status !== 'authenticated') {
          if (auth.status === 'failed' && auth.message) this.customError = auth.message;
          return;
        }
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
        const end = start + (result.remainingSeconds ?? 30) * 1000;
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
      if (manageBusy && token === this.generation) this.busy = false;
    }
  }

  private async saveCurrentSite(fillAfter: boolean): Promise<void> {
    const st = this.live.status;
    if (!this.lease || !st?.vaultOrigin || this.busy) return;
    const username = this.saveUsername.trim();
    const password = this.savePassword;
    if (!username || !password) return;
    const financial = this.isFinancialSite();
    const effectivePolicy = financial && this.savePolicy === 'auto' ? 'manual_only' : this.savePolicy;
    const token = this.generation;
    this.busy = true;
    this.error = undefined;
    this.customError = '';
    try {
      const auth = await authenticateBrowserVaultBiometric('验证身份以保存账号到密码本');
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
        effectivePolicy,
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
      if (fillAfter) {
        await this.fill(created, false, true);
      }
    } catch (err) {
      if (token === this.generation) {
        this.customError = (err as Error).message || '保存失败';
      }
    } finally {
      if (token === this.generation) this.busy = false;
    }
  }

  private openSaveForm(): void {
    this.error = undefined;
    this.customError = '';
    this.savePolicy = this.isFinancialSite() ? 'manual_only' : 'ask';
    this.showingSaveForm = true;
  }

  @Builder
  policyChip(value: string, label: string, blocked: boolean) {
    Button({ type: ButtonType.Normal }) {
      Text(label)
        .fontSize(12)
        .fontWeight(this.savePolicy === value ? FontWeight.Medium : FontWeight.Normal)
        .fontColor(this.savePolicy === value ? this.colors.onAccent : this.colors.foreground)
    }
    .height(32)
    .padding({ left: 12, right: 12 })
    .borderRadius(16)
    .backgroundColor(this.savePolicy === value ? this.colors.accent : this.colors.input)
    .enabled(!this.busy && !blocked)
    .opacity(blocked ? 0.4 : 1)
    .onClick((): void => {
      if (!blocked) {
        this.savePolicy = value;
      }
    })
  }

  @Builder
  sheet() {
    Column({ space: 12 }) {
      Row({ space: 8 }) {
        if (this.showingSaveForm) {
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph($r('sys.symbol.chevron_left')).fontSize(16).fontColor([this.colors.foreground])
          }
          .width(34).height(34).padding(0).backgroundColor(this.colors.surface)
          .enabled(!this.busy)
          .onClick((): void => {
            this.showingSaveForm = false;
            this.savePassword = '';
            this.saveTotp = '';
            this.customError = '';
          })
        }
        Column({ space: 2 }) {
          Text(this.showingSaveForm ? '保存新账号' : $r('app.string.browser_vault_title'))
            .fontSize(19)
            .fontWeight(FontWeight.Bold)
            .fontColor(this.colors.foreground)
          Text(this.live.status?.vaultOrigin ?? '')
            .fontSize(12)
            .fontColor(this.colors.secondary)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)

        Button($r('app.string.browser_vault_close'))
          .height(36)
          .enabled(!this.busy)
          .backgroundColor(this.colors.surface)
          .fontColor(this.colors.foreground)
          .onClick((): void => { this.open = false; })
      }.width('100%').alignItems(VerticalAlign.Center)

      if (!this.showingSaveForm) {
        Row({ space: 8 }) {
          Button('已保存 (' + this.rows.length + ')', { type: ButtonType.Normal })
            .id('browser-vault-tab-saved')
            .height(32)
            .padding({ left: 12, right: 12 })
            .borderRadius(16)
            .fontSize(12)
            .backgroundColor(this.activeTab === 0 ? this.colors.accent : this.colors.panel)
            .fontColor(this.activeTab === 0 ? this.colors.onAccent : this.colors.foreground)
            .onClick((): void => { this.activeTab = 0; })

          Button('使用记录', { type: ButtonType.Normal })
            .id('browser-vault-tab-audit')
            .height(32)
            .padding({ left: 12, right: 12 })
            .borderRadius(16)
            .fontSize(12)
            .backgroundColor(this.activeTab === 1 ? this.colors.accent : this.colors.panel)
            .fontColor(this.activeTab === 1 ? this.colors.onAccent : this.colors.foreground)
            .onClick((): void => {
              this.activeTab = 1;
              void this.loadAudit();
            })
        }.width('100%')
      }

      if (this.customError) {
        Text(this.customError).fontSize(13).fontColor(this.colors.danger)
      } else if (this.error) {
        Row({ space: 8 }) {
          Text(this.error).fontSize(13).fontColor(this.colors.danger).layoutWeight(1)
          Button($r('app.string.browser_vault_retry')).height(32).onClick((): void => { void this.load(); })
        }.width('100%').alignItems(VerticalAlign.Center)
      }

      if (this.showingSaveForm) {
        Scroll() {
          Column({ space: 10 }) {
            TextInput({ text: this.saveUsername, placeholder: '账号 / 邮箱 / 手机号' })
              .height(42).borderRadius(10).backgroundColor(this.colors.input).fontColor(this.colors.foreground)
              .onChange((v: string): void => { this.saveUsername = v; })
            TextInput({ text: this.savePassword, placeholder: '密码' })
              .type(InputType.Password).height(42).borderRadius(10).backgroundColor(this.colors.input).fontColor(this.colors.foreground)
              .onChange((v: string): void => { this.savePassword = v; })
            TextInput({ text: this.saveLabel, placeholder: '备注名称（选填，例如：财务主账号）' })
              .height(42).borderRadius(10).backgroundColor(this.colors.input).fontColor(this.colors.foreground)
              .onChange((v: string): void => { this.saveLabel = v; })
            TextInput({ text: this.saveTotp, placeholder: '2FA 动态码密钥（选填）' })
              .height(42).borderRadius(10).backgroundColor(this.colors.input).fontColor(this.colors.foreground)
              .onChange((v: string): void => { this.saveTotp = v; })

            Column({ space: 6 }) {
              Row({ space: 6 }) {
                Text('填充策略').fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
                if (this.isFinancialSite()) {
                  Text('金融保护')
                    .fontSize(11)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.colors.warningForeground)
                    .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                    .borderRadius(8)
                    .backgroundColor(this.colors.warningFill)
                }
              }.alignItems(VerticalAlign.Center)

              Row({ space: 6 }) {
                this.policyChip('ask', '每次询问', false)
                this.policyChip('manual_only', '仅手动', false)
                this.policyChip('auto', '自动填', this.isFinancialSite())
              }

              Text(this.isFinancialSite()
                ? '金融/支付类网站不支持自动填入，仅支持每次询问或仅手动。'
                : vaultPolicyHint(this.savePolicy))
                .fontSize(12)
                .fontColor(this.colors.secondary)
            }.width('100%').alignItems(HorizontalAlign.Start).padding({ top: 4 })

            Row({ space: 10 }) {
              Button('保存并填入', { type: ButtonType.Normal })
                .id('browser-vault-save-and-fill')
                .layoutWeight(1)
                .height(42)
                .borderRadius(10)
                .backgroundColor(this.colors.accent)
                .fontColor(this.colors.onAccent)
                .enabled(!this.busy && this.saveUsername.trim().length > 0 && this.savePassword.length > 0)
                .onClick((): void => { void this.saveCurrentSite(true); })

              Button('仅保存', { type: ButtonType.Normal })
                .id('browser-vault-save-only')
                .layoutWeight(1)
                .height(42)
                .borderRadius(10)
                .backgroundColor(this.colors.input)
                .fontColor(this.colors.foreground)
                .enabled(!this.busy && this.saveUsername.trim().length > 0 && this.savePassword.length > 0)
                .onClick((): void => { void this.saveCurrentSite(false); })
            }.width('100%').padding({ top: 6 })
          }.width('100%').alignItems(HorizontalAlign.Start)
        }.layoutWeight(1).width('100%')
      } else if (this.activeTab === 1) {
        if (this.auditLoading) {
          Text('正在加载使用记录…').fontSize(13).fontColor(this.colors.secondary)
        } else if (this.auditUnavailable) {
          Text('暂未开启全局密码本管理权限，当前设备可继续安全填入。').fontSize(13).fontColor(this.colors.secondary)
        } else if (this.auditEntries.length === 0) {
          Text('暂无使用记录').fontSize(13).fontColor(this.colors.secondary)
        } else {
          List({ space: 10 }) {
            ForEach(this.auditEntries, (item: BrowserVaultAuditEntry) => {
              ListItem() {
                Column({ space: 3 }) {
                  Row() {
                    Text(this.auditActionLabel(item.action))
                      .fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
                    Blank()
                    Text(new Date(item.timestamp).toLocaleString())
                      .fontSize(11).fontColor(this.colors.tertiary)
                  }.width('100%')
                  if (item.origin) {
                    Text(item.origin).fontSize(12).fontColor(this.colors.secondary).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                  }
                  if (item.actorLabel) {
                    Text(item.actorLabel).fontSize(11).fontColor(this.colors.tertiary)
                  }
                }
                .width('100%')
                .padding(10)
                .borderRadius(10)
                .backgroundColor(this.colors.panel)
                .alignItems(HorizontalAlign.Start)
              }
            }, (item: BrowserVaultAuditEntry): string => item.id)
          }.layoutWeight(1).width('100%')
        }
      } else {
        if (this.loading || this.busy) {
          Text(this.loading ? $r('app.string.browser_vault_loading') : $r('app.string.browser_vault_wait'))
            .fontSize(13)
            .fontColor(this.colors.secondary)
        } else if (this.rows.length === 0 && !this.error) {
          Text($r('app.string.browser_vault_empty')).fontSize(13).fontColor(this.colors.secondary)
        }

        List({ space: 10 }) {
          ForEach(this.rows, (login: BrowserVaultLogin) => {
            ListItem() {
              Column({ space: 8 }) {
                Row({ space: 6 }) {
                  Text(login.label)
                    .fontSize(15)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.colors.foreground)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                  Text(vaultPolicyLabel(login.policy))
                    .fontSize(11)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.colors.secondary)
                    .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                    .borderRadius(8)
                    .backgroundColor(this.colors.grouped)
                  if (login.sensitiveOrigin) {
                    Text('金融保护')
                      .fontSize(11)
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.colors.warningForeground)
                      .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                      .borderRadius(8)
                      .backgroundColor(this.colors.warningFill)
                  }
                }.width('100%').alignItems(VerticalAlign.Center)

                Text(login.usernameHint + (login.hasTotp ? ' · 含 2FA' : ''))
                  .fontSize(13)
                  .fontColor(this.colors.secondary)

                Row({ space: 8 }) {
                  Button($r('app.string.browser_vault_fill'))
                    .height(38)
                    .id('browser-vault-fill')
                    .layoutWeight(1)
                    .borderRadius(10)
                    .backgroundColor(this.live.focus?.autocomplete === 'one-time-code' && login.hasTotp
                      ? this.colors.input : this.colors.accent)
                    .fontColor(this.live.focus?.autocomplete === 'one-time-code' && login.hasTotp
                      ? this.colors.foreground : this.colors.onAccent)
                    .enabled(!this.busy)
                    .onClick((): void => { void this.fill(login, false); })

                  if (login.hasTotp) {
                    Button($r('app.string.browser_vault_otp'))
                      .height(38)
                      .id('browser-vault-otp')
                      .layoutWeight(1)
                      .borderRadius(10)
                      .backgroundColor(this.live.focus?.autocomplete === 'one-time-code'
                        ? this.colors.accent : this.colors.input)
                      .fontColor(this.live.focus?.autocomplete === 'one-time-code'
                        ? this.colors.onAccent : this.colors.foreground)
                      .enabled(!this.busy)
                      .onClick((): void => { void this.fill(login, true); })
                  }
                }.width('100%')
              }
              .width('100%')
              .padding(12)
              .borderRadius(12)
              .backgroundColor(this.colors.panel)
              .alignItems(HorizontalAlign.Start)
            }
          }, (login: BrowserVaultLogin): string => login.id)
        }.layoutWeight(1).width('100%')

        Column({ space: 6 }) {
          Button('保存新账号', { type: ButtonType.Normal })
            .id('browser-vault-open-save')
            .width('100%')
            .height(42)
            .borderRadius(10)
            .backgroundColor(this.colors.input)
            .fontColor(this.colors.foreground)
            .enabled(!this.busy)
            .onClick((): void => { this.openSaveForm(); })

          Text('填入前需面容或指纹确认，密码不进入聊天。')
            .fontSize(12)
            .fontColor(this.colors.secondary)
            .width('100%')
            .textAlign(TextAlign.Center)
        }.width('100%')
      }
    }.padding(20).alignItems(HorizontalAlign.Start).height('100%').width('100%')
  }

  build() {
    if (this.lease) {
      Button({ type: ButtonType.Normal }) {
        Row({ space: 4 }) {
          SymbolGlyph($r('sys.symbol.lock'))
            .fontSize(12)
            .fontColor([this.matchedCount > 0 ? this.colors.onAccent : this.colors.foreground])
          if (this.matchedCount > 0) {
            Text(String(this.matchedCount))
              .fontSize(12)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.onAccent)
          }
        }.alignItems(VerticalAlign.Center)
      }
      .id('browser-vault')
      .height(32)
      .padding({ left: 9, right: 9 })
      .borderRadius(10)
      .backgroundColor(this.matchedCount > 0 ? this.colors.accent : this.colors.panel)
      .accessibilityText($r('app.string.browser_vault_title'))
      .enabled(!this.busy && !this.live.busyAction)
      .onClick((): void => {
        this.onOpen();
        this.activeTab = 0;
        this.showingSaveForm = false;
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
