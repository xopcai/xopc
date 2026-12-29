import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { productReferenceDeepLink } from '@xopcai/gateway-contract';
import {
  AppWindow,
  Archive,
  ArchiveRestore,
  Check,
  ChevronRight,
  ClipboardCopy,
  Clock,
  Copy,
  CornerUpLeft,
  ExternalLink,
  FileText,
  FolderInput,
  FolderMinus,
  FolderOpen,
  GitFork,
  Link2,
  LoaderCircle,
  Mail,
  MailOpen,
  MonitorUp,
  Pencil,
  Pin,
  PinOff,
  Search,
  Share2,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { showComposerNotification } from '@/features/chat/composer/composer-notifications';
import {
  fetchProjectRootFileResource,
  fetchProjects,
  type Project,
} from '@/features/projects/api';
import {
  exportSessionMarkdown,
  forkSession,
  getSessionDetail,
  handoffSessionBackToAssistant,
  markSessionRead,
  markSessionUnread,
  patchSessionProject,
} from '@/features/sessions/session-api';
import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { copyTextToClipboard } from '@/lib/copy-to-clipboard';
import { isElectron } from '@/lib/electron-env';
import { useLocaleStore } from '@/stores/locale-store';

export const SESSION_MENU_CONTENT_CLASS =
  'workspace-menu z-[125] min-w-56 rounded-xl border border-edge bg-surface-overlay p-1.5 text-sm shadow-popover outline-none';

export const SESSION_MENU_SUBCONTENT_CLASS =
  'workspace-menu z-[126] min-w-52 max-h-80 overflow-y-auto rounded-xl border border-edge bg-surface-overlay p-1.5 text-sm shadow-popover outline-none';

export const SESSION_MENU_ITEM_CLASS =
  'flex cursor-default select-none items-center gap-2.5 rounded-lg px-2.5 py-2 text-fg outline-none data-[highlighted]:bg-surface-hover data-[state=open]:bg-surface-hover data-[disabled]:pointer-events-none data-[disabled]:opacity-40';

export const SESSION_MENU_DESTRUCTIVE_ITEM_CLASS =
  'flex cursor-default select-none items-center gap-2.5 rounded-lg px-2.5 py-2 text-red-600 outline-none data-[highlighted]:bg-surface-hover data-[disabled]:pointer-events-none data-[disabled]:opacity-40 dark:text-red-400';

export const SESSION_MENU_SEPARATOR_CLASS = 'my-1 h-px bg-edge-subtle';

const SUBMENU_PROJECT_LIMIT = 20;

type DetectedApp = { name: string; path: string };

export type SessionMenuSurface = 'sidebar' | 'header';

export interface SessionMenuItemsProps {
  surface: SessionMenuSurface;
  conversationId: string;
  title?: string;
  pinned?: boolean;
  pinBusy?: boolean;
  archived?: boolean;
  isActive?: boolean;
  isUnread?: boolean;
  projectId?: string | null;
  hasMessages: boolean;
  agentRunActive?: boolean;
  canEdit?: boolean;
  canMoveToProject?: boolean;
  canMarkUnread?: boolean;
  canHandoffBackToAssistant?: boolean;
  canFork?: boolean;
  canArchive?: boolean;
  canUnarchive?: boolean;
  canDelete?: boolean;
  /** Defer opening a modal/focus-taking action until after Radix closes the menu. */
  scheduleAfterClose?: (action: () => void) => void;
  onRequestRename?: () => void;
  onTogglePin?: () => void;
  onRequestShare?: () => void;
  onFindOpen?: () => void;
  onOpenSchedule?: () => void;
  onRequestMoreProjects?: () => void;
  onProjectMoved?: (projectId: string | null, project?: Project | null) => void;
  onRequestArchive?: () => void;
  onRequestUnarchive?: () => void;
  onRequestDelete?: () => void;
}

export function SessionMenuItems({
  surface,
  conversationId,
  title,
  pinned,
  pinBusy = false,
  isActive = false,
  isUnread = false,
  projectId = null,
  hasMessages,
  agentRunActive = false,
  canEdit = false,
  canMoveToProject = false,
  canMarkUnread = false,
  canHandoffBackToAssistant = false,
  canFork = false,
  canArchive = false,
  canUnarchive = false,
  canDelete = false,
  scheduleAfterClose,
  onRequestRename,
  onTogglePin,
  onRequestShare,
  onFindOpen,
  onOpenSchedule,
  onRequestMoreProjects,
  onProjectMoved,
  onRequestArchive,
  onRequestUnarchive,
  onRequestDelete,
}: SessionMenuItemsProps) {
  const language = useLocaleStore((state) => state.language);
  const navigate = useNavigate();
  const m = messages(language);
  const sb = m.sidebar;
  const sess = m.sessions;
  const clipboard = m.clipboard;
  const electron = isElectron();
  const electronShell = electron ? window.electronAPI?.shell : undefined;
  const electronSessionWindow = electron ? window.electronAPI?.sessionWindow : undefined;

  const [projectsOpen, setProjectsOpen] = useState(false);
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [projectsTotal, setProjectsTotal] = useState(0);
  const [movingProject, setMovingProject] = useState(false);
  const [copyingMarkdown, setCopyingMarkdown] = useState(false);
  const [unreadBusy, setUnreadBusy] = useState(false);
  const [forking, setForking] = useState(false);
  const [handingOffBack, setHandingOffBack] = useState(false);

  const [openInOpen, setOpenInOpen] = useState(false);
  const [workspaceResourceId, setWorkspaceResourceId] = useState<string | null>(null);
  const [openWithApps, setOpenWithApps] = useState<DetectedApp[] | null>(null);
  const [openWithLoading, setOpenWithLoading] = useState(false);

  const runAfterClose = useCallback(
    (action?: () => void) => {
      if (!action) return;
      if (scheduleAfterClose) {
        scheduleAfterClose(action);
      } else {
        action();
      }
    },
    [scheduleAfterClose],
  );

  useEffect(() => {
    if (!projectsOpen || projects !== null) return;
    let cancelled = false;
    void fetchProjects({ status: 'active', sortBy: 'updatedAt', sortOrder: 'desc', limit: SUBMENU_PROJECT_LIMIT })
      .then((res) => {
        if (cancelled) return;
        setProjects(res.items);
        setProjectsTotal(res.total);
      })
      .catch(() => {
        if (cancelled) return;
        setProjects([]);
        setProjectsTotal(0);
      });
    return () => {
      cancelled = true;
    };
  }, [projects, projectsOpen]);

  useEffect(() => {
    if (!openInOpen || !electron || !projectId || openWithApps !== null || openWithLoading) return;
    let cancelled = false;
    setOpenWithLoading(true);
    void fetchProjectRootFileResource(projectId)
      .then(async (root) => {
        if (cancelled) return;
        const fileId = root.fileId?.trim() || null;
        setWorkspaceResourceId(fileId);
        if (!fileId || !electronShell?.getOpenWithAppsForFileResource) {
          setOpenWithApps([]);
          return;
        }
        const detected = await electronShell.getOpenWithAppsForFileResource(fileId);
        if (cancelled) return;
        const seen = new Set<string>();
        const merged: DetectedApp[] = [];
        for (const app of [...detected.recommended, ...detected.recent]) {
          if (seen.has(app.path)) continue;
          seen.add(app.path);
          merged.push({ name: app.name, path: app.path });
        }
        setOpenWithApps(merged);
      })
      .catch(() => {
        if (cancelled) return;
        setWorkspaceResourceId(null);
        setOpenWithApps([]);
      })
      .finally(() => {
        if (!cancelled) setOpenWithLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [electron, electronShell, openInOpen, openWithApps, openWithLoading, projectId]);

  const handleCopyDeepLink = useCallback(async () => {
    const deepLink = productReferenceDeepLink({ kind: 'session', id: conversationId });
    const ok = await copyTextToClipboard(deepLink);
    showComposerNotification(
      ok ? 'success' : 'warning',
      ok ? sb.taskDeepLinkCopied : clipboard.copyFailed,
      undefined,
      { duration: ok ? 2000 : 4000 },
    );
  }, [clipboard.copyFailed, conversationId, sb.taskDeepLinkCopied]);

  const handleCopyChatId = useCallback(async () => {
    const ok = await copyTextToClipboard(conversationId);
    showComposerNotification(
      ok ? 'success' : 'warning',
      ok ? sb.taskChatIdCopied : clipboard.copyFailed,
      undefined,
      { duration: ok ? 2000 : 4000 },
    );
  }, [clipboard.copyFailed, conversationId, sb.taskChatIdCopied]);

  const handleCopyMarkdown = useCallback(async () => {
    if (copyingMarkdown) return;
    setCopyingMarkdown(true);
    try {
      const markdown = await exportSessionMarkdown(conversationId);
      const ok = await copyTextToClipboard(markdown);
      showComposerNotification(
        ok ? 'success' : 'warning',
        ok ? sb.taskMarkdownCopied : clipboard.copyFailed,
        undefined,
        { duration: ok ? 2000 : 4000 },
      );
    } catch {
      showComposerNotification('warning', sb.taskMarkdownCopyFailed, undefined, { duration: 4000 });
    } finally {
      setCopyingMarkdown(false);
    }
  }, [clipboard.copyFailed, conversationId, copyingMarkdown, sb.taskMarkdownCopied, sb.taskMarkdownCopyFailed]);

  const handleCopyWorkspacePath = useCallback(async () => {
    if (!projectId || !electronShell?.copyFileResourcePath) return;
    try {
      const fileId = workspaceResourceId ?? (await fetchProjectRootFileResource(projectId)).fileId;
      if (!fileId) {
        showComposerNotification('warning', m.workspace.copyPathFailed, undefined, { duration: 4000 });
        return;
      }
      const result = await electronShell.copyFileResourcePath(fileId);
      showComposerNotification(
        result.ok ? 'success' : 'warning',
        result.ok ? m.workspace.pathCopied : (result.error || m.workspace.copyPathFailed),
        undefined,
        { duration: result.ok ? 2500 : 4000 },
      );
    } catch {
      showComposerNotification('warning', m.workspace.copyPathFailed, undefined, { duration: 4000 });
    }
  }, [electronShell, m.workspace.copyPathFailed, m.workspace.pathCopied, projectId, workspaceResourceId]);

  const handleToggleUnread = useCallback(async () => {
    if (unreadBusy) return;
    setUnreadBusy(true);
    try {
      if (isUnread) {
        const detail = await getSessionDetail(conversationId, { limit: 0 });
        const transcriptId = detail.transcriptId?.trim();
        if (!transcriptId) throw new Error('Missing transcriptId');
        await markSessionRead(conversationId, transcriptId, detail.messageCount ?? 0);
        showComposerNotification('success', sb.taskMarkedRead, undefined, { duration: 2000 });
      } else {
        await markSessionUnread(conversationId);
        if (isActive || surface === 'header') {
          navigate('/chat/new?projectScope=none', { state: { forceNewChat: true } });
        }
        showComposerNotification('success', sb.taskMarkedUnread, undefined, { duration: 2000 });
      }
    } catch {
      showComposerNotification('warning', sb.taskMarkUnreadFailed, undefined, { duration: 3500 });
    } finally {
      setUnreadBusy(false);
    }
  }, [
    conversationId,
    isActive,
    isUnread,
    navigate,
    sb.taskMarkUnreadFailed,
    sb.taskMarkedRead,
    sb.taskMarkedUnread,
    surface,
    unreadBusy,
  ]);

  const handleMoveToProject = useCallback(
    async (targetProject: Project | null) => {
      if (movingProject) return;
      const nextProjectId = targetProject?.id ?? null;
      if (nextProjectId === (projectId ?? null)) return;
      setMovingProject(true);
      try {
        await patchSessionProject(conversationId, nextProjectId, targetProject);
        onProjectMoved?.(nextProjectId, targetProject);
        showComposerNotification(
          'success',
          targetProject
            ? sb.taskMoveToProjectSuccess.replace('{{project}}', targetProject.name)
            : sb.taskMoveOutOfProjectSuccess,
          undefined,
          { duration: 2500 },
        );
      } catch (err) {
        const message = err instanceof Error && err.message ? err.message : sb.taskMoveToProjectFailed;
        showComposerNotification('warning', message, undefined, { duration: 4000 });
      } finally {
        setMovingProject(false);
      }
    },
    [
      conversationId,
      movingProject,
      onProjectMoved,
      projectId,
      sb.taskMoveOutOfProjectSuccess,
      sb.taskMoveToProjectFailed,
      sb.taskMoveToProjectSuccess,
    ],
  );

  const handleFork = useCallback(async () => {
    if (forking) return;
    setForking(true);
    try {
      const result = await forkSession(conversationId);
      showComposerNotification('success', sb.taskForkSuccess, undefined, { duration: 2500 });
      navigate(`/chat/${encodeURIComponent(result.conversationId)}`);
    } catch (err) {
      const message = err instanceof Error && err.message ? err.message : sb.taskForkFailed;
      showComposerNotification('warning', message, undefined, { duration: 4000 });
    } finally {
      setForking(false);
    }
  }, [conversationId, forking, navigate, sb.taskForkFailed, sb.taskForkSuccess]);

  const handleHandoffBackToAssistant = useCallback(async () => {
    if (handingOffBack) return;
    setHandingOffBack(true);
    showComposerNotification('info', sb.taskHandoffBackToAdaPending, undefined, { duration: 4000 });
    try {
      const result = await handoffSessionBackToAssistant(conversationId);
      const changedCount = result.changedFiles.length;
      if (changedCount > 0) {
        showComposerNotification(
          'success',
          sb.taskHandoffBackToAdaSuccessWithFiles,
          { count: changedCount },
          { duration: 3000 },
        );
      } else {
        showComposerNotification('success', sb.taskHandoffBackToAdaSuccess, undefined, { duration: 2500 });
      }
      navigate('/assistant');
    } catch (err) {
      const message = err instanceof Error && err.message ? err.message : sb.taskHandoffBackToAdaFailed;
      showComposerNotification('warning', message, undefined, { duration: 4000 });
    } finally {
      setHandingOffBack(false);
    }
  }, [
    conversationId,
    handingOffBack,
    navigate,
    sb.taskHandoffBackToAdaFailed,
    sb.taskHandoffBackToAdaPending,
    sb.taskHandoffBackToAdaSuccess,
    sb.taskHandoffBackToAdaSuccessWithFiles,
  ]);

  const handleOpenInNewWindowOrTab = useCallback(async () => {
    if (electron && electronSessionWindow?.open) {
      const result = await electronSessionWindow.open({ conversationId, title });
      if (!result.ok) {
        showComposerNotification('warning', result.error || m.workspace.openLocationFailed, undefined, { duration: 3500 });
      }
      return;
    }
    const url = `${window.location.origin}${window.location.pathname}#/chat/${encodeURIComponent(conversationId)}`;
    window.open(url, '_blank', 'noopener,noreferrer');
  }, [conversationId, electron, electronSessionWindow, m.workspace.openLocationFailed, title]);

  const handleOpenFileManager = useCallback(async () => {
    if (!workspaceResourceId || !electronShell?.openFileResource) return;
    const result = await electronShell.openFileResource(workspaceResourceId);
    if (result.ok === false) {
      showComposerNotification('warning', result.error || m.workspace.openLocationFailed, undefined, { duration: 4000 });
    }
  }, [electronShell, m.workspace.openLocationFailed, workspaceResourceId]);

  const handleOpenWithApp = useCallback(async (appPath: string) => {
    if (!workspaceResourceId || !electronShell?.openFileResourceWithApp) return;
    const result = await electronShell.openFileResourceWithApp(workspaceResourceId, appPath);
    if (result.ok === false) {
      showComposerNotification('warning', result.error || m.workspace.openLocationFailed, undefined, { duration: 4000 });
    }
  }, [electronShell, m.workspace.openLocationFailed, workspaceResourceId]);

  const handleChooseApp = useCallback(async () => {
    if (!workspaceResourceId || !electronShell?.chooseAppAndOpenFileResource) return;
    const result = await electronShell.chooseAppAndOpenFileResource(workspaceResourceId);
    if (result.ok === false && result.code !== 'CANCELED') {
      showComposerNotification('warning', result.error || m.workspace.openLocationFailed, undefined, { duration: 4000 });
    }
  }, [electronShell, m.workspace.openLocationFailed, workspaceResourceId]);

  const PinIcon = pinned ? PinOff : Pin;
  const UnreadIcon = isUnread ? MailOpen : Mail;
  const showPin = canEdit && pinned !== undefined && Boolean(onTogglePin);
  const showRename = canEdit && Boolean(onRequestRename);
  const showShare = Boolean(onRequestShare);
  const showCopyWorkspacePath = Boolean(electron && projectId && electronShell?.copyFileResourcePath);
  const showMiddleSection =
    canMarkUnread
    || canMoveToProject
    || (surface === 'header' && Boolean(onFindOpen))
    || (surface === 'header' && Boolean(onOpenSchedule));
  const showForkOrOpenSection = canFork || true;
  const showLifecycleSection = canArchive || canUnarchive || canDelete;

  return (
    <>
      {showPin ? (
        <DropdownMenu.Item
          disabled={pinBusy}
          onSelect={() => onTogglePin?.()}
          className={SESSION_MENU_ITEM_CLASS}
        >
          <PinIcon className="size-4 shrink-0 text-fg-muted" aria-hidden />
          <span className="flex-1">{pinned ? sess.unpin : sess.pin}</span>
          {surface === 'sidebar' ? <span className="text-xs text-fg-subtle">P</span> : null}
        </DropdownMenu.Item>
      ) : null}

      {showRename ? (
        <DropdownMenu.Item
          onSelect={() => runAfterClose(onRequestRename)}
          className={SESSION_MENU_ITEM_CLASS}
        >
          <Pencil className="size-4 shrink-0 text-fg-muted" aria-hidden />
          <span className="flex-1">{sb.taskRename}</span>
          {surface === 'sidebar' ? <span className="text-xs text-fg-subtle">R</span> : null}
        </DropdownMenu.Item>
      ) : null}

      {showShare ? (
        <DropdownMenu.Item
          disabled={!hasMessages}
          onSelect={() => runAfterClose(onRequestShare)}
          className={SESSION_MENU_ITEM_CLASS}
        >
          <Share2 className="size-4 shrink-0 text-fg-muted" aria-hidden />
          <span className="flex-1">{sb.taskShare}</span>
        </DropdownMenu.Item>
      ) : null}

      <DropdownMenu.Sub>
        <DropdownMenu.SubTrigger className={SESSION_MENU_ITEM_CLASS}>
          <Copy className="size-4 shrink-0 text-fg-muted" aria-hidden />
          <span className="flex-1">{sb.taskCopy}</span>
          <ChevronRight className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
        </DropdownMenu.SubTrigger>
        <DropdownMenu.Portal>
          <DropdownMenu.SubContent
            sideOffset={6}
            alignOffset={-4}
            collisionPadding={8}
            className={SESSION_MENU_SUBCONTENT_CLASS}
          >
            <DropdownMenu.Item
              onSelect={() => void handleCopyDeepLink()}
              className={SESSION_MENU_ITEM_CLASS}
            >
              <Link2 className="size-4 shrink-0 text-fg-muted" aria-hidden />
              <span className="flex-1">{sb.taskCopyDeepLink}</span>
            </DropdownMenu.Item>
            <DropdownMenu.Item
              onSelect={() => void handleCopyChatId()}
              className={SESSION_MENU_ITEM_CLASS}
            >
              <ClipboardCopy className="size-4 shrink-0 text-fg-muted" aria-hidden />
              <span className="flex-1">{sb.taskCopyChatId}</span>
            </DropdownMenu.Item>
            <DropdownMenu.Item
              disabled={!hasMessages || copyingMarkdown}
              onSelect={() => void handleCopyMarkdown()}
              className={SESSION_MENU_ITEM_CLASS}
            >
              <FileText className="size-4 shrink-0 text-fg-muted" aria-hidden />
              <span className="flex-1">{sb.taskCopyMarkdown}</span>
            </DropdownMenu.Item>
            {showCopyWorkspacePath ? (
              <DropdownMenu.Item
                onSelect={() => void handleCopyWorkspacePath()}
                className={SESSION_MENU_ITEM_CLASS}
              >
                <FolderOpen className="size-4 shrink-0 text-fg-muted" aria-hidden />
                <span className="flex-1">{sb.taskCopyWorkspacePath}</span>
              </DropdownMenu.Item>
            ) : null}
          </DropdownMenu.SubContent>
        </DropdownMenu.Portal>
      </DropdownMenu.Sub>

      {showMiddleSection ? (
        <>
          <DropdownMenu.Separator className={SESSION_MENU_SEPARATOR_CLASS} />

          {canMarkUnread ? (
            <DropdownMenu.Item
              disabled={!hasMessages || unreadBusy}
              onSelect={() => void handleToggleUnread()}
              className={SESSION_MENU_ITEM_CLASS}
            >
              <UnreadIcon className="size-4 shrink-0 text-fg-muted" aria-hidden />
              <span className="flex-1">{isUnread ? sb.taskMarkAsRead : sb.taskMarkAsUnread}</span>
              {surface === 'sidebar' ? <span className="text-xs text-fg-subtle">U</span> : null}
            </DropdownMenu.Item>
          ) : null}

          {canMoveToProject ? (
            <DropdownMenu.Sub open={projectsOpen} onOpenChange={setProjectsOpen}>
              <DropdownMenu.SubTrigger
                disabled={agentRunActive || movingProject}
                className={SESSION_MENU_ITEM_CLASS}
              >
                <FolderInput className="size-4 shrink-0 text-fg-muted" aria-hidden />
                <span className="flex-1">{sb.taskMoveToProject}</span>
                <ChevronRight className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
              </DropdownMenu.SubTrigger>
              <DropdownMenu.Portal>
                <DropdownMenu.SubContent
                  sideOffset={6}
                  alignOffset={-4}
                  collisionPadding={8}
                  className={SESSION_MENU_SUBCONTENT_CLASS}
                >
                  {projects === null ? (
                    <div className="px-2.5 py-2 text-xs text-fg-muted">{sb.taskLoadingProjects}</div>
                  ) : projects.length > 0 ? (
                    <>
                      {projects.map((project) => {
                        const isCurrent = project.id === projectId;
                        return (
                          <DropdownMenu.Item
                            key={project.id}
                            disabled={isCurrent || movingProject}
                            onSelect={() => void handleMoveToProject(project)}
                            className={SESSION_MENU_ITEM_CLASS}
                          >
                            <span className="flex size-4 shrink-0 items-center justify-center text-accent-fg">
                              {isCurrent ? <Check className="size-3.5" aria-hidden /> : null}
                            </span>
                            <span className={cn('min-w-0 flex-1 truncate', isCurrent && 'font-medium')}>
                              {project.name}
                            </span>
                          </DropdownMenu.Item>
                        );
                      })}
                      {projectId ? (
                        <>
                          <DropdownMenu.Separator className={SESSION_MENU_SEPARATOR_CLASS} />
                          <DropdownMenu.Item
                            disabled={movingProject}
                            onSelect={() => void handleMoveToProject(null)}
                            className={SESSION_MENU_ITEM_CLASS}
                          >
                            <FolderMinus className="size-4 shrink-0 text-fg-muted" aria-hidden />
                            <span className="flex-1">{sb.taskMoveOutOfProject}</span>
                          </DropdownMenu.Item>
                        </>
                      ) : null}
                      {onRequestMoreProjects && projectsTotal > projects.length ? (
                        <>
                          <DropdownMenu.Separator className={SESSION_MENU_SEPARATOR_CLASS} />
                          <DropdownMenu.Item
                            onSelect={() => runAfterClose(onRequestMoreProjects)}
                            className={SESSION_MENU_ITEM_CLASS}
                          >
                            <span className="flex-1 text-fg-muted">{sb.taskMoreProjects}</span>
                          </DropdownMenu.Item>
                        </>
                      ) : null}
                    </>
                  ) : (
                    <>
                      <div className="px-2.5 py-2 text-xs text-fg-muted">{sb.taskMoveToProjectEmpty}</div>
                      {projectId ? (
                        <>
                          <DropdownMenu.Separator className={SESSION_MENU_SEPARATOR_CLASS} />
                          <DropdownMenu.Item
                            disabled={movingProject}
                            onSelect={() => void handleMoveToProject(null)}
                            className={SESSION_MENU_ITEM_CLASS}
                          >
                            <FolderMinus className="size-4 shrink-0 text-fg-muted" aria-hidden />
                            <span className="flex-1">{sb.taskMoveOutOfProject}</span>
                          </DropdownMenu.Item>
                        </>
                      ) : null}
                    </>
                  )}
                </DropdownMenu.SubContent>
              </DropdownMenu.Portal>
            </DropdownMenu.Sub>
          ) : null}

          {surface === 'header' && onFindOpen ? (
            <DropdownMenu.Item
              disabled={!hasMessages}
              onSelect={() => runAfterClose(onFindOpen)}
              className={SESSION_MENU_ITEM_CLASS}
            >
              <Search className="size-4 shrink-0 text-fg-muted" aria-hidden />
              <span className="flex-1">{m.chat.find.input}</span>
              <span className="text-xs text-fg-muted">
                {window.electronAPI?.platform === 'darwin' ? '⌘F' : 'Ctrl+F'}
              </span>
            </DropdownMenu.Item>
          ) : null}

          {surface === 'header' && onOpenSchedule ? (
            <DropdownMenu.Item
              onSelect={() => runAfterClose(onOpenSchedule)}
              className={SESSION_MENU_ITEM_CLASS}
            >
              <Clock className="size-4 shrink-0 text-fg-muted" aria-hidden />
              <span className="flex-1">{sb.taskScheduledFollowUp}</span>
            </DropdownMenu.Item>
          ) : null}
        </>
      ) : null}

      {showForkOrOpenSection ? (
        <>
          <DropdownMenu.Separator className={SESSION_MENU_SEPARATOR_CLASS} />

          {surface === 'header' && canHandoffBackToAssistant ? (
            <DropdownMenu.Item
              disabled={!hasMessages || agentRunActive || handingOffBack}
              onSelect={() => void handleHandoffBackToAssistant()}
              className={SESSION_MENU_ITEM_CLASS}
            >
              {handingOffBack ? (
                <LoaderCircle className="size-4 shrink-0 animate-spin text-accent-fg" aria-hidden />
              ) : (
                <CornerUpLeft className="size-4 shrink-0 text-accent-fg" aria-hidden />
              )}
              <span className="flex-1">{sb.taskHandoffBackToAda}</span>
            </DropdownMenu.Item>
          ) : null}

          {canFork ? (
            <DropdownMenu.Item
              disabled={!hasMessages || agentRunActive || forking}
              onSelect={() => void handleFork()}
              className={SESSION_MENU_ITEM_CLASS}
            >
              <GitFork className="size-4 shrink-0 text-fg-muted" aria-hidden />
              <span className="flex-1">{sb.taskFork}</span>
            </DropdownMenu.Item>
          ) : null}

          <DropdownMenu.Sub open={openInOpen} onOpenChange={setOpenInOpen}>
            <DropdownMenu.SubTrigger className={SESSION_MENU_ITEM_CLASS}>
              <ExternalLink className="size-4 shrink-0 text-fg-muted" aria-hidden />
              <span className="flex-1">{sb.taskOpenIn}</span>
              <ChevronRight className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
            </DropdownMenu.SubTrigger>
            <DropdownMenu.Portal>
              <DropdownMenu.SubContent
                sideOffset={6}
                alignOffset={-4}
                collisionPadding={8}
                className={SESSION_MENU_SUBCONTENT_CLASS}
              >
                <DropdownMenu.Item
                  onSelect={() => void handleOpenInNewWindowOrTab()}
                  className={SESSION_MENU_ITEM_CLASS}
                >
                  <AppWindow className="size-4 shrink-0 text-fg-muted" aria-hidden />
                  <span className="flex-1">
                    {electron && electronSessionWindow?.open ? sb.taskOpenInNewWindow : sb.taskOpenInNewTab}
                  </span>
                  {surface === 'sidebar' ? <span className="text-xs text-fg-subtle">W</span> : null}
                </DropdownMenu.Item>

                {electron && projectId ? (
                  <>
                    <DropdownMenu.Separator className={SESSION_MENU_SEPARATOR_CLASS} />
                    {openWithLoading && openWithApps === null ? (
                      <div className="px-2.5 py-2 text-xs text-fg-muted">{sb.taskOpenInLoading}</div>
                    ) : workspaceResourceId ? (
                      <>
                        {electronShell?.openFileResource ? (
                          <DropdownMenu.Item
                            onSelect={() => void handleOpenFileManager()}
                            className={SESSION_MENU_ITEM_CLASS}
                          >
                            <FolderOpen className="size-4 shrink-0 text-fg-muted" aria-hidden />
                            <span className="flex-1">{sb.taskOpenInFileManager}</span>
                          </DropdownMenu.Item>
                        ) : null}
                        {(openWithApps ?? []).map((app) => (
                          <DropdownMenu.Item
                            key={app.path}
                            onSelect={() => void handleOpenWithApp(app.path)}
                            className={SESSION_MENU_ITEM_CLASS}
                          >
                            <MonitorUp className="size-4 shrink-0 text-fg-muted" aria-hidden />
                            <span className="min-w-0 flex-1 truncate">{app.name}</span>
                          </DropdownMenu.Item>
                        ))}
                        {electronShell?.chooseAppAndOpenFileResource ? (
                          <DropdownMenu.Item
                            onSelect={() => void handleChooseApp()}
                            className={SESSION_MENU_ITEM_CLASS}
                          >
                            <MonitorUp className="size-4 shrink-0 text-fg-muted" aria-hidden />
                            <span className="flex-1 text-fg-muted">{sb.taskOpenInOtherApp}</span>
                          </DropdownMenu.Item>
                        ) : null}
                      </>
                    ) : null}
                  </>
                ) : null}
              </DropdownMenu.SubContent>
            </DropdownMenu.Portal>
          </DropdownMenu.Sub>
        </>
      ) : null}

      {showLifecycleSection ? (
        <>
          <DropdownMenu.Separator className={SESSION_MENU_SEPARATOR_CLASS} />

          {canArchive && onRequestArchive ? (
            <DropdownMenu.Item
              disabled={agentRunActive}
              onSelect={() => onRequestArchive()}
              className={SESSION_MENU_ITEM_CLASS}
            >
              <Archive className="size-4 shrink-0 text-fg-muted" aria-hidden />
              <span className="flex-1">{sb.taskArchive}</span>
              {surface === 'sidebar' ? <span className="text-xs text-fg-subtle">A</span> : null}
            </DropdownMenu.Item>
          ) : null}

          {canUnarchive && onRequestUnarchive ? (
            <DropdownMenu.Item
              onSelect={() => onRequestUnarchive()}
              className={SESSION_MENU_ITEM_CLASS}
            >
              <ArchiveRestore className="size-4 shrink-0 text-fg-muted" aria-hidden />
              <span className="flex-1">{sb.taskUnarchive}</span>
            </DropdownMenu.Item>
          ) : null}

          {canDelete && onRequestDelete ? (
            <DropdownMenu.Item
              onSelect={() => runAfterClose(onRequestDelete)}
              className={SESSION_MENU_DESTRUCTIVE_ITEM_CLASS}
            >
              <Trash2 className="size-4 shrink-0" aria-hidden />
              <span className="flex-1">{sb.taskDeleteTask}</span>
            </DropdownMenu.Item>
          ) : null}
        </>
      ) : null}
    </>
  );
}
