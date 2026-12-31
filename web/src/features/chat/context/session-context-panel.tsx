import * as Popover from '@radix-ui/react-popover';
import type { SessionContextItem } from '@xopcai/gateway-contract';
import { AppWindow, Bot, Check, Copy, Database, ExternalLink, FileText, Folder, FolderKanban, GitBranch, Info, MessagesSquare, Paperclip, RefreshCw, Target } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';

import { ExternalRuntimeAvatar } from '@/components/brand/external-runtime-avatar';
import {
  externalContextAccessLabel,
  externalRuntimeLabel,
} from '@/components/brand/external-runtime-badge';
import { Skeleton } from '@/components/ui/skeleton';
import type { ComposerAttachmentSummary, ComposerContextRef } from '@/features/chat/composer/composer.types';
import type { ExternalAgentKind, ExternalContextAccess } from '@/features/settings/types/agent-gateway';
import { NewChatLink } from '@/features/chat/session/new-chat-navigation';
import { newChatHrefForProject } from '@/features/chat/session/composer-handoff-params';
import { taskDetailModalHref } from '@/features/tasks/task-detail-route';
import { formatTaskRawStatus } from '@/features/tasks/task-status';
import { copyTextToClipboard } from '@/lib/copy-to-clipboard';
import { noteDetailHref } from '@/features/notes/note-detail-route';
import { chatProductHref } from '@/features/chat/product-preview/product-preview-route';
import { WorkspaceOpenLocationMenu } from '@/features/workspace/workspace-open-location-menu';
import { useResolvedPopoverPortalContainer } from '@/lib/settings-shell-layer-context';
import { useLocaleStore } from '@/stores/locale-store';

import { ContextItemsSection } from './context-item-list';
import { ContextItemPreviewDialog } from './context-item-preview-dialog';
import { mergeContextSources } from './merge-context-sources';
import { sessionContextCopy } from './session-context-copy';
import { useSessionContext } from './use-session-context';

export interface SessionContextPanelProps {
  conversationId: string | null;
  environmentAction?: ReactNode;
  executionDeviceAction?: ReactNode;
  draftRefs?: ComposerContextRef[];
  draftAttachments?: ComposerAttachmentSummary[];
  draftPage?: ComposerAttachmentSummary | null;
  project?: { id: string; name: string; workspaceRoot?: string } | null;
  agentId?: string;
  agentName?: string;
  externalRuntime?: ExternalAgentKind;
  externalContextAccess?: ExternalContextAccess;
  temporary?: boolean;
  onLeaveProject?: () => void;
  leaveProjectLabel?: string;
  onDraftSourceNote?: () => void;
  draftSourceNoteLabel?: string;
}

const rowClass = 'flex min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm text-fg transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent';
const actionClass = 'rounded-md px-2 py-1 text-xs text-fg-muted hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent';

/** Shorten home directory prefix for compact display while preserving full path for tooltips and copying. */
export function formatDisplayPath(rootPath: string): string {
  const posixHome = rootPath.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, '~');
  if (posixHome !== rootPath) return posixHome;
  return rootPath.replace(/^[A-Za-z]:\\Users\\[^\\]+(?=\\|$)/, '~');
}

/** Mounted with the session key by the header, so another session never inherits an open panel. */
export function SessionContextPanel({ conversationId, draftRefs = [], draftAttachments = [], draftPage, project, ...props }: SessionContextPanelProps) {
  const [open, setOpen] = useState(false);
  const [previewItem, setPreviewItem] = useState<SessionContextItem | null>(null);
  const [showAllTasks, setShowAllTasks] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [triggerElement, setTriggerElement] = useState<HTMLButtonElement | null>(null);
  const portalContainer = useResolvedPopoverPortalContainer(triggerElement);
  const [showAllSources, setShowAllSources] = useState(false);
  const [environmentPathCopied, setEnvironmentPathCopied] = useState(false);
  const language = useLocaleStore((state) => state.language);
  const copy = sessionContextCopy(language);
  const location = useLocation();
  const returnTo = `${location.pathname}${location.search}`;
  const { data: cachedData, error, isLoading, isValidating, mutate } = useSessionContext(conversationId, open);
  const data = error ? undefined : cachedData;
  const currentProject = data?.work.project ?? (!conversationId && project ? { id: project.id, title: project.name } : undefined);
  const task = data?.work.task;
  const delegatedTasks = data?.work.delegatedTasks ?? [];
  const contextItems = data?.contextItems ?? [];
  const sources = mergeContextSources(data?.sources ?? [], draftRefs, draftAttachments, draftPage);
  const environment = data?.environment;
  const hasWork = Boolean(currentProject || task || delegatedTasks.length);
  const workUnavailable = Boolean(data?.unavailableSections.includes('work'));
  const sourcesUnavailable = Boolean(data?.unavailableSections.includes('sources'));
  const environmentUnavailable = Boolean(data?.unavailableSections.includes('environment'));
  const showContextItemsSection = contextItems.length > 0 || Boolean(conversationId && !sourcesUnavailable);
  const summary = [
    props.externalRuntime ? externalRuntimeLabel(props.externalRuntime, 'full') : null,
    currentProject?.title,
    task?.title,
    contextItems.length ? `${copy.contextTitle} ${contextItems.length}` : null,
    sources.length ? `${copy.sources} ${sources.length}${data?.sourcesHasMore ? '+' : ''}` : null,
    environment?.kind === 'managed_worktree' ? 'Worktree' : null,
  ].filter(Boolean).join(' · ') || copy.title;
  const close = () => setOpen(false);
  const sourceNoteAvailable = sources.some((source) => source.kind === 'note' && !source.unavailable && source.origins.some((origin) => origin.kind === 'session'));
  const copyEnvironmentPath = () => {
    if (!environment?.rootPath) return;
    void copyTextToClipboard(environment.rootPath).then((ok) => {
      if (!ok) return;
      setEnvironmentPathCopied(true);
      window.setTimeout(() => setEnvironmentPathCopied(false), 1200);
    });
  };
  const retry = () => <button type="button" className={actionClass} aria-label={copy.refresh} disabled={isValidating} onClick={() => void mutate()}>
    <RefreshCw className={`size-3.5 ${isValidating ? 'animate-spin motion-reduce:animate-none' : ''}`} aria-hidden />
  </button>;
  const showIndependentBadge = !isLoading && !error && !hasWork && !workUnavailable;
  const EnvironmentIcon = environment?.kind === 'managed_worktree' ? GitBranch : Folder;
  const displayEnvironmentPath = environment?.rootPath ? formatDisplayPath(environment.rootPath) : '';

  return (
    <>
    <Popover.Root open={open} onOpenChange={next => {
      // Resolve the portal on first use, without a ref-driven render on every route.
      if (next) setTriggerElement(triggerRef.current);
      setOpen(next);
    }}>
      <Popover.Trigger asChild>
        <button ref={triggerRef} type="button" aria-label={copy.title} title={summary}
          className="group inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-fg-muted transition-[background-color,color,transform] duration-150 hover:bg-surface-hover hover:text-fg active:scale-95 data-[state=open]:bg-surface-hover data-[state=open]:text-fg motion-reduce:transition-none motion-reduce:transform-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
          <Info className="size-4 transition-transform duration-200 group-data-[state=open]:scale-110 motion-reduce:transform-none motion-reduce:transition-none" strokeWidth={1.75} aria-hidden />
        </button>
      </Popover.Trigger>
      {triggerElement && <Popover.Portal container={portalContainer ?? undefined}>
        <Popover.Content align="end" sideOffset={8} collisionPadding={12} aria-label={copy.title}
          onCloseAutoFocus={event => {
            if (document.activeElement?.closest('[data-primary-chat-composer]')) event.preventDefault();
          }}
          className="xopc-session-context-popover z-50 w-[min(25rem,calc(100vw-1.5rem))] rounded-xl border border-edge bg-surface-overlay shadow-popover">
          <div className="max-h-[min(34rem,var(--radix-popover-content-available-height))] overflow-y-auto overscroll-y-contain touch-pan-y rounded-xl p-3">
            <div className="mb-2.5 flex items-center justify-between gap-2 px-2">
              <h2 className="text-sm font-semibold text-fg">{copy.title}</h2>
              <div className="flex shrink-0 items-center gap-1.5">
                {props.temporary ? (
                  <span className="rounded-full bg-surface-inset px-2 py-0.5 text-[11px] font-medium text-fg-muted">
                    {copy.temporary}
                  </span>
                ) : null}
                {showIndependentBadge ? (
                  <span className="rounded-full bg-surface-inset px-2 py-0.5 text-[11px] font-medium text-fg-muted">
                    {copy.independent}
                  </span>
                ) : null}
              </div>
            </div>
            {isLoading ? <div className="space-y-2 px-2" aria-busy="true">{[0, 1, 2].map((n) => <Skeleton key={n} className="h-8 w-full" />)}</div> : error ? (
              <div className="space-y-3">
                <div className="flex items-center justify-between px-2 py-2 text-sm text-fg-muted"><span>{copy.unavailable}</span>{retry()}</div>
                {props.executionDeviceAction}
              </div>
            ) : <div className="space-y-3">
              {props.externalRuntime ? (
                <section className="flex min-w-0 items-center gap-2.5 rounded-lg bg-surface-inset px-2.5 py-2 text-sm text-fg" data-context-external-runtime={props.externalRuntime}>
                  <ExternalRuntimeAvatar kind={props.externalRuntime} size={18} />
                  <span className="min-w-0 flex-1 truncate font-medium">
                    {externalRuntimeLabel(props.externalRuntime, 'full')}
                  </span>
                  <span className="shrink-0 text-xs text-fg-muted">
                    {externalContextAccessLabel(props.externalContextAccess, language === 'zh')}
                  </span>
                </section>
              ) : props.agentName ? (
                <section className="flex min-w-0 items-center gap-2.5 rounded-lg bg-surface-inset px-2.5 py-1.5 text-sm text-fg">
                  <Bot className="size-4 shrink-0 text-fg-muted" strokeWidth={1.75} aria-hidden />
                  <span className="min-w-0 flex-1 truncate font-medium" title={props.agentName}>
                    {props.agentName}
                  </span>
                  <span className="shrink-0 text-xs text-fg-muted">{copy.agent}</span>
                </section>
              ) : null}

              {hasWork || workUnavailable ? <section aria-label={copy.work} className="space-y-0.5">
                {currentProject ? (
                  <div className="flex min-w-0 items-center gap-1">
                    <Link className={`${rowClass} flex-1`} to={chatProductHref(returnTo, `/projects/${encodeURIComponent(currentProject.id)}`)} onClick={close}>
                      <FolderKanban className="size-4 shrink-0 text-fg-muted" aria-hidden />
                      <span className="min-w-0 flex-1 truncate font-medium" title={currentProject.title}>{currentProject.title}</span>
                    </Link>
                    {environment?.repoUrl ? (
                      <a
                        href={environment.repoUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={copy.openRepo}
                        title={environment.repoUrl}
                        className="shrink-0 rounded-md p-1.5 text-fg-muted transition-colors hover:bg-surface-hover hover:text-accent-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                      >
                        <ExternalLink className="size-3.5" aria-hidden />
                      </a>
                    ) : null}
                  </div>
                ) : null}
                {task ? <Link className={rowClass} to={taskDetailModalHref(returnTo, task.id)} onClick={close}>
                  <Target className="size-4 shrink-0 text-fg-muted" aria-hidden /><span className="min-w-0 flex-1 truncate" title={task.title}>{task.title}</span><span className="shrink-0 text-xs text-fg-muted">{formatTaskRawStatus(task.status, language)}</span>
                </Link> : null}
                {delegatedTasks.length ? <>
                  {delegatedTasks.length > 2 ? <button type="button" className={`${rowClass} w-full text-left`} onClick={() => setShowAllTasks(!showAllTasks)} aria-expanded={showAllTasks}>
                    <Target className="size-4 shrink-0 text-fg-muted" aria-hidden /><span className="flex-1">{copy.delegatedTasks} · {data?.work.delegatedTaskCount ?? delegatedTasks.length}</span><span className="text-xs text-fg-muted">{showAllTasks ? copy.collapse : copy.expand}</span>
                  </button> : <p className="px-2 pt-1.5 text-xs text-fg-subtle">{copy.delegatedTasks} · {data?.work.delegatedTaskCount ?? delegatedTasks.length}</p>}
                  {(showAllTasks ? delegatedTasks : delegatedTasks.slice(0, 2)).map((delegated) => <Link key={delegated.id} className={`${rowClass} pl-8`}
                    to={taskDetailModalHref(returnTo, delegated.id)} onClick={close}>
                    <span className="min-w-0 flex-1 truncate" title={delegated.title}>{delegated.title}</span>
                    <span className="shrink-0 text-xs text-fg-muted">{formatTaskRawStatus(delegated.runStatus ?? delegated.status, language)}</span>
                  </Link>)}
                </> : null}
                {!hasWork && workUnavailable ? <p className="px-2 py-2 text-sm text-fg-muted">{copy.unavailable}</p> : null}
                {workUnavailable ? <div className="flex items-center justify-between px-2 text-xs text-fg-muted">{hasWork ? copy.partialUnavailable : null}{retry()}</div> : null}
                {currentProject && props.onLeaveProject ? <button type="button" className={actionClass} onClick={() => { close(); props.onLeaveProject?.(); }}>{props.leaveProjectLabel}</button> : null}
              </section> : null}

              {showContextItemsSection ? (
                <section className="border-t border-edge-subtle pt-3" aria-label={copy.contextTitle}>
                  <ContextItemsSection
                    items={contextItems}
                    language={language}
                    projectId={currentProject?.id}
                    conversationId={conversationId}
                    returnTo={returnTo}
                    onNavigate={close}
                    onPreviewItem={(item) => { close(); setPreviewItem(item); }}
                    onMutate={() => void mutate()}
                    showEmptyHint={Boolean(currentProject && contextItems.length === 0 && sources.length === 0)}
                  />
                </section>
              ) : null}

              {sources.length || sourcesUnavailable ? <section className="border-t border-edge-subtle pt-3">
                <div className="mb-1 flex items-center justify-between px-2">
                  <h3 className="text-xs font-medium text-fg-subtle">{copy.sources} {sources.length ? `${sources.length}${data?.sourcesHasMore ? '+' : ''}` : ''}</h3>
                  {sourcesUnavailable ? retry() : null}
                </div>
                {(showAllSources ? sources : sources.slice(0, 3)).map((source) => {
                  const relation = source.origins.some((origin) => origin.kind === 'session') ? copy.session
                    : source.origins.some((origin) => origin.kind === 'task') ? copy.task
                      : source.origins.some((origin) => origin.kind === 'recent') ? copy.recent : copy.draft;
                  const label = source.pending && source.origins.length ? `${relation} · ${copy.draft}` : source.pending ? copy.draft : relation;
                  const SourceIcon = source.kind === 'file' && source.fileKind === 'directory' ? Folder
                    : source.kind === 'file' ? FileText
                      : source.kind === 'task' ? Target
                        : source.kind === 'session' ? MessagesSquare
                          : source.kind === 'browser_tab' || source.kind === 'browser_page' || source.kind === 'app_context' ? AppWindow
                            : source.kind === 'mcp_resource' ? Database
                              : source.kind === 'attachment' ? Paperclip : FileText;
                  const title = source.unavailable ? copy.unavailable : source.title || (source.kind === 'note' ? copy.untitled : copy.untitledSource);
                  const body = <><SourceIcon className="size-4 shrink-0 text-fg-muted" aria-hidden /><span className="min-w-0 flex-1 truncate" title={source.unavailable ? undefined : source.title}>{title}</span><span className="shrink-0 text-xs text-fg-muted">{label}</span></>;
                  const target = source.kind === 'note' ? noteDetailHref(returnTo, source.id)
                    : source.kind === 'task' ? taskDetailModalHref(returnTo, source.id)
                      : source.kind === 'session' ? `/chat/${encodeURIComponent(source.id)}` : null;
                  const key = `${source.kind}:${source.id}`;
                  return !source.unavailable && target ? <Link key={key} className={rowClass} to={target} onClick={close}>{body}</Link>
                    : <div key={key} className="flex min-w-0 items-center gap-2.5 px-2 py-1.5 text-sm text-fg-muted">{body}</div>;
                })}
                {!sources.length ? <p className="px-2 py-2 text-xs text-fg-muted">{copy.unavailable}</p> : null}
                {sources.length > 0 && sourcesUnavailable ? <p className="px-2 py-1 text-xs text-fg-muted">{copy.partialUnavailable}</p> : null}
                {sources.length > 3 ? <button type="button" className={actionClass} onClick={() => setShowAllSources(!showAllSources)} aria-expanded={showAllSources}>{showAllSources ? copy.collapse : copy.expand}</button> : null}
                {data?.sourcesHasMore ? <p className="px-2 py-1 text-xs text-fg-muted">{copy.more}</p> : null}
                {sourceNoteAvailable && props.onDraftSourceNote ? <button type="button" className={actionClass} onClick={() => { close(); props.onDraftSourceNote?.(); }}>{props.draftSourceNoteLabel}</button> : null}
              </section> : null}

              {((conversationId && (environment || environmentUnavailable)) || props.environmentAction) ? <section className="border-t border-edge-subtle pt-3">
                <div className="mb-1 flex items-center justify-between px-2">
                  <h3 className="text-xs font-medium text-fg-subtle">{copy.environment}</h3>
                  {environmentUnavailable ? retry() : null}
                </div>
                {!environment ? props.environmentAction : null}
                {environment ? <>
                  <div className="flex min-w-0 items-center gap-2.5 px-2 py-1 text-sm text-fg">
                    <EnvironmentIcon className="size-4 shrink-0 text-fg-muted" strokeWidth={1.75} aria-hidden />
                    <span className="min-w-0 flex-1 truncate">{environment.kind === 'managed_worktree' ? copy.worktree : copy.local}</span>
                    {environment.branch || environment.headSha ? <span className="inline-flex min-w-0 max-w-44 items-center gap-1 text-xs text-fg-muted"><GitBranch className="size-3.5 shrink-0" aria-hidden /><span className="truncate">{environment.branch || (environment.detached ? `${copy.detached} · ${environment.headSha?.slice(0, 8)}` : environment.headSha?.slice(0, 8))}</span></span> : null}
                  </div>
                  <div className="flex min-w-0 items-center gap-1.5 pl-8 pr-1">
                    <span className="min-w-0 flex-1 truncate font-mono text-xs text-fg-muted" title={environment.rootPath}>{displayEnvironmentPath}</span>
                    {environment.rootFileResourceId ? (
                      <WorkspaceOpenLocationMenu
                        resourceId={environment.rootFileResourceId}
                        displayName={language === 'zh' ? '打开' : 'Open'}
                        className="h-6 px-1.5 py-0 text-[11px]"
                      />
                    ) : null}
                    <button type="button" className={actionClass} aria-label={environmentPathCopied ? copy.copied : copy.copyEnvironmentPath} title={environmentPathCopied ? copy.copied : copy.copyEnvironmentPath} onClick={copyEnvironmentPath}>
                      {environmentPathCopied ? <Check className="size-3.5" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
                    </button>
                  </div>
                  {props.environmentAction}
                  {!environment.available ? <p className="px-2 py-1 text-xs text-fg-muted">{copy.unavailableEnvironment}</p> : null}
                  {currentProject && project?.workspaceRoot ? <NewChatLink className={actionClass} to={newChatHrefForProject(currentProject.id)} state={{ forceNewChat: true, agentId: props.agentId, temporary: props.temporary }} onClick={close}>{copy.newEnvironment}</NewChatLink> : null}
                </> : <p className="px-2 py-2 text-xs text-fg-muted">{copy.unavailable}</p>}
              </section> : null}

              {props.executionDeviceAction}
            </div>}
          </div>
        </Popover.Content>
      </Popover.Portal>}
    </Popover.Root>
    <ContextItemPreviewDialog
      item={previewItem}
      language={language}
      projectId={currentProject?.id}
      conversationId={conversationId}
      onClose={() => setPreviewItem(null)}
      onMutate={() => void mutate()}
    />
    </>
  );
}
