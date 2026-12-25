import * as Popover from '@radix-ui/react-popover';
import { isSensitiveFinancialOrigin } from '@xopcai/gateway-contract';
import { ChevronLeft, History, KeyRound, Lock, Plus, RefreshCw, X } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

import {
  createBrowserVaultEntry,
  fetchBrowserVaultAudit,
  fillManagedBrowserVaultCredential,
  fillManagedBrowserVaultTotp,
  listBrowserVaultEntries,
  saveManagedBrowserVaultCredential,
  vaultErrorText,
  type BrowserVaultAuditEntry,
  type BrowserVaultEntry,
  type BrowserVaultPolicy,
} from './browser-vault-api';

export type VaultFocusedInputHint = 'password' | 'otp' | 'username' | null;

type VaultProps = {
  conversationId: string;
  clientId: string;
  epoch: number;
  origin: string;
  zh: boolean;
  focusedInputHint?: VaultFocusedInputHint;
};

export function ManagedBrowserVaultMenu(props: VaultProps) {
  // Discard drafts and pending responses synchronously when the site or control lease changes.
  return <VaultMenu key={JSON.stringify([props.conversationId, props.clientId, props.epoch, props.origin])} {...props} />;
}

function CodeExpiry({ until, zh }: { until: number; zh: boolean }) {
  const [now, setNow] = useState(Date.now);
  const seconds = Math.max(0, Math.ceil((until - now) / 1000));
  const expired = seconds === 0;
  useEffect(() => {
    if (expired) return;
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [expired]);
  return expired
    ? <span role="status">{zh ? '动态码已过期，请重新填入。' : 'Code expired. Fill a new code.'}</span>
    : <span className="tabular-nums">{zh ? `已填入动态码，约 ${seconds} 秒后过期。` : `Code filled. Expires in about ${seconds}s.`}</span>;
}

function VaultMenu({ conversationId, clientId, epoch, origin, zh, focusedInputHint = null }: VaultProps) {
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<Awaited<ReturnType<typeof listBrowserVaultEntries>>>();
  const [loadError, setLoadError] = useState('');
  const [revision, setRevision] = useState(0);
  const [adding, setAdding] = useState(false);
  const [tab, setTab] = useState<'list' | 'audit'>('list');
  const [auditItems, setAuditItems] = useState<BrowserVaultAuditEntry[]>([]);
  const [auditLoading, setAuditLoading] = useState(false);
  const [savePolicy, setSavePolicy] = useState<BrowserVaultPolicy>(() => (
    isSensitiveFinancialOrigin(origin) ? 'manual_only' : 'ask'
  ));
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState<{ error?: boolean; text?: string; until?: number }>();
  const active = useRef(false);
  const username = useRef<HTMLInputElement>(null);
  const financial = isSensitiveFinancialOrigin(origin);
  const title = zh ? '密码本' : 'Password Book';

  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  useEffect(() => {
    let stale = false;
    void listBrowserVaultEntries(origin, { conversationId, clientId, epoch }).then(result => {
      if (stale) return;
      setList(result);
      setLoadError('');
    }).catch(error => {
      if (!stale) {
        setList(undefined);
        setLoadError(vaultErrorText(error, zh));
      }
    });
    return () => { stale = true; };
  }, [origin, revision, zh, conversationId, clientId, epoch]);

  useEffect(() => {
    if (adding) username.current?.focus();
  }, [adding]);

  useEffect(() => {
    if (!open || tab !== 'audit' || !list?.canManage) return;
    let stale = false;
    setAuditLoading(true);
    void fetchBrowserVaultAudit(12).then(res => {
      if (!stale) setAuditItems(res.entries);
    }).catch(() => {
      if (!stale) setAuditItems([]);
    }).finally(() => {
      if (!stale) setAuditLoading(false);
    });
    return () => { stale = true; };
  }, [open, tab, list?.canManage, revision]);

  const policyLabel = (policy: BrowserVaultPolicy) => (
    policy === 'auto' ? (zh ? '自动填' : 'Auto')
      : policy === 'manual_only' ? (zh ? '仅手动' : 'Manual')
        : (zh ? '每次询问' : 'Ask')
  );

  const auditLabel = (action: BrowserVaultAuditEntry['action']) => {
    switch (action) {
      case 'fill_password': return zh ? '填入账号密码' : 'Filled login';
      case 'fill_totp': return zh ? '填入 2FA 动态码' : 'Filled 2FA';
      case 'takeover_save':
      case 'create': return zh ? '保存新账号' : 'Saved login';
      case 'update': return zh ? '更新账号策略' : 'Updated login';
      case 'delete': return zh ? '删除账号' : 'Deleted login';
      case 'import_csv': return zh ? '批量导入账号' : 'Imported logins';
      case 'denied': return zh ? '已拦截填入' : 'Blocked fill';
    }
  };

  function refresh() {
    setList(undefined);
    setLoadError('');
    setRevision(value => value + 1);
  }

  async function fill(entry: BrowserVaultEntry, code = false, saved = false) {
    const params = { clientId, epoch, credentialId: entry.id };
    const prefix = saved ? (zh ? '已保存。' : 'Saved. ') : '';
    setBusy(code ? 'otp:' + entry.id : entry.id);
    setNotice(undefined);
    try {
      if (code) {
        const start = Date.now();
        const result = await fillManagedBrowserVaultTotp(conversationId, params);
        setNotice(result.filled ? { until: start + result.remainingSeconds * 1000 } : {
          error: true, text: zh ? '请在网站打开动态码输入框后重试。' : 'Open the verification code field on the site and retry.',
        });
        return;
      }
      const { filledUsername: user, filledPassword: pass } = await fillManagedBrowserVaultCredential(conversationId, params);
      if (!user && !pass) {
        setNotice({ error: true, text: prefix + (zh ? '请切换到密码登录页，再点「填入」。' : 'Switch to password sign-in and try Fill again.') });
      } else {
        const what = user && pass ? (zh ? '账号和密码' : 'Username and password')
          : user ? (zh ? '账号' : 'Username') : (zh ? '密码' : 'Password');
        setNotice({ text: prefix + (zh ? `已填入${what}，请在网页核对后继续。` : `${what} filled. Review on the page to continue.`) });
      }
    } catch (error) {
      setNotice({ error: true, text: prefix + vaultErrorText(error, zh) });
    } finally {
      setBusy('');
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const user = String(form.get('username') ?? '').trim();
    const password = String(form.get('password') ?? '');
    const totpSecret = String(form.get('totpSecret') ?? '').trim() || undefined;
    const label = String(form.get('label') ?? '').trim() || undefined;
    const policy: BrowserVaultPolicy = financial && savePolicy === 'auto' ? 'manual_only' : savePolicy;
    const fillAfter = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'fill';
    if (!user || !password) return;
    setBusy('save');
    setNotice(undefined);
    try {
      const created = list?.canManage
        ? await createBrowserVaultEntry({
            origin,
            username: user,
            password,
            ...(label ? { label } : {}),
            ...(totpSecret ? { totpSecret } : {}),
            policy,
          })
        : await saveManagedBrowserVaultCredential(conversationId, {
            clientId,
            epoch,
            username: user,
            password,
            ...(label ? { label } : {}),
            ...(totpSecret ? { totpSecret } : {}),
            policy,
          });
      if (!active.current) return;
      setAdding(false);
      setList(prev => prev && { ...prev, entries: [created, ...prev.entries] });
      if (fillAfter) await fill(created, false, true);
      else setNotice({ text: zh ? '已保存到密码本。' : 'Saved to password book.' });
    } catch (error) {
      setNotice({ error: true, text: vaultErrorText(error, zh) });
    } finally {
      setBusy('');
    }
  }

  const count = list?.entries.length ?? 0;
  const hasTotpMatch = Boolean(list?.entries.some(entry => entry.hasTotp));
  const focusReady = count > 0 && Boolean(focusedInputHint) && (focusedInputHint !== 'otp' || hasTotpMatch);
  const field = 'h-9 w-full rounded-lg border border-edge bg-surface-panel px-2.5 text-sm text-fg focus-visible:outline-2 focus-visible:outline-accent';
  const policyChoices: Array<{ value: BrowserVaultPolicy; label: string }> = [
    { value: 'ask', label: zh ? '每次询问' : 'Ask' },
    { value: 'manual_only', label: zh ? '仅手动' : 'Manual' },
    ...(!financial ? [{ value: 'auto' as const, label: zh ? '自动填' : 'Auto' }] : []),
  ];
  return (
    <Popover.Root open={open} onOpenChange={next => {
      if (busy) return;
      setOpen(next);
      setAdding(false);
      setTab('list');
      setNotice(undefined);
      if (next) refresh();
    }}>
      <Popover.Trigger asChild>
        <Button
          aria-label={title}
          title={focusReady ? (zh ? '检测到登录框，点击一键填入账号' : 'Login field focused — click to fill') : title}
          variant={focusReady && focusedInputHint === 'otp' ? 'primary' : count ? 'tonal' : 'secondary'}
          className={`h-7 gap-1.5 rounded-lg px-2 text-xs transition-shadow ${focusReady ? 'ring-2 ring-accent/50' : ''}`}
        >
          <KeyRound className="size-3.5 @max-[23rem]/preview:hidden" aria-hidden />
          {focusReady && focusedInputHint === 'otp'
            ? (zh ? '填入 2FA' : 'Fill 2FA')
            : (zh ? '密码本' : 'Vault')}
          {count > 0 && <span className={`text-xs font-semibold tabular-nums ${focusReady && focusedInputHint === 'otp' ? '' : 'text-accent'}`}>{count}</span>}
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content aria-label={title} align="center" side="top" sideOffset={8} collisionPadding={10}
          className="z-[70] flex max-h-[var(--radix-popover-content-available-height)] w-[min(21rem,calc(100vw-20px))] flex-col overflow-hidden rounded-2xl border border-edge bg-surface-overlay text-xs text-fg shadow-popover">
          <div className="flex shrink-0 items-center gap-2 border-b border-edge-subtle px-3 py-2.5">
            {adding ? <Button variant="ghost" className="size-8 p-0" disabled={!!busy} onClick={() => { setAdding(false); setNotice(undefined); }}
              aria-label={zh ? '返回' : 'Back'}><ChevronLeft className="size-4" /></Button>
              : <Lock className="size-4 shrink-0 text-fg-muted" aria-hidden />}
            <div className="min-w-0 flex-1">
              <h3 className="text-sm font-medium">{adding ? (zh ? '保存账号' : 'Save login') : title}</h3>
              <p className="break-all text-fg-muted" dir="ltr">{origin}</p>
            </div>
            <Popover.Close asChild><Button variant="ghost" disabled={!!busy} className="size-8 p-0" aria-label={zh ? '关闭' : 'Close'}><X className="size-4" /></Button></Popover.Close>
          </div>
          {!adding && list?.canManage ? (
            <div className="flex shrink-0 gap-1 border-b border-edge-subtle bg-surface-grouped px-2.5 py-1.5" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'list'}
                onClick={() => setTab('list')}
                className={`h-6 rounded-md px-2.5 text-xs font-medium transition-colors ${tab === 'list' ? 'bg-surface-panel text-fg shadow-xs' : 'text-fg-muted hover:text-fg'}`}
              >
                {zh ? `已保存 (${count})` : `Saved (${count})`}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'audit'}
                onClick={() => setTab('audit')}
                className={`inline-flex h-6 items-center gap-1 rounded-md px-2.5 text-xs font-medium transition-colors ${tab === 'audit' ? 'bg-surface-panel text-fg shadow-xs' : 'text-fg-muted hover:text-fg'}`}
              >
                <History className="size-3" aria-hidden />
                {zh ? '使用记录' : 'History'}
              </button>
            </div>
          ) : null}
          <div className="min-h-0 overflow-y-auto overscroll-contain p-3">
            {adding ? (
              <form onSubmit={save} className="space-y-2.5">
                <label className="grid gap-1">{zh ? '用户名、邮箱或手机号' : 'Username, email or phone'}
                  <input ref={username} name="username" autoComplete="off" required pattern=".*\S.*" maxLength={512} className={field} />
                </label>
                <label className="grid gap-1">{zh ? '密码' : 'Password'}
                  <input type="password" name="password" autoComplete="new-password" required maxLength={4096} className={field} />
                </label>
                <label className="grid gap-1">{zh ? '名称（选填）' : 'Label (optional)'}
                  <input name="label" autoComplete="off" maxLength={120} className={field} />
                </label>
                <label className="grid gap-1">{zh ? '动态码密钥 2FA（选填）' : '2FA key (optional)'}
                  <input type="password" name="totpSecret" autoComplete="off" placeholder="Base32 / otpauth://" maxLength={512} className={field} />
                </label>
                <div className="grid gap-1">
                  <span>{zh ? '填充策略' : 'Autofill policy'}</span>
                  <div className="grid grid-cols-3 gap-1" role="radiogroup" aria-label={zh ? '填充策略' : 'Autofill policy'}>
                    {policyChoices.map(choice => {
                      const selected = savePolicy === choice.value;
                      return (
                        <button
                          key={choice.value}
                          type="button"
                          role="radio"
                          aria-checked={selected}
                          onClick={() => setSavePolicy(choice.value)}
                          className={`h-7 rounded-md border px-2 text-[11px] font-medium transition-colors ${
                            selected
                              ? 'border-accent bg-accent/12 text-accent'
                              : 'border-edge bg-surface-panel text-fg-muted hover:text-fg'
                          }`}
                        >
                          {choice.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <p className="text-fg-muted">{financial ? (zh ? '金融或支付网站仅支持你接管时手动填入。' : 'Financial sites only support manual fill during takeover.')
                  : savePolicy === 'auto' ? (zh ? '助手可在此网站自动填入此账号。' : 'Your assistant can fill this login automatically on this site.')
                    : savePolicy === 'manual_only' ? (zh ? '仅在你接管浏览器时手动填入。' : 'Only you can fill this login during takeover.')
                      : (zh ? '以后助手填入前会先征求你的同意。' : 'Your assistant will ask before filling this login.')}</p>
                <div className="flex items-center gap-2">
                  <Button type="submit" value="fill" variant="primary" disabled={!!busy} className="h-8 rounded-lg px-3 text-xs">{busy ? (zh ? '保存中…' : 'Saving…') : (zh ? '保存并填入' : 'Save & fill')}</Button>
                  <Button type="submit" variant="secondary" disabled={!!busy} className="h-8 rounded-lg px-3 text-xs">{zh ? '仅保存' : 'Save only'}</Button>
                </div>
              </form>
            ) : tab === 'audit' ? (
              auditLoading ? <Skeleton className="h-14 rounded-lg" />
                : auditItems.length === 0 ? <p className="py-3 text-center text-fg-muted">{zh ? '暂无使用记录。' : 'No activity yet.'}</p>
                  : (
                    <ul className="space-y-1.5">
                      {auditItems.slice(0, 6).map(item => (
                        <li key={item.id} className="rounded-lg border border-edge-subtle bg-surface-grouped px-2.5 py-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium text-fg">{auditLabel(item.action)}</span>
                            <span className="text-[11px] text-fg-subtle">{item.outcome === 'ok' ? (zh ? '已完成' : 'Done') : (zh ? '已拦截' : 'Blocked')}</span>
                          </div>
                          {item.origin || item.detail ? (
                            <p className="mt-0.5 truncate text-[11px] text-fg-muted">{[item.origin, item.detail].filter(Boolean).join(' · ')}</p>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  )
            ) : loadError ? (
              <div className="space-y-2"><p role="alert">{loadError}</p>
                <Button onClick={refresh} className="h-8 text-xs"><RefreshCw className="size-3.5" />{zh ? '重试' : 'Retry'}</Button></div>
            ) : !list ? <Skeleton className="h-14 rounded-lg" /> : count ? (
              <ul className="divide-y divide-edge-subtle">
                {list.entries.map(entry => (
                  <li key={entry.id} className="flex items-center gap-2 py-2 first:pt-0 last:pb-0">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <p className="truncate font-medium" title={entry.label}>{entry.label}</p>
                        <span className="shrink-0 rounded-full border border-edge-subtle bg-surface-grouped px-1.5 py-0.5 text-[10px] font-medium text-fg-muted">
                          {policyLabel(entry.policy)}
                        </span>
                      </div>
                      <p className="truncate text-fg-muted" title={entry.usernameHint}>{entry.usernameHint}</p>
                    </div>
                    {entry.hasTotp && <Button className="h-7 rounded-lg px-2 text-xs" variant={focusedInputHint === 'otp' ? 'primary' : 'secondary'} disabled={!!busy} onClick={() => void fill(entry, true)}>
                      {busy === 'otp:' + entry.id ? '…' : (zh ? '动态码' : '2FA')}
                    </Button>}
                    <Button className="h-7 rounded-lg px-2.5 text-xs" variant={focusedInputHint === 'otp' ? 'secondary' : 'primary'} disabled={!!busy} onClick={() => void fill(entry)}>
                      {busy === entry.id ? (zh ? '填入中…' : 'Filling…') : (zh ? '填入' : 'Fill')}
                    </Button>
                  </li>
                ))}
              </ul>
            ) : <p className="py-2 text-center text-fg-muted">{zh ? '这个网站还没有保存的账号。' : 'No saved logins for this site.'}</p>}
          </div>
          {notice && <div className={`shrink-0 px-3 py-2 ${notice.error ? 'bg-danger-soft text-danger' : 'bg-accent-soft text-fg'}`}>
            {notice.until !== undefined ? <CodeExpiry key={notice.until} until={notice.until} zh={zh} />
              : <span role={notice.error ? 'alert' : 'status'}>{notice.text}</span>}
          </div>}
          {!adding && list && <div className="shrink-0 space-y-1.5 border-t border-edge-subtle p-2">
            {list.canManage && <Button className="h-8 w-full text-xs" variant="ghost" disabled={!!busy} onClick={() => { setAdding(true); setNotice(undefined); }}>
              <Plus className="size-3.5" />{zh ? '保存新账号' : 'Save a new login'}
            </Button>}
            <p className="px-1 text-fg-muted">{zh ? '仅匹配当前网站。填入后请在网页上提交。' : 'Only for this site. Submit on the page after filling.'}</p>
          </div>}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
