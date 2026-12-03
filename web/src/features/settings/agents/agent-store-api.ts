import { isAgentCatalogCacheKey } from '@/features/gateway/agent-catalog-cache';
import { revalidateGatewayConfig } from '@/features/gateway/gateway-config-swr';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';

export interface StoreAgentPlaybookSummary {
  name: string;
  title: string;
  summary: string;
}

export interface StoreAgentRoutineSummary {
  id: string;
  name: string;
  scheduleSummary: string;
  defaultEnabled: false;
}

export interface StoreAgentDependencyRef {
  name: string;
  displayName?: string;
  required: boolean;
  reason?: string;
}

export interface StoreAgentPackageMeta {
  role?: string;
  emoji?: string;
  language?: string;
  oneJob?: string;
  antiJobs?: string[];
  playbooks?: StoreAgentPlaybookSummary[];
  routines?: StoreAgentRoutineSummary[];
  dependencies?: {
    skills?: StoreAgentDependencyRef[];
    plugins?: StoreAgentDependencyRef[];
    apps?: StoreAgentDependencyRef[];
  };
  specialties?: string[];
  starterPrompts?: string[];
  onboardingPrompt?: string;
  riskTier: 'prompt-only' | 'tools' | 'automations';
}

export interface StoreAgentDependencyStatus {
  kind: 'plugin' | 'skill' | 'app';
  name: string;
  displayName?: string;
  required: boolean;
  reason?: string;
  status: 'installed' | 'missing' | 'needs_auth';
}

export interface StoreAgentCatalogItem {
  id: string;
  name: string;
  type: string;
  description: string;
  localizations?: Partial<Record<'en' | 'zh-CN', { displayName: string; description?: string }>>;
  downloads: number;
  author: { username: string; avatarUrl: string | null };
  latestVersion?: string;
  updatedAt: string | number;
  category?: string | null;
  categories?: string[];
  tags?: string[];
  branding?: { iconUrl: string; iconSha256: string };
  agentMeta?: StoreAgentPackageMeta;
  publisher?: { verification: 'community' | 'verified'; sourceRepository: string | null };
  origin?: 'community' | 'xopc_official' | 'catalog';
  verified: boolean;
  installed: boolean;
  installedAgentId?: string;
  installedVersion?: string;
  customized?: boolean;
  updateAvailable?: boolean;
}

export interface StoreAgentCategoryOption {
  id: string;
  label: string;
}

export interface StoreAgentCatalogPayload {
  items: StoreAgentCatalogItem[];
  categories: StoreAgentCategoryOption[];
  meta: { page: number; pageSize: number; total: number; totalPages: number };
  storeBaseUrl: string;
}

export interface StoreAgentDetailItem extends StoreAgentCatalogItem {
  readme: string | null;
  latestVersionDetail?: { version: string; changelog?: string | null; publishedAt?: string | number };
  dependencyStatus: StoreAgentDependencyStatus[];
}

export interface StoreAgentInstallPayload {
  agent: {
    id: string;
    profile?: { name?: string };
    storeVersion?: string;
  };
  alreadyInstalled: boolean;
  dependencyStatus: StoreAgentDependencyStatus[];
  createdRoutineIds: string[];
  onboardingPrompt?: string;
  starterPrompts?: string[];
}

async function revalidateAgentCaches(): Promise<void> {
  const { mutate } = await import('swr');
  await Promise.all([
    mutate('settings-gateway-agents'),
    mutate('setup-checklist-agents'),
    mutate(isAgentCatalogCacheKey),
    revalidateGatewayConfig(),
  ]);
}

export async function fetchAgentStoreCatalog(params: {
  q?: string;
  category?: string;
  sort?: 'downloads' | 'newest';
  locale?: string;
}): Promise<StoreAgentCatalogPayload> {
  const sp = new URLSearchParams();
  if (params.q?.trim()) sp.set('q', params.q.trim());
  if (params.category?.trim()) sp.set('category', params.category.trim());
  if (params.sort) sp.set('sort', params.sort);
  if (params.locale) sp.set('locale', params.locale);
  sp.set('pageSize', '50');
  const query = sp.toString();
  const res = await fetchJson<{ ok?: boolean; payload?: StoreAgentCatalogPayload; error?: { message?: string } }>(
    apiUrl(`/api/agents/store${query ? `?${query}` : ''}`),
  );
  if (!res.payload) throw new Error(res.error?.message ?? 'Failed to load Agent Store');
  return res.payload;
}

export async function fetchAgentStoreDetail(packageName: string): Promise<StoreAgentDetailItem> {
  const res = await fetchJson<{ ok?: boolean; payload?: { agent: StoreAgentDetailItem }; error?: { message?: string } }>(
    apiUrl(`/api/agents/store/${encodeURIComponent(packageName)}`),
  );
  if (!res.payload?.agent) throw new Error(res.error?.message ?? 'Store agent not found');
  return res.payload.agent;
}

export async function installAgentFromStore(body: {
  packageName: string;
  version?: string;
  locale?: string;
  remix?: boolean;
  includeRoutines?: boolean;
}): Promise<StoreAgentInstallPayload> {
  const res = await fetchJson<{ ok?: boolean; payload?: StoreAgentInstallPayload; error?: { message?: string } }>(
    apiUrl('/api/agents/store/install'),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
  );
  if (!res.payload?.agent) throw new Error(res.error?.message ?? 'Failed to install store agent');
  await revalidateAgentCaches();
  return res.payload;
}

export async function upgradeStoreAgent(agentId: string, version?: string, locale?: string): Promise<void> {
  const res = await fetchJson<{ ok?: boolean; error?: { message?: string } }>(
    apiUrl(`/api/agents/${encodeURIComponent(agentId)}/upgrade`),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...(version ? { version } : {}),
        ...(locale ? { locale } : {}),
      }),
    },
  );
  if (res.ok === false) throw new Error(res.error?.message ?? 'Failed to upgrade store agent');
  await revalidateAgentCaches();
}

export async function removeStoreAgent(agentId: string): Promise<void> {
  const res = await fetchJson<{ ok?: boolean; error?: { message?: string } }>(
    apiUrl(`/api/agents/${encodeURIComponent(agentId)}/store`),
    { method: 'DELETE' },
  );
  if (res.ok === false) throw new Error(res.error?.message ?? 'Failed to uninstall store agent');
  await revalidateAgentCaches();
}
