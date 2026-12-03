import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { MoreHorizontal, Plus, Settings, SlidersHorizontal, Store, Terminal } from 'lucide-react';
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
import { usePersonalProfile } from '@/features/personal-agent/use-personal-profile';
import { externalRuntimeDefaultAvatar } from '@/components/brand/external-runtime-avatar';
import { bumpAgentAvatarCacheRevision } from '@/features/settings/agents/agent-avatar-cache';
import { XOPC_CUSTOM_AVATAR } from '@/features/settings/agents/agent-avatar-dicebear-value';
import { AgentEditor } from '@/features/settings/agents/agent-editor';
import { AGENTS_APP_LIST_PATH, agentsAppDetailPath } from '@/features/settings/agents/agents-app-path';
import { agentListDisplayName } from '@/features/settings/agents/agent-display-names';
import { AgentsEditorModal } from '@/features/settings/agents/agents-editor-modal';
import {
  agentDirectoryGrid,
  AgentsListGrid,
  type AgentDirectoryTab,
} from '@/features/settings/agents/agents-list-grid';
import { AgentStorePanel } from '@/features/settings/agents/agent-store-panel';
import { CreateAgentDialog, type ManualAgentDraft } from '@/features/settings/agents/create-agent-dialog';
import { SettingsPageFrame } from '@/features/settings/settings-page-layout';
import {
  createGatewayAgent,
  deleteGatewayAgent,
  fetchExternalAgentRuntimes,
  fetchGatewayAgents,
  uploadGatewayAgentAvatar,
} from '@/features/settings/agents-admin-api';
import type { ExternalAgentKind, GatewayAgentRow } from '@/features/settings/types/agent-gateway';
import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { interaction } from '@/lib/interaction';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';

const capabilityPagePadding = 'px-4 pb-7 pt-3 sm:px-6 lg:px-8 lg:pb-9 lg:pt-4';
const capabilityPageWidth = 'max-w-7xl';
type PendingConfirmation =
  | { kind: 'discard'; destination: string }
  | { kind: 'delete'; agentId: string; displayName: string };

function AgentsSkeleton() {
  return (
    <SettingsPageFrame gap="gap-5" padding={capabilityPagePadding} className={capabilityPageWidth}>
      <div className="@container/agent-directory flex flex-col gap-5">
        <div className="flex items-center gap-2">
          <Skeleton className="h-9 w-20 rounded-lg" />
          <Skeleton className="h-9 w-28 rounded-lg" />
          <Skeleton className="h-9 w-24 rounded-lg" />
        </div>
        {[2, 3].map((count) => (
          <div key={count} className="space-y-2.5">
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
  const { profile: personalProfile } = usePersonalProfile();
  const { data, error, isLoading, mutate } = useSWR(token ? 'settings-gateway-agents' : null, fetchGatewayAgents);
  const {
    data: externalRuntimes,
    isLoading: externalRuntimesLoading,
    mutate: mutateExternalRuntimes,
  } = useSWR(
    token ? 'settings-external-agent-runtimes' : null,
    fetchExternalAgentRuntimes,
    { revalidateOnFocus: false },
  );
  const [refreshingRuntimes, setRefreshingRuntimes] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();
  const storeInstallParam = searchParams.get('storeInstall')?.trim() || null;
  const storeVersionParam = searchParams.get('storeVersion')?.trim() || null;
  const [viewMode, setViewMode] = useState<'my' | 'store'>(() =>
    storeInstallParam || searchParams.get('tab') === 'store' ? 'store' : 'my',
  );
  const [activeTab, setActiveTab] = useState<AgentDirectoryTab>('all');
  const [search, setSearch] = useState('');

  useEffect(() => {
    if (storeInstallParam) {
      setViewMode('store');
    }
  }, [storeInstallParam]);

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

  const headerContribution = useMemo(() => ({
    search: (
      <CapabilityHeaderSearch
        value={search}
        onChange={setSearch}
        placeholder={agentsMessages.listSearchPlaceholder}
      />
    ),
    searchLabel: agentsMessages.listSearchPlaceholder,
    overflow: (
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <Button variant="secondary" className="size-9 shrink-0 p-0" aria-label={messageBundle.capabilitiesHub.moreActions} title={messageBundle.capabilitiesHub.moreActions}>
            <MoreHorizontal className="size-4" aria-hidden />
          </Button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content align="end" sideOffset={6} className="z-50 min-w-48 rounded-xl border border-edge bg-surface-overlay p-1 shadow-popover">
            <DropdownMenu.Item
              className={cn('touch-target flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm text-fg outline-none data-[highlighted]:bg-surface-hover', interaction.transition)}
              onSelect={() => navigate('/settings/agent-defaults')}
            >
              <Settings className="size-4 text-fg-muted" aria-hidden />
              {messageBundle.nav.settingsAgentDefaults}
            </DropdownMenu.Item>
            <DropdownMenu.Item
              className={cn('touch-target flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm text-fg outline-none data-[highlighted]:bg-surface-hover', interaction.transition)}
              onSelect={() => {
                setManualError(null);
                setManualDraft((current) => ({ ...current, open: true }));
              }}
            >
              <SlidersHorizontal className="size-4 text-fg-muted" strokeWidth={1.75} aria-hidden />
              {agentsMessages.manualCreateMenu}
            </DropdownMenu.Item>
            <DropdownMenu.Item
              className={cn('touch-target flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm text-fg outline-none data-[highlighted]:bg-surface-hover', interaction.transition)}
              onSelect={() => {
                const preferred = externalRuntimes?.find((entry) => entry.installed)?.kind ?? 'codex';
                openQuickAddRuntime(preferred);
              }}
            >
              <Terminal className="size-4 text-fg-muted" strokeWidth={1.75} aria-hidden />
              {zh ? '接入外部编程运行时' : 'Connect coding runtime'}
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    ),
    primary: (
      <Button variant="primary" className="shrink-0" aria-label={agentsMessages.listNewAgentCard} onClick={startAgentCreation}>
        <Plus className="size-4" aria-hidden />
        <span className="hidden sm:inline">{agentsMessages.listNewAgentCard}</span>
      </Button>
    ),
  }), [agentsMessages.listNewAgentCard, agentsMessages.listSearchPlaceholder, agentsMessages.manualCreateMenu, externalRuntimes, messageBundle.capabilitiesHub.moreActions, messageBundle.nav.settingsAgentDefaults, navigate, openQuickAddRuntime, search, startAgentCreation, zh]);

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
      navigate('/personal');
      return;
    }
    rememberSelectedAgent(id);
    navigateToNewChat(navigate, '/chat/new', { state: { forceNewChat: true, agentId: id, fromAgentEditor: true } });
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

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="tablist" aria-label={zh ? '智能体视图' : 'Agent views'} className="inline-flex rounded-xl border border-edge bg-surface p-1">
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'my'}
            onClick={() => setViewMode('my')}
            className={cn(
              'rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors',
              viewMode === 'my'
                ? 'bg-surface-elevated text-fg shadow-xs'
                : 'text-fg-muted hover:text-fg',
            )}
          >
            {zh ? '我的智能体' : 'My Agents'}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'store'}
            onClick={() => setViewMode('store')}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors',
              viewMode === 'store'
                ? 'bg-surface-elevated text-fg shadow-xs'
                : 'text-fg-muted hover:text-fg',
            )}
          >
            <Store className="size-3.5" />
            {zh ? '智能体市场' : 'Agent Store'}
          </button>
        </div>
      </div>

      {viewMode === 'store' ? (
        <AgentStorePanel
          search={search}
          zh={zh}
          initialInstallSlug={storeInstallParam}
          initialInstallVersion={storeVersionParam}
          onClearInitialInstall={clearStoreInstallParams}
          onCatalogMutated={() => void mutate()}
          onStartChat={startChat}
        />
      ) : (
        <AgentsListGrid
          agents={data.agents}
          externalRuntimes={externalRuntimes}
          externalRuntimesLoading={externalRuntimesLoading}
          refreshingRuntimes={refreshingRuntimes}
          activeTab={activeTab}
          search={search}
          tuiDefaultAgentId={tuiDefaultAgentId}
          busy={busy}
          zh={zh}
          messages={agentsMessages}
          onTabChange={setActiveTab}
          onOpen={openAgent}
          onChat={startChat}
          onAddRuntime={openQuickAddRuntime}
          onRefreshRuntimes={() => void refreshExternalRuntimes()}
        />
      )}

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
            zh={zh}
            messages={agentsMessages}
            externalError={actionError}
            onDirtyChange={handleEditorDirty}
            onClose={closeAgent}
            onOpenDefaults={openDefaults}
            onChat={() => startChat(selected.id)}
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
