import { KeyRound, Lock, Pencil, Plus, Search, ShieldAlert, ShieldCheck, Trash2, Upload } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';

import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { PopoverSelect } from '@/components/ui/popover-select';
import { Skeleton } from '@/components/ui/skeleton';
import {
  createBrowserVaultEntry,
  deleteBrowserVaultEntry,
  fetchExternalVaultProviders,
  importBrowserVaultCsv,
  listBrowserVaultEntries,
  updateBrowserVaultEntry,
  type BrowserVaultEntry,
  type BrowserVaultPolicy,
  type ExternalVaultProviderStatus,
} from '@/features/browser-preview/browser-vault-api';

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

const CLIENT_FINANCIAL_HOST_RE = /(?:^|\.)(?:alipay\.com|paypal\.com|stripe\.com|icbc\.com\.cn|cmbchina\.com|ccb\.com|boc\.cn|bankofchina\.com|abchina\.com|bankcomm\.com|psbc\.com|cgbchina\.com\.cn|spdb\.com\.cn|cebbank\.com|citicbank\.com|pingan\.com|unionpay\.com|95516\.com|chase\.com|bankofamerica\.com|wellsfargo\.com|citi\.com|citibank\.com|capitalone\.com|americanexpress\.com|hsbc\.com|coinbase\.com|binance\.com|okx\.com|kraken\.com|wise\.com|revolut\.com)$|(?:^|\.)(?:bank|ebank|mybank|netbank|onlinebank|pay|payment|cashier|wallet|checkout|billing|broker|trading|crypto)(?:\.|$)/i;

function isClientFinancialOrigin(raw?: string): boolean {
  const trimmed = raw?.trim();
  if (!trimmed) return false;
  try {
    const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    return CLIENT_FINANCIAL_HOST_RE.test(new URL(withScheme).hostname.toLowerCase());
  } catch {
    return false;
  }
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

export function BrowserVaultPanel({ zh }: { zh: boolean }) {
  const [entries, setEntries] = useState<BrowserVaultEntry[]>([]);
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

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setEntries(await listBrowserVaultEntries());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    void fetchExternalVaultProviders().then(setProviders).catch(() => {});
  }, [load]);

  const isEditingFinancial = Boolean(editing?.sensitiveOrigin || isClientFinancialOrigin(editing?.origin));

  const policyOptions = useMemo(() => {
    const all = [
      { value: 'ask', label: zh ? '填充前弹窗确认（推荐 · Sentinel 审批）' : 'Ask before filling (recommended · Sentinel approval)' },
      { value: 'manual_only', label: zh ? '仅人工接管时手动填充（最高安全）' : 'Manual takeover only (strictest)' },
      { value: 'auto', label: zh ? '同源站自动盲注（密码对 Agent 不可见）' : 'Auto-fill silently on exact origin (Agent-blind)' },
    ];
    return isEditingFinancial ? all.filter((opt) => opt.value !== 'auto') : all;
  }, [isEditingFinancial, zh]);

  const policyBadge = (policy: BrowserVaultPolicy) => {
    if (policy === 'manual_only') return zh ? '仅人工接管' : 'Manual only';
    if (policy === 'auto') return zh ? '自动填充' : 'Auto-fill';
    return zh ? '填充前确认' : 'Ask first';
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter((entry) =>
      entry.origin.toLowerCase().includes(q)
      || entry.label.toLowerCase().includes(q)
      || entry.username.toLowerCase().includes(q),
    );
  }, [entries, query]);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!editing) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      if (editing.id) {
        const updated = await updateBrowserVaultEntry(editing.id, {
          label: editing.label.trim() || undefined,
          username: editing.username.trim(),
          ...(editing.password ? { password: editing.password } : {}),
          ...(editing.removeTotp ? { totpSecret: '' } : editing.totpSecret.trim() ? { totpSecret: editing.totpSecret.trim() } : {}),
          policy: editing.policy,
          notes: editing.notes.trim(),
        });
        setEntries((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
        setNotice(zh ? '凭据已更新并重新加密保存。' : 'Credential updated and re-encrypted.');
      } else {
        const created = await createBrowserVaultEntry({
          origin: editing.origin.trim(),
          label: editing.label.trim() || undefined,
          username: editing.username.trim(),
          password: editing.password,
          ...(editing.totpSecret.trim() ? { totpSecret: editing.totpSecret.trim() } : {}),
          policy: editing.policy,
          notes: editing.notes.trim() || undefined,
        });
        setEntries((prev) => [created, ...prev]);
        setNotice(zh ? '凭据已加密保存到保险箱。' : 'Credential encrypted and saved to Vault.');
      }
      setEditing(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleImportCsv = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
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
      setNotice(
        zh
          ? `CSV 导入完成：新增 ${result.imported} 条，更新 ${result.updated} 条，跳过 ${totalSkipped} 条（金融/支付站点已自动设为「仅人工接管」）。`
          : `CSV import finished: ${result.imported} imported, ${result.updated} updated, ${totalSkipped} skipped (financial sites defaulted to manual-only).`,
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setImporting(false);
    }
  };

  const handleDelete = async (entry: BrowserVaultEntry) => {
    setDeleting(null);
    setError('');
    setNotice('');
    try {
      await deleteBrowserVaultEntry(entry.id);
      setEntries((prev) => prev.filter((item) => item.id !== entry.id));
      setNotice(zh ? `已删除 ${entry.label}。` : `Deleted ${entry.label}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const inputClass = 'w-full rounded-lg border border-edge bg-surface-inset px-3 py-2 text-sm text-fg placeholder:text-fg-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent';

  return (
    <section className="rounded-2xl bg-surface-base p-4 sm:p-5" aria-label={zh ? '凭据保险箱' : 'Credential Vault'}>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl bg-accent/10 text-accent" aria-hidden>
            <KeyRound className="size-4.5" />
          </span>
          <div>
            <h2 className="text-sm font-semibold text-fg">{zh ? '凭据保险箱（Vault）' : 'Credential Vault'}</h2>
            <p className="mt-1 text-xs leading-5 text-fg-muted">
              {zh
                ? '使用 AES-256-GCM 在本地加密保存站点账号密码。支持在接管时一键填充，也支持 Agent 在登录页按策略（Sentinel 审批或同源自动盲注）于驱动边界安全填入，密码明文绝不进入模型上下文。'
                : 'Encrypt site credentials locally with AES-256-GCM. Fill during takeover or let the Agent trigger policy-gated boundary autofill (Sentinel approval or exact-origin auto-fill)—passwords never enter model context.'}
            </p>
          </div>
        </div>
        {!editing ? (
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
              disabled={importing}
              onClick={() => csvInputRef.current?.click()}
            >
              <Upload className="size-3.5" aria-hidden />
              {importing ? (zh ? '导入中…' : 'Importing…') : (zh ? '导入 Chrome CSV' : 'Import CSV')}
            </Button>
            <Button
              type="button"
              variant="primary"
              className="h-8 gap-1.5 px-3 text-xs"
              onClick={() => {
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

      <div className="mb-4 flex items-center gap-2 rounded-lg border border-edge-subtle bg-surface-inset px-3 py-2 text-xs text-fg-muted">
        <ShieldCheck className="size-4 shrink-0 text-accent" aria-hidden />
        <span>
          {zh
            ? '严格按源站（Exact Origin）隔离绑定，防跨站钓鱼；每个条目独立随机 IV 加密。'
            : 'Strict exact-origin binding prevents cross-site phishing; every entry uses a unique random IV.'}
        </span>
      </div>

      {editing ? (
        <form onSubmit={(event) => { void handleSubmit(event); }} className="mb-4 space-y-3 rounded-xl border border-edge bg-surface-panel p-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-fg">
              {editing.id
                ? (zh ? '编辑站点凭据' : 'Edit credential')
                : (zh ? '新增站点凭据' : 'New site credential')}
            </h3>
            <span className="text-[11px] text-fg-subtle">
              {editing.id ? editing.origin : (zh ? '仅支持 https:// 或本地 localhost' : 'HTTPS or localhost only')}
            </span>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            {!editing.id ? (
              <label className="block text-xs text-fg">
                <span className="mb-1 block font-medium">{zh ? '站点地址（Origin）' : 'Site origin'}</span>
                <input
                  type="text"
                  required
                  value={editing.origin}
                  onChange={(event) => {
                    const nextOrigin = event.target.value;
                    const financial = isClientFinancialOrigin(nextOrigin);
                    setEditing({
                      ...editing,
                      origin: nextOrigin,
                      policy: financial && editing.policy === 'auto' ? 'manual_only' : editing.policy,
                    });
                  }}
                  placeholder="https://kyfw.12306.cn"
                  autoComplete="off"
                  className={inputClass}
                />
                {isEditingFinancial ? (
                  <span className="mt-1 inline-flex items-center gap-1 text-[11px] text-amber-600 dark:text-amber-400">
                    <ShieldAlert className="size-3" aria-hidden />
                    {zh ? '已识别金融/支付站点，已禁用自动盲注' : 'Financial origin detected — silent auto-fill disabled'}
                  </span>
                ) : null}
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
                autoComplete="off"
                maxLength={4096}
                className={inputClass}
              />
            </label>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-xs text-fg">
              <span className="mb-1 block font-medium">{zh ? '填充策略' : 'Autofill policy'}</span>
              <PopoverSelect
                ariaLabel={zh ? '填充策略' : 'Autofill policy'}
                value={editing.policy}
                options={policyOptions}
                allowEmpty={false}
                placeholder={zh ? '选择策略' : 'Choose policy'}
                onChange={(value) => setEditing({ ...editing, policy: value as BrowserVaultPolicy })}
              />
            </label>
            <label className="block text-xs text-fg">
              <div className="mb-1 flex items-center justify-between gap-2">
                <span className="font-medium">
                  {editing.hasTotp && !editing.removeTotp
                    ? (zh ? 'TOTP 2FA 密钥（已配置，留空保持不变）' : 'TOTP 2FA secret (configured; leave blank to keep)')
                    : (zh ? 'TOTP 2FA 密钥（可选，支持 Base32 / otpauth://）' : 'TOTP 2FA secret (optional, Base32 or otpauth://)')}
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
                disabled={Boolean(editing.removeTotp)}
                value={editing.totpSecret}
                onChange={(event) => setEditing({ ...editing, totpSecret: event.target.value, removeTotp: false })}
                placeholder={editing.removeTotp ? (zh ? '保存后将移除已配置的 2FA 密钥' : '2FA secret will be removed on save') : 'JBSWY3DPEHPK3PXP'}
                autoComplete="off"
                maxLength={512}
                className={`${inputClass} disabled:opacity-50`}
              />
            </label>
          </div>

          <label className="block text-xs text-fg">
            <span className="mb-1 block font-medium">{zh ? '备注（可选）' : 'Notes (optional)'}</span>
            <input
              type="text"
              value={editing.notes}
              onChange={(event) => setEditing({ ...editing, notes: event.target.value })}
              placeholder={zh ? '例如：仅用于查票，需短信验证' : 'Optional note'}
              autoComplete="off"
              maxLength={500}
              className={inputClass}
            />
          </label>

          <div className="flex items-center justify-end gap-2 pt-1">
            <Button type="button" variant="secondary" className="h-8 px-3 text-xs" disabled={saving} onClick={() => setEditing(null)}>
              {zh ? '取消' : 'Cancel'}
            </Button>
            <Button type="submit" variant="primary" className="h-8 px-3 text-xs" disabled={saving}>
              {saving ? (zh ? '保存中…' : 'Saving…') : (zh ? '加密保存' : 'Save encrypted')}
            </Button>
          </div>
        </form>
      ) : null}

      {entries.length > 3 ? (
        <div className="relative mb-3">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-fg-subtle" aria-hidden />
          <input
            type="text"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={zh ? '搜索域名、名称或账号…' : 'Search site, label, or username…'}
            className="h-8 w-full rounded-lg border border-edge bg-surface-inset pl-8 pr-3 text-xs text-fg placeholder:text-fg-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          />
        </div>
      ) : null}

      {error ? <p role="alert" className="mb-3 text-xs text-red-500">{error}</p> : null}
      {notice ? <p role="status" className="mb-3 text-xs text-emerald-600 dark:text-emerald-400">{notice}</p> : null}

      {loading ? (
        <div className="space-y-2">
          <Skeleton className="h-14 w-full rounded-xl" />
          <Skeleton className="h-14 w-full rounded-xl" />
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-xl border border-dashed border-edge bg-surface-inset/50 px-4 py-6 text-center text-xs text-fg-muted">
          {entries.length === 0
            ? (zh ? '尚未保存任何站点凭据。点击右上角「添加站点凭据」，或在接管浏览器登录时直接保存到保险箱。' : 'No saved credentials yet. Add one above or save directly from the browser takeover bar.')
            : (zh ? '没有匹配的凭据条目。' : 'No matching credentials.')}
        </div>
      ) : (
        <div className="space-y-2">
          {filtered.map((entry) => (
            <div
              key={entry.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-edge-subtle bg-surface-inset px-3.5 py-2.5"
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
                    <span className="inline-flex h-5 shrink-0 items-center gap-1 rounded-full bg-amber-500/12 px-2 text-[10px] font-medium text-amber-600 dark:text-amber-400">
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
                </div>
                {entry.notes ? <p className="truncate text-[11px] text-fg-subtle">{entry.notes}</p> : null}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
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
                  title={zh ? '编辑凭据' : 'Edit credential'}
                >
                  <Pencil className="size-3.5" aria-hidden />
                </button>
                <button
                  type="button"
                  onClick={() => setDeleting(entry)}
                  className="inline-flex size-8 items-center justify-center rounded-lg text-fg-muted hover:bg-surface-hover hover:text-red-500"
                  aria-label={zh ? '删除凭据' : 'Delete credential'}
                  title={zh ? '删除凭据' : 'Delete credential'}
                >
                  <Trash2 className="size-3.5" aria-hidden />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {providers.length > 0 ? (
        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-edge-subtle pt-3 text-[11px] text-fg-muted">
          <span className="font-medium text-fg-subtle">{zh ? '外部密码管理器 CLI：' : 'External Vault CLIs:'}</span>
          {providers.map((provider) => (
            <span
              key={provider.id}
              title={provider.hint}
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 ${
                provider.installed
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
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
