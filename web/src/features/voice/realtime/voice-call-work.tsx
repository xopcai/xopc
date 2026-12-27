import type { ClarificationSubmission } from '@xopcai/gateway-contract';
import { useRef, useState } from 'react';

import { ClarifyPrompt } from '@/features/chat/composer/clarify-prompt';
import { getFriendlyToolTitle } from '@/features/chat/messages/tool-friendly-title';
import type { ChatMessages } from '@/i18n/messages';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';

import type { UseRealtimeVoiceReturn } from './use-realtime-voice';
import { VoiceApprovalCardView } from './voice-call-drawer';

export interface VoiceCallWorkProps {
  voice: UseRealtimeVoiceReturn;
  conversationId?: string;
  hideApproval?: boolean;
  m: ChatMessages;
}

export function VoiceCallWork({ voice, hideApproval = false, m }: VoiceCallWorkProps) {
  const [pending, setPending] = useState(false);
  const submitting = useRef(false);
  const clarificationAttempt = useRef<{ signature: string; idempotencyKey: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = async (action: () => Promise<unknown>) => {
    if (submitting.current) return;
    submitting.current = true;
    setPending(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      submitting.current = false;
      setPending(false);
    }
  };

  const answer = (action: 'answer' | 'agent_decide' | 'cancel', submission?: ClarificationSubmission) => {
    const clarification = voice.clarification;
    if (!clarification) return;
    const signature = JSON.stringify([clarification.requestId, clarification.version, action, submission]);
    if (clarificationAttempt.current?.signature !== signature) {
      clarificationAttempt.current = { signature, idempotencyKey: crypto.randomUUID() };
    }
    return run(async () => {
      await fetchJson(apiUrl(`/api/clarifications/${encodeURIComponent(clarification.requestId)}/responses`), {
        method: 'POST',
        body: JSON.stringify({
          action,
          ...submission,
          expectedVersion: clarification.version,
          idempotencyKey: clarificationAttempt.current!.idempotencyKey,
        }),
      });
      clarificationAttempt.current = null;
      voice.dismissClarification(clarification.requestId);
    });
  };

  const showClarification = Boolean(
    voice.clarification && voice.clarification.requestId !== voice.pendingApproval?.requestId,
  );

  return (
    <div className="space-y-3 text-sm">
      {voice.activities.map((activity) => (
        <p key={activity.toolCallId} className="text-xs text-fg-muted">
          {getFriendlyToolTitle(activity.toolName, {
            searchedWeb: m.stepSearchedWeb,
            searchedMemory: m.stepSearchedMemory,
            searchedCode: m.stepSearchedCode,
            readFile: m.stepReadFile,
            runCommand: m.stepRunCommand,
            listDirectory: m.stepListDirectory,
            writeFile: m.stepWriteFile,
            editFile: m.stepEditFile,
            openUrl: m.stepOpenUrl,
            fetchUrl: m.stepFetchUrl,
            unknownTool: m.stepUnknownTool,
          })}{' '}
          ·{' '}
          {activity.status === 'running'
            ? m.callWorking
            : activity.status === 'failed'
              ? m.callWorkFailed
              : m.callWorkDone}
        </p>
      ))}
      <ClarifyPrompt
        prompt={showClarification ? voice.clarification : null}
        labels={m}
        submitting={pending}
        submitError={error}
        onSubmit={(submission) => answer('answer', submission)}
        onAgentDecide={() => answer('agent_decide')}
        onCancel={() => answer('cancel')}
      />
      {!hideApproval && voice.pendingApproval ? (
        <VoiceApprovalCardView
          approval={voice.pendingApproval}
          onDecision={voice.approveAction}
          m={m}
        />
      ) : null}
      {error && !showClarification ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
