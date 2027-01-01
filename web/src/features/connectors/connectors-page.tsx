import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import useSWR from 'swr';

import { SlidingTabList } from '@/components/ui/sliding-tab-list';
import { Button } from '@/components/ui/button';
import { PageTabs } from '@/components/ui/page-tabs';
import { PopoverSelect } from '@/components/ui/popover-select';
import {
  CapabilityHeaderActions,
  CapabilityHeaderSearch,
  type CapabilityHeaderActionChange,
} from '@/features/capabilities/capability-header-actions';
import { ConnectorCard } from '@/features/connectors/components/connector-card';
import { CONNECTION_CARD_GRID_CLASS } from '@/features/connectors/components/connection-summary-card';
import { connectorIsInstalled, CONNECTOR_SKELETON_KEYS } from '@/features/connectors/components/connector-card-data';
import { ConnectorCardSkeleton } from '@/features/connectors/components/connector-card-skeletons';
import { InstalledConnectorRowSkeleton } from '@/features/connectors/components/installed-connector-row-skeleton';
import { ConnectorDetailDialog } from '@/features/connectors/components/connector-detail-dialog';
import { ConnectorsPageHeaderEnd } from '@/features/connectors/components/connectors-page-header-end';
import { CustomMcpServersSection } from '@/features/connectors/components/custom-mcp-servers-section';
import { InstalledConnectorDetailDialog } from '@/features/connectors/components/installed-connector-detail-dialog';
import { InstalledConnectorRow } from '@/features/connectors/components/installed-connector-row';
import { InstallConnectorDialog } from '@/features/connectors/components/install-connector-dialog';
import { buildInitialDraft, type InstallDraft } from '@/features/connectors/components/install-connector-draft';
import { useGatewayConfigSwr } from '@/features/gateway/gateway-config-swr';
import { messages } from '@/i18n/messages';
import { isCloudModeEnabled } from '@/lib/cloud-mode';
import { cn } from '@/lib/cn';
import { useInfiniteScroll } from '@/lib/use-infinite-scroll';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';
import { usePageHeaderStore } from '@/stores/page-header-store';

import { buildNewCustomServerRow } from './build-new-custom-server-row';
import {
  fetchConnectorCatalog,
  fetchConnectorInstances,
  fetchRecommendedStoreConnections,
  fetchStoreConnectorCatalog,
  fetchStoreConnectorInstallPlan,
  type ConnectorDefinition,
  type ConnectorInstance,
  type ConnectorSourceMeta,
  type RecommendedStoreConnection,
  type StoreConnectorCatalogItem,
} from './connectors-api';
import { CustomMcpServerDialog } from './custom-mcp-server-dialog';
import {
  fetchMcpConnectionChecks,
  type McpLastCheck,
  deleteMcpServer,
  normalizeMcpSettingsFromConfig,
  type McpServerRow,
} from './mcp/mcp-config-api';
import {
  CONNECTOR_BENEFIT_ORDER,
  connectorBenefitsFor,
  connectorFirstValue,
  type ConnectorBenefit,
} from './utils/connector-benefits';
import {
  customServerMatchesQuery,
  installedConnectorMatchesQuery,
} from './utils/connector-filters';

type TabId = 'connected' | 'discover';
type ConnectorSort = 'popular' | 'name' | 'newest';
type DiscoveryTask = 'all' | ConnectorBenefit;

type LoadState = {
  catalog: ConnectorDefinition[];
  registryCatalog: ConnectorDefinition[];
  instances: ConnectorInstance[];
  loading: boolean;
  error: string | null;
};

type CustomDialogState =
  | { mode: 'add'; row: McpServerRow }
  | { mode: 'edit'; row: McpServerRow }
  | null;

const MARKET_CATEGORY_ALIASES: Record<string, ConnectorDefinition['category']> = {
  logistics: 'data',
  commerce: 'data',
  analytics: 'data',
  industry: 'data',
  finance: 'data',
  projects: 'automation',
  productivity: 'automation',
  sales: 'automation',
  marketing: 'automation',
  hr: 'automation',
  dining: 'automation',
  travel: 'automation',
  activities: 'automation',
  design: 'docs',
  legal: 'docs',
};

function normalizeMarketCategory(raw: unknown): ConnectorDefinition['category'] {
  const value = String(raw ?? '');
  const mapped = MARKET_CATEGORY_ALIASES[value] ?? value;
  switch (mapped) {
    case 'code':
    case 'docs':
    case 'browser':
    case 'data':
    case 'automation':
    case 'custom':
      return mapped;
    default:
      return 'custom';
  }
}

function parseSourceMeta(value: unknown, fallbackProvider: ConnectorSourceMeta['provider']): ConnectorSourceMeta {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { provider: fallbackProvider };
  const record = value as Record<string, unknown>;
  const provider = ['official_mcp', 'community_mcp', 'composio', 'cli'].includes(String(record.provider ?? ''))
    ? record.provider as ConnectorSourceMeta['provider']
    : fallbackProvider;
  return {
    provider,
    ...(typeof record.label === 'string' && record.label.trim() ? { label: record.label.trim() } : {}),
    ...(typeof record.official === 'boolean' ? { official: record.official } : {}),
    ...(typeof record.upstreamUrl === 'string' && record.upstreamUrl.trim() ? { upstreamUrl: record.upstreamUrl.trim() } : {}),
  };
}

function connectorFromStoreItem(item: StoreConnectorCatalogItem, language: string): ConnectorDefinition | null {
  const manifest = item.connectorManifest;
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return null;
  const record = manifest as Record<string, unknown>;
  if (record.contractVersion !== 1 || record.id !== item.name) return null;
  const runtime = record.runtime;
  const auth = record.auth;
  if (!runtime || typeof runtime !== 'object' || Array.isArray(runtime)) return null;
  if (!auth || typeof auth !== 'object' || Array.isArray(auth)) return null;
  const runtimeRecord = runtime as Record<string, unknown>;
  const authRecord = auth as Record<string, unknown>;
  let connectorRuntime: ConnectorDefinition['runtime'];
  let fallbackProvider: ConnectorSourceMeta['provider'];
  if (runtimeRecord.type === 'mcp' && typeof runtimeRecord.serverId === 'string') {
    connectorRuntime = { type: 'mcp', serverId: runtimeRecord.serverId };
    fallbackProvider = runtimeRecord.localPackage ? 'community_mcp' : 'official_mcp';
  } else if (runtimeRecord.type === 'composio' && typeof runtimeRecord.toolkit === 'string' && runtimeRecord.role === 'toolkit') {
    connectorRuntime = { type: 'composio', toolkit: runtimeRecord.toolkit, role: 'toolkit' };
    fallbackProvider = 'composio';
  } else if (runtimeRecord.type === 'cli' && typeof runtimeRecord.adapterId === 'string'
    && typeof runtimeRecord.adapterVersion === 'string' && typeof runtimeRecord.binaryVersion === 'string') {
    connectorRuntime = { type: 'cli', adapterId: runtimeRecord.adapterId, adapterVersion: runtimeRecord.adapterVersion, binaryVersion: runtimeRecord.binaryVersion };
    fallbackProvider = 'cli';
  } else {
    return null;
  }
  const category = normalizeMarketCategory(record.category);
  const authDefinition: ConnectorDefinition['auth'] = connectorRuntime.type === 'cli'
    ? { mode: 'cli' }
    : authRecord.mode === 'oauth'
    ? {
        mode: 'oauth',
        ...(typeof authRecord.provider === 'string' ? { provider: authRecord.provider } : {}),
        ...(typeof authRecord.clientId === 'string' ? { clientId: authRecord.clientId } : {}),
      }
    : authRecord.mode === 'apiKey' ? { mode: 'apiKey' } : { mode: 'none' };
  const localization = item.localizations?.[language.startsWith('zh') ? 'zh-CN' : 'en'];
  const rawBenefits = item.benefits ?? (Array.isArray(record.benefits) ? record.benefits : undefined);
  const benefits = Array.isArray(rawBenefits)
    ? rawBenefits.filter((value): value is ConnectorBenefit => value === 'understand' || value === 'act' || value === 'reach')
    : undefined;
  return {
    id: item.name,
    version: item.latestVersion ?? 'store',
    displayName: localization?.displayName ?? (typeof record.displayName === 'string' ? record.displayName : item.name),
    description: localization?.description ?? (typeof record.description === 'string' ? record.description : item.description),
    category,
    kind: connectorRuntime.type,
    source: 'store',
    ...(item.branding?.iconUrl
      ? { branding: { logoUrl: item.branding.iconUrl, source: 'registry' as const } }
      : {}),
    capabilities: Array.isArray(record.capabilities)
      ? record.capabilities.filter((value): value is ConnectorDefinition['capabilities'][number] => typeof value === 'string')
      : [],
    ...(benefits?.length ? { benefits } : {}),
    tags: Array.isArray(record.tags) ? record.tags.filter((value): value is string => typeof value === 'string') : ['store'],
    auth: authDefinition,
    setup: record.setup && typeof record.setup === 'object' && !Array.isArray(record.setup)
      ? record.setup
      : {},
    runtime: connectorRuntime,
    sourceMeta: parseSourceMeta(item.sourceMeta ?? record.sourceMeta, fallbackProvider),
  };
}

function connectorFromRecommendedItem(
  item: RecommendedStoreConnection,
  language: string,
  definitionsById: Map<string, ConnectorDefinition>,
): { definition: ConnectorDefinition; hasFullDefinition: boolean } {
  const base = (item.catalogItem ? connectorFromStoreItem(item.catalogItem, language) : null)
    ?? definitionsById.get(item.name)
    ?? null;
  if (base) {
    return {
      hasFullDefinition: true,
      definition: {
        ...base,
        displayName: item.displayName || base.displayName,
        description: item.description || base.description,
        ...(item.iconUrl
          ? { branding: { logoUrl: item.iconUrl, source: 'registry' as const } }
          : {}),
      },
    };
  }
  return {
    hasFullDefinition: false,
    definition: {
      id: item.name,
      version: 'store',
      displayName: item.displayName,
      description: item.description,
      category: 'custom',
      kind: 'mcp',
      source: 'store',
      ...(item.iconUrl ? { branding: { logoUrl: item.iconUrl, source: 'registry' as const } } : {}),
      capabilities: [],
      auth: { mode: 'none' },
      setup: {},
      runtime: { type: 'mcp', serverId: item.name },
    },
  };
}

function safeReturnPath(value: string | null): string {
  return value?.startsWith('/') && !value.startsWith('//') ? value : '/user-model';
}

export function ConnectorsPage({ embedded = false, onHeaderActionChange }: { embedded?: boolean; onHeaderActionChange?: CapabilityHeaderActionChange }) {
  const language = useLocaleStore((state) => state.language);
  const m = messages(language);
  const cs = m.connectorsSettings;
  const mcp = m.mcpSettings;
  const token = useGatewayStore((state) => state.conversationId);
  const hasToken = Boolean(token);
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const understandingIntent = searchParams.get('understanding') === '1';
  const understandingReturnPath = safeReturnPath(searchParams.get('returnTo'));
  const recoveryIntent = Boolean(searchParams.get('returnTo')) && !understandingIntent;
  const requestedTab = searchParams.get('tab');
  const [tab, setTab] = useState<TabId>(
    !understandingIntent && requestedTab === 'connected' ? 'connected' : 'discover',
  );
  const [initialTabResolved, setInitialTabResolved] = useState(
    Boolean(understandingIntent || requestedTab === 'connected' || requestedTab === 'discover'),
  );
  const initialTabResolvedRef = useRef(initialTabResolved);
  const [state, setState] = useState<LoadState>({
    catalog: [],
    registryCatalog: [],
    instances: [],
    loading: true,
    error: null,
  });
  const [registryLoading, setRegistryLoading] = useState(false);
  const [registryLoadingMore, setRegistryLoadingMore] = useState(false);
  const [registryLoadMoreError, setRegistryLoadMoreError] = useState<string | null>(null);
  const [storePlanLoading, setStorePlanLoading] = useState(false);
  const [registryPage, setRegistryPage] = useState(1);
  const [registryHasMore, setRegistryHasMore] = useState(false);
  const [connectedSearchQuery, setConnectedSearchQuery] = useState('');
  const [discoverSearchQuery, setDiscoverSearchQuery] = useState(
    understandingIntent || recoveryIntent ? searchParams.get('connector') ?? '' : '',
  );
  const [connectorSort, setConnectorSort] = useState<ConnectorSort>('popular');
  const [selectedTask, setSelectedTask] = useState<DiscoveryTask>(understandingIntent ? 'understand' : 'all');
  const activeTask: DiscoveryTask = understandingIntent ? 'understand' : selectedTask;
  const showRecommendations = hasToken && initialTabResolved && tab === 'discover'
    && !discoverSearchQuery.trim() && activeTask === 'all';
  const { data: recommendations } = useSWR(
    showRecommendations ? ['recommended-store-connections', language] : null,
    () => fetchRecommendedStoreConnections(language),
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );
  const requestRef = useRef<AbortController | null>(null);
  const registryLoadingRef = useRef(false);
  const [installDraft, setInstallDraft] = useState<InstallDraft | null>(null);
  const [detailConnector, setDetailConnector] = useState<ConnectorDefinition | null>(null);
  const [detailInstanceId, setDetailInstanceId] = useState<string | null>(null);
  const [detailInstanceSnapshot, setDetailInstanceSnapshot] = useState<ConnectorInstance | null>(null);
  const [highlightedInstanceId, setHighlightedInstanceId] = useState<string | null>(null);
  const [customDialog, setCustomDialog] = useState<CustomDialogState>(null);

  const { data: configData, mutate: mutateConfig } = useGatewayConfigSwr(hasToken);
  const config = configData?.payload?.config;
  const mcpSettings = useMemo(
    () => (config !== undefined ? normalizeMcpSettingsFromConfig(config) : null),
    [config],
  );
  const customServers = mcpSettings?.servers ?? [];
  const installedCount = state.instances.length + customServers.length;

  const [lastChecks, setLastChecks] = useState<Record<string, McpLastCheck>>({});
  useEffect(() => {
    setLastChecks({});
    if (!hasToken || !config) return;
    const controller = new AbortController();
    void fetchMcpConnectionChecks(controller.signal).then(checks => { if (!controller.signal.aborted) setLastChecks(checks); }).catch(() => {});
    return () => controller.abort();
  }, [hasToken, config]);

  const load = useCallback(async () => {
    if (!token) {
      setState({ catalog: [], registryCatalog: [], instances: [], loading: false, error: null });
      return;
    }
    setState((previous) => ({ ...previous, loading: true, error: null }));
    try {
      const [catalog, instances] = await Promise.all([
        fetchConnectorCatalog(),
        fetchConnectorInstances(),
      ]);
      setState((previous) => ({
        catalog,
        registryCatalog: previous.registryCatalog,
        instances,
        loading: false,
        error: null,
      }));
    } catch (error) {
      setState({
        catalog: [],
        registryCatalog: [],
        instances: [],
        loading: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (initialTabResolvedRef.current || state.loading || (hasToken && !mcpSettings)) return;
    setTab(understandingIntent ? 'discover' : installedCount > 0 ? 'connected' : 'discover');
    initialTabResolvedRef.current = true;
    setInitialTabResolved(true);
  }, [hasToken, installedCount, mcpSettings, understandingIntent, state.loading]);

  const selectTab = useCallback((nextTab: TabId) => {
    initialTabResolvedRef.current = true;
    setInitialTabResolved(true);
    setTab(nextTab);
  }, []);

  const searchRegistry = useCallback(async (page = 1) => {
    if (!hasToken) return;
    requestRef.current?.abort();
    const request = new AbortController();
    requestRef.current = request;
    registryLoadingRef.current = true;
    const isLoadMore = page > 1;
    const query = discoverSearchQuery.trim();
    if (isLoadMore) {
      setRegistryLoadingMore(true);
      setRegistryLoadMoreError(null);
    } else {
      setRegistryLoading(true);
      setRegistryLoadingMore(false);
      setRegistryLoadMoreError(null);
      setState(previous => ({ ...previous, error: null, registryCatalog: [] }));
      setRegistryPage(1);
      setRegistryHasMore(false);
    }
    try {
      const results = await fetchStoreConnectorCatalog({
        q: query,
        page,
        pageSize: 24,
        benefit: activeTask === 'all' ? undefined : activeTask,
        sort: connectorSort === 'newest' ? 'newest' : 'downloads',
        signal: request.signal,
      }).then(catalog => ({
        connectors: catalog.items.flatMap(item => connectorFromStoreItem(item, language) ?? []),
        rawCount: catalog.items.length,
        meta: catalog.meta,
      }));
      if (request.signal.aborted) return;
      setRegistryPage(results.meta.page);
      setRegistryHasMore(results.rawCount > 0 && results.meta.page < results.meta.totalPages);
      setState(previous => {
        const connectors = isLoadMore ? [...previous.registryCatalog, ...results.connectors] : results.connectors;
        return { ...previous, registryCatalog: [...new Map(connectors.map(connector => [connector.id, connector])).values()] };
      });
    } catch (error) {
      if (!request.signal.aborted) {
        const message = error instanceof Error ? error.message : String(error);
        if (isLoadMore) {
          setRegistryLoadMoreError(message);
        } else {
          setState(previous => ({ ...previous, error: message }));
        }
      }
    } finally {
      if (!request.signal.aborted) {
        registryLoadingRef.current = false;
        setRegistryLoading(false);
        setRegistryLoadingMore(false);
      }
    }
  }, [activeTask, connectorSort, discoverSearchQuery, hasToken, language]);

  useEffect(() => {
    if (!initialTabResolved || tab !== 'discover' || !hasToken) {
      setRegistryLoading(false);
      setRegistryLoadingMore(false);
      return;
    }
    setRegistryLoading(true);
    setRegistryLoadingMore(false);
    setRegistryLoadMoreError(null);
    setRegistryHasMore(false);
    setState(previous => ({ ...previous, registryCatalog: [] }));
    const timeout = window.setTimeout(() => void searchRegistry(1), discoverSearchQuery.trim() ? 350 : 0);
    return () => {
      window.clearTimeout(timeout);
      requestRef.current?.abort();
      registryLoadingRef.current = false;
    };
  }, [discoverSearchQuery, hasToken, initialTabResolved, searchRegistry, tab]);

  const installedIds = useMemo(
    () => new Set(state.instances.map((instance) => instance.connectorId)),
    [state.instances],
  );
  const connectorDefinitionsById = useMemo(() => new Map(
    [...state.catalog, ...state.registryCatalog].map((connector) => [connector.id, connector]),
  ), [state.catalog, state.registryCatalog]);

  const openStoreInstall = useCallback(async (packageName: string) => {
    setStorePlanLoading(true);
    setState((previous) => ({ ...previous, error: null }));
    try {
      const plan = await fetchStoreConnectorInstallPlan(packageName);
      setInstallDraft(buildInitialDraft(plan.definition, {
        packageName: plan.packageName,
        version: plan.version,
        reviewHash: plan.reviewHash,
        permissions: plan.permissions,
      }));
    } catch (error) {
      setState((previous) => ({ ...previous, error: error instanceof Error ? error.message : String(error) }));
    } finally {
      setStorePlanLoading(false);
    }
  }, []);

  useEffect(() => {
    if (state.loading) return;
    const connectorId = searchParams.get('connector');
    const requestedInstanceId = searchParams.get('instance');
    if (!connectorId && !requestedInstanceId) return;

    const instance = state.instances.find((candidate) => (
      requestedInstanceId
        ? candidate.instanceId === requestedInstanceId
        : candidate.connectorId === connectorId
    ));
    if (instance) {
      initialTabResolvedRef.current = true;
      setInitialTabResolved(true);
      setConnectedSearchQuery('');
      setDetailInstanceId(instance.instanceId);
      setDetailInstanceSnapshot(instance);
      setTab('connected');
    } else if (connectorId) {
      const definition = connectorDefinitionsById.get(connectorId);
      if (!definition) {
        initialTabResolvedRef.current = true;
        setInitialTabResolved(true);
        setTab('discover');
        const nextParams = new URLSearchParams(searchParams);
        nextParams.delete('connector');
        nextParams.delete('instance');
        nextParams.set('tab', 'discover');
        setSearchParams(nextParams, { replace: true });
        void openStoreInstall(connectorId);
        return;
      }
      initialTabResolvedRef.current = true;
      setInitialTabResolved(true);
      setDiscoverSearchQuery('');
      setDetailConnector(definition);
      setTab('discover');
    }

    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete('connector');
    nextParams.delete('instance');
    nextParams.set('tab', instance ? 'connected' : 'discover');
    setSearchParams(nextParams, { replace: true });
  }, [connectorDefinitionsById, openStoreInstall, searchParams, setSearchParams, state.instances, state.loading]);

  useEffect(() => {
    const packageName = searchParams.get('storeConnector');
    if (!hasToken || !packageName) return;
    const next = new URLSearchParams(searchParams);
    next.delete('storeConnector');
    setSearchParams(next, { replace: true });
    void openStoreInstall(packageName);
  }, [hasToken, searchParams, setSearchParams, openStoreInstall]);

  const managedServerIds = useMemo(
    () => new Set(state.instances.flatMap((instance) => instance.materialized.type === 'mcp' ? [instance.materialized.serverId] : [])),
    [state.instances],
  );

  const removeCustomServer = useCallback(async (row: McpServerRow) => {
    const result = await deleteMcpServer(row);
    await mutateConfig();
    await load();
    if (result.reloadRequired) setState(previous => ({ ...previous, error: mcp.setupReloadRequired }));
  }, [load, mutateConfig, mcp.setupReloadRequired]);

  const openAddCustomServer = useCallback(() => {
    setCustomDialog({ mode: 'add', row: buildNewCustomServerRow(customServers, managedServerIds) });
  }, [customServers, managedServerIds]);


  const openLocalConnector = useCallback((definition: ConnectorDefinition) => {
    const instance = state.instances.find(row => row.connectorId === definition.id);
    if (instance) {
      setDetailInstanceId(instance.instanceId);
      setDetailInstanceSnapshot(instance);
      selectTab('connected');
      return;
    }
    setInstallDraft(buildInitialDraft(definition));
  }, [selectTab, state.instances]);

  const handleInstallConnector = useCallback((selected: ConnectorDefinition) => {
    if (selected.source === 'store') {
      void openStoreInstall(selected.id);
      return;
    }
    setInstallDraft(buildInitialDraft(selected));
  }, [openStoreInstall]);

  const handleManageConnector = useCallback((selected: ConnectorDefinition) => {
    const instance = state.instances.find(row => row.connectorId === selected.id);
    if (instance) {
      setDetailInstanceId(instance.instanceId);
      setDetailInstanceSnapshot(instance);
      selectTab('connected');
      return;
    }
    handleInstallConnector(selected);
  }, [handleInstallConnector, selectTab, state.instances]);

  const setPageHeader = usePageHeaderStore((state) => state.setPageHeader);
  const clearPageHeader = usePageHeaderStore((state) => state.clearPageHeader);
  const headerContribution = useMemo(() => ({
    searchLabel: tab === 'connected' ? cs.connectedSearchPlaceholder : cs.discoverSearchPlaceholder,
    search: (
      <CapabilityHeaderSearch
        value={tab === 'connected' ? connectedSearchQuery : discoverSearchQuery}
        onChange={tab === 'connected' ? setConnectedSearchQuery : setDiscoverSearchQuery}
        placeholder={tab === 'connected' ? cs.connectedSearchPlaceholder : cs.discoverSearchPlaceholder}
      />
    ),
    secondary: (
      <ConnectorsPageHeaderEnd
        onRefresh={tab === 'connected' && hasToken ? load : undefined}
        refreshing={state.loading}
        refreshLabel={cs.refreshConnections}
        onBrowseCatalog={() => { selectTab('discover'); }}
        onAddCustomServer={openAddCustomServer}
        localConnections={(isCloudModeEnabled()
          ? state.catalog.filter(definition => definition.id !== 'local-files' && definition.id !== 'filesystem')
          : state.catalog
        ).map(definition => ({
          id: definition.id,
          label: definition.id === 'local-files' ? cs.addLocalFiles : definition.id === 'filesystem' ? cs.addFilesystem : definition.displayName,
          onSelect: () => openLocalConnector(definition),
        }))}
        addLabel={cs.addConnection}
        browseLabel={cs.addFromCatalog}
        customLabel={cs.addCustomServerAdvanced}
        serviceLabel={language.startsWith('zh') ? '应用连接服务' : 'Connection service'}
        moreActionsLabel={m.capabilitiesHub.moreActions}
      />
    ),
  }), [connectedSearchQuery, cs, discoverSearchQuery, hasToken, language, load, m.capabilitiesHub.moreActions, openAddCustomServer, openLocalConnector, selectTab, state.catalog, state.loading, tab]);

  useLayoutEffect(() => {
    if (embedded) {
      onHeaderActionChange?.(headerContribution);
      return () => onHeaderActionChange?.(null);
    }
    setPageHeader({
      startExtra: null,
      main: (
        <div className="min-w-0">
          <h1 className="truncate text-base font-semibold tracking-tight text-fg">{cs.title}</h1>
        </div>
      ),
      end: <CapabilityHeaderActions contribution={headerContribution} />,
    });
    return () => clearPageHeader();
  }, [clearPageHeader, cs.title, embedded, headerContribution, onHeaderActionChange, setPageHeader]);

  const connectedValue = useMemo(() => state.instances.map((instance) => ({
    instance,
    value: connectorFirstValue(instance, connectorDefinitionsById.get(instance.connectorId)),
  })), [connectorDefinitionsById, state.instances]);
  const instanceValueById = useMemo(
    () => new Map(connectedValue.map(({ instance, value }) => [instance.instanceId, value])),
    [connectedValue],
  );
  const visibleInstances = useMemo(() => state.instances
    .filter((instance) => installedConnectorMatchesQuery(instance, connectedSearchQuery))
    .sort((left, right) => {
      const priority = { needs_setup: 0, checking: 1, ready: 2 } as const;
      const leftState = instanceValueById.get(left.instanceId)?.state ?? 'checking';
      const rightState = instanceValueById.get(right.instanceId)?.state ?? 'checking';
      return priority[leftState] - priority[rightState] || left.displayName.localeCompare(right.displayName);
    }), [connectedSearchQuery, instanceValueById, state.instances]);
  const attentionInstances = useMemo(() => visibleInstances.filter((instance) => (
    instanceValueById.get(instance.instanceId)?.state === 'needs_setup'
  )), [instanceValueById, visibleInstances]);
  const availableInstances = useMemo(() => visibleInstances.filter((instance) => (
    instanceValueById.get(instance.instanceId)?.state !== 'needs_setup'
  )), [instanceValueById, visibleInstances]);
  const visibleCustomServers = useMemo(
    () => customServers.filter((row) => customServerMatchesQuery(row, connectedSearchQuery)),
    [connectedSearchQuery, customServers],
  );
  const visibleInstalledCount = visibleInstances.length + visibleCustomServers.length;

  const featured = showRecommendations ? recommendations : undefined;
  const featuredCards = useMemo(
    () => (featured ?? [])
      .filter(item => item.type === 'connector')
      .map(item => connectorFromRecommendedItem(item, language, connectorDefinitionsById)),
    [connectorDefinitionsById, featured, language],
  );
  const featuredConnectors = useMemo(
    () => new Set(featuredCards.map(({ definition }) => definition.id)),
    [featuredCards],
  );
  const discoveryCatalog = useMemo(() => {
    const filtered = state.registryCatalog.filter(connector => (
      !featuredConnectors.has(connector.id)
      && (activeTask === 'all' || connectorBenefitsFor(connector).includes(activeTask))
    ));
    if (connectorSort === 'name') {
      filtered.sort((left, right) => left.displayName.localeCompare(right.displayName, language));
    }
    return filtered;
  }, [activeTask, connectorSort, featuredConnectors, language, state.registryCatalog]);
  const availableTasks = CONNECTOR_BENEFIT_ORDER;
  const registryCanLoadMore = tab === 'discover' && registryHasMore;
  const loadMoreRegistry = useCallback(() => {
    if (!registryCanLoadMore || registryLoadingRef.current) return;
    registryLoadingRef.current = true;
    void searchRegistry(registryPage + 1);
  }, [registryCanLoadMore, registryPage, searchRegistry]);

  const { sentinelRef: loadMoreSentinelRef, supported: infiniteScrollSupported } = useInfiniteScroll({
    enabled: registryCanLoadMore && !registryLoading && !registryLoadingMore && !registryLoadMoreError,
    onLoadMore: loadMoreRegistry,
    resetKey: registryPage,
  });
  const detailInstance = useMemo(() => (
    state.instances.find((instance) => instance.instanceId === detailInstanceId) ?? detailInstanceSnapshot
  ), [detailInstanceId, detailInstanceSnapshot, state.instances]);
  const tabItems = [
    { id: 'connected' as const, label: cs.tabConnected, count: installedCount },
    { id: 'discover' as const, label: cs.tabDiscover },
  ];

  return (
    <div className={cn('flex min-h-0 min-w-0 flex-1 flex-col', !embedded && 'bg-surface-base')}>
      <div className={cn(
        'mx-auto flex w-full max-w-7xl flex-col gap-6 px-4 sm:px-6 lg:px-8',
        embedded ? 'pb-7 pt-3 lg:pb-9 lg:pt-4' : 'py-7 lg:py-9',
      )}>
        {!hasToken ? (
          <p className="rounded-xl bg-surface-panel px-4 py-3 text-sm text-fg-muted">{cs.tokenHint}</p>
        ) : null}

        {understandingIntent ? (
          <div className="flex flex-col gap-3 rounded-xl border border-accent/25 bg-accent-soft px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="text-sm font-semibold text-fg">{cs.understandingSetupTitle}</p>
              <p className="mt-1 text-xs leading-5 text-fg-muted">{cs.understandingSetupHint}</p>
            </div>
            <Button
              type="button"
              variant="secondary"
              className="shrink-0"
              onClick={() => navigate(understandingReturnPath)}
            >
              {cs.understandingSetupDone}
            </Button>
          </div>
        ) : null}
        {recoveryIntent ? (
          <div className="flex flex-col gap-3 rounded-xl border border-accent/25 bg-accent-soft px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="text-sm font-semibold text-fg">{cs.recoverySetupTitle}</p>
              <p className="mt-1 text-xs leading-5 text-fg-muted">{cs.recoverySetupHint}</p>
            </div>
            <Button type="button" variant="secondary" className="min-h-11 shrink-0" onClick={() => navigate(understandingReturnPath)}>
              {cs.recoverySetupDone}
            </Button>
          </div>
        ) : null}

        <section className="flex flex-col gap-4">
          <div>
            <PageTabs
              items={tabItems}
              activeTab={tab}
              onChange={selectTab}
              ariaLabel={cs.navAria}
              tabIdPrefix="connectors-tab"
              panelIdPrefix="connectors-panel"
              className="flex-wrap"
            />
          </div>

          {state.error ? <p className="rounded-xl bg-red-500/10 px-3 py-2 text-sm text-red-600">{state.error}</p> : null}

          {tab === 'connected' && hasToken ? (
            <div className="flex flex-col gap-6">
              {state.loading ? (
                <div className={CONNECTION_CARD_GRID_CLASS} aria-busy="true" aria-label={cs.loading}>
                  {CONNECTOR_SKELETON_KEYS.slice(0, 3).map((key) => <InstalledConnectorRowSkeleton key={key} />)}
                </div>
              ) : installedCount === 0 ? (
                <div className="py-14 text-center">
                  <p className="text-sm text-fg-muted">{cs.connectionsEmpty}</p>
                  <Button type="button" variant="primary" className="mt-4" onClick={() => selectTab('discover')}>{cs.addFromCatalog}</Button>
                </div>
              ) : visibleInstalledCount === 0 ? (
                <div className="py-14 text-center text-sm text-fg-muted">{cs.connectionsSearchEmpty}</div>
              ) : (
                <div className="space-y-6">
                  {attentionInstances.length ? (
                    <section>
                      <div className="mb-2 flex items-center gap-2">
                        <h2 className="text-sm font-semibold text-fg">{cs.needsAttentionTitle}</h2>
                        <span className="text-xs tabular-nums text-amber-700 dark:text-amber-300">{attentionInstances.length}</span>
                      </div>
                      <div className={CONNECTION_CARD_GRID_CLASS}>
                        {attentionInstances.map((instance) => (
                          <InstalledConnectorRow
                            key={instance.instanceId}
                            instance={instance}
                            definition={connectorDefinitionsById.get(instance.connectorId)}
                            highlighted={instance.instanceId === highlightedInstanceId}
                            onOpenDetails={(selected) => {
                              setHighlightedInstanceId(null);
                              setDetailInstanceId(selected.instanceId);
                              setDetailInstanceSnapshot(selected);
                            }}
                            t={cs}
                          />
                        ))}
                      </div>
                    </section>
                  ) : null}

                  {availableInstances.length ? (
                    <section>
                      <div className={CONNECTION_CARD_GRID_CLASS}>
                        {availableInstances.map((instance) => (
                          <InstalledConnectorRow
                            key={instance.instanceId}
                            instance={instance}
                            definition={connectorDefinitionsById.get(instance.connectorId)}
                            highlighted={instance.instanceId === highlightedInstanceId}
                            onOpenDetails={(selected) => {
                              setHighlightedInstanceId(null);
                              setDetailInstanceId(selected.instanceId);
                              setDetailInstanceSnapshot(selected);
                            }}
                            t={cs}
                          />
                        ))}
                      </div>
                    </section>
                  ) : null}
                  {visibleCustomServers.length || !connectedSearchQuery.trim() ? (
                    <CustomMcpServersSection
                      servers={visibleCustomServers}
                      lastChecks={lastChecks}
                      t={mcp}
                      cs={cs}
                      onAdd={openAddCustomServer}
                      onEdit={row => setCustomDialog({ mode: 'edit', row: structuredClone(row) })}
                      onRemove={removeCustomServer}
                    />
                  ) : null}
                </div>
              )}
            </div>
          ) : null}

          {tab === 'discover' && hasToken ? (
            <div className="flex flex-col gap-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                {!understandingIntent ? <SlidingTabList className="flex min-w-0 flex-1 basis-80 flex-wrap gap-2" role="group" aria-label={cs.taskFilterAria} indicatorClassName="rounded-lg bg-surface-active">
                  {(['all', ...availableTasks] as DiscoveryTask[]).map((task) => (
                    <button
                      key={task}
                      type="button"
                      className={cn(
                        'rounded-full border px-3 py-1.5 text-xs font-medium transition-colors',
                        selectedTask === task
                          ? 'border-accent/40 bg-accent-soft text-accent-fg'
                          : 'border-edge bg-surface-panel text-fg-muted hover:bg-surface-hover hover:text-fg',
                      )}
                      aria-pressed={selectedTask === task}
                      onClick={() => setSelectedTask(task)}
                    >
                      {task === 'all' ? cs.taskAll : cs.connectorBenefitHeadings[task]}
                    </button>
                  ))}
                </SlidingTabList> : null}

                <div className="ml-auto flex w-full justify-end sm:w-auto">
                  <div className="min-w-0 sm:w-44">
                    <PopoverSelect
                      value={connectorSort}
                      options={[
                        { value: 'popular', label: cs.sortPopular },
                        { value: 'name', label: cs.sortName },
                        { value: 'newest', label: cs.sortNewest },
                      ]}
                      placeholder={cs.sortPopular}
                      allowEmpty={false}
                      ariaLabel={cs.sortAria}
                      triggerClassName="h-9 bg-surface-panel text-xs"
                      onChange={(value) => setConnectorSort(
                        value === 'newest' ? 'newest' : value === 'name' ? 'name' : 'popular',
                      )}
                    />
                  </div>
                </div>
              </div>

              {featuredCards.length > 0 ? (
                <section className="space-y-3">
                  <h2 className="text-sm font-semibold text-fg">{cs.recommendedServices}</h2>
                  <div className={CONNECTION_CARD_GRID_CLASS}>
                    {featuredCards.map(({ definition, hasFullDefinition }) => (
                      <ConnectorCard
                        key={definition.id}
                        connector={definition}
                        installed={installedIds.has(definition.id) || connectorIsInstalled(definition, state.instances)}
                        busy={storePlanLoading}
                        showSource={hasFullDefinition}
                        onInstall={handleInstallConnector}
                        onManage={handleManageConnector}
                        onOpenDetails={setDetailConnector}
                        t={cs}
                      />
                    ))}
                  </div>
                </section>
              ) : null}

              {(state.loading || registryLoading) && discoveryCatalog.length === 0 ? (
                <section className="space-y-3">
                  {featuredCards.length > 0 ? (
                    <h2 className="text-sm font-semibold text-fg">{cs.allServices}</h2>
                  ) : null}
                  <div className={CONNECTION_CARD_GRID_CLASS} aria-busy="true" aria-label={cs.loading}>
                    {CONNECTOR_SKELETON_KEYS.map((key) => <ConnectorCardSkeleton key={key} />)}
                  </div>
                </section>
              ) : discoveryCatalog.length === 0 ? (
                featuredCards.length === 0 ? (
                  <div className="py-14 text-center text-sm text-fg-muted">{cs.discoverEmpty}</div>
                ) : null
              ) : (
                <section className="space-y-3">
                  {featuredCards.length > 0 ? (
                    <h2 className="text-sm font-semibold text-fg">{cs.allServices}</h2>
                  ) : null}
                  <div className={CONNECTION_CARD_GRID_CLASS}>
                    {discoveryCatalog.map((connector) => (
                      <ConnectorCard
                        key={connector.id}
                        connector={connector}
                        installed={installedIds.has(connector.id) || connectorIsInstalled(connector, state.instances)}
                        busy={storePlanLoading}
                        onInstall={handleInstallConnector}
                        onManage={handleManageConnector}
                        onOpenDetails={setDetailConnector}
                        t={cs}
                      />
                    ))}
                  </div>
                </section>
              )}
              {registryCanLoadMore ? (
                <>
                  <div ref={loadMoreSentinelRef} className="h-1" aria-hidden />
                  {registryLoadingMore ? (
                    <div className={CONNECTION_CARD_GRID_CLASS} aria-busy="true" aria-label={cs.loading}>
                      {CONNECTOR_SKELETON_KEYS.slice(0, 3).map((key) => <ConnectorCardSkeleton key={key} />)}
                    </div>
                  ) : registryLoadMoreError ? (
                    <div className="flex flex-col items-center gap-2 text-center" role="alert">
                      <p className="text-sm text-fg-muted">{registryLoadMoreError}</p>
                      <Button type="button" variant="secondary" disabled={storePlanLoading} onClick={loadMoreRegistry}>
                        {cs.loadMore}
                      </Button>
                    </div>
                  ) : !infiniteScrollSupported ? (
                    <div className="flex justify-center">
                      <Button type="button" variant="secondary" disabled={registryLoading || storePlanLoading} onClick={loadMoreRegistry}>
                        {cs.loadMore}
                      </Button>
                    </div>
                  ) : null}
                </>
              ) : null}
            </div>
          ) : null}
        </section>

        {installDraft ? (
          <InstallConnectorDialog
            draft={installDraft}
            onChange={setInstallDraft}
            onClose={() => setInstallDraft(null)}
            t={cs}
            onInstalled={async (instance) => {
              await load();
              await mutateConfig();
              setHighlightedInstanceId(instance.instanceId);
              selectTab('connected');
            }}
          />
        ) : null}

        {detailConnector ? (
          <ConnectorDetailDialog
            connector={detailConnector}
            installed={installedIds.has(detailConnector.id) || connectorIsInstalled(detailConnector, state.instances)}
            onClose={() => setDetailConnector(null)}
            onInstall={(selected) => {
              setDetailConnector(null);
              if (selected.source === 'store') {
                void openStoreInstall(selected.id);
                return;
              }
              setInstallDraft(buildInitialDraft(selected));
            }}
            t={cs}
          />
        ) : null}

        {detailInstance ? (
          <InstalledConnectorDetailDialog
            instance={detailInstance}
            definition={connectorDefinitionsById.get(detailInstance.connectorId)}
            onClose={() => {
              setDetailInstanceId(null);
              setDetailInstanceSnapshot(null);
            }}
            onChanged={load}
            t={cs}
            mcp={mcp}
          />
        ) : null}

        {customDialog ? (
          <CustomMcpServerDialog
            key={`${customDialog.mode}-${customDialog.row.clientKey}`}
            open
            mode={customDialog.mode}
            initialRow={customDialog.row}
            lastCheck={customDialog.mode === 'edit' ? lastChecks[customDialog.row.id] : undefined}
            existingCustomServers={customServers}
            config={config}
            managedServerIds={managedServerIds}
            t={mcp}
            cs={cs}
            onClose={() => setCustomDialog(null)}
            onSaved={async () => {
              await mutateConfig();
              await load();
              selectTab('connected');
            }}
          />
        ) : null}


      </div>
    </div>
  );
}
