import { Check, KeyRound, Loader2, X } from 'lucide-react';
import { useEffect, useState } from 'react';

import {
  defaultPasskeyDeviceName,
  isWebAuthnSupported,
  listUserPasskeys,
  registerUserPasskey,
} from '@/lib/passkey-client';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';

const PASSKEY_NUDGE_DISMISSED_KEY = 'xopc-cloud-passkey-nudge-dismissed-v1';

function readNudgeDismissed(): boolean {
  try {
    return globalThis.localStorage?.getItem(PASSKEY_NUDGE_DISMISSED_KEY) === '1';
  } catch {
    return false;
  }
}

function saveNudgeDismissed(): void {
  try {
    globalThis.localStorage?.setItem(PASSKEY_NUDGE_DISMISSED_KEY, '1');
  } catch {
    /* ignore storage restrictions */
  }
}

/**
 * Subtle, dismissible post-login nudge in Cloud Mode prompting users with zero Passkeys
 * to enable one-tap Face ID / Touch ID / security key sign-in.
 */
export function CloudPasskeyNudgeBanner() {
  const cloudMode = useGatewayStore((s) => s.cloudMode);
  const cloudBootstrap = useGatewayStore((s) => s.cloudBootstrap);
  const cloudWaking = useGatewayStore((s) => s.cloudWaking);
  const cloudInsufficientCredits = useGatewayStore((s) => s.cloudInsufficientCredits);
  const language = useLocaleStore((s) => s.language);
  const zh = language === 'zh';

  const [dismissed, setDismissed] = useState(readNudgeDismissed);
  const [eligible, setEligible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!cloudMode || !cloudBootstrap || dismissed || !isWebAuthnSupported()) {
      setEligible(false);
      return;
    }
    const controller = new AbortController();
    void listUserPasskeys(controller.signal)
      .then((items) => {
        if (!controller.signal.aborted) {
          setEligible(items.length === 0);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setEligible(false);
      });

    const onRegistered = () => setEligible(false);
    window.addEventListener('xopc-passkey-registered', onRegistered);
    return () => {
      controller.abort();
      window.removeEventListener('xopc-passkey-registered', onRegistered);
    };
  }, [cloudMode, cloudBootstrap, dismissed]);

  if (!cloudMode || !cloudBootstrap || cloudWaking || cloudInsufficientCredits || dismissed || (!eligible && !done)) {
    return null;
  }

  const dismiss = () => {
    setDismissed(true);
    saveNudgeDismissed();
  };

  const handleEnable = async () => {
    setBusy(true);
    setError(null);
    try {
      await registerUserPasskey(defaultPasskeyDeviceName(), { zh });
      setDone(true);
      setEligible(false);
      saveNudgeDismissed();
      window.dispatchEvent(new CustomEvent('xopc-passkey-registered'));
      window.setTimeout(() => setDone(false), 4_000);
    } catch (err) {
      setError(err instanceof Error ? err.message : (zh ? '绑定失败' : 'Setup failed'));
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <div
        role="status"
        className="flex items-center justify-center gap-2 border-b border-edge-subtle bg-surface-subtle/80 px-4 py-1.5 text-xs text-fg"
      >
        <Check className="size-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden />
        <span>
          {zh ? 'Passkey 已启用，下次可直接面容/指纹一键登录。' : 'Passkey enabled for one-tap sign-in.'}
        </span>
      </div>
    );
  }

  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-center gap-2.5 border-b border-edge-subtle bg-surface-subtle/70 px-4 py-1.5 text-xs text-fg-secondary"
    >
      <KeyRound className="size-3.5 shrink-0 text-accent" aria-hidden />
      <span>
        {error
          ? error
          : (zh
            ? '为当前设备启用 Passkey，下次面容 / 指纹一键免密登录。'
            : 'Enable a Passkey on this device for instant Face ID / Touch ID sign-in.')}
      </span>
      <button
        type="button"
        disabled={busy}
        onClick={() => void handleEnable()}
        className="inline-flex items-center gap-1 rounded-md bg-accent px-2.5 py-0.5 font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-60"
      >
        {busy ? <Loader2 className="size-3 animate-spin" aria-hidden /> : null}
        {zh ? '一键启用' : 'Enable Passkey'}
      </button>
      <button
        type="button"
        onClick={dismiss}
        aria-label={zh ? '暂不提示' : 'Dismiss passkey prompt'}
        className="rounded p-0.5 text-fg-muted hover:bg-surface-hover hover:text-fg"
      >
        <X className="size-3.5" aria-hidden />
      </button>
    </div>
  );
}
