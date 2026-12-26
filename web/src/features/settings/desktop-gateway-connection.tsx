import { Check, Cloud, ExternalLink, KeyRound, Loader2, Monitor, Pencil, RefreshCw, ShieldCheck } from 'lucide-react';
import { useEffect, useId, useState, type FormEvent } from 'react';

import { Button } from '@/components/ui/button';
import { Select, SelectOption } from '@/components/ui/popover-select';
import { SecretInput } from '@/components/ui/secret-input';
import { Skeleton } from '@/components/ui/skeleton';
import { useDesktopGatewayConnection } from '@/features/gateway/use-desktop-gateway-connection';
import { CloudCompanionBridgePanel } from '@/features/settings/cloud-companion-bridge-panel';
import { settingsFormSectionClassName } from '@/features/settings/settings-form-section.utils';
import { openExternalHttpLink } from '@/lib/app-link';
import { useLocaleStore } from '@/stores/locale-store';
import type { ElectronCloudCompanionDiscovery } from '@/types/electron';

function originError(value: string, zh: boolean): string {
  try {
    const url = new URL(value.trim());
    if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) return zh ? '请填写服务地址，不包含路径、密码或查询参数。' : 'Use the server address without paths, credentials or query parameters.';
    if (url.protocol === 'https:' || url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return '';
    return zh ? '远端服务请使用 HTTPS；SSH 转发可使用本机 HTTP 地址。' : 'Use HTTPS for a remote server, or a loopback HTTP address for an SSH tunnel.';
  } catch { return zh ? '请输入完整地址，例如 https://gateway.example.com。' : 'Enter a full address, such as https://gateway.example.com.'; }
}
function connectionError(value: unknown, zh: boolean): string {
  const raw = value instanceof Error ? value.message : String(value ?? '');
  if (/AUTH_FAILED|credential|access token/i.test(raw)) return zh ? '访问令牌未通过验证，请检查后重试。' : 'The access token was rejected. Check it and try again.';
  if (/INCOMPATIBLE/.test(raw)) return zh ? '此服务与当前客户端版本不兼容，请更新后重试。' : 'This server is incompatible with the client. Update it and try again.';
  if (/IDENTITY_CHANGED/.test(raw)) return zh ? '服务器身份发生变化，请确认地址并重新输入令牌。' : 'The server identity changed. Confirm the address and enter the token again.';
  return zh ? '暂时无法连接，请检查服务地址和网络后重试。' : 'Unable to connect. Check the server address and network, then try again.';
}
function hostLabel(origin: string) { try { return new URL(origin).host; } catch { return origin; } }

export function DesktopGatewayConnection() {
  const api = window.electronAPI?.gateway;
  const zh = useLocaleStore(state => state.language) === 'zh';
  const { data, error: loadError, mutate } = useDesktopGatewayConnection();
  const id = useId();
  const [editing, setEditing] = useState(false);
  const [mode, setMode] = useState<'local' | 'remote' | 'cloud' | null>(null);
  const [origin, setOrigin] = useState<string | null>(null);
  const [platformUrl, setPlatformUrl] = useState('https://console.xopc.ai');
  const [customPlatformOpen, setCustomPlatformOpen] = useState(false);
  const [cloudDiscovery, setCloudDiscovery] = useState<ElectronCloudCompanionDiscovery | null>(null);
  const [discovering, setDiscovering] = useState(false);
  const [credential, setCredential] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [addressError, setAddressError] = useState('');
  const [cloudEmail, setCloudEmail] = useState('');
  const [cloudOtp, setCloudOtp] = useState('');
  const [cloudOtpSent, setCloudOtpSent] = useState(false);
  const [cloudOtpBusy, setCloudOtpBusy] = useState(false);
  const [cloudInviteRequired, setCloudInviteRequired] = useState(false);
  const [cloudInviteRevoked, setCloudInviteRevoked] = useState(false);
  const [cloudInviteCode, setCloudInviteCode] = useState('');
  const [cloudWaitlistPending, setCloudWaitlistPending] = useState(false);
  const [cloudWaitlistNote, setCloudWaitlistNote] = useState('');
  const [cloudInviteBusy, setCloudInviteBusy] = useState(false);
  const supportsCloudOtp = Boolean(api?.cloudSendOtp && api?.cloudVerifyOtp);
  const supportsCloudCompanion = Boolean(api?.discoverCloud && api?.connectCloud);
  const supportsCloud = supportsCloudOtp || supportsCloudCompanion;

  const selected = mode ?? data?.mode ?? 'local';

  const runCloudDiscovery = async (targetPlatformUrl: string) => {
    if (!api?.discoverCloud) return;
    const validation = originError(targetPlatformUrl, zh);
    setAddressError(validation);
    if (validation) {
      setCloudDiscovery(null);
      return;
    }
    setDiscovering(true);
    setError('');
    try {
      const res = await api.discoverCloud({ platformUrl: targetPlatformUrl.trim() });
      if (!res.ok) {
        setCloudDiscovery(null);
        setError(res.error);
        return;
      }
      setCloudDiscovery(res.discovery);
      if (!res.discovery.managedRuntime) {
        setError(zh ? '该平台未启用托管云端大脑服务（managedRuntime）。' : 'This platform does not have managed Cloud Brain enabled.');
      }
    } catch (cause) {
      setCloudDiscovery(null);
      setError(connectionError(cause, zh));
    } finally {
      setDiscovering(false);
    }
  };

  useEffect(() => {
    if (selected === 'cloud' && supportsCloudCompanion) {
      void runCloudDiscovery(platformUrl);
    }
  }, [selected, supportsCloudCompanion]);

  useEffect(() => {
    if (selected !== 'cloud' || !data?.hasCloudSession || !api?.cloudBootstrap) return;
    let cancelled = false;
    void api.cloudBootstrap().then((res) => {
      if (cancelled || !res.ok) return;
      const access = res.bootstrap.access;
      if (access && !access.allowed) {
        setCloudInviteRequired(true);
        setCloudInviteRevoked(access.status === 'revoked');
        setCloudWaitlistPending(access.waitlistStatus === 'pending');
      } else {
        setCloudInviteRequired(false);
        setCloudInviteRevoked(false);
      }
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [selected, data?.hasCloudSession]);

  if (!api?.connection) return null;
  const address = origin ?? data?.remoteOrigin ?? '';
  const currentAddress = data?.origin || (data?.mode === 'remote' ? data.remoteOrigin : '');
  const expanded = editing || Boolean(data && (!data.origin || data.error));
  const savedCredential = data?.hasCredential && address.trim().replace(/\/$/, '') === data.remoteOrigin;
  const changed = selected === 'cloud'
    ? Boolean(
      (supportsCloudOtp && (data?.hasCloudSession || (cloudOtpSent && cloudOtp.trim().length >= 4)))
      || (cloudDiscovery?.managedRuntime && (cloudDiscovery.hasSavedCloudToken || credential.trim())),
    )
    : selected !== data?.mode || selected === 'remote' && (address.trim().replace(/\/$/, '') !== data?.remoteOrigin || !!credential.trim());
  const reset = () => {
    setEditing(false);
    setMode(null);
    setOrigin(null);
    setCredential('');
    setCloudOtp('');
    setCloudOtpSent(false);
    setCloudInviteRequired(false);
    setCloudInviteRevoked(false);
    setCloudInviteCode('');
    setCloudWaitlistPending(false);
    setCloudWaitlistNote('');
    setError('');
    setAddressError('');
    setCustomPlatformOpen(false);
  };
  const sendOtp = async () => {
    if (!api.cloudSendOtp || !cloudEmail.trim()) return;
    setCloudOtpBusy(true);
    setError('');
    try {
      const res = await api.cloudSendOtp({ email: cloudEmail.trim() });
      if (!res.ok) throw new Error(res.error);
      setCloudOtpSent(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : connectionError(cause, zh));
    } finally {
      setCloudOtpBusy(false);
    }
  };
  const signOutCloud = async () => {
    if (!api.cloudSignOut) return;
    setBusy(true);
    setError('');
    try {
      const res = await api.cloudSignOut();
      if (!res.ok) throw new Error(res.error);
      await mutate();
      reset();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : connectionError(cause, zh));
    } finally {
      setBusy(false);
    }
  };
  const redeemInvite = async () => {
    if (!api.cloudRedeemInvite || !cloudInviteCode.trim()) return;
    setCloudInviteBusy(true);
    setError('');
    try {
      const res = await api.cloudRedeemInvite({ code: cloudInviteCode.trim() });
      if (!res.ok) throw new Error(res.error || (zh ? '邀请码无效或已失效' : 'Invalid or expired invite code'));
      setCloudInviteRequired(false);
      setCloudInviteCode('');
      await mutate();
      reset();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : connectionError(cause, zh));
    } finally {
      setCloudInviteBusy(false);
    }
  };
  const joinWaitlist = async () => {
    if (!api.cloudJoinWaitlist) return;
    setCloudInviteBusy(true);
    setError('');
    try {
      const res = await api.cloudJoinWaitlist({ note: cloudWaitlistNote.trim() || undefined });
      if (!res.ok) throw new Error(res.error || (zh ? '提交申请失败' : 'Failed to join waitlist'));
      setCloudWaitlistPending(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : connectionError(cause, zh));
    } finally {
      setCloudInviteBusy(false);
    }
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (selected === 'cloud') {
      if (supportsCloudOtp && !customPlatformOpen) {
        setBusy(true);
        setError('');
        try {
          if (cloudOtpSent && cloudOtp.trim()) {
            const res = await api.cloudVerifyOtp!({ email: cloudEmail.trim(), otp: cloudOtp.trim() });
            if (!res.ok) throw new Error(res.error);
            if (res.inviteRequired) {
              setCloudInviteRequired(true);
              setCloudInviteRevoked(res.access?.status === 'revoked');
              setCloudWaitlistPending(res.access?.waitlistStatus === 'pending');
              setCloudOtp('');
              setCloudOtpSent(false);
              await mutate();
              return;
            }
          } else if (data?.hasCloudSession) {
            if (cloudInviteRequired && cloudInviteCode.trim() && api.cloudRedeemInvite) {
              const redeemed = await api.cloudRedeemInvite({ code: cloudInviteCode.trim() });
              if (!redeemed.ok) throw new Error(redeemed.error || (zh ? '邀请码无效' : 'Invalid invite code'));
              setCloudInviteRequired(false);
              setCloudInviteCode('');
            } else {
              const res = await api.switchConnection({ mode: 'cloud' });
              if (!res.ok) throw new Error(res.error);
            }
          } else {
            throw new Error(zh ? '请先输入邮箱并发送验证码登录 XOPC Cloud。' : 'Enter your email and verification code to sign in to XOPC Cloud.');
          }
          await mutate();
          reset();
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : connectionError(cause, zh));
        } finally {
          setBusy(false);
        }
        return;
      }
      if (!api.connectCloud) return;
      const validation = originError(platformUrl, zh);
      setAddressError(validation);
      if (validation) return;
      setBusy(true);
      setError('');
      try {
        const result = await api.connectCloud({
          platformUrl: platformUrl.trim(),
          ...(credential.trim() ? { credential: credential.trim() } : {}),
        });
        if (!result.ok) {
          if (result.code === 'AUTH_REQUIRED') {
            setError(zh ? '请先在云端控制台登录授权，或在下方输入访问令牌。' : 'Sign in via Cloud Console first, or enter an access token below.');
            return;
          }
          throw new Error(result.error);
        }
        await mutate();
        reset();
      } catch (cause) {
        setError(connectionError(cause, zh));
      } finally {
        setBusy(false);
      }
      return;
    }
    if (selected === 'remote') {
      const validation = originError(address, zh); setAddressError(validation);
      if (validation) return;
      if (!credential.trim() && !savedCredential) { setError(zh ? '请输入此服务的访问令牌。' : 'Enter the access token for this server.'); return; }
    }
    setBusy(true); setError('');
    try {
      const result = await api.switchConnection({ mode: selected, ...(selected === 'remote' ? { origin: address.trim(), ...(credential.trim() ? { credential: credential.trim() } : {}) } : {}) });
      if (!result.ok) throw new Error(result.error);
      await mutate(); reset();
    } catch (cause) { setError(connectionError(cause, zh)); }
    finally { setBusy(false); }
  };
  const Icon = data?.mode === 'remote' || data?.mode === 'cloud' ? Cloud : Monitor;
  return <section className={settingsFormSectionClassName()} aria-label={zh ? '桌面 Gateway 连接' : 'Desktop Gateway connection'}>
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
      <div className="flex min-w-0 flex-1 basis-52 gap-2.5">
        <div className="flex size-7 shrink-0 items-center justify-center text-fg-muted"><Icon className="size-4" strokeWidth={1.75} aria-hidden /></div>
        <div className="min-w-0 flex-1">
          <p className="mb-1 text-xs font-medium text-fg-muted">{zh ? '当前连接' : 'Current connection'}</p>
          {!data && !loadError ? <Skeleton className="h-5 w-48 max-w-full" /> : <>
            <div className="flex flex-wrap items-center gap-2"><h2 className="text-sm font-semibold text-fg [overflow-wrap:anywhere]">{data?.mode === 'cloud' ? 'XOPC Cloud' : data?.mode === 'remote' ? hostLabel(currentAddress) || (zh ? '远端 Gateway' : 'Remote Gateway') : (zh ? '本地 Gateway' : 'Local Gateway')}</h2><span className="text-xs text-fg-muted">{data?.mode === 'cloud' ? (data.cloudEmail || (zh ? '云端托管' : 'Hosted Cloud')) : data?.mode === 'remote' ? (zh ? '远端' : 'Remote') : (zh ? '此电脑' : 'This computer')}</span></div>
            {currentAddress && <p className="mt-1 font-mono text-xs text-fg-muted [overflow-wrap:anywhere]">{currentAddress}</p>}
          </>}
        </div>
      </div>
      {data && !expanded ? <Button variant="tonal" onClick={() => setEditing(true)} className="shrink-0 gap-1.5"><Pencil className="size-3.5" aria-hidden />{zh ? '更改连接' : 'Change connection'}</Button> : null}
    </div>
    <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-fg-muted" role="status">
      <span className="inline-flex items-center gap-1.5"><ShieldCheck className="size-3.5" aria-hidden />{zh ? '连接选择仅影响此客户端' : 'Connection selection applies to this client'}</span>
      <span className="inline-flex items-center gap-1.5">{data?.endpointConnected ? <Check className="size-3.5 text-success-fg" aria-hidden /> : <Monitor className="size-3.5" aria-hidden />}{data?.endpointConnected ? (zh ? '本机已授权能力已就绪' : 'Authorized local capabilities ready') : (zh ? '本机能力等待连接' : 'Local capabilities awaiting connection')}</span>
    </div>
    {expanded ? <form onSubmit={event => void save(event)} className="mt-4 space-y-5 border-t border-edge-subtle pt-4">
      <div><h3 className="text-sm font-semibold text-fg">{zh ? '更改 Gateway 连接' : 'Change Gateway connection'}</h3><p className="mt-1 text-xs leading-relaxed text-fg-muted">{zh ? '连接后，聊天和工作数据来自所选服务；本机授权保持不变。' : 'Chats and work come from the selected server. Your local permissions stay in place.'}</p></div>
      <div className="max-w-xs"><label htmlFor={id + '-mode'} className="mb-2 block text-sm font-medium text-fg">{zh ? '连接到' : 'Connect to'}</label><Select id={id + '-mode'} aria-label={zh ? '连接到' : 'Connect to'} value={selected} onChange={event => { setMode(event.target.value as 'local' | 'remote' | 'cloud'); setError(''); setAddressError(''); }} disabled={busy}><SelectOption value="local">{zh ? '本地 Gateway' : 'Local Gateway'}</SelectOption>{supportsCloud ? <SelectOption value="cloud">{zh ? 'XOPC Cloud 云端大脑（伴侣模式）' : 'XOPC Cloud Brain (Companion)'}</SelectOption> : null}<SelectOption value="remote">{zh ? '远端 Gateway' : 'Remote Gateway'}</SelectOption></Select></div>
      {selected === 'cloud' ? (
        supportsCloudOtp && !customPlatformOpen ? (
          <div className="space-y-4 rounded-lg bg-surface-panel/70 p-4" data-cloud-account-wizard>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-sm font-medium text-fg">
                  {zh ? 'XOPC Cloud 云端账号直连' : 'XOPC Cloud Account'}
                </p>
                <p className="mt-0.5 text-xs text-fg-muted">
                  {zh
                    ? '无需本地运行后台 Gateway，使用邮箱验证码一键直连 app.xopc.ai（每月赠送体验额度）。'
                    : 'Zero local gateway setup — sign in with email code to connect directly to app.xopc.ai.'}
                </p>
              </div>
              {data?.hasCloudSession && api.cloudSignOut ? (
                <Button type="button" variant="ghost" disabled={busy} onClick={() => void signOutCloud()}>
                  {zh ? '退出云账号' : 'Sign out'}
                </Button>
              ) : null}
            </div>
            {data?.hasCloudSession ? (
              <div className="space-y-3">
                <div className="rounded-lg bg-surface-panel px-3 py-2.5 text-xs">
                  <p className="flex items-center gap-1.5 font-medium text-success-fg">
                    <Check className="size-3.5 shrink-0" aria-hidden />
                    <span>
                      {zh
                        ? `已登录 ${data.cloudEmail || 'XOPC Cloud'}（${data.cloudOrigin || 'https://app.xopc.ai'}）`
                        : `Signed in as ${data.cloudEmail || 'XOPC Cloud'} (${data.cloudOrigin || 'https://app.xopc.ai'})`}
                    </span>
                  </p>
                </div>
                {cloudInviteRequired ? (
                  <div className="space-y-2.5 rounded-lg border border-edge bg-surface-panel p-3 text-xs" data-cloud-invite-gate>
                    <p className="font-medium text-fg">
                      {cloudInviteRevoked
                        ? (zh ? '当前账号的云端访问已暂停' : 'Cloud access suspended')
                        : (zh ? 'XOPC Cloud 邀请制内测：请输入邀请码激活' : 'XOPC Cloud Early Access: Enter an invite code')}
                    </p>
                    {!cloudInviteRevoked ? (
                      <>
                        <div className="flex gap-2">
                          <input
                            type="text"
                            value={cloudInviteCode}
                            onChange={e => { setCloudInviteCode(e.target.value.toUpperCase()); setError(''); }}
                            disabled={busy || cloudInviteBusy}
                            placeholder="XOPC-XXXX-XXXX"
                            className="h-9 flex-1 rounded-lg border border-edge bg-surface-inset px-3 font-mono text-xs tracking-wider text-fg outline-none focus-visible:ring-2 focus-visible:ring-accent"
                          />
                          <Button
                            type="button"
                            variant="primary"
                            disabled={busy || cloudInviteBusy || !cloudInviteCode.trim()}
                            onClick={() => void redeemInvite()}
                          >
                            {cloudInviteBusy ? (zh ? '激活中…' : 'Activating…') : (zh ? '激活' : 'Redeem')}
                          </Button>
                        </div>
                        {cloudWaitlistPending ? (
                          <p className="text-fg-muted">
                            {zh ? '已加入内测候补队列，审核通过后可直接点击「连接并切换」。' : 'You are on the waitlist. Once approved, click Connect and switch.'}
                          </p>
                        ) : (
                          <div className="flex flex-wrap items-center gap-2 pt-1">
                            <input
                              type="text"
                              value={cloudWaitlistNote}
                              onChange={e => setCloudWaitlistNote(e.target.value)}
                              disabled={busy || cloudInviteBusy}
                              placeholder={zh ? '没有邀请码？填写用途申请内测（选填）' : 'No invite? Add a short note to join waitlist (optional)'}
                              className="h-8 flex-1 rounded-lg border border-edge bg-surface-inset px-2.5 text-xs text-fg outline-none focus-visible:ring-2 focus-visible:ring-accent"
                            />
                            <Button
                              type="button"
                              variant="tonal"
                              disabled={busy || cloudInviteBusy}
                              onClick={() => void joinWaitlist()}
                            >
                              {zh ? '申请内测' : 'Join waitlist'}
                            </Button>
                          </div>
                        )}
                      </>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : (
              <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
                <input
                  type="email"
                  value={cloudEmail}
                  onChange={e => { setCloudEmail(e.target.value); setError(''); }}
                  disabled={busy || cloudOtpBusy || cloudOtpSent}
                  placeholder={zh ? '输入邮箱地址' : 'Email address'}
                  className="h-9 w-full rounded-lg border border-edge bg-surface-inset px-3 text-xs text-fg outline-none focus-visible:ring-2 focus-visible:ring-accent"
                />
                <Button type="button" variant="tonal" disabled={busy || cloudOtpBusy || !cloudEmail.includes('@') || cloudOtpSent} onClick={() => void sendOtp()}>
                  {cloudOtpBusy ? (zh ? '发送中…' : 'Sending…') : cloudOtpSent ? (zh ? '已发送' : 'Code sent') : (zh ? '发送验证码' : 'Send code')}
                </Button>
                {cloudOtpSent ? (
                  <div className="sm:col-span-2">
                    <input
                      type="text"
                      inputMode="numeric"
                      value={cloudOtp}
                      onChange={e => { setCloudOtp(e.target.value); setError(''); }}
                      disabled={busy}
                      placeholder={zh ? '输入 6 位邮箱验证码，然后点击下方「连接并切换」' : 'Enter 6-digit code, then click Connect and switch'}
                      className="h-9 w-full rounded-lg border border-edge bg-surface-inset px-3 text-xs text-fg outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    />
                  </div>
                ) : null}
              </div>
            )}
            {supportsCloudCompanion ? (
              <button
                type="button"
                onClick={() => setCustomPlatformOpen(true)}
                className="inline-flex cursor-pointer items-center text-xs text-fg-muted hover:text-fg hover:underline"
              >
                {zh ? '使用私有部署企业平台地址…' : 'Use self-hosted enterprise platform URL…'}
              </button>
            ) : null}
          </div>
        ) : (
        <div className="space-y-4 rounded-lg bg-surface-panel/70 p-4" data-cloud-companion-wizard>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-sm font-medium text-fg">
                {discovering
                  ? (zh ? '正在通过 /.well-known/xopc-platform 发现云端大脑…' : 'Discovering Cloud Brain via /.well-known/xopc-platform…')
                  : cloudDiscovery
                    ? `${cloudDiscovery.displayName} (${cloudDiscovery.region})`
                    : (zh ? 'XOPC Cloud 云端伴侣模式' : 'XOPC Cloud Companion Mode')}
              </p>
              <p className="mt-0.5 text-xs text-fg-muted">
                {zh
                  ? '切换后本机不再运行后台 Gateway 进程，仅作为轻量伴侣端按需响应 @本机 授权调用。'
                  : 'Runs as a lightweight local companion without a background Gateway server.'}
              </p>
            </div>
            <button
              type="button"
              disabled={discovering || busy}
              onClick={() => void runCloudDiscovery(platformUrl)}
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-edge bg-surface-panel px-2.5 text-xs font-medium text-fg hover:bg-surface-hover disabled:opacity-50"
            >
              <RefreshCw className={`size-3.5 ${discovering ? 'animate-spin' : ''}`} aria-hidden />
              <span>{zh ? '重新检测' : 'Rediscover'}</span>
            </button>
          </div>

          {cloudDiscovery?.managedRuntime ? (
            <div className="rounded-lg bg-surface-panel px-3 py-2.5 text-xs">
              {cloudDiscovery.hasSavedCloudToken ? (
                <p className="flex items-center gap-1.5 font-medium text-success-fg">
                  <Check className="size-3.5 shrink-0" aria-hidden />
                  <span>
                    {zh
                      ? `已检测到本机已登录云账号，可直接一键连接至 ${cloudDiscovery.brainOrigin}`
                      : `Signed-in XOPC Cloud account detected — ready to connect to ${cloudDiscovery.brainOrigin}`}
                  </span>
                </p>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-fg-muted">
                    {zh ? '尚未检测到本机云账号令牌，可前往控制台登录获取授权：' : 'No local cloud token detected yet. Sign in via Console:'}
                  </span>
                  <button
                    type="button"
                    onClick={() => void openExternalHttpLink(cloudDiscovery.consoleLoginUrl)}
                    className="inline-flex cursor-pointer items-center gap-1 font-medium text-accent-fg hover:underline"
                  >
                    <span>{zh ? '打开云端控制台登录' : 'Sign in at Cloud Console'}</span>
                    <ExternalLink className="size-3" aria-hidden />
                  </button>
                </div>
              )}
            </div>
          ) : null}

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              {customPlatformOpen ? (
                <>
                  <label htmlFor={id + '-platform-url'} className="mb-1.5 block text-xs font-medium text-fg">
                    {zh ? '平台服务发现地址' : 'Platform discovery URL'}
                  </label>
                  <input
                    id={id + '-platform-url'}
                    value={platformUrl}
                    onChange={e => { setPlatformUrl(e.target.value); setAddressError(''); }}
                    onBlur={() => void runCloudDiscovery(platformUrl)}
                    disabled={busy}
                    placeholder="https://console.xopc.ai"
                    spellCheck={false}
                    className="h-9 w-full rounded-lg border border-edge bg-surface-panel px-3 text-xs text-fg outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  />
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setCustomPlatformOpen(true)}
                  className="mt-1 inline-flex cursor-pointer items-center text-xs text-fg-muted hover:text-fg hover:underline"
                >
                  {zh ? '使用私有部署企业平台地址…' : 'Use self-hosted enterprise platform URL…'}
                </button>
              )}
            </div>
            {(!cloudDiscovery?.hasSavedCloudToken || credential) ? (
              <div>
                <label htmlFor={id + '-cloud-token'} className="mb-1.5 block text-xs font-medium text-fg">
                  {zh ? '云端访问令牌（可选覆盖）' : 'Cloud access token'}
                </label>
                <SecretInput
                  id={id + '-cloud-token'}
                  value={credential}
                  onChange={setCredential}
                  disabled={busy}
                  hideCopy
                  autoComplete="new-password"
                  placeholder={zh ? '粘贴云端授权令牌' : 'Paste cloud access token'}
                  labels={zh ? { show: '显示令牌', hide: '隐藏令牌', copy: '复制', copied: '已复制' } : { show: 'Show token', hide: 'Hide token', copy: 'Copy', copied: 'Copied' }}
                />
              </div>
            ) : null}
          </div>
        </div>
        )
      ) : selected === 'remote' ? <div className="grid gap-5 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <div><label htmlFor={id + '-origin'} className="mb-2 block text-sm font-medium text-fg">{zh ? '服务地址' : 'Server address'}</label><input id={id + '-origin'} aria-invalid={!!addressError} aria-describedby={id + '-origin-help'} value={address} onBlur={() => setAddressError(originError(address, zh))} onChange={event => { setOrigin(event.target.value); setAddressError(''); }} disabled={busy} placeholder="https://gateway.example.com" autoComplete="url" spellCheck={false} className="h-10 w-full rounded-lg border border-edge bg-surface-inset px-3 text-sm text-fg outline-none focus-visible:ring-2 focus-visible:ring-accent" /><p id={id + '-origin-help'} className={`mt-2 text-xs leading-relaxed ${addressError ? 'text-danger-fg' : 'text-fg-subtle'}`}>{addressError || (zh ? '使用 HTTPS 地址；SSH 转发可填写本机地址。' : 'Use HTTPS, or a loopback address for an SSH tunnel.')}</p></div>
        <div><label htmlFor={id + '-token'} className="mb-2 block text-sm font-medium text-fg">{zh ? '访问令牌' : 'Access token'}</label><SecretInput id={id + '-token'} value={credential} onChange={setCredential} disabled={busy} hideCopy autoComplete="new-password" placeholder={savedCredential ? (zh ? '已保存，留空继续使用' : 'Saved; leave empty to keep') : (zh ? '输入服务访问令牌' : 'Enter the server access token')} labels={zh ? { show: '显示令牌', hide: '隐藏令牌', copy: '复制', copied: '已复制' } : { show: 'Show token', hide: 'Hide token', copy: 'Copy', copied: 'Copied' }} /><p className="mt-2 flex items-center gap-1.5 text-xs text-fg-subtle"><KeyRound className="size-3" aria-hidden />{zh ? '使用此电脑的系统密钥链加密保存' : 'Encrypted with this computer’s system keychain'}</p></div>
      </div> : <p className="text-sm text-fg-muted">{zh ? '使用此电脑运行的 Gateway 和工作数据。' : 'Use the Gateway and work data on this computer.'}</p>}
      {(error || data?.error || loadError) ? <p role="alert" className="text-sm text-danger-fg">{error || connectionError(data?.error || loadError, zh)}</p> : null}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {data?.origin ? <Button type="button" variant="ghost" disabled={busy} onClick={reset}>{zh ? '取消' : 'Cancel'}</Button> : null}
        <Button type="submit" variant="primary" disabled={busy || !changed && !!data?.origin && !data.error}>{busy ? <Loader2 className="mr-1.5 size-4 animate-spin" aria-hidden /> : null}{busy ? (zh ? '正在连接…' : 'Connecting…') : (zh ? '连接并切换' : 'Connect and switch')}</Button>
      </div>
    </form> : null}
    {loadError && !expanded ? <div className="mt-4"><p role="alert" className="text-sm text-danger-fg">{connectionError(loadError, zh)}</p><Button variant="tonal" className="mt-3" onClick={() => void mutate()}>{zh ? '重试' : 'Retry'}</Button></div> : null}
    <CloudCompanionBridgePanel isCloudMode={data?.mode === 'cloud'} />
  </section>;
}
