import { useEffect } from 'react';
import { RefreshCw, X } from 'lucide-react';

import {
  startWebUpdateMonitor,
  triggerWebReload,
  useWebUpdateStore,
} from '@/features/gateway/web-update-monitor';
import { useLocaleStore } from '@/stores/locale-store';

/**
 * Top banner shown when the deployed Web SPA has been updated on the Gateway
 * and the current tab is still running an older bundle (or hit a preload/protocol mismatch).
 */
export function WebUpdateBanner() {
  const updateAvailable = useWebUpdateStore((s) => s.updateAvailable);
  const required = useWebUpdateStore((s) => s.required);
  const dismissed = useWebUpdateStore((s) => s.dismissed);
  const dismiss = useWebUpdateStore((s) => s.dismiss);
  const language = useLocaleStore((s) => s.language);
  const zh = language === 'zh';

  useEffect(() => startWebUpdateMonitor(), []);

  if (!updateAvailable || (dismissed && !required)) return null;

  return (
    <div
      role={required ? 'alert' : 'status'}
      aria-live="polite"
      className="flex flex-wrap items-center justify-center gap-3 border-b border-edge-subtle bg-surface-subtle px-4 py-2 text-xs text-fg"
    >
      <span className="inline-flex items-center gap-1.5 font-medium">
        <RefreshCw className="size-3.5 shrink-0 text-accent" aria-hidden />
        {required
          ? (zh ? '页面版本已过期，请刷新以继续使用。' : 'This page is out of date. Refresh to continue.')
          : (zh ? '发现新版本，刷新页面即可使用最新功能。' : 'A new version is available. Refresh to update.')}
      </span>
      <button
        type="button"
        onClick={() => triggerWebReload()}
        className="inline-flex items-center gap-1 rounded-md bg-accent px-2.5 py-1 font-medium text-on-accent transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        {zh ? '立即刷新' : 'Refresh now'}
      </button>
      {!required ? (
        <button
          type="button"
          onClick={dismiss}
          aria-label={zh ? '稍后提醒' : 'Dismiss'}
          className="rounded p-0.5 text-fg-muted hover:bg-surface-hover hover:text-fg"
        >
          <X className="size-3.5" aria-hidden />
        </button>
      ) : null}
    </div>
  );
}
