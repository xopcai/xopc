import { getCliAdapter } from '../connectors/cli/adapterRegistry.js';
import { createHash } from 'node:crypto';
import { isIP } from 'node:net';

import AdmZip from 'adm-zip';

import { hasMcpAuthorizationHeader } from '../agent/mcp/authentication.js';
import { isPublicMcpTarget } from '../agent/mcp/network-policy.js';
import type { Config } from '../config/schema.js';
import { installConnectorDefinition } from '../connectors/install.js';
import { listConnectorInstances } from '../connectors/instances.js';
import { connectorUnderstandingCapability } from '../connectors/understanding/learning-recipes.js';
import { validEndpointDomain, type ConnectorEndpointPolicy } from '../connectors/endpoint-policy.js';
import type {
  ConnectorBenefit,
  ConnectorDefinition,
  ConnectorInstallInput,
  ConnectorPermissions,
  ConnectorSourceMeta,
  ConnectorSourceProvider,
} from '../connectors/types.js';
import {
  downloadConnectorStoreZipBuffer,
  fetchStoreConnectorPackageDetail,
  listConnectorPackages,
  listConnectorCategories,
  listRecommendedStoreConnections,
  resolveSkillsStoreBaseUrl,
  type SkillsStoreListParams,
} from '../agent/skills/marketplace/adapters/store/store-api-client.js';

type JsonRecord = Record<string, unknown>;

export type StoreConnectorInstallPlan = {
  packageName: string;
  version: string;
  definition: ConnectorDefinition;
  permissions: ConnectorPermissions;
  requiresRestart: false;
  reviewHash: string;
};

export type StoreConnectorInstallCandidate = {
  candidateRef: string;
  source: 'store';
  packageName: string;
  version: string;
  label: string;
  summary: string;
  capabilities: string[];
};

const STORE_CONNECTOR_CANDIDATE_PREFIX = 'store-connector:';

export function storeConnectorCandidateRef(packageName: string, version: string): string {
  return `${STORE_CONNECTOR_CANDIDATE_PREFIX}${encodeURIComponent(packageName)}:${encodeURIComponent(version)}`;
}

export function parseStoreConnectorCandidateRef(ref: string): { packageName: string; version: string } | undefined {
  if (!ref.startsWith(STORE_CONNECTOR_CANDIDATE_PREFIX)) return undefined;
  const parts = ref.slice(STORE_CONNECTOR_CANDIDATE_PREFIX.length).split(':');
  if (parts.length !== 2) return undefined;
  try {
    const packageName = decodeURIComponent(parts[0]!);
    const version = decodeURIComponent(parts[1]!);
    return packageName && version ? { packageName, version } : undefined;
  } catch {
    return undefined;
  }
}

function manifestCapabilities(value: unknown): string[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return ['connector.tools'];
  const manifest = value as Record<string, unknown>;
  if (!Array.isArray(manifest.provides)) return ['connector.tools'];
  const values = manifest.provides.flatMap((entry): string[] => {
    if (typeof entry === 'string' && entry.trim()) return [entry.trim()];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return [];
    const id = (entry as Record<string, unknown>).id;
    return typeof id === 'string' && id.trim() ? [id.trim()] : [];
  });
  return values.length ? [...new Set(values)].slice(0, 20) : ['connector.tools'];
}

export async function searchStoreConnectorInstallCandidates(
  config: Config,
  query: string,
  limit = 5,
): Promise<StoreConnectorInstallCandidate[]> {
  const result = await listStoreConnectors(config, { q: query, page: 1, pageSize: Math.min(10, Math.max(1, limit)), sort: 'downloads' });
  const installed = new Set(listConnectorInstances(config).map(instance => instance.connectorId));
  return result.items
    .filter(item => item.type === 'connector' && !installed.has(item.name) && typeof item.latestVersion === 'string' && item.latestVersion)
    .slice(0, limit)
    .map(item => ({
      candidateRef: storeConnectorCandidateRef(item.name, item.latestVersion!),
      source: 'store' as const,
      packageName: item.name,
      version: item.latestVersion!,
      label: (() => {
        const manifest = item.connectorManifest;
        if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return item.name;
        const displayName = (manifest as Record<string, unknown>).displayName;
        return typeof displayName === 'string' && displayName.trim() ? displayName.trim() : item.name;
      })(),
      summary: item.description,
      capabilities: manifestCapabilities(item.connectorManifest),
    }));
}

function asRecord(value: unknown, label: string): JsonRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object.`);
  }
  return value as JsonRecord;
}

function asString(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${label} must be a non-empty string.`);
  }
  return value.trim();
}

function asStringArray(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || !item.trim())) {
    throw new Error(`${label} must be an array of non-empty strings.`);
  }
  return value.map((item) => item.trim());
}

const TEMPLATE_PATTERN = /^\{\{(secrets|config)\.([A-Za-z0-9_.-]+)\}\}$/;
const SETUP_KEY_PATTERN = /^[A-Za-z0-9_.-]+$/;

function setupLink(href: unknown, label?: string): NonNullable<ConnectorDefinition['setup']['links']>[number][] {
  const url = typeof href === 'string' && href.length <= 2048 ? URL.parse(href) : null;
  if (!url || url.protocol !== 'https:' || url.username || url.password || !isPublicMcpTarget(url)) return [];
  return [{ label: label ?? url.hostname, href: url.href, external: true }];
}

function readSetup(value: unknown, listing: unknown): { setup: ConnectorDefinition['setup']; keys: Set<string> } {
  const record = value === undefined ? {} : asRecord(value, 'Connector setup');
  const keys = new Set<string>();
  const secrets = record.secrets === undefined
    ? undefined
    : (Array.isArray(record.secrets) ? record.secrets : (() => { throw new Error('Connector setup.secrets must be an array.'); })())
      .map((raw) => {
        const field = asRecord(raw, 'Connector secret field');
        const key = asString(field.key, 'Connector secret key');
        if (!SETUP_KEY_PATTERN.test(key) || keys.has(`secrets:${key}`)) throw new Error(`Invalid or duplicate Connector secret key: ${key}`);
        keys.add(`secrets:${key}`);
        return {
          key,
          label: asString(field.label, `Connector secret "${key}" label`),
          ...(typeof field.description === 'string' ? { description: field.description } : {}),
          required: field.required === true,
        };
      });
  const config = record.config === undefined
    ? undefined
    : (Array.isArray(record.config) ? record.config : (() => { throw new Error('Connector setup.config must be an array.'); })())
      .map((raw) => {
        const field = asRecord(raw, 'Connector config field');
        const key = asString(field.key, 'Connector config key');
        const type = asString(field.type, `Connector config "${key}" type`);
        if (!SETUP_KEY_PATTERN.test(key) || keys.has(`config:${key}`)) throw new Error(`Invalid or duplicate Connector config key: ${key}`);
        if (!['string', 'number', 'boolean', 'json', 'path'].includes(type)) throw new Error(`Unsupported Connector config type: ${type}`);
        keys.add(`config:${key}`);
        return {
          key,
          label: asString(field.label, `Connector config "${key}" label`),
          type: type as 'string' | 'number' | 'boolean' | 'json' | 'path',
          ...(typeof field.required === 'boolean' ? { required: field.required } : {}),
          ...(typeof field.placeholder === 'string' ? { placeholder: field.placeholder } : {}),
          ...(field.defaultValue !== undefined ? { defaultValue: field.defaultValue } : {}),
          ...(typeof field.description === 'string' ? { description: field.description } : {}),
        };
      });
  const rawInstructions = (listing as { instructions?: Record<string, unknown> } | undefined)?.instructions;
  const instructions = Object.fromEntries(['en', 'zh-CN'].flatMap(locale => {
    const value = rawInstructions?.[locale];
    return typeof value === 'string' && value.trim() ? [[locale, value.trim().slice(0, 1200)]] : [];
  }));
  const explicitLinks = (Array.isArray(record.links) ? record.links : []).slice(0, 8).flatMap(value => {
    const label = typeof value?.label === 'string' ? value.label.trim() : '';
    return label && label.length <= 120 && value.external !== false ? setupLink(value.href, label) : [];
  });
  // Older packages sometimes give a credential page in the instructions alone.
  const links = explicitLinks.length ? explicitLinks : [...new Set(Object.values(instructions).flatMap(value =>
    (value as string).match(/https:\/\/[^\s<>"'，。；！？、「」]+/g)?.map(url => url.replace(/[.,;!?)\]}]+$/, '')) ?? []))]
    .slice(0, 8).flatMap(href => setupLink(href));
  return { setup: { ...(secrets ? { secrets } : {}), ...(config ? { config } : {}),
    ...(links.length ? { links } : {}), ...(Object.keys(instructions).length ? { instructions } : {}) }, keys };
}

function assertDeclaredTemplateReferences(value: unknown, setupKeys: Set<string>): void {
  if (typeof value === 'string') {
    for (const match of value.matchAll(/\{\{(secrets|config)\.([A-Za-z0-9_.-]+)\}\}/g)) {
      if (!setupKeys.has(`${match[1]}:${match[2]}`)) {
        throw new Error(`Connector template references undeclared ${match[1]} field "${match[2]}".`);
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const child of value) assertDeclaredTemplateReferences(child, setupKeys);
    return;
  }
  if (value && typeof value === 'object') {
    for (const child of Object.values(value as Record<string, unknown>)) assertDeclaredTemplateReferences(child, setupKeys);
  }
}

const NPM_PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const EXACT_SEMVER = /^v?(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

function assertSafeRemoteUrl(value: unknown): string {
  const urlString = asString(value, 'Connector MCP endpoint');
  let url: URL;
  try {
    url = new URL(urlString);
  } catch {
    throw new Error('Connector MCP endpoint must be a valid URL.');
  }
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    isIP(hostname) ||
    !isPublicMcpTarget(url)
  ) {
    throw new Error('Store connectors must use a public HTTPS MCP endpoint.');
  }
  if (/\{\{/.test(urlString)) {
    const refs = [...urlString.matchAll(/\{\{secrets\.([A-Za-z0-9_.-]+)\}\}/g)];
    if (refs.length !== 1 || /^https:\/\/[^/?#]*\{\{/.test(urlString) || url.hash) throw new Error('Connector URL may contain one secret in its path or query only.');
    return urlString;
  }
  return url.toString();
}

function readPermissions(value: unknown, isLocal: boolean): ConnectorPermissions {
  const permissions = asRecord(value, 'Connector permissions');
  if (permissions.localExec !== isLocal) {
    if (isLocal) throw new Error('Local Store connectors must explicitly allow local command execution.');
    throw new Error('Store connectors must explicitly deny local command execution.');
  }
  const filesystem = permissions.filesystem === undefined
    ? []
    : asStringArray(permissions.filesystem, 'Connector filesystem permissions');
  if (filesystem.length > 0) {
    throw new Error('Store connectors cannot request filesystem access.');
  }
  const networkDomains = asStringArray(permissions.networkDomains, 'Connector network domains');
  if (!isLocal && networkDomains.length === 0) {
    throw new Error('Store connectors must declare at least one network domain.');
  }
  return {
    ...(permissions.data === undefined ? {} : { data: asStringArray(permissions.data, 'Connector data permissions') }),
    networkDomains,
    localExec: isLocal,
    filesystem,
  };
}

function readPinnedLocalRuntime(runtime: JsonRecord, template: JsonRecord): { registry: 'npm'; name: string; version: string } | null {
  if (runtime.localPackage === undefined) return null;
  const localPackage = asRecord(runtime.localPackage, 'Connector localPackage');
  if (localPackage.registry !== 'npm') {
    throw new Error('Local Store connectors must use the npm registry.');
  }
  const name = asString(localPackage.name, 'Connector local package name');
  const version = asString(localPackage.version, 'Connector local package version');
  if (!NPM_PACKAGE_NAME.test(name) || !EXACT_SEMVER.test(version)) {
    throw new Error('Local Store connectors must use a valid exact npm package version.');
  }
  if (template.command !== 'npx' ||
    JSON.stringify(asStringArray(template.args, 'Connector local MCP arguments')) !== JSON.stringify(['--yes', `${name}@${version}`])) {
    throw new Error('Local Store connectors must use the pinned npx launch form.');
  }
  if (template.env !== undefined) {
    const env = asRecord(template.env, 'Connector local MCP environment');
    for (const [key, value] of Object.entries(env)) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || typeof value !== 'string' || !TEMPLATE_PATTERN.test(value.trim())) {
        throw new Error('Connector local MCP environment must contain declared setup references under valid environment variable names.');
      }
    }
  }
  for (const field of ['url', 'cwd', 'workingDirectory', 'headers', 'transport', 'auth']) {
    if (field in template) throw new Error('Local Store connectors cannot define additional MCP process fields.');
  }
  return { registry: 'npm', name, version };
}

const CONNECTOR_SOURCE_PROVIDERS = new Set<ConnectorSourceProvider>(['official_mcp', 'community_mcp', 'composio', 'cli']);
const CONNECTOR_BENEFITS = new Set<ConnectorBenefit>(['understand', 'act', 'reach']);
const COMPOSIO_TOOLKIT_SLUG = /^[a-z][a-z0-9_]{0,63}$/;

function readSourceMeta(value: unknown, fallbackProvider: ConnectorSourceProvider): ConnectorSourceMeta {
  if (value === undefined) return { provider: fallbackProvider };
  const record = asRecord(value, 'Connector sourceMeta');
  const provider = asString(record.provider, 'Connector sourceMeta.provider') as ConnectorSourceProvider;
  if (!CONNECTOR_SOURCE_PROVIDERS.has(provider)) {
    throw new Error(`Unsupported connector sourceMeta.provider: ${provider}`);
  }
  const upstreamUrl = record.upstreamUrl === undefined ? undefined : assertSafeRemoteUrl(record.upstreamUrl);
  return {
    provider,
    ...(typeof record.label === 'string' && record.label.trim() ? { label: record.label.trim() } : {}),
    ...(typeof record.official === 'boolean' ? { official: record.official } : {}),
    ...(upstreamUrl ? { upstreamUrl } : {}),
  };
}

function readBenefits(value: unknown): ConnectorBenefit[] | undefined {
  if (value === undefined) return undefined;
  const list = asStringArray(value, 'Connector benefits');
  const valid = [...new Set(list.filter((item): item is ConnectorBenefit => CONNECTOR_BENEFITS.has(item as ConnectorBenefit)))];
  return valid.length ? valid : undefined;
}

function normalizeMarketCategory(raw: unknown): ConnectorDefinition['category'] {
  const marketCategory = asString(raw, 'Connector category');
  const categoryAliases: Record<string, ConnectorDefinition['category']> = {
    logistics: 'data', commerce: 'data', analytics: 'data', projects: 'automation', design: 'docs',
    productivity: 'automation', industry: 'data', sales: 'automation', marketing: 'automation',
    finance: 'data', hr: 'automation', legal: 'docs', dining: 'automation', travel: 'automation',
    activities: 'automation',
  };
  const category = categoryAliases[marketCategory] ?? marketCategory;
  if (!['code', 'docs', 'browser', 'data', 'automation', 'custom'].includes(category)) {
    throw new Error(`Unsupported connector category: ${marketCategory}`);
  }
  return category as ConnectorDefinition['category'];
}

function readConnectorManifest(
  value: unknown,
  packageName: string,
  version: string,
  sha256: string,
): ConnectorDefinition {
  const manifest = asRecord(value, 'Connector manifest');
  if (manifest.contractVersion !== 1) {
    throw new Error('Store connector manifest must use contractVersion 1.');
  }
  if (asString(manifest.id, 'Connector id') !== packageName) {
    throw new Error('Connector manifest id does not match the store package name.');
  }
  const benefits = readBenefits(manifest.benefits);
  const runtime = asRecord(manifest.runtime, 'Connector runtime');
  if (runtime.type === 'composio') {
    const toolkit = asString(runtime.toolkit, 'Composio toolkit');
    if (!COMPOSIO_TOOLKIT_SLUG.test(toolkit) || runtime.role !== 'toolkit'
      || Object.keys(runtime).some((key) => !['type', 'toolkit', 'role'].includes(key))) {
      throw new Error('Store Composio runtime must declare a valid toolkit slug and role "toolkit".');
    }
    const auth = asRecord(manifest.auth, 'Connector auth');
    const authMode = auth.mode;
    if (authMode !== 'oauth' && authMode !== 'none') {
      throw new Error('Composio connectors support only oauth or none authentication.');
    }
    if (authMode === 'oauth' && auth.provider !== undefined && auth.provider !== 'composio') {
      throw new Error('Composio connector OAuth provider must be "composio".');
    }
    const category = normalizeMarketCategory(manifest.category);
    const capabilities = asStringArray(manifest.capabilities, 'Connector capabilities');
    const allowedCapabilities = new Set(['tools', 'resources', 'prompts', 'context', 'events', 'memory_source', 'auth.oauth']);
    if (capabilities.some((capability) => !allowedCapabilities.has(capability))) {
      throw new Error('Connector manifest contains an unsupported capability.');
    }
    const { setup, keys } = readSetup(manifest.setup, manifest.listing);
    if (keys.size > 0) throw new Error('Composio connectors cannot declare manual setup secrets or config fields.');
    const permissions = readPermissions(manifest.permissions, false);
    const understanding = connectorUnderstandingCapability(toolkit);
    return {
      id: packageName,
      version,
      displayName: asString(manifest.displayName, 'Connector displayName'),
      description: asString(manifest.description, 'Connector description'),
      category,
      kind: 'composio',
      source: 'store',
      capabilities: capabilities as ConnectorDefinition['capabilities'],
      ...(benefits ? { benefits } : {}),
      ...(understanding ? { understanding } : {}),
      ...(Array.isArray(manifest.tags) ? { tags: asStringArray(manifest.tags, 'Connector tags') } : { tags: ['composio', toolkit] }),
      auth: authMode === 'oauth' ? { mode: 'oauth', provider: 'composio' } : { mode: 'none' },
      setup: setup as ConnectorDefinition['setup'],
      runtime: { type: 'composio', toolkit, role: 'toolkit' },
      permissions,
      sourceMeta: readSourceMeta(manifest.sourceMeta, 'composio'),
      provenance: { packageName, sha256 },
    };
  }
  if (runtime.type === 'cli') {
    const adapter = getCliAdapter(asString(runtime.adapterId, 'CLI adapter id'));
    if (runtime.adapterVersion !== adapter.version || runtime.binaryVersion !== adapter.binaryVersion
      || Object.keys(runtime).some(key => !['type', 'adapterId', 'adapterVersion', 'binaryVersion'].includes(key))) throw new Error('Store CLI runtime must reference an exact registered adapter.');
    if (asRecord(manifest.auth, 'Connector auth').mode !== 'cli') throw new Error('CLI connectors require managed CLI authorization.');
    const { setup, keys } = readSetup(manifest.setup, manifest.listing);
    if (keys.size) throw new Error('CLI credentials are managed through authorization.');
    const category = normalizeMarketCategory(manifest.category);
    const capabilities = asStringArray(manifest.capabilities, 'Connector capabilities');
    if (capabilities.some(value => value !== 'tools')) throw new Error('CLI connectors support tools only.');
    return {
      id: packageName, version, displayName: asString(manifest.displayName, 'Connector displayName'),
      description: asString(manifest.description, 'Connector description'), category,
      kind: 'cli', source: 'store', capabilities: ['tools'], ...(benefits ? { benefits } : {}),
      auth: { mode: 'cli' }, setup,
      runtime: { type: 'cli', adapterId: adapter.id, adapterVersion: adapter.version, binaryVersion: adapter.binaryVersion },
      permissions: readPermissions(manifest.permissions, true),
      sourceMeta: readSourceMeta(manifest.sourceMeta, 'cli'),
      provenance: { packageName, sha256 },
    };
  }
  if (runtime.type !== 'mcp') {
    throw new Error('Store connectors must use the MCP, Composio, or CLI runtime.');
  }
  const serverTemplate = asRecord(runtime.serverTemplate, 'Connector MCP serverTemplate');
  const localPackage = readPinnedLocalRuntime(runtime, serverTemplate);
  const transport = serverTemplate.transport;
  if (!localPackage && transport !== 'streamable-http') {
    throw new Error('Remote Store connectors must use streamable-http transport.');
  }
  if ('auth' in serverTemplate) throw new Error('Connector MCP authentication must be declared only in the top-level auth field.');
  const auth = asRecord(manifest.auth, 'Connector auth');
  const authMode = auth.mode;
  if (authMode !== 'none' && authMode !== 'apiKey' && authMode !== 'oauth') {
    throw new Error('Store connectors support only none, apiKey, or oauth authentication.');
  }
  if (authMode === 'oauth' && localPackage) throw new Error('MCP OAuth requires a remote Store connector.');
  if (authMode === 'oauth' && hasMcpAuthorizationHeader(serverTemplate.headers)) {
    throw new Error('An OAuth connector cannot also specify an Authorization header.');
  }
  const clientId = auth.clientId === undefined ? undefined : asString(auth.clientId, 'Connector OAuth clientId');
  if (clientId && authMode !== 'oauth') throw new Error('Connector OAuth clientId requires oauth authentication.');
  const normalizedAuth: ConnectorDefinition['auth'] = authMode === 'oauth'
    ? { mode: 'oauth', ...(clientId ? { clientId } : {}) }
    : { mode: authMode };
  const category = normalizeMarketCategory(manifest.category);
  const capabilities = asStringArray(manifest.capabilities, 'Connector capabilities');
  const allowedCapabilities = new Set([
    'tools', 'resources', 'prompts', 'context', 'events', 'auth.apiKey', 'auth.oauth',
    'runtime.mcp.stdio', 'runtime.mcp.streamableHttp',
  ]);
  if (capabilities.some((capability) => !allowedCapabilities.has(capability))) {
    throw new Error('Connector manifest contains an unsupported capability.');
  }
  const expectedAuthCapability = authMode === 'oauth' ? 'auth.oauth' : authMode === 'apiKey' ? 'auth.apiKey' : undefined;
  const declaredAuthCapabilities = capabilities.filter((capability) => capability === 'auth.oauth' || capability === 'auth.apiKey');
  if ((expectedAuthCapability ? declaredAuthCapabilities.length !== 1 || declaredAuthCapabilities[0] !== expectedAuthCapability : declaredAuthCapabilities.length > 0)) {
    throw new Error('Connector authentication capabilities must match the declared auth mode.');
  }
  const { setup, keys: setupKeys } = readSetup(manifest.setup, manifest.listing);
  assertDeclaredTemplateReferences(serverTemplate, setupKeys);
  const permissions = readPermissions(manifest.permissions, Boolean(localPackage));
  const endpointReference = typeof serverTemplate.url === 'string' ? TEMPLATE_PATTERN.exec(serverTemplate.url) : null;
  let endpointPolicy: ConnectorEndpointPolicy | undefined;
  if (!localPackage && endpointReference) {
    const policy = asRecord(runtime.endpointPolicy, 'Connector endpoint policy');
    const domains = asStringArray(policy.domains, 'Connector endpoint domains');
    const pathPrefixes = asStringArray(policy.pathPrefixes, 'Connector endpoint paths');
    if (endpointReference[1] !== 'secrets' || !domains.length || domains.some(domain => !validEndpointDomain(domain)) ||
      !pathPrefixes.length || pathPrefixes.some(path => !path.startsWith('/') || /[?#]|\.\./.test(path)) ||
      domains.some(domain => !permissions.networkDomains?.includes(domain))) throw new Error('Connector endpoint policy must constrain a secret URL to declared provider domains and MCP paths.');
    endpointPolicy = { domains, pathPrefixes };
  }
  const endpoint = localPackage ? undefined : endpointReference ? serverTemplate.url as string : assertSafeRemoteUrl(serverTemplate.url);
  const hostname = endpoint && !endpointReference ? new URL(endpoint).hostname : undefined;
  if (hostname && permissions.networkDomains?.length && !permissions.networkDomains.some((domain) => domain.toLowerCase() === hostname.toLowerCase())) {
    throw new Error('Connector network permissions must include the MCP endpoint host.');
  }

  return {
    id: packageName,
    version,
    displayName: asString(manifest.displayName, 'Connector displayName'),
    description: asString(manifest.description, 'Connector description'),
    category,
    kind: 'mcp',
    source: 'store',
    capabilities: capabilities as ConnectorDefinition['capabilities'],
    ...(benefits ? { benefits } : {}),
    ...(Array.isArray(manifest.tags) ? { tags: asStringArray(manifest.tags, 'Connector tags') } : {}),
    auth: normalizedAuth,
    setup: setup as ConnectorDefinition['setup'],
    runtime: {
      type: 'mcp',
      serverId: asString(runtime.serverId, 'Connector MCP serverId'),
      serverTemplate: localPackage
        ? serverTemplate
        : {
            ...Object.fromEntries(Object.entries(serverTemplate).filter(([key]) => !['transport', 'connectionTimeoutMs', 'requestTimeoutMs', 'oauth'].includes(key))),
            url: endpoint,
            type: 'http',
            xopcPublicOnly: true,
            ...(typeof serverTemplate.requestTimeoutMs === 'number' || typeof serverTemplate.connectionTimeoutMs === 'number'
              ? { timeout: serverTemplate.requestTimeoutMs ?? serverTemplate.connectionTimeoutMs } : {}),
            ...(authMode === 'oauth' ? { oauth: { ...(clientId ? { clientId } : {}) } } : {}),
          },
      ...(localPackage ? { localPackage } : {}),
      ...(endpointPolicy ? { endpointPolicy } : {}),
    },
    permissions,
    sourceMeta: readSourceMeta(manifest.sourceMeta, localPackage ? 'community_mcp' : 'official_mcp'),
    provenance: { packageName, sha256 },
  };
}

function readConnectorManifestFromArchive(buffer: Buffer): unknown {
  let archive: AdmZip;
  try {
    archive = new AdmZip(buffer);
  } catch {
    throw new Error('Store connector artifact is not a valid zip archive.');
  }
  const entry = archive.getEntries().find((candidate) => {
    const path = candidate.entryName.replace(/\\/g, '/').replace(/^\/+/, '');
    return !candidate.isDirectory && (path === 'xopc.connector.json' || path.endsWith('/xopc.connector.json'));
  });
  if (!entry) {
    throw new Error('Store connector artifact is missing xopc.connector.json.');
  }
  try {
    return JSON.parse(entry.getData().toString('utf8'));
  } catch {
    throw new Error('Store connector manifest is not valid JSON.');
  }
}

const STORE_CATALOG_CACHE_TTL_MS = 2 * 60_000;
const storeCatalogCache = new Map<string, { expiresAt: number; items: Awaited<ReturnType<typeof listConnectorPackages>>['items'] }>();
const storeCatalogInFlight = new Map<string, Promise<Awaited<ReturnType<typeof listConnectorPackages>>['items']>>();

const categoryCache = new Map<string, { expiresAt: number; labels: Promise<Map<string, string>> }>();
const recommendedNamesCache = new Map<string, { expiresAt: number; names: Promise<string[]> }>();

export function storeConnectorCategoryLabels(config: Config, locale: string): Promise<Map<string, string>> {
  const base = resolveSkillsStoreBaseUrl(config);
  const key = JSON.stringify([base, locale]);
  const cached = categoryCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.labels;
  const labels = listConnectorCategories(base, locale)
    .then(items => new Map(items.map(item => [item.id, item.label])))
    .catch(() => {
      categoryCache.delete(key);
      return new Map<string, string>();
    });
  if (categoryCache.size >= 64) categoryCache.clear();
  categoryCache.set(key, { expiresAt: Date.now() + STORE_CATALOG_CACHE_TTL_MS, labels });
  return labels;
}

export function storeRecommendedConnectionNames(config: Config, locale: string): Promise<string[]> {
  const base = resolveSkillsStoreBaseUrl(config);
  const key = JSON.stringify([base, locale]);
  const cached = recommendedNamesCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.names;
  const names = listRecommendedStoreConnections(config, locale)
    .then(response => response.items.map(item => item.name))
    .catch(() => {
      recommendedNamesCache.delete(key);
      return [] as string[];
    });
  if (recommendedNamesCache.size >= 64) recommendedNamesCache.clear();
  recommendedNamesCache.set(key, { expiresAt: Date.now() + STORE_CATALOG_CACHE_TTL_MS, names });
  return names;
}

export function clearStoreConnectorCatalogCache(): void {
  categoryCache.clear();
  recommendedNamesCache.clear();
  storeCatalogCache.clear();
  storeCatalogInFlight.clear();
}

export async function listStoreConnectorCatalog(config: Config, params: SkillsStoreListParams) {
  const base = resolveSkillsStoreBaseUrl(config);
  const cacheKey = JSON.stringify([base, params.q ?? '', params.category ?? '', params.benefit ?? '', params.sort ?? '']);
  const cached = storeCatalogCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.items;
  }
  const existing = storeCatalogInFlight.get(cacheKey);
  if (existing) return existing;

  const fetchAll = (async () => {
    const first = await listConnectorPackages(base, { ...params, page: 1, pageSize: 50 });
    const items = [...first.items];
    for (let page = 2; page <= first.meta.totalPages; page++) {
      const next = await listConnectorPackages(base, { ...params, page, pageSize: 50 });
      items.push(...next.items);
    }
    if (storeCatalogCache.size >= 64) {
      const oldestKey = storeCatalogCache.keys().next().value;
      if (oldestKey !== undefined) storeCatalogCache.delete(oldestKey);
    }
    storeCatalogCache.set(cacheKey, { expiresAt: Date.now() + STORE_CATALOG_CACHE_TTL_MS, items });
    return items;
  })().finally(() => {
    storeCatalogInFlight.delete(cacheKey);
  });

  storeCatalogInFlight.set(cacheKey, fetchAll);
  return fetchAll;
}

export async function listStoreConnectors(config: Config, params: SkillsStoreListParams) {
  const visible = await listStoreConnectorCatalog(config, params);
  const pageSize = Math.max(1, Math.min(params.pageSize ?? 20, 50));
  const totalPages = Math.max(1, Math.ceil(visible.length / pageSize));
  const page = Math.max(1, Math.min(params.page ?? 1, totalPages));
  return { items: visible.slice((page - 1) * pageSize, page * pageSize), meta: { page, pageSize, total: visible.length, totalPages } };
}

export async function listEnrichedRecommendedStoreConnections(config: Config, locale: string) {
  const [recommended, catalog] = await Promise.all([
    listRecommendedStoreConnections(config, locale),
    listStoreConnectorCatalog(config, { sort: 'downloads' }).catch(() => []),
  ]);
  const byName = new Map(catalog.map((item) => [item.name, item]));
  return {
    items: recommended.items.map((item) => {
      const catalogItem = byName.get(item.name);
      return catalogItem ? { ...item, catalogItem } : item;
    }),
  };
}

export async function getStoreConnectorInstallPlan(
  config: Config,
  packageName: string,
  version?: string,
): Promise<StoreConnectorInstallPlan> {
  const storeBaseUrl = resolveSkillsStoreBaseUrl(config);
  const detail = await fetchStoreConnectorPackageDetail(storeBaseUrl, packageName, version);
  const sha256 = detail.latestVersion.sha256;
  if (!sha256 || !/^[a-f0-9]{64}$/i.test(sha256)) {
    throw new Error('Store connector version is missing a valid SHA-256 checksum.');
  }
  const archive = await downloadConnectorStoreZipBuffer(storeBaseUrl, detail.latestVersion.downloadUrl);
  const actualSha256 = createHash('sha256').update(archive).digest('hex');
  if (actualSha256 !== sha256.toLowerCase()) {
    throw new Error('Store connector artifact checksum verification failed.');
  }
  const artifactManifest = readConnectorManifestFromArchive(archive);
  const definition = readConnectorManifest(
    artifactManifest,
    detail.name,
    detail.latestVersion.version,
    actualSha256,
  );
  const storeManifest = readConnectorManifest(
    detail.latestVersion.manifest,
    detail.name,
    detail.latestVersion.version,
    actualSha256,
  );
  if (JSON.stringify(definition.runtime) !== JSON.stringify(storeManifest.runtime)) {
    throw new Error('Store connector metadata does not match its verified artifact.');
  }
  return {
    packageName: detail.name,
    version: detail.latestVersion.version,
    permissions: definition.permissions ?? {},
    requiresRestart: false,
    reviewHash: createHash('sha256').update(JSON.stringify({
      packageName: detail.name,
      version: detail.latestVersion.version,
      sha256: actualSha256,
      permissions: definition.permissions ?? {},
      capabilities: definition.capabilities,
      auth: definition.auth,
      setup: definition.setup,
      runtime: definition.runtime,
    })).digest('hex'),
    definition,
  };
}

export async function installStoreConnector(
  config: Config,
  packageName: string,
  input: ConnectorInstallInput,
  version?: string,
  reviewHash?: string,
) {
  const plan = await getStoreConnectorInstallPlan(config, packageName, version);
  if (!reviewHash || reviewHash !== plan.reviewHash) {
    throw new Error(reviewHash ? 'Connector package changed after review; inspect it again.' : 'Connector capability review is required.');
  }
  const instance = await installConnectorDefinition(config, plan.definition, input);
  return { instance, plan };
}
