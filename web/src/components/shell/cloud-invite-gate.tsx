import { Check, KeyRound, Loader2, LogOut, Mail, RefreshCw, ShieldAlert } from 'lucide-react';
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
 * Rendered when a user is signed in to XOPC Cloud (e.g. via Google/Apple/GitHub OAuth),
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
  const [inviteExpanded, setInviteExpanded] = useState(access?.waitlistStatus === 'rejected');
  const [waitlistNote, setWaitlistNote] = useState('');
  const [waitlistSubmitted, setWaitlistSubmitted] = useState(access?.waitlistStatus === 'pending');
  const [busy, setBusy] = useState<'redeem' | 'waitlist' | 'refresh' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const effectiveWaitlistPending = waitlistSubmitted || access?.waitlistStatus === 'pending';
  const waitlistRejected = access?.waitlistStatus === 'rejected';
  const userEmail = cloudBootstrap?.user.email ?? '';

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
      setInviteExpanded(false);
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
    <div className="relative flex min-h-full flex-1 flex-col overflow-x-hidden bg-surface-base">
      <div
        className="pointer-events-none fixed inset-0 z-0"
        style={{
          backgroundImage:
            'radial-gradient(620px 340px at 50% -30px, color-mix(in srgb, var(--color-accent) 9%, transparent), transparent 72%)',
        }}
        aria-hidden="true"
      />

      <div className={`relative z-10 flex h-14 shrink-0 items-center justify-end px-3 sm:px-4 ${APP_CHROME_DRAG_CLASS}`}>
        <div className={APP_CHROME_NO_DRAG_CLASS} role="group" aria-label={m.appearanceSettings.pageTitle}>
          <PreferenceSelectFields variant="toolbar" sections={['language', 'theme']} />
        </div>
      </div>

      <main id="app-main-content" className="relative z-10 flex flex-1 flex-col items-center justify-center px-4 py-8 sm:px-6">
        <div className="flex w-full max-w-[392px] flex-col items-center">
          <div className="mb-6 flex max-w-[360px] flex-col items-center text-center">
            {isRevoked ? (
              <div className="mb-4 flex size-12 items-center justify-center rounded-[14px] bg-danger-soft text-danger" aria-hidden="true">
                <ShieldAlert className="size-5.5" />
              </div>
            ) : effectiveWaitlistPending ? (
              <div className="mb-4 flex size-12 items-center justify-center rounded-[14px] bg-success-soft text-success" aria-hidden="true">
                <Check className="size-5.5" strokeWidth={2.2} />
              </div>
            ) : (
              <div className="mb-4 flex size-12 items-center justify-center rounded-[14px] border border-edge bg-surface-panel shadow-surface">
                <BrandLogo className="size-7 shrink-0" alt={m.appBrand} />
              </div>
            )}

            <h1 className="text-balance text-[22px] font-semibold tracking-tight text-fg">
              {isRevoked
                ? (zh ? '云端访问已暂停' : 'Cloud access suspended')
                : effectiveWaitlistPending
                  ? (zh ? '已加入白名单队列' : 'You’re on the list')
                  : waitlistRejected
                    ? (zh ? '暂未通过内测审核' : 'Request not approved')
                    : (zh ? '申请加入内测白名单' : 'Request early access')}
            </h1>

            <p className="mt-2 text-[13.5px] leading-relaxed text-fg-muted">
              {isRevoked
                ? (access?.reason || (zh ? '当前账号的云端访问已被管理员暂停，如有疑问请联系支持团队。' : 'Your Cloud access has been suspended by an administrator.'))
                : effectiveWaitlistPending
                  ? (zh
                    ? `审核通过后将自动为你开通，并发送邮件至 ${userEmail || '你的邮箱'}。`
                    : `Once approved, we’ll unlock your workspace and email ${userEmail || 'you'}.`)
                  : waitlistRejected
                    ? (zh
                      ? '此前的内测申请暂未通过。如持有邀请码，可直接在下方兑换激活。'
                      : 'Your previous waitlist request wasn’t approved. You can still redeem an invite code below.')
                    : (zh
                      ? 'XOPC Cloud 正在分批开放，审核通过后将第一时间邮件通知你。'
                      : 'We’re opening XOPC Cloud in waves and will email you as soon as your spot is ready.')}
            </p>
          </div>

          <div className="w-full rounded-2xl border border-edge bg-surface-panel p-6 shadow-elevated">
            {error ? (
              <div className="mb-4 rounded-lg border border-danger/25 bg-danger-soft px-3 py-2.5 text-xs leading-relaxed text-danger-fg" role="alert">
                {error}
              </div>
            ) : null}

            {isRevoked ? (
              <div className="space-y-3">
                {userEmail ? (
                  <div className="flex items-center gap-2 rounded-[10px] border border-edge-subtle bg-surface-grouped px-3 py-2 text-xs text-fg-muted">
                    <Mail className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
                    <span className="truncate font-medium">{userEmail}</span>
                  </div>
                ) : null}
                <Button type="button" variant="secondary" className="h-[42px] w-full rounded-[10px]" onClick={() => clearBrowserSession()}>
                  <LogOut className="mr-1.5 size-4" aria-hidden />
                  {zh ? '退出当前账号' : 'Sign out'}
                </Button>
              </div>
            ) : effectiveWaitlistPending ? (
              <>
                <div className="mb-4 space-y-2.5 rounded-[11px] border border-edge-subtle bg-surface-grouped px-3.5 py-3 text-[13px]">
                  {userEmail ? (
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-fg-subtle">{zh ? '申请邮箱' : 'Email'}</span>
                      <span className="truncate font-medium text-fg">{userEmail}</span>
                    </div>
                  ) : null}
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-fg-subtle">{zh ? '当前状态' : 'Status'}</span>
                    <span className="rounded-full bg-warning-soft px-2 py-0.5 text-[11.5px] font-medium text-warning">
                      {zh ? '等待审核' : 'Pending review'}
                    </span>
                  </div>
                </div>

                <div className="space-y-2.5">
                  <Button
                    type="button"
                    variant="secondary"
                    className="h-[42px] w-full rounded-[10px]"
                    disabled={busy !== null}
                    onClick={() => void handleCheckStatus()}
                  >
                    {busy === 'refresh' ? (
                      <Loader2 className="mr-1.5 size-4 animate-spin" aria-hidden />
                    ) : (
                      <RefreshCw className="mr-1.5 size-4" aria-hidden />
                    )}
                    {zh ? '检查审核状态' : 'Check approval status'}
                  </Button>
                  <button
                    type="button"
                    onClick={() => clearBrowserSession()}
                    className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-lg text-xs font-medium text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
                  >
                    <LogOut className="size-3.5" aria-hidden />
                    {zh ? '切换账号' : 'Sign out'}
                  </button>
                </div>

                {inviteExpanded ? (
                  <div className="mt-4 border-t border-edge-subtle pt-4">
                    <form onSubmit={(e) => void handleRedeem(e)} className="flex gap-2">
                      <input
                        type="text"
                        required
                        autoComplete="off"
                        spellCheck={false}
                        placeholder="XOPC-XXXX-XXXX"
                        value={inviteCode}
                        onChange={(e) => {
                          setInviteCode(e.target.value.toUpperCase());
                          setError(null);
                        }}
                        disabled={busy !== null}
                        className="h-9.5 min-w-0 flex-1 rounded-lg border border-edge bg-surface-grouped px-3 font-mono text-xs tracking-[0.08em] text-fg uppercase placeholder:text-fg-disabled focus-visible:border-accent focus-visible:bg-surface-panel focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/20"
                      />
                      <Button
                        type="submit"
                        variant="secondary"
                        className="h-9.5 shrink-0 px-3.5 text-xs"
                        disabled={busy !== null || !inviteCode.trim()}
                      >
                        {busy === 'redeem' ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
                        {zh ? '激活' : 'Unlock'}
                      </Button>
                    </form>
                  </div>
                ) : null}
              </>
            ) : (
              <>
                {userEmail ? (
                  <div className="mb-4 flex items-center justify-between gap-2.5 rounded-[10px] border border-edge-subtle bg-surface-grouped px-3 py-2 text-xs">
                    <span className="inline-flex min-w-0 items-center gap-2 font-medium text-fg">
                      <Mail className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
                      <span className="truncate">{userEmail}</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => clearBrowserSession()}
                      className="inline-flex shrink-0 items-center gap-1 font-medium text-accent-fg hover:underline"
                    >
                      {zh ? '切换账号' : 'Sign out'}
                    </button>
                  </div>
                ) : null}

                {!waitlistRejected ? (
                  <form onSubmit={(e) => void handleWaitlist(e)} className="space-y-3.5">
                    <label className="block">
                      <span className="mb-1.5 block text-xs font-medium text-fg-muted">
                        {zh ? '使用场景（选填）' : 'How will you use XOPC? (optional)'}
                      </span>
                      <textarea
                        rows={3}
                        maxLength={500}
                        placeholder={zh ? '例如：日常研究整理、代码协作、自动化任务…' : 'e.g. Research, coding workflows, personal assistant…'}
                        value={waitlistNote}
                        onChange={(e) => setWaitlistNote(e.target.value)}
                        disabled={busy !== null}
                        className="block w-full resize-none rounded-[10px] border border-edge bg-surface-grouped px-3.5 py-2.5 text-[13.5px] leading-relaxed text-fg placeholder:text-fg-disabled transition-colors hover:border-edge-strong focus-visible:border-accent focus-visible:bg-surface-panel focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/20"
                      />
                    </label>
                    <Button type="submit" variant="primary" className="h-[42px] w-full rounded-[10px]" disabled={busy !== null}>
                      {busy === 'waitlist' ? <Loader2 className="mr-2 size-4 animate-spin" aria-hidden /> : null}
                      {zh ? '提交白名单申请' : 'Request access'}
                    </Button>
                  </form>
                ) : null}

                {inviteExpanded || waitlistRejected ? (
                  <div className={waitlistRejected ? '' : 'mt-4 border-t border-edge-subtle pt-4'}>
                    <form onSubmit={(e) => void handleRedeem(e)} className="flex gap-2">
                      <input
                        type="text"
                        required
                        autoComplete="off"
                        spellCheck={false}
                        placeholder="XOPC-XXXX-XXXX"
                        value={inviteCode}
                        onChange={(e) => {
                          setInviteCode(e.target.value.toUpperCase());
                          setError(null);
                        }}
                        disabled={busy !== null}
                        className="h-9.5 min-w-0 flex-1 rounded-lg border border-edge bg-surface-grouped px-3 font-mono text-xs tracking-[0.08em] text-fg uppercase placeholder:text-fg-disabled focus-visible:border-accent focus-visible:bg-surface-panel focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/20"
                      />
                      <Button
                        type="submit"
                        variant={waitlistRejected ? 'primary' : 'secondary'}
                        className="h-9.5 shrink-0 px-3.5 text-xs"
                        disabled={busy !== null || !inviteCode.trim()}
                      >
                        {busy === 'redeem' ? (
                          <Loader2 className="size-3.5 animate-spin" aria-hidden />
                        ) : (
                          <KeyRound className="mr-1 size-3.5" aria-hidden />
                        )}
                        {zh ? '激活' : 'Unlock'}
                      </Button>
                    </form>
                  </div>
                ) : null}
              </>
            )}
          </div>

          {!isRevoked && !waitlistRejected ? (
            <p className="mt-4.5 flex items-center justify-center gap-1.5 text-center text-xs text-fg-subtle">
              <span>
                {effectiveWaitlistPending
                  ? (zh ? '拿到了邀请码？' : 'Got an invite code?')
                  : (zh ? '已有内测邀请码？' : 'Have an invite code?')}
              </span>
              <button
                type="button"
                onClick={() => {
                  setInviteExpanded((prev) => !prev);
                  setError(null);
                }}
                className="font-medium text-accent-fg hover:underline"
              >
                {zh ? '立即兑换' : 'Redeem now'}
              </button>
            </p>
          ) : null}
        </div>
      </main>
    </div>
  );
}
