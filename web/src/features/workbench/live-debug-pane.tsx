import {
  Activity,
  Brain,
  CheckCircle2,
  Loader2,
  MessageSquarePlus,
  Send,
  Square,
  Wrench,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import useSWR from 'swr';

import { MarkdownView } from '@/components/markdown/markdown-view';
import { Button } from '@/components/ui/button';
import { PopoverSelect } from '@/components/ui/popover-select';
import { Skeleton } from '@/components/ui/skeleton';
import { MessageSender, type MessagingCallbacks } from '@/features/chat/messages/message-sender';
import { patchSessionAgentConfigView } from '@/features/chat/session/patch-session-agent-config-view';
import { SessionManager } from '@/features/chat/session/session-manager';
import { subscribeRealtimeTopic } from '@/features/gateway/gateway-realtime';
import { listSessions } from '@/features/sessions/session-api';
import { cn } from '@/lib/cn';
import { apiFetch } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { useLocaleStore } from '@/stores/locale-store';
import { formatDuration } from './workbench-projection';

export interface LiveToolItem {
  toolCallId: string;
  toolName: string;
  status: 'running' | 'success' | 'error';
  args?: unknown;
  result?: unknown;
  startedAt: number;
  durationMs?: number;
}

export interface LiveRunFeedItem {
  id: string;
  timestamp: number;
  kind: 'user' | 'thinking' | 'tool' | 'assistant' | 'system' | 'error';
  messageId?: string;
  text?: string;
  tool?: LiveToolItem;
}

function summarizeToolResult(result: unknown): string | undefined {
  if (typeof result === 'string') return result.slice(0, 300);
  if (!result || typeof result !== 'object') return undefined;
  const rec = result as Record<string, unknown>;
  if (Array.isArray(rec.content)) {
    const texts = rec.content
      .filter((b): b is { type: string; text: string } => Boolean(b && typeof b === 'object' && (b as { type?: unknown }).type === 'text' && typeof (b as { text?: unknown }).text === 'string'))
      .map((b) => b.text);
    if (texts.length) return texts.join('\n').slice(0, 300);
  }
  try {
    return JSON.stringify(result).slice(0, 300);
  } catch {
    return undefined;
  }
}

/** Idempotent offset-aware delta merge prevents duplicated chunks on replay/resume. */
function mergeStreamText(existing: string, delta: string, offset?: number): string {
  if (!delta) return existing;
  if (typeof offset === 'number' && Number.isFinite(offset) && offset >= 0) {
    if (offset <= existing.length) {
      if (existing.slice(offset, offset + delta.length) === delta) {
        return existing;
      }
      return existing.slice(0, offset) + delta;
    }
  }
  return existing + delta;
}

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

  const sessions = useSWR('workbench-live-sessions', () => listSessions({ limit: 30, offset: 0 }));
  const [conversationId, setConversationId] = useState(initialConversationId ?? '');
  const [prompt, setPrompt] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [externalRunId, setExternalRunId] = useState<string | null>(null);
  const [activePhase, setActivePhase] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [feed, setFeed] = useState<LiveRunFeedItem[]>([]);
  const [autoFollowAny, setAutoFollowAny] = useState(true);
  const [creatingSession, setCreatingSession] = useState(false);

  const feedEndRef = useRef<HTMLDivElement>(null);
  const senderRef = useRef<MessageSender | null>(null);
  const ownRunIdRef = useRef<string | null>(null);
  /** Non-null while this pane itself is submitting/running a turn on a conversation (blocks duplicate external subscription). */
  const ownActiveConvRef = useRef<string | null>(null);
  const activeConvRef = useRef<string>(conversationId);
  activeConvRef.current = conversationId;

  // Keep latest callbacks in refs so realtime subscriptions never tear down & replay from seq=0 on parent re-renders.
  const onConversationChangeRef = useRef(onConversationChange);
  onConversationChangeRef.current = onConversationChange;
  const onRunStartedRef = useRef(onRunStarted);
  onRunStartedRef.current = onRunStarted;
  const onRunSettledRef = useRef(onRunSettled);
  onRunSettledRef.current = onRunSettled;
  const mutateSessionsRef = useRef(sessions.mutate);
  mutateSessionsRef.current = sessions.mutate;
  const tRef = useRef(t);
  tRef.current = t;
  const autoFollowRef = useRef(autoFollowAny);
  autoFollowRef.current = autoFollowAny;

  useEffect(() => {
    if (!conversationId && sessions.data?.items?.length) {
      setConversationId(sessions.data.items[0].key);
    }
  }, [conversationId, sessions.data]);

  // Notify parent and hydrate recent conversation turns whenever the selected session changes.
  const [loadingHistory, setLoadingHistory] = useState(false);
  useEffect(() => {
    if (!conversationId) return;
    onConversationChangeRef.current?.(conversationId);
    if (ownActiveConvRef.current === conversationId) return;
    let cancelled = false;
    setLoadingHistory(true);
    void new SessionManager().loadSession(conversationId).then((res) => {
      if (cancelled) return;
      const hydrated: LiveRunFeedItem[] = [];
      for (let msgIdx = 0; msgIdx < res.messages.length; msgIdx += 1) {
        const msg = res.messages[msgIdx];
        const ts = typeof msg.timestamp === 'number' ? msg.timestamp : Date.now();
        const keyBase = msg.turnId ?? `${ts}-${msgIdx}`;
        if (msg.role === 'user') {
          const text = msg.content
            .filter((part): part is Extract<typeof part, { type: 'text' }> => part.type === 'text')
            .map((part) => part.text)
            .join('\n')
            .trim();
          if (text) hydrated.push({ id: `hist-u-${keyBase}`, timestamp: ts, kind: 'user', text });
        } else if (msg.role === 'assistant') {
          for (let partIdx = 0; partIdx < msg.content.length; partIdx += 1) {
            const part = msg.content[partIdx];
            if (part.type === 'thinking' && part.text.trim()) {
              hydrated.push({
                id: `hist-t-${keyBase}-${partIdx}`,
                timestamp: part.startedAt ?? ts,
                kind: 'thinking',
                messageId: part.segmentId,
                text: part.text,
              });
            } else if (part.type === 'tool_use') {
              hydrated.push({
                id: `hist-tool-${part.toolCallId || part.id || `${keyBase}-${partIdx}`}`,
                timestamp: part.startedAt ?? ts,
                kind: 'tool',
                tool: {
                  toolCallId: part.toolCallId || part.id || `${keyBase}-${partIdx}`,
                  toolName: part.name,
                  status: part.status === 'error' ? 'error' : part.status === 'running' ? 'running' : 'success',
                  args: part.input,
                  result: part.result,
                  startedAt: part.startedAt ?? ts,
                  durationMs: part.durationMs,
                },
              });
            } else if (part.type === 'text' && part.text.trim()) {
              hydrated.push({
                id: `hist-a-${keyBase}-${partIdx}`,
                timestamp: ts,
                kind: 'assistant',
                messageId: part.segmentId,
                text: part.text,
              });
            }
          }
        }
      }
      setFeed(hydrated);
    }).catch(() => {
      if (!cancelled) setFeed([]);
    }).finally(() => {
      if (!cancelled) setLoadingHistory(false);
    });
    return () => {
      cancelled = true;
    };
  }, [conversationId]);

  useEffect(() => {
    feedEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [feed.length]);

  useEffect(() => () => {
    senderRef.current?.abort();
  }, []);

  const appendThinking = useCallback((delta: string, isDelta = true, messageId?: string) => {
    if (!delta) return;
    setActivePhase(tRef.current('Thinking…', '深度思考中…'));
    setFeed((prev) => {
      const last = prev.at(-1);
      if (last && last.kind === 'thinking' && (!messageId || !last.messageId || last.messageId === messageId)) {
        return [
          ...prev.slice(0, -1),
          { ...last, messageId: messageId ?? last.messageId, text: isDelta ? (last.text ?? '') + delta : delta },
        ];
      }
      return [...prev, { id: `think-${Date.now()}-${Math.random()}`, timestamp: Date.now(), kind: 'thinking', messageId, text: delta }];
    });
  }, []);

  const appendAssistant = useCallback((delta: string, messageId?: string, offset?: number) => {
    if (!delta) return;
    setActivePhase(tRef.current('Streaming answer…', '正在生成回复…'));
    setFeed((prev) => {
      if (messageId) {
        const existingIndex = prev.findLastIndex((item) => item.kind === 'assistant' && item.messageId === messageId);
        if (existingIndex >= 0) {
          const existing = prev[existingIndex];
          const merged = mergeStreamText(existing.text ?? '', delta, offset);
          if (merged === existing.text) return prev;
          const next = [...prev];
          next[existingIndex] = { ...existing, text: merged };
          return next;
        }
      }
      const last = prev.at(-1);
      if (last && last.kind === 'assistant' && (!messageId || !last.messageId || last.messageId === messageId)) {
        const merged = mergeStreamText(last.text ?? '', delta, offset);
        if (merged === last.text) return prev;
        return [...prev.slice(0, -1), { ...last, messageId: messageId ?? last.messageId, text: merged }];
      }
      return [...prev, { id: `asst-${messageId ?? Date.now()}-${Math.random()}`, timestamp: Date.now(), kind: 'assistant', messageId, text: delta }];
    });
  }, []);

  const appendToolStart = useCallback((toolName: string, args: unknown, toolCallId?: string, startedAt?: number) => {
    const id = toolCallId || `tc-${Date.now()}-${Math.random()}`;
    setActivePhase(`${tRef.current('Running tool', '执行工具')}: ${toolName}`);
    setFeed((prev) => {
      if (toolCallId && prev.some((item) => item.kind === 'tool' && item.tool?.toolCallId === toolCallId)) {
        return prev;
      }
      return [
        ...prev,
        {
          id: `tool-${id}`,
          timestamp: startedAt ?? Date.now(),
          kind: 'tool',
          tool: {
            toolCallId: id,
            toolName,
            status: 'running',
            args,
            startedAt: startedAt ?? Date.now(),
          },
        },
      ];
    });
  }, []);

  const updateToolEnd = useCallback((toolCallId: string | undefined, isError: boolean, result: unknown, durationMs?: number) => {
    setFeed((prev) => prev.map((item) => {
      if (item.kind === 'tool' && item.tool && (
        (toolCallId && item.tool.toolCallId === toolCallId)
        || (!toolCallId && item.tool.status === 'running')
      )) {
        return {
          ...item,
          tool: {
            ...item.tool,
            status: isError ? 'error' : 'success',
            result,
            durationMs: durationMs ?? Math.max(0, Date.now() - item.tool.startedAt),
          },
        };
      }
      return item;
    }));
  }, []);

  // Listen once to gateway global run events for external runs started outside this pane.
  useEffect(() => {
    const onStartedEvent = (raw: Event) => {
      const detail = (raw as CustomEvent<{ runId?: string; conversationId?: string }>).detail;
      if (!detail?.runId || !detail?.conversationId) return;
      if (ownRunIdRef.current === detail.runId || ownActiveConvRef.current === detail.conversationId) return;
      if (!autoFollowRef.current && detail.conversationId !== activeConvRef.current) return;
      if (detail.conversationId !== activeConvRef.current) {
        setConversationId(detail.conversationId);
      }
      setActiveRunId(detail.runId);
      setExternalRunId(detail.runId);
      setActivePhase(tRef.current('Following active run…', '正在实时跟随运行…'));
      onRunStartedRef.current({ runId: detail.runId, conversationId: detail.conversationId });
    };
    const onEndedEvent = (raw: Event) => {
      const detail = (raw as CustomEvent<{ runId?: string; conversationId?: string }>).detail;
      if (!detail?.runId) return;
      if (ownRunIdRef.current === detail.runId || ownActiveConvRef.current === detail.conversationId) return;
      setExternalRunId((current) => (current === detail.runId ? null : current));
      setActiveRunId((current) => (current === detail.runId ? null : current));
      setActivePhase('');
      onRunSettledRef.current({ runId: detail.runId, conversationId: detail.conversationId ?? activeConvRef.current });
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

  // Subscribe strictly ONCE per externalRunId with monotonic seq deduplication.
  useEffect(() => {
    if (!externalRunId) return;
    const runId = externalRunId;
    const convId = activeConvRef.current;
    let lastSeq = 0;

    const cleanup = subscribeRealtimeTopic(`run:${runId}`, {
      onEvent: (msg) => {
        if (typeof msg.seq === 'number' && msg.seq > 0) {
          if (msg.seq <= lastSeq) return;
          lastSeq = msg.seq;
        }
        const envelope = msg.data && typeof msg.data === 'object' ? (msg.data as Record<string, unknown>) : {};
        const payload = (envelope.payload && typeof envelope.payload === 'object'
          ? envelope.payload
          : envelope) as Record<string, unknown>;
        const ev = msg.event;
        const messageId = typeof payload.messageId === 'string' ? payload.messageId : undefined;
        const offset = typeof payload.offset === 'number' ? payload.offset : undefined;

        if (ev === 'thinking_delta') {
          appendThinking(String(payload.delta ?? payload.text ?? ''), true, messageId);
        } else if (ev === 'assistant_delta') {
          appendAssistant(String(payload.delta ?? payload.text ?? ''), messageId, offset);
        } else if (ev === 'tool_start') {
          appendToolStart(
            String(payload.toolName ?? payload.name ?? 'tool'),
            payload.args ?? payload.arguments,
            typeof payload.toolCallId === 'string' ? payload.toolCallId : undefined,
          );
        } else if (ev === 'tool_end') {
          updateToolEnd(
            typeof payload.toolCallId === 'string' ? payload.toolCallId : undefined,
            payload.isError === true,
            payload.result,
            typeof payload.durationMs === 'number' ? payload.durationMs : undefined,
          );
        } else if (ev === 'compaction') {
          setFeed((prev) => [
            ...prev,
            { id: `compact-${msg.seq}`, timestamp: Date.now(), kind: 'system', text: tRef.current('Context compaction triggered', '触发上下文压缩 (Compaction)') },
          ]);
        } else if (ev === 'error') {
          const message = String(payload.message ?? payload.error ?? 'Run failed');
          setFeed((prev) => [...prev, { id: `err-${msg.seq}`, timestamp: Date.now(), kind: 'error', text: message }]);
          setExternalRunId(null);
          setActiveRunId(null);
          setActivePhase('');
          onRunSettledRef.current({ runId, conversationId: convId });
        } else if (ev === 'run_end') {
          setExternalRunId(null);
          setActiveRunId(null);
          setActivePhase('');
          setFeed((prev) => [
            ...prev,
            {
              id: `end-${msg.seq}`,
              timestamp: Date.now(),
              kind: 'system',
              text: `${tRef.current('Run completed', '运行完成')} (${runId.slice(0, 8)}) — ${tRef.current('Synced to inspector →', '已同步到右侧剖析台 →')}`,
            },
          ]);
          onRunSettledRef.current({ runId, conversationId: convId });
          void mutateSessionsRef.current();
        }
      },
    }, 0);

    return () => {
      cleanup();
    };
  }, [externalRunId, appendThinking, appendAssistant, appendToolStart, updateToolEnd]);

  const handleCreateDebugSession = async () => {
    setCreatingSession(true);
    setErrorMsg(null);
    try {
      const manager = new SessionManager();
      const created = await manager.createSession({ temporary: true });
      await manager.loadSessionAgentConfig(created.key);
      setConversationId(created.key);
      setFeed([
        {
          id: `sys-${Date.now()}`,
          timestamp: Date.now(),
          kind: 'system',
          text: `${t('Created temporary debug session', '已创建临时调试会话')} · ${created.key.slice(0, 8)}`,
        },
      ]);
      void sessions.mutate();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('Failed to create debug session', '创建调试会话失败'));
    } finally {
      setCreatingSession(false);
    }
  };

  const handleSend = async () => {
    const content = prompt.trim();
    if (!content || submitting || activeRunId) return;
    setErrorMsg(null);
    setSubmitting(true);
    setActivePhase(t('Submitting…', '提交中…'));

    let targetConv = conversationId;
    try {
      const manager = new SessionManager();
      if (!targetConv) {
        const created = await manager.createSession({ temporary: true });
        targetConv = created.key;
        setConversationId(targetConv);
      }
      ownActiveConvRef.current = targetConv;
      const config = await manager.loadSessionAgentConfig(targetConv);
      await manager.loadSession(targetConv);
      patchSessionAgentConfigView(targetConv, config);

      setPrompt('');
      setFeed((prev) => [...prev, { id: `u-${Date.now()}`, timestamp: Date.now(), kind: 'user', text: content }]);

      const sender = new MessageSender();
      senderRef.current = sender;
      let startedRunId: string | undefined;

      const callbacks: MessagingCallbacks = {
        onInputAccepted: () => {
          setSubmitting(false);
          setActivePhase(tRef.current('Waiting for model…', '等待模型响应…'));
        },
        onStreamStart: (runId) => {
          if (startedRunId === runId) return;
          startedRunId = runId;
          ownRunIdRef.current = runId;
          setSubmitting(false);
          setActiveRunId(runId);
          setActivePhase(tRef.current('Agent running…', '智能体运行中…'));
          onRunStartedRef.current({ runId, conversationId: targetConv });
        },
        onThinking: (delta, isDelta, messageId) => {
          appendThinking(delta, isDelta, messageId);
        },
        onThinkingEnd: () => {
          setActivePhase(tRef.current('Thinking complete…', '思考完成…'));
        },
        onToken: (delta, messageId, offset) => {
          appendAssistant(delta, messageId, offset);
        },
        onToolStart: (toolName, args, toolCallId, startedAt) => {
          appendToolStart(toolName, args, toolCallId, startedAt);
        },
        onToolEnd: (_toolName, isError, result, toolCallId) => {
          updateToolEnd(toolCallId, isError, result);
        },
        onCompaction: (state) => {
          if (state.status === 'started' || state.status === 'completed') {
            setFeed((prev) => [
              ...prev,
              {
                id: `compact-${Date.now()}`,
                timestamp: Date.now(),
                kind: 'system',
                text: state.status === 'completed'
                  ? `${tRef.current('Context compacted', '上下文已压缩')}${state.tokensBefore && state.tokensAfter ? `: ${state.tokensBefore} → ${state.tokensAfter} tok` : ''}`
                  : tRef.current('Compacting context…', '正在压缩上下文…'),
              },
            ]);
          }
        },
        onProgress: (progress) => {
          if (progress.message) setActivePhase(progress.message);
        },
        onResult: (payload) => {
          const finishedRunId = payload.runId || startedRunId || ownRunIdRef.current;
          ownRunIdRef.current = null;
          ownActiveConvRef.current = null;
          setActiveRunId(null);
          setActivePhase('');
          setSubmitting(false);
          if (finishedRunId) {
            setFeed((prev) => [
              ...prev,
              {
                id: `end-${Date.now()}`,
                timestamp: Date.now(),
                kind: 'system',
                text: `${tRef.current('Run completed', '运行完成')} (${finishedRunId.slice(0, 8)}) — ${tRef.current('Synced to inspector →', '已同步到右侧剖析台 →')}`,
              },
            ]);
            onRunSettledRef.current({ runId: finishedRunId, conversationId: targetConv });
          }
          void mutateSessionsRef.current();
        },
        onError: (msg) => {
          const failedRunId = startedRunId || ownRunIdRef.current;
          ownRunIdRef.current = null;
          ownActiveConvRef.current = null;
          setActiveRunId(null);
          setActivePhase('');
          setSubmitting(false);
          setFeed((prev) => [...prev, { id: `err-${Date.now()}`, timestamp: Date.now(), kind: 'error', text: msg }]);
          if (failedRunId) {
            onRunSettledRef.current({ runId: failedRunId, conversationId: targetConv });
          }
          void mutateSessionsRef.current();
        },
      };

      await sender.send(content, targetConv, undefined, config.thinkingLevel, callbacks);
    } catch (err) {
      ownRunIdRef.current = null;
      ownActiveConvRef.current = null;
      setActiveRunId(null);
      setActivePhase('');
      setErrorMsg(err instanceof Error ? err.message : t('Failed to send prompt', '发送失败'));
    } finally {
      ownActiveConvRef.current = null;
      setSubmitting(false);
    }
  };

  const handleAbort = async () => {
    const targetRunId = activeRunId;
    senderRef.current?.abort();
    ownRunIdRef.current = null;
    ownActiveConvRef.current = null;
    setActiveRunId(null);
    setExternalRunId(null);
    setActivePhase('');
    setSubmitting(false);
    if (!targetRunId) return;
    try {
      await apiFetch(apiUrl('/api/agent/abort'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ runId: targetRunId }),
      });
    } catch {}
  };

  const sessionOptions = [
    ...(conversationId && !sessions.data?.items?.some((s) => s.key === conversationId)
      ? [{ value: conversationId, label: `${t('New debug session', '新建调试会话')} (${conversationId.slice(0, 8)})` }]
      : []),
    ...(sessions.data?.items ?? []).map((s) => ({
      value: s.key,
      label: `${s.name || s.key.slice(0, 12)} · ${s.agentId ?? 'main'}`,
    })),
  ];

  const isRunning = Boolean(activeRunId || submitting);

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface-grouped">
      {/* Session Control Header */}
      <div className="shrink-0 space-y-2.5 border-b border-edge-subtle bg-surface-panel px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-2 text-xs font-semibold text-fg">
            <span className={cn('size-2 rounded-full', isRunning ? 'animate-pulse bg-emerald-500' : 'bg-fg-subtle/50')} aria-hidden />
            {t('Live Console', '实时交互台')}
          </span>
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-fg-muted">
            <input
              type="checkbox"
              checked={autoFollowAny}
              onChange={(e) => setAutoFollowAny(e.target.checked)}
              className="rounded border-edge accent-[var(--color-accent)]"
            />
            {t('Auto-follow', '自动跟随')}
          </label>
        </div>

        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            {sessions.isLoading && !sessionOptions.length ? (
              <Skeleton className="h-9 rounded-xl" />
            ) : (
              <PopoverSelect
                value={conversationId}
                onChange={(v) => { setConversationId(v); setFeed([]); }}
                allowEmpty={false}
                placeholder={t('Select session…', '选择会话…')}
                options={sessionOptions}
              />
            )}
          </div>
          <Button
            variant="secondary"
            disabled={creatingSession || isRunning}
            onClick={() => void handleCreateDebugSession()}
            className="h-9 shrink-0 rounded-xl px-3 py-0 text-xs"
            title={t('Start a clean temporary debug session', '创建干净的临时调试会话')}
          >
            <MessageSquarePlus className="size-3.5" aria-hidden />
            {t('New', '新建')}
          </Button>
        </div>

        {isRunning && (
          <div className="flex items-center justify-between gap-2 rounded-xl bg-accent-soft px-3 py-2 text-xs text-accent-fg">
            <span className="inline-flex items-center gap-2 truncate">
              <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden />
              <span className="truncate font-medium">{activePhase || t('Running…', '运行中…')}</span>
              {activeRunId && <span className="font-mono text-[10px] opacity-75">{activeRunId.slice(0, 8)}</span>}
            </span>
            <Button
              variant="ghost"
              onClick={() => void handleAbort()}
              className="h-6 shrink-0 rounded-lg px-2 py-0 text-[11px] text-rose-600 hover:bg-rose-500/15 hover:text-rose-600 dark:text-rose-400"
            >
              <Square className="size-2.5 fill-current" aria-hidden />
              {t('Stop', '中止')}
            </Button>
          </div>
        )}
      </div>

      {/* Live Streaming Feed */}
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
        {loadingHistory && feed.length === 0 && (
          <div className="space-y-2.5">
            <Skeleton className="ml-8 h-12 rounded-2xl" />
            <Skeleton className="h-24 rounded-2xl" />
            <Skeleton className="ml-8 h-12 rounded-2xl" />
          </div>
        )}
        {!loadingHistory && feed.length === 0 && (
          <div className="flex h-full flex-col items-center justify-center gap-2.5 px-4 text-center">
            <div className="flex size-10 items-center justify-center rounded-2xl bg-surface-panel text-fg-subtle shadow-surface">
              <Activity className="size-5" aria-hidden />
            </div>
            <p className="text-xs font-medium text-fg">
              {t('Send a prompt to watch execution live', '发送测试消息，实时观察智能体执行逻辑')}
            </p>
            <p className="max-w-xs text-xs leading-relaxed text-fg-subtle">
              {t(
                'Thinking, tool calls, and replies stream here while the full System Prompt, context breakdown, and token stats hydrate on the right.',
                '思考链、工具调用与回复会在此实时展开，右侧同步呈现完整 System Prompt、上下文构成与 Token 详情。',
              )}
            </p>
          </div>
        )}

        {feed.map((item) => {
          if (item.kind === 'user') {
            return (
              <div key={item.id} className="ml-8 rounded-2xl bg-accent-soft px-3.5 py-2.5 text-sm text-fg">
                <div className="whitespace-pre-wrap break-words leading-relaxed">{item.text}</div>
              </div>
            );
          }
          if (item.kind === 'thinking') {
            return (
              <details key={item.id} open className="rounded-2xl bg-surface-panel px-3.5 py-2.5 text-xs shadow-surface">
                <summary className="flex cursor-pointer items-center gap-1.5 font-medium text-fg-muted">
                  <Brain className="size-3.5 text-accent-fg" aria-hidden />
                  {t('Thinking', '思考过程')}
                </summary>
                <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-5 text-fg-muted">
                  {item.text}
                </pre>
              </details>
            );
          }
          if (item.kind === 'tool' && item.tool) {
            const preview = item.tool.result !== undefined ? summarizeToolResult(item.tool.result) : undefined;
            return (
              <div key={item.id} className="rounded-2xl bg-surface-panel px-3.5 py-2.5 text-xs shadow-surface">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-mono font-medium text-fg">
                    {item.tool.status === 'running' ? (
                      <Loader2 className="size-3.5 animate-spin text-accent-fg" aria-hidden />
                    ) : item.tool.status === 'error' ? (
                      <XCircle className="size-3.5 text-rose-500" aria-hidden />
                    ) : (
                      <CheckCircle2 className="size-3.5 text-emerald-500" aria-hidden />
                    )}
                    <Wrench className="size-3 text-fg-subtle" aria-hidden />
                    {item.tool.toolName}
                  </span>
                  <span className="font-mono text-[11px] text-fg-subtle">
                    {item.tool.status === 'running' ? t('running…', '执行中…') : formatDuration(item.tool.durationMs)}
                  </span>
                </div>
                {item.tool.args !== undefined && (
                  <pre className="mt-2 max-h-24 overflow-auto rounded-xl bg-surface-grouped p-2 font-mono text-[11px] text-fg-muted">
                    {typeof item.tool.args === 'string' ? item.tool.args : JSON.stringify(item.tool.args, null, 2)}
                  </pre>
                )}
                {preview && (
                  <pre className="mt-1.5 max-h-24 overflow-auto whitespace-pre-wrap break-words rounded-xl bg-surface-grouped p-2 font-mono text-[11px] text-fg">
                    {preview}
                  </pre>
                )}
              </div>
            );
          }
          if (item.kind === 'assistant') {
            return (
              <div key={item.id} className="rounded-2xl bg-surface-panel px-4 py-3 text-sm text-fg shadow-surface">
                <MarkdownView content={item.text ?? ''} compact breaks />
              </div>
            );
          }
          if (item.kind === 'error') {
            return (
              <div key={item.id} className="rounded-2xl bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-600 dark:text-rose-400">
                {item.text}
              </div>
            );
          }
          return (
            <div key={item.id} className="py-1 text-center text-[11px] text-fg-subtle">
              {item.text}
            </div>
          );
        })}
        <div ref={feedEndRef} />
      </div>

      {/* Elevated Composer Card */}
      <div className="shrink-0 p-3 pt-1">
        {errorMsg && <p role="alert" className="mb-2 px-1 text-xs text-rose-600 dark:text-rose-400">{errorMsg}</p>}
        <div className="flex items-end gap-2 rounded-2xl border border-edge bg-surface-panel p-2 shadow-surface focus-within:border-accent/60">
          <textarea
            rows={2}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey || !e.shiftKey)) {
                e.preventDefault();
                void handleSend();
              }
            }}
            placeholder={t('Ask anything to inspect its full execution…', '输入测试提示词，实时观察执行逻辑…')}
            className="max-h-32 min-h-[2.5rem] flex-1 resize-none bg-transparent px-2 py-1 text-sm text-fg placeholder:text-fg-subtle focus:outline-none"
          />
          <Button
            variant="primary"
            disabled={isRunning || !prompt.trim()}
            onClick={() => void handleSend()}
            className="h-9 shrink-0 rounded-xl px-3.5 py-0 text-xs"
          >
            {isRunning ? <Loader2 className="size-3.5 animate-spin" /> : <Send className="size-3.5" />}
            {t('Run', '发送')}
          </Button>
        </div>
      </div>
    </div>
  );
}
