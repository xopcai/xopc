import { ArrowLeft, ArrowRight, Info, Lock, Maximize2, RotateCw, ShieldAlert } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { apiFetch } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { useLocaleStore } from '@/stores/locale-store';

import { useManagedBrowserControl } from './managed-browser-control';

const ALLOWED_SPECIAL_KEYS = new Set([
  'Enter', 'Backspace', 'Tab', 'Escape', 'Delete', 'Home', 'End',
  'PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
]);

function normalizedCoords(img: HTMLImageElement, clientX: number, clientY: number): { x: number; y: number } | null {
  const rect = img.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const naturalW = img.naturalWidth || 1280;
  const naturalH = img.naturalHeight || 720;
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
  const zh = useLocaleStore(state => state.language === 'zh');
  const { status, statusRef, clientId, refresh, release, changeControl, busy, error } =
    useManagedBrowserControl(conversationId, `browser-preview:${conversationId}`);
  const stageRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const seqRef = useRef(0);
  const draggingRef = useRef(false);
  const lastEpoch = useRef(0);
  const [frameUrl, setFrameUrl] = useState('');
  const [framePrivacyPaused, setPrivacyPaused] = useState(false);
  const privacyPaused = framePrivacyPaused || status?.privacyPaused === true;
  const [ended, setEnded] = useState(false);
  const [textDraft, setTextDraft] = useState('');

  const sendInput = useCallback(async (event: Record<string, unknown>) => {
    const current = statusRef.current;
    if (!current?.ownControl) return;
    const epoch = current.controlEpoch;
    if (lastEpoch.current !== epoch) {
      lastEpoch.current = epoch;
      seqRef.current = 0;
    }
    try {
      const res = await apiFetch(apiUrl(`/api/browser/managed/${encodeURIComponent(conversationId)}/input`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId, epoch, seq: ++seqRef.current, event }),
      });
      if (res.status === 409) await refresh();
    } catch {
      /* Next heartbeat/status poll reconciles control state. */
    }
  }, [clientId, conversationId, refresh, statusRef]);

  // Immediate-wakeup frame long-poll
  useEffect(() => {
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
            apiUrl(`/api/browser/managed/${encodeURIComponent(conversationId)}/frame?after=${after}&clientId=${encodeURIComponent(clientId)}`),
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
  }, [clientId, conversationId]);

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

  const canFullscreen = Boolean(frameUrl) && !privacyPaused && typeof document !== 'undefined' && document.fullscreenEnabled !== false;
  const toggleFullscreen = () => {
    const host = stageRef.current;
    if (!host) return;
    if (document.fullscreenElement) void document.exitFullscreen?.().catch(() => {});
    else void host.requestFullscreen?.().catch(() => {});
  };

  const ownControl = Boolean(status?.ownControl);
  const needsUser = status?.status === 'needs_user';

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
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-edge-subtle bg-surface-inset px-2 text-xs text-fg-muted">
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
      </div>

      {needsUser && !ownControl ? (
        <div role="status" className="flex items-center justify-between gap-3 border-b border-edge bg-surface-panel px-3 py-2 text-xs">
          <span className="min-w-0 truncate text-fg">
            {status?.reason || (zh ? '需要你手动完成登录或确认，再交还给 AI 继续。' : 'Manual login or confirmation is needed before continuing.')}
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button variant="primary" className="h-7 px-2.5 text-xs" disabled={busy || !status?.browserSessionId || status.assistanceStatus === 'queued' || status.assistanceStatus === 'resuming'} onClick={() => { void changeControl('takeover'); }}>
              {zh ? '接管浏览器' : 'Take over'}
            </Button>
            <Button variant="secondary" className="h-7 px-2.5 text-xs" disabled={busy} onClick={() => { void changeControl('handback'); }}>
              {zh ? '已完成，继续' : 'Done, continue'}
            </Button>
          </div>
        </div>
      ) : null}

      <div
        ref={stageRef}
        tabIndex={ownControl ? 0 : -1}
        onKeyDown={(event) => {
          if (!ownControl) return;
          if ((event.target as HTMLElement)?.tagName === 'INPUT') return;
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
        className="relative flex min-h-0 flex-1 flex-col items-center justify-center overflow-hidden bg-surface-base outline-none"
      >
        {privacyPaused ? (
          <div role="status" className="mx-auto flex max-w-sm flex-col items-center gap-2 p-6 text-center text-sm text-fg-muted">
            <ShieldAlert className="size-6 text-fg-muted" aria-hidden />
            <p>{zh ? `${status?.controlOwner || '另一台设备'} 正在接管操作，画面已暂停以保护隐私。` : `${status?.controlOwner || 'Another device'} is controlling this browser. Live view is paused for privacy.`}</p>
          </div>
        ) : ended ? (
          <div role="status" className="mx-auto flex max-w-sm flex-col items-center gap-3 p-6 text-center text-sm text-fg-muted">
            <p>{zh ? '托管浏览器会话已结束。' : 'The managed browser session has ended.'}</p>
          </div>
        ) : frameUrl ? (
          <img
            ref={imgRef}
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
            <p className="text-sm text-fg-muted">{zh ? '正在连接服务器浏览器' : 'Connecting to server browser'}</p>
          </div>
        )}
      </div>

      {error ? <div className="border-t border-edge px-3 py-1.5 text-xs text-red-500">{error}</div> : null}

      {!ended && !privacyPaused ? (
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
                {needsUser
                  ? (zh ? '等待人工接管' : 'Waiting for manual takeover')
                  : (zh ? 'Agent 正在操作' : 'Agent is operating the browser')}
              </span>
              <Button variant="secondary" className="h-7 px-3 text-xs" disabled={busy || !status?.browserSessionId || status.assistanceStatus === 'queued' || status.assistanceStatus === 'resuming'} onClick={() => { void changeControl('takeover'); }}>
                {zh ? '我来操作' : 'Take over'}
              </Button>
            </>
          )}
        </div>
      ) : null}
    </section>
  );
}
