import { gatewaySession } from '../service/gatewaySession';
import { appSettings } from '../service/settings';

export interface StoreAgentPlaybook {
  name: string;
  title: string;
  summary: string;
}

export interface StoreAgentRoutine {
  id: string;
  name: string;
  scheduleSummary: string;
}

export interface StoreAgentDependencyStatus {
  kind: string;
  name: string;
  displayName: string;
  required: boolean;
  reason: string;
  status: string;
}

export interface StoreAgentCategory {
  id: string;
  label: string;
}

export interface StoreAgentCatalogItem {
  id: string;
  name: string;
  title: string;
  description: string;
  categoryId: string;
  iconUrl: string;
  emoji: string;
  version: string;
  downloads: number;
  author: string;
  verified: boolean;
  installed: boolean;
  installedAgentId: string;
  oneJob: string;
  antiJobs: string[];
  playbooks: StoreAgentPlaybook[];
  routines: StoreAgentRoutine[];
}

export interface StoreAgentCatalogPage {
  items: StoreAgentCatalogItem[];
  categories: StoreAgentCategory[];
  page: number;
  totalPages: number;
}

export interface StoreAgentDetail {
  item: StoreAgentCatalogItem;
  dependencyStatus: StoreAgentDependencyStatus[];
}

export interface StoreAgentInstallResult {
  agentId: string;
  alreadyInstalled: boolean;
}

interface RawLocalizationEntry {
  displayName?: string;
  description?: string;
}

interface RawPlaybook {
  name?: string;
  title?: string;
  summary?: string;
}

interface RawRoutine {
  id?: string;
  name?: string;
  scheduleSummary?: string;
}

interface RawAgentMeta {
  emoji?: string;
  oneJob?: string;
  antiJobs?: string[];
  playbooks?: RawPlaybook[];
  routines?: RawRoutine[];
}

interface RawBranding {
  iconUrl?: string;
}

interface RawAuthor {
  username?: string;
}

interface RawLatestVersionObject {
  version?: string;
}

interface RawDependency {
  kind?: string;
  name?: string;
  displayName?: string;
  required?: boolean;
  reason?: string;
  status?: string;
}

interface RawStoreAgent {
  id?: string;
  name?: string;
  description?: string;
  localizations?: Record<string, RawLocalizationEntry>;
  downloads?: number;
  author?: RawAuthor;
  latestVersion?: string | RawLatestVersionObject;
  category?: string;
  categories?: string[];
  branding?: RawBranding;
  agentMeta?: RawAgentMeta;
  verified?: boolean;
  installed?: boolean;
  installedAgentId?: string;
  installedVersion?: string;
  dependencyStatus?: RawDependency[];
}

interface RawCatalogMeta {
  page?: number;
  totalPages?: number;
}

interface RawCatalogPayload {
  items?: RawStoreAgent[];
  categories?: StoreAgentCategory[];
  meta?: RawCatalogMeta;
}

interface RawErrorPayload {
  message?: string;
}

interface RawCatalogEnvelope {
  ok?: boolean;
  payload?: RawCatalogPayload;
  error?: RawErrorPayload;
}

interface RawDetailPayload {
  agent?: RawStoreAgent;
}

interface RawDetailEnvelope {
  ok?: boolean;
  payload?: RawDetailPayload;
  error?: RawErrorPayload;
}

interface RawInstallAgent {
  id?: string;
}

interface RawInstallPayload {
  agent?: RawInstallAgent;
  alreadyInstalled?: boolean;
}

interface RawInstallEnvelope {
  ok?: boolean;
  payload?: RawInstallPayload;
  error?: RawErrorPayload;
}

interface InstallRequestBody {
  packageName: string;
  locale: string;
  includeRoutines: boolean;
}

function parseStoreAgent(raw: RawStoreAgent, isZh: boolean): StoreAgentCatalogItem {
  const slug = (raw.name ?? '').trim();
  const preferredKeys: string[] = isZh ? ['zh-CN', 'zh', 'en'] : ['en', 'zh-CN', 'zh'];
  let title = '';
  let desc = '';
  if (raw.localizations) {
    for (const key of preferredKeys) {
      const entry = raw.localizations[key];
      if (!entry) continue;
      if (!title && entry.displayName && entry.displayName.trim().length > 0) {
        title = entry.displayName.trim();
      }
      if (!desc && entry.description && entry.description.trim().length > 0) {
        desc = entry.description.trim();
      }
    }
  }
  const directCat = (raw.category ?? '').trim();
  const firstCat = raw.categories && raw.categories.length > 0 ? (raw.categories[0] ?? '').trim() : '';
  const meta = raw.agentMeta;
  const playbooks: StoreAgentPlaybook[] = [];
  for (const pb of meta?.playbooks ?? []) {
    const pbName = (pb.name ?? '').trim();
    if (!pbName) continue;
    playbooks.push({
      name: pbName,
      title: (pb.title ?? '').trim() || pbName,
      summary: (pb.summary ?? '').trim(),
    });
  }
  const routines: StoreAgentRoutine[] = [];
  for (const rt of meta?.routines ?? []) {
    const rtId = (rt.id ?? '').trim();
    const rtName = (rt.name ?? '').trim();
    if (!rtId && !rtName) continue;
    routines.push({
      id: rtId || rtName,
      name: rtName || rtId,
      scheduleSummary: (rt.scheduleSummary ?? '').trim(),
    });
  }
  const antiJobs: string[] = [];
  for (const entry of meta?.antiJobs ?? []) {
    const trimmed = entry.trim();
    if (trimmed.length > 0) antiJobs.push(trimmed);
  }
  let version = '';
  if (typeof raw.latestVersion === 'string') {
    version = raw.latestVersion.trim();
  } else if (raw.latestVersion && typeof raw.latestVersion === 'object') {
    version = (raw.latestVersion.version ?? '').trim();
  }
  if (!version) version = (raw.installedVersion ?? '').trim();

  return {
    id: (raw.id ?? '').trim() || slug,
    name: slug,
    title: title || slug,
    description: desc || (raw.description ?? '').trim(),
    categoryId: directCat || firstCat,
    iconUrl: (raw.branding?.iconUrl ?? '').trim(),
    emoji: (meta?.emoji ?? '').trim(),
    version,
    downloads: typeof raw.downloads === 'number' ? raw.downloads : 0,
    author: (raw.author?.username ?? '').trim(),
    verified: raw.verified === true,
    installed: raw.installed === true,
    installedAgentId: (raw.installedAgentId ?? '').trim(),
    oneJob: (meta?.oneJob ?? '').trim(),
    antiJobs,
    playbooks,
    routines,
  };
}

export function mergeAgentStorePage(
  current: StoreAgentCatalogPage | undefined,
  incoming: StoreAgentCatalogPage,
  page: number,
): StoreAgentCatalogPage {
  const seen: Set<string> = new Set<string>();
  const items: StoreAgentCatalogItem[] = [];
  if (page > 1 && current) {
    for (const item of current.items) {
      if (!seen.has(item.name)) {
        seen.add(item.name);
        items.push(item);
      }
    }
  }
  for (const item of incoming.items) {
    if (!seen.has(item.name)) {
      seen.add(item.name);
      items.push(item);
    }
  }
  const categories: StoreAgentCategory[] = incoming.categories.length > 0
    ? incoming.categories
    : (current ? current.categories : []);
  return {
    items,
    categories,
    page,
    totalPages: Math.max(1, incoming.totalPages),
  };
}

export function hasMoreAgentStorePages(incoming: StoreAgentCatalogPage, page: number): boolean {
  return incoming.items.length > 0 && page < incoming.totalPages;
}

export function markAgentStoreItemInstalled(
  page: StoreAgentCatalogPage | undefined,
  packageName: string,
  agentId: string,
): StoreAgentCatalogPage | undefined {
  if (!page) return undefined;
  const items: StoreAgentCatalogItem[] = page.items.map((item: StoreAgentCatalogItem): StoreAgentCatalogItem => {
    if (item.name !== packageName) return item;
    return {
      id: item.id,
      name: item.name,
      title: item.title,
      description: item.description,
      categoryId: item.categoryId,
      iconUrl: item.iconUrl,
      emoji: item.emoji,
      version: item.version,
      downloads: item.downloads,
      author: item.author,
      verified: item.verified,
      installed: true,
      installedAgentId: agentId,
      oneJob: item.oneJob,
      antiJobs: item.antiJobs,
      playbooks: item.playbooks,
      routines: item.routines,
    };
  });
  return {
    items,
    categories: page.categories,
    page: page.page,
    totalPages: page.totalPages,
  };
}

export async function loadAgentStoreCatalog(
  query: string,
  page: number,
  pageSize: number = 50,
): Promise<StoreAgentCatalogPage> {
  const revision = gatewaySession.connectionRevision();
  const locale = appSettings.effectiveLanguage();
  const isZh = locale.toLowerCase().startsWith('zh');
  let path = '/api/agents/store?page=' + String(page)
    + '&pageSize=' + String(pageSize)
    + '&locale=' + encodeURIComponent(locale);
  const trimmed = query.trim();
  if (trimmed.length > 0) {
    path += '&q=' + encodeURIComponent(trimmed);
  }
  const response = JSON.parse(await gatewaySession.request(path)) as RawCatalogEnvelope;
  gatewaySession.assertConnection(revision);
  if (!response.ok || !response.payload) {
    throw new Error(response.error?.message || 'AGENT_STORE_FAILED');
  }
  const rawItems = response.payload.items ?? [];
  const items: StoreAgentCatalogItem[] = rawItems
    .map((entry: RawStoreAgent): StoreAgentCatalogItem => parseStoreAgent(entry, isZh))
    .filter((item: StoreAgentCatalogItem): boolean => item.name.length > 0);
  const categories: StoreAgentCategory[] = (response.payload.categories ?? [])
    .filter((cat: StoreAgentCategory): boolean => (cat.id ?? '').trim().length > 0);
  const totalPages = Math.max(1, response.payload.meta?.totalPages ?? 1);
  return { items, categories, page, totalPages };
}

export async function loadAgentStoreDetail(packageName: string): Promise<StoreAgentDetail> {
  const revision = gatewaySession.connectionRevision();
  const locale = appSettings.effectiveLanguage();
  const isZh = locale.toLowerCase().startsWith('zh');
  const path = '/api/agents/store/' + encodeURIComponent(packageName.trim());
  const response = JSON.parse(await gatewaySession.request(path)) as RawDetailEnvelope;
  gatewaySession.assertConnection(revision);
  if (!response.ok || !response.payload?.agent) {
    throw new Error(response.error?.message || 'AGENT_STORE_DETAIL_FAILED');
  }
  const rawAgent = response.payload.agent;
  const item = parseStoreAgent(rawAgent, isZh);
  const dependencyStatus: StoreAgentDependencyStatus[] = [];
  for (const dep of rawAgent.dependencyStatus ?? []) {
    const depName = (dep.name ?? '').trim();
    if (!depName) continue;
    dependencyStatus.push({
      kind: (dep.kind ?? '').trim() || 'connector',
      name: depName,
      displayName: (dep.displayName ?? '').trim() || depName,
      required: dep.required === true,
      reason: (dep.reason ?? '').trim(),
      status: (dep.status ?? '').trim() || 'missing',
    });
  }
  return { item, dependencyStatus };
}

export async function installStoreAgent(
  packageName: string,
  includeRoutines: boolean = false,
): Promise<StoreAgentInstallResult> {
  const revision = gatewaySession.connectionRevision();
  const body: InstallRequestBody = {
    packageName: packageName.trim(),
    locale: appSettings.effectiveLanguage(),
    includeRoutines,
  };
  const response = JSON.parse(
    await gatewaySession.request('/api/agents/store/install', 'POST', JSON.stringify(body)),
  ) as RawInstallEnvelope;
  gatewaySession.assertConnection(revision);
  if (!response.ok || !response.payload?.agent?.id) {
    throw new Error(response.error?.message || 'AGENT_STORE_INSTALL_FAILED');
  }
  return {
    agentId: response.payload.agent.id,
    alreadyInstalled: response.payload.alreadyInstalled === true,
  };
}
