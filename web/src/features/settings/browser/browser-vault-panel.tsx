import * as Dialog from '@radix-ui/react-dialog';
import {
  browserVaultOrigin,
  isSensitiveFinancialOrigin,
  type BrowserVaultPersonalDetailKind,
} from '@xopcai/gateway-contract';
import { History, KeyRound, Lock, Pencil, Plus, RefreshCw, Search, ShieldAlert, ShieldCheck, Trash2, Upload, UserRound, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';

import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { PopoverSelect } from '@/components/ui/popover-select';
import { SettingsListSkeleton } from '@/features/settings/settings-loading-skeleton';
import { SETTINGS_SHELL_CONTENT_Z, SETTINGS_SHELL_OVERLAY_Z } from '@/lib/settings-shell-dialog-layer';
import {
  createBrowserVaultEntry,
  createBrowserVaultGenericCredential,
  createBrowserVaultPersonalInfo,
  deleteBrowserVaultEntry,
  deleteBrowserVaultItem,
  fetchBrowserVaultAudit,
  fetchExternalVaultProviders,
  importBrowserVaultCsv,
  listBrowserVaultEntries,
  listBrowserVaultItems,
  updateBrowserVaultEntry,
  updateBrowserVaultGenericCredential,
  updateBrowserVaultPersonalInfo,
  vaultErrorText,
  type BrowserVaultAuditAction,
  type BrowserVaultAuditEntry,
  type BrowserVaultEntry,
  type BrowserVaultGenericCredential,
  type BrowserVaultKeyProtection,
  type BrowserVaultPersonalInfo,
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
type VaultTab = 'credentials' | 'personal' | 'audit';

interface GenericCredFormState {
  id?: string;
  revision?: number;
  title: string;
  owner: string;
  account: string;
  password: string;
  totpSecret: string;
  website: string;
  notes: string;
}

interface PersonalInfoFormState {
  id?: string;
  revision?: number;
  detailKind: BrowserVaultPersonalDetailKind;
  value: string;
  owner: string;
  fieldLabel: string;
}

function personalDetailKindLabel(kind: BrowserVaultPersonalDetailKind, zh: boolean): string {
  switch (kind) {
    case 'name': return zh ? '姓名' : 'Name';
    case 'phone': return zh ? '手机号' : 'Phone';
    case 'email': return zh ? '邮箱' : 'Email';
    case 'address': return zh ? '地址' : 'Address';
    case 'id_number': return zh ? '证件号' : 'ID number';
    case 'birth_date': return zh ? '出生日期' : 'Birth date';
    case 'custom': return zh ? '自定义' : 'Custom';
  }
}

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
    case 'auto_fill_password': return zh ? '自动填入密码' : 'Auto-filled password';
    case 'auto_fill_totp': return zh ? '自动填入 2FA' : 'Auto-filled 2FA';
    case 'bind_credential': return zh ? '绑定通用账密' : 'Bound credential';
    case 'fill_personal_info': return zh ? '填入个人资料' : 'Filled personal info';
    case 'create_personal_info': return zh ? '新增个人资料' : 'Added personal info';
    case 'update_personal_info': return zh ? '更新个人资料' : 'Updated personal info';
    case 'delete_personal_info': return zh ? '删除个人资料' : 'Deleted personal info';
    case 'takeover_save': return zh ? '接管保存' : 'Saved in takeover';
    case 'denied': return zh ? '拒绝访问' : 'Denied';
  }
}

export function BrowserVaultPanel({ zh }: { zh: boolean }) {
  const [entries, setEntries] = useState<BrowserVaultEntry[]>([]);
  const [genericCredentials, setGenericCredentials] = useState<BrowserVaultGenericCredential[]>([]);
  const [personalInfoItems, setPersonalInfoItems] = useState<BrowserVaultPersonalInfo[]>([]);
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
  const [editingGeneric, setEditingGeneric] = useState<GenericCredFormState | null>(null);
  const [editingPersonal, setEditingPersonal] = useState<PersonalInfoFormState | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<BrowserVaultEntry | null>(null);
  const [deletingGeneric, setDeletingGeneric] = useState<BrowserVaultGenericCredential | null>(null);
  const [deletingPersonal, setDeletingPersonal] = useState<BrowserVaultPersonalInfo | null>(null);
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
      if (result.canManage) {
        void listBrowserVaultItems()
          .then((items) => {
            if (id !== loadId.current) return;
            setGenericCredentials(items.credentials ?? []);
            setPersonalInfoItems(items.personalInfo ?? []);
          })
          .catch(() => {
            // Best-effort secondary load for generic credentials & personal info.
          });
      }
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

  const handleSaveGeneric = async (event: FormEvent) => {
    event.preventDefault();
    if (!editingGeneric || !editingGeneric.title.trim() || saving) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      if (editingGeneric.id) {
        const updated = await updateBrowserVaultGenericCredential(editingGeneric.id, {
          revision: editingGeneric.revision,
          title: editingGeneric.title.trim(),
          owner: editingGeneric.owner.trim() || 'self',
          ...(editingGeneric.account.trim() ? { account: editingGeneric.account.trim() } : {}),
          ...(editingGeneric.password ? { password: editingGeneric.password } : {}),
          ...(editingGeneric.totpSecret.trim() ? { totpSecret: editingGeneric.totpSecret.trim() } : {}),
          website: editingGeneric.website.trim() || null,
          notes: editingGeneric.notes.trim() || null,
        });
        setGenericCredentials((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
        setNotice(zh ? '已更新通用账密。' : 'Credential updated.');
      } else {
        const created = await createBrowserVaultGenericCredential({
          title: editingGeneric.title.trim(),
          owner: editingGeneric.owner.trim() || 'self',
          ...(editingGeneric.account.trim() ? { account: editingGeneric.account.trim() } : {}),
          ...(editingGeneric.password ? { password: editingGeneric.password } : {}),
          ...(editingGeneric.totpSecret.trim() ? { totpSecret: editingGeneric.totpSecret.trim() } : {}),
          ...(editingGeneric.website.trim() ? { website: editingGeneric.website.trim() } : {}),
          ...(editingGeneric.notes.trim() ? { notes: editingGeneric.notes.trim() } : {}),
        });
        setGenericCredentials((prev) => [created, ...prev]);
        setNotice(zh ? '通用账密已加密保存到保险箱。' : 'Credential encrypted and saved to Vault.');
      }
      setEditingGeneric(null);
    } catch (err) {
      setError(vaultErrorText(err, zh));
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteGeneric = async (item: BrowserVaultGenericCredential) => {
    setDeletingGeneric(null);
    setSaving(true);
    setError('');
    setNotice('');
    try {
      await deleteBrowserVaultItem('credential', item.id, item.revision);
      setGenericCredentials((prev) => prev.filter((c) => c.id !== item.id));
      setNotice(zh ? `已删除 ${item.title}。` : `Deleted ${item.title}.`);
    } catch (err) {
      setError(vaultErrorText(err, zh));
    } finally {
      setSaving(false);
    }
  };

  const handleSavePersonal = async (event: FormEvent) => {
    event.preventDefault();
    if (!editingPersonal || saving) return;
    if (!editingPersonal.id && !editingPersonal.value.trim()) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      if (editingPersonal.id) {
        const updated = await updateBrowserVaultPersonalInfo(editingPersonal.id, {
          revision: editingPersonal.revision,
          ...(editingPersonal.value.trim() ? { value: editingPersonal.value.trim() } : {}),
          owner: editingPersonal.owner.trim() || null,
          fieldLabel: editingPersonal.fieldLabel.trim() || null,
        });
        setPersonalInfoItems((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
        setNotice(zh ? '已更新个人资料。' : 'Personal detail updated.');
      } else {
        const created = await createBrowserVaultPersonalInfo({
          detailKind: editingPersonal.detailKind,
          value: editingPersonal.value.trim(),
          ...(editingPersonal.owner.trim() ? { owner: editingPersonal.owner.trim() } : {}),
          ...(editingPersonal.fieldLabel.trim() ? { fieldLabel: editingPersonal.fieldLabel.trim() } : {}),
        });
        setPersonalInfoItems((prev) => [created, ...prev.filter((item) => item.id !== created.id)]);
        setNotice(zh ? '个人资料已加密保存到保险箱。' : 'Personal detail encrypted and saved to Vault.');
      }
      setEditingPersonal(null);
    } catch (err) {
      setError(vaultErrorText(err, zh));
    } finally {
      setSaving(false);
    }
  };

  const handleDeletePersonal = async (item: BrowserVaultPersonalInfo) => {
    setDeletingPersonal(null);
    setSaving(true);
    setError('');
    setNotice('');
    try {
      await deleteBrowserVaultItem('personal_info', item.id, item.revision);
      setPersonalInfoItems((prev) => prev.filter((p) => p.id !== item.id));
      setNotice(zh ? '已删除个人资料条目。' : 'Deleted personal detail.');
    } catch (err) {
      setError(vaultErrorText(err, zh));
    } finally {
      setSaving(false);
    }
  };

  const personalInfoGroups = useMemo(() => {
    const groups = new Map<string, BrowserVaultPersonalInfo[]>();
    for (const item of personalInfoItems) {
      const owner = item.owner?.trim() || (zh ? '本人' : 'Self');
      const existing = groups.get(owner) ?? [];
      existing.push(item);
      groups.set(owner, existing);
    }
    return [...groups.entries()];
  }, [personalInfoItems, zh]);

  const personalDetailKindOptions = useMemo(
    () => (['name', 'phone', 'email', 'address', 'id_number', 'birth_date', 'custom'] as const).map((k) => ({
      value: k,
      label: personalDetailKindLabel(k, zh),
    })),
    [zh],
  );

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
              {zh ? `密码箱 (${entries.length + genericCredentials.length})` : `Passwords (${entries.length + genericCredentials.length})`}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'personal'}
              onClick={() => setActiveTab('personal')}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition-colors ${
                activeTab === 'personal' ? 'bg-surface-base text-fg shadow-xs' : 'text-fg-muted hover:text-fg'
              }`}
            >
              <UserRound className="size-3" aria-hidden />
              {zh ? `个人资料 (${personalInfoItems.length})` : `Personal info (${personalInfoItems.length})`}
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

      {activeTab === 'personal' && canManage ? (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs text-fg-muted">
              {zh
                ? '保存常用姓名、手机号、邮箱、地址等资料，网页表单需要时可一键选择填入，无需重复输入。'
                : 'Store frequently used names, phones, emails, and addresses for one-click selection in browser forms.'}
            </p>
            <Button
              type="button"
              variant="primary"
              className="h-8 shrink-0 gap-1.5 px-3 text-xs"
              disabled={saving}
              onClick={() => {
                setEditingPersonal({ detailKind: 'name', value: '', owner: '', fieldLabel: '' });
                setNotice('');
                setError('');
              }}
            >
              <Plus className="size-3.5" aria-hidden />
              {zh ? '添加个人资料' : 'Add personal detail'}
            </Button>
          </div>
          {error && !editingPersonal ? <p role="alert" className="text-xs text-danger">{error}</p> : null}
          {notice ? <p role="status" className="text-xs text-success">{notice}</p> : null}
          {personalInfoItems.length === 0 ? (
            <div className="rounded-xl border border-dashed border-edge bg-surface-inset/50 px-4 py-6 text-center text-xs text-fg-muted">
              {zh ? '尚未保存个人资料。点击右上角「添加个人资料」，或在聊天填写网页表单时勾选保存。' : 'No personal details saved yet. Add one above or save directly when filling a browser form.'}
            </div>
          ) : (
            <div className="space-y-3">
              {personalInfoGroups.map(([owner, groupItems]) => (
                <div key={owner} className="space-y-1.5">
                  <h3 className="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">{owner}</h3>
                  <div className="space-y-1.5">
                    {groupItems.map((item) => (
                      <div
                        key={item.id}
                        className="flex items-center justify-between gap-2 rounded-xl border border-edge-subtle bg-surface-panel px-3.5 py-2.5"
                      >
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex items-center gap-1.5">
                            <span className="inline-flex h-5 shrink-0 items-center rounded-full border border-edge bg-surface-base px-2 text-[10px] font-medium text-fg-muted">
                              {personalDetailKindLabel(item.detailKind, zh)}
                            </span>
                            {item.fieldLabel ? (
                              <span className="truncate text-xs font-medium text-fg">{item.fieldLabel}</span>
                            ) : null}
                          </div>
                          <p className="truncate text-xs text-fg-muted">{item.valueHint}</p>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => {
                              setEditingPersonal({
                                id: item.id,
                                revision: item.revision,
                                detailKind: item.detailKind,
                                value: '',
                                owner: item.owner ?? '',
                                fieldLabel: item.fieldLabel ?? '',
                              });
                              setNotice('');
                              setError('');
                            }}
                            className="inline-flex size-8 items-center justify-center rounded-lg text-fg-muted hover:bg-surface-hover hover:text-fg"
                            aria-label={zh ? '编辑个人资料' : 'Edit personal detail'}
                          >
                            <Pencil className="size-3.5" aria-hidden />
                          </button>
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => setDeletingPersonal(item)}
                            className="inline-flex size-8 items-center justify-center rounded-lg text-fg-muted hover:bg-surface-hover hover:text-danger"
                            aria-label={zh ? '删除个人资料' : 'Delete personal detail'}
                          >
                            <Trash2 className="size-3.5" aria-hidden />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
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

      {canManage && !loading && !loadFailed ? (
        <div className="mt-5 space-y-2.5 border-t border-edge-subtle pt-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-semibold text-fg">
                {zh ? `通用账密 (${genericCredentials.length})` : `Unbound credentials (${genericCredentials.length})`}
              </h3>
              <p className="mt-0.5 text-[11px] text-fg-muted">
                {zh
                  ? '尚未绑定具体域名的账号密码，在网页登录卡片中确认域名绑定后即可填入。'
                  : 'Credentials not yet bound to an exact origin; confirm domain binding before first fill.'}
              </p>
            </div>
            <Button
              type="button"
              variant="secondary"
              className="h-7 shrink-0 gap-1 px-2.5 text-xs"
              disabled={saving}
              onClick={() => {
                setEditingGeneric({ title: '', owner: 'self', account: '', password: '', totpSecret: '', website: '', notes: '' });
                setNotice('');
                setError('');
              }}
            >
              <Plus className="size-3.5" aria-hidden />
              {zh ? '添加通用账密' : 'Add unbound'}
            </Button>
          </div>
          {genericCredentials.length > 0 ? (
            <div className="space-y-2">
              {genericCredentials.map((cred) => (
                <div
                  key={cred.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-edge-subtle bg-surface-panel px-3.5 py-2.5"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-sm font-medium text-fg">{cred.title}</span>
                      {cred.boundOrigin ? (
                        <span className="inline-flex h-5 items-center rounded-full bg-emerald-500/10 px-2 text-[10px] font-medium text-success">
                          {zh ? '已绑定' : 'Bound'}
                        </span>
                      ) : (
                        <span className="inline-flex h-5 items-center rounded-full border border-edge bg-surface-base px-2 text-[10px] font-medium text-fg-muted">
                          {zh ? '未绑定域名' : 'Unbound'}
                        </span>
                      )}
                      {cred.hasTotp ? (
                        <span className="inline-flex h-5 items-center rounded-full bg-accent/10 px-2 text-[10px] font-medium text-accent">
                          2FA
                        </span>
                      ) : null}
                    </div>
                    <p className="truncate text-xs text-fg-muted">
                      {[cred.accountHint, cred.boundOrigin ?? cred.website, cred.owner].filter(Boolean).join(' · ')}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => {
                        setEditingGeneric({
                          id: cred.id,
                          revision: cred.revision,
                          title: cred.title,
                          owner: cred.owner,
                          account: '',
                          password: '',
                          totpSecret: '',
                          website: cred.website ?? '',
                          notes: cred.notes ?? '',
                        });
                        setNotice('');
                        setError('');
                      }}
                      className="inline-flex size-8 items-center justify-center rounded-lg text-fg-muted hover:bg-surface-hover hover:text-fg"
                      aria-label={zh ? '编辑通用账密' : 'Edit unbound credential'}
                    >
                      <Pencil className="size-3.5" aria-hidden />
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => setDeletingGeneric(cred)}
                      className="inline-flex size-8 items-center justify-center rounded-lg text-fg-muted hover:bg-surface-hover hover:text-danger"
                      aria-label={zh ? '删除通用账密' : 'Delete unbound credential'}
                    >
                      <Trash2 className="size-3.5" aria-hidden />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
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

      <Dialog.Root open={!!editingGeneric} onOpenChange={(open) => { if (!open && !saving) { setEditingGeneric(null); setError(''); } }}>
        {editingGeneric ? (
          <Dialog.Portal>
            <Dialog.Overlay className={`xopc-dialog-overlay fixed inset-0 bg-scrim ${SETTINGS_SHELL_OVERLAY_Z}`} />
            <Dialog.Content
              onPointerDownOutside={(event) => event.preventDefault()}
              className={`xopc-dialog-content fixed left-1/2 top-1/2 flex h-[min(32rem,92dvh)] w-[min(32rem,94vw)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-edge bg-surface-overlay text-fg shadow-popover ${SETTINGS_SHELL_CONTENT_Z}`}
            >
              <header className="flex shrink-0 items-start justify-between gap-3 border-b border-edge-subtle px-5 py-4">
                <div className="min-w-0">
                  <Dialog.Title className="font-semibold">
                    {editingGeneric.id ? (zh ? '编辑通用账密' : 'Edit unbound credential') : (zh ? '添加通用账密' : 'Add unbound credential')}
                  </Dialog.Title>
                  <Dialog.Description className="mt-1 text-xs text-fg-muted">
                    {zh ? '可在网页登录时按需绑定域名并填入。' : 'Bind to a site origin upon first confirmation in chat.'}
                  </Dialog.Description>
                </div>
                <Dialog.Close asChild><Button variant="ghost" className="size-8 p-0" aria-label={zh ? '关闭' : 'Close'} disabled={saving}><X className="size-4" /></Button></Dialog.Close>
              </header>
              <form onSubmit={(event) => void handleSaveGeneric(event)} className="flex min-h-0 flex-1 flex-col">
                <fieldset disabled={saving} className="min-h-0 flex-1 space-y-3.5 overflow-y-auto p-5">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="block text-xs text-fg">
                      <span className="mb-1 block font-medium">{zh ? '名称' : 'Title'}</span>
                      <input type="text" required value={editingGeneric.title} onChange={(e) => setEditingGeneric({ ...editingGeneric, title: e.target.value })} placeholder={zh ? '如 公司邮箱' : 'e.g. Work Email'} autoComplete="off" className={inputClass} />
                    </label>
                    <label className="block text-xs text-fg">
                      <span className="mb-1 block font-medium">{zh ? '归属人' : 'Owner'}</span>
                      <input type="text" value={editingGeneric.owner} onChange={(e) => setEditingGeneric({ ...editingGeneric, owner: e.target.value })} placeholder="self" autoComplete="off" className={inputClass} />
                    </label>
                    <label className="block text-xs text-fg">
                      <span className="mb-1 block font-medium">{editingGeneric.id ? (zh ? '新账号（留空保持）' : 'New account (blank to keep)') : (zh ? '账号' : 'Account')}</span>
                      <input type="text" value={editingGeneric.account} onChange={(e) => setEditingGeneric({ ...editingGeneric, account: e.target.value })} autoComplete="off" className={inputClass} />
                    </label>
                    <label className="block text-xs text-fg">
                      <span className="mb-1 block font-medium">{editingGeneric.id ? (zh ? '新密码（留空保持）' : 'New password (blank to keep)') : (zh ? '密码' : 'Password')}</span>
                      <input type="password" value={editingGeneric.password} onChange={(e) => setEditingGeneric({ ...editingGeneric, password: e.target.value })} autoComplete="off" className={inputClass} />
                    </label>
                    <label className="block text-xs text-fg">
                      <span className="mb-1 block font-medium">{zh ? '参考网址（可选）' : 'Website hint (optional)'}</span>
                      <input type="text" value={editingGeneric.website} onChange={(e) => setEditingGeneric({ ...editingGeneric, website: e.target.value })} placeholder="example.com" autoComplete="off" className={inputClass} />
                    </label>
                    <label className="block text-xs text-fg">
                      <span className="mb-1 block font-medium">{zh ? '2FA 密钥（可选）' : '2FA key (optional)'}</span>
                      <input type="password" value={editingGeneric.totpSecret} onChange={(e) => setEditingGeneric({ ...editingGeneric, totpSecret: e.target.value })} placeholder="Base32 / otpauth://" autoComplete="off" className={inputClass} />
                    </label>
                  </div>
                </fieldset>
                <footer className="shrink-0 border-t border-edge-subtle px-5 py-3">
                  {error ? <p role="alert" className="mb-2 text-xs text-danger">{error}</p> : null}
                  <div className="flex justify-end gap-2">
                    <Dialog.Close asChild><Button disabled={saving}>{zh ? '取消' : 'Cancel'}</Button></Dialog.Close>
                    <Button type="submit" variant="primary" disabled={saving || !editingGeneric.title.trim()}>
                      {saving ? (zh ? '保存中…' : 'Saving…') : (zh ? '保存' : 'Save')}
                    </Button>
                  </div>
                </footer>
              </form>
            </Dialog.Content>
          </Dialog.Portal>
        ) : null}
      </Dialog.Root>

      <Dialog.Root open={!!editingPersonal} onOpenChange={(open) => { if (!open && !saving) { setEditingPersonal(null); setError(''); } }}>
        {editingPersonal ? (
          <Dialog.Portal>
            <Dialog.Overlay className={`xopc-dialog-overlay fixed inset-0 bg-scrim ${SETTINGS_SHELL_OVERLAY_Z}`} />
            <Dialog.Content
              onPointerDownOutside={(event) => event.preventDefault()}
              className={`xopc-dialog-content fixed left-1/2 top-1/2 flex h-[min(28rem,92dvh)] w-[min(30rem,94vw)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-edge bg-surface-overlay text-fg shadow-popover ${SETTINGS_SHELL_CONTENT_Z}`}
            >
              <header className="flex shrink-0 items-start justify-between gap-3 border-b border-edge-subtle px-5 py-4">
                <div className="min-w-0">
                  <Dialog.Title className="font-semibold">
                    {editingPersonal.id ? (zh ? '编辑个人资料' : 'Edit personal detail') : (zh ? '添加个人资料' : 'Add personal detail')}
                  </Dialog.Title>
                  <Dialog.Description className="mt-1 text-xs text-fg-muted">
                    {zh ? '加密保存在本地保险箱中，仅在你选择时直接填入网页。' : 'Encrypted in local Vault; filled only when you choose it.'}
                  </Dialog.Description>
                </div>
                <Dialog.Close asChild><Button variant="ghost" className="size-8 p-0" aria-label={zh ? '关闭' : 'Close'} disabled={saving}><X className="size-4" /></Button></Dialog.Close>
              </header>
              <form onSubmit={(event) => void handleSavePersonal(event)} className="flex min-h-0 flex-1 flex-col">
                <fieldset disabled={saving} className="min-h-0 flex-1 space-y-3.5 overflow-y-auto p-5">
                  {!editingPersonal.id ? (
                    <div className="space-y-1 text-xs">
                      <span className="block font-medium">{zh ? '资料类型' : 'Detail type'}</span>
                      <PopoverSelect
                        ariaLabel={zh ? '资料类型' : 'Detail type'}
                        value={editingPersonal.detailKind}
                        allowEmpty={false}
                        placeholder={zh ? '选择类型' : 'Select type'}
                        options={personalDetailKindOptions}
                        onChange={(next) => setEditingPersonal({ ...editingPersonal, detailKind: next as BrowserVaultPersonalDetailKind })}
                      />
                    </div>
                  ) : null}
                  <label className="block text-xs text-fg">
                    <span className="mb-1 block font-medium">
                      {editingPersonal.id ? (zh ? '新内容（留空则保持不变）' : 'New value (leave empty to keep)') : (zh ? '内容' : 'Value')}
                    </span>
                    <input
                      type="text"
                      required={!editingPersonal.id}
                      value={editingPersonal.value}
                      onChange={(e) => setEditingPersonal({ ...editingPersonal, value: e.target.value })}
                      autoComplete="off"
                      className={inputClass}
                    />
                  </label>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="block text-xs text-fg">
                      <span className="mb-1 block font-medium">{zh ? '归属人（可选）' : 'Owner (optional)'}</span>
                      <input
                        type="text"
                        value={editingPersonal.owner}
                        onChange={(e) => setEditingPersonal({ ...editingPersonal, owner: e.target.value })}
                        placeholder={zh ? '如 本人 / 家人' : 'e.g. Self / Family'}
                        autoComplete="off"
                        className={inputClass}
                      />
                    </label>
                    <label className="block text-xs text-fg">
                      <span className="mb-1 block font-medium">{zh ? '标签备注（可选）' : 'Label (optional)'}</span>
                      <input
                        type="text"
                        value={editingPersonal.fieldLabel}
                        onChange={(e) => setEditingPersonal({ ...editingPersonal, fieldLabel: e.target.value })}
                        placeholder={zh ? '如 常用收货地址' : 'e.g. Home address'}
                        autoComplete="off"
                        className={inputClass}
                      />
                    </label>
                  </div>
                </fieldset>
                <footer className="shrink-0 border-t border-edge-subtle px-5 py-3">
                  {error ? <p role="alert" className="mb-2 text-xs text-danger">{error}</p> : null}
                  <div className="flex justify-end gap-2">
                    <Dialog.Close asChild><Button disabled={saving}>{zh ? '取消' : 'Cancel'}</Button></Dialog.Close>
                    <Button type="submit" variant="primary" disabled={saving || (!editingPersonal.id && !editingPersonal.value.trim())}>
                      {saving ? (zh ? '保存中…' : 'Saving…') : (zh ? '保存' : 'Save')}
                    </Button>
                  </div>
                </footer>
              </form>
            </Dialog.Content>
          </Dialog.Portal>
        ) : null}
      </Dialog.Root>

      <ConfirmDialog
        open={Boolean(deletingGeneric)}
        title={zh ? '删除通用账密' : 'Delete unbound credential'}
        description={deletingGeneric ? (zh ? `确定永久删除「${deletingGeneric.title}」？` : `Permanently delete "${deletingGeneric.title}"?`) : ''}
        destructive
        confirmLabel={zh ? '删除' : 'Delete'}
        cancelLabel={zh ? '取消' : 'Cancel'}
        onCancel={() => setDeletingGeneric(null)}
        onConfirm={() => { if (deletingGeneric) void handleDeleteGeneric(deletingGeneric); }}
      />

      <ConfirmDialog
        open={Boolean(deletingPersonal)}
        title={zh ? '删除个人资料' : 'Delete personal detail'}
        description={deletingPersonal ? (zh ? `确定永久删除该条目（${deletingPersonal.valueHint}）？` : `Permanently delete "${deletingPersonal.valueHint}"?`) : ''}
        destructive
        confirmLabel={zh ? '删除' : 'Delete'}
        cancelLabel={zh ? '取消' : 'Cancel'}
        onCancel={() => setDeletingPersonal(null)}
        onConfirm={() => { if (deletingPersonal) void handleDeletePersonal(deletingPersonal); }}
      />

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
