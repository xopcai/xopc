import { PluginScopePreview } from './plugin-scope-preview';
import { pluginCanStart, pluginNeedsAuthorization } from './plugin-presentation';
import { extensionCardClass, extensionCardGridClass, extensionCardTriggerClass } from './extension-card-styles';
import { pluginDetailPath, pluginStartPath } from '@/features/capabilities/capability-links';
import * as Dialog from '@radix-ui/react-dialog';
import { AlertTriangle, ArrowLeft, CheckCircle, Loader2, Package, ShieldCheck, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useReducer, useState } from 'react';

import { uiPatchReducer } from '@/lib/settings-form-draft';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import useSWR, { useSWRConfig } from 'swr';

import { MarkdownView } from '@/components/markdown/markdown-view';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { CapabilityIcon } from '@/features/capabilities/capability-icon';
import {
  getExtensionMarketplaceItems,
  getExtensionMarketplacePackageDetail,
  installExtensionFromMarketplace,
  uninstallExtensionFromDisk,
} from '@/features/extensions/extension-marketplace-api';
import { useExtensions } from '@/features/extensions/extension-provider';
import { AgentPluginDialog } from './agent-plugin-dialog';
import { dispatchConfigReload } from '@/features/gateway/dispatch-config-reload';
import type { ExtensionApiRow } from '@/features/extensions/types';
import { messages, type MessageBundle } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';

/** Same catalog id on disk: bundled vs user/global/workspace. */
function extensionInstallKind(
  extensions: ExtensionApiRow[],
  catalogId: string,
): 'absent' | 'bundled' | 'user' {
  const row = extensions.find((x) => x.id === catalogId || x.pluginId === catalogId || x.provenance?.packageName === catalogId);
  if (!row) return 'absent';
  if (row.source === 'bundled') return 'bundled';
  return 'user';
}

type MarketplaceUi = {
  debounced: string;
  detailPkg: string | null;
  quickInstallPkg: string | null;
  rowBusy: string | null;
  actionError: string | null;
  restartHint: string | null;
};

const initialMarketplaceUi: MarketplaceUi = {
  debounced: '',
  detailPkg: null,
  quickInstallPkg: null,
  rowBusy: null,
  actionError: null,
  restartHint: null,
};

export function ExtensionMarketplacePanel({
  className,
  query,
}: {
  className?: string;
  query: string;
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const language = useLocaleStore((s) => s.language);
  const m = messages(language);
  const copy = m.extensionsPage;
  const hasToken = useGatewayStore((s) => Boolean(s.conversationId));
  const extensions = useExtensions();
  const { mutate } = useSWRConfig();
  const [ui, dispatch] = useReducer(uiPatchReducer<MarketplaceUi>, initialMarketplaceUi);
  const [confirmUninstallId, setConfirmUninstallId] = useState<string | null>(null);
  const { debounced, detailPkg, quickInstallPkg, rowBusy, actionError, restartHint } = ui;
  const listKey = hasToken ? `marketplace-${debounced}` : null;

  useEffect(() => {
    const t = window.setTimeout(() => dispatch({ type: 'patch', patch: { debounced: query.trim() } }), 300);
    return () => window.clearTimeout(t);
  }, [query]);

  const { data, isLoading, error } = useSWR(
    listKey,
    () => getExtensionMarketplaceItems(debounced),
    { revalidateOnFocus: false },
  );

  const refetchExtensions = useCallback(() => {
    void mutate('gateway-extensions-list');
    dispatchConfigReload();
  }, [mutate]);

  const runInstall = useCallback(
    async (packageName: string, overwrite: boolean) => {
      dispatch({ type: 'patch', patch: { actionError: null, restartHint: null, rowBusy: packageName } });
      try {
        const payload = await installExtensionFromMarketplace({ name: packageName, overwrite });
        refetchExtensions();
        if (payload.requiresGatewayRestart) {
          dispatch({ type: 'patch', patch: { restartHint: copy.marketplaceRestartHint } });
        }
      } catch (e) {
        dispatch({
          type: 'patch',
          patch: { actionError: e instanceof Error ? e.message : copy.marketplaceInstallFailed },
        });
        throw e;
      } finally {
        dispatch({ type: 'patch', patch: { rowBusy: null } });
      }
    },
    [copy.marketplaceInstallFailed, copy.marketplaceRestartHint, refetchExtensions],
  );

  const runUninstall = useCallback(
    async (extensionId: string) => {
      dispatch({ type: 'patch', patch: { actionError: null, restartHint: null, rowBusy: extensionId } });
      try {
        const payload = await uninstallExtensionFromDisk(extensionId);
        refetchExtensions();
        if (payload.requiresGatewayRestart) {
          dispatch({ type: 'patch', patch: { restartHint: copy.marketplaceRestartHint } });
        }
      } catch (e) {
        dispatch({
          type: 'patch',
          patch: { actionError: e instanceof Error ? e.message : copy.marketplaceUninstallFailed },
        });
        throw e;
      } finally {
        dispatch({ type: 'patch', patch: { rowBusy: null } });
      }
    },
    [copy.marketplaceRestartHint, copy.marketplaceUninstallFailed, refetchExtensions],
  );

  const extensionsList = data ?? [];

  return (
    <div className={cn('flex flex-col gap-4', className)}>
      {error ? (
        <p className="text-sm text-fg-muted">
          {error instanceof Error ? error.message : copy.marketplaceLoadFailed}
        </p>
      ) : null}
      {actionError ? <p className="text-sm text-red-600 dark:text-red-400">{actionError}</p> : null}
      {restartHint ? <p className="text-sm text-fg-muted">{restartHint}</p> : null}

      {isLoading && !data ? (
        <ul className={extensionCardGridClass} aria-label={copy.marketplaceLoading}>
          {[0, 1, 2, 3, 4, 5].map((index) => (
            <li key={index} className="rounded-xl bg-surface-panel p-4">
              <div className="flex items-start gap-3">
                <Skeleton className="size-10 shrink-0 rounded-xl" />
                <div className="min-w-0 flex-1 space-y-2">
                  <Skeleton className="h-5 w-full" />
                  <Skeleton className="h-3 w-2/3" />
                </div>
                <Skeleton className="h-9 w-16 shrink-0 rounded-lg" />
              </div>
              <div className="mt-4 space-y-2">
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-4 w-2/3" />
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <ul className={extensionCardGridClass}>
          {extensionsList.length === 0 ? (
            <li className="col-span-full text-sm text-fg-muted">{copy.marketplaceEmpty}</li>
          ) : (
            extensionsList.map((e) => {
              const kind = extensionInstallKind(extensions, e.id);
              const busy = rowBusy === e.id;
              const installed = extensions.find(value => value.pluginId === e.id || value.provenance?.packageName === e.id);
              const localized = e.localizations?.[language.startsWith('zh') ? 'zh-CN' : 'en'];
              const displayName = localized?.displayName ?? e.name;
              const description = localized?.description ?? e.description;
              return (
                <li key={e.id} className={extensionCardClass}>
                  <button
                    type="button"
                    aria-label={`${displayName}, ${copy.marketplaceDetailTitle}`}
                    onClick={() => installed?.pluginId ? navigate(pluginDetailPath(installed.pluginId, 'installed', false, location.pathname + location.search)) : dispatch({ type: 'patch', patch: { detailPkg: e.id } })}
                    className={extensionCardTriggerClass}
                  />
                  <div className="pointer-events-none relative flex items-start gap-3">
                    <CapabilityIcon iconUrl={e.branding?.iconUrl} fallback={Package} />
                    <div className="min-w-0 flex-1">
                      <div className="flex min-w-0 items-start gap-1.5">
                        <h3 className="line-clamp-2 break-words font-semibold leading-snug text-fg" title={displayName}>{displayName}</h3>
                        {e.verified ? <CheckCircle className="mt-0.5 size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" strokeWidth={1.75} aria-label="Verified" /> : null}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-subtle">
                        {e.version ? <span>v{e.version}</span> : null}
                        {kind === 'user' ? <span className={!!installed && pluginNeedsAuthorization(installed) ? 'text-amber-700 dark:text-amber-400' : 'text-fg-muted'}>{!!installed && pluginNeedsAuthorization(installed) ? (language.startsWith('zh') ? '需要授权' : 'Authorization required') : copy.marketplaceInstalled}</span> : null}
                      </div>
                    </div>
                    <div role="group" className="pointer-events-auto relative z-10 flex max-w-[45%] shrink-0 items-start">
                      {kind === 'bundled' ? (
                        <span className="rounded-md bg-surface-hover px-2 py-1 text-[11px] font-medium text-fg-muted">
                          {copy.marketplaceBuiltin}
                        </span>
                      ) : kind === 'user' ? (
                        <>
                          {e.packageType === 'plugin' ? <Button variant="tonal"
                            type="button"
                            onClick={() => installed?.pluginId && pluginCanStart(installed) ? navigate(pluginStartPath(displayName, language.startsWith('zh'), installed.pluginId)) : installed?.pluginId ? navigate(pluginDetailPath(installed.pluginId, 'installed', pluginNeedsAuthorization(installed), location.pathname + location.search)) : dispatch({ type: 'patch', patch: { detailPkg: e.id, quickInstallPkg: null } })}
                            className="rounded-lg text-xs"
                          >
                            {!!installed && pluginNeedsAuthorization(installed) ? (language.startsWith('zh') ? '去授权' : 'Connect account') : installed && pluginCanStart(installed) ? (language.startsWith('zh') ? '开始使用' : 'Start using') : (language.startsWith('zh') ? '管理插件' : 'Manage plugin')}
                          </Button> : <Button variant="tonal"
                            type="button"
                            disabled={busy}
                            onClick={() => setConfirmUninstallId(e.id)}
                            className="gap-1.5 rounded-lg text-xs"
                          >
                            {busy ? (
                              <Loader2 className="size-3.5 animate-spin" aria-hidden />
                            ) : (
                              <Trash2 className="size-3.5" strokeWidth={2} aria-hidden />
                            )}
                            {copy.marketplaceUninstall}
                          </Button>}
                        </>
                      ) : (
                        <Button variant="tonal"
                          type="button"
                          onClick={() => dispatch({
                            type: 'patch',
                            patch: { detailPkg: e.id, quickInstallPkg: null },
                          })}
                          className="min-w-16 rounded-lg text-xs"
                        >
                          {e.packageType === 'plugin'
                            ? (language.startsWith('zh') ? '安装' : 'Install')
                            : copy.marketplaceReview}
                        </Button>
                      )}
                    </div>
                  </div>
                  {description ? <p className="pointer-events-none relative mt-3 line-clamp-3 text-sm leading-relaxed text-fg-muted">{description}</p> : null}
                  {(e.categories?.length ?? 0) > 0 ? <div className="pointer-events-none relative mt-3 flex flex-wrap gap-1.5">{e.categories?.map(c => <span key={c} className="max-w-full truncate rounded-md bg-surface-inset px-2 py-0.5 text-xs text-fg-muted">{c}</span>)}</div> : null}
                </li>
              );
            })
          )}
        </ul>
      )}

      {detailPkg ? (
        <ExtensionMarketplaceDetailDialog
          packageName={detailPkg}
          autoInstall={quickInstallPkg === detailPkg}
          copy={copy}
          extensions={extensions}
          onClose={() => dispatch({ type: 'patch', patch: { detailPkg: null, quickInstallPkg: null } })}
          onInstall={runInstall}
          onUninstall={runUninstall}
        />
      ) : null}
      <ConfirmDialog
        open={confirmUninstallId !== null}
        onCancel={() => setConfirmUninstallId(null)}
        title={copy.marketplaceUninstall}
        description={copy.marketplaceUninstallConfirm}
        confirmLabel={copy.marketplaceUninstall}
        destructive
        onConfirm={() => {
          const targetId = confirmUninstallId;
          setConfirmUninstallId(null);
          if (targetId) {
            void runUninstall(targetId).catch(() => {
              /* error surfaced via actionError */
            });
          }
        }}
      />
    </div>
  );
}

function ExtensionMarketplaceDetailDialog({
  packageName,
  autoInstall,
  copy,
  extensions,
  onClose,
  onInstall,
  onUninstall,
}: {
  packageName: string;
  autoInstall: boolean;
  copy: MessageBundle['extensionsPage'];
  extensions: ExtensionApiRow[];
  onClose: () => void;
  onInstall: (name: string, overwrite: boolean) => Promise<void>;
  onUninstall: (id: string) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [detailConfirm, setDetailConfirm] = useState<'reinstall' | 'uninstall' | null>(null);
  const language = useLocaleStore(state => state.language);
  const [riskAccepted, setRiskAccepted] = useState(false);
  const hasToken = useGatewayStore((s) => Boolean(s.conversationId));
  const key = hasToken ? `ext-mp-detail-${packageName}` : null;
  const { data, error, isLoading } = useSWR(
    key,
    async () => getExtensionMarketplacePackageDetail(packageName),
    { revalidateOnFocus: false },
  );

  const installKind = extensionInstallKind(extensions, packageName);
  const userInstalled = installKind === 'user';
  const permissions = data?.manifest?.permissions;
  const permissionEntries = permissions && typeof permissions === 'object' && !Array.isArray(permissions)
    ? Object.entries(permissions)
    : [];

  const readmeMd =
    data?.readme?.trim() ||
    (data?.description?.trim() ? `### ${data.name}\n\n${data.description}` : `*${copy.marketplaceNoReadme}*`);

  if (data?.format === 'agent-plugin') return <AgentPluginDialog
    extension={extensions.find(extension => extension.provenance?.packageName === packageName || extension.pluginId === data.manifest?.name)}
    initialSource={`store:${packageName}`}
    marketplace={data}
    autoInstall={autoInstall}
    onClose={onClose}
  />;

  return (
    <Dialog.Root defaultOpen onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-[130] bg-scrim" />
        <Dialog.Content
          className="xopc-dialog-content fixed left-1/2 top-1/2 z-[131] flex h-[min(44rem,calc(100vh-1.5rem))] w-[min(42rem,calc(100vw-1.5rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-edge bg-surface-overlay"
          onOpenAutoFocus={(e) => e.preventDefault()}
        >
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-edge px-4 py-3">
            <button
              type="button"
              onClick={onClose}
              className="inline-flex size-9 items-center justify-center rounded-lg text-fg-muted hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              aria-label={copy.detailBack}
            >
              <ArrowLeft className="size-5" />
            </button>
            <Dialog.Title className="min-w-0 flex-1 truncate text-center text-sm font-semibold text-fg">
              {copy.marketplaceDetailTitle}
            </Dialog.Title>
            <button
              type="button"
              onClick={onClose}
              className="inline-flex size-9 items-center justify-center rounded-lg text-fg-muted hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              aria-label={copy.detailClose}
            >
              <X className="size-5" />
            </button>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-5">
            {isLoading && !data ? (
              <div className="space-y-4" aria-label={copy.marketplaceLoading}>
                <Skeleton className="h-6 w-48" />
                <Skeleton className="h-4 w-28" />
                <div className="grid gap-3 sm:grid-cols-2">
                  <Skeleton className="h-12" />
                  <Skeleton className="h-12" />
                </div>
                <Skeleton className="h-28 w-full" />
                <Skeleton className="h-36 w-full" />
              </div>
            ) : error ? (
              <div className="rounded-lg border border-red-300/70 bg-red-50 p-4 text-sm dark:border-red-900 dark:bg-red-950/30">
                <p className="font-medium text-red-700 dark:text-red-300">{copy.marketplaceDetailLoadFailed}</p>
                <p className="mt-1 break-words text-red-600 dark:text-red-400">
                  {error instanceof Error ? error.message : copy.marketplaceLoadFailed}
                </p>
              </div>
            ) : data ? (
              <>
                <h3 className="text-lg font-semibold text-fg">{data.name}</h3>
                <p className="mt-1 text-xs text-fg-muted">
                  <code className="rounded bg-surface-panel px-1 py-0.5">{data.id}</code>
                </p>
                <dl className="mt-3 grid gap-2 text-xs text-fg-muted sm:grid-cols-2">
                  <div>
                    <dt className="font-medium text-fg">{copy.marketplaceAuthor}</dt>
                    <dd>{data.author.username}</dd>
                  </div>
                  <div>
                    <dt className="font-medium text-fg">{copy.marketplaceVersion}</dt>
                    <dd>{data.latestVersion.version}</dd>
                  </div>
                  <div>
                    <dt className="font-medium text-fg">{copy.marketplaceDownloads}</dt>
                    <dd>{data.downloads}</dd>
                  </div>
                </dl>
                <PluginScopePreview data={data} zh={language.startsWith('zh')} />
                {installKind !== 'bundled' ? (
                  <section className="mt-5 space-y-3 rounded-lg border border-edge bg-surface-base p-4">
                    <div className="flex items-start gap-2.5">
                      {data.installability.available ? (
                        <ShieldCheck className="mt-0.5 size-5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden />
                      ) : (
                        <AlertTriangle className="mt-0.5 size-5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
                      )}
                      <div className="min-w-0">
                        <h4 className="text-sm font-semibold text-fg">
                          {data.installability.available
                            ? copy.marketplaceRiskTitle
                            : copy.marketplaceUnavailableTitle}
                        </h4>
                        <p className="mt-1 text-xs leading-relaxed text-fg-muted">
                          {data.installability.available
                            ? copy.marketplaceCodeRisk
                            : data.installability.reason ?? copy.marketplaceUnavailableBody}
                        </p>
                      </div>
                    </div>

                    {data.installability.available ? (
                      <>
                        <dl className="grid gap-2 text-xs text-fg-muted sm:grid-cols-2">
                          <div>
                            <dt className="font-medium text-fg">{copy.marketplaceIntegrity}</dt>
                            <dd>{copy.marketplaceIntegrityVerified}</dd>
                          </div>
                          <div>
                            <dt className="font-medium text-fg">{copy.marketplaceDependencies}</dt>
                            <dd>{data.packageSummary?.dependencyCount ?? 0}</dd>
                          </div>
                        </dl>
                        <div className="text-xs text-fg-muted">
                          <p className="font-medium text-fg">{copy.marketplacePermissions}</p>
                          {permissionEntries.length > 0 ? (
                            <ul className="mt-1 space-y-1">
                              {permissionEntries.map(([name, value]) => (
                                <li key={name} className="break-words">
                                  <code>{name}</code>: {Array.isArray(value) ? value.join(', ') : String(value)}
                                </li>
                              ))}
                            </ul>
                          ) : (
                            <p className="mt-1">{copy.marketplacePermissionsNone}</p>
                          )}
                        </div>
                        {(data.packageSummary?.lifecycleScripts.length ?? 0) > 0 ? (
                          <p className="text-xs leading-relaxed text-amber-700 dark:text-amber-300">
                            {copy.marketplaceLifecycleScripts}: {data.packageSummary?.lifecycleScripts.join(', ')}
                          </p>
                        ) : null}
                        <label className="flex cursor-pointer items-start gap-2 text-sm text-fg">
                          <input
                            type="checkbox"
                            checked={riskAccepted}
                            onChange={(event) => setRiskAccepted(event.target.checked)}
                            className="mt-0.5 size-4 rounded border-edge accent-[var(--color-accent)]"
                          />
                          <span>{copy.marketplaceRiskConfirm}</span>
                        </label>
                      </>
                    ) : null}
                  </section>
                ) : null}
                {data.readme?.trim() ? (
                  <h4 className="mb-2 mt-6 text-sm font-semibold text-fg">
                    {copy.marketplaceDetailReadmeHeading}
                  </h4>
                ) : null}
                <div className="markdown-content min-w-0 break-words text-sm">
                  <MarkdownView content={readmeMd} />
                </div>
              </>
            ) : null}
          </div>

          {data ? (
            <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-edge-subtle px-5 py-4">
              {installKind === 'bundled' ? (
                <div className="flex w-full flex-col items-stretch gap-2">
                  <p className="text-sm leading-relaxed text-fg-muted">{copy.marketplaceBuiltinManageHint}</p>
                  <Link
                    to="/capabilities/extensions?tab=builtin"
                    onClick={onClose}
                    className="inline-flex w-fit items-center justify-center rounded-lg border border-edge px-3 py-2 text-sm font-medium text-fg hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    {copy.marketplaceBuiltinGoBuiltin}
                  </Link>
                </div>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={busy || !data.installability.available || !riskAccepted}
                    onClick={() => {
                      if (userInstalled) {
                        setDetailConfirm('reinstall');
                        return;
                      }
                      setBusy(true);
                      void onInstall(packageName, false)
                        .catch(() => {
                          /* parent sets actionError */
                        })
                        .finally(() => setBusy(false));
                    }}
                    className={cn(
                      'inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium',
                      'bg-accent text-on-accent shadow-surface hover:bg-accent-hover',
                      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface-panel',
                      'disabled:pointer-events-none disabled:opacity-50',
                    )}
                  >
                    {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
                    {userInstalled ? copy.marketplaceReinstall : copy.marketplaceInstall}
                  </button>
                  {userInstalled ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setDetailConfirm('uninstall')}
                      className={cn(
                        'inline-flex items-center justify-center gap-1.5 rounded-lg border border-edge px-3 py-2 text-sm font-medium text-fg',
                        'hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                        'disabled:pointer-events-none disabled:opacity-50',
                      )}
                    >
                      <Trash2 className="size-4 shrink-0" aria-hidden />
                      {copy.marketplaceUninstall}
                    </button>
                  ) : null}
                </>
              )}
            </div>
          ) : null}
        </Dialog.Content>
      </Dialog.Portal>
      <ConfirmDialog
        open={detailConfirm !== null}
        onCancel={() => setDetailConfirm(null)}
        title={detailConfirm === 'reinstall' ? copy.marketplaceReinstall : copy.marketplaceUninstall}
        description={detailConfirm === 'reinstall' ? copy.marketplaceReinstallConfirm : copy.marketplaceUninstallConfirm}
        confirmLabel={detailConfirm === 'reinstall' ? copy.marketplaceReinstall : copy.marketplaceUninstall}
        destructive={detailConfirm === 'uninstall'}
        onConfirm={() => {
          const mode = detailConfirm;
          setDetailConfirm(null);
          if (mode === 'reinstall') {
            setBusy(true);
            void onInstall(packageName, true)
              .catch(() => {
                /* parent sets actionError */
              })
              .finally(() => setBusy(false));
          } else if (mode === 'uninstall') {
            setBusy(true);
            void onUninstall(packageName)
              .then(() => onClose())
              .catch(() => {
                /* parent */
              })
              .finally(() => setBusy(false));
          }
        }}
      />
    </Dialog.Root>
  );
}
