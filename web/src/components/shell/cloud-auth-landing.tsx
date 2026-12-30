import { ArrowRight, Check, KeyRound, Loader2, Mail, ShieldAlert } from 'lucide-react';
import { useEffect, useRef, useState, type ClipboardEvent, type FormEvent, type KeyboardEvent } from 'react';

import { APP_CHROME_DRAG_CLASS, APP_CHROME_NO_DRAG_CLASS } from '@/components/shell/app-chrome';
import { BrandLogo } from '@/components/shell/brand-logo';
import { PreferenceSelectFields } from '@/components/shell/preference-select-fields';
import { Button } from '@/components/ui/button';
import { messages } from '@/i18n/messages';
import { extractAuthApiError, localizeCloudAuthError } from '@/lib/cloud-auth-errors';
import {
  fetchCloudAuthProviders,
  redeemCloudInviteCode,
  requestCloudEmailEntry,
  submitPublicCloudWaitlist,
  type CloudAuthProvidersResponse,
  type CloudSocialProvider,
} from '@/lib/cloud-mode';
import { initGatewayFromWindow, useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';

function base64UrlToUint8Array(value: string): Uint8Array {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4);
  const raw = atob(padded);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

function bufferToBase64Url(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

type AuthErrorState = {
  code?: string | null;
  message?: string | null;
  status?: number;
  fallback?: { zh: string; en: string };
};

function ProviderIcon({ provider }: { provider: CloudSocialProvider }) {
  if (provider === 'apple') {
    return (
      <svg className="size-3.5 shrink-0" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M16.37 12.69c-.02-2.06 1.68-3.05 1.76-3.1-.96-1.4-2.46-1.59-2.99-1.61-1.26-.13-2.48.75-3.12.75-.65 0-1.64-.73-2.7-.71-1.39.02-2.67.81-3.39 2.06-1.45 2.52-.37 6.24 1.04 8.28.69 1 1.51 2.12 2.59 2.08 1.04-.04 1.44-.67 2.7-.67 1.26 0 1.62.67 2.72.65 1.12-.02 1.83-1.01 2.51-2.02.79-1.16 1.12-2.29 1.14-2.35-.03-.01-2.24-.86-2.26-3.36ZM14.31 6.46c.57-.7.96-1.66.85-2.63-.83.03-1.84.55-2.43 1.24-.53.61-1 1.6-.87 2.54.93.07 1.87-.47 2.45-1.15Z" />
      </svg>
    );
  }
  if (provider === 'google') {
    return (
      <svg className="size-3.5 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
        <path fill="#4285F4" d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82Z" />
        <path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24Z" />
        <path fill="#FBBC05" d="M5.27 14.29A7.12 7.12 0 0 1 4.9 12c0-.79.14-1.56.37-2.29V6.62H1.29A11.99 11.99 0 0 0 0 12c0 1.94.46 3.77 1.29 5.38l3.98-3.09Z" />
        <path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96Z" />
      </svg>
    );
  }
  if (provider === 'github') {
    return (
      <svg className="size-3.5 shrink-0" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M12 .5A11.5 11.5 0 0 0 .5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.56 0-.28-.01-1.02-.02-2-3.2.7-3.88-1.54-3.88-1.54-.52-1.33-1.28-1.69-1.28-1.69-1.05-.71.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.71 1.26 3.37.96.1-.75.4-1.26.73-1.55-2.56-.29-5.25-1.28-5.25-5.69 0-1.26.45-2.28 1.19-3.09-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.77 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.83 1.19 3.09 0 4.42-2.7 5.39-5.27 5.68.42.36.78 1.07.78 2.15 0 1.55-.01 2.8-.01 3.18 0 .31.21.67.8.56A11.5 11.5 0 0 0 23.5 12 11.5 11.5 0 0 0 12 .5Z" />
      </svg>
    );
  }
  return null;
}

const SHORT_PROVIDER_LABELS: Record<CloudSocialProvider, { en: string; zh: string }> = {
  apple: { en: 'Apple', zh: 'Apple' },
  google: { en: 'Google', zh: 'Google' },
  github: { en: 'GitHub', zh: 'GitHub' },
  oidc: { en: 'SSO', zh: '企业 SSO' },
};

type AuthStep = 'email' | 'otp' | 'request' | 'pending' | 'rejected' | 'revoked';

/**
 * Focused single-column Cloud sign-in & pre-login whitelist flow rendered when
 * `VITE_XOPC_CLOUD_MODE=true` and the user has no active Cloud session.
 * Smartly branches whitelisted emails into Email OTP sign-in and routes uninvited
 * emails into pre-login whitelist requests or inline invite-code activation.
 */
export function CloudAuthLanding() {
  const language = useLocaleStore((s) => s.language);
  const zh = language === 'zh';
  const m = messages(language);
  const tokenExpired = useGatewayStore((s) => s.tokenExpired);

  const [discovery, setDiscovery] = useState<CloudAuthProvidersResponse | null>(null);
  const [step, setStep] = useState<AuthStep>('email');
  const [email, setEmail] = useState('');
  const [otpDigits, setOtpDigits] = useState<string[]>(['', '', '', '', '', '']);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [waitlistNote, setWaitlistNote] = useState('');
  const [inviteExpanded, setInviteExpanded] = useState(false);
  const [inviteCode, setInviteCode] = useState('');
  const [pendingInviteCode, setPendingInviteCode] = useState<string | null>(null);
  const [revokedReason, setRevokedReason] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [errorState, setErrorState] = useState<AuthErrorState | null>(null);
  const error = errorState ? localizeCloudAuthError({ ...errorState, zh }) : null;

  const otpRefs = useRef<Array<HTMLInputElement | null>>([]);
  const inviteInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void fetchCloudAuthProviders(controller.signal).then((data) => {
      if (data) setDiscovery(data);
    });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = window.setTimeout(() => {
      setResendCooldown((prev) => Math.max(0, prev - 1));
    }, 1_000);
    return () => window.clearTimeout(timer);
  }, [resendCooldown]);

  useEffect(() => {
    if (step === 'otp') {
      const id = window.setTimeout(() => otpRefs.current[0]?.focus(), 30);
      return () => window.clearTimeout(id);
    }
    return undefined;
  }, [step]);

  useEffect(() => {
    if (inviteExpanded) {
      const id = window.setTimeout(() => inviteInputRef.current?.focus(), 30);
      return () => window.clearTimeout(id);
    }
    return undefined;
  }, [inviteExpanded]);

  const canUsePasskey =
    discovery?.passkey === true
    && typeof window !== 'undefined'
    && typeof window.PublicKeyCredential !== 'undefined'
    && Boolean(navigator.credentials?.get);

  const otpCode = otpDigits.join('');

  const sendDirectOtp = async (targetEmail: string): Promise<AuthErrorState | null> => {
    const res = await fetch('/api/auth/email-otp/send-verification-otp', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: targetEmail, type: 'sign-in' }),
    });
    if (!res.ok) {
      const parsed = extractAuthApiError(await res.json().catch(() => null));
      return {
        code: parsed.code,
        message: parsed.message,
        status: res.status,
        fallback: { zh: '验证码发送失败，请稍后重试。', en: 'Failed to send verification code.' },
      };
    }
    return null;
  };

  const resetToEmailEntry = () => {
    setStep('email');
    setOtpDigits(['', '', '', '', '', '']);
    setResendCooldown(0);
    setInviteExpanded(false);
    setPendingInviteCode(null);
    setRevokedReason(null);
    setErrorState(null);
  };

  const handleEmailContinue = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = email.trim().toLowerCase();
    if (!trimmed) return;
    setEmail(trimmed);
    setBusy('email-entry');
    setErrorState(null);
    setInviteExpanded(false);
    setPendingInviteCode(null);
    try {
      const result = await requestCloudEmailEntry(trimmed);
      if (!result.ok) {
        // Fallback for older cloud-edge instances that have not yet deployed `/api/cloud/auth/email-entry`.
        if (result.status === 404) {
          const directErr = await sendDirectOtp(trimmed);
          if (directErr) {
            setErrorState(directErr);
            return;
          }
          setOtpDigits(['', '', '', '', '', '']);
          setResendCooldown(60);
          setStep('otp');
          return;
        }
        setErrorState({
          code: result.errorCode,
          message: result.message,
          status: result.status,
          fallback: { zh: '请求失败，请稍后重试。', en: 'Request failed. Please try again.' },
        });
        return;
      }

      if (result.action === 'otp_sent') {
        setOtpDigits(['', '', '', '', '', '']);
        setResendCooldown(60);
        setStep('otp');
      } else if (result.action === 'waitlist_pending') {
        setStep('pending');
      } else if (result.action === 'waitlist_rejected') {
        setStep('rejected');
      } else if (result.action === 'revoked') {
        setRevokedReason(result.reason ?? null);
        setStep('revoked');
      } else {
        setStep('request');
      }
    } catch (err) {
      setErrorState({
        message: err instanceof Error ? err.message : undefined,
        fallback: { zh: '网络异常，请稍后重试。', en: 'Network error. Please try again.' },
      });
    } finally {
      setBusy(null);
    }
  };

  const handleResendOtp = async () => {
    if (resendCooldown > 0 || busy !== null) return;
    setBusy('otp-resend');
    setErrorState(null);
    try {
      if (pendingInviteCode) {
        const res = await requestCloudEmailEntry(email.trim(), pendingInviteCode);
        if (!res.ok) {
          setErrorState({
            code: res.errorCode,
            message: res.message,
            status: res.status,
            fallback: { zh: '重新发送失败，请稍后重试。', en: 'Failed to resend code.' },
          });
          return;
        }
      } else {
        const directErr = await sendDirectOtp(email.trim());
        if (directErr) {
          setErrorState(directErr);
          return;
        }
      }
      setOtpDigits(['', '', '', '', '', '']);
      setResendCooldown(60);
      otpRefs.current[0]?.focus();
    } catch (err) {
      setErrorState({
        message: err instanceof Error ? err.message : undefined,
        fallback: { zh: '重新发送失败，请稍后重试。', en: 'Failed to resend code.' },
      });
    } finally {
      setBusy(null);
    }
  };

  const handleVerifyOtp = async (event: FormEvent) => {
    event.preventDefault();
    const trimmedEmail = email.trim();
    if (!trimmedEmail || otpCode.length < 6) return;
    setBusy('otp-verify');
    setErrorState(null);
    try {
      const res = await fetch('/api/auth/sign-in/email-otp', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: trimmedEmail, otp: otpCode }),
      });
      if (!res.ok) {
        const parsed = extractAuthApiError(await res.json().catch(() => null));
        const upperCode = parsed.code?.trim().toUpperCase() ?? '';
        const lowerMsg = parsed.message?.toLowerCase() ?? '';
        if (
          upperCode === 'TOO_MANY_ATTEMPTS'
          || upperCode === 'OTP_EXPIRED'
          || lowerMsg.includes('too many attempts')
          || lowerMsg.includes('otp expired')
        ) {
          setOtpDigits(['', '', '', '', '', '']);
        }
        setErrorState({
          code: parsed.code,
          message: parsed.message,
          status: res.status,
          fallback: { zh: '验证码无效或已过期，请核对后重试。', en: 'Invalid or expired verification code.' },
        });
        return;
      }
      if (pendingInviteCode) {
        const redeemed = await redeemCloudInviteCode(pendingInviteCode);
        if (!redeemed.ok) {
          setErrorState({
            code: redeemed.errorCode,
            message: redeemed.message,
            fallback: { zh: '邀请码激活失败，请重试。', en: 'Failed to redeem invite code.' },
          });
        }
        setPendingInviteCode(null);
      }
      await initGatewayFromWindow();
    } catch (err) {
      setErrorState({
        message: err instanceof Error ? err.message : undefined,
        fallback: { zh: '登录失败，请稍后重试。', en: 'Sign-in failed. Please try again.' },
      });
    } finally {
      setBusy(null);
    }
  };

  const handleSubmitWaitlist = async (event: FormEvent) => {
    event.preventDefault();
    const trimmedEmail = email.trim().toLowerCase();
    if (!trimmedEmail) return;
    setBusy('waitlist');
    setErrorState(null);
    try {
      const res = await submitPublicCloudWaitlist(trimmedEmail, waitlistNote);
      if (!res.ok) {
        setErrorState({
          code: res.errorCode,
          message: res.message,
          fallback: { zh: '提交申请失败，请稍后重试。', en: 'Failed to submit request.' },
        });
        return;
      }
      if (res.status === 'allowed' || res.status === 'approved') {
        const next = await requestCloudEmailEntry(trimmedEmail);
        if (next.ok && next.action === 'otp_sent') {
          setOtpDigits(['', '', '', '', '', '']);
          setResendCooldown(60);
          setStep('otp');
          return;
        }
      }
      setInviteExpanded(false);
      setStep(res.status === 'rejected' ? 'rejected' : 'pending');
    } catch (err) {
      setErrorState({
        message: err instanceof Error ? err.message : undefined,
        fallback: { zh: '提交申请失败，请稍后重试。', en: 'Failed to submit request.' },
      });
    } finally {
      setBusy(null);
    }
  };

  const handleInlineInviteSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const cleaned = inviteCode.trim().toUpperCase();
    const trimmedEmail = email.trim().toLowerCase();
    if (!cleaned || !trimmedEmail) return;
    setBusy('invite-check');
    setErrorState(null);
    try {
      const res = await requestCloudEmailEntry(trimmedEmail, cleaned);
      if (!res.ok) {
        setErrorState({
          code: res.errorCode,
          message: res.message,
          status: res.status,
          fallback: { zh: '邀请码无效，请核对后重试。', en: 'Invalid invite code.' },
        });
        return;
      }
      if (res.action === 'otp_sent') {
        setPendingInviteCode(res.code ?? cleaned);
        setInviteExpanded(false);
        setOtpDigits(['', '', '', '', '', '']);
        setResendCooldown(60);
        setStep('otp');
      }
    } catch (err) {
      setErrorState({
        message: err instanceof Error ? err.message : undefined,
        fallback: { zh: '邀请码无效，请核对后重试。', en: 'Invalid invite code.' },
      });
    } finally {
      setBusy(null);
    }
  };

  const handleSocialSignIn = async (provider: CloudSocialProvider) => {
    setBusy(`social:${provider}`);
    setErrorState(null);
    try {
      const endpoint = provider === 'oidc' ? '/api/auth/sign-in/oauth2' : '/api/auth/sign-in/social';
      const payload =
        provider === 'oidc'
          ? { providerId: 'oidc', callbackURL: window.location.origin }
          : { provider, callbackURL: window.location.origin };
      const res = await fetch(endpoint, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const rawData = await res.json().catch(() => null);
      const data = rawData as { url?: string } | null;
      if (!res.ok || !data?.url) {
        const parsed = extractAuthApiError(rawData);
        setErrorState({
          code: parsed.code,
          message: parsed.message,
          status: res.status,
          fallback: { zh: '无法启动第三方登录，请稍后重试。', en: 'Unable to start sign-in.' },
        });
        setBusy(null);
        return;
      }
      window.location.assign(data.url);
    } catch (err) {
      setErrorState({
        message: err instanceof Error ? err.message : undefined,
        fallback: { zh: '登录失败，请稍后重试。', en: 'Sign-in failed.' },
      });
      setBusy(null);
    }
  };

  const handlePasskeySignIn = async () => {
    if (!canUsePasskey) return;
    setBusy('passkey');
    setErrorState(null);
    try {
      const optRes = await fetch('/api/auth/passkey/generate-authenticate-options', {
        method: 'GET',
        credentials: 'same-origin',
      });
      if (!optRes.ok) {
        setErrorState({
          status: optRes.status,
          fallback: { zh: '无法获取 Passkey 质询，请稍后重试。', en: 'Failed to load passkey options.' },
        });
        return;
      }
      const options = (await optRes.json()) as {
        challenge: string;
        rpId?: string;
        timeout?: number;
        userVerification?: UserVerificationRequirement;
        allowCredentials?: Array<{ id: string; type: 'public-key'; transports?: AuthenticatorTransport[] }>;
      };
      const credential = (await navigator.credentials.get({
        publicKey: {
          challenge: base64UrlToUint8Array(options.challenge) as BufferSource,
          rpId: options.rpId,
          timeout: options.timeout ?? 60_000,
          userVerification: options.userVerification ?? 'preferred',
          allowCredentials: options.allowCredentials?.map((c) => ({
            ...c,
            id: base64UrlToUint8Array(c.id) as BufferSource,
          })),
        },
      })) as PublicKeyCredential | null;

      if (!credential) {
        setErrorState({
          fallback: { zh: '已取消 Passkey 验证。', en: 'Passkey authentication cancelled.' },
        });
        return;
      }
      const assertion = credential.response as AuthenticatorAssertionResponse;
      const verifyRes = await fetch('/api/auth/passkey/verify-authentication', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          response: {
            id: credential.id,
            rawId: bufferToBase64Url(credential.rawId),
            type: credential.type,
            clientExtensionResults: credential.getClientExtensionResults(),
            response: {
              authenticatorData: bufferToBase64Url(assertion.authenticatorData),
              clientDataJSON: bufferToBase64Url(assertion.clientDataJSON),
              signature: bufferToBase64Url(assertion.signature),
              userHandle: assertion.userHandle ? bufferToBase64Url(assertion.userHandle) : undefined,
            },
          },
        }),
      });
      if (!verifyRes.ok) {
        const parsed = extractAuthApiError(await verifyRes.json().catch(() => null));
        setErrorState({
          code: parsed.code,
          message: parsed.message,
          status: verifyRes.status,
          fallback: { zh: 'Passkey 验证失败，请重试。', en: 'Passkey verification failed.' },
        });
        return;
      }
      await initGatewayFromWindow();
    } catch (err) {
      setErrorState({
        message: err instanceof Error ? err.message : undefined,
        fallback: { zh: 'Passkey 登录失败，请重试。', en: 'Passkey sign-in failed.' },
      });
    } finally {
      setBusy(null);
    }
  };

  const handleOtpDigitChange = (index: number, raw: string) => {
    const cleaned = raw.replace(/\D/g, '');
    if (!cleaned) {
      setOtpDigits((prev) => {
        const next = [...prev];
        next[index] = '';
        return next;
      });
      return;
    }
    if (cleaned.length > 1) {
      const chars = cleaned.slice(0, 6).split('');
      setOtpDigits((prev) => {
        const next = [...prev];
        for (let i = 0; i < chars.length; i += 1) {
          if (i < 6) next[i] = chars[i] ?? '';
        }
        return next;
      });
      otpRefs.current[Math.min(5, chars.length - 1)]?.focus();
      return;
    }
    setOtpDigits((prev) => {
      const next = [...prev];
      next[index] = cleaned;
      return next;
    });
    if (index < 5) {
      otpRefs.current[index + 1]?.focus();
    }
  };

  const handleOtpKeyDown = (index: number, event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Backspace' && !otpDigits[index] && index > 0) {
      otpRefs.current[index - 1]?.focus();
    }
  };

  const handleOtpPaste = (event: ClipboardEvent<HTMLInputElement>) => {
    const pasted = event.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6);
    if (!pasted) return;
    event.preventDefault();
    const chars = pasted.split('');
    setOtpDigits(['', '', '', '', '', ''].map((_, i) => chars[i] ?? ''));
    otpRefs.current[Math.min(5, chars.length - 1)]?.focus();
  };

  const providers = discovery?.providers ?? [];
  const isInviteOnly = discovery?.accessMode === 'invite_only';
  const gridColsClass =
    providers.length === 1
      ? 'grid-cols-1'
      : providers.length === 2
        ? 'grid-cols-2'
        : 'grid-cols-3';

  const renderInlineInviteDrawer = () => {
    if (!inviteExpanded) return null;
    return (
      <div className="mt-4 border-t border-edge-subtle pt-4">
        <form onSubmit={(e) => void handleInlineInviteSubmit(e)} className="flex gap-2">
          <input
            ref={inviteInputRef}
            type="text"
            required
            autoComplete="off"
            spellCheck={false}
            placeholder="XOPC-XXXX-XXXX"
            value={inviteCode}
            onChange={(e) => {
              setInviteCode(e.target.value.toUpperCase());
              setErrorState(null);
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
            {busy === 'invite-check' ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
            {zh ? '激活' : 'Unlock'}
          </Button>
        </form>
      </div>
    );
  };

  return (
    <div className="relative flex min-h-full flex-1 flex-col overflow-x-hidden bg-surface-base">
      {/* Subtle Calm Intelligence top ambient glow */}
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
          {/* Adaptive Hero Header */}
          <div className="mb-6 flex max-w-[360px] flex-col items-center text-center">
            {step === 'pending' ? (
              <div className="mb-4 flex size-12 items-center justify-center rounded-[14px] bg-success-soft text-success" aria-hidden="true">
                <Check className="size-5.5" strokeWidth={2.2} />
              </div>
            ) : step === 'revoked' ? (
              <div className="mb-4 flex size-12 items-center justify-center rounded-[14px] bg-danger-soft text-danger" aria-hidden="true">
                <ShieldAlert className="size-5.5" />
              </div>
            ) : (
              <div className="mb-4 flex size-12 items-center justify-center rounded-[14px] border border-edge bg-surface-panel shadow-surface">
                <BrandLogo
                  className={`size-7 shrink-0 ${busy === 'email-entry' || busy === 'otp-verify' ? 'animate-spin' : ''}`}
                  alt={m.appBrand}
                />
              </div>
            )}

            <h1 className="text-balance text-[22px] font-semibold tracking-tight text-fg">
              {step === 'email'
                ? (zh ? '进入 XOPC Cloud' : 'Sign in to XOPC Cloud')
                : step === 'otp'
                  ? (zh ? '查看你的邮箱' : 'Check your email')
                  : step === 'request'
                    ? (zh ? '申请加入内测白名单' : 'Request early access')
                    : step === 'pending'
                      ? (zh ? '已加入白名单队列' : 'You’re on the list')
                      : step === 'rejected'
                        ? (zh ? '暂未通过内测审核' : 'Request not approved')
                        : (zh ? '云端访问已暂停' : 'Cloud access suspended')}
            </h1>

            <p className="mt-2 text-[13.5px] leading-relaxed text-fg-muted">
              {step === 'email' ? (
                zh
                  ? '云端常驻的个人 AI 工作台，零配置即开即用。'
                  : 'Your always-on AI workstation in the cloud, zero setup.'
              ) : step === 'otp' ? (
                <>
                  {zh ? `我们已向 ${email} 发送 6 位验证码` : `We sent a 6-digit code to ${email}`}
                  <button
                    type="button"
                    onClick={resetToEmailEntry}
                    className="ml-1.5 font-medium text-accent-fg hover:underline"
                  >
                    {zh ? '更换' : 'Change'}
                  </button>
                </>
              ) : step === 'request' ? (
                zh
                  ? 'XOPC Cloud 正在分批开放，审核通过后将第一时间邮件通知你。'
                  : 'We’re opening XOPC Cloud in waves and will email you as soon as your spot is ready.'
              ) : step === 'pending' ? (
                zh
                  ? `审核通过后将自动为你开通，并发送邮件至 ${email}。`
                  : `Once approved, we’ll unlock your workspace and email ${email}.`
              ) : step === 'rejected' ? (
                zh
                  ? '此前的内测申请暂未通过。如持有邀请码，可直接在下方兑换激活。'
                  : 'Your previous early-access request wasn’t approved. You can still unlock with an invite code below.'
              ) : (
                revokedReason
                || (zh ? '当前账号的云端访问已被管理员暂停，如有疑问请联系支持团队。' : 'Your Cloud access has been suspended by an administrator.')
              )}
            </p>
          </div>

          {/* Focused Card */}
          <div className="w-full rounded-2xl border border-edge bg-surface-panel p-6 shadow-elevated">
            {tokenExpired && !error && step === 'email' ? (
              <div className="mb-4 rounded-lg border border-edge bg-surface-grouped px-3 py-2 text-center text-xs text-fg-muted" role="status">
                {zh ? '登录态已过期，请重新验证登录。' : 'Your session expired. Please sign in again.'}
              </div>
            ) : null}

            {error ? (
              <div className="mb-4 rounded-lg border border-danger/25 bg-danger-soft px-3 py-2.5 text-xs leading-relaxed text-danger-fg" role="alert">
                {error}
              </div>
            ) : null}

            {step === 'email' ? (
              <>
                <form onSubmit={(e) => void handleEmailContinue(e)} className="space-y-3">
                  <label className="block">
                    <span className="mb-1.5 block text-xs font-medium text-fg-muted">
                      {zh ? '邮箱地址' : 'Email'}
                    </span>
                    <input
                      type="email"
                      required
                      autoComplete="email webauthn"
                      placeholder="you@example.com"
                      value={email}
                      onChange={(e) => {
                        setEmail(e.target.value);
                        if (errorState) setErrorState(null);
                      }}
                      disabled={busy !== null}
                      className="block h-[42px] w-full rounded-lg border border-edge bg-surface-grouped px-3.5 text-sm text-fg placeholder:text-fg-disabled transition-colors hover:border-edge-strong focus-visible:border-accent focus-visible:bg-surface-panel focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/20"
                    />
                  </label>
                  <Button type="submit" variant="primary" className="h-[42px] w-full rounded-lg" disabled={busy !== null}>
                    {busy === 'email-entry' ? (
                      <Loader2 className="size-4 animate-spin" aria-hidden />
                    ) : (
                      <>
                        <span>{zh ? '使用邮箱继续' : 'Continue with email'}</span>
                        <ArrowRight className="ml-1.5 size-4" aria-hidden />
                      </>
                    )}
                  </Button>
                </form>

                {canUsePasskey || providers.length > 0 ? (
                  <>
                    <div className="my-4.5 flex items-center gap-2.5 text-xs text-fg-disabled">
                      <span className="h-px flex-1 bg-edge-subtle" />
                      <span>{zh ? '或' : 'or'}</span>
                      <span className="h-px flex-1 bg-edge-subtle" />
                    </div>

                    <div className="space-y-2.5">
                      {providers.length > 0 ? (
                        <div className={`grid gap-2 ${gridColsClass}`}>
                          {providers.map((provider) => (
                            <button
                              key={provider}
                              type="button"
                              disabled={busy !== null}
                              onClick={() => void handleSocialSignIn(provider)}
                              className="inline-flex h-[39px] items-center justify-center gap-1.5 rounded-[9px] border border-edge bg-surface-panel px-2.5 text-[13px] font-medium text-fg transition-colors hover:border-edge-strong hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              {busy === `social:${provider}` ? (
                                <Loader2 className="size-3.5 animate-spin" aria-hidden />
                              ) : (
                                <ProviderIcon provider={provider} />
                              )}
                              <span>{zh ? SHORT_PROVIDER_LABELS[provider].zh : SHORT_PROVIDER_LABELS[provider].en}</span>
                            </button>
                          ))}
                        </div>
                      ) : null}

                      {canUsePasskey ? (
                        <button
                          type="button"
                          disabled={busy !== null}
                          onClick={() => void handlePasskeySignIn()}
                          className="inline-flex h-[38px] w-full items-center justify-center gap-2 rounded-[9px] border border-edge-subtle bg-surface-grouped px-3 text-[13px] font-medium text-fg-muted transition-colors hover:border-edge hover:bg-surface-hover hover:text-fg disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {busy === 'passkey' ? (
                            <Loader2 className="size-3.5 animate-spin" aria-hidden />
                          ) : (
                            <KeyRound className="size-3.5" aria-hidden />
                          )}
                          <span>{zh ? '使用 Passkey 登录' : 'Sign in with Passkey'}</span>
                        </button>
                      ) : null}
                    </div>
                  </>
                ) : null}
              </>
            ) : null}

            {step === 'otp' ? (
              <form onSubmit={(e) => void handleVerifyOtp(e)}>
                <div className="mb-4 grid grid-cols-6 gap-2">
                  {otpDigits.map((digit, index) => (
                    <input
                      key={index}
                      ref={(el) => {
                        otpRefs.current[index] = el;
                      }}
                      type="text"
                      inputMode="numeric"
                      autoComplete={index === 0 ? 'one-time-code' : 'off'}
                      maxLength={6}
                      value={digit}
                      onChange={(e) => handleOtpDigitChange(index, e.target.value)}
                      onKeyDown={(e) => handleOtpKeyDown(index, e)}
                      onPaste={handleOtpPaste}
                      disabled={busy !== null}
                      aria-label={zh ? `验证码第 ${index + 1} 位` : `Digit ${index + 1}`}
                      className="h-12 w-full rounded-lg border border-edge bg-surface-grouped text-center font-mono text-lg font-semibold text-fg transition-colors focus-visible:border-accent focus-visible:bg-surface-panel focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/20"
                    />
                  ))}
                </div>
                <Button
                  type="submit"
                  variant="primary"
                  className="h-[42px] w-full rounded-lg"
                  disabled={busy !== null || otpCode.length < 6}
                >
                  {busy === 'otp-verify' ? <Loader2 className="mr-2 size-4 animate-spin" aria-hidden /> : null}
                  {zh ? '验证并进入' : 'Verify and continue'}
                </Button>
                <div className="mt-3.5 flex items-center justify-center gap-1.5 whitespace-nowrap text-xs text-fg-subtle">
                  <span>{zh ? '没收到验证码？' : 'Didn’t receive it?'}</span>
                  <button
                    type="button"
                    disabled={resendCooldown > 0 || busy !== null}
                    onClick={() => void handleResendOtp()}
                    className="font-medium text-fg-muted transition-colors hover:text-fg disabled:cursor-default disabled:text-fg-disabled"
                  >
                    {resendCooldown > 0
                      ? (zh ? `${resendCooldown}s 后重发` : `Resend in ${resendCooldown}s`)
                      : (zh ? '重新发送' : 'Resend')}
                  </button>
                </div>
              </form>
            ) : null}

            {step === 'request' ? (
              <>
                <div className="mb-4 flex items-center justify-between gap-2.5 rounded-lg border border-edge-subtle bg-surface-grouped px-3 py-2 text-xs">
                  <span className="inline-flex min-w-0 items-center gap-2 font-medium text-fg">
                    <Mail className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
                    <span className="truncate">{email}</span>
                  </span>
                  <button
                    type="button"
                    onClick={resetToEmailEntry}
                    className="shrink-0 font-medium text-accent-fg hover:underline"
                  >
                    {zh ? '更换' : 'Change'}
                  </button>
                </div>

                <form onSubmit={(e) => void handleSubmitWaitlist(e)} className="space-y-3.5">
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
                      className="block w-full resize-none rounded-lg border border-edge bg-surface-grouped px-3.5 py-2.5 text-[13.5px] leading-relaxed text-fg placeholder:text-fg-disabled transition-colors hover:border-edge-strong focus-visible:border-accent focus-visible:bg-surface-panel focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/20"
                    />
                  </label>
                  <Button type="submit" variant="primary" className="h-[42px] w-full rounded-lg" disabled={busy !== null}>
                    {busy === 'waitlist' ? <Loader2 className="mr-2 size-4 animate-spin" aria-hidden /> : null}
                    {zh ? '提交白名单申请' : 'Request access'}
                  </Button>
                </form>

                {renderInlineInviteDrawer()}
              </>
            ) : null}

            {step === 'pending' ? (
              <>
                <div className="mb-4 space-y-2.5 rounded-[11px] border border-edge-subtle bg-surface-grouped px-3.5 py-3 text-[13px]">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-fg-subtle">{zh ? '申请邮箱' : 'Email'}</span>
                    <span className="truncate font-medium text-fg">{email}</span>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-fg-subtle">{zh ? '当前状态' : 'Status'}</span>
                    <span className="rounded-full bg-warning-soft px-2 py-0.5 text-[11.5px] font-medium text-warning">
                      {zh ? '等待审核' : 'Pending review'}
                    </span>
                  </div>
                </div>
                <Button type="button" variant="secondary" className="h-[42px] w-full rounded-lg" onClick={resetToEmailEntry}>
                  {zh ? '使用其他邮箱' : 'Use a different email'}
                </Button>
                {renderInlineInviteDrawer()}
              </>
            ) : null}

            {step === 'rejected' ? (
              <>
                <div className="mb-4 flex items-center justify-between gap-2.5 rounded-lg border border-edge-subtle bg-surface-grouped px-3 py-2 text-xs">
                  <span className="truncate font-medium text-fg">{email}</span>
                  <button
                    type="button"
                    onClick={resetToEmailEntry}
                    className="shrink-0 font-medium text-accent-fg hover:underline"
                  >
                    {zh ? '更换' : 'Change'}
                  </button>
                </div>
                <form onSubmit={(e) => void handleInlineInviteSubmit(e)} className="space-y-3">
                  <input
                    type="text"
                    required
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="XOPC-XXXX-XXXX"
                    value={inviteCode}
                    onChange={(e) => {
                      setInviteCode(e.target.value.toUpperCase());
                      setErrorState(null);
                    }}
                    disabled={busy !== null}
                    className="block h-[42px] w-full rounded-lg border border-edge bg-surface-grouped px-3.5 text-center font-mono text-sm tracking-[0.12em] text-fg uppercase placeholder:text-fg-disabled focus-visible:border-accent focus-visible:bg-surface-panel focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/20"
                  />
                  <Button type="submit" variant="primary" className="h-[42px] w-full rounded-lg" disabled={busy !== null || !inviteCode.trim()}>
                    {busy === 'invite-check' ? <Loader2 className="mr-2 size-4 animate-spin" aria-hidden /> : null}
                    {zh ? '兑换邀请码并继续' : 'Redeem & continue'}
                  </Button>
                </form>
              </>
            ) : null}

            {step === 'revoked' ? (
              <Button type="button" variant="secondary" className="h-[42px] w-full rounded-lg" onClick={resetToEmailEntry}>
                {zh ? '使用其他邮箱' : 'Use a different email'}
              </Button>
            ) : null}
          </div>

          {/* Quiet Footnote Below Card */}
          {step === 'email' && isInviteOnly ? (
            <p className="mt-4.5 flex items-center justify-center gap-1.5 text-center text-xs text-fg-subtle">
              <span className="size-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
              <span>
                {zh
                  ? '受邀内测中 · 未受邀邮箱可直接提交白名单申请'
                  : 'Invite-only beta · New emails can request access directly'}
              </span>
            </p>
          ) : null}

          {step === 'request' || step === 'pending' ? (
            <p className="mt-4.5 flex items-center justify-center gap-1.5 text-center text-xs text-fg-subtle">
              <span>
                {step === 'pending'
                  ? (zh ? '拿到了邀请码？' : 'Got an invite code?')
                  : (zh ? '已有内测邀请码？' : 'Have an invite code?')}
              </span>
              <button
                type="button"
                onClick={() => {
                  setInviteExpanded((prev) => !prev);
                  setErrorState(null);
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
