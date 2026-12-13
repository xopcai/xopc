import {
  Check,
  CheckCircle2,
  Download,
  FolderGit2,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Loader2,
  MessageSquare,
  Plus,
  RotateCcw,
  Sparkles,
} from 'lucide-react';

import { ExternalRuntimePill } from '@/components/brand/external-runtime-badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { DetectedImportSource, ImportSource } from '@/features/imports/import-api';
import { ExternalRuntimesOnboardingSection } from '@/features/onboarding/external-runtimes-onboarding-section';
import { isProjectUnderstandingRunning } from '@/features/projects/project-understanding-api';
import type {
  ExternalAgentKind,
  ExternalContextAccess,
  ExternalPermissionMode,
  ExternalRuntimeFastDetection,
  ExternalRuntimeProbeResult,
  GatewayAgentRow,
} from '@/features/settings/agents-admin-api';
import { cn } from '@/lib/cn';

import {
  compactOverviewSnippet,
  compactPath,
  type CreatedOnboardingProject,
  type ProjectView,
} from './onboarding-understanding-meta';

export type OnboardingWorkFolderItem = {
  path: string;
  name: string;
  meta: string;
  isRepo: boolean;
  existingProject: boolean;
};

export function OnboardingProjectsStep({
  zh,
  projectView,
  understandRunning,
  understandReady,
  loadingExternalFast,
  loadingExternalFull,
  refreshingExternal,
  externalFast,
  externalProbes,
  existingAgents,
  selectedExternalKinds,
  externalPermissionMode,
  externalContextAccess,
  syncExternalConfigs,
  importSources,
  detectedImportSources,
  importBusy,
  loadingWorkFolders,
  allWorkFolders,
  selectedFolderPaths,
  projectDefaultRuntime,
  projectsCreating,
  createdProjects,
  connectedExternalKinds,
  externalSyncSummary,
  anyProjectUnderstandingRunning,
  allProjectsUnderstood,
  agentKindById,
  onOpenRevealFromPill,
  onToggleExternalKind,
  onRefreshExternalRuntimes,
  onExternalRuntimeSignedIn,
  onPermissionModeChange,
  onContextAccessChange,
  onSyncConfigsChange,
  onProjectDefaultRuntimeChange,
  onStartToolImportScan,
  onOpenProjectFolderPicker,
  onToggleWorkFolder,
  onRetryProjectUnderstanding,
  onOpenProjectChat,
}: {
  zh: boolean;
  projectView: ProjectView;
  understandRunning: boolean;
  understandReady: boolean;
  loadingExternalFast: boolean;
  loadingExternalFull: boolean;
  refreshingExternal: boolean;
  externalFast: ExternalRuntimeFastDetection[];
  externalProbes: ExternalRuntimeProbeResult[];
  existingAgents: GatewayAgentRow[];
  selectedExternalKinds: Set<ExternalAgentKind>;
  externalPermissionMode: ExternalPermissionMode;
  externalContextAccess: ExternalContextAccess;
  syncExternalConfigs: boolean;
  importSources: DetectedImportSource[];
  detectedImportSources: DetectedImportSource[];
  importBusy: boolean;
  loadingWorkFolders: boolean;
  allWorkFolders: OnboardingWorkFolderItem[];
  selectedFolderPaths: Set<string>;
  projectDefaultRuntime: 'embedded' | ExternalAgentKind;
  projectsCreating: boolean;
  createdProjects: CreatedOnboardingProject[];
  connectedExternalKinds: Array<{ kind: ExternalAgentKind; agentId: string }>;
  externalSyncSummary: { importedCount: number; skills: number; context: number; projects: number } | null;
  anyProjectUnderstandingRunning: boolean;
  allProjectsUnderstood: boolean;
  agentKindById: Map<string, ExternalAgentKind>;
  onOpenRevealFromPill: () => void;
  onToggleExternalKind: (kind: ExternalAgentKind) => void;
  onRefreshExternalRuntimes: () => void;
  onExternalRuntimeSignedIn: (kind: ExternalAgentKind, probe?: ExternalRuntimeProbeResult) => void;
  onPermissionModeChange: (mode: ExternalPermissionMode) => void;
  onContextAccessChange: (access: ExternalContextAccess) => void;
  onSyncConfigsChange: (sync: boolean) => void;
  onProjectDefaultRuntimeChange: (value: 'embedded' | ExternalAgentKind) => void;
  onStartToolImportScan: (source: ImportSource) => void;
  onOpenProjectFolderPicker: () => void;
  onToggleWorkFolder: (path: string) => void;
  onRetryProjectUnderstanding: (projectId: string) => void;
  onOpenProjectChat: (projectId: string) => void;
}) {
  return (
    <section className="space-y-6" aria-label={zh ? '建立工作项目' : 'Set up workspace projects'}>
      {understandRunning || understandReady ? (
        <div className="flex justify-center">
          {understandRunning ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-edge/80 bg-surface-panel/85 px-3 py-1 text-[11px] text-fg-muted shadow-surface backdrop-blur-md">
              <Loader2 className="size-3 animate-spin text-accent-fg" aria-hidden />
              <span>{zh ? '后台正在认识你…' : 'Learning about you in background…'}</span>
            </span>
          ) : (
            <button
              type="button"
              onClick={onOpenRevealFromPill}
              className="inline-flex items-center gap-1.5 rounded-full border border-accent/35 bg-accent-soft px-3 py-1 text-[11px] font-medium text-accent-fg shadow-surface transition-[background-color,transform] duration-150 hover:bg-accent-soft/80 active:scale-[0.98]"
            >
              <Sparkles className="size-3" aria-hidden />
              <span>{zh ? '个人画像已就绪 · 去看看' : 'Profile ready · Review'}</span>
            </button>
          )}
        </div>
      ) : null}

      {projectView === 'select' ? (
        <>
          <div className="flex flex-col items-center text-center">
            <span className="mb-3.5 flex size-14 items-center justify-center rounded-2xl bg-surface-panel text-fg shadow-surface ring-1 ring-edge/80">
              <FolderGit2 className="size-6" aria-hidden />
            </span>
            <h1 className="text-[1.625rem] font-semibold tracking-[-0.03em] text-fg">
              {zh ? '工作项目' : 'Projects'}
            </h1>
            <p className="mt-1 text-sm text-fg-muted">
              {zh ? '选择一个或多个本地目录' : 'Choose one or more folders.'}
            </p>
          </div>

          <ExternalRuntimesOnboardingSection
            zh={zh}
            loadingFast={loadingExternalFast}
            loadingFull={loadingExternalFull}
            refreshing={refreshingExternal}
            fastDetections={externalFast}
            probes={externalProbes}
            existingAgents={existingAgents}
            selectedKinds={selectedExternalKinds}
            permissionMode={externalPermissionMode}
            contextAccess={externalContextAccess}
            syncConfigs={syncExternalConfigs}
            importSources={importSources}
            hasSelectedProjects={selectedFolderPaths.size > 0}
            projectDefaultRuntime={projectDefaultRuntime}
            disabled={projectsCreating}
            onToggleKind={onToggleExternalKind}
            onRefresh={onRefreshExternalRuntimes}
            onRuntimeSignedIn={onExternalRuntimeSignedIn}
            onPermissionModeChange={onPermissionModeChange}
            onContextAccessChange={onContextAccessChange}
            onSyncConfigsChange={onSyncConfigsChange}
            onProjectDefaultRuntimeChange={onProjectDefaultRuntimeChange}
            onCustomizeImport={onStartToolImportScan}
          />

          <div className="xopc-apple-card space-y-2" style={{ animationDelay: '35ms' }}>
            <div className="flex items-center justify-between px-1">
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-medium tracking-[0.02em] text-fg-subtle">
                  {zh ? '本机目录' : 'Local folders'}
                </span>
                {selectedFolderPaths.size > 0 ? (
                  <span className="rounded-full bg-surface-panel px-2 py-0.5 text-[10px] font-medium text-fg-muted ring-1 ring-edge/80">
                    {zh ? `已选 ${selectedFolderPaths.size}` : `${selectedFolderPaths.size} selected`}
                  </span>
                ) : null}
              </div>
              <button
                type="button"
                onClick={onOpenProjectFolderPicker}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-fg-muted transition-colors hover:text-fg"
              >
                <FolderPlus className="size-3" aria-hidden />
                <span>{zh ? '添加文件夹' : 'Add folder'}</span>
              </button>
            </div>

            <div className="overflow-hidden rounded-2xl border border-edge/80 bg-surface-panel/95 shadow-surface">
              {loadingWorkFolders ? (
                <div className="space-y-2 p-3" aria-busy>
                  <Skeleton className="h-12 rounded-xl" />
                  <Skeleton className="h-12 rounded-xl" />
                </div>
              ) : (
                <div className="divide-y divide-edge-subtle">
                  {allWorkFolders.map((folder) => {
                    const selected = selectedFolderPaths.has(folder.path);
                    return (
                      <button
                        key={folder.path}
                        type="button"
                        onClick={() => onToggleWorkFolder(folder.path)}
                        aria-pressed={selected}
                        className="flex w-full items-center gap-3.5 px-4 py-3 text-left transition-colors duration-150 hover:bg-surface-hover/45 active:scale-[0.995]"
                      >
                        <span className={cn(
                          'flex size-8 shrink-0 items-center justify-center rounded-lg transition-colors duration-200',
                          selected ? 'bg-surface-inset text-fg' : 'bg-surface-inset/55 text-fg-subtle',
                        )}>
                          {folder.isRepo ? <GitBranch className="size-4" aria-hidden /> : <FolderOpen className="size-4" aria-hidden />}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-2">
                            <span className="truncate text-[13.5px] font-medium text-fg">{folder.name}</span>
                            {folder.existingProject ? (
                              <span className="shrink-0 rounded-full bg-surface-inset px-1.5 py-0.5 text-[10px] text-fg-subtle">
                                {zh ? '已有项目' : 'Existing'}
                              </span>
                            ) : null}
                          </span>
                          <span className="block truncate text-xs text-fg-subtle">{folder.meta}</span>
                        </span>
                        <span className={cn(
                          'flex size-[18px] shrink-0 items-center justify-center rounded-full border transition-colors duration-200',
                          selected ? 'xopc-check-pop border-accent bg-accent text-on-accent' : 'border-edge-strong bg-transparent',
                        )}>
                          {selected ? <Check className="size-2.5 stroke-[2.6]" aria-hidden /> : null}
                        </span>
                      </button>
                    );
                  })}

                  <button
                    type="button"
                    onClick={onOpenProjectFolderPicker}
                    className="flex w-full items-center gap-3.5 px-4 py-3 text-left text-[13.5px] font-medium text-fg-muted transition-colors duration-150 hover:bg-surface-hover/45 hover:text-fg active:scale-[0.995]"
                  >
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-inset/70 text-fg-muted">
                      <FolderPlus className="size-4" aria-hidden />
                    </span>
                    <span>{zh ? '选择其他文件夹…' : 'Choose another folder…'}</span>
                  </button>
                </div>
              )}
            </div>
          </div>

          {detectedImportSources.length > 0 ? (
            <div className="xopc-apple-card space-y-2" style={{ animationDelay: '85ms' }}>
              <div className="px-1 text-[11px] font-medium tracking-[0.02em] text-fg-subtle">
                {zh ? '从其他工具导入' : 'Import from'}
              </div>
              <div className="flex flex-wrap gap-2 rounded-2xl border border-edge/80 bg-surface-panel/95 p-3.5 shadow-surface">
                {detectedImportSources.map((item) => {
                  const importedCount = item.lastImport?.projects ?? 0;
                  const hasImported = Boolean(item.lastImport && item.lastImport.status !== 'running');
                  return (
                    <button
                      key={item.id}
                      type="button"
                      disabled={!item.detected || importBusy}
                      onClick={() => onStartToolImportScan(item.id)}
                      className={cn(
                        'inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium transition-[background-color,border-color,color,transform] duration-150 active:scale-[0.97] disabled:opacity-50',
                        hasImported
                          ? 'border-success/35 bg-success-soft/55 text-fg'
                          : 'border-edge bg-surface-base/60 text-fg hover:border-edge-strong hover:bg-surface-hover/55',
                      )}
                    >
                      <Download className="size-3.5 text-fg-muted" aria-hidden />
                      <span>{item.name}</span>
                      {hasImported ? (
                        <span className="inline-flex items-center gap-1 text-[11px] text-success">
                          <Check className="xopc-check-pop size-3" aria-hidden />
                          {importedCount > 0 ? <span>{importedCount}</span> : null}
                        </span>
                      ) : (
                        <Plus className="size-3 text-fg-subtle" aria-hidden />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          {!loadingExternalFast && !externalFast.some((entry) => entry.installed) && !externalProbes.some((entry) => entry.installed) ? (
            <p
              data-onboarding-external-runtimes-footnote
              className="px-1 text-center text-xs leading-5 text-fg-subtle"
            >
              {zh
                ? '稍后也可以在「智能体 → 外部编程」中随时接入本机 Claude Code、Codex 或 Antigravity。'
                : 'You can also connect local Claude Code, Codex, or Antigravity anytime in Agents → External coding.'}
            </p>
          ) : null}
        </>
      ) : null}

      {projectView === 'created' && (createdProjects.length > 0 || connectedExternalKinds.length > 0) ? (
        <div className="space-y-6">
          <div className="flex flex-col items-center text-center">
            <span className={cn(
              'xopc-check-pop mb-3 flex size-12 items-center justify-center rounded-full',
              (allProjectsUnderstood || (createdProjects.length === 0 && connectedExternalKinds.length > 0))
                ? 'bg-success-soft text-success'
                : 'bg-surface-panel text-fg shadow-surface ring-1 ring-edge/80',
            )}>
              <CheckCircle2 className="size-5" aria-hidden />
            </span>
            <h2 className="text-[1.5rem] font-semibold tracking-[-0.03em] text-fg">
              {createdProjects.length === 0
                ? (zh ? '编程智能体已就绪' : 'Coding agents ready')
                : allProjectsUnderstood
                  ? (zh ? '项目已就绪' : 'Projects ready')
                  : (createdProjects.length === 1
                    ? (zh ? '项目已创建' : 'Project created')
                    : (zh ? `已创建 ${createdProjects.length} 个项目` : `${createdProjects.length} projects created`))}
            </h2>
            {anyProjectUnderstandingRunning ? (
              <p className="mt-1 text-xs text-fg-muted">
                {zh ? '理解在后台进行，现在即可开始对话' : 'Analyzing in background — ready to chat.'}
              </p>
            ) : null}
          </div>

          {connectedExternalKinds.length > 0 ? (
            <div
              data-onboarding-connected-runtimes
              className="xopc-apple-card flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-edge/80 bg-surface-panel/95 px-4 py-3 shadow-surface"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-medium text-fg-muted">
                  {zh ? '已接入智能体' : 'Connected'}
                </span>
                {connectedExternalKinds.map((entry) => (
                  <ExternalRuntimePill key={entry.agentId} kind={entry.kind} />
                ))}
              </div>
              {externalSyncSummary && externalSyncSummary.importedCount > 0 ? (
                <span className="text-[11px] text-success">
                  {zh
                    ? `已同步 ${externalSyncSummary.importedCount} 项技能与规则`
                    : `Synced ${externalSyncSummary.importedCount} skills & rules`}
                </span>
              ) : null}
            </div>
          ) : null}

          {createdProjects.length > 0 ? (
            <div className="xopc-apple-card overflow-hidden rounded-2xl border border-edge/80 bg-surface-panel/95 shadow-surface" style={{ animationDelay: '40ms' }}>
              <div className="divide-y divide-edge-subtle">
                {createdProjects.map((entry) => {
                  const running = isProjectUnderstandingRunning(entry.understandingStatus);
                  const completed = entry.understandingStatus === 'completed';
                  const failed = entry.understandingStatus === 'failed' || entry.understandingStatus === 'canceled';
                  const snippet = compactOverviewSnippet(entry.overview);
                  const boundExternalKind = entry.project.defaultAgentId
                    ? agentKindById.get(entry.project.defaultAgentId)
                    : undefined;
                  return (
                    <div key={entry.project.id} className="flex items-center justify-between gap-3 px-4 py-3.5">
                      <div className="flex min-w-0 flex-1 items-start gap-3">
                        <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-inset text-fg">
                          <FolderGit2 className="size-4" aria-hidden />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="truncate text-[13.5px] font-medium text-fg">{entry.project.name}</span>
                            {boundExternalKind ? <ExternalRuntimePill kind={boundExternalKind} /> : null}
                            {running ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-surface-inset px-2 py-0.5 text-[11px] font-medium text-fg-muted">
                                <Loader2 className="size-2.5 animate-spin text-accent-fg" aria-hidden />
                                <span>{zh ? '理解中…' : 'Analyzing…'}</span>
                              </span>
                            ) : completed ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-success-soft px-2 py-0.5 text-[11px] font-medium text-success">
                                <Check className="xopc-check-pop size-2.5" aria-hidden />
                                <span>{zh ? '已理解' : 'Ready'}</span>
                              </span>
                            ) : failed ? (
                              <button
                                type="button"
                                onClick={() => onRetryProjectUnderstanding(entry.project.id)}
                                className="inline-flex items-center gap-1 rounded-full border border-edge px-2 py-0.5 text-[11px] text-fg-muted hover:text-fg"
                              >
                                <RotateCcw className="size-2.5" aria-hidden />
                                <span>{zh ? '重试' : 'Retry'}</span>
                              </button>
                            ) : null}
                          </div>
                          <div className="mt-0.5 truncate text-xs text-fg-subtle">
                            {snippet ?? (entry.project.workspaceRoot ? compactPath(entry.project.workspaceRoot) : '')}
                          </div>
                        </div>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        onClick={() => onOpenProjectChat(entry.project.id)}
                        className="h-8 shrink-0 gap-1.5 rounded-full px-3 text-xs font-medium text-fg-muted transition-[background-color,color,transform] duration-150 hover:bg-surface-hover hover:text-fg active:scale-[0.97]"
                      >
                        <MessageSquare className="size-3.5" aria-hidden />
                        <span>{zh ? '进入对话' : 'Chat'}</span>
                      </Button>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
