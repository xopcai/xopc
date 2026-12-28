import * as Dialog from '@radix-ui/react-dialog';
import { ChevronUp, FileArchive, FolderInput, FolderPlus, Loader2 } from 'lucide-react';
import { useCallback, useEffect, useId, useReducer } from 'react';

import { uiPatchReducer } from '@/lib/settings-form-draft';

import { Button } from '@/components/ui/button';
import {
  createHostFsDirectory,
  getHostFsMeta,
  listHostFs,
  type HostFsEntry,
  type HostFsListPayload,
} from '@/features/fs/host-fs-api';
import { cn } from '@/lib/cn';
import { isCloudModeEnabled } from '@/lib/cloud-mode';
import { settingsInputFocusClass } from '@/lib/form-field-width';
import { interaction } from '@/lib/interaction';
import type { MessageBundle } from '@/i18n/messages';

function inputClassName(): string {
  return cn(
    'w-full rounded-lg border border-edge bg-surface-panel px-3 py-2 font-mono text-sm text-fg',
    'placeholder:text-fg-subtle',
    settingsInputFocusClass,
    'dark:border-edge',
  );
}

/** Windows drive root like `C:\` — parent is null but "Up" goes to drive list. */
function isWindowsDriveRootPath(p: string): boolean {
  return /^[A-Za-z]:\\?$/.test(p.replace(/\\$/, '\\'));
}

function canGoUp(state: HostFsListPayload | null): boolean {
  if (!state || state.currentPath === '') return false;
  if (state.parentPath !== null) return true;
  if (state.currentPath === '/') return false;
  if (isWindowsDriveRootPath(state.currentPath)) return true;
  return false;
}

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** When set, open this directory on first load (falls back to root on error). */
  initialAbsolutePath?: string;
  onConfirm: (absolutePath: string) => void | Promise<void>;
  wd: MessageBundle['chat']['workingDirectory'];
  /** Allow selecting a regular file as well as the current directory. */
  selectKind?: 'directory' | 'file-or-directory';
  fileExtensions?: string[];
  title?: string;
  description?: string;
  confirmLabel?: string;
  nested?: boolean;
};

type PickerUi = {
  metaHostname: string | null;
  listState: HostFsListPayload | null;
  listLoading: boolean;
  listError: string | null;
  manualPath: string;
  createFolderOpen: boolean;
  createFolderName: string;
  createFolderLoading: boolean;
  createFolderError: string | null;
  selectedFilePath: string;
};

const initialPickerUi: PickerUi = {
  metaHostname: null,
  listState: null,
  listLoading: false,
  listError: null,
  manualPath: '',
  createFolderOpen: false,
  createFolderName: '',
  createFolderLoading: false,
  createFolderError: null,
  selectedFilePath: '',
};

export function WorkingDirectoryPickerModal({
  open,
  onOpenChange,
  initialAbsolutePath,
  onConfirm,
  wd,
  selectKind = 'directory',
  fileExtensions,
  title,
  description,
  confirmLabel,
  nested = false,
}: Props) {
  const manualId = useId();
  const createFolderId = useId();
  const cloudMode = isCloudModeEnabled();
  const [ui, dispatch] = useReducer(uiPatchReducer<PickerUi>, initialPickerUi);
  const {
    metaHostname,
    listState,
    listLoading,
    listError,
    manualPath,
    createFolderOpen,
    createFolderName,
    createFolderLoading,
    createFolderError,
    selectedFilePath,
  } = ui;

  const refreshFromPath = useCallback(async (pathArg?: string) => {
    if (cloudMode) return;
    dispatch({ type: 'patch', patch: { listLoading: true, listError: null, selectedFilePath: '' } });
    try {
      const payload = await listHostFs(pathArg);
      dispatch({ type: 'patch', patch: { listState: payload } });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      dispatch({ type: 'patch', patch: { listError: msg, listState: null } });
    } finally {
      dispatch({ type: 'patch', patch: { listLoading: false } });
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void (async () => {
      try {
        const m = await getHostFsMeta();
        if (!cancelled) dispatch({ type: 'patch', patch: { metaHostname: m.hostname } });
      } catch {
        if (!cancelled) dispatch({ type: 'patch', patch: { metaHostname: null } });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const initial = initialAbsolutePath?.trim() ?? '';
    dispatch({
      type: 'patch',
      patch: {
        manualPath: initial,
        createFolderOpen: false,
        createFolderName: '',
        createFolderLoading: false,
        createFolderError: null,
        selectedFilePath: '',
      },
    });
    let cancelled = false;
    void (async () => {
      dispatch({ type: 'patch', patch: { listLoading: true, listError: null } });
      try {
        if (initial) {
          try {
            const payload = await listHostFs(initial);
            if (!cancelled) dispatch({ type: 'patch', patch: { listState: payload } });
          } catch {
            const payload = await listHostFs();
            if (!cancelled) dispatch({ type: 'patch', patch: { listState: payload } });
          }
        } else {
          const payload = await listHostFs();
          if (!cancelled) dispatch({ type: 'patch', patch: { listState: payload } });
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (!cancelled) {
          dispatch({ type: 'patch', patch: { listError: msg, listState: null } });
        }
      } finally {
        if (!cancelled) dispatch({ type: 'patch', patch: { listLoading: false } });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, initialAbsolutePath]);

  const enterDir = (entry: HostFsEntry) => {
    if (!entry.isDirectory) return;
    dispatch({ type: 'patch', patch: { selectedFilePath: '' } });
    void refreshFromPath(entry.absolutePath);
  };

  const goUp = () => {
    if (!listState) return;
    const { parentPath, currentPath } = listState;
    if (parentPath !== null) {
      void refreshFromPath(parentPath);
      return;
    }
    if (currentPath === '/' || currentPath === '') return;
    if (isWindowsDriveRootPath(currentPath)) {
      void refreshFromPath(undefined);
    }
  };

  const currentDisplayPath =
    listState?.currentPath === '' ? wd.pickerDrives : (listState?.currentPath ?? '');

  const canUseCurrentFolder =
    Boolean(listState) && listState!.currentPath !== '' && !listLoading && !listError;

  const normalizedFileExtensions = fileExtensions?.map(extension => extension.replace(/^\./, '').toLocaleLowerCase());
  const canSelectFile = (entry: HostFsEntry) => {
    if (selectKind !== 'file-or-directory' || entry.isDirectory) return false;
    if (!normalizedFileExtensions?.length) return true;
    const extension = entry.name.includes('.') ? entry.name.split('.').pop()?.toLocaleLowerCase() : '';
    return Boolean(extension && normalizedFileExtensions.includes(extension));
  };

  const canCreateFolder = canUseCurrentFolder && !createFolderLoading;

  const cancelCreateFolder = () => {
    dispatch({
      type: 'patch',
      patch: { createFolderOpen: false, createFolderName: '', createFolderError: null },
    });
  };

  const onCreateFolder = async () => {
    const name = createFolderName.trim();
    if (!listState || listState.currentPath === '' || !name || createFolderLoading) return;
    dispatch({ type: 'patch', patch: { createFolderLoading: true, createFolderError: null } });
    try {
      const createdPath = await createHostFsDirectory(listState.currentPath, name);
      dispatch({
        type: 'patch',
        patch: { createFolderOpen: false, createFolderName: '', createFolderError: null },
      });
      await refreshFromPath(createdPath);
    } catch (e) {
      const status = (e as { status?: number } | null)?.status;
      const message = status === 409
        ? wd.pickerCreateFolderExists
        : status === 400
          ? wd.pickerCreateFolderInvalid
          : status === 403
            ? wd.pickerCreateFolderPermission
            : wd.pickerCreateFolderError;
      dispatch({ type: 'patch', patch: { createFolderError: message } });
    } finally {
      dispatch({ type: 'patch', patch: { createFolderLoading: false } });
    }
  };

  const onUseFolder = async () => {
    const selectedPath = selectedFilePath || listState?.currentPath;
    if (!selectedPath) return;
    try {
      await onConfirm(selectedPath);
      onOpenChange(false);
    } catch {
      /* onConfirm failed; stay open */
    }
  };

  const onApplyManual = async () => {
    const t = manualPath.trim();
    if (!t) return;
    try {
      await onConfirm(t);
      onOpenChange(false);
    } catch {
      /* onConfirm failed; stay open */
    }
  };

  const showLoadingOverlay = listLoading && listState;

  if (cloudMode) return null;

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className={cn('xopc-dialog-overlay fixed inset-0 bg-scrim', nested ? 'z-[139]' : 'z-[100]')} />
        <Dialog.Content
          className={cn(
            'xopc-dialog-content fixed left-1/2 top-1/2 flex h-[min(90vh,32rem)] w-[min(100%-2rem,28rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-edge bg-surface-overlay p-4 shadow-popover',
            nested ? 'z-[140]' : 'z-[101]',
            'dark:border-edge',
          )}
          onOpenAutoFocus={(e) => e.preventDefault()}
        >
          <Dialog.Title className="text-base font-semibold text-fg">{title ?? wd.pathModalTitle}</Dialog.Title>
          <Dialog.Description className="mt-1 text-sm leading-relaxed text-fg-muted">
            {description ?? wd.pathModalDescription}
          </Dialog.Description>
          {metaHostname ? (
            <p className="mt-2 text-xs text-fg-muted">{wd.pickerHostHint.replace('{{hostname}}', metaHostname)}</p>
          ) : null}

          <div className="mt-3 flex min-h-0 flex-1 flex-col gap-2">
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                className="shrink-0 gap-1 px-2 py-1.5 text-xs"
                disabled={listLoading || !canGoUp(listState) || Boolean(listError)}
                onClick={() => goUp()}
                title={wd.pickerUp}
              >
                <ChevronUp className="size-4" aria-hidden />
                {wd.pickerUp}
              </Button>
              <div
                className="min-w-0 flex-1 truncate rounded-md border border-edge-subtle/80 bg-surface-hover/30 px-2 py-1.5 font-mono text-xs text-fg"
                title={currentDisplayPath}
              >
                {listLoading && !listState ? wd.pickerLoading : currentDisplayPath || '—'}
              </div>
              <Button
                type="button"
                variant="secondary"
                className="shrink-0 gap-1 px-2 py-1.5 text-xs"
                disabled={!canCreateFolder}
                onClick={() => dispatch({
                  type: 'patch',
                  patch: { createFolderOpen: true, createFolderName: '', createFolderError: null },
                })}
                title={wd.pickerNewFolder}
              >
                <FolderPlus className="size-4" aria-hidden />
                {wd.pickerNewFolder}
              </Button>
            </div>

            {createFolderOpen ? (
              <div className="rounded-lg border border-edge-subtle bg-surface-base p-2">
                <label htmlFor={createFolderId} className="text-xs font-medium text-fg-muted">
                  {wd.pickerNewFolderName}
                </label>
                <div className="mt-1.5 flex items-center gap-2">
                  <input
                    id={createFolderId}
                    type="text"
                    value={createFolderName}
                    onChange={(e) => dispatch({
                      type: 'patch',
                      patch: { createFolderName: e.target.value, createFolderError: null },
                    })}
                    className={inputClassName()}
                    autoFocus
                    autoComplete="off"
                    spellCheck={false}
                    disabled={createFolderLoading}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && createFolderName.trim()) {
                        e.preventDefault();
                        void onCreateFolder();
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        cancelCreateFolder();
                      }
                    }}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    className="shrink-0"
                    disabled={createFolderLoading}
                    onClick={cancelCreateFolder}
                  >
                    {wd.pickerCreateFolderCancel}
                  </Button>
                  <Button
                    type="button"
                    variant="primary"
                    className="shrink-0"
                    disabled={!createFolderName.trim() || createFolderLoading}
                    onClick={() => void onCreateFolder()}
                  >
                    {createFolderLoading ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
                    {wd.pickerCreateFolder}
                  </Button>
                </div>
                {createFolderError ? (
                  <p className="mt-1.5 text-xs text-danger" role="alert">{createFolderError}</p>
                ) : null}
              </div>
            ) : null}

            <div
              className={cn(
                'relative min-h-[12rem] overflow-y-auto rounded-lg border border-edge-subtle/80 bg-surface-hover/20 p-1 dark:border-edge-subtle',
                interaction.focusRingPanel,
              )}
              role="listbox"
              aria-label={title ?? wd.pathModalTitle}
            >
              {showLoadingOverlay ? (
                <div
                  className="absolute inset-0 z-[1] flex items-center justify-center rounded-lg bg-surface-panel/60"
                  aria-hidden
                >
                  <Loader2 className="size-6 animate-spin text-fg-muted" />
                </div>
              ) : null}
              {listLoading && !listState ? (
                <div className="flex items-center justify-center gap-2 py-12 text-sm text-fg-muted">
                  <Loader2 className="size-4 animate-spin" aria-hidden />
                  {wd.pickerLoading}
                </div>
              ) : null}
              {listError ? (
                <p className="px-2 py-8 text-center text-sm text-fg-muted">{wd.pickerListError}</p>
              ) : null}
              {!listLoading && listState && !listError && listState.entries.length === 0 ? (
                <p className="px-2 py-8 text-center text-sm text-fg-muted">{wd.pickerEmptyFolder}</p>
              ) : null}
              {listState?.entries.map((e) => {
                const selectableFile = canSelectFile(e);
                const selected = selectedFilePath === e.absolutePath;
                return (
                  <button
                    key={e.absolutePath}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    disabled={!e.isDirectory && !selectableFile}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm',
                      e.isDirectory || selectableFile
                        ? 'cursor-pointer text-fg hover:bg-surface-hover'
                        : 'cursor-default text-fg-muted opacity-60',
                      selected && 'bg-accent-soft text-accent-fg ring-1 ring-inset ring-accent',
                    )}
                    onClick={() => e.isDirectory
                      ? enterDir(e)
                      : selectableFile && dispatch({ type: 'patch', patch: { selectedFilePath: e.absolutePath } })}
                  >
                    {e.isDirectory
                      ? <FolderInput className="size-4 shrink-0 text-fg-muted" aria-hidden />
                      : <FileArchive className="size-4 shrink-0 text-fg-muted" aria-hidden />}
                    <span className="min-w-0 truncate">{e.name}</span>
                  </button>
                );
              })}
            </div>

            <div className="space-y-1.5">
              <label htmlFor={manualId} className="text-xs text-fg-muted">
                {wd.pickerManualPath}
              </label>
              <input
                id={manualId}
                type="text"
                value={manualPath}
                onChange={(e) => dispatch({ type: 'patch', patch: { manualPath: e.target.value } })}
                placeholder={wd.pathInputPlaceholder}
                className={inputClassName()}
                autoComplete="off"
                spellCheck={false}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && manualPath.trim()) {
                    e.preventDefault();
                    void onApplyManual();
                  }
                }}
              />
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-end gap-2 border-t border-edge-subtle/60 pt-3">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              {wd.pathModalCancel}
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={!manualPath.trim()}
              onClick={() => void onApplyManual()}
            >
              {wd.pickerApplyManual}
            </Button>
            <Button type="button" disabled={!selectedFilePath && !canUseCurrentFolder} onClick={() => void onUseFolder()}>
              {confirmLabel ?? wd.pickerUseThisFolder}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
