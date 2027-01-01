import * as Dialog from '@radix-ui/react-dialog';
import * as Popover from '@radix-ui/react-popover';
import { resolveSkillPresentation } from '@xopcai/composer-core/skill-localization';
import {
  AlertCircle,
  Archive,
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  FolderPlus,
  GitBranch,
  LockKeyhole,
  Plus,
  Search,
  Store,
  Trash2,
  Upload,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { PopoverSelect } from '@/components/ui/popover-select';
import { Skeleton } from '@/components/ui/skeleton';
import { getChatSkillsCached, type ChatSkillsPayload } from '@/features/chat/palette/command-palette-api';
import { getMarketplaceSkills } from '@/features/skills/skill-api';
import { SkillCardIcon } from '@/features/skills/skill-card-icon';
import type { SkillsMarketplacePayload } from '@/features/skills/skill.types';
import { storeSkillPackageName } from '@/features/skills/skills-page.utils';
import { cn } from '@/lib/cn';
import { useInfiniteScroll } from '@/lib/use-infinite-scroll';
import { useLocaleStore } from '@/stores/locale-store';
import { fetchProjectSessions, type ProjectSession } from './api';
import {
  deleteProjectSkill,
  fetchProjectSkill,
  fetchProjectSkills,
  installProjectSkillFromMarketplace,
  installProjectSkillFromSource,
  uploadProjectSkill,
  type ProjectSkill,
  type ProjectSkillSource,
} from './project-skills-api';

type Copy = {
  title: string;
  description: string;
  add: string;
  empty: string;
  emptyHint: string;
  needWorkspaceTitle: string;
  needWorkspaceHint: string;
  bindWorkspace: string;
  xopcSource: string;
  agentsSource: string;
  sourceReadOnly: string;
  untrustedAgentsHint: string;
  openTrustSettings: string;
  shadowed: string;
  localTitle: string;
  inheritedTitle: string;
  inheritedSummary: string;
  inheritedExpand: string;
  inheritedCollapse: string;
  inheritedHint: string;
  sessionViewLabel: string;
  sessionViewAll: string;
  sessionFallback: string;
  sessionLoading: string;
  sessionAvailable: string;
  sessionUnavailableAgent: string;
  sessionUnavailableDisabled: string;
  sessionUnavailableRequirements: string;
  sessionUnavailableModel: string;
  sessionUnavailableTools: string;
  globalXopcSource: string;
  globalAgentsSource: string;
  bundledSource: string;
  extraSource: string;
  view: string;
  remove: string;
  removeConfirmTitle: string;
  removeConfirm: string;
  marketplace: string;
  marketplaceHint: string;
  marketplacePlaceholder: string;
  marketplaceEmpty: string;
  marketplaceDownloads: string;
  marketplaceInstalled: string;
  marketplacePrevious: string;
  marketplaceNext: string;
  marketplacePage: string;
  source: string;
  sourceHint: string;
  sourcePlaceholder: string;
  upload: string;
  uploadHint: string;
  install: string;
  installing: string;
  close: string;
};

export function ProjectSkillsPanel({
  projectId,
  hasFixedWorkspace,
  onOpenSettings,
  copy,
}: {
  projectId: string;
  hasFixedWorkspace: boolean;
  onOpenSettings?: () => void;
  copy: Copy;
}) {
  const language = useLocaleStore((state) => state.language);
  const [items, setItems] = useState<ProjectSkill[]>([]);
  const [inheritedItems, setInheritedItems] = useState<ProjectSkill[]>([]);
  const [sources, setSources] = useState<ProjectSkillSource[]>([]);
  const [sessions, setSessions] = useState<ProjectSession[]>([]);
  const [selectedConversationId, setSelectedConversationId] = useState('');
  const [sessionSkills, setSessionSkills] = useState<ChatSkillsPayload | null>(null);
  const [sessionSkillsLoading, setSessionSkillsLoading] = useState(false);
  const [loading, setLoading] = useState(hasFixedWorkspace);
  const [busy, setBusy] = useState(false);
  const [installingMarketplaceSkill, setInstallingMarketplaceSkill] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [installMode, setInstallMode] = useState<'marketplace' | 'source' | null>(null);
  const [preview, setPreview] = useState<ProjectSkill | null>(null);
  const [pendingRemove, setPendingRemove] = useState<ProjectSkill | null>(null);
  const [inheritedOpen, setInheritedOpen] = useState(false);
  const [marketplaceQuery, setMarketplaceQuery] = useState('');
  const [marketplacePage, setMarketplacePage] = useState(1);
  const [marketplaceHasMore, setMarketplaceHasMore] = useState(false);
  const [marketplacePayload, setMarketplacePayload] = useState<SkillsMarketplacePayload | null>(null);
  const [marketplaceLoading, setMarketplaceLoading] = useState(false);
  const [marketplaceLoadingMore, setMarketplaceLoadingMore] = useState(false);
  const [marketplaceError, setMarketplaceError] = useState('');
  const [marketplaceLoadMoreError, setMarketplaceLoadMoreError] = useState('');
  const [source, setSource] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const marketplaceRequestRef = useRef<AbortController | null>(null);
  const marketplaceLoadingMoreRef = useRef(false);

  const reload = useCallback(async () => {
    if (!hasFixedWorkspace) {
      setItems([]);
      setInheritedItems([]);
      setSources([]);
      setError('');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const result = await fetchProjectSkills(projectId);
      setItems(result.items);
      setInheritedItems(result.inheritedItems);
      setSources(result.sources);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [hasFixedWorkspace, projectId]);

  useEffect(() => {
    setSelectedConversationId('');
    setSessionSkills(null);
    setPreview(null);
    setPendingRemove(null);
    setInstallMode(null);
    setInheritedOpen(false);
  }, [projectId]);

  useEffect(() => { void reload(); }, [reload]);

  useEffect(() => {
    if (!hasFixedWorkspace) {
      setSessions([]);
      return;
    }
    let cancelled = false;
    void fetchProjectSessions(projectId).then((result) => {
      if (!cancelled) setSessions(result);
    }).catch(() => {
      if (!cancelled) setSessions([]);
    });
    return () => { cancelled = true; };
  }, [hasFixedWorkspace, projectId]);

  useEffect(() => {
    if (!selectedConversationId) {
      setSessionSkills(null);
      return;
    }
    const session = sessions.find((candidate) => candidate.key === selectedConversationId);
    let cancelled = false;
    setSessionSkills(null);
    setError('');
    setSessionSkillsLoading(true);
    void getChatSkillsCached(session?.agentId ?? session?.routing?.agentId, selectedConversationId, true)
      .then((payload) => { if (!cancelled) setSessionSkills(payload); })
      .catch((err: unknown) => { if (!cancelled) setError(err instanceof Error ? err.message : String(err)); })
      .finally(() => { if (!cancelled) setSessionSkillsLoading(false); });
    return () => { cancelled = true; };
  }, [selectedConversationId, sessions]);

  const fetchMarketplacePage = useCallback(async (page: number, query: string) => {
    marketplaceRequestRef.current?.abort();
    const controller = new AbortController();
    marketplaceRequestRef.current = controller;
    const isLoadMore = page > 1;
    if (isLoadMore) {
      marketplaceLoadingMoreRef.current = true;
      setMarketplaceLoadingMore(true);
      setMarketplaceLoadMoreError('');
    } else {
      setMarketplaceLoading(true);
      setMarketplaceLoadingMore(false);
      setMarketplaceError('');
      setMarketplaceLoadMoreError('');
      setMarketplacePayload(null);
      setMarketplacePage(1);
      setMarketplaceHasMore(false);
    }
    try {
      const payload = await getMarketplaceSkills({
        q: query,
        page,
        pageSize: 8,
        sort: 'downloads',
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setMarketplacePage(payload.meta.page);
      setMarketplaceHasMore(payload.items.length > 0 && payload.meta.page < payload.meta.totalPages);
      setMarketplacePayload((previous) => {
        if (!isLoadMore || !previous) return payload;
        const merged = [...new Map([...previous.items, ...payload.items].map((item) => [item.id, item])).values()];
        return { ...payload, items: merged };
      });
    } catch (err: unknown) {
      if (!controller.signal.aborted) {
        const message = err instanceof Error ? err.message : String(err);
        if (isLoadMore) setMarketplaceLoadMoreError(message);
        else setMarketplaceError(message);
      }
    } finally {
      if (!controller.signal.aborted) {
        marketplaceLoadingMoreRef.current = false;
        setMarketplaceLoading(false);
        setMarketplaceLoadingMore(false);
      }
    }
  }, []);

  useEffect(() => {
    if (installMode !== 'marketplace') return;
    const timer = window.setTimeout(() => {
      void fetchMarketplacePage(1, marketplaceQuery);
    }, 250);
    return () => {
      window.clearTimeout(timer);
      marketplaceRequestRef.current?.abort();
      marketplaceLoadingMoreRef.current = false;
    };
  }, [fetchMarketplacePage, installMode, marketplaceQuery]);

  const loadMoreMarketplace = useCallback(() => {
    if (!marketplaceHasMore || marketplaceLoadingMoreRef.current) return;
    marketplaceLoadingMoreRef.current = true;
    void fetchMarketplacePage(marketplacePage + 1, marketplaceQuery);
  }, [fetchMarketplacePage, marketplaceHasMore, marketplacePage, marketplaceQuery]);
  const { sentinelRef: marketplaceSentinelRef, supported: marketplaceInfiniteSupported } = useInfiniteScroll({
    enabled: installMode === 'marketplace' && marketplaceHasMore && !marketplaceLoading && !marketplaceLoadingMore && !marketplaceLoadMoreError,
    onLoadMore: loadMoreMarketplace,
    resetKey: `${marketplacePage}:${marketplacePayload?.items.length ?? 0}`,
  });

  async function runInstall(action: () => Promise<unknown>, marketplaceSkill?: string) {
    setBusy(true);
    setInstallingMarketplaceSkill(marketplaceSkill ?? null);
    setError('');
    try {
      await action();
      setInstallMode(null);
      setSource('');
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
      setInstallingMarketplaceSkill(null);
    }
  }

  async function openPreview(skillKey: string) {
    setError('');
    try {
      setPreview((await fetchProjectSkill(projectId, skillKey)).skill);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function confirmRemoveSkill() {
    if (!pendingRemove || !pendingRemove.removable) return;
    setBusy(true);
    setError('');
    try {
      await deleteProjectSkill(projectId, pendingRemove.directoryId);
      setPendingRemove(null);
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const agentsSource = sources.find((candidate) => candidate.origin === 'agents-workspace');
  const sessionSkillsByName = new Map(sessionSkills?.skills.map((skill) => [skill.name, skill]));

  if (!hasFixedWorkspace) {
    return (
      <section id="project-skills-panel" className="grid content-start gap-4 pt-1">
        <div className="flex flex-col gap-4 rounded-xl bg-surface-panel p-5 shadow-surface sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-fg">{copy.needWorkspaceTitle}</h2>
            <p className="mt-1 text-sm leading-6 text-fg-muted">{copy.needWorkspaceHint}</p>
          </div>
          {onOpenSettings ? (
            <Button type="button" variant="primary" className="w-fit shrink-0 rounded-lg" onClick={onOpenSettings}>
              <FolderPlus className="size-4" aria-hidden />
              {copy.bindWorkspace}
            </Button>
          ) : null}
        </div>
      </section>
    );
  }

  return (
    <section id="project-skills-panel" className="grid content-start gap-5 pt-1">
      {/* Header Row */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-fg">{copy.title}</h2>
          <p className="mt-1 text-xs leading-5 text-fg-muted">{copy.description}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {sessions.length > 0 ? (
            <PopoverSelect
              value={selectedConversationId}
              options={sessions.map((session) => ({
                value: session.key,
                label: session.name?.trim() || `${copy.sessionFallback} · ${session.key.slice(-12)}`,
              }))}
              placeholder={sessionSkillsLoading ? copy.sessionLoading : copy.sessionViewAll}
              emptyLabel={copy.sessionViewAll}
              triggerClassName="h-9 w-[min(16rem,calc(100vw-3rem))] text-xs"
              onChange={setSelectedConversationId}
            />
          ) : null}
          <Popover.Root>
            <Popover.Trigger asChild>
              <Button type="button" className="h-9 rounded-lg">
                <Plus className="size-4" aria-hidden />
                {copy.add}
                <ChevronDown className="size-3.5" aria-hidden />
              </Button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content align="end" sideOffset={8} className="z-50 w-72 rounded-lg border border-edge bg-surface-overlay p-1.5 shadow-xl">
                <InstallEntry icon={Store} title={copy.marketplace} hint={copy.marketplaceHint} onClick={() => setInstallMode('marketplace')} />
                <InstallEntry icon={GitBranch} title={copy.source} hint={copy.sourceHint} onClick={() => setInstallMode('source')} />
                <InstallEntry icon={Upload} title={copy.upload} hint={copy.uploadHint} onClick={() => fileRef.current?.click()} />
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
          <input
            ref={fileRef}
            type="file"
            accept=".zip,application/zip"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void runInstall(() => uploadProjectSkill(projectId, file));
              event.target.value = '';
            }}
          />
        </div>
      </div>

      {error ? (
        <p className="rounded-lg border border-danger-solid/30 bg-danger-soft px-3 py-2 text-sm text-danger-fg">
          {error}
        </p>
      ) : null}

      {agentsSource?.state === 'untrusted' ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-warning-solid/30 bg-warning-soft px-4 py-3">
          <div className="flex min-w-0 items-start gap-2.5 text-warning-fg">
            <LockKeyhole className="mt-0.5 size-4 shrink-0" aria-hidden />
            <p className="text-xs leading-5">{copy.untrustedAgentsHint}</p>
          </div>
          {onOpenSettings ? (
            <Button type="button" variant="secondary" className="h-8 rounded-lg px-2.5 text-xs" onClick={onOpenSettings}>
              {copy.openTrustSettings}
            </Button>
          ) : null}
        </div>
      ) : null}

      {/* Local Project Skills */}
      {loading ? (
        <div className="space-y-2 rounded-xl bg-surface-panel p-4 shadow-surface" aria-busy="true">
          <Skeleton className="h-12 w-full rounded-lg" />
          <Skeleton className="h-12 w-full rounded-lg" />
        </div>
      ) : items.length ? (
        <section className="space-y-2">
          <h3 className="px-0.5 text-xs font-semibold tracking-wide text-fg-subtle">
            {copy.localTitle} ({items.length})
          </h3>
          <div className="divide-y divide-edge-subtle rounded-xl bg-surface-panel shadow-surface">
            {items.map((skill) => (
              <SkillRow
                key={skill.key}
                skill={skill}
                copy={copy}
                busy={busy}
                availability={skill.effective ? sessionSkillsByName.get(skill.name) : undefined}
                onPreview={openPreview}
                onRequestRemove={setPendingRemove}
              />
            ))}
          </div>
        </section>
      ) : (
        <div className="rounded-xl border border-dashed border-edge bg-surface-panel px-6 py-10 text-center">
          <h3 className="text-sm font-semibold text-fg">{copy.empty}</h3>
          <p className="mt-1.5 text-sm text-fg-muted">{copy.emptyHint}</p>
        </div>
      )}

      {/* Inherited Skills (Collapsed by Default) */}
      {!loading && inheritedItems.length > 0 ? (
        <section className="overflow-hidden rounded-xl bg-surface-panel shadow-surface">
          <button
            type="button"
            aria-expanded={inheritedOpen}
            onClick={() => setInheritedOpen((open) => !open)}
            className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left text-xs font-medium text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
          >
            <span>{copy.inheritedSummary.replace('{{count}}', String(inheritedItems.length))}</span>
            <span className="inline-flex items-center gap-1 text-fg-subtle">
              <span>{inheritedOpen ? copy.inheritedCollapse : copy.inheritedExpand}</span>
              {inheritedOpen ? <ChevronUp className="size-3.5" aria-hidden /> : <ChevronDown className="size-3.5" aria-hidden />}
            </span>
          </button>
          {inheritedOpen ? (
            <div className="border-t border-edge-subtle">
              <p className="bg-surface-grouped px-4 py-2 text-xs leading-5 text-fg-subtle">{copy.inheritedHint}</p>
              <div className="divide-y divide-edge-subtle">
                {inheritedItems.map((skill) => (
                  <SkillRow
                    key={skill.key}
                    skill={skill}
                    copy={copy}
                    busy={busy}
                    availability={skill.effective ? sessionSkillsByName.get(skill.name) : undefined}
                    onPreview={openPreview}
                    onRequestRemove={setPendingRemove}
                  />
                ))}
              </div>
            </div>
          ) : null}
        </section>
      ) : null}

      {/* Install Dialog */}
      <Dialog.Root open={installMode !== null} onOpenChange={(open) => { if (!open) setInstallMode(null); }}>
        <Dialog.Portal>
          <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-50 bg-scrim" />
          <Dialog.Content className={cn(
            'xopc-dialog-content fixed left-1/2 top-1/2 z-50 flex -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-edge bg-surface-overlay shadow-xl',
            installMode === 'marketplace'
              ? 'h-[min(46rem,calc(100vh-2rem))] w-[min(58rem,calc(100vw-2rem))]'
              : 'h-[min(22rem,calc(100vh-2rem))] w-[min(36rem,calc(100vw-2rem))]',
          )}>
            <div className="flex shrink-0 items-center justify-between border-b border-edge px-5 py-4">
              <Dialog.Title className="text-base font-semibold text-fg">
                {installMode === 'marketplace' ? copy.marketplace : copy.source}
              </Dialog.Title>
              <Dialog.Description className="sr-only">
                {installMode === 'marketplace' ? copy.marketplaceHint : copy.sourceHint}
              </Dialog.Description>
              <Dialog.Close asChild>
                <Button type="button" variant="ghost" className="size-9 p-0" aria-label={copy.close}>
                  <X className="size-4" aria-hidden />
                </Button>
              </Dialog.Close>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-5">
              {installMode === 'marketplace' ? (
                <section>
                  <h3 className="text-sm font-semibold text-fg">{copy.marketplace}</h3>
                  <p className="mt-1 text-xs leading-5 text-fg-muted">{copy.marketplaceHint}</p>
                  <div className="relative mt-3">
                    <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-fg-subtle" aria-hidden />
                    <input
                      className="h-10 w-full rounded-md border border-edge bg-surface-base pl-9 pr-3 text-sm outline-none focus:border-accent"
                      value={marketplaceQuery}
                      onChange={(event) => { setMarketplaceQuery(event.target.value); setMarketplacePage(1); }}
                      placeholder={copy.marketplacePlaceholder}
                      autoFocus
                    />
                  </div>
                  {marketplaceError ? <p className="mt-3 text-sm text-danger-fg">{marketplaceError}</p> : null}
                  {marketplaceLoading && !marketplacePayload ? (
                    <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                      {[0, 1, 2, 3].map((key) => <Skeleton key={key} className="h-32 rounded-lg" />)}
                    </div>
                  ) : marketplacePayload?.items.length ? (
                    <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                      {marketplacePayload.items.map((row) => {
                        const presentation = resolveSkillPresentation(row, language);
                        const packageName = storeSkillPackageName(row);
                        const installed = items.some((item) => item.origin === 'xopc-workspace' && (
                          item.directoryId === row.id || item.directoryId === packageName || item.name === row.name
                        ));
                        const installing = installingMarketplaceSkill === packageName;
                        return (
                          <article key={row.id} className="group flex min-h-32 gap-3 rounded-lg bg-surface-base p-3">
                            <SkillCardIcon name={row.name} className="size-10" />
                            <div className="flex min-w-0 flex-1 flex-col">
                              <h4 className="truncate text-sm font-semibold text-fg">{presentation.displayName}</h4>
                              <p className="mt-1 line-clamp-2 text-xs leading-5 text-fg-muted">{presentation.description || '—'}</p>
                              <div className="mt-auto flex items-end justify-between gap-2 pt-2">
                                <span className="inline-flex items-center gap-1 text-xs text-fg-subtle">
                                  <Download className="size-3.5" aria-hidden />
                                  {copy.marketplaceDownloads} {row.downloads}
                                </span>
                                <Button
                                  type="button"
                                  className="h-8 px-2.5 text-xs"
                                  variant={installed ? 'secondary' : 'primary'}
                                  disabled={busy || installed}
                                  onClick={() => void runInstall(
                                    () => installProjectSkillFromMarketplace(projectId, packageName),
                                    packageName,
                                  )}
                                >
                                  {installed ? copy.marketplaceInstalled : installing ? copy.installing : copy.install}
                                </Button>
                              </div>
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  ) : !marketplaceLoading ? (
                    <p className="mt-6 text-center text-sm text-fg-muted">{copy.marketplaceEmpty}</p>
                  ) : null}
                  {marketplaceHasMore ? (
                    <>
                      <div ref={marketplaceSentinelRef} className="h-1" aria-hidden />
                      {marketplaceLoadingMore ? (
                        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2" aria-busy="true">
                          {[0, 1].map((key) => <Skeleton key={key} className="h-32 rounded-lg" />)}
                        </div>
                      ) : marketplaceLoadMoreError ? (
                        <div className="mt-3 flex flex-col items-center gap-2 text-center" role="alert">
                          <p className="text-xs text-danger-fg">{marketplaceLoadMoreError}</p>
                          <Button type="button" variant="secondary" className="h-8 px-3 text-xs" onClick={loadMoreMarketplace}>
                            {language === 'zh' ? '加载更多' : 'Load more'}
                          </Button>
                        </div>
                      ) : !marketplaceInfiniteSupported ? (
                        <div className="mt-3 flex justify-center">
                          <Button type="button" variant="secondary" className="h-8 px-3 text-xs" onClick={loadMoreMarketplace}>
                            {language === 'zh' ? '加载更多' : 'Load more'}
                          </Button>
                        </div>
                      ) : null}
                    </>
                  ) : null}
                </section>
              ) : (
                <section className="flex h-full flex-col">
                  <p className="text-sm leading-6 text-fg-muted">{copy.sourceHint}</p>
                  <input
                    className="mt-4 h-10 w-full rounded-md border border-edge bg-surface-base px-3 text-sm outline-none focus:border-accent"
                    value={source}
                    onChange={(event) => setSource(event.target.value)}
                    placeholder={copy.sourcePlaceholder}
                    autoFocus
                  />
                  <div className="mt-auto flex justify-end gap-2 border-t border-edge pt-4">
                    <Dialog.Close asChild>
                      <Button type="button" variant="secondary">{copy.close}</Button>
                    </Dialog.Close>
                    <Button
                      type="button"
                      disabled={busy || !source.trim()}
                      onClick={() => void runInstall(() => installProjectSkillFromSource(projectId, source.trim()))}
                    >
                      {busy ? copy.installing : copy.install}
                    </Button>
                  </div>
                </section>
              )}
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Skill Preview Dialog */}
      <Dialog.Root open={Boolean(preview)} onOpenChange={(open) => { if (!open) setPreview(null); }}>
        <Dialog.Portal>
          <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-50 bg-scrim" />
          <Dialog.Content className="xopc-dialog-content fixed left-1/2 top-1/2 z-50 flex h-[min(42rem,calc(100vh-2rem))] w-[min(48rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border border-edge bg-surface-overlay shadow-xl">
            <div className="flex shrink-0 items-center justify-between border-b border-edge px-5 py-4">
              <Dialog.Title className="text-base font-semibold text-fg">{preview?.name}</Dialog.Title>
              <Dialog.Description className="sr-only">{preview?.description || copy.title}</Dialog.Description>
              <Dialog.Close asChild>
                <Button type="button" variant="ghost" className="size-9 p-0" aria-label={copy.close}>
                  <X className="size-4" aria-hidden />
                </Button>
              </Dialog.Close>
            </div>
            <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap p-5 text-sm leading-6 text-fg-muted">
              {preview?.bodyMarkdown}
            </pre>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Remove Skill Confirmation Dialog (replaces window.confirm) */}
      <Dialog.Root
        open={Boolean(pendingRemove)}
        onOpenChange={(open) => {
          if (!open && !busy) setPendingRemove(null);
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-[80] bg-scrim" />
          <Dialog.Content className="xopc-dialog-content fixed left-1/2 top-1/2 z-[90] w-[min(28rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-edge bg-surface-overlay p-5 shadow-float focus:outline-none">
            <div className="flex items-start gap-3">
              <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-danger-soft text-danger-fg">
                <AlertCircle className="size-5" strokeWidth={1.75} aria-hidden />
              </span>
              <div className="min-w-0">
                <Dialog.Title className="text-base font-semibold text-fg">
                  {copy.removeConfirmTitle}
                </Dialog.Title>
                <Dialog.Description className="mt-1 text-sm leading-6 text-fg-muted">
                  {pendingRemove ? copy.removeConfirm.replace('{{name}}', pendingRemove.name) : ''}
                </Dialog.Description>
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <Dialog.Close asChild>
                <Button type="button" variant="ghost" className="rounded-lg" disabled={busy}>
                  {copy.close}
                </Button>
              </Dialog.Close>
              <Button
                type="button"
                variant="ghost"
                className="rounded-lg bg-danger-soft text-danger-fg hover:bg-danger-solid hover:text-white"
                disabled={busy}
                onClick={() => void confirmRemoveSkill()}
              >
                <Trash2 className="size-4" aria-hidden />
                {copy.remove}
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </section>
  );
}

function SkillRow({
  skill,
  copy,
  busy,
  availability,
  onPreview,
  onRequestRemove,
}: {
  skill: ProjectSkill;
  copy: Copy;
  busy: boolean;
  availability?: ChatSkillsPayload['skills'][number];
  onPreview: (skillKey: string) => Promise<void>;
  onRequestRemove: (skill: ProjectSkill) => void;
}) {
  return (
    <article
      className={cn(
        'flex flex-col gap-2.5 px-4 py-3 sm:flex-row sm:items-center sm:justify-between',
        !skill.effective && 'opacity-70',
      )}
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <Archive className="size-3.5 shrink-0 text-accent-fg" aria-hidden />
          <h4 className="min-w-0 truncate text-sm font-medium text-fg">{skill.name}</h4>
          <span className="rounded-md bg-surface-hover/80 px-1.5 py-0.5 text-[11px] text-fg-subtle">
            {skillOriginLabel(copy, skill.origin)}
          </span>
          {!skill.writable ? (
            <span className="rounded-md bg-surface-hover/80 px-1.5 py-0.5 text-[11px] text-fg-subtle">
              {copy.sourceReadOnly}
            </span>
          ) : null}
          {!skill.effective ? (
            <span className="rounded-md bg-warning-soft px-1.5 py-0.5 text-[11px] text-warning-fg">
              {copy.shadowed}
            </span>
          ) : null}
          {availability ? (
            <span
              className={cn(
                'rounded-md px-1.5 py-0.5 text-[11px]',
                availability.availableForCurrentAgent
                  ? 'bg-success-soft text-success-fg'
                  : 'bg-warning-soft text-warning-fg',
              )}
            >
              {availabilityLabel(copy, availability)}
            </span>
          ) : null}
        </div>
        <p className="mt-1 line-clamp-1 text-xs leading-5 text-fg-muted">
          {skill.description || skill.directoryId}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <Button type="button" variant="ghost" className="h-8 px-2 text-xs" onClick={() => void onPreview(skill.key)}>
          <ExternalLink className="size-3.5" aria-hidden />
          {copy.view}
        </Button>
        {skill.removable ? (
          <Button
            type="button"
            variant="ghost"
            className="h-8 px-2 text-xs text-danger-fg hover:bg-danger-soft"
            disabled={busy}
            onClick={() => onRequestRemove(skill)}
          >
            <Trash2 className="size-3.5" aria-hidden />
            {copy.remove}
          </Button>
        ) : null}
      </div>
    </article>
  );
}

function skillOriginLabel(copy: Copy, origin: ProjectSkill['origin']): string {
  switch (origin) {
    case 'xopc-workspace': return copy.xopcSource;
    case 'agents-workspace': return copy.agentsSource;
    case 'xopc-global':
    case 'custom-global': return copy.globalXopcSource;
    case 'agents-global': return copy.globalAgentsSource;
    case 'bundled': return copy.bundledSource;
    case 'extra': return copy.extraSource;
  }
}

function availabilityLabel(copy: Copy, skill: ChatSkillsPayload['skills'][number]): string {
  if (skill.availableForCurrentAgent) return copy.sessionAvailable;
  switch (skill.unavailableReason) {
    case 'agent-denied': return copy.sessionUnavailableAgent;
    case 'disabled': return copy.sessionUnavailableDisabled;
    case 'requirements-unmet': return copy.sessionUnavailableRequirements;
    case 'model-invocation-disabled': return copy.sessionUnavailableModel;
    case 'tool-gated': return copy.sessionUnavailableTools;
    default: return copy.sessionUnavailableAgent;
  }
}

function InstallEntry({ icon: Icon, title, hint, onClick }: { icon: LucideIcon; title: string; hint: string; onClick: () => void }) {
  return (
    <Popover.Close asChild>
      <button type="button" className="flex w-full items-start gap-3 rounded-md px-3 py-2.5 text-left hover:bg-surface-hover" onClick={onClick}>
        <Icon className="mt-0.5 size-4 shrink-0 text-accent-fg" aria-hidden />
        <span className="min-w-0">
          <span className="block text-sm font-medium text-fg">{title}</span>
          <span className="mt-0.5 block text-xs leading-5 text-fg-muted">{hint}</span>
        </span>
      </button>
    </Popover.Close>
  );
}
