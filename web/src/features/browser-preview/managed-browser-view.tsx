import { ArrowLeft, ArrowRight, CheckCircle2, CreditCard, Hand, Info, KeyRound, Keyboard, Lock, Maximize2, Monitor, RotateCw, ShieldAlert, ShieldCheck, Smartphone } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { apiFetch } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { useLocaleStore } from '@/stores/locale-store';

import { useManagedBrowserControl } from './managed-browser-control';
import { extractVaultOrigin } from './browser-vault-api';
import { ManagedBrowserVaultMenu } from './managed-browser-vault-menu';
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
  const { status, statusRef, clientId, refresh, release, changeControl, setViewportPreset, stopTask, busy, error } = control;
  const liveSessionId = status?.available ? status.browserSessionId : undefined;
  const stageRef = useRef<HTMLDivElement>(null);
  const imeInputRef = useRef<HTMLInputElement>(null);
  const imeComposingRef = useRef(false);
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
  const [frameReconnecting, setFrameReconnecting] = useState(false);
  const ended = frameEnded || status?.status === 'ended';
  const [showTextHelper, setShowTextHelper] = useState(false);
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
    let transientErrors = 0;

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
            transientErrors = 0;
            const nextUrl = URL.createObjectURL(blob);
            if (currentUrl) URL.revokeObjectURL(currentUrl);
            currentUrl = nextUrl;
            setFrameUrl(nextUrl);
            setPrivacyPaused(false);
            setFrameReconnecting(false);
            setEnded(false);
          } else if (res.status === 423) {
            transientErrors = 0;
            clearFrame();
            setPrivacyPaused(true);
            setFrameReconnecting(false);
            await new Promise(resolve => setTimeout(resolve, 800));
          } else if (res.status === 404 || res.status === 403) {
            transientErrors = 0;
            clearFrame();
            setFrameReconnecting(false);
            setEnded(true);
            break;
          } else if (res.status === 204) {
            transientErrors = 0;
            setFrameReconnecting(false);
          }
          // 204 loops immediately for the next frame
        } catch {
          if (controller.signal.aborted) break;
          transientErrors += 1;
          setFrameReconnecting(true);
          // Retain the last frame across brief transient blips (~2s) before clearing.
          if (transientErrors >= 4) clearFrame();
          await new Promise(resolve => setTimeout(resolve, 500));
        }
      }
    })();

    return () => {
      controller.abort();
      setFrameReconnecting(false);
      clearFrame();
    };
  }, [clientId, conversationId, liveSessionId, showVideo]);

  useEffect(() => {
    if (status?.ownControl) {
      imeInputRef.current?.focus({ preventScroll: true });
    } else {
      imeComposingRef.current = false;
      setTextDraft('');
      setShowTextHelper(false);
    }
  }, [status?.ownControl]);

  const focusStageInput = useCallback(() => {
    if (!statusRef.current?.ownControl) return;
    imeInputRef.current?.focus({ preventScroll: true });
  }, [statusRef]);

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
  const isMobileViewport = status?.viewport?.preset === 'mobile'
    || (status?.viewport ? status.viewport.width <= 500 && status.viewport.height > status.viewport.width : false);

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
  const vaultOrigin = useMemo(() => extractVaultOrigin(status?.url), [status?.url]);
  const transportBadge = useMemo(() => {
    if (ended || privacyPaused || (!showVideo && !frameUrl)) return null;
    if (showVideo) {
      if (media.telemetry.quality === 'reconnecting') {
        return { label: zh ? '重连中' : 'Reconnecting', tone: 'warn' as const, title: 'WebRTC reconnecting' };
      }
      if (media.telemetry.quality === 'low') {
        const detail = [
          media.telemetry.fps !== undefined ? `${media.telemetry.fps}fps` : '',
          media.telemetry.rttMs !== undefined ? `${media.telemetry.rttMs}ms` : '',
        ].filter(Boolean).join(' · ');
        return {
          label: zh ? '弱网降档' : 'Low bandwidth',
          tone: 'warn' as const,
          title: detail ? `WebRTC (${detail})` : 'WebRTC low bandwidth',
        };
      }
      const detail = [
        media.telemetry.fps !== undefined ? `${media.telemetry.fps}fps` : '',
        media.telemetry.rttMs !== undefined ? `${media.telemetry.rttMs}ms` : '',
      ].filter(Boolean).join(' · ');
      return {
        label: zh ? '实时' : 'Live',
        tone: 'ok' as const,
        title: detail ? `WebRTC (${detail})` : 'WebRTC live',
      };
    }
    if (frameReconnecting) {
      return { label: zh ? '重连中' : 'Reconnecting', tone: 'warn' as const, title: 'Snapshot stream reconnecting' };
    }
    return {
      label: zh ? '低帧率预览' : 'Snapshot',
      tone: 'muted' as const,
      title: zh ? '当前使用低帧率快照预览' : 'Fallback snapshot preview',
    };
  }, [ended, frameReconnecting, frameUrl, media.telemetry.fps, media.telemetry.quality, media.telemetry.rttMs, privacyPaused, showVideo, zh]);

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
          {transportBadge ? (
            <span
              title={transportBadge.title}
              className={`inline-flex h-5 items-center rounded-full px-2 text-[10px] font-medium ${
                transportBadge.tone === 'ok'
                  ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                  : transportBadge.tone === 'warn'
                    ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                    : 'bg-surface-hover text-fg-muted'
              }`}
            >
              {transportBadge.label}
            </span>
          ) : null}
          {ownControl && liveSessionId ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => { void setViewportPreset(isMobileViewport ? 'desktop' : 'mobile'); }}
              className="inline-flex size-7 items-center justify-center rounded-md hover:bg-surface-hover hover:text-fg disabled:opacity-50"
              aria-label={isMobileViewport ? (zh ? '切换桌面视口' : 'Switch to desktop viewport') : (zh ? '切换移动视口' : 'Switch to mobile viewport')}
              title={isMobileViewport ? (zh ? '切换桌面视口' : 'Switch to desktop viewport') : (zh ? '切换移动视口' : 'Switch to mobile viewport')}
            >
              {isMobileViewport ? <Monitor className="size-3.5" aria-hidden /> : <Smartphone className="size-3.5" aria-hidden />}
            </button>
          ) : null}
          {canFullscreen ? (
            <button type="button" onClick={toggleFullscreen}
              className="inline-flex size-7 items-center justify-center rounded-md hover:bg-surface-hover hover:text-fg" aria-label={zh ? '全屏查看' : 'Fullscreen'} title={zh ? '全屏查看' : 'Fullscreen'}>
              <Maximize2 className="size-3.5" aria-hidden />
            </button>
          ) : null}
        </div>
      </div> : null}

      {!embedded && needsUser && !ownControl ? (
        <div role="status" className="flex items-start gap-2.5 border-b border-amber-500/30 bg-amber-500/8 px-3 py-2 text-xs text-fg">
          <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-md bg-amber-500/15 text-amber-600 dark:text-amber-400" aria-hidden>
            {status?.assistanceCategory === 'login' ? <KeyRound className="size-3.5" />
              : status?.assistanceCategory === 'payment' ? <CreditCard className="size-3.5" />
                : status?.assistanceCategory === 'captcha' || status?.assistanceCategory === 'mfa' ? <ShieldCheck className="size-3.5" />
                  : <Hand className="size-3.5" />}
          </span>
          <div className="min-w-0 flex-1 space-y-0.5">
            <p className="font-medium text-fg">
              {status?.assistanceCategory === 'login' ? (zh ? '需要你完成登录' : 'Sign in to continue')
                : status?.assistanceCategory === 'captcha' ? (zh ? '需要你完成安全验证' : 'Complete verification to continue')
                  : status?.assistanceCategory === 'mfa' ? (zh ? '需要你完成二次验证' : 'Complete 2FA to continue')
                    : status?.assistanceCategory === 'payment' ? (zh ? '需要你确认支付' : 'Confirm payment to continue')
                      : status?.assistanceCategory === 'confirmation' ? (zh ? '需要你确认操作' : 'Confirm action to continue')
                        : (zh ? '等待你接管浏览器' : 'Take control to continue')}
            </p>
            {status?.reason ? <p className="break-words text-fg-muted">{status.reason}</p> : null}
            <p className="text-[11px] text-fg-subtle">
              {zh
                ? '浏览器已保持打开 · 账号密码与输入内容对 Agent 不可见，完成后点击「完成并交还」自动继续。'
                : 'Browser stays open · Credentials and inputs remain private. Click "Done, hand back" when finished to auto-resume.'}
            </p>
          </div>
        </div>
      ) : null}

      {!embedded && ownControl ? (
        <div role="status" className="flex items-center justify-between gap-2 border-b border-accent/25 bg-accent/8 px-3 py-1.5 text-xs text-fg">
          <span className="inline-flex min-w-0 items-center gap-1.5 font-medium">
            <ShieldCheck className="size-3.5 shrink-0 text-accent" aria-hidden />
            <span className="truncate">
              {zh ? '你正在接管浏览器 · 隐私保护中，输入对 Agent 不可见' : 'You are in control · Private mode, Agent paused'}
            </span>
          </span>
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
        {ownControl ? (
          <input
            ref={imeInputRef}
            type="text"
            aria-label={zh ? '远程浏览器键盘输入' : 'Remote browser keyboard input'}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            className="pointer-events-none fixed left-0 top-0 h-px w-px opacity-0"
            onCompositionStart={() => { imeComposingRef.current = true; }}
            onCompositionEnd={(event) => {
              imeComposingRef.current = false;
              const committed = event.currentTarget.value;
              event.currentTarget.value = '';
              if (committed) void sendInput({ kind: 'text', text: committed.slice(0, 1024) });
            }}
            onChange={(event) => {
              if (imeComposingRef.current) return;
              const value = event.currentTarget.value;
              event.currentTarget.value = '';
              if (value) void sendInput({ kind: 'text', text: value.slice(0, 1024) });
            }}
            onKeyDown={(event) => {
              if (imeComposingRef.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.ctrlKey || event.metaKey || event.altKey || (event.shiftKey && event.key === 'Tab')) return;
              if (ALLOWED_SPECIAL_KEYS.has(event.key)) {
                event.preventDefault();
                void sendInput({ kind: 'key', key: event.key });
              } else if (event.key === ' ') {
                event.preventDefault();
                void sendInput({ kind: 'key', key: 'Space' });
              }
            }}
            onPaste={(event) => {
              const text = event.clipboardData.getData('text/plain');
              if (!text) return;
              event.preventDefault();
              void sendInput({ kind: 'text', text: text.slice(0, 1024) });
            }}
          />
        ) : null}
        <video ref={media.videoRef} muted playsInline autoPlay
          aria-hidden={!showVideo || privacyPaused}
          aria-label={zh ? '托管浏览器实时画面' : 'Managed browser live view'}
          data-managed-browser-frame={showVideo && !privacyPaused ? 'video' : undefined}
          onPointerDown={(event) => {
            const el = media.videoRef.current;
            if (!ownControl || !showVideo || !el) return;
            const coords = normalizedCoords(el, event.clientX, event.clientY);
            if (!coords) return;
            focusStageInput();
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
              focusStageInput();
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
              <div className="flex min-w-0 flex-1 items-center gap-2">
                {showTextHelper ? (
                  <form className="flex min-w-0 flex-1 items-center gap-1.5" onSubmit={(event) => { event.preventDefault(); void handleSendText(); }}>
                    <input
                      type="text"
                      value={textDraft}
                      onChange={(event) => setTextDraft(event.target.value)}
                      placeholder={zh ? '粘贴或发送文本到页面输入框' : 'Paste or send text to focused field'}
                      className="h-7 min-w-0 flex-1 rounded-md border border-edge bg-surface-base px-2 text-xs text-fg placeholder:text-fg-subtle focus:outline-none focus:ring-1 focus:ring-accent"
                    />
                    <Button type="submit" variant="secondary" className="h-7 px-2.5 text-xs" disabled={!textDraft}>
                      {zh ? '发送' : 'Send'}
                    </Button>
                  </form>
                ) : (
                  <span className="inline-flex min-w-0 items-center gap-1.5 text-xs text-fg-muted">
                    <span className="size-1.5 shrink-0 rounded-full bg-accent" aria-hidden />
                    <span className="truncate">{zh ? '你正在操作 · 点击页面可直接输入中文或按键' : 'In control · Click page to type directly'}</span>
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => setShowTextHelper((prev) => !prev)}
                  className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-fg-muted hover:bg-surface-hover hover:text-fg"
                  aria-label={zh ? '切换文本发送框' : 'Toggle text helper'}
                  title={zh ? '切换文本发送框' : 'Toggle text helper'}
                >
                  <Keyboard className="size-3.5" aria-hidden />
                </button>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {vaultOrigin && status ? (
                  <ManagedBrowserVaultMenu
                    conversationId={conversationId}
                    clientId={clientId}
                    epoch={status.controlEpoch}
                    origin={vaultOrigin}
                    zh={zh}
                  />
                ) : null}
                <Button variant="secondary" className="h-7 px-2.5 text-xs" disabled={busy} onClick={() => { void release(); }}>
                  {zh ? '暂离' : 'Pause'}
                </Button>
                <Button variant="primary" className="h-7 gap-1 px-3 text-xs" disabled={busy} onClick={() => { void changeControl('handback'); }}>
                  <CheckCircle2 className="size-3.5" aria-hidden />
                  {zh ? '完成并交还' : 'Done, hand back'}
                </Button>
              </div>
            </>
          ) : (
            <>
              <span className="inline-flex min-w-0 items-center gap-1.5 text-xs text-fg-muted">
                <span className={`size-1.5 shrink-0 rounded-full ${needsUser ? 'bg-amber-500' : 'bg-emerald-500 animate-pulse'}`} aria-hidden />
                <span className="truncate">
                  {status?.takeoverPending ? (zh ? '正在交接控制权…' : 'Transferring browser control…')
                    : status?.approvalPending ? (zh ? '等待你的安全授权确认' : 'Waiting for approval')
                    : resuming ? (zh ? '已交还控制权，正在自动继续任务…' : 'Control returned — resuming task…') : needsUser
                    ? (zh ? '浏览器已保持打开，等待你操作' : 'Browser open — waiting for your action')
                    : status?.actionLabel || (zh ? 'Agent 正在操作' : 'Agent is operating the browser')}
                </span>
              </span>
              <div className="flex shrink-0 items-center gap-1.5">
                {needsUser && status?.assistanceId && !resuming ? (
                  <Button variant="secondary" className="h-7 gap-1 px-2.5 text-xs" disabled={busy || !liveSessionId || status?.takeoverPending} onClick={() => { void changeControl('handback'); }}>
                    <CheckCircle2 className="size-3.5" aria-hidden />
                    {zh ? '已完成，继续' : 'Done, resume'}
                  </Button>
                ) : null}
                <Button variant={needsUser ? 'primary' : 'secondary'} className="h-7 px-3 text-xs" disabled={busy || !liveSessionId || resuming || status?.takeoverPending || status?.approvalPending} onClick={() => { void changeControl('takeover'); }}>
                  {zh ? '接管浏览器' : 'Take control'}
                </Button>
              </div>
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
