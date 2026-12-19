import { authenticateBrowserVaultBiometric } from '../common/biometricGate';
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
  @Local permissionDenied: boolean = false;
  @Local canManage: boolean = false;
  @Local keyProtection?: BrowserVaultKeyProtection = undefined;
  @Local entries: BrowserVaultLogin[] = [];
  @Local auditEntries: BrowserVaultAuditEntry[] = [];
  @Local searchQuery: string = '';
  @Local showingCreate: boolean = false;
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
    const auth = await authenticateBrowserVaultBiometric('验证身份以解锁浏览器凭据库');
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
        this.errorText = '当前移动设备未开启全局凭据库管理权限（vault.manage），接管浏览器时仍可使用安全填充与即时保存。';
      } else {
        this.errorText = '无法连接网关加载凭据库，请检查网络后重试。';
      }
    } finally {
      this.loading = false;
    }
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
    this.errorText = '';
    try {
      const created = await browserLiveAccess.vaultCreate(
        this.formOrigin.trim(),
        this.formUsername.trim(),
        this.formPassword,
        this.formPolicy,
        this.formLabel.trim() || undefined,
        this.formTotp.trim() || undefined
      );
      this.entries = [created, ...this.entries];
      this.formOrigin = 'https://';
      this.formLabel = '';
      this.formUsername = '';
      this.formPassword = '';
      this.formTotp = '';
      this.showingCreate = false;
    } catch (err) {
      this.errorText = (err as Error).message || '保存失败';
    }
  }

  private async removeEntry(id: string): Promise<void> {
    try {
      await browserLiveAccess.vaultDelete(id);
      this.entries = this.entries.filter((item: BrowserVaultLogin): boolean => item.id !== id);
    } catch (err) {
      this.errorText = (err as Error).message || '删除失败';
    }
  }

  private auditActionLabel(action: string): string {
    switch (action) {
      case 'fill_password': return '填充账号密码';
      case 'fill_totp': return '填入 2FA 验证码';
      case 'takeover_save': return '接管期保存凭据';
      case 'create': return '新增凭据';
      case 'update': return '更新凭据';
      case 'delete': return '删除凭据';
      case 'import_csv': return 'CSV 批量导入';
      default: return action;
    }
  }

  build() {
    Column({ space: 12 }) {
      if (!this.unlocked) {
        Column({ space: 12 }) {
          SymbolGlyph($r('sys.symbol.lock')).fontSize(36).fontColor([this.colors.accent])
          Text('验证身份以解锁浏览器凭据库').fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
          Text('所有密码全程 AES-256-GCM 加密存储，AI 永远无法读取明文密码或 2FA 密钥。')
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
          Button('已保存凭据 (' + this.entries.length + ')', { type: ButtonType.Normal })
            .height(34).padding({ left: 12, right: 12 }).borderRadius(17)
            .backgroundColor(this.activeTab === 0 ? this.colors.accent : this.colors.panel)
            .fontColor(this.activeTab === 0 ? this.colors.onAccent : this.colors.foreground)
            .onClick((): void => { this.activeTab = 0; })
          Button('使用审计 (' + this.auditEntries.length + ')', { type: ButtonType.Normal })
            .height(34).padding({ left: 12, right: 12 }).borderRadius(17)
            .backgroundColor(this.activeTab === 1 ? this.colors.accent : this.colors.panel)
            .fontColor(this.activeTab === 1 ? this.colors.onAccent : this.colors.foreground)
            .onClick((): void => { this.activeTab = 1; })
        }.width('100%')

        if (this.keyProtection) {
          Text(this.keyProtection.detail).fontSize(12).fontColor(this.colors.secondary)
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
          TextInput({ text: this.searchQuery, placeholder: '搜索站点或账号' })
            .height(40).backgroundColor(this.colors.input).fontColor(this.colors.foreground)
            .borderRadius(10).padding({ left: 12, right: 12 })
            .onChange((v: string): void => { this.searchQuery = v; })

          if (!this.showingCreate) {
            Button('新增网站凭据', { type: ButtonType.Normal })
              .width('100%').height(40).borderRadius(10)
              .backgroundColor(this.colors.panel).fontColor(this.colors.foreground)
              .onClick((): void => { this.showingCreate = true; })
          } else {
            Column({ space: 8 }) {
              TextInput({ text: this.formOrigin, placeholder: '网址 (https://...)' })
                .height(40).backgroundColor(this.colors.input).fontColor(this.colors.foreground)
                .onChange((v: string): void => { this.formOrigin = v; })
              TextInput({ text: this.formLabel, placeholder: '名称（可选）' })
                .height(40).backgroundColor(this.colors.input).fontColor(this.colors.foreground)
                .onChange((v: string): void => { this.formLabel = v; })
              TextInput({ text: this.formUsername, placeholder: '账号 / 邮箱' })
                .height(40).backgroundColor(this.colors.input).fontColor(this.colors.foreground)
                .onChange((v: string): void => { this.formUsername = v; })
              TextInput({ text: this.formPassword, placeholder: '密码' })
                .type(InputType.Password).height(40).backgroundColor(this.colors.input).fontColor(this.colors.foreground)
                .onChange((v: string): void => { this.formPassword = v; })
              TextInput({ text: this.formTotp, placeholder: '2FA TOTP 密钥（可选）' })
                .height(40).backgroundColor(this.colors.input).fontColor(this.colors.foreground)
                .onChange((v: string): void => { this.formTotp = v; })
              Row({ space: 8 }) {
                Button('保存', { type: ButtonType.Normal }).height(38).padding({ left: 16, right: 16 }).borderRadius(10)
                  .backgroundColor(this.colors.accent).fontColor(this.colors.onAccent)
                  .onClick((): void => { void this.createEntry(); })
                Button('取消', { type: ButtonType.Normal }).height(38).padding({ left: 14, right: 14 }).borderRadius(10)
                  .backgroundColor(this.colors.surface).fontColor(this.colors.foreground)
                  .onClick((): void => { this.showingCreate = false; this.formPassword = ''; this.formTotp = ''; })
              }
            }.width('100%').padding(12).borderRadius(12).backgroundColor(this.colors.panel)
          }

          ForEach(this.filteredEntries(), (entry: BrowserVaultLogin) => {
            Row({ space: 8 }) {
              Column({ space: 2 }) {
                Text(entry.label).fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
                Text(entry.origin).fontSize(12).fontColor(this.colors.secondary)
                Text(entry.usernameHint + (entry.hasTotp ? ' · 2FA' : '')).fontSize(12).fontColor(this.colors.tertiary)
              }.layoutWeight(1).alignItems(HorizontalAlign.Start)
              Button('删除', { type: ButtonType.Normal })
                .height(34).padding({ left: 10, right: 10 }).borderRadius(8)
                .backgroundColor(this.colors.surface).fontColor(this.colors.danger)
                .onClick((): void => { void this.removeEntry(entry.id); })
            }.width('100%').padding(12).borderRadius(12).backgroundColor(this.colors.panel)
          }, (entry: BrowserVaultLogin): string => entry.id)
        } else if (this.activeTab === 1) {
          if (this.auditEntries.length === 0 && !this.loading) {
            Text('暂无凭据使用审计记录').fontSize(13).fontColor(this.colors.secondary)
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
