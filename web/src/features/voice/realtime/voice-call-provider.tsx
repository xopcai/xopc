import { openCapabilitySettings } from '@/features/settings/models-hub/open-capability-settings';
import * as Dialog from '@radix-ui/react-dialog';
import { Presence } from '@radix-ui/react-presence';
import { autoUpdate } from '@floating-ui/dom';
import { AudioLines, Captions, Ellipsis, Mic, MicOff, Minimize2, Phone, PhoneOff } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';

import { Button } from '@/components/ui/button';
import { messages } from '@/i18n/messages';
import { useLocaleStore } from '@/stores/locale-store';
import { useVoicePreferencesStore } from '@/stores/voice-preferences-store';
import { cn } from '@/lib/cn';

import { useRealtimeVoice } from './use-realtime-voice';
import { VoiceCallContext, type VoiceCallContextValue, type VoiceCallTarget } from './voice-call-context';

const MarkdownView = lazy(() =>
  import('@/components/markdown/markdown-view').then((mod) => ({ default: mod.MarkdownView })),
);
const TaskSessionBanner = lazy(() =>
  import('@/features/chat/task/task-session-banner').then((mod) => ({ default: mod.TaskSessionBanner })),
);
const VoiceCallWork = lazy(() =>
  import('./voice-call-work').then((mod) => ({ default: mod.VoiceCallWork })),
);
const VoiceDelegatedTasks = lazy(() =>
  import('./voice-delegated-tasks').then((mod) => ({ default: mod.VoiceDelegatedTasks })),
);

function clampMiniPosition(left: number, top: number, width: number, height: number) {
  return {
    left: Math.max(8, Math.min(left, window.innerWidth - width - 8)),
    top: Math.max(8, Math.min(top, window.innerHeight - height - 8)),
  };
}

export function VoiceCallProvider({ children }: { children: ReactNode }) {
  const language = useLocaleStore((state) => state.language);
  const m = messages(language).chat;
  const [target, setTarget] = useState<VoiceCallTarget | null>(null);
  const lastTargetName = useRef('');
  const [expanded, setExpanded] = useState(false);
  const { pathname } = useLocation();
  const [presentation, setPresentation] = useState<Parameters<VoiceCallContextValue['open']>[1]>();
  const [callCard, setCallCard] = useState<HTMLDivElement | null>(null);
  const [callPosition, setCallPosition] = useState<{ right: number; top: number; maxWidth: number }>();
  const callAnchor = pathname === '/personal' && presentation?.anchor.isConnected ? presentation.anchor : null;
  useLayoutEffect(() => {
    if (!expanded || !callAnchor || !callCard) return;
    const boundary = callAnchor.closest('[data-app-chat-shell]');
    return autoUpdate(callAnchor, callCard, () => {
      const rect = callAnchor.getBoundingClientRect();
      const rightEdge = Math.min(window.innerWidth - 12, rect.right);
      const right = window.innerWidth - rightEdge;
      const top = rect.bottom + 12;
      const maxWidth = rightEdge - Math.max(0, boundary?.getBoundingClientRect().left ?? 0) - 12;
      setCallPosition(previous => previous?.right === right && previous.top === top && previous.maxWidth === maxWidth ? previous : { right, top, maxWidth });
    }, { animationFrame: true, elementResize: typeof ResizeObserver !== 'undefined', layoutShift: typeof IntersectionObserver !== 'undefined' });
  }, [callAnchor, callCard, expanded]);
  const [more, setMore] = useState(false);
  const captions = useVoicePreferencesStore((state) => state.captions);
  const setCaptions = useVoicePreferencesStore((state) => state.setCaptions);
  const voice = useRealtimeVoice({ disabled: false, chat: m, onTranscript: () => {} });
  const starting = useRef(false);
  const startAttempt = useRef(0);
  const [miniAnchor, setMiniAnchor] = useState<HTMLElement | null>(null);
  const [dockedPosition, setDockedPosition] = useState<{ left: number; top: number } | null>(null);
  const registerMiniAnchor = useCallback((element: HTMLElement | null) => setMiniAnchor(element), []);
  const miniCardRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ pointerId: number; startX: number; startY: number; left: number; top: number; width: number; height: number; moved: boolean } | null>(null);
  const suppressMiniClick = useRef(false);
  const [miniPosition, setMiniPosition] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const card = miniCardRef.current;
    if (!miniAnchor || !card || expanded) {
      setDockedPosition(null);
      return;
    }
    const update = () => {
      const rect = (miniAnchor.parentElement?.hasAttribute('data-radix-popper-content-wrapper') ? miniAnchor.parentElement : miniAnchor).getBoundingClientRect();
      const width = card.offsetWidth;
      const height = card.offsetHeight;
      const gap = 12;
      setDockedPosition(clampMiniPosition(
        rect.right - width,
        rect.bottom + gap,
        width, height,
      ));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(miniAnchor);
    observer.observe(card);
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [miniAnchor, expanded, target]);
  useEffect(() => {
    const keepInView = () => {
      const card = miniCardRef.current;
      if (!card) return;
      setMiniPosition((position) => position ? clampMiniPosition(position.left, position.top, card.offsetWidth, card.offsetHeight) : null);
    };
    window.addEventListener('resize', keepInView);
    return () => window.removeEventListener('resize', keepInView);
  }, []);
  const startMiniDrag = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || miniAnchor) return;
    suppressMiniClick.current = false;
    const rect = miniCardRef.current?.getBoundingClientRect();
    if (!rect) return;
    dragRef.current = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, left: rect.left, top: rect.top, width: rect.width, height: rect.height, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const moveMiniDrag = (event: PointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    drag.moved = true;
    setMiniPosition(clampMiniPosition(drag.left + dx, drag.top + dy, drag.width, drag.height));
  };
  const endMiniDrag = (event: PointerEvent<HTMLButtonElement>) => {
    if (dragRef.current?.pointerId !== event.pointerId) return;
    suppressMiniClick.current = dragRef.current.moved;
    dragRef.current = null;
  };
  const cancelMiniDrag = (event: PointerEvent<HTMLButtonElement>) => {
    if (dragRef.current?.pointerId !== event.pointerId) return;
    dragRef.current = null;
    suppressMiniClick.current = false;
  };
  const active = voice.voiceActive && voice.phase !== 'error';
  const connected = voice.phase === 'recording';
  const start = (next: VoiceCallTarget) => {
    if (starting.current || active) return;
    starting.current = true;
    lastTargetName.current = next.name;
    const attempt = ++startAttempt.current;
    voice.cancelVoiceInput();
    setTarget(next);
    void voice.startVoiceConversation(next.conversationId, next.mode, next.naturalBackend).finally(() => { if (attempt === startAttempt.current) starting.current = false; });
  };
  const context: VoiceCallContextValue = {
    active,
    setMiniAnchor: registerMiniAnchor,
    expanded: Boolean(target && expanded),
    minimize: () => {
      setExpanded(false);
      setMore(false);
    },
    conversationId: active ? target?.conversationId ?? null : null,
    open: (next, nextPresentation) => {
      start(next);
      setMiniPosition(null);
      setPresentation(nextPresentation);
      setExpanded(Boolean(target || nextPresentation));
    },
  };
  const status = voice.error ? m.callFailed
    : !active ? voice.endedReason ? m.callDisconnected : m.callReady
      : !connected ? voice.callConnectionStage === 'preparing' ? m.callPreparing
        : voice.callConnectionStage === 'slow' ? m.callConnectingSlow : m.callConnecting
        : voice.clarification ? m.callWaiting
          : voice.activities.some((activity) => activity.status === 'running') ? m.callWorking
          : voice.responsePhase === 'speaking' ? m.voiceSpeaking
          : voice.responsePhase === 'thinking' ? target?.mode === 'assistant'
            ? language === 'zh' ? '正在组织回应…' : 'Getting back to you…'
            : m.voiceThinking
            : voice.muted ? m.callMicMuted : m.callListening;
  const end = () => {
    startAttempt.current += 1;
    starting.current = false;
    voice.cancelVoiceInput();
    setTarget(null);
    setPresentation(undefined);
    setExpanded(false);
    setMore(false);
  };
  const settingsPath = `/settings/capabilities/models?configure=conversation&returnTo=${encodeURIComponent(`/chat/${encodeURIComponent(target?.conversationId ?? '')}`)}`;
  const settingsLink = <Link to={settingsPath} onClick={event => { if (!event.metaKey && !event.ctrlKey && !event.shiftKey && event.button === 0) { event.preventDefault(); openCapabilitySettings('conversation'); setExpanded(false); } }} className="text-sm text-accent-fg hover:underline">{m.callSettings}</Link>;

  const miniStylePosition = dockedPosition ?? miniPosition;

  return <VoiceCallContext.Provider value={context}>
    {children}
    <Presence present={Boolean(target && !expanded)}>
      <div ref={miniCardRef} data-voice-call-mini="" data-state={target && !expanded ? 'open' : 'closed'} data-side="bottom"
        inert={!target || expanded} aria-hidden={!target || expanded}
        style={{ transformOrigin: 'top right', ...(miniStylePosition ? { left: miniStylePosition.left, top: miniStylePosition.top, right: 'auto' } : {}) }}
        className="xopc-session-context-popover data-[state=closed]:pointer-events-none fixed right-3 top-[calc(5rem+env(safe-area-inset-top))] z-50 flex max-w-[calc(100vw-1.5rem)] items-center gap-3 rounded-xl border border-edge bg-surface-overlay p-3 shadow-float" role="region" aria-label={m.voiceConversation}>
        <button type="button" aria-label={language === 'zh' ? '展开通话' : 'Expand call'} onClick={() => { if (suppressMiniClick.current) { suppressMiniClick.current = false; return; } setExpanded(true); }} onPointerDown={startMiniDrag} onPointerMove={moveMiniDrag} onPointerUp={endMiniDrag} onPointerCancel={cancelMiniDrag} className="min-w-0 touch-none select-none rounded-lg text-left cursor-grab active:cursor-grabbing focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
          <span className="block truncate text-sm font-medium text-fg">{target?.name ?? lastTargetName.current}</span>
          <span className="block text-xs text-fg-muted">{status}{connected ? ` · ${voice.elapsedLabel}` : ''}</span>
        </button>
        <Button variant="ghost" disabled={!connected} onClick={voice.toggleMute} aria-label={voice.muted ? m.callUnmute : m.callMute}>{voice.muted ? <MicOff className="size-4" /> : <Mic className="size-4" />}</Button>
        <Button variant="ghost" onClick={end} aria-label={m.callEnd}><PhoneOff className="size-4 text-red-500" /></Button>
      </div>
    </Presence>
    <Dialog.Root open={Boolean(target && expanded)} onOpenChange={(open) => { if (!open) setExpanded(false); }} modal={false}>
      <Dialog.Portal>
        <Dialog.Content ref={setCallCard} aria-modal={false} onCloseAutoFocus={(event) => event.preventDefault()} onInteractOutside={(event) => event.preventDefault()} data-side="bottom"
          data-personal-call-card={callAnchor ? '' : undefined}
          style={{ transformOrigin: 'top right', ...(callAnchor && callPosition ? {
            right: callPosition.right, top: callPosition.top,
            maxWidth: callPosition.maxWidth,
            maxHeight: `calc(100dvh - ${callPosition.top + 12}px)`,
          } : {}) }}
          className={cn('xopc-session-context-popover data-[state=closed]:pointer-events-none fixed right-3 top-[calc(4.5rem+env(safe-area-inset-top))] z-[71] flex flex-col overflow-hidden border bg-surface-overlay text-fg shadow-float focus:outline-none',
            callAnchor ? 'h-[min(28rem,calc(100dvh-6rem))] w-[min(22rem,calc(100vw-1.5rem))] rounded-2xl border-edge-subtle' : 'h-[min(480px,calc(100dvh-6rem))] w-[min(380px,calc(100vw-1.5rem))] rounded-xl border-edge')}>
          <header className={cn('flex shrink-0 items-center justify-between gap-3 px-4', callAnchor ? 'py-2' : 'border-b border-edge py-3')}>
            <div className="min-w-0"><Dialog.Title className="truncate font-medium">{target?.name ?? lastTargetName.current}</Dialog.Title><Dialog.Description className="text-xs text-fg-muted">{m.callSessionHint}</Dialog.Description></div>
            <div className="flex"><Button variant="ghost" onClick={() => setMore(!more)} aria-label={m.callMore} aria-expanded={more}><Ellipsis className="size-4" /></Button><Button variant="ghost" onClick={() => setExpanded(false)} aria-label={m.callMinimize}><Minimize2 className="size-4" /></Button></div>
          </header>
          {more ? <div className="flex shrink-0 items-center justify-between border-b border-edge px-4 py-2"><Button variant="ghost" aria-pressed={captions} onClick={() => setCaptions(!captions)}><Captions className="size-4" />{m.callCaptions}</Button>{settingsLink}</div> : null}
          <div className={cn('flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain', callAnchor ? 'gap-3 px-4 py-3' : 'gap-4 px-5 py-5')}>
            <div className={cn('flex shrink-0 flex-col', callAnchor ? 'items-center gap-2 py-2 text-center' : 'gap-4')}>
              {callAnchor ? <div className="size-16 rounded-full bg-surface-inset" aria-hidden>{presentation?.avatar}</div>
                : <AudioLines className="size-10 text-accent-fg" aria-hidden="true" />}
              <div><p className={cn('font-medium', callAnchor ? 'text-base' : 'text-lg')} role="status">{status}</p>{connected || !active ? <p className="mt-1 text-xs tabular-nums text-fg-muted">{connected ? voice.elapsedLabel : m.callContinuity}{connected && voice.muted && voice.responsePhase !== 'idle' ? ` · ${m.callMicMuted}` : ''}</p> : null}</div>
            </div>
            {voice.error ? <details className="text-sm text-fg-muted"><summary className="cursor-pointer">{m.callErrorDetails}</summary><p role="alert" className="mt-2 break-words text-xs">{voice.error}</p></details> : null}
            {!active && voice.failureKind === 'session' ? <div className="space-y-2 text-sm text-fg-muted">
              <p>{m.callSetupHint}</p>{settingsLink}
              {target?.mode === 'natural' && <Button type="button" variant="ghost" onClick={() => start({ ...target, mode: 'assistant', naturalBackend: undefined })}>
                {language === 'zh' ? '改用当前智能体' : 'Use current agent'}
              </Button>}
            </div> : null}
            {connected && captions ? <div className="space-y-3 text-sm leading-relaxed">
              {(voice.partialTranscript || voice.finalTranscript) ? <p><span className="mb-1 block text-xs text-fg-subtle">{m.callYou}</span>{voice.partialTranscript || voice.finalTranscript}</p> : null}
              {voice.responseText ? <div><span className="mb-1 block text-xs text-fg-subtle">{target?.name}</span><Suspense fallback={<span>{voice.responseText}</span>}><MarkdownView content={voice.responseText} compact codeCopy={false} renderMermaid={false} /></Suspense></div> : null}
            </div> : null}
            {target?.taskId ? <Suspense fallback={null}><TaskSessionBanner taskId={target.taskId} /></Suspense> : null}
            {connected && target ? <Suspense fallback={null}><VoiceDelegatedTasks conversationId={target.conversationId} /></Suspense> : null}
            {connected && target ? <Suspense fallback={null}><VoiceCallWork key={target.conversationId} voice={voice} conversationId={target.conversationId} m={m} /></Suspense> : null}
          </div>
          <footer className={cn('flex shrink-0 flex-wrap items-center justify-center gap-2 border-t border-edge px-3',
            callAnchor ? 'pb-[max(.5rem,env(safe-area-inset-bottom))] pt-2' : 'pb-[max(.75rem,env(safe-area-inset-bottom))] pt-3')}>
            {active ? <>
              <Button variant="secondary" disabled={!connected} onClick={voice.toggleMute} aria-pressed={voice.muted}>{voice.muted ? <MicOff className="size-4" /> : <Mic className="size-4" />}{voice.muted ? m.callUnmute : m.callMute}</Button>
              {voice.responsePhase !== 'idle' ? <Button variant="ghost" onClick={voice.interruptResponse}>{m.voiceResponseInterrupt}</Button> : null}
              {voice.activeTaskIds.map((taskId) => <Button key={taskId} variant="secondary" onClick={() => voice.cancelTask(taskId)}>{m.voiceCancelTask}</Button>)}
            </> : <Button variant="primary" onClick={() => { if (target) start(target); }}><Phone className="size-4" />{m.callReconnect}</Button>}
            <Button variant="secondary" onClick={end}><PhoneOff className="size-4 text-red-500" />{m.callEnd}</Button>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  </VoiceCallContext.Provider>;
}
