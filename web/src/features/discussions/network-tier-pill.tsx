import { RefreshCw, Wifi, WifiOff, Zap } from 'lucide-react';

import type { LiveNetworkTier } from './live-stream-client';

export function NetworkTierPill({
  tier,
  zh,
  compact = false,
}: {
  tier: LiveNetworkTier;
  zh: boolean;
  compact?: boolean;
}) {
  if (tier === 'tier1_streaming') {
    return (
      <span
        data-network-tier={tier}
        className="inline-flex items-center gap-1 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400"
      >
        <Zap className="size-3 shrink-0" aria-hidden />
        <span>{compact ? (zh ? '实时流' : 'Live') : (zh ? '实时流式转写中' : 'Live streaming')}</span>
      </span>
    );
  }
  if (tier === 'tier3_offline') {
    return (
      <span
        data-network-tier={tier}
        className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-600 dark:text-amber-400"
      >
        <WifiOff className="size-3 shrink-0" aria-hidden />
        <span>{compact ? (zh ? '离线录制' : 'Offline') : (zh ? '离线安全录制 · 联网补转' : 'Offline · Auto-syncs')}</span>
      </span>
    );
  }
  if (tier === 'recovering') {
    return (
      <span
        data-network-tier={tier}
        className="inline-flex items-center gap-1 rounded-full border border-accent/30 bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent-fg"
      >
        <RefreshCw className="size-3 shrink-0 animate-spin" aria-hidden />
        <span>{compact ? (zh ? '恢复中' : 'Syncing') : (zh ? '网络恢复 · 正在补齐…' : 'Reconnecting…')}</span>
      </span>
    );
  }
  return (
    <span
      data-network-tier={tier}
      className="inline-flex items-center gap-1 rounded-full border border-edge bg-surface-inset px-2 py-0.5 text-[11px] font-medium text-fg-muted"
    >
      <Wifi className="size-3 shrink-0" aria-hidden />
      <span>{compact ? (zh ? '分段转写' : 'Chunked') : (zh ? '分段实时转写 · 原音安全保存' : 'Chunked live · Audio safe')}</span>
    </span>
  );
}
