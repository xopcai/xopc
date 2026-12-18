import {
  TaskChangedEventSchema,
  TaskDeletedEventSchema,
  type ProjectOperatingView,
  type ProjectTaskCard,
  type TaskCommand,
  type TaskPhase,
} from '@xopcai/gateway-contract';
import {
  ArrowLeft,
  Columns3,
  File,
  Folder,
  History,
  LayoutDashboard,
  MessageSquarePlus,
  Plus,
  Settings,
  Sparkles,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type MouseEvent,
} from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';

import { Button } from '@/components/ui/button';
import { PageTabs } from '@/components/ui/page-tabs';
import { ResourceUnavailable } from '@/components/ui/resource-unavailable';
import { Skeleton } from '@/components/ui/skeleton';
import { PageContextCaptureButton } from '@/features/chat/context/page-context-capture-button';
import { newChatHrefForProject } from '@/features/chat/session/composer-handoff-params';
import { NewChatLink } from '@/features/chat/session/new-chat-navigation';
import {
  createProjectBlocker,
  fetchProject,
  fetchProjectOperatingView,
  fetchProjectRootFileResource,
  fetchProjectSessions,
  saveProjectDigest,
  updateProject,
  type Project,
  type ProjectRootFileResource,
  type ProjectSession,
  type ProjectStatus,
  type ProjectWithDetails,
} from '@/features/projects/api';
import {
  isProjectTabId,
  projectSettingsDirty,
  type TabId,
} from '@/features/projects/detail/project-detail-shared';
import { ProjectOverviewTab } from '@/features/projects/detail/project-overview-tab';
import { ProjectProgressTab } from '@/features/projects/detail/project-progress-tab';
import { ProjectSessionsTab } from '@/features/projects/detail/project-sessions-tab';
import { ProjectSwitcher } from '@/features/projects/detail/project-switcher';
import {
  mergeProjectSettingsDraft,
  projectSettingsDraft,
  type ProjectSettingsDraft,
} from '@/features/projects/project-settings-draft';
import type { CreateProjectTaskInput, ProjectTaskBoardHandle } from '@/features/projects/task-board/project-task-board';
import type { TaskBoardAction } from '@/features/projects/task-board/task-board-model';
import { fetchGatewayAgents, type GatewayAgentRow } from '@/features/settings/agents-admin-api';
import {
  commandTask,
  createTask,
  ensureTaskConversation,
  fetchTask,
  updateTaskBoardPosition,
  updateTaskDependencies,
} from '@/features/tasks/home-api';
import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { safeInternalReturnPath, withReturnTo } from '@/lib/navigation-return';
import { useAutosave } from '@/lib/use-autosave';
import { useLocaleStore } from '@/stores/locale-store';
import { usePageHeaderStore } from '@/stores/page-header-store';

const AutomationsWorkspace = lazy(() =>
  import('@/features/automations/automations-workspace').then((m) => ({ default: m.AutomationsWorkspace })),
);
const NotesWorkbench = lazy(() =>
  import('@/features/notes/notes-workbench').then((m) => ({ default: m.NotesWorkbench })),
);
const ProjectTaskBoard = lazy(() =>
  import('@/features/projects/task-board/project-task-board').then((m) => ({ default: m.ProjectTaskBoard })),
);
const ProjectSkillsPanel = lazy(() =>
  import('@/features/projects/project-skills-panel').then((m) => ({ default: m.ProjectSkillsPanel })),
);
const ProjectFilesTab = lazy(() =>
  import('@/features/projects/detail/project-files-tab').then((m) => ({ default: m.ProjectFilesTab })),
);
const ProjectSettingsTab = lazy(() =>
  import('@/features/projects/detail/project-settings-tab').then((m) => ({ default: m.ProjectSettingsTab })),
);

function ProjectTabFallback() {
  return (
    <div className="grid gap-3 rounded-xl bg-surface-panel p-5" aria-busy="true">
      <Skeleton className="h-5 w-44" />
      <Skeleton className="h-28 w-full rounded-lg" />
      <Skeleton className="h-28 w-full rounded-lg" />
    </div>
  );
}

export function ProjectDetailPage() {
  const { projectId = '', '*': subPath = '' } = useParams<{ projectId: string; '*': string }>();
  const subSegments = subPath.split('/').filter(Boolean);
  const tabId = subSegments[0];
  const noteId = tabId === 'notes' && subSegments[1] ? subSegments[1] : undefined;
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const language = useLocaleStore((s) => s.language);
  const msg = messages(language);
  const wd = msg.chat.workingDirectory;
  const pm = msg.projectDetailPage;
  const projectsText = msg.projectsPage;
  const setPageHeader = usePageHeaderStore((s) => s.setPageHeader);
  const clearPageHeader = usePageHeaderStore((s) => s.clearPageHeader);
  const [project, setProject] = useState<ProjectWithDetails | null>(null);
  const projectRef = useRef(project);
  useLayoutEffect(() => { projectRef.current = project; }, [project]);
  const [operatingView, setOperatingView] = useState<ProjectOperatingView | null>(null);
  const [sessions, setSessions] = useState<ProjectSession[]>([]);
  const [savingDigest, setSavingDigest] = useState(false);
  const [projectRootFileResource, setProjectRootFileResource] = useState<ProjectRootFileResource | null>(null);
  const [agents, setAgents] = useState<GatewayAgentRow[]>([]);
  const [selectedAgentId, setSelectedAgentId] = useState('');
  const [loading, setLoading] = useState(true);
  const [creatingBlocker, setCreatingBlocker] = useState(false);
  const [blockerComposerOpen, setBlockerComposerOpen] = useState(false);
  const [taskActionBusyId, setTaskActionBusyId] = useState<string | null>(null);
  const taskBoardRef = useRef<ProjectTaskBoardHandle>(null);
  const taskCreatePendingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [blockerDraft, setBlockerDraft] = useState({ title: '', reason: '' });
  const [draft, setDraft] = useState<ProjectSettingsDraft>({
    name: '',
    description: '',
    status: 'active' as ProjectStatus,
    defaultAgentId: '',
    workspaceRoot: '',
    brief: '',
    instructions: '',
  });
  const draftRef = useRef(draft);
  const defaultTab: TabId = 'overview';
  const tab: TabId = noteId ? 'notes' : isProjectTabId(tabId) ? tabId : defaultTab;
  const backPath = useMemo(
    () => safeInternalReturnPath(searchParams.get('returnTo'), '/projects', ['/chat', '/assistant', '/tasks', '/notes', '/space']),
    [searchParams],
  );

  const projectTabHref = useCallback((nextTab: TabId) => {
    if (!projectId) return '/projects';
    const path = `/projects/${encodeURIComponent(projectId)}/${nextTab}`;
    return backPath === '/projects' ? path : withReturnTo(path, backPath);
  }, [backPath, projectId]);

  const navigateProjectTab = useCallback((nextTab: TabId) => {
    if (!projectId) return;
    navigate(projectTabHref(nextTab));
  }, [navigate, projectId, projectTabHref]);

  const setTaskBoardHandle = useCallback((handle: ProjectTaskBoardHandle | null) => {
    taskBoardRef.current = handle;
    if (handle && taskCreatePendingRef.current) {
      taskCreatePendingRef.current = false;
      handle.openCreate();
    }
  }, []);

  const openTaskCreate = useCallback(() => {
    if (tab === 'tasks' && taskBoardRef.current) {
      taskBoardRef.current.openCreate();
      return;
    }
    taskCreatePendingRef.current = true;
    navigateProjectTab('tasks');
  }, [navigateProjectTab, tab]);

  useEffect(() => {
    if (tab !== 'tasks' || !taskCreatePendingRef.current || !taskBoardRef.current) return;
    taskCreatePendingRef.current = false;
    taskBoardRef.current.openCreate();
  }, [tab]);

  const replaceProjectHistoryTab = useCallback((nextTab: TabId) => {
    if (!projectId) return;
    navigate(projectTabHref(nextTab), { replace: true });
  }, [navigate, projectId, projectTabHref]);

  const onProjectTabLinkClick = useCallback((nextTab: TabId) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.altKey || event.ctrlKey || event.shiftKey) return;
    replaceProjectHistoryTab(nextTab);
  }, [replaceProjectHistoryTab]);

  const projectTabForHref = useCallback((href: string): TabId => {
    if (href.startsWith('/chat/')) return 'sessions';
    if (href.startsWith('/notes')) return 'notes';
    return tab;
  }, [tab]);

  useEffect(() => {
    if (!projectId || !tabId || isProjectTabId(tabId)) return;
    navigate(projectTabHref(defaultTab), { replace: true });
  }, [defaultTab, navigate, projectId, projectTabHref, tabId]);

  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    void Promise.all([
      fetchProject(projectId),
      fetchProjectOperatingView(projectId),
      fetchProjectSessions(projectId),
      fetchGatewayAgents().catch(() => null),
      fetchProjectRootFileResource(projectId).catch(() => null),
    ])
      .then(([projectResult, operatingViewResult, sessionResult, agentPayload, rootFileResource]) => {
        if (cancelled) return;
        setProject(projectResult);
        setOperatingView(operatingViewResult);
        setSessions(sessionResult);
        setProjectRootFileResource(rootFileResource);
        setAgents(agentPayload?.agents ?? []);
        setSelectedAgentId(projectResult.defaultAgentId ?? '');
        const loadedDraft = projectSettingsDraft(projectResult);
        draftRef.current = loadedDraft;
        setDraft(loadedDraft);
      })
      .catch((err) => {
        if (!cancelled) {
          setProjectRootFileResource(null);
          setError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const refreshOperatingView = useCallback(async () => {
    if (!projectId) return;
    setOperatingView(await fetchProjectOperatingView(projectId));
  }, [projectId]);

  useEffect(() => {
    if (loading) return;
    let active = true;
    let sequence = 0;
    const refresh = (event: Event) => {
      const id = (event as CustomEvent<{ id?: string }>).detail?.id;
      if (!projectId || (id && id !== projectId)) return;
      const request = ++sequence;
      void Promise.all([fetchProject(projectId), fetchProjectOperatingView(projectId)])
        .then(([next, view]) => {
          if (!active || sequence !== request) return;
          const previous = projectRef.current;
          if (previous?.id === next.id && previous.version > next.version) return;
          if (previous?.id === next.id) {
            const merged = mergeProjectSettingsDraft(draftRef.current, previous, next);
            draftRef.current = merged;
            setDraft(merged);
          }
          projectRef.current = next;
          setProject(next);
          setOperatingView(view);
        })
        .catch((err: unknown) => {
          if (!active || sequence !== request) return;
          if (err instanceof Error && 'status' in err && err.status === 404) {
            setProject(null);
            setOperatingView(null);
            setError(err.message);
          }
        });
    };
    window.addEventListener('project-resource-changed', refresh);
    refresh(new Event('project-resource-changed'));
    return () => {
      active = false;
      window.removeEventListener('project-resource-changed', refresh);
    };
  }, [projectId, loading]);

  useEffect(() => {
    let refreshTimer: number | undefined;
    const refreshForTask = (event: Event) => {
      const parsed = TaskChangedEventSchema.safeParse((event as CustomEvent<unknown>).detail);
      if (!parsed.success || parsed.data.projectId !== projectId) return;
      window.clearTimeout(refreshTimer);
      refreshTimer = window.setTimeout(() => void refreshOperatingView(), 120);
    };
    const refreshForDeletedTask = (event: Event) => {
      const parsed = TaskDeletedEventSchema.safeParse((event as CustomEvent<unknown>).detail);
      if (!parsed.success || parsed.data.projectId !== projectId) return;
      window.clearTimeout(refreshTimer);
      refreshTimer = window.setTimeout(() => void refreshOperatingView(), 120);
    };
    window.addEventListener('task-changed-v2', refreshForTask);
    window.addEventListener('task-deleted-v1', refreshForDeletedTask);
    return () => {
      window.clearTimeout(refreshTimer);
      window.removeEventListener('task-changed-v2', refreshForTask);
      window.removeEventListener('task-deleted-v1', refreshForDeletedTask);
    };
  }, [projectId, refreshOperatingView]);

  const performProjectTaskAction = useCallback(async (
    task: ProjectTaskCard,
    action: TaskBoardAction,
  ) => {
    setTaskActionBusyId(task.id);
    setError(null);
    try {
      const detail = await fetchTask(task.id);
      const signoffTarget = detail.acceptanceTarget?.canSignOff ? detail.acceptanceTarget.id : undefined;
      const command: TaskCommand = action.startsWith('move_')
        ? { type: 'move', phase: action.slice('move_'.length) as TaskPhase }
        : action.startsWith('reopen_')
          ? { type: 'reopen', phase: action.slice('reopen_'.length) as 'backlog' | 'ready' | 'active' | 'review' }
          : action === 'ready'
            ? { type: 'mark_ready' }
            : action === 'run'
              ? {
                  type: 'start',
                  executor: {
                    kind: 'agent',
                    agentId: detail.task.delegateAgentId
                      ?? (await ensureTaskConversation(task.id)).agentId,
                  },
                }
              : action === 'pause'
                ? { type: 'add_wait', wait: { kind: 'paused', reason: 'Paused by user', condition: {} } }
                : action === 'review'
                  ? { type: 'request_review' }
                  : action === 'complete'
                    ? signoffTarget ? { type: 'signoff', resultId: signoffTarget } : { type: 'close', resolution: 'done' }
                    : action === 'reopen'
                      ? { type: 'reopen', phase: 'ready' }
                      : { type: 'resolve_wait', waitId: detail.waits[0]?.id ?? '' };
      if (command.type === 'resolve_wait' && !command.waitId) throw new Error('No active wait to resolve');
      await commandTask(task.id, command, detail.task.version, undefined, 'board');
      await refreshOperatingView();
      return true;
    } catch (err) {
      await refreshOperatingView().catch(() => undefined);
      setError(err instanceof Error ? err.message : pm.board.actionFailed);
      return false;
    } finally {
      setTaskActionBusyId(null);
    }
  }, [pm.board.actionFailed, refreshOperatingView]);

  const createProjectTask = useCallback(async (input: CreateProjectTaskInput) => {
    if (!projectId) return;
    setError(null);
    await createTask({
      idempotencyKey: input.requestId,
      title: input.objective,
      projectId,
      priority: input.priority,
      dueAt: input.dueAt,
      locale: language,
      contract: {
        objective: input.objective,
        expectedOutputs: [],
        acceptanceCriteria: [],
        constraints: [],
        approvalRequired: [],
        assumptions: [],
        risks: [],
        acceptancePolicy: 'verified_auto',
        outputDestinations: [],
      },
      dependencies: input.dependsOnTaskIds,
      context: input.attachments.map((attachment, index) => ({
        targetKind: 'file' as const,
        targetId: attachment.uri ?? attachment.name ?? `attachment-${index + 1}`,
        role: 'input' as const,
        title: attachment.name,
        pinned: true,
        retrievalPolicy: {},
        metadata: {
          mimeType: attachment.mimeType,
          size: attachment.size,
          data: attachment.data,
        },
      })),
      authorityGrants: [],
      activation: { mode: 'capture', phase: 'backlog' },
    });
    await refreshOperatingView();
  }, [language, projectId, refreshOperatingView]);

  const reorderProjectTask = useCallback(async (taskId: string, beforeTaskId: string | null): Promise<boolean> => {
    setTaskActionBusyId(taskId);
    setError(null);
    try {
      const detail = await fetchTask(taskId);
      await updateTaskBoardPosition(taskId, beforeTaskId, detail.task.version);
      await refreshOperatingView();
      return true;
    } catch (err) {
      await refreshOperatingView().catch(() => undefined);
      setError(err instanceof Error ? err.message : pm.board.actionFailed);
      return false;
    } finally {
      setTaskActionBusyId(null);
    }
  }, [pm.board.actionFailed, refreshOperatingView]);

  const undoProjectTaskMove = useCallback(async (
    taskId: string,
    phase: TaskPhase,
    beforeTaskId: string | null,
    resolution?: ProjectTaskCard['resolution'],
  ): Promise<boolean> => {
    setTaskActionBusyId(taskId);
    setError(null);
    try {
      let detail = await fetchTask(taskId);
      if (detail.task.phase !== phase) {
        detail = await commandTask(taskId, { type: 'move', phase, ...(phase === 'closed' && resolution ? { resolution } : {}) }, detail.task.version, undefined, 'undo');
      }
      await updateTaskBoardPosition(taskId, beforeTaskId, detail.task.version);
      await refreshOperatingView();
      return true;
    } catch (err) {
      await refreshOperatingView().catch(() => undefined);
      setError(err instanceof Error ? err.message : pm.board.actionFailed);
      return false;
    } finally {
      setTaskActionBusyId(null);
    }
  }, [pm.board.actionFailed, refreshOperatingView]);

  const updateProjectTaskDependencies = useCallback(async (
    taskId: string,
    dependencyTaskIds: string[],
  ) => {
    setTaskActionBusyId(taskId);
    setError(null);
    try {
      const detail = await fetchTask(taskId);
      await updateTaskDependencies(taskId, dependencyTaskIds, detail.task.version);
      await refreshOperatingView();
    } catch (err) {
      await refreshOperatingView().catch(() => undefined);
      setError(err instanceof Error ? err.message : pm.board.actionFailed);
    } finally {
      setTaskActionBusyId(null);
    }
  }, [pm.board.actionFailed, refreshOperatingView]);

  const refreshProjectState = useCallback(async () => {
    if (!project) return;
    const [nextProject, nextOperatingView] = await Promise.all([
      fetchProject(project.id),
      fetchProjectOperatingView(project.id),
    ]);
    setOperatingView(nextOperatingView);
    setProject(nextProject);
  }, [project]);

  const submitBlocker = useCallback(async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!project || !blockerDraft.title.trim()) return;
    setCreatingBlocker(true);
    setError(null);
    try {
      await createProjectBlocker(project.id, {
        title: blockerDraft.title.trim(),
        reason: blockerDraft.reason.trim() || undefined,
      });
      setBlockerDraft({ title: '', reason: '' });
      setBlockerComposerOpen(false);
      await refreshProjectState();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreatingBlocker(false);
    }
  }, [blockerDraft.reason, blockerDraft.title, project, refreshProjectState]);

  const applyProjectUpdate = useCallback((updated: Project) => {
    setProject((current) => current ? { ...current, ...updated } : null);
    setSelectedAgentId(updated.defaultAgentId ?? '');
    void fetchProjectRootFileResource(updated.id)
      .then(setProjectRootFileResource)
      .catch(() => setProjectRootFileResource(null));
    window.dispatchEvent(new CustomEvent('project-updated', { detail: { id: updated.id } }));
  }, []);

  async function submitProjectSave(snapshot: ProjectSettingsDraft = draftRef.current) {
    if (!project || !projectSettingsDirty(snapshot, project)) return;
    setError(null);
    try {
      const updated = await updateProject(project.id, {
        name: snapshot.name.trim(),
        status: snapshot.status,
        description: snapshot.description,
        defaultAgentId: snapshot.defaultAgentId,
        brief: snapshot.brief,
        instructions: snapshot.instructions,
      }, project.version);
      applyProjectUpdate(updated);
      const currentDraft = draftRef.current;
      const normalizedDraft: ProjectSettingsDraft = {
        ...currentDraft,
        name: currentDraft.name === snapshot.name ? updated.name : currentDraft.name,
        description: currentDraft.description === snapshot.description ? (updated.description ?? '') : currentDraft.description,
        status: currentDraft.status === snapshot.status ? updated.status : currentDraft.status,
        defaultAgentId: currentDraft.defaultAgentId === snapshot.defaultAgentId ? (updated.defaultAgentId ?? '') : currentDraft.defaultAgentId,
        brief: currentDraft.brief === snapshot.brief ? (updated.brief ?? '') : currentDraft.brief,
        instructions: currentDraft.instructions === snapshot.instructions ? (updated.instructions ?? '') : currentDraft.instructions,
      };
      draftRef.current = normalizedDraft;
      setDraft(normalizedDraft);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

  const projectConfigDirty = Boolean(project && projectSettingsDirty(draft, project));
  const projectAutosave = useAutosave({
    value: project ? draft : null,
    dirty: projectConfigDirty,
    onSave: submitProjectSave,
    validate: (snapshot) => snapshot.name.trim() ? null : pm.settings.nameRequired,
  });

  const updateProjectDraft = useCallback((patch: Partial<ProjectSettingsDraft>, saveImmediately = false) => {
    const next = { ...draftRef.current, ...patch };
    draftRef.current = next;
    setDraft(next);
    if (saveImmediately) projectAutosave.saveNow(next);
  }, [projectAutosave]);

  const refreshAgents = useCallback(async () => {
    const agentPayload = await fetchGatewayAgents().catch(() => null);
    if (agentPayload) setAgents(agentPayload.agents);
  }, []);

  const headerStart = useMemo(
    () => (
      <Link
        to={backPath}
        className="inline-flex size-8 items-center justify-center rounded-lg text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        aria-label={backPath === '/projects' ? pm.backToProjects : msg.sidebar.back}
        title={backPath === '/projects' ? pm.backToProjects : msg.sidebar.back}
      >
        <ArrowLeft className="size-4" aria-hidden />
      </Link>
    ),
    [backPath, msg.sidebar.back, pm.backToProjects],
  );

  const headerEnd = useMemo(
    () => project ? (
      <>
        <Link to={`/space?projectId=${encodeURIComponent(project.id)}`} className="hidden h-9 items-center rounded-lg px-2.5 text-sm text-fg-muted hover:bg-surface-hover md:inline-flex">
          {language === 'zh' ? '成果' : 'Results'}
        </Link>
        <PageContextCaptureButton
          resource={{ kind: 'project', id: project.id, revision: String(project.version) }}
          disabled={projectAutosave.status === 'saving' || projectSettingsDirty(draft, project)}
        />
        <Button variant="secondary" className="h-9 rounded-lg px-2.5 sm:px-3" onClick={openTaskCreate} aria-label={pm.board.create} title={pm.board.create}>
          <Plus className="size-4" aria-hidden />
          <span className="hidden sm:inline">{pm.board.create}</span>
        </Button>
        <Button asChild variant="primary" className="h-9 rounded-lg px-2.5 sm:px-3">
          <NewChatLink to={newChatHrefForProject(project.id)} state={{ forceNewChat: true, agentId: project.defaultAgentId }} onClick={onProjectTabLinkClick('sessions')} aria-label={pm.common.newChat} title={pm.common.newChat}>
            <MessageSquarePlus className="size-4" aria-hidden />
            <span className="hidden sm:inline">{pm.common.newChat}</span>
          </NewChatLink>
        </Button>
      </>
    ) : null,
    [draft, language, onProjectTabLinkClick, openTaskCreate, pm.board.create, pm.common.newChat, project, projectAutosave.status],
  );

  useEffect(() => () => clearPageHeader(), [clearPageHeader]);

  useLayoutEffect(() => {
    setPageHeader({
      startExtra: headerStart,
      main: project ? (
        <ProjectSwitcher currentProject={project} pm={pm} projectsText={projectsText} wd={wd} />
      ) : (
        <div className="min-w-0">
          <h1 className="truncate text-base font-semibold tracking-tight text-fg">{pm.fallbackTitle}</h1>
          <p className="truncate text-xs text-fg-muted">{pm.fallbackContext}</p>
        </div>
      ),
      end: headerEnd,
    });
  }, [headerEnd, headerStart, pm, project, projectsText, setPageHeader, wd]);

  async function saveDigest() {
    if (!project || savingDigest) return;
    setSavingDigest(true);
    setError(null);
    try {
      await saveProjectDigest(project.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingDigest(false);
    }
  }

  if (loading) {
    return (
      <main className="w-full flex-1 space-y-4 p-3 sm:px-5 sm:py-4 xl:px-6" aria-busy="true">
        <Skeleton className="h-10 w-full max-w-xl rounded-lg" />
        <ProjectTabFallback />
      </main>
    );
  }

  if (!project) {
    return (
      <main className="w-full flex-1 p-3 sm:px-5 sm:py-4 xl:px-6">
        <Link to={backPath} className="inline-flex items-center gap-2 text-sm text-accent-fg hover:underline">
          <ArrowLeft className="size-4" aria-hidden />
          {backPath === '/projects' ? pm.backToProjects : msg.sidebar.back}
        </Link>
        <div className="mt-6">
          <ResourceUnavailable kind="project" missing={!error || /not found|404/i.test(error)} backTo="/projects" />
        </div>
      </main>
    );
  }

  const primaryTabItems: Array<{ id: Exclude<TabId, 'settings'>; icon: LucideIcon; label: string }> = [
    { id: 'overview', icon: LayoutDashboard, label: pm.tabs.overview },
    { id: 'tasks', icon: Columns3, label: pm.tabs.tasks },
    { id: 'automations', icon: Zap, label: pm.tabs.automations },
    { id: 'files', icon: Folder, label: pm.tabs.files },
    { id: 'notes', icon: File, label: pm.tabs.notes },
    { id: 'skills', icon: Sparkles, label: pm.tabs.skills },
    { id: 'sessions', icon: MessageSquarePlus, label: pm.tabs.sessions },
    { id: 'progress', icon: History, label: pm.tabs.progress },
  ];

  return (
    <main className="flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden p-3 sm:px-5 sm:py-4 xl:px-6">
      <div className="flex shrink-0 items-start justify-between gap-3">
        <PageTabs
          items={[...primaryTabItems, {
            id: 'settings',
            icon: Settings,
            label: pm.tabs.settings,
            suffix: projectConfigDirty ? <span className="size-1.5 rounded-full bg-amber-500" aria-label={pm.settings.unsavedChanges} /> : undefined,
          }]}
          activeTab={tab}
          onChange={navigateProjectTab}
          ariaLabel={pm.navAria}
          tabIdPrefix="project-primary-tab"
          className="min-w-0 flex-1"
        />
      </div>

      {error ? <p className="mt-3 shrink-0 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-700 dark:text-red-300">{error}</p> : null}

      <div
        className={cn(
          'mt-3 min-h-0 flex-1',
          tab === 'overview'
            ? 'overflow-y-auto pr-1 [scrollbar-gutter:stable] xl:overflow-hidden xl:pr-0'
            : tab === 'tasks' || tab === 'automations'
              ? 'overflow-hidden'
              : 'overflow-y-auto pr-1 [scrollbar-gutter:stable]',
        )}
      >
        {tab === 'overview' ? (
          <ProjectOverviewTab
            project={project}
            operatingView={operatingView}
            sessions={sessions}
            pm={pm}
            language={language}
            savingDigest={savingDigest}
            blockerComposerOpen={blockerComposerOpen}
            creatingBlocker={creatingBlocker}
            blockerDraft={blockerDraft}
            setBlockerComposerOpen={setBlockerComposerOpen}
            setBlockerDraft={setBlockerDraft}
            onSaveDigest={() => void saveDigest()}
            onSubmitBlocker={submitBlocker}
            onNavigateTab={navigateProjectTab}
            onProjectTabLinkClick={onProjectTabLinkClick}
            projectTabHref={projectTabHref}
            projectTabForHref={projectTabForHref}
          />
        ) : null}

        {tab === 'tasks' ? (
          <Suspense fallback={<ProjectTabFallback />}>
            <ProjectTaskBoard
              ref={setTaskBoardHandle}
              tasks={operatingView?.tasks ?? []}
              dependencyEdges={operatingView?.dependencyEdges ?? []}
              returnTo={projectTabHref('tasks')}
              copy={pm.board}
              onAction={performProjectTaskAction}
              onReorder={reorderProjectTask}
              onUndoMove={undoProjectTaskMove}
              onDependenciesChange={updateProjectTaskDependencies}
              onCreate={createProjectTask}
              actionBusyId={taskActionBusyId}
            />
          </Suspense>
        ) : null}

        {tab === 'automations' ? (
          <section
            id="project-panel-automations"
            role="tabpanel"
            aria-labelledby="project-primary-tab-automations"
            className="flex h-full min-h-0 flex-col overflow-hidden"
          >
            <Suspense fallback={<ProjectTabFallback />}>
              <AutomationsWorkspace
                projectId={project.id}
                embedded
                title={pm.automations.title}
                subtitle={pm.automations.hint}
              />
            </Suspense>
          </section>
        ) : null}

        {tab === 'notes' ? (
          <section id="project-panel-notes" role="tabpanel" aria-labelledby="project-primary-tab-notes" className="flex h-full min-h-[28rem] overflow-hidden rounded-lg bg-surface-panel shadow-surface">
            <Suspense fallback={<ProjectTabFallback />}>
              <NotesWorkbench
                selectedNoteId={noteId}
                basePath={`/projects/${encodeURIComponent(project.id)}/notes`}
                showLibrary={false}
                allowMediaCapture={false}
                projectId={project.id}
                listTitle={pm.notes.title}
                listDescription={pm.notes.hint}
                emptyText={pm.notes.emptyTitle}
                emptyDescription={pm.notes.emptyDescription}
                listWidthStorageKey={`xopc.projectNotes.listWidth.${project.id}`}
              />
            </Suspense>
          </section>
        ) : null}

        {tab === 'skills' ? (
          <Suspense fallback={<ProjectTabFallback />}>
            <ProjectSkillsPanel projectId={project.id} copy={pm.skills} />
          </Suspense>
        ) : null}

        {tab === 'files' ? (
          <Suspense fallback={<ProjectTabFallback />}>
            <ProjectFilesTab
              project={project}
              projectRootFileResource={projectRootFileResource}
              selectedAgentId={selectedAgentId}
              msg={msg}
              pm={pm}
              onNavigateTab={navigateProjectTab}
            />
          </Suspense>
        ) : null}

        {tab === 'sessions' ? (
          <ProjectSessionsTab
            sessions={sessions}
            pm={pm}
            onProjectTabLinkClick={onProjectTabLinkClick}
          />
        ) : null}

        {tab === 'progress' ? (
          <ProjectProgressTab
            projectId={project.id}
            pm={pm}
            onError={setError}
          />
        ) : null}

        {tab === 'settings' ? (
          <Suspense fallback={<ProjectTabFallback />}>
            <ProjectSettingsTab
              project={project}
              draft={draft}
              agents={agents}
              projectRootFileResource={projectRootFileResource}
              autosaveStatus={projectAutosave.status}
              autosaveError={projectAutosave.error}
              onBlurCapture={projectAutosave.onBlurCapture}
              onFlushSave={projectAutosave.flush}
              onUpdateDraft={updateProjectDraft}
              onProjectUpdated={applyProjectUpdate}
              onAgentsChanged={() => void refreshAgents()}
              onError={setError}
              msg={msg}
              pm={pm}
              wd={wd}
            />
          </Suspense>
        ) : null}
      </div>
    </main>
  );
}
