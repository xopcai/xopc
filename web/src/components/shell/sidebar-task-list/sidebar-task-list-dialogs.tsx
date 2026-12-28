import * as Dialog from '@radix-ui/react-dialog';
import { Check, Folder, FolderOpen, Loader2 } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, type FormEvent } from 'react';

import { Button } from '@/components/ui/button';
import { Select, SelectOption } from '@/components/ui/popover-select';
import { Skeleton } from '@/components/ui/skeleton';
import { agentListDisplayName } from '@/features/agents/agent-display-names';
import type { useDirectoryPicker } from '@/features/fs/use-directory-picker';
import type { Project } from '@/features/projects/api';
import { directoryName } from '@/features/projects/detail/project-detail-shared';
import type { useProjectCreateCodingAgent } from '@/features/projects/use-project-create-coding-agent';
import { SessionRenameDialog } from '@/features/sessions/session-rename-dialog';
import type { SessionMetadata } from '@/features/sessions/session.types';
import type { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { isCloudModeEnabled } from '@/lib/cloud-mode';
import { formControlBorderFocusClass } from '@/lib/form-field-width';
import { useListKeyboardNavigation } from '@/lib/use-list-keyboard-navigation';

import { interpolate } from './sidebar-task-list-shared';

const WorkingDirectoryPickerModal = lazy(() =>
  import('@/features/fs/working-directory-picker-modal').then((mod) => ({
    default: mod.WorkingDirectoryPickerModal,
  })),
);

export function SidebarTaskListDialogs({
  createProjectOpen,
  creatingProject,
  createProjectName,
  createProjectWorkspace,
  createProjectError,
  onCreateProjectOpenChange,
  onCreateProjectNameChange,
  onSubmitCreateProject,
  createProjectCodingAgent,
  workspacePicker,
  renameTarget,
  onCloseRenameTarget,
  moveTarget,
  moveProjects,
  moveProjectsLoading,
  selectedMoveProjectId,
  movingSession,
  moveSessionError,
  onSelectMoveProjectId,
  onCloseMoveTarget,
  onConfirmMoveSession,
  deleteKey,
  onCloseDeleteKey,
  onConfirmDeleteKey,
  items,
  renameProjectId,
  renameProjectDraft,
  renameProjectTarget,
  onCloseRenameProject,
  onRenameProjectDraftChange,
  onConfirmRenameProject,
  removeProjectId,
  removeProjectTarget,
  onCloseRemoveProject,
  onConfirmRemoveProject,
  m,
}: {
  createProjectOpen: boolean;
  creatingProject: boolean;
  createProjectName: string;
  createProjectWorkspace: string;
  createProjectError: string | null;
  onCreateProjectOpenChange: (open: boolean) => void;
  onCreateProjectNameChange: (value: string) => void;
  onSubmitCreateProject: (event: FormEvent<HTMLFormElement>) => void;
  createProjectCodingAgent?: ReturnType<typeof useProjectCreateCodingAgent>;
  workspacePicker: ReturnType<typeof useDirectoryPicker>;
  renameTarget: { key: string; name: string } | null;
  onCloseRenameTarget: () => void;
  moveTarget: { key: string; name: string; pinned: boolean } | null;
  moveProjects: Project[];
  moveProjectsLoading: boolean;
  selectedMoveProjectId: string | null;
  movingSession: boolean;
  moveSessionError: string | null;
  onSelectMoveProjectId: (projectId: string) => void;
  onCloseMoveTarget: () => void;
  onConfirmMoveSession: (projectId?: string) => void;
  deleteKey: string | null;
  onCloseDeleteKey: () => void;
  onConfirmDeleteKey: (key: string) => void;
  items: SessionMetadata[];
  renameProjectId: string | null;
  renameProjectDraft: string;
  renameProjectTarget: Project | undefined;
  onCloseRenameProject: () => void;
  onRenameProjectDraftChange: (value: string) => void;
  onConfirmRenameProject: () => void;
  removeProjectId: string | null;
  removeProjectTarget: Project | undefined;
  onCloseRemoveProject: () => void;
  onConfirmRemoveProject: (project: Project) => void;
  m: ReturnType<typeof messages>;
}) {
  const sb = m.sidebar;
  const sess = m.sessions;
  const projectsText = m.projectsPage;
  const wd = m.chat.workingDirectory;
  const inferredFolderName = useMemo(() => directoryName(createProjectWorkspace), [createProjectWorkspace]);
  const canSubmitCreateProject = Boolean(createProjectName.trim() || inferredFolderName);
  const moveContentRef = useRef<HTMLDivElement>(null);

  const selectedMoveIndex = useMemo(
    () => moveProjects.findIndex((project) => project.id === selectedMoveProjectId),
    [moveProjects, selectedMoveProjectId],
  );

  const handleConfirmMoveProject = useCallback(
    (project: Project) => {
      if (movingSession) return;
      onSelectMoveProjectId(project.id);
      onConfirmMoveSession(project.id);
    },
    [movingSession, onConfirmMoveSession, onSelectMoveProjectId],
  );

  const {
    activeIndex: activeMoveIndex,
    registerItem: registerMoveItem,
    handleKeyDown: handleMoveKeyDown,
    handleOptionPointerHover: handleMovePointerHover,
  } = useListKeyboardNavigation({
    items: moveProjects,
    isOpen: moveTarget !== null,
    selectedIndex: selectedMoveIndex,
    isDisabled: () => movingSession,
    onSelect: handleConfirmMoveProject,
  });

  useEffect(() => {
    if (moveTarget === null || activeMoveIndex < 0) return;
    const activeProject = moveProjects[activeMoveIndex];
    if (activeProject && activeProject.id !== selectedMoveProjectId) {
      onSelectMoveProjectId(activeProject.id);
    }
  }, [activeMoveIndex, moveProjects, moveTarget, onSelectMoveProjectId, selectedMoveProjectId]);

  return (
    <>
      <Dialog.Root
        open={createProjectOpen}
        onOpenChange={onCreateProjectOpenChange}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-[80] bg-scrim" />
          <Dialog.Content className="xopc-dialog-content fixed left-1/2 top-1/2 z-[90] flex h-[min(30rem,calc(100vh-2rem))] w-[min(36rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-edge bg-surface-overlay shadow-float focus:outline-none">
            <div className="shrink-0 border-b border-edge px-5 py-4">
              <Dialog.Title className="text-base font-semibold text-fg">{projectsText.createTitle}</Dialog.Title>
              <Dialog.Description className="mt-1 text-sm text-fg-muted">
                {projectsText.createDescription}
              </Dialog.Description>
            </div>
            <form onSubmit={onSubmitCreateProject} className="flex min-h-0 flex-1 flex-col">
              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
                <label className="grid gap-1.5 text-sm font-medium text-fg">
                  {inferredFolderName ? projectsText.projectNameOptional : projectsText.projectName}
                  <input
                    autoFocus
                    className="h-10 rounded-lg border border-edge bg-surface-base px-3 font-normal outline-none focus:border-accent focus:ring-2 focus:ring-accent/20"
                    value={createProjectName}
                    onChange={(event) => onCreateProjectNameChange(event.target.value)}
                    placeholder={inferredFolderName ? projectsText.projectNameFolderFallback.replace('{{folder}}', inferredFolderName) : undefined}
                    maxLength={160}
                  />
                </label>
                {!isCloudModeEnabled() ? (
                <div className="grid gap-1.5 text-sm">
                  <span className="font-medium text-fg">{projectsText.workspaceRoot}</span>
                  <button
                    type="button"
                    className="flex min-h-12 w-full items-center gap-3 rounded-lg border border-edge bg-surface-base px-3 py-2 text-left outline-none transition-colors hover:bg-surface-hover focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20 disabled:cursor-not-allowed disabled:opacity-60"
                    onClick={workspacePicker.pick}
                    disabled={creatingProject || workspacePicker.picking}
                  >
                    {workspacePicker.picking
                      ? <Loader2 className="size-5 shrink-0 animate-spin text-accent" aria-hidden />
                      : <FolderOpen className="size-5 shrink-0 text-accent" aria-hidden />}
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium text-fg">
                        {createProjectWorkspace ? wd.chooseFolder : wd.selectWorkingDirectory}
                      </span>
                      <span
                        className={cn(
                          'mt-0.5 block truncate font-mono text-xs font-normal',
                          createProjectWorkspace ? 'text-fg-muted' : 'text-fg-subtle',
                        )}
                        title={createProjectWorkspace || undefined}
                      >
                        {createProjectWorkspace || projectsText.workspaceSelectionPlaceholder}
                      </span>
                    </span>
                  </button>
                  <p className="text-xs font-normal text-fg-muted">{projectsText.workspaceSelectionHint}</p>
                  {createProjectCodingAgent?.showCodingAgentPicker ? (
                    <label className="mt-1.5 grid gap-1.5 text-sm font-medium text-fg">
                      {projectsText.codingAgentLabel}
                      <Select
                        value={createProjectCodingAgent.selectedAgentId}
                        aria-label={projectsText.codingAgentLabel}
                        onChange={(event) => createProjectCodingAgent.setSelectedAgentId(event.target.value)}
                      >
                        {createProjectCodingAgent.codingAgentOptions.map((agent) => (
                          <SelectOption key={agent.id} value={agent.id}>
                            {agentListDisplayName(agent, m.agentsSettings)}
                          </SelectOption>
                        ))}
                      </Select>
                      <p className="text-xs font-normal text-fg-muted">{projectsText.codingAgentHint}</p>
                    </label>
                  ) : null}
                </div>
                ) : null}
                {createProjectError ? (
                  <p className="rounded-lg bg-danger-soft px-3 py-2 text-xs text-danger" role="alert">
                    {createProjectError}
                  </p>
                ) : null}
              </div>
              <div className="flex shrink-0 justify-end gap-2 border-t border-edge px-5 py-4">
                <Dialog.Close asChild>
                  <Button type="button" variant="ghost" disabled={creatingProject}>{projectsText.cancel}</Button>
                </Dialog.Close>
                <Button
                  type="submit"
                  variant="primary"
                  disabled={creatingProject || !canSubmitCreateProject}
                >
                  {creatingProject ? projectsText.creating : projectsText.create}
                </Button>
              </div>
            </form>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {!isCloudModeEnabled() && !workspacePicker.hasNativePicker && workspacePicker.modalOpen ? (
        <Suspense fallback={null}>
          <WorkingDirectoryPickerModal
            open={workspacePicker.modalOpen}
            onOpenChange={workspacePicker.setModalOpen}
            initialAbsolutePath={createProjectWorkspace || undefined}
            onConfirm={workspacePicker.confirmPick}
            wd={wd}
          />
        </Suspense>
      ) : null}

      {renameTarget ? (
        <SessionRenameDialog
          key={renameTarget.key}
          conversationId={renameTarget.key}
          initialName={renameTarget.name}
          onClose={onCloseRenameTarget}
        />
      ) : null}

      <Dialog.Root
        open={moveTarget !== null}
        onOpenChange={(open) => {
          if (!open && !movingSession) onCloseMoveTarget();
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-[70] bg-scrim" />
          <Dialog.Content
            ref={moveContentRef}
            tabIndex={-1}
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              moveContentRef.current?.focus();
            }}
            onKeyDown={handleMoveKeyDown}
            className="xopc-dialog-content fixed left-1/2 top-1/2 z-[80] flex h-[min(28rem,calc(100vh-2rem))] w-[min(28rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-edge bg-surface-overlay shadow-float focus:outline-none"
          >
            <div className="shrink-0 border-b border-edge px-5 py-4">
              <Dialog.Title className="text-base font-semibold text-fg">{sb.taskMoveToProjectTitle}</Dialog.Title>
              <Dialog.Description className="mt-1 text-sm text-fg-muted">
                {moveTarget ? interpolate(sb.taskMoveToProjectDescription, { name: moveTarget.name }) : ''}
              </Dialog.Description>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
              {moveProjectsLoading && moveProjects.length === 0 ? (
                <div className="space-y-2 px-2 py-1" aria-busy="true">
                  <Skeleton className="h-10 w-full rounded-lg" />
                  <Skeleton className="h-10 w-full rounded-lg" />
                  <Skeleton className="h-10 w-full rounded-lg" />
                </div>
              ) : moveProjects.length === 0 ? (
                <p className="px-2 py-6 text-center text-sm text-fg-muted">{sb.taskMoveToProjectEmpty}</p>
              ) : (
                <div className="flex flex-col gap-1" role="listbox" aria-label={sb.taskMoveToProjectTitle}>
                  {moveProjects.map((project, idx) => {
                    const selected = selectedMoveProjectId === project.id;
                    const isActive = idx === activeMoveIndex;
                    const workspace = project.effectiveWorkspaceRoot?.trim() || project.workspaceRoot?.trim() || '';
                    return (
                      <button
                        key={project.id}
                        ref={registerMoveItem(idx)}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        data-list-option="true"
                        data-active={isActive ? 'true' : undefined}
                        disabled={movingSession}
                        className={cn(
                          'flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left transition-colors',
                          selected
                            ? 'bg-accent-soft text-fg ring-1 ring-accent'
                            : 'text-fg-muted hover:bg-surface-hover hover:text-fg',
                          isActive && !selected && 'bg-surface-hover text-fg ring-1 ring-inset ring-accent/45',
                          'disabled:cursor-not-allowed disabled:opacity-60',
                        )}
                        onMouseMove={() => handleMovePointerHover(idx)}
                        onClick={() => onSelectMoveProjectId(project.id)}
                        onDoubleClick={() => {
                          onSelectMoveProjectId(project.id);
                          onConfirmMoveSession(project.id);
                        }}
                      >
                        <Folder className="size-4 shrink-0 text-fg-subtle" strokeWidth={1.75} aria-hidden />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium text-fg">{project.name}</span>
                          {workspace ? (
                            <span className="block truncate font-mono text-xs text-fg-subtle" title={workspace}>
                              {workspace}
                            </span>
                          ) : null}
                        </span>
                        {selected ? (
                          <Check className="size-4 shrink-0 text-accent" strokeWidth={2} aria-hidden />
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              )}
              {moveSessionError ? (
                <p className="mx-2 mt-3 rounded-lg bg-danger-soft px-3 py-2 text-xs text-danger" role="alert">
                  {moveSessionError}
                </p>
              ) : null}
            </div>
            <div className="flex shrink-0 justify-end gap-2 border-t border-edge px-5 py-4">
              <Button type="button" variant="secondary" disabled={movingSession} onClick={onCloseMoveTarget}>
                {sb.taskRenameCancel}
              </Button>
              <Button
                type="button"
                variant="primary"
                disabled={movingSession || !selectedMoveProjectId}
                onClick={() => onConfirmMoveSession()}
              >
                {movingSession ? <Loader2 className="mr-1.5 size-3.5 animate-spin" aria-hidden /> : null}
                {sb.taskMoveToProject}
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root open={deleteKey !== null} onOpenChange={(open) => !open && onCloseDeleteKey()}>
        <Dialog.Portal>
          <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-[60] bg-scrim" />
          <Dialog.Content className="xopc-dialog-content fixed left-1/2 top-1/2 z-[60] w-[min(100%-2rem,24rem)] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-edge bg-surface-overlay p-4 shadow-popover dark:border-edge">
            <Dialog.Title className="text-base font-semibold text-fg">{sess.deleteSessionTitle}</Dialog.Title>
            <p className="mt-2 text-sm text-fg-muted">
              {deleteKey
                ? interpolate(sess.deleteSessionMessage, {
                    name: items.find((x) => x.key === deleteKey)?.name?.trim() || m.chat.newSession,
                  })
                : ''}
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={onCloseDeleteKey}>
                {sess.cancel}
              </Button>
              <Button
                type="button"
                variant="primary"
                className="bg-red-600 hover:bg-red-700"
                onClick={() => {
                  if (deleteKey) onConfirmDeleteKey(deleteKey);
                  onCloseDeleteKey();
                }}
              >
                {sess.delete}
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root open={renameProjectId !== null} onOpenChange={(open) => !open && onCloseRenameProject()}>
        <Dialog.Portal>
          <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-[60] bg-scrim" />
          <Dialog.Content className="xopc-dialog-content fixed left-1/2 top-1/2 z-[60] w-[min(100%-2rem,24rem)] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-edge bg-surface-overlay p-4 shadow-popover dark:border-edge">
            <Dialog.Title className="text-base font-semibold text-fg">{sb.projectRenameTitle}</Dialog.Title>
            <label className="mt-3 block text-xs font-medium text-fg-subtle" htmlFor="sidebar-project-rename-input">
              {sb.projectRenamePlaceholder}
            </label>
            <input
              id="sidebar-project-rename-input"
              type="text"
              value={renameProjectDraft}
              onChange={(e) => onRenameProjectDraftChange(e.target.value)}
              className={cn(
                'mt-1.5 w-full rounded-lg border border-edge bg-surface-base px-3 py-2 text-sm text-fg',
                formControlBorderFocusClass,
                'dark:border-edge',
              )}
              placeholder={renameProjectTarget?.name ?? ''}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  onConfirmRenameProject();
                }
              }}
            />
            <div className="mt-4 flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={onCloseRenameProject}>
                {sb.taskRenameCancel}
              </Button>
              <Button
                type="button"
                variant="primary"
                onClick={onConfirmRenameProject}
                disabled={!renameProjectDraft.trim()}
              >
                {sb.taskRenameSave}
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root open={removeProjectId !== null} onOpenChange={(open) => !open && onCloseRemoveProject()}>
        <Dialog.Portal>
          <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-[60] bg-scrim" />
          <Dialog.Content className="xopc-dialog-content fixed left-1/2 top-1/2 z-[60] w-[min(100%-2rem,26rem)] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-edge bg-surface-overlay p-4 shadow-popover dark:border-edge">
            <Dialog.Title className="text-base font-semibold text-fg">{sb.projectRemoveTitle}</Dialog.Title>
            <p className="mt-2 text-sm leading-relaxed text-fg-muted">
              {removeProjectTarget
                ? interpolate(sb.projectRemoveMessage, { name: removeProjectTarget.name })
                : ''}
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={onCloseRemoveProject}>
                {sess.cancel}
              </Button>
              <Button
                type="button"
                variant="primary"
                className="bg-red-600 hover:bg-red-700"
                onClick={() => {
                  if (removeProjectTarget) onConfirmRemoveProject(removeProjectTarget);
                  onCloseRemoveProject();
                }}
              >
                {sb.projectRemove}
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
