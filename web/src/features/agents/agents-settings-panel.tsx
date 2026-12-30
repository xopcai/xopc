import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { ChevronDown, Plus, Settings, SlidersHorizontal, Sparkles, Terminal } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import useSWR from 'swr';

import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Skeleton } from '@/components/ui/skeleton';
import {
  CapabilityHeaderSearch,
  type CapabilityHeaderActionChange,
} from '@/features/capabilities/capability-header-actions';
import { useGatewayConfigSwr } from '@/features/gateway/gateway-config-swr';
import { newAgentSetupHref } from '@/features/chat/session/composer-handoff-params';
import { navigateToNewChat } from '@/features/chat/session/new-chat-navigation';
import { rememberSelectedAgent } from '@/features/chat/session/new-session-preferences';
import { useAssistantProfile } from '@/features/assistant/use-assistant-profile';
import { externalRuntimeDefaultAvatar } from '@/components/brand/external-runtime-avatar';
import { bumpAgentAvatarCacheRevision } from '@/features/agents/agent-avatar-cache';
import { XOPC_CUSTOM_AVATAR } from '@/features/agents/agent-avatar-dicebear-value';
import { AgentEditor } from '@/features/agents/agent-editor';
import { AGENTS_APP_LIST_PATH, agentsAppDetailPath } from '@/features/agents/agents-app-path';
import { agentListDisplayName, isBuiltInBaselineAgent } from '@/features/agents/agent-display-names';
import { AgentsEditorModal } from '@/features/agents/agents-editor-modal';
import {
  agentDirectoryGrid,
  AgentsListGrid,
  type AgentDirectoryTab,
} from '@/features/agents/agents-list-grid';
import { AgentStorePanel } from '@/features/agents/agent-store-panel';
import { CreateAgentDialog, type ManualAgentDraft } from '@/features/agents/create-agent-dialog';
import { SettingsPageFrame } from '@/features/settings/settings-page-layout';
import { useQuickConnectExternalRuntime } from '@/features/agents/use-external-runtimes-discovery';
import {
  createGatewayAgent,
  deleteGatewayAgent,
  fetchExternalAgentRuntimes,
  fetchGatewayAgents,
  updateTuiDefaultAgent,
  uploadGatewayAgentAvatar,
} from '@/features/settings/agents-admin-api';
import type { ExternalAgentKind, ExternalRuntimeProbeResult, GatewayAgentRow } from '@/features/settings/types/agent-gateway';
import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { interaction } from '@/lib/interaction';
import { useGatewayStore } from '@/stores/gateway-store';
import { isCloudModeEnabled } from '@/lib/cloud-mode';
import { useLocaleStore } from '@/stores/locale-store';

const capabilityPagePadding = 'px-4 pb-7 pt-3 sm:px-6 lg:px-8 lg:pb-9 lg:pt-4';
const capabilityPageWidth = 'max-w-7xl';
type PendingConfirmation =
  | { kind: 'discard'; destination: string }
  | { kind: 'delete'; agentId: string; displayName: string };

function AgentsSkeleton() {
  return (
    <SettingsPageFrame gap="gap-6" padding={capabilityPagePadding} className={capabilityPageWidth}>
      <div className="@container/agent-directory flex flex-col gap-6">
        <div className="flex items-center gap-2">
          <Skeleton className="h-9 w-20 rounded-lg" />
          <Skeleton className="h-9 w-28 rounded-lg" />
          <Skeleton className="h-9 w-24 rounded-lg" />
        </div>
        {[2, 3].map((count) => (
          <div key={count} className="space-y-3">
            <Skeleton className="h-5 w-24" />
            <div className={agentDirectoryGrid}>
              {Array.from({ length: count }, (_, index) => <Skeleton key={index} className="h-24 rounded-xl" />)}
            </div>
          </div>
        ))}
      </div>
    </SettingsPageFrame>
  );
}

export function AgentsSettingsPanel({
  agentId,
  onHeaderActionChange,
}: {
  agentId?: string;
  onHeaderActionChange?: CapabilityHeaderActionChange;
}) {
  const token = useGatewayStore((state) => state.conversationId);
  const language = useLocaleStore((state) => state.language);
  const zh = language === 'zh';
  const messageBundle = messages(language);
  const agentsMessages = messageBundle.agentsSettings;
  const navigate = useNavigate();
  const { profile: personalProfile } = useAssistantProfile();
  const { data, error, isLoading, mutate } = useSWR(token ? 'settings-gateway-agents' : null, fetchGatewayAgents);
  const cloudMode = useGatewayStore((state) => state.cloudMode) || isCloudModeEnabled();
  const {
    data: externalRuntimes,
    isLoading: externalRuntimesLoading,
    mutate: mutateExternalRuntimes,
  } = useSWR(
    token && !cloudMode ? 'settings-external-agent-runtimes' : null,
    fetchExternalAgentRuntimes,
    { revalidateOnFocus: false },
  );
  const [refreshingRuntimes, setRefreshingRuntimes] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();
  const storeInstallParam = searchParams.get('storeInstall')?.trim() || null;
  const storeVersionParam = searchParams.get('storeVersion')?.trim() || null;
  const tabParam = searchParams.get('tab')?.trim() || null;
  const resolveTabParam = (raw: string | null): AgentDirectoryTab | null => {
    if (raw === 'external' && cloudMode) return 'all';
    if (raw === 'all' || raw === 'standard' || raw === 'external' || raw === 'store') return raw;
    return null;
  };
  const [activeTab, setActiveTab] = useState<AgentDirectoryTab>(() =>
    storeInstallParam ? 'store' : (resolveTabParam(tabParam) ?? 'all'),
  );
  const [search, setSearch] = useState('');

  useEffect(() => {
    if (storeInstallParam) {
      setActiveTab('store');
      return;
    }
    const nextTab = resolveTabParam(tabParam);
    if (nextTab) {
      setActiveTab(nextTab);
    }
  }, [storeInstallParam, tabParam]);

  const handleTabChange = useCallback((nextTab: AgentDirectoryTab) => {
    setActiveTab(nextTab);
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (nextTab === 'all') next.delete('tab');
      else next.set('tab', nextTab);
      if (nextTab !== 'store') {
        next.delete('storeInstall');
        next.delete('storeVersion');
      }
      return next.toString() === prev.toString() ? prev : next;
    }, { replace: true });
  }, [setSearchParams]);

  const clearStoreInstallParams = useCallback(() => {
    if (!searchParams.has('storeInstall') && !searchParams.has('storeVersion')) return;
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete('storeInstall');
      next.delete('storeVersion');
      return next;
    }, { replace: true });
  }, [searchParams, setSearchParams]);
  const { data: gatewayConfigData } = useGatewayConfigSwr(Boolean(token));
  const config = gatewayConfigData?.payload?.config as { tui?: { defaultAgent?: string } } | undefined;
  const tuiDefaultAgentId = config?.tui?.defaultAgent?.trim();
  const [busy, setBusy] = useState(false);
  const [tuiDefaultSaving, setTuiDefaultSaving] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [manualError, setManualError] = useState<string | null>(null);
  const [pendingConfirmation, setPendingConfirmation] = useState<PendingConfirmation | null>(null);
  const [manualDraft, setManualDraft] = useState<ManualAgentDraft>({
    open: false,
    name: '',
    avatar: '',
    pendingAvatar: null,
    instructions: '',
    workspace: '',
    execution: 'embedded',
    executionConfig: undefined,
  });
  const editorDirtyRef = useRef(false);

  const selected = data?.agents.find((agent) => agent.id === agentId);
  const startAgentCreation = useCallback(() => {
    if (!data) return;
    setActionError(null);
    rememberSelectedAgent(data.defaultId);
    navigate(newAgentSetupHref(), {
      state: { forceNewChat: true, agentId: data.defaultId },
    });
  }, [data, navigate]);

  const createAgentManually = useCallback(async () => {
    if (busy || !manualDraft.name.trim()) return;
    setBusy(true);
    setManualError(null);
    try {
      const avatarValue = manualDraft.pendingAvatar
        ? XOPC_CUSTOM_AVATAR
        : manualDraft.avatar?.trim() || undefined;
      const next = await createGatewayAgent({
        profile: {
          name: manualDraft.name.trim(),
          ...(avatarValue ? { avatar: avatarValue } : {}),
          ...(manualDraft.instructions.trim() ? { instructions: manualDraft.instructions.trim() } : {}),
        },
        ...(manualDraft.execution !== 'embedded'
          ? { execution: manualDraft.executionConfig?.kind === manualDraft.execution ? manualDraft.executionConfig : { kind: manualDraft.execution } }
          : {}),
        ...(manualDraft.workspace.trim() ? { workspace: manualDraft.workspace.trim() } : {}),
      });
      if (manualDraft.pendingAvatar) {
        await uploadGatewayAgentAvatar(next.createdAgentId, manualDraft.pendingAvatar);
        bumpAgentAvatarCacheRevision(next.createdAgentId);
      }
      setManualDraft({ open: false, name: '', avatar: '', pendingAvatar: null, instructions: '', workspace: '', execution: 'embedded', executionConfig: undefined });
      void mutate(next, { revalidate: false });
      rememberSelectedAgent(next.createdAgentId);
      navigate('/chat/new?projectScope=none', {
        state: { forceNewChat: true, agentId: next.createdAgentId, fromAgentEditor: true },
      });
    } catch (cause) {
      setManualError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }, [busy, manualDraft, mutate, navigate]);

  const {
    connectingKind: connectingRuntimeKind,
    connect: quickConnectRuntime,
  } = useQuickConnectExternalRuntime();

  const handleQuickConnectRuntime = useCallback(async (kind: ExternalAgentKind) => {
    setActionError(null);
    try {
      const result = await quickConnectRuntime(kind);
      void mutate(result.payload.agents, { revalidate: false });
      void mutateExternalRuntimes();
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [mutate, mutateExternalRuntimes, quickConnectRuntime]);

  const handleRuntimeSignedIn = useCallback(async (kind: ExternalAgentKind, _probe?: ExternalRuntimeProbeResult) => {
    setActionError(null);
    void mutateExternalRuntimes(() => fetchExternalAgentRuntimes({ refresh: true }), { revalidate: false });
    const alreadyConfigured = data?.agents.some(
      (agent) => agent.override.enabled !== false && agent.override.execution?.kind === kind,
    );
    if (!alreadyConfigured) {
      await handleQuickConnectRuntime(kind);
    }
  }, [data?.agents, handleQuickConnectRuntime, mutateExternalRuntimes]);

  const openQuickAddRuntime = useCallback((kind: ExternalAgentKind) => {
    setManualError(null);
    setManualDraft({
      open: true,
      name: kind === 'codex' ? 'Codex' : kind === 'claude' ? 'Claude Code' : 'Antigravity',
      avatar: externalRuntimeDefaultAvatar(kind),
      pendingAvatar: null,
      instructions: '',
      workspace: '',
      execution: kind,
      executionConfig: { kind },
    });
  }, []);

  const openManualCreate = useCallback(() => {
    setManualError(null);
    setManualDraft({
      open: true,
      name: '',
      avatar: '',
      pendingAvatar: null,
      instructions: '',
      workspace: '',
      execution: 'embedded',
      executionConfig: undefined,
    });
  }, []);

  const searchPlaceholder = activeTab === 'store'
    ? agentsMessages.listSearchStorePlaceholder
    : activeTab === 'external'
      ? agentsMessages.listSearchExternalPlaceholder
      : agentsMessages.listSearchPlaceholder;

  const headerContribution = useMemo(() => {
    const menuItemClass = cn(
      'touch-target flex cursor-pointer items-start gap-2.5 rounded-lg px-2.5 py-2 text-left text-fg outline-none data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50 data-[highlighted]:bg-surface-hover',
      interaction.transition,
    );

    return {
      search: (
        <CapabilityHeaderSearch
          value={search}
          onChange={setSearch}
          placeholder={searchPlaceholder}
        />
      ),
      searchLabel: searchPlaceholder,
      primary: (
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <Button
              variant="primary"
              className="h-9 shrink-0 gap-1.5"
              aria-label={agentsMessages.listNewAgentCard}
            >
              <Plus className="size-4" aria-hidden />
              <span className="hidden sm:inline">{agentsMessages.listNewAgentCard}</span>
              <ChevronDown className="size-3.5 opacity-85" aria-hidden />
            </Button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              align="end"
              sideOffset={6}
              className="z-50 w-72 rounded-xl border border-edge bg-surface-overlay p-1.5 shadow-popover"
            >
              <DropdownMenu.Item
                className={menuItemClass}
                disabled={!data}
                onSelect={startAgentCreation}
              >
                <Sparkles className="mt-0.5 size-4 shrink-0 text-accent-fg" strokeWidth={1.75} aria-hidden />
                <span className="min-w-0">
                  <span className="block text-sm font-medium leading-5 text-fg">{agentsMessages.createMenuChatTitle}</span>
                  <span className="block text-xs leading-4 text-fg-muted">{agentsMessages.createMenuChatDescription}</span>
                </span>
              </DropdownMenu.Item>
              <DropdownMenu.Item
                className={menuItemClass}
                onSelect={openManualCreate}
              >
                <SlidersHorizontal className="mt-0.5 size-4 shrink-0 text-fg-muted" strokeWidth={1.75} aria-hidden />
                <span className="min-w-0">
                  <span className="block text-sm font-medium leading-5 text-fg">{agentsMessages.manualCreateMenu}</span>
                  <span className="block text-xs leading-4 text-fg-muted">{agentsMessages.createMenuManualDescription}</span>
                </span>
              </DropdownMenu.Item>
              <DropdownMenu.Separator className="my-1 h-px bg-edge-subtle" />
              <DropdownMenu.Item
                className={menuItemClass}
                onSelect={() => {
                  if (activeTab === 'external') {
                    const preferred = externalRuntimes?.find((entry) => entry.installed)?.kind ?? 'codex';
                    openQuickAddRuntime(preferred);
                    return;
                  }
                  handleTabChange('external');
                }}
              >
                <Terminal className="mt-0.5 size-4 shrink-0 text-fg-muted" strokeWidth={1.75} aria-hidden />
                <span className="min-w-0">
                  <span className="block text-sm font-medium leading-5 text-fg">{agentsMessages.createMenuExternalTitle}</span>
                  <span className="block text-xs leading-4 text-fg-muted">{agentsMessages.createMenuExternalDescription}</span>
                </span>
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      ),
      overflow: (
        <Button
          variant="secondary"
          className="size-9 shrink-0 p-0"
          aria-label={agentsMessages.headerDefaultsAction}
          title={agentsMessages.headerDefaultsAction}
          onClick={() => navigate('/settings/agent-defaults')}
        >
          <Settings className="size-4" aria-hidden />
        </Button>
      ),
    };
  }, [
    activeTab,
    agentsMessages.createMenuChatDescription,
    agentsMessages.createMenuChatTitle,
    agentsMessages.createMenuExternalDescription,
    agentsMessages.createMenuExternalTitle,
    agentsMessages.createMenuManualDescription,
    agentsMessages.headerDefaultsAction,
    agentsMessages.listNewAgentCard,
    agentsMessages.manualCreateMenu,
    data,
    externalRuntimes,
    handleTabChange,
    navigate,
    openManualCreate,
    openQuickAddRuntime,
    search,
    searchPlaceholder,
    startAgentCreation,
  ]);

  useLayoutEffect(() => {
    onHeaderActionChange?.(headerContribution);
    return () => onHeaderActionChange?.(null);
  }, [headerContribution, onHeaderActionChange]);

  const deleteAgent = async (agent: GatewayAgentRow) => {
    setBusy(true);
    setActionError(null);
    try {
      await deleteGatewayAgent(agent.id);
      navigate(AGENTS_APP_LIST_PATH);
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const startChat = (id: string) => {
    if (id === personalProfile?.agentId) {
      navigate('/assistant');
      return;
    }
    rememberSelectedAgent(id);
    navigateToNewChat(navigate, '/chat/new', { state: { forceNewChat: true, agentId: id, fromAgentEditor: true } });
  };

  const tuneAgentInChat = (agent: GatewayAgentRow) => {
    if (!data) return;
    const displayName = agentListDisplayName(agent, agentsMessages);
    const draft = zh
      ? `帮我微调助手「${displayName}」（ID: ${agent.id}）的定位、风格或能力边界：`
      : `Help me refine the agent "${displayName}" (ID: ${agent.id}) — its role, style, or capability boundaries: `;
    const params = new URLSearchParams({
      projectScope: 'none',
      skill: 'design-agent',
      draft,
    });
    rememberSelectedAgent(data.defaultId);
    navigateToNewChat(navigate, `/chat/new?${params.toString()}`, {
      state: { forceNewChat: true, agentId: data.defaultId, fromAgentEditor: true },
    });
  };

  const createAgentFromBaseline = (agent: GatewayAgentRow) => {
    if (!data) return;
    const displayName = agentListDisplayName(agent, agentsMessages);
    const draft = zh
      ? `基于内置「${displayName}」（ID: ${agent.id}）的定位，帮我新建一个专属智能体，我希望它：`
      : `Based on the built-in "${displayName}" (ID: ${agent.id}) baseline, help me create a new custom agent that: `;
    const params = new URLSearchParams({
      projectScope: 'none',
      skill: 'design-agent',
      draft,
    });
    rememberSelectedAgent(data.defaultId);
    navigateToNewChat(navigate, `/chat/new?${params.toString()}`, {
      state: { forceNewChat: true, agentId: data.defaultId, fromAgentEditor: true },
    });
  };

  const openAgent = (id: string) => {
    // Mount the Radix dialog after the originating card click has completed so
    // that the same pointer event cannot be interpreted as an outside click.
    editorDirtyRef.current = false;
    window.setTimeout(() => navigate(agentsAppDetailPath(id)), 0);
  };

  const closeAgent = () => {
    if (editorDirtyRef.current) {
      setPendingConfirmation({ kind: 'discard', destination: AGENTS_APP_LIST_PATH });
      return;
    }
    editorDirtyRef.current = false;
    navigate(AGENTS_APP_LIST_PATH);
  };

  const openDefaults = () => {
    if (editorDirtyRef.current) {
      setPendingConfirmation({ kind: 'discard', destination: '/settings/agent-defaults' });
      return;
    }
    editorDirtyRef.current = false;
    navigate('/settings/agent-defaults');
  };

  const confirmPendingAction = () => {
    if (!pendingConfirmation) return;
    setPendingConfirmation(null);
    if (pendingConfirmation.kind === 'discard') {
      editorDirtyRef.current = false;
      navigate(pendingConfirmation.destination);
      return;
    }
    const agent = data?.agents.find((candidate) => candidate.id === pendingConfirmation.agentId);
    if (agent) void deleteAgent(agent);
  };

  const handleEditorDirty = useCallback((dirty: boolean) => {
    editorDirtyRef.current = dirty;
  }, []);

  const handleSetTuiDefaultAgent = useCallback(async (nextAgentId: string) => {
    if (tuiDefaultSaving) return;
    setTuiDefaultSaving(true);
    setActionError(null);
    try {
      await updateTuiDefaultAgent(nextAgentId);
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setTuiDefaultSaving(false);
    }
  }, [tuiDefaultSaving]);

  const refreshExternalRuntimes = useCallback(async () => {
    setRefreshingRuntimes(true);
    try {
      await mutateExternalRuntimes();
    } finally {
      setRefreshingRuntimes(false);
    }
  }, [mutateExternalRuntimes]);

  if (!token) {
    return <SettingsPageFrame className={capabilityPageWidth} padding={capabilityPagePadding}><p className="text-sm text-fg-muted">{zh ? '需要本机服务令牌。' : 'Local service token required.'}</p></SettingsPageFrame>;
  }
  if (error && !data) {
    return <SettingsPageFrame className={capabilityPageWidth} padding={capabilityPagePadding}><p className="rounded-xl bg-danger-soft px-3 py-2 text-sm text-danger-fg">{String(error)}</p><Button onClick={() => void mutate()}>{zh ? '重试' : 'Retry'}</Button></SettingsPageFrame>;
  }
  if (isLoading || !data) return <AgentsSkeleton />;

  return (
    <SettingsPageFrame
      gap="gap-5"
      className={capabilityPageWidth}
      padding={capabilityPagePadding}
    >
      {(error || actionError) && !selected ? <p className="rounded-xl bg-danger-soft px-3 py-2 text-sm text-danger-fg">{actionError ?? String(error)}</p> : null}

      <AgentsListGrid
        agents={data.agents}
        externalRuntimes={externalRuntimes}
        externalRuntimesLoading={externalRuntimesLoading}
        refreshingRuntimes={refreshingRuntimes}
        connectingRuntimeKind={connectingRuntimeKind}
        activeTab={activeTab}
        search={search}
        tuiDefaultAgentId={tuiDefaultAgentId}
        tuiDefaultAgentSaving={tuiDefaultSaving}
        busy={busy}
        zh={zh}
        messages={agentsMessages}
        onTabChange={handleTabChange}
        onTuiDefaultAgentChange={(nextAgentId) => void handleSetTuiDefaultAgent(nextAgentId)}
        onOpen={openAgent}
        onChat={startChat}
        onAddRuntime={openQuickAddRuntime}
        onQuickConnectRuntime={(kind) => void handleQuickConnectRuntime(kind)}
        onRuntimeSignedIn={(kind, probe) => void handleRuntimeSignedIn(kind, probe)}
        onRefreshRuntimes={() => void refreshExternalRuntimes()}
        storeContent={(
          <AgentStorePanel
            search={search}
            zh={zh}
            initialInstallSlug={storeInstallParam}
            initialInstallVersion={storeVersionParam}
            onClearInitialInstall={clearStoreInstallParams}
            onCatalogMutated={() => void mutate()}
            onStartChat={startChat}
          />
        )}
      />

      {selected ? (
        <AgentsEditorModal
          agent={selected}
          tuiDefaultAgentId={tuiDefaultAgentId}
          messages={agentsMessages}
          open
          onOpenChange={(open) => { if (!open) closeAgent(); }}
        >
          <AgentEditor
            key={selected.id}
            agent={selected}
            toolIds={data.builtinToolIds}
            externalRuntimes={externalRuntimes}
            isTuiDefault={selected.id === tuiDefaultAgentId}
            tuiDefaultSaving={tuiDefaultSaving}
            zh={zh}
            messages={agentsMessages}
            externalError={actionError}
            onDirtyChange={handleEditorDirty}
            onClose={closeAgent}
            onOpenDefaults={openDefaults}
            onSetTuiDefault={() => void handleSetTuiDefaultAgent(selected.id)}
            onChat={() => startChat(selected.id)}
            onTuneInChat={!isBuiltInBaselineAgent(selected) ? () => tuneAgentInChat(selected) : undefined}
            onCreateFromBaseline={isBuiltInBaselineAgent(selected) ? () => createAgentFromBaseline(selected) : undefined}
            onDelete={() => setPendingConfirmation({
              kind: 'delete',
              agentId: selected.id,
              displayName: agentListDisplayName(selected, agentsMessages),
            })}
          />
        </AgentsEditorModal>
      ) : null}

      <CreateAgentDialog
        draft={manualDraft}
        busy={busy}
        error={manualError}
        zh={zh}
        externalRuntimes={externalRuntimes}
        messages={agentsMessages}
        workingDirectoryMessages={messageBundle.chat.workingDirectory}
        onChange={(patch) => setManualDraft((current) => ({ ...current, ...patch }))}
        onCreate={() => void createAgentManually()}
        onOpenChange={(open) => {
          if (busy) return;
          setManualDraft((current) => ({ ...current, open }));
          if (!open) setManualError(null);
        }}
      />

      <ConfirmDialog
        open={pendingConfirmation !== null}
        title={pendingConfirmation?.kind === 'delete'
          ? (zh ? `删除 ${pendingConfirmation.displayName}？` : `Delete ${pendingConfirmation.displayName}?`)
          : (zh ? '放弃未保存的更改？' : 'Discard unsaved changes?')}
        description={pendingConfirmation?.kind === 'delete'
          ? (zh ? '此操作无法撤销。' : 'This cannot be undone.')
          : (zh ? '当前更改尚未保存，离开后将丢失。' : 'Your changes have not been saved. Leaving will discard them.')}
        confirmLabel={pendingConfirmation?.kind === 'delete'
          ? (zh ? '删除' : 'Delete')
          : (zh ? '放弃并离开' : 'Discard and leave')}
        cancelLabel={zh ? '继续编辑' : 'Keep editing'}
        destructive
        overlayClassName="z-[100]"
        contentClassName="z-[101]"
        onConfirm={confirmPendingAction}
        onCancel={() => setPendingConfirmation(null)}
      />

    </SettingsPageFrame>
  );
}
