import { createHash } from 'node:crypto';
import { validateHeaderName, validateHeaderValue } from 'node:http';
import { basename, resolve } from 'node:path';

import { z } from 'zod';

import { hasMcpAuthorizationHeader } from '../../../../../agent/mcp/authentication.js';
import { McpDraftError } from '../../../../../agent/mcp/connection-drafts.js';
import type { MobileMcpCallbackTarget } from '../../../../../agent/mcp/mobile-oauth-relay.js';
import { isPrivateMcpTarget, isPublicMcpTarget, suggestsPrivateMcpHostname } from '../../../../../agent/mcp/network-policy.js';
import { McpServerSchema, type McpServerConfig } from '../../../../../config/schema.js';
import { isManagedConnectorServer } from '../../../../../connectors/materialize.js';
import { isRecord } from '../../../../../utils/is-record.js';
import type { Panel, Translator } from '../types.js';

export const TTL_MS = 10 * 60_000;

const transportHeaders = new Set([
  'accept', 'connection', 'content-length', 'content-type', 'expect', 'host', 'keep-alive', 'last-event-id',
  'mcp-protocol-version', 'mcp-session-id', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade',
]);

export const oauthSchema = z.strictObject({
  clientId: z.string().trim().min(1).max(512).optional(),
  clientSecret: z.string().trim().min(1).max(4096).optional(),
  clientName: z.string().trim().min(1).max(128).optional(),
  clientRegistration: z.enum(['dcr', 'cimd']).optional(),
  scope: z.string().trim().max(512).optional(),
  callbackPort: z.number().int().min(1024).max(65535).optional(),
});

export const authSchema = z.enum(['auto', 'none', 'bearer', 'apiKey', 'headers', 'oauth']);
export const urlTransport = z.enum(['http', 'streamable-http', 'sse']);
export const networkSchema = z.enum(['auto', 'private']);

function normalizeImportedType(type: unknown): unknown {
  if (type === 'streamableHttp' || type === 'streamable_http') return 'streamable-http';
  return type;
}

export function detectInstalledAuthMethod(server: McpServerConfig): AuthMethod {
  const entries = Object.entries(server.headers ?? {});
  if (entries.length === 1) {
    const [name, value] = entries[0]!;
    if (name.toLowerCase() === 'authorization') {
      const isBearer = typeof value === 'string'
        ? /^Bearer\s+/i.test(value)
        : typeof value === 'object' && value !== null && 'xopcSecretRef' in value
          && /^Bearer\s+/i.test(value.xopcSecretRef.prefix ?? '');
      return isBearer ? 'bearer' : 'headers';
    }
    return 'apiKey';
  }
  if (entries.length > 1) return 'headers';
  if (server.oauth) return 'oauth';
  return 'bearer';
}

const envName = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const isProcessText = (value: string) => !value.includes('\0') && !value.includes('\r') && !value.includes('\n');
const executionSchema = z.object({
  command: z.string().trim().min(1).max(1024).refine(isProcessText),
  args: z.array(z.string().max(4096).refine(value => !value.includes('\0'))).max(64).optional(),
  cwd: z.string().trim().max(2048).refine(isProcessText).optional(),
});

const commonImportKeys = ['type', 'displayName', 'description', 'timeout', 'exposure', 'toolExposure', 'enabled'];
const httpImportKeys = [...commonImportKeys, 'url', 'headers', 'oauth', 'network'];
const stdioImportKeys = [...commonImportKeys, 'command', 'args', 'cwd', 'env'];

export type McpSetupHost = { allowStdio: boolean; workspace: string; publicOrigin?: string };
export type AuthMethod = z.infer<typeof authSchema>;
export type Candidate = {
  id: string;
  name: string;
  server: McpServerConfig & { displayName: string };
};
export type InstalledTarget = {
  id: string;
  serverId: string;
  name: string;
  server: McpServerConfig;
  method: 'auto' | 'oauth';
  guide?: Pick<Panel, 'steps' | 'links'>;
};
export type Phase = 'preview' | 'review' | 'auth' | 'retry' | 'oauth' | 'oauth-settings' | 'authorizing' | 'verified' | 'saved';
export type Flow = {
  id: string;
  owner: string;
  callbackTarget: MobileMcpCallbackTarget;
  phase: Phase;
  revision: number;
  busy: boolean;
  timer?: ReturnType<typeof setTimeout>;
  candidates?: Candidate[];
  unsupported?: number;
  selected?: Candidate;
  candidate?: Candidate;
  installed?: InstalledTarget;
  method?: AuthMethod;
  reviewed?: boolean;
  draftId?: string;
  toolCount?: number;
  receipt?: { action: string; revision: number; panel: Panel };
  rejectedHeaders?: boolean;
  relayDispose?: () => void;
  hasCallbackRelay?: boolean;
};

export function isManagedSetup(flow: Flow): boolean {
  return isManagedConnectorServer(flow.installed?.server);
}

export function serverAddress(
  value: unknown,
  network: z.infer<typeof networkSchema>,
  t: Translator,
): { url: string; xopcPrivateNetwork: boolean } {
  const parsed = z.url().max(2048).safeParse(typeof value === 'string' ? value.trim() : value);
  if (parsed.success) {
    const url = new URL(parsed.data);
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash) {
      const privateNetwork = network === 'private' || url.protocol === 'http:' || suggestsPrivateMcpHostname(url.hostname);
      if (privateNetwork ? isPrivateMcpTarget(url) : isPublicMcpTarget(url)) {
        return { url: url.href, xopcPrivateNetwork: privateNetwork };
      }
    }
  }
  throw new McpDraftError(400, t(
    '请输入公共 HTTPS 或 Gateway 内网 HTTP(S) 地址。地址中请勿包含账号、查询参数或片段。',
    'Enter a public HTTPS or Gateway-private HTTP(S) address without credentials, query parameters, or a fragment.',
  ));
}

export function environment(entries: [string, string][], t: Translator): Record<string, string> {
  const names = new Set<string>();
  return Object.fromEntries(entries.filter(([name, value]) => name.trim() || value).map(([name, value]) => {
    const key = name.trim();
    const normalized = key.toUpperCase();
    if (entries.length > 32 || !envName.test(key) || key.length > 128 || value.length > 4096 || value.includes('\0') ||
        ['__PROTO__', 'CONSTRUCTOR', 'PROTOTYPE'].includes(normalized) || names.has(normalized)) {
      throw new McpDraftError(400, t('请检查环境变量名称、值及重复项。', 'Check the environment variable names, values, and duplicates.'));
    }
    names.add(normalized);
    return [key, value];
  }));
}

export function keyValueRows(raw: string | undefined, t: Translator): [string, string][] {
  let input: unknown;
  try { input = raw ? JSON.parse(raw) : []; } catch { input = undefined; }
  const parsed = z.array(z.tuple([z.string(), z.string()])).safeParse(input);
  if (!parsed.success) throw new McpDraftError(400, t('请检查键值配置。', 'Check the name and value pairs.'));
  return parsed.data.map(([name, value]): [string, string] => [name!, value!]);
}

export function headerMap(entries: [string, string][], t: Translator): Record<string, string> {
  const seen = new Set<string>();
  if (!entries.length || entries.length > 16) {
    throw new McpDraftError(400, t('请填写 1 至 16 个请求头。', 'Enter between 1 and 16 request headers.'));
  }
  return Object.fromEntries(entries.map(([key, raw]) => {
    const name = key.trim();
    const value = raw.trim();
    const normalized = name.toLowerCase();
    try {
      validateHeaderName(name);
      validateHeaderValue(name, value);
      if (name.length > 128 || value.length > 4096 || !value || seen.has(normalized) || transportHeaders.has(normalized) ||
          ['__proto__', 'constructor', 'prototype'].includes(normalized)) throw new Error();
    } catch {
      throw new McpDraftError(400, t('请检查请求头的名称、值及重复项。', 'Check the header names, values, and duplicates.'));
    }
    seen.add(normalized);
    return [name, value];
  }));
}

export function bearerHeaders(raw: string | undefined, t: Translator): Record<string, string> {
  const token = raw?.trim().replace(/^Bearer\s+/i, '') ?? '';
  if (!/^[!-~]+$/.test(token) || token.length > 4096) {
    throw new McpDraftError(400, t('请输入服务商提供的 Bearer 令牌。', 'Enter the Bearer token provided by the service.'));
  }
  return { Authorization: `Bearer ${token}` };
}

function importedHeaderEntries(value: unknown, t: Translator): [string, string][] {
  const parsed = z.record(z.string(), z.string()).safeParse(value);
  if (!parsed.success) throw new McpDraftError(400, t('请求头的值应为文本。', 'Header values must be text.'));
  return Object.entries(parsed.data);
}

export function assertOAuthHeaders(headers: McpServerConfig['headers'], t: Translator): void {
  if (hasMcpAuthorizationHeader(headers)) {
    throw new McpDraftError(400, t('OAuth 配置不能同时指定 Authorization 请求头。', 'An OAuth configuration cannot also specify an Authorization header.'));
  }
}

function candidateId(label: string, identity: string, importId: string): string {
  if (/^[a-zA-Z0-9_-]{1,64}$/.test(importId) && !['__proto__', 'constructor', 'prototype'].includes(importId.toLowerCase())) return importId;
  const slug = label.replace(/[^a-zA-Z0-9-]/g, '-').slice(0, 42);
  const hash = createHash('sha256').update(importId ? JSON.stringify([identity, importId]) : identity).digest('hex').slice(0, 12);
  return slug + '-' + hash;
}

export function linkCandidate(
  address: ReturnType<typeof serverAddress>,
  name: string,
  overrides: Partial<McpServerConfig> = {},
  importId = '',
): Candidate {
  const { url, xopcPrivateNetwork } = address;
  const host = new URL(url).hostname;
  const displayName = name || host;
  return {
    id: candidateId(host, url, importId),
    name: displayName,
    server: {
      type: 'http', ...overrides, url, displayName, xopcPublicOnly: !xopcPrivateNetwork, xopcPrivateNetwork,
    },
  };
}

export function stdioCandidate(
  execution: unknown,
  name: string,
  host: McpSetupHost,
  t: Translator,
  overrides: Partial<McpServerConfig> = {},
  env?: Record<string, string>,
  importId = '',
): Candidate {
  const parsed = executionSchema.safeParse(execution);
  if (!parsed.success) throw new McpDraftError(400, t('请检查可执行程序、参数和工作目录。', 'Check the executable, arguments, and working directory.'));
  const { command, args = [], cwd } = parsed.data;
  const directory = resolve(host.workspace, cwd || '.');
  const executable = basename(command.replaceAll('\\', '/'));
  const displayName = name || executable || command;
  const signature = JSON.stringify([command, args, directory]);
  return {
    id: candidateId(executable || 'stdio', signature, importId),
    name: displayName,
    server: { ...overrides, type: 'stdio', command, args, cwd: directory, env, displayName, xopcManagedStdio: true },
  };
}

export function importCandidates(
  raw: string | undefined,
  host: McpSetupHost,
  t: Translator,
): { candidates: Candidate[]; unsupported: number } {
  let input: unknown;
  try { input = JSON.parse(raw ?? ''); }
  catch { throw new McpDraftError(400, t('JSON 格式有误，请检查后重试。', 'The JSON is invalid. Check the syntax and try again.')); }
  if (!isRecord(input)) throw new McpDraftError(400, t('请粘贴一个 MCP 配置对象。', 'Paste an MCP configuration object.'));
  const collection = input.mcpServers ?? (isRecord(input.mcp) ? input.mcp.servers : undefined) ?? input.servers;
  if (collection !== undefined && !isRecord(collection)) {
    throw new McpDraftError(400, t('服务列表必须是 JSON 对象。', 'The server list must be a JSON object.'));
  }
  const entries = collection ? Object.entries(collection) : [['', input] as const];
  const candidates: Candidate[] = [];
  let firstError: unknown;
  for (const [key, item] of entries) {
    try {
      if (!isRecord(item)) throw new McpDraftError(400, t('每个服务都需要一个配置对象。', 'Each server needs a configuration object.'));
      const { type: rawType, displayName, description, timeout, exposure, toolExposure, enabled } = item;
      const type = normalizeImportedType(rawType);
      const stdio = Object.hasOwn(item, 'command') || type === 'stdio';
      if (Object.keys(item).some(field => !(stdio ? stdioImportKeys : httpImportKeys).includes(field)) ||
          type !== undefined && (stdio ? type !== 'stdio' : !urlTransport.safeParse(type).success)) {
        throw new McpDraftError(400, t('此配置包含不兼容的传输方式或字段。', 'This configuration mixes incompatible transports or fields.'));
      }
      const assignedName = z.string().trim().max(64).safeParse(displayName ?? key.slice(0, 64));
      if (!assignedName.success) throw new McpDraftError(400, t('请检查服务名称。', 'Check the server name.'));
      const shared = { description, timeout, exposure, toolExposure, enabled };
      if (stdio) {
        const base = McpServerSchema.safeParse({ ...shared, command: item.command, type: 'stdio' });
        if (!base.success) throw new McpDraftError(400, t('请检查命令服务配置。', 'Check the stdio server configuration.'));
        const rawEnv = z.record(z.string(), z.string()).optional().safeParse(item.env);
        if (!rawEnv.success) throw new McpDraftError(400, t('环境变量的值应为文本。', 'Environment variable values must be text.'));
        const env = rawEnv.data ? environment(Object.entries(rawEnv.data), t) : undefined;
        candidates.push(stdioCandidate(item, assignedName.data, host, t, base.data, env, key));
        continue;
      }
      const network = networkSchema.safeParse(item.network ?? 'auto');
      if (!network.success) throw new McpDraftError(400, t('请检查网络范围。', 'Check the network scope.'));
      const address = serverAddress(item.url, network.data, t);
      const base = McpServerSchema.safeParse({ ...shared, url: address.url, type });
      const oauthConfig = oauthSchema.optional().safeParse(item.oauth);
      if (!base.success || !oauthConfig.success) {
        throw new McpDraftError(400, t('请检查配置字段和 OAuth 设置。', 'Check the configuration fields and OAuth settings.'));
      }
      const headerEntries = item.headers === undefined ? [] : importedHeaderEntries(item.headers, t);
      const staticHeaders = headerEntries.length ? headerMap(headerEntries, t) : undefined;
      if (oauthConfig.data) assertOAuthHeaders(staticHeaders, t);
      candidates.push(linkCandidate(address, assignedName.data, {
        ...base.data, type: base.data.type ?? 'http', headers: staticHeaders, oauth: oauthConfig.data,
      }, key));
    } catch (error) {
      if (!(error instanceof McpDraftError)) throw error;
      firstError ??= error;
    }
  }
  if (!candidates.length) {
    throw firstError ?? new McpDraftError(400, t('配置中没有可添加的服务。', 'The configuration has no servers to add.'));
  }
  return { candidates, unsupported: entries.length - candidates.length };
}

export function assertMobileStdioAllowed(allowed: boolean, t: Translator): void {
  if (!allowed) throw new McpDraftError(409, t(
    '请由 Gateway 管理员运行 xopc config set gateway.mobileMcpAllowStdio true，启用移动端命令启动。',
    'Ask the Gateway administrator to run xopc config set gateway.mobileMcpAllowStdio true to enable mobile command launch.',
  ));
}

export function browserAuthorizationUrl(raw: string, server?: McpServerConfig): string | undefined {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password) return;
    if (server?.xopcPrivateNetwork && typeof server.url === 'string' && new URL(server.url).origin === url.origin) {
      return isPrivateMcpTarget(url) ? url.href : undefined;
    }
    return isPublicMcpTarget(url) ? url.href : undefined;
  } catch { return undefined; }
}
