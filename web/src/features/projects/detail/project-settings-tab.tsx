import * as Dialog from '@radix-ui/react-dialog';
import type { ProjectEnvironmentOptions } from '@xopcai/gateway-contract';
import {
  AlertCircle,
  Archive,
  ArrowUpRight,
  Copy,
  Folder,
  FolderPlus,
  GitBranch,
  Loader2,
  Plus,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { useCallback, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import useSWR from 'swr';

import { ExternalRuntimeAvatar } from '@/components/brand/external-runtime-avatar';
import { externalRuntimeLabel } from '@/components/brand/external-runtime-badge';
import { AutosaveStatus } from '@/components/ui/autosave-status';
import { Button } from '@/components/ui/button';
import { Select, SelectOption } from '@/components/ui/popover-select';
import { Skeleton } from '@/components/ui/skeleton';
import { agentListDisplayName } from '@/features/agents/agent-display-names';
import {
  useExternalRuntimesFast,
  useQuickConnectExternalRuntime,
} from '@/features/agents/use-external-runtimes-discovery';
import { showComposerNotification } from '@/features/chat/composer/composer-notifications';
import { DirectoryPickerPathField } from '@/features/fs/directory-picker-path-field';
import {
  archiveProject,
  deleteProject,
  fetchProjectEnvironments,
  relocateProjectWorkspace,
  removeExecutionEnvironment,
  restoreProject,
  runWorktreeGcApi,
  type Project,
  type ProjectRootFileResource,
  type ProjectWithDetails,
} from '@/features/projects/api';
import type { ProjectSettingsDraft } from '@/features/projects/project-settings-draft';
import {
  fetchProjectWorkspaceTrust,
  setProjectWorkspaceTrust,
} from '@/features/projects/project-skills-api';
import { probeExternalAgentRuntime, type GatewayAgentRow } from '@/features/settings/agents-admin-api';
import type { ExternalAgentKind } from '@/features/settings/types/agent-gateway';
import { WorkspaceOpenLocationMenu } from '@/features/workspace/workspace-open-location-menu';
import type { messages } from '@/i18n/messages';
import { isCloudModeEnabled } from '@/lib/cloud-mode';
import { cn } from '@/lib/cn';
import { copyTextToClipboard } from '@/lib/copy-to-clipboard';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import type { AutosaveStatus as AutosaveState } from '@/lib/use-autosave';
import { useLocaleStore } from '@/stores/locale-store';

import {
  formatDate,
  formatProjectDeleteError,
  getMissingWorkspaceRoot,
  getProjectDeleteErrorCode,
  inputClass,
  interpolate,
  type WorkspaceMigrationMode,
} from './project-detail-shared';

const DESCRIPTION_RECOMMENDED_MAX = 800;

export function ProjectSettingsTab({
  project,
  draft,
  agents,
  projectRootFileResource,
  autosaveStatus,
  autosaveError,
  onBlurCapture,
  onFlushSave,
  onUpdateDraft,
  onProjectUpdated,
  onAgentsChanged,
  onError,
  msg,
  pm,
  wd,
}: {
  project: ProjectWithDetails;
  draft: ProjectSettingsDraft;
  agents: GatewayAgentRow[];
  projectRootFileResource: ProjectRootFileResource | null;
  autosaveStatus: AutosaveState;
  autosaveError: string | null;
  onBlurCapture: () => void;
  onFlushSave: () => void;
  onUpdateDraft: (patch: Partial<ProjectSettingsDraft>, saveImmediately?: boolean) => void;
  onProjectUpdated: (updated: Project) => void;
  onAgentsChanged?: () => void;
  onError: (message: string | null) => void;
  msg: ReturnType<typeof messages>;
  pm: ReturnType<typeof messages>['projectDetailPage'];
  wd: ReturnType<typeof messages>['chat']['workingDirectory'];
}) {
  const navigate = useNavigate();
  const zh = useLocaleStore((state) => state.language) === 'zh';
  const cloudMode = isCloudModeEnabled();
  const [saving, setSaving] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [deletingProject, setDeletingProject] = useState(false);
  const [archiveBusy, setArchiveBusy] = useState(false);
  const [trustBusy, setTrustBusy] = useState(false);
  const [removingEnvId, setRemovingEnvId] = useState<string | null>(null);
  const [gcBusy, setGcBusy] = useState(false);
  const [missingWorkspaceRoot, setMissingWorkspaceRoot] = useState<string | null>(null);
  const [workspaceMigrationOpen, setWorkspaceMigrationOpen] = useState(false);
  const [workspaceMigrationMode, setWorkspaceMigrationMode] = useState<WorkspaceMigrationMode>('fixed');
  const [workspaceMigrationRoot, setWorkspaceMigrationRoot] = useState('');

  const { installedKinds: installedExternalKinds } = useExternalRuntimesFast(!cloudMode);
  const {
    connectingKind: connectingExternalKind,
    connect: quickConnectExternalRuntime,
  } = useQuickConnectExternalRuntime();
  const hasConnectedExternalAgent = agents.some((agent) => Boolean(agent.override.execution?.kind));
  const connectableExternalKinds = cloudMode
    ? []
    : installedExternalKinds.filter(
        (kind) => !agents.some((agent) => agent.override.execution?.kind === kind),
      );

  const handleConnectExternalForProject = useCallback(async (kind: ExternalAgentKind) => {
    try {
      const result = await quickConnectExternalRuntime(kind);
      onAgentsChanged?.();
      onUpdateDraft({ defaultAgentId: result.agentId }, true);
      const probe = await probeExternalAgentRuntime({ kind }).catch(() => null);
      if (probe?.status === 'unauthenticated') {
        navigate(`/capabilities/agents/${encodeURIComponent(result.agentId)}`);
      }
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [navigate, onAgentsChanged, onError, onUpdateDraft, quickConnectExternalRuntime]);

  const selectedDraftAgent = agents.find((agent) => agent.id === draft.defaultAgentId);
  const fixedProjectWorkspace = project.workspaceRoot?.trim() || '';

  const { data: envOptions, mutate: revalidateEnvOptions } = useSWR(
    !cloudMode && fixedProjectWorkspace
      ? ['project-settings-environment-options', project.id, fixedProjectWorkspace]
      : null,
    async () => (
      await fetchJson<{ options: ProjectEnvironmentOptions }>(
        apiUrl(`/api/projects/${encodeURIComponent(project.id)}/environment-options?mode=local_checkout`),
      )
    ).options,
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );

  const workspaceUnavailable = Boolean(!cloudMode && fixedProjectWorkspace && envOptions?.localAvailable === false);

  const { data: environments, mutate: revalidateEnvironments } = useSWR(
    !cloudMode && fixedProjectWorkspace
      ? ['project-settings-environments', project.id, fixedProjectWorkspace]
      : null,
    async () => fetchProjectEnvironments(project.id),
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );

  const { data: workspaceTrust, isLoading: workspaceTrustLoading, mutate: revalidateTrust } = useSWR(
    !cloudMode && fixedProjectWorkspace && !workspaceUnavailable
      ? ['project-settings-workspace-trust', project.id, fixedProjectWorkspace]
      : null,
    async () => (await fetchProjectWorkspaceTrust(project.id)).trust,
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );

  const managedWorktrees = (environments ?? []).filter(
    (env) => env.kind === 'managed_worktree' && env.status !== 'deleted',
  );
  const projectIsArchived = project.status === 'archived';
  const projectFollowsAgentWorkspace = !fixedProjectWorkspace;
  const workspaceRootLabel = fixedProjectWorkspace
    || selectedDraftAgent?.workspace
    || project.effectiveWorkspaceRoot
    || pm.common.defaultWorkspace;
  const workspaceMigrationPreview = workspaceMigrationMode === 'fixed'
    ? (workspaceMigrationRoot.trim() || pm.settings.workspacePlaceholder)
    : (selectedDraftAgent?.workspace || project.effectiveWorkspaceRoot || pm.common.defaultWorkspace);
  const workspaceMigrationValue = workspaceMigrationMode === 'fixed' ? workspaceMigrationRoot.trim() : '';
  const workspaceMigrationChanged = workspaceMigrationValue !== fixedProjectWorkspace;
  const workspaceMigrationCanSubmit = workspaceMigrationChanged
    && (workspaceMigrationMode === 'follow' || Boolean(workspaceMigrationRoot.trim()));

  const descriptionLength = draft.description.length;
  const descriptionOverRecommended = descriptionLength > DESCRIPTION_RECOMMENDED_MAX;

  function saveProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onFlushSave();
  }

  const openWorkspaceMigration = useCallback(() => {
    const fixedRoot = project.workspaceRoot?.trim() ?? '';
    setWorkspaceMigrationMode(fixedRoot ? 'fixed' : 'follow');
    setWorkspaceMigrationRoot(fixedRoot || project.effectiveWorkspaceRoot || '');
    setWorkspaceMigrationOpen(true);
  }, [project.effectiveWorkspaceRoot, project.workspaceRoot]);

  async function copyValue(value: string, successLabel: string) {
    if (!value) return;
    const ok = await copyTextToClipboard(value);
    showComposerNotification(
      ok ? 'success' : 'warning',
      ok ? successLabel : msg.clipboard.copyFailed,
      undefined,
      { duration: ok ? 2200 : 4000 },
    );
  }

  async function submitWorkspaceMigration(options: { createWorkspaceRoot?: boolean } = {}) {
    const nextWorkspaceRoot = workspaceMigrationMode === 'fixed' ? workspaceMigrationRoot.trim() : '';
    if (workspaceMigrationMode === 'fixed' && !nextWorkspaceRoot) return;
    setSaving(true);
    onError(null);
    setMissingWorkspaceRoot(null);
    try {
      const { project: updated } = await relocateProjectWorkspace(project.id, {
        workspaceRoot: nextWorkspaceRoot || null,
        ...(options.createWorkspaceRoot ? { createWorkspaceRoot: true } : {}),
      }, project.version);
      onProjectUpdated(updated);
      setWorkspaceMigrationOpen(false);
      setMissingWorkspaceRoot(null);
      void revalidateEnvOptions();
      void revalidateEnvironments();
      void revalidateTrust();
    } catch (err) {
      const missingRoot = getMissingWorkspaceRoot(err);
      if (missingRoot) {
        setMissingWorkspaceRoot(missingRoot);
        setWorkspaceMigrationOpen(false);
      } else {
        onError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setSaving(false);
    }
  }

  async function toggleWorkspaceTrust() {
    if (trustBusy || !fixedProjectWorkspace) return;
    const nextTrusted = !workspaceTrust?.trusted;
    setTrustBusy(true);
    onError(null);
    try {
      const result = await setProjectWorkspaceTrust(project.id, nextTrusted);
      await revalidateTrust(result.trust, { revalidate: false });
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setTrustBusy(false);
    }
  }

  async function removeWorktree(environmentId: string) {
    if (removingEnvId) return;
    setRemovingEnvId(environmentId);
    onError(null);
    try {
      await removeExecutionEnvironment(environmentId);
      await revalidateEnvironments();
      showComposerNotification('success', pm.settings.worktreesRemoved, undefined, { duration: 2200 });
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setRemovingEnvId(null);
    }
  }

  async function cleanIdleWorktrees() {
    if (gcBusy) return;
    setGcBusy(true);
    onError(null);
    try {
      const result = await runWorktreeGcApi({ projectId: project.id });
      await revalidateEnvironments();
      const cleaned = result.swept.length + result.prunedOrphanDirs.length;
      showComposerNotification(
        'success',
        cleaned > 0
          ? (zh ? `已清理 ${cleaned} 个空闲工作树` : `Cleaned ${cleaned} idle worktree(s)`)
          : (zh ? '没有可清理的空闲工作树' : 'No clean idle worktrees to remove'),
        undefined,
        { duration: 2500 },
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setGcBusy(false);
    }
  }

  async function toggleProjectArchive() {
    if (archiveBusy) return;
    setArchiveBusy(true);
    onError(null);
    try {
      const updated = project.status === 'archived'
        ? await restoreProject(project.id, project.version)
        : await archiveProject(project.id, project.version);
      onProjectUpdated(updated);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setArchiveBusy(false);
    }
  }

  async function removeProject() {
    setDeletingProject(true);
    onError(null);
    try {
      await deleteProject(project.id, project.version);
      setDeleteConfirmOpen(false);
      navigate('/projects');
    } catch (err) {
      setDeleteConfirmOpen(false);
      if (getProjectDeleteErrorCode(err) === 'worktrees') {
        void revalidateEnvironments();
      }
      onError(formatProjectDeleteError(err, pm.settings));
    } finally {
      setDeletingProject(false);
    }
  }

  const createdLabel = formatDate(project.createdAt);
  const updatedLabel = formatDate(project.updatedAt);

  return (
    <div
      id="project-panel-settings"
      role="tabpanel"
      aria-labelledby="project-primary-tab-settings"
      className="mx-auto w-full max-w-3xl space-y-6 pb-8 pt-1"
    >
      <form onSubmit={saveProject} onBlurCapture={onBlurCapture} className="space-y-6">
        {/* Group 1: Basics */}
        <section className="space-y-2">
          <div className="flex items-center justify-between gap-3 px-0.5">
            <h2 className="text-xs font-semibold tracking-wide text-fg-subtle">
              {pm.settings.basicSection}
            </h2>
            {autosaveStatus === 'idle' ? (
              <span className="text-xs text-fg-subtle">{pm.settings.autosaveHint}</span>
            ) : (
              <AutosaveStatus status={autosaveStatus} error={autosaveError} />
            )}
          </div>
          <div className="divide-y divide-edge-subtle rounded-xl bg-surface-panel shadow-surface">
            <div className="p-4">
              <label className="grid gap-1.5 text-sm">
                <span className="font-medium text-fg-muted">{pm.settings.name}</span>
                <input
                  className={inputClass()}
                  value={draft.name}
                  onChange={(event) => onUpdateDraft({ name: event.target.value })}
                />
              </label>
            </div>
            <div className="p-4">
              <label className="grid gap-1.5 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-fg-muted">{pm.settings.description}</span>
                  <span
                    className={cn(
                      'text-xs tabular-nums',
                      descriptionOverRecommended ? 'font-medium text-warning-fg' : 'text-fg-subtle',
                    )}
                  >
                    {interpolate(pm.settings.descriptionCounter, {
                      count: descriptionLength,
                      max: DESCRIPTION_RECOMMENDED_MAX,
                    })}
                  </span>
                </div>
                <textarea
                  className={inputClass(true)}
                  value={draft.description}
                  placeholder={pm.settings.descriptionPlaceholder}
                  onChange={(event) => onUpdateDraft({ description: event.target.value })}
                />
                <span className="text-xs leading-5 text-fg-subtle">{pm.settings.descriptionHint}</span>
              </label>
            </div>
          </div>
        </section>

        {/* Group 2: Agent & Workspace */}
        <section className="space-y-2">
          <h2 className="px-0.5 text-xs font-semibold tracking-wide text-fg-subtle">
            {pm.settings.executionSection}
          </h2>
          <div className="divide-y divide-edge-subtle rounded-xl bg-surface-panel shadow-surface">
            {/* Default Agent */}
            <div className="p-4">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-fg">{pm.settings.defaultAgent}</div>
                  <p className="mt-0.5 text-xs leading-5 text-fg-muted">{pm.settings.defaultAgentHint}</p>
                </div>
                <div className="w-full shrink-0 sm:w-60">
                  <Select
                    className={inputClass()}
                    aria-label={pm.settings.defaultAgent}
                    value={draft.defaultAgentId}
                    onChange={(event) => onUpdateDraft({ defaultAgentId: event.target.value }, true)}
                  >
                    <SelectOption value="">{pm.settings.globalDefaultAgent}</SelectOption>
                    {agents.map((agent) => (
                      <SelectOption key={agent.id} value={agent.id}>
                        {agentListDisplayName(agent, msg.agentsSettings)}
                      </SelectOption>
                    ))}
                  </Select>
                </div>
              </div>

              {connectableExternalKinds.length > 0 ? (
                <div className="mt-3 flex flex-wrap items-center gap-1.5" data-project-external-quick-connect>
                  <span className="text-xs text-fg-subtle">{pm.settings.detectedExternalLabel}</span>
                  {connectableExternalKinds.map((kind) => {
                    const busyKind = connectingExternalKind === kind;
                    const label = externalRuntimeLabel(kind, 'short');
                    return (
                      <button
                        key={kind}
                        type="button"
                        disabled={Boolean(connectingExternalKind)}
                        onClick={() => void handleConnectExternalForProject(kind)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-edge bg-surface-base px-2.5 py-1 text-xs font-medium text-fg-muted transition-colors hover:border-edge-strong hover:bg-surface-hover hover:text-fg disabled:cursor-wait disabled:opacity-60"
                      >
                        <ExternalRuntimeAvatar kind={kind} size={14} />
                        {busyKind ? (
                          <Loader2 className="size-3 animate-spin" aria-hidden />
                        ) : (
                          <Plus className="size-3" aria-hidden />
                        )}
                        <span>
                          {interpolate(
                            busyKind ? pm.settings.connectingExternal : pm.settings.connectExternalDefault,
                            { label },
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : !cloudMode && !hasConnectedExternalAgent ? (
                <button
                  type="button"
                  onClick={() => navigate('/capabilities/agents?tab=external')}
                  className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-fg-muted transition-colors hover:text-fg"
                >
                  <span>{pm.settings.connectExternalLink}</span>
                  <ArrowUpRight className="size-3" aria-hidden />
                </button>
              ) : null}
            </div>

            {/* Project Workspace (Local Mode Only) */}
            {!cloudMode ? (
              <div className="p-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-fg">{pm.settings.workspaceRoot}</span>
                      <span className="rounded-md bg-surface-inset px-2 py-0.5 text-[11px] font-medium text-fg-muted">
                        {projectFollowsAgentWorkspace ? pm.settings.workspaceModeFollow : pm.settings.workspaceModeFixed}
                      </span>
                    </div>
                    <div className="mt-1.5 break-all font-mono text-xs leading-5 text-fg" title={workspaceRootLabel}>
                      {workspaceRootLabel}
                    </div>
                    <p className="mt-1 text-xs leading-5 text-fg-subtle">
                      {projectFollowsAgentWorkspace ? pm.settings.workspaceFollowHint : pm.settings.workspaceFixedHint}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    <Button
                      type="button"
                      variant="ghost"
                      className="h-8 rounded-lg px-2.5 text-xs"
                      onClick={() => void copyValue(workspaceRootLabel, msg.workspace.pathCopied)}
                    >
                      <Copy className="size-3.5" aria-hidden />
                      {pm.settings.copyWorkspacePath}
                    </Button>
                    {projectRootFileResource && !projectFollowsAgentWorkspace ? (
                      <WorkspaceOpenLocationMenu
                        resourceId={projectRootFileResource.fileId}
                        displayName={projectRootFileResource.name}
                      />
                    ) : null}
                    <Button
                      type="button"
                      variant="secondary"
                      className="h-8 rounded-lg px-2.5 text-xs"
                      onClick={openWorkspaceMigration}
                    >
                      <FolderPlus className="size-3.5" aria-hidden />
                      {pm.settings.changeWorkspace}
                    </Button>
                  </div>
                </div>

                {workspaceUnavailable ? (
                  <div
                    role="alert"
                    className="mt-3 flex items-start gap-2 rounded-lg border border-warning-solid/30 bg-warning-soft px-3 py-2 text-xs leading-5 text-warning-fg"
                  >
                    <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                    <span>{pm.settings.workspaceUnavailable}</span>
                  </div>
                ) : null}

                {managedWorktrees.length > 0 ? (
                  <div
                    data-project-managed-worktrees
                    className="mt-3 space-y-2 rounded-lg border border-warning-solid/30 bg-warning-soft px-3 py-2.5 text-xs text-warning-fg"
                  >
                    <div>
                      <div className="font-medium">
                        {interpolate(pm.settings.worktreesTitle, { count: managedWorktrees.length })}
                      </div>
                      <p className="mt-0.5 leading-5 opacity-90">{pm.settings.worktreesHint}</p>
                    </div>
                    <div className="space-y-1.5">
                      {managedWorktrees.map((env) => (
                        <div
                          key={env.id}
                          className="flex items-center justify-between gap-2 rounded-md bg-surface-panel/80 px-2.5 py-1.5 text-fg"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <GitBranch className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
                            <span className="truncate font-mono text-[11px]" title={env.rootPath}>
                              {env.branchRef || env.branchName || env.rootPath}
                            </span>
                            {env.hasActiveBinding !== undefined ? (
                              <span className="shrink-0 rounded-full bg-surface-inset px-1.5 py-0.5 text-[10px] font-medium text-fg-muted">
                                {env.hasActiveBinding ? (zh ? '活跃' : 'Active') : (zh ? '空闲' : 'Idle')}
                              </span>
                            ) : null}
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            {env.rootFileResourceId ? (
                              <WorkspaceOpenLocationMenu
                                resourceId={env.rootFileResourceId}
                                displayName={zh ? '打开' : 'Open'}
                                className="h-7 px-2 py-0 text-xs"
                              />
                            ) : null}
                            <Button
                              type="button"
                              variant="ghost"
                              className="h-7 shrink-0 px-2 text-xs text-danger-fg hover:bg-danger-soft"
                              disabled={removingEnvId === env.id}
                              onClick={() => void removeWorktree(env.id)}
                            >
                              {removingEnvId === env.id ? pm.settings.worktreesRemoving : pm.settings.worktreesRemove}
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                    {managedWorktrees.some((env) => env.hasActiveBinding === false) ? (
                      <div className="flex justify-end pt-0.5">
                        <Button
                          type="button"
                          variant="ghost"
                          className="h-7 shrink-0 rounded-md bg-surface-panel/75 px-2.5 text-xs text-fg hover:bg-surface-panel"
                          disabled={gcBusy}
                          onClick={() => void cleanIdleWorktrees()}
                        >
                          {gcBusy ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
                          {zh ? '清理空闲工作树' : 'Clean idle worktrees'}
                        </Button>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}

            {/* Workspace Trust (Bidirectional, Local Mode + Available Fixed Workspace Only) */}
            {!cloudMode && fixedProjectWorkspace && !workspaceUnavailable ? (
              <div className="flex items-center justify-between gap-4 p-4">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium text-fg">{pm.settings.trustTitle}</span>
                    {workspaceTrust ? (
                      <span
                        className={cn(
                          'rounded-full px-2 py-0.5 text-[11px] font-medium',
                          workspaceTrust.trusted
                            ? 'bg-success-soft text-success-fg'
                            : 'bg-warning-soft text-warning-fg',
                        )}
                      >
                        {workspaceTrust.trusted ? pm.settings.trusted : pm.settings.untrusted}
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-0.5 text-xs leading-5 text-fg-muted">{pm.settings.trustHint}</p>
                </div>
                {workspaceTrustLoading && !workspaceTrust ? (
                  <Skeleton className="h-6 w-10 shrink-0 rounded-full" />
                ) : (
                  <button
                    type="button"
                    role="switch"
                    aria-checked={Boolean(workspaceTrust?.trusted)}
                    aria-label={pm.settings.trustTitle}
                    disabled={trustBusy || !workspaceTrust}
                    onClick={() => void toggleWorkspaceTrust()}
                    className={cn(
                      'relative inline-flex h-6 w-10 shrink-0 cursor-pointer items-center rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-50',
                      workspaceTrust?.trusted
                        ? 'border-accent bg-accent'
                        : 'border-edge bg-surface-inset',
                    )}
                  >
                    <span
                      className={cn(
                        'inline-block size-4 rounded-full bg-surface-panel shadow-sm transition-transform',
                        workspaceTrust?.trusted ? 'translate-x-5' : 'translate-x-0.5',
                      )}
                    />
                  </button>
                )}
              </div>
            ) : null}
          </div>
        </section>
      </form>

      {/* Group 3: Lifecycle & Danger Zone (outside form to avoid autosave trigger) */}
      <section className="space-y-2">
        <h2 className="px-0.5 text-xs font-semibold tracking-wide text-fg-subtle">
          {pm.settings.lifecycleSection}
        </h2>
        <div className="divide-y divide-edge-subtle overflow-hidden rounded-xl bg-surface-panel shadow-surface">
          <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <div className="text-sm font-medium text-fg">
                {projectIsArchived ? pm.settings.restoreTitle : pm.settings.archiveTitle}
              </div>
              <p className="mt-0.5 text-xs leading-5 text-fg-muted">
                {projectIsArchived ? pm.settings.restoreHint : pm.settings.archiveHint}
              </p>
            </div>
            <Button
              type="button"
              variant={projectIsArchived ? 'primary' : 'secondary'}
              className="h-8 w-fit shrink-0 rounded-lg px-3 text-xs"
              disabled={archiveBusy}
              onClick={() => void toggleProjectArchive()}
            >
              {projectIsArchived ? <RotateCcw className="size-3.5" aria-hidden /> : <Archive className="size-3.5" aria-hidden />}
              {projectIsArchived ? pm.settings.restoreProject : pm.settings.archiveProject}
            </Button>
          </div>

          <div className="flex flex-col gap-3 bg-danger-soft/60 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <div className="text-sm font-medium text-danger-fg">{pm.settings.dangerTitle}</div>
              <p className="mt-0.5 text-xs leading-5 text-danger-fg/85">{pm.settings.dangerHint}</p>
            </div>
            <Button
              type="button"
              variant="ghost"
              className="h-8 w-fit shrink-0 rounded-lg border border-danger-solid/25 px-3 text-xs text-danger-fg hover:bg-danger-soft"
              onClick={() => setDeleteConfirmOpen(true)}
            >
              <Trash2 className="size-3.5" aria-hidden />
              {pm.settings.deleteConfirmAction}
            </Button>
          </div>
        </div>
      </section>

      {/* Quiet Footer Metadata */}
      <footer className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-fg-subtle">
        <div className="flex flex-wrap items-center gap-1.5">
          <span>{pm.settings.projectIdLabel}:</span>
          <button
            type="button"
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[11px] transition-colors hover:bg-surface-hover hover:text-fg"
            onClick={() => void copyValue(project.id, pm.settings.idCopied)}
            title={project.id}
          >
            <span>{project.id.length > 16 ? `${project.id.slice(0, 8)}…${project.id.slice(-4)}` : project.id}</span>
            <Copy className="size-3" aria-hidden />
          </button>
          {project.slug ? (
            <>
              <span aria-hidden>·</span>
              <button
                type="button"
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[11px] transition-colors hover:bg-surface-hover hover:text-fg"
                onClick={() => void copyValue(project.slug, pm.settings.slugCopied)}
                title={project.slug}
              >
                <span>{project.slug}</span>
                <Copy className="size-3" aria-hidden />
              </button>
            </>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {createdLabel ? <span>{interpolate(pm.settings.createdAt, { time: createdLabel })}</span> : null}
          {createdLabel && updatedLabel ? <span aria-hidden>·</span> : null}
          {updatedLabel ? <span>{interpolate(pm.settings.updatedAt, { time: updatedLabel })}</span> : null}
        </div>
      </footer>

      {/* Delete Project Confirm Dialog */}
      <Dialog.Root
        open={deleteConfirmOpen}
        onOpenChange={(open) => {
          if (!deletingProject) setDeleteConfirmOpen(open);
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-[80] bg-scrim" />
          <Dialog.Content className="xopc-dialog-content fixed left-1/2 top-1/2 z-[90] w-[min(28rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-edge bg-surface-overlay p-5 shadow-float focus:outline-none">
            <div className="flex items-start gap-3">
              <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-danger-soft text-danger-fg">
                <AlertCircle className="size-5" strokeWidth={1.75} aria-hidden />
              </span>
              <div className="min-w-0">
                <Dialog.Title className="text-base font-semibold text-fg">
                  {pm.settings.deleteConfirmTitle}
                </Dialog.Title>
                <Dialog.Description className="mt-1 text-sm leading-6 text-fg-muted">
                  {interpolate(pm.settings.deleteConfirm, { name: project.name })}
                </Dialog.Description>
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <Dialog.Close asChild>
                <Button type="button" variant="ghost" className="rounded-lg" disabled={deletingProject}>
                  {pm.common.cancel}
                </Button>
              </Dialog.Close>
              <Button
                type="button"
                variant="ghost"
                className="rounded-lg bg-danger-soft text-danger-fg hover:bg-danger-solid hover:text-white"
                disabled={deletingProject}
                onClick={() => void removeProject()}
              >
                <Trash2 className="size-4" aria-hidden />
                {pm.settings.deleteConfirmAction}
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Change Workspace Dialog */}
      <Dialog.Root
        open={workspaceMigrationOpen}
        onOpenChange={(open) => {
          if (!saving) setWorkspaceMigrationOpen(open);
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-[80] bg-scrim" />
          <Dialog.Content className="xopc-dialog-content fixed left-1/2 top-1/2 z-[90] flex h-[min(34rem,calc(100vh-2rem))] w-[min(36rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-edge bg-surface-overlay shadow-float focus:outline-none">
            <div className="shrink-0 border-b border-edge px-5 py-4">
              <Dialog.Title className="text-base font-semibold text-fg">
                {pm.settings.workspaceMigrationTitle}
              </Dialog.Title>
              <Dialog.Description className="mt-1 text-sm leading-6 text-fg-muted">
                {pm.settings.workspaceMigrationDescription}
              </Dialog.Description>
            </div>
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
              <div className="grid gap-2 text-sm">
                <span className="font-medium text-fg-muted">{pm.settings.workspaceMode}</span>
                <div className="grid gap-2 md:grid-cols-2">
                  <label
                    className={cn(
                      'flex min-h-10 cursor-pointer items-start gap-2 rounded-md border px-3 py-2',
                      workspaceMigrationMode === 'fixed'
                        ? 'border-accent bg-accent-soft/40 text-fg'
                        : 'border-edge bg-surface-base text-fg-muted',
                    )}
                  >
                    <input
                      type="radio"
                      className="mt-0.5 size-4"
                      checked={workspaceMigrationMode === 'fixed'}
                      onChange={() => setWorkspaceMigrationMode('fixed')}
                      disabled={saving}
                    />
                    <span className="min-w-0">
                      <span className="block font-medium">{pm.settings.workspaceModeFixed}</span>
                      <span className="block text-xs leading-5 text-fg-subtle">
                        {pm.settings.workspaceMigrationFixedHint}
                      </span>
                    </span>
                  </label>
                  <label
                    className={cn(
                      'flex min-h-10 cursor-pointer items-start gap-2 rounded-md border px-3 py-2',
                      workspaceMigrationMode === 'follow'
                        ? 'border-accent bg-accent-soft/40 text-fg'
                        : 'border-edge bg-surface-base text-fg-muted',
                    )}
                  >
                    <input
                      type="radio"
                      className="mt-0.5 size-4"
                      checked={workspaceMigrationMode === 'follow'}
                      onChange={() => setWorkspaceMigrationMode('follow')}
                      disabled={saving}
                    />
                    <span className="min-w-0">
                      <span className="block font-medium">{pm.settings.workspaceModeFollow}</span>
                      <span className="block text-xs leading-5 text-fg-subtle">{pm.settings.workspaceHint}</span>
                    </span>
                  </label>
                </div>
              </div>
              {workspaceMigrationMode === 'fixed' ? (
                <DirectoryPickerPathField
                  value={workspaceMigrationRoot}
                  onChange={setWorkspaceMigrationRoot}
                  disabled={saving}
                  wd={wd}
                  placeholder={pm.settings.workspacePlaceholder}
                  inputClassName={inputClass()}
                  autoFocus
                />
              ) : null}
              <div className="rounded-lg border border-warning-solid/30 bg-warning-soft px-3 py-2 text-xs leading-5 text-warning-fg">
                {pm.settings.workspaceMigrationImpact}
              </div>
              <div className="rounded-lg bg-surface-inset px-3 py-2 text-xs leading-5 text-fg-subtle">
                {interpolate(pm.settings.workspaceCurrent, { workspace: workspaceMigrationPreview })}
              </div>
            </div>
            <div className="flex shrink-0 justify-end gap-2 border-t border-edge px-5 py-4">
              <Dialog.Close asChild>
                <Button type="button" variant="ghost" className="rounded-lg" disabled={saving}>
                  {pm.common.cancel}
                </Button>
              </Dialog.Close>
              <Button
                type="button"
                variant="primary"
                className="rounded-lg"
                disabled={saving || !workspaceMigrationCanSubmit}
                onClick={() => void submitWorkspaceMigration()}
              >
                <FolderPlus className="size-4" aria-hidden />
                {pm.settings.workspaceMigrationConfirm}
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Missing Workspace Folder Create Confirm Dialog */}
      <Dialog.Root
        open={Boolean(missingWorkspaceRoot)}
        onOpenChange={(open) => {
          if (!open) setMissingWorkspaceRoot(null);
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-[80] bg-scrim" />
          <Dialog.Content className="xopc-dialog-content fixed left-1/2 top-1/2 z-[90] flex w-[min(30rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-edge bg-surface-overlay shadow-float focus:outline-none">
            <div className="border-b border-edge px-5 py-4">
              <Dialog.Title className="text-base font-semibold text-fg">
                {pm.settings.workspaceMissingTitle}
              </Dialog.Title>
              <Dialog.Description className="mt-1 text-sm leading-6 text-fg-muted">
                {missingWorkspaceRoot
                  ? interpolate(pm.settings.workspaceMissingDescription, { workspace: missingWorkspaceRoot })
                  : null}
              </Dialog.Description>
            </div>
            {missingWorkspaceRoot ? (
              <div className="px-5 py-4">
                <div className="flex items-center gap-2 rounded-lg bg-surface-inset px-3 py-2 text-sm text-fg-muted">
                  <Folder className="size-4 shrink-0 text-fg-subtle" aria-hidden />
                  <span className="min-w-0 truncate">{missingWorkspaceRoot}</span>
                </div>
              </div>
            ) : null}
            <div className="flex justify-end gap-2 border-t border-edge px-5 py-4">
              <Button
                type="button"
                variant="ghost"
                className="rounded-lg"
                onClick={() => {
                  setMissingWorkspaceRoot(null);
                  setWorkspaceMigrationOpen(true);
                }}
                disabled={saving}
              >
                {pm.settings.workspaceMissingBack}
              </Button>
              <Button
                type="button"
                variant="primary"
                className="rounded-lg"
                onClick={() => void submitWorkspaceMigration({ createWorkspaceRoot: true })}
                disabled={saving}
              >
                <FolderPlus className="size-4" aria-hidden />
                {pm.settings.workspaceMissingCreate}
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
