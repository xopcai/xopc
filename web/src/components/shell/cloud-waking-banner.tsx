import { useEffect, useState } from 'react';
import { Coins, ExternalLink, Loader2, Sparkles, X } from 'lucide-react';

import { type CloudBootstrapResponse, buildCloudBillingUrl, formatCloudCredits } from '@/lib/cloud-mode';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';

const CLOUD_WELCOME_DISMISSED_KEY = 'xopc-cloud-welcome-dismissed-v1';

function readWelcomeDismissed(): boolean {
  try {
    return globalThis.localStorage?.getItem(CLOUD_WELCOME_DISMISSED_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * Builds clear, user-type-aware welcome banner copy for Cloud Mode:
 * - Paid / purchased-balance accounts see their available Credits without misleading "trial" phrasing.
 * - Free-only accounts see their granted free Credits and monthly allowance clearly.
 */
export function formatCloudWelcomeCopy(
  credits: CloudBootstrapResponse['credits'],
  zh: boolean,
): string {
  const availableMicro = Number(credits.availableCreditMicro ?? 0);
  const purchasedMicro = Number(credits.purchasedCreditMicro ?? 0);
  const monthlyMicro = Number(credits.monthlyFreeCreditMicro ?? 0);
  const available = formatCloudCredits(credits.availableCreditMicro);
  const monthlyText = monthlyMicro > 0 ? formatCloudCredits(monthlyMicro) : null;
  const hasPurchasedBalance = Boolean(credits.isPaid) || (Number.isFinite(purchasedMicro) && purchasedMicro > 0);

  if (hasPurchasedBalance) {
    return zh
      ? `云端空间已就绪，当前可用 ${available} Credits${monthlyText ? `（另有每月 ${monthlyText} 免费额度）` : ''}`
      : `Cloud workspace ready — ${available} Credits available${monthlyText ? ` (plus ${monthlyText}/mo free allowance)` : ''}`;
  }

  if (Number.isFinite(availableMicro) && availableMicro > 0) {
    return zh
      ? `已赠送 ${available} 免费额度${monthlyText ? `（每月补充 ${monthlyText}）` : ''}，云端模型、联网搜索与生图开箱即用`
      : `${available} free Credits included${monthlyText ? ` (${monthlyText} added monthly)` : ''} — cloud models, web search & image generation ready`;
  }

  return zh
    ? `云端模型、联网搜索与生图已就绪${monthlyText ? `（每月赠送 ${monthlyText} 免费额度）` : ''}`
    : `Cloud models, web search & image generation ready${monthlyText ? ` (${monthlyText}/mo free allowance)` : ''}`;
}

/**
 * Top status banner shown in Cloud Mode while a hibernated Hosted Cell is waking up
 * (`503 instance_waking`), when Credits are depleted (`402 insufficient_credits`),
 * or as a lightweight dismissible welcome strip on first entry.
 */
export function CloudWakingBanner() {
  const cloudMode = useGatewayStore((s) => s.cloudMode);
  const cloudBootstrap = useGatewayStore((s) => s.cloudBootstrap);
  const cloudWaking = useGatewayStore((s) => s.cloudWaking);
  const cloudInsufficientCredits = useGatewayStore((s) => s.cloudInsufficientCredits);
  const setCloudInsufficientCredits = useGatewayStore((s) => s.setCloudInsufficientCredits);
  const consoleUrl = useGatewayStore((s) => s.cloudBootstrap?.consoleUrl ?? 'https://console.xopc.ai');
  const language = useLocaleStore((s) => s.language);
  const zh = language === 'zh';
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [welcomeDismissed, setWelcomeDismissed] = useState(readWelcomeDismissed);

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
          href={buildCloudBillingUrl(consoleUrl, '/models/billing?pane=topup')}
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

  if (cloudWaking) {
    const isFirstBoot = Boolean(
      cloudBootstrap && cloudBootstrap.cell.activeGeneration === 0 && !cloudBootstrap.cell.hibernatedAt,
    );
    const stageCopy = isFirstBoot
      ? elapsedSeconds < 4
        ? (zh ? '正在为你初始化专属云端工作空间…' : 'Initializing your personal cloud workspace…')
        : elapsedSeconds < 10
          ? (zh ? '正在挂载专属数据卷与长期记忆…' : 'Mounting persistent storage & memory…')
          : (zh ? '正在启动 AI 助手并就绪联网搜索、生图与语音能力…' : 'Starting AI runtime with search, image & voice…')
      : (zh ? '正在快速唤醒云端工作空间，通常只需几秒…' : 'Resuming your cloud workspace…');
    const progressPct = isFirstBoot
      ? Math.min(92, Math.max(12, Math.round((elapsedSeconds / 22) * 100)))
      : Math.min(90, Math.max(25, Math.round((elapsedSeconds / 6) * 100)));

    return (
      <div
        role="status"
        aria-live="polite"
        className="relative overflow-hidden border-b border-edge-subtle bg-surface-subtle px-4 py-2 text-xs font-medium text-fg-secondary"
      >
        <div className="flex items-center justify-center gap-2">
          <Loader2 className="size-3.5 shrink-0 animate-spin text-accent" aria-hidden />
          <span>{stageCopy}</span>
          {elapsedSeconds >= 2 ? (
            <span className="tabular-nums text-fg-muted">{elapsedSeconds}s</span>
          ) : null}
        </div>
        <div
          aria-hidden="true"
          className="absolute inset-x-0 bottom-0 h-0.5 bg-edge-subtle/40"
        >
          <div
            className="h-full bg-accent transition-[width] duration-700 ease-out"
            style={{ width: `${progressPct}%` }}
          />
        </div>
      </div>
    );
  }

  if (!cloudMode || !cloudBootstrap || welcomeDismissed) return null;

  const welcomeCopy = formatCloudWelcomeCopy(cloudBootstrap.credits, zh);

  const dismissWelcome = () => {
    setWelcomeDismissed(true);
    try {
      globalThis.localStorage?.setItem(CLOUD_WELCOME_DISMISSED_KEY, '1');
    } catch {
      /* ignore storage restrictions */
    }
  };

  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-center gap-2 border-b border-edge-subtle bg-surface-subtle/70 px-4 py-1.5 text-xs text-fg-secondary"
    >
      <Sparkles className="size-3.5 shrink-0 text-accent" aria-hidden />
      <span>{welcomeCopy}</span>
      <button
        type="button"
        onClick={dismissWelcome}
        aria-label={zh ? '关闭欢迎提示' : 'Dismiss welcome banner'}
        className="rounded p-0.5 text-fg-muted hover:bg-surface-hover hover:text-fg"
      >
        <X className="size-3.5" aria-hidden />
      </button>
    </div>
  );
}
