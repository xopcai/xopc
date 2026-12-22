import { ExternalLink, Loader2, MessageSquarePlus } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import useSWR from 'swr';

import { Button } from '@/components/ui/button';
import { PopoverSelect } from '@/components/ui/popover-select';
import { ChatPage } from '@/features/chat/chat-page';
import { SessionManager } from '@/features/chat/session/session-manager';
import { listSessions } from '@/features/sessions/session-api';
import { cn } from '@/lib/cn';
import { useLocaleStore } from '@/stores/locale-store';

export function LiveDebugPane({
  initialConversationId,
  onConversationChange,
  onRunStarted,
  onRunSettled,
}: {
  initialConversationId?: string;
  onConversationChange?: (conversationId: string) => void;
  onRunStarted: (info: { runId: string; conversationId: string }) => void;
  onRunSettled: (info: { runId: string; conversationId: string }) => void;
}) {
  const zh = useLocaleStore((s) => s.language) === 'zh';
  const t = useCallback((en: string, cn: string) => (zh ? cn : en), [zh]);

  const sessions = useSWR(
    'workbench-live-sessions',
    () => listSessions({ limit: 30, offset: 0 }),
    { keepPreviousData: true },
  );
  const [conversationId, setConversationId] = useState(initialConversationId ?? '');
  const [autoFollowAny, setAutoFollowAny] = useState(true);
  const [creatingSession, setCreatingSession] = useState(false);
  const [running, setRunning] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const activeConvRef = useRef(conversationId);
  activeConvRef.current = conversationId;
  const activeRunIdRef = useRef<string | null>(null);
  const autoFollowRef = useRef(autoFollowAny);
  autoFollowRef.current = autoFollowAny;
  const onConversationChangeRef = useRef(onConversationChange);
  onConversationChangeRef.current = onConversationChange;
  const onRunStartedRef = useRef(onRunStarted);
  onRunStartedRef.current = onRunStarted;
  const onRunSettledRef = useRef(onRunSettled);
  onRunSettledRef.current = onRunSettled;
  const mutateSessionsRef = useRef(sessions.mutate);
  mutateSessionsRef.current = sessions.mutate;

  // Auto-select latest session on initial open when no conversationId is provided.
  useEffect(() => {
    if (!conversationId && sessions.data?.items?.length) {
      setConversationId(sessions.data.items[0].key);
    }
  }, [conversationId, sessions.data]);

  useEffect(() => {
    if (conversationId) {
      onConversationChangeRef.current?.(conversationId);
    }
  }, [conversationId]);

  // Listen to gateway realtime run events so the right-hand trajectory inspector stays synced live.
  useEffect(() => {
    const onStartedEvent = (raw: Event) => {
      const detail = (raw as CustomEvent<{ runId?: string; conversationId?: string }>).detail;
      if (!detail?.runId || !detail?.conversationId) return;
      if (!autoFollowRef.current && detail.conversationId !== activeConvRef.current) return;
      if (detail.conversationId !== activeConvRef.current) {
        setConversationId(detail.conversationId);
      }
      activeRunIdRef.current = detail.runId;
      setRunning(true);
      onRunStartedRef.current({ runId: detail.runId, conversationId: detail.conversationId });
    };

    const onEndedEvent = (raw: Event) => {
      const detail = (raw as CustomEvent<{ runId?: string; conversationId?: string }>).detail;
      const finishedConv = detail?.conversationId ?? activeConvRef.current;
      if (!detail?.runId || !finishedConv) return;
      if (!autoFollowRef.current && finishedConv !== activeConvRef.current) return;
      if (activeRunIdRef.current === detail.runId) {
        activeRunIdRef.current = null;
      }
      setRunning(false);
      onRunSettledRef.current({ runId: detail.runId, conversationId: finishedConv });
      void mutateSessionsRef.current();
    };

    window.addEventListener('run-started', onStartedEvent);
    window.addEventListener('run-completed', onEndedEvent);
    window.addEventListener('agent-run-ended', onEndedEvent);
    return () => {
      window.removeEventListener('run-started', onStartedEvent);
      window.removeEventListener('run-completed', onEndedEvent);
      window.removeEventListener('agent-run-ended', onEndedEvent);
    };
  }, []);

  const handleCreateSession = async () => {
    setCreatingSession(true);
    setErrorMsg(null);
    try {
      const manager = new SessionManager();
      const created = await manager.createSession({ temporary: true });
      setConversationId(created.key);
      void sessions.mutate();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('Failed to create debug session', '创建调试会话失败'));
    } finally {
      setCreatingSession(false);
    }
  };

  const sessionOptions = [
    ...(conversationId && !sessions.data?.items?.some((s) => s.key === conversationId)
      ? [{ value: conversationId, label: `${t('Debug session', '调试会话')} (${conversationId.slice(0, 8)})` }]
      : []),
    ...(sessions.data?.items ?? []).map((s) => ({
      value: s.key,
      label: `${s.name || s.key.slice(0, 12)} · ${s.agentId ?? 'main'}`,
    })),
  ];

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface-panel">
      {/* Compact Session Selector & Auto-follow Header */}
      <div className="shrink-0 space-y-2 border-b border-edge-subtle px-3 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-fg">
            <span
              className={cn(
                'size-2 rounded-full',
                running ? 'animate-pulse bg-accent' : 'bg-fg-subtle/50',
              )}
              aria-hidden
            />
            <span>{t('Live Chat', '实时交互台')}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-fg-muted">
              <input
                type="checkbox"
                checked={autoFollowAny}
                onChange={(e) => setAutoFollowAny(e.target.checked)}
                className="rounded border-edge accent-[var(--color-accent)]"
              />
              {t('Auto-follow', '自动跟随')}
            </label>
            {conversationId && (
              <Button
                asChild
                variant="ghost"
                className="size-6 rounded-md p-0 text-fg-muted hover:text-fg"
                title={t('Open chat full screen', '全屏打开对话')}
              >
                <Link to={`/chat/${encodeURIComponent(conversationId)}`} aria-label={t('Open chat full screen', '全屏打开对话')}>
                  <ExternalLink className="size-3.5" aria-hidden />
                </Link>
              </Button>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <div className="min-w-0 flex-1">
            <PopoverSelect
              value={conversationId}
              onChange={(val) => {
                setConversationId(val);
                setErrorMsg(null);
              }}
              allowEmpty={false}
              placeholder={t('Select session…', '选择会话…')}
              options={sessionOptions}
            />
          </div>
          <Button
            variant="secondary"
            disabled={creatingSession}
            onClick={() => void handleCreateSession()}
            className="h-8 shrink-0 rounded-lg px-2.5 text-xs"
            title={t('Create temporary debug session', '新建临时调试会话')}
          >
            {creatingSession
              ? <Loader2 className="size-3.5 animate-spin" aria-hidden />
              : <MessageSquarePlus className="size-3.5" aria-hidden />}
            <span>{t('New', '新建')}</span>
          </Button>
        </div>

        {errorMsg && (
          <p className="text-[11px] text-danger-fg" role="alert">
            {errorMsg}
          </p>
        )}
      </div>

      {/* Embedded Full-Featured ChatPage (same pattern as TaskDetailView) */}
      <div className="min-h-0 flex-1 overflow-hidden">
        {conversationId ? (
          <ChatPage
            key={conversationId}
            embedded
            conversationId={conversationId}
            onRunningChange={setRunning}
            onRunSettled={() => {
              const settledRunId = activeRunIdRef.current;
              if (settledRunId) {
                onRunSettledRef.current({ runId: settledRunId, conversationId });
              }
              void mutateSessionsRef.current();
            }}
          />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
            <p className="text-xs text-fg-muted">
              {t('Select an existing session or create a temporary debug session.', '选择一个已有会话，或新建临时调试会话开始对话。')}
            </p>
            <Button
              variant="primary"
              disabled={creatingSession}
              onClick={() => void handleCreateSession()}
              className="h-8 rounded-lg px-3 text-xs"
            >
              {creatingSession
                ? <Loader2 className="size-3.5 animate-spin" aria-hidden />
                : <MessageSquarePlus className="size-3.5" aria-hidden />}
              <span>{t('New Debug Session', '新建调试会话')}</span>
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
