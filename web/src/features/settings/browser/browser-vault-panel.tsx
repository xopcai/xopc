import * as Dialog from '@radix-ui/react-dialog';
import { browserVaultOrigin, isSensitiveFinancialOrigin } from '@xopcai/gateway-contract';
import { History, KeyRound, Lock, Pencil, Plus, RefreshCw, Search, ShieldAlert, ShieldCheck, Trash2, Upload, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';

import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { PopoverSelect } from '@/components/ui/popover-select';
import { SettingsListSkeleton } from '@/features/settings/settings-loading-skeleton';
import { SETTINGS_SHELL_CONTENT_Z, SETTINGS_SHELL_OVERLAY_Z } from '@/lib/settings-shell-dialog-layer';
import {
  createBrowserVaultEntry,
  deleteBrowserVaultEntry,
  fetchBrowserVaultAudit,
  fetchExternalVaultProviders,
  importBrowserVaultCsv,
  listBrowserVaultEntries,
  updateBrowserVaultEntry,
  vaultErrorText,
  type BrowserVaultAuditAction,
  type BrowserVaultAuditEntry,
  type BrowserVaultEntry,
  type BrowserVaultKeyProtection,
  type BrowserVaultPolicy,
  type ExternalVaultProviderStatus,
} from '@/features/browser/browser-vault-api';

interface FormState {
  id?: string;
  origin: string;
  label: string;
  username: string;
  password: string;
  totpSecret: string;
  removeTotp?: boolean;
  hasTotp?: boolean;
  sensitiveOrigin?: boolean;
  policy: BrowserVaultPolicy;
  notes: string;
}

const EMPTY_FORM: FormState = {
  origin: '',
  label: '',
  username: '',
  password: '',
  totpSecret: '',
  policy: 'ask',
  notes: '',
};

type VaultFilter = 'all' | BrowserVaultPolicy | 'totp';
type VaultTab = 'credentials' | 'audit';

function formatVaultTimestamp(timestamp: number, zh: boolean): string {
  try {
    return new Intl.DateTimeFormat(zh ? 'zh-CN' : 'en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(timestamp));
  } catch {
    return new Date(timestamp).toISOString();
  }
}

function auditActionLabel(action: BrowserVaultAuditAction, zh: boolean): string {
  switch (action) {
    case 'create': return zh ? '新增凭据' : 'Created';
    case 'update': return zh ? '更新凭据' : 'Updated';
    case 'delete': return zh ? '删除凭据' : 'Deleted';
    case 'import_csv': return zh ? '导入 CSV' : 'CSV import';
    case 'fill_password': return zh ? '填入密码' : 'Filled password';
    case 'fill_totp': return zh ? '填入 2FA' : 'Filled 2FA';
    case 'takeover_save': return zh ? '接管保存' : 'Saved in takeover';
    case 'denied': return zh ? '拒绝访问' : 'Denied';
  }
}

export function BrowserVaultPanel({ zh }: { zh: boolean }) {
  const [entries, setEntries] = useState<BrowserVaultEntry[]>([]);
  const [canManage, setCanManage] = useState(false);
  const [keyProtection, setKeyProtection] = useState<BrowserVaultKeyProtection | undefined>();
  const [activeTab, setActiveTab] = useState<VaultTab>('credentials');
  const [policyFilter, setPolicyFilter] = useState<VaultFilter>('all');
  const [auditEntries, setAuditEntries] = useState<BrowserVaultAuditEntry[]>([]);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState('');
  const [loadFailed, setLoadFailed] = useState(false);
  const [csvFile, setCsvFile] = useState<File>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<FormState | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<BrowserVaultEntry | null>(null);
  const [importing, setImporting] = useState(false);
  const [providers, setProviders] = useState<ExternalVaultProviderStatus[]>([]);
  const [notice, setNotice] = useState('');
  const csvInputRef = useRef<HTMLInputElement>(null);

  const lastTrigger = useRef<HTMLElement | null>(null);
  const loadId = useRef(0);
  const load = useCallback(async () => {
    const id = ++loadId.current;
    setLoading(true);
    setError('');
    try {
      const result = await listBrowserVaultEntries();
      if (id !== loadId.current) return;
      setEntries(result.entries);
      setCanManage(result.canManage);
      setKeyProtection(result.keyProtection);
      setLoadFailed(false);
    } catch (err) {
      if (id !== loadId.current) return;
      setLoadFailed(true);
      setCanManage(false);
      setError(vaultErrorText(err, zh));
    } finally {
      if (id === loadId.current) setLoading(false);
    }
  }, [zh]);

  useEffect(() => {
    void load();
    void fetchExternalVaultProviders().then(setProviders).catch(() => {});
  }, [load]);

  const loadAudit = useCallback(async () => {
    setAuditLoading(true);
    setAuditError('');
    try {
      const result = await fetchBrowserVaultAudit(60);
      setAuditEntries(result.entries);
      if (result.keyProtection) setKeyProtection(result.keyProtection);
    } catch (err) {
      setAuditError(vaultErrorText(err, zh));
    } finally {
      setAuditLoading(false);
    }
  }, [zh]);

  useEffect(() => {
    if (activeTab === 'audit' && canManage) {
      void loadAudit();
    }
  }, [activeTab, canManage, loadAudit]);

  const site = browserVaultOrigin(editing?.origin, true);
  const isEditingFinancial = Boolean(editing?.sensitiveOrigin || (site && isSensitiveFinancialOrigin(site)));

  const policyOptions = useMemo(() => {
    const all = [
      { value: 'ask', label: zh ? '每次询问我' : 'Ask every time' },
      { value: 'manual_only', label: zh ? '仅我接管时填入' : 'Only when I take control' },
      { value: 'auto', label: zh ? '允许助手自动填入' : 'Allow automatic fill' },
    ];
    return isEditingFinancial ? all.filter((opt) => opt.value !== 'auto') : all;
  }, [isEditingFinancial, zh]);

  const policyBadge = (policy: BrowserVaultPolicy) => {
    if (policy === 'manual_only') return zh ? '仅手动' : 'Manual';
    if (policy === 'auto') return zh ? '自动填' : 'Auto';
    return zh ? '每次询问' : 'Ask';
  };

  const handleQuickPolicy = async (entry: BrowserVaultEntry, nextPolicy: BrowserVaultPolicy) => {
    if (entry.policy === nextPolicy || (entry.sensitiveOrigin && nextPolicy === 'auto')) return;
    setError('');
    setNotice('');
    try {
      const updated = await updateBrowserVaultEntry(entry.id, { policy: nextPolicy });
      setEntries((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      setNotice(zh ? `已将「${entry.label}」策略设为「${policyBadge(nextPolicy)}」。` : `Policy for ${entry.label} updated.`);
    } catch (err) {
      setError(vaultErrorText(err, zh));
    }
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries.filter((entry) => {
      if (policyFilter === 'totp' && !entry.hasTotp) return false;
      if (policyFilter !== 'all' && policyFilter !== 'totp' && entry.policy !== policyFilter) return false;
      if (!q) return true;
      return entry.origin.toLowerCase().includes(q)
        || entry.label.toLowerCase().includes(q)
        || entry.username.toLowerCase().includes(q);
    });
  }, [entries, policyFilter, query]);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!editing || !site || saving) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      if (editing.id) {
        const updated = await updateBrowserVaultEntry(editing.id, {
          label: editing.label.trim(),
          username: editing.username.trim(),
          ...(editing.password ? { password: editing.password } : {}),
          ...(editing.removeTotp ? { totpSecret: '' } : editing.totpSecret.trim() ? { totpSecret: editing.totpSecret.trim() } : {}),
          policy: editing.policy,
          notes: editing.notes.trim(),
        });
        setEntries((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
        setNotice(zh ? '已更新账号。' : 'Login updated.');
      } else {
        const created = await createBrowserVaultEntry({
          origin: site,
          label: editing.label.trim(),
          username: editing.username.trim(),
          password: editing.password,
          ...(editing.totpSecret.trim() ? { totpSecret: editing.totpSecret.trim() } : {}),
          policy: editing.policy,
          notes: editing.notes.trim() || undefined,
        });
        setEntries((prev) => [created, ...prev]);
        setNotice(zh ? '凭据已加密保存到保险箱。' : 'Credential encrypted and saved to Vault.');
      }
      setQuery('');
      setEditing(null);
    } catch (err) {
      setError(vaultErrorText(err, zh));
    } finally {
      setSaving(false);
    }
  };

  const handleImportCsv = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setNotice('');
    setError('');
    if (!file.size || file.size > 512 * 1024) {
      setError(zh ? '请选择非空的 CSV 文件，最大 512 KB。' : 'Choose a non-empty CSV up to 512 KB.');
      return;
    }
    setCsvFile(file);
  };

  const importCsv = async (file: File) => {
    setCsvFile(undefined);
    setImporting(true);
    setError('');
    setNotice('');
    try {
      const text = await file.text();
      const result = await importBrowserVaultCsv(text, { defaultPolicy: 'ask', onDuplicate: 'skip' });
      const totalSkipped = result.skipped.invalidUrl
        + result.skipped.missingCredentials
        + result.skipped.duplicateInFile
        + result.skipped.duplicateExisting
        + result.skipped.limitReached;
      const reasons = [
        [result.skipped.invalidUrl, zh ? '网址无效' : 'invalid site'],
        [result.skipped.missingCredentials, zh ? '账号或密码缺失' : 'missing login'],
        [result.skipped.duplicateInFile + result.skipped.duplicateExisting, zh ? '重复' : 'duplicate'],
        [result.skipped.limitReached, zh ? '已达上限' : 'vault full'],
      ].filter(([count]) => count).map(([count, reason]) => count + ' ' + reason);
      setNotice([
        zh ? `新增 ${result.imported} 条，跳过 ${totalSkipped} 条` : `${result.imported} imported, ${totalSkipped} skipped`,
        ...reasons,
      ].join(' · '));
      setQuery('');
      await load();
    } catch (err) {
      setError(vaultErrorText(err, zh));
    } finally {
      setImporting(false);
    }
  };

  const handleDelete = async (entry: BrowserVaultEntry) => {
    setDeleting(null);
    setSaving(true);
    setError('');
    setNotice('');
    try {
      await deleteBrowserVaultEntry(entry.id);
      setEntries((prev) => prev.filter((item) => item.id !== entry.id));
      setNotice(zh ? `已删除 ${entry.label}。` : `Deleted ${entry.label}.`);
    } catch (err) {
      setError(vaultErrorText(err, zh));
    } finally {
      setSaving(false);
    }
  };

  const inputClass = 'w-full rounded-lg border border-edge bg-surface-panel px-3 py-2 text-sm text-fg placeholder:text-fg-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent';

  return (
    <section className="rounded-2xl bg-surface-base p-4 sm:p-5" aria-label={zh ? '凭据库' : 'Vault'}>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-[min(100%,18rem)] flex-1 items-start gap-2.5">
          <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl bg-accent/10 text-accent" aria-hidden>
            <KeyRound className="size-4.5" />
          </span>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-fg">{zh ? '凭据库 (Vault)' : 'Vault'}</h2>
              {keyProtection ? (
                <span
                  title={keyProtection.detail}
                  className={`inline-flex h-5 items-center gap-1 rounded-full border px-2 text-[10px] font-medium ${
                    keyProtection.backend === 'os_keychain'
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-success'
                      : 'border-edge bg-surface-inset text-fg-muted'
                  }`}
                >
                  <ShieldCheck className="size-3" aria-hidden />
                  {keyProtection.backend === 'os_keychain'
                    ? (zh ? '系统钥匙串保护' : 'OS Keychain')
                    : (zh ? '本地密钥文件' : 'Local key file')}
                </span>
              ) : null}
            </div>
            <p className="mt-1 text-xs leading-5 text-fg-muted">
              {zh
                ? '密码加密保存在网关设备上。你可以在接管时填入，也可以按网站授权助手。'
                : 'Passwords are encrypted on the gateway device. Fill them during takeover or give your assistant access per site.'}
            </p>
          </div>
        </div>
        {canManage && !loading ? (
          <div className="flex shrink-0 items-center gap-2">
            <input
              ref={csvInputRef}
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              onChange={(event) => { void handleImportCsv(event); }}
            />
            <Button
              type="button"
              variant="secondary"
              className="h-8 gap-1.5 px-3 text-xs"
              disabled={importing || saving}
              onClick={() => csvInputRef.current?.click()}
            >
              <Upload className="size-3.5" aria-hidden />
              {importing ? (zh ? '导入中…' : 'Importing…') : (zh ? '导入 CSV' : 'Import CSV')}
            </Button>
            <Button
              type="button"
              variant="primary"
              className="h-8 gap-1.5 px-3 text-xs"
              disabled={importing || saving}
              onClick={(event) => {
                lastTrigger.current = event.currentTarget;
                setEditing({ ...EMPTY_FORM });
                setNotice('');
                setError('');
              }}
            >
              <Plus className="size-3.5" aria-hidden />
              {zh ? '添加站点凭据' : 'Add credential'}
            </Button>
          </div>
        ) : null}
      </div>

      <Dialog.Root open={!!editing} onOpenChange={open => { if (!open && !saving) { setEditing(null); setError(''); } }}>
        {editing && <Dialog.Portal>
          <Dialog.Overlay className={`xopc-dialog-overlay fixed inset-0 bg-scrim ${SETTINGS_SHELL_OVERLAY_Z}`} />
          <Dialog.Content
            onCloseAutoFocus={event => { event.preventDefault(); lastTrigger.current?.focus(); }}
            onPointerDownOutside={event => event.preventDefault()}
            className={`xopc-dialog-content fixed left-1/2 top-1/2 flex h-[min(34rem,92dvh)] w-[min(34rem,94vw)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-edge bg-surface-overlay text-fg shadow-popover ${SETTINGS_SHELL_CONTENT_Z}`}>
            <header className="flex shrink-0 items-start justify-between gap-3 border-b border-edge-subtle px-5 py-4">
              <div className="min-w-0">
                <Dialog.Title className="font-semibold">
                  {editing.id ? (zh ? '编辑站点凭据' : 'Edit login') : (zh ? '添加站点凭据' : 'Add login')}
                </Dialog.Title>
                <Dialog.Description className="mt-1 [overflow-wrap:anywhere] text-xs text-fg-muted">
                  {editing.id ? editing.origin : (zh ? '仅匹配相同的协议、域名和端口。' : 'Matches the protocol, domain and port.')}
                </Dialog.Description>
              </div>
              <Dialog.Close asChild><Button variant="ghost" className="size-8 p-0" aria-label={zh ? '关闭' : 'Close'} disabled={saving}><X className="size-4" /></Button></Dialog.Close>
            </header>
            <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
              <fieldset disabled={saving} className="min-h-0 min-w-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-5">
                <div className="grid gap-3 sm:grid-cols-2">
                  {!editing.id ? (
                    <label className="block text-xs text-fg">
                      <span className="mb-1 block font-medium">{zh ? '网站地址' : 'Website'}</span>
                      <input
                        type="text"
                        required
                        value={editing.origin}
                        onChange={(event) => {
                          const nextOrigin = event.target.value;
                          const next = browserVaultOrigin(nextOrigin, true);
                          const financial = next && isSensitiveFinancialOrigin(next);
                          setEditing({
                            ...editing,
                            origin: nextOrigin,
                            policy: financial && !isEditingFinancial ? 'manual_only' : editing.policy,
                          });
                        }}
                        placeholder="https://kyfw.12306.cn"
                        maxLength={2048}
                        autoComplete="off"
                        className={inputClass}
                      />
                      {editing.origin && <span className={`mt-1 block break-all text-xs ${site ? 'text-fg-muted' : 'text-danger'}`}>
                        {site ?? (zh ? '请填写 HTTPS 网址或 localhost。' : 'Enter an HTTPS site or localhost.')}
                      </span>}
                    </label>
                  ) : null}
                  <label className="block text-xs text-fg">
                    <span className="mb-1 block font-medium">{zh ? '显示名称（可选）' : 'Label (optional)'}</span>
                    <input
                      type="text"
                      value={editing.label}
                      onChange={(event) => setEditing({ ...editing, label: event.target.value })}
                      placeholder={zh ? '如 12306 个人账号' : 'e.g. Personal account'}
                      autoComplete="off"
                      maxLength={120}
                      className={inputClass}
                    />
                  </label>
                  <label className="block text-xs text-fg">
                    <span className="mb-1 block font-medium">{zh ? '用户名 / 手机号 / 邮箱' : 'Username / email / phone'}</span>
                    <input
                      type="text"
                      required
                      value={editing.username}
                      onChange={(event) => setEditing({ ...editing, username: event.target.value })}
                      autoComplete="off"
                      maxLength={512}
                      className={inputClass}
                    />
                  </label>
                  <label className="block text-xs text-fg">
                    <span className="mb-1 block font-medium">
                      {editing.id
                        ? (zh ? '新密码（留空则保持不变）' : 'New password (leave empty to keep)')
                        : (zh ? '密码' : 'Password')}
                    </span>
                    <input
                      type="password"
                      required={!editing.id}
                      value={editing.password}
                      onChange={(event) => setEditing({ ...editing, password: event.target.value })}
                      placeholder={providers.some((p) => p.id === 'onepassword' && p.installed)
                        ? (zh ? '密码，或 op://vault/item/field' : 'Password or op://vault/item/field')
                        : undefined}
                      autoComplete="off"
                      maxLength={4096}
                      className={inputClass}
                    />
                  </label>
                </div>

                {editing.id ? (
                  <div className="space-y-1.5 text-xs">
                    <span className="block font-medium">{zh ? '助手何时可以填入' : 'When can the assistant fill this login?'}</span>
                    <PopoverSelect
                      ariaLabel={zh ? '填充策略' : 'Autofill policy'}
                      value={editing.policy}
                      options={policyOptions}
                      allowEmpty={false}
                      placeholder={zh ? '选择策略' : 'Choose policy'}
                      onChange={(value) => setEditing({ ...editing, policy: value as BrowserVaultPolicy })}
                    />
                    <p className="text-fg-muted" role="status">
                      {isEditingFinancial && <><ShieldAlert className="mr-1 inline size-3.5" aria-hidden />{zh ? '金融或支付网站不能自动填入。' : 'Automatic fill is disabled on financial sites. '}</>}
                      {editing.policy === 'auto' ? (zh ? '助手可以在这个网站使用此账号，无需再次询问。' : 'Your assistant can use this login here without asking again.')
                        : editing.policy === 'ask' ? (zh ? '每次填入前，你都可以核对网站和账号，再决定是否允许。' : 'Review the site and login before each fill.')
                          : (zh ? '助手不能使用这个账号。接管浏览器后，你可以自己填入。' : 'Only you can fill this login during takeover.')}
                    </p>
                  </div>
                ) : (
                  <p className="text-xs text-fg-muted" role="status">
                    {isEditingFinancial
                      ? <><ShieldAlert className="mr-1 inline size-3.5" aria-hidden />{zh ? '金融或支付网站默认仅支持接管时手动填入。' : 'Financial sites default to manual-only fill during takeover.'}</>
                      : (zh ? '新保存的登录默认在每次填入前确认；确认弹窗中可一键升级为以后自动填入。' : 'New logins ask before filling; you can enable auto-fill directly from the approval prompt.')}
                  </p>
                )}
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="block text-xs text-fg">
                    <div className="mb-1 flex items-center justify-between gap-2">
                      <span className="font-medium">
                        {editing.hasTotp && !editing.removeTotp
                          ? (zh ? '动态码密钥（留空保留）' : '2FA key (blank to keep)')
                          : (zh ? '动态码密钥（选填）' : '2FA key (optional)')}
                      </span>
                      {editing.id && editing.hasTotp ? (
                        <button
                          type="button"
                          onClick={() => setEditing({ ...editing, removeTotp: !editing.removeTotp, totpSecret: '' })}
                          className="text-[11px] text-fg-muted underline hover:text-fg"
                        >
                          {editing.removeTotp ? (zh ? '撤销移除' : 'Undo remove') : (zh ? '移除 2FA' : 'Remove 2FA')}
                        </button>
                      ) : null}
                    </div>
                    <input
                      type="password"
                      aria-label={zh ? '动态码密钥' : '2FA key'}
                      disabled={Boolean(editing.removeTotp)}
                      value={editing.totpSecret}
                      onChange={(event) => setEditing({ ...editing, totpSecret: event.target.value, removeTotp: false })}
                      placeholder={editing.removeTotp ? (zh ? '保存后将移除已配置的 2FA 密钥' : '2FA secret will be removed on save') : 'Base32 / otpauth://'}
                      autoComplete="off"
                      maxLength={512}
                      className={`${inputClass} disabled:opacity-50`}
                    />
                  </div>
                  <label className="block text-xs text-fg">
                    <span className="mb-1 block font-medium">{zh ? '备注（可选）' : 'Notes (optional)'}</span>
                    <input
                      type="text"
                      value={editing.notes}
                      onChange={(event) => setEditing({ ...editing, notes: event.target.value })}
                      placeholder={zh ? '请勿在备注中填写密码' : 'Keep passwords out of notes'}
                      autoComplete="off"
                      maxLength={500}
                      className={inputClass}
                    />
                  </label>
                </div>
              </fieldset>
              <footer className="shrink-0 border-t border-edge-subtle px-5 py-3">
                {error && <p role="alert" className="mb-2 text-xs text-danger">{error}</p>}
                <div className="flex justify-end gap-2">
                  <Dialog.Close asChild><Button disabled={saving}>{zh ? '取消' : 'Cancel'}</Button></Dialog.Close>
                  <Button type="submit" variant="primary" disabled={saving || !site || !editing.username.trim() || (!editing.id && !editing.password)}>
                    {saving ? (zh ? '保存中…' : 'Saving…') : (zh ? '保存' : 'Save')}
                  </Button>
                </div>
              </footer>
            </form>
          </Dialog.Content>
        </Dialog.Portal>}
      </Dialog.Root>

      {canManage && !loading && !loadFailed ? (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-edge-subtle pb-2.5">
          <div className="inline-flex rounded-lg border border-edge bg-surface-inset p-0.5 text-xs" role="tablist" aria-label={zh ? '保险箱视图' : 'Vault views'}>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'credentials'}
              onClick={() => setActiveTab('credentials')}
              className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                activeTab === 'credentials' ? 'bg-surface-base text-fg shadow-xs' : 'text-fg-muted hover:text-fg'
              }`}
            >
              {zh ? `已保存账号 (${entries.length})` : `Saved logins (${entries.length})`}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'audit'}
              onClick={() => setActiveTab('audit')}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition-colors ${
                activeTab === 'audit' ? 'bg-surface-base text-fg shadow-xs' : 'text-fg-muted hover:text-fg'
              }`}
            >
              <History className="size-3" aria-hidden />
              {zh ? '使用记录' : 'History'}
            </button>
          </div>
          {activeTab === 'credentials' && entries.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1">
              {(
                [
                  ['all', zh ? '全部' : 'All'],
                  ['ask', zh ? '每次询问' : 'Ask'],
                  ['manual_only', zh ? '仅手动' : 'Manual'],
                  ['auto', zh ? '自动填' : 'Auto'],
                  ['totp', '2FA'],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setPolicyFilter(value)}
                  className={`h-6 rounded-full border px-2 text-[11px] font-medium transition-colors ${
                    policyFilter === value
                      ? 'border-accent bg-accent/10 text-accent'
                      : 'border-edge-subtle bg-surface-panel text-fg-muted hover:text-fg'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          ) : activeTab === 'audit' ? (
            <Button type="button" variant="ghost" className="h-7 gap-1 px-2 text-xs" disabled={auditLoading} onClick={() => void loadAudit()}>
              <RefreshCw className={`size-3 ${auditLoading ? 'animate-spin' : ''}`} aria-hidden />
              {zh ? '刷新' : 'Refresh'}
            </Button>
          ) : null}
        </div>
      ) : null}

      {activeTab === 'audit' && canManage ? (
        <div className="space-y-2">
          {auditError ? <p role="alert" className="text-xs text-danger">{auditError}</p> : null}
          {auditLoading && auditEntries.length === 0 ? (
            <SettingsListSkeleton rows={3} />
          ) : auditEntries.length === 0 ? (
            <div className="rounded-xl border border-dashed border-edge bg-surface-inset/50 px-4 py-6 text-center text-xs text-fg-muted">
              {zh ? '暂无保险箱操作审计记录。每次填入密码、动态码或修改凭据都会安全记录在此（不含明文）。' : 'No vault audit events yet. Password fills, 2FA fills, and edits are logged here without secrets.'}
            </div>
          ) : (
            <ul className="divide-y divide-edge-subtle rounded-xl border border-edge-subtle bg-surface-panel">
              {auditEntries.map((item) => (
                <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium text-fg">{auditActionLabel(item.action, zh)}</span>
                      <span className={`inline-flex h-4.5 items-center rounded-full px-1.5 text-[10px] font-medium ${
                        item.outcome === 'ok'
                          ? 'bg-emerald-500/10 text-success'
                          : 'bg-rose-500/10 text-danger'
                      }`}>
                        {item.outcome === 'ok' ? (zh ? '已完成' : 'Done') : (zh ? '已拦截' : 'Blocked')}
                      </span>
                      {item.origin ? <span className="truncate text-fg-muted">{item.origin}</span> : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 text-[11px] text-fg-subtle">
                      <span>{item.actorLabel ? `${item.actorKind} · ${item.actorLabel}` : item.actorKind}</span>
                      {item.detail ? <><span>·</span><span>{item.detail}</span></> : null}
                    </div>
                  </div>
                  <span className="shrink-0 tabular-nums text-[11px] text-fg-subtle">
                    {formatVaultTimestamp(item.timestamp, zh)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}

      {activeTab === 'credentials' ? (
      <>
      {(entries.length > 3 || query) && !loadFailed ? (
        <div className="relative mb-3">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-fg-subtle" aria-hidden />
          <input
            type="search"
            aria-label={zh ? '搜索保险箱' : 'Search vault'}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={zh ? '搜索域名、名称或账号…' : 'Search site, label, or username…'}
            className="h-8 w-full rounded-lg border border-edge bg-surface-inset pl-8 pr-3 text-xs text-fg placeholder:text-fg-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          />
        </div>
      ) : null}

      {error && !editing ? <p role="alert" className="mb-3 text-xs text-danger">{error}</p> : null}
      {notice ? <p role="status" className="mb-3 text-xs text-success">{notice}</p> : null}

      {loading ? <SettingsListSkeleton rows={2} /> : loadFailed ? (
        <Button className="h-8 text-xs" onClick={() => void load()}>{zh ? '重新加载' : 'Retry'}</Button>
      ) : filtered.length === 0 ? (
        <div className="rounded-xl border border-dashed border-edge bg-surface-inset/50 px-4 py-6 text-center text-xs text-fg-muted">
          {!canManage && !entries.length ? (zh ? '没有可用账号，请联系管理员添加。' : 'Ask an administrator to add a login.') : entries.length === 0
            ? (zh ? '尚未保存任何站点凭据。点击右上角「添加站点凭据」，或在接管浏览器登录时直接保存到保险箱。' : 'No saved credentials yet. Add one above or save directly from the browser takeover bar.')
            : (zh ? '没有匹配的凭据条目。' : 'No matching credentials.')}
          {query && <Button variant="ghost" className="mx-auto mt-2 flex h-8 text-xs" onClick={() => setQuery('')}>{zh ? '清除搜索' : 'Clear search'}</Button>}
        </div>
      ) : (
        <div className="space-y-2">
          {filtered.map((entry) => (
            <div
              key={entry.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-edge-subtle bg-surface-panel px-3.5 py-2.5"
            >
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="truncate text-sm font-medium text-fg">{entry.label}</span>
                  <span className="inline-flex h-5 shrink-0 items-center rounded-full border border-edge bg-surface-base px-2 text-[10px] font-medium text-fg-muted">
                    {policyBadge(entry.policy)}
                  </span>
                  {entry.hasTotp ? (
                    <span className="inline-flex h-5 shrink-0 items-center rounded-full bg-accent/10 px-2 text-[10px] font-medium text-accent">
                      2FA
                    </span>
                  ) : null}
                  {entry.sensitiveOrigin ? (
                    <span className="inline-flex h-5 shrink-0 items-center gap-1 rounded-full bg-amber-500/12 px-2 text-[10px] font-medium text-warning">
                      <ShieldAlert className="size-2.5" aria-hidden />
                      {zh ? '金融保护' : 'Financial'}
                    </span>
                  ) : null}
                </div>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-fg-muted">
                  <span className="inline-flex items-center gap-1 truncate">
                    <Lock className="size-3 shrink-0 opacity-70" aria-hidden />
                    <span className="truncate">{entry.origin}</span>
                  </span>
                  <span aria-hidden>·</span>
                  <span className="truncate">{entry.usernameHint}</span>
                  {entry.lastUsedAt ? (
                    <>
                      <span aria-hidden>·</span>
                      <span className="truncate text-fg-subtle">
                        {zh ? `最近使用 ${formatVaultTimestamp(entry.lastUsedAt, zh)}` : `Used ${formatVaultTimestamp(entry.lastUsedAt, zh)}`}
                      </span>
                    </>
                  ) : null}
                </div>
                {canManage ? (
                  <div className="flex flex-wrap items-center gap-1.5 pt-1.5">
                    {(['ask', 'manual_only', 'auto'] as const).map((option) => {
                      const blocked = Boolean(entry.sensitiveOrigin && option === 'auto');
                      const selected = entry.policy === option;
                      return (
                        <button
                          key={option}
                          type="button"
                          disabled={blocked}
                          title={blocked ? (zh ? '金融网站不支持自动填入' : 'Financial sites do not allow auto-fill') : undefined}
                          onClick={() => void handleQuickPolicy(entry, option)}
                          className={`h-6 rounded-md border px-2 text-[11px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                            selected
                              ? 'border-accent/40 bg-accent-soft text-accent-fg'
                              : 'border-edge bg-surface-base text-fg-muted hover:bg-surface-hover hover:text-fg'
                          }`}
                        >
                          {policyBadge(option)}
                        </button>
                      );
                    })}
                    {entry.sensitiveOrigin ? (
                      <span className="text-[11px] text-warning-fg">
                        {zh ? '金融网站仅支持人工接管时手动填入' : 'Financial sites require manual fill'}
                      </span>
                    ) : null}
                  </div>
                ) : null}
                {entry.notes ? <p className="truncate text-[11px] text-fg-subtle">{entry.notes}</p> : null}
              </div>
              {canManage && <div className="flex shrink-0 items-center gap-1">
                <button disabled={saving || importing}
                  type="button"
                  onClick={(event) => {
                    lastTrigger.current = event.currentTarget;
                    setEditing({
                      id: entry.id,
                      origin: entry.origin,
                      label: entry.label,
                      username: entry.username,
                      password: '',
                      totpSecret: '',
                      hasTotp: entry.hasTotp,
                      sensitiveOrigin: entry.sensitiveOrigin,
                      policy: entry.policy,
                      notes: entry.notes ?? '',
                    });
                    setNotice('');
                    setError('');
                  }}
                  className="inline-flex size-8 items-center justify-center rounded-lg text-fg-muted hover:bg-surface-hover hover:text-fg"
                  aria-label={zh ? '编辑凭据' : 'Edit credential'}
                  aria-description={entry.label}
                  title={zh ? '编辑凭据' : 'Edit credential'}
                >
                  <Pencil className="size-3.5" aria-hidden />
                </button>
                <button
                  type="button"
                  disabled={saving || importing}
                  onClick={() => setDeleting(entry)}
                  className="inline-flex size-8 items-center justify-center rounded-lg text-fg-muted hover:bg-surface-hover hover:text-danger"
                  aria-label={zh ? '删除凭据' : 'Delete credential'}
                  aria-description={entry.label}
                  title={zh ? '删除凭据' : 'Delete credential'}
                >
                  <Trash2 className="size-3.5" aria-hidden />
                </button>
              </div>}
            </div>
          ))}
        </div>
      )}
      </>
      ) : null}

      {providers.length > 0 ? (
        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-edge-subtle pt-3 text-[11px] text-fg-muted">
          <span className="font-medium text-fg-subtle">{zh ? '外部密码管理器 CLI：' : 'External Vault CLIs:'}</span>
          {providers.map((provider) => (
            <span
              key={provider.id}
              title={provider.hint}
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 ${
                provider.installed
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-success'
                  : 'border-edge-subtle bg-surface-inset text-fg-subtle'
              }`}
            >
              <span>{provider.name}</span>
              <span>{provider.installed ? (provider.version ? `(${provider.version})` : (zh ? '已检测' : 'Detected')) : (zh ? '未安装' : 'Not installed')}</span>
            </span>
          ))}
        </div>
      ) : null}

      <ConfirmDialog
        open={!!csvFile}
        title={zh ? '导入账号到保险箱' : 'Import logins into the vault'}
        description={zh
          ? `「${csvFile?.name}」中的明文账号和密码将发送到当前网关并加密保存。请确认信任该网关。重复账号会跳过，金融网站默认仅手动填入。导入后请妥善处理原文件。`
          : `Plaintext logins in “${csvFile?.name}” will be sent to this gateway for encrypted storage. Continue only if you trust it. Duplicates are skipped. Financial sites default to manual fill. Secure the original file afterwards.`}
        confirmLabel={zh ? '导入' : 'Import'}
        cancelLabel={zh ? '取消' : 'Cancel'}
        onCancel={() => setCsvFile(undefined)}
        onConfirm={() => { if (csvFile) void importCsv(csvFile); }}
      />
      <ConfirmDialog
        open={Boolean(deleting)}
        title={zh ? '删除站点凭据' : 'Delete saved credential'}
        description={deleting
          ? (zh ? `确定从保险箱永久删除「${deleting.label}」（${deleting.origin}）？删除后不可恢复。` : `Permanently delete "${deleting.label}" (${deleting.origin}) from the Vault? This cannot be undone.`)
          : ''}
        destructive
        confirmLabel={zh ? '删除' : 'Delete'}
        cancelLabel={zh ? '取消' : 'Cancel'}
        onCancel={() => setDeleting(null)}
        onConfirm={() => { if (deleting) void handleDelete(deleting); }}
      />
    </section>
  );
}
