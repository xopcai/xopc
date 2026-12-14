import { AlertTriangle, PanelRightOpen, RefreshCw } from 'lucide-react';
import { type ReactNode, type RefObject, useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useInlinePreviewLease } from '@/features/chat/product-delivery/inline-preview-scheduler';
import {
  inlineSurfaceBadgeClassName,
  inlineSurfaceHeaderClassName,
  inlineSurfaceShellClassName,
} from '@/features/chat/ui-surface/inline-surface-shell';
import { cn } from '@/lib/cn';

import { clampMcpAppHeight } from './mcp-app-bridge';

const DEFAULT_BOOT_TIMEOUT_MS = 8_000;

export interface SandboxedFrameHostProps {
  leaseId: string;
  surfaceId?: string;
  title: string;
  sourceBadge?: string;
  mode?: 'inline' | 'sidepane' | 'modal';
  language: 'en' | 'zh';
  html?: string | null;
  loading?: boolean;
  booting?: boolean;
  error?: string | null;
  fallbackMarkdown?: string;
  height?: number;
  reloadKey?: number;
  timeoutMs?: number;
  iframeRef?: RefObject<HTMLIFrameElement | null>;
  onReload?: () => void;
  onExpandSidepane?: () => void;
  onTimeout?: () => void;
  onIframeLoad?: () => void;
  onLeaseActiveChange?: (active: boolean) => void;
  extraActions?: ReactNode;
}

function FrameLoadingSkeleton({ height }: { height: number }) {
  return (
    <div
      data-sandboxed-frame-loading="true"
      aria-busy="true"
      className="flex flex-col gap-3 bg-surface-base p-4"
      style={{ height }}
    >
      <Skeleton className="h-4 w-1/3" />
      <Skeleton className="h-24 w-full" />
      <div className="grid grid-cols-2 gap-3">
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
      </div>
      <Skeleton className="h-4 w-1/2" />
    </div>
  );
}

/**
 * Reusable sandboxed iframe container shared by MCP Apps and interactive embedded panels.
 * Runs untrusted HTML inside an opaque-origin `srcDoc` iframe (`sandbox="allow-scripts"` only,
 * strictly without `allow-same-origin`) so embedded scripts can never read Gateway credentials.
 */
export function SandboxedFrameHost({
  leaseId,
  surfaceId,
  title,
  sourceBadge,
  mode = 'inline',
  language,
  html,
  loading = false,
  booting = false,
  error = null,
  fallbackMarkdown,
  height = 440,
  reloadKey = 0,
  timeoutMs = DEFAULT_BOOT_TIMEOUT_MS,
  iframeRef,
  onReload,
  onExpandSidepane,
  onTimeout,
  onIframeLoad,
  onLeaseActiveChange,
  extraActions,
}: SandboxedFrameHostProps) {
  const lease = useInlinePreviewLease(leaseId);
  const effectiveActive = mode !== 'inline' || lease.active;
  const clampedHeight = clampMcpAppHeight(height);
  const activeBootKey = `${reloadKey}:${html ? html.length : 0}`;
  const [timedOutKey, setTimedOutKey] = useState<string | null>(null);
  const onTimeoutRef = useRef(onTimeout);

  useEffect(() => {
    onTimeoutRef.current = onTimeout;
  }, [onTimeout]);

  useEffect(() => {
    onLeaseActiveChange?.(effectiveActive);
  }, [effectiveActive, onLeaseActiveChange]);

  const shouldTrackTimeout = effectiveActive && Boolean(html) && !loading && !error && booting;

  useEffect(() => {
    if (!shouldTrackTimeout) return;
    const timer = window.setTimeout(() => {
      setTimedOutKey(activeBootKey);
      onTimeoutRef.current?.();
    }, timeoutMs);
    return () => {
      window.clearTimeout(timer);
    };
  }, [activeBootKey, shouldTrackTimeout, timeoutMs]);

  const isTimedOut = shouldTrackTimeout && timedOutKey === activeBootKey;
  const hasErrorBanner = Boolean(error) || isTimedOut;

  const shellClass = cn(
    inlineSurfaceShellClassName,
    mode === 'inline' ? 'mt-3 w-full max-w-2xl' : 'w-full',
  );

  const renderHeader = () => (
    <header className={inlineSurfaceHeaderClassName}>
      <div className="flex min-w-0 items-center gap-2">
        {mode === 'inline' ? (
          <h3 className="min-w-0 truncate text-sm font-semibold tracking-tight text-fg" title={title}>
            {title}
          </h3>
        ) : null}
        {sourceBadge ? (
          <span
            data-sandboxed-frame-badge="true"
            className={inlineSurfaceBadgeClassName}
          >
            {sourceBadge}
          </span>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {extraActions}
        {onReload ? (
          <Button
            variant="ghost"
            className="size-8 px-0 text-fg-subtle hover:text-fg"
            onClick={onReload}
            title={language === 'zh' ? '重新加载面板' : 'Reload panel'}
            aria-label={language === 'zh' ? '重新加载面板' : 'Reload panel'}
          >
            <RefreshCw className="size-4" aria-hidden="true" />
          </Button>
        ) : null}
        {mode === 'inline' && onExpandSidepane ? (
          <Button
            variant="ghost"
            className="size-8 px-0 text-fg-subtle hover:text-fg"
            onClick={onExpandSidepane}
            title={language === 'zh' ? '在侧边工作区打开' : 'Open in side workspace'}
            aria-label={language === 'zh' ? '在侧边工作区打开' : 'Open in side workspace'}
          >
            <PanelRightOpen className="size-4" aria-hidden="true" />
          </Button>
        ) : null}
      </div>
    </header>
  );

  // Inactive / queued inline frame: release iframe resources until scrolled into view or activated.
  if (!effectiveActive) {
    const queued = lease.state === 'queued';
    return (
      <section
        ref={lease.containerRef}
        data-sandboxed-frame-host={surfaceId ?? leaseId}
        data-sandboxed-frame-state={lease.state}
        className={shellClass}
      >
        {renderHeader()}
        <div
          className="flex flex-col items-center justify-center gap-3 bg-surface-base px-4 text-center"
          style={{ height: Math.min(clampedHeight, 260) }}
        >
          <p role="status" className="text-xs text-fg-muted">
            {queued
              ? language === 'zh'
                ? '正在等待交互面板槽位'
                : 'Waiting for an interactive panel slot'
              : language === 'zh'
                ? '交互面板已暂停以节省资源'
                : 'Interactive panel paused while off-screen'}
          </p>
          <Button variant="secondary" className="min-h-9 px-3 text-xs" onClick={lease.activate}>
            {language === 'zh' ? '加载交互面板' : 'Load interactive panel'}
          </Button>
        </div>
      </section>
    );
  }

  const errorBannerText =
    error ??
    (language === 'zh'
      ? '交互面板启动超时，请重试或查看下方摘要内容。'
      : 'Interactive panel timed out while starting. Retry or view the fallback summary below.');

  const showFallback = hasErrorBanner && Boolean(fallbackMarkdown?.trim());

  return (
    <section
      ref={mode === 'inline' ? lease.containerRef : undefined}
      data-sandboxed-frame-host={surfaceId ?? leaseId}
      data-sandboxed-frame-mode={mode}
      className={shellClass}
    >
      {renderHeader()}

      {loading && !html ? (
        <FrameLoadingSkeleton height={clampedHeight} />
      ) : html ? (
        <div
          className="relative bg-surface-base"
          style={{ minHeight: clampedHeight }}
          aria-busy={booting && !isTimedOut ? true : undefined}
        >
          <iframe
            key={reloadKey}
            ref={iframeRef}
            title={title}
            srcDoc={html}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            onLoad={onIframeLoad}
            className={cn(
              'block w-full border-0 bg-surface-panel',
              booting && !isTimedOut && 'invisible',
            )}
            style={{ height: clampedHeight }}
          />
          {booting && !isTimedOut ? (
            <div className="pointer-events-none absolute inset-0">
              <FrameLoadingSkeleton height={clampedHeight} />
            </div>
          ) : null}
        </div>
      ) : null}

      {hasErrorBanner ? (
        <div
          role="alert"
          data-sandboxed-frame-error="true"
          className={cn(
            'flex flex-col gap-3 bg-danger-soft/50 px-4 py-3 text-sm',
            html ? 'border-t border-danger/20' : '',
          )}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2 text-xs font-medium text-danger-fg">
              <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-words">{errorBannerText}</span>
            </div>
            {onReload ? (
              <Button variant="secondary" className="min-h-8 shrink-0 px-2.5 py-1 text-xs" onClick={onReload}>
                <RefreshCw className="size-3.5" aria-hidden="true" />
                {language === 'zh' ? '重试' : 'Retry'}
              </Button>
            ) : null}
          </div>
          {showFallback ? (
            <div
              data-sandboxed-frame-fallback="true"
              className="whitespace-pre-wrap rounded-lg border border-edge bg-surface-panel px-3 py-2.5 text-xs text-fg-muted"
            >
              {fallbackMarkdown}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
