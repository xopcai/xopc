import { KeyRound, Loader2, Mail } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';

import { APP_CHROME_DRAG_CLASS, APP_CHROME_NO_DRAG_CLASS } from '@/components/shell/app-chrome';
import { BrandLogo } from '@/components/shell/brand-logo';
import { PreferenceSelectFields } from '@/components/shell/preference-select-fields';
import { Button } from '@/components/ui/button';
import {
  fetchCloudAuthProviders,
  type CloudAuthProvidersResponse,
  type CloudSocialProvider,
} from '@/lib/cloud-mode';
import { messages } from '@/i18n/messages';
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

const PROVIDER_LABELS: Record<CloudSocialProvider, { en: string; zh: string }> = {
  apple: { en: 'Continue with Apple', zh: '使用 Apple 登录' },
  google: { en: 'Continue with Google', zh: '使用 Google 登录' },
  github: { en: 'Continue with GitHub', zh: '使用 GitHub 登录' },
  oidc: { en: 'Continue with SSO', zh: '使用企业 SSO 登录' },
};

/**
 * Consumer-grade zero-config sign-in shell rendered when `VITE_XOPC_CLOUD_MODE=true`
 * and the user has no active Cloud session. Supports Email OTP, Passkey (WebAuthn),
 * Apple, Google, GitHub, and OIDC dynamically based on server discovery.
 */
export function CloudAuthLanding() {
  const language = useLocaleStore((s) => s.language);
  const zh = language === 'zh';
  const m = messages(language);
  const tokenExpired = useGatewayStore((s) => s.tokenExpired);

  const [discovery, setDiscovery] = useState<CloudAuthProvidersResponse | null>(null);
  const [step, setStep] = useState<'email' | 'otp'>('email');
  const [email, setEmail] = useState('');
  const [otp, setOtp] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void fetchCloudAuthProviders(controller.signal).then((data) => {
      if (data) setDiscovery(data);
    });
    return () => controller.abort();
  }, []);

  const canUsePasskey =
    discovery?.passkey === true
    && typeof window !== 'undefined'
    && typeof window.PublicKeyCredential !== 'undefined'
    && Boolean(navigator.credentials?.get);

  const handleSendOtp = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = email.trim();
    if (!trimmed) return;
    setBusy('otp-send');
    setError(null);
    try {
      const res = await fetch('/api/auth/email-otp/send-verification-otp', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: trimmed, type: 'sign-in' }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { message?: string } | null;
        throw new Error(body?.message || (zh ? '验证码发送失败，请稍后重试' : 'Failed to send verification code'));
      }
      setStep('otp');
    } catch (err) {
      setError(err instanceof Error ? err.message : (zh ? '发送失败' : 'Request failed'));
    } finally {
      setBusy(null);
    }
  };

  const handleVerifyOtp = async (event: FormEvent) => {
    event.preventDefault();
    const trimmedEmail = email.trim();
    const trimmedOtp = otp.trim();
    if (!trimmedEmail || !trimmedOtp) return;
    setBusy('otp-verify');
    setError(null);
    try {
      const res = await fetch('/api/auth/sign-in/email-otp', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: trimmedEmail, otp: trimmedOtp }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { message?: string } | null;
        throw new Error(body?.message || (zh ? '验证码无效或已过期' : 'Invalid or expired code'));
      }
      await initGatewayFromWindow();
    } catch (err) {
      setError(err instanceof Error ? err.message : (zh ? '登录失败' : 'Sign-in failed'));
    } finally {
      setBusy(null);
    }
  };

  const handleSocialSignIn = async (provider: CloudSocialProvider) => {
    setBusy(`social:${provider}`);
    setError(null);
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
      const data = (await res.json().catch(() => null)) as { url?: string; message?: string } | null;
      if (!res.ok || !data?.url) {
        throw new Error(data?.message || (zh ? '无法启动第三方登录' : 'Unable to start sign-in'));
      }
      window.location.assign(data.url);
    } catch (err) {
      setError(err instanceof Error ? err.message : (zh ? '登录失败' : 'Sign-in failed'));
      setBusy(null);
    }
  };

  const handlePasskeySignIn = async () => {
    if (!canUsePasskey) return;
    setBusy('passkey');
    setError(null);
    try {
      const optRes = await fetch('/api/auth/passkey/generate-authenticate-options', {
        method: 'GET',
        credentials: 'same-origin',
      });
      if (!optRes.ok) {
        throw new Error(zh ? '无法获取 Passkey 质询' : 'Failed to load passkey options');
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
        throw new Error(zh ? '已取消 Passkey 验证' : 'Passkey authentication cancelled');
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
        const body = (await verifyRes.json().catch(() => null)) as { message?: string } | null;
        throw new Error(body?.message || (zh ? 'Passkey 验证失败' : 'Passkey verification failed'));
      }
      await initGatewayFromWindow();
    } catch (err) {
      setError(err instanceof Error ? err.message : (zh ? 'Passkey 登录失败' : 'Passkey sign-in failed'));
    } finally {
      setBusy(null);
    }
  };

  const providers = discovery?.providers ?? [];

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
              {zh ? '登录 XOPC Cloud' : 'Sign in to XOPC Cloud'}
            </h1>
            <p className="max-w-sm text-sm leading-relaxed text-fg-muted">
              {discovery?.accessMode === 'invite_only'
                ? (zh
                  ? '当前处于受邀内测阶段，登录后输入邀请码或白名单邮箱即可开启云端工作空间。'
                  : 'Currently in invite-only beta. Sign in with a whitelisted email or enter an invite code to start.')
                : (zh
                  ? '注册或登录即可直接使用云端工作空间，无需本地配置。'
                  : 'Sign in or create an account to start immediately — zero local setup required.')}
            </p>
          </div>

          {tokenExpired && !error ? (
            <div className="mt-5 rounded-lg border border-edge bg-surface-subtle px-3 py-2.5 text-sm text-fg-secondary" role="status">
              {zh ? '登录态已过期，请重新登录。' : 'Your session has expired. Please sign in again.'}
            </div>
          ) : null}

          {error ? (
            <div className="mt-5 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2.5 text-sm text-fg" role="alert">
              {error}
            </div>
          ) : null}

          {step === 'email' ? (
            <form onSubmit={(e) => void handleSendOtp(e)} className="mt-6 space-y-3">
              <label className="block text-sm font-medium text-fg">
                {zh ? '邮箱地址' : 'Email address'}
                <input
                  type="email"
                  required
                  autoComplete="email webauthn"
                  placeholder="you@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="mt-1.5 block w-full rounded-lg border border-edge bg-surface-base px-3 py-2 text-sm text-fg placeholder:text-fg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                />
              </label>
              <Button type="submit" className="w-full" disabled={busy !== null}>
                {busy === 'otp-send' ? (
                  <Loader2 className="mr-2 size-4 animate-spin" aria-hidden />
                ) : (
                  <Mail className="mr-2 size-4" aria-hidden />
                )}
                {zh ? '发送邮箱验证码' : 'Continue with email'}
              </Button>
            </form>
          ) : (
            <form onSubmit={(e) => void handleVerifyOtp(e)} className="mt-6 space-y-3">
              <p className="text-sm text-fg-muted">
                {zh ? `已向 ${email} 发送 6 位验证码` : `We sent a 6-digit code to ${email}`}
              </p>
              <label className="block text-sm font-medium text-fg">
                {zh ? '6 位验证码' : 'Verification code'}
                <input
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  required
                  maxLength={6}
                  placeholder="123456"
                  value={otp}
                  onChange={(e) => setOtp(e.target.value)}
                  className="mt-1.5 block w-full rounded-lg border border-edge bg-surface-base px-3 py-2 text-center font-mono text-base tracking-[0.25em] text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                />
              </label>
              <Button type="submit" className="w-full" disabled={busy !== null}>
                {busy === 'otp-verify' ? <Loader2 className="mr-2 size-4 animate-spin" aria-hidden /> : null}
                {zh ? '验证并进入工作空间' : 'Verify and continue'}
              </Button>
              <Button
                type="button"
                variant="ghost"
                className="w-full"
                disabled={busy !== null}
                onClick={() => {
                  setStep('email');
                  setOtp('');
                  setError(null);
                }}
              >
                {zh ? '更换邮箱' : 'Use a different email'}
              </Button>
            </form>
          )}

          {canUsePasskey || providers.length > 0 ? (
            <div className="mt-6 space-y-2.5 border-t border-edge-subtle pt-5">
              {canUsePasskey ? (
                <Button
                  type="button"
                  variant="secondary"
                  className="w-full"
                  disabled={busy !== null}
                  onClick={() => void handlePasskeySignIn()}
                >
                  {busy === 'passkey' ? (
                    <Loader2 className="mr-2 size-4 animate-spin" aria-hidden />
                  ) : (
                    <KeyRound className="mr-2 size-4" aria-hidden />
                  )}
                  {zh ? '使用 Passkey 登录' : 'Sign in with Passkey'}
                </Button>
              ) : null}

              {providers.map((provider) => (
                <Button
                  key={provider}
                  type="button"
                  variant="secondary"
                  className="w-full"
                  disabled={busy !== null}
                  onClick={() => void handleSocialSignIn(provider)}
                >
                  {busy === `social:${provider}` ? <Loader2 className="mr-2 size-4 animate-spin" aria-hidden /> : null}
                  {zh ? PROVIDER_LABELS[provider].zh : PROVIDER_LABELS[provider].en}
                </Button>
              ))}
            </div>
          ) : null}
        </div>
      </main>
    </div>
  );
}
