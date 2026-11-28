import * as Dialog from '@radix-ui/react-dialog';
import { ArrowRight } from 'lucide-react';

import {
  ExternalRuntimePill,
  externalRuntimeLabel,
} from '@/components/brand/external-runtime-badge';
import { Button } from '@/components/ui/button';
import type { ChatAgentOption } from '@/features/chat/agent-selection/chat-agents-api';
import { AgentAvatarDisplay } from '@/features/settings/agents/agent-avatar-display';
import { agentListDisplayName } from '@/features/settings/agents/agent-display-names';
import { messages } from '@/i18n/messages';
import { useLocaleStore } from '@/stores/locale-store';

export interface AgentHandoffDialogProps {
  open: boolean;
  sourceAgentId: string;
  targetAgentId: string | null;
  agents: ChatAgentOption[];
  sessionBusy: boolean;
  userContextMode?: 'enabled' | 'off' | 'temporary';
  submitting: boolean;
  error: string | null;
  onCancel: () => void;
  onStartBlankChat: () => void;
  onConfirmHandoff: () => void;
}

export function AgentHandoffDialog({
  open,
  sourceAgentId,
  targetAgentId,
  agents,
  sessionBusy,
  userContextMode = 'enabled',
  submitting,
  error,
  onCancel,
  onStartBlankChat,
  onConfirmHandoff,
}: AgentHandoffDialogProps) {
  const language = useLocaleStore((s) => s.language);
  const m = messages(language);
  const sourceAgent = agents.find((a) => a.id === sourceAgentId);
  const targetAgent = targetAgentId ? agents.find((a) => a.id === targetAgentId) : undefined;

  const sourceLabel = sourceAgent
    ? agentListDisplayName(sourceAgent, m.agentsSettings)
    : sourceAgentId;
  const targetLabel = targetAgent
    ? agentListDisplayName(targetAgent, m.agentsSettings)
    : (targetAgentId ?? '');

  const showPrivacyNotice = Boolean(
    targetAgent?.execution || userContextMode === 'temporary' || userContextMode === 'off',
  );
  const runtimeName = targetAgent?.execution
    ? externalRuntimeLabel(targetAgent.execution, 'full')
    : targetLabel;

  return (
    <Dialog.Root
      open={open && Boolean(targetAgentId)}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !submitting) onCancel();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-[80] bg-scrim" />
        <Dialog.Content className="xopc-dialog-content fixed left-1/2 top-1/2 z-[90] flex h-[min(64vh,21rem)] w-[min(100%-2rem,28rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-edge bg-surface-overlay shadow-popover outline-none">
          <div className="shrink-0 border-b border-edge-subtle px-5 py-3.5">
            <Dialog.Title className="text-base font-semibold text-fg">
              {m.chat.handoffDialogTitle.replace('{{target}}', targetLabel)}
            </Dialog.Title>
            <Dialog.Description className="mt-0.5 text-xs text-fg-muted">
              {m.chat.handoffDialogDescription
                .replace('{{source}}', sourceLabel)
                .replace('{{target}}', targetLabel)}
            </Dialog.Description>
          </div>

          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 py-3.5">
            <div className="flex items-center justify-between gap-2.5 rounded-lg border border-edge-subtle bg-surface-panel px-3 py-2.5">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <AgentAvatarDisplay
                  agentId={sourceAgentId}
                  avatar={sourceAgent?.avatar}
                  runtimeBadge={sourceAgent?.execution}
                  size={28}
                  className="shrink-0"
                />
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium text-fg">{sourceLabel}</div>
                  {sourceAgent?.execution ? (
                    <ExternalRuntimePill kind={sourceAgent.execution} className="mt-0.5" />
                  ) : null}
                </div>
              </div>

              <ArrowRight className="size-4 shrink-0 text-fg-subtle" aria-hidden />

              <div className="flex min-w-0 flex-1 items-center justify-end gap-2 text-right">
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium text-fg">{targetLabel}</div>
                  {targetAgent?.execution ? (
                    <ExternalRuntimePill kind={targetAgent.execution} className="mt-0.5" />
                  ) : null}
                </div>
                {targetAgentId ? (
                  <AgentAvatarDisplay
                    agentId={targetAgentId}
                    avatar={targetAgent?.avatar}
                    runtimeBadge={targetAgent?.execution}
                    size={28}
                    className="shrink-0"
                  />
                ) : null}
              </div>
            </div>

            {showPrivacyNotice ? (
              <div className="rounded-lg border border-edge bg-surface-panel/70 px-3 py-2 text-xs leading-relaxed text-fg-muted">
                {targetAgent?.execution
                  ? m.chat.handoffDialogExternalPrivacyNotice.replace('{{runtime}}', runtimeName)
                  : m.chat.handoffDialogTemporaryPrivacyNotice}
              </div>
            ) : null}

            {sessionBusy ? (
              <div className="rounded-lg border border-edge bg-surface-panel px-3 py-2 text-xs text-fg-muted" role="status">
                {m.chat.handoffDialogBusyNotice}
              </div>
            ) : null}

            {error ? (
              <p
                className="rounded-lg border border-danger/25 bg-danger-soft px-3 py-2 text-xs text-danger"
                role="alert"
              >
                {error}
              </p>
            ) : null}
          </div>

          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-edge-subtle px-5 py-3">
            <Button
              type="button"
              variant="ghost"
              onClick={onCancel}
              disabled={submitting}
            >
              {m.chat.handoffDialogCancel}
            </Button>

            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                onClick={onStartBlankChat}
                disabled={submitting}
              >
                {m.chat.handoffDialogStartBlank}
              </Button>
              <Button
                type="button"
                variant="primary"
                onClick={onConfirmHandoff}
                disabled={submitting || sessionBusy}
              >
                {submitting
                  ? m.chat.handoffDialogSubmitting
                  : m.chat.handoffDialogCarryContext.replace('{{target}}', targetLabel)}
              </Button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
