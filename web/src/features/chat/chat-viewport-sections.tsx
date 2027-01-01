import type { ComponentProps } from 'react';
import { User } from 'lucide-react';
import { Link } from 'react-router-dom';

import { Skeleton } from '@/components/ui/skeleton';
import {
  assistantIdeasShortcutLabel,
  getOnboardingHeroIdea,
} from '@/features/assistant/assistant-ideas';
import {
  SessionHandoffIncomingBanner,
  SessionHandoffWelcomeCard,
} from '@/features/chat/agent-selection/session-handoff-banner';
import { AgentSetupWelcome } from '@/features/chat/agent-setup-welcome';
import { buildComposerDraftSeed } from '@/features/chat/session/composer-handoff-params';
import { agentsAppDetailPath } from '@/features/agents/agents-app-path';
import { SkillDiscoveryWelcome } from '@/features/skills/skill-discovery-welcome';
import type { MessageBundle } from '@/i18n/messages';
import type { StoredLanguage } from '@/lib/storage';

export function ChatViewportTopBanners({
  embedded,
  hasMessages,
  handoffFrom,
  parentConversationId,
  forkedFromSessionName,
  fromAgentEditor,
  displayAgentId,
  selectableAgents,
  m,
}: {
  embedded: boolean;
  hasMessages: boolean;
  handoffFrom?: ComponentProps<typeof SessionHandoffIncomingBanner>['handoffFrom'] | null;
  parentConversationId?: string | null;
  forkedFromSessionName?: string | null;
  fromAgentEditor: boolean;
  displayAgentId: string;
  selectableAgents: ComponentProps<typeof SessionHandoffIncomingBanner>['agents'];
  m: MessageBundle;
}) {
  return (
    <>
      {!embedded && handoffFrom && hasMessages ? (
        <SessionHandoffIncomingBanner
          handoffFrom={handoffFrom}
          agents={selectableAgents}
        />
      ) : !embedded && !handoffFrom && parentConversationId ? (
        <div className="shrink-0 border-b border-edge-subtle bg-surface-panel/80 px-3 py-2 text-xs text-fg-muted sm:px-5 xl:px-6">
          <Link
            to={`/chat/${encodeURIComponent(parentConversationId)}`}
            className="font-medium text-accent transition-colors hover:text-accent-fg"
          >
            {m.chat.forkedFromConversation.replace(
              '{{name}}',
              forkedFromSessionName || m.chat.forkedFromConversationFallback,
            )}
          </Link>
          <span className="ms-2">{m.chat.forkSharedWorkspaceNotice}</span>
        </div>
      ) : null}
      {fromAgentEditor && displayAgentId ? (
        <div className="shrink-0 border-b border-edge-subtle bg-surface-panel/80 px-3 py-1.5 sm:px-5 xl:px-6">
          <Link
            to={agentsAppDetailPath(displayAgentId)}
            className="inline-flex items-center gap-1 text-xs font-medium text-accent transition-colors hover:text-accent-fg"
          >
            <span aria-hidden>←</span>
            {m.agentsSettings.backToEditor}
          </Link>
        </div>
      ) : null}
    </>
  );
}

export function ChatHistoryLoadingSkeleton() {
  return (
    <div className="chat-skeleton-enter flex min-h-[min(40vh,20rem)] w-full flex-col gap-10 py-8" aria-busy="true">
      <div className="flex justify-end">
        <Skeleton className="h-11 w-[min(70%,22rem)] rounded-2xl" />
      </div>
      <div className="flex flex-col gap-3">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-4 w-[min(82%,36rem)]" />
        <Skeleton className="h-4 w-[min(74%,32rem)]" />
        <Skeleton className="h-4 w-[min(48%,22rem)]" />
      </div>
      <div className="flex justify-end">
        <Skeleton className="h-11 w-[min(62%,18rem)] rounded-2xl" />
      </div>
    </div>
  );
}

export function buildChatWelcomeOverlay({
  personal,
  personalWelcome,
  automationSetup,
  automationSetupBound,
  automationWorkspace,
  agentSetup,
  skillDiscovery,
  embedded,
  handoffFrom,
  agentName,
  displayAgentId,
  selectableAgents,
  disabled,
  language,
  m,
  onSeedDraft,
  onSendStarter,
}: {
  personal: boolean;
  personalWelcome?: { name: string; addressAs?: string; opening?: string };
  automationSetup: boolean;
  automationSetupBound: boolean;
  automationWorkspace: boolean;
  agentSetup: boolean;
  skillDiscovery: boolean;
  embedded: boolean;
  handoffFrom?: ComponentProps<typeof SessionHandoffWelcomeCard>['handoffFrom'] | null;
  agentName: string;
  displayAgentId: string;
  selectableAgents: ComponentProps<typeof SessionHandoffWelcomeCard>['agents'];
  disabled: boolean;
  language: StoredLanguage;
  m: MessageBundle;
  onSeedDraft: (text: string) => void;
  onSendStarter?: (text: string) => void;
}) {
  if (personal && personalWelcome) {
    const heroIdea = getOnboardingHeroIdea(language);
    const shortcutLabel = assistantIdeasShortcutLabel();
    return (
      <div className="mx-auto flex w-full max-w-xl flex-col items-center gap-3 px-4 py-10 text-center text-fg">
        <h2 className="text-2xl font-semibold tracking-tight">
          {language === 'zh'
            ? `你好${personalWelcome.addressAs ? `，${personalWelcome.addressAs}` : ''}，我是 ${personalWelcome.name}`
            : `Hi${personalWelcome.addressAs ? `, ${personalWelcome.addressAs}` : ''}, I'm ${personalWelcome.name}`}
        </h2>
        <p className="max-w-md text-sm leading-relaxed text-fg-muted">
          {personalWelcome.opening
            ?? (language === 'zh'
              ? '把需要持续推进的事交给我——直接输入，或按 ⌘J 从下方场景库快速开始。'
              : 'Hand off ongoing work to me — type directly or pick a scenario below.')}
        </p>
        <button
          type="button"
          disabled={disabled}
          data-personal-welcome-hero
          onClick={() => {
            if (onSendStarter) onSendStarter(heroIdea.prompt);
            else onSeedDraft(heroIdea.prompt);
          }}
          className="mt-2 flex w-full max-w-md items-center gap-3 rounded-2xl border border-edge bg-surface-panel p-3.5 text-left transition-colors hover:border-accent/60 hover:bg-surface-grouped focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50"
        >
          <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent-fg">
            <User className="size-4" strokeWidth={1.9} aria-hidden />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold text-fg">{heroIdea.title}</span>
            <span className="mt-0.5 block text-xs leading-relaxed text-fg-muted">{heroIdea.desc}</span>
          </span>
          <span className="shrink-0 rounded-full bg-accent px-3 py-1 text-xs font-semibold text-on-accent">
            {language === 'zh' ? '立即开始' : 'Start'}
          </span>
        </button>
        <p className="text-xs text-fg-subtle">
          {language === 'zh'
            ? `也可以按 ${shortcutLabel} 或点击下方「灵感」胶囊探索更多场景`
            : `Or press ${shortcutLabel} / click Ideas below to explore scenarios`}
        </p>
      </div>
    );
  }
  if (automationSetup) {
    return (
      <div className="mx-auto max-w-xl px-4 py-10 text-center">
        <h2 className="text-xl font-semibold text-fg">
          {automationSetupBound
            ? (language === 'zh' ? '想怎么调整这个任务？' : 'What would you like to change?')
            : (language === 'zh' ? '你想安排什么任务？' : 'What would you like to schedule?')}
        </h2>
        <p className="mt-2 text-sm leading-6 text-fg-muted">
          {automationSetupBound
            ? (language === 'zh' ? '直接说要改的内容、时间，或告诉我暂停、恢复。' : 'Change what it does or when it runs, or ask to pause or resume.')
            : (language === 'zh' ? '说说要做的事，时间和细节我们一起确定。' : 'Tell us what to do. We’ll work out the timing and details together.')}
        </p>
        {!automationWorkspace ? (
          <Link className="mt-4 inline-block text-xs text-fg-muted hover:text-fg" to="/tasks/automations">
            {language === 'zh' ? '← 返回自动化' : '← Back to automations'}
          </Link>
        ) : null}
      </div>
    );
  }
  if (agentSetup) {
    return (
      <AgentSetupWelcome
        agentName={agentName}
        messages={m.agentsSettings}
        disabled={disabled}
        onPick={onSeedDraft}
      />
    );
  }
  if (skillDiscovery) {
    return (
      <SkillDiscoveryWelcome
        sk={m.skills}
        disabled={disabled}
        onPick={(text) => onSeedDraft(buildComposerDraftSeed('find-skills', text)!)}
      />
    );
  }
  if (!embedded && handoffFrom) {
    return (
      <SessionHandoffWelcomeCard
        handoffFrom={handoffFrom}
        targetAgentId={displayAgentId}
        agents={selectableAgents}
      />
    );
  }
  return undefined;
}

export function ChatAssistantCalibrationCard({
  language,
  onDismiss,
}: {
  language: StoredLanguage;
  onDismiss: (draft?: string) => void;
}) {
  return (
    <div className="mx-auto w-full max-w-2xl rounded-2xl border border-edge-subtle bg-surface-panel px-4 py-3 text-sm">
      <p className="text-fg-muted">
        {language === 'zh'
          ? '这个回答合适吗？点选后可以在输入框修改，再发给我。'
          : 'Did that response work for you? Pick an adjustment, edit it, then send.'}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        {([
          [
            language === 'zh' ? '再短一点' : 'Make it shorter',
            language === 'zh' ? '这次回答再短一点。' : 'Please make this answer shorter.',
          ],
          [
            language === 'zh' ? '更温和一点' : 'A little gentler',
            language === 'zh' ? '这次回答的语气更温和一点。' : 'Please make this answer a little gentler.',
          ],
        ] as const).map(([label, draft]) => (
          <button
            key={label}
            type="button"
            onClick={() => onDismiss(draft)}
            className="rounded-full border border-edge px-3 py-1.5 text-xs text-fg transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            {label}
          </button>
        ))}
        <button
          type="button"
          onClick={() => onDismiss()}
          className="rounded-full px-3 py-1.5 text-xs text-fg-muted transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          {language === 'zh' ? '这样就好' : 'Looks good'}
        </button>
      </div>
    </div>
  );
}
