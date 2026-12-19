import { authenticateBrowserVaultBiometric } from '../common/biometricGate';
import {
  isSensitiveFinancialOrigin,
  vaultPolicyHint,
  vaultPolicyLabel,
} from '../common/browserLiveCoordinate';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcHttpError } from '../service/transport';
import {
  browserLiveAccess,
  BrowserVaultAuditEntry,
  BrowserVaultKeyProtection,
  BrowserVaultLogin,
} from '../service/browserLiveAccess';

@ComponentV2
export struct XopcBrowserVaultSettingsView {
  @Local colors: XopcThemeColors = appThemeColors;
  @Local unlocked: boolean = false;
  @Local unlockError: string = '';
  @Local activeTab: number = 0;
  @Local loading: boolean = false;
  @Local errorText: string = '';
  @Local noticeText: string = '';
  @Local permissionDenied: boolean = false;
  @Local canManage: boolean = false;
  @Local keyProtection?: BrowserVaultKeyProtection = undefined;
  @Local entries: BrowserVaultLogin[] = [];
  @Local auditEntries: BrowserVaultAuditEntry[] = [];
  @Local searchQuery: string = '';
  @Local showingCreate: boolean = false;
  @Local updatingId: string = '';
  @Local formOrigin: string = 'https://';
  @Local formLabel: string = '';
  @Local formUsername: string = '';
  @Local formPassword: string = '';
  @Local formTotp: string = '';
  @Local formPolicy: string = 'ask';

  aboutToAppear(): void {
    void this.unlockAndLoad();
  }

  aboutToDisappear(): void {
    this.formPassword = '';
    this.formTotp = '';
  }

  private async unlockAndLoad(): Promise<void> {
    this.unlockError = '';
    const auth = await authenticateBrowserVaultBiometric('验证身份以解锁密码本');
    if (auth.status === 'authenticated') {
      this.unlocked = true;
      await this.loadData();
    } else if (auth.status === 'failed') {
      this.unlockError = auth.message || '身份验证失败';
    }
  }

  private async loadData(): Promise<void> {
    this.loading = true;
    this.errorText = '';
    this.noticeText = '';
    this.permissionDenied = false;
    try {
      const list = await browserLiveAccess.vaultListAll();
      this.entries = list.entries;
      this.canManage = list.canManage === true;
      this.keyProtection = list.keyProtection;
      if (this.canManage) {
        try {
          this.auditEntries = await browserLiveAccess.vaultAudit(50);
        } catch (_) {
          this.auditEntries = [];
        }
      }
    } catch (err) {
      this.canManage = false;
      if (err instanceof XopcHttpError && (err.status === 403 || err.status === 409)) {
        this.permissionDenied = true;
        this.errorText = '当前设备暂未开启全局密码本管理权限，接管网页时仍可正常安全填入与保存账号。';
      } else {
        this.errorText = '无法连接网关加载密码本，请检查网络后重试。';
      }
    } finally {
      this.loading = false;
    }
  }

  private isEntryFinancial(entry: BrowserVaultLogin): boolean {
    return entry.sensitiveOrigin === true || isSensitiveFinancialOrigin(entry.origin);
  }

  private isCreateOriginFinancial(): boolean {
    return isSensitiveFinancialOrigin(this.formOrigin);
  }

  private filteredEntries(): BrowserVaultLogin[] {
    const q = this.searchQuery.trim().toLowerCase();
    if (!q) return this.entries;
    return this.entries.filter((e: BrowserVaultLogin): boolean =>
      e.label.toLowerCase().includes(q) ||
      e.origin.toLowerCase().includes(q) ||
      e.usernameHint.toLowerCase().includes(q)
    );
  }

  private async createEntry(): Promise<void> {
    if (!this.formUsername.trim() || !this.formPassword) return;
    const financial = this.isCreateOriginFinancial();
    const effectivePolicy = financial && this.formPolicy === 'auto' ? 'manual_only' : this.formPolicy;
    this.errorText = '';
    this.noticeText = '';
    try {
      const created = await browserLiveAccess.vaultCreate(
        this.formOrigin.trim(),
        this.formUsername.trim(),
        this.formPassword,
        effectivePolicy,
        this.formLabel.trim() || undefined,
        this.formTotp.trim() || undefined
      );
      this.entries = [created, ...this.entries];
      this.formOrigin = 'https://';
      this.formLabel = '';
      this.formUsername = '';
      this.formPassword = '';
      this.formTotp = '';
      this.formPolicy = 'ask';
      this.showingCreate = false;
      this.noticeText = '已保存「' + created.label + '」到密码本';
    } catch (err) {
      this.errorText = (err as Error).message || '保存失败';
    }
  }

  private async updateEntryPolicy(entry: BrowserVaultLogin, nextPolicy: string): Promise<void> {
    const financial = this.isEntryFinancial(entry);
    if ((entry.policy ?? 'ask') === nextPolicy || (financial && nextPolicy === 'auto') || this.updatingId) return;
    this.updatingId = entry.id;
    this.errorText = '';
    this.noticeText = '';
    try {
      const updated = await browserLiveAccess.vaultUpdate(entry.id, nextPolicy);
      this.entries = this.entries.map((item: BrowserVaultLogin): BrowserVaultLogin =>
        item.id === updated.id ? updated : item
      );
      this.noticeText = '已将「' + entry.label + '」策略设为「' + vaultPolicyLabel(nextPolicy) + '」';
    } catch (err) {
      this.errorText = (err as Error).message || '更新策略失败';
    } finally {
      this.updatingId = '';
    }
  }

  private async removeEntry(id: string): Promise<void> {
    this.errorText = '';
    this.noticeText = '';
    try {
      await browserLiveAccess.vaultDelete(id);
      this.entries = this.entries.filter((item: BrowserVaultLogin): boolean => item.id !== id);
    } catch (err) {
      this.errorText = (err as Error).message || '删除失败';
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

  @Builder
  createPolicyChip(value: string, label: string, blocked: boolean) {
    Button({ type: ButtonType.Normal }) {
      Text(label)
        .fontSize(12)
        .fontWeight(this.formPolicy === value ? FontWeight.Medium : FontWeight.Normal)
        .fontColor(this.formPolicy === value ? this.colors.onAccent : this.colors.foreground)
    }
    .height(30)
    .padding({ left: 10, right: 10 })
    .borderRadius(15)
    .backgroundColor(this.formPolicy === value ? this.colors.accent : this.colors.input)
    .enabled(!blocked)
    .opacity(blocked ? 0.4 : 1)
    .onClick((): void => {
      if (!blocked) {
        this.formPolicy = value;
      }
    })
  }

  @Builder
  entryPolicyChip(entry: BrowserVaultLogin, value: string, label: string) {
    Button({ type: ButtonType.Normal }) {
      Text(label)
        .fontSize(11)
        .fontWeight((entry.policy ?? 'ask') === value ? FontWeight.Medium : FontWeight.Normal)
        .fontColor((entry.policy ?? 'ask') === value ? this.colors.onAccent : this.colors.foreground)
    }
    .height(28)
    .padding({ left: 10, right: 10 })
    .borderRadius(14)
    .backgroundColor((entry.policy ?? 'ask') === value ? this.colors.accent : this.colors.input)
    .enabled(!(this.isEntryFinancial(entry) && value === 'auto') && this.updatingId === '')
    .opacity((this.isEntryFinancial(entry) && value === 'auto') ? 0.4 : 1)
    .onClick((): void => {
      void this.updateEntryPolicy(entry, value);
    })
  }

  build() {
    Column({ space: 12 }) {
      if (!this.unlocked) {
        Column({ space: 12 }) {
          SymbolGlyph($r('sys.symbol.lock')).fontSize(36).fontColor([this.colors.accent])
          Text('验证身份以解锁密码本').fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
          Text('所有账号和密码均本地加密保存，助手永远无法读取明文密码或动态码密钥。')
            .fontSize(13).fontColor(this.colors.secondary).textAlign(TextAlign.Center)
          if (this.unlockError) {
            Text(this.unlockError).fontSize(12).fontColor(this.colors.danger)
          }
          Button('验证身份解锁', { type: ButtonType.Normal })
            .height(42).padding({ left: 20, right: 20 }).borderRadius(12)
            .backgroundColor(this.colors.accent).fontColor(this.colors.onAccent)
            .onClick((): void => { void this.unlockAndLoad(); })
        }.width('100%').padding({ top: 36, bottom: 24, left: 16, right: 16 }).alignItems(HorizontalAlign.Center)
      } else {
        Row({ space: 8 }) {
          Button('已保存账号 (' + this.entries.length + ')', { type: ButtonType.Normal })
            .height(34).padding({ left: 12, right: 12 }).borderRadius(17)
            .backgroundColor(this.activeTab === 0 ? this.colors.accent : this.colors.panel)
            .fontColor(this.activeTab === 0 ? this.colors.onAccent : this.colors.foreground)
            .onClick((): void => { this.activeTab = 0; })
          Button('使用记录 (' + this.auditEntries.length + ')', { type: ButtonType.Normal })
            .height(34).padding({ left: 12, right: 12 }).borderRadius(17)
            .backgroundColor(this.activeTab === 1 ? this.colors.accent : this.colors.panel)
            .fontColor(this.activeTab === 1 ? this.colors.onAccent : this.colors.foreground)
            .onClick((): void => { this.activeTab = 1; })
        }.width('100%')

        Text('按网站控制助手能否填入，金融网站强制禁用自动填入。')
          .fontSize(12)
          .fontColor(this.colors.secondary)

        if (this.noticeText) {
          Text(this.noticeText)
            .fontSize(12)
            .fontColor(this.colors.success)
        }
        if (this.errorText) {
          Text(this.errorText).fontSize(13).fontColor(this.permissionDenied ? this.colors.secondary : this.colors.danger)
          if (!this.permissionDenied) {
            Button('重试', { type: ButtonType.Normal })
              .height(36).padding({ left: 14, right: 14 }).borderRadius(10)
              .backgroundColor(this.colors.panel).fontColor(this.colors.foreground)
              .onClick((): void => { void this.loadData(); })
          }
        }

        if (this.activeTab === 0 && this.canManage) {
          TextInput({ text: this.searchQuery, placeholder: '搜索网站或账号' })
            .height(40).backgroundColor(this.colors.input).fontColor(this.colors.foreground)
            .borderRadius(10).padding({ left: 12, right: 12 })
            .onChange((v: string): void => { this.searchQuery = v; })

          if (!this.showingCreate) {
            Button('新增网站账号', { type: ButtonType.Normal })
              .width('100%').height(40).borderRadius(10)
              .backgroundColor(this.colors.panel).fontColor(this.colors.foreground)
              .onClick((): void => { this.showingCreate = true; })
          } else {
            Column({ space: 8 }) {
              TextInput({ text: this.formOrigin, placeholder: '网址 (https://...)' })
                .height(40).borderRadius(10).backgroundColor(this.colors.input).fontColor(this.colors.foreground)
                .onChange((v: string): void => {
                  this.formOrigin = v;
                  if (isSensitiveFinancialOrigin(v) && this.formPolicy === 'auto') {
                    this.formPolicy = 'manual_only';
                  }
                })
              TextInput({ text: this.formLabel, placeholder: '备注名称（选填）' })
                .height(40).borderRadius(10).backgroundColor(this.colors.input).fontColor(this.colors.foreground)
                .onChange((v: string): void => { this.formLabel = v; })
              TextInput({ text: this.formUsername, placeholder: '账号 / 邮箱' })
                .height(40).borderRadius(10).backgroundColor(this.colors.input).fontColor(this.colors.foreground)
                .onChange((v: string): void => { this.formUsername = v; })
              TextInput({ text: this.formPassword, placeholder: '密码' })
                .type(InputType.Password).height(40).borderRadius(10).backgroundColor(this.colors.input).fontColor(this.colors.foreground)
                .onChange((v: string): void => { this.formPassword = v; })
              TextInput({ text: this.formTotp, placeholder: '2FA 动态码密钥（选填）' })
                .height(40).borderRadius(10).backgroundColor(this.colors.input).fontColor(this.colors.foreground)
                .onChange((v: string): void => { this.formTotp = v; })

              Column({ space: 6 }) {
                Row({ space: 6 }) {
                  Text('填充策略').fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
                  if (this.isCreateOriginFinancial()) {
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
                  this.createPolicyChip('ask', '每次询问', false)
                  this.createPolicyChip('manual_only', '仅手动', false)
                  this.createPolicyChip('auto', '自动填', this.isCreateOriginFinancial())
                }

                Text(this.isCreateOriginFinancial()
                  ? '金融网站仅支持每次询问或人工接管时手动填入。'
                  : vaultPolicyHint(this.formPolicy))
                  .fontSize(11)
                  .fontColor(this.colors.secondary)
              }.width('100%').alignItems(HorizontalAlign.Start).padding({ top: 2 })

              Row({ space: 8 }) {
                Button('保存', { type: ButtonType.Normal }).height(38).padding({ left: 16, right: 16 }).borderRadius(10)
                  .backgroundColor(this.colors.accent).fontColor(this.colors.onAccent)
                  .enabled(this.formUsername.trim().length > 0 && this.formPassword.length > 0)
                  .onClick((): void => { void this.createEntry(); })
                Button('取消', { type: ButtonType.Normal }).height(38).padding({ left: 14, right: 14 }).borderRadius(10)
                  .backgroundColor(this.colors.surface).fontColor(this.colors.foreground)
                  .onClick((): void => { this.showingCreate = false; this.formPassword = ''; this.formTotp = ''; })
              }
            }.width('100%').padding(12).borderRadius(12).backgroundColor(this.colors.panel).alignItems(HorizontalAlign.Start)
          }

          ForEach(this.filteredEntries(), (entry: BrowserVaultLogin) => {
            Column({ space: 8 }) {
              Row({ space: 8 }) {
                Column({ space: 2 }) {
                  Row({ space: 6 }) {
                    Text(entry.label)
                      .fontSize(15)
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.colors.foreground)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis })
                    if (entry.hasTotp) {
                      Text('含 2FA')
                        .fontSize(10)
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.colors.secondary)
                        .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                        .borderRadius(7)
                        .backgroundColor(this.colors.grouped)
                    }
                    if (this.isEntryFinancial(entry)) {
                      Text('金融保护')
                        .fontSize(10)
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.colors.warningForeground)
                        .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                        .borderRadius(7)
                        .backgroundColor(this.colors.warningFill)
                    }
                  }.alignItems(VerticalAlign.Center)
                  Text(entry.origin).fontSize(12).fontColor(this.colors.secondary).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                  Text(entry.usernameHint).fontSize(12).fontColor(this.colors.tertiary)
                }.layoutWeight(1).alignItems(HorizontalAlign.Start)

                Button('删除', { type: ButtonType.Normal })
                  .height(32).padding({ left: 10, right: 10 }).borderRadius(8)
                  .backgroundColor(this.colors.surface).fontColor(this.colors.danger)
                  .onClick((): void => { void this.removeEntry(entry.id); })
              }.width('100%').alignItems(VerticalAlign.Top)

              Row({ space: 6 }) {
                this.entryPolicyChip(entry, 'ask', '每次询问')
                this.entryPolicyChip(entry, 'manual_only', '仅手动')
                this.entryPolicyChip(entry, 'auto', '自动填')
              }.width('100%')

              if (this.isEntryFinancial(entry)) {
                Text('金融网站仅支持人工接管时手动填入')
                  .fontSize(11)
                  .fontColor(this.colors.warningForeground)
              }
            }.width('100%').padding(12).borderRadius(12).backgroundColor(this.colors.panel).alignItems(HorizontalAlign.Start)
          }, (entry: BrowserVaultLogin): string => entry.id)
        } else if (this.activeTab === 1) {
          if (this.auditEntries.length === 0 && !this.loading) {
            Text('暂无使用记录').fontSize(13).fontColor(this.colors.secondary)
          } else {
            ForEach(this.auditEntries, (item: BrowserVaultAuditEntry) => {
              Column({ space: 2 }) {
                Row() {
                  Text(this.auditActionLabel(item.action)).fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
                  Blank()
                  Text(new Date(item.timestamp).toLocaleString()).fontSize(11).fontColor(this.colors.tertiary)
                }.width('100%')
                if (item.origin) {
                  Text(item.origin).fontSize(12).fontColor(this.colors.secondary)
                }
                if (item.actorLabel) {
                  Text(item.actorLabel).fontSize(11).fontColor(this.colors.tertiary)
                }
              }.width('100%').padding(12).borderRadius(12).backgroundColor(this.colors.panel).alignItems(HorizontalAlign.Start)
            }, (item: BrowserVaultAuditEntry): string => item.id)
          }
        }
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }
}
