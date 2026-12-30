import { ArrowRight, Loader2, MessageSquarePlus, Plus, Settings2, Store, Terminal } from 'lucide-react';
import { useId, type ReactNode } from 'react';

import { ExternalRuntimeAvatar } from '@/components/brand/external-runtime-avatar';
import { Button } from '@/components/ui/button';
import { PageTabs, type PageTabItem } from '@/components/ui/page-tabs';
import { Select, SelectOption } from '@/components/ui/popover-select';
import { AgentAvatarDisplay } from '@/features/agents/agent-avatar-display';
import {
  agentListDisplayDescription,
  agentListDisplayName,
  isAssistantRecordId,
  isBuiltInBaselineAgent,
} from '@/features/agents/agent-display-names';
import { AgentStatusBadges } from '@/features/agents/agent-status-badges';
import {
  ExternalRuntimeCatalogSection,
  ExternalRuntimeStatusDot,
  externalRuntimeDisplayName,
  externalRuntimeMatchesQuery,
  externalRuntimeStatusLabel,
  formatExternalRuntimeSummary,
} from '@/features/agents/external-runtime-config';
import {
  EXTERNAL_AGENT_KINDS,
  type ExternalAgentKind,
  type ExternalRuntimeProbeResult,
  type GatewayAgentRow,
} from '@/features/settings/types/agent-gateway';
import type { AgentsSettingsMessages } from '@/i18n/messages';
import { isCloudModeEnabled } from '@/lib/cloud-mode';
import { cn } from '@/lib/cn';

export const agentDirectoryGrid = 'grid grid-cols-1 gap-3.5 @min-[42rem]/agent-directory:grid-cols-2 @min-[68rem]/agent-directory:grid-cols-3';

export type AgentDirectoryTab = 'all' | 'standard' | 'external' | 'store';

type DirectoryItem = { agent: GatewayAgentRow; name: string; description: string };

type DirectoryBuckets = {
  assistants: DirectoryItem[];
  external: DirectoryItem[];
  experts: DirectoryItem[];
};

function SectionHeading({
  id,
  title,
  count,
  action,
}: {
  id: string;
  title: string;
  count?: number;
  action?: React.ReactNode;
}) {
  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <div className="flex min-w-0 items-center gap-2">
        <h2 id={id} className="text-sm font-semibold text-fg">{title}</h2>
        {typeof count === 'number' && count > 0 ? (
          <span className="rounded-full bg-surface-hover px-2 py-0.5 text-[11px] font-medium tabular-nums text-fg-muted">
            {count}
          </span>
        ) : null}
      </div>
      {action}
    </div>
  );
}

export function AgentsListGrid({
  agents,
  externalRuntimes,
  externalRuntimesLoading = false,
  refreshingRuntimes = false,
  connectingRuntimeKind = null,
  activeTab,
  search,
  tuiDefaultAgentId,
  tuiDefaultAgentSaving = false,
  busy,
  zh,
  messages,
  onTabChange,
  onTuiDefaultAgentChange,
  onOpen,
  onChat,
  onAddRuntime,
  onQuickConnectRuntime,
  onRuntimeSignedIn,
  onRefreshRuntimes,
  storeContent,
}: {
  agents: GatewayAgentRow[];
  externalRuntimes?: ExternalRuntimeProbeResult[];
  externalRuntimesLoading?: boolean;
  refreshingRuntimes?: boolean;
  connectingRuntimeKind?: ExternalAgentKind | null;
  activeTab: AgentDirectoryTab;
  search: string;
  tuiDefaultAgentId?: string;
  tuiDefaultAgentSaving?: boolean;
  busy: boolean;
  zh: boolean;
  messages: AgentsSettingsMessages;
  onTabChange: (tab: AgentDirectoryTab) => void;
  onTuiDefaultAgentChange?: (agentId: string) => void;
  onOpen: (agentId: string) => void;
  onChat: (agentId: string) => void;
  onAddRuntime: (kind: ExternalAgentKind) => void;
  onQuickConnectRuntime?: (kind: ExternalAgentKind) => void;
  onRuntimeSignedIn?: (kind: ExternalAgentKind, probe?: ExternalRuntimeProbeResult) => void;
  onRefreshRuntimes: () => void;
  storeContent?: ReactNode;
}) {
  const headingId = useId();
  const query = search.trim().toLowerCase();
  const runtimeByKind = new Map<ExternalAgentKind, ExternalRuntimeProbeResult>(
    (externalRuntimes ?? []).map((probe) => [probe.kind, probe]),
  );

  const allBuckets: DirectoryBuckets = { assistants: [], external: [], experts: [] };
  const filteredBuckets: DirectoryBuckets = { assistants: [], external: [], experts: [] };
  const configuredExternalKinds = new Set<ExternalAgentKind>();

  for (const agent of agents) {
    const executionKind = agent.override.execution?.kind;
    if (executionKind) configuredExternalKinds.add(executionKind);

    const name = agentListDisplayName(agent, messages);
    const runtimeProbe = executionKind ? runtimeByKind.get(executionKind) : undefined;
    const rawDescription = agentListDisplayDescription(agent, messages) || agent.override.profile?.instructions?.trim() || '';
    const description = rawDescription || (executionKind ? formatExternalRuntimeSummary(executionKind, runtimeProbe, zh) : '');
    const item = { agent, name, description };

    const targetKey: keyof DirectoryBuckets =
      isAssistantRecordId(agent.id) || agent.id === 'main'
        ? 'assistants'
        : executionKind
          ? 'external'
          : 'experts';

    if (targetKey === 'assistants' && isAssistantRecordId(agent.id)) {
      allBuckets.assistants.unshift(item);
    } else {
      allBuckets[targetKey].push(item);
    }

    const matchesQuery = !query || [name, description, agent.id, executionKind ?? ''].some((value) => value.toLowerCase().includes(query));
    if (!matchesQuery) continue;

    if (targetKey === 'assistants' && isAssistantRecordId(agent.id)) {
      filteredBuckets.assistants.unshift(item);
    } else {
      filteredBuckets[targetKey].push(item);
    }
  }

  const connectableRuntimes = EXTERNAL_AGENT_KINDS.filter((kind) => {
    if (configuredExternalKinds.has(kind)) return false;
    const probe = runtimeByKind.get(kind);
    return Boolean(probe?.installed) && externalRuntimeMatchesQuery(kind, probe, query, zh);
  });

  const externalNeedsAttention = EXTERNAL_AGENT_KINDS.some((kind) => {
    const probe = runtimeByKind.get(kind);
    if (!probe) return false;
    const relevant = configuredExternalKinds.has(kind) || probe.installed;
    return relevant && (probe.status === 'unauthenticated' || probe.status === 'warning' || probe.status === 'error');
  });

  const cloudMode = isCloudModeEnabled();
  const standardTotal = allBuckets.assistants.length + allBuckets.experts.length;
  const externalTotal = cloudMode ? 0 : allBuckets.external.length;
  const allChatableTotal = standardTotal + externalTotal;

  const tabs: readonly PageTabItem<AgentDirectoryTab>[] = [
    { id: 'all', label: messages.listTabAll, count: allChatableTotal },
    { id: 'standard', label: messages.listTabStandard, count: standardTotal },
    ...(!cloudMode ? [{
      id: 'external' as const,
      label: messages.listTabExternal,
      count: externalTotal,
      suffix: externalNeedsAttention ? (
        <span className="inline-block size-1.5 rounded-full bg-warning-solid" aria-hidden />
      ) : undefined,
    }] : []),
    ...(storeContent !== undefined
      ? [{ id: 'store' as const, label: zh ? '智能体市场' : 'Agent Store', icon: Store }]
      : []),
  ];

  const renderAgentCard = ({ agent, name, description }: DirectoryItem, canChat = true) => {
    const settingsLabel = (isBuiltInBaselineAgent(agent) ? messages.listViewAgent : messages.listConfigureAgent).replace('{{name}}', name);
    const chatLabel = messages.listChatWithName.replace('{{name}}', name);
    const executionKind = agent.override.execution?.kind;
    const runtimeStatus = executionKind ? runtimeByKind.get(executionKind)?.status : undefined;

    return (
      <li
        key={agent.id}
        data-agent-card={agent.id}
        className="relative isolate grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] grid-rows-[auto_1fr] items-center gap-x-3.5 gap-y-2 rounded-xl bg-surface-panel p-3.5"
      >
        <button
          type="button"
          className="absolute inset-0 cursor-pointer rounded-[inherit] transition-colors hover:bg-surface-hover/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent disabled:cursor-default disabled:hover:bg-transparent"
          aria-label={settingsLabel}
          title={settingsLabel}
          disabled={busy}
          onClick={() => onOpen(agent.id)}
        />
        <AgentAvatarDisplay
          agentId={agent.id}
          avatar={agent.avatar}
          runtimeBadge={executionKind}
          size={40}
          className="pointer-events-none relative col-start-1 row-span-2 row-start-1 size-10"
        />
        <div className="pointer-events-none relative col-span-2 col-start-2 row-start-1 flex min-w-0 items-start justify-between gap-2">
          <h3 className="truncate text-sm font-semibold text-fg" title={name}>{name}</h3>
          <div className="flex max-w-[65%] shrink-0 flex-wrap justify-end gap-1">
            <AgentStatusBadges
              agent={agent}
              tuiDefaultAgentId={tuiDefaultAgentId}
              runtimeStatus={runtimeStatus}
              messages={messages}
              showCustom={false}
              className="justify-end"
            />
            {!agent.override.enabled ? (
              <span className="rounded-full bg-surface-hover px-2 py-0.5 text-[11px] font-medium text-fg-muted">
                {messages.listDisabledBadge}
              </span>
            ) : null}
          </div>
        </div>
        {description ? (
          <p className="pointer-events-none relative col-start-2 row-start-2 line-clamp-2 min-w-0 break-words text-xs leading-[1.35rem] text-fg-muted">
            {description}
          </p>
        ) : null}
        {canChat && agent.override.enabled ? (
          <Button
            variant="ghost"
            className="relative col-start-3 row-start-2 min-h-11 min-w-11 gap-1.5 rounded-lg px-2"
            aria-label={chatLabel}
            title={chatLabel}
            disabled={busy}
            onClick={() => onChat(agent.id)}
          >
            <MessageSquarePlus className="size-4" aria-hidden />
            <span className="hidden @min-[49rem]/agent-directory:inline">{messages.listChatAction}</span>
          </Button>
        ) : null}
      </li>
    );
  };

  const renderConnectableRuntimeCard = (kind: ExternalAgentKind) => {
    const probe = runtimeByKind.get(kind);
    const needsSignIn = probe?.status === 'unauthenticated';
    const isReady = probe?.status === 'ready';
    const isConnecting = connectingRuntimeKind === kind;
    const title = externalRuntimeDisplayName(kind);
    const actionLabel = isConnecting
      ? (zh ? '接入中…' : 'Connecting…')
      : needsSignIn
        ? messages.listExternalSignInAndConnect
        : isReady && onQuickConnectRuntime
          ? (zh ? '一键接入' : 'Quick connect')
          : messages.listExternalConnectAction;
    const handleConnectClick = () => {
      if (isReady && onQuickConnectRuntime) {
        onQuickConnectRuntime(kind);
        return;
      }
      onAddRuntime(kind);
    };
    const hint = probe?.version
      ? `${probe.version} · ${needsSignIn ? messages.listExternalSignInHint : messages.listExternalDetectedHint}`
      : (probe?.message || (needsSignIn ? messages.listExternalSignInHint : messages.listExternalDetectedHint));

    return (
      <li
        key={`connectable-${kind}`}
        data-connectable-runtime={kind}
        className="relative isolate grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] grid-rows-[auto_1fr] items-center gap-x-3.5 gap-y-2 rounded-xl border border-dashed border-edge-strong bg-surface-grouped/75 p-3.5 transition-colors hover:bg-surface-panel"
      >
        <button
          type="button"
          className="absolute inset-0 cursor-pointer rounded-[inherit] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent disabled:cursor-default"
          aria-label={`${actionLabel} ${title}`}
          disabled={busy || isConnecting}
          onClick={handleConnectClick}
        />
        <div className="pointer-events-none relative col-start-1 row-span-2 row-start-1 flex size-10 items-center justify-center">
          <ExternalRuntimeAvatar kind={kind} size={40} />
        </div>
        <div className="pointer-events-none relative col-span-2 col-start-2 row-start-1 flex min-w-0 items-start justify-between gap-2">
          <h3 className="truncate text-sm font-semibold text-fg" title={title}>{title}</h3>
          <span
            className={cn(
              'inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium',
              needsSignIn ? 'bg-warning-soft text-warning-fg' : 'bg-surface-hover text-fg-muted',
            )}
          >
            <ExternalRuntimeStatusDot status={probe?.status} className="size-1.5" />
            {externalRuntimeStatusLabel(probe?.status, zh)}
          </span>
        </div>
        <p className="pointer-events-none relative col-start-2 row-start-2 line-clamp-2 min-w-0 break-words text-xs leading-[1.35rem] text-fg-muted" title={hint}>
          {hint}
        </p>
        <Button
          variant={isReady && onQuickConnectRuntime ? 'primary' : 'secondary'}
          className="relative col-start-3 row-start-2 h-9 shrink-0 gap-1 rounded-lg px-2.5 text-xs"
          disabled={busy || isConnecting}
          onClick={handleConnectClick}
        >
          {isConnecting ? (
            <Loader2 className="size-3.5 animate-spin" aria-hidden />
          ) : (
            <Plus className="size-3.5" aria-hidden />
          )}
          <span>{actionLabel}</span>
        </Button>
      </li>
    );
  };

  const renderCardsList = (items: DirectoryItem[], canChat = true) => (
    <ul className={agentDirectoryGrid}>
      {items.map((item) => renderAgentCard(item, canChat))}
    </ul>
  );

  const hasMatchingRuntimeInCatalog = EXTERNAL_AGENT_KINDS.some((kind) =>
    externalRuntimeMatchesQuery(kind, runtimeByKind.get(kind), query, zh),
  );

  const showExternalSectionInAll = filteredBuckets.external.length > 0 || connectableRuntimes.length > 0;
  const hasVisibleContent = activeTab === 'external'
    ? filteredBuckets.external.length > 0 || hasMatchingRuntimeInCatalog
    : activeTab === 'standard'
      ? filteredBuckets.assistants.length > 0 || filteredBuckets.experts.length > 0
      : filteredBuckets.assistants.length > 0 || showExternalSectionInAll || filteredBuckets.experts.length > 0;

  const enabledAgents = agents.filter((agent) => agent.override.enabled);

  return (
    <div className="@container/agent-directory flex min-w-0 flex-col gap-6">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
        <PageTabs
          items={tabs}
          activeTab={activeTab}
          onChange={onTabChange}
          ariaLabel={messages.listTabsAria}
          tabIdPrefix="agents-directory-tab"
        />
        {!cloudMode && activeTab !== 'store' && onTuiDefaultAgentChange && enabledAgents.length > 0 ? (
          <div className="flex min-w-0 items-center gap-2">
            <span className="inline-flex shrink-0 items-center gap-1.5 text-xs font-medium text-fg-muted">
              {tuiDefaultAgentSaving ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden />
              ) : (
                <Terminal className="size-3.5" aria-hidden />
              )}
              {messages.tuiDefaultAgentLabel}
            </span>
            <Select
              value={tuiDefaultAgentId ?? ''}
              disabled={busy || tuiDefaultAgentSaving}
              align="end"
              aria-label={messages.tuiDefaultAgentAria}
              onChange={(event) => {
                const nextId = event.target.value;
                if (nextId && nextId !== tuiDefaultAgentId) {
                  onTuiDefaultAgentChange(nextId);
                }
              }}
              className="h-8 min-w-36 max-w-52 rounded-lg border border-edge bg-surface-panel px-2.5 text-xs text-fg"
            >
              {enabledAgents.map((agent) => (
                <SelectOption key={agent.id} value={agent.id}>
                  {agentListDisplayName(agent, messages)}
                </SelectOption>
              ))}
            </Select>
          </div>
        ) : null}
      </div>

      {activeTab === 'store' && storeContent !== undefined ? (
        storeContent
      ) : (
        <>
          {!hasVisibleContent ? (
            <p role="status" className="rounded-xl bg-surface-panel p-4 text-sm text-fg-muted">
              {agents.length > 0 || query ? messages.listEmpty : messages.listNoAgentsYet}
            </p>
          ) : null}

      {activeTab !== 'external' && filteredBuckets.assistants.length > 0 ? (
        <section aria-labelledby={`${headingId}-assistants`}>
          <SectionHeading
            id={`${headingId}-assistants`}
            title={messages.listAssistantsHeading}
            count={filteredBuckets.assistants.length}
          />
          {renderCardsList(filteredBuckets.assistants)}
        </section>
      ) : null}

      {!cloudMode && activeTab === 'all' && showExternalSectionInAll ? (
        <section aria-labelledby={`${headingId}-external`} data-external-agents-section>
          <SectionHeading
            id={`${headingId}-external`}
            title={messages.listExternalHeading}
            count={filteredBuckets.external.length}
            action={(
              <Button
                variant="ghost"
                className="h-8 gap-1.5 px-2 text-xs text-fg-muted"
                onClick={() => onTabChange('external')}
              >
                <Settings2 className="size-3.5" aria-hidden />
                {messages.listExternalManageAction}
              </Button>
            )}
          />
          <ul className={agentDirectoryGrid}>
            {filteredBuckets.external.map((item) => renderAgentCard(item))}
            {connectableRuntimes.map((kind) => renderConnectableRuntimeCard(kind))}
          </ul>
        </section>
      ) : null}

      {!cloudMode && activeTab === 'all' && !showExternalSectionInAll && !query ? (
        <div
          data-external-agents-promo
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-edge-strong bg-surface-panel/75 px-4 py-3"
        >
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <div className="flex shrink-0 items-center -space-x-1.5">
              <span className="flex size-8 items-center justify-center rounded-lg bg-surface-base ring-1 ring-edge">
                <ExternalRuntimeAvatar kind="claude" size={20} />
              </span>
              <span className="flex size-8 items-center justify-center rounded-lg bg-surface-base ring-1 ring-edge">
                <ExternalRuntimeAvatar kind="codex" size={20} />
              </span>
              <span className="flex size-8 items-center justify-center rounded-lg bg-surface-base ring-1 ring-edge">
                <ExternalRuntimeAvatar kind="agy" size={20} />
              </span>
            </div>
            <div className="min-w-0">
              <p className="text-sm font-medium text-fg">
                {zh ? '接入 Claude Code、Codex 或 Antigravity' : 'Connect Claude Code, Codex, or Antigravity'}
              </p>
              <p className="mt-0.5 text-xs leading-5 text-fg-muted">
                {zh
                  ? '复用已有订阅，叠加 xopc 记忆上下文、内置浏览器与手机/消息渠道远程派活和审批。'
                  : 'Reuse your subscriptions with xopc memory, built-in browser, and remote approvals from mobile & channels.'}
              </p>
            </div>
          </div>
          <Button
            variant="secondary"
            className="h-8 shrink-0 gap-1.5 rounded-lg px-3 text-xs"
            onClick={() => onTabChange('external')}
          >
            <span>{zh ? '去接入' : 'Connect'}</span>
            <ArrowRight className="size-3.5" aria-hidden />
          </Button>
        </div>
      ) : null}

      {activeTab !== 'external' && filteredBuckets.experts.length > 0 ? (
        <section aria-labelledby={`${headingId}-experts`}>
          <SectionHeading
            id={`${headingId}-experts`}
            title={messages.listExpertsHeading}
            count={filteredBuckets.experts.length}
          />
          {renderCardsList(filteredBuckets.experts)}
        </section>
      ) : null}

      {!cloudMode && activeTab === 'external' ? (
        <>
          {filteredBuckets.external.length > 0 ? (
            <section aria-labelledby={`${headingId}-external-connected`} data-external-connected-section>
              <SectionHeading
                id={`${headingId}-external-connected`}
                title={messages.listExternalConnectedHeading}
                count={filteredBuckets.external.length}
              />
              {renderCardsList(filteredBuckets.external)}
            </section>
          ) : null}

          <ExternalRuntimeCatalogSection
            runtimes={externalRuntimes}
            loading={externalRuntimesLoading}
            refreshing={refreshingRuntimes}
            connectingKind={connectingRuntimeKind}
            agents={agents}
            zh={zh}
            messages={messages}
            query={search}
            headingId={`${headingId}-runtimes`}
            onRefresh={onRefreshRuntimes}
            onAddRuntime={onAddRuntime}
            onQuickConnect={onQuickConnectRuntime}
            onRuntimeSignedIn={onRuntimeSignedIn}
            onOpenAgent={onOpen}
          />
        </>
      ) : null}
        </>
      )}
    </div>
  );
}
