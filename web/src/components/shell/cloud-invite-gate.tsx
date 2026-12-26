import { CheckCircle2, KeyRound, Loader2, LogOut, RefreshCw, ShieldAlert, Sparkles } from 'lucide-react';
import { useState, type FormEvent } from 'react';

import { APP_CHROME_DRAG_CLASS, APP_CHROME_NO_DRAG_CLASS } from '@/components/shell/app-chrome';
import { BrandLogo } from '@/components/shell/brand-logo';
import { PreferenceSelectFields } from '@/components/shell/preference-select-fields';
import { Button } from '@/components/ui/button';
import { messages } from '@/i18n/messages';
import { redeemCloudInviteCode, submitCloudWaitlist } from '@/lib/cloud-mode';
import { initGatewayFromWindow, useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';

/**
 * Rendered when a user is signed in to XOPC Cloud (`VITE_XOPC_CLOUD_MODE=true`),
 * but the deployment is in `invite_only` launch mode and their account has not yet
 * been allowlisted/invited (or has been suspended by an administrator).
 */
export function CloudInviteGate() {
  const language = useLocaleStore((s) => s.language);
  const zh = language === 'zh';
  const m = messages(language);

  const cloudBootstrap = useGatewayStore((s) => s.cloudBootstrap);
  const clearBrowserSession = useGatewayStore((s) => s.clearBrowserSession);
  const refreshCloudBootstrap = useGatewayStore((s) => s.refreshCloudBootstrap);

  const access = cloudBootstrap?.access;
  const isRevoked = access?.status === 'revoked';
  const [inviteCode, setInviteCode] = useState('');
  const [waitlistNote, setWaitlistNote] = useState('');
  const [waitlistSubmitted, setWaitlistSubmitted] = useState(access?.waitlistStatus === 'pending');
  const [busy, setBusy] = useState<'redeem' | 'waitlist' | 'refresh' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const effectiveWaitlistPending = waitlistSubmitted || access?.waitlistStatus === 'pending';
  const waitlistRejected = access?.waitlistStatus === 'rejected';

  const handleRedeem = async (event: FormEvent) => {
    event.preventDefault();
    const cleaned = inviteCode.trim();
    if (!cleaned) return;
    setBusy('redeem');
    setError(null);
    try {
      const result = await redeemCloudInviteCode(cleaned);
      if (!result.ok) {
        const localized =
          result.errorCode === 'invite_not_found'
            ? (zh ? '邀请码无效或已停用，请核对后重试。' : 'Invalid or inactive invite code.')
            : result.errorCode === 'invite_expired'
              ? (zh ? '该邀请码已过期。' : 'This invite code has expired.')
              : result.errorCode === 'invite_exhausted'
                ? (zh ? '该邀请码已被使用完毕。' : 'This invite code has already been used.')
                : result.errorCode === 'invite_email_mismatch'
                  ? (zh ? '该邀请码已绑定其他邮箱，请切换对应账号。' : 'This invite code is reserved for another email address.')
                  : result.errorCode === 'invite_rate_limited'
                    ? (zh ? '尝试次数过多，请稍后再试。' : 'Too many attempts. Please try again later.')
                    : (result.message || (zh ? '激活失败，请重试。' : 'Failed to redeem invite code.'));
        setError(localized);
        return;
      }
      await initGatewayFromWindow();
    } catch (err) {
      setError(err instanceof Error ? err.message : (zh ? '网络异常，请稍后重试。' : 'Network error. Please retry.'));
    } finally {
      setBusy(null);
    }
  };

  const handleWaitlist = async (event: FormEvent) => {
    event.preventDefault();
    setBusy('waitlist');
    setError(null);
    try {
      const result = await submitCloudWaitlist(waitlistNote);
      if (!result.ok) {
        setError(result.message || (zh ? '提交申请失败，请稍后重试。' : 'Failed to submit early-access request.'));
        return;
      }
      setWaitlistSubmitted(true);
      await refreshCloudBootstrap();
    } catch (err) {
      setError(err instanceof Error ? err.message : (zh ? '提交失败，请重试。' : 'Request failed.'));
    } finally {
      setBusy(null);
    }
  };

  const handleCheckStatus = async () => {
    setBusy('refresh');
    setError(null);
    try {
      await refreshCloudBootstrap();
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="relative flex min-h-full flex-1 flex-col bg-surface-base">
      <div className={`flex h-14 shrink-0 items-center justify-end px-3 sm:px-4 ${APP_CHROME_DRAG_CLASS}`}>
        <div className={APP_CHROME_NO_DRAG_CLASS} role="group" aria-label={m.appearanceSettings.pageTitle}>
          <PreferenceSelectFields variant="toolbar" sections={['language', 'theme']} />
        </div>
      </div>

      <main id="app-main-content" className="flex flex-1 flex-col items-center justify-center px-4 py-10 sm:px-6">
        <div className="w-full max-w-md rounded-xl border border-edge bg-surface-panel p-6 shadow-popover sm:p-8">
          <div className="flex flex-col items-center gap-2 text-center">
            <BrandLogo className="size-14 shrink-0" alt={m.appBrand} />
            <h1 className="text-balance text-xl font-semibold tracking-tight text-fg">
              {isRevoked
                ? (zh ? '云端访问已暂停' : 'Cloud access suspended')
                : (zh ? 'XOPC Cloud 邀请制内测' : 'XOPC Cloud Early Access')}
            </h1>
            <p className="max-w-sm text-sm leading-relaxed text-fg-muted">
              {isRevoked
                ? (access?.reason || (zh ? '当前账号的云端访问已被管理员暂停，如有疑问请联系支持团队。' : 'Your Cloud access has been suspended by an administrator.'))
                : (zh
                  ? '当前处于受邀内测阶段。请输入内测邀请码立即激活云端工作空间，或提交申请等待审核放行。'
                  : 'XOPC Cloud is currently invite-only. Enter an invite code to unlock your workspace immediately, or join the waitlist.')}
            </p>
          </div>

          {cloudBootstrap?.user.email ? (
            <div className="mt-4 flex items-center justify-between gap-2 rounded-lg border border-edge bg-surface-subtle px-3 py-2 text-xs text-fg-secondary">
              <span className="truncate font-medium">{cloudBootstrap.user.email}</span>
              <button
                type="button"
                className="inline-flex shrink-0 items-center gap-1 text-fg-muted hover:text-fg"
                onClick={() => clearBrowserSession()}
              >
                <LogOut className="size-3.5" aria-hidden />
                {zh ? '切换账号' : 'Sign out'}
              </button>
            </div>
          ) : null}

          {error ? (
            <div className="mt-4 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2.5 text-sm text-fg" role="alert">
              {error}
            </div>
          ) : null}

          {isRevoked ? (
            <div className="mt-6 flex flex-col items-center gap-3 rounded-lg border border-danger/30 bg-danger/5 p-4 text-center text-sm text-fg-secondary">
              <ShieldAlert className="size-6 text-danger" aria-hidden />
              <Button type="button" variant="secondary" className="w-full" onClick={() => clearBrowserSession()}>
                {zh ? '退出当前账号' : 'Sign out'}
              </Button>
            </div>
          ) : (
            <>
              <form onSubmit={(e) => void handleRedeem(e)} className="mt-6 space-y-3">
                <label className="block text-sm font-medium text-fg">
                  {zh ? '内测邀请码' : 'Invite code'}
                  <input
                    type="text"
                    required
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="XOPC-XXXX-XXXX"
                    value={inviteCode}
                    onChange={(e) => setInviteCode(e.target.value.toUpperCase())}
                    className="mt-1.5 block w-full rounded-lg border border-edge bg-surface-base px-3 py-2 text-center font-mono text-sm tracking-[0.15em] text-fg placeholder:text-fg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  />
                </label>
                <Button type="submit" className="w-full" disabled={busy !== null || !inviteCode.trim()}>
                  {busy === 'redeem' ? (
                    <Loader2 className="mr-2 size-4 animate-spin" aria-hidden />
                  ) : (
                    <KeyRound className="mr-2 size-4" aria-hidden />
                  )}
                  {zh ? '激活并进入工作空间' : 'Redeem & unlock workspace'}
                </Button>
              </form>

              <div className="mt-6 border-t border-edge-subtle pt-5">
                {effectiveWaitlistPending ? (
                  <div className="space-y-3 rounded-lg border border-edge bg-surface-subtle p-3.5 text-sm">
                    <div className="flex items-start gap-2.5">
                      <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden />
                      <div className="space-y-1">
                        <p className="font-medium text-fg">
                          {zh ? '已加入内测候补队列' : 'You are on the early-access waitlist'}
                        </p>
                        <p className="text-xs leading-relaxed text-fg-muted">
                          {zh
                            ? '管理员审核通过后即可直接进入，也可以随时在上方输入朋友分享的邀请码立即解锁。'
                            : 'Once an administrator approves your request, click below to enter — or redeem an invite code above anytime.'}
                        </p>
                      </div>
                    </div>
                    <Button
                      type="button"
                      variant="secondary"
                      className="w-full"
                      disabled={busy !== null}
                      onClick={() => void handleCheckStatus()}
                    >
                      {busy === 'refresh' ? (
                        <Loader2 className="mr-2 size-4 animate-spin" aria-hidden />
                      ) : (
                        <RefreshCw className="mr-2 size-4" aria-hidden />
                      )}
                      {zh ? '检查是否已通过审核' : 'Check approval status'}
                    </Button>
                  </div>
                ) : (
                  <form onSubmit={(e) => void handleWaitlist(e)} className="space-y-3">
                    <div className="flex items-center gap-1.5 text-sm font-medium text-fg">
                      <Sparkles className="size-4 text-accent" aria-hidden />
                      <span>{zh ? '还没有邀请码？申请加入内测' : 'Need an invite? Request early access'}</span>
                    </div>
                    {waitlistRejected ? (
                      <p className="text-xs text-fg-muted">
                        {zh
                          ? '此前的内测申请暂未通过。如持有有效邀请码，可直接在上方激活。'
                          : 'Your previous waitlist request was not approved. You can still redeem an invite code above.'}
                      </p>
                    ) : (
                      <>
                        <textarea
                          rows={2}
                          maxLength={500}
                          placeholder={zh ? '简单介绍你的使用场景或团队（选填）' : 'Briefly tell us how you plan to use XOPC (optional)'}
                          value={waitlistNote}
                          onChange={(e) => setWaitlistNote(e.target.value)}
                          className="block w-full resize-none rounded-lg border border-edge bg-surface-base px-3 py-2 text-sm text-fg placeholder:text-fg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                        />
                        <Button type="submit" variant="secondary" className="w-full" disabled={busy !== null}>
                          {busy === 'waitlist' ? <Loader2 className="mr-2 size-4 animate-spin" aria-hidden /> : null}
                          {zh ? '提交内测申请' : 'Join waitlist'}
                        </Button>
                      </>
                    )}
                  </form>
                )}
              </div>
            </>
          )}
        </div>
      </main>
    </div>
  );
}
