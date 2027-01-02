import { Laptop, Monitor, Server, Smartphone, WifiOff, X } from 'lucide-react';
import { useState } from 'react';

import { APP_CHROME_NO_DRAG_CLASS } from '@/components/shell/app-chrome';
import { useDeadlineReached } from '@/lib/use-deadline-reached';
import { cn } from '@/lib/cn';
import { fetchJson } from '@/lib/fetch';
import { useLocaleStore } from '@/stores/locale-store';
import { executionTargetPath, useExecutionTarget } from './execution-device-picker';

/**
 * Compact header pill shown ONLY when a conversation has an explicitly pinned target endpoint
 * (via `@device` mention or ExecutionDevicePicker), preserving the invisible-by-default Cloud Sandbox UX.
 */
export function ChatExecutionTargetPill({
  conversationId,
  disabled = false,
}: {
  conversationId: string | null | undefined;
  disabled?: boolean;
}) {
  const zh = useLocaleStore(state => state.language) === 'zh';
  const path = executionTargetPath(conversationId);
  const { data: target, mutate } = useExecutionTarget(conversationId);
  const [clearing, setClearing] = useState(false);

  const expired = useDeadlineReached(target?.expiresAt);
  if (!path || !target) return null;

  const offline = target.lifecycle === 'offline' || expired;
  const wakeable = target.lifecycle === 'wakeable';
  const Icon = offline
    ? WifiOff
    : target.kind === 'sandbox'
      ? Server
      : target.kind === 'mobile'
        ? Smartphone
        : target.kind === 'desktop'
          ? Laptop
          : Monitor;
  const baseName = target.displayName ?? target.endpointId;
  const name = target.workspaceLabel ? `${baseName} / ${target.workspaceLabel}` : baseName;
  const statusHint = offline
    ? (zh ? '（离线，拒绝静默替身执行）' : ' (offline, fail-closed)')
    : wakeable
      ? (zh ? '（休眠可唤醒）' : ' (hibernated, wakes on demand)')
      : '';

  return (
    <span
      data-chat-execution-target={target.endpointId}
      title={`${zh ? '当前绑定执行端：' : 'Pinned execution endpoint: '}${name}${statusHint}`}
      className={cn(
        'inline-flex h-7 max-w-48 shrink-0 items-center gap-1.5 rounded-lg border px-2 text-xs font-medium',
        offline
          ? 'border-danger/30 bg-danger-soft text-danger'
          : 'border-edge bg-surface-inset text-fg',
        APP_CHROME_NO_DRAG_CLASS,
      )}
    >
      <Icon className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
      <span className="truncate">@{name}</span>
      {!disabled ? (
        <button
          type="button"
          disabled={clearing}
          aria-label={zh ? `取消绑定执行端 ${name}` : `Unpin execution endpoint ${name}`}
          onClick={async () => {
            if (clearing) return;
            setClearing(true);
            try {
              await fetchJson(path, { method: 'DELETE' });
              await mutate(null, { revalidate: false });
            } catch {
              await mutate();
            } finally {
              setClearing(false);
            }
          }}
          className="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded text-fg-muted hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50"
        >
          <X className="size-3" aria-hidden />
        </button>
      ) : null}
    </span>
  );
}
