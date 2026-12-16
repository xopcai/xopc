import { Check, KeyRound, Lock, Plus, ShieldCheck, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

import {
  createBrowserVaultEntry,
  fillManagedBrowserVaultCredential,
  fillManagedBrowserVaultTotp,
  listBrowserVaultEntries,
  type BrowserVaultEntry,
} from './browser-vault-api';

export function ManagedBrowserVaultMenu({
  conversationId,
  clientId,
  epoch,
  origin,
  zh,
}: {
  conversationId: string;
  clientId: string;
  epoch: number;
  origin: string;
  zh: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [entries, setEntries] = useState<BrowserVaultEntry[]>([]);
  const [loadedOrigin, setLoadedOrigin] = useState<string>('');
  const [adding, setAdding] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ error?: boolean; text: string } | null>(null);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [label, setLabel] = useState('');
  const containerRef = useRef<HTMLDivElement>(null);

  const loadEntries = useCallback(async (targetOrigin: string) => {
    setLoading(true);
    try {
      const list = await listBrowserVaultEntries(targetOrigin);
      setEntries(list);
      setLoadedOrigin(targetOrigin);
    } catch {
      setEntries([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    setNotice(null);
    setAdding(false);
    void loadEntries(origin);
  }, [loadEntries, origin]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const handleFill = async (entry: BrowserVaultEntry) => {
    setBusyId(entry.id);
    setNotice(null);
    try {
      const result = await fillManagedBrowserVaultCredential(conversationId, {
        clientId,
        epoch,
        credentialId: entry.id,
      });
      if (!result.filledUsername && !result.filledPassword) {
        setNotice({
          error: true,
          text: zh
            ? '当前页面未检测到可填写的账号或密码输入框，请先切换到账号密码登录页。'
            : 'No visible username or password fields found on this page.',
        });
      } else {
        setNotice({
          text: result.filledUsername && result.filledPassword
            ? (zh ? '已安全填入账号与密码，请在页面核对并提交。' : 'Filled username and password. Review and submit on the page.')
            : result.filledPassword
              ? (zh ? '已安全填入密码，请核对后继续。' : 'Filled password. Review and continue.')
              : (zh ? '已填入账号，请继续完成验证。' : 'Filled username. Continue on the page.'),
        });
      }
    } catch (err) {
      setNotice({ error: true, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusyId(null);
    }
  };

  const handleFillTotp = async (entry: BrowserVaultEntry) => {
    setBusyId(`totp:${entry.id}`);
    setNotice(null);
    try {
      const result = await fillManagedBrowserVaultTotp(conversationId, {
        clientId,
        epoch,
        credentialId: entry.id,
      });
      if (!result.filled) {
        setNotice({
          error: true,
          text: zh
            ? '当前页面未检测到验证码输入框，请先点击验证码输入框再试。'
            : 'No visible 2FA code input found on this page. Focus the field and try again.',
        });
      } else {
        setNotice({
          text: zh
            ? `已安全填入 2FA 动态码（剩余 ${result.remainingSeconds}s），请核对并提交。`
            : `Filled 2FA code (${result.remainingSeconds}s remaining). Review and submit.`,
        });
      }
    } catch (err) {
      setNotice({ error: true, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusyId(null);
    }
  };

  const handleSave = async (event: FormEvent, fillAfter: boolean) => {
    event.preventDefault();
    if (!username.trim() || !password) return;
    setSaving(true);
    setNotice(null);
    try {
      const created = await createBrowserVaultEntry({
        origin,
        label: label.trim() || undefined,
        username: username.trim(),
        password,
        policy: 'ask',
      });
      setUsername('');
      setPassword('');
      setLabel('');
      setAdding(false);
      setEntries((prev) => [created, ...prev]);
      if (fillAfter) {
        await handleFill(created);
      } else {
        setNotice({ text: zh ? '已加密保存到保险箱。' : 'Encrypted and saved to Vault.' });
      }
    } catch (err) {
      setNotice({ error: true, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setSaving(false);
    }
  };

  const hostLabel = (() => {
    try { return new URL(origin).host; } catch { return origin; }
  })();

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => {
          setOpen((prev) => {
            const next = !prev;
            if (next && loadedOrigin !== origin) void loadEntries(origin);
            return next;
          });
        }}
        className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs transition-colors ${
          open || entries.length > 0
            ? 'border-accent/40 bg-accent/10 text-accent hover:bg-accent/15'
            : 'border-edge bg-surface-base text-fg-muted hover:bg-surface-hover hover:text-fg'
        }`}
        aria-expanded={open}
        aria-label={zh ? '凭据保险箱' : 'Credential Vault'}
        title={zh ? '使用保险箱安全填入或保存站点凭据' : 'Fill or save credentials with Vault'}
      >
        <KeyRound className="size-3.5 shrink-0" aria-hidden />
        <span>{zh ? '保险箱' : 'Vault'}</span>
        {entries.length > 0 ? (
          <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[10px] font-semibold text-white">
            {entries.length}
          </span>
        ) : null}
      </button>

      {open ? (
        <div
          role="dialog"
          aria-label={zh ? '凭据保险箱' : 'Credential Vault'}
          className="absolute bottom-9 right-0 z-30 w-80 overflow-hidden rounded-xl border border-edge bg-surface-panel shadow-lg"
        >
          <div className="flex items-center justify-between gap-2 border-b border-edge-subtle bg-surface-inset px-3 py-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-xs font-medium text-fg">
                <ShieldCheck className="size-3.5 shrink-0 text-accent" aria-hidden />
                <span className="truncate">{zh ? '凭据保险箱' : 'Credential Vault'}</span>
              </div>
              <p className="mt-0.5 flex items-center gap-1 truncate text-[11px] text-fg-muted" title={origin}>
                <Lock className="size-2.5 shrink-0 opacity-75" aria-hidden />
                <span className="truncate">{hostLabel}</span>
              </p>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-fg-muted hover:bg-surface-hover hover:text-fg"
              aria-label={zh ? '关闭' : 'Close'}
            >
              <X className="size-3.5" aria-hidden />
            </button>
          </div>

          <div className="max-h-72 space-y-2 overflow-y-auto p-3">
            {loading && loadedOrigin !== origin ? (
              <div className="space-y-2">
                <Skeleton className="h-10 w-full rounded-lg" />
                <Skeleton className="h-10 w-full rounded-lg" />
              </div>
            ) : entries.length > 0 ? (
              <div className="space-y-1.5">
                {entries.map((entry) => (
                  <div
                    key={entry.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-edge-subtle bg-surface-base px-2.5 py-2"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1">
                        <p className="truncate text-xs font-medium text-fg">{entry.label}</p>
                        {entry.hasTotp ? (
                          <span className="inline-flex h-4 shrink-0 items-center rounded bg-accent/10 px-1 text-[9px] font-semibold text-accent">
                            2FA
                          </span>
                        ) : null}
                      </div>
                      <p className="truncate text-[11px] text-fg-muted">{entry.usernameHint}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {entry.hasTotp ? (
                        <Button
                          type="button"
                          variant="secondary"
                          className="h-6 px-2 text-[11px]"
                          disabled={busyId !== null}
                          onClick={() => { void handleFillTotp(entry); }}
                        >
                          {busyId === `totp:${entry.id}`
                            ? (zh ? '填入中…' : 'Filling…')
                            : (zh ? '填 2FA' : '2FA')}
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        variant="primary"
                        className="h-6 px-2 text-[11px]"
                        disabled={busyId !== null}
                        onClick={() => { void handleFill(entry); }}
                      >
                        {busyId === entry.id
                          ? (zh ? '填入中…' : 'Filling…')
                          : (zh ? '一键填入' : 'Fill')}
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            ) : !adding ? (
              <p className="rounded-lg bg-surface-inset px-2.5 py-2 text-xs text-fg-muted">
                {zh
                  ? `保险箱中暂无 ${hostLabel} 的已保存凭据。点击下方保存后，下次登录可一键安全填入。`
                  : `No saved credentials for ${hostLabel} yet. Save one below for one-click autofill.`}
              </p>
            ) : null}

            {adding ? (
              <form
                onSubmit={(event) => { void handleSave(event, true); }}
                className="space-y-2 rounded-lg border border-edge-subtle bg-surface-base p-2.5"
              >
                <input
                  type="text"
                  value={label}
                  onChange={(event) => setLabel(event.target.value)}
                  placeholder={zh ? '备注名称（可选，如 12306 个人账号）' : 'Label (optional)'}
                  autoComplete="off"
                  maxLength={120}
                  className="h-7 w-full rounded-md border border-edge bg-surface-inset px-2 text-xs text-fg placeholder:text-fg-subtle focus:outline-none focus:ring-1 focus:ring-accent"
                />
                <input
                  type="text"
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                  placeholder={zh ? '用户名 / 手机号 / 邮箱' : 'Username / email / phone'}
                  autoComplete="off"
                  required
                  maxLength={512}
                  className="h-7 w-full rounded-md border border-edge bg-surface-inset px-2 text-xs text-fg placeholder:text-fg-subtle focus:outline-none focus:ring-1 focus:ring-accent"
                />
                <input
                  type="password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder={zh ? '密码（本地加密，Agent 不可见）' : 'Password (encrypted locally)'}
                  autoComplete="off"
                  required
                  maxLength={4096}
                  className="h-7 w-full rounded-md border border-edge bg-surface-inset px-2 text-xs text-fg placeholder:text-fg-subtle focus:outline-none focus:ring-1 focus:ring-accent"
                />
                <div className="flex items-center justify-end gap-1.5 pt-1">
                  <Button
                    type="button"
                    variant="ghost"
                    className="h-7 px-2 text-xs"
                    disabled={saving}
                    onClick={() => { setAdding(false); setPassword(''); }}
                  >
                    {zh ? '取消' : 'Cancel'}
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    className="h-7 px-2 text-xs"
                    disabled={saving || !username.trim() || !password}
                    onClick={(event) => { void handleSave(event, false); }}
                  >
                    {zh ? '仅保存' : 'Save'}
                  </Button>
                  <Button
                    type="submit"
                    variant="primary"
                    className="h-7 gap-1 px-2.5 text-xs"
                    disabled={saving || !username.trim() || !password}
                  >
                    <Check className="size-3" aria-hidden />
                    {zh ? '保存并填入' : 'Save & fill'}
                  </Button>
                </div>
              </form>
            ) : (
              <button
                type="button"
                onClick={() => { setAdding(true); setNotice(null); }}
                className="flex w-full items-center justify-center gap-1 rounded-lg border border-dashed border-edge py-1.5 text-xs text-fg-muted hover:border-accent/50 hover:text-fg"
              >
                <Plus className="size-3.5" aria-hidden />
                <span>{zh ? '保存新凭据到此站点' : 'Save login for this site'}</span>
              </button>
            )}

            {notice ? (
              <p
                role={notice.error ? 'alert' : 'status'}
                className={`rounded-md px-2 py-1.5 text-[11px] ${
                  notice.error ? 'bg-red-500/10 text-red-500' : 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                }`}
              >
                {notice.text}
              </p>
            ) : null}
          </div>

          <div className="border-t border-edge-subtle bg-surface-inset px-3 py-1.5 text-[10px] text-fg-subtle">
            {zh
              ? '本地 AES-256-GCM 加密 · 严格按源站匹配 · 密码绝不暴露给 Agent'
              : 'AES-256-GCM encrypted locally · Exact origin match · Hidden from Agent'}
          </div>
        </div>
      ) : null}
    </div>
  );
}
