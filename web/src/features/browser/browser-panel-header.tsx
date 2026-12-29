import { Check, CheckCircle2, Copy, Globe, Plus, Sparkles, X } from 'lucide-react';
import { animate, motion, useMotionValue } from 'motion/react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { ManagedBrowserTabSummary } from '@xopcai/browser-control-contract';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import { useZeroRenderLayoutAnchor } from '@/lib/layout-anchor';
import {
  prefersReducedMotion,
  resolveScaledSpring,
  useAnimationSpeed,
} from '@/lib/motion';

import { resolveMuseHeaderStatus } from './browser-activity-presentation';
import { BrowserStopButton } from './browser-stop-button';
import { canResumeWait, type ManagedBrowserStatus } from './managed-browser-control';
import { useBrowserTabStripMotion } from './use-browser-tab-strip-motion';

/** High-elasticity impulse nudge spring (k=3600, c=24) for read-only rage-click feedback. */
const TAKEOVER_NUDGE_SPRING = {
  type: 'spring' as const,
  stiffness: 3600,
  damping: 24,
  mass: 1,
};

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
  takeoverNudgeCount = 0,
  takeoverHintVisible = false,
  onDismissTakeoverHint,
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
  takeoverNudgeCount?: number;
  takeoverHintVisible?: boolean;
  onDismissTakeoverHint?: () => void;
  onTakeover: () => void;
  onHandback: () => void;
  onStop: () => void;
  onClose?: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const speed = useAnimationSpeed();
  const nudgeX = useMotionValue(0);
  const lastNudgeRef = useRef(takeoverNudgeCount);

  useEffect(() => {
    if (takeoverNudgeCount <= lastNudgeRef.current) {
      lastNudgeRef.current = takeoverNudgeCount;
      return;
    }
    lastNudgeRef.current = takeoverNudgeCount;
    if (prefersReducedMotion()) return;
    const scaled = resolveScaledSpring(TAKEOVER_NUDGE_SPRING, speed);
    const controls = animate(nudgeX, 0, {
      ...scaled,
      velocity: 260 * speed,
    });
    return () => {
      controls.stop();
      nudgeX.jump(0);
    };
  }, [nudgeX, speed, takeoverNudgeCount]);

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
          <div className="relative">
            {/* Impulse spring wrapper: button shakes while detached glass hint stays rock-steady */}
            <motion.div
              data-takeover-nudge-button=""
              style={{ x: nudgeX }}
            >
              <Button
                type="button"
                variant={ownControl ? 'primary' : 'secondary'}
                className={cn(
                  'h-7 rounded-lg px-2.5 text-xs font-medium',
                  takeoverHintVisible && !ownControl && 'ring-2 ring-accent/55',
                )}
                disabled={disablePrimary}
                onClick={() => {
                  onDismissTakeoverHint?.();
                  if (ownControl) onHandback();
                  else onTakeover();
                }}
              >
                {ownControl
                  ? (zh ? '交给助手继续' : 'Hand back')
                  : (zh ? '我来操作' : 'Take over')}
              </Button>
            </motion.div>

            {takeoverHintVisible && !ownControl ? (
              <div
                role="status"
                data-rage-click-hint
                className="absolute right-0 top-[calc(100%+10px)] z-40 w-max max-w-64 rounded-xl border border-edge/85 bg-surface-overlay/92 px-3 py-2 text-xs text-fg shadow-elevated backdrop-blur-xl"
              >
                <svg
                  width="12"
                  height="6"
                  viewBox="0 0 12 6"
                  aria-hidden
                  className="pointer-events-none absolute -top-[6px] right-4 text-surface-overlay"
                >
                  <path d="M0 6L6 0L12 6H0Z" fill="currentColor" />
                </svg>
                <div className="flex items-center gap-2">
                  <span className="leading-snug text-fg">
                    {zh ? '当前为只读预览，点击「我来操作」接管' : 'Preview is read-only — click Take over to interact'}
                  </span>
                  <button
                    type="button"
                    disabled={disablePrimary}
                    onClick={() => {
                      onDismissTakeoverHint?.();
                      onTakeover();
                    }}
                    className="shrink-0 cursor-pointer rounded-md bg-accent px-2 py-0.5 text-[11px] font-medium text-on-accent transition-transform active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {zh ? '接管' : 'Take control'}
                  </button>
                </div>
              </div>
            ) : null}
          </div>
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
  tabSnapshots,
  onSelectTab,
  onCloseTab,
  onNewTab,
}: {
  tabs: ManagedBrowserTabSummary[];
  zh: boolean;
  ownControl: boolean;
  agentActive?: boolean;
  tabSnapshots?: Readonly<Record<string, string>>;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onNewTab?: () => void;
}) {
  const {
    stripRef,
    tabWidth,
    widthLocked,
    previewAnchor,
    handleCloseWithLock,
    handleTabPointerEnter,
    handleTabPointerLeave,
    handleStripPointerLeave,
    clearPreview,
  } = useBrowserTabStripMotion({
    tabs,
    canCreateTab: Boolean(ownControl && onNewTab),
    onCloseTab,
  });

  const activeTabAnchor = useZeroRenderLayoutAnchor({
    containerRef: stripRef,
    targetSelector: '[data-browser-tab-id][data-active="true"]',
    syncKey: tabs.length > 0,
  });

  if (tabs.length === 0) return null;

  const previewTab = previewAnchor
    ? tabs.find((tab) => tab.id === previewAnchor.tabId)
    : undefined;
  const previewSnapshot = previewTab ? tabSnapshots?.[previewTab.id] : undefined;

  return (
    <>
      <div
        ref={stripRef}
        role="tablist"
        aria-label={zh ? '浏览器标签页' : 'Browser tabs'}
        data-muse-browser-tabs
        data-browser-tabs-width-locked={widthLocked ? 'true' : undefined}
        onPointerLeave={handleStripPointerLeave}
        onPointerDown={clearPreview}
        className="relative isolate flex h-9 shrink-0 items-center gap-1 overflow-x-auto border-b border-edge-subtle bg-surface-inset px-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        <motion.span
          aria-hidden="true"
          data-browser-tab-active-indicator=""
          style={{
            x: activeTabAnchor.x,
            width: activeTabAnchor.width,
            opacity: activeTabAnchor.opacity,
          }}
          className="pointer-events-none absolute bottom-0 left-0 z-10 h-0.5 rounded-full bg-accent"
        />
        {tabs.map((tab) => {
          const label = tabDisplayLabel(tab, zh);
          return (
            <div
              key={tab.id}
              data-browser-tab-id={tab.id}
              data-active={tab.active ? 'true' : undefined}
              style={tabWidth ? { width: `${tabWidth}px` } : undefined}
              onPointerEnter={(event) => handleTabPointerEnter(tab, event.currentTarget, event.pointerType)}
              onPointerLeave={handleTabPointerLeave}
              className={cn(
                'group relative z-[1] flex h-7 max-w-48 shrink-0 items-center gap-1.5 rounded-t-md px-2.5 text-xs transition-[width,background-color,color] duration-150 ease-out motion-reduce:transition-none',
                tab.active
                  ? 'bg-surface-base font-medium text-fg'
                  : 'text-fg-muted hover:bg-surface-hover hover:text-fg',
              )}
            >
              <button
                type="button"
                role="tab"
                aria-selected={tab.active}
                disabled={!ownControl && !tab.active}
                onClick={() => {
                  clearPreview();
                  if (!tab.active && ownControl) onSelectTab(tab.id);
                }}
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
                    handleCloseWithLock(tab.id, event.detail > 0);
                  }}
                  aria-label={`${zh ? '关闭标签页' : 'Close tab'} ${label}`}
                  className="inline-flex size-4 shrink-0 items-center justify-center rounded text-fg-subtle opacity-70 transition-[opacity,background-color,transform] hover:bg-surface-hover hover:text-fg hover:opacity-100 active:scale-[0.94]"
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

      {previewAnchor && previewTab
        ? (() => {
            const previewCard = (
              <div
                aria-hidden="true"
                data-browser-tab-preview={previewTab.id}
                style={{
                  left: `${Math.max(8, Math.min(previewAnchor.left, (typeof window !== 'undefined' ? window.innerWidth : 1024) - 248))}px`,
                  top: `${previewAnchor.bottom}px`,
                }}
                className="pointer-events-none fixed z-50 w-60 overflow-hidden rounded-xl border border-edge/85 bg-surface-overlay/95 shadow-elevated backdrop-blur-xl"
              >
                {previewSnapshot ? (
                  <img
                    src={previewSnapshot}
                    alt=""
                    className="block aspect-[16/10] w-full border-b border-edge-subtle object-cover object-top"
                  />
                ) : null}
                <div className="px-2.5 py-2">
                  <p className="truncate text-xs font-medium text-fg">
                    {previewTab.title?.trim() || tabDisplayLabel(previewTab, zh)}
                  </p>
                  {previewTab.url ? (
                    <p className="mt-0.5 truncate font-mono text-[10.5px] text-fg-subtle">
                      {previewTab.url}
                    </p>
                  ) : null}
                </div>
              </div>
            );
            return typeof document !== 'undefined' ? createPortal(previewCard, document.body) : previewCard;
          })()
        : null}
    </>
  );
}
