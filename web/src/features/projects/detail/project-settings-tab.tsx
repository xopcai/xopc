import * as Dialog from '@radix-ui/react-dialog';
import type { ProjectEnvironmentOptions } from '@xopcai/gateway-contract';
import { AlertCircle, Archive, ArrowUpRight, Copy, Folder, FolderPlus, Loader2, Pin, PinOff, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import useSWR from 'swr';

import { ExternalRuntimeAvatar } from '@/components/brand/external-runtime-avatar';
import { externalRuntimeLabel } from '@/components/brand/external-runtime-badge';
import { AutosaveStatus } from '@/components/ui/autosave-status';
import type { AutosaveStatus as AutosaveState } from '@/lib/use-autosave';
import { Button } from '@/components/ui/button';
import { Select, SelectOption } from '@/components/ui/popover-select';
import { Skeleton } from '@/components/ui/skeleton';
import { showComposerNotification } from '@/features/chat/composer/composer-notifications';
import { DirectoryPickerPathField } from '@/features/fs/directory-picker-path-field';
import {
  archiveProject,
  deleteProject,
  pinProject,
  relocateProjectWorkspace,
  restoreProject,
  unpinProject,
  type Project,
  type ProjectRootFileResource,
  type ProjectStatus,
  type ProjectWithDetails,
} from '@/features/projects/api';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import type { ProjectSettingsDraft } from '@/features/projects/project-settings-draft';
import { probeExternalAgentRuntime, type GatewayAgentRow } from '@/features/settings/agents-admin-api';
import { agentListDisplayName } from '@/features/settings/agents/agent-display-names';
import {
  useExternalRuntimesFast,
  useQuickConnectExternalRuntime,
} from '@/features/settings/agents/use-external-runtimes-discovery';
import type { ExternalAgentKind } from '@/features/settings/types/agent-gateway';
import { useLocaleStore } from '@/stores/locale-store';
import { WorkspaceOpenLocationMenu } from '@/features/workspace/workspace-open-location-menu';
import type { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { copyTextToClipboard } from '@/lib/copy-to-clipboard';

import {
  Field,
  formatDate,
  getMissingWorkspaceRoot,
  inputClass,
  interpolate,
  SettingsMetaItem,
  statusTone,
  type WorkspaceMigrationMode,
} from './project-detail-shared';

const ProjectSkillsPanel = lazy(() =>
  import('@/features/projects/project-skills-panel').then((m) => ({ default: m.ProjectSkillsPanel })),
);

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
  focusSkills = false,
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
  focusSkills?: boolean;
  msg: ReturnType<typeof messages>;
  pm: ReturnType<typeof messages>['projectDetailPage'];
  wd: ReturnType<typeof messages>['chat']['workingDirectory'];
}) {
  const navigate = useNavigate();
  const skillsSectionRef = useRef<HTMLDivElement>(null);
  const zh = useLocaleStore((s) => s.language) === 'zh';
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!focusSkills) return;
    skillsSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [focusSkills]);
  const { installedKinds: installedExternalKinds } = useExternalRuntimesFast(true);
  const {
    connectingKind: connectingExternalKind,
    connect: quickConnectExternalRuntime,
  } = useQuickConnectExternalRuntime();
  const hasConnectedExternalAgent = agents.some((agent) => Boolean(agent.override.execution?.kind));
  const connectableExternalKinds = installedExternalKinds.filter(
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
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [deletingProject, setDeletingProject] = useState(false);
  const [projectActionBusy, setProjectActionBusy] = useState<'pin' | 'archive' | null>(null);
  const [missingWorkspaceRoot, setMissingWorkspaceRoot] = useState<string | null>(null);
  const [workspaceMigrationOpen, setWorkspaceMigrationOpen] = useState(false);
  const [workspaceMigrationMode, setWorkspaceMigrationMode] = useState<WorkspaceMigrationMode>('fixed');
  const [workspaceMigrationRoot, setWorkspaceMigrationRoot] = useState('');

  const selectedAgentLabel = agents.find((agent) => agent.id === project.defaultAgentId)?.name || project.defaultAgentId || pm.settings.globalDefaultAgent;
  const selectedDraftAgent = agents.find((agent) => agent.id === draft.defaultAgentId);
  const fixedProjectWorkspace = project.workspaceRoot?.trim() || '';
  const { data: envOptions, mutate: revalidateEnvOptions } = useSWR(
    fixedProjectWorkspace ? ['project-settings-environment-options', project.id, fixedProjectWorkspace] : null,
    async () => (
      await fetchJson<{ options: ProjectEnvironmentOptions }>(
        apiUrl(`/api/projects/${encodeURIComponent(project.id)}/environment-options?mode=local_checkout`),
      )
    ).options,
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );
  const workspaceUnavailable = Boolean(fixedProjectWorkspace && envOptions?.localAvailable === false);
  const projectIsArchived = project.status === 'archived';
  const projectIsPinned = Boolean(project.pinnedAt);
  const projectFollowsAgentWorkspace = !fixedProjectWorkspace;
  const workspaceRootLabel = fixedProjectWorkspace || selectedDraftAgent?.workspace || project.effectiveWorkspaceRoot || pm.common.defaultWorkspace;
  const workspaceMigrationPreview = workspaceMigrationMode === 'fixed'
    ? (workspaceMigrationRoot.trim() || pm.settings.workspacePlaceholder)
    : (selectedDraftAgent?.workspace || project.effectiveWorkspaceRoot || pm.common.defaultWorkspace);
  const workspaceMigrationValue = workspaceMigrationMode === 'fixed' ? workspaceMigrationRoot.trim() : '';
  const workspaceMigrationChanged = workspaceMigrationValue !== fixedProjectWorkspace;
  const workspaceMigrationCanSubmit = workspaceMigrationChanged && (workspaceMigrationMode === 'follow' || Boolean(workspaceMigrationRoot.trim()));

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

  async function copyProjectWorkspacePath() {
    if (!workspaceRootLabel) return;
    const ok = await copyTextToClipboard(workspaceRootLabel);
    showComposerNotification(ok ? 'success' : 'warning', ok ? msg.workspace.pathCopied : msg.clipboard.copyFailed, undefined, { duration: ok ? 2500 : 4000 });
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
      onUpdateDraft({ workspaceRoot: updated.workspaceRoot ?? '' });
      setWorkspaceMigrationOpen(false);
      setMissingWorkspaceRoot(null);
      void revalidateEnvOptions();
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

  async function toggleProjectPin() {
    if (projectActionBusy) return;
    setProjectActionBusy('pin');
    onError(null);
    try {
      const updated = project.pinnedAt
        ? await unpinProject(project.id, project.version)
        : await pinProject(project.id, project.version);
      onProjectUpdated(updated);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setProjectActionBusy(null);
    }
  }

  async function toggleProjectArchive() {
    if (projectActionBusy) return;
    setProjectActionBusy('archive');
    onError(null);
    try {
      const updated = project.status === 'archived'
        ? await restoreProject(project.id, project.version)
        : await archiveProject(project.id, project.version);
      onProjectUpdated(updated);
      onUpdateDraft({ status: updated.status });
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setProjectActionBusy(null);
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
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeletingProject(false);
    }
  }

  return (
    <div id="project-panel-settings" role="tabpanel" aria-labelledby="project-primary-tab-settings" className="grid min-h-full content-start gap-4 pb-1">
      <form onSubmit={saveProject} onBlurCapture={onBlurCapture} className="grid content-start gap-4">
        <section className="flex min-w-0 items-start justify-between gap-3 rounded-lg bg-surface-panel p-4 shadow-surface">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-fg">{pm.settings.summaryTitle}</h2>
            <p className="mt-1 max-w-3xl text-sm leading-6 text-fg-muted">{pm.settings.summaryHint}</p>
          </div>
          <div className="flex shrink-0 flex-col items-end gap-2">
            <span className={cn('rounded-full px-2 py-0.5 text-xs font-medium', statusTone(draft.status))}>
              {pm.settings.statuses[draft.status]}
            </span>
            <AutosaveStatus status={autosaveStatus} error={autosaveError} />
          </div>
        </section>

        <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
          <div className="grid gap-4">
            <section className="grid gap-4 rounded-lg bg-surface-panel p-4 shadow-surface">
              <div>
                <h2 className="text-sm font-semibold text-fg">{pm.settings.detailsTitle}</h2>
                <p className="mt-1 text-sm leading-6 text-fg-muted">{pm.settings.detailsHint}</p>
              </div>
              <div className="grid gap-4 md:grid-cols-2">
                <Field label={pm.settings.name}>
                  <input className={inputClass()} value={draft.name} onChange={(event) => onUpdateDraft({ name: event.target.value })} />
                </Field>
                <Field label={pm.settings.defaultAgent}>
                  <Select className={inputClass()} value={draft.defaultAgentId} onChange={(event) => onUpdateDraft({ defaultAgentId: event.target.value }, true)}>
                    <SelectOption value="">{pm.settings.globalDefaultAgent}</SelectOption>
                    {agents.map((agent) => (
                      <SelectOption key={agent.id} value={agent.id}>
                        {agentListDisplayName(agent, msg.agentsSettings)}
                      </SelectOption>
                    ))}
                  </Select>
                  {connectableExternalKinds.length > 0 ? (
                    <div className="mt-2 flex flex-wrap items-center gap-1.5" data-project-external-quick-connect>
                      {connectableExternalKinds.map((kind) => {
                        const busyKind = connectingExternalKind === kind;
                        const label = externalRuntimeLabel(kind, 'short');
                        return (
                          <button
                            key={kind}
                            type="button"
                            disabled={Boolean(connectingExternalKind)}
                            onClick={() => void handleConnectExternalForProject(kind)}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-edge bg-surface-base px-2 py-1 text-xs font-medium text-fg-muted transition-colors hover:border-edge-strong hover:bg-surface-hover hover:text-fg disabled:cursor-wait disabled:opacity-60"
                          >
                            <ExternalRuntimeAvatar kind={kind} size={14} />
                            {busyKind ? (
                              <Loader2 className="size-3 animate-spin" aria-hidden />
                            ) : (
                              <Plus className="size-3" aria-hidden />
                            )}
                            <span>
                              {busyKind
                                ? (zh ? `接入 ${label}…` : `Connecting ${label}…`)
                                : (zh ? `接入 ${label} 并设为默认` : `Connect ${label} as default`)}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  ) : !hasConnectedExternalAgent ? (
                    <button
                      type="button"
                      onClick={() => navigate('/capabilities/agents?tab=external')}
                      className="mt-1.5 inline-flex items-center gap-1 text-xs font-medium text-fg-muted transition-colors hover:text-fg"
                    >
                      <span>{zh ? '接入本机 Claude Code / Codex / Antigravity 作为项目默认智能体' : 'Connect local Claude Code, Codex, or Antigravity for this project'}</span>
                      <ArrowUpRight className="size-3" aria-hidden />
                    </button>
                  ) : null}
                </Field>
                <Field label={pm.settings.status}>
                  {projectIsArchived ? (
                    <div className="grid min-h-10 content-center rounded-md border border-edge bg-surface-inset px-3 text-sm text-fg-muted">
                      {pm.settings.statuses.archived}
                    </div>
                  ) : (
                    <Select className={inputClass()} value={draft.status === 'archived' ? 'active' : draft.status} onChange={(event) => onUpdateDraft({ status: event.target.value as ProjectStatus }, true)}>
                      <SelectOption value="active">{pm.settings.statuses.active}</SelectOption>
                      <SelectOption value="paused">{pm.settings.statuses.paused}</SelectOption>
                    </Select>
                  )}
                </Field>
                <Field label={pm.settings.description} hint={pm.settings.descriptionHint}>
                  <textarea className={inputClass(true)} value={draft.description} onChange={(event) => onUpdateDraft({ description: event.target.value })} />
                </Field>
              </div>
            </section>

            <section className="grid gap-4 rounded-lg bg-surface-panel p-4 shadow-surface">
              <div>
                <h2 className="text-sm font-semibold text-fg">{pm.settings.projectGuidanceTitle}</h2>
                <p className="mt-1 text-sm leading-6 text-fg-muted">{pm.settings.projectGuidanceHint}</p>
              </div>
              <Field label={pm.settings.brief} hint={pm.settings.briefHint}>
                <textarea className={inputClass(true)} value={draft.brief} onChange={(event) => onUpdateDraft({ brief: event.target.value })} />
              </Field>
              <Field label={pm.settings.instructions} hint={pm.settings.instructionsHint}>
                <textarea className={inputClass(true)} value={draft.instructions} onChange={(event) => onUpdateDraft({ instructions: event.target.value })} />
              </Field>
            </section>
          </div>

          <aside className="grid gap-4 xl:sticky xl:top-0">
            <section className="grid gap-3 rounded-lg bg-surface-panel p-4 shadow-surface">
              <div>
                <h2 className="text-sm font-semibold text-fg">{pm.settings.workspaceRoot}</h2>
                <p className="mt-1 text-xs leading-5 text-fg-subtle">{pm.settings.workspaceIndependentHint}</p>
              </div>
              <div className="grid gap-3 rounded-md border border-edge bg-surface-base p-3">
                <span className="w-fit rounded-md bg-surface-inset px-2 py-0.5 text-xs font-medium text-fg-muted">
                  {projectFollowsAgentWorkspace ? pm.settings.workspaceModeFollow : pm.settings.workspaceModeFixed}
                </span>
                <div className="break-all font-mono text-xs leading-5 text-fg" title={workspaceRootLabel}>
                  {workspaceRootLabel}
                </div>
                {workspaceUnavailable ? (
                  <div role="alert" className="flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-2 text-xs leading-5 text-amber-800 dark:text-amber-200">
                    <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                    <span>
                      {zh
                        ? '当前绑定的目录已不存在或无法访问，请迁移到新目录以恢复项目对话。'
                        : 'This folder is missing or inaccessible. Move the workspace to a valid folder to restore project chats.'}
                    </span>
                  </div>
                ) : null}
                <div className="flex flex-wrap gap-2">
                  <Button type="button" variant="ghost" className="rounded-lg" onClick={() => void copyProjectWorkspacePath()}>
                    <Copy className="size-4" aria-hidden />
                    {pm.settings.copyWorkspacePath}
                  </Button>
                  {projectRootFileResource ? (
                    <WorkspaceOpenLocationMenu
                      resourceId={projectRootFileResource.fileId}
                      displayName={projectRootFileResource.name}
                    />
                  ) : null}
                  <Button type="button" variant="secondary" className="rounded-lg" onClick={openWorkspaceMigration}>
                    <FolderPlus className="size-4" aria-hidden />
                    {pm.settings.migrateWorkspace}
                  </Button>
                </div>
              </div>
            </section>

            <section className="grid gap-3 rounded-lg bg-surface-panel p-4 shadow-surface">
              <h2 className="text-sm font-semibold text-fg">{pm.settings.currentProjectTitle}</h2>
              <div className="grid gap-2">
                <SettingsMetaItem label={pm.settings.defaultAgent} value={selectedAgentLabel} />
                <SettingsMetaItem label={pm.settings.pinState} value={projectIsPinned ? pm.settings.pinned : pm.settings.notPinned} />
                <div className="grid grid-cols-2 gap-2">
                  <SettingsMetaItem label={pm.settings.createdAt} value={formatDate(project.createdAt) || pm.common.never} />
                  <SettingsMetaItem label={pm.settings.updatedAt} value={formatDate(project.updatedAt) || pm.common.never} />
                </div>
              </div>
            </section>

            <section className="grid gap-4 rounded-lg bg-surface-panel p-4 shadow-surface">
              <div>
                <h2 className="text-sm font-semibold text-fg">{pm.settings.managementTitle}</h2>
                <p className="mt-1 text-xs leading-5 text-fg-subtle">{pm.settings.managementHint}</p>
              </div>
              <div className="grid gap-3">
                <div className="grid gap-3 rounded-md border border-edge bg-surface-base p-3">
                  <div className="min-w-0">
                    <h3 className="text-sm font-medium text-fg">{projectIsPinned ? pm.settings.pinnedTitle : pm.settings.pinTitle}</h3>
                    <p className="mt-1 text-xs leading-5 text-fg-subtle">{pm.settings.pinHint}</p>
                  </div>
                  <Button type="button" variant="ghost" className="w-fit rounded-lg" disabled={projectActionBusy === 'pin'} onClick={() => void toggleProjectPin()}>
                    {projectIsPinned ? <PinOff className="size-4" aria-hidden /> : <Pin className="size-4" aria-hidden />}
                    {projectIsPinned ? pm.settings.unpinProject : pm.settings.pinProject}
                  </Button>
                </div>
                <div className="grid gap-3 rounded-md border border-edge bg-surface-base p-3">
                  <div className="min-w-0">
                    <h3 className="text-sm font-medium text-fg">{projectIsArchived ? pm.settings.restoreTitle : pm.settings.archiveTitle}</h3>
                    <p className="mt-1 text-xs leading-5 text-fg-subtle">{projectIsArchived ? pm.settings.restoreHint : pm.settings.archiveHint}</p>
                  </div>
                  <Button type="button" variant={projectIsArchived ? 'primary' : 'ghost'} className="w-fit rounded-lg" disabled={projectActionBusy === 'archive'} onClick={() => void toggleProjectArchive()}>
                    {projectIsArchived ? <RotateCcw className="size-4" aria-hidden /> : <Archive className="size-4" aria-hidden />}
                    {projectIsArchived ? pm.settings.restoreProject : pm.settings.archiveProject}
                  </Button>
                </div>
              </div>
            </section>

            <section className="grid gap-3 rounded-lg border border-red-500/20 bg-red-500/5 p-4">
              <div>
                <h2 className="text-sm font-semibold text-red-700 dark:text-red-300">{pm.settings.dangerTitle}</h2>
                <p className="mt-1 text-xs leading-5 text-red-700/80 dark:text-red-200/80">{pm.settings.dangerHint}</p>
              </div>
              <Button type="button" variant="ghost" className="w-fit text-red-600 hover:bg-red-500/10 hover:text-red-700 focus-visible:ring-red-500 dark:text-red-400 dark:hover:text-red-300" onClick={() => setDeleteConfirmOpen(true)}>
                <Trash2 className="size-4" aria-hidden />
                {pm.settings.deleteConfirmAction}
              </Button>
            </section>
          </aside>
        </div>
      </form>

      {/* Keep ProjectSkillsPanel outside <form onBlurCapture> so skill dialogs/inputs never trigger project autosave */}
      <div ref={skillsSectionRef} id="project-settings-skills">
        <Suspense fallback={<Skeleton className="h-44 rounded-lg" />}>
          <ProjectSkillsPanel projectId={project.id} copy={pm.skills} />
        </Suspense>
      </div>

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
              <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-red-500/10 text-red-600 dark:text-red-400">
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
                className="rounded-lg text-red-600 hover:bg-red-500/10 hover:text-red-700 focus-visible:ring-red-500 dark:text-red-400 dark:hover:text-red-300"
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
              <Dialog.Title className="text-base font-semibold text-fg">{pm.settings.workspaceMigrationTitle}</Dialog.Title>
              <Dialog.Description className="mt-1 text-sm leading-6 text-fg-muted">
                {pm.settings.workspaceMigrationDescription}
              </Dialog.Description>
            </div>
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
              <div className="grid gap-2 text-sm">
                <span className="font-medium text-fg-muted">{pm.settings.workspaceMode}</span>
                <div className="grid gap-2 md:grid-cols-2">
                  <label className={cn('flex min-h-10 items-start gap-2 rounded-md border px-3 py-2', workspaceMigrationMode === 'fixed' ? 'border-accent bg-accent-soft/40 text-fg' : 'border-edge bg-surface-base text-fg-muted')}>
                    <input
                      type="radio"
                      className="mt-0.5 size-4"
                      checked={workspaceMigrationMode === 'fixed'}
                      onChange={() => setWorkspaceMigrationMode('fixed')}
                      disabled={saving}
                    />
                    <span className="min-w-0">
                      <span className="block font-medium">{pm.settings.workspaceModeFixed}</span>
                      <span className="block text-xs leading-5 text-fg-subtle">{pm.settings.workspaceMigrationFixedHint}</span>
                    </span>
                  </label>
                  <label className={cn('flex min-h-10 items-start gap-2 rounded-md border px-3 py-2', workspaceMigrationMode === 'follow' ? 'border-accent bg-accent-soft/40 text-fg' : 'border-edge bg-surface-base text-fg-muted')}>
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
              <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm leading-6 text-amber-800 dark:text-amber-200">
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
              <Button type="button" variant="primary" className="rounded-lg" disabled={saving || !workspaceMigrationCanSubmit} onClick={() => void submitWorkspaceMigration()}>
                <FolderPlus className="size-4" aria-hidden />
                {pm.settings.workspaceMigrationConfirm}
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root open={Boolean(missingWorkspaceRoot)} onOpenChange={(open) => {
        if (!open) setMissingWorkspaceRoot(null);
      }}>
        <Dialog.Portal>
          <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-[80] bg-scrim" />
          <Dialog.Content className="xopc-dialog-content fixed left-1/2 top-1/2 z-[90] flex w-[min(30rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-edge bg-surface-overlay shadow-float focus:outline-none">
            <div className="border-b border-edge px-5 py-4">
              <Dialog.Title className="text-base font-semibold text-fg">{pm.settings.workspaceMissingTitle}</Dialog.Title>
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
              <Button type="button" variant="ghost" className="rounded-lg" onClick={() => { setMissingWorkspaceRoot(null); setWorkspaceMigrationOpen(true); }} disabled={saving}>
                {pm.settings.workspaceMissingBack}
              </Button>
              <Button type="button" variant="primary" className="rounded-lg" onClick={() => void submitWorkspaceMigration({ createWorkspaceRoot: true })} disabled={saving}>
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
