import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { Maximize2, Minimize2, PanelRight, Plus, SquareTerminal, X } from 'lucide-react';
import {
  memo,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import { APP_CHROME_DRAG_CLASS, APP_CHROME_NO_DRAG_CLASS } from '@/components/shell/app-chrome';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { SlidingTabList } from '@/components/ui/sliding-tab-list';
import { SessionManager } from '@/features/chat/session/session-manager';
import { resolveSession } from '@/features/sessions/session-api';
import { messages } from '@/i18n/messages';
import {
  APP_CLOSE_ACTIVE_EVENT,
  focusPrimaryChatComposer,
  getLastActiveRegion,
  isTerminalDockInteractionActive,
  setLastActiveRegion,
} from '@/lib/close-active-shortcut';
import { cn } from '@/lib/cn';
import { isElectronDarwin } from '@/lib/electron-window-chrome';
import { useLocaleStore } from '@/stores/locale-store';
import {
  clampTerminalWidth,
  selectTerminalTabs,
  TERMINAL_CHAT_MIN_WIDTH,
  TERMINAL_WIDTH_MAX,
  TERMINAL_WIDTH_MIN,
  TERMINALS_PER_SESSION_MAX,
  useTerminalPanelStore,
} from '@/stores/terminal-panel-store';

import { terminalShortcutLabel } from './terminal-shortcut';
import './chat-terminal-dock.css';

const NARROW_OVERLAY_BREAKPOINT = 780;
const PTY_RESIZE_DEBOUNCE_MS = 40;
const ENTER_DURATION_MS = 260;
const EXIT_DURATION_MS = 180;
const ENTER_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)';
const EXIT_EASING = 'cubic-bezier(0.32, 0, 0.2, 1)';

const headerIconButtonClass = cn(
  'inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-fg-muted transition-colors',
  'hover:bg-fg/5 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-40',
  APP_CHROME_NO_DRAG_CLASS,
);

function terminalDimensions(terminal: Terminal): { cols: number; rows: number } {
  return {
    cols: Math.min(500, Math.max(20, terminal.cols)),
    rows: Math.min(300, Math.max(5, terminal.rows)),
  };
}

function terminalTheme() {
  const styles = getComputedStyle(document.documentElement);
  const color = (name: string, fallback: string) => styles.getPropertyValue(name).trim() || fallback;
  return {
    background: color('--color-surface-terminal', '#ffffff'),
    foreground: color('--color-fg', '#111111'),
    cursor: color('--color-fg', '#111111'),
    cursorAccent: color('--color-surface-terminal', '#ffffff'),
    selectionBackground: 'rgba(128, 128, 128, 0.24)',
  };
}

function formatCwdDisplay(cwd: string): string {
  return cwd.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, '~');
}

function cwdBasename(cwd: string): string {
  const normalized = cwd.replace(/[\\/]+$/, '');
  if (!normalized) return cwd;
  const parts = normalized.split(/[\\/]/);
  return parts.at(-1) || normalized;
}

/** GPU-composited slide/fade motion with safe mid-flight interruption and keep-alive support. */
function useTerminalPanelMotion(
  ref: RefObject<HTMLElement | null>,
  open: boolean,
  hasOpened: boolean,
): { visible: boolean; exiting: boolean; animating: boolean } {
  const [phase, setPhase] = useState<'hidden' | 'open' | 'exiting'>(open ? 'open' : 'hidden');
  const [animating, setAnimating] = useState(false);
  const prevOpenRef = useRef(open);
  const interruptedRef = useRef<Keyframe | null>(null);

  useLayoutEffect(() => {
    if (!hasOpened) return;
    const node = ref.current;
    if (!node) return;

    const changed = prevOpenRef.current !== open;
    prevOpenRef.current = open;

    if (open && phase !== 'open') {
      setPhase('open');
    }

    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (reduce?.matches || typeof node.animate !== 'function') {
      interruptedRef.current = null;
      setAnimating(false);
      setPhase(open ? 'open' : 'hidden');
      return;
    }

    if (!changed && !(open && phase === 'open' && !animating)) {
      return;
    }
    // Only animate on initial mount when open, or when open state transitions.
    if (!changed && !open) return;

    let cancelled = false;
    if (!open) setPhase('exiting');
    setAnimating(true);

    const enterOffset = '28px';
    const exitOffset = '22px';
    const from = interruptedRef.current ?? (
      open
        ? { opacity: 0, transform: `translate3d(${enterOffset}, 0, 0)` }
        : { opacity: 1, transform: 'translate3d(0, 0, 0)' }
    );
    const to = open
      ? { opacity: 1, transform: 'translate3d(0, 0, 0)' }
      : { opacity: 0, transform: `translate3d(${exitOffset}, 0, 0)` };
    interruptedRef.current = null;

    const animation = node.animate([from, to], {
      duration: open ? ENTER_DURATION_MS : EXIT_DURATION_MS,
      easing: open ? ENTER_EASING : EXIT_EASING,
      fill: 'both',
    });

    void animation.finished
      .then(() => {
        if (cancelled) return;
        animation.cancel();
        setAnimating(false);
        if (!open) setPhase('hidden');
      })
      .catch(() => {
        if (!cancelled) setAnimating(false);
      });

    const onReduceChange = () => {
      if (!reduce?.matches) return;
      animation.cancel();
      setAnimating(false);
      if (!open) setPhase('hidden');
    };
    reduce?.addEventListener('change', onReduceChange);

    return () => {
      cancelled = true;
      if (animation.playState === 'running') {
        const computed = window.getComputedStyle(node);
        interruptedRef.current = {
          opacity: computed.opacity,
          transform: computed.transform === 'none' ? 'translate3d(0, 0, 0)' : computed.transform,
        };
      }
      animation.cancel();
      reduce?.removeEventListener('change', onReduceChange);
    };
    // Intentionally drive animations strictly on `open` transitions and first activation.
  }, [open, hasOpened, ref]);

  return {
    visible: open || phase === 'exiting',
    exiting: !open && phase === 'exiting',
    animating,
  };
}

type TerminalTabPaneProps = {
  conversationId: string;
  transcriptId: string;
  terminalKey: string;
  active: boolean;
  panelOpen: boolean;
  resizing: boolean;
  retryVersion: number;
  exitedTemplate: string;
  retryLabel: string;
  onCwdResolved: (terminalKey: string, cwd: string) => void;
  onRetry: () => void;
};

const TerminalTabPane = memo(function TerminalTabPane({
  conversationId,
  transcriptId,
  terminalKey,
  active,
  panelOpen,
  resizing,
  retryVersion,
  exitedTemplate,
  retryLabel,
  onCwdResolved,
  onRetry,
}: TerminalTabPaneProps) {
  const api = window.electronAPI?.terminal;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const terminalIdRef = useRef<string | null>(null);
  const lastSentSizeRef = useRef<{ cols: number; rows: number } | null>(null);
  const fitFrameRef = useRef<number | null>(null);
  const resizeTimerRef = useRef<number | null>(null);
  const activeVisibleRef = useRef(active && panelOpen);
  const resizingRef = useRef(resizing);
  const [error, setError] = useState<string | null>(null);

  activeVisibleRef.current = active && panelOpen;
  resizingRef.current = resizing;

  const commitPtyResize = useCallback((immediate: boolean) => {
    const terminal = terminalRef.current;
    const terminalId = terminalIdRef.current;
    if (!api || !terminal || !terminalId) return;
    const send = () => {
      if (resizeTimerRef.current !== null) {
        window.clearTimeout(resizeTimerRef.current);
        resizeTimerRef.current = null;
      }
      const currentId = terminalIdRef.current;
      const currentTerminal = terminalRef.current;
      if (!currentId || !currentTerminal) return;
      const next = terminalDimensions(currentTerminal);
      const prev = lastSentSizeRef.current;
      if (prev && prev.cols === next.cols && prev.rows === next.rows) return;
      lastSentSizeRef.current = next;
      void api.resize(currentId, next.cols, next.rows).catch(() => undefined);
    };
    if (immediate) {
      send();
      return;
    }
    if (resizeTimerRef.current !== null) window.clearTimeout(resizeTimerRef.current);
    resizeTimerRef.current = window.setTimeout(send, PTY_RESIZE_DEBOUNCE_MS);
  }, [api]);

  const scheduleFit = useCallback((immediateResize = false) => {
    if (fitFrameRef.current !== null) return;
    fitFrameRef.current = window.requestAnimationFrame(() => {
      fitFrameRef.current = null;
      if (!activeVisibleRef.current || !containerRef.current || !fitAddonRef.current) return;
      fitAddonRef.current.fit();
      commitPtyResize(immediateResize && !resizingRef.current);
    });
  }, [commitPtyResize]);

  useEffect(() => {
    if (!api || !containerRef.current) return;
    setError(null);
    const terminal = new Terminal({
      cursorBlink: true,
      cursorStyle: 'bar',
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      fontSize: 13,
      lineHeight: 1.35,
      minimumContrastRatio: 4.5,
      scrollback: 5_000,
      theme: terminalTheme(),
    });
    const fitAddon = new FitAddon();
    terminal.loadAddon(fitAddon);
    terminal.open(containerRef.current);
    terminalRef.current = terminal;
    fitAddonRef.current = fitAddon;
    lastSentSizeRef.current = null;

    const themeObserver = new MutationObserver(() => {
      terminal.options.theme = terminalTheme();
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'data-theme', 'data-color-scheme', 'style'],
    });

    let disposed = false;
    let creating = false;
    const pendingData: Array<{ terminalId: string; data: string; sequence: number }> = [];
    const removeData = api.onData((event) => {
      const activeId = terminalIdRef.current;
      if (!activeId) {
        pendingData.push(event);
      } else if (event.terminalId === activeId) {
        terminal.write(event.data);
      }
    });
    const removeExit = api.onExit((event) => {
      if (event.terminalId !== terminalIdRef.current) return;
      terminal.write(`\r\n\x1b[90m${exitedTemplate.replace('{{code}}', String(event.exitCode))}\x1b[0m\r\n`);
    });
    const removeError = api.onError((event) => {
      if (event.terminalId && event.terminalId !== terminalIdRef.current) return;
      setError(event.message);
    });
    const inputDisposable = terminal.onData((data) => {
      if (terminalIdRef.current) api.write(terminalIdRef.current, data);
    });

    const start = async () => {
      if (creating || disposed) return;
      creating = true;
      setError(null);
      try {
        fitAddon.fit();
        const initialSize = terminalDimensions(terminal);
        const descriptor = await api.create({
          conversationId,
          transcriptId,
          terminalKey,
          ...initialSize,
        });
        if (disposed) return;
        terminalIdRef.current = descriptor.terminalId;
        lastSentSizeRef.current = initialSize;
        if (descriptor.cwd) onCwdResolved(terminalKey, descriptor.cwd);
        if (descriptor.replay) terminal.write(descriptor.replay);
        for (const event of pendingData) {
          if (event.terminalId === descriptor.terminalId && event.sequence > descriptor.replaySequence) {
            terminal.write(event.data);
          }
        }
        pendingData.length = 0;
        if (activeVisibleRef.current) {
          fitAddon.fit();
          commitPtyResize(true);
          terminal.focus();
        }
      } catch (cause) {
        if (!disposed) {
          setError(cause instanceof Error ? cause.message : String(cause));
        }
      } finally {
        creating = false;
      }
    };

    const resizeObserver = new ResizeObserver(() => {
      if (!activeVisibleRef.current) return;
      scheduleFit(false);
    });
    resizeObserver.observe(containerRef.current);
    void start();

    return () => {
      disposed = true;
      if (fitFrameRef.current !== null) {
        window.cancelAnimationFrame(fitFrameRef.current);
        fitFrameRef.current = null;
      }
      if (resizeTimerRef.current !== null) {
        window.clearTimeout(resizeTimerRef.current);
        resizeTimerRef.current = null;
      }
      terminalIdRef.current = null;
      terminalRef.current = null;
      fitAddonRef.current = null;
      lastSentSizeRef.current = null;
      themeObserver.disconnect();
      resizeObserver.disconnect();
      inputDisposable.dispose();
      removeData();
      removeExit();
      removeError();
      terminal.dispose();
    };
  }, [api, commitPtyResize, conversationId, exitedTemplate, onCwdResolved, retryVersion, scheduleFit, terminalKey, transcriptId]);

  // Refit & focus smoothly whenever this tab becomes visible again (reopen or tab switch).
  useEffect(() => {
    if (!active || !panelOpen) return;
    scheduleFit(true);
    const frame = window.requestAnimationFrame(() => {
      if (activeVisibleRef.current) terminalRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [active, panelOpen, scheduleFit]);

  // Flush final PTY dimensions right when drag-resizing finishes.
  useEffect(() => {
    if (!resizing && active && panelOpen) {
      scheduleFit(true);
    }
  }, [active, panelOpen, resizing, scheduleFit]);

  return (
    <div
      hidden={!active}
      className={cn('relative h-full min-h-0 w-full flex-1', active ? 'flex flex-col' : 'hidden')}
    >
      <div ref={containerRef} className="chat-terminal-canvas h-full w-full overflow-hidden" />
      {error ? (
        <div className="absolute inset-x-3 bottom-3 rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger" role="alert">
          <span>{error}</span>
          <button
            type="button"
            className="ml-3 rounded px-2 py-1 font-medium underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            onClick={onRetry}
          >
            {retryLabel}
          </button>
        </div>
      ) : null}
    </div>
  );
});

export function ChatTerminalDock({
  conversationId,
  fullHeightHeader = true,
}: {
  conversationId: string;
  /** Align header height with top app chrome (56px) when docked beside the chat shell. */
  fullHeightHeader?: boolean;
}) {
  const language = useLocaleStore((state) => state.language);
  const m = messages(language).chat.terminal;
  const api = window.electronAPI?.terminal;
  const open = useTerminalPanelStore((state) => Boolean(state.openByConversationId[conversationId]));
  const width = useTerminalPanelStore((state) => state.width);
  const tabs = useTerminalPanelStore((state) => selectTerminalTabs(state.tabsByConversationId, conversationId));
  const terminalKey = useTerminalPanelStore((state) => state.activeTabKeyByConversationId[conversationId]);
  const closePanel = useTerminalPanelStore((state) => state.close);
  const addTerminal = useTerminalPanelStore((state) => state.addTerminal);
  const closeTerminal = useTerminalPanelStore((state) => state.closeTerminal);
  const setActiveTerminal = useTerminalPanelStore((state) => state.setActiveTerminal);
  const setWidth = useTerminalPanelStore((state) => state.setWidth);

  const sectionRef = useRef<HTMLElement | null>(null);
  const tabListRef = useRef<HTMLDivElement | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const [hasOpened, setHasOpened] = useState(open);
  if (open && !hasOpened) setHasOpened(true);

  const [transcriptId, setSessionId] = useState<string | null>(null);
  const [resolvingSession, setResolvingSession] = useState(true);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [retryVersion, setRetryVersion] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [resizing, setResizing] = useState(false);
  const [availableWidth, setAvailableWidth] = useState(() =>
    typeof window === 'undefined' ? 1440 : window.innerWidth,
  );
  const [cwdByTabKey, setCwdByTabKey] = useState<Record<string, string>>({});
  const [mountedTabKeys, setMountedTabKeys] = useState<string[]>(() => (terminalKey ? [terminalKey] : []));

  if (open && terminalKey && !mountedTabKeys.includes(terminalKey)) {
    setMountedTabKeys((prev) => (prev.includes(terminalKey) ? prev : [...prev, terminalKey]));
  }

  const { visible, exiting, animating } = useTerminalPanelMotion(sectionRef, open, hasOpened);
  const narrowOverlay = availableWidth < NARROW_OVERLAY_BREAKPOINT;
  const overlayExpanded = expanded || narrowOverlay;
  const effectiveWidth = clampTerminalWidth(width, availableWidth);
  const maxWidth = Math.max(
    TERMINAL_WIDTH_MIN,
    Math.min(TERMINAL_WIDTH_MAX, Math.floor(availableWidth * 0.72), Math.floor(availableWidth - TERMINAL_CHAT_MIN_WIDTH)),
  );
  const shortcutHint = terminalShortcutLabel(window.electronAPI?.platform);
  const activeCwd = terminalKey ? cwdByTabKey[terminalKey] : undefined;

  useEffect(() => () => dragCleanupRef.current?.(), []);

  useLayoutEffect(() => {
    if (!hasOpened) return;
    const parent = sectionRef.current?.parentElement;
    if (!parent) return;
    const update = () => {
      const next = parent.clientWidth || window.innerWidth;
      if (next > 0) setAvailableWidth(next);
    };
    update();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    observer?.observe(parent);
    window.addEventListener('resize', update);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', update);
    };
  }, [hasOpened]);

  useEffect(() => {
    if (!open) setExpanded(false);
  }, [open]);

  useEffect(() => {
    const tabList = tabListRef.current;
    if (!visible || !tabList) return;
    const revealActiveTab = () => {
      tabList.querySelector<HTMLElement>('[aria-selected="true"]')?.parentElement?.scrollIntoView?.({
        block: 'nearest',
        inline: 'nearest',
      });
    };
    revealActiveTab();
    const observer = new ResizeObserver(revealActiveTab);
    observer.observe(tabList);
    return () => observer.disconnect();
  }, [visible, terminalKey]);

  // Materialize & resolve session once on first open (or explicit retry), keeping it cached across Cmd+J toggles.
  useEffect(() => {
    if (!hasOpened || !api) {
      setSessionId(null);
      return;
    }
    let cancelled = false;
    setSessionId(null);
    setResolvingSession(true);
    setSessionError(null);
    const prepareSession = async () => {
      await new SessionManager().materialize(conversationId, 'session_resources');
      if (cancelled) return;
      return resolveSession({ conversationId });
    };
    void prepareSession()
      .then((resolved) => {
        if (cancelled || !resolved) return;
        setSessionId(resolved.transcriptId);
        setResolvingSession(false);
      })
      .catch((cause) => {
        if (cancelled) return;
        setResolvingSession(false);
        setSessionError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => {
      cancelled = true;
    };
  }, [api, hasOpened, conversationId, retryVersion]);

  const handleCwdResolved = useCallback((key: string, cwd: string) => {
    setCwdByTabKey((prev) => (prev[key] === cwd ? prev : { ...prev, [key]: cwd }));
  }, []);

  const handleRetry = useCallback(() => {
    setRetryVersion((value) => value + 1);
  }, []);

  const closeTerminalTab = useCallback((key: string) => {
    setMountedTabKeys((prev) => prev.filter((item) => item !== key));
    setCwdByTabKey((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    closeTerminal(conversationId, key);
    if (!api || !transcriptId) return;
    void api.dispose(transcriptId, key).catch((cause) => {
      setSessionError(cause instanceof Error ? cause.message : String(cause));
    });
  }, [api, closeTerminal, transcriptId, conversationId]);

  useEffect(() => {
    if (!open && getLastActiveRegion() === 'terminal') {
      setLastActiveRegion('main');
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && expanded && !event.defaultPrevented && sectionRef.current?.contains(document.activeElement)) {
        event.preventDefault();
        setExpanded(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [expanded, open]);

  useEffect(() => {
    if (!open) return;
    const onCloseActive = (event: Event) => {
      if (event.defaultPrevented) return;
      if (!isTerminalDockInteractionActive(sectionRef.current)) return;
      event.preventDefault();
      if (terminalKey) {
        const isLast = tabs.length <= 1;
        closeTerminalTab(terminalKey);
        if (isLast) {
          closePanel(conversationId);
          setLastActiveRegion('main');
          requestAnimationFrame(() => { focusPrimaryChatComposer(); });
        } else {
          setLastActiveRegion('terminal');
        }
        return;
      }
      closePanel(conversationId);
      setLastActiveRegion('main');
      requestAnimationFrame(() => { focusPrimaryChatComposer(); });
    };
    window.addEventListener(APP_CLOSE_ACTIVE_EVENT, onCloseActive);
    return () => window.removeEventListener(APP_CLOSE_ACTIVE_EVENT, onCloseActive);
  }, [closePanel, closeTerminalTab, conversationId, open, tabs.length, terminalKey]);

  const startResizeDrag = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || dragCleanupRef.current) return;
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = sectionRef.current?.getBoundingClientRect().width || effectiveWidth;
    const target = event.currentTarget;
    target.setPointerCapture?.(event.pointerId);
    setResizing(true);
    let committed = startWidth;

    const onMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== event.pointerId) return;
      committed = clampTerminalWidth(startWidth + startX - moveEvent.clientX, availableWidth);
      if (sectionRef.current) sectionRef.current.style.width = `${committed}px`;
    };
    const stop = (endEvent?: PointerEvent) => {
      if (endEvent && endEvent.pointerId !== event.pointerId) return;
      setWidth(committed, availableWidth);
      dragCleanupRef.current = null;
      setResizing(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
    };
    dragCleanupRef.current = stop;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
  }, [availableWidth, effectiveWidth, setWidth]);

  if (!api || !hasOpened) return null;

  const activeTabsToRender = tabs.filter((tab) => mountedTabKeys.includes(tab.key) || tab.key === terminalKey);
  const draggableHeader = fullHeightHeader && isElectronDarwin();

  return (
    <section
      ref={sectionRef}
      data-chat-terminal-dock=""
      data-terminal-side="right"
      data-animating={animating ? 'true' : undefined}
      aria-label={m.title}
      aria-hidden={!open}
      inert={!open}
      className={cn(
        'chat-terminal-panel relative h-full min-h-0 min-w-0 shrink-0 flex-col overflow-hidden border-l border-edge bg-surface-terminal',
        visible ? 'flex' : 'hidden',
        visible && overlayExpanded && 'absolute inset-0 z-40 w-full',
        exiting && !overlayExpanded && 'pointer-events-none absolute inset-y-0 right-0 z-40 shadow-popover',
      )}
      style={overlayExpanded ? undefined : { width: effectiveWidth }}
    >
      {!overlayExpanded ? (
        <div
          role="separator"
          aria-orientation="vertical"
          tabIndex={0}
          aria-label={m.resize}
          aria-valuemin={TERMINAL_WIDTH_MIN}
          aria-valuemax={maxWidth}
          aria-valuenow={Math.round(effectiveWidth)}
          className={cn(
            'absolute inset-y-0 left-0 z-20 w-2 -translate-x-1/2 cursor-col-resize touch-none transition-colors',
            'hover:bg-accent/20 focus-visible:bg-accent/30',
            resizing && 'bg-accent/25',
          )}
          onPointerDown={startResizeDrag}
          onKeyDown={(event) => {
            if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
              event.preventDefault();
              setWidth(effectiveWidth + (event.key === 'ArrowLeft' ? 24 : -24), availableWidth);
            }
          }}
        />
      ) : null}

      {resizing ? <div data-browser-occluder className="fixed inset-0 z-[120] cursor-col-resize" /> : null}

      <header
        className={cn(
          'flex shrink-0 items-center gap-1 border-b border-edge-subtle bg-surface-base/70 px-2.5',
          fullHeightHeader ? 'h-14' : 'h-11',
          draggableHeader && APP_CHROME_DRAG_CLASS,
        )}
      >
        <SlidingTabList
          ref={tabListRef}
          className={cn(
            'flex min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden',
            APP_CHROME_NO_DRAG_CLASS,
          )}
          role="tablist"
          aria-label={m.title}
          indicatorClassName="rounded-lg bg-fg/[0.06]"
        >
          {tabs.map((tab, index) => {
            const active = tab.key === terminalKey;
            const tabCwd = cwdByTabKey[tab.key];
            const label = tabCwd ? cwdBasename(tabCwd) : `${m.title} ${index + 1}`;
            return (
              <div
                key={tab.key}
                data-sliding-active={active}
                className={cn(
                  'group flex h-8 shrink-0 items-center rounded-lg transition-colors',
                  active
                    ? 'bg-fg/[0.06] text-fg'
                    : 'text-fg-muted hover:bg-fg/[0.04] hover:text-fg',
                )}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={active}
                  title={tabCwd ? formatCwdDisplay(tabCwd) : label}
                  className="flex h-full min-w-0 items-center gap-1.5 pl-2.5 pr-1 text-xs font-medium"
                  onClick={() => setActiveTerminal(conversationId, tab.key)}
                >
                  <SquareTerminal className="size-3.5 shrink-0 text-fg-muted" aria-hidden />
                  <span className="max-w-36 truncate">{label}</span>
                </button>
                <button
                  type="button"
                  className={cn(
                    'mr-1 rounded p-1 text-fg-muted transition-opacity hover:bg-fg/10 hover:text-fg',
                    !active && 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100',
                  )}
                  title={m.closeTab}
                  aria-label={`${m.closeTab} ${index + 1}`}
                  onClick={() => closeTerminalTab(tab.key)}
                >
                  <X className="size-3" aria-hidden />
                </button>
              </div>
            );
          })}
        </SlidingTabList>
        <button
          type="button"
          className={headerIconButtonClass}
          title={m.newTerminal}
          aria-label={m.newTerminal}
          disabled={tabs.length >= TERMINALS_PER_SESSION_MAX}
          onClick={() => addTerminal(conversationId)}
        >
          <Plus className="size-4" aria-hidden />
        </button>
        <span className="flex-1" />
        {!narrowOverlay ? (
          <button
            type="button"
            className={headerIconButtonClass}
            title={expanded ? m.restore : m.expand}
            aria-label={expanded ? m.restore : m.expand}
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? <Minimize2 className="size-3.5" aria-hidden /> : <Maximize2 className="size-3.5" aria-hidden />}
          </button>
        ) : null}
        <button
          type="button"
          className={headerIconButtonClass}
          title={`${m.hide} (${shortcutHint})`}
          aria-label={m.hide}
          onClick={() => closePanel(conversationId)}
        >
          <PanelRight className="size-4" aria-hidden />
        </button>
      </header>

      {activeCwd && terminalKey ? (
        <div
          data-terminal-cwd-bar=""
          className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-edge-subtle/70 bg-surface-terminal px-4"
        >
          <span className="min-w-0 truncate font-mono text-xs font-medium text-fg-muted" title={activeCwd}>
            {formatCwdDisplay(activeCwd)}
          </span>
        </div>
      ) : null}

      {!terminalKey ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 text-sm text-fg-muted">
          <span>{m.noTerminals}</span>
          <Button variant="secondary" onClick={() => addTerminal(conversationId)}>
            <Plus className="size-4" aria-hidden />
            {m.newTerminal}
          </Button>
        </div>
      ) : !transcriptId && resolvingSession ? (
        <div className="min-h-0 flex-1 space-y-3 px-4 pt-3" aria-busy="true" aria-label={m.preparing}>
          <Skeleton className="h-3 w-52 max-w-full bg-fg/5" />
          <Skeleton className="h-3 w-36 max-w-full bg-fg/5" />
        </div>
      ) : !transcriptId && sessionError ? (
        <div className="relative min-h-0 flex-1 px-4 pt-3 pb-3">
          <div className="rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger" role="alert">
            <span>{sessionError}</span>
            <button
              type="button"
              className="ml-3 rounded px-2 py-1 font-medium underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              onClick={handleRetry}
            >
              {m.retry}
            </button>
          </div>
        </div>
      ) : transcriptId ? (
        <div className="relative flex min-h-0 flex-1 flex-col px-4 pt-2 pb-3">
          {activeTabsToRender.map((tab) => (
            <TerminalTabPane
              key={tab.key}
              conversationId={conversationId}
              transcriptId={transcriptId}
              terminalKey={tab.key}
              active={tab.key === terminalKey}
              panelOpen={open}
              resizing={resizing}
              retryVersion={retryVersion}
              exitedTemplate={m.exited}
              retryLabel={m.retry}
              onCwdResolved={handleCwdResolved}
              onRetry={handleRetry}
            />
          ))}
          {sessionError ? (
            <div className="absolute inset-x-3 bottom-3 rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger" role="alert">
              <span>{sessionError}</span>
              <button
                type="button"
                className="ml-3 rounded px-2 py-1 font-medium underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                onClick={handleRetry}
              >
                {m.retry}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
