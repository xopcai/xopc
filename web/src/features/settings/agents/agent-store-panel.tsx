import * as Dialog from '@radix-ui/react-dialog';
import {
  ArrowUpCircle,
  BadgeCheck,
  BookOpen,
  Check,
  Clock,
  CopyPlus,
  Download,
  Loader2,
  MessageSquare,
  Plug,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import useSWR from 'swr';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/cn';

import {
  fetchAgentStoreCatalog,
  fetchAgentStoreDetail,
  installAgentFromStore,
  upgradeStoreAgent,
  type StoreAgentCatalogItem,
  type StoreAgentInstallPayload,
} from './agent-store-api';

function localizedDisplay(item: StoreAgentCatalogItem, zh: boolean): { title: string; description: string } {
  const loc = item.localizations?.[zh ? 'zh-CN' : 'en'] ?? item.localizations?.en ?? item.localizations?.['zh-CN'];
  return {
    title: loc?.displayName ?? item.name,
    description: loc?.description ?? item.description,
  };
}

function StoreAgentIcon({ item, size = 'md' }: { item: Pick<StoreAgentCatalogItem, 'branding' | 'name' | 'agentMeta'>; size?: 'md' | 'lg' }) {
  const [failed, setFailed] = useState(false);
  const frame = size === 'lg' ? 'size-12 rounded-2xl' : 'size-10 rounded-xl';
  const imgSize = size === 'lg' ? 'size-10' : 'size-8';
  return (
    <span className={cn('flex shrink-0 items-center justify-center overflow-hidden border border-edge bg-surface-elevated', frame)}>
      {item.branding?.iconUrl && !failed ? (
        <img
          src={item.branding.iconUrl}
          alt=""
          loading="lazy"
          draggable={false}
          className={cn(imgSize, 'object-contain')}
          onError={() => setFailed(true)}
        />
      ) : (
        <span className="text-base">{item.agentMeta?.emoji ?? '🤖'}</span>
      )}
    </span>
  );
}

function AgentStoreSkeleton() {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {Array.from({ length: 7 }, (_, i) => (
          <Skeleton key={i} className="h-8 w-20 rounded-full" />
        ))}
      </div>
      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton key={i} className="h-40 rounded-xl" />
        ))}
      </div>
    </div>
  );
}

export function AgentStoreDetailModal({
  packageName,
  version,
  zh,
  onClose,
  onInstalled,
  onStartChat,
}: {
  packageName: string | null;
  version?: string;
  zh: boolean;
  onClose: () => void;
  onInstalled: () => void;
  onStartChat: (agentId: string) => void;
}) {
  const navigate = useNavigate();
  const [installing, setInstalling] = useState(false);
  const [installError, setInstallError] = useState<string | null>(null);
  const [includeRoutines, setIncludeRoutines] = useState(true);
  const [installReceipt, setInstallReceipt] = useState<StoreAgentInstallPayload | null>(null);

  const { data: detail, error, isLoading, mutate } = useSWR(
    packageName ? ['agent-store-detail', packageName] : null,
    () => fetchAgentStoreDetail(packageName!),
    { revalidateOnFocus: false },
  );

  useEffect(() => {
    setInstallError(null);
    setInstallReceipt(null);
    setIncludeRoutines(true);
  }, [packageName]);

  const handleInstall = async (remix = false) => {
    if (!packageName) return;
    setInstalling(true);
    setInstallError(null);
    try {
      const result = await installAgentFromStore({
        packageName,
        ...(version ? { version } : {}),
        remix,
        includeRoutines,
      });
      setInstallReceipt(result);
      await mutate();
      onInstalled();
    } catch (cause) {
      setInstallError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setInstalling(false);
    }
  };

  const titleAndDesc = detail ? localizedDisplay(detail, zh) : null;
  const meta = detail?.agentMeta;

  return (
    <Dialog.Root open={Boolean(packageName)} onOpenChange={(open) => { if (!open && !installing) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[1px]" />
        <Dialog.Content
          className="fixed left-1/2 top-1/2 z-50 flex h-[min(82vh,740px)] w-[min(94vw,720px)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-edge bg-surface-elevated shadow-xl focus:outline-none"
        >
          <div className="flex shrink-0 items-start justify-between gap-4 border-b border-edge px-6 py-4">
            <div className="flex min-w-0 items-center gap-3.5">
              {detail ? <StoreAgentIcon item={detail} size="lg" /> : <Skeleton className="size-12 rounded-2xl" />}
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <Dialog.Title className="truncate text-lg font-semibold text-fg">
                    {titleAndDesc?.title ?? packageName ?? ''}
                  </Dialog.Title>
                  {detail?.verified ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                      <BadgeCheck className="size-3" />
                      {zh ? '官方认证' : 'Verified'}
                    </span>
                  ) : null}
                </div>
                <Dialog.Description className="mt-0.5 truncate text-xs text-fg-muted">
                  {detail ? `@${detail.author.username} · ${detail.name}` : (zh ? '正在加载智能体详情…' : 'Loading agent details…')}
                </Dialog.Description>
              </div>
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label={zh ? '关闭' : 'Close'}
                className="rounded-lg p-1.5 text-fg-muted hover:bg-surface-hover hover:text-fg"
              >
                <X className="size-4" />
              </button>
            </Dialog.Close>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5 space-y-5">
            {isLoading ? (
              <div className="space-y-3">
                <Skeleton className="h-16 rounded-xl" />
                <Skeleton className="h-28 rounded-xl" />
                <Skeleton className="h-28 rounded-xl" />
              </div>
            ) : error || !detail ? (
              <p className="rounded-xl bg-danger-soft px-4 py-3 text-sm text-danger-fg">
                {error instanceof Error ? error.message : (zh ? '无法加载商店智能体详情' : 'Failed to load store agent detail')}
              </p>
            ) : (
              <>
                {installError ? (
                  <p className="rounded-xl bg-danger-soft px-4 py-2.5 text-sm text-danger-fg">{installError}</p>
                ) : null}

                {installReceipt ? (
                  <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 space-y-3">
                    <div className="flex items-center gap-2 text-sm font-medium text-emerald-700 dark:text-emerald-300">
                      <Check className="size-4" />
                      {installReceipt.alreadyInstalled
                        ? (zh ? `已安装为本机智能体「${installReceipt.agent.id}」` : `Already installed as "${installReceipt.agent.id}"`)
                        : (zh ? `安装成功！已创建可编辑本机副本「${installReceipt.agent.id}」` : `Installed! Editable local copy "${installReceipt.agent.id}" is ready.`)}
                    </div>
                    {installReceipt.createdRoutineIds.length > 0 ? (
                      <p className="text-xs text-fg-muted">
                        {zh
                          ? `已导入 ${installReceipt.createdRoutineIds.length} 个定时任务（安全起见默认关闭，可随时前往自动化面板开启）。`
                          : `Imported ${installReceipt.createdRoutineIds.length} routine(s), disabled by default for safety.`}
                      </p>
                    ) : null}
                    <div className="flex flex-wrap gap-2">
                      <Button variant="primary" className="px-3 py-1.5 text-xs" onClick={() => { onClose(); onStartChat(installReceipt.agent.id); }}>
                        <MessageSquare className="size-3.5" />
                        {zh ? '立即开始对话' : 'Start Chat'}
                      </Button>
                      {installReceipt.createdRoutineIds.length > 0 ? (
                        <Button variant="secondary" className="px-3 py-1.5 text-xs" onClick={() => { onClose(); navigate('/automations'); }}>
                          <Clock className="size-3.5" />
                          {zh ? '查看定时任务' : 'Review Routines'}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                ) : null}

                <p className="text-sm leading-relaxed text-fg">{titleAndDesc?.description}</p>

                {meta?.oneJob || meta?.antiJobs?.length ? (
                  <div className="rounded-xl border border-edge bg-surface p-4 space-y-3">
                    {meta.oneJob ? (
                      <div>
                        <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-fg-muted">
                          <Sparkles className="size-3.5 text-accent" />
                          {zh ? '核心职责 · One Job' : 'One Job'}
                        </div>
                        <p className="mt-1 text-sm text-fg">{meta.oneJob}</p>
                      </div>
                    ) : null}
                    {meta.antiJobs?.length ? (
                      <div>
                        <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-fg-muted">
                          <ShieldAlert className="size-3.5" />
                          {zh ? '明确边界 · Anti-Jobs' : 'Boundaries & Anti-Jobs'}
                        </div>
                        <ul className="mt-1.5 list-disc space-y-1 pl-4 text-xs text-fg-muted">
                          {meta.antiJobs.map((rule, idx) => <li key={idx}>{rule}</li>)}
                        </ul>
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {meta?.playbooks?.length ? (
                  <div className="space-y-2">
                    <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-fg-muted">
                      <BookOpen className="size-3.5" />
                      {zh ? `自带 Playbooks（${meta.playbooks.length}）` : `Bundled Playbooks (${meta.playbooks.length})`}
                    </div>
                    <div className="grid gap-2 sm:grid-cols-2">
                      {meta.playbooks.map((pb) => (
                        <div key={pb.name} className="rounded-xl border border-edge bg-surface p-3">
                          <div className="text-sm font-medium text-fg">{pb.title}</div>
                          <div className="font-mono text-[11px] text-fg-muted">{pb.name}</div>
                          {pb.summary ? <p className="mt-1 text-xs text-fg-muted">{pb.summary}</p> : null}
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}

                {meta?.routines?.length ? (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-fg-muted">
                        <Clock className="size-3.5" />
                        {zh ? `附带自主定时任务（${meta.routines.length}）` : `Bundled Routines (${meta.routines.length})`}
                      </div>
                      <label className="flex items-center gap-1.5 text-xs text-fg-muted">
                        <input
                          type="checkbox"
                          checked={includeRoutines}
                          onChange={(e) => setIncludeRoutines(e.target.checked)}
                          className="size-3.5 rounded"
                        />
                        {zh ? '一并导入（默认关闭）' : 'Import (disabled by default)'}
                      </label>
                    </div>
                    <div className="space-y-2">
                      {meta.routines.map((rt) => (
                        <div key={rt.id} className="flex items-center justify-between gap-3 rounded-xl border border-edge bg-surface px-3.5 py-2.5 text-xs">
                          <span className="font-medium text-fg">{rt.name}</span>
                          <span className="font-mono text-fg-muted">{rt.scheduleSummary}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}

                {detail.dependencyStatus?.length ? (
                  <div className="space-y-2">
                    <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-fg-muted">
                      <Plug className="size-3.5" />
                      {zh ? '关联应用与插件能力' : 'Connected Capabilities'}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {detail.dependencyStatus.map((dep) => (
                        <span
                          key={`${dep.kind}:${dep.name}`}
                          className="inline-flex items-center gap-1.5 rounded-full border border-edge bg-surface px-3 py-1 text-xs text-fg"
                          title={dep.reason}
                        >
                          <span className="font-medium">{dep.displayName ?? dep.name}</span>
                          <span className={cn(
                            'text-[10px]',
                            dep.status === 'installed' ? 'text-emerald-600 dark:text-emerald-400' : 'text-fg-muted',
                          )}>
                            {dep.status === 'installed'
                              ? (zh ? '已就绪' : 'Ready')
                              : dep.status === 'needs_auth'
                                ? (zh ? '待授权' : 'Needs auth')
                                : (dep.required ? (zh ? '必需·未安装' : 'Required') : (zh ? '推荐·可选' : 'Optional'))}
                          </span>
                        </span>
                      ))}
                    </div>
                  </div>
                ) : null}

                {meta?.starterPrompts?.length ? (
                  <div className="space-y-2">
                    <div className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
                      {zh ? '安装后可直接提问' : 'Try asking'}
                    </div>
                    <ul className="space-y-1.5">
                      {meta.starterPrompts.map((prompt, idx) => (
                        <li key={idx} className="rounded-lg bg-surface px-3 py-2 text-xs text-fg-muted">
                          “{prompt}”
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </>
            )}
          </div>

          <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-edge bg-surface px-6 py-3.5">
            <span className="text-xs text-fg-muted">
              {zh ? '克隆为本地可编辑副本 · 继承你的默认模型与安全护栏' : 'Clones as an editable local copy · inherits your default model & guardrails'}
            </span>
            <div className="flex items-center gap-2">
              {detail?.installed && detail.installedAgentId ? (
                <>
                  <Button
                    variant="secondary"
                    className="px-3 py-1.5 text-xs"
                    disabled={installing}
                    onClick={() => void handleInstall(true)}
                  >
                    <CopyPlus className="size-3.5" />
                    {zh ? '再克隆一份' : 'Clone Copy'}
                  </Button>
                  <Button
                    variant="primary"
                    className="px-3 py-1.5 text-xs"
                    onClick={() => { onClose(); onStartChat(detail.installedAgentId!); }}
                  >
                    <MessageSquare className="size-3.5" />
                    {zh ? '开始对话' : 'Start Chat'}
                  </Button>
                </>
              ) : (
                <Button
                  variant="primary"
                  className="px-3 py-1.5 text-xs"
                  disabled={installing || !detail}
                  onClick={() => void handleInstall(false)}
                >
                  {installing ? <Loader2 className="size-3.5 animate-spin" /> : <Download className="size-3.5" />}
                  {installing ? (zh ? '安装中…' : 'Installing…') : (zh ? '安装到我的 xopc' : 'Install to xopc')}
                </Button>
              )}
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function AgentStorePanel({
  search,
  zh,
  initialInstallSlug,
  initialInstallVersion,
  onClearInitialInstall,
  onCatalogMutated,
  onStartChat,
}: {
  search: string;
  zh: boolean;
  initialInstallSlug?: string | null;
  initialInstallVersion?: string | null;
  onClearInitialInstall?: () => void;
  onCatalogMutated: () => void;
  onStartChat: (agentId: string) => void;
}) {
  const [selectedCategory, setSelectedCategory] = useState('');
  const [selectedSlug, setSelectedSlug] = useState<string | null>(initialInstallSlug ?? null);
  const [selectedVersion, setSelectedVersion] = useState<string | undefined>(initialInstallVersion ?? undefined);
  const [upgradingId, setUpgradingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    if (initialInstallSlug) {
      setSelectedSlug(initialInstallSlug);
      setSelectedVersion(initialInstallVersion ?? undefined);
    }
  }, [initialInstallSlug, initialInstallVersion]);

  const locale = zh ? 'zh-CN' : 'en';
  const { data, error, isLoading, mutate } = useSWR(
    ['agent-store-catalog', search.trim(), selectedCategory, locale],
    () => fetchAgentStoreCatalog({
      q: search.trim() || undefined,
      category: selectedCategory || undefined,
      locale,
    }),
    { revalidateOnFocus: false },
  );

  const handleUpgrade = async (item: StoreAgentCatalogItem) => {
    if (!item.installedAgentId) return;
    setUpgradingId(item.installedAgentId);
    setActionError(null);
    try {
      await upgradeStoreAgent(item.installedAgentId);
      await mutate();
      onCatalogMutated();
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setUpgradingId(null);
    }
  };

  if (isLoading && !data) {
    return <AgentStoreSkeleton />;
  }

  if (error && !data) {
    return (
      <div className="rounded-xl border border-edge bg-surface-elevated p-6 space-y-3">
        <p className="text-sm text-danger-fg">
          {zh ? '无法连接到 Agent 商店：' : 'Unable to reach Agent Store: '}
          {error instanceof Error ? error.message : String(error)}
        </p>
        <Button variant="secondary" className="px-3 py-1.5 text-xs" onClick={() => void mutate()}>
          {zh ? '重试' : 'Retry'}
        </Button>
      </div>
    );
  }

  const items = data?.items ?? [];
  const categories = data?.categories ?? [];

  return (
    <div className="space-y-4">
      {actionError ? (
        <p className="rounded-xl bg-danger-soft px-3 py-2 text-sm text-danger-fg">{actionError}</p>
      ) : null}

      {categories.length > 0 ? (
        <div role="group" aria-label={zh ? '智能体分类' : 'Agent categories'} className="flex flex-wrap gap-2">
          {[{ id: '', label: zh ? '全部' : 'All' }, ...categories].map((cat) => {
            const active = selectedCategory === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                aria-pressed={active}
                onClick={() => setSelectedCategory(cat.id)}
                className={cn(
                  'rounded-full border px-3 py-1.5 text-xs font-medium transition-colors',
                  active
                    ? 'border-accent/40 bg-accent-soft text-accent'
                    : 'border-edge bg-surface-elevated text-fg-muted hover:bg-surface-hover hover:text-fg',
                )}
              >
                {cat.label}
              </button>
            );
          })}
        </div>
      ) : null}

      {items.length === 0 ? (
        <div className="rounded-xl border border-edge bg-surface-elevated p-8 text-center text-sm text-fg-muted">
          {zh ? '没有匹配的商店智能体。' : 'No matching store agents found.'}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
          {items.map((item) => {
            const { title, description } = localizedDisplay(item, zh);
            const playbookCount = item.agentMeta?.playbooks?.length ?? 0;
            const routineCount = item.agentMeta?.routines?.length ?? 0;
            const depCount =
              (item.agentMeta?.dependencies?.plugins?.length ?? 0) +
              (item.agentMeta?.dependencies?.skills?.length ?? 0) +
              (item.agentMeta?.dependencies?.apps?.length ?? 0);

            return (
              <div
                key={item.id}
                onClick={() => { setSelectedSlug(item.name); setSelectedVersion(undefined); }}
                className="group flex cursor-pointer flex-col justify-between rounded-xl border border-edge bg-surface-elevated p-4 transition-colors hover:border-edge-strong hover:bg-surface-hover"
              >
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-3">
                      <StoreAgentIcon item={item} />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <h3 className="truncate text-sm font-semibold text-fg">{title}</h3>
                          {item.verified ? (
                            <BadgeCheck className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                          ) : null}
                        </div>
                        <p className="truncate font-mono text-[11px] text-fg-muted">{item.name}</p>
                      </div>
                    </div>
                    {item.installed ? (
                      <span className="shrink-0 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                        {zh ? '已安装' : 'Installed'}
                      </span>
                    ) : null}
                  </div>

                  <p className="mt-2.5 line-clamp-2 text-xs leading-relaxed text-fg-muted">
                    {description}
                  </p>

                  {(playbookCount > 0 || routineCount > 0 || depCount > 0) ? (
                    <div className="mt-3 flex flex-wrap gap-1.5 text-[11px] text-fg-muted">
                      {playbookCount > 0 ? (
                        <span className="rounded-md bg-surface px-2 py-0.5">
                          {zh ? `${playbookCount} Playbooks` : `${playbookCount} playbooks`}
                        </span>
                      ) : null}
                      {routineCount > 0 ? (
                        <span className="rounded-md bg-surface px-2 py-0.5">
                          {zh ? `${routineCount} 定时任务` : `${routineCount} routines`}
                        </span>
                      ) : null}
                      {depCount > 0 ? (
                        <span className="rounded-md bg-surface px-2 py-0.5">
                          {zh ? `${depCount} 关联能力` : `${depCount} apps`}
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                </div>

                <div
                  className="mt-4 flex items-center justify-between gap-2 border-t border-edge/60 pt-3"
                  onClick={(e) => e.stopPropagation()}
                >
                  <span className="text-[11px] text-fg-muted">@{item.author.username}</span>
                  <div className="flex items-center gap-1.5">
                    {item.installed && item.updateAvailable && item.installedAgentId ? (
                      <Button
                        variant="secondary"
                        className="px-2.5 py-1 text-xs"
                        disabled={upgradingId === item.installedAgentId}
                        onClick={() => void handleUpgrade(item)}
                      >
                        {upgradingId === item.installedAgentId
                          ? <Loader2 className="size-3 animate-spin" />
                          : <ArrowUpCircle className="size-3" />}
                        {zh ? '更新' : 'Update'}
                      </Button>
                    ) : null}
                    {item.installed && item.installedAgentId ? (
                      <Button
                        variant="secondary"
                        className="px-2.5 py-1 text-xs"
                        onClick={() => onStartChat(item.installedAgentId!)}
                      >
                        <MessageSquare className="size-3" />
                        {zh ? '对话' : 'Chat'}
                      </Button>
                    ) : (
                      <Button
                        variant="primary"
                        className="px-2.5 py-1 text-xs"
                        onClick={() => { setSelectedSlug(item.name); setSelectedVersion(undefined); }}
                      >
                        <Download className="size-3" />
                        {zh ? '查看与安装' : 'Install'}
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <AgentStoreDetailModal
        packageName={selectedSlug}
        version={selectedVersion}
        zh={zh}
        onClose={() => {
          setSelectedSlug(null);
          setSelectedVersion(undefined);
          onClearInitialInstall?.();
        }}
        onInstalled={() => {
          void mutate();
          onCatalogMutated();
        }}
        onStartChat={onStartChat}
      />
    </div>
  );
}
