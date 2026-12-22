import { pluginSkillUnavailable } from './plugin-skill-owner';
import { pluginDetailPath } from '@/features/capabilities/capability-links';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useDebounce } from 'use-debounce';
import { resolveSkillPresentation } from '@xopcai/composer-core/skill-localization';

import {
  deleteSkill,
  getMarketplaceCategories,
  getMarketplacePackageDetail,
  getMarketplaceProvider,
  getMarketplaceProviders,
  getMarketplaceSkills,
  getSkillMarkdown,
  getSkills,
  installMarketplaceSkill,
  patchSkillEnabled,
  reloadSkills,
  uploadSkillZip,
} from '@/features/skills/skill-api';
import type {
  MarketplaceCategoryItem,
  MarketplacePackageItem,
  MarketplaceProviderInfo,
  SkillCatalogEntry,
  SkillDiagnostic,
  SkillInstallResultPayload,
  SkillMarkdownPreviewPayload,
} from '@/features/skills/skill.types';
import { fileToZipUpload } from '@/features/skills/skill-upload-zip';
import {
  BUILTIN_SKILL_CATEGORY_ORDER,
  CATALOG_STATUS_FILTER_SET,
  MAIN_TAB_SET,
  MARKETPLACE_PROVIDER_PARAM,
  SOURCE_FILTER_SET,
  type CatalogStatusFilter,
  type MainTab,
  type SourceFilter,
} from '@/features/skills/skills-page.constants';
import {
  marketplaceLocalSkillId,
  marketplacePublicSkillUrl,
  normalizeCatalogEntry,
} from '@/features/skills/skills-page.utils';
import { fetchChatAgents } from '@/features/chat/agent-selection/chat-agents-api';
import { getChatSkillsCached } from '@/features/chat/palette/command-palette-api';
import { useMarketplaceFeed } from '@/features/skills/use-marketplace-feed';
import { messages } from '@/i18n/messages';
import { configReloadSection, isSkillCatalogConfigReload } from '@/features/gateway/config-reload-event';
import { useAsyncResource } from '@/lib/use-async-resource';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';

export function useSkillsPage() {
  const language = useLocaleStore((s) => s.language);
  const m = messages(language);
  const sk = m.skills;
  const token = useGatewayStore((st) => st.conversationId);
  const hasToken = Boolean(token);
  const navigate = useNavigate();
  const skillLocation = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const recoveryReturnPath = (() => {
    const value = searchParams.get('returnTo');
    return value?.startsWith('/') && !value.startsWith('//') ? value : null;
  })();

  const mprovRaw = searchParams.get(MARKETPLACE_PROVIDER_PARAM);
  // Accept any non-empty provider id from URL — validity checked by the backend registry.
  const urlMarketProvider = mprovRaw?.trim() || null;

  const [manualLoading, setManualLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const initialSearch = searchParams.get('q') ?? '';
  const initialTabRaw = searchParams.get('tab');
  const initialSourceRaw = searchParams.get('source');
  const initialStatusRaw = searchParams.get('status');
  const initialTab: MainTab = MAIN_TAB_SET.has(initialTabRaw as MainTab)
    ? (initialTabRaw as MainTab)
    : 'installed';
  const initialSourceFilter: SourceFilter = SOURCE_FILTER_SET.has(initialSourceRaw as SourceFilter)
    ? (initialSourceRaw as SourceFilter)
    : 'all';
  const initialStatusFilter: CatalogStatusFilter = CATALOG_STATUS_FILTER_SET.has(
    initialStatusRaw as CatalogStatusFilter,
  )
    ? (initialStatusRaw as CatalogStatusFilter)
    : 'all';

  const [searchQuery, setSearchQuery] = useState(initialSearch);
  // Debounce the marketplace-bound query so each keystroke doesn't fire a network request,
  // reset pagination, or rewrite the URL. The local catalog filter still uses the live value
  // for instant client-side feedback.
  const [debouncedSearchQueryRaw] = useDebounce(searchQuery, 250);
  const debouncedSearchQuery = debouncedSearchQueryRaw.trim();
  const searchInputActive = searchQuery.trim().length > 0;
  const searchActive = debouncedSearchQuery.length > 0;
  const [actionFeedback, setActionFeedback] = useState<{
    kind: 'success' | 'error';
    message: string;
  } | null>(null);

  const [mainTab, setMainTab] = useState<MainTab>(initialTab);
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>(initialSourceFilter);
  const [builtinCategoryFilter, setBuiltinCategoryFilter] = useState('');
  const [catalogStatusFilter, setCatalogStatusFilter] = useState<CatalogStatusFilter>(initialStatusFilter);

  const selectMainTab = useCallback((tab: MainTab) => {
    setMainTab(tab);
    if (tab === 'marketplace') {
      setSourceFilter('all');
      setCatalogStatusFilter('all');
    }
  }, []);

  const [installOpen, setInstallOpen] = useState(false);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [dropActive, setDropActive] = useState(false);

  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [togglingSkillName, setTogglingSkillName] = useState<string | null>(null);
  const [enabledOverride, setEnabledOverride] = useState<Record<string, boolean>>({});

  const [detailOpen, setDetailOpen] = useState(false);
  const [detailSource, setDetailSource] = useState<'catalog' | 'store'>('catalog');
  const [detailTitle, setDetailTitle] = useState('');
  const [detailPackageReference, setDetailPackageReference] = useState('');
  const [detailCatalogPreview, setDetailCatalogPreview] = useState<SkillMarkdownPreviewPayload | null>(null);
  const [detailMarketplacePreview, setDetailMarketplacePreview] = useState<SkillMarkdownPreviewPayload | null>(
    null,
  );
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const [marketSort, setMarketSort] = useState<'downloads' | 'newest'>('downloads');
  const [searchPageCount, setSearchPageCount] = useState(1);
  const [searchRetry, setSearchRetry] = useState(0);
  const [installingMarketName, setInstallingMarketName] = useState<string | null>(null);
  const [usingSkillInChatName, setUsingSkillInChatName] = useState<string | null>(null);
  const [marketCategoryId, setMarketCategoryId] = useState('');
  const [marketBrowseProvider, setMarketBrowseProvider] = useState<string | null>(() => urlMarketProvider);
  const [providersRefreshKey, setProvidersRefreshKey] = useState(0);
  const [catalogRefreshKey, setCatalogRefreshKey] = useState(0);
  const [skillDiagnostics, setSkillDiagnostics] = useState<SkillDiagnostic[]>([]);
  const marketplaceDetailProviderRef = useRef<string | null>(null);
  const marketplaceDetailRequestRef = useRef(0);
  const trackedUrlProviderRef = useRef<string | null>(urlMarketProvider);
  const trackedProvidersCurrentRef = useRef<string | null>(null);
  const trackedMarketFilterKeyRef = useRef('');
  const trackedMarketProviderRef = useRef<string | null>(null);
  const skipNextSkillsReloadRef = useRef(false);

  // ─── Aggregated search state ─────────────────────────────────────────────
  // When the user types a query we fan out across every registered marketplace provider
  // concurrently and render each provider's slice as it arrives. The single-provider
  // Marketplace browsing is gated off in this mode.
  type AggregatedProviderResult = {
    status: 'loading' | 'ok' | 'error';
    rows: MarketplacePackageItem[];
    error?: string;
  };
  const [aggregated, setAggregated] = useState<{
    query: string;
    byProvider: Record<string, AggregatedProviderResult>;
  }>({ query: '', byProvider: {} });
  const [resultTab, setResultTab] = useState<string>('all');
  const aggregatedFetchTokenRef = useRef(0);
  const trackedDebouncedQueryRef = useRef(debouncedSearchQuery);
  if (trackedDebouncedQueryRef.current !== debouncedSearchQuery) {
    trackedDebouncedQueryRef.current = debouncedSearchQuery;
    setResultTab((prev) => (prev === 'all' ? prev : 'all'));
  }

  const catalogResource = useAsyncResource(
    () =>
      getSkills().then((data) => {
        setSkillDiagnostics(data.diagnostics ?? []);
        return data.catalog.map(normalizeCatalogEntry);
      }),
    [hasToken, catalogRefreshKey],
    {
      enabled: hasToken,
      initial: [] as SkillCatalogEntry[],
      errorData: [],
      cacheKey: hasToken ? `skills-catalog:${token}` : undefined,
    },
  );
  const { data: catalog, loading: catalogLoading, setData: setCatalogData } = catalogResource;

  const providersResource = useAsyncResource(
    async () => {
      try {
        const { providers, current } = await getMarketplaceProviders();
        return {
          providers: providers.map((p) => ({ id: p.id, displayName: p.displayName })),
          current,
        };
      } catch {
        try {
          const info = await getMarketplaceProvider();
          return { providers: [] as MarketplaceProviderInfo[], current: info.provider };
        } catch {
          return { providers: [] as MarketplaceProviderInfo[], current: 'store' };
        }
      }
    },
    [hasToken, providersRefreshKey],
    {
      enabled: hasToken,
      initial: { providers: [] as MarketplaceProviderInfo[], current: null as string | null },
      cacheKey: hasToken ? `skills-providers:${token}` : undefined,
    },
  );

  const loading = manualLoading || catalogLoading;
  const registeredProviders = providersResource.data.providers;

  useEffect(() => {
    const onConfigReload = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      const section = configReloadSection(detail);
      if (section === 'skills') {
        if (skipNextSkillsReloadRef.current) {
          skipNextSkillsReloadRef.current = false;
          return;
        }
        setCatalogRefreshKey((k) => k + 1);
      } else {
        if (isSkillCatalogConfigReload(detail)) {
          setCatalogRefreshKey((k) => k + 1);
        }
        setProvidersRefreshKey((k) => k + 1);
      }
    };
    window.addEventListener('config-reload', onConfigReload);
    return () => window.removeEventListener('config-reload', onConfigReload);
  }, []);

  // Sync URL → local state during render so the URL→state→URL effect chain doesn't add a render.
  const searchParamsKey = searchParams.toString();
  const trackedSearchParamsKeyRef = useRef(searchParamsKey);
  if (trackedSearchParamsKeyRef.current !== searchParamsKey) {
    trackedSearchParamsKeyRef.current = searchParamsKey;
    const nextQ = searchParams.get('q') ?? '';
    const nextTabRaw = searchParams.get('tab');
    const nextSourceRaw = searchParams.get('source');
    const nextStatusRaw = searchParams.get('status');
    const nextTab: MainTab = MAIN_TAB_SET.has(nextTabRaw as MainTab)
      ? (nextTabRaw as MainTab)
      : 'installed';
    const nextSource: SourceFilter = SOURCE_FILTER_SET.has(nextSourceRaw as SourceFilter)
      ? (nextSourceRaw as SourceFilter)
      : 'all';
    const nextStatus: CatalogStatusFilter = CATALOG_STATUS_FILTER_SET.has(
      nextStatusRaw as CatalogStatusFilter,
    )
      ? (nextStatusRaw as CatalogStatusFilter)
      : 'all';
    setSearchQuery((prev) => (prev === nextQ ? prev : nextQ));
    setMainTab((prev) => (prev === nextTab ? prev : nextTab));
    setSourceFilter((prev) => (prev === nextSource ? prev : nextSource));
    setCatalogStatusFilter((prev) => (prev === nextStatus ? prev : nextStatus));
    const nextMcat = searchParams.get('mcat') ?? '';
    if (nextTab === 'marketplace') {
      setMarketCategoryId((prev) => (prev === nextMcat ? prev : nextMcat));
    } else {
      setMarketCategoryId('');
    }
  }

  const trackedHasTokenRef = useRef(hasToken);
  if (!hasToken && trackedHasTokenRef.current) {
    setMarketBrowseProvider(null);
    marketplaceDetailProviderRef.current = null;
    marketplaceDetailRequestRef.current += 1;
  }
  trackedHasTokenRef.current = hasToken;

  if (hasToken && urlMarketProvider && trackedUrlProviderRef.current !== urlMarketProvider) {
    trackedUrlProviderRef.current = urlMarketProvider;
    setMarketBrowseProvider(urlMarketProvider);
  }
  if (
    hasToken &&
    urlMarketProvider == null &&
    providersResource.data.current &&
    providersResource.data.current !== trackedProvidersCurrentRef.current
  ) {
    trackedProvidersCurrentRef.current = providersResource.data.current;
    setMarketBrowseProvider((prev) => prev ?? providersResource.data.current);
  }

  const marketFilterKey = `${debouncedSearchQuery}|${marketSort}|${mainTab}|${marketCategoryId}|${marketBrowseProvider ?? ''}|${resultTab}`;
  if (trackedMarketFilterKeyRef.current !== marketFilterKey) {
    trackedMarketFilterKeyRef.current = marketFilterKey;
    setSearchPageCount(1);
  }

  if (
    mainTab === 'marketplace' &&
    marketBrowseProvider &&
    trackedMarketProviderRef.current != null &&
    trackedMarketProviderRef.current !== marketBrowseProvider
  ) {
    setMarketCategoryId('');
  }
  trackedMarketProviderRef.current = marketBrowseProvider;

  const marketplaceFeed = useMarketplaceFeed({
    enabled: hasToken && mainTab === 'marketplace' && Boolean(marketBrowseProvider) && !searchInputActive,
    provider: marketBrowseProvider,
    category: marketCategoryId.trim(),
    sort: marketSort,
  });

  useEffect(() => {
    if (!hasToken || !searchActive || mainTab !== 'marketplace') return;
    if (registeredProviders.length === 0) return;
    const token = ++aggregatedFetchTokenRef.current;
    const initialMap: Record<string, AggregatedProviderResult> = {};
    for (const p of registeredProviders) initialMap[p.id] = { status: 'loading', rows: [] };
    setAggregated({ query: debouncedSearchQuery, byProvider: initialMap });

    // Defensive timeout: a third-party adapter that hangs would otherwise pin its result tab
    // on "loading" indefinitely. We fail-fast at 8s and surface as a tab-level error; other
    // providers' results stay visible. Cleanup cancels controllers when the deps change.
    const ADAPTER_TIMEOUT_MS = 8000;
    const controllers: AbortController[] = [];
    const timers: number[] = [];

    for (const p of registeredProviders) {
      const ctrl = new AbortController();
      controllers.push(ctrl);
      const timer = window.setTimeout(() => {
        ctrl.abort(new DOMException('Adapter timed out', 'TimeoutError'));
      }, ADAPTER_TIMEOUT_MS);
      timers.push(timer);

      void getMarketplaceSkills({
        provider: p.id,
        q: debouncedSearchQuery,
        page: 1,
        // Pull a richer slice per provider so round-robin merge has room to interleave.
        pageSize: 40,
        sort: marketSort,
        signal: ctrl.signal,
      })
        .then((payload) => {
          window.clearTimeout(timer);
          if (token !== aggregatedFetchTokenRef.current) return;
          const rows = payload.items.map((row) => ({ ...row, providerId: p.id }));
          setAggregated((prev) => ({
            ...prev,
            byProvider: { ...prev.byProvider, [p.id]: { status: 'ok', rows } },
          }));
        })
        .catch((err: unknown) => {
          window.clearTimeout(timer);
          // Stale result (debounce/typed-again or unmount): cleanup ran and bumped the token
          // before this catch landed, so don't smear the in-flight state with an abort error.
          if (token !== aggregatedFetchTokenRef.current) return;
          const isTimeout =
            err instanceof DOMException &&
            (err.name === 'TimeoutError' || err.name === 'AbortError');
          const message = isTimeout
            ? sk.marketplaceLoadFailed
            : err instanceof Error
              ? err.message
              : sk.marketplaceLoadFailed;
          setAggregated((prev) => ({
            ...prev,
            byProvider: {
              ...prev.byProvider,
              [p.id]: { status: 'error', rows: [], error: message },
            },
          }));
        });
    }

    return () => {
      aggregatedFetchTokenRef.current += 1;
      for (const t of timers) window.clearTimeout(t);
      for (const c of controllers) c.abort();
    };
  }, [
    hasToken,
    mainTab,
    searchActive,
    debouncedSearchQuery,
    registeredProviders,
    marketSort,
    searchRetry,
    sk.marketplaceLoadFailed,
  ]);

  const mpCategoriesResource = useAsyncResource(
    () => getMarketplaceCategories({ provider: marketBrowseProvider!, locale: language }).then((r) => r.items),
    [hasToken, mainTab, marketBrowseProvider, language],
    {
      enabled: hasToken && mainTab === 'marketplace' && Boolean(marketBrowseProvider),
      initial: [] as MarketplaceCategoryItem[],
      errorData: [],
    },
  );

  // Round-robin merge each provider's slice, then dedup by (slug, displayName, author).
  // Stable: providers iterate in registration order, first hit wins, subsequent hits add to
  // additionalSources. The merge re-runs whenever any provider settles, so the list grows
  // incrementally as fan-out completes.
  const aggregatedAllRows = useMemo<MarketplacePackageItem[]>(() => {
    if (!searchActive) return [];
    if (aggregated.query !== debouncedSearchQuery) return [];
    const queues = registeredProviders.map((p) => ({
      id: p.id,
      rows: [...(aggregated.byProvider[p.id]?.rows ?? [])],
    }));
    const interleaved: MarketplacePackageItem[] = [];
    while (queues.some((q) => q.rows.length > 0)) {
      for (const q of queues) {
        if (q.rows.length > 0) interleaved.push(q.rows.shift()!);
      }
    }
    const seen = new Map<string, MarketplacePackageItem>();
    for (const row of interleaved) {
      const key = [
        (row.id ?? '').toLowerCase().trim(),
        (row.name ?? '').toLowerCase().trim(),
        (row.author?.username ?? '').toLowerCase().trim(),
      ].join('|');
      const existing = seen.get(key);
      if (!existing) {
        seen.set(key, { ...row, additionalSources: [] });
        continue;
      }
      if (row.providerId && row.providerId !== existing.providerId) {
        const list = existing.additionalSources ?? [];
        if (!list.some((s) => s.providerId === row.providerId)) {
          list.push({ providerId: row.providerId, sourceLabel: row.sourceLabel });
          existing.additionalSources = list;
        }
      }
    }
    return Array.from(seen.values());
  }, [searchActive, debouncedSearchQuery, aggregated, registeredProviders]);

  const aggregatedTabCounts = useMemo<Record<string, number>>(() => {
    if (!searchActive) return {};
    const out: Record<string, number> = { all: aggregatedAllRows.length };
    for (const p of registeredProviders) {
      out[p.id] = aggregatedAllRows.filter(
        (r) =>
          r.providerId === p.id ||
          (r.additionalSources ?? []).some((s) => s.providerId === p.id),
      ).length;
    }
    return out;
  }, [searchActive, aggregatedAllRows, registeredProviders]);

  const aggregatedFilteredRows = useMemo(() => {
    if (!searchActive) return [] as MarketplacePackageItem[];
    if (resultTab === 'all') return aggregatedAllRows;
    return aggregatedAllRows.filter(
      (r) =>
        r.providerId === resultTab ||
        (r.additionalSources ?? []).some((s) => s.providerId === resultTab),
    );
  }, [searchActive, aggregatedAllRows, resultTab]);

  const aggregatedProviderStatus = useMemo<Record<string, AggregatedProviderResult['status']>>(
    () => {
      if (!searchActive) return {};
      const out: Record<string, AggregatedProviderResult['status']> = {};
      for (const p of registeredProviders) {
        out[p.id] = aggregated.byProvider[p.id]?.status ?? 'loading';
      }
      return out;
    },
    [searchActive, aggregated, registeredProviders],
  );

  const aggregatedAnyLoading = useMemo(
    () => Object.values(aggregatedProviderStatus).some((s) => s === 'loading'),
    [aggregatedProviderStatus],
  );

  const aggregatedAllFailed = useMemo(() => {
    if (!searchActive) return false;
    const states = Object.values(aggregatedProviderStatus);
    return states.length > 0 && states.every((s) => s === 'error');
  }, [searchActive, aggregatedProviderStatus]);

  const aggregatedPayload = useMemo(() => {
    if (!searchActive) return null;
    // Initial fan-out: nothing has arrived yet. Render skeletons (null payload).
    if (aggregatedAllRows.length === 0 && aggregatedAnyLoading) return null;
    const pageSize = 20;
    const total = aggregatedFilteredRows.length;
    const items = aggregatedFilteredRows.slice(0, searchPageCount * pageSize);
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    return { items, meta: { page: searchPageCount, pageSize, total, totalPages }, provider: resultTab };
  }, [searchActive, aggregatedAllRows, aggregatedAnyLoading, aggregatedFilteredRows, searchPageCount, resultTab]);

  const mpPayload =
    mainTab === 'marketplace'
      ? searchInputActive
        ? searchActive
          ? aggregatedPayload
          : null
        : marketplaceFeed.payload
      : null;
  const mpLoading =
    mainTab === 'marketplace'
      ? searchInputActive
        ? searchActive
          ? aggregatedAnyLoading
          : true
        : marketplaceFeed.loading
      : false;
  const mpError = searchActive
    ? aggregatedAllFailed
      ? sk.marketplaceLoadFailed
      : null
    : marketplaceFeed.error instanceof Error
      ? marketplaceFeed.error.message
      : marketplaceFeed.error
        ? sk.marketplaceLoadFailed
        : null;
  const mpCategories = mainTab === 'marketplace' ? mpCategoriesResource.data : [];
  const mpCategoriesLoading = mainTab === 'marketplace' ? mpCategoriesResource.loading : false;
  const mpCategoriesError =
    mpCategoriesResource.error instanceof Error
      ? mpCategoriesResource.error.message
      : mpCategoriesResource.error
        ? sk.marketplaceCategoriesFailed
        : null;

  if (
    marketCategoryId.trim() &&
    mpCategories.length > 0 &&
    !mpCategories.some((c) => c.id === marketCategoryId)
  ) {
    setMarketCategoryId('');
  }

  const load = useCallback(
    async (opts?: { silent?: boolean }): Promise<{ ok: true } | { ok: false; message: string }> => {
      const silent = opts?.silent === true;
      if (!silent) {
        setManualLoading(true);
      }
      setError(null);
      try {
        const data = await getSkills();
        setSkillDiagnostics(data.diagnostics ?? []);
        setCatalogData(data.catalog.map(normalizeCatalogEntry));
        return { ok: true };
      } catch (e) {
        const message = e instanceof Error ? e.message : sk.loadFailed;
        setError(message);
        return { ok: false, message };
      } finally {
        if (!silent) {
          setManualLoading(false);
        }
      }
    },
    [setCatalogData, sk.loadFailed],
  );

  const catalogFetchError =
    !manualLoading && catalogResource.error
      ? catalogResource.error instanceof Error
        ? catalogResource.error.message
        : sk.loadFailed
      : null;
  const displayError = error ?? catalogFetchError;

  useEffect(() => {
    setSearchParams(
      (prev) => {
        const params = new URLSearchParams(prev);
        if (debouncedSearchQuery) params.set('q', debouncedSearchQuery);
        else params.delete('q');
        if (mainTab === 'marketplace') params.set('tab', mainTab);
        else params.delete('tab');
        if (mainTab === 'installed' && sourceFilter !== 'all') params.set('source', sourceFilter);
        else params.delete('source');
        if (mainTab === 'installed' && catalogStatusFilter !== 'all') {
          params.set('status', catalogStatusFilter);
        } else {
          params.delete('status');
        }
        if (mainTab === 'marketplace' && marketCategoryId.trim()) {
          params.set('mcat', marketCategoryId.trim());
        } else {
          params.delete('mcat');
        }
        if (mainTab === 'marketplace' && marketBrowseProvider) {
          params.set(MARKETPLACE_PROVIDER_PARAM, marketBrowseProvider);
        } else {
          params.delete(MARKETPLACE_PROVIDER_PARAM);
        }
        if (params.toString() === prev.toString()) {
          return prev;
        }
        return params;
      },
      { replace: true },
    );
  }, [
    mainTab,
    marketCategoryId,
    marketBrowseProvider,
    debouncedSearchQuery,
    catalogStatusFilter,
    setSearchParams,
    sourceFilter,
  ]);

  const showFeedback = useCallback((kind: 'success' | 'error', message: string, durationMs = 5000) => {
    setActionFeedback({ kind, message });
    window.setTimeout(() => setActionFeedback(null), durationMs);
  }, []);

  const installFeedbackMessage = useCallback(
    (result: SkillInstallResultPayload): string => {
      const availability = result.availability;
      if (!availability) return sk.installSuccess;
      const label = availability.skillName || availability.skillId;
      if (!availability.loaded) {
        return `Skill "${label}" installed, but it was not loaded. Check skill diagnostics.`;
      }
      if (availability.diagnostics.length > 0) {
        return `Skill "${label}" installed with ${availability.diagnostics.length} diagnostic(s).`;
      }
      if (availability.enabled === false) {
        return `Skill "${label}" installed but disabled. Enable it before use.`;
      }
      if (availability.availableForDefaultAgent === false) {
        const reason = availability.unavailableReason || 'unavailable';
        return `Skill "${label}" installed but unavailable for agent "${availability.defaultAgentId}" (${reason}).`;
      }
      return `Skill "${label}" installed and ready.`;
    },
    [sk.installSuccess],
  );

  const openSkillDetail = useCallback(
    async (row: SkillCatalogEntry) => {
      setDetailSource('catalog');
      setDetailOpen(true);
      setDetailTitle(row.name);
      setDetailCatalogPreview(null);
      setDetailMarketplacePreview(null);
      setDetailError(null);
      setDetailLoading(true);
      try {
        const preview = await getSkillMarkdown(row.name);
        setDetailCatalogPreview(preview);
        setDetailTitle(preview.name);
      } catch (e) {
        setDetailCatalogPreview(null);
        setDetailError(e instanceof Error ? e.message : sk.detailLoadFailed);
      } finally {
        setDetailLoading(false);
      }
    },
    [sk.detailLoadFailed],
  );

  const openSkillDetailByName = useCallback(
    async (name: string) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      setDetailSource('catalog');
      setDetailOpen(true);
      setDetailTitle(trimmed);
      setDetailCatalogPreview(null);
      setDetailMarketplacePreview(null);
      setDetailError(null);
      setDetailLoading(true);
      try {
        const preview = await getSkillMarkdown(trimmed);
        setDetailCatalogPreview(preview);
        setDetailTitle(preview.name);
      } catch (e) {
        setDetailCatalogPreview(null);
        setDetailError(e instanceof Error ? e.message : sk.detailLoadFailed);
      } finally {
        setDetailLoading(false);
      }
    },
    [sk.detailLoadFailed],
  );

  const openMarketplaceDetail = useCallback(
    async (packageId: string, listTitle?: string, providerOverride?: string | null) => {
      const provider = providerOverride?.trim() || marketBrowseProvider;
      if (!provider) return;
      const requestId = ++marketplaceDetailRequestRef.current;
      marketplaceDetailProviderRef.current = provider;
      setDetailPackageReference(packageId);
      setDetailSource('store');
      setDetailOpen(true);
      setDetailTitle(listTitle?.trim() || packageId);
      setDetailCatalogPreview(null);
      setDetailMarketplacePreview(null);
      setDetailError(null);
      setDetailLoading(true);
      try {
        const pkg = await getMarketplacePackageDetail(packageId, { provider });
        if (requestId !== marketplaceDetailRequestRef.current) return;
        setDetailTitle(pkg.name);
        setDetailPackageReference(provider === 'clawhub' ? pkg.id : pkg.name);
        setDetailMarketplacePreview(pkg.skillDocPreview);
      } catch (e) {
        if (requestId !== marketplaceDetailRequestRef.current) return;
        setDetailMarketplacePreview(null);
        setDetailError(e instanceof Error ? e.message : sk.detailLoadFailed);
      } finally {
        if (requestId === marketplaceDetailRequestRef.current) setDetailLoading(false);
      }
    },
    [marketBrowseProvider, sk.detailLoadFailed],
  );

  const onSkillToggle = useCallback(
    async (name: string, next: boolean): Promise<boolean> => {
      setTogglingSkillName(name);
      setEnabledOverride((prev) => ({ ...prev, [name]: next }));
      setActionFeedback(null);
      try {
        await patchSkillEnabled(name, next);
        await load({ silent: true });
        return true;
      } catch (e) {
        setEnabledOverride((prev) => {
          const { [name]: _, ...rest } = prev;
          return rest;
        });
        const msg = e instanceof Error ? e.message : sk.skillToggleFailed;
        showFeedback('error', msg);
        return false;
      } finally {
        setTogglingSkillName(null);
        setEnabledOverride((prev) => {
          const { [name]: _, ...rest } = prev;
          return rest;
        });
      }
    },
    [load, showFeedback, sk.skillToggleFailed],
  );

  const onReloadClick = useCallback(async () => {
    setActionFeedback(null);
    setManualLoading(true);
    setError(null);
    try {
      await reloadSkills();
    } catch (e) {
      const msg = e instanceof Error ? e.message : sk.reloadFailed;
      setError(msg);
      setManualLoading(false);
      return;
    }
    await load();
  }, [load, sk.reloadFailed]);

  const catalogMatchingSearch = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return catalog;
    return catalog.filter((row) => {
      const blob = [
        row.name,
        row.description,
        row.plugin?.name,
        ...Object.values(row.localizations ?? {}).flatMap((entry) => entry ? [entry.displayName, entry.description] : []),
        row.directoryId,
        row.path,
        row.source,
        row.hub?.source,
        row.hub?.ref,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return blob.includes(q);
    });
  }, [catalog, searchQuery]);

  const skillPresentation = useCallback(
    (row: SkillCatalogEntry) => resolveSkillPresentation(row, language),
    [language],
  );

  const builtinTabStats = useMemo(() => {
    const rows = catalog.filter((r) => r.source === 'builtin');
    return {
      total: rows.length,
      enabled: rows.filter((r) => enabledOverride[r.name] ?? r.enabled).length,
    };
  }, [catalog, enabledOverride]);

  const userTabStats = useMemo(() => {
    const rows = catalog.filter((r) => r.source !== 'builtin');
    return {
      total: rows.length,
      enabled: rows.filter((r) => enabledOverride[r.name] ?? r.enabled).length,
    };
  }, [catalog, enabledOverride]);

  const detailFromCatalog = useMemo(
    () => (detailTitle ? catalog.find((r) => r.name === detailTitle) : undefined),
    [catalog, detailTitle],
  );
  const detailPresentation = detailFromCatalog ? skillPresentation(detailFromCatalog) : null;
  const detailEnabled =
    detailFromCatalog == null
      ? true
      : (enabledOverride[detailTitle] ?? detailFromCatalog.enabled);
  const detailDirectoryId = detailFromCatalog?.directoryId ?? null;
  const detailManaged = !detailFromCatalog?.origin.startsWith('plugin:') && (detailFromCatalog?.managed ?? false);
  const detailExternalUrl = useMemo(() => {
    if (detailSource !== 'store' || !detailTitle) return null;
    const provider = marketplaceDetailProviderRef.current ?? marketBrowseProvider;
    return marketplacePublicSkillUrl(provider, detailPackageReference);
  }, [detailSource, detailTitle, detailPackageReference, marketBrowseProvider]);

  const filteredCatalog = useMemo(() => {
    let rows = catalogMatchingSearch;

    if (mainTab === 'installed' && sourceFilter !== 'all') {
      rows = sourceFilter === 'installed'
        ? rows.filter((r) => r.source !== 'builtin')
        : sourceFilter === 'plugin'
          ? rows.filter((r) => r.origin.startsWith('plugin:'))
        : rows.filter((r) => r.source === sourceFilter);
    }

    return rows;
  }, [catalogMatchingSearch, mainTab, sourceFilter]);

  const builtinCategories = useMemo(() => {
    const seen = new Set<string>();
    const ordered: string[] = [];
    for (const entry of filteredCatalog) {
      const cat = entry.category;
      if (!cat || seen.has(cat)) continue;
      seen.add(cat);
      ordered.push(cat);
    }
    return ordered.sort((a, b) => {
      const ai = BUILTIN_SKILL_CATEGORY_ORDER.indexOf(a as (typeof BUILTIN_SKILL_CATEGORY_ORDER)[number]);
      const bi = BUILTIN_SKILL_CATEGORY_ORDER.indexOf(b as (typeof BUILTIN_SKILL_CATEGORY_ORDER)[number]);
      if (ai >= 0 && bi >= 0) return ai - bi;
      if (ai >= 0) return -1;
      if (bi >= 0) return 1;
      return a.localeCompare(b);
    });
  }, [filteredCatalog]);

  const categoryLabel = useCallback(
    (cat: string): string => {
      const labels = sk.categoryLabel as Record<string, string> | undefined;
      return labels?.[cat] || cat;
    },
    [sk.categoryLabel],
  );

  const categoryFilteredCatalog = useMemo(() => {
    if (!builtinCategoryFilter) return filteredCatalog;
    return filteredCatalog.filter((r) => r.category === builtinCategoryFilter);
  }, [filteredCatalog, builtinCategoryFilter]);

  useEffect(() => {
    setBuiltinCategoryFilter('');
  }, [sourceFilter]);

  const resolveSkillEnabled = useCallback(
    (row: SkillCatalogEntry) => enabledOverride[row.name] ?? row.enabled,
    [enabledOverride],
  );

  const catalogDisabledCount = useMemo(
    () => categoryFilteredCatalog.filter((r) => !resolveSkillEnabled(r)).length,
    [categoryFilteredCatalog, resolveSkillEnabled],
  );

  const catalogDisplayRows = useMemo(() => {
    let rows = categoryFilteredCatalog;
    if (catalogStatusFilter === 'disabled') rows = rows.filter((r) => !resolveSkillEnabled(r));
    if (catalogStatusFilter === 'enabled') rows = rows.filter((r) => resolveSkillEnabled(r));
    return [...rows].toSorted((a, b) => {
      const ae = resolveSkillEnabled(a);
      const be = resolveSkillEnabled(b);
      if (ae !== be) return ae ? -1 : 1;
      return skillPresentation(a).displayName.localeCompare(skillPresentation(b).displayName, language, { sensitivity: 'base' });
    });
  }, [categoryFilteredCatalog, catalogStatusFilter, language, resolveSkillEnabled, skillPresentation]);

  const runUpload = async (file: File) => {
    setActionFeedback(null);
    setUploading(true);
    setError(null);
    try {
      let upload: File;
      try {
        upload = await fileToZipUpload(file);
      } catch {
        setError(sk.invalidFile);
        showFeedback('error', sk.invalidFile);
        return;
      }
      const result = await uploadSkillZip(upload, { overwrite: true });
      skipNextSkillsReloadRef.current = true;
      await load();
      showFeedback('success', installFeedbackMessage(result));
      setInstallOpen(false);
      setPendingFile(null);
      setMainTab('installed');
      setSourceFilter('installed');
      await openSkillDetailByName(result.availability?.skillName || result.skillId);
    } catch (err) {
      setError(err instanceof Error ? err.message : sk.uploadFailed);
      showFeedback('error', err instanceof Error ? err.message : sk.uploadFailed);
    } finally {
      setUploading(false);
    }
  };

  const onInstallSubmit = () => {
    if (pendingFile) void runUpload(pendingFile);
  };

  const onFileInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) setPendingFile(file);
  };

  const onModalDragOver = (e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer.types.includes('Files')) {
      setDropActive(true);
      e.dataTransfer.dropEffect = 'copy';
    }
  };

  const onModalDragLeave = (e: DragEvent) => {
    const root = e.currentTarget as HTMLElement;
    const to = e.relatedTarget as Node | null;
    if (to && root.contains(to)) return;
    setDropActive(false);
  };

  const onModalDrop = (e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDropActive(false);
    const file = e.dataTransfer?.files?.[0];
    if (file) setPendingFile(file);
  };

  const sourceLabel = (skill: SkillCatalogEntry): string => {
    if (skill.origin.startsWith('plugin:')) return `${sk.source.plugin} · ${skill.plugin?.title ?? skill.plugin?.name ?? skill.origin.slice(7)}`;
    if (skill.origin === 'agents-global') return sk.source.agentsGlobal;
    if (skill.origin === 'agents-workspace') return sk.source.agentsWorkspace;
    switch (skill.source) {
      case 'builtin':
        return sk.source.builtin;
      case 'workspace':
        return sk.source.workspace;
      case 'global':
        return sk.source.global;
      case 'extra':
        return sk.source.extra;
      default:
        return skill.source;
    }
  };

  const runDelete = async () => {
    const id = confirmId;
    const shouldCloseDetail =
      detailOpen && detailSource === 'catalog' && detailDirectoryId === id;
    setConfirmOpen(false);
    setConfirmId(null);
    if (!id) return;
    setActionFeedback(null);
    try {
      await deleteSkill(id);
      skipNextSkillsReloadRef.current = true;
      await load();
      if (shouldCloseDetail) {
        setDetailOpen(false);
        setDetailSource('catalog');
        setDetailTitle('');
        setDetailCatalogPreview(null);
        setDetailMarketplacePreview(null);
        setDetailError(null);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : sk.deleteFailed);
    }
  };

  const isSkillInstalledByName = useCallback(
    (name: string) => catalog.some((r) => r.name === name || r.directoryId === name),
    [catalog],
  );

  const findingSkillsRef = useRef(false);
  const [findingSkills, setFindingSkills] = useState(false);
  const onFindSkills = useCallback(async () => {
    if (findingSkillsRef.current) return;
    findingSkillsRef.current = true;
    setFindingSkills(true);
    setActionFeedback(null);
    try {
      const { defaultId } = await fetchChatAgents();
      const { skills } = await getChatSkillsCached(defaultId, undefined, true);
      if (!skills.some((skill) => skill.name === 'find-skills' && skill.availableForCurrentAgent)) {
        throw new Error(sk.findUnavailable);
      }
      const params = new URLSearchParams({
        projectScope: 'none',
        scene: 'find-skills',
        skill: 'find-skills',
      });
      if (searchQuery.trim()) params.set('draft', sk.findQuery.replace('{{query}}', searchQuery.trim()));
      navigate(`/chat/new?${params}`, { state: { forceNewChat: true, agentId: defaultId } });
    } catch (error) {
      showFeedback('error', error instanceof Error ? error.message : sk.findFailed);
    } finally {
      findingSkillsRef.current = false;
      setFindingSkills(false);
    }
  }, [navigate, searchQuery, showFeedback, sk.findUnavailable, sk.findFailed, sk.findQuery]);

  const onUseSkillInChat = useCallback(
    async (opts?: {
      name?: string;
      source?: 'catalog' | 'store';
      providerOverride?: string | null;
    }) => {
      const source = opts?.source ?? detailSource;
      const name = (opts?.name ?? (source === 'store' ? detailPackageReference : detailTitle)).trim();
      if (!name) return;
      const provider = opts?.providerOverride?.trim() || marketplaceDetailProviderRef.current || marketBrowseProvider;
      let chatSkillName = source === 'store' ? marketplaceLocalSkillId(name, provider) : name;
      if (source === 'catalog') {
        const row = catalog.find((r) => r.name === name);
        if (row?.plugin && pluginSkillUnavailable(row)) { setDetailOpen(false); navigate(pluginDetailPath(row.plugin.id, 'skills', row.plugin.authorizationStatus === 'required', skillLocation.pathname + skillLocation.search)); return; }
        if (row && !(enabledOverride[row.name] ?? row.enabled)) return;
      }
      setActionFeedback(null);
      const needsMarketInstall = source === 'store' && !isSkillInstalledByName(chatSkillName);
      setUsingSkillInChatName(name);
      try {
        if (needsMarketInstall) {
          const result = await installMarketplaceSkill({
            name,
            overwrite: false,
            ...(provider ? { provider } : {}),
          });
          chatSkillName = result.availability?.skillName || result.skillId || chatSkillName;
          skipNextSkillsReloadRef.current = true;
          await load({ silent: true });
        }
        setDetailOpen(false);
        navigate(`/chat/new?skill=${encodeURIComponent(chatSkillName)}`);
      } catch (e) {
        showFeedback('error', e instanceof Error ? e.message : sk.uploadFailed);
      } finally {
        setUsingSkillInChatName(null);
      }
    },
    [
      catalog,
      detailTitle,
      detailPackageReference,
      skillLocation.pathname,
      skillLocation.search,
      detailSource,
      enabledOverride,
      isSkillInstalledByName,
      load,
      navigate,
      showFeedback,
      sk.uploadFailed,
      marketBrowseProvider,
    ],
  );

  const onMarketInstall = useCallback(
    async (
      name: string,
      opts?: { useDetailProvider?: boolean; providerOverride?: string | null },
    ) => {
      const p =
        opts?.providerOverride?.trim() ||
        (opts?.useDetailProvider
          ? marketplaceDetailProviderRef.current ?? marketBrowseProvider
          : marketBrowseProvider);
      const installed = isSkillInstalledByName(marketplaceLocalSkillId(name, p));
      if (installed) {
        const ok = window.confirm(sk.marketplaceReinstallConfirm);
        if (!ok) return;
      }
      setActionFeedback(null);
      setInstallingMarketName(name);
      try {
        const result = await installMarketplaceSkill({
          name,
          overwrite: installed,
          ...(p ? { provider: p } : {}),
        });
        skipNextSkillsReloadRef.current = true;
        await load({ silent: true });
        showFeedback('success', installFeedbackMessage(result));
        setMainTab('installed');
        setSourceFilter('installed');
        await openSkillDetailByName(result.availability?.skillName || result.skillId || name);
      } catch (e) {
        showFeedback('error', e instanceof Error ? e.message : sk.uploadFailed);
      } finally {
        setInstallingMarketName(null);
      }
    },
    [
      isSkillInstalledByName,
      installFeedbackMessage,
      load,
      marketBrowseProvider,
      openSkillDetailByName,
      showFeedback,
      sk.marketplaceReinstallConfirm,
      sk.uploadFailed,
    ],
  );

  const { pathname } = useLocation();
  const inSettingsShell = pathname.startsWith('/settings/');

  return {
    sk,
    hasToken,
    catalog,
    loading,
    error: displayError,
    uploading,
    searchQuery,
    setSearchQuery,
    actionFeedback,
    skillDiagnostics,
    mainTab,
    setMainTab: selectMainTab,
    sourceFilter,
    setSourceFilter,
    builtinCategoryFilter,
    setBuiltinCategoryFilter,
    installOpen,
    setInstallOpen,
    pendingFile,
    setPendingFile,
    dropActive,
    setDropActive,
    confirmOpen,
    setConfirmOpen,
    confirmId,
    setConfirmId,
    togglingSkillName,
    enabledOverride,
    detailOpen,
    setDetailOpen,
    detailSource,
    setDetailSource,
    detailTitle,
    detailPackageReference,
    detailMarketplaceInstalled: isSkillInstalledByName(marketplaceLocalSkillId(
      detailPackageReference, marketplaceDetailProviderRef.current ?? marketBrowseProvider,
    )),
    detailMarketplaceQualified: marketplaceDetailProviderRef.current === 'clawhub'
      && detailPackageReference.includes('/'),
    setDetailTitle,
    detailCatalogPreview,
    setDetailCatalogPreview,
    detailMarketplacePreview,
    setDetailMarketplacePreview,
    detailLoading,
    detailError,
    setDetailError,
    marketSort,
    setMarketSort,
    mpHasMore: searchInputActive
      ? Boolean(aggregatedPayload && aggregatedPayload.items.length < aggregatedPayload.meta.total)
      : marketplaceFeed.hasMore,
    onLoadMoreMarket: () => {
      if (searchInputActive) {
        if (!mpLoading) setSearchPageCount((page) => page + 1);
      } else marketplaceFeed.loadMore();
    },
    onRetryMarket: () => {
      if (searchInputActive) setSearchRetry((value) => value + 1);
      else marketplaceFeed.retry();
    },
    mpLoading,
    mpError,
    mpPayload,
    searchActive,
    searchInputActive,
    resultTab,
    setResultTab,
    aggregatedTabCounts,
    aggregatedProviderStatus,
    aggregatedAllFailed,
    installingMarketName,
    usingSkillInChatName,
    onUseSkillInChat,
    onFindSkills,
    findingSkills,
    marketCategoryId,
    setMarketCategoryId,
    mpCategories,
    mpCategoriesError,
    mpCategoriesLoading,
    marketBrowseProvider,
    setMarketBrowseProvider,
    registeredProviders,
    builtinTabStats,
    userTabStats,
    detailEnabled,
    detailPresentation,
    detailDirectoryId,
    detailManaged,
    detailFromCatalog,
    detailExternalUrl,
    filteredCatalog,
    builtinCategories,
    categoryFilteredCatalog,
    catalogDisplayRows,
    skillPresentation,
    marketplacePresentation: (row: MarketplacePackageItem) => resolveSkillPresentation(row, language),
    catalogDisabledCount,
    catalogStatusFilter,
    setCatalogStatusFilter,
    resolveSkillEnabled,
    inSettingsShell,
    recoveryReturnPath,
    onRecoveryDone: () => recoveryReturnPath && navigate(recoveryReturnPath),
    categoryLabel,
    onReloadClick,
    openSkillDetail,
    openMarketplaceDetail,
    onSkillToggle,
    onInstallSubmit,
    onFileInputChange,
    onModalDragOver,
    onModalDragLeave,
    onModalDrop,
    sourceLabel,
    runDelete,
    onMarketInstall,
    isSkillInstalledByName,
  };
}

export type SkillsPageVm = ReturnType<typeof useSkillsPage>;
