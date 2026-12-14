import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { Plus, SquareTerminal, X } from 'lucide-react';
import { type CSSProperties, useCallback, useEffect, useRef, useState } from 'react';

import { SlidingTabList } from '@/components/ui/sliding-tab-list';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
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
import { useLocaleStore } from '@/stores/locale-store';
import {
  clampTerminalHeight,
  selectTerminalTabs,
  TERMINALS_PER_SESSION_MAX,
  useTerminalPanelStore,
} from '@/stores/terminal-panel-store';

import './chat-terminal-dock.css';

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

export function ChatTerminalDock({ conversationId }: { conversationId: string }) {
  const language = useLocaleStore((state) => state.language);
  const m = messages(language).chat.terminal;
  const api = window.electronAPI?.terminal;
  const open = useTerminalPanelStore((state) => Boolean(state.openByConversationId[conversationId]));
  const height = useTerminalPanelStore((state) => state.height);
  const tabs = useTerminalPanelStore((state) => selectTerminalTabs(state.tabsByConversationId, conversationId));
  const terminalKey = useTerminalPanelStore((state) => state.activeTabKeyByConversationId[conversationId]);
  const closePanel = useTerminalPanelStore((state) => state.close);
  const addTerminal = useTerminalPanelStore((state) => state.addTerminal);
  const closeTerminal = useTerminalPanelStore((state) => state.closeTerminal);
  const setActiveTerminal = useTerminalPanelStore((state) => state.setActiveTerminal);
  const setHeight = useTerminalPanelStore((state) => state.setHeight);
  const sectionRef = useRef<HTMLElement | null>(null);
  const tabListRef = useRef<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const terminalIdRef = useRef<string | null>(null);
  const resizeDragRef = useRef<{ startY: number; startHeight: number } | null>(null);
  const [transcriptId, setSessionId] = useState<string | null>(null);
  const [resolvingSession, setResolvingSession] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retryVersion, setRetryVersion] = useState(0);
  const [rendered, setRendered] = useState(open);
  const [entering, setEntering] = useState(open);
  const [closing, setClosing] = useState(false);

  useEffect(() => {
    if (open) {
      setRendered(true);
      setEntering(true);
      setClosing(false);
      return;
    }
    if (!rendered) return;
    setEntering(false);
    setClosing(true);
    const timer = window.setTimeout(() => {
      setRendered(false);
      setClosing(false);
    }, 200);
    return () => window.clearTimeout(timer);
  }, [open, rendered]);

  useEffect(() => {
    const tabList = tabListRef.current;
    if (!rendered || !tabList) return;
    const revealActiveTab = () => {
      tabList.querySelector<HTMLElement>('[aria-selected="true"]')?.parentElement?.scrollIntoView({
        block: 'nearest', inline: 'nearest',
      });
    };
    revealActiveTab();
    const observer = new ResizeObserver(revealActiveTab);
    observer.observe(tabList);
    return () => observer.disconnect();
  }, [rendered, terminalKey]);

  useEffect(() => {
    if (!rendered || !api) {
      setSessionId(null);
      return;
    }
    let cancelled = false;
    setSessionId(null);
    setResolvingSession(true);
    setError(null);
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
        setError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => {
      cancelled = true;
    };
  }, [api, rendered, conversationId, retryVersion]);

  useEffect(() => {
    if (!rendered || !api || !transcriptId || !terminalKey || !containerRef.current) return;
    setError(null);
    const terminal = new Terminal({
      cursorBlink: true,
      cursorStyle: 'bar',
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      fontSize: 13,
      lineHeight: 1.25,
      minimumContrastRatio: 4.5,
      scrollback: 5_000,
      theme: terminalTheme(),
    });
    const fitAddon = new FitAddon();
    terminal.loadAddon(fitAddon);
    terminal.open(containerRef.current);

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
      terminal.write(`\r\n\x1b[90m${m.exited.replace('{{code}}', String(event.exitCode))}\x1b[0m\r\n`);
    });
    const removeError = api.onError((event) => {
      if (event.terminalId && event.terminalId !== terminalIdRef.current) return;
      setError(event.message);
    });
    const inputDisposable = terminal.onData((data) => {
      if (terminalIdRef.current) api.write(terminalIdRef.current, data);
    });

    const fitAndResize = () => {
      if (disposed || !containerRef.current) return;
      fitAddon.fit();
      const terminalId = terminalIdRef.current;
      if (!terminalId) return;
      const { cols, rows } = terminalDimensions(terminal);
      void api.resize(terminalId, cols, rows).catch(() => undefined);
    };

    const start = async () => {
      if (creating || disposed) return;
      creating = true;
      setError(null);
      try {
        fitAddon.fit();
        const descriptor = await api.create({
          conversationId,
          transcriptId,
          terminalKey,
          ...terminalDimensions(terminal),
        });
        if (disposed) return;
        terminalIdRef.current = descriptor.terminalId;
        if (descriptor.replay) terminal.write(descriptor.replay);
        for (const event of pendingData) {
          if (event.terminalId === descriptor.terminalId && event.sequence > descriptor.replaySequence) {
            terminal.write(event.data);
          }
        }
        pendingData.length = 0;
        fitAndResize();
        terminal.focus();
      } catch (cause) {
        if (!disposed) {
          setError(cause instanceof Error ? cause.message : String(cause));
        }
      } finally {
        creating = false;
      }
    };

    const resizeObserver = new ResizeObserver(fitAndResize);
    resizeObserver.observe(containerRef.current);
    void start();

    return () => {
      disposed = true;
      terminalIdRef.current = null;
      themeObserver.disconnect();
      resizeObserver.disconnect();
      inputDisposable.dispose();
      removeData();
      removeExit();
      removeError();
      terminal.dispose();
    };
  }, [api, m.exited, rendered, transcriptId, conversationId, terminalKey, retryVersion]);

  const closeTerminalTab = useCallback((key: string) => {
    closeTerminal(conversationId, key);
    if (!api || !transcriptId) return;
    void api.dispose(transcriptId, key).catch((cause) => {
      setError(cause instanceof Error ? cause.message : String(cause));
    });
  }, [api, closeTerminal, transcriptId, conversationId]);

  useEffect(() => {
    if (!open && getLastActiveRegion() === 'terminal') {
      setLastActiveRegion('main');
    }
  }, [open]);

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

  if (!api || !rendered) return null;

  return (
    <section
      ref={sectionRef}
      data-chat-terminal-dock=""
      className={`relative flex min-w-0 w-full shrink-0 flex-col overflow-hidden border-t border-edge bg-surface-terminal ${closing ? 'terminal-dock-exit pointer-events-none' : entering ? 'terminal-dock-enter' : ''}`}
      style={{
        height,
        '--terminal-dock-height': `${height}px`,
      } as CSSProperties}
      aria-label={m.title}
      onAnimationEnd={(event) => {
        if (event.currentTarget === event.target && !closing) setEntering(false);
      }}
    >
      <div
        className="absolute inset-x-0 top-0 z-10 h-1 cursor-row-resize"
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          resizeDragRef.current = { startY: event.clientY, startHeight: height };
        }}
        onPointerMove={(event) => {
          const drag = resizeDragRef.current;
          if (drag) setHeight(clampTerminalHeight(drag.startHeight + drag.startY - event.clientY));
        }}
        onPointerUp={() => {
          resizeDragRef.current = null;
        }}
        onPointerCancel={() => {
          resizeDragRef.current = null;
        }}
      />
      <header className="flex h-11 shrink-0 items-center gap-1 px-3">
        <SlidingTabList ref={tabListRef} className="flex min-w-0 items-center gap-1 overflow-x-auto" role="tablist" aria-label={m.title} indicatorClassName="rounded-lg bg-fg/5">
          {tabs.map((tab, index) => {
            const active = tab.key === terminalKey;
            return (
              <div
                key={tab.key}
                data-sliding-active={active}
                className={active
                  ? 'flex h-8 shrink-0 items-center rounded-lg bg-fg/5 text-fg'
                  : 'flex h-8 shrink-0 items-center rounded-lg text-fg-muted hover:bg-fg/5 hover:text-fg'}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className="flex h-full min-w-0 items-center gap-2 pl-2 text-xs"
                  onClick={() => setActiveTerminal(conversationId, tab.key)}
                >
                  <SquareTerminal className="size-3.5 shrink-0" />
                  <span className="max-w-32 truncate">{m.title} {index + 1}</span>
                </button>
                <button
                  type="button"
                  className="mx-1 rounded p-1 text-fg-muted hover:bg-fg/10 hover:text-fg"
                  title={m.closeTab}
                  aria-label={`${m.closeTab} ${index + 1}`}
                  onClick={() => closeTerminalTab(tab.key)}
                >
                  <X className="size-3" />
                </button>
              </div>
            );
          })}
        </SlidingTabList>
        <button
          type="button"
          className="shrink-0 rounded p-1.5 text-fg-muted hover:bg-fg/5 hover:text-fg disabled:opacity-40"
          title={m.newTerminal}
          aria-label={m.newTerminal}
          disabled={tabs.length >= TERMINALS_PER_SESSION_MAX}
          onClick={() => addTerminal(conversationId)}
        >
          <Plus className="size-4" />
        </button>
        <span className="flex-1" />
        <button type="button" className="shrink-0 rounded p-1.5 text-fg-muted hover:bg-fg/5 hover:text-fg" title={m.hide} onClick={() => closePanel(conversationId)}><X className="size-3.5" /></button>
      </header>
      {!terminalKey ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 text-sm text-fg-muted">
          <span>{m.noTerminals}</span>
          <Button variant="secondary" onClick={() => addTerminal(conversationId)}>
            <Plus className="size-4" />
            {m.newTerminal}
          </Button>
        </div>
      ) : !transcriptId && resolvingSession ? (
        <div className="min-h-0 flex-1 space-y-3 px-4 pt-1" aria-busy="true" aria-label={m.preparing}>
          <Skeleton className="h-3 w-52 max-w-full bg-fg/5" />
          <Skeleton className="h-3 w-32 max-w-full bg-fg/5" />
        </div>
      ) : (
        <div className="relative min-h-0 flex-1 px-4 pt-1 pb-3">
          <div ref={containerRef} className="h-full w-full overflow-hidden" />
          {error ? (
            <div className="absolute inset-x-3 bottom-3 rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger" role="alert">
              <span>{error}</span>
              <button type="button" className="ml-3 rounded px-2 py-1 font-medium underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent" onClick={() => setRetryVersion(value => value + 1)}>{m.retry}</button>
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}
