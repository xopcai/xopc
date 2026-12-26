import { useEffect, useState } from 'react';
import { Coins, ExternalLink, Loader2, X } from 'lucide-react';

import { buildCloudBillingUrl } from '@/lib/cloud-mode';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';

/**
 * Top status banner shown in Cloud Mode while a hibernated Hosted Cell is waking up
 * (`503 instance_waking`) or when the user's Credits balance is depleted (`402 insufficient_credits`).
 */
export function CloudWakingBanner() {
  const cloudWaking = useGatewayStore((s) => s.cloudWaking);
  const cloudInsufficientCredits = useGatewayStore((s) => s.cloudInsufficientCredits);
  const setCloudInsufficientCredits = useGatewayStore((s) => s.setCloudInsufficientCredits);
  const consoleUrl = useGatewayStore((s) => s.cloudBootstrap?.consoleUrl ?? 'https://console.xopc.ai');
  const language = useLocaleStore((s) => s.language);
  const zh = language === 'zh';
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  useEffect(() => {
    if (!cloudWaking) {
      setElapsedSeconds(0);
      return;
    }
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      setElapsedSeconds(Math.floor((Date.now() - startedAt) / 1_000));
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [cloudWaking]);

  if (cloudInsufficientCredits) {
    return (
      <div
        role="alert"
        className="flex flex-wrap items-center justify-center gap-3 border-b border-edge-subtle bg-surface-subtle px-4 py-2 text-xs text-fg"
      >
        <span className="inline-flex items-center gap-1.5 font-medium">
          <Coins className="size-3.5 text-accent" aria-hidden />
          {zh
            ? 'Credits 余额不足，充值后即可继续唤醒云端工作空间与对话。'
            : 'Insufficient Credits to continue using your cloud workspace.'}
        </span>
        <a
          href={buildCloudBillingUrl(consoleUrl, '/models/credits/purchase')}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 rounded-md bg-accent px-2.5 py-1 font-medium text-white transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          {zh ? '前往充值' : 'Top up Credits'}
          <ExternalLink className="size-3" aria-hidden />
        </a>
        <button
          type="button"
          onClick={() => setCloudInsufficientCredits(false)}
          aria-label={zh ? '关闭提示' : 'Dismiss'}
          className="rounded p-0.5 text-fg-muted hover:bg-surface-hover hover:text-fg"
        >
          <X className="size-3.5" aria-hidden />
        </button>
      </div>
    );
  }

  if (!cloudWaking) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex items-center justify-center gap-2 border-b border-edge-subtle bg-surface-subtle px-4 py-2 text-xs font-medium text-fg-secondary"
    >
      <Loader2 className="size-3.5 animate-spin text-accent" aria-hidden />
      <span>
        {zh
          ? '正在唤醒你的云端工作空间，通常只需几秒…'
          : 'Waking your cloud workspace…'}
      </span>
      {elapsedSeconds >= 2 ? (
        <span className="tabular-nums text-fg-muted">
          {zh ? `${elapsedSeconds}s` : `${elapsedSeconds}s`}
        </span>
      ) : null}
    </div>
  );
}
