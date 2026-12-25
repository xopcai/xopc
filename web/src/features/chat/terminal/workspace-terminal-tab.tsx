import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { memo, useCallback, useContext, useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { SessionManager } from '@/features/chat/session/session-manager';
import { WorkspaceTreeControlContext } from '@/features/right-workspace/workspace-context';
import { resolveSession } from '@/features/sessions/session-api';
import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { isElectron } from '@/lib/electron-env';
import { useLocaleStore } from '@/stores/locale-store';
import { useRightWorkspaceStore, type TerminalTab } from '@/stores/right-workspace-store';

import { matchesTerminalShortcut } from './terminal-shortcut';
import {
  clearDisposedWorkspaceTerminal,
  formatTerminalCwd,
  isWorkspaceTerminalDisposed,
  registerWorkspaceTerminalTranscript,
} from './workspace-terminal-registry';
import './chat-terminal-dock.css';

const PTY_RESIZE_DEBOUNCE_MS = 40;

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

/** Returns true for workspace-level shortcuts that must bubble to window instead of writing into PTY. */
function isWorkspaceShortcutEvent(event: KeyboardEvent, platform: string | undefined): boolean {
  if (matchesTerminalShortcut(event, platform)) return true;
  const isMac = platform ? platform === 'darwin' : /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
  const key = event.key.toLowerCase();
  // Cmd/Ctrl+T (new workspace tab) or Cmd/Ctrl+W (close active tab)
  if (!event.altKey && !event.shiftKey && (key === 't' || key === 'w')) {
    if (isMac ? (event.metaKey && !event.ctrlKey) : (isElectron() && event.ctrlKey && !event.metaKey)) {
      return true;
    }
  }
  // Tab cycling: Cmd+Shift+[ / ] on macOS, Ctrl+PageUp / PageDown elsewhere
  if (isMac && event.metaKey && event.shiftKey && !event.ctrlKey && !event.altKey
    && (event.code === 'BracketLeft' || event.code === 'BracketRight' || event.key === '[' || event.key === ']' || event.key === '{' || event.key === '}')) {
    return true;
  }
  if (!isMac && event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey
    && (event.key === 'PageUp' || event.key === 'PageDown')) {
    return true;
  }
  return false;
}

function isTabStillInWorkspace(tabId: string): boolean {
  return Object.values(useRightWorkspaceStore.getState().panes).some((pane) =>
    pane.tabs.some((tab) => tab.id === tabId),
  );
}

type TerminalCanvasProps = {
  tabId: string;
  conversationId: string;
  transcriptId: string;
  terminalKey: string;
  active: boolean;
  resizing: boolean;
  retryVersion: number;
  exitedTemplate: string;
  retryLabel: string;
  onCwdResolved: (cwd: string) => void;
  onRetry: () => void;
};

const TerminalCanvas = memo(function TerminalCanvas({
  tabId,
  conversationId,
  transcriptId,
  terminalKey,
  active,
  resizing,
  retryVersion,
  exitedTemplate,
  retryLabel,
  onCwdResolved,
  onRetry,
}: TerminalCanvasProps) {
  const api = window.electronAPI?.terminal;
  const platform = window.electronAPI?.platform;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const terminalIdRef = useRef<string | null>(null);
  const lastSentSizeRef = useRef<{ cols: number; rows: number } | null>(null);
  const fitFrameRef = useRef<number | null>(null);
  const resizeTimerRef = useRef<number | null>(null);
  const activeRef = useRef(active);
  const resizingRef = useRef(resizing);
  const onCwdResolvedRef = useRef(onCwdResolved);
  const exitedTemplateRef = useRef(exitedTemplate);
  const [error, setError] = useState<string | null>(null);

  activeRef.current = active;
  resizingRef.current = resizing;
  onCwdResolvedRef.current = onCwdResolved;
  exitedTemplateRef.current = exitedTemplate;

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
      if (!activeRef.current || !containerRef.current || !fitAddonRef.current) return;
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
    terminal.attachCustomKeyEventHandler?.((event) => {
      if (isWorkspaceShortcutEvent(event, platform)) return false;
      return true;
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
      terminal.write(`\r\n\x1b[90m${exitedTemplateRef.current.replace('{{code}}', String(event.exitCode))}\x1b[0m\r\n`);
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
        if (disposed) {
          if (!isTabStillInWorkspace(tabId) || isWorkspaceTerminalDisposed(terminalKey)) {
            clearDisposedWorkspaceTerminal(terminalKey);
            void api.dispose(transcriptId, terminalKey).catch(() => undefined);
          }
          return;
        }
        terminalIdRef.current = descriptor.terminalId;
        lastSentSizeRef.current = initialSize;
        if (descriptor.cwd) onCwdResolvedRef.current(descriptor.cwd);
        if (descriptor.replay) terminal.write(descriptor.replay);
        for (const event of pendingData) {
          if (event.terminalId === descriptor.terminalId && event.sequence > descriptor.replaySequence) {
            terminal.write(event.data);
          }
        }
        pendingData.length = 0;
        if (activeRef.current) {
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
      if (!activeRef.current) return;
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
  }, [api, commitPtyResize, conversationId, platform, retryVersion, scheduleFit, tabId, terminalKey, transcriptId]);

  useEffect(() => {
    if (!active) return;
    scheduleFit(true);
    const frame = window.requestAnimationFrame(() => {
      if (activeRef.current) terminalRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [active, scheduleFit]);

  useEffect(() => {
    if (!resizing && active) {
      scheduleFit(true);
    }
  }, [active, resizing, scheduleFit]);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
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

export function WorkspaceTerminalTab({
  tab,
  conversationId,
  active,
  visible = active,
  resizing = false,
  onCwdResolved,
}: {
  tab: TerminalTab;
  conversationId: string;
  active: boolean;
  /** Keeps the terminal painted during workspace exit animations without stealing focus. */
  visible?: boolean;
  resizing?: boolean;
  onCwdResolved: (tabId: string, cwd: string) => void;
}) {
  const language = useLocaleStore((state) => state.language);
  const m = messages(language).chat.terminal;
  const api = window.electronAPI?.terminal;
  const treeControl = useContext(WorkspaceTreeControlContext);

  const [transcriptId, setTranscriptId] = useState<string | null>(null);
  const [resolvingSession, setResolvingSession] = useState(true);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [retryVersion, setRetryVersion] = useState(0);
  const [cwd, setCwd] = useState<string | undefined>(tab.cwd);

  useEffect(() => {
    if (!api) {
      setTranscriptId(null);
      return;
    }
    let cancelled = false;
    setTranscriptId(null);
    setResolvingSession(true);
    setSessionError(null);
    const prepareSession = async () => {
      await new SessionManager().materialize(conversationId, 'session_resources');
      if (cancelled) return;
      return resolveSession({ conversationId });
    };
    void prepareSession()
      .then((resolved) => {
        if (cancelled) {
          clearDisposedWorkspaceTerminal(tab.terminalKey);
          return;
        }
        if (!resolved) return;
        registerWorkspaceTerminalTranscript(tab.terminalKey, resolved.transcriptId);
        setTranscriptId(resolved.transcriptId);
        setResolvingSession(false);
      })
      .catch((cause) => {
        if (cancelled) {
          clearDisposedWorkspaceTerminal(tab.terminalKey);
          return;
        }
        setResolvingSession(false);
        setSessionError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => {
      cancelled = true;
    };
  }, [api, conversationId, retryVersion, tab.terminalKey]);

  const handleCwdResolved = useCallback((nextCwd: string) => {
    setCwd(nextCwd);
    onCwdResolved(tab.id, nextCwd);
  }, [onCwdResolved, tab.id]);

  const handleRetry = useCallback(() => {
    setRetryVersion((value) => value + 1);
  }, []);

  if (!api) return null;

  const displayCwd = cwd ?? tab.cwd;

  return (
    <div
      hidden={!visible}
      data-workspace-terminal-tab={tab.terminalKey}
      className={cn(
        'min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-surface-terminal',
        visible ? 'flex' : 'hidden',
      )}
    >
      {displayCwd || treeControl ? (
        <div
          data-terminal-cwd-bar=""
          className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-edge-subtle/70 bg-surface-terminal px-3"
        >
          <span
            className="min-w-0 truncate font-mono text-xs font-medium text-fg-muted"
            title={displayCwd}
          >
            {displayCwd ? formatTerminalCwd(displayCwd) : m.title}
          </span>
          {treeControl?.button}
        </div>
      ) : null}

      {sessionError ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center text-sm text-danger" role="alert">
          <span className="max-w-md break-words">{sessionError}</span>
          <Button type="button" variant="secondary" onClick={handleRetry}>
            {m.retry}
          </Button>
        </div>
      ) : resolvingSession || !transcriptId ? (
        <div className="flex flex-1 flex-col gap-3 px-4 py-4" aria-busy="true" aria-label={m.preparing}>
          <Skeleton className="h-3.5 w-44" />
          <Skeleton className="h-3.5 w-64" />
          <Skeleton className="h-3.5 w-32" />
        </div>
      ) : (
        <div className="relative flex min-h-0 flex-1 flex-col bg-surface-terminal px-3.5 py-2.5">
          <TerminalCanvas
            tabId={tab.id}
            conversationId={conversationId}
            transcriptId={transcriptId}
            terminalKey={tab.terminalKey}
            active={active}
            resizing={resizing}
            retryVersion={retryVersion}
            exitedTemplate={m.exited}
            retryLabel={m.retry}
            onCwdResolved={handleCwdResolved}
            onRetry={handleRetry}
          />
        </div>
      )}
    </div>
  );
}
