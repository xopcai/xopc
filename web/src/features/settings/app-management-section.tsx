import { Copy, LoaderCircle } from 'lucide-react';
import { useCallback, useEffect, useReducer, type ReactNode } from 'react';

import { uiPatchReducer } from '@/lib/settings-form-draft';
import * as Dialog from '@radix-ui/react-dialog';

import { Button } from '@/components/ui/button';
import { SettingsGroup } from '@/features/settings/settings-group';
import { SettingsPanelSkeleton } from '@/features/settings/settings-loading-skeleton';
import { copyTextToClipboard } from '@/lib/copy-to-clipboard';
import { cn } from '@/lib/cn';
import { interaction } from '@/lib/interaction';
import { SETTINGS_SHELL_CONTENT_Z, SETTINGS_SHELL_OVERLAY_Z } from '@/lib/settings-shell-dialog-layer';
import type { UninstallErrorCode, UninstallInfo } from '@/types/electron';

function formatBytes(bytes: number | null, unknownLabel: string): string {
  if (bytes == null) {
    return unknownLabel;
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function mapUninstallError(
  code: UninstallErrorCode,
  errors: Record<string, string>,
): string {
  if (code === 'PENDING_UPDATE') {
    return errors.pendingUpdate ?? errors.generic;
  }
  if (code === 'UNINSTALLER_NOT_FOUND') {
    return errors.uninstallerNotFound ?? errors.generic;
  }
  if (code === 'NOT_PACKAGED') {
    return errors.notPackaged ?? errors.generic;
  }
  return errors.generic;
}

function resolveUninstallDescription(
  info: UninstallInfo,
  m: AppManagementMessages,
): string {
  if (info.platform === 'darwin') {
    return m.uninstallDescDarwin;
  }
  if (info.platform === 'win32') {
    return m.uninstallDescWin;
  }
  if (info.platform === 'linux') {
    if (info.linuxPackageKind === 'appimage') {
      return m.uninstallDescLinuxAppImage;
    }
    if (info.linuxPackageKind === 'deb') {
      const pkg = info.linuxDebPackageName ?? 'xopc';
      return m.uninstallDescLinuxDeb.replace(/\{\{package\}\}/g, pkg);
    }
    return m.uninstallDescLinuxUnknown;
  }
  return m.uninstallDescLinuxUnknown;
}

type AppManagementMessages = {
  title: string;
  dangerZoneTitle?: string;
  loading: string;
  devOnlyTitle: string;
  devOnlyBody: string;
  appPath: string;
  dataPath: string;
  dataSize: string;
  dataSizeUnknown: string;
  copyPath: string;
  copied: string;
  copyFailed: string;
  sharedDataWarning: string;
  pendingUpdateBlocked: string;
  clearData: string;
  clearDataDesc: string;
  clearDataConfirmTitle: string;
  clearDataConfirmDesc: string;
  clearDataConfirmCheckbox: string;
  clearDataConfirmPhrase: string;
  clearDataConfirmLabel: string;
  clearDataConfirmHint: string;
  clearDataProgress: string;
  clearDataProgressHint: string;
  uninstall: string;
  uninstallDescDarwin: string;
  uninstallDescWin: string;
  uninstallDescLinuxAppImage: string;
  uninstallDescLinuxDeb: string;
  uninstallDescLinuxUnknown: string;
  uninstallConfirmTitle: string;
  removeUserDataCheckbox: string;
  confirmClear: string;
  confirmUninstall: string;
  cancel: string;
  errors: {
    pendingUpdate: string;
    uninstallerNotFound: string;
    notPackaged: string;
    generic: string;
  };
};

type AppManagementSectionProps = {
  api: NonNullable<Window['electronAPI']>['system'];
  messages: AppManagementMessages;
  /** When false, page title is rendered by the parent panel. */
  embedded?: boolean;
  /** Optional sections inserted between data paths and the bottom danger zone. */
  children?: ReactNode;
};

type AppManagementUi = {
  info: UninstallInfo | null;
  loadError: string | null;
  actionError: string | null;
  copiedField: 'app' | 'data' | null;
  clearDialogOpen: boolean;
  clearConfirmChecked: boolean;
  clearConfirmText: string;
  uninstallDialogOpen: boolean;
  removeUserDataOnUninstall: boolean;
  busy: boolean;
};

const initialAppManagementUi: AppManagementUi = {
  info: null,
  loadError: null,
  actionError: null,
  copiedField: null,
  clearDialogOpen: false,
  clearConfirmChecked: false,
  clearConfirmText: '',
  uninstallDialogOpen: false,
  removeUserDataOnUninstall: false,
  busy: false,
};

export function AppManagementSection({
  api,
  messages: m,
  embedded = true,
  children,
}: AppManagementSectionProps) {
  const [ui, dispatch] = useReducer(uiPatchReducer<AppManagementUi>, initialAppManagementUi);
  const {
    info,
    loadError,
    actionError,
    copiedField,
    clearDialogOpen,
    clearConfirmChecked,
    clearConfirmText,
    uninstallDialogOpen,
    removeUserDataOnUninstall,
    busy,
  } = ui;

  const load = useCallback(async () => {
    if (!api?.getUninstallInfo) {
      return;
    }
    dispatch({ type: 'patch', patch: { loadError: null } });
    try {
      const next = await api.getUninstallInfo();
      dispatch({ type: 'patch', patch: { info: next } });
    } catch (e) {
      dispatch({ type: 'patch', patch: { loadError: e instanceof Error ? e.message : String(e) } });
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  const copyPath = async (value: string, field: 'app' | 'data') => {
    const ok = await copyTextToClipboard(value);
    if (ok) {
      dispatch({ type: 'patch', patch: { actionError: null, copiedField: field } });
      window.setTimeout(() => dispatch({ type: 'patch', patch: { copiedField: null } }), 2000);
      return;
    }
    dispatch({ type: 'patch', patch: { actionError: m.copyFailed } });
  };

  const handleClearData = async () => {
    if (!api?.clearUserData || busy) {
      return;
    }
    dispatch({ type: 'patch', patch: { busy: true, actionError: null } });
    try {
      const result = await api.clearUserData();
      if (!result.ok) {
        dispatch({ type: 'patch', patch: { actionError: mapUninstallError(result.error, m.errors) } });
      }
    } catch (e) {
      dispatch({ type: 'patch', patch: { actionError: e instanceof Error ? e.message : m.errors.generic } });
    } finally {
      dispatch({
        type: 'patch',
        patch: { busy: false, clearDialogOpen: false, clearConfirmChecked: false, clearConfirmText: '' },
      });
    }
  };

  const handleUninstall = async () => {
    if (!api?.uninstallApp) {
      return;
    }
    dispatch({ type: 'patch', patch: { busy: true, actionError: null } });
    try {
      const result = await api.uninstallApp({ removeUserData: removeUserDataOnUninstall });
      if (!result.ok) {
        dispatch({ type: 'patch', patch: { actionError: mapUninstallError(result.error, m.errors) } });
      }
    } catch (e) {
      dispatch({ type: 'patch', patch: { actionError: e instanceof Error ? e.message : m.errors.generic } });
    } finally {
      dispatch({ type: 'patch', patch: { busy: false, uninstallDialogOpen: false } });
    }
  };

  if (loadError) {
    return (
      <div className="flex flex-col gap-6">
        <p className="rounded-xl bg-warning-soft px-4 py-2.5 text-xs text-warning-fg" role="alert">
          {loadError}
        </p>
        {children}
      </div>
    );
  }

  if (!info) {
    return (
      <div className="flex flex-col gap-6">
        <SettingsPanelSkeleton rows={2} />
        {children}
      </div>
    );
  }

  const isDevBuild = !info.packaged;
  const actionsDisabled = busy || info.pendingUpdate || isDevBuild;
  const showUninstall = !isDevBuild && info.uninstallMode !== 'unsupported';
  const uninstallDescription = resolveUninstallDescription(info, m);
  const clearConfirmReady =
    clearConfirmChecked && clearConfirmText.trim() === m.clearDataConfirmPhrase;

  const openClearDialog = () => {
    dispatch({
      type: 'patch',
      patch: { clearConfirmChecked: false, clearConfirmText: '', clearDialogOpen: true },
    });
  };

  return (
    <>
      <div className="flex flex-col gap-6">
        {actionError ? (
          <p className="rounded-xl bg-warning-soft px-4 py-2.5 text-xs text-warning-fg" role="alert">
            {actionError}
          </p>
        ) : null}

        {isDevBuild ? (
          <div className="rounded-xl bg-surface-hover/25 px-4 py-3">
            <p className="text-sm font-medium text-fg">{m.devOnlyTitle}</p>
            <p className="mt-0.5 text-xs leading-5 text-fg-muted">{m.devOnlyBody}</p>
          </div>
        ) : null}

        {info.pendingUpdate ? (
          <p className="rounded-xl bg-warning-soft px-4 py-2.5 text-xs text-warning-fg">
            {m.pendingUpdateBlocked}
          </p>
        ) : null}

        <SettingsGroup
          title={embedded ? m.title : undefined}
          headerTrailing={`${m.dataSize}: ${formatBytes(info.dataSizeBytes, m.dataSizeUnknown)}`}
        >
          <div className="flex flex-col gap-2 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-5">
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium text-fg">{m.appPath}</div>
              <code className="mt-1 inline-block break-all rounded-md bg-surface-panel px-2 py-0.5 font-mono text-xs text-fg-muted">
                {info.appPath}
              </code>
            </div>
            <button
              type="button"
              className={cn(
                'inline-flex shrink-0 items-center gap-1 self-start rounded-lg border border-edge bg-surface-panel px-2.5 py-1 text-xs font-medium text-fg transition-colors hover:bg-surface-hover sm:self-center',
                interaction.press,
              )}
              onClick={() => void copyPath(info.appPath, 'app')}
            >
              <Copy className="size-3" aria-hidden />
              {copiedField === 'app' ? m.copied : m.copyPath}
            </button>
          </div>

          <div className="flex flex-col gap-2 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-5">
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium text-fg">{m.dataPath}</div>
              <code className="mt-1 inline-block break-all rounded-md bg-surface-panel px-2 py-0.5 font-mono text-xs text-fg-muted">
                {info.dataPath}
              </code>
              <p className="mt-1.5 text-xs leading-5 text-fg-muted">
                {m.sharedDataWarning}
              </p>
            </div>
            <button
              type="button"
              className={cn(
                'inline-flex shrink-0 items-center gap-1 self-start rounded-lg border border-edge bg-surface-panel px-2.5 py-1 text-xs font-medium text-fg transition-colors hover:bg-surface-hover sm:self-center',
                interaction.press,
              )}
              onClick={() => void copyPath(info.dataPath, 'data')}
            >
              <Copy className="size-3" aria-hidden />
              {copiedField === 'data' ? m.copied : m.copyPath}
            </button>
          </div>
        </SettingsGroup>

        {children}

        <SettingsGroup title={m.dangerZoneTitle ?? m.clearData} danger>
          <div className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-5">
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium text-fg">{m.clearData}</div>
              <p className="mt-0.5 text-xs leading-5 text-fg-muted">{m.clearDataDesc}</p>
            </div>
            <button
              type="button"
              disabled={actionsDisabled}
              className={cn(
                'inline-flex shrink-0 items-center justify-center self-start rounded-lg border border-danger-fg/30 bg-danger-soft px-3 py-1.5 text-xs font-medium text-danger-fg transition-colors hover:bg-danger-solid hover:text-white disabled:opacity-50 sm:self-center',
                interaction.press,
              )}
              onClick={openClearDialog}
            >
              {m.clearData}
            </button>
          </div>

          {showUninstall ? (
            <div className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-5">
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-fg">{m.uninstall}</div>
                <p className="mt-0.5 text-xs leading-5 text-fg-muted">{uninstallDescription}</p>
              </div>
              <button
                type="button"
                disabled={actionsDisabled}
                className={cn(
                  'inline-flex shrink-0 items-center justify-center self-start rounded-lg border border-edge bg-surface-panel px-3 py-1.5 text-xs font-medium text-fg transition-colors hover:bg-surface-hover disabled:opacity-50 sm:self-center',
                  interaction.press,
                )}
                onClick={() => {
                  dispatch({
                    type: 'patch',
                    patch: { removeUserDataOnUninstall: false, uninstallDialogOpen: true },
                  });
                }}
              >
                {m.uninstall}
              </button>
            </div>
          ) : null}
        </SettingsGroup>
      </div>

      <Dialog.Root
        open={clearDialogOpen}
        onOpenChange={(open) => {
          if (!open && !busy) {
            dispatch({
              type: 'patch',
              patch: { clearDialogOpen: false, clearConfirmChecked: false, clearConfirmText: '' },
            });
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay
            className={cn(
              'xopc-dialog-overlay fixed inset-0 bg-scrim',
              SETTINGS_SHELL_OVERLAY_Z,
            )}
          />
          <Dialog.Content
            className={cn(
              'xopc-dialog-content fixed left-1/2 top-1/2 flex h-[min(30rem,calc(100dvh-2rem))] w-[min(100%-2rem,28rem)] flex-col overflow-hidden -translate-x-1/2 -translate-y-1/2',
              SETTINGS_SHELL_CONTENT_Z,
              'rounded-2xl border border-edge bg-surface-overlay p-6 shadow-popover outline-none dark:border-edge',
            )}
            onOpenAutoFocus={(e) => e.preventDefault()}
            onEscapeKeyDown={(e) => {
              if (busy) e.preventDefault();
            }}
            onInteractOutside={(e) => {
              if (busy) e.preventDefault();
            }}
            aria-busy={busy}
          >
            <Dialog.Title className="text-base font-semibold text-fg">
              {m.clearDataConfirmTitle}
            </Dialog.Title>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
              <Dialog.Description className="mt-2 text-sm text-fg-muted">
                {m.clearDataConfirmDesc}
              </Dialog.Description>
              <label className="mt-4 flex cursor-pointer items-start gap-2 text-sm text-fg">
                <input
                  type="checkbox"
                  className="ui-checkbox mt-0.5"
                  disabled={busy}
                  checked={clearConfirmChecked}
                  onChange={(e) => dispatch({ type: 'patch', patch: { clearConfirmChecked: e.target.checked } })}
                />
                <span>{m.clearDataConfirmCheckbox}</span>
              </label>
              <div className="mt-4 space-y-2">
                <label className="block text-sm font-medium text-fg" htmlFor="clear-data-confirm">
                  {m.clearDataConfirmLabel}
                </label>
                <input
                  id="clear-data-confirm"
                  disabled={busy}
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  className={cn(
                    'w-full rounded-md border border-edge bg-surface-panel px-3 py-1.5 font-mono text-xs text-fg',
                    'placeholder:text-fg-subtle',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface-panel',
                    'dark:border-edge',
                  )}
                  placeholder={m.clearDataConfirmPhrase}
                  value={clearConfirmText}
                  onChange={(e) => dispatch({ type: 'patch', patch: { clearConfirmText: e.target.value } })}
                />
                {busy ? (
                  <div className="space-y-2" role="status" aria-live="polite">
                    <p className="text-sm font-medium text-fg">{m.clearDataProgress}</p>
                    <div
                      role="progressbar"
                      aria-label={m.clearDataProgress}
                      className="h-1.5 overflow-hidden rounded-full bg-surface-active"
                    >
                      <div className="xopc-clear-data-progress h-full w-1/3 rounded-full bg-accent" />
                    </div>
                    <p className="text-xs text-fg-muted">{m.clearDataProgressHint}</p>
                  </div>
                ) : (
                  <p className="text-xs text-fg-muted">{m.clearDataConfirmHint}</p>
                )}
              </div>
            </div>
            <div className="mt-6 flex shrink-0 justify-end gap-2">
              <Button
                type="button"
                variant="secondary"
                disabled={busy}
                onClick={() => {
                  dispatch({
                    type: 'patch',
                    patch: { clearDialogOpen: false, clearConfirmChecked: false, clearConfirmText: '' },
                  });
                }}
              >
                {m.cancel}
              </Button>
              <Button
                type="button"
                variant="secondary"
                className="border-danger-solid bg-danger-solid text-white hover:bg-danger-solid/90 dark:border-danger-solid"
                disabled={busy || !clearConfirmReady}
                onClick={() => void handleClearData()}
              >
                {busy ? <LoaderCircle className="size-4 animate-spin motion-reduce:animate-none" aria-hidden /> : null}
                {busy ? m.clearDataProgress : m.confirmClear}
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {showUninstall ? (
        <Dialog.Root
          open={uninstallDialogOpen}
          onOpenChange={(open) => {
            if (!open) {
              dispatch({ type: 'patch', patch: { uninstallDialogOpen: false } });
            }
          }}
        >
          <Dialog.Portal>
            <Dialog.Overlay
              className={cn(
                'xopc-dialog-overlay fixed inset-0 bg-scrim',
                SETTINGS_SHELL_OVERLAY_Z,
              )}
            />
            <Dialog.Content
              className={cn(
                'xopc-dialog-content fixed left-1/2 top-1/2 w-[min(100%-2rem,28rem)] -translate-x-1/2 -translate-y-1/2',
                SETTINGS_SHELL_CONTENT_Z,
                'rounded-2xl border border-edge bg-surface-overlay p-6 shadow-popover outline-none dark:border-edge',
              )}
              onOpenAutoFocus={(e) => e.preventDefault()}
            >
              <Dialog.Title className="text-base font-semibold text-fg">
                {m.uninstallConfirmTitle}
              </Dialog.Title>
              <Dialog.Description className="mt-2 text-sm text-fg-muted">
                {uninstallDescription}
              </Dialog.Description>
              <label className="mt-4 flex cursor-pointer items-start gap-2 text-sm text-fg">
                <input
                  type="checkbox"
                  className="ui-checkbox mt-0.5"
                  checked={removeUserDataOnUninstall}
                  onChange={(e) =>
                    dispatch({ type: 'patch', patch: { removeUserDataOnUninstall: e.target.checked } })
                  }
                />
                <span>{m.removeUserDataCheckbox}</span>
              </label>
              {removeUserDataOnUninstall ? (
                <p className="mt-2 text-xs text-fg-muted">{m.clearDataConfirmDesc}</p>
              ) : null}
              <div className="mt-6 flex justify-end gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => dispatch({ type: 'patch', patch: { uninstallDialogOpen: false } })}
                >
                  {m.cancel}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  className="border-danger-solid bg-danger-solid text-white hover:bg-danger-solid/90 dark:border-danger-solid"
                  disabled={busy}
                  onClick={() => void handleUninstall()}
                >
                  {m.confirmUninstall}
                </Button>
              </div>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      ) : null}
    </>
  );
}
