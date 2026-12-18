import { File, Folder, Search, X } from 'lucide-react';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react';

import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { RefreshButton } from '@/components/ui/refresh-button';
import { Skeleton } from '@/components/ui/skeleton';
import { inferMimeTypeFromFileName } from '@/features/chat/attachments/attachment-utils-core';
import { showComposerNotification } from '@/features/chat/composer/composer-notifications';
import { FileTree } from '@/features/file-tree/file-tree';
import type { FileTreeAction, TreeEntry } from '@/features/file-tree/file-tree-types';
import { detectPreviewFileType, getPreviewFileName, readModeForPreviewType } from '@/features/preview-runtime';
import {
  fetchProjectFiles,
  searchProjectFiles,
  type ProjectFileSearchEntry,
  type ProjectRootFileResource,
  type ProjectWithDetails,
} from '@/features/projects/api';
import { runFileShellAction } from '@/features/workspace/run-file-shell-action';
import {
  deleteWorkspaceFile,
  downloadBinaryFile,
  downloadTextFile,
  fetchWorkspaceFileBlob,
  readWorkspaceFile,
  uploadWorkspaceFile,
} from '@/features/workspace/workspace-api';
import { WorkspaceOpenLocationMenu } from '@/features/workspace/workspace-open-location-menu';
import type { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { copyTextToClipboard } from '@/lib/copy-to-clipboard';

import {
  clampProjectFilesPanelWidth,
  mergeProjectFileChildren,
  projectFileEntriesToTreeEntries,
  readProjectFilesPanelWidth,
  writeProjectFilesPanelWidth,
  type TabId,
} from './project-detail-shared';

const WorkspaceFilePreviewPanel = lazy(() =>
  import('@/features/workspace/workspace-file-preview-dialog').then((m) => ({
    default: m.WorkspaceFilePreviewPanel,
  })),
);

export function ProjectFilesTab({
  project,
  projectRootFileResource,
  selectedAgentId,
  msg,
  pm,
  onNavigateTab,
}: {
  project: ProjectWithDetails;
  projectRootFileResource: ProjectRootFileResource | null;
  selectedAgentId: string;
  msg: ReturnType<typeof messages>;
  pm: ReturnType<typeof messages>['projectDetailPage'];
  onNavigateTab: (tab: TabId) => void;
}) {
  const [projectFileTree, setProjectFileTree] = useState<TreeEntry[]>([]);
  const loadedProjectFileDirsRef = useRef<Set<string>>(new Set());
  const [previewFilePath, setPreviewFilePath] = useState<string | null>(null);
  const [pendingTrashFile, setPendingTrashFile] = useState<TreeEntry | null>(null);
  const [pendingDeleteFile, setPendingDeleteFile] = useState<TreeEntry | null>(null);
  const [projectFilesPanelWidth, setProjectFilesPanelWidth] = useState(readProjectFilesPanelWidth);
  const [projectFilesPanelResizing, setProjectFilesPanelResizing] = useState(false);
  const [projectFileSearchOpen, setProjectFileSearchOpen] = useState(false);
  const [projectFileSearchQuery, setProjectFileSearchQuery] = useState('');
  const [projectFileSearchResults, setProjectFileSearchResults] = useState<ProjectFileSearchEntry[]>([]);
  const [projectFileSearchLoading, setProjectFileSearchLoading] = useState(false);
  const [projectFileSearchError, setProjectFileSearchError] = useState<string | null>(null);
  const [filesLoading, setFilesLoading] = useState(false);
  const [filesError, setFilesError] = useState<string | null>(null);

  const refreshProjectFiles = useCallback(async () => {
    if (!project.effectiveWorkspaceRoot?.trim()) {
      setProjectFileTree([]);
      loadedProjectFileDirsRef.current.clear();
      setFilesError(null);
      return;
    }
    setFilesLoading(true);
    setFilesError(null);
    loadedProjectFileDirsRef.current.clear();
    try {
      const result = await fetchProjectFiles(project.id, '');
      setProjectFileTree(projectFileEntriesToTreeEntries(result.entries));
      loadedProjectFileDirsRef.current.add('');
    } catch (err) {
      setProjectFileTree([]);
      loadedProjectFileDirsRef.current.clear();
      setFilesError(err instanceof Error ? err.message : String(err));
    } finally {
      setFilesLoading(false);
    }
  }, [project.effectiveWorkspaceRoot, project.id]);

  const loadProjectFileChildren = useCallback(
    async (dirPath: string) => {
      if (!project.effectiveWorkspaceRoot?.trim() || loadedProjectFileDirsRef.current.has(dirPath)) return;
      loadedProjectFileDirsRef.current.add(dirPath);
      setFilesError(null);
      try {
        const result = await fetchProjectFiles(project.id, dirPath);
        setProjectFileTree((current) =>
          mergeProjectFileChildren(current, dirPath, projectFileEntriesToTreeEntries(result.entries)),
        );
      } catch (err) {
        loadedProjectFileDirsRef.current.delete(dirPath);
        setFilesError(err instanceof Error ? err.message : String(err));
      }
    },
    [project.effectiveWorkspaceRoot, project.id],
  );

  const refreshProjectFileDirectory = useCallback(async (dirPath: string) => {
    if (!project.effectiveWorkspaceRoot?.trim()) return;
    const result = await fetchProjectFiles(project.id, dirPath);
    const entries = projectFileEntriesToTreeEntries(result.entries);
    if (dirPath) {
      setProjectFileTree((current) => mergeProjectFileChildren(current, dirPath, entries));
    } else {
      setProjectFileTree(entries);
    }
    loadedProjectFileDirsRef.current.add(dirPath);
  }, [project.effectiveWorkspaceRoot, project.id]);

  useEffect(() => {
    setPreviewFilePath(null);
    void refreshProjectFiles();
  }, [project.id, refreshProjectFiles]);

  const normalizedProjectFileSearchQuery = projectFileSearchQuery.trim();

  useEffect(() => {
    if (!projectFileSearchOpen || !normalizedProjectFileSearchQuery) {
      setProjectFileSearchResults([]);
      setProjectFileSearchLoading(false);
      setProjectFileSearchError(null);
      return;
    }
    let cancelled = false;
    setProjectFileSearchLoading(true);
    setProjectFileSearchError(null);
    setProjectFileSearchResults([]);
    const timer = window.setTimeout(() => {
      void searchProjectFiles(project.id, normalizedProjectFileSearchQuery, 50)
        .then((entries) => {
          if (!cancelled) setProjectFileSearchResults(entries);
        })
        .catch((err) => {
          if (!cancelled) setProjectFileSearchError(err instanceof Error ? err.message : String(err));
        })
        .finally(() => {
          if (!cancelled) setProjectFileSearchLoading(false);
        });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [normalizedProjectFileSearchQuery, project.id, projectFileSearchOpen]);

  const handleProjectFileAction = useCallback(
    async (action: FileTreeAction, entry: TreeEntry, appPath?: string) => {
      const pid = project.id;
      switch (action) {
        case 'preview':
          if (!entry.isDirectory) setPreviewFilePath(entry.path);
          break;
        case 'download':
          if (entry.isDirectory) return;
          try {
            const fileName = getPreviewFileName(entry.path);
            if (readModeForPreviewType(detectPreviewFileType(fileName)) !== 'text') {
              const blob = await fetchWorkspaceFileBlob(entry.path, { projectId: pid });
              const mime = inferMimeTypeFromFileName(fileName) ?? 'application/octet-stream';
              downloadBinaryFile(fileName, await blob.arrayBuffer(), mime);
            } else {
              const { content } = await readWorkspaceFile(entry.path, { projectId: pid });
              downloadTextFile(fileName, content);
            }
          } catch (err) {
            showComposerNotification('warning', err instanceof Error ? err.message : String(err), undefined, { duration: 4000 });
          }
          break;
        case 'copyPath':
          try {
            const ok = await copyTextToClipboard(entry.path);
            if (ok) showComposerNotification('success', msg.workspace.pathCopied, undefined, { duration: 2500 });
          } catch {
            showComposerNotification('warning', msg.clipboard.copyFailed, undefined, { duration: 4000 });
          }
          break;
        case 'openDefault':
          await runFileShellAction(
            () => window.electronAPI?.shell?.openFileResource?.(entry.fileId),
            msg.workspace.openFileFailed,
          );
          break;
        case 'openWith':
          await runFileShellAction(
            () => window.electronAPI?.shell?.chooseAppAndOpenFileResource?.(entry.fileId),
            msg.workspace.openFileFailed,
          );
          break;
        case 'openWithApp':
          if (!appPath) return;
          await runFileShellAction(
            () => window.electronAPI?.shell?.openFileResourceWithApp?.(entry.fileId, appPath),
            msg.workspace.openFileFailed,
          );
          break;
        case 'revealInFolder':
          await runFileShellAction(
            () => window.electronAPI?.shell?.showFileResourceInFolder?.(entry.fileId),
            msg.workspace.revealFileFailed,
          );
          break;
        case 'trash':
          setPendingTrashFile(entry);
          break;
        case 'delete':
          if (!entry.isDirectory) setPendingDeleteFile(entry);
          break;
        default:
          break;
      }
    },
    [
      msg.clipboard.copyFailed,
      msg.workspace.openFileFailed,
      msg.workspace.pathCopied,
      msg.workspace.revealFileFailed,
      project.id,
    ],
  );

  const confirmTrashProjectFile = useCallback(async () => {
    const entry = pendingTrashFile;
    if (!entry) return;
    const result = await window.electronAPI?.shell?.trashFileResource?.(entry.fileId);
    if (!result?.ok) {
      showComposerNotification('warning', result?.error ?? msg.workspace.trashFailed, undefined, { duration: 4000 });
      return;
    }
    if (previewFilePath === entry.path) setPreviewFilePath(null);
    setPendingTrashFile(null);
    await refreshProjectFiles();
    showComposerNotification('success', msg.workspace.trashSuccess, undefined, { duration: 2500 });
  }, [msg.workspace.trashFailed, msg.workspace.trashSuccess, pendingTrashFile, previewFilePath, refreshProjectFiles]);

  const uploadProjectFiles = useCallback(async (files: File[], directory: string) => {
    try {
      await Promise.all(files.map((file) => uploadWorkspaceFile(file, directory, { projectId: project.id })));
      await refreshProjectFileDirectory(directory).catch(() => undefined);
      showComposerNotification(
        'success',
        msg.workspace.uploadSuccess.replace('{{count}}', String(files.length)),
        undefined,
        { duration: 2500 },
      );
    } catch (err) {
      await refreshProjectFileDirectory(directory).catch(() => undefined);
      showComposerNotification(
        'warning',
        `${msg.workspace.uploadFailed}: ${err instanceof Error ? err.message : String(err)}`,
        undefined,
        { duration: 4000 },
      );
    }
  }, [msg.workspace.uploadFailed, msg.workspace.uploadSuccess, project.id, refreshProjectFileDirectory]);

  const confirmDeleteProjectFile = useCallback(async () => {
    const entry = pendingDeleteFile;
    if (!entry) return;
    try {
      await deleteWorkspaceFile(entry.fileId);
      if (previewFilePath === entry.path) setPreviewFilePath(null);
      setPendingDeleteFile(null);
      const separator = entry.path.lastIndexOf('/');
      await refreshProjectFileDirectory(separator < 0 ? '' : entry.path.slice(0, separator)).catch(() => undefined);
      showComposerNotification('success', msg.workspace.deleteSuccess, undefined, { duration: 2500 });
    } catch (err) {
      showComposerNotification(
        'warning',
        `${msg.workspace.deleteFailed}: ${err instanceof Error ? err.message : String(err)}`,
        undefined,
        { duration: 4000 },
      );
    }
  }, [msg.workspace.deleteFailed, msg.workspace.deleteSuccess, pendingDeleteFile, previewFilePath, refreshProjectFileDirectory]);

  const handleProjectFilesResizePointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (!window.matchMedia('(min-width: 1024px)').matches) return;
    event.preventDefault();
    const handle = event.currentTarget;
    const grid = handle.closest<HTMLElement>('[data-project-files-grid]');
    if (!grid) return;
    handle.setPointerCapture(event.pointerId);
    setProjectFilesPanelResizing(true);
    const startX = event.clientX;
    const startWidth = projectFilesPanelWidth;
    const pointerId = event.pointerId;
    let rafId = 0;
    let nextWidth = startWidth;
    let committedWidth = startWidth;
    const applyWidth = () => {
      rafId = 0;
      committedWidth = nextWidth;
      grid.style.setProperty('--project-files-panel-width', `${committedWidth}px`);
    };
    const onMove = (moveEvent: PointerEvent) => {
      nextWidth = clampProjectFilesPanelWidth(startWidth + (moveEvent.clientX - startX));
      if (rafId === 0) {
        rafId = window.requestAnimationFrame(applyWidth);
      }
    };
    const onDone = () => {
      if (rafId !== 0) {
        window.cancelAnimationFrame(rafId);
        applyWidth();
      }
      try {
        handle.releasePointerCapture(pointerId);
      } catch {
        /* ignore */
      }
      setProjectFilesPanelResizing(false);
      setProjectFilesPanelWidth(committedWidth);
      writeProjectFilesPanelWidth(committedWidth);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onDone);
      window.removeEventListener('pointercancel', onDone);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onDone);
    window.addEventListener('pointercancel', onDone);
  }, [projectFilesPanelWidth]);

  return (
    <>
      <section id="project-panel-files" role="tabpanel" aria-labelledby="project-primary-tab-files" className="flex h-full min-h-[28rem] flex-col">
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl bg-surface-panel">
          {project.effectiveWorkspaceRoot ? (
            <div
              data-project-files-grid
              className={cn(
                'grid min-h-0 flex-1 grid-cols-1 overflow-hidden lg:grid-cols-[var(--project-files-panel-width)_8px_minmax(0,1fr)]',
                projectFilesPanelResizing && 'cursor-col-resize select-none',
              )}
              style={{ '--project-files-panel-width': `${projectFilesPanelWidth}px` } as CSSProperties}
            >
              <aside className="flex min-h-0 flex-col border-b border-edge bg-surface-panel lg:border-b-0">
                <div className="flex h-11 items-center gap-1 bg-surface-hover/30 px-3 text-sm">
                  {projectRootFileResource ? (
                    <WorkspaceOpenLocationMenu
                      resourceId={projectRootFileResource.fileId}
                      displayName={projectRootFileResource.name}
                    />
                  ) : null}
                  <div className="ml-auto flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      className={cn(
                        'inline-flex size-7 shrink-0 items-center justify-center rounded-md text-fg-muted hover:bg-surface-hover hover:text-fg',
                        projectFileSearchOpen && 'bg-surface-hover text-fg',
                      )}
                      onClick={() => setProjectFileSearchOpen(true)}
                      aria-label={pm.files.search}
                      title={pm.files.search}
                      aria-pressed={projectFileSearchOpen}
                    >
                      <Search className="size-3.5" aria-hidden />
                    </button>
                    <RefreshButton
                      className="size-7 shrink-0 rounded-md p-0"
                      loading={filesLoading}
                      label={msg.cron.refresh}
                      onClick={() => void refreshProjectFiles()}
                    />
                  </div>
                </div>

                {projectFileSearchOpen ? (
                  <div className="shrink-0 bg-surface-hover/20 px-3 py-2">
                    <div className="flex h-8 items-center gap-2 rounded-md bg-surface-base px-2 focus-within:ring-2 focus-within:ring-accent/30">
                      <Search className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
                      <input
                        type="text"
                        role="searchbox"
                        value={projectFileSearchQuery}
                        onChange={(event) => setProjectFileSearchQuery(event.target.value)}
                        placeholder={pm.files.searchPlaceholder}
                        aria-label={pm.files.searchPlaceholder}
                        className="min-w-0 flex-1 bg-transparent text-xs text-fg outline-none placeholder:text-fg-subtle"
                      />
                      <button
                        type="button"
                        className="flex size-6 shrink-0 items-center justify-center rounded-md text-fg-muted hover:bg-surface-hover hover:text-fg"
                        aria-label={pm.files.clearSearch}
                        title={pm.files.clearSearch}
                        onClick={() => {
                          setProjectFileSearchQuery('');
                          setProjectFileSearchOpen(false);
                        }}
                      >
                        <X className="size-3.5" aria-hidden />
                      </button>
                    </div>
                  </div>
                ) : null}

                {filesError ? (
                  <div className="bg-red-500/10 px-4 py-3 text-sm text-red-700 dark:text-red-300">{filesError}</div>
                ) : null}

                {normalizedProjectFileSearchQuery ? (
                  <div className="min-h-0 flex-1 overflow-y-auto py-2">
                    {projectFileSearchLoading ? (
                      <div className="space-y-2 px-3 py-1">
                        <Skeleton className="h-11 w-full" />
                        <Skeleton className="h-11 w-full" />
                        <Skeleton className="h-11 w-full" />
                      </div>
                    ) : projectFileSearchError ? (
                      <p className="px-3 py-2 text-xs text-red-600 dark:text-red-400">
                        {msg.workspace.loadError}: {projectFileSearchError}
                      </p>
                    ) : projectFileSearchResults.length === 0 ? (
                      <p className="px-3 py-2 text-xs text-fg-muted">{pm.files.noSearchResults}</p>
                    ) : (
                      projectFileSearchResults.map((entry) => (
                        <button
                          key={entry.path}
                          type="button"
                          className={cn(
                            'flex w-full min-w-0 items-center gap-2 px-3 py-2 text-left hover:bg-surface-hover',
                            previewFilePath === entry.path && 'bg-accent-soft text-accent-fg',
                          )}
                          onClick={() => setPreviewFilePath(entry.path)}
                          title={entry.path}
                        >
                          <File className="size-4 shrink-0 text-fg-muted" aria-hidden />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm text-fg">{entry.name}</span>
                            <span className="block truncate text-xs text-fg-subtle">{entry.path}</span>
                          </span>
                        </button>
                      ))
                    )}
                  </div>
                ) : filesLoading && projectFileTree.length === 0 ? (
                  <div className="space-y-2 p-3">
                    <Skeleton className="h-8 w-full" />
                    <Skeleton className="h-8 w-4/5" />
                    <Skeleton className="h-8 w-11/12" />
                  </div>
                ) : (
                  <FileTree
                    tree={projectFileTree}
                    selectedPath={previewFilePath}
                    onSelectFile={setPreviewFilePath}
                    onSelectEntry={(path, isDirectory) => { if (!isDirectory) setPreviewFilePath(path); }}
                    onExpandDir={(dirPath) => void loadProjectFileChildren(dirPath)}
                    onAction={handleProjectFileAction}
                    onUploadFiles={(files, directory) => void uploadProjectFiles(files, directory)}
                    uploadDropHint={msg.workspace.dropToUpload}
                    actionLabels={{
                      preview: msg.workspace.preview,
                      download: msg.workspace.download,
                      copyPath: msg.workspace.copyPath,
                      openDefault: msg.workspace.openSystemApp,
                      openDirectory: msg.workspace.openInFileManager,
                      openWith: msg.workspace.openWith,
                      revealInFolder: msg.workspace.revealInFolder,
                      trash: msg.workspace.moveToTrash,
                      delete: msg.workspace.deleteFile,
                      recommendedApps: msg.workspace.recommendedApps,
                      desktopUpdateRequired: msg.workspace.desktopUpdateRequired,
                    }}
                    emptyHint={pm.files.emptyDirectory}
                  />
                )}
              </aside>

              <div
                role="separator"
                aria-orientation="vertical"
                aria-label={pm.files.resizeHandle}
                className={cn(
                  'group hidden cursor-col-resize touch-none items-stretch justify-center bg-transparent transition-colors hover:bg-surface-hover/60 lg:flex',
                  projectFilesPanelResizing && 'bg-surface-hover/70',
                )}
                onPointerDown={handleProjectFilesResizePointerDown}
              >
                <div className={cn(
                  'my-3 w-px rounded-full bg-transparent transition-colors',
                  'group-hover:bg-edge-strong/55',
                  projectFilesPanelResizing && 'bg-accent/60',
                )} />
              </div>

              <div className="min-h-0 min-w-0 overflow-hidden bg-surface-base">
                {previewFilePath ? (
                  <Suspense fallback={<div className="space-y-3 p-5"><Skeleton className="h-6 w-48" /><Skeleton className="h-64 w-full" /></div>}>
                    <WorkspaceFilePreviewPanel
                      filePath={previewFilePath}
                      projectId={project.id}
                      agentId={project.defaultAgentId || selectedAgentId || undefined}
                      onClose={() => setPreviewFilePath(null)}
                    />
                  </Suspense>
                ) : (
                  <div className="flex h-full min-h-[18rem] items-center justify-center px-6 text-center">
                    <div className="max-w-sm">
                      <Folder className="mx-auto size-8 text-fg-subtle" aria-hidden />
                      <p className="mt-3 text-sm font-medium text-fg">{pm.files.previewEmptyTitle}</p>
                      <p className="mt-1 text-sm leading-6 text-fg-muted">{pm.files.previewEmptyDescription}</p>
                    </div>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="grid gap-3 px-4 py-8 text-sm text-fg-muted">
              <p>{pm.files.needWorkspace}</p>
              <div>
                <Button type="button" variant="secondary" className="rounded-lg" onClick={() => onNavigateTab('settings')}>
                  {pm.files.openSettings}
                </Button>
              </div>
            </div>
          )}
        </div>
      </section>

      <ConfirmDialog
        open={Boolean(pendingTrashFile)}
        title={msg.workspace.trashConfirmTitle}
        description={msg.workspace.trashConfirmDescription.replace('{{name}}', pendingTrashFile?.name ?? '')}
        confirmLabel={msg.workspace.moveToTrash}
        cancelLabel={msg.workspace.cancel}
        destructive
        onConfirm={() => void confirmTrashProjectFile()}
        onCancel={() => setPendingTrashFile(null)}
      />

      <ConfirmDialog
        open={Boolean(pendingDeleteFile)}
        title={msg.workspace.deleteConfirmTitle}
        description={msg.workspace.deleteConfirmDescription.replace('{{name}}', pendingDeleteFile?.name ?? '')}
        confirmLabel={msg.workspace.deleteFile}
        cancelLabel={msg.workspace.cancel}
        destructive
        onConfirm={() => void confirmDeleteProjectFile()}
        onCancel={() => setPendingDeleteFile(null)}
      />
    </>
  );
}
