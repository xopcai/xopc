import * as Dialog from '@radix-ui/react-dialog';
import type { ChatPreviewDiagnostic, ProductReference } from '@xopcai/gateway-contract';
import { AlertTriangle, ArrowDownLeft, CheckCircle2, Download, Maximize2, Minimize2, PanelRightOpen, RefreshCw, Save, Wrench, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import useSWR from 'swr';

import { Button } from '@/components/ui/button';
import '@/components/ui/content-block-actions.css';
import { SETTINGS_SHELL_CONTENT_Z, SETTINGS_SHELL_OVERLAY_Z } from '@/lib/settings-shell-dialog-layer';
import { dispatchFillChatComposer } from '@/features/chat/composer/fill-composer-dispatch';
import { GenerationPlaceholder } from '@/features/chat/generation-placeholder';
import {
  getChatPreview,
  getChatPreviewFixGuidance,
  getChatPreviewRevision,
  promoteChatPreview,
  saveChatPreviewState,
  submitChatPreview,
} from '@/features/chat-previews/api';
import {
  attachChatPreviewChannel,
  buildChatPreviewSrcDoc,
  downloadChatPreviewFile,
  sendChatPreviewBridgeResponse,
} from '@/features/chat-previews/runtime';
import { useInlinePreviewLease } from '@/features/chat/product-delivery/inline-preview-scheduler';
import { chatProductHref } from '@/features/chat/product-preview/product-preview-route';
import { dispatchHostEffect } from '@/features/chat/ui-surface/host-effects';
import {
  inlineSurfaceHeaderClassName,
  inlineSurfacePlaceholderClassName,
  inlineSurfaceShellClassName,
  readInlinePreviewHostTheme,
} from '@/features/chat/ui-surface/inline-surface-shell';
import {
  registerUiSurfaceSidepaneRenderer,
  useUiSurfaceStore,
} from '@/features/chat/ui-surface/ui-surface-store';
import { cn } from '@/lib/cn';
import type { UiSurfaceTab } from '@/stores/right-workspace-store';
import { useThemeStore } from '@/stores/theme-store';

type RuntimeState = 'booting' | 'healthy' | 'failed' | 'timeout';

interface RegisteredChatPreviewEntry {
  leaseId: string;
  reference: ProductReference;
  sourceHash: string;
  preferredHeight: number;
  conversationId?: string;
}

const MAX_CHAT_PREVIEW_REGISTRY = 60;
const chatPreviewRegistry = new Map<string, RegisteredChatPreviewEntry>();
const autoOpenedSidepaneIds = new Set<string>();
let chatPreviewRegistryVersion = 0;
const chatPreviewRegistryListeners = new Set<() => void>();

function notifyChatPreviewRegistry(): void {
  chatPreviewRegistryVersion += 1;
  for (const listener of chatPreviewRegistryListeners) {
    listener();
  }
}

function subscribeChatPreviewRegistry(listener: () => void): () => void {
  chatPreviewRegistryListeners.add(listener);
  return () => {
    chatPreviewRegistryListeners.delete(listener);
  };
}

function getChatPreviewRegistryVersion(): number {
  return chatPreviewRegistryVersion;
}

function registerChatPreviewEntry(entry: RegisteredChatPreviewEntry): void {
  const existing = chatPreviewRegistry.get(entry.reference.id);
  const unchanged = existing
    && existing.leaseId === entry.leaseId
    && existing.sourceHash === entry.sourceHash
    && existing.preferredHeight === entry.preferredHeight
    && existing.conversationId === entry.conversationId
    && existing.reference.title === entry.reference.title
    && existing.reference.revision === entry.reference.revision;
  if (unchanged) return;
  chatPreviewRegistry.delete(entry.reference.id);
  chatPreviewRegistry.set(entry.reference.id, entry);
  while (chatPreviewRegistry.size > MAX_CHAT_PREVIEW_REGISTRY) {
    const oldest = chatPreviewRegistry.keys().next().value;
    if (oldest === undefined) break;
    chatPreviewRegistry.delete(oldest);
  }
  notifyChatPreviewRegistry();
}

export function InlineChatPreview({
  leaseId,
  reference,
  sourceHash,
  preferredHeight,
  language,
  conversationId,
  mode = 'inline',
}: {
  leaseId: string;
  reference: ProductReference;
  sourceHash: string;
  preferredHeight: number;
  language: 'en' | 'zh';
  conversationId?: string;
  mode?: 'inline' | 'sidepane';
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [runtimeState, setRuntimeState] = useState<RuntimeState>('booting');
  const [diagnostics, setDiagnostics] = useState<ChatPreviewDiagnostic[]>([]);
  const [action, setAction] = useState<'fix' | 'promote' | 'submit' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [hasLocalState, setHasLocalState] = useState(false);
  const latestStateRef = useRef<Record<string, unknown> | null>(null);
  const stateSaveTimerRef = useRef<number | null>(null);
  const lastExportAtRef = useRef(0);
  const activeDisplayMode = useUiSurfaceStore((s) => s.displayModes[reference.id] ?? 'inline');
  const isInlinePlaceholder = mode === 'inline' && activeDisplayMode === 'sidepane';
  const lease = useInlinePreviewLease(mode === 'sidepane' ? `sidepane:${leaseId}` : leaseId);
  const resolvedTheme = useThemeStore((s) => s.resolved);
  const colorScheme = useThemeStore((s) => s.colorScheme);
  const height = mode === 'sidepane' ? Math.max(460, Math.min(820, preferredHeight)) : Math.min(720, Math.max(240, preferredHeight));

  const { data: previewRecord, mutate: mutatePreviewRecord } = useSWR(
    ['chat-preview-record', reference.id],
    () => getChatPreview(reference.id),
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );
  const isFinalized = previewRecord?.status === 'done';

  useEffect(() => {
    if (previewRecord?.state) {
      latestStateRef.current = previewRecord.state;
      setHasLocalState(Object.keys(previewRecord.state).length > 0);
    }
  }, [previewRecord?.state]);

  useEffect(() => {
    registerChatPreviewEntry({ leaseId, reference, sourceHash, preferredHeight, conversationId });
  }, [leaseId, reference, sourceHash, preferredHeight, conversationId]);

  const handleOpenSidepane = useCallback(() => {
    setFullscreen(false);
    registerChatPreviewEntry({ leaseId, reference, sourceHash, preferredHeight, conversationId });
    dispatchHostEffect(
      {
        kind: 'set_display_mode',
        surfaceId: reference.id,
        mode: 'sidepane',
        title: reference.title,
        surfaceKind: 'chat_preview',
      },
      {
        conversationId,
        defaultSurfaceKind: 'chat_preview',
        defaultTitle: reference.title,
      },
    );
  }, [conversationId, leaseId, preferredHeight, reference, sourceHash]);

  const handleReturnInline = useCallback(() => {
    dispatchHostEffect(
      {
        kind: 'set_display_mode',
        surfaceId: reference.id,
        mode: 'inline',
        title: reference.title,
        surfaceKind: 'chat_preview',
      },
      {
        conversationId,
        defaultSurfaceKind: 'chat_preview',
        defaultTitle: reference.title,
      },
    );
  }, [conversationId, reference.id, reference.title]);

  useEffect(() => {
    if (mode !== 'inline' || isFinalized || !previewRecord?.openInSidepane) return;
    if (autoOpenedSidepaneIds.has(reference.id)) return;
    autoOpenedSidepaneIds.add(reference.id);
    handleOpenSidepane();
  }, [handleOpenSidepane, isFinalized, mode, previewRecord?.openInSidepane, reference.id]);

  const finalizePreview = useCallback(async (summary: string, data?: Record<string, unknown>) => {
    if (stateSaveTimerRef.current !== null) {
      window.clearTimeout(stateSaveTimerRef.current);
      stateSaveTimerRef.current = null;
    }
    setAction('submit');
    setActionError(null);
    try {
      const updated = await submitChatPreview(reference.id, {
        summary,
        data: data ?? latestStateRef.current ?? undefined,
      });
      await mutatePreviewRecord(updated, { revalidate: false });
      setFullscreen(false);
      if (mode === 'sidepane' || activeDisplayMode === 'sidepane') {
        handleReturnInline();
      }
      return updated;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setActionError(msg);
      throw error;
    } finally {
      setAction(null);
    }
  }, [activeDisplayMode, handleReturnInline, mode, mutatePreviewRecord, reference.id]);

  const channel = useMemo(() => crypto.randomUUID(), [reloadKey, sourceHash, resolvedTheme, colorScheme, fullscreen]);
  const revisionQuery = useSWR(
    !isFinalized && !isInlinePlaceholder && (mode === 'sidepane' || fullscreen || lease.active) ? ['chat-preview-revision', reference.id, sourceHash] : null,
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
    const maxHeight = mode === 'sidepane' ? 820 : 720;
    const detach = attachChatPreviewChannel(iframe, channel, (message) => {
      if (message.type === 'ready') setRuntimeState('healthy');
      if (message.type === 'resize' && !fullscreen) iframe.style.height = `${Math.min(maxHeight, Math.max(240, message.height))}px`;
      if (message.type === 'error') {
        setRuntimeState('failed');
        setDiagnostics(current => [...current, message.diagnostic].slice(-20));
      }
      if (message.type === 'bridge_req') {
        if (message.op === 'state.get') {
          sendChatPreviewBridgeResponse(iframe, channel, {
            requestId: message.requestId,
            ok: true,
            data: latestStateRef.current ?? {},
          });
        } else if (message.op === 'state.set') {
          latestStateRef.current = message.state;
          setHasLocalState(Object.keys(message.state).length > 0);
          if (stateSaveTimerRef.current !== null) {
            window.clearTimeout(stateSaveTimerRef.current);
          }
          stateSaveTimerRef.current = window.setTimeout(() => {
            stateSaveTimerRef.current = null;
            void saveChatPreviewState(reference.id, message.state)
              .then((updated) => mutatePreviewRecord(updated, { revalidate: false }))
              .catch(() => {
                // Keep local state ref intact if background save fails transiently.
              });
          }, 300);
          sendChatPreviewBridgeResponse(iframe, channel, {
            requestId: message.requestId,
            ok: true,
            data: { saved: true },
          });
        } else if (message.op === 'submit') {
          void finalizePreview(message.summary, message.data)
            .then((updated) => {
              sendChatPreviewBridgeResponse(iframe, channel, {
                requestId: message.requestId,
                ok: true,
                data: { status: updated.status },
              });
            })
            .catch((error) => {
              sendChatPreviewBridgeResponse(iframe, channel, {
                requestId: message.requestId,
                ok: false,
                error: error instanceof Error ? error.message : String(error),
              });
            });
        } else if (message.op === 'file.export') {
          const now = Date.now();
          if (now - lastExportAtRef.current < 1_000) {
            sendChatPreviewBridgeResponse(iframe, channel, {
              requestId: message.requestId,
              ok: false,
              error: 'Export rate limited; wait a moment before exporting again',
            });
            return;
          }
          lastExportAtRef.current = now;
          downloadChatPreviewFile(message.file);
          sendChatPreviewBridgeResponse(iframe, channel, {
            requestId: message.requestId,
            ok: true,
            data: { exported: true },
          });
        }
      }
    });
    return () => {
      window.clearTimeout(timeout);
      if (stateSaveTimerRef.current !== null) {
        window.clearTimeout(stateSaveTimerRef.current);
        stateSaveTimerRef.current = null;
      }
      detach();
    };
  }, [channel, finalizePreview, fullscreen, mode, mutatePreviewRecord, reference.id, srcDoc]);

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
      setFullscreen(false);
      if (conversationId) {
        dispatchFillChatComposer(guidance.prompt, undefined, undefined, { conversationId });
      } else {
        dispatchFillChatComposer(guidance.prompt);
      }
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
      setFullscreen(false);
      navigate(chatProductHref(`${location.pathname}${location.search}`, `/apps/${encodeURIComponent(app.id)}`));
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    } finally {
      setAction(null);
    }
  };

  const shell = cn(
    'content-block-action-scope w-full',
    mode === 'inline' ? 'mt-3 max-w-2xl' : '',
    inlineSurfaceShellClassName,
  );
  const loadingLabel = language === 'zh' ? '正在加载预览' : 'Loading preview';

  const handleManualFinalize = async () => {
    const state = latestStateRef.current;
    const summary = state && Object.keys(state).length > 0
      ? (language === 'zh'
        ? `已完成「${reference.title}」并保存当前结果。`
        : `Completed "${reference.title}" with the latest state.`)
      : (language === 'zh'
        ? `已验收收工「${reference.title}」。`
        : `Completed "${reference.title}".`);
    await finalizePreview(summary, state ?? undefined).catch(() => {});
  };

  const handleExportStateJson = () => {
    const data = previewRecord?.finalizedData ?? latestStateRef.current ?? previewRecord?.state;
    if (!data || Object.keys(data).length === 0) return;
    downloadChatPreviewFile({
      filename: `${reference.title.replace(/[^\w\u4e00-\u9fa5-]+/g, '_') || 'result'}.json`,
      mimeType: 'application/json',
      content: JSON.stringify(data, null, 2),
    });
  };
  const canExportState = hasLocalState || Boolean(previewRecord?.state && Object.keys(previewRecord.state).length > 0);

  if (isFinalized && previewRecord) {
    return (
      <section className={cn(shell, 'overflow-hidden')} data-inline-chat-preview={reference.id} data-chat-preview-status="done">
        <header className={cn(inlineSurfaceHeaderClassName, 'flex-wrap')}>
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <CheckCircle2 className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden />
            <div className="min-w-0 flex-1">
              <h3 className="truncate text-sm font-semibold tracking-tight text-fg">{reference.title}</h3>
              <p className="mt-0.5 text-xs text-fg-muted">
                {language === 'zh' ? '已验收收工 · 结果已同步至对话上下文' : 'Completed · Result synced to conversation context'}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {previewRecord.finalizedData ? (
              <Button
                variant="ghost"
                className="size-8 px-0 text-fg-subtle hover:text-fg"
                onClick={() => downloadChatPreviewFile({
                  filename: `${reference.title.replace(/[^\w\u4e00-\u9fa5-]+/g, '_') || 'result'}.json`,
                  mimeType: 'application/json',
                  content: JSON.stringify(previewRecord.finalizedData, null, 2),
                })}
                title={language === 'zh' ? '导出结构化数据 (JSON)' : 'Download structured data (JSON)'}
                aria-label={language === 'zh' ? '导出结构化数据 (JSON)' : 'Download structured data (JSON)'}
              >
                <Download className="size-4" aria-hidden />
              </Button>
            ) : null}
            <Button
              variant="ghost"
              className="size-8 px-0 text-fg-subtle hover:text-fg"
              disabled={action !== null}
              onClick={() => void saveAsApp()}
              title={language === 'zh' ? '保存为应用' : 'Save as app'}
              aria-label={language === 'zh' ? '保存为应用' : 'Save as app'}
            >
              <Save className="size-4" aria-hidden />
            </Button>
          </div>
        </header>
        {previewRecord.finalizedSummary ? (
          <div className="whitespace-pre-wrap border-t border-edge-subtle bg-surface-base/60 px-4 py-3 text-xs leading-relaxed text-fg">
            {previewRecord.finalizedSummary}
          </div>
        ) : null}
      </section>
    );
  }

  if (isInlinePlaceholder) {
    return (
      <section className={cn('mt-3 w-full max-w-2xl', inlineSurfacePlaceholderClassName)} data-inline-chat-preview={reference.id}>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-fg">{reference.title}</p>
          <p className="mt-0.5 text-xs text-fg-muted">
            {language === 'zh' ? '已在右侧工作区展开' : 'Open in side workspace'}
          </p>
        </div>
        <Button variant="secondary" className="h-8 shrink-0 gap-1.5 rounded-lg px-2.5 text-xs" onClick={handleReturnInline}>
          <ArrowDownLeft className="size-3.5" aria-hidden />
          {language === 'zh' ? '收回到对话流' : 'Return inline'}
        </Button>
      </section>
    );
  }

  if (mode === 'inline' && !lease.active) {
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
      <section
        ref={lease.containerRef}
        className={cn(
          'w-full rounded-2xl border border-danger/30 bg-danger-soft p-4 text-sm text-danger-fg',
          mode === 'inline' ? 'mt-3 max-w-2xl' : '',
        )}
        role="alert"
      >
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

  const renderIframeBody = (isFull: boolean) => (
    <div
      className={cn('relative bg-surface-panel', isFull && 'min-h-0 flex-1')}
      style={isFull ? undefined : { minHeight: height }}
      aria-busy={booting || undefined}
    >
      <iframe
        key={`${reloadKey}:${resolvedTheme}:${colorScheme}:${isFull ? 'full' : mode}`}
        ref={iframeRef}
        title={language === 'zh' ? `${reference.title} 交互预览` : `${reference.title} interactive preview`}
        srcDoc={srcDoc}
        sandbox="allow-scripts allow-forms"
        className={cn('block w-full border-0 bg-surface-panel', isFull && 'h-full', booting && 'invisible')}
        style={isFull ? undefined : { height }}
      />
      {booting && <GenerationPlaceholder kind="preview" className="pointer-events-none absolute inset-0 rounded-none" />}
    </div>
  );

  const renderErrorFooter = () => (
    <>
      {failed ? (
        <footer className="shrink-0 border-t border-danger/20 bg-danger-soft/60 px-4 py-3">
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
      {actionError ? <p className="shrink-0 border-t border-danger/20 px-4 py-2 text-xs text-danger-fg" role="alert">{actionError}</p> : null}
    </>
  );

  return (
    <>
      {fullscreen && mode === 'inline' ? (
        <section ref={lease.containerRef} className={cn('mt-3 w-full max-w-2xl', inlineSurfacePlaceholderClassName)} data-inline-chat-preview={reference.id}>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-fg">{reference.title}</p>
            <p className="mt-0.5 text-xs text-fg-muted">
              {language === 'zh' ? '已在全屏模式打开' : 'Open in fullscreen'}
            </p>
          </div>
          <Button variant="secondary" className="h-8 shrink-0 gap-1.5 rounded-lg px-2.5 text-xs" onClick={() => setFullscreen(false)}>
            <ArrowDownLeft className="size-3.5" aria-hidden />
            {language === 'zh' ? '收回到对话流' : 'Return inline'}
          </Button>
        </section>
      ) : (
        <section ref={lease.containerRef} className={shell} data-inline-chat-preview={reference.id}>
          <header className={cn(inlineSurfaceHeaderClassName, 'flex-wrap')}>
            <div className="min-w-0 flex-1">
              <h3 className="truncate text-sm font-semibold tracking-tight text-fg">{reference.title}</h3>
              <p className={cn('mt-0.5 text-xs', failed ? 'text-danger-fg' : 'text-fg-muted')} aria-live="polite">{status}</p>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <Button
                variant="secondary"
                className="h-8 gap-1.5 rounded-lg px-2.5 text-xs"
                disabled={action !== null}
                onClick={() => void handleManualFinalize()}
                aria-busy={action === 'submit'}
                title={language === 'zh' ? '验收结果并收起临时工坊' : 'Complete and close micro-app'}
              >
                <CheckCircle2 className="size-3.5" aria-hidden />
                {action === 'submit'
                  ? (language === 'zh' ? '收工中…' : 'Completing…')
                  : (language === 'zh' ? '验收收工' : 'Complete')}
              </Button>
              <Button variant="ghost" className="content-block-action size-8 px-0 text-fg-subtle hover:text-fg" onClick={retry}
                data-action-visible={failed} title={language === 'zh' ? '重新加载预览' : 'Reload preview'}
                aria-label={language === 'zh' ? '重新加载预览' : 'Reload preview'}>
                <RefreshCw className="size-4" aria-hidden />
              </Button>
              {canExportState ? (
                <Button
                  variant="ghost"
                  className="size-8 px-0 text-fg-subtle hover:text-fg"
                  onClick={handleExportStateJson}
                  title={language === 'zh' ? '导出结构化数据 (JSON)' : 'Download structured data (JSON)'}
                  aria-label={language === 'zh' ? '导出结构化数据 (JSON)' : 'Download structured data (JSON)'}
                >
                  <Download className="size-4" aria-hidden />
                </Button>
              ) : null}
              <Button variant="ghost" className="content-block-action size-8 px-0 text-fg-subtle hover:text-fg" disabled={action !== null} onClick={() => void saveAsApp()}
                aria-busy={action === 'promote'} title={action === 'promote' ? (language === 'zh' ? '保存中…' : 'Saving…') : (language === 'zh' ? '保存为应用' : 'Save as app')}
                aria-label={action === 'promote' ? (language === 'zh' ? '保存中…' : 'Saving…') : (language === 'zh' ? '保存为应用' : 'Save as app')}>
                <Save className={cn('size-4', action === 'promote' && 'motion-safe:animate-pulse')} aria-hidden />
              </Button>
              <Button
                variant="ghost"
                className="size-8 px-0 text-fg-subtle hover:text-fg"
                onClick={() => setFullscreen(true)}
                title={language === 'zh' ? '全屏预览' : 'Fullscreen preview'}
                aria-label={language === 'zh' ? '全屏预览' : 'Fullscreen preview'}
              >
                <Maximize2 className="size-4" aria-hidden />
              </Button>
              {mode === 'inline' ? (
                <Button
                  variant="ghost"
                  className="hidden size-8 px-0 text-fg-subtle hover:text-fg sm:inline-flex"
                  onClick={handleOpenSidepane}
                  title={language === 'zh' ? '在侧边工作区打开' : 'Open in side workspace'}
                  aria-label={language === 'zh' ? '在侧边工作区打开' : 'Open in side workspace'}
                >
                  <PanelRightOpen className="size-4" aria-hidden />
                </Button>
              ) : null}
            </div>
          </header>
          {!fullscreen ? renderIframeBody(false) : null}
          {!fullscreen ? renderErrorFooter() : null}
        </section>
      )}

      <Dialog.Root open={fullscreen} onOpenChange={setFullscreen}>
        <Dialog.Portal>
          <Dialog.Overlay
            className={cn('xopc-dialog-overlay fixed inset-0 bg-scrim', SETTINGS_SHELL_OVERLAY_Z)}
          />
          <Dialog.Content
            data-inline-chat-preview-fullscreen={reference.id}
            className={cn(
              'xopc-dialog-content fixed inset-0 flex h-[100dvh] w-screen flex-col overflow-hidden bg-surface-overlay outline-none',
              'sm:inset-auto sm:left-1/2 sm:top-1/2 sm:h-[94vh] sm:w-[96vw] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl sm:border sm:border-edge sm:shadow-popover',
              SETTINGS_SHELL_CONTENT_Z,
            )}
          >
            <Dialog.Title className="sr-only">{reference.title}</Dialog.Title>
            <Dialog.Description className="sr-only">
              {language === 'zh' ? '对话交互预览全屏模式' : 'Fullscreen interactive chat preview'}
            </Dialog.Description>
            {/* Mobile fullscreen top bar */}
            <header className="flex shrink-0 items-center justify-between gap-2 border-b border-edge-subtle bg-surface-panel px-2 py-2 pt-[calc(0.5rem+env(safe-area-inset-top))] sm:hidden">
              <Button
                variant="ghost"
                className="size-10 shrink-0 px-0 text-fg-subtle hover:text-fg"
                onClick={() => setFullscreen(false)}
                title={language === 'zh' ? '退出全屏' : 'Exit fullscreen'}
                aria-label={language === 'zh' ? '退出全屏' : 'Exit fullscreen'}
              >
                <X className="size-5" aria-hidden />
              </Button>
              <div className="min-w-0 flex-1 text-center">
                <h2 className="truncate text-sm font-semibold text-fg">
                  {reference.title}
                </h2>
                <p className={cn('text-xs', failed ? 'text-danger-fg' : 'text-fg-muted')}>{status}</p>
              </div>
              <div className="flex shrink-0 items-center gap-0.5">
                {canExportState ? (
                  <Button
                    variant="ghost"
                    className="size-10 px-0 text-fg-subtle hover:text-fg"
                    onClick={handleExportStateJson}
                    title={language === 'zh' ? '导出结构化数据 (JSON)' : 'Download structured data (JSON)'}
                    aria-label={language === 'zh' ? '导出结构化数据 (JSON)' : 'Download structured data (JSON)'}
                  >
                    <Download className="size-4" aria-hidden />
                  </Button>
                ) : null}
                <Button
                  variant="ghost"
                  className="size-10 px-0 text-fg-subtle hover:text-fg"
                  onClick={retry}
                  title={language === 'zh' ? '重新加载预览' : 'Reload preview'}
                  aria-label={language === 'zh' ? '重新加载预览' : 'Reload preview'}
                >
                  <RefreshCw className="size-4" aria-hidden />
                </Button>
              </div>
            </header>

            {/* Desktop fullscreen top bar */}
            <header className="hidden shrink-0 items-center justify-between gap-3 border-b border-edge-subtle bg-surface-panel px-4 py-2.5 sm:flex">
              <div className="flex min-w-0 flex-1 items-center gap-2.5">
                <h2 className="truncate text-sm font-semibold tracking-tight text-fg">
                  {reference.title}
                </h2>
                <span className={cn(
                  'shrink-0 rounded-full px-2 py-0.5 text-xs font-medium',
                  failed ? 'bg-danger-soft text-danger-fg' : 'bg-surface-muted text-fg-muted',
                )}>
                  {status}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  variant="secondary"
                  className="h-8 gap-1.5 rounded-lg px-2.5 text-xs"
                  disabled={action !== null}
                  onClick={() => void handleManualFinalize()}
                  aria-busy={action === 'submit'}
                >
                  <CheckCircle2 className="size-3.5" aria-hidden />
                  {action === 'submit'
                    ? (language === 'zh' ? '收工中…' : 'Completing…')
                    : (language === 'zh' ? '验收收工' : 'Complete')}
                </Button>
                <Button variant="ghost" className="size-8 px-0 text-fg-subtle hover:text-fg" onClick={retry}
                  title={language === 'zh' ? '重新加载预览' : 'Reload preview'}
                  aria-label={language === 'zh' ? '重新加载预览' : 'Reload preview'}>
                  <RefreshCw className="size-4" aria-hidden />
                </Button>
                {canExportState ? (
                  <Button
                    variant="ghost"
                    className="size-8 px-0 text-fg-subtle hover:text-fg"
                    onClick={handleExportStateJson}
                    title={language === 'zh' ? '导出结构化数据 (JSON)' : 'Download structured data (JSON)'}
                    aria-label={language === 'zh' ? '导出结构化数据 (JSON)' : 'Download structured data (JSON)'}
                  >
                    <Download className="size-4" aria-hidden />
                  </Button>
                ) : null}
                <Button variant="ghost" className="size-8 px-0 text-fg-subtle hover:text-fg" disabled={action !== null} onClick={() => void saveAsApp()}
                  aria-busy={action === 'promote'} title={language === 'zh' ? '保存为应用' : 'Save as app'}
                  aria-label={language === 'zh' ? '保存为应用' : 'Save as app'}>
                  <Save className={cn('size-4', action === 'promote' && 'motion-safe:animate-pulse')} aria-hidden />
                </Button>
                {mode === 'inline' ? (
                  <Button
                    variant="ghost"
                    className="size-8 px-0 text-fg-subtle hover:text-fg"
                    onClick={handleOpenSidepane}
                    title={language === 'zh' ? '在侧边工作区打开' : 'Open in side workspace'}
                    aria-label={language === 'zh' ? '在侧边工作区打开' : 'Open in side workspace'}
                  >
                    <PanelRightOpen className="size-4" aria-hidden />
                  </Button>
                ) : null}
                <Button
                  variant="ghost"
                  className="size-8 px-0 text-fg-subtle hover:text-fg"
                  onClick={() => setFullscreen(false)}
                  title={language === 'zh' ? '退出全屏' : 'Exit fullscreen'}
                  aria-label={language === 'zh' ? '退出全屏' : 'Exit fullscreen'}
                >
                  <Minimize2 className="size-4" aria-hidden />
                </Button>
              </div>
            </header>

            {fullscreen ? renderIframeBody(true) : null}
            {fullscreen ? renderErrorFooter() : null}

            {/* Mobile fullscreen bottom action bar */}
            <footer className="flex shrink-0 items-center gap-2 border-t border-edge-subtle bg-surface-panel px-3 py-2.5 pb-[calc(0.625rem+env(safe-area-inset-bottom))] sm:hidden">
              <Button
                variant="secondary"
                className="min-h-11 flex-1 gap-1.5 rounded-xl text-xs"
                disabled={action !== null}
                onClick={() => void saveAsApp()}
                aria-busy={action === 'promote'}
              >
                <Save className="size-4" aria-hidden />
                {action === 'promote'
                  ? (language === 'zh' ? '保存中…' : 'Saving…')
                  : (language === 'zh' ? '保存为应用' : 'Save as app')}
              </Button>
              <Button
                variant="primary"
                className="min-h-11 flex-1 gap-1.5 rounded-xl text-xs"
                disabled={action !== null}
                onClick={() => void handleManualFinalize()}
                aria-busy={action === 'submit'}
              >
                <CheckCircle2 className="size-4" aria-hidden />
                {action === 'submit'
                  ? (language === 'zh' ? '收工中…' : 'Completing…')
                  : (language === 'zh' ? '验收收工' : 'Complete')}
              </Button>
            </footer>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}

function ChatPreviewSidepaneSurface({ tab, zh }: { tab: UiSurfaceTab; zh: boolean }) {
  useSyncExternalStore(subscribeChatPreviewRegistry, getChatPreviewRegistryVersion, getChatPreviewRegistryVersion);
  const entry = chatPreviewRegistry.get(tab.surfaceId);
  if (!entry) {
    return (
      <div className="rounded-xl border border-edge bg-surface-panel p-4 text-sm text-fg-muted">
        {zh ? '当前预览已失效，请回到对话流重新打开。' : 'Preview session expired. Reopen it from the chat stream.'}
      </div>
    );
  }
  return (
    <InlineChatPreview
      leaseId={entry.leaseId}
      reference={entry.reference}
      sourceHash={entry.sourceHash}
      preferredHeight={entry.preferredHeight}
      conversationId={entry.conversationId ?? tab.conversationId}
      language={zh ? 'zh' : 'en'}
      mode="sidepane"
    />
  );
}

export function ensureChatPreviewSidepaneRendererRegistered(): () => void {
  return registerUiSurfaceSidepaneRenderer('chat_preview', ({ tab, zh }) => (
    <ChatPreviewSidepaneSurface tab={tab} zh={zh} />
  ));
}

ensureChatPreviewSidepaneRendererRegistered();
