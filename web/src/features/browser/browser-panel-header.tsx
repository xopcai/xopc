import { Check, CheckCircle2, Copy, Globe, Plus, Sparkles, X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { ManagedBrowserTabSummary } from '@xopcai/browser-control-contract';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';

import { resolveMuseHeaderStatus } from './browser-activity-presentation';
import { BrowserStopButton } from './browser-stop-button';
import { canResumeWait, type ManagedBrowserStatus } from './managed-browser-control';

function tabDisplayLabel(tab: ManagedBrowserTabSummary, zh: boolean): string {
  if (tab.url && tab.url !== 'about:blank') {
    try {
      const host = new URL(tab.url).hostname.replace(/^www\./, '');
      if (host) return host;
    } catch { /* fall back to title */ }
  }
  const title = tab.title?.trim();
  if (!title || title === 'Browser') return zh ? '浏览器' : 'Browser';
  return title;
}

export function MuseBrowserPanelHeader({
  status,
  zh,
  busy,
  fallbackUrl,
  fallbackNeedsUser = false,
  fallbackActionLabel,
  vaultSlot,
  onTakeover,
  onHandback,
  onStop,
  onClose,
}: {
  status: ManagedBrowserStatus | null;
  zh: boolean;
  busy: boolean;
  fallbackUrl?: string;
  fallbackNeedsUser?: boolean;
  fallbackActionLabel?: string;
  vaultSlot?: ReactNode;
  onTakeover: () => void;
  onHandback: () => void;
  onStop: () => void;
  onClose?: () => void;
}) {
  const [copied, setCopied] = useState(false);

  const effectiveStatus = status ?? (fallbackNeedsUser || fallbackActionLabel || fallbackUrl
    ? ({
        available: true,
        mode: 'managed',
        status: fallbackNeedsUser ? 'needs_user' : 'running',
        url: fallbackUrl ?? '',
        actionLabel: fallbackActionLabel,
      } as ManagedBrowserStatus)
    : null);

  const { heading, subtitle, tone } = resolveMuseHeaderStatus(effectiveStatus, zh);
  const fullUrl = status?.url || fallbackUrl || '';
  const ownControl = Boolean(status?.ownControl);
  const ended = Boolean(status?.stopped || status?.status === 'ended');
  const privacyPaused = Boolean(status?.privacyPaused);
  const resuming = status?.assistanceStatus === 'queued' || status?.assistanceStatus === 'resuming';
  const liveSessionId = status?.available ? status.browserSessionId : undefined;
  const disablePrimary = busy
    || !liveSessionId
    || Boolean(status?.approvalPending || status?.takeoverPending || resuming);

  const handleCopyUrl = () => {
    if (!fullUrl || typeof navigator === 'undefined' || !navigator.clipboard) return;
    void navigator.clipboard.writeText(fullUrl).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    }).catch(() => {});
  };

  return (
    <header
      data-muse-browser-header
      className="flex shrink-0 items-center justify-between gap-3 border-b border-edge bg-surface-panel px-3.5 py-2.5"
    >
      <div className="min-w-0 flex-1" role="status">
        <div className="flex items-center gap-2">
          <span
            className={cn(
              'size-2 shrink-0 rounded-full',
              tone === 'needs_user' && 'motion-safe:animate-pulse bg-amber-500',
              tone === 'human' && 'bg-accent',
              tone === 'running' && 'motion-safe:animate-pulse bg-emerald-500',
              tone === 'ended' && 'bg-fg-subtle',
            )}
            aria-hidden
          />
          <p className="truncate text-sm font-semibold leading-tight text-fg">{heading}</p>
        </div>
        <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-fg-muted">
          <span className="truncate" title={fullUrl || subtitle}>{subtitle}</span>
          {fullUrl && !privacyPaused ? (
            <button
              type="button"
              onClick={handleCopyUrl}
              aria-label={zh ? '复制网址' : 'Copy URL'}
              title={zh ? '复制网址' : 'Copy URL'}
              className="inline-flex size-5 shrink-0 items-center justify-center rounded text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg"
            >
              {copied ? <Check className="size-3 text-emerald-500" aria-hidden /> : <Copy className="size-3" aria-hidden />}
            </button>
          ) : null}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {vaultSlot}
        {!ended && !privacyPaused && liveSessionId ? (
          <BrowserStopButton
            key={liveSessionId}
            zh={zh}
            disabled={busy}
            onStop={onStop}
          />
        ) : null}
        {!ended && !privacyPaused && !ownControl && canResumeWait(status) ? (
          <Button
            type="button"
            variant="secondary"
            className="h-7 gap-1.5 rounded-lg px-2.5 text-xs font-medium"
            disabled={disablePrimary}
            onClick={onHandback}
          >
            <CheckCircle2 className="size-3.5" aria-hidden />
            {status?.assistanceCategory === 'login' && status?.assistanceFormHints?.hasQrLoginCue
              ? (zh ? '已扫码，继续' : 'Scanned, resume')
              : (zh ? '已完成，继续' : 'Done, resume')}
          </Button>
        ) : null}
        {!ended && !privacyPaused ? (
          <Button
            type="button"
            variant={ownControl ? 'primary' : 'secondary'}
            className="h-7 rounded-lg px-2.5 text-xs font-medium"
            disabled={disablePrimary}
            onClick={ownControl ? onHandback : onTakeover}
          >
            {ownControl
              ? (zh ? '交给助手继续' : 'Hand back')
              : (zh ? '我来操作' : 'Take over')}
          </Button>
        ) : null}
        {onClose ? (
          <button
            type="button"
            onClick={onClose}
            aria-label={zh ? '关闭浏览器面板' : 'Close browser panel'}
            title={zh ? '关闭浏览器面板' : 'Close browser panel'}
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
          >
            <X className="size-4" aria-hidden />
          </button>
        ) : null}
      </div>
    </header>
  );
}

export function BrowserAgentRing({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      data-browser-agent-ring
      className={cn(
        'relative inline-grid size-4 shrink-0 place-items-center rounded-full bg-accent/12 text-accent',
        className,
      )}
    >
      <span className="pointer-events-none absolute -inset-[1px] rounded-full border-[1.5px] border-transparent border-r-accent/45 border-t-accent motion-safe:animate-spin" />
      <Sparkles className="size-[9px]" />
    </span>
  );
}

export function MuseBrowserTabStrip({
  tabs,
  zh,
  ownControl,
  agentActive = false,
  onSelectTab,
  onCloseTab,
  onNewTab,
}: {
  tabs: ManagedBrowserTabSummary[];
  zh: boolean;
  ownControl: boolean;
  agentActive?: boolean;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onNewTab?: () => void;
}) {
  if (tabs.length === 0) return null;
  return (
    <div
      role="tablist"
      aria-label={zh ? '浏览器标签页' : 'Browser tabs'}
      data-muse-browser-tabs
      className="flex h-9 shrink-0 items-center gap-1 overflow-x-auto border-b border-edge-subtle bg-surface-inset px-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      {tabs.map((tab) => {
        const label = tabDisplayLabel(tab, zh);
        return (
          <div
            key={tab.id}
            className={cn(
              'group flex h-7 max-w-48 shrink-0 items-center gap-1.5 rounded-t-md border-b-2 px-2.5 text-xs transition-colors',
              tab.active
                ? 'border-accent bg-surface-base font-medium text-fg'
                : 'border-transparent text-fg-muted hover:bg-surface-hover hover:text-fg',
            )}
          >
            <button
              type="button"
              role="tab"
              aria-selected={tab.active}
              disabled={!ownControl && !tab.active}
              onClick={() => { if (!tab.active && ownControl) onSelectTab(tab.id); }}
              title={tab.url || label}
              className="flex min-w-0 flex-1 items-center gap-1.5 truncate text-left disabled:cursor-default"
            >
              {agentActive && tab.active && !ownControl ? (
                <BrowserAgentRing className="size-3.5" />
              ) : (
                <Globe className="size-3.5 shrink-0 opacity-75" aria-hidden />
              )}
              <span className="truncate">{label}</span>
            </button>
            {ownControl && tabs.length > 1 ? (
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  onCloseTab(tab.id);
                }}
                aria-label={`${zh ? '关闭标签页' : 'Close tab'} ${label}`}
                className="inline-flex size-4 shrink-0 items-center justify-center rounded text-fg-subtle opacity-70 hover:bg-surface-hover hover:text-fg hover:opacity-100"
              >
                <X className="size-3" aria-hidden />
              </button>
            ) : null}
          </div>
        );
      })}
      {ownControl && onNewTab ? (
        <button
          type="button"
          onClick={onNewTab}
          aria-label={zh ? '新建标签页' : 'New tab'}
          title={zh ? '新建标签页' : 'New tab'}
          className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-fg-muted hover:bg-surface-hover hover:text-fg"
        >
          <Plus className="size-3.5" aria-hidden />
        </button>
      ) : null}
    </div>
  );
}
