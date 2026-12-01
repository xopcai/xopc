import * as Dialog from '@radix-ui/react-dialog';
import {
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  Download,
  ExternalLink,
  ImagePlus,
  Layers,
  Loader2,
  Pin,
  Play,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Store,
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
  installStoreApp,
  listLocalApps,
  listStoreApps,
  upgradeStoreApp,
  type StoreAppCatalogItem,
} from '@/features/local-apps/api';
import {
  APP_STARTER_TEMPLATES,
  deriveAppName,
  type AppStarterTemplate,
} from '@/features/local-apps/app-templates';
import { localAppOpenRoute } from '@/features/local-apps/open-route';
import { useLocaleStore } from '@/stores/locale-store';
import { usePageHeaderStore } from '@/stores/page-header-store';

type AppsHubFilter = 'all' | 'active' | 'drafts';

export interface LocalAppStudioNavigationState {
  initialBuildPrompt?: string;
  attachmentHandoffId?: string;
  fromTemplateId?: string;
}

export function LocalAppsPage() {
  const zh = useLocaleStore((state) => state.language) === 'zh';
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { mutate } = useSWRConfig();
  const setPageHeader = usePageHeaderStore((state) => state.setPageHeader);
  const clearPageHeader = usePageHeaderStore((state) => state.clearPageHeader);

  const [filter, setFilter] = useState<AppsHubFilter>('all');
  const [idea, setIdea] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [referenceImage, setReferenceImage] = useState<{ file: File; previewUrl: string } | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [previewTemplate, setPreviewTemplate] = useState<AppStarterTemplate | null>(null);
  const [storeCategory, setStoreCategory] = useState<string>('all');
  const [installingPkg, setInstallingPkg] = useState<string | null>(null);
  const [storeError, setStoreError] = useState<string | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const { data, isLoading, error } = useSWR('local-apps-list', listLocalApps);
  const { data: storeCatalog, isLoading: storeLoading } = useSWR('local-apps-store', () => listStoreApps());
  const { data: layout } = useSWR('spaces-layout', getSpacesLayout);

  useEffect(() => {
    const refreshApps = () => {
      void mutate('local-apps-list');
      void mutate('local-apps-store');
    };
    const refreshLayout = () => { void mutate('spaces-layout'); };
    const appEvents = ['local_app-created', 'local_app-updated', 'local_app-deleted', 'local_app-installed', 'local_app-uninstalled', 'local_app-enabled', 'local_app-disabled'];
    for (const evt of appEvents) window.addEventListener(evt, refreshApps);
    window.addEventListener('spaces-layout-updated', refreshLayout);
    return () => {
      for (const evt of appEvents) window.removeEventListener(evt, refreshApps);
      window.removeEventListener('spaces-layout-updated', refreshLayout);
    };
  }, [mutate]);

  useEffect(() => {
    if (searchParams.get('focusCreate') === '1') {
      textareaRef.current?.focus();
      const next = new URLSearchParams(searchParams);
      next.delete('focusCreate');
      setSearchParams(next, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  useEffect(() => {
    return () => {
      if (referenceImage?.previewUrl) URL.revokeObjectURL(referenceImage.previewUrl);
    };
  }, [referenceImage]);

  useLayoutEffect(() => {
    setPageHeader({
      startExtra: null,
      main: <h1 className="truncate text-base font-semibold tracking-tight text-fg">{zh ? '应用' : 'Apps'}</h1>,
      end: (
        <Button
          variant="primary"
          className="h-9"
          onClick={() => {
            textareaRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
            textareaRef.current?.focus();
          }}
        >
          <Sparkles className="size-4" />{zh ? '新建应用' : 'New app'}
        </Button>
      ),
    });
    return () => clearPageHeader();
  }, [clearPageHeader, setPageHeader, zh]);

  const filtered = useMemo(() => {
    const items = data ?? [];
    if (filter === 'active') return items.filter((item) => item.installationState === 'installed' && item.enabled);
    if (filter === 'drafts') return items.filter((item) => item.installationState !== 'installed' || !item.enabled);
    return items;
  }, [data, filter]);

  const filteredStoreItems = useMemo(() => {
    const items = storeCatalog?.items ?? [];
    if (storeCategory === 'all') return items;
    return items.filter((item) => item.category === storeCategory || item.categories.includes(storeCategory));
  }, [storeCatalog, storeCategory]);

  async function handleStoreInstall(item: StoreAppCatalogItem, remix = false) {
    if (installingPkg) return;
    setInstallingPkg(item.name);
    setStoreError(null);
    try {
      const res = await installStoreApp({ packageName: item.name, remix });
      await Promise.all([
        mutate('local-apps-list'),
        mutate('local-apps-store'),
        mutate('gateway-extensions-list'),
      ]);
      if (remix) {
        navigate(`/apps/${encodeURIComponent(res.app.id)}`);
      } else {
        navigate(localAppOpenRoute(res.app));
      }
    } catch (err) {
      setStoreError(err instanceof Error ? err.message : (zh ? '安装应用失败' : 'Failed to install app'));
    } finally {
      setInstallingPkg(null);
    }
  }

  async function handleStoreUpgrade(item: StoreAppCatalogItem) {
    if (!item.installedAppId || installingPkg) return;
    setInstallingPkg(item.name);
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
      setInstallingPkg(null);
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
      navigate(`/apps/${encodeURIComponent(created.id)}`, { state: navState });
    } catch (cause) {
      setCreateError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setCreating(false);
    }
  }

  function onSubmitHero(event: FormEvent) {
    event.preventDefault();
    void startAppCreation({ ideaText: idea, includeImage: true });
  }

  return (
    <div className="flex-1">
      <div className="workbench-content-width pb-12 pt-4 lg:pt-6">
        {/* One-prompt creation hero (zero-form onboarding + reference screenshot) */}
        <section className="mx-auto max-w-3xl text-center">
          <div className="inline-flex items-center gap-1.5 rounded-full bg-accent-soft px-3 py-1 text-xs font-medium text-accent-fg">
            <Sparkles className="size-3.5" />
            {zh ? '应用工坊 · 一句话生成跨端个人应用' : 'App Studio · Build personal apps in one prompt'}
          </div>
          <h2 className="mt-3 text-2xl font-semibold tracking-tight text-fg sm:text-3xl">
            {zh ? '今天想打造什么小应用？' : 'What personal app do you want to build?'}
          </h2>
          <p className="mt-2 text-sm leading-6 text-fg-muted">
            {zh
              ? '无需先起名或写代码——直接描述想法或贴入参考截图，在同屏应用工坊边聊边看实时预览，一键固定到桌面与手机底栏。'
              : 'No forms or setup required—describe what you need or paste a screenshot, preview desktop and mobile live in App Studio, and pin anywhere.'}
          </p>

          <form
            onSubmit={onSubmitHero}
            onDragOver={(event) => { event.preventDefault(); setDragActive(true); }}
            onDragLeave={() => setDragActive(false)}
            onDrop={onDrop}
            className={`mt-5 rounded-2xl border bg-surface-panel p-3 text-left transition-colors ${
              dragActive ? 'border-accent bg-accent-soft/30' : 'border-edge-subtle focus-within:border-accent/60'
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
              rows={3}
              aria-label={zh ? '描述你想创建的小应用' : 'Describe the app you want to build'}
              placeholder={
                zh
                  ? '例如：帮我做一个每日饮水与运动打卡小应用，支持手机离线一键记录，并展示最近 7 天进度…（支持直接粘贴参考截图）'
                  : 'e.g. Build a daily hydration & workout tracker with offline mobile check-ins and a 7-day trend… (paste a screenshot anytime)'
              }
              className="w-full resize-none bg-transparent px-1 py-1 text-sm leading-6 text-fg placeholder:text-fg-subtle focus:outline-none"
            />

            {referenceImage ? (
              <div className="mt-2 inline-flex items-center gap-2 rounded-xl border border-edge-subtle bg-surface-base p-1.5 pr-2.5">
                <img
                  src={referenceImage.previewUrl}
                  alt={referenceImage.file.name}
                  className="size-10 rounded-lg object-cover"
                />
                <div className="min-w-0 text-left">
                  <p className="max-w-44 truncate text-xs font-medium text-fg">{referenceImage.file.name}</p>
                  <p className="text-[11px] text-fg-muted">{zh ? '将作为界面参考图发给 Ada' : 'Sent as UI reference'}</p>
                </div>
                <button
                  type="button"
                  onClick={clearReferenceImage}
                  aria-label={zh ? '移除参考图' : 'Remove reference image'}
                  className="rounded-md p-1 text-fg-muted hover:bg-surface-hover hover:text-fg"
                >
                  <X className="size-3.5" />
                </button>
              </div>
            ) : null}

            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-edge-subtle pt-2.5">
              <div className="flex items-center gap-2">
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
                <Button
                  type="button"
                  variant="ghost"
                  className="h-8 px-2.5 text-xs text-fg-muted"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <ImagePlus className="size-3.5" />
                  {zh ? '附参考截图' : 'Attach screenshot'}
                </Button>
                {idea.trim() ? (
                  <span className="hidden text-[11px] text-fg-subtle sm:inline">
                    {zh ? `自动命名：${deriveAppName(idea, zh)}` : `Auto title: ${deriveAppName(idea, zh)}`}
                  </span>
                ) : null}
              </div>

              <Button
                type="submit"
                variant="primary"
                className="h-9 px-4"
                disabled={creating || !idea.trim()}
              >
                {creating ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
                {creating ? (zh ? '正在创建并进入工坊…' : 'Creating…') : (zh ? '开始生成' : 'Build app')}
              </Button>
            </div>
            {createError ? <p className="mt-2 text-xs text-danger" role="alert">{createError}</p> : null}
          </form>
        </section>

        {/* Official xopc-store App Catalog (with starter-template fallback) */}
        <section className="mt-9">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="flex items-center gap-1.5 text-sm font-semibold text-fg">
                <Store className="size-4 text-accent-fg" />
                {zh ? '应用商店 · 一键安装即用' : 'App Store · One-click install'}
              </h3>
              <p className="text-xs text-fg-muted">
                {zh
                  ? '官方认证精品微应用，装完即用、支持手机离线与固定底栏，也可随时基于其二次改版。'
                  : 'Verified ready-to-use micro-apps with offline mobile support and one-click remix.'}
              </p>
            </div>
            <div className="inline-flex flex-wrap rounded-lg border border-edge-subtle bg-surface-panel p-1 text-xs">
              {([
                ['all', zh ? '全部' : 'All'],
                ['daily', zh ? '每日聚焦' : 'Daily'],
                ['life', zh ? '生活健康' : 'Life'],
                ['productivity', zh ? '效率整理' : 'Productivity'],
                ['finance', zh ? '财务订阅' : 'Finance'],
              ] as const).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setStoreCategory(key)}
                  className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                    storeCategory === key ? 'bg-accent-soft text-accent-fg' : 'text-fg-muted hover:text-fg'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {storeError ? <p className="mb-3 text-xs text-danger" role="alert">{storeError}</p> : null}

          {storeLoading ? (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {Array.from({ length: 3 }).map((_, idx) => (
                <Skeleton key={idx} className="h-36 rounded-xl" />
              ))}
            </div>
          ) : filteredStoreItems.length > 0 ? (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {filteredStoreItems.map((item) => {
                const title = zh
                  ? (item.localizations?.['zh-CN']?.displayName ?? item.displayName)
                  : (item.localizations?.en?.displayName ?? item.displayName);
                const desc = zh
                  ? (item.localizations?.['zh-CN']?.description ?? item.description)
                  : (item.localizations?.en?.description ?? item.description);
                const busy = installingPkg === item.name;
                const installedApp = item.installedAppId
                  ? (data ?? []).find((a) => a.id === item.installedAppId)
                  : undefined;
                return (
                  <div
                    key={item.name}
                    className="flex flex-col rounded-xl border border-edge-subtle bg-surface-panel p-4 transition-colors hover:bg-surface-panel-hover"
                  >
                    <div className="flex items-start gap-3">
                      {item.iconUrl ? (
                        <img
                          src={item.iconUrl}
                          alt={title}
                          loading="lazy"
                          draggable={false}
                          className="size-10 shrink-0 rounded-xl border border-edge-subtle bg-surface-base object-cover"
                        />
                      ) : (
                        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-edge-subtle bg-accent-soft text-sm font-semibold text-accent-fg">
                          {title.slice(0, 1)}
                        </span>
                      )}
                      <div className="min-w-0 flex-1">
                        <h4 className="truncate text-sm font-semibold text-fg">{title}</h4>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-fg-muted">
                          {item.verified ? (
                            <span className="inline-flex items-center gap-0.5 rounded-full bg-accent-soft px-2 py-0.5 font-medium text-accent-fg">
                              <ShieldCheck className="size-3" />
                              {zh ? '官方认证' : 'Verified'}
                            </span>
                          ) : null}
                          <span className="rounded-full bg-surface-hover px-2 py-0.5">
                            {item.riskTier === 'local-only'
                              ? (zh ? '仅本地离线' : 'Local offline')
                              : item.riskTier}
                          </span>
                          <span>v{item.latestVersion}</span>
                        </div>
                      </div>
                    </div>
                    <p className="mt-2 line-clamp-2 text-xs leading-5 text-fg-muted">{desc}</p>
                    <div className="mt-auto flex items-center justify-between gap-2 pt-3">
                      {installedApp ? (
                        <>
                          {item.updateAvailable ? (
                            <Button
                              type="button"
                              variant="primary"
                              className="h-8 px-3 text-xs"
                              disabled={Boolean(installingPkg)}
                              onClick={() => void handleStoreUpgrade(item)}
                            >
                              {busy ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
                              {zh ? '升级新版' : 'Upgrade'}
                            </Button>
                          ) : (
                            <Link
                              to={localAppOpenRoute(installedApp)}
                              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent-soft px-3 text-xs font-medium text-accent-fg hover:opacity-90"
                            >
                              <CheckCircle2 className="size-3.5" />
                              {zh ? '打开使用' : 'Open'}
                            </Link>
                          )}
                          <Button
                            type="button"
                            variant="ghost"
                            className="h-8 px-2.5 text-xs"
                            disabled={Boolean(installingPkg)}
                            onClick={() => void handleStoreInstall(item, true)}
                          >
                            <Sparkles className="size-3.5" />
                            {zh ? '改版副本' : 'Remix'}
                          </Button>
                        </>
                      ) : (
                        <>
                          <Button
                            type="button"
                            variant="primary"
                            className="h-8 px-3 text-xs"
                            disabled={Boolean(installingPkg)}
                            onClick={() => void handleStoreInstall(item, false)}
                          >
                            {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Download className="size-3.5" />}
                            {busy ? (zh ? '安装中…' : 'Installing…') : (zh ? '一键安装' : 'Install')}
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            className="h-8 px-2.5 text-xs"
                            disabled={Boolean(installingPkg)}
                            onClick={() => void handleStoreInstall(item, true)}
                          >
                            <Sparkles className="size-3.5" />
                            {zh ? '安装并改版' : 'Remix'}
                          </Button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {APP_STARTER_TEMPLATES.map((tpl) => {
                const title = zh ? tpl.titleZh : tpl.titleEn;
                const subtitle = zh ? tpl.subtitleZh : tpl.subtitleEn;
                const badge = zh ? tpl.badgeZh : tpl.badgeEn;
                const templateIdea = zh ? tpl.ideaZh : tpl.ideaEn;
                return (
                  <div
                    key={tpl.id}
                    className="flex flex-col rounded-xl border border-edge-subtle bg-surface-panel p-4 transition-colors hover:bg-surface-panel-hover"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <h4 className="text-sm font-semibold text-fg">{title}</h4>
                      <span className="shrink-0 rounded-full bg-surface-hover px-2 py-0.5 text-[10px] font-medium text-fg-muted">
                        {badge}
                      </span>
                    </div>
                    <p className="mt-1.5 line-clamp-2 text-xs leading-5 text-fg-muted">{subtitle}</p>
                    <div className="mt-auto flex items-center justify-between gap-2 pt-3">
                      <Button
                        type="button"
                        variant="ghost"
                        className="h-8 px-2.5 text-xs"
                        onClick={() => setPreviewTemplate(tpl)}
                      >
                        <Play className="size-3.5" />
                        {zh ? '试玩预览' : 'Try demo'}
                      </Button>
                      <Button
                        type="button"
                        className="h-8 px-3 text-xs"
                        disabled={creating}
                        onClick={() => void startAppCreation({ name: title, ideaText: templateIdea, templateId: tpl.id })}
                      >
                        <Sparkles className="size-3.5" />
                        {zh ? '基于此改版' : 'Remix'}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* My Apps Grid */}
        <section className="mt-10 border-t border-edge-subtle pt-7">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-fg">{zh ? '我的应用' : 'My apps'}</h3>
              <p className="text-xs text-fg-muted">
                {zh ? '已安装的应用可直接打开使用，随时回到应用工坊继续微调。' : 'Open installed apps directly or return to App Studio to iterate.'}
              </p>
            </div>
            <div className="inline-flex rounded-lg border border-edge-subtle bg-surface-panel p-1 text-xs">
              {([
                ['all', zh ? '全部应用' : 'All'],
                ['active', zh ? '已启用' : 'Active'],
                ['drafts', zh ? '草稿与停用' : 'Drafts'],
              ] as const).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setFilter(key)}
                  className={`rounded-md px-3 py-1.5 font-medium transition-colors ${
                    filter === key ? 'bg-accent-soft text-accent-fg' : 'text-fg-muted hover:text-fg'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {isLoading ? (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {Array.from({ length: 3 }).map((_, index) => <Skeleton key={index} className="h-44 rounded-xl" />)}
            </div>
          ) : error ? (
            <p className="rounded-xl border border-danger/30 bg-danger-soft p-4 text-sm text-danger">
              {error instanceof Error ? error.message : String(error)}
            </p>
          ) : filtered.length ? (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {filtered.map((app) => {
                const desktopPinned = layout?.desktopPins.includes(app.extensionId) ?? false;
                const mobilePinned = layout?.mobilePins.some((item) => item.extensionId === app.extensionId) ?? false;
                const hasSchedule = (layout?.schedules[app.extensionId]?.length ?? 0) > 0;
                const isUsable = app.installationState === 'installed' && app.enabled && app.status === 'installed';
                return (
                  <div
                    key={app.id}
                    className="group flex min-h-44 flex-col rounded-xl border border-edge-subtle bg-surface-panel p-4 transition-colors hover:bg-surface-panel-hover"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex size-10 items-center justify-center rounded-xl bg-accent-soft text-accent-fg">
                        <Layers className="size-5" />
                      </div>
                      <div className="flex flex-wrap items-center justify-end gap-1">
                        {desktopPinned ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-surface-hover px-2 py-0.5 text-[10px] font-medium text-fg-muted">
                            <Pin className="size-3" />{zh ? '桌面' : 'Web'}
                          </span>
                        ) : null}
                        {mobilePinned ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-accent-soft px-2 py-0.5 text-[10px] font-medium text-accent-fg">
                            <Smartphone className="size-3" />{zh ? '手机底栏' : 'Mobile'}
                          </span>
                        ) : null}
                        {hasSchedule ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-surface-hover px-2 py-0.5 text-[10px] font-medium text-fg-muted">
                            <CalendarClock className="size-3" />{zh ? '调度中' : 'Scheduled'}
                          </span>
                        ) : null}
                        <span className="rounded-full bg-surface-hover px-2 py-0.5 text-[10px] font-medium text-fg-muted">
                          {app.installationState === 'not_installed'
                            ? (zh ? '草稿' : 'Draft')
                            : app.enabled
                              ? (zh ? '已启用' : 'Active')
                              : (zh ? '已停用' : 'Disabled')}
                        </span>
                      </div>
                    </div>
                    <h4 className="mt-4 truncate text-sm font-semibold text-fg">{app.name}</h4>
                    <p className="mt-1 line-clamp-2 text-xs leading-5 text-fg-muted">{app.description || app.idea}</p>
                    <div className="mt-auto flex items-center justify-between gap-2 pt-3">
                      {isUsable ? (
                        <Button asChild variant="primary" className="h-8 px-3 text-xs">
                          <Link to={localAppOpenRoute(app)}>
                            <ExternalLink className="size-3.5" />{zh ? '打开使用' : 'Open app'}
                          </Link>
                        </Button>
                      ) : <span />}
                      <Link
                        to={`/apps/${encodeURIComponent(app.id)}`}
                        className="inline-flex items-center text-xs font-medium text-accent hover:underline"
                      >
                        {zh ? '应用工坊' : 'App Studio'}
                        <ArrowRight className="ml-1 size-3.5 transition-transform group-hover:translate-x-0.5" />
                      </Link>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="rounded-xl border border-edge-subtle bg-surface-panel px-6 py-12 text-center">
              <Layers className="mx-auto size-8 text-fg-subtle" />
              <h4 className="mt-3 text-sm font-semibold text-fg">{zh ? '还没有应用' : 'No apps yet'}</h4>
              <p className="mx-auto mt-1.5 max-w-md text-xs leading-5 text-fg-muted">
                {zh
                  ? '直接在上方输入想法，或选择一个精选模板试玩并一键改版。'
                  : 'Enter an idea above or remix any starter template to create your first personal app.'}
              </p>
            </div>
          )}
        </section>
      </div>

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
                  setIdea(zh ? previewTemplate.ideaZh : previewTemplate.ideaEn);
                  setPreviewTemplate(null);
                  textareaRef.current?.focus();
                }}
              >
                {zh ? '填入输入框继续改写' : 'Edit prompt first'}
              </Button>
              <div className="flex items-center gap-2">
                <Dialog.Close asChild><Button>{zh ? '关闭' : 'Close'}</Button></Dialog.Close>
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
                  {zh ? '基于此模板生成我的应用' : 'Remix into my app'}
                </Button>
              </div>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
