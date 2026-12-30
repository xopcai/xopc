import * as Dialog from '@radix-ui/react-dialog';
import * as Popover from '@radix-ui/react-popover';
import { Check, ChevronDown, Folder, FolderPlus, Plus, Search, Settings } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { DirectoryPickerPathField } from '@/features/fs/directory-picker-path-field';
import {
  createProject,
  fetchProjects,
  type Project,
  type ProjectWithDetails,
} from '@/features/projects/api';
import type { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { useResolvedPopoverPortalContainer } from '@/lib/settings-shell-layer-context';
import { useListKeyboardNavigation } from '@/lib/use-list-keyboard-navigation';

import {
  directoryName,
  getMissingWorkspaceRoot,
  interpolate,
  projectRecentTime,
  projectSearchText,
  statusTone,
} from './project-detail-shared';

export function ProjectSwitcher({
  currentProject,
  pm,
  projectsText,
  wd,
}: {
  currentProject: ProjectWithDetails;
  pm: ReturnType<typeof messages>['projectDetailPage'];
  projectsText: ReturnType<typeof messages>['projectsPage'];
  wd: ReturnType<typeof messages>['chat']['workingDirectory'];
}) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [triggerElement, setTriggerElement] = useState<HTMLButtonElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const portalContainer = useResolvedPopoverPortalContainer(triggerElement);
  const [projects, setProjects] = useState<Project[]>([currentProject]);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [createMode, setCreateMode] = useState<'new' | 'directory'>('new');
  const [name, setName] = useState('');
  const [workspaceRoot, setWorkspaceRoot] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [missingWorkspaceRoot, setMissingWorkspaceRoot] = useState<string | null>(null);

  const loadProjects = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetchProjects({ limit: 100 });
      setProjects((items) => {
        const byId = new Map<string, Project>();
        byId.set(currentProject.id, currentProject);
        for (const item of items) byId.set(item.id, item);
        for (const item of res.items) byId.set(item.id, item);
        return Array.from(byId.values());
      });
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [currentProject]);

  useEffect(() => {
    setProjects((items) => {
      const rest = items.filter((item) => item.id !== currentProject.id);
      return [currentProject, ...rest];
    });
  }, [currentProject]);

  useEffect(() => {
    if (!open) return;
    void loadProjects();
  }, [loadProjects, open]);

  const filteredProjects = useMemo(() => {
    const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return projects
      .filter((project) => project.id !== currentProject.id)
      .filter((project) => {
        if (tokens.length === 0) return true;
        const haystack = projectSearchText(project);
        return tokens.every((token) => haystack.includes(token));
      })
      .sort((a, b) => projectRecentTime(b) - projectRecentTime(a));
  }, [currentProject.id, projects, query]);

  const statusLabel = (project: Project) => pm.statuses[project.status] ?? project.status;
  const subtitle = (project: Project) =>
    project.description?.trim()
    || project.brief?.trim()
    || project.workspaceRoot?.trim()
    || pm.common.defaultWorkspace;

  const openCreateDialog = (mode: 'new' | 'directory') => {
    setCreateMode(mode);
    setName('');
    setWorkspaceRoot('');
    setCreateError(null);
    setCreateOpen(true);
    setOpen(false);
  };

  const submitCreate = useCallback(async (options: { createWorkspaceRoot?: boolean } = {}) => {
    const trimmedWorkspace = workspaceRoot.trim();
    const trimmedName = name.trim() || (createMode === 'directory' ? directoryName(trimmedWorkspace) : '');
    if (!trimmedName) return;
    setCreating(true);
    setCreateError(null);
    setMissingWorkspaceRoot(null);
    try {
      const project = await createProject({
        name: trimmedName,
        ...(trimmedWorkspace ? { workspaceRoot: trimmedWorkspace } : {}),
        ...(options.createWorkspaceRoot ? { createWorkspaceRoot: true } : {}),
      });
      setCreateOpen(false);
      setName('');
      setWorkspaceRoot('');
      window.dispatchEvent(new CustomEvent('project-updated', { detail: { id: project.id } }));
      setProjects((items) => [project, ...items.filter((item) => item.id !== project.id)]);
      navigate(`/projects/${encodeURIComponent(project.id)}`);
    } catch (err) {
      const missingRoot = getMissingWorkspaceRoot(err);
      if (missingRoot) {
        setMissingWorkspaceRoot(missingRoot);
        setCreateOpen(false);
      } else {
        setCreateError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setCreating(false);
    }
  }, [createMode, name, navigate, workspaceRoot]);

  const onCreate = useCallback((event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submitCreate();
  }, [submitCreate]);

  const createMissingWorkspaceAndProject = useCallback(() => {
    void submitCreate({ createWorkspaceRoot: true });
  }, [submitCreate]);

  const returnToCreateFromMissingWorkspace = useCallback(() => {
    setMissingWorkspaceRoot(null);
    setCreateOpen(true);
  }, []);

  const onWorkspaceChange = (next: string) => {
    setWorkspaceRoot(next);
    if (createMode === 'directory' && !name.trim()) {
      setName(directoryName(next));
    }
  };

  const navigableProjects = useMemo(
    () => [currentProject, ...filteredProjects],
    [currentProject, filteredProjects],
  );

  const handleSelectProject = useCallback(
    (project: Project) => {
      setOpen(false);
      setQuery('');
      if (project.id !== currentProject.id) {
        navigate(`/projects/${encodeURIComponent(project.id)}`);
      }
    },
    [currentProject.id, navigate],
  );

  const {
    activeIndex: activeProjectIndex,
    registerItem: registerProjectItem,
    handleKeyDown: handleProjectKeyDown,
    handleOptionPointerHover: handleProjectPointerHover,
  } = useListKeyboardNavigation({
    items: navigableProjects,
    isOpen: open,
    selectedIndex: query.trim() && filteredProjects.length > 0 ? 1 : 0,
    resetKey: query,
    onSelect: handleSelectProject,
  });

  const projectRow = (project: Project, current: boolean, navIndex: number) => {
    const isActive = navIndex === activeProjectIndex;
    return (
      <button
        key={project.id}
        ref={registerProjectItem(navIndex)}
        type="button"
        role="option"
        aria-selected={current}
        data-list-option="true"
        data-active={isActive ? 'true' : undefined}
        className={cn(
          'grid w-full grid-cols-[1rem_minmax(0,1fr)_auto] items-center gap-2 rounded-md p-2 text-left hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40',
          current && 'bg-accent-soft/55 hover:bg-accent-soft/70',
          isActive && 'bg-surface-hover ring-1 ring-inset ring-accent/45',
        )}
        onMouseMove={() => handleProjectPointerHover(navIndex)}
        onClick={() => handleSelectProject(project)}
      >
        <Check className={cn('size-4 text-accent-fg', !current && 'invisible')} aria-hidden />
        <span className="min-w-0">
          <span className="block truncate text-sm font-medium text-fg">{project.name}</span>
          <span className="block truncate text-xs text-fg-muted">{subtitle(project)}</span>
        </span>
        <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium', statusTone(project.status))}>
          {statusLabel(project)}
        </span>
      </button>
    );
  };

  return (
    <>
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger asChild>
          <button
            ref={setTriggerElement}
            type="button"
            className="group flex max-w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1 text-left hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
            aria-label={pm.projectSwitcher.switchProject}
            title={pm.projectSwitcher.switchProject}
          >
            <span className="min-w-0">
              <span className="flex min-w-0 items-center gap-2">
                <h1 className="truncate text-base font-semibold tracking-tight text-fg">{currentProject.name}</h1>
                <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium', statusTone(currentProject.status))}>
                  {statusLabel(currentProject)}
                </span>
              </span>
              <span className="block truncate text-xs text-fg-muted">{subtitle(currentProject)}</span>
            </span>
            <ChevronDown className="size-4 shrink-0 text-fg-subtle transition-transform group-data-[state=open]:rotate-180" aria-hidden />
          </button>
        </Popover.Trigger>
        <Popover.Portal container={portalContainer ?? undefined}>
          <Popover.Content
            side="bottom"
            align="start"
            sideOffset={6}
            className="z-[70] w-[min(26rem,calc(100vw-2rem))] overflow-hidden rounded-xl border border-edge bg-surface-overlay p-1.5 shadow-popover outline-none"
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              searchInputRef.current?.focus();
            }}
            onKeyDown={handleProjectKeyDown}
          >
            <label className="relative block">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-fg-subtle" aria-hidden />
              <input
                ref={searchInputRef}
                type="search"
                className="h-9 w-full rounded-lg border border-edge bg-surface-base pl-9 pr-3 text-sm text-fg outline-none placeholder:text-fg-muted focus:border-accent"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={pm.projectSwitcher.searchPlaceholder}
                aria-label={pm.projectSwitcher.searchPlaceholder}
              />
            </label>

            <div role="listbox" className="mt-1 max-h-[min(54vh,24rem)] overflow-y-auto overscroll-y-contain touch-pan-y pr-0.5 [scrollbar-gutter:stable]">
              <div className="px-2 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">
                {pm.projectSwitcher.current}
              </div>
              {projectRow(currentProject, true, 0)}

              <div className="px-2 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">
                {pm.projectSwitcher.recent}
              </div>
              {loadError ? (
                <div className="p-2 text-xs text-red-600 dark:text-red-400">{loadError}</div>
              ) : null}
              {loading && filteredProjects.length === 0 ? (
                <div className="space-y-2 p-2" aria-busy="true" aria-label={pm.projectSwitcher.loading}>
                  <Skeleton className="h-9 w-full rounded-md" />
                  <Skeleton className="h-9 w-full rounded-md" />
                </div>
              ) : null}
              {!loading && filteredProjects.length === 0 ? (
                <div className="px-2 py-3 text-center text-xs text-fg-muted">{pm.projectSwitcher.noMatches}</div>
              ) : null}
              {filteredProjects.map((project, idx) => projectRow(project, false, idx + 1))}
            </div>

            <div className="mt-1 border-t border-edge-subtle pt-1">
              <button
                type="button"
                className="flex h-9 w-full items-center gap-2 rounded-md px-2 text-left text-sm text-fg hover:bg-surface-hover"
                onClick={() => openCreateDialog('new')}
              >
                <Plus className="size-4 text-fg-muted" aria-hidden />
                <span className="min-w-0 truncate">{pm.projectSwitcher.newProject}</span>
              </button>
              <button
                type="button"
                className="flex h-9 w-full items-center gap-2 rounded-md px-2 text-left text-sm text-fg hover:bg-surface-hover"
                onClick={() => openCreateDialog('directory')}
              >
                <Folder className="size-4 text-fg-muted" aria-hidden />
                <span className="min-w-0 truncate">{pm.projectSwitcher.openDirectory}</span>
              </button>
              <button
                type="button"
                className="flex h-9 w-full items-center gap-2 rounded-md px-2 text-left text-sm text-fg hover:bg-surface-hover"
                onClick={() => {
                  setOpen(false);
                  navigate('/projects');
                }}
              >
                <Settings className="size-4 text-fg-muted" aria-hidden />
                <span className="min-w-0 truncate">{pm.projectSwitcher.manageProjects}</span>
              </button>
            </div>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>

      <Dialog.Root open={createOpen} onOpenChange={(next) => !creating && setCreateOpen(next)}>
        <Dialog.Portal>
          <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-[80] bg-scrim" />
          <Dialog.Content className="xopc-dialog-content fixed left-1/2 top-1/2 z-[90] flex h-[min(32rem,calc(100vh-2rem))] w-[min(40rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-edge bg-surface-overlay shadow-float focus:outline-none">
            <div className="shrink-0 border-b border-edge px-5 py-4">
              <Dialog.Title className="text-base font-semibold text-fg">
                {createMode === 'directory' ? pm.projectSwitcher.createFromDirectoryTitle : projectsText.createTitle}
              </Dialog.Title>
              <Dialog.Description className="mt-1 text-sm text-fg-muted">
                {createMode === 'directory' ? pm.projectSwitcher.createFromDirectoryDescription : projectsText.createDescription}
              </Dialog.Description>
            </div>
            <form onSubmit={onCreate} className="flex min-h-0 flex-1 flex-col">
              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
                {createError ? (
                  <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-700 dark:text-red-300">
                    {createError}
                  </div>
                ) : null}
                <label className="grid gap-1.5 text-sm">
                  <span className="font-medium text-fg-muted">{projectsText.projectName}</span>
                  <input
                    className="min-h-10 rounded-md border border-edge bg-surface-base px-3 text-sm text-fg outline-none placeholder:text-fg-muted focus:border-accent"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    placeholder="xopc"
                  />
                </label>
                <div className="grid gap-1.5 text-sm">
                  <span className="font-medium text-fg-muted">{projectsText.workspaceRoot}</span>
                  <DirectoryPickerPathField
                    value={workspaceRoot}
                    onChange={onWorkspaceChange}
                    disabled={creating}
                    wd={wd}
                    placeholder={projectsText.workspacePlaceholder}
                    inputClassName="min-h-10 rounded-md border border-edge bg-surface-base px-3 text-sm text-fg outline-none placeholder:text-fg-muted focus:border-accent"
                  />
                  <p className="text-xs text-fg-muted">{projectsText.workspaceHint}</p>
                </div>
              </div>
              <div className="flex shrink-0 justify-end gap-2 border-t border-edge px-5 py-4">
                <Dialog.Close asChild>
                  <Button type="button" variant="ghost" className="rounded-lg" disabled={creating}>
                    {projectsText.cancel}
                  </Button>
                </Dialog.Close>
                <Button
                  type="submit"
                  variant="primary"
                  className="rounded-lg"
                  disabled={creating || !(name.trim() || (createMode === 'directory' && directoryName(workspaceRoot)))}
                >
                  <Plus className="size-4" aria-hidden />
                  {projectsText.create}
                </Button>
              </div>
            </form>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root open={Boolean(missingWorkspaceRoot)} onOpenChange={(next) => {
        if (!next) setMissingWorkspaceRoot(null);
      }}>
        <Dialog.Portal>
          <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-[100] bg-scrim" />
          <Dialog.Content className="xopc-dialog-content fixed left-1/2 top-1/2 z-[110] flex w-[min(30rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-edge bg-surface-overlay shadow-float focus:outline-none">
            <div className="border-b border-edge px-5 py-4">
              <Dialog.Title className="text-base font-semibold text-fg">{projectsText.workspaceMissingTitle}</Dialog.Title>
              <Dialog.Description className="mt-1 text-sm leading-6 text-fg-muted">
                {missingWorkspaceRoot
                  ? interpolate(projectsText.workspaceMissingDescription, { workspace: missingWorkspaceRoot })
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
              <Button type="button" variant="ghost" className="rounded-lg" onClick={returnToCreateFromMissingWorkspace} disabled={creating}>
                {projectsText.workspaceMissingBack}
              </Button>
              <Button type="button" variant="primary" className="rounded-lg" onClick={createMissingWorkspaceAndProject} disabled={creating}>
                <FolderPlus className="size-4" aria-hidden />
                {projectsText.workspaceMissingCreate}
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
