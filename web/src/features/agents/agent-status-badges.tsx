import { ExternalRuntimePill } from '@/components/brand/external-runtime-badge';
import { isAssistantRecordId, isBuiltInBaselineAgent } from '@/features/agents/agent-display-names';
import { ExternalRuntimeStatusDot } from '@/features/agents/external-runtime-config';
import type { ExternalAgentExecution, ExternalRuntimeStatus } from '@/features/settings/types/agent-gateway';
import type { AgentsSettingsMessages } from '@/i18n/messages';

export function AgentStatusBadges({
  agent,
  tuiDefaultAgentId,
  runtimeStatus,
  messages,
  showCustom = true,
  className = '',
}: {
  agent: { id: string; isDefault: boolean; readOnly?: boolean; override?: { execution?: ExternalAgentExecution } };
  tuiDefaultAgentId?: string;
  runtimeStatus?: ExternalRuntimeStatus;
  messages: AgentsSettingsMessages;
  showCustom?: boolean;
  className?: string;
}) {
  const isPersonal = isAssistantRecordId(agent.id);
  const isBuiltIn = isBuiltInBaselineAgent(agent);
  const isTuiDefault = agent.id === tuiDefaultAgentId;
  const executionKind = agent.override?.execution?.kind;
  const isCustom = !agent.isDefault && !isTuiDefault && !isPersonal && !isBuiltIn && !executionKind;
  if (isCustom && !showCustom) return null;

  return (
    <div className={`flex flex-wrap items-center gap-1 ${className}`}>
      {executionKind ? (
        <span className="inline-flex items-center gap-1.5 rounded-full bg-surface-hover px-2 py-0.5 text-[11px] font-medium text-fg-muted">
          {runtimeStatus ? <ExternalRuntimeStatusDot status={runtimeStatus} className="size-1.5" /> : null}
          <ExternalRuntimePill kind={executionKind} variant="full" tone="neutral" className="bg-transparent p-0 text-[11px] text-inherit" />
        </span>
      ) : null}
      {executionKind && runtimeStatus === 'unauthenticated' ? (
        <span className="rounded-full bg-warning-soft px-2 py-0.5 text-[11px] font-medium text-warning-fg">
          {messages.listExternalSignInAction}
        </span>
      ) : null}
      {agent.isDefault ? (
        <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent-fg">
          {messages.listDefaultBadge}
        </span>
      ) : null}
      {isBuiltIn ? (
        <span className="rounded-full bg-surface-hover px-2 py-0.5 text-[11px] font-medium text-fg-muted">
          {messages.listBuiltInBadge}
        </span>
      ) : null}
      {isTuiDefault ? (
        <span className="rounded-full bg-surface-hover px-2 py-0.5 text-[11px] font-medium text-fg">
          {messages.tuiDefaultBadge}
        </span>
      ) : null}
      {isPersonal ? (
        <span className="rounded-full bg-surface-hover px-2 py-0.5 text-[11px] font-medium text-fg">
          {messages.listPersonalDefaultBadge}
        </span>
      ) : null}
      {isCustom ? (
        <span className="rounded-full bg-surface-hover px-2 py-0.5 text-[11px] font-medium text-fg-muted">
          {messages.listCustomBadge}
        </span>
      ) : null}
    </div>
  );
}
