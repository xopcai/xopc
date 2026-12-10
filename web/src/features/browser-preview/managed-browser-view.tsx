import { ArrowLeft, ArrowRight, Info, Lock, Maximize2, RotateCw, ShieldAlert } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { apiFetch } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { useLocaleStore } from '@/stores/locale-store';

import { useManagedBrowserControl } from './managed-browser-control';
import { useManagedBrowserMedia } from './use-managed-browser-media';

const ALLOWED_SPECIAL_KEYS = new Set([
  'Enter', 'Backspace', 'Tab', 'Escape', 'Delete', 'Home', 'End',
  'PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
]);

function normalizedCoords(el: HTMLImageElement | HTMLVideoElement, clientX: number, clientY: number): { x: number; y: number } | null {
  const rect = el.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const naturalW = el instanceof HTMLVideoElement ? (el.videoWidth || 1280) : (el.naturalWidth || 1280);
  const naturalH = el instanceof HTMLVideoElement ? (el.videoHeight || 720) : (el.naturalHeight || 720);
  const boxRatio = rect.width / rect.height;
  const contentRatio = naturalW / naturalH;
  let drawW = rect.width;
  let drawH = rect.height;
  let offsetX = 0;
  let offsetY = 0;
  if (contentRatio > boxRatio) {
    drawH = rect.width / contentRatio;
    offsetY = (rect.height - drawH) / 2;
  } else {
    drawW = rect.height * contentRatio;
    offsetX = (rect.width - drawW) / 2;
  }
  const relX = (clientX - rect.left - offsetX) / drawW;
  const relY = (clientY - rect.top - offsetY) / drawH;
  if (relX < 0 || relX > 1 || relY < 0 || relY > 1) return null;
  return { x: Math.min(1, Math.max(0, relX)), y: Math.min(1, Math.max(0, relY)) };
}

export function ManagedBrowserView({ conversationId }: { conversationId: string }) {
  const control = useManagedBrowserControl(conversationId, `browser-preview:${conversationId}`);
  return <ManagedBrowserSurface conversationId={conversationId} control={control} />;
}

export function ManagedBrowserSurface({ conversationId, control, embedded = false }: {
  conversationId: string;
  control: ReturnType<typeof useManagedBrowserControl>;
  embedded?: boolean;
}) {
  const zh = useLocaleStore(state => state.language === 'zh');
  const { status, statusRef, clientId, refresh, release, changeControl, stopTask, busy, error } = control;
  const liveSessionId = status?.available ? status.browserSessionId : undefined;
  const stageRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const seqRef = useRef(0);
  const draggingRef = useRef(false);
  const lastEpoch = useRef(0);
  const [frameUrl, setFrameUrl] = useState('');
  const [framePrivacyPaused, setPrivacyPaused] = useState(false);
  const media = useManagedBrowserMedia(conversationId, clientId, status?.webrtcAvailable ? liveSessionId : undefined);
  const showVideo = media.playing;
  const privacyPaused = media.privacy || (!showVideo && framePrivacyPaused) || status?.privacyPaused === true;
  const [frameEnded, setEnded] = useState(false);
  const ended = frameEnded || status?.status === 'ended';
  const [textDraft, setTextDraft] = useState('');

  const sendInput = useCallback(async (event: Record<string, unknown>) => {
    const current = statusRef.current;
    if (!current?.ownControl) return;
    const epoch = current.controlEpoch;
    if (lastEpoch.current !== epoch) {
      lastEpoch.current = epoch;
      seqRef.current = 0;
    }
    const sequence = ++seqRef.current;
    if (media.sendInput(epoch, sequence, event)) return;
    try {
      const res = await apiFetch(apiUrl(`/api/browser/managed/${encodeURIComponent(conversationId)}/input`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId, epoch, seq: sequence, event }),
      });
      if (res.status === 409) await refresh();
    } catch {
      /* Next heartbeat/status poll reconciles control state. */
    }
  }, [clientId, conversationId, media.sendInput, refresh, statusRef]);

  // Immediate-wakeup frame long-poll
  useEffect(() => {
    if (!liveSessionId || showVideo) return;
    const controller = new AbortController();
    let currentUrl = '';
    let after = 0;

    const clearFrame = () => {
      if (currentUrl) URL.revokeObjectURL(currentUrl);
      currentUrl = '';
      setFrameUrl('');
    };

    void (async () => {
      while (!controller.signal.aborted) {
        try {
          const res = await apiFetch(
            apiUrl(`/api/browser/managed/${encodeURIComponent(conversationId)}/frame?after=${after}&clientId=${encodeURIComponent(clientId)}&browserSessionId=${encodeURIComponent(liveSessionId)}`),
            { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(4000)]) },
          );
          if (controller.signal.aborted) break;
          if (res.status === 200) {
            const blob = await res.blob();
            if (controller.signal.aborted) break;
            const nextSeq = Number(res.headers.get('X-Xopc-Preview-Frame')) || after;
            after = nextSeq;
            const nextUrl = URL.createObjectURL(blob);
            if (currentUrl) URL.revokeObjectURL(currentUrl);
            currentUrl = nextUrl;
            setFrameUrl(nextUrl);
            setPrivacyPaused(false);
            setEnded(false);
          } else if (res.status === 423) {
            clearFrame();
            setPrivacyPaused(true);
            await new Promise(resolve => setTimeout(resolve, 800));
          } else if (res.status === 404 || res.status === 403) {
            clearFrame();
            setEnded(true);
            break;
          }
          // 204 loops immediately for the next frame
        } catch {
          if (controller.signal.aborted) break;
          await new Promise(resolve => setTimeout(resolve, 600));
        }
      }
    })();

    return () => {
      controller.abort();
      clearFrame();
    };
  }, [clientId, conversationId, liveSessionId, showVideo]);

  useEffect(() => {
    if (status?.ownControl) stageRef.current?.focus();
    else setTextDraft('');
  }, [status?.ownControl]);

  const handleSendText = async () => {
    const value = textDraft;
    if (!value) return;
    setTextDraft('');
    await sendInput({ kind: 'text', text: value });
  };

  const canFullscreen = Boolean(frameUrl || showVideo) && !privacyPaused && typeof document !== 'undefined' && document.fullscreenEnabled !== false;
  const toggleFullscreen = () => {
    const host = stageRef.current;
    if (!host) return;
    if (document.fullscreenElement) void document.exitFullscreen?.().catch(() => {});
    else void host.requestFullscreen?.().catch(() => {});
  };

  const ownControl = Boolean(status?.ownControl);
  const needsUser = status?.status === 'needs_user';
  const resuming = status?.assistanceStatus === 'queued' || status?.assistanceStatus === 'resuming';

  const compactUrl = useMemo(() => {
    if (!status?.url) return '';
    try {
      const parsed = new URL(status.url);
      const path = parsed.pathname === '/' ? '' : parsed.pathname;
      return `${parsed.host}${path}${parsed.search}`.slice(0, 120);
    } catch {
      return status.url;
    }
  }, [status?.url]);
  const isSecure = Boolean(status?.url?.startsWith('https://'));

  return (
    <section className="flex min-h-0 flex-1 flex-col overflow-hidden bg-surface-base">
      {!embedded ? <div className="flex h-10 shrink-0 items-center gap-1 border-b border-edge-subtle bg-surface-inset px-2 text-xs text-fg-muted">
        {ownControl ? (
          <>
            <button type="button" onClick={() => { void sendInput({ kind: 'navigate', action: 'back' }); }}
              className="inline-flex size-7 shrink-0 items-center justify-center rounded-md hover:bg-surface-hover hover:text-fg" aria-label={zh ? '后退' : 'Back'} title={zh ? '后退' : 'Back'}>
              <ArrowLeft className="size-3.5" aria-hidden />
            </button>
            <button type="button" onClick={() => { void sendInput({ kind: 'navigate', action: 'forward' }); }}
              className="inline-flex size-7 shrink-0 items-center justify-center rounded-md hover:bg-surface-hover hover:text-fg" aria-label={zh ? '前进' : 'Forward'} title={zh ? '前进' : 'Forward'}>
              <ArrowRight className="size-3.5" aria-hidden />
            </button>
            <button type="button" onClick={() => { void sendInput({ kind: 'navigate', action: 'reload' }); }}
              className="inline-flex size-7 shrink-0 items-center justify-center rounded-md hover:bg-surface-hover hover:text-fg" aria-label={zh ? '刷新' : 'Reload'} title={zh ? '刷新' : 'Reload'}>
              <RotateCw className="size-3.5" aria-hidden />
            </button>
          </>
        ) : null}
        <div className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-full border border-edge-subtle bg-surface-base px-2.5">
          <span className={`size-1.5 shrink-0 rounded-full ${ownControl ? 'bg-accent' : needsUser ? 'bg-amber-500' : ended ? 'bg-fg-subtle' : 'bg-emerald-500'}`} aria-hidden />
          {isSecure ? <Lock className="size-3 shrink-0 text-fg-subtle" aria-hidden /> : <Info className="size-3 shrink-0 text-fg-subtle" aria-hidden />}
          <span className="truncate text-fg" title={status?.url || ''}>{compactUrl || (zh ? '内置浏览器' : 'Built-in browser')}</span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {canFullscreen ? (
            <button type="button" onClick={toggleFullscreen}
              className="inline-flex size-7 items-center justify-center rounded-md hover:bg-surface-hover hover:text-fg" aria-label={zh ? '全屏查看' : 'Fullscreen'} title={zh ? '全屏查看' : 'Fullscreen'}>
              <Maximize2 className="size-3.5" aria-hidden />
            </button>
          ) : null}
        </div>
      </div> : null}

      {!embedded && needsUser && !ownControl && status?.reason ? (
        <div role="status" className="break-words border-b border-edge bg-surface-panel px-3 py-2 text-xs text-fg">
          {status.reason}
        </div>
      ) : null}

      <div
        ref={stageRef}
        data-managed-browser-stage
        tabIndex={ownControl ? 0 : -1}
        onKeyDown={(event) => {
          if (!ownControl) return;
          if ((event.target as HTMLElement)?.tagName === 'INPUT') return;
          if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey && event.key === 'Tab') return;
          if (ALLOWED_SPECIAL_KEYS.has(event.key)) {
            event.preventDefault();
            void sendInput({ kind: 'key', key: event.key });
          } else if (event.key === ' ') {
            event.preventDefault();
            void sendInput({ kind: 'key', key: 'Space' });
          } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
            event.preventDefault();
            void sendInput({ kind: 'text', text: event.key });
          }
        }}
        onPaste={(event) => {
          if (!ownControl || (event.target as HTMLElement)?.tagName === 'INPUT') return;
          const text = event.clipboardData.getData('text/plain');
          if (!text) return;
          event.preventDefault();
          void sendInput({ kind: 'text', text: text.slice(0, 1024) });
        }}
        className="relative flex min-h-0 flex-1 flex-col items-center justify-center overflow-hidden bg-surface-base outline-none"
      >
        <video ref={media.videoRef} muted playsInline autoPlay
          aria-hidden={!showVideo || privacyPaused}
          aria-label={zh ? '托管浏览器实时画面' : 'Managed browser live view'}
          data-managed-browser-frame={showVideo && !privacyPaused ? 'video' : undefined}
          onPointerDown={(event) => {
            const el = media.videoRef.current;
            if (!ownControl || !showVideo || !el) return;
            const coords = normalizedCoords(el, event.clientX, event.clientY);
            if (!coords) return;
            stageRef.current?.focus();
            draggingRef.current = true;
            event.currentTarget.setPointerCapture(event.pointerId);
            const button = event.button === 2 ? 'right' : event.button === 1 ? 'middle' : 'left';
            void sendInput({ kind: 'pointer', phase: 'down', ...coords, button });
          }}
          onPointerMove={(event) => {
            const el = media.videoRef.current;
            if (!ownControl || !showVideo || !draggingRef.current || !el) return;
            const coords = normalizedCoords(el, event.clientX, event.clientY);
            if (!coords) return;
            void sendInput({ kind: 'pointer', phase: 'move', ...coords });
          }}
          onPointerUp={(event) => {
            const el = media.videoRef.current;
            if (!ownControl || !showVideo || !draggingRef.current || !el) return;
            draggingRef.current = false;
            const coords = normalizedCoords(el, event.clientX, event.clientY) ?? { x: 0.5, y: 0.5 };
            const button = event.button === 2 ? 'right' : event.button === 1 ? 'middle' : 'left';
            void sendInput({ kind: 'pointer', phase: 'up', ...coords, button });
          }}
          onPointerCancel={() => {
            if (!ownControl || !showVideo || !draggingRef.current) return;
            draggingRef.current = false;
            void sendInput({ kind: 'pointer', phase: 'cancel', x: 0.5, y: 0.5 });
          }}
          onWheel={(event) => {
            const el = media.videoRef.current;
            if (!ownControl || !showVideo || !el) return;
            const coords = normalizedCoords(el, event.clientX, event.clientY);
            if (!coords) return;
            event.preventDefault();
            void sendInput({ kind: 'wheel', ...coords, deltaX: event.deltaX, deltaY: event.deltaY });
          }}
          className={showVideo && !privacyPaused
            ? `min-h-0 h-full w-full flex-1 select-none object-contain ${ownControl ? 'cursor-pointer' : ''}`
            : privacyPaused ? 'hidden' : 'pointer-events-none absolute inset-0 h-full w-full opacity-0'} />
        {privacyPaused ? (
          <div role="status" className="mx-auto flex max-w-sm flex-col items-center gap-2 p-6 text-center text-sm text-fg-muted">
            <ShieldAlert className="size-6 text-fg-muted" aria-hidden />
            <p>{zh ? `${status?.controlOwner || '另一台设备'} 正在接管操作，画面已暂停以保护隐私。` : `${status?.controlOwner || 'Another device'} is controlling this browser. Live view is paused for privacy.`}</p>
          </div>
        ) : ended ? (
          <div role="status" className="mx-auto flex max-w-sm flex-col items-center gap-3 p-6 text-center text-sm text-fg-muted">
            <p>{status?.stopped ? (zh ? '浏览器任务已停止。' : 'Browser task stopped.')
              : (zh ? '托管浏览器会话已结束。' : 'The managed browser session has ended.')}</p>
          </div>
        ) : showVideo ? null : frameUrl ? (
          <img
            ref={imgRef}
            data-managed-browser-frame="snapshot"
            src={frameUrl}
            alt={zh ? '托管浏览器实时画面' : 'Managed browser live view'}
            draggable={false}
            onPointerDown={(event) => {
              if (!ownControl || !imgRef.current) return;
              const coords = normalizedCoords(imgRef.current, event.clientX, event.clientY);
              if (!coords) return;
              stageRef.current?.focus();
              draggingRef.current = true;
              event.currentTarget.setPointerCapture(event.pointerId);
              const button = event.button === 2 ? 'right' : event.button === 1 ? 'middle' : 'left';
              void sendInput({ kind: 'pointer', phase: 'down', ...coords, button });
            }}
            onPointerMove={(event) => {
              if (!ownControl || !draggingRef.current || !imgRef.current) return;
              const coords = normalizedCoords(imgRef.current, event.clientX, event.clientY);
              if (!coords) return;
              void sendInput({ kind: 'pointer', phase: 'move', ...coords });
            }}
            onPointerUp={(event) => {
              if (!ownControl || !draggingRef.current || !imgRef.current) return;
              draggingRef.current = false;
              const coords = normalizedCoords(imgRef.current, event.clientX, event.clientY) ?? { x: 0.5, y: 0.5 };
              const button = event.button === 2 ? 'right' : event.button === 1 ? 'middle' : 'left';
              void sendInput({ kind: 'pointer', phase: 'up', ...coords, button });
            }}
            onPointerCancel={() => {
              if (!ownControl || !draggingRef.current) return;
              draggingRef.current = false;
              void sendInput({ kind: 'pointer', phase: 'cancel', x: 0.5, y: 0.5 });
            }}
            onWheel={(event) => {
              if (!ownControl || !imgRef.current) return;
              const coords = normalizedCoords(imgRef.current, event.clientX, event.clientY);
              if (!coords) return;
              event.preventDefault();
              void sendInput({ kind: 'wheel', ...coords, deltaX: event.deltaX, deltaY: event.deltaY });
            }}
            className={`min-h-0 h-full w-full flex-1 select-none object-contain ${ownControl ? 'cursor-pointer' : ''}`}
          />
        ) : (
          <div role="status" className="mx-auto flex w-full max-w-md flex-col items-center gap-4 p-5 text-center">
            <Skeleton className="aspect-video w-full rounded-lg" />
            <p className="text-sm text-fg-muted">{zh ? '正在连接浏览器' : 'Connecting to browser'}</p>
          </div>
        )}
      </div>

      {!embedded && error ? <div role="alert" className="border-t border-edge px-3 py-1.5 text-xs text-red-500">{error}</div> : null}

      {!embedded && !ended && !privacyPaused ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-edge bg-surface-panel px-3 py-2">
          {ownControl ? (
            <>
              <form className="flex min-w-0 flex-1 items-center gap-1.5" onSubmit={(event) => { event.preventDefault(); void handleSendText(); }}>
                <input
                  type="text"
                  value={textDraft}
                  onChange={(event) => setTextDraft(event.target.value)}
                  placeholder={zh ? '输入文字发送到焦点输入框（支持中文）' : 'Type text to send to focused input'}
                  className="h-7 min-w-0 flex-1 rounded-md border border-edge bg-surface-base px-2 text-xs text-fg placeholder:text-fg-subtle focus:outline-none focus:ring-1 focus:ring-accent"
                />
                <Button type="submit" variant="secondary" className="h-7 px-2.5 text-xs" disabled={!textDraft}>
                  {zh ? '发送' : 'Send'}
                </Button>
              </form>
              <div className="flex shrink-0 items-center gap-1.5">
                <Button variant="secondary" className="h-7 px-2.5 text-xs" disabled={busy} onClick={() => { void release(); }}>
                  {zh ? '暂离' : 'Pause'}
                </Button>
                <Button variant="primary" className="h-7 px-3 text-xs" disabled={busy} onClick={() => { void changeControl('handback'); }}>
                  {zh ? '交还给 Agent' : 'Return control to Agent'}
                </Button>
              </div>
            </>
          ) : (
            <>
              <span className="text-xs text-fg-muted">
                {status?.takeoverPending ? (zh ? '正在交接控制权' : 'Transferring browser control')
                  : status?.approvalPending ? (zh ? '等待网站访问授权' : 'Waiting for website approval')
                  : resuming ? (zh ? '正在恢复浏览器操作' : 'Resuming browser operation') : needsUser
                  ? (zh ? '等待人工接管' : 'Waiting for manual takeover')
                  : (zh ? 'Agent 正在操作' : 'Agent is operating the browser')}
              </span>
              <Button variant={needsUser ? 'primary' : 'secondary'} className="h-7 px-3 text-xs" disabled={busy || !liveSessionId || resuming || status?.takeoverPending || status?.approvalPending} onClick={() => { void changeControl('takeover'); }}>
                {zh ? '我来操作' : 'Take over'}
              </Button>
            </>
          )}
          {liveSessionId ? (
            <Button variant="ghost" className="h-7 px-2.5 text-xs" disabled={busy} onClick={() => void stopTask()}>
              {zh ? '停止任务' : 'Stop task'}
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
