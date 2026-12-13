import * as Dialog from '@radix-ui/react-dialog';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Info,
  PanelRightOpen,
  ShieldAlert,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/cn';
import { SETTINGS_SHELL_CONTENT_Z, SETTINGS_SHELL_OVERLAY_Z } from '@/lib/settings-shell-dialog-layer';
import { showActivity } from '@/stores/activity-store';
import { useLocaleStore } from '@/stores/locale-store';
import { useRightWorkspaceStore, type UiSurfaceTab } from '@/stores/right-workspace-store';

import { promoteToSpace } from '@/features/local-apps/api';
import {
  dispatchHostEffect,
  UI_SURFACE_PERMISSION_REVIEW_EVENT,
  UI_SURFACE_PROMOTE_TO_SPACE_EVENT,
  UI_SURFACE_TOAST_EVENT,
} from './host-effects';
import {
  getUiSurfaceSidepaneRenderer,
  useUiSurfaceStore,
  type ModalSurfaceState,
} from './ui-surface-store';

type ToastLevel = 'info' | 'success' | 'warning' | 'error';

interface UiSurfaceToastEntry {
  id: string;
  level: ToastLevel;
  title: string;
  message?: string;
}

interface PermissionReviewPrompt {
  requestId?: string;
}

const VALID_TOAST_LEVELS = new Set<ToastLevel>(['info', 'success', 'warning', 'error']);
const MAX_VISIBLE_TOASTS = 3;
const TOAST_AUTO_DISMISS_MS = 5_000;

function parseToastDetail(raw: unknown): Omit<UiSurfaceToastEntry, 'id'> | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as { level?: unknown; title?: unknown; message?: unknown };
  const title = typeof candidate.title === 'string' ? candidate.title.trim() : '';
  if (!title) return null;
  const level: ToastLevel =
    typeof candidate.level === 'string' && VALID_TOAST_LEVELS.has(candidate.level as ToastLevel)
      ? (candidate.level as ToastLevel)
      : 'info';
  const message =
    typeof candidate.message === 'string' && candidate.message.trim()
      ? candidate.message.trim()
      : undefined;
  return { level, title, message };
}

interface PromoteToSpaceEventDetail {
  surfaceId: string;
  suggestedTitle?: string;
  conversationId?: string;
}

function parsePromoteToSpaceDetail(raw: unknown): PromoteToSpaceEventDetail | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as {
    surfaceId?: unknown;
    suggestedTitle?: unknown;
    conversationId?: unknown;
  };
  const surfaceId = typeof candidate.surfaceId === 'string' ? candidate.surfaceId.trim() : '';
  if (!surfaceId) return null;
  const suggestedTitle =
    typeof candidate.suggestedTitle === 'string' && candidate.suggestedTitle.trim()
      ? candidate.suggestedTitle.trim()
      : undefined;
  const conversationId =
    typeof candidate.conversationId === 'string' && candidate.conversationId.trim()
      ? candidate.conversationId.trim()
      : undefined;
  return { surfaceId, suggestedTitle, conversationId };
}

function parsePermissionDetail(raw: unknown): PermissionReviewPrompt {
  if (!raw || typeof raw !== 'object') return {};
  const candidate = raw as { requestId?: unknown };
  const requestId =
    typeof candidate.requestId === 'string' && candidate.requestId.trim()
      ? candidate.requestId.trim()
      : undefined;
  return requestId ? { requestId } : {};
}

function ToastIcon({ level }: { level: ToastLevel }) {
  switch (level) {
    case 'success':
      return <CheckCircle2 className="size-4 shrink-0 text-success-fg" aria-hidden />;
    case 'warning':
      return <AlertTriangle className="size-4 shrink-0 text-warning-fg" aria-hidden />;
    case 'error':
      return <AlertCircle className="size-4 shrink-0 text-danger-fg" aria-hidden />;
    case 'info':
      return <Info className="size-4 shrink-0 text-accent-fg" aria-hidden />;
  }
}

function UiSurfaceModalDialog({
  modalSurface,
  zh,
  onClose,
}: {
  modalSurface: ModalSurfaceState;
  zh: boolean;
  onClose: () => void;
}) {
  // Subscribe to renderer registrations so lazily loaded surface chunks render immediately.
  useUiSurfaceStore((s) => s.sidepaneRendererVersion);
  const workspaceScope = useRightWorkspaceStore((s) => s.scope);
  const renderer = getUiSurfaceSidepaneRenderer(modalSurface.surfaceKind);

  useEffect(() => {
    if (renderer) return;
    let cancelled = false;

    if (modalSurface.surfaceKind === 'a2ui_surface') {
      void import('@/features/chat/a2ui/a2ui-surface-panel')
        .then((mod) => {
          if (!cancelled) {
            mod.ensureA2uiSidepaneRendererRegistered();
          }
        })
        .catch(() => {
          // Leave fallback skeleton intact if lazy chunk fails.
        });
    } else if (modalSurface.surfaceKind === 'mcp_app') {
      void import('@/features/chat/mcp-apps/inline-mcp-app')
        .then((mod) => {
          if (!cancelled) {
            mod.ensureMcpAppSidepaneRendererRegistered();
          }
        })
        .catch(() => {
          // Leave fallback skeleton intact if lazy chunk fails.
        });
    }

    return () => {
      cancelled = true;
    };
  }, [modalSurface.surfaceKind, renderer]);

  const handleOpenSidepane = () => {
    dispatchHostEffect(
      {
        kind: 'set_display_mode',
        surfaceId: modalSurface.surfaceId,
        mode: 'sidepane',
        surfaceKind: modalSurface.surfaceKind,
        title: modalSurface.title,
      },
      {
        scope: modalSurface.conversationId ?? workspaceScope,
        conversationId: modalSurface.conversationId,
      },
    );
  };

  const tab: UiSurfaceTab = {
    id: `ui-surface:${modalSurface.surfaceId}`,
    kind: 'ui-surface',
    surfaceId: modalSurface.surfaceId,
    surfaceKind: modalSurface.surfaceKind,
    title: modalSurface.title,
    conversationId: modalSurface.conversationId,
    visitedAt: 0,
  };

  const isLazyLoadableKind =
    modalSurface.surfaceKind === 'a2ui_surface' || modalSurface.surfaceKind === 'mcp_app';

  return (
    <Dialog.Root
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay
          className={cn('xopc-dialog-overlay fixed inset-0 bg-scrim', SETTINGS_SHELL_OVERLAY_Z)}
        />
        <Dialog.Content
          data-ui-surface-modal={modalSurface.surfaceId}
          className={cn(
            'xopc-dialog-content fixed left-1/2 top-1/2 flex h-[min(85vh,46rem)] w-[min(100%-2rem,52rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-edge bg-surface-overlay shadow-popover outline-none',
            SETTINGS_SHELL_CONTENT_Z,
          )}
        >
          <header className="flex shrink-0 items-center justify-between gap-3 border-b border-edge-subtle px-5 py-3.5">
            <div className="min-w-0 flex-1">
              <Dialog.Title className="truncate text-sm font-semibold text-fg" title={modalSurface.title}>
                {modalSurface.title}
              </Dialog.Title>
              <Dialog.Description className="sr-only">
                {zh ? '交互式界面面板弹窗' : 'Interactive UI surface modal dialog'}
              </Dialog.Description>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                className="size-8 px-0"
                onClick={handleOpenSidepane}
                title={zh ? '在侧边工作区打开' : 'Open in side workspace'}
                aria-label={zh ? '在侧边工作区打开' : 'Open in side workspace'}
              >
                <PanelRightOpen className="size-4" aria-hidden />
              </Button>
              <Button
                type="button"
                variant="ghost"
                className="size-8 px-0"
                onClick={onClose}
                title={zh ? '关闭弹窗' : 'Close dialog'}
                aria-label={zh ? '关闭弹窗' : 'Close dialog'}
              >
                <X className="size-4" aria-hidden />
              </Button>
            </div>
          </header>

          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-surface-base p-4">
            {renderer ? (
              renderer({
                tab,
                zh,
                onReturnInline: onClose,
                onClose,
              })
            ) : isLazyLoadableKind ? (
              <div
                aria-busy="true"
                className="flex flex-col gap-3 rounded-xl border border-edge bg-surface-panel p-4"
              >
                <Skeleton className="h-4 w-1/3" />
                <Skeleton className="h-28 w-full" />
                <Skeleton className="h-14 w-2/3" />
              </div>
            ) : (
              <div className="rounded-xl border border-edge bg-surface-panel p-4 text-sm text-fg-muted">
                {zh ? '该交互面板暂不可用。' : 'This interactive panel is currently unavailable.'}
              </div>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/**
 * Global AppShell layer for Rich UI host effects:
 * - renders `modal` surfaces opened via `useUiSurfaceStore`
 * - handles `toast` host effects (both Activity Center and floating notifications)
 * - handles `open_permission_review` host effects with a dedicated confirmation dialog
 */
export function UiSurfaceHostEffectsLayer() {
  const language = useLocaleStore((s) => s.language);
  const zh = language === 'zh';
  const navigate = useNavigate();

  const modalSurface = useUiSurfaceStore((s) => s.modalSurface);
  const closeModalSurface = useUiSurfaceStore((s) => s.closeModalSurface);

  const [toasts, setToasts] = useState<UiSurfaceToastEntry[]>([]);
  const [permissionReview, setPermissionReview] = useState<PermissionReviewPrompt | null>(null);
  const toastTimersRef = useRef<Map<string, number>>(new Map());
  const toastCounterRef = useRef(0);
  const promotingSurfaceIdsRef = useRef<Set<string>>(new Set());

  const dismissToast = useCallback((id: string) => {
    const timer = toastTimersRef.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      toastTimersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  useEffect(() => {
    const timers = toastTimersRef.current;

    const handleToastEvent = (event: Event) => {
      const parsed = parseToastDetail((event as CustomEvent<unknown>).detail);
      if (!parsed) return;

      showActivity({
        tone: parsed.level,
        title: parsed.title,
        message: parsed.message,
        source: 'Rich UI',
      });

      toastCounterRef.current += 1;
      const id = `ui-surface-toast-${Date.now().toString(36)}-${toastCounterRef.current}`;

      setToasts((prev) => {
        const next = [...prev, { id, ...parsed }];
        if (next.length > MAX_VISIBLE_TOASTS) {
          const evicted = next.slice(0, next.length - MAX_VISIBLE_TOASTS);
          for (const item of evicted) {
            const existingTimer = timers.get(item.id);
            if (existingTimer !== undefined) {
              window.clearTimeout(existingTimer);
              timers.delete(item.id);
            }
          }
          return next.slice(-MAX_VISIBLE_TOASTS);
        }
        return next;
      });

      const timer = window.setTimeout(() => {
        timers.delete(id);
        setToasts((prev) => prev.filter((item) => item.id !== id));
      }, TOAST_AUTO_DISMISS_MS);
      timers.set(id, timer);
    };

    const handlePermissionEvent = (event: Event) => {
      const detail = parsePermissionDetail((event as CustomEvent<unknown>).detail);
      setPermissionReview(detail);
    };

    const handlePromoteToSpaceEvent = (event: Event) => {
      const detail = parsePromoteToSpaceDetail((event as CustomEvent<unknown>).detail);
      if (!detail) return;
      if (promotingSurfaceIdsRef.current.has(detail.surfaceId)) return;
      promotingSurfaceIdsRef.current.add(detail.surfaceId);

      const snapshot = useUiSurfaceStore.getState().surfaceSnapshots[detail.surfaceId];
      const title = detail.suggestedTitle ?? snapshot?.title;
      const conversationId = detail.conversationId ?? 'default';

      showActivity({
        tone: 'info',
        title: zh ? '正在升格为常驻 Space…' : 'Promoting to a Living Space…',
        message: title,
        source: 'Space',
      });

      void promoteToSpace({
        sourceKind: 'ui_surface',
        ...(title ? { title } : {}),
        payload: {
          kind: 'ui_surface',
          conversationId,
          surfaceId: detail.surfaceId,
          ...(title ? { title } : {}),
        },
        autoPinDesktop: true,
        preferStoreMatch: true,
      })
        .then((promoted) => {
          showActivity({
            tone: 'success',
            title: zh ? `已升格为 Space：${promoted.name}` : `Promoted to Space: ${promoted.name}`,
            message: zh
              ? `已导入 ${promoted.seededRecordCount} 条记录`
              : `Seeded ${promoted.seededRecordCount} record(s)`,
            source: 'Space',
          });
          navigate(promoted.openRoute);
        })
        .catch((cause) => {
          showActivity({
            tone: 'error',
            title: zh ? '升格 Space 失败' : 'Failed to promote to Space',
            message: cause instanceof Error ? cause.message : String(cause),
            source: 'Space',
          });
        })
        .finally(() => {
          promotingSurfaceIdsRef.current.delete(detail.surfaceId);
        });
    };

    window.addEventListener(UI_SURFACE_TOAST_EVENT, handleToastEvent);
    window.addEventListener(UI_SURFACE_PERMISSION_REVIEW_EVENT, handlePermissionEvent);
    window.addEventListener(UI_SURFACE_PROMOTE_TO_SPACE_EVENT, handlePromoteToSpaceEvent);

    return () => {
      window.removeEventListener(UI_SURFACE_TOAST_EVENT, handleToastEvent);
      window.removeEventListener(UI_SURFACE_PERMISSION_REVIEW_EVENT, handlePermissionEvent);
      window.removeEventListener(UI_SURFACE_PROMOTE_TO_SPACE_EVENT, handlePromoteToSpaceEvent);
      for (const timer of timers.values()) {
        window.clearTimeout(timer);
      }
      timers.clear();
    };
  }, [navigate, zh]);

  const handleCloseModal = useCallback(() => {
    if (modalSurface) {
      closeModalSurface(modalSurface.surfaceId);
    }
  }, [closeModalSurface, modalSurface]);

  const handleOpenCapabilities = useCallback(() => {
    setPermissionReview(null);
    navigate('/capabilities');
  }, [navigate]);

  return (
    <>
      {modalSurface ? (
        <UiSurfaceModalDialog
          modalSurface={modalSurface}
          zh={zh}
          onClose={handleCloseModal}
        />
      ) : null}

      {permissionReview ? (
        <Dialog.Root
          open
          onOpenChange={(next) => {
            if (!next) setPermissionReview(null);
          }}
        >
          <Dialog.Portal>
            <Dialog.Overlay
              className={cn('xopc-dialog-overlay fixed inset-0 bg-scrim', SETTINGS_SHELL_OVERLAY_Z)}
            />
            <Dialog.Content
              data-ui-surface-permission-dialog=""
              className={cn(
                'xopc-dialog-content fixed left-1/2 top-1/2 flex max-h-[min(70vh,28rem)] w-[min(100%-2rem,30rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-edge bg-surface-overlay shadow-popover outline-none',
                SETTINGS_SHELL_CONTENT_Z,
              )}
            >
              <header className="flex shrink-0 items-center justify-between gap-3 border-b border-edge-subtle px-5 py-4">
                <div className="flex min-w-0 items-center gap-2.5">
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-warning-soft text-warning-fg" aria-hidden>
                    <ShieldAlert className="size-4" />
                  </span>
                  <Dialog.Title className="truncate text-base font-semibold text-fg">
                    {zh ? '需要权限确认' : 'Approval required'}
                  </Dialog.Title>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  className="size-8 shrink-0 px-0"
                  onClick={() => setPermissionReview(null)}
                  aria-label={zh ? '关闭' : 'Close'}
                >
                  <X className="size-4" aria-hidden />
                </Button>
              </header>

              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4">
                <Dialog.Description className="text-sm leading-6 text-fg-muted">
                  {zh
                    ? '该交互面板请求执行写入或敏感操作，已由安全策略拦截。请在能力与权限中心审查相关连接器与工具授权。'
                    : 'This interactive surface requested a write or privileged action that was paused by security policy. Review tool and connector permissions in Capabilities.'}
                </Dialog.Description>
                {permissionReview.requestId ? (
                  <p className="mt-3 rounded-lg border border-edge bg-surface-inset px-3 py-2 font-mono text-xs text-fg-muted">
                    {zh ? '请求编号' : 'Request ID'}: {permissionReview.requestId}
                  </p>
                ) : null}
              </div>

              <footer className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-edge-subtle px-5 py-3.5">
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => setPermissionReview(null)}
                >
                  {zh ? '知道了' : 'Dismiss'}
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  onClick={handleOpenCapabilities}
                >
                  {zh ? '前往能力中心' : 'Review capabilities'}
                </Button>
              </footer>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      ) : null}

      {toasts.length > 0 ? (
        <div
          data-ui-surface-toast-stack=""
          aria-live="polite"
          className="pointer-events-none fixed bottom-5 right-5 z-[60] flex w-[min(100%-2rem,24rem)] flex-col gap-2"
        >
          {toasts.map((toast) => (
            <div
              key={toast.id}
              role={toast.level === 'error' ? 'alert' : 'status'}
              data-ui-surface-toast={toast.level}
              className="pointer-events-auto flex items-start gap-3 rounded-xl border border-edge bg-surface-overlay/95 px-4 py-3 text-fg shadow-elevated backdrop-blur-md"
            >
              <span className="mt-0.5">
                <ToastIcon level={toast.level} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium leading-5 text-fg">{toast.title}</p>
                {toast.message ? (
                  <p className="mt-0.5 text-xs leading-5 text-fg-muted">{toast.message}</p>
                ) : null}
              </div>
              <button
                type="button"
                aria-label={zh ? '关闭提示' : 'Dismiss notification'}
                onClick={() => dismissToast(toast.id)}
                className="inline-flex size-6 shrink-0 items-center justify-center rounded-lg text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
              >
                <X className="size-3.5" aria-hidden />
              </button>
            </div>
          ))}
        </div>
      ) : null}
    </>
  );
}
