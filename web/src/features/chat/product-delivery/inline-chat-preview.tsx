import type { ChatPreviewDiagnostic, ProductReference } from '@xopcai/gateway-contract';
import { AlertTriangle, RefreshCw, Save, Wrench } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import useSWR from 'swr';

import { Button } from '@/components/ui/button';
import '@/components/ui/content-block-actions.css';
import { dispatchFillChatComposer } from '@/features/chat/composer/fill-composer-dispatch';
import { GenerationPlaceholder } from '@/features/chat/generation-placeholder';
import {
  getChatPreviewFixGuidance,
  getChatPreviewRevision,
  promoteChatPreview,
} from '@/features/chat-previews/api';
import {
  attachChatPreviewChannel,
  buildChatPreviewSrcDoc,
} from '@/features/chat-previews/runtime';
import { useInlinePreviewLease } from '@/features/chat/product-delivery/inline-preview-scheduler';
import { chatProductHref } from '@/features/chat/product-preview/product-preview-route';
import {
  inlineSurfaceHeaderClassName,
  inlineSurfaceShellClassName,
  readInlinePreviewHostTheme,
} from '@/features/chat/ui-surface/inline-surface-shell';
import { cn } from '@/lib/cn';
import { useThemeStore } from '@/stores/theme-store';

type RuntimeState = 'booting' | 'healthy' | 'failed' | 'timeout';

export function InlineChatPreview({
  leaseId,
  reference,
  sourceHash,
  preferredHeight,
  language,
}: {
  leaseId: string;
  reference: ProductReference;
  sourceHash: string;
  preferredHeight: number;
  language: 'en' | 'zh';
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [runtimeState, setRuntimeState] = useState<RuntimeState>('booting');
  const [diagnostics, setDiagnostics] = useState<ChatPreviewDiagnostic[]>([]);
  const [action, setAction] = useState<'fix' | 'promote' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const lease = useInlinePreviewLease(leaseId);
  const resolvedTheme = useThemeStore((s) => s.resolved);
  const colorScheme = useThemeStore((s) => s.colorScheme);
  const height = Math.min(720, Math.max(240, preferredHeight));
  const channel = useMemo(() => crypto.randomUUID(), [reloadKey, sourceHash, resolvedTheme, colorScheme]);
  const revisionQuery = useSWR(
    lease.active ? ['chat-preview-revision', reference.id, sourceHash] : null,
    () => getChatPreviewRevision(reference.id, sourceHash),
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );
  const hostTheme = useMemo(
    () => {
      void colorScheme;
      return readInlinePreviewHostTheme(resolvedTheme);
    },
    [resolvedTheme, colorScheme],
  );
  const srcDoc = revisionQuery.data
    ? buildChatPreviewSrcDoc(revisionQuery.data, channel, hostTheme)
    : undefined;

  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe || !srcDoc) return;
    setRuntimeState('booting');
    setDiagnostics([]);
    const timeout = window.setTimeout(() => {
      setRuntimeState(current => current === 'booting' ? 'timeout' : current);
    }, 7_000);
    const detach = attachChatPreviewChannel(iframe, channel, (message) => {
      if (message.type === 'ready') setRuntimeState('healthy');
      if (message.type === 'resize') iframe.style.height = `${Math.min(720, Math.max(240, message.height))}px`;
      if (message.type === 'error') {
        setRuntimeState('failed');
        setDiagnostics(current => [...current, message.diagnostic].slice(-20));
      }
    });
    return () => {
      window.clearTimeout(timeout);
      detach();
    };
  }, [channel, srcDoc]);

  const retry = () => {
    setActionError(null);
    setReloadKey(current => current + 1);
  };

  const askToFix = async () => {
    if (!diagnostics.length) return;
    setAction('fix');
    setActionError(null);
    try {
      const guidance = await getChatPreviewFixGuidance(reference.id, {
        sourceHash,
        diagnostics,
        locale: language,
      });
      dispatchFillChatComposer(guidance.prompt);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    } finally {
      setAction(null);
    }
  };

  const saveAsApp = async () => {
    setAction('promote');
    setActionError(null);
    try {
      const app = await promoteChatPreview(reference.id, sourceHash);
      navigate(chatProductHref(`${location.pathname}${location.search}`, `/apps/${encodeURIComponent(app.id)}`));
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    } finally {
      setAction(null);
    }
  };

  const shell = cn('content-block-action-scope mt-3 w-full max-w-2xl', inlineSurfaceShellClassName);
  const loadingLabel = language === 'zh' ? '正在加载预览' : 'Loading preview';
  if (!lease.active) {
    const queued = lease.state === 'queued';
    return (
      <section ref={lease.containerRef} className={shell} data-inline-chat-preview={reference.id}>
        <header className={inlineSurfaceHeaderClassName}>
          <div className="min-w-0 flex-1">
            <h3 className="truncate text-sm font-semibold tracking-tight text-fg">{reference.title}</h3>
            <p role="status" className="mt-0.5 text-xs text-fg-muted">
              {queued
                ? (language === 'zh' ? '正在等待预览资源' : 'Waiting for a preview slot')
                : (language === 'zh' ? '预览尚未加载' : 'Preview not loaded')}
            </p>
          </div>
        </header>
        <div className="relative grid place-items-center bg-surface-base" style={{ height }}>
          {queued && <GenerationPlaceholder kind="preview" waiting className="absolute inset-0 rounded-none pb-14" />}
          <Button variant="secondary" className={cn('relative min-h-11', queued && 'translate-y-12')} onClick={lease.activate}>
            {language === 'zh' ? '加载交互预览' : 'Load interactive preview'}
          </Button>
        </div>
      </section>
    );
  }

  if (revisionQuery.isLoading) {
    return (
      <section ref={lease.containerRef} className={shell} data-inline-chat-preview={reference.id}>
        <header className={inlineSurfaceHeaderClassName}>
          <div className="min-w-0 flex-1">
            <h3 className="truncate text-sm font-semibold tracking-tight text-fg">{reference.title}</h3>
            <p role="status" className="mt-0.5 text-xs text-fg-muted">{loadingLabel}</p>
          </div>
        </header>
        <div aria-busy="true"><GenerationPlaceholder kind="preview" className="rounded-none" style={{ height }} /></div>
      </section>
    );
  }

  if (!revisionQuery.data || !srcDoc) {
    const message = revisionQuery.error instanceof Error
      ? revisionQuery.error.message
      : (language === 'zh' ? '无法加载预览' : 'Unable to load preview');
    return (
      <section ref={lease.containerRef} className="mt-3 w-full max-w-2xl rounded-2xl border border-danger/30 bg-danger-soft p-4 text-sm text-danger-fg" role="alert">
        <div className="flex items-center gap-2"><AlertTriangle className="size-4" />{message}</div>
      </section>
    );
  }

  const booting = runtimeState === 'booting';
  const failed = runtimeState === 'failed' || runtimeState === 'timeout';
  const status = runtimeState === 'healthy'
    ? (language === 'zh' ? '运行正常' : 'Running')
    : booting
      ? (language === 'zh' ? '正在启动' : 'Starting')
      : runtimeState === 'timeout'
        ? (language === 'zh' ? '启动超时' : 'Start timed out')
        : (language === 'zh' ? '运行错误' : 'Runtime error');

  return (
    <section ref={lease.containerRef} className={shell} data-inline-chat-preview={reference.id}>
      <header className={cn(inlineSurfaceHeaderClassName, 'flex-wrap')}>
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-sm font-semibold tracking-tight text-fg">{reference.title}</h3>
          <p className={cn('mt-0.5 text-xs', failed ? 'text-danger-fg' : 'text-fg-muted')} aria-live="polite">{status}</p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button variant="ghost" className="content-block-action size-8 px-0 text-fg-subtle hover:text-fg" onClick={retry}
            data-action-visible={failed} title={language === 'zh' ? '重新加载预览' : 'Reload preview'}
            aria-label={language === 'zh' ? '重新加载预览' : 'Reload preview'}>
            <RefreshCw className="size-4" aria-hidden />
          </Button>
          <Button variant="ghost" className="content-block-action size-8 px-0 text-fg-subtle hover:text-fg" disabled={action !== null} onClick={() => void saveAsApp()}
            aria-busy={action === 'promote'} title={action === 'promote' ? (language === 'zh' ? '保存中…' : 'Saving…') : (language === 'zh' ? '保存为应用' : 'Save as app')}
            aria-label={action === 'promote' ? (language === 'zh' ? '保存中…' : 'Saving…') : (language === 'zh' ? '保存为应用' : 'Save as app')}>
            <Save className={cn('size-4', action === 'promote' && 'motion-safe:animate-pulse')} aria-hidden />
          </Button>
        </div>
      </header>
      <div className="relative bg-surface-panel" style={{ minHeight: height }} aria-busy={booting || undefined}>
        <iframe
          key={`${reloadKey}:${resolvedTheme}:${colorScheme}`}
          ref={iframeRef}
          title={language === 'zh' ? `${reference.title} 交互预览` : `${reference.title} interactive preview`}
          srcDoc={srcDoc}
          sandbox="allow-scripts allow-forms"
          className={cn('block w-full border-0 bg-surface-panel', booting && 'invisible')}
          style={{ height }}
        />
        {booting && <GenerationPlaceholder kind="preview" className="pointer-events-none absolute inset-0 rounded-none" />}
      </div>
      {failed ? (
        <footer className="border-t border-danger/20 bg-danger-soft/60 px-4 py-3">
          <div className="flex flex-wrap items-center gap-3">
            <p className="min-w-0 flex-1 text-xs text-danger-fg" role="alert">
              {diagnostics.at(-1)?.message ?? (language === 'zh' ? '预览未能正常启动' : 'The preview did not start correctly')}
            </p>
            <Button variant="secondary" className="min-h-11 px-3 text-xs" disabled={!diagnostics.length || action !== null} onClick={() => void askToFix()}>
              <Wrench className="size-4" />{action === 'fix' ? (language === 'zh' ? '生成中…' : 'Preparing…') : (language === 'zh' ? '让 AI 修复' : 'Ask AI to fix')}
            </Button>
          </div>
        </footer>
      ) : null}
      {actionError ? <p className="border-t border-danger/20 px-4 py-2 text-xs text-danger-fg" role="alert">{actionError}</p> : null}
    </section>
  );
}
