import * as Dialog from '@radix-ui/react-dialog';
import {
  ArrowUp,
  CalendarClock,
  ChevronDown,
  ChevronUp,
  ImagePlus,
  Layers,
  Loader2,
  Pin,
  Play,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import useSWR, { useSWRConfig } from 'swr';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { createComposerAttachmentHandoff } from '@/features/chat/composer/composer-attachment-handoff';
import {
  createLocalApp,
  getSpacesLayout,
  importSpaceBlueprint,
  installStoreApp,
  listLocalApps,
  listStoreAppDirectory,
  removeStoreApp,
  upgradeStoreApp,
  type LocalApp,
  type StoreAppCatalogItem,
} from '@/features/local-apps/api';
import {
  APP_STARTER_TEMPLATES,
  deriveAppName,
  type AppStarterTemplate,
} from '@/features/local-apps/app-templates';
import { localAppOpenRoute } from '@/features/local-apps/open-route';
import storeAppCategories from '@/features/local-apps/store-app-categories.json';
import { useLocaleStore } from '@/stores/locale-store';
import { usePageHeaderStore } from '@/stores/page-header-store';

type AppsHubFilter = 'all' | 'active' | 'drafts';

export interface LocalAppStudioNavigationState {
  initialBuildPrompt?: string;
  attachmentHandoffId?: string;
  fromTemplateId?: string;
}

const MY_APPS_COLLAPSED_LIMIT = 6;

const FALLBACK_ICON_TONES = [
  'bg-accent-soft text-accent-fg',
  'bg-surface-active text-fg',
  'bg-surface-inset text-fg-muted',
  'bg-surface-hover text-fg',
  'bg-surface-grouped text-fg-muted',
] as const;

function toneForSeed(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) % 10000;
  }
  return FALLBACK_ICON_TONES[Math.abs(hash) % FALLBACK_ICON_TONES.length];
}

function categoryLabel(category: string | undefined, zh: boolean): string {
  const key = category?.toLowerCase();
  if (key === 'all') return zh ? '全部' : 'All';
  if (!key) return zh ? '未分类' : 'Uncategorized';
  const aliases: Record<string, string> = {
    efficiency: 'productivity',
    lifestyle: 'life',
    reading: 'learning',
    tools: 'utility',
  };
  const normalized = aliases[key] ?? key;
  const label = Object.hasOwn(storeAppCategories, normalized)
    ? storeAppCategories[normalized as keyof typeof storeAppCategories]
    : undefined;
  return label?.[zh ? 'zh-CN' : 'en'] ?? category ?? key;
}

function localizedStoreCopy(item: StoreAppCatalogItem, zh: boolean): { title: string; desc: string } {
  return {
    title: zh
      ? (item.localizations?.['zh-CN']?.displayName ?? item.displayName)
      : (item.localizations?.en?.displayName ?? item.displayName),
    desc: zh
      ? (item.localizations?.['zh-CN']?.description ?? item.description)
      : (item.localizations?.en?.description ?? item.description),
  };
}

function AppSquircleIcon({
  iconUrl,
  title,
  seed,
  size = 'md',
}: {
  iconUrl?: string;
  title: string;
  seed: string;
  size?: 'sm' | 'md' | 'lg';
}) {
  const dims = size === 'sm'
    ? 'size-11 rounded-[12px] text-sm'
    : size === 'lg'
      ? 'size-14 rounded-[15px] text-lg'
      : 'size-12 rounded-[13px] text-base';

  if (iconUrl) {
    return (
      <img
        src={iconUrl}
        alt={title}
        loading="lazy"
        draggable={false}
        className={`${dims} shrink-0 border border-edge-subtle bg-surface-base object-cover`}
      />
    );
  }
  return (
    <span
      className={`${dims} ${toneForSeed(seed)} flex shrink-0 items-center justify-center font-semibold`}
    >
      {(title || 'A').slice(0, 1)}
    </span>
  );
}

export function LocalAppsPage() {
  const zh = useLocaleStore((state) => state.language) === 'zh';
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { mutate } = useSWRConfig();
  const setPageHeader = usePageHeaderStore((state) => state.setPageHeader);
  const clearPageHeader = usePageHeaderStore((state) => state.clearPageHeader);

  const [filter, setFilter] = useState<AppsHubFilter>('all');
  const [myAppsExpanded, setMyAppsExpanded] = useState(false);

  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [idea, setIdea] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [referenceImage, setReferenceImage] = useState<{ file: File; previewUrl: string } | null>(null);
  const [dragActive, setDragActive] = useState(false);

  const [storeCategory, setStoreCategory] = useState<string>('all');
  const [storeQuery, setStoreQuery] = useState('');
  const [selectedStorePkg, setSelectedStorePkg] = useState<string | null>(null);
  const [installingPkgs, setInstallingPkgs] = useState<Set<string>>(() => new Set());
  const [storeError, setStoreError] = useState<string | null>(null);

  const [previewTemplate, setPreviewTemplate] = useState<AppStarterTemplate | null>(null);
  const [removingApp, setRemovingApp] = useState<LocalApp | null>(null);
  const [removeDeleteRecords, setRemoveDeleteRecords] = useState(false);
  const [removeBusy, setRemoveBusy] = useState(false);

  const [importingBlueprint, setImportingBlueprint] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const blueprintInputRef = useRef<HTMLInputElement>(null);

  const { data, isLoading, error } = useSWR('local-apps-list', listLocalApps);
  const { data: storeCatalog, isLoading: storeLoading } = useSWR('local-apps-store', listStoreAppDirectory);
  const { data: layout } = useSWR('spaces-layout', getSpacesLayout);

  useEffect(() => {
    const refreshApps = () => {
      void mutate('local-apps-list');
      void mutate('local-apps-store');
    };
    const refreshLayout = () => { void mutate('spaces-layout'); };
    const appEvents = [
      'local_app-created',
      'local_app-updated',
      'local_app-deleted',
      'local_app-installed',
      'local_app-uninstalled',
      'local_app-enabled',
      'local_app-disabled',
    ];
    for (const evt of appEvents) window.addEventListener(evt, refreshApps);
    window.addEventListener('spaces-layout-updated', refreshLayout);
    return () => {
      for (const evt of appEvents) window.removeEventListener(evt, refreshApps);
      window.removeEventListener('spaces-layout-updated', refreshLayout);
    };
  }, [mutate]);

  useEffect(() => {
    if (searchParams.get('focusCreate') === '1') {
      setCreateDialogOpen(true);
      const next = new URLSearchParams(searchParams);
      next.delete('focusCreate');
      setSearchParams(next, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  useEffect(() => {
    if (!createDialogOpen) return;
    const frame = window.requestAnimationFrame(() => {
      textareaRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [createDialogOpen]);

  useEffect(() => {
    return () => {
      if (referenceImage?.previewUrl) URL.revokeObjectURL(referenceImage.previewUrl);
    };
  }, [referenceImage]);

  function openCreateDialog(initialIdea?: string) {
    setCreateError(null);
    if (initialIdea !== undefined) {
      setIdea(initialIdea);
    }
    setCreateDialogOpen(true);
  }

  useLayoutEffect(() => {
    setPageHeader({
      startExtra: null,
      main: <h1 className="truncate text-base font-semibold tracking-tight text-fg">{zh ? '应用' : 'Apps'}</h1>,
      end: (
        <div className="flex items-center gap-2">
          <input
            ref={blueprintInputRef}
            type="file"
            accept=".json,.xopc-space.json,application/json"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file) void handleImportBlueprintFile(file);
            }}
          />
          <Button
            variant="primary"
            className="h-8 rounded-full px-3.5 text-xs"
            onClick={() => openCreateDialog()}
          >
            <Sparkles className="size-3.5" />
            {zh ? '新建应用' : 'New app'}
          </Button>
          <Button
            variant="secondary"
            className="h-8 rounded-full px-3 text-xs"
            disabled={importingBlueprint}
            onClick={() => blueprintInputRef.current?.click()}
          >
            {importingBlueprint ? <Loader2 className="size-3.5 animate-spin" /> : <Upload className="size-3.5" />}
            {zh ? '导入蓝图' : 'Import blueprint'}
          </Button>
        </div>
      ),
    });
    return () => clearPageHeader();
  }, [clearPageHeader, importingBlueprint, setPageHeader, zh]);

  const myApps = useMemo(() => data ?? [], [data]);
  const storeItems = useMemo(() => storeCatalog ?? [], [storeCatalog]);

  const selectedStoreItem = useMemo(
    () => (selectedStorePkg ? storeItems.find((item) => item.name === selectedStorePkg) ?? null : null),
    [selectedStorePkg, storeItems],
  );

  const availableCategories = useMemo(() => {
    const keys = new Set(
      storeItems
        .flatMap(({ category, categories }) => [category, ...categories])
        .filter((key): key is string => Boolean(key?.trim())),
    );
    return ['all', ...Object.keys(storeAppCategories).filter((key) => keys.delete(key)), ...[...keys].sort()];
  }, [storeItems]);

  const filteredStoreItems = useMemo(() => {
    const query = storeQuery.trim().toLowerCase();
    return storeItems.filter((item) => {
      if (storeCategory !== 'all' && item.category !== storeCategory && !item.categories.includes(storeCategory)) {
        return false;
      }
      if (!query) return true;
      const { title, desc } = localizedStoreCopy(item, zh);
      const categoryText = categoryLabel(item.category, zh);
      const haystack = [
        title,
        desc,
        item.displayName,
        item.description,
        item.name,
        categoryText,
        ...item.tags,
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(query);
    });
  }, [storeItems, storeCategory, storeQuery, zh]);

  const filteredMyApps = useMemo(() => {
    if (filter === 'active') return myApps.filter((item) => item.installationState === 'installed' && item.enabled);
    if (filter === 'drafts') return myApps.filter((item) => item.installationState !== 'installed' || !item.enabled);
    return myApps;
  }, [myApps, filter]);

  const visibleMyApps = useMemo(() => {
    if (myAppsExpanded || filteredMyApps.length <= MY_APPS_COLLAPSED_LIMIT) {
      return filteredMyApps;
    }
    return filteredMyApps.slice(0, MY_APPS_COLLAPSED_LIMIT);
  }, [filteredMyApps, myAppsExpanded]);

  const hiddenMyAppsCount = Math.max(0, filteredMyApps.length - visibleMyApps.length);

  function resolveAppIconUrl(app: LocalApp): string | undefined {
    for (const item of storeItems) {
      if (!item.iconUrl) continue;
      if (app.storePackageName && item.name === app.storePackageName) return item.iconUrl;
      if (item.installedAppId && item.installedAppId === app.id) return item.iconUrl;
    }
    for (const item of storeItems) {
      if (!item.iconUrl) continue;
      const localized = item.localizations?.['zh-CN']?.displayName;
      if (item.displayName === app.name || localized === app.name) return item.iconUrl;
    }
    return undefined;
  }

  function addInstallingPkg(name: string) {
    setInstallingPkgs((prev) => {
      const next = new Set(prev);
      next.add(name);
      return next;
    });
  }

  function removeInstallingPkg(name: string) {
    setInstallingPkgs((prev) => {
      if (!prev.has(name)) return prev;
      const next = new Set(prev);
      next.delete(name);
      return next;
    });
  }

  async function handleStoreInstall(item: StoreAppCatalogItem, remix = false) {
    if (installingPkgs.has(item.name)) return;
    addInstallingPkg(item.name);
    setStoreError(null);
    try {
      const res = await installStoreApp({ packageName: item.name, remix });
      await Promise.all([
        mutate('local-apps-list'),
        mutate('local-apps-store'),
        mutate('gateway-extensions-list'),
      ]);
      if (remix) {
        setSelectedStorePkg(null);
        navigate(`/apps/${encodeURIComponent(res.app.id)}`);
      }
    } catch (err) {
      setStoreError(err instanceof Error ? err.message : (zh ? '安装应用失败' : 'Failed to install app'));
    } finally {
      removeInstallingPkg(item.name);
    }
  }

  async function handleStoreUpgrade(item: StoreAppCatalogItem) {
    if (!item.installedAppId || installingPkgs.has(item.name)) return;
    addInstallingPkg(item.name);
    setStoreError(null);
    try {
      await upgradeStoreApp(item.installedAppId);
      await Promise.all([
        mutate('local-apps-list'),
        mutate('local-apps-store'),
        mutate('gateway-extensions-list'),
      ]);
    } catch (err) {
      setStoreError(err instanceof Error ? err.message : (zh ? '升级应用失败' : 'Failed to upgrade app'));
    } finally {
      removeInstallingPkg(item.name);
    }
  }

  async function confirmRemoveApp() {
    if (!removingApp || removeBusy) return;
    setRemoveBusy(true);
    setStoreError(null);
    try {
      await removeStoreApp(removingApp.id, { deleteRecords: removeDeleteRecords });
      await Promise.all([
        mutate('local-apps-list'),
        mutate('local-apps-store'),
        mutate('spaces-layout'),
        mutate('gateway-extensions-list'),
      ]);
      setRemovingApp(null);
      setRemoveDeleteRecords(false);
    } catch (err) {
      setStoreError(err instanceof Error ? err.message : (zh ? '卸载应用失败' : 'Failed to uninstall app'));
    } finally {
      setRemoveBusy(false);
    }
  }

  async function handleImportBlueprintFile(file: File) {
    if (importingBlueprint) return;
    setImportingBlueprint(true);
    setImportError(null);
    try {
      const rawText = await file.text();
      const parsed = JSON.parse(rawText) as unknown;
      const candidate = parsed as { schemaVersion?: unknown; format?: unknown } | null;
      if (
        !candidate
        || typeof candidate !== 'object'
        || candidate.schemaVersion !== 1
        || candidate.format !== 'xopc-space-blueprint'
      ) {
        throw new Error(
          zh
            ? '无效的应用蓝图文件（需要 format = xopc-space-blueprint 且 schemaVersion = 1）'
            : 'Invalid app blueprint file (expected format = xopc-space-blueprint and schemaVersion = 1)',
        );
      }
      const imported = await importSpaceBlueprint({
        blueprint: parsed as Parameters<typeof importSpaceBlueprint>[0]['blueprint'],
        seedSampleRecords: true,
        autoPinDesktop: true,
      });
      await Promise.all([
        mutate('local-apps-list'),
        mutate('spaces-layout'),
        mutate('gateway-extensions-list'),
      ]);
      navigate(imported.openRoute);
    } catch (cause) {
      setImportError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setImportingBlueprint(false);
    }
  }

  function attachImageFile(file: File | null | undefined) {
    if (!file || !file.type.startsWith('image/')) return;
    if (referenceImage?.previewUrl) URL.revokeObjectURL(referenceImage.previewUrl);
    setReferenceImage({ file, previewUrl: URL.createObjectURL(file) });
  }

  function clearReferenceImage() {
    if (referenceImage?.previewUrl) URL.revokeObjectURL(referenceImage.previewUrl);
    setReferenceImage(null);
  }

  function onPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const items = Array.from(event.clipboardData.items);
    const imageItem = items.find((item) => item.type.startsWith('image/'));
    if (!imageItem) return;
    const file = imageItem.getAsFile();
    if (file) attachImageFile(file);
  }

  function onDrop(event: DragEvent<HTMLFormElement>) {
    event.preventDefault();
    setDragActive(false);
    const file = Array.from(event.dataTransfer.files).find((item) => item.type.startsWith('image/'));
    if (file) attachImageFile(file);
  }

  async function startAppCreation(options: { name?: string; ideaText: string; templateId?: string; includeImage?: boolean }) {
    const trimmedIdea = options.ideaText.trim();
    if (!trimmedIdea || creating) return;
    setCreating(true);
    setCreateError(null);
    try {
      const derivedName = options.name?.trim() || deriveAppName(trimmedIdea, zh);
      const created = await createLocalApp({ name: derivedName, idea: trimmedIdea });
      await mutate('local-apps-list');

      let attachmentHandoffId: string | undefined;
      if (options.includeImage && referenceImage?.file) {
        attachmentHandoffId = createComposerAttachmentHandoff(referenceImage.file);
      }

      const initialBuildPrompt = zh
        ? `请为个人应用「${created.name}」先给出一份精简的 3 项规划（页面模块、records 数据集合、所需能力），然后直接基于 APP_BRIEF.md 完成首版可交互界面并运行校验。${attachmentHandoffId ? '请重点参考我附上的界面截图风格与布局。' : ''}用户需求：${trimmedIdea}`
        : `For the personal app "${created.name}", briefly outline the 3-part plan (UI modules, records collections, capabilities), then implement the first interactive version from APP_BRIEF.md and run validation.${attachmentHandoffId ? ' Match the layout and visual style of the attached reference screenshot.' : ''} User request: ${trimmedIdea}`;

      const navState: LocalAppStudioNavigationState = {
        initialBuildPrompt,
        attachmentHandoffId,
        fromTemplateId: options.templateId,
      };
      setPreviewTemplate(null);
      setCreateDialogOpen(false);
      navigate(`/apps/${encodeURIComponent(created.id)}`, { state: navState });
    } catch (cause) {
      setCreateError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setCreating(false);
    }
  }

  function onSubmitCreateDialog(event: FormEvent) {
    event.preventDefault();
    void startAppCreation({ ideaText: idea, includeImage: true });
  }

  function renderStorePill(item: StoreAppCatalogItem, variant: 'list' | 'modal' = 'list') {
    const busy = installingPkgs.has(item.name);
    const installedApp = item.installedAppId
      ? myApps.find((a) => a.id === item.installedAppId)
      : undefined;
    const heightClass = variant === 'modal' ? 'h-9 px-4' : 'h-8 min-w-[66px] px-4';

    if (installedApp && item.updateAvailable) {
      return (
        <button
          type="button"
          disabled={busy}
          onClick={(e) => { e.stopPropagation(); void handleStoreUpgrade(item); }}
          className={`inline-flex ${heightClass} shrink-0 items-center justify-center rounded-full bg-accent text-xs font-semibold text-on-accent transition-opacity hover:opacity-90 disabled:opacity-70`}
        >
          {busy ? <Loader2 className="size-3.5 animate-spin" /> : (zh ? '更新' : 'Update')}
        </button>
      );
    }
    if (installedApp) {
      return (
        <Link
          to={localAppOpenRoute(installedApp)}
          onClick={(e) => {
            e.stopPropagation();
            if (variant === 'modal') setSelectedStorePkg(null);
          }}
          className={`inline-flex ${heightClass} shrink-0 items-center justify-center rounded-full bg-surface-hover text-xs font-semibold text-fg transition-colors hover:bg-surface-active`}
        >
          {zh ? '打开' : 'Open'}
        </Link>
      );
    }
    return (
      <button
        type="button"
        disabled={busy}
        onClick={(e) => { e.stopPropagation(); void handleStoreInstall(item, false); }}
        className={
          variant === 'modal'
            ? `inline-flex ${heightClass} shrink-0 items-center justify-center rounded-full bg-accent text-xs font-semibold text-on-accent transition-opacity hover:opacity-90 disabled:opacity-70`
            : `inline-flex ${heightClass} shrink-0 items-center justify-center rounded-full bg-accent-soft text-xs font-semibold text-accent-fg transition-opacity hover:opacity-85 disabled:opacity-70`
        }
      >
        {busy ? <Loader2 className="size-3.5 animate-spin" /> : (zh ? '获取' : 'Get')}
      </button>
    );
  }

  const quickIdeas = zh
    ? ['晨间简报', '订阅账单', '习惯热力图', '专注复盘', '阅读摘录']
    : ['Morning Brief', 'Subscriptions', 'Habit Streak', 'Daily Review', 'Reading List'];

  const hasActiveStoreFilter = storeCategory !== 'all' || storeQuery.trim().length > 0;
  const selectedStoreCopy = selectedStoreItem ? localizedStoreCopy(selectedStoreItem, zh) : null;
  const selectedStoreInstalledApp = selectedStoreItem?.installedAppId
    ? myApps.find((a) => a.id === selectedStoreItem.installedAppId)
    : undefined;

  return (
    <div className="flex-1">
      <div className="workbench-content-width pb-14 pt-4 lg:pt-6">
        {importError ? (
          <div className="mb-5 flex items-center justify-between rounded-xl bg-danger-soft px-3.5 py-2.5 text-xs text-danger" role="alert">
            <span>{importError}</span>
            <button
              type="button"
              onClick={() => setImportError(null)}
              aria-label={zh ? '关闭错误提示' : 'Dismiss error'}
              className="ml-2 rounded p-0.5 hover:opacity-75"
            >
              <X className="size-3.5" />
            </button>
          </div>
        ) : null}

        {/* Section 1: My Apps (Top priority for frequent access & management) */}
        <section aria-labelledby="my-apps-heading">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <h2 id="my-apps-heading" className="text-base font-semibold tracking-tight text-fg">
                {zh ? '我的应用' : 'My Apps'}
              </h2>
              {myApps.length > 0 ? (
                <span className="rounded-full bg-surface-hover px-2 py-0.5 text-[11px] font-medium text-fg-muted">
                  {myApps.length}
                </span>
              ) : null}
            </div>

            {myApps.length > 0 ? (
              <div
                role="group"
                aria-label={zh ? '筛选我的应用' : 'Filter my apps'}
                className="inline-flex rounded-full border border-edge-subtle bg-surface-panel p-0.5 text-xs"
              >
                {([
                  ['all', zh ? '全部' : 'All'],
                  ['active', zh ? '已启用' : 'Active'],
                  ['drafts', zh ? '草稿' : 'Drafts'],
                ] as const).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={filter === key}
                    onClick={() => {
                      setFilter(key);
                      setMyAppsExpanded(false);
                    }}
                    className={`rounded-full px-3 py-1 font-medium transition-colors ${
                      filter === key ? 'bg-surface-hover text-fg' : 'text-fg-muted hover:text-fg'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          {isLoading ? (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {Array.from({ length: 3 }).map((_, index) => <Skeleton key={index} className="h-28 rounded-2xl" />)}
            </div>
          ) : error ? (
            <p className="rounded-2xl border border-danger/30 bg-danger-soft p-4 text-sm text-danger">
              {error instanceof Error ? error.message : String(error)}
            </p>
          ) : visibleMyApps.length > 0 ? (
            <>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {visibleMyApps.map((app) => {
                  const desktopPinned = layout?.desktopPins.includes(app.extensionId) ?? false;
                  const mobilePinned = layout?.mobilePins.some((item) => item.extensionId === app.extensionId) ?? false;
                  const hasSchedule = (layout?.schedules[app.extensionId]?.length ?? 0) > 0;
                  const isUsable = app.installationState === 'installed' && app.enabled && app.status === 'installed';
                  const iconUrl = resolveAppIconUrl(app);
                  const statusDot = app.installationState === 'not_installed'
                    ? 'bg-warning-solid'
                    : app.enabled
                      ? 'bg-success-solid'
                      : 'bg-fg-subtle';
                  const statusLabel = app.installationState === 'not_installed'
                    ? (zh ? '预览草稿' : 'Draft')
                    : app.enabled
                      ? (zh ? '已就绪' : 'Ready')
                      : (zh ? '已停用' : 'Paused');

                  return (
                    <div
                      key={app.id}
                      className="group flex flex-col justify-between gap-3 rounded-2xl border border-edge-subtle bg-surface-panel p-4 transition-colors hover:bg-surface-panel-hover"
                    >
                      <div className="flex items-start gap-3">
                        <AppSquircleIcon iconUrl={iconUrl} title={app.name} seed={app.extensionId || app.id} size="md" />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <h3 className="truncate text-sm font-semibold text-fg">{app.name}</h3>
                            <div className="flex shrink-0 items-center gap-1 text-fg-subtle">
                              {desktopPinned ? (
                                <span title={zh ? '已固定桌面' : 'Pinned on desktop'} className="rounded-md bg-surface-hover p-1">
                                  <Pin className="size-3" />
                                </span>
                              ) : null}
                              {mobilePinned ? (
                                <span title={zh ? '已固定手机底栏' : 'Pinned on mobile'} className="rounded-md bg-accent-soft p-1 text-accent-fg">
                                  <Smartphone className="size-3" />
                                </span>
                              ) : null}
                              {hasSchedule ? (
                                <span title={zh ? '定时展示' : 'Scheduled'} className="rounded-md bg-surface-hover p-1">
                                  <CalendarClock className="size-3" />
                                </span>
                              ) : null}
                            </div>
                          </div>
                          <p className="mt-0.5 line-clamp-1 text-xs text-fg-muted">{app.description || app.idea}</p>
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-2 pt-0.5">
                        <span className="inline-flex items-center gap-1.5 text-[11px] text-fg-muted">
                          <span className={`size-1.5 rounded-full ${statusDot}`} />
                          {statusLabel}
                        </span>

                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setRemoveDeleteRecords(false);
                              setRemovingApp(app);
                            }}
                            title={app.installationState === 'installed' ? (zh ? '卸载应用' : 'Uninstall app') : (zh ? '删除草稿' : 'Delete draft')}
                            aria-label={app.installationState === 'installed' ? (zh ? `卸载 ${app.name}` : `Uninstall ${app.name}`) : (zh ? `删除 ${app.name}` : `Delete ${app.name}`)}
                            className="flex size-7 items-center justify-center rounded-full text-fg-subtle opacity-60 transition-[background-color,color,opacity] hover:bg-danger-soft hover:text-danger hover:opacity-100 group-hover:opacity-100 focus-visible:opacity-100"
                          >
                            <Trash2 className="size-3.5" />
                          </button>

                          {isUsable ? (
                            <>
                              <Link
                                to={`/apps/${encodeURIComponent(app.id)}`}
                                title={zh ? '编辑应用' : 'Edit app'}
                                className="inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
                              >
                                <SlidersHorizontal className="size-3" />
                                {zh ? '工坊' : 'Edit'}
                              </Link>
                              <Link
                                to={localAppOpenRoute(app)}
                                className="inline-flex h-7 items-center rounded-full bg-accent-soft px-3.5 text-xs font-semibold text-accent-fg transition-opacity hover:opacity-85"
                              >
                                {zh ? '打开' : 'Open'}
                              </Link>
                            </>
                          ) : (
                            <Link
                              to={`/apps/${encodeURIComponent(app.id)}`}
                              className="inline-flex h-7 items-center gap-1 rounded-full bg-surface-hover px-3 text-xs font-semibold text-fg transition-colors hover:bg-surface-active"
                            >
                              <SlidersHorizontal className="size-3" />
                              {zh ? '继续编辑' : 'Continue'}
                            </Link>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {filteredMyApps.length > MY_APPS_COLLAPSED_LIMIT ? (
                <div className="mt-3 flex justify-center">
                  <button
                    type="button"
                    onClick={() => setMyAppsExpanded((prev) => !prev)}
                    className="inline-flex items-center gap-1 rounded-full border border-edge-subtle bg-surface-panel px-3.5 py-1.5 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
                  >
                    {myAppsExpanded ? (
                      <>
                        <ChevronUp className="size-3.5" />
                        {zh ? '收起' : 'Show less'}
                      </>
                    ) : (
                      <>
                        <ChevronDown className="size-3.5" />
                        {zh ? `展开其余 ${hiddenMyAppsCount} 个应用` : `Show ${hiddenMyAppsCount} more`}
                      </>
                    )}
                  </button>
                </div>
              ) : null}
            </>
          ) : myApps.length > 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-edge-subtle bg-surface-panel px-5 py-4">
              <p className="text-xs text-fg-muted">
                {zh ? '当前筛选下暂无应用。' : 'No apps match this filter.'}
              </p>
              <button
                type="button"
                onClick={() => setFilter('all')}
                className="rounded-full bg-surface-hover px-3 py-1 text-xs font-medium text-fg transition-colors hover:bg-surface-active"
              >
                {zh ? '查看全部' : 'Show all'}
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-edge-subtle bg-surface-panel px-5 py-4">
              <div className="flex items-center gap-3">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-surface-hover text-fg-muted">
                  <Layers className="size-5" />
                </span>
                <div>
                  <p className="text-sm font-semibold text-fg">{zh ? '还没有应用' : 'No apps yet'}</p>
                  <p className="mt-0.5 text-xs text-fg-muted">
                    {zh
                      ? '点击「新建应用」用 AI 描述生成，或直接从下方挑选现成应用。'
                      : 'Click "New app" to build one with AI, or install a ready-made app below.'}
                  </p>
                </div>
              </div>
              <Button
                variant="secondary"
                className="h-8 rounded-full px-3.5 text-xs"
                onClick={() => openCreateDialog()}
              >
                <Sparkles className="size-3.5" />
                {zh ? '新建应用' : 'New app'}
              </Button>
            </div>
          )}
        </section>

        {/* Section 2: Discover Store Apps (Search + Single-row Category Shelf + Detail Preview) */}
        <section className="mt-8" aria-labelledby="discover-apps-heading">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <h2 id="discover-apps-heading" className="text-base font-semibold tracking-tight text-fg">
                {zh ? '发现应用' : 'Discover'}
              </h2>
              {!storeLoading && storeItems.length > 0 ? (
                <span className="rounded-full bg-surface-hover px-2 py-0.5 text-[11px] font-medium text-fg-muted">
                  {filteredStoreItems.length}
                </span>
              ) : null}
            </div>

            {storeItems.length > 0 ? (
              <div className="relative w-full sm:w-64">
                <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-fg-subtle" />
                <input
                  type="search"
                  value={storeQuery}
                  onChange={(event) => setStoreQuery(event.target.value)}
                  placeholder={zh ? '搜索应用名称或用途…' : 'Search apps…'}
                  aria-label={zh ? '搜索应用' : 'Search apps'}
                  className="h-8 w-full rounded-full border border-edge-subtle bg-surface-panel pl-8 pr-7 text-xs text-fg placeholder:text-fg-subtle focus:border-accent/60 focus:outline-none"
                />
                {storeQuery ? (
                  <button
                    type="button"
                    onClick={() => setStoreQuery('')}
                    aria-label={zh ? '清除搜索' : 'Clear search'}
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-0.5 text-fg-subtle hover:bg-surface-hover hover:text-fg"
                  >
                    <X className="size-3" />
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>

          {availableCategories.length > 1 ? (
            <div
              role="group"
              aria-label={zh ? '应用分类' : 'App categories'}
              className="mb-3.5 flex items-center gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            >
              {availableCategories.map((key) => {
                const active = storeCategory === key;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setStoreCategory(key)}
                    aria-pressed={active}
                    className={`shrink-0 whitespace-nowrap rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                      active
                        ? 'bg-fg text-surface-base'
                        : 'border border-edge-subtle bg-surface-panel text-fg-muted hover:text-fg'
                    }`}
                  >
                    {categoryLabel(key, zh)}
                  </button>
                );
              })}
            </div>
          ) : null}

          {storeError ? (
            <div className="mb-3 flex items-center justify-between rounded-xl bg-danger-soft px-3.5 py-2.5 text-xs text-danger" role="alert">
              <span>{storeError}</span>
              <button
                type="button"
                onClick={() => setStoreError(null)}
                aria-label={zh ? '关闭错误提示' : 'Dismiss error'}
                className="ml-2 rounded p-0.5 hover:opacity-75"
              >
                <X className="size-3.5" />
              </button>
            </div>
          ) : null}

          {storeLoading ? (
            <div className="grid gap-3 md:grid-cols-2">
              {Array.from({ length: 4 }).map((_, idx) => (
                <Skeleton key={idx} className="h-24 rounded-2xl" />
              ))}
            </div>
          ) : filteredStoreItems.length > 0 ? (
            <div className="grid overflow-hidden rounded-2xl border border-edge-subtle bg-surface-panel md:grid-cols-2">
              {filteredStoreItems.map((item, idx) => {
                const { title, desc } = localizedStoreCopy(item, zh);
                const installedApp = item.installedAppId
                  ? myApps.find((a) => a.id === item.installedAppId)
                  : undefined;
                return (
                  <div
                    key={item.name}
                    role="button"
                    tabIndex={0}
                    onClick={() => setSelectedStorePkg(item.name)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        setSelectedStorePkg(item.name);
                      }
                    }}
                    className={`group flex cursor-pointer items-center gap-3.5 px-4 py-3.5 text-left transition-colors hover:bg-surface-hover/60 focus-visible:bg-surface-hover/60 focus-visible:outline-none ${
                      idx >= 2 ? 'md:border-t md:border-edge-subtle/70' : ''
                    } ${idx > 0 ? 'border-t border-edge-subtle/70 md:border-t-0' : ''} ${
                      idx % 2 === 1 ? 'md:border-l md:border-edge-subtle/70' : ''
                    }`}
                  >
                    <AppSquircleIcon iconUrl={item.iconUrl} title={title} seed={item.name} size="md" />

                    <div className="min-w-0 flex-1">
                      <h3 className="truncate text-sm font-semibold text-fg">{title}</h3>
                      <p className="mt-0.5 line-clamp-1 text-xs text-fg-muted">{desc}</p>
                      <p className="mt-1 text-[11px] text-fg-subtle">
                        {installedApp && item.updateAvailable ? (
                          <span className="font-medium text-accent-fg">
                            {zh ? `有新版本 v${item.latestVersion}` : `v${item.latestVersion} available`}
                          </span>
                        ) : (
                          categoryLabel(item.category, zh)
                        )}
                      </p>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      {renderStorePill(item, 'list')}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : storeItems.length > 0 && hasActiveStoreFilter ? (
            <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-edge-subtle bg-surface-panel px-5 py-6">
              <div>
                <p className="text-sm font-medium text-fg">
                  {zh ? '没有找到匹配的应用' : 'No matching apps found'}
                </p>
                <p className="mt-0.5 text-xs text-fg-muted">
                  {zh
                    ? '可以切换分类，或直接让 AI 按你的想法生成一个专属应用。'
                    : 'Try another category, or build a custom app with AI.'}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  variant="secondary"
                  className="h-8 rounded-full px-3 text-xs"
                  onClick={() => {
                    setStoreCategory('all');
                    setStoreQuery('');
                  }}
                >
                  {zh ? '重置筛选' : 'Reset filters'}
                </Button>
                <Button
                  variant="primary"
                  className="h-8 rounded-full px-3.5 text-xs"
                  onClick={() => openCreateDialog(storeQuery.trim() ? (zh ? `帮我做一个「${storeQuery.trim()}」个人应用` : `Build a personal ${storeQuery.trim()} app`) : '')}
                >
                  <Sparkles className="size-3.5" />
                  {zh ? '用 AI 生成' : 'Build with AI'}
                </Button>
              </div>
            </div>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {APP_STARTER_TEMPLATES.map((tpl) => {
                const title = zh ? tpl.titleZh : tpl.titleEn;
                const subtitle = zh ? tpl.subtitleZh : tpl.subtitleEn;
                const templateIdea = zh ? tpl.ideaZh : tpl.ideaEn;
                return (
                  <div
                    key={tpl.id}
                    className="flex items-center gap-3 rounded-2xl border border-edge-subtle bg-surface-panel p-3.5 transition-colors hover:bg-surface-panel-hover"
                  >
                    <AppSquircleIcon title={title} seed={tpl.id} size="md" />
                    <div className="min-w-0 flex-1">
                      <h4 className="truncate text-sm font-semibold text-fg">{title}</h4>
                      <p className="mt-0.5 line-clamp-1 text-xs text-fg-muted">{subtitle}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setPreviewTemplate(tpl)}
                        title={zh ? '预览' : 'Preview'}
                        className="flex size-8 items-center justify-center rounded-full text-fg-muted hover:bg-surface-hover hover:text-fg"
                      >
                        <Play className="size-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={creating}
                        onClick={() => void startAppCreation({ name: title, ideaText: templateIdea, templateId: tpl.id })}
                        className="inline-flex h-8 items-center rounded-full bg-accent-soft px-3.5 text-xs font-semibold text-accent-fg hover:opacity-85 disabled:opacity-50"
                      >
                        {zh ? '生成' : 'Build'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Create App Modal (Triggered from top-right "New app" button) */}
      <Dialog.Root
        open={createDialogOpen}
        onOpenChange={(open) => {
          if (!open && creating) return;
          setCreateDialogOpen(open);
          if (!open) setDragActive(false);
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-50 bg-scrim" />
          <Dialog.Content className="xopc-dialog-content fixed left-1/2 top-1/2 z-50 flex h-[min(460px,calc(100vh-32px))] w-[min(560px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-edge bg-surface-overlay shadow-2xl focus:outline-none">
            <div className="flex items-start justify-between gap-3 border-b border-edge-subtle px-5 py-4">
              <div className="min-w-0">
                <Dialog.Title className="text-base font-semibold text-fg">
                  {zh ? '新建应用' : 'New app'}
                </Dialog.Title>
                <Dialog.Description className="mt-0.5 text-xs text-fg-muted">
                  {zh
                    ? '描述你想做的个人应用，或直接粘贴/拖入参考截图。'
                    : 'Describe the personal app you want, or paste/drop a reference screenshot.'}
                </Dialog.Description>
              </div>
              <Dialog.Close
                disabled={creating}
                aria-label={zh ? '关闭' : 'Close'}
                className="rounded-lg p-1.5 text-fg-muted hover:bg-surface-hover hover:text-fg disabled:opacity-40"
              >
                <X className="size-4" />
              </Dialog.Close>
            </div>

            <form
              onSubmit={onSubmitCreateDialog}
              onDragOver={(event) => { event.preventDefault(); setDragActive(true); }}
              onDragLeave={() => setDragActive(false)}
              onDrop={onDrop}
              className="flex min-h-0 flex-1 flex-col"
            >
              <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
                <div
                  className={`rounded-xl border bg-surface-panel p-3.5 transition-colors ${
                    dragActive ? 'border-accent bg-accent-soft/20' : 'border-edge-subtle focus-within:border-accent/60'
                  }`}
                >
                  <textarea
                    ref={textareaRef}
                    value={idea}
                    onChange={(event) => setIdea(event.target.value)}
                    onPaste={onPaste}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                        event.preventDefault();
                        void startAppCreation({ ideaText: idea, includeImage: true });
                      }
                    }}
                    rows={4}
                    aria-label={zh ? '描述你想创建的应用' : 'Describe an app to create'}
                    placeholder={zh ? '例如：帮我做一个订阅账单管理，按月汇总扣款并在续费前提醒我…' : 'e.g., Build a subscription tracker that summarizes monthly costs and warns before renewal…'}
                    className="min-h-[104px] w-full resize-none bg-transparent text-sm leading-6 text-fg placeholder:text-fg-subtle focus:outline-none"
                  />

                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-edge-subtle/60 pt-2.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={(event) => {
                          attachImageFile(event.target.files?.[0]);
                          event.target.value = '';
                        }}
                      />
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        title={zh ? '附参考截图' : 'Attach screenshot'}
                        aria-label={zh ? '附参考截图' : 'Attach screenshot'}
                        className="inline-flex h-7 items-center gap-1.5 rounded-full border border-edge-subtle bg-surface-base px-2.5 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
                      >
                        <ImagePlus className="size-3.5" />
                        <span>{zh ? '参考图' : 'Image'}</span>
                      </button>

                      {referenceImage ? (
                        <div className="inline-flex items-center gap-2 rounded-full border border-edge-subtle bg-surface-base py-0.5 pl-1 pr-2">
                          <img
                            src={referenceImage.previewUrl}
                            alt={referenceImage.file.name}
                            className="size-6 rounded-full object-cover"
                          />
                          <span className="max-w-36 truncate text-xs text-fg">{referenceImage.file.name}</span>
                          <button
                            type="button"
                            onClick={clearReferenceImage}
                            aria-label={zh ? '移除参考图' : 'Remove reference image'}
                            className="rounded-full p-0.5 text-fg-muted hover:bg-surface-hover hover:text-fg"
                          >
                            <X className="size-3" />
                          </button>
                        </div>
                      ) : null}
                    </div>

                    {idea.trim() ? (
                      <span className="max-w-44 truncate text-xs text-fg-subtle">
                        {deriveAppName(idea, zh)}
                      </span>
                    ) : null}
                  </div>
                </div>

                <div className="mt-4">
                  <p className="mb-2 text-[11px] font-medium text-fg-subtle">
                    {zh ? '快捷灵感' : 'Quick ideas'}
                  </p>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {quickIdeas.map((chip) => (
                      <button
                        key={chip}
                        type="button"
                        onClick={() => {
                          setIdea(zh ? `帮我做一个「${chip}」个人应用` : `Build a personal ${chip} app`);
                          textareaRef.current?.focus();
                        }}
                        className="rounded-full bg-surface-hover px-2.5 py-1 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-active hover:text-fg"
                      >
                        {chip}
                      </button>
                    ))}
                  </div>
                </div>

                {createError ? (
                  <p className="mt-3 rounded-xl bg-danger-soft px-3 py-2 text-xs text-danger" role="alert">
                    {createError}
                  </p>
                ) : null}
              </div>

              <div className="flex items-center justify-between gap-3 border-t border-edge-subtle px-5 py-3.5">
                <span className="text-[11px] text-fg-subtle">
                  {zh ? 'Enter 生成 · Shift+Enter 换行' : 'Enter to build · Shift+Enter for new line'}
                </span>
                <div className="flex items-center gap-2">
                  <Dialog.Close asChild>
                    <Button type="button" variant="ghost" disabled={creating} className="h-8 rounded-full px-3 text-xs">
                      {zh ? '取消' : 'Cancel'}
                    </Button>
                  </Dialog.Close>
                  <button
                    type="submit"
                    disabled={creating || !idea.trim()}
                    className="inline-flex h-8 items-center gap-1.5 rounded-full bg-accent px-4 text-xs font-semibold text-on-accent transition-opacity hover:opacity-90 disabled:opacity-35"
                  >
                    {creating ? <Loader2 className="size-3.5 animate-spin" /> : <ArrowUp className="size-3.5" />}
                    {zh ? '生成' : 'Build'}
                  </button>
                </div>
              </div>
            </form>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Store App Detail Modal */}
      <Dialog.Root
        open={selectedStoreItem !== null}
        onOpenChange={(open) => {
          if (!open) setSelectedStorePkg(null);
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-50 bg-scrim" />
          <Dialog.Content className="xopc-dialog-content fixed left-1/2 top-1/2 z-50 flex h-[min(480px,calc(100vh-32px))] w-[min(520px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-edge bg-surface-overlay shadow-2xl focus:outline-none">
            {selectedStoreItem && selectedStoreCopy ? (
              <>
                <div className="flex items-start justify-between gap-3 border-b border-edge-subtle px-5 py-4">
                  <div className="flex min-w-0 items-center gap-3.5">
                    <AppSquircleIcon
                      iconUrl={selectedStoreItem.iconUrl}
                      title={selectedStoreCopy.title}
                      seed={selectedStoreItem.name}
                      size="lg"
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <Dialog.Title className="truncate text-base font-semibold text-fg">
                          {selectedStoreCopy.title}
                        </Dialog.Title>
                        {selectedStoreItem.verified ? (
                          <ShieldCheck
                            className="size-4 shrink-0 text-accent-fg"
                            aria-label={zh ? '官方认证' : 'Verified'}
                          />
                        ) : null}
                      </div>
                      <Dialog.Description className="mt-0.5 text-xs text-fg-muted">
                        {categoryLabel(selectedStoreItem.category, zh)} · v{selectedStoreItem.latestVersion}
                        {selectedStoreItem.author ? ` · ${selectedStoreItem.author}` : ''}
                      </Dialog.Description>
                    </div>
                  </div>
                  <Dialog.Close
                    aria-label={zh ? '关闭' : 'Close'}
                    className="rounded-lg p-1.5 text-fg-muted hover:bg-surface-hover hover:text-fg"
                  >
                    <X className="size-4" />
                  </Dialog.Close>
                </div>

                <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
                  <p className="text-sm leading-6 text-fg">
                    {selectedStoreCopy.desc}
                  </p>

                  <div className="mt-4 flex flex-wrap gap-1.5">
                    {selectedStoreItem.verified ? (
                      <span className="rounded-full bg-surface-hover px-2.5 py-1 text-[11px] font-medium text-fg-muted">
                        {zh ? '官方认证' : 'Verified'}
                      </span>
                    ) : null}
                    {selectedStoreItem.riskTier === 'local-only' ? (
                      <span className="rounded-full bg-surface-hover px-2.5 py-1 text-[11px] font-medium text-fg-muted">
                        {zh ? '本地离线可用' : 'Works offline'}
                      </span>
                    ) : null}
                    {selectedStoreItem.hasSampleData ? (
                      <span className="rounded-full bg-surface-hover px-2.5 py-1 text-[11px] font-medium text-fg-muted">
                        {zh ? '内置示例数据' : 'Includes sample data'}
                      </span>
                    ) : null}
                    {selectedStoreItem.tags.slice(0, 6).map((tag) => (
                      <span
                        key={tag}
                        className="rounded-full border border-edge-subtle px-2.5 py-1 text-[11px] text-fg-subtle"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>

                  {selectedStoreItem.collections.length > 0 ? (
                    <div className="mt-5 rounded-xl border border-edge-subtle bg-surface-panel p-3.5">
                      <p className="text-[11px] font-medium text-fg-subtle">
                        {zh ? '数据集合' : 'Data collections'}
                      </p>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {selectedStoreItem.collections.map((collection) => (
                          <span
                            key={collection}
                            className="rounded-md bg-surface-hover px-2 py-0.5 text-xs text-fg-muted"
                          >
                            {collection}
                          </span>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  {selectedStoreInstalledApp ? (
                    <div className="mt-4 rounded-xl border border-edge-subtle bg-surface-grouped px-3.5 py-2.5 text-xs text-fg-muted">
                      {selectedStoreItem.updateAvailable
                        ? (zh
                          ? `当前已安装 v${selectedStoreItem.installedVersion ?? '旧版'}，可更新至 v${selectedStoreItem.latestVersion}。`
                          : `Installed v${selectedStoreItem.installedVersion ?? 'older'}. Version v${selectedStoreItem.latestVersion} is available.`)
                        : (zh ? '该应用已安装在「我的应用」中。' : 'Already installed in My Apps.')}
                    </div>
                  ) : null}
                </div>

                <div className="flex items-center justify-between gap-2 border-t border-edge-subtle px-5 py-3.5">
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={installingPkgs.has(selectedStoreItem.name)}
                    onClick={() => void handleStoreInstall(selectedStoreItem, true)}
                    className="h-9 rounded-full px-3.5 text-xs"
                  >
                    <Sparkles className="size-3.5" />
                    {zh ? '基于此改版' : 'Remix this app'}
                  </Button>
                  <div className="flex items-center gap-2">
                    {renderStorePill(selectedStoreItem, 'modal')}
                  </div>
                </div>
              </>
            ) : null}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Interactive Template Preview & Remix Modal */}
      <Dialog.Root open={previewTemplate !== null} onOpenChange={(open) => { if (!open) setPreviewTemplate(null); }}>
        <Dialog.Portal>
          <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-50 bg-scrim" />
          <Dialog.Content className="xopc-dialog-content fixed left-1/2 top-1/2 z-50 flex h-[min(640px,calc(100vh-32px))] w-[min(560px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-edge bg-surface-overlay shadow-2xl focus:outline-none">
            <div className="flex items-start justify-between gap-3 border-b border-edge-subtle p-4">
              <div className="min-w-0">
                <Dialog.Title className="truncate text-base font-semibold text-fg">
                  {previewTemplate ? (zh ? previewTemplate.titleZh : previewTemplate.titleEn) : ''}
                </Dialog.Title>
                <Dialog.Description className="mt-0.5 text-xs text-fg-muted">
                  {previewTemplate ? (zh ? previewTemplate.subtitleZh : previewTemplate.subtitleEn) : ''}
                </Dialog.Description>
              </div>
              <Dialog.Close className="rounded-lg p-1.5 text-fg-muted hover:bg-surface-hover">
                <X className="size-4" />
              </Dialog.Close>
            </div>
            <div className="flex min-h-0 flex-1 flex-col bg-surface-inset p-3">
              {previewTemplate ? (
                <iframe
                  title={zh ? `${previewTemplate.titleZh} 试玩预览` : `${previewTemplate.titleEn} demo preview`}
                  srcDoc={previewTemplate.previewHtml}
                  sandbox="allow-scripts"
                  className="min-h-0 w-full flex-1 rounded-xl border border-edge bg-white"
                />
              ) : null}
            </div>
            <div className="flex items-center justify-between gap-2 border-t border-edge-subtle p-4">
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  if (!previewTemplate) return;
                  const nextIdea = zh ? previewTemplate.ideaZh : previewTemplate.ideaEn;
                  setPreviewTemplate(null);
                  openCreateDialog(nextIdea);
                }}
              >
                {zh ? '调整想法' : 'Customize idea'}
              </Button>
              <div className="flex items-center gap-2">
                <Button
                  variant="primary"
                  disabled={creating || !previewTemplate}
                  onClick={() => {
                    if (!previewTemplate) return;
                    void startAppCreation({
                      name: zh ? previewTemplate.titleZh : previewTemplate.titleEn,
                      ideaText: zh ? previewTemplate.ideaZh : previewTemplate.ideaEn,
                      templateId: previewTemplate.id,
                    });
                  }}
                >
                  {creating ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
                  {zh ? '生成我的应用' : 'Build app'}
                </Button>
                <Dialog.Close asChild><Button>{zh ? '关闭' : 'Close'}</Button></Dialog.Close>
              </div>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Uninstall / Delete App Confirmation Modal */}
      <Dialog.Root
        open={removingApp !== null}
        onOpenChange={(open) => {
          if (!open && !removeBusy) {
            setRemovingApp(null);
            setRemoveDeleteRecords(false);
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-50 bg-scrim" />
          <Dialog.Content className="xopc-dialog-content fixed left-1/2 top-1/2 z-50 w-[min(420px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-2xl border border-edge bg-surface-overlay p-5 shadow-2xl focus:outline-none">
            <Dialog.Title className="text-base font-semibold text-fg">
              {removingApp
                ? (removingApp.installationState === 'installed'
                  ? (zh ? `卸载「${removingApp.name}」` : `Uninstall "${removingApp.name}"`)
                  : (zh ? `删除「${removingApp.name}」` : `Delete "${removingApp.name}"`))
                : ''}
            </Dialog.Title>
            <Dialog.Description className="mt-1.5 text-xs leading-5 text-fg-muted">
              {zh
                ? '卸载后将自动取消桌面与手机底栏固定，重新获取可继续使用原有数据。'
                : 'Uninstalling also unpins it from desktop and mobile. Reinstalling later keeps existing data unless cleared below.'}
            </Dialog.Description>
            <label className="mt-4 flex cursor-pointer items-center gap-2 text-xs text-fg-muted">
              <input
                type="checkbox"
                checked={removeDeleteRecords}
                onChange={(event) => setRemoveDeleteRecords(event.target.checked)}
                className="size-3.5 rounded border-edge accent-accent"
              />
              <span>{zh ? '同时清除该应用保存的本地数据' : 'Also delete saved local records'}</span>
            </label>
            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={removeBusy}
                onClick={() => void confirmRemoveApp()}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-danger px-4 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                {removeBusy ? <Loader2 className="size-3.5 animate-spin" /> : null}
                {removingApp?.installationState === 'installed'
                  ? (zh ? '确认卸载' : 'Uninstall')
                  : (zh ? '确认删除' : 'Delete')}
              </button>
              <Button
                type="button"
                variant="ghost"
                disabled={removeBusy}
                onClick={() => {
                  setRemovingApp(null);
                  setRemoveDeleteRecords(false);
                }}
              >
                {zh ? '取消' : 'Cancel'}
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
