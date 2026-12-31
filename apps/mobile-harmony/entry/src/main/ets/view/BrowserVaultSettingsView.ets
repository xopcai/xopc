import { LengthMetrics } from '@kit.ArkUI';
import { authenticateBrowserVaultBiometric } from '../common/biometricGate';
import {
  isSensitiveFinancialOrigin,
  vaultPolicyHint,
  vaultPolicyLabel,
} from '../common/browserLiveCoordinate';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import {
  browserLiveAccess,
  BrowserVaultAuditEntry,
  BrowserVaultGenericCredential,
  BrowserVaultKeyProtection,
  BrowserVaultLogin,
  BrowserVaultPersonalDetailKind,
  BrowserVaultPersonalInfo,
  CreateGenericCredentialInput,
  CreatePersonalInfoInput,
  formatBrowserVaultError,
  isVaultConflictOrMissingError,
  parseBrowserVaultApiError,
  UpdateGenericCredentialInput,
  UpdatePersonalInfoInput,
} from '../service/browserLiveAccess';

interface PersonalInfoOwnerGroup {
  owner: string;
  items: BrowserVaultPersonalInfo[];
}

const PERSONAL_DETAIL_KINDS: BrowserVaultPersonalDetailKind[] = [
  'name',
  'phone',
  'email',
  'address',
  'id_number',
  'birth_date',
  'custom',
];

function personalDetailKindLabel(kind: BrowserVaultPersonalDetailKind): string {
  switch (kind) {
    case 'name': return '姓名';
    case 'phone': return '手机号';
    case 'email': return '邮箱';
    case 'address': return '地址';
    case 'id_number': return '证件号';
    case 'birth_date': return '出生日期';
    case 'custom': return '自定义';
  }
}

function normalizePersonalInfoOwnerGroup(raw?: string): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return '本人';
  const lower = trimmed.toLowerCase();
  if (trimmed === '我' || trimmed === '本人' || lower === 'me' || lower === 'self') {
    return '本人';
  }
  return trimmed;
}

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

  // Vault data across all 3 item types + audit log
  @Local entries: BrowserVaultLogin[] = [];
  @Local genericCredentials: BrowserVaultGenericCredential[] = [];
  @Local personalInfoItems: BrowserVaultPersonalInfo[] = [];
  @Local auditEntries: BrowserVaultAuditEntry[] = [];

  @Local searchQuery: string = '';
  @Local updatingId: string = '';
  @Local saving: boolean = false;

  // Site login create form
  @Local showingCreate: boolean = false;
  @Local formOrigin: string = 'https://';
  @Local formLabel: string = '';
  @Local formUsername: string = '';
  @Local formPassword: string = '';
  @Local formTotp: string = '';
  @Local formPolicy: string = 'ask';

  // Generic credential create/edit form
  @Local showingGenericForm: boolean = false;
  @Local editingGenericId: string = '';
  @Local editingGenericRevision: number = 0;
  @Local genericTitle: string = '';
  @Local genericOwner: string = '';
  @Local genericAccount: string = '';
  @Local genericPassword: string = '';
  @Local genericTotp: string = '';
  @Local genericWebsite: string = '';
  @Local genericNotes: string = '';

  // Personal info create/edit form
  @Local showingPersonalForm: boolean = false;
  @Local editingPersonalId: string = '';
  @Local editingPersonalRevision: number = 0;
  @Local personalDetailKind: BrowserVaultPersonalDetailKind = 'name';
  @Local personalOwner: string = '';
  @Local personalFieldLabel: string = '';
  @Local personalValue: string = '';

  aboutToAppear(): void {
    void this.unlockAndLoad();
  }

  aboutToDisappear(): void {
    this.clearSensitiveDrafts();
  }

  private clearSensitiveDrafts(): void {
    this.formPassword = '';
    this.formTotp = '';
    this.genericPassword = '';
    this.genericTotp = '';
    this.personalValue = '';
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

  private async loadData(preserveError: boolean = false): Promise<void> {
    this.loading = true;
    if (!preserveError) {
      this.errorText = '';
    }
    this.noticeText = '';
    this.permissionDenied = false;
    try {
      const list = await browserLiveAccess.vaultListAll();
      this.entries = list.entries;
      this.canManage = list.canManage === true;
      this.keyProtection = list.keyProtection;
      if (this.canManage) {
        try {
          const items = await browserLiveAccess.vaultListItems();
          this.entries = items.logins;
          this.genericCredentials = items.credentials;
          this.personalInfoItems = items.personalInfo;
          if (items.keyProtection) this.keyProtection = items.keyProtection;
          if (this.editingGenericId) {
            const refreshedGeneric = this.genericCredentials.find(
              (it: BrowserVaultGenericCredential): boolean => it.id === this.editingGenericId,
            );
            if (refreshedGeneric) {
              this.editingGenericRevision = refreshedGeneric.revision;
            } else {
              this.closeGenericForm();
            }
          }
          if (this.editingPersonalId) {
            const refreshedPersonal = this.personalInfoItems.find(
              (it: BrowserVaultPersonalInfo): boolean => it.id === this.editingPersonalId,
            );
            if (refreshedPersonal) {
              this.editingPersonalRevision = refreshedPersonal.revision;
            } else {
              this.closePersonalForm();
            }
          }
        } catch (_) {
          // Best-effort secondary load for unified items when gateway only exposes legacy /vault.
        }
        try {
          this.auditEntries = await browserLiveAccess.vaultAudit(50);
        } catch (_) {
          this.auditEntries = [];
        }
      }
    } catch (err) {
      this.canManage = false;
      const vaultErr = parseBrowserVaultApiError(err as Error);
      if (vaultErr.status === 403 || vaultErr.status === 409) {
        this.permissionDenied = true;
        this.errorText = '当前设备暂未开启全局密码本管理权限，接管网页时仍可正常安全填入与保存账号。';
      } else {
        this.errorText = '暂时连不上电脑端，请检查网络后重试。';
      }
    } finally {
      this.loading = false;
    }
  }

  private handleVaultMutationError(err: Error, fallback: string): void {
    this.errorText = formatBrowserVaultError(err, fallback);
    if (isVaultConflictOrMissingError(err)) {
      void this.loadData(true);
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
      e.label.toLowerCase().includes(q)
      || e.origin.toLowerCase().includes(q)
      || e.usernameHint.toLowerCase().includes(q),
    );
  }

  private filteredGenericCredentials(): BrowserVaultGenericCredential[] {
    const q = this.searchQuery.trim().toLowerCase();
    if (!q) return this.genericCredentials;
    return this.genericCredentials.filter((item: BrowserVaultGenericCredential): boolean =>
      item.title.toLowerCase().includes(q)
      || item.owner.toLowerCase().includes(q)
      || (item.accountHint ?? '').toLowerCase().includes(q)
      || (item.website ?? '').toLowerCase().includes(q)
      || (item.boundOrigin ?? '').toLowerCase().includes(q),
    );
  }

  private groupedPersonalInfo(): PersonalInfoOwnerGroup[] {
    const order: string[] = [];
    const buckets: Map<string, BrowserVaultPersonalInfo[]> = new Map<string, BrowserVaultPersonalInfo[]>();
    for (let i = 0; i < this.personalInfoItems.length; i++) {
      const item = this.personalInfoItems[i];
      const owner = normalizePersonalInfoOwnerGroup(item.owner);
      let bucket = buckets.get(owner);
      if (!bucket) {
        bucket = [];
        buckets.set(owner, bucket);
        order.push(owner);
      }
      bucket.push(item);
    }
    const groups: PersonalInfoOwnerGroup[] = [];
    for (let i = 0; i < order.length; i++) {
      const owner = order[i];
      groups.push({ owner, items: buckets.get(owner) ?? [] });
    }
    return groups;
  }

  private async createEntry(): Promise<void> {
    if (this.saving || !this.formUsername.trim() || !this.formPassword) return;
    const financial = this.isCreateOriginFinancial();
    const effectivePolicy = financial && this.formPolicy === 'auto' ? 'manual_only' : this.formPolicy;
    this.saving = true;
    this.errorText = '';
    this.noticeText = '';
    try {
      const created = await browserLiveAccess.vaultCreate(
        this.formOrigin.trim(),
        this.formUsername.trim(),
        this.formPassword,
        effectivePolicy,
        this.formLabel.trim() || undefined,
        this.formTotp.trim() || undefined,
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
      this.handleVaultMutationError(err as Error, '保存失败');
    } finally {
      this.saving = false;
    }
  }

  private async updateEntryPolicy(entry: BrowserVaultLogin, nextPolicy: string): Promise<void> {
    const financial = this.isEntryFinancial(entry);
    if ((entry.policy ?? 'ask') === nextPolicy || (financial && nextPolicy === 'auto') || this.updatingId || this.saving) return;
    this.updatingId = entry.id;
    this.errorText = '';
    this.noticeText = '';
    try {
      const updated = await browserLiveAccess.vaultUpdate(entry.id, nextPolicy);
      this.entries = this.entries.map((item: BrowserVaultLogin): BrowserVaultLogin =>
        item.id === updated.id ? updated : item,
      );
      this.noticeText = '已将「' + entry.label + '」策略设为「' + vaultPolicyLabel(nextPolicy) + '」';
    } catch (err) {
      this.handleVaultMutationError(err as Error, '更新策略失败');
    } finally {
      this.updatingId = '';
    }
  }

  private async removeEntry(id: string): Promise<void> {
    if (this.saving || this.updatingId) return;
    this.saving = true;
    this.errorText = '';
    this.noticeText = '';
    try {
      await browserLiveAccess.vaultDelete(id);
      this.entries = this.entries.filter((item: BrowserVaultLogin): boolean => item.id !== id);
    } catch (err) {
      this.handleVaultMutationError(err as Error, '删除失败');
    } finally {
      this.saving = false;
    }
  }

  private openAddGenericCredential(): void {
    this.editingGenericId = '';
    this.editingGenericRevision = 0;
    this.genericTitle = '';
    this.genericOwner = '我';
    this.genericAccount = '';
    this.genericPassword = '';
    this.genericTotp = '';
    this.genericWebsite = '';
    this.genericNotes = '';
    this.showingGenericForm = true;
  }

  private openEditGenericCredential(item: BrowserVaultGenericCredential): void {
    this.editingGenericId = item.id;
    this.editingGenericRevision = item.revision;
    this.genericTitle = item.title;
    this.genericOwner = item.owner;
    this.genericAccount = '';
    this.genericPassword = '';
    this.genericTotp = '';
    this.genericWebsite = item.website ?? '';
    this.genericNotes = item.notes ?? '';
    this.showingGenericForm = true;
  }

  private closeGenericForm(): void {
    this.showingGenericForm = false;
    this.editingGenericId = '';
    this.editingGenericRevision = 0;
    this.genericTitle = '';
    this.genericOwner = '';
    this.genericAccount = '';
    this.genericPassword = '';
    this.genericTotp = '';
    this.genericWebsite = '';
    this.genericNotes = '';
  }

  private async saveGenericCredential(): Promise<void> {
    if (this.saving || !this.genericTitle.trim()) return;
    this.saving = true;
    this.errorText = '';
    this.noticeText = '';
    try {
      if (this.editingGenericId) {
        const patch: UpdateGenericCredentialInput = {
          revision: this.editingGenericRevision > 0 ? this.editingGenericRevision : undefined,
          title: this.genericTitle.trim(),
        };
        if (this.genericOwner.trim().length > 0) patch.owner = this.genericOwner.trim();
        if (this.genericAccount.length > 0) patch.account = this.genericAccount;
        if (this.genericPassword.length > 0) patch.password = this.genericPassword;
        if (this.genericTotp.trim().length > 0) patch.totpSecret = this.genericTotp.trim();
        patch.website = this.genericWebsite.trim().length > 0 ? this.genericWebsite.trim() : null;
        patch.notes = this.genericNotes.trim().length > 0 ? this.genericNotes.trim() : null;
        const updated = await browserLiveAccess.vaultUpdateGenericCredential(this.editingGenericId, patch);
        this.genericCredentials = this.genericCredentials.map((item: BrowserVaultGenericCredential): BrowserVaultGenericCredential =>
          item.id === updated.id ? updated : item,
        );
        this.noticeText = '已更新通用账密「' + updated.title + '」';
      } else {
        const input: CreateGenericCredentialInput = {
          title: this.genericTitle.trim(),
          owner: this.genericOwner.trim() || '我',
          account: this.genericAccount.length > 0 ? this.genericAccount : undefined,
          password: this.genericPassword.length > 0 ? this.genericPassword : undefined,
          totpSecret: this.genericTotp.trim() || undefined,
          website: this.genericWebsite.trim() || undefined,
          notes: this.genericNotes.trim() || undefined,
        };
        const created = await browserLiveAccess.vaultCreateGenericCredential(input);
        this.genericCredentials = [created, ...this.genericCredentials];
        this.noticeText = '已保存通用账密「' + created.title + '」';
      }
      this.closeGenericForm();
    } catch (err) {
      this.handleVaultMutationError(err as Error, '保存失败');
    } finally {
      this.saving = false;
    }
  }

  private async removeGenericCredential(item: BrowserVaultGenericCredential): Promise<void> {
    if (this.saving) return;
    this.saving = true;
    this.errorText = '';
    this.noticeText = '';
    try {
      await browserLiveAccess.vaultDeleteItem('credential', item.id, item.revision);
      this.genericCredentials = this.genericCredentials.filter(
        (entry: BrowserVaultGenericCredential): boolean => entry.id !== item.id,
      );
    } catch (err) {
      this.handleVaultMutationError(err as Error, '删除失败');
    } finally {
      this.saving = false;
    }
  }

  private openAddPersonalInfo(): void {
    this.editingPersonalId = '';
    this.editingPersonalRevision = 0;
    this.personalDetailKind = 'name';
    this.personalOwner = '';
    this.personalFieldLabel = '';
    this.personalValue = '';
    this.showingPersonalForm = true;
  }

  private openEditPersonalInfo(item: BrowserVaultPersonalInfo): void {
    this.editingPersonalId = item.id;
    this.editingPersonalRevision = item.revision;
    this.personalDetailKind = item.detailKind;
    this.personalOwner = item.owner ?? '';
    this.personalFieldLabel = item.fieldLabel ?? '';
    this.personalValue = '';
    this.showingPersonalForm = true;
  }

  private closePersonalForm(): void {
    this.showingPersonalForm = false;
    this.editingPersonalId = '';
    this.editingPersonalRevision = 0;
    this.personalDetailKind = 'name';
    this.personalOwner = '';
    this.personalFieldLabel = '';
    this.personalValue = '';
  }

  private async savePersonalInfo(): Promise<void> {
    if (this.saving || (!this.editingPersonalId && !this.personalValue.trim())) return;
    this.saving = true;
    this.errorText = '';
    this.noticeText = '';
    try {
      if (this.editingPersonalId) {
        const patch: UpdatePersonalInfoInput = {
          revision: this.editingPersonalRevision > 0 ? this.editingPersonalRevision : undefined,
          owner: this.personalOwner.trim().length > 0 ? this.personalOwner.trim() : null,
          fieldLabel: this.personalFieldLabel.trim().length > 0 ? this.personalFieldLabel.trim() : null,
        };
        if (this.personalValue.trim().length > 0) {
          patch.value = this.personalValue.trim();
        }
        const updated = await browserLiveAccess.vaultUpdatePersonalInfo(this.editingPersonalId, patch);
        this.personalInfoItems = this.personalInfoItems.map((item: BrowserVaultPersonalInfo): BrowserVaultPersonalInfo =>
          item.id === updated.id ? updated : item,
        );
        this.noticeText = '已更新个人资料';
      } else {
        const input: CreatePersonalInfoInput = {
          detailKind: this.personalDetailKind,
          value: this.personalValue.trim(),
          owner: this.personalOwner.trim() || undefined,
          fieldLabel: this.personalFieldLabel.trim() || undefined,
        };
        const created = await browserLiveAccess.vaultCreatePersonalInfo(input);
        this.personalInfoItems = [created, ...this.personalInfoItems];
        this.noticeText = '已保存个人资料';
      }
      this.closePersonalForm();
    } catch (err) {
      this.handleVaultMutationError(err as Error, '保存失败');
    } finally {
      this.saving = false;
    }
  }

  private async removePersonalInfo(item: BrowserVaultPersonalInfo): Promise<void> {
    if (this.saving) return;
    this.saving = true;
    this.errorText = '';
    this.noticeText = '';
    try {
      await browserLiveAccess.vaultDeleteItem('personal_info', item.id, item.revision);
      this.personalInfoItems = this.personalInfoItems.filter(
        (entry: BrowserVaultPersonalInfo): boolean => entry.id !== item.id,
      );
    } catch (err) {
      this.handleVaultMutationError(err as Error, '删除失败');
    } finally {
      this.saving = false;
    }
  }

  private auditActionLabel(action: string): string {
    switch (action) {
      case 'create': return '新增凭据';
      case 'update': return '更新凭据';
      case 'delete': return '删除凭据';
      case 'import_csv': return '批量导入账号';
      case 'fill_password': return '填入账号密码';
      case 'fill_totp': return '填入 2FA 动态码';
      case 'auto_fill_password': return '自动填入密码';
      case 'auto_fill_totp': return '自动填入 2FA';
      case 'bind_credential': return '绑定通用账密';
      case 'fill_personal_info': return '填入个人资料';
      case 'create_personal_info': return '新增个人资料';
      case 'update_personal_info': return '更新个人资料';
      case 'delete_personal_info': return '删除个人资料';
      case 'takeover_save': return '接管时保存账号';
      case 'denied': return '已拦截填入';
      default: return action;
    }
  }

  private genericCredentialSummary(item: BrowserVaultGenericCredential): string {
    const parts: string[] = [];
    if (item.owner) parts.push(item.owner);
    if (item.accountHint) parts.push(item.accountHint);
    if (item.website) parts.push(item.website);
    return parts.join(' · ');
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
    .enabled(!(this.isEntryFinancial(entry) && value === 'auto') && this.updatingId === '' && !this.saving)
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
          Text('所有账号、密码与个人资料均本地加密保存，助手永远无法读取明文密码或动态码密钥。')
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
        // 3-tab bar: 密码箱 / 个人资料 / 使用记录
        Scroll() {
          Row({ space: 8 }) {
            Button('密码箱 (' + (this.entries.length + this.genericCredentials.length).toString() + ')', { type: ButtonType.Normal })
              .id('vault-tab-credentials')
              .height(34).padding({ left: 12, right: 12 }).borderRadius(17).fontSize(13)
              .backgroundColor(this.activeTab === 0 ? this.colors.accent : this.colors.panel)
              .fontColor(this.activeTab === 0 ? this.colors.onAccent : this.colors.foreground)
              .onClick((): void => { this.activeTab = 0; })
            Button('个人资料 (' + this.personalInfoItems.length.toString() + ')', { type: ButtonType.Normal })
              .id('vault-tab-personal-info')
              .height(34).padding({ left: 12, right: 12 }).borderRadius(17).fontSize(13)
              .backgroundColor(this.activeTab === 1 ? this.colors.accent : this.colors.panel)
              .fontColor(this.activeTab === 1 ? this.colors.onAccent : this.colors.foreground)
              .onClick((): void => { this.activeTab = 1; })
            Button('使用记录 (' + this.auditEntries.length.toString() + ')', { type: ButtonType.Normal })
              .id('vault-tab-audit')
              .height(34).padding({ left: 12, right: 12 }).borderRadius(17).fontSize(13)
              .backgroundColor(this.activeTab === 2 ? this.colors.accent : this.colors.panel)
              .fontColor(this.activeTab === 2 ? this.colors.onAccent : this.colors.foreground)
              .onClick((): void => { this.activeTab = 2; })
          }
        }
        .scrollable(ScrollDirection.Horizontal)
        .scrollBar(BarState.Off)
        .width('100%')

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
          TextInput({ text: this.searchQuery, placeholder: '搜索网站、账号或通用账密' })
            .height(40).backgroundColor(this.colors.input).fontColor(this.colors.foreground)
            .borderRadius(10).padding({ left: 12, right: 12 })
            .onChange((v: string): void => { this.searchQuery = v; })

          // Section 1: 站点登录
          Row() {
            Text('站点登录 (' + this.entries.length.toString() + ')')
              .fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
            Blank().layoutWeight(1)
            if (!this.showingCreate) {
              Button('+ 新增网站账号', { type: ButtonType.Normal })
                .height(30).padding({ left: 10, right: 10 }).borderRadius(15).fontSize(12)
                .backgroundColor(this.colors.panel).fontColor(this.colors.accent)
                .onClick((): void => { this.showingCreate = true; })
            }
          }.width('100%').alignItems(VerticalAlign.Center)

          if (this.showingCreate) {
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
                .type(InputType.Password).enableAutoFill(false).height(40).borderRadius(10)
                .backgroundColor(this.colors.input).fontColor(this.colors.foreground)
                .onChange((v: string): void => { this.formPassword = v; })
              TextInput({ text: this.formTotp, placeholder: '2FA 动态码密钥（选填）' })
                .enableAutoFill(false).height(40).borderRadius(10)
                .backgroundColor(this.colors.input).fontColor(this.colors.foreground)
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
                  .enabled(!this.saving && this.formUsername.trim().length > 0 && this.formPassword.length > 0)
                  .onClick((): void => { void this.createEntry(); })
                Button('取消', { type: ButtonType.Normal }).height(38).padding({ left: 14, right: 14 }).borderRadius(10)
                  .backgroundColor(this.colors.surface).fontColor(this.colors.foreground)
                  .enabled(!this.saving)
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
                  .enabled(!this.saving && this.updatingId === '')
                  .onClick((): void => { void this.removeEntry(entry.id); })
              }.width('100%').alignItems(VerticalAlign.Top)

              Row({ space: 6 }) {
                this.entryPolicyChip(entry, 'ask', '每次询问')
                this.entryPolicyChip(entry, 'manual_only', '仅手动')
                this.entryPolicyChip(entry, 'auto', '自动填')
              }.width('100%')

              if (this.isEntryFinancial(entry)) {
                Text('金融网站仅支持每次询问或人工接管时手动填入')
                  .fontSize(11)
                  .fontColor(this.colors.warningForeground)
              }
            }.width('100%').padding(12).borderRadius(12).backgroundColor(this.colors.panel).alignItems(HorizontalAlign.Start)
          }, (entry: BrowserVaultLogin): string => entry.id + ':' + (entry.policy ?? 'ask') + ':' + entry.label + ':' + (entry.hasTotp ? '1' : '0'))

          // Section 2: 通用账密（未绑定）
          Row() {
            Text('通用账密（未绑定） (' + this.genericCredentials.length.toString() + ')')
              .fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
            Blank().layoutWeight(1)
            if (!this.showingGenericForm) {
              Button('+ 新增通用账密', { type: ButtonType.Normal })
                .id('vault-add-generic-btn')
                .height(30).padding({ left: 10, right: 10 }).borderRadius(15).fontSize(12)
                .backgroundColor(this.colors.panel).fontColor(this.colors.accent)
                .onClick((): void => { this.openAddGenericCredential(); })
            }
          }.width('100%').padding({ top: 8 }).alignItems(VerticalAlign.Center)

          if (this.showingGenericForm) {
            Column({ space: 8 }) {
              Text(this.editingGenericId ? '编辑通用账密' : '新增通用账密')
                .fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
              TextInput({ text: this.genericTitle, placeholder: '名称（如：公司邮箱、12306）' })
                .height(40).borderRadius(10).backgroundColor(this.colors.input).fontColor(this.colors.foreground)
                .onChange((v: string): void => { this.genericTitle = v; })
              TextInput({ text: this.genericOwner, placeholder: '归属人（默认：我）' })
                .height(40).borderRadius(10).backgroundColor(this.colors.input).fontColor(this.colors.foreground)
                .onChange((v: string): void => { this.genericOwner = v; })
              TextInput({ text: this.genericAccount, placeholder: this.editingGenericId ? '账号（留空则保持不变）' : '账号 / 邮箱（选填）' })
                .height(40).borderRadius(10).backgroundColor(this.colors.input).fontColor(this.colors.foreground)
                .onChange((v: string): void => { this.genericAccount = v; })
              TextInput({ text: this.genericPassword, placeholder: this.editingGenericId ? '密码（留空则保持不变）' : '密码（选填）' })
                .type(InputType.Password).enableAutoFill(false).height(40).borderRadius(10)
                .backgroundColor(this.colors.input).fontColor(this.colors.foreground)
                .onChange((v: string): void => { this.genericPassword = v; })
              TextInput({ text: this.genericTotp, placeholder: '2FA 动态码密钥（选填）' })
                .enableAutoFill(false).height(40).borderRadius(10)
                .backgroundColor(this.colors.input).fontColor(this.colors.foreground)
                .onChange((v: string): void => { this.genericTotp = v; })
              TextInput({ text: this.genericWebsite, placeholder: '参考网址（选填）' })
                .height(40).borderRadius(10).backgroundColor(this.colors.input).fontColor(this.colors.foreground)
                .onChange((v: string): void => { this.genericWebsite = v; })
              TextInput({ text: this.genericNotes, placeholder: '备注（选填）' })
                .height(40).borderRadius(10).backgroundColor(this.colors.input).fontColor(this.colors.foreground)
                .onChange((v: string): void => { this.genericNotes = v; })

              Row({ space: 8 }) {
                Button('保存', { type: ButtonType.Normal }).height(38).padding({ left: 16, right: 16 }).borderRadius(10)
                  .backgroundColor(this.colors.accent).fontColor(this.colors.onAccent)
                  .enabled(!this.saving && this.genericTitle.trim().length > 0)
                  .onClick((): void => { void this.saveGenericCredential(); })
                Button('取消', { type: ButtonType.Normal }).height(38).padding({ left: 14, right: 14 }).borderRadius(10)
                  .backgroundColor(this.colors.surface).fontColor(this.colors.foreground)
                  .enabled(!this.saving)
                  .onClick((): void => { this.closeGenericForm(); })
              }
            }.width('100%').padding(12).borderRadius(12).backgroundColor(this.colors.panel).alignItems(HorizontalAlign.Start)
          }

          if (this.filteredGenericCredentials().length === 0 && !this.showingGenericForm) {
            Text('暂无未绑定通用账密').fontSize(12).fontColor(this.colors.tertiary)
          } else {
            ForEach(this.filteredGenericCredentials(), (cred: BrowserVaultGenericCredential) => {
              Column({ space: 6 }) {
                Row({ space: 8 }) {
                  Column({ space: 3 }) {
                    Row({ space: 6 }) {
                      Text(cred.title)
                        .fontSize(15)
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.colors.foreground)
                        .maxLines(1)
                        .textOverflow({ overflow: TextOverflow.Ellipsis })
                      if (cred.hasTotp) {
                        Text('2FA')
                          .fontSize(10)
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.colors.accent)
                          .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                          .borderRadius(7)
                          .backgroundColor(this.colors.accentSoft)
                      }
                      if (cred.boundOrigin) {
                        Text('已绑定')
                          .fontSize(10)
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.colors.success)
                          .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                          .borderRadius(7)
                          .backgroundColor(this.colors.grouped)
                      }
                    }.alignItems(VerticalAlign.Center)

                    if (this.genericCredentialSummary(cred)) {
                      Text(this.genericCredentialSummary(cred))
                        .fontSize(12)
                        .fontColor(this.colors.secondary)
                        .maxLines(1)
                        .textOverflow({ overflow: TextOverflow.Ellipsis })
                    }
                    if (cred.boundOrigin) {
                      Text(cred.boundOrigin)
                        .fontSize(11)
                        .fontColor(this.colors.tertiary)
                        .maxLines(1)
                        .textOverflow({ overflow: TextOverflow.Ellipsis })
                    }
                  }.layoutWeight(1).alignItems(HorizontalAlign.Start)

                  Row({ space: 6 }) {
                    Button('编辑', { type: ButtonType.Normal })
                      .height(30).padding({ left: 10, right: 10 }).borderRadius(8).fontSize(12)
                      .backgroundColor(this.colors.surface).fontColor(this.colors.foreground)
                      .enabled(!this.saving)
                      .onClick((): void => { this.openEditGenericCredential(cred); })
                    Button('删除', { type: ButtonType.Normal })
                      .height(30).padding({ left: 10, right: 10 }).borderRadius(8).fontSize(12)
                      .backgroundColor(this.colors.surface).fontColor(this.colors.danger)
                      .enabled(!this.saving)
                      .onClick((): void => { void this.removeGenericCredential(cred); })
                  }
                }.width('100%').alignItems(VerticalAlign.Top)
              }.width('100%').padding(12).borderRadius(12).backgroundColor(this.colors.panel).alignItems(HorizontalAlign.Start)
            }, (cred: BrowserVaultGenericCredential): string => cred.id + '@' + cred.revision)
          }
        } else if (this.activeTab === 1 && this.canManage) {
          // Tab 1: 个人资料
          Row() {
            Text('个人资料（按归属人分组）')
              .fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
            Blank().layoutWeight(1)
            if (!this.showingPersonalForm) {
              Button('+ 新增资料', { type: ButtonType.Normal })
                .id('vault-add-personal-btn')
                .height(30).padding({ left: 10, right: 10 }).borderRadius(15).fontSize(12)
                .backgroundColor(this.colors.panel).fontColor(this.colors.accent)
                .onClick((): void => { this.openAddPersonalInfo(); })
            }
          }.width('100%').alignItems(VerticalAlign.Center)

          if (this.showingPersonalForm) {
            Column({ space: 8 }) {
              Text(this.editingPersonalId ? '编辑个人资料' : '新增个人资料')
                .fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)

              if (!this.editingPersonalId) {
                Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(6), cross: LengthMetrics.vp(6) } }) {
                  ForEach(PERSONAL_DETAIL_KINDS, (kind: BrowserVaultPersonalDetailKind) => {
                    Button(personalDetailKindLabel(kind), { type: ButtonType.Normal })
                      .height(30).padding({ left: 10, right: 10 }).borderRadius(15).fontSize(12)
                      .backgroundColor(this.personalDetailKind === kind ? this.colors.accent : this.colors.input)
                      .fontColor(this.personalDetailKind === kind ? this.colors.onAccent : this.colors.foreground)
                      .onClick((): void => { this.personalDetailKind = kind; })
                  }, (kind: BrowserVaultPersonalDetailKind): string => kind)
                }.width('100%')
              }

              TextInput({ text: this.personalOwner, placeholder: '归属人（选填，留空默认本人，可填家人/同事）' })
                .height(40).borderRadius(10).backgroundColor(this.colors.input).fontColor(this.colors.foreground)
                .onChange((v: string): void => { this.personalOwner = v; })
              TextInput({ text: this.personalFieldLabel, placeholder: '标签名称（选填，如：公司地址、护照号）' })
                .height(40).borderRadius(10).backgroundColor(this.colors.input).fontColor(this.colors.foreground)
                .onChange((v: string): void => { this.personalFieldLabel = v; })
              TextInput({
                text: this.personalValue,
                placeholder: this.editingPersonalId ? '内容（留空则保持不变）' : '内容（将加密保存）',
              })
                .enableAutoFill(false).height(40).borderRadius(10)
                .backgroundColor(this.colors.input).fontColor(this.colors.foreground)
                .onChange((v: string): void => { this.personalValue = v; })

              Row({ space: 8 }) {
                Button('保存', { type: ButtonType.Normal }).height(38).padding({ left: 16, right: 16 }).borderRadius(10)
                  .backgroundColor(this.colors.accent).fontColor(this.colors.onAccent)
                  .enabled(!this.saving && (this.editingPersonalId !== '' || this.personalValue.trim().length > 0))
                  .onClick((): void => { void this.savePersonalInfo(); })
                Button('取消', { type: ButtonType.Normal }).height(38).padding({ left: 14, right: 14 }).borderRadius(10)
                  .backgroundColor(this.colors.surface).fontColor(this.colors.foreground)
                  .enabled(!this.saving)
                  .onClick((): void => { this.closePersonalForm(); })
              }
            }.width('100%').padding(12).borderRadius(12).backgroundColor(this.colors.panel).alignItems(HorizontalAlign.Start)
          }

          if (this.personalInfoItems.length === 0 && !this.loading && !this.showingPersonalForm) {
            Text('暂无个人资料，可提前保存姓名、手机号、地址等以便一键填入表单。')
              .fontSize(13).fontColor(this.colors.secondary)
          } else {
            ForEach(this.groupedPersonalInfo(), (group: PersonalInfoOwnerGroup) => {
              Column({ space: 6 }) {
                Text(group.owner)
                  .fontSize(12)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.secondary)
                  .padding({ top: 4 })

                ForEach(group.items, (item: BrowserVaultPersonalInfo) => {
                  Row({ space: 8 }) {
                    Column({ space: 2 }) {
                      Row({ space: 6 }) {
                        Text(personalDetailKindLabel(item.detailKind))
                          .fontSize(11)
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.colors.accent)
                          .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                          .borderRadius(8)
                          .backgroundColor(this.colors.accentSoft)
                        if (item.fieldLabel) {
                          Text(item.fieldLabel)
                            .fontSize(13)
                            .fontWeight(FontWeight.Medium)
                            .fontColor(this.colors.foreground)
                            .maxLines(1)
                            .textOverflow({ overflow: TextOverflow.Ellipsis })
                        }
                      }.alignItems(VerticalAlign.Center)
                      Text(item.valueHint)
                        .fontSize(13)
                        .fontColor(this.colors.secondary)
                        .maxLines(2)
                        .textOverflow({ overflow: TextOverflow.Ellipsis })
                    }.layoutWeight(1).alignItems(HorizontalAlign.Start)

                    Row({ space: 6 }) {
                      Button('编辑', { type: ButtonType.Normal })
                        .height(30).padding({ left: 10, right: 10 }).borderRadius(8).fontSize(12)
                        .backgroundColor(this.colors.surface).fontColor(this.colors.foreground)
                        .enabled(!this.saving)
                        .onClick((): void => { this.openEditPersonalInfo(item); })
                      Button('删除', { type: ButtonType.Normal })
                        .height(30).padding({ left: 10, right: 10 }).borderRadius(8).fontSize(12)
                        .backgroundColor(this.colors.surface).fontColor(this.colors.danger)
                        .enabled(!this.saving)
                        .onClick((): void => { void this.removePersonalInfo(item); })
                    }
                  }
                  .width('100%')
                  .padding(12)
                  .borderRadius(12)
                  .backgroundColor(this.colors.panel)
                  .alignItems(VerticalAlign.Top)
                }, (item: BrowserVaultPersonalInfo): string => item.id + '@' + item.revision)
              }.width('100%').alignItems(HorizontalAlign.Start)
            }, (group: PersonalInfoOwnerGroup): string => group.owner + ':' + group.items.map((it: BrowserVaultPersonalInfo): string => it.id + '@' + it.revision).join(','))
          }
        } else if (this.activeTab === 2) {
          // Tab 2: 使用记录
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
