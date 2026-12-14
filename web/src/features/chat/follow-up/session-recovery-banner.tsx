import { AlertTriangle, Check, RotateCcw, X } from 'lucide-react';
import { memo, useCallback, useEffect, useState } from 'react';

import { apiFetch } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { useLocaleStore } from '@/stores/locale-store';

type UnresolvedTool = {
  toolCallId: string;
  toolName: string;
  sideEffectLevel: 'read_only' | 'idempotent' | 'reconcilable' | 'irreversible';
};

type RecoveryPayload = {
  conversationId: string;
  pausedForReview: boolean;
  unresolvedTools: UnresolvedTool[];
  sentinel?: {
    status: string;
    reason: string;
    runId: string;
  };
  streamCheckpoint?: {
    runId: string;
    lastSeq: number;
    snapshot?: {
      phase?: string;
      activeToolName?: string | null;
      textPreview?: string;
    };
  };
};

type RecoveryAction = 'mark_completed_and_resume' | 'retry_and_resume' | 'abort';

const COPY = {
  zh: {
    title: '重启中断了可能产生副作用的操作，请确认后继续',
    toolsLabel: '未确认工具',
    streamLabel: '中断前已输出片段',
    markCompleted: '已生效，跳过并继续',
    retry: '未生效，重试并继续',
    abort: '放弃',
  },
  en: {
    title: 'A restart interrupted an operation with potential side effects. Confirm how to proceed:',
    toolsLabel: 'Unconfirmed tools',
    streamLabel: 'Output captured before restart',
    markCompleted: 'Already applied, continue',
    retry: 'Not applied, retry',
    abort: 'Discard',
  },
} as const;

export const SessionRecoveryBanner = memo(function SessionRecoveryBanner({
  conversationId,
  active,
}: {
  conversationId?: string | null;
  active: boolean;
}) {
  const language = useLocaleStore((s) => s.language);
  const t = language === 'zh' ? COPY.zh : COPY.en;
  const [recovery, setRecovery] = useState<RecoveryPayload | null>(null);
  const [busyAction, setBusyAction] = useState<RecoveryAction | null>(null);

  const loadRecovery = useCallback(async () => {
    if (!conversationId || conversationId === 'new' || !active) {
      setRecovery(null);
      return;
    }
    try {
      const res = await apiFetch(apiUrl(`/api/sessions/${encodeURIComponent(conversationId)}/recovery`));
      if (!res.ok) return;
      const body = (await res.json()) as { ok?: boolean; payload?: RecoveryPayload };
      if (body.ok && body.payload) {
        setRecovery(body.payload);
      }
    } catch {
      /* non-fatal */
    }
  }, [conversationId, active]);

  useEffect(() => {
    void loadRecovery();
  }, [loadRecovery]);

  useEffect(() => {
    if (!conversationId || conversationId === 'new') return;
    const onInputState = (event: Event) => {
      const detail = (event as CustomEvent<{ conversationId?: string }>).detail;
      if (detail?.conversationId && detail.conversationId !== conversationId) return;
      void loadRecovery();
    };
    window.addEventListener('session-input-state', onInputState);
    return () => window.removeEventListener('session-input-state', onInputState);
  }, [conversationId, loadRecovery]);

  const handleResolve = useCallback(async (action: RecoveryAction) => {
    if (!conversationId || busyAction) return;
    setBusyAction(action);
    try {
      const res = await apiFetch(apiUrl(`/api/sessions/${encodeURIComponent(conversationId)}/recovery/resolve`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      if (res.ok) {
        setRecovery(null);
      }
    } finally {
      setBusyAction(null);
    }
  }, [conversationId, busyAction]);

  if (!recovery || !recovery.pausedForReview || (recovery.unresolvedTools.length === 0 && recovery.sentinel?.status !== 'paused_for_review')) {
    return null;
  }

  const previewText = recovery.streamCheckpoint?.snapshot?.textPreview?.trim();

  return (
    <div className="flex flex-col gap-2 border-b border-edge-subtle bg-surface-panel/70 px-4 py-2.5 text-xs text-fg">
      <div className="flex items-start gap-2">
        <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-500" aria-hidden />
        <div className="min-w-0 flex-1 space-y-1">
          <p className="font-medium text-fg">{t.title}</p>
          {recovery.unresolvedTools.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5 text-[0.7rem] text-fg-muted">
              <span>{t.toolsLabel}:</span>
              {recovery.unresolvedTools.map((tool) => (
                <span
                  key={tool.toolCallId}
                  className="rounded border border-edge bg-surface px-1.5 py-0.5 font-mono text-fg"
                >
                  {tool.toolName}
                </span>
              ))}
            </div>
          ) : null}
          {previewText ? (
            <div className="rounded border border-edge-subtle bg-surface px-2 py-1 text-[0.7rem] text-fg-muted">
              <span className="font-medium text-fg">{t.streamLabel}: </span>
              <span className="line-clamp-2 break-words">{previewText}</span>
            </div>
          ) : null}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 pl-5">
        <button
          type="button"
          disabled={busyAction !== null}
          onClick={() => void handleResolve('mark_completed_and_resume')}
          className="inline-flex items-center gap-1 rounded-md bg-accent px-2.5 py-1 text-xs font-medium text-accent-contrast transition-colors hover:bg-accent/90 disabled:opacity-50"
        >
          <Check className="size-3" aria-hidden />
          {t.markCompleted}
        </button>
        <button
          type="button"
          disabled={busyAction !== null}
          onClick={() => void handleResolve('retry_and_resume')}
          className="inline-flex items-center gap-1 rounded-md border border-edge bg-surface px-2.5 py-1 text-xs font-medium text-fg transition-colors hover:bg-surface-hover disabled:opacity-50"
        >
          <RotateCcw className="size-3" aria-hidden />
          {t.retry}
        </button>
        <button
          type="button"
          disabled={busyAction !== null}
          onClick={() => void handleResolve('abort')}
          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg disabled:opacity-50"
        >
          <X className="size-3" aria-hidden />
          {t.abort}
        </button>
      </div>
    </div>
  );
});
