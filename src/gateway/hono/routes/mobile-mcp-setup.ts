import { createHash, randomUUID } from 'node:crypto';
import { validateHeaderName, validateHeaderValue } from 'node:http';
import { basename, resolve } from 'node:path';

import { z } from 'zod';

import { hasMcpAuthorizationHeader } from '../../../agent/mcp/authentication.js';
import { McpDraftError, type McpConnectionDrafts } from '../../../agent/mcp/connection-drafts.js';
import type { McpAuthorization, McpConnectionProbe } from '../../../agent/mcp/connection-setup.js';
import { registerMobileMcpCallbackRelay } from '../../../agent/mcp/mobile-oauth-relay.js';
import { isPrivateMcpTarget, isPublicMcpTarget, suggestsPrivateMcpHostname } from '../../../agent/mcp/network-policy.js';
import { McpServerSchema, type McpServerConfig } from '../../../config/schema.js';
import { isManagedConnectorServer } from '../../../connectors/materialize.js';
import { isRecord } from '../../../utils/is-record.js';
import {
  useCapability,
  type Command,
  type Field,
  type Panel,
  type PanelAction,
  type Translator,
} from './mobile-capability-panels/types.js';

const TTL_MS = 10 * 60_000;
const transportHeaders = new Set([
  'accept', 'connection', 'content-length', 'content-type', 'expect', 'host', 'keep-alive', 'last-event-id',
  'mcp-protocol-version', 'mcp-session-id', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade',
]);
const oauthSchema = z.strictObject({
  clientId: z.string().trim().min(1).max(512).optional(),
  clientSecret: z.string().trim().min(1).max(4096).optional(),
  clientName: z.string().trim().min(1).max(128).optional(),
  clientRegistration: z.enum(['dcr', 'cimd']).optional(),
  scope: z.string().trim().max(512).optional(),
  callbackPort: z.number().int().min(1024).max(65535).optional(),
});
const authSchema = z.enum(['auto', 'none', 'bearer', 'apiKey', 'headers', 'oauth']);
const urlTransport = z.enum(['http', 'streamable-http', 'sse']);
const networkSchema = z.enum(['auto', 'private']);

function normalizeImportedType(type: unknown): unknown {
  if (type === 'streamableHttp' || type === 'streamable_http') return 'streamable-http';
  return type;
}

function detectInstalledAuthMethod(server: McpServerConfig): AuthMethod {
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

type AuthMethod = z.infer<typeof authSchema>;
type Candidate = {
  id: string;
  name: string;
  server: McpServerConfig & { displayName: string };
};
type InstalledTarget = {
  id: string; serverId: string; name: string; server: McpServerConfig; method: 'auto' | 'oauth';
  guide?: Pick<Panel, 'steps' | 'links'>;
};
type Phase = 'preview' | 'review' | 'auth' | 'retry' | 'oauth' | 'oauth-settings' | 'authorizing' | 'verified' | 'saved';
type Flow = {
  id: string;
  owner: string;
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

function serverAddress(value: unknown, network: z.infer<typeof networkSchema>, t: Translator): { url: string; xopcPrivateNetwork: boolean } {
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

function environment(entries: [string, string][], t: Translator): Record<string, string> {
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

function keyValueRows(raw: string | undefined, t: Translator): [string, string][] {
  let input: unknown;
  try { input = raw ? JSON.parse(raw) : []; } catch { input = undefined; }
  const parsed = z.array(z.tuple([z.string(), z.string()])).safeParse(input);
  if (!parsed.success) throw new McpDraftError(400, t('请检查键值配置。', 'Check the name and value pairs.'));
  return parsed.data.map(([name, value]): [string, string] => [name!, value!]);
}

function headerMap(entries: [string, string][], t: Translator): Record<string, string> {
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

function bearerHeaders(raw: string | undefined, t: Translator): Record<string, string> {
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

function assertOAuthHeaders(headers: McpServerConfig['headers'], t: Translator): void {
  if (hasMcpAuthorizationHeader(headers)) {
    throw new McpDraftError(400, t('OAuth 配置不能同时指定 Authorization 请求头。', 'An OAuth configuration cannot also specify an Authorization header.'));
  }
}

function isManagedSetup(flow: Flow): boolean {
  return isManagedConnectorServer(flow.installed?.server);
}

function candidateId(label: string, identity: string, importId: string): string {
  if (/^[a-zA-Z0-9_-]{1,64}$/.test(importId) && !['__proto__', 'constructor', 'prototype'].includes(importId.toLowerCase())) return importId;
  const slug = label.replace(/[^a-zA-Z0-9-]/g, '-').slice(0, 42);
  const hash = createHash('sha256').update(importId ? JSON.stringify([identity, importId]) : identity).digest('hex').slice(0, 12);
  return slug + '-' + hash;
}

function linkCandidate(address: ReturnType<typeof serverAddress>, name: string, overrides: Partial<McpServerConfig> = {}, importId = ''): Candidate {
  const { url, xopcPrivateNetwork } = address;
  const host = new URL(url).hostname;
  const displayName = name || host;
  return { id: candidateId(host, url, importId), name: displayName, server: {
    type: 'http', ...overrides, url, displayName, xopcPublicOnly: !xopcPrivateNetwork, xopcPrivateNetwork,
  } };
}

function stdioCandidate(execution: unknown, name: string, host: McpSetupHost, t: Translator,
  overrides: Partial<McpServerConfig> = {}, env?: Record<string, string>, importId = ''): Candidate {
  const parsed = executionSchema.safeParse(execution);
  if (!parsed.success) throw new McpDraftError(400, t('请检查可执行程序、参数和工作目录。', 'Check the executable, arguments, and working directory.'));
  const { command, args = [], cwd } = parsed.data;
  const directory = resolve(host.workspace, cwd || '.');
  const executable = basename(command.replaceAll('\\', '/'));
  const displayName = name || executable || command;
  const signature = JSON.stringify([command, args, directory]);
  return { id: candidateId(executable || 'stdio', signature, importId), name: displayName,
    server: { ...overrides, type: 'stdio', command, args, cwd: directory, env, displayName, xopcManagedStdio: true } };
}

function importCandidates(raw: string | undefined, host: McpSetupHost, t: Translator): { candidates: Candidate[]; unsupported: number } {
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

function entry(t: Translator, options: {
  candidate?: Candidate;
  method?: AuthMethod;
  message?: string;
  allowStdio?: boolean;
} = {}): Panel {
  const server = options.candidate?.server;
  return {
    message: options.message,
    fields: [
      { id: 'target', label: t('服务链接或 JSON 配置', 'Server URL or JSON'), type: 'multiline', format: 'url',
        required: true, retain: true, pasteable: true,
        value: typeof server?.url === 'string' ? server.url : '',
        hint: 'https://example.com/mcp',
        description: t('粘贴远程 MCP 地址或 JSON 配置片段，协议和认证方式会自动识别。',
          'Paste a remote MCP URL or JSON snippet. Transport and authentication are detected automatically.') },
      { id: 'id', label: t('名称（选填）', 'Name (optional)'), type: 'text', value: options.candidate?.name ?? '',
        hint: t('默认使用服务域名', 'Defaults to the server domain'), advanced: true },
      { id: 'authMethod', label: t('认证方式', 'Authentication'), type: 'select', value: options.method ?? 'auto',
        advanced: true, options: authOptions(t),
        description: t(
          '支持自动探测、OAuth、Bearer Token、API Key 或自定义请求头（如 Authorization 及扩展头）。',
          'Supports auto-detection, OAuth, Bearer Token, API Key, or custom request headers (such as Authorization and extra headers).',
        ) },
      { id: 'token', label: 'Access Token / Bearer Token', type: 'secret', pasteable: true, advanced: true,
        hint: t('粘贴服务商提供的令牌', 'Paste the token from your provider'),
        description: t(
          '将作为 Authorization: Bearer <token> 请求头发送。如需同时配置其他请求头，请切换为「自定义请求头」。',
          'Sent as Authorization: Bearer <token>. Switch to Custom request headers to send additional headers too.',
        ),
        visibleWhen: { field: 'authMethod', value: 'bearer' } },
      { id: 'apiKeyHeader', label: t('请求头名称', 'Header name'), type: 'text', advanced: true,
        value: 'X-API-Key', hint: 'X-API-Key',
        visibleWhen: { field: 'authMethod', value: 'apiKey' } },
      { id: 'apiKey', label: 'API Key', type: 'secret', pasteable: true, advanced: true,
        visibleWhen: { field: 'authMethod', value: 'apiKey' } },
      { id: 'requestHeaders', label: t('请求头', 'Request headers'), type: 'headers', advanced: true,
        keyLabel: t('请求头名称', 'Header name'), valueLabel: t('请求头值', 'Header value'),
        keyPlaceholder: 'Authorization', addLabel: t('添加请求头', 'Add header'), maxItems: 16,
        description: t(
          '可填写 Authorization（如 Bearer <token>）及其他自定义请求头，值会加密保存在 Gateway。',
          'Enter Authorization (e.g. Bearer <token>) and any custom headers. Values are stored encrypted on the Gateway.',
        ),
        visibleWhen: { field: 'authMethod', value: 'headers' } },
      { id: 'transport', label: t('传输协议', 'Transport'), type: 'select', value: server?.type === 'sse' ? 'sse' : 'http',
        advanced: true, options: [
          { id: 'http', label: 'Streamable HTTP' }, { id: 'sse', label: t('旧版 SSE', 'Legacy SSE') },
        ] },
      { id: 'network', label: t('网络范围', 'Network scope'), type: 'select', value: server?.xopcPrivateNetwork ? 'private' : 'auto',
        advanced: true, options: [
          { id: 'auto', label: t('自动识别', 'Detect automatically') }, { id: 'private', label: t('Gateway 内网', 'Gateway private network') },
        ] },
      ...(options.allowStdio ? [
        { id: 'command', label: t('电脑端命令（选填）', 'Host command (optional)'), type: 'text' as const, format: 'code' as const,
          value: server?.command ?? '', hint: 'npx / uvx / node', advanced: true },
        { id: 'args', label: t('命令参数（选填）', 'Command arguments (optional)'), type: 'multiline' as const, format: 'code' as const,
          value: server?.args?.join('\n') ?? '', hint: t('每行一个参数', 'One argument per line'), advanced: true },
        { id: 'cwd', label: t('工作目录（选填）', 'Working directory (optional)'), type: 'text' as const, format: 'code' as const,
          value: server?.cwd ?? '', hint: t('默认使用 Gateway 工作区', 'Defaults to the Gateway workspace'), advanced: true },
        { id: 'mcp-env', label: t('环境变量（选填）', 'Environment variables (optional)'), type: 'headers' as const, retain: true,
          keyLabel: t('变量名', 'Variable name'), valueLabel: t('变量值', 'Variable value'),
          keyPlaceholder: 'API_KEY', addLabel: t('添加变量', 'Add variable'), maxItems: 32, advanced: true },
      ] : []),
    ],
    advancedLabel: t('高级选项', 'Advanced options'),
    detailsLabel: t('连接与数据说明', 'Connection and data'),
    details: t('检查由 Gateway 执行，验证通过后自动启用。使用工具时，任务数据可能发送给服务。',
      'The Gateway checks and enables the connection once verified. Tool calls may send task data to the service.'),
    actions: [
      { id: 'connect', label: t('连接', 'Connect') },
      ...(options.allowStdio ? [{ id: 'review-command', label: t('审阅命令并连接', 'Review command'), advanced: true }] : []),
    ],
  };
}

function authOptions(t: Translator): NonNullable<Field['options']> {
  return [
    { id: 'auto', label: t('自动探测', 'Detect automatically') },
    { id: 'oauth', label: t('OAuth 浏览器授权', 'OAuth in browser') },
    { id: 'bearer', label: 'Bearer Token' },
    { id: 'apiKey', label: 'API Key' },
    { id: 'headers', label: t('自定义请求头', 'Custom request headers') },
    { id: 'none', label: t('无需认证', 'No authentication') },
  ];
}

function backAction(t: Translator): PanelAction {
  return { id: 'edit', label: t('返回', 'Back') };
}

function reviewSummary(candidate: Candidate | undefined, t: Translator): Partial<Panel> {
  if (!candidate) return {};
  const { server } = candidate;
  const transport = server.type === 'sse' ? t('旧版 SSE', 'Legacy SSE') : 'Streamable HTTP';
  const network = server.xopcPrivateNetwork ? t('Gateway 内网', 'Gateway private network') : transport;
  return { headline: candidate.name, subtitle: typeof server.url === 'string'
    ? `${server.url} · ${network}${server.xopcPrivateNetwork && server.type === 'sse' ? ` · ${transport}` : ''}`
    : t('在 Gateway 上运行 · stdio', 'Runs on the Gateway · stdio') };
}

export function createMobileMcpSetup(drafts: McpConnectionDrafts, readHost: () => McpSetupHost,
  publish: (owner: string, draftId: string, enable: boolean, stdio: boolean, t: Translator) => ReturnType<McpConnectionDrafts['commit']>) {
  const flows = new Map<string, Flow>();

  function clearRelay(flow: Flow) {
    flow.relayDispose?.();
    flow.relayDispose = undefined;
    flow.hasCallbackRelay = false;
  }

  function clearDraft(flow: Flow) {
    clearRelay(flow);
    if (flow.draftId) drafts.remove(flow.owner, flow.draftId);
    flow.draftId = undefined;
    flow.toolCount = undefined;
  }

  function renew(flow: Flow, expiresAt = Date.now() + TTL_MS) {
    clearTimeout(flow.timer);
    flow.timer = setTimeout(() => {
      if (flow.busy) { renew(flow, Date.now() + 1000); return; }
      clearDraft(flow);
      flows.delete(flow.id);
    }, Math.max(1, expiresAt - Date.now()));
    flow.timer.unref();
  }

  function newFlow(owner: string, t: Translator): Flow {
    const owned = [...flows.values()].filter(flow => flow.owner === owner);
    if (owned.filter(flow => flow.phase !== 'saved').length >= 8) {
      const idle = owned.find(flow => !flow.busy && flow.phase !== 'authorizing' && flow.phase !== 'saved');
      if (idle) {
        clearTimeout(idle.timer);
        clearDraft(idle);
        flows.delete(idle.id);
      }
    }
    if (flows.size >= 100 || [...flows.values()].filter(flow => flow.owner === owner && flow.phase !== 'saved').length >= 8) {
      throw new McpDraftError(429, t('未完成的配置过多，请稍后重试。', 'Too many unfinished configurations. Try again shortly.'));
    }
    const id = randomUUID();
    const flow: Flow = { id, owner, phase: 'preview', revision: 1, busy: false };
    flows.set(id, flow);
    renew(flow);
    return flow;
  }

  function preview(flow: Flow, t: Translator): Panel {
    const candidates = flow.candidates ?? [];
    const skipped = flow.unsupported ?? 0;
    return {
      flow: flow.id,
      headline: t('选择要连接的服务', 'Choose a server'),
      message: skipped
        ? t(`发现 ${candidates.length} 个服务，另有 ${skipped} 项暂不支持。`, `Found ${candidates.length} servers. ${skipped} other entries are unsupported on mobile.`)
        : t(`发现 ${candidates.length} 个服务，选择一个即可连接。`, `Found ${candidates.length} servers. Select one to connect.`),
      fields: [{ id: 'selection', label: t('服务', 'Server'), type: 'select',
        value: String(Math.max(0, candidates.indexOf(flow.selected ?? candidates[0]))), options: candidates.map((item, index) => ({
          id: String(index),
          label: `${item.name} · ${typeof item.server.url === 'string' ? item.server.url.replace(/^https?:\/\//, '').slice(0, 112)
            : t('命令启动', 'Command')}`,
        })) }],
      actions: [{ id: 'select', label: t('连接所选服务', 'Connect selected') }, backAction(t)],
    };
  }

  function needsAuth(flow: Flow, t: Translator, message?: string): Panel {
    flow.phase = 'auth';
    const initial = flow.method && flow.method !== 'auto' && flow.method !== 'oauth'
      ? flow.method : flow.rejectedHeaders ? 'headers' : 'bearer';
    const apiKey = { field: 'method', value: 'apiKey' };
    const previousKeyHeader = flow.method === 'apiKey' ? Object.keys(flow.candidate?.server.headers ?? {})[0] : undefined;
    return {
      flow: flow.id,
      ...connectionSummary(flow, t),
      message: message ?? t('输入访问密钥即可完成连接。', 'Enter your access key to finish connecting.'),
      fields: [
        { id: 'method', label: t('认证方式', 'Authentication'), type: 'select', required: true, value: initial, options: authOptions(t),
          description: t(
            '支持 Bearer Token、API Key、自定义请求头（如 Authorization 及扩展头）或 OAuth。',
            'Supports Bearer Token, API Key, custom headers (such as Authorization and extra headers), or OAuth.',
          ) },
        { id: 'token', label: 'Access Token / Bearer Token', type: 'secret', required: true, pasteable: true,
          hint: t('粘贴服务商提供的令牌', 'Paste the token from your provider'),
          description: t(
            '将作为 Authorization: Bearer <token> 请求头发送。如需同时配置其他请求头，请切换为「自定义请求头」。',
            'Sent as Authorization: Bearer <token>. Switch to Custom request headers to send additional headers too.',
          ),
          visibleWhen: { field: 'method', value: 'bearer' } },
        { id: 'apiKeyHeader', label: t('请求头名称', 'Header name'), type: 'text', required: true,
          value: previousKeyHeader ?? 'X-API-Key', hint: 'X-API-Key', visibleWhen: apiKey },
        { id: 'apiKey', label: 'API Key', type: 'secret', required: true, pasteable: true, visibleWhen: apiKey },
        { id: 'requestHeaders', label: t('请求头', 'Request headers'), type: 'headers',
          keyLabel: t('请求头名称', 'Header name'), valueLabel: t('请求头值', 'Header value'),
          keyPlaceholder: 'Authorization', addLabel: t('添加请求头', 'Add header'), maxItems: 16,
          description: t(
            '可填写 Authorization（如 Bearer <token>）及其他自定义请求头，值会加密保存在 Gateway。',
            'Enter Authorization (e.g. Bearer <token>) and any custom headers. Values are stored encrypted on the Gateway.',
          ),
          visibleWhen: { field: 'method', value: 'headers' } },
      ],
      actions: [
        { id: 'verify', label: flow.installed ? t('验证并保存', 'Verify and save') : t('验证并连接', 'Verify and connect') },
        backAction(t),
      ],
    };
  }

  function oauthReady(flow: Flow, t: Translator, message?: string): Panel {
    flow.phase = 'oauth';
    return { flow: flow.id, ...connectionSummary(flow, t),
      message: message ?? t('在服务商页面登录授权后即可完成连接。', 'Sign in with the provider to finish connecting.'),
      actions: [
        { id: 'authorize', label: t('打开浏览器授权', 'Authorize in browser') },
        { id: 'oauth-settings', label: t('OAuth 客户端设置', 'OAuth client settings'), advanced: true },
        ...(!isManagedSetup(flow) ? [{ id: 'change-auth', label: t('改用访问密钥', 'Use access key instead'), advanced: true }] : []),
        backAction(t),
      ] };
  }

  function connectionSummary(flow: Flow, t: Translator): Partial<Panel> {
    return flow.installed ? { headline: flow.installed.name, ...flow.installed.guide } : reviewSummary(flow.candidate, t);
  }

  function oauthSettings(flow: Flow, t: Translator): Panel {
    flow.phase = 'oauth-settings';
    const oauth = flow.candidate!.server.oauth;
    return { flow: flow.id, ...connectionSummary(flow, t),
      message: t('仅当服务商要求预注册客户端时填写。', 'Only needed if the provider requires a pre-registered OAuth client.'),
      fields: [
        { id: 'oauthClientId', label: t('客户端 ID', 'Client ID'), type: 'text', format: 'code', value: oauth?.clientId, pasteable: true },
        { id: 'oauthClientSecret', label: t('客户端密钥', 'Client secret'), type: 'secret', pasteable: true,
          hint: oauth?.clientSecret ? t('留空保留已配置的密钥', 'Leave blank to keep the configured secret') : undefined },
        { id: 'oauthScope', label: t('权限范围', 'Scope'), type: 'text', format: 'code', value: oauth?.scope },
        { id: 'oauthCallbackPort', label: t('本地回调端口', 'Local callback port'), type: 'text', format: 'code',
          value: oauth?.callbackPort?.toString(), hint: '1024–65535',
          description: t('如服务商要求固定回调地址，请注册 http://127.0.0.1:<端口>/callback。', 'If required, register http://127.0.0.1:<port>/callback.') },
        ...(!isManagedSetup(flow) ? [{
          id: 'requestHeaders', label: t('附加请求头', 'Additional request headers'), type: 'headers' as const,
          description: t('留空保留已配置的请求头。Authorization 由 OAuth 提供。', 'Leave blank to keep existing headers. OAuth supplies Authorization.'),
          keyLabel: t('请求头名称', 'Header name'), valueLabel: t('请求头值', 'Header value'),
          addLabel: t('添加请求头', 'Add header'), maxItems: 16,
        }] : []),
      ],
      actions: [{ id: 'save-oauth-settings', label: t('应用并授权', 'Apply and authorize') },
        { id: 'back-to-oauth', label: t('返回授权', 'Back to authorization') }, backAction(t)] };
  }

  async function completeAndSave(flow: Flow, t: Translator, toolCount: number): Promise<Panel> {
    const candidate = flow.candidate!;
    const enable = candidate.server.enabled !== false;
    const result = await publish(flow.owner, flow.draftId!, enable, candidate.server.type === 'stdio', t);
    clearRelay(flow);
    const remaining = flow.candidates?.filter(item => item.id !== candidate.id) ?? [];
    const targetName = flow.installed?.name ?? candidate.name;
    const targetId = flow.installed?.serverId ?? candidate.id;
    const message = result.reloadRequired
      ? t('连接已保存，重启网关后生效。', 'Connection saved. Restart the Gateway to apply it.')
      : !enable
        ? t('连接已添加 · 已停用', 'Connection added · Disabled')
        : toolCount > 0
          ? t(`已连接 · 发现 ${toolCount} 个工具`, `Connected · ${toolCount} tools found`)
          : t('已连接 · 暂未发现工具', 'Connected · No tools found');
    const saved: Panel = {
      flow: flow.id,
      ...connectionSummary(flow, t),
      message,
      tone: 'success',
      ...(!result.reloadRequired && enable ? { chatPrompt: useCapability(targetName, targetId, t) } : {}),
      actions: [
        { id: 'done', label: t('完成', 'Done'), dismiss: true },
        ...(remaining.length ? [{ id: 'add-another', label: t('继续添加其他服务', 'Add another server') }] : []),
      ],
    };
    flow.phase = 'saved';
    flow.toolCount = toolCount;
    flow.candidate = undefined;
    flow.selected = undefined;
    flow.candidates = remaining.length ? remaining : undefined;
    flow.draftId = undefined;
    renew(flow);
    return saved;
  }

  function retry(flow: Flow, t: Translator, result: McpConnectionProbe): Panel {
    flow.phase = 'retry';
    const stdio = flow.candidate?.server.type === 'stdio';
    const message = stdio
      ? t('程序未通过 MCP 检查。请核对 Gateway 上的可执行程序、工作目录和依赖。',
        'The program did not pass the MCP check. Verify the executable, working directory, and dependencies on the Gateway.')
      : result.errorCode === 'rate_limited'
      ? t('服务请求过于频繁，请稍后重试。', 'The service is rate limiting requests. Try again shortly.')
      : result.errorCode === 'not_found' || result.errorCode === 'invalid_response'
        ? t('此地址未返回有效的 MCP 响应，请核对服务地址。', 'This address did not return a valid MCP response. Check the URL.')
        : result.errorCode === 'access_denied'
          ? t('服务拒绝访问，请检查凭据或访问权限。', 'Access was denied. Check your credentials or access permissions.')
          : t('无法连接到此服务，请检查地址和网络后重试。', 'Could not reach this service. Check the URL and network, then try again.');
    return { flow: flow.id, ...connectionSummary(flow, t), message,
      actions: [{ id: 'retry', label: stdio ? t('再次运行并连接', 'Run and connect again') : t('重试连接', 'Try again') }, backAction(t)] };
  }

  function review(flow: Flow, candidate: Candidate, t: Translator): Panel {
    flow.phase = 'review';
    const { server } = candidate;
    const stdio = server.type === 'stdio';
    const command = JSON.stringify([server.command, ...(server.args ?? [])]);
    const variables = Object.keys(server.env ?? {});
    const message = stdio
      ? t('确认后，Gateway 会在主机上启动下面的程序并自动完成连接。', 'Confirm to start the program on the Gateway host and connect.')
      : t('此地址由 Gateway 所在网络访问。localhost 指向 Gateway 主机。', 'The Gateway accesses this address from its own network. Localhost refers to the Gateway host.');
    const details = stdio ? [
      command, t(`工作目录  ${server.cwd}`, `Working directory  ${server.cwd}`),
      ...(variables.length ? [t(`环境变量  ${variables.join(', ')}`, `Environment variables  ${variables.join(', ')}`)] : []),
    ].join('\n') : undefined;
    return { flow: flow.id, ...reviewSummary(candidate, t), message,
      reviewText: details,
      actions: [{ id: 'confirm-check', label: stdio ? t('确认并连接', 'Confirm and connect') : t('确认内网连接', 'Confirm private connection') }, backAction(t)] };
  }

  function startAuthorization(flow: Flow, t: Translator): Promise<Panel> {
    clearRelay(flow);
    const publicOrigin = readHost().publicOrigin;
    let callbackRelayUrl: string | undefined;
    if (publicOrigin && flow.draftId) {
      const draftId = flow.draftId;
      const relay = registerMobileMcpCallbackRelay(publicOrigin, callbackUrl => {
        drafts.redirect(flow.owner, draftId, callbackUrl);
      });
      flow.relayDispose = relay.dispose;
      flow.hasCallbackRelay = true;
      callbackRelayUrl = relay.callbackRelayUrl;
    }
    const result = drafts.authorize(flow.owner, flow.draftId!, callbackRelayUrl ? { callbackRelayUrl } : undefined);
    return authorization(flow, t, result);
  }

  async function probe(flow: Flow, t: Translator): Promise<Panel> {
    if (flow.candidate?.server.type === 'stdio') assertMobileStdioAllowed(readHost().allowStdio, t);
    const result = await drafts.probe(flow.owner, flow.draftId!);
    if (result.state === 'connected') return await completeAndSave(flow, t, result.toolCount ?? 0);
    if (result.state === 'oauth_required' && flow.method === 'auto' && !isManagedSetup(flow) && flow.candidate) {
      const candidate = flow.candidate;
      flow.candidate = { ...candidate, server: { ...candidate.server, oauth: candidate.server.oauth ?? {} } };
      flow.method = 'oauth';
      return testDraft(flow, t);
    }
    if (result.state === 'oauth_required' || result.state === 'token_required' || result.state === 'auth_unknown' ||
        (flow.candidate?.server.url && result.errorCode === 'access_denied')) {
      const hasCredentials = Boolean(flow.candidate?.server.auth) || Object.keys(flow.candidate?.server.headers ?? {}).length > 0;
      if (isManagedSetup(flow)) {
        if (result.state === 'oauth_required') {
          flow.method = 'oauth';
          return await startAuthorization(flow, t);
        }
        return { flow: flow.id, ...connectionSummary(flow, t),
          message: t('连接需要有效凭据。请返回连接设置检查服务商配置。', 'The connection requires valid credentials. Return to connection settings and check the provider configuration.'),
          actions: [backAction(t)] };
      }
      flow.rejectedHeaders = hasCredentials;
      return needsAuth(flow, t, hasCredentials
        ? t('访问被拒绝，请检查密钥或切换认证方式。', 'Access was denied. Check your key or choose another authentication method.')
        : t('此服务需要访问密钥。粘贴密钥后即可完成连接。', 'This service requires an access key. Paste it below to connect.'));
    }
    return retry(flow, t, result);
  }

  async function start(flow: Flow, candidate: Candidate, method: AuthMethod, t: Translator): Promise<Panel> {
    flow.candidate = candidate;
    flow.method = method;
    flow.reviewed = false;
    if (candidate.server.type === 'stdio') assertMobileStdioAllowed(readHost().allowStdio, t);
    if (candidate.server.type === 'stdio' || candidate.server.xopcPrivateNetwork) return review(flow, candidate, t);
    return connect(flow, t);
  }

  async function connect(flow: Flow, t: Translator): Promise<Panel> {
    const method = flow.method;
    if ((method === 'apiKey' || method === 'headers' || method === 'bearer') && !flow.candidate?.server.headers) {
      return needsAuth(flow, t);
    }
    return testDraft(flow, t);
  }

  async function testDraft(flow: Flow, t: Translator): Promise<Panel> {
    const candidate = flow.candidate!;
    if ((candidate.server.type === 'stdio' || candidate.server.xopcPrivateNetwork) && !flow.reviewed) {
      throw new McpDraftError(409, t('请先审阅连接。', 'Review the connection first.'));
    }
    if (candidate.server.type === 'stdio') assertMobileStdioAllowed(readHost().allowStdio, t);
    if (flow.method === 'oauth') assertOAuthHeaders(candidate.server.headers, t);
    clearDraft(flow);
    flow.phase = 'retry';
    try {
      const draft = flow.installed
        ? await drafts.createInstalled(flow.owner, candidate.id, flow.installed.server, candidate.server)
        : await drafts.create(flow.owner, { serverId: candidate.id, server: candidate.server }, { protectCredentials: true });
      flow.draftId = draft.id;
      renew(flow, draft.expiresAt);
      return flow.method === 'oauth' ? await startAuthorization(flow, t) : await probe(flow, t);
    } catch (error) {
      if (flow.installed || !(error instanceof McpDraftError) || error.status !== 409) throw error;
      return { flow: flow.id, ...reviewSummary(candidate, t),
        message: t('此服务已添加，请返回修改地址或选择其他配置。', 'This server is already added. Go back to change the URL or select another configuration.'),
        actions: [backAction(t)] };
    }
  }

  async function authorization(flow: Flow, t: Translator, result: McpAuthorization): Promise<Panel> {
    if (result.state === 'connected') return await completeAndSave(flow, t, result.toolCount ?? 0);
    if (result.state === 'error' || result.state === 'cancelled') {
      clearRelay(flow);
      return oauthReady(flow, t, result.errorCode === 'client_registration_failed'
        ? t('服务商拒绝了自动客户端注册，请在「OAuth 客户端设置」填写服务商提供的客户端 ID。',
          'The provider rejected automatic client registration. Enter an approved client ID in OAuth client settings.')
        : t('授权未完成，可以重试或返回。', 'Authorization did not finish. Try again or go back.'));
    }
    flow.phase = 'authorizing';
    let authorizationUrl: string | undefined;
    if (result.authorizationUrl) {
      authorizationUrl = browserAuthorizationUrl(result.authorizationUrl, flow.candidate?.server);
      if (!authorizationUrl) {
        clearRelay(flow);
        drafts.cancelAuthorization(flow.owner, flow.draftId!);
        return oauthReady(flow, t, t('服务未提供可用的授权链接。', 'The provider did not return a usable authorization link.'));
      }
    }
    const needsManualCallbackFallback = Boolean(result.acceptsRedirect && !flow.hasCallbackRelay);
    return {
      flow: flow.id,
      ...connectionSummary(flow, t),
      authorizationUrl,
      autoOpen: true,
      pollAction: 'status',
      message: authorizationUrl
        ? flow.hasCallbackRelay
          ? t('请在浏览器中完成授权，授权后会自动返回并启用连接。', 'Finish signing in with the provider. You will be returned automatically.')
          : t('请在浏览器中完成授权；若跳转后页面无法打开，请复制地址栏粘贴到下方完成连接。',
            'Finish signing in in the browser. If the final localhost page fails to open, copy its address bar and paste it below.')
        : t('正在打开服务商授权页…', 'Preparing provider authorization…'),
      fields: result.acceptsRedirect ? [{
        id: 'callback',
        label: t('浏览器回调地址', 'Browser callback URL'),
        type: 'secret',
        pasteable: true,
        advanced: !needsManualCallbackFallback,
        hint: t('粘贴授权后浏览器最终打开的地址', 'Paste the final browser address after authorizing'),
      }] : undefined,
      actions: [
        ...(result.acceptsRedirect ? [{
          id: 'callback',
          label: t('提交回调完成授权', 'Finish authorization'),
          advanced: !needsManualCallbackFallback,
        }] : []),
        { id: 'oauth-settings', label: t('OAuth 客户端设置', 'OAuth client settings'), advanced: true },
        ...(!isManagedSetup(flow) ? [{ id: 'change-auth', label: t('改用访问密钥', 'Use access key instead'), advanced: true }] : []),
        backAction(t),
      ],
    };
  }

  return async function mobileMcpSetup(owner: string, t: Translator, command?: Command, installed?: InstalledTarget): Promise<Panel> {
    if (!command) return entry(t, { allowStdio: readHost().allowStdio });
    const { action, values } = command;
    if (installed && !command.flow && action === 'edit-auth') {
      if (isManagedConnectorServer(installed.server)) {
        throw new McpDraftError(409, t(
          '此连接的认证方式由连接器定义管理。',
          'Authentication for this connection is managed by its connector definition.',
        ));
      }
      const flow = newFlow(owner, t);
      flow.installed = installed;
      flow.reviewed = true;
      flow.candidate = { id: installed.serverId, name: installed.name,
        server: { ...installed.server, displayName: installed.name } };
      flow.method = detectInstalledAuthMethod(installed.server);
      return {
        ...needsAuth(
          flow,
          t,
          t(
            '选择认证方式并填写 Authorization 或自定义请求头，验证通过后将自动保存。',
            'Choose an authentication method and enter Authorization or custom headers. Verified settings are saved automatically.',
          ),
        ),
        revision: flow.revision,
      };
    }
    if (installed && !command.flow && action === 'configure-mcp') {
      const flow = newFlow(owner, t);
      flow.installed = installed;
      flow.reviewed = true;
      flow.candidate = { id: installed.serverId, name: installed.name,
        server: { ...installed.server, displayName: installed.name } };
      flow.method = installed.method;
      flow.busy = true;
      try {
        return { ...await testDraft(flow, t), revision: flow.revision };
      } catch (error) {
        clearTimeout(flow.timer);
        clearDraft(flow);
        flows.delete(flow.id);
        throw error;
      } finally { flow.busy = false; }
    }
    if (!command.flow && action === 'preview') {
      const imported = importCandidates(values['mcp-json'] ?? values.target, readHost(), t);
      const flow = newFlow(owner, t);
      flow.candidates = imported.candidates;
      flow.unsupported = imported.unsupported;
      return { ...preview(flow, t), revision: flow.revision };
    }
    if (!command.flow && (action === 'connect' || action === 'create' || action === 'review-command')) {
      const rawTarget = (values.target ?? values.url ?? values['mcp-json'] ?? '').trim();
      const isJsonInput = action === 'connect' && rawTarget.startsWith('{');
      if (isJsonInput) {
        const imported = importCandidates(rawTarget, readHost(), t);
        const flow = newFlow(owner, t);
        flow.candidates = imported.candidates;
        flow.unsupported = imported.unsupported;
        if (imported.candidates.length === 1 && imported.unsupported === 0) {
          const single = imported.candidates[0];
          flow.selected = single;
          flow.busy = true;
          try {
            return { ...await start(flow, single, single.server.oauth ? 'oauth' : 'auto', t), revision: flow.revision };
          } catch (error) {
            clearTimeout(flow.timer);
            clearDraft(flow);
            flows.delete(flow.id);
            throw error;
          } finally { flow.busy = false; }
        }
        return { ...preview(flow, t), revision: flow.revision };
      }
      const stdio = action === 'review-command' || (action === 'connect' && !rawTarget && Boolean(values.command?.trim()));
      const name = z.string().trim().max(64).safeParse((stdio ? (values.commandName ?? values.id) : values.id) ?? '');
      const method = authSchema.safeParse(stdio ? 'none' : values.authMethod ?? (values.token ? 'bearer' : 'auto'));
      if (!name.success || !method.success) {
        throw new McpDraftError(400, t('请检查名称和认证方式。', 'Check the name and authentication method.'));
      }
      let candidate: Candidate;
      if (stdio) {
        const host = readHost();
        assertMobileStdioAllowed(host.allowStdio, t);
        candidate = stdioCandidate({ command: values.command, args: values.args?.split(/\r?\n/).filter(line => line.length > 0),
          cwd: values.cwd }, name.data, host, t, {}, environment(keyValueRows(values['mcp-env'], t), t));
      } else {
        const transport = urlTransport.safeParse(values.transport ?? 'http');
        const network = networkSchema.safeParse(values.network ?? 'auto');
        if (!transport.success || !network.success) throw new McpDraftError(400, t('请检查传输协议和网络范围。', 'Check the transport and network scope.'));
        const address = serverAddress(rawTarget, network.data, t);
        let headers: Record<string, string> | undefined;
        if (method.data === 'bearer' && values.token?.trim()) {
          headers = bearerHeaders(values.token, t);
        } else if (method.data === 'apiKey' && values.apiKey?.trim()) {
          headers = headerMap([[values.apiKeyHeader ?? 'X-API-Key', values.apiKey]], t);
        } else if (method.data === 'headers' && values.requestHeaders?.trim()) {
          const entries = keyValueRows(values.requestHeaders, t)
            .filter(([headerName, headerValue]) => headerName.trim() || headerValue.trim());
          if (entries.length) headers = headerMap(entries, t);
        }
        candidate = linkCandidate(address, name.data, { type: transport.data, headers,
          ...(method.data === 'oauth' ? { oauth: {} } : {}) });
      }
      const flow = newFlow(owner, t);
      flow.busy = true;
      try {
        return { ...await start(flow, candidate, method.data, t), revision: flow.revision };
      } catch (error) {
        clearTimeout(flow.timer);
        clearDraft(flow);
        flows.delete(flow.id);
        throw error;
      } finally { flow.busy = false; }
    }

    const flow = command.flow ? flows.get(command.flow) : undefined;
    if (!flow || flow.owner !== owner || flow.installed?.id !== installed?.id) {
      if (installed || flow?.installed) throw new McpDraftError(409, t('配置已过期，请重新打开连接。', 'Setup expired. Reopen the connection.'));
      return entry(t, { message: t('配置已过期，请重新连接。', 'Setup expired. Try connecting again.'), allowStdio: readHost().allowStdio });
    }
    if (flow.busy) throw new McpDraftError(409, t('正在处理，请稍后重试。', 'An operation is in progress. Try again shortly.'));
    if (flow.receipt?.action === action && flow.receipt.revision === command.revision) return flow.receipt.panel;
    if (command.revision !== flow.revision) {
      throw new McpDraftError(409, t('配置步骤已变更，请刷新后重试。', 'The setup step changed. Refresh and try again.'));
    }
    const phase = flow.phase;
    flow.busy = true;
    try {
      const panel = await operate(flow, t, command);
      if (!panel.flow) return panel;
      const revision = flow.revision;
      if (action !== 'status' || phase !== flow.phase) flow.revision += 1;
      const result = { ...panel, revision: flow.revision };
      if (flow.revision !== revision) {
        flow.receipt = action === 'save' || action === 'status' || action === 'callback'
          ? { action, revision, panel: result } : undefined;
      }
      return result;
    } finally {
      flow.busy = false;
    }
  };

  async function operate(flow: Flow, t: Translator, { action, values }: Command): Promise<Panel> {
    const { owner } = flow;
    if (action === 'edit' && flow.phase !== 'saved') {
      clearDraft(flow);
      if (flow.candidates && flow.candidates.length > 1 && flow.phase !== 'preview') {
        flow.phase = 'preview';
        flow.candidate = undefined;
        flow.method = undefined;
        flow.rejectedHeaders = undefined;
        renew(flow);
        return preview(flow, t);
      }
      clearTimeout(flow.timer);
      flows.delete(flow.id);
      if (flow.installed) return {};
      return entry(t, { candidate: flow.candidate, method: flow.method, allowStdio: readHost().allowStdio });
    }
    if (action === 'select' && flow.phase === 'preview') {
      const index = z.string().regex(/^\d+$/).safeParse(values.selection);
      const candidate = index.success ? flow.candidates?.[Number(index.data)] : undefined;
      if (!candidate) throw new McpDraftError(400, t('请选择一个服务。', 'Select a server.'));
      flow.selected = candidate;
      return await start(flow, candidate, candidate.server.oauth ? 'oauth' : 'auto', t);
    }
    if (action === 'confirm-check' && flow.phase === 'review' && flow.candidate) {
      if (flow.candidate.server.type === 'stdio') assertMobileStdioAllowed(readHost().allowStdio, t);
      flow.reviewed = true;
      return await connect(flow, t);
    }
    if (action === 'verify' && flow.phase === 'auth' && flow.candidate) {
      const method = authSchema.safeParse(values.method || 'bearer');
      if (!method.success) throw new McpDraftError(400, t('请选择认证方式。', 'Choose an authentication method.'));
      const server = { ...flow.candidate.server };
      if (method.data !== 'oauth' || flow.method !== 'oauth' || hasMcpAuthorizationHeader(server.headers)) {
        server.headers = undefined;
      }
      if (method.data === 'bearer') {
        server.headers = bearerHeaders(values.token, t);
      } else if (method.data === 'apiKey') {
        server.headers = headerMap([[values.apiKeyHeader ?? 'X-API-Key', values.apiKey ?? '']], t);
      } else if (method.data === 'headers') {
        const entries = keyValueRows(values.requestHeaders, t);
        server.headers = headerMap(entries.filter(([name, value]) => name.trim() || value.trim()), t);
      }
      server.oauth = method.data === 'oauth' ? server.oauth ?? {} : undefined;
      if (method.data !== 'auto') server.auth = undefined;
      flow.candidate = { ...flow.candidate, server };
      flow.method = method.data;
      flow.rejectedHeaders = false;
      return await testDraft(flow, t);
    }
    if (action === 'change-auth' && (flow.phase === 'oauth' || flow.phase === 'authorizing') && !isManagedSetup(flow)) {
      if (flow.phase === 'authorizing' && flow.draftId) {
        clearRelay(flow);
        drafts.cancelAuthorization(owner, flow.draftId);
      }
      return needsAuth(flow, t);
    }
    if (action === 'oauth-settings' && (flow.phase === 'oauth' || flow.phase === 'authorizing')) {
      if (flow.phase === 'authorizing' && flow.draftId) {
        clearRelay(flow);
        drafts.cancelAuthorization(owner, flow.draftId);
      }
      return oauthSettings(flow, t);
    }
    if (action === 'back-to-oauth' && flow.phase === 'oauth-settings') return oauthReady(flow, t);
    if (action === 'save-oauth-settings' && flow.phase === 'oauth-settings' && flow.candidate) {
      const server = flow.candidate.server;
      const current = server.oauth;
      const parsed = oauthSchema.safeParse({
        clientId: values.oauthClientId?.trim() || undefined,
        clientSecret: values.oauthClientSecret?.trim() || undefined,
        scope: values.oauthScope?.trim() || undefined,
        callbackPort: values.oauthCallbackPort?.trim() ? Number(values.oauthCallbackPort) : undefined,
      });
      if (!parsed.success) throw new McpDraftError(400, t('请检查 OAuth 客户端设置。', 'Check the OAuth client settings.'));
      const { clientId, clientSecret, scope, callbackPort } = parsed.data;
      const secret = clientSecret ?? (clientId === current?.clientId ? current?.clientSecret : undefined);
      if (secret && !clientId) throw new McpDraftError(400, t('客户端密钥需要搭配客户端 ID。', 'A client secret requires a client ID.'));
      const entries = isManagedSetup(flow) ? [] : keyValueRows(values.requestHeaders, t)
        .filter(([name, value]) => name.trim() || value.trim());
      const headers = entries.length ? headerMap(entries, t) : server.headers;
      assertOAuthHeaders(headers, t);
      flow.candidate = { ...flow.candidate, server: { ...server, headers,
        oauth: { ...current, clientId, clientSecret: secret, scope, callbackPort } } };
      flow.method = 'oauth';
      return await testDraft(flow, t);
    }
    if (action === 'retry' && flow.phase === 'retry' && flow.draftId) return await probe(flow, t);
    if (action === 'authorize' && flow.phase === 'oauth' && flow.draftId) {
      return await startAuthorization(flow, t);
    }
    if ((action === 'status' || action === 'callback') && flow.phase === 'authorizing' && flow.draftId) {
      if (action === 'callback') {
        const url = z.url().max(8192).safeParse(values.callback?.trim());
        if (!url.success) throw new McpDraftError(400, t('请粘贴完整的浏览器地址。', 'Paste the complete browser address.'));
        drafts.redirect(owner, flow.draftId, url.data);
      }
      return await authorization(flow, t, drafts.authorization(owner, flow.draftId));
    }
    if (action === 'save' && flow.phase === 'verified' && flow.draftId && flow.candidate) {
      return await completeAndSave(flow, t, flow.toolCount ?? 0);
    }
    if (action === 'add-another' && flow.phase === 'saved' && flow.candidates?.length) {
      flow.phase = 'preview';
      return preview(flow, t);
    }
    if (action === 'status' && flow.phase === 'saved') {
      return {
        flow: flow.id,
        ...connectionSummary(flow, t),
        tone: 'success',
        message: flow.toolCount
          ? t(`已连接 · 发现 ${flow.toolCount} 个工具`, `Connected · ${flow.toolCount} tools found`)
          : t('连接已完成', 'Connection complete'),
        actions: [{ id: 'done', label: t('完成', 'Done'), dismiss: true }],
      };
    }
    throw new McpDraftError(409, t('此操作已失效，请返回当前配置步骤。', 'This action is no longer available. Return to the current setup step.'));
  }
}

export function assertMobileStdioAllowed(allowed: boolean, t: Translator): void {
  if (!allowed) throw new McpDraftError(409, t(
    '请由 Gateway 管理员运行 xopc config set gateway.mobileMcpAllowStdio true，启用移动端命令启动。',
    'Ask the Gateway administrator to run xopc config set gateway.mobileMcpAllowStdio true to enable mobile command launch.',
  ));
}

function browserAuthorizationUrl(raw: string, server?: McpServerConfig): string | undefined {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password) return;
    if (server?.xopcPrivateNetwork && typeof server.url === 'string' && new URL(server.url).origin === url.origin) {
      return isPrivateMcpTarget(url) ? url.href : undefined;
    }
    return isPublicMcpTarget(url) ? url.href : undefined;
  } catch { return undefined; }
}
