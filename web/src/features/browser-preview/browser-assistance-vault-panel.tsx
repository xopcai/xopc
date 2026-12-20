import { isSensitiveFinancialOrigin } from '@xopcai/gateway-contract';
import { Eye, EyeOff, KeyRound, Loader2, Lock, Plus, ShieldCheck } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

import {
  fetchAssistanceBrowserVault,
  submitAssistanceVaultLogin,
  submitAssistanceVaultOtp,
  vaultErrorText,
  type AssistanceBrowserVaultContext,
  type BrowserVaultEntry,
  type BrowserVaultPolicy,
} from './browser-vault-api';

export interface BrowserAssistanceVaultPanelProps {
  conversationId: string;
  assistanceId: string;
  category: 'login' | 'mfa';
  site?: string;
  zh: boolean;
  onResumed?: () => void;
}

function originHostLabel(origin: string, fallback?: string): string {
  try {
    return new URL(origin).host || fallback || origin;
  } catch {
    return fallback || origin;
  }
}

export function BrowserAssistanceVaultPanel(props: BrowserAssistanceVaultPanelProps) {
  // Remount cleanly whenever the active assistance wait or category changes so draft secrets are discarded immediately.
  return (
    <AssistanceVaultPanelInner
      key={`${props.conversationId}:${props.assistanceId}:${props.category}`}
      {...props}
    />
  );
}

function AssistanceVaultPanelInner({
  conversationId,
  assistanceId,
  category,
  site,
  zh,
  onResumed,
}: BrowserAssistanceVaultPanelProps) {
  const formId = useId();
  const [context, setContext] = useState<AssistanceBrowserVaultContext | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [showDirectForm, setShowDirectForm] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [saveToVault, setSaveToVault] = useState(true);
  const [policy, setPolicy] = useState<BrowserVaultPolicy>('ask');
  const [otpCode, setOtpCode] = useState('');

  const [busyKey, setBusyKey] = useState('');
  const [notice, setNotice] = useState<{ error?: boolean; text: string } | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      setPassword('');
      setOtpCode('');
    };
  }, []);

  useEffect(() => {
    let stale = false;
    setLoading(true);
    setLoadError('');
    void fetchAssistanceBrowserVault(conversationId, assistanceId)
      .then((result) => {
        if (stale) return;
        setContext(result);
        const financial = result.sensitiveOrigin || isSensitiveFinancialOrigin(result.origin);
        setPolicy(financial ? 'manual_only' : 'ask');
        const qrOnlyColdStart = result.entries.length === 0
          && Boolean(result.formHints && !result.formHints.hasPasswordInput && result.formHints.hasQrLoginCue);
        setShowDirectForm(result.entries.length === 0 && !qrOnlyColdStart);
      })
      .catch((error) => {
        if (stale) return;
        setContext(null);
        setLoadError(vaultErrorText(error, zh));
      })
      .finally(() => {
        if (!stale) setLoading(false);
      });
    return () => {
      stale = true;
    };
  }, [conversationId, assistanceId, zh]);

  const busy = busyKey.length > 0 || submitted;
  const host = context ? originHostLabel(context.origin, site) : (site || '');
  const financial = Boolean(context && (context.sensitiveOrigin || isSensitiveFinancialOrigin(context.origin)));
  const entries = context?.entries ?? [];
  const totpEntries = entries.filter((entry) => entry.hasTotp);
  const qrOnlyCollapsed = category === 'login'
    && entries.length === 0
    && !showDirectForm
    && Boolean(context?.formHints && !context.formHints.hasPasswordInput && context.formHints.hasQrLoginCue);

  const handleSavedLogin = async (entry: BrowserVaultEntry) => {
    if (busy) return;
    setBusyKey(`saved:${entry.id}`);
    setNotice(null);
    try {
      const result = await submitAssistanceVaultLogin(conversationId, {
        mode: 'saved',
        assistanceId,
        credentialId: entry.id,
        autoResume: true,
      });
      if (!mountedRef.current) return;
      if (!result.filledUsername && !result.filledPassword) {
        setNotice({
          error: true,
          text: zh
            ? '当前网页未检测到账号密码输入框，请确认页面已切换到密码登录，或使用下方「去浏览器操作」。'
            : 'No login fields found on this page. Switch to password sign-in or use the browser directly.',
        });
        return;
      }
      if (result.resumed) setSubmitted(true);
      setNotice({
        text: zh ? '已安全填入账号密码，正在继续登录…' : 'Credentials filled securely. Resuming sign-in…',
      });
      onResumed?.();
    } catch (error) {
      if (mountedRef.current) {
        setNotice({ error: true, text: vaultErrorText(error, zh) });
      }
    } finally {
      if (mountedRef.current) setBusyKey('');
    }
  };

  const handleDirectLogin = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedUser = username.trim();
    if (busy || !trimmedUser || !password) return;
    const typedPassword = password;
    setBusyKey('direct');
    setNotice(null);
    // Clear plaintext secret from React state while in flight.
    setPassword('');
    try {
      const effectivePolicy: BrowserVaultPolicy = financial ? 'manual_only' : policy;
      const result = await submitAssistanceVaultLogin(conversationId, {
        mode: 'direct',
        assistanceId,
        username: trimmedUser,
        password: typedPassword,
        saveToVault,
        ...(saveToVault ? { policy: effectivePolicy } : {}),
        autoResume: true,
      });
      if (!mountedRef.current) return;
      if (result.savedEntry) {
        setContext((prev) => (prev ? { ...prev, entries: [result.savedEntry!, ...prev.entries] } : prev));
      }
      if (!result.filledUsername && !result.filledPassword) {
        setPassword(typedPassword);
        setNotice({
          error: true,
          text: zh
            ? '当前网页未检测到账号密码输入框，请先切换到密码登录页，或使用下方「去浏览器操作」。'
            : 'No login fields found on this page. Switch to password sign-in or continue in the browser.',
        });
        return;
      }
      setUsername('');
      if (result.resumed) setSubmitted(true);
      setNotice({
        text: result.saveWarning
          ? (zh ? '已安全填入并继续登录（保存到密码本未成功，可稍后在设置中保存）。' : 'Filled securely and resuming (could not save to Vault right now).')
          : result.savedEntry
            ? (zh ? '已保存到密码本并安全填入，正在继续登录…' : 'Saved to Vault and filled securely. Resuming…')
            : (zh ? '已安全填入账号密码，正在继续登录…' : 'Credentials filled securely. Resuming…'),
      });
      onResumed?.();
    } catch (error) {
      if (mountedRef.current) {
        setPassword(typedPassword);
        setNotice({ error: true, text: vaultErrorText(error, zh) });
      }
    } finally {
      if (mountedRef.current) setBusyKey('');
    }
  };

  const handleSavedTotp = async (entry: BrowserVaultEntry) => {
    if (busy) return;
    setBusyKey(`totp:${entry.id}`);
    setNotice(null);
    try {
      const result = await submitAssistanceVaultOtp(conversationId, {
        mode: 'totp',
        assistanceId,
        credentialId: entry.id,
        autoResume: true,
      });
      if (!mountedRef.current) return;
      if (!result.filled) {
        setNotice({
          error: true,
          text: zh
            ? '当前网页未检测到验证码输入框，请先打开验证框或去浏览器操作。'
            : 'No verification code field found on this page. Open it in the browser or retry.',
        });
        return;
      }
      if (result.resumed) setSubmitted(true);
      setNotice({
        text: zh ? '已安全填入动态码，正在继续…' : '2FA code filled securely. Resuming…',
      });
      onResumed?.();
    } catch (error) {
      if (mountedRef.current) {
        setNotice({ error: true, text: vaultErrorText(error, zh) });
      }
    } finally {
      if (mountedRef.current) setBusyKey('');
    }
  };

  const handleDirectOtp = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedCode = otpCode.trim();
    if (busy || !trimmedCode) return;
    setBusyKey('otp-code');
    setNotice(null);
    setOtpCode('');
    try {
      const result = await submitAssistanceVaultOtp(conversationId, {
        mode: 'code',
        assistanceId,
        code: trimmedCode,
        autoResume: true,
      });
      if (!mountedRef.current) return;
      if (!result.filled) {
        setOtpCode(trimmedCode);
        setNotice({
          error: true,
          text: zh
            ? '当前网页未检测到验证码输入框，请去浏览器手动输入。'
            : 'No verification code field found on this page. Complete it in the browser.',
        });
        return;
      }
      if (result.resumed) setSubmitted(true);
      setNotice({
        text: zh ? '已安全填入验证码，正在继续…' : 'Verification code filled securely. Resuming…',
      });
      onResumed?.();
    } catch (error) {
      if (mountedRef.current) {
        setOtpCode(trimmedCode);
        setNotice({ error: true, text: vaultErrorText(error, zh) });
      }
    } finally {
      if (mountedRef.current) setBusyKey('');
    }
  };

  if (loading) {
    return (
      <div className="mx-2.5 mb-2.5 space-y-2 rounded-xl border border-edge-subtle bg-surface-grouped/70 p-2.5">
        <Skeleton className="h-3.5 w-36" />
        <Skeleton className="h-8 w-full rounded-lg" />
        <Skeleton className="h-8 w-full rounded-lg" />
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="mx-2.5 mb-2.5 rounded-xl border border-edge-subtle bg-surface-grouped/70 px-2.5 py-2 text-xs text-fg-muted">
        {loadError}
      </div>
    );
  }

  if (!context) return null;

  const inputClass =
    'h-8 w-full rounded-lg border border-edge bg-surface-panel px-2.5 text-xs text-fg placeholder:text-fg-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent';

  const policyChoices: Array<{ value: BrowserVaultPolicy; label: string }> = [
    { value: 'ask', label: zh ? '每次询问' : 'Ask' },
    { value: 'manual_only', label: zh ? '仅手动' : 'Manual' },
    ...(!financial ? [{ value: 'auto' as const, label: zh ? '自动填' : 'Auto' }] : []),
  ];

  return (
    <div
      data-browser-assistance-vault={category}
      className="mx-2.5 mb-2.5 space-y-2 rounded-xl border border-edge-subtle bg-surface-grouped/70 p-2.5 text-xs"
    >
      <div className="flex items-center justify-between gap-2 text-[11px] text-fg-muted">
        <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-fg">
          {category === 'mfa'
            ? <ShieldCheck className="size-3.5 shrink-0 text-accent" aria-hidden />
            : <Lock className="size-3.5 shrink-0 text-accent" aria-hidden />}
          <span className="truncate">
            {category === 'mfa'
              ? (zh ? `安全填入验证码 · ${host}` : `Secure verification · ${host}`)
              : (zh ? `密码本安全登录 · ${host}` : `Vault sign-in · ${host}`)}
          </span>
        </span>
        <span className="shrink-0 text-[10.5px] text-fg-subtle">
          {zh ? '助手不可见' : 'Hidden from AI'}
        </span>
      </div>

      {category === 'login' ? (
        qrOnlyCollapsed ? (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-edge-subtle bg-surface-panel px-2.5 py-2">
            <span className="text-[11px] text-fg-muted">
              {zh ? '当前页为扫码登录，可直接扫码后继续。' : 'QR sign-in is shown. Scan directly, or use a password.'}
            </span>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setShowDirectForm(true);
                setNotice(null);
              }}
              className="shrink-0 text-[11px] font-medium text-accent hover:underline disabled:opacity-50"
            >
              {zh ? '改用账号密码' : 'Use password'}
            </button>
          </div>
        ) : !showDirectForm && entries.length > 0 ? (
          <div className="space-y-1.5">
            {entries.map((entry) => {
              const rowBusy = busyKey === `saved:${entry.id}`;
              return (
                <div
                  key={entry.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-edge-subtle bg-surface-panel px-2.5 py-2"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <KeyRound className="size-3 shrink-0 text-fg-muted" aria-hidden />
                      <span className="truncate font-medium text-fg">{entry.label}</span>
                      {entry.hasTotp ? (
                        <span className="shrink-0 rounded bg-accent-soft px-1 py-0.5 text-[10px] font-medium text-accent-fg">
                          2FA
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-0.5 truncate text-[11px] text-fg-muted">{entry.usernameHint}</p>
                  </div>
                  <Button
                    type="button"
                    variant="primary"
                    disabled={busy}
                    onClick={() => void handleSavedLogin(entry)}
                    className="h-7 shrink-0 rounded-lg px-2.5 text-xs font-medium"
                  >
                    {rowBusy ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
                    <span>{rowBusy ? (zh ? '填入中…' : 'Filling…') : (zh ? '一键登录' : 'Sign in')}</span>
                  </Button>
                </div>
              );
            })}
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setShowDirectForm(true);
                setNotice(null);
              }}
              className="inline-flex items-center gap-1 px-1 py-0.5 text-[11px] font-medium text-accent hover:underline disabled:opacity-50"
            >
              <Plus className="size-3" aria-hidden />
              <span>{zh ? '使用其他账号登录' : 'Use another account'}</span>
            </button>
          </div>
        ) : (
          <form onSubmit={(event) => void handleDirectLogin(event)} className="space-y-2">
            <div className="space-y-1.5">
              <input
                id={`${formId}-user`}
                name="username"
                type="text"
                autoComplete="username"
                required
                disabled={busy}
                value={username}
                onChange={(event) => {
                  setUsername(event.target.value);
                  if (notice) setNotice(null);
                }}
                placeholder={zh ? '用户名、手机号或邮箱' : 'Username, phone, or email'}
                aria-label={zh ? '用户名、手机号或邮箱' : 'Username, phone, or email'}
                className={inputClass}
              />
              <div className="relative">
                <input
                  id={`${formId}-pass`}
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  required
                  disabled={busy}
                  value={password}
                  onChange={(event) => {
                    setPassword(event.target.value);
                    if (notice) setNotice(null);
                  }}
                  placeholder={zh ? '密码（直填网页，不经过助手）' : 'Password (hidden from assistant)'}
                  aria-label={zh ? '密码' : 'Password'}
                  className={`${inputClass} pr-8`}
                />
                <button
                  type="button"
                  tabIndex={-1}
                  disabled={busy}
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? (zh ? '隐藏密码' : 'Hide password') : (zh ? '显示密码' : 'Show password')}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-1 text-fg-muted hover:text-fg"
                >
                  {showPassword ? <EyeOff className="size-3.5" aria-hidden /> : <Eye className="size-3.5" aria-hidden />}
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-fg-muted select-none">
                <input
                  type="checkbox"
                  checked={saveToVault}
                  disabled={busy}
                  onChange={(event) => setSaveToVault(event.target.checked)}
                  className="size-3.5 rounded border-edge accent-accent"
                />
                <span>{zh ? '安全保存到密码本（下次免输）' : 'Securely save to Vault for next time'}</span>
              </label>

              {saveToVault && !financial ? (
                <div className="flex items-center gap-1" role="radiogroup" aria-label={zh ? '填充策略' : 'Autofill policy'}>
                  {policyChoices.map((choice) => {
                    const selected = policy === choice.value;
                    return (
                      <button
                        key={choice.value}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        disabled={busy}
                        onClick={() => setPolicy(choice.value)}
                        className={`h-6 flex-1 rounded-md border px-2 text-[11px] transition-colors ${
                          selected
                            ? 'border-accent bg-accent-soft font-medium text-accent-fg'
                            : 'border-edge-subtle bg-surface-panel text-fg-muted hover:text-fg'
                        }`}
                      >
                        {choice.label}
                      </button>
                    );
                  })}
                </div>
              ) : saveToVault && financial ? (
                <p className="text-[10.5px] text-fg-subtle">
                  {zh ? '敏感金融站点将自动设为「仅手动」保护策略。' : 'Financial sites default to manual-only protection.'}
                </p>
              ) : null}
            </div>

            <div className="flex items-center gap-2 pt-0.5">
              <Button
                type="submit"
                variant="primary"
                disabled={busy || !username.trim() || !password}
                className="h-8 flex-1 rounded-lg px-3 text-xs font-medium"
              >
                {busyKey === 'direct' ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
                <span>
                  {busyKey === 'direct'
                    ? (zh ? '安全填入中…' : 'Filling securely…')
                    : (zh ? '安全填入并登录' : 'Fill & sign in')}
                </span>
              </Button>
              {entries.length > 0 ? (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    setShowDirectForm(false);
                    setPassword('');
                    setNotice(null);
                  }}
                  className="h-8 shrink-0 rounded-lg px-2 text-xs text-fg-muted"
                >
                  {zh ? '已存账号' : 'Saved'}
                </Button>
              ) : null}
            </div>
          </form>
        )
      ) : (
        <div className="space-y-2">
          {totpEntries.length > 0 ? (
            <div className="space-y-1.5">
              {totpEntries.map((entry) => {
                const rowBusy = busyKey === `totp:${entry.id}`;
                return (
                  <div
                    key={entry.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-edge-subtle bg-surface-panel px-2.5 py-1.5"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium text-fg">{entry.label}</p>
                      <p className="truncate text-[11px] text-fg-muted">{entry.usernameHint}</p>
                    </div>
                    <Button
                      type="button"
                      variant="primary"
                      disabled={busy}
                      onClick={() => void handleSavedTotp(entry)}
                      className="h-7 shrink-0 rounded-lg px-2.5 text-xs font-medium"
                    >
                      {rowBusy ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
                      <span>{rowBusy ? (zh ? '填入中…' : 'Filling…') : (zh ? '填入 2FA' : 'Fill 2FA')}</span>
                    </Button>
                  </div>
                );
              })}
            </div>
          ) : null}

          <form onSubmit={(event) => void handleDirectOtp(event)} className="flex items-center gap-1.5">
            <input
              id={`${formId}-otp`}
              name="one-time-code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={32}
              required
              disabled={busy}
              value={otpCode}
              onChange={(event) => {
                setOtpCode(event.target.value);
                if (notice) setNotice(null);
              }}
              placeholder={zh ? '短信 / 邮箱 / 动态验证码' : 'SMS, email, or 2FA code'}
              aria-label={zh ? '验证码' : 'Verification code'}
              className={`${inputClass} min-w-0 flex-1`}
            />
            <Button
              type="submit"
              variant={totpEntries.length > 0 ? 'secondary' : 'primary'}
              disabled={busy || !otpCode.trim()}
              className="h-8 shrink-0 rounded-lg px-3 text-xs font-medium"
            >
              {busyKey === 'otp-code' ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
              <span>{busyKey === 'otp-code' ? (zh ? '填入中…' : 'Filling…') : (zh ? '填入并继续' : 'Fill & resume')}</span>
            </Button>
          </form>
        </div>
      )}

      {notice ? (
        <p
          role={notice.error ? 'alert' : 'status'}
          className={`text-[11px] leading-relaxed ${notice.error ? 'text-danger-fg' : 'text-fg-muted'}`}
        >
          {notice.text}
        </p>
      ) : null}
    </div>
  );
}
