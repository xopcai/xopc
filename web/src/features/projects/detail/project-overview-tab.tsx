import { taskRunResultKind, type ProjectOperatingView } from '@xopcai/gateway-contract';
import { AlertCircle, Clock, Plus, Save, Sparkles } from 'lucide-react';
import type { Dispatch, FormEvent, MouseEvent, SetStateAction } from 'react';
import { Link } from 'react-router-dom';

import { MarkdownView } from '@/components/markdown/markdown-view';
import { Button } from '@/components/ui/button';
import { NewChatLink } from '@/features/chat/session/new-chat-navigation';
import {
  buildProjectBriefDraft,
  WORKSPACE_BRIEF_SKILL_NAME,
} from '@/features/chat/welcome/welcome-ideas';
import type { ProjectSession, ProjectWithDetails } from '@/features/projects/api';
import { selectOverviewTasks } from '@/features/projects/project-overview-model';
import { taskCopy } from '@/features/tasks/task-copy';
import { taskDetailModalHref } from '@/features/tasks/task-detail-route';
import { taskTextForDisplay } from '@/features/tasks/task-result-presentation';
import { formatTaskStatus } from '@/features/tasks/task-status';
import type { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { withDetailReturnTo } from '@/lib/navigation-return';
import type { StoredLanguage } from '@/lib/storage';

import { formatDate, interpolate, type TabId } from './project-detail-shared';
import { ProjectContextCard } from './project-context-card';
import { ProjectProgressTab } from './project-progress-tab';

export function ProjectOverviewTab({
  project,
  operatingView,
  sessions,
  pm,
  language,
  savingDigest,
  blockerComposerOpen,
  creatingBlocker,
  blockerDraft,
  setBlockerComposerOpen,
  setBlockerDraft,
  onSaveDigest,
  onSubmitBlocker,
  onNavigateTab,
  onProjectTabLinkClick,
  projectTabHref,
  projectTabForHref,
  onError,
  focusProgress = false,
}: {
  project: ProjectWithDetails;
  operatingView: ProjectOperatingView | null;
  sessions: ProjectSession[];
  pm: ReturnType<typeof messages>['projectDetailPage'];
  language: StoredLanguage;
  savingDigest: boolean;
  blockerComposerOpen: boolean;
  creatingBlocker: boolean;
  blockerDraft: { title: string; reason: string };
  setBlockerComposerOpen: Dispatch<SetStateAction<boolean>>;
  setBlockerDraft: Dispatch<SetStateAction<{ title: string; reason: string }>>;
  onSaveDigest: () => void;
  onSubmitBlocker: (event: FormEvent<HTMLFormElement>) => void;
  onNavigateTab: (tab: TabId) => void;
  onProjectTabLinkClick: (tab: TabId) => (event: MouseEvent<HTMLAnchorElement>) => void;
  projectTabHref: (tab: TabId) => string;
  projectTabForHref: (href: string) => TabId;
  onError: (message: string | null) => void;
  focusProgress?: boolean;
}) {
  const overviewSessions = sessions.slice(0, 3);
  const overviewAttentionItems: Array<{
    id: string;
    kind: string;
    title: string;
    detail?: string;
    status?: string;
    href?: string;
    updatedAt?: number;
  }> = operatingView?.blockers ?? [];
  const overviewTasks = selectOverviewTasks(operatingView?.tasks ?? []);
  const movingTaskCount = operatingView?.tasks.filter((task) => task.status === 'queued' || task.status === 'running' || task.status === 'waiting_user').length ?? 0;
  const statusLabel = (status: string) => pm.statuses[status as keyof typeof pm.statuses] ?? status;
  const attentionKindLabel = (kind: string): string => {
    const known = pm.overview.attentionKinds[kind as keyof typeof pm.overview.attentionKinds];
    if (known) return known;
    const zh = language === 'zh';
    if (kind === 'input_required') return zh ? '需要补充信息' : 'Needs input';
    if (kind === 'approval_required') return zh ? '等待确认' : 'Needs approval';
    if (kind === 'failed') return zh ? '执行失败' : 'Failed';
    if (kind === 'verification_failed') return zh ? '验收未通过' : 'Verification failed';
    return kind.replace(/_/g, ' ');
  };
  const resolveAttentionHref = (href?: string): string | undefined => {
    if (!href) return undefined;
    const taskMatch = /^\/tasks\/([^/?#]+)$/.exec(href);
    if (taskMatch) {
      return taskDetailModalHref(projectTabHref('overview'), decodeURIComponent(taskMatch[1]));
    }
    return withDetailReturnTo(href, projectTabHref('overview'));
  };

  const hasProjectContext = Boolean(project.outcome?.trim() || project.description?.trim() || project.brief?.trim());
  const briefProjectHref = (() => {
    const params = new URLSearchParams({
      projectId: project.id,
      skill: WORKSPACE_BRIEF_SKILL_NAME,
      draft: buildProjectBriefDraft({
        projectName: project.name,
        workspaceRoot: project.workspaceRoot,
        language,
      }),
    });
    if (project.workspaceRoot?.trim()) {
      params.set('autoSend', '1');
    }
    return `/chat/new?${params.toString()}`;
  })();

  return (
    <section id="project-panel-overview" role="tabpanel" aria-labelledby="project-primary-tab-overview" className="grid min-h-full gap-4 xl:h-full xl:min-h-0 xl:grid-cols-[minmax(0,1fr)_20rem] xl:overflow-hidden">
      <div className="grid min-w-0 content-start gap-4 xl:min-h-0 xl:overflow-y-auto xl:pr-1 xl:[scrollbar-gutter:stable]">
        <div className="min-w-0 overflow-hidden rounded-xl bg-surface-panel shadow-surface">
          <div className="p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-sm font-semibold text-fg">{pm.overview.directionTitle}</h2>
                  <span className="text-xs text-fg-subtle">
                    {interpolate(pm.overview.activitySummary, { moving: movingTaskCount, attention: overviewAttentionItems.length })}
                  </span>
                </div>
                <p className="mt-2 max-w-3xl text-base font-medium leading-7 text-fg">
                  {project.outcome || project.description || project.brief || pm.overview.directionFallback}
                </p>
                {!hasProjectContext ? (
                  <div className="mt-3">
                    <NewChatLink
                      to={briefProjectHref}
                      state={{ forceNewChat: true, agentId: project.defaultAgentId }}
                      onClick={onProjectTabLinkClick('sessions')}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-edge-subtle bg-surface-hover px-3 py-1.5 text-xs font-medium text-accent-fg transition-colors hover:bg-surface-active"
                    >
                      <Sparkles className="size-3.5 shrink-0" aria-hidden />
                      <span>
                        {project.workspaceRoot?.trim()
                          ? (language === 'zh' ? '让 AI 熟悉目录并沉淀项目背景' : 'Let AI brief this folder & save context')
                          : (language === 'zh' ? '对话梳理项目目标与背景' : 'Outline project goals in chat')}
                      </span>
                    </NewChatLink>
                  </div>
                ) : null}
                {operatingView?.digest.recommendedAction ? (
                  <p className="mt-3 max-w-3xl rounded-lg bg-surface-hover px-3 py-2.5 text-sm font-medium leading-6 text-fg">
                    {interpolate(pm.overview.recommendedNext, { action: operatingView.digest.recommendedAction })}
                  </p>
                ) : null}
              </div>
              <Button type="button" variant="ghost" className="h-8 shrink-0 rounded-lg px-2 text-xs" onClick={onSaveDigest} disabled={savingDigest}>
                <Save className="size-3.5" aria-hidden />
                {savingDigest ? pm.overview.savingDigest : pm.overview.saveDigest}
              </Button>
            </div>
          </div>

          <div className="border-t border-edge-subtle">
            <div className="flex items-center justify-between gap-3 px-5 py-3.5">
              <h2 className="text-sm font-semibold text-fg">{pm.overview.nextActions}</h2>
              <button type="button" className="text-xs font-medium text-fg-muted transition-colors hover:text-fg" onClick={() => onNavigateTab('tasks')}>
                {pm.common.viewAll}
              </button>
            </div>
            <div className="divide-y divide-edge-subtle border-t border-edge-subtle">
              {overviewTasks.length ? overviewTasks.map((item) => (
                <Link
                  key={item.id}
                  to={taskDetailModalHref(projectTabHref('overview'), item.id)}
                  className="block px-5 py-3 transition-colors hover:bg-surface-hover"
                >
                  <div className="flex min-w-0 items-center justify-between gap-3">
                    <span className="min-w-0 truncate text-sm font-medium text-fg">{item.title}</span>
                    <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium', item.attention.length || item.status === 'waiting_user' || item.status === 'failed' ? 'bg-warning/10 text-warning' : 'bg-surface-hover text-fg-muted')}>
                      {formatTaskStatus(item.status, language)}
                    </span>
                  </div>
                  {item.attention[0] ? <p className="mt-1 line-clamp-2 text-sm leading-5 text-fg-muted">{item.attention[0].summary}</p> : null}
                </Link>
              )) : (
                <div className="px-4 py-6 text-sm text-fg-muted">
                  {pm.overview.noNextActions}
                </div>
              )}
            </div>
          </div>
        </div>

        {operatingView?.recentResults.length ? (
          <div className="min-w-0 overflow-hidden rounded-xl bg-surface-panel">
            <div className="border-b border-edge-subtle px-5 py-3.5">
              <h2 className="text-sm font-semibold text-fg">{pm.overview.recentResults}</h2>
            </div>
            <div className="divide-y divide-edge-subtle">
              {operatingView.recentResults.slice(0, 3).map(({ taskId, taskTitle, receipt }) => (
                <Link key={receipt.runId} to={taskDetailModalHref(projectTabHref('overview'), taskId)} className="block px-5 py-3 transition-colors hover:bg-surface-hover">
                  <div className="flex min-w-0 items-center justify-between gap-3">
                    <span className="min-w-0 truncate text-sm font-medium text-fg">{taskTitle}</span>
                    <span className="shrink-0 rounded-full bg-surface-hover px-2 py-0.5 text-xs text-fg-muted">
                      {taskCopy(language).resultStatuses[taskRunResultKind(receipt)]}
                    </span>
                  </div>
                  <div className="mt-1 line-clamp-3 text-sm leading-5 text-fg-muted">
                    <MarkdownView
                      content={receipt.status === 'failed' ? taskTextForDisplay(receipt.summary, language) : receipt.summary}
                      compact
                    />
                  </div>
                </Link>
              ))}
            </div>
          </div>
        ) : null}

        {project.milestones.length || project.recentUpdates.length ? (
          <div className="grid min-w-0 gap-4 md:grid-cols-2">
            {project.milestones.length ? (
              <div className="overflow-hidden rounded-xl bg-surface-panel">
                <div className="border-b border-edge-subtle px-5 py-3.5">
                  <h2 className="text-sm font-semibold text-fg">{pm.overview.milestones}</h2>
                </div>
                <div className="divide-y divide-edge-subtle">
                  {project.milestones.map((milestone) => (
                    <div key={milestone.id} className="flex items-center justify-between gap-3 px-5 py-3">
                      <span className="min-w-0 truncate text-sm font-medium text-fg">{milestone.title}</span>
                      <span className="shrink-0 text-xs text-fg-muted">{pm.statuses[milestone.status]}</span>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
            {project.recentUpdates.length ? (
              <div className="overflow-hidden rounded-xl bg-surface-panel">
                <div className="border-b border-edge-subtle px-5 py-3.5">
                  <h2 className="text-sm font-semibold text-fg">{pm.overview.projectUpdates}</h2>
                </div>
                <div className="divide-y divide-edge-subtle">
                  {project.recentUpdates.slice(0, 3).map((update) => (
                    <div key={update.id} className="px-5 py-3">
                      <p className="text-sm leading-5 text-fg">{update.summary}</p>
                      <p className="mt-1 text-xs text-fg-muted">{pm.overview.healthLabels[update.health]}</p>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        <ProjectProgressTab
          projectId={project.id}
          pm={pm}
          onError={onError}
          embedded
          defaultExpanded={focusProgress}
        />
      </div>

      <aside className="grid min-w-0 content-start gap-4 xl:min-h-0 xl:overflow-y-auto xl:pr-1 xl:[scrollbar-gutter:stable]">
        <div className="min-w-0 rounded-xl bg-surface-panel p-4">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-sm font-semibold text-fg">{pm.overview.attention}</h2>
            <Button
              type="button"
              variant="ghost"
              className="h-8 shrink-0 rounded-lg px-2 text-xs"
              aria-expanded={blockerComposerOpen}
              onClick={() => setBlockerComposerOpen((open) => !open)}
            >
              <Plus className={cn('size-3.5 transition-transform', blockerComposerOpen && 'rotate-45')} aria-hidden />
              {pm.overview.addBlocker}
            </Button>
          </div>
          {overviewAttentionItems.length ? (
            <div className="mt-3 grid gap-3">
              {overviewAttentionItems.map((item) => {
                const targetHref = resolveAttentionHref(item.href);
                const content = (
                  <>
                    <div className="flex min-w-0 items-center gap-2">
                      <AlertCircle className="size-4 text-amber-600 dark:text-amber-300" aria-hidden />
                      <span className="min-w-0 truncate text-sm font-medium text-fg">{item.title}</span>
                    </div>
                    <p className="mt-1 line-clamp-2 text-xs leading-5 text-fg-muted">
                      {attentionKindLabel(item.kind)}
                      {item.detail ? ` · ${item.detail}` : item.status ? ` · ${statusLabel(item.status)}` : ''}
                    </p>
                  </>
                );
                return targetHref ? (
                  <Link key={item.id} to={targetHref} onClick={onProjectTabLinkClick(projectTabForHref(targetHref))} className="min-w-0 rounded-md bg-surface-base p-3 hover:bg-surface-hover">
                    {content}
                  </Link>
                ) : (
                  <div key={item.id} className="min-w-0 rounded-md bg-surface-base p-3">
                    {content}
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="mt-2 text-sm text-fg-muted">{pm.overview.noBlockedTasks}</p>
          )}
          {blockerComposerOpen ? (
            <form onSubmit={onSubmitBlocker} className="mt-4 flex gap-2 border-t border-edge-subtle pt-4">
              <input
                className="min-h-9 min-w-0 flex-1 rounded-md border border-edge bg-surface-base px-3 text-sm text-fg outline-none focus:border-accent"
                value={blockerDraft.title}
                onChange={(event) => setBlockerDraft((current) => ({ ...current, title: event.target.value }))}
                placeholder={pm.overview.blockerTitlePlaceholder}
              />
              <Button
                type="submit"
                variant="secondary"
                className="shrink-0 rounded-lg px-3"
                disabled={creatingBlocker || !blockerDraft.title.trim()}
                aria-label={creatingBlocker ? pm.overview.addingBlocker : pm.overview.addBlocker}
                title={creatingBlocker ? pm.overview.addingBlocker : pm.overview.addBlocker}
              >
                <Plus className="size-4" aria-hidden />
              </Button>
            </form>
          ) : null}
        </div>

        <ProjectContextCard projectId={project.id} language={language} />

        <div className="min-w-0 overflow-hidden rounded-xl bg-surface-panel">
          <div className="flex items-center justify-between gap-3 border-b border-edge-subtle px-4 py-3">
            <div className="flex min-w-0 items-center gap-2">
              <Clock className="size-4 shrink-0 text-fg-muted" aria-hidden />
              <h2 className="min-w-0 truncate text-sm font-semibold text-fg">{pm.overview.recentSessions}</h2>
            </div>
            <button type="button" className="shrink-0 text-xs font-medium text-accent-fg hover:underline" onClick={() => onNavigateTab('sessions')}>
              {pm.common.viewAll}
            </button>
          </div>
          <div className="divide-y divide-edge-subtle">
            {overviewSessions.length ? overviewSessions.map((session) => (
              <Link key={session.key} to={`/chat/${encodeURIComponent(session.key)}`} onClick={onProjectTabLinkClick('sessions')} className="block px-4 py-3 hover:bg-surface-hover">
                <div className="flex min-w-0 items-center justify-between gap-3">
                  <span className="min-w-0 truncate text-sm font-medium text-fg">{session.name || session.key}</span>
                  <span className="shrink-0 text-xs text-fg-subtle">{formatDate(session.updatedAt)}</span>
                </div>
                {(session.routing?.agentId || session.agentId) && (session.routing?.agentId || session.agentId) !== project.defaultAgentId ? (
                  <p className="mt-1 truncate text-xs text-fg-muted">{session.routing?.agentId || session.agentId}</p>
                ) : null}
              </Link>
            )) : (
              <div className="px-4 py-6 text-sm text-fg-muted">{pm.overview.noSessions}</div>
            )}
          </div>
        </div>
      </aside>
    </section>
  );
}
