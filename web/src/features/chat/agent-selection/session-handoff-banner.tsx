import type { SessionHandoffFromMeta, SessionHandoffLinkMeta } from '@xopcai/gateway-contract';
import { ArrowLeft, ArrowRight, ArrowUpRight } from 'lucide-react';
import { Link } from 'react-router-dom';

import type { ChatAgentOption } from '@/features/chat/agent-selection/chat-agents-api';
import { AgentAvatarDisplay } from '@/features/settings/agents/agent-avatar-display';
import { agentListDisplayName } from '@/features/settings/agents/agent-display-names';
import { messages } from '@/i18n/messages';
import { useLocaleStore } from '@/stores/locale-store';

export function SessionHandoffWelcomeCard({
  handoffFrom,
  targetAgentId,
  agents,
}: {
  handoffFrom: SessionHandoffFromMeta;
  targetAgentId: string;
  agents: ChatAgentOption[];
}) {
  const language = useLocaleStore((s) => s.language);
  const m = messages(language);
  const sourceAgent = agents.find((a) => a.id === handoffFrom.agentId);
  const targetAgent = agents.find((a) => a.id === targetAgentId);
  const sourceLabel = sourceAgent
    ? agentListDisplayName(sourceAgent, m.agentsSettings)
    : handoffFrom.agentName || handoffFrom.agentId;
  const targetLabel = targetAgent
    ? agentListDisplayName(targetAgent, m.agentsSettings)
    : targetAgentId;
  const count = handoffFrom.selectedCount;
  const heading = count > 0
    ? m.chat.handoffWelcomeHeadingWithCount
        .replace('{{agent}}', sourceLabel)
        .replace('{{count}}', String(count))
    : m.chat.handoffWelcomeHeading.replace('{{agent}}', sourceLabel);

  return (
    <div className="mx-auto w-full max-w-xl px-4 py-8">
      <div className="rounded-xl border border-edge-subtle bg-surface-panel/90 p-5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <AgentAvatarDisplay
              agentId={handoffFrom.agentId}
              avatar={sourceAgent?.avatar}
              runtimeBadge={sourceAgent?.execution}
              size={28}
            />
            <ArrowRight className="size-3.5 text-fg-subtle" aria-hidden />
            <AgentAvatarDisplay
              agentId={targetAgentId}
              avatar={targetAgent?.avatar}
              runtimeBadge={targetAgent?.execution}
              size={28}
            />
            <span className="ms-1 text-sm font-medium text-fg">{heading}</span>
          </div>
          <Link
            to={`/chat/${encodeURIComponent(handoffFrom.conversationId)}`}
            className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-accent transition-colors hover:text-accent-fg"
          >
            <ArrowLeft className="size-3.5" aria-hidden />
            <span>{m.chat.handoffOpenSourceChat}</span>
          </Link>
        </div>

        {handoffFrom.contextPreview ? (
          <p className="mt-3 line-clamp-3 rounded-lg border border-edge-subtle bg-surface-base/70 px-3 py-2 text-xs leading-relaxed text-fg-muted">
            {handoffFrom.contextPreview}
          </p>
        ) : null}

        <p className="mt-3 text-xs text-fg-subtle">
          {m.chat.handoffWelcomeHint.replace('{{target}}', targetLabel)}
        </p>
      </div>
    </div>
  );
}

export function SessionHandoffIncomingBanner({
  handoffFrom,
  agents,
}: {
  handoffFrom: SessionHandoffFromMeta;
  agents: ChatAgentOption[];
}) {
  const language = useLocaleStore((s) => s.language);
  const m = messages(language);
  const matched = agents.find((a) => a.id === handoffFrom.agentId);
  const sourceAgentLabel = matched
    ? agentListDisplayName(matched, m.agentsSettings)
    : handoffFrom.agentName || handoffFrom.agentId;
  const sourceTitle = handoffFrom.name?.trim();

  return (
    <div className="shrink-0 border-b border-edge-subtle bg-surface-panel/80 px-3 py-2 text-xs text-fg-muted sm:px-5 xl:px-6">
      <div className="mx-auto flex max-w-[var(--max-width-chat-frame)] flex-wrap items-center justify-between gap-2">
        <span className="min-w-0 truncate">
          {sourceTitle
            ? m.chat.handoffIncomingBannerWithTitle
                .replace('{{agent}}', sourceAgentLabel)
                .replace('{{title}}', sourceTitle)
            : m.chat.handoffIncomingBanner.replace('{{agent}}', sourceAgentLabel)}
        </span>
        <Link
          to={`/chat/${encodeURIComponent(handoffFrom.conversationId)}`}
          className="inline-flex shrink-0 items-center gap-1 font-medium text-accent transition-colors hover:text-accent-fg"
        >
          <ArrowLeft className="size-3.5" aria-hidden />
          <span>{m.chat.handoffOpenSourceChat}</span>
        </Link>
      </div>
    </div>
  );
}

export function SessionHandoffOutgoingStrip({
  handoffs,
  agents,
}: {
  handoffs: SessionHandoffLinkMeta[];
  agents: ChatAgentOption[];
}) {
  const language = useLocaleStore((s) => s.language);
  const m = messages(language);
  const latest = handoffs[handoffs.length - 1];
  if (!latest) return null;

  const matched = agents.find((a) => a.id === latest.targetAgentId);
  const targetLabel = matched
    ? agentListDisplayName(matched, m.agentsSettings)
    : latest.targetAgentName || latest.targetAgentId;

  return (
    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-edge-subtle bg-surface-panel/70 px-3.5 py-2 text-xs text-fg-muted">
      <span>
        {m.chat.handoffOutgoingNotice.replace('{{agent}}', targetLabel)}
      </span>
      <Link
        to={`/chat/${encodeURIComponent(latest.conversationId)}`}
        className="inline-flex items-center gap-1 font-medium text-accent transition-colors hover:text-accent-fg"
      >
        <span>{m.chat.handoffOpenTargetChat}</span>
        <ArrowUpRight className="size-3.5" aria-hidden />
      </Link>
    </div>
  );
}
