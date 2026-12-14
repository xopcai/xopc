import { CheckCircle2, Cloud, Loader2 } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useSWRConfig } from 'swr';

import { Button } from '@/components/ui/button';
import { CLOUD_ONBOARDING_SWR_KEY } from '@/features/onboarding/onboarding-constants';
import { isElectron } from '@/lib/electron-env';
import { cn } from '@/lib/cn';
import { settingsInputFocusClass } from '@/lib/form-field-width';
import { useLocaleStore } from '@/stores/locale-store';
import {
  cancelOAuth,
  cleanupOAuthSession,
  fetchOAuthSessionStatus,
  startAsyncOAuthLogin,
  submitOAuthCode,
} from '@/features/settings/oauth-api';

import { revalidateModelsHubCaches } from './models-hub-cache';

export function OAuthProviderConnect({
  providerId,
  displayName,
  connected,
  showIdleDescription = true,
  secondaryAction,
  onConnected,
  onPendingChange,
}: {
  providerId: string;
  displayName: string;
  connected: boolean;
  showIdleDescription?: boolean;
  secondaryAction?: ReactNode;
  onConnected?: () => void;
  onPendingChange?: (pending: boolean) => void;
}) {
  const language = useLocaleStore((state) => state.language);
  const { mutate } = useSWRConfig();
  const zh = language === 'zh';
  const [status, setStatus] = useState<'idle' | 'waiting' | 'waiting_code' | 'connected'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [authorizationUrl, setAuthorizationUrl] = useState<string | null>(null);
  const [instructions, setInstructions] = useState<string | null>(null);
  const [deviceCode, setDeviceCode] = useState<string | null>(null);
  const [codeInput, setCodeInput] = useState('');
  const [submittingCode, setSubmittingCode] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const cancelledRef = useRef(false);
  const sessionIdRef = useRef<string | null>(null);
  const popupRef = useRef<Window | null>(null);

  const waiting = status === 'waiting' || status === 'waiting_code';

  useEffect(() => () => {
    cancelledRef.current = true;
    const activeSessionId = sessionIdRef.current;
    sessionIdRef.current = null;
    popupRef.current?.close();
    popupRef.current = null;
    if (activeSessionId) {
      void cancelOAuth?.(activeSessionId)?.catch(() => {})
        .finally(() => {
          void cleanupOAuthSession(activeSessionId).catch(() => {});
        });
    }
  }, []);

  useEffect(() => {
    onPendingChange?.(waiting);
    return () => onPendingChange?.(false);
  }, [waiting, onPendingChange]);

  const cancelConnect = async () => {
    cancelledRef.current = true;
    const activeSessionId = sessionIdRef.current;
    sessionIdRef.current = null;
    popupRef.current?.close();
    popupRef.current = null;
    setStatus('idle');
    setAuthorizationUrl(null);
    setInstructions(null);
    setDeviceCode(null);
    setCodeInput('');
    setStatusMessage(null);
    if (activeSessionId) {
      await cancelOAuth?.(activeSessionId)?.catch(() => {});
      await cleanupOAuthSession(activeSessionId).catch(() => {});
    }
  };

  const handleSubmitCode = async () => {
    const activeSessionId = sessionIdRef.current;
    const trimmed = codeInput.trim();
    if (!activeSessionId || !trimmed || submittingCode) return;
    setSubmittingCode(true);
    setError(null);
    try {
      await submitOAuthCode(activeSessionId, trimmed);
      setCodeInput('');
      setStatusMessage(zh ? '正在验证授权码…' : 'Verifying authorization code…');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : (zh ? '提交授权码失败' : 'Failed to submit code'));
    } finally {
      setSubmittingCode(false);
    }
  };

  const connect = async () => {
    cancelledRef.current = false;
    setError(null);
    setAuthorizationUrl(null);
    setInstructions(null);
    setDeviceCode(null);
    setCodeInput('');
    setStatusMessage(null);
    setStatus('waiting');
    const electron = isElectron();
    if (!electron) {
      popupRef.current?.close();
      popupRef.current = window.open('about:blank', 'xopc-oauth');
      if (popupRef.current) popupRef.current.opener = null;
    }
    let sessionId: string | null = null;
    let openedUrl: string | null = null;
    try {
      sessionId = (await startAsyncOAuthLogin(providerId)).sessionId;
      if (cancelledRef.current) {
        await cancelOAuth?.(sessionId)?.catch(() => {});
        return;
      }
      sessionIdRef.current = sessionId;
      while (!cancelledRef.current) {
        await new Promise((resolve) => window.setTimeout(resolve, 1_000));
        if (cancelledRef.current) return;
        const current = await fetchOAuthSessionStatus(sessionId);
        if (cancelledRef.current) return;
        if (current.instructions) setInstructions(current.instructions);
        if (current.deviceCode) setDeviceCode(current.deviceCode);
        if (current.message) setStatusMessage(current.message);
        if (current.status === 'waiting_code') {
          setStatus('waiting_code');
        }
        if (current.authUrl && current.authUrl !== openedUrl) {
          openedUrl = current.authUrl;
          setAuthorizationUrl(current.authUrl);
          if (electron) {
            const result = await window.electronAPI?.shell?.openExternalUrl(current.authUrl);
            if (!result?.ok) throw new Error(result?.error ?? 'Could not open the system browser.');
          } else if (popupRef.current && !popupRef.current.closed) {
            popupRef.current.location.replace(current.authUrl);
          }
        }
        if (current.status === 'failed' || current.status === 'cancelled') {
          const rejectedGrant = (providerId === 'openai' || providerId === 'google-ai-ultra') && /invalid_grant/.test(current.error ?? '');
          throw new Error(
            rejectedGrant
              ? (zh ? '授权码已失效，请点击「授权」重新发起登录。' : 'Authorization code expired. Click Authorize to start a new login.')
              : (current.error ?? current.message ?? 'OAuth authorization failed'),
          );
        }
        if (current.status !== 'completed') continue;
        if (providerId === 'xopc-cloud') await mutate(CLOUD_ONBOARDING_SWR_KEY);
        await revalidateModelsHubCaches();
        popupRef.current?.close();
        popupRef.current = null;
        sessionIdRef.current = null;
        setInstructions(null);
        setDeviceCode(null);
        setStatusMessage(null);
        setStatus('connected');
        onConnected?.();
        return;
      }
    } catch (cause) {
      popupRef.current?.close();
      popupRef.current = null;
      if (!cancelledRef.current) {
        setStatus('idle');
        setInstructions(null);
        setDeviceCode(null);
        setStatusMessage(null);
        setError(cause instanceof Error ? cause.message : (zh ? '连接失败' : 'Connection failed'));
      }
    } finally {
      if (sessionId) {
        if (sessionIdRef.current === sessionId) sessionIdRef.current = null;
        void cleanupOAuthSession(sessionId).catch(() => {});
      }
    }
  };

  const active = connected || status === 'connected';
  const authorizeButton = (
    <Button type="button" variant={active ? 'secondary' : 'primary'} disabled={waiting} onClick={() => void connect()}>
      {waiting ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
      {waiting ? (zh ? '等待授权…' : 'Waiting…') : active ? (zh ? '重新授权' : 'Reauthorize') : (zh ? '授权' : 'Authorize')}
    </Button>
  );

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-edge bg-surface-inset p-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-start gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-surface-active text-fg-muted"><Cloud className="size-5" aria-hidden /></span>
          <div className="min-w-0">
            <div className="flex items-center gap-2"><h2 className="text-sm font-semibold text-fg">{displayName}</h2>{active ? <CheckCircle2 className="size-4 text-emerald-500" aria-label={zh ? '已连接' : 'Connected'} /> : null}</div>
            {waiting || active || showIdleDescription ? (
              <p className="mt-1 text-sm text-fg-muted">{waiting ? (statusMessage ?? (zh ? '请在浏览器中完成 OAuth 授权。' : 'Complete OAuth authorization in your browser.')) : active ? (zh ? '已通过 OAuth 连接。' : 'Connected with OAuth.') : (zh ? '使用 OAuth 连接，无需 API Key。' : 'Connect with OAuth. No API key is required.')}</p>
            ) : null}
            {waiting ? (
              <div className="mt-1.5 flex flex-wrap items-center gap-3">
                {authorizationUrl ? (
                  <a className="inline-flex text-sm text-accent hover:underline" href={authorizationUrl} target="_blank" rel="noreferrer">
                    {zh ? '打开授权页面' : 'Open authorization page'}
                  </a>
                ) : null}
                <button
                  type="button"
                  onClick={() => void cancelConnect()}
                  className="text-xs text-fg-muted hover:text-fg hover:underline"
                >
                  {zh ? '取消' : 'Cancel'}
                </button>
              </div>
            ) : null}
            {error ? <p className="mt-1 text-sm text-danger">{error}</p> : null}
          </div>
        </div>
        {secondaryAction ? (
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
            {secondaryAction}
            {authorizeButton}
          </div>
        ) : authorizeButton}
      </div>

      {waiting && instructions ? (
        <p className="text-xs leading-relaxed text-fg-muted">{instructions}</p>
      ) : null}

      {waiting && deviceCode ? (
        <div className="rounded-lg border border-edge-subtle bg-surface-panel px-3 py-2">
          <p className="text-xs text-fg-muted">{zh ? '设备验证码' : 'Device code'}</p>
          <code className="mt-1 block select-all font-mono text-lg font-semibold tracking-widest text-fg">
            {deviceCode}
          </code>
        </div>
      ) : null}

      {status === 'waiting_code' ? (
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            type="text"
            value={codeInput}
            disabled={submittingCode}
            onChange={(event) => setCodeInput(event.target.value)}
            onKeyDown={(event) => event.key === 'Enter' && void handleSubmitCode()}
            aria-label={zh ? '粘贴重定向 URL 或授权码' : 'Paste redirect URL or code'}
            placeholder={zh ? '如果浏览器未自动跳回，请粘贴回调 URL 或授权码' : 'If the browser did not redirect back, paste the final URL or code'}
            className={cn(
              'min-w-0 flex-1 rounded-lg border border-edge bg-surface-panel px-3 py-2 text-sm text-fg placeholder:text-fg-subtle',
              settingsInputFocusClass,
            )}
          />
          <Button type="button" variant="secondary" disabled={submittingCode || !codeInput.trim()} onClick={() => void handleSubmitCode()}>
            {submittingCode ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
            {zh ? '提交' : 'Submit'}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
