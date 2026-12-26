import type { Context, Hono, MiddlewareHandler } from 'hono';
import { z } from 'zod';

import {
  MCP_APPS_ROUTE_PREFIX,
  UiSurfaceIdSchema,
} from '@xopcai/gateway-contract';

import { getExternalConversationAgent } from '../../../agent/external/index.js';
import { MCP_APPS_CLIENT_CAPABILITIES } from '../../../agent/mcp/app-metadata-transport.js';
import {
  McpAppResourceValidationError,
  buildMcpAppCspHeader,
  injectMcpAppCspMeta,
  isValidMcpUiResourceUri,
  parseMcpAppCspConfig,
  validateMcpAppResourcePayload,
  type McpAppResourcePayloadInput,
} from '../../../agent/mcp/mcp-apps.js';
import { insertHiddenContext } from '../../../storage/sqlite/hidden-context-repository.js';
import { getSessionMetadata } from '../../../storage/sqlite/session-read-repository.js';
import {
  appendUiSurfaceDataPatches,
  getUiSurface,
  type PersistedUiSurface,
} from '../../../storage/sqlite/ui-surface-repository.js';
import { createLogger } from '../../../utils/logger.js';
import { externalAgentAccessError } from '../../security/external-agent-access.js';
import { getAssistantOwnerId, type GatewayPrincipal } from '../../security/gateway-principal.js';
import { hasGatewayScope } from '../../security/gateway-scopes.js';
import type { AuthenticatedRouteDeps } from './deps.js';

const log = createLogger('Hono:McpApps');

const MCP_APP_MAX_WIDGET_STATE_BYTES = 64 * 1024;
const MCP_APP_DEFAULT_REQUEST_TIMEOUT_MS = 20_000;
const TOOL_NAME_FORBIDDEN_RE = /[\u0000-\u001f\u007f\s/\\]/;

export interface McpAppToolCallResult {
  content?: unknown[];
  structuredContent?: unknown;
  _meta?: Record<string, unknown>;
  isError?: boolean;
  readOnlyHint?: boolean;
}

export interface McpAppToolDescriptor {
  name?: string;
  description?: string;
  inputSchema?: unknown;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  meta?: Record<string, unknown>;
}

export interface McpAppFollowUpDispatchResult {
  runId?: string;
  queued?: boolean;
}

/**
 * Runtime bridge used by Gateway MCP App routes to read `ui://` resources,
 * inspect tool annotations, execute server-scoped tools, and optionally dispatch follow-ups.
 */
export interface McpAppRuntimeBridge {
  readResource(params: {
    serverName: string;
    uri: string;
    conversationId: string;
    signal?: AbortSignal;
  }): Promise<McpAppResourcePayloadInput>;

  callTool(params: {
    serverName: string;
    toolName: string;
    args: Record<string, unknown>;
    conversationId: string;
    signal?: AbortSignal;
  }): Promise<McpAppToolCallResult>;

  describeTool?(params: {
    serverName: string;
    toolName: string;
    conversationId: string;
  }): Promise<McpAppToolDescriptor | null>;

  listTools?(params: {
    serverName: string;
    conversationId: string;
    signal?: AbortSignal;
  }): Promise<McpAppToolDescriptor[]>;

  authorizeMutatingTool?(params: {
    serverName: string;
    toolName: string;
    args: Record<string, unknown>;
    conversationId: string;
    surfaceId: string;
    destructiveHint?: boolean;
  }): Promise<boolean> | boolean;

  dispatchFollowUp?(params: {
    conversationId: string;
    transcriptId: string;
    surfaceId: string;
    text: string;
    hiddenContextId: string;
  }): Promise<McpAppFollowUpDispatchResult | void>;
}

const McpAppToolCallBodySchema = z.strictObject({
  name: z.string().trim().min(1).max(256),
  arguments: z.record(z.string(), z.unknown()).default({}),
});

const McpAppContextBodySchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('update_model_context'),
    summaryText: z.string().trim().min(1).max(4_000),
    widgetState: z.record(z.string(), z.json()).optional(),
  }),
  z.strictObject({
    kind: z.literal('follow_up_message'),
    text: z.string().trim().min(1).max(4_000),
    widgetState: z.record(z.string(), z.json()).optional(),
  }),
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeServerId(value: string): string {
  return value.trim().toLowerCase().replace(/-/g, '_');
}

/**
 * Enforce strict server scoping on tool calls initiated from an MCP App surface.
 * Accepts either an unprefixed tool name on the bound server or a `mcp__<server>__<tool>`
 * name whose `<server>` matches `expectedServer`, returning the unprefixed tool name.
 */
export function resolveScopedMcpAppToolName(
  requestedName: string,
  expectedServer: string,
): { ok: true; toolName: string } | { ok: false; reason: string } {
  const trimmed = requestedName.trim();
  if (!trimmed || TOOL_NAME_FORBIDDEN_RE.test(trimmed)) {
    return { ok: false, reason: 'Invalid MCP tool name' };
  }

  if (trimmed.startsWith('mcp__')) {
    const rest = trimmed.slice('mcp__'.length);
    const sep = rest.indexOf('__');
    if (sep <= 0 || sep + 2 >= rest.length) {
      return { ok: false, reason: 'Malformed namespaced MCP tool name' };
    }
    const requestedServer = rest.slice(0, sep);
    const unprefixed = rest.slice(sep + 2);
    if (normalizeServerId(requestedServer) !== normalizeServerId(expectedServer)) {
      return {
        ok: false,
        reason: `Tool "${trimmed}" targets server "${requestedServer}" instead of bound server "${expectedServer}"`,
      };
    }
    if (!unprefixed || TOOL_NAME_FORBIDDEN_RE.test(unprefixed)) {
      return { ok: false, reason: 'Invalid MCP tool name' };
    }
    return { ok: true, toolName: unprefixed };
  }

  return { ok: true, toolName: trimmed };
}

function extractSurfaceResourceUri(surface: PersistedUiSurface): string | null {
  if (!isRecord(surface.spec)) return null;
  const candidate = surface.spec.resourceUri;
  return isValidMcpUiResourceUri(candidate) ? candidate : null;
}

function mergeWidgetStateIntoUiMeta(
  currentMeta: Record<string, unknown> | null,
  widgetState: Record<string, unknown>,
): Record<string, unknown> {
  const base = currentMeta ? { ...currentMeta } : {};
  const existingState = isRecord(base.widgetState) ? base.widgetState : {};
  base.widgetState = { ...existingState, ...widgetState };
  return base;
}

/**
 * Default runtime bridge that connects on demand to a configured MCP server via
 * xopc's native MCP config + hardened transport and `@earendil-works/pi-mcp` `McpClient`.
 */
export function createDefaultMcpAppRuntimeBridge(deps: AuthenticatedRouteDeps): McpAppRuntimeBridge {
  const CLIENT_IDLE_TTL_MS = 60_000;
  const TOOLS_CACHE_TTL_MS = 30_000;
  type PooledEntry = {
    fingerprint: string;
    client: import('@earendil-works/pi-mcp').McpClient;
    idleTimer: ReturnType<typeof setTimeout>;
    toolsCache?: { fetchedAt: number; tools: McpAppToolDescriptor[] };
  };
  const pool = new Map<string, PooledEntry>();
  const pendingConnects = new Map<string, Promise<PooledEntry>>();

  const evictPooled = (key: string) => {
    const existing = pool.get(key);
    if (!existing) return;
    clearTimeout(existing.idleTimer);
    pool.delete(key);
    void existing.client.close().catch(() => undefined);
  };

  const touchIdleTimer = (key: string, pooled: PooledEntry) => {
    clearTimeout(pooled.idleTimer);
    pooled.idleTimer = setTimeout(() => evictPooled(key), CLIENT_IDLE_TTL_MS);
    pooled.idleTimer.unref?.();
  };

  async function resolvePooledEntry(params: {
    serverName: string;
    conversationId: string;
  }): Promise<{ key: string; pooled: PooledEntry }> {
    const [
      { McpClient },
      { createHash },
      { getWorkspacePath },
      { getSessionMetadata },
      { resolveMcpSetupConfig },
      { getNativePiAgentDir, prepareNativeMcpConfig },
      { createNativeMcpCredentials },
      { createXopcMcpTransport },
    ] = await Promise.all([
      import('@earendil-works/pi-mcp'),
      import('node:crypto'),
      import('../../../config/workspace-path-helpers.js'),
      import('../../../storage/sqlite/session-read-repository.js'),
      import('../../../agent/mcp/effective-server.js'),
      import('../../../agent/mcp/native-mcp.js'),
      import('../../../agent/mcp/credential-store.js'),
      import('../../../agent/mcp/transport.js'),
    ]);

    const config = deps.service.getConfig();
    const workspaceDir = deps.service.agentService?.getResolvedWorkspaceForSession(params.conversationId)
      ?? getWorkspacePath(config);
    const session = getSessionMetadata(params.conversationId);
    const loaded = await prepareNativeMcpConfig(
      resolveMcpSetupConfig(config, params.serverName),
      workspaceDir,
      session?.agentId,
    );

    const entry = loaded.servers.find(
      server => normalizeServerId(server.name) === normalizeServerId(params.serverName),
    );
    if (!entry) {
      throw new Error(`MCP server "${params.serverName}" is not configured`);
    }
    if (entry.config.enabled === false) {
      throw new Error(`MCP server "${params.serverName}" is disabled`);
    }

    const poolKey = `${normalizeServerId(entry.name)}::${workspaceDir}`;
    const fingerprint = createHash('sha256')
      .update(JSON.stringify({ config: entry.config, source: entry.source }))
      .digest('hex');

    const existing = pool.get(poolKey);
    if (existing && existing.fingerprint === fingerprint) {
      touchIdleTimer(poolKey, existing);
      return { key: poolKey, pooled: existing };
    }
    if (existing) {
      evictPooled(poolKey);
    }

    const inFlight = pendingConnects.get(poolKey);
    if (inFlight) {
      const pooled = await inFlight;
      if (pooled.fingerprint === fingerprint) {
        touchIdleTimer(poolKey, pooled);
        return { key: poolKey, pooled };
      }
    }

    const connectPromise = (async (): Promise<PooledEntry> => {
      const serverUrl = 'url' in entry.config && typeof entry.config.url === 'string'
        ? entry.config.url
        : undefined;
      let credentials = loaded.credentials;
      if (serverUrl && !credentials) {
        await getNativePiAgentDir();
        credentials = await createNativeMcpCredentials();
      }
      const authProvider = serverUrl && credentials
        ? {
            token: async () => credentials?.tokens(entry.name, serverUrl)?.access_token,
            onUnauthorized: async () => {
              // Reload credentials from disk in case another session or OAuth login refreshed tokens.
              await getNativePiAgentDir();
              const freshStore = await createNativeMcpCredentials();
              credentials = freshStore;
              const freshToken = freshStore.tokens(entry.name, serverUrl)?.access_token;
              if (!freshToken) {
                throw new Error(`MCP server "${entry.name}" requires re-authorization`);
              }
            },
          }
        : undefined;

      const transportFactory = createXopcMcpTransport({ probe: true }, loaded.assertPluginCallAccess);
      const transport = transportFactory(entry, workspaceDir, authProvider);
      const client = new McpClient({
        name: 'xopc-mcp-apps',
        version: '1.0.0',
        capabilities: MCP_APPS_CLIENT_CAPABILITIES,
        requestTimeoutMs: MCP_APP_DEFAULT_REQUEST_TIMEOUT_MS,
      });

      await client.connect(transport);
      const idleTimer = setTimeout(() => evictPooled(poolKey), CLIENT_IDLE_TTL_MS);
      idleTimer.unref?.();
      const pooled: PooledEntry = { fingerprint, client, idleTimer };
      pool.set(poolKey, pooled);
      return pooled;
    })();

    pendingConnects.set(poolKey, connectPromise);
    try {
      const pooled = await connectPromise;
      return { key: poolKey, pooled };
    } finally {
      pendingConnects.delete(poolKey);
    }
  }

  async function withMcpClient<T>(
    params: { serverName: string; conversationId: string; signal?: AbortSignal },
    run: (client: import('@earendil-works/pi-mcp').McpClient, pooled: PooledEntry) => Promise<T>,
  ): Promise<T> {
    const { key, pooled } = await resolvePooledEntry(params);
    try {
      const result = await run(pooled.client, pooled);
      touchIdleTimer(key, pooled);
      return result;
    } catch (err) {
      evictPooled(key);
      throw err;
    }
  }

  async function fetchToolsDescriptors(
    client: import('@earendil-works/pi-mcp').McpClient,
    pooled: PooledEntry,
  ): Promise<McpAppToolDescriptor[]> {
    const now = Date.now();
    if (pooled.toolsCache && now - pooled.toolsCache.fetchedAt < TOOLS_CACHE_TTL_MS) {
      return pooled.toolsCache.tools;
    }
    const tools = await client.listTools();
    const mapped: McpAppToolDescriptor[] = tools.map((tool) => {
      const raw = tool as unknown as Record<string, unknown>;
      return {
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
        readOnlyHint: tool.annotations?.readOnlyHint,
        destructiveHint: tool.annotations?.destructiveHint,
        ...(isRecord(raw._meta) ? { meta: raw._meta } : {}),
      };
    });
    pooled.toolsCache = { fetchedAt: now, tools: mapped };
    return mapped;
  }

  return {
    async readResource({ serverName, uri, conversationId, signal }) {
      return withMcpClient({ serverName, conversationId, signal }, async (client) => {
        const res = await client.readResource(uri, { signal });
        return {
          contents: res.contents.map(item => ({
            uri: item.uri,
            mimeType: item.mimeType,
            ...('text' in item && typeof item.text === 'string' ? { text: item.text } : {}),
            ...('blob' in item && typeof item.blob === 'string' ? { blob: item.blob } : {}),
          })),
        };
      });
    },

    async callTool({ serverName, toolName, args, conversationId, signal }) {
      return withMcpClient({ serverName, conversationId, signal }, async (client) => {
        const res = await client.callTool(toolName, args, { signal });
        const raw = res as unknown as Record<string, unknown>;
        return {
          content: Array.isArray(res.content) ? res.content : [],
          ...(raw.structuredContent !== undefined ? { structuredContent: raw.structuredContent } : {}),
          ...(isRecord(raw._meta) ? { _meta: raw._meta } : {}),
          isError: res.isError === true,
        };
      });
    },

    async describeTool({ serverName, toolName, conversationId }) {
      return withMcpClient({ serverName, conversationId }, async (client, pooled) => {
        const tools = await fetchToolsDescriptors(client, pooled);
        return tools.find(tool => tool.name === toolName) ?? null;
      });
    },

    async listTools({ serverName, conversationId, signal }) {
      return withMcpClient({ serverName, conversationId, signal }, async (client, pooled) => {
        return fetchToolsDescriptors(client, pooled);
      });
    },

    async authorizeMutatingTool({ serverName, toolName, conversationId }) {
      const { listConnectorApprovals } = await import('../../../storage/sqlite/connector-repository.js');
      const approvals = listConnectorApprovals({
        principalId: 'local-owner',
        conversationId,
        status: 'approved',
        limit: 50,
      });
      const targetServer = normalizeServerId(serverName);
      return approvals.some(
        (approval) =>
          normalizeServerId(approval.connectorId) === targetServer
          && (approval.actionId === toolName || approval.actionId === '*'),
      );
    },
  };
}

function authorizeMcpAppSurfaceAccess(
  c: Context,
  surface: PersistedUiSurface,
  requireWrite: boolean,
): Response | null {
  const claimedConversationId = c.req.header('x-xopc-conversation-id')?.trim();
  if (claimedConversationId && claimedConversationId !== surface.conversationId) {
    return c.json({ ok: false, code: 'FORBIDDEN', error: 'Surface does not belong to this conversation' }, 403);
  }
  const principal = c.get('gatewayPrincipal') as GatewayPrincipal | undefined;
  if (!principal) return null;

  const requiredScope = requireWrite ? 'sessions.write' : 'sessions.read';
  if (!hasGatewayScope(principal.scopes, requiredScope)) {
    return c.json({ ok: false, code: 'FORBIDDEN', error: `Missing required scope: ${requiredScope}` }, 403);
  }
  const externalError = externalAgentAccessError(getExternalConversationAgent(surface.conversationId), principal);
  if (externalError) {
    return c.json({ ok: false, code: 'FORBIDDEN', error: externalError }, 403);
  }
  if (principal.kind === 'device' && !hasGatewayScope(principal.scopes, 'gateway.admin')) {
    const ownerId = getAssistantOwnerId(c);
    const session = getSessionMetadata(surface.conversationId);
    if (ownerId !== 'local-owner' || !session) {
      return c.json({ ok: false, code: 'FORBIDDEN', error: 'Surface is not accessible to this device principal' }, 403);
    }
  }
  return null;
}

/**
 * Register authenticated Gateway routes for L2 MCP Apps (`ui://` CSP proxy,
 * server-scoped `tools/call` with mutating approval gate, and hidden `context` sync).
 */
export function registerMcpAppRoutes(
  authenticated: Hono,
  deps: AuthenticatedRouteDeps,
  runtimeBridge?: McpAppRuntimeBridge,
): void {
  const bridge = runtimeBridge ?? createDefaultMcpAppRuntimeBridge(deps);
  const rateLimit: MiddlewareHandler = deps?.strictRateLimitMiddleware ?? (async (_c, next) => next());

  authenticated.get(`${MCP_APPS_ROUTE_PREFIX}/:surfaceId/resource`, rateLimit, async (c) => {
    const parsedId = UiSurfaceIdSchema.safeParse(c.req.param('surfaceId'));
    if (!parsedId.success) {
      return c.json({ ok: false, error: 'Invalid surfaceId' }, 400);
    }

    const surface = getUiSurface(parsedId.data);
    if (!surface) {
      return c.json({ ok: false, error: 'MCP App surface not found' }, 404);
    }
    if (surface.kind !== 'mcp_app') {
      return c.json({ ok: false, error: 'Surface is not an MCP App' }, 400);
    }
    const denied = authorizeMcpAppSurfaceAccess(c, surface, false);
    if (denied) return denied;

    const resourceUri = extractSurfaceResourceUri(surface);
    if (!resourceUri) {
      return c.json({ ok: false, error: 'MCP App surface has invalid resourceUri' }, 400);
    }

    const declaredCsp = parseMcpAppCspConfig(surface.uiMeta?.csp);

    let rawResource: McpAppResourcePayloadInput;
    try {
      rawResource = await bridge.readResource({
        serverName: surface.catalogOrServer,
        uri: resourceUri,
        conversationId: surface.conversationId,
        signal: c.req.raw.signal,
      });
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      log.warn(
        {
          err,
          surfaceId: surface.surfaceId,
          serverName: surface.catalogOrServer,
          resourceUri,
          phase: 'mcp_app_read_resource',
          errorMessage,
        },
        `MCP App resource fetch failed: ${errorMessage}`,
      );
      return c.json(
        { ok: false, code: 'RESOURCE_FETCH_FAILED', error: 'Failed to load MCP App resource' },
        502,
      );
    }

    let validated;
    try {
      validated = validateMcpAppResourcePayload(rawResource, { expectedUri: resourceUri });
    } catch (err) {
      if (err instanceof McpAppResourceValidationError) {
        log.warn(
          {
            surfaceId: surface.surfaceId,
            serverName: surface.catalogOrServer,
            resourceUri,
            code: err.code,
            errorMessage: err.message,
          },
          `MCP App resource validation failed: ${err.message}`,
        );
        return c.json({ ok: false, code: err.code, error: err.message }, err.statusCode);
      }
      throw err;
    }

    const cspHeader = buildMcpAppCspHeader(declaredCsp, { mode: 'http' });
    const htmlWithCsp = injectMcpAppCspMeta(validated.html, declaredCsp);

    return c.body(htmlWithCsp, 200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': cspHeader,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'no-store',
      'X-Frame-Options': 'SAMEORIGIN',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    });
  });

  authenticated.post(`${MCP_APPS_ROUTE_PREFIX}/:surfaceId/tools/call`, rateLimit, async (c) => {
    const parsedId = UiSurfaceIdSchema.safeParse(c.req.param('surfaceId'));
    if (!parsedId.success) {
      return c.json({ ok: false, error: 'Invalid surfaceId' }, 400);
    }

    const rawBody = await c.req.json().catch(() => null);
    const parsedBody = McpAppToolCallBodySchema.safeParse(rawBody);
    if (!parsedBody.success) {
      return c.json({ ok: false, error: 'Invalid tool call payload' }, 400);
    }

    const surface = getUiSurface(parsedId.data);
    if (!surface) {
      return c.json({ ok: false, error: 'MCP App surface not found' }, 404);
    }
    if (surface.kind !== 'mcp_app') {
      return c.json({ ok: false, error: 'Surface is not an MCP App' }, 400);
    }
    const denied = authorizeMcpAppSurfaceAccess(c, surface, true);
    if (denied) return denied;
    if (surface.status === 'closed') {
      return c.json({ ok: false, code: 'SURFACE_CLOSED', error: 'MCP App surface is closed' }, 409);
    }

    const scoped = resolveScopedMcpAppToolName(parsedBody.data.name, surface.catalogOrServer);
    if (!scoped.ok) {
      log.warn(
        {
          surfaceId: surface.surfaceId,
          serverName: surface.catalogOrServer,
          requestedTool: parsedBody.data.name,
          reason: scoped.reason,
        },
        `Rejected cross-server MCP App tool call: ${scoped.reason}`,
      );
      return c.json(
        { ok: false, code: 'CROSS_SERVER_TOOL_DENIED', error: scoped.reason },
        403,
      );
    }

    const toolName = scoped.toolName;
    let descriptor: McpAppToolDescriptor | null = null;
    if (bridge.describeTool) {
      try {
        descriptor = await bridge.describeTool({
          serverName: surface.catalogOrServer,
          toolName,
          conversationId: surface.conversationId,
        });
      } catch (err) {
        const errorMessage = err instanceof Error ? err.message : String(err);
        log.warn(
          {
            err,
            surfaceId: surface.surfaceId,
            serverName: surface.catalogOrServer,
            toolName,
            errorMessage,
          },
          `Failed to describe MCP tool annotations (failing closed): ${errorMessage}`,
        );
        descriptor = null;
      }
    }

    const isReadOnly = descriptor?.readOnlyHint === true;
    if (!isReadOnly) {
      const hostApproved = bridge.authorizeMutatingTool
        ? Boolean(
          await bridge.authorizeMutatingTool({
            serverName: surface.catalogOrServer,
            toolName,
            args: parsedBody.data.arguments,
            conversationId: surface.conversationId,
            surfaceId: surface.surfaceId,
            destructiveHint: descriptor?.destructiveHint,
          }),
        )
        : false;

      if (!hostApproved) {
        log.info(
          {
            surfaceId: surface.surfaceId,
            serverName: surface.catalogOrServer,
            toolName,
            destructiveHint: descriptor?.destructiveHint === true,
          },
          `Blocked unapproved mutating MCP App tool call: ${toolName}`,
        );
        return c.json(
          {
            ok: false,
            code: 'APPROVAL_REQUIRED',
            error: `Tool "${toolName}" on MCP server "${surface.catalogOrServer}" requires explicit approval`,
            effect: { kind: 'open_permission_review' as const },
            serverName: surface.catalogOrServer,
            toolName,
            destructiveHint: descriptor?.destructiveHint === true,
          },
          403,
        );
      }
    }

    let toolResult: McpAppToolCallResult;
    try {
      toolResult = await bridge.callTool({
        serverName: surface.catalogOrServer,
        toolName,
        args: parsedBody.data.arguments,
        conversationId: surface.conversationId,
        signal: c.req.raw.signal,
      });
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      log.warn(
        {
          err,
          surfaceId: surface.surfaceId,
          serverName: surface.catalogOrServer,
          toolName,
          phase: 'mcp_app_call_tool',
          errorMessage,
        },
        `MCP App tool call failed: ${errorMessage}`,
      );
      return c.json(
        { ok: false, code: 'TOOL_CALL_FAILED', error: `Tool "${toolName}" execution failed` },
        502,
      );
    }

    let currentRevision = surface.revision;
    if (toolResult.structuredContent !== undefined || isRecord(toolResult._meta)) {
      const nextUiMeta: Record<string, unknown> = {
        ...(surface.uiMeta ?? {}),
        ...(toolResult.structuredContent !== undefined
          ? { structuredContent: toolResult.structuredContent }
          : {}),
        ...(isRecord(toolResult._meta) ? { lastToolResultMeta: toolResult._meta } : {}),
      };
      const updated = appendUiSurfaceDataPatches({
        surfaceId: surface.surfaceId,
        patches: [
          {
            kind: 'tool_result',
            toolName,
            isError: toolResult.isError === true,
            updatedAtMs: Date.now(),
          },
        ],
        uiMeta: nextUiMeta,
      });
      if (updated) {
        currentRevision = updated.revision;
      }
    }

    return c.json({
      ok: true,
      surfaceId: surface.surfaceId,
      serverName: surface.catalogOrServer,
      toolName,
      revision: currentRevision,
      result: {
        content: toolResult.content ?? [],
        ...(toolResult.structuredContent !== undefined
          ? { structuredContent: toolResult.structuredContent }
          : {}),
        ...(isRecord(toolResult._meta) ? { _meta: toolResult._meta } : {}),
        isError: toolResult.isError === true,
      },
    });
  });

  authenticated.post(`${MCP_APPS_ROUTE_PREFIX}/:surfaceId/context`, rateLimit, async (c) => {
    const parsedId = UiSurfaceIdSchema.safeParse(c.req.param('surfaceId'));
    if (!parsedId.success) {
      return c.json({ ok: false, error: 'Invalid surfaceId' }, 400);
    }

    const rawBody = await c.req.json().catch(() => null);
    const parsedBody = McpAppContextBodySchema.safeParse(rawBody);
    if (!parsedBody.success) {
      return c.json({ ok: false, error: 'Invalid MCP App context payload' }, 400);
    }

    const surface = getUiSurface(parsedId.data);
    if (!surface) {
      return c.json({ ok: false, error: 'MCP App surface not found' }, 404);
    }
    if (surface.kind !== 'mcp_app') {
      return c.json({ ok: false, error: 'Surface is not an MCP App' }, 400);
    }
    const denied = authorizeMcpAppSurfaceAccess(c, surface, true);
    if (denied) return denied;
    if (surface.status === 'closed') {
      return c.json({ ok: false, code: 'SURFACE_CLOSED', error: 'MCP App surface is closed' }, 409);
    }

    const widgetState = parsedBody.data.widgetState;
    if (widgetState !== undefined) {
      const serializedSize = Buffer.byteLength(JSON.stringify(widgetState), 'utf8');
      if (serializedSize > MCP_APP_MAX_WIDGET_STATE_BYTES) {
        return c.json(
          { ok: false, code: 'WIDGET_STATE_TOO_LARGE', error: 'widgetState exceeds maximum size limit' },
          413,
        );
      }
    }

    const now = Date.now();
    let currentRevision = surface.revision;
    if (widgetState !== undefined) {
      const updated = appendUiSurfaceDataPatches({
        surfaceId: surface.surfaceId,
        patches: [
          {
            kind: 'widget_state',
            widgetState,
            updatedAtMs: now,
          },
        ],
        uiMeta: mergeWidgetStateIntoUiMeta(surface.uiMeta, widgetState),
        now,
      });
      if (updated) {
        currentRevision = updated.revision;
      }
    }

    if (parsedBody.data.kind === 'update_model_context') {
      const hidden = insertHiddenContext({
        conversationId: surface.conversationId,
        transcriptId: surface.transcriptId,
        sourceSurfaceId: surface.surfaceId,
        sourceKind: 'mcp_app_context',
        summaryText: parsedBody.data.summaryText,
        payload: {
          kind: 'update_model_context',
          ...(widgetState !== undefined ? { widgetState } : {}),
        },
        now,
      });

      return c.json({
        ok: true,
        surfaceId: surface.surfaceId,
        hiddenContextId: hidden.id,
        revision: currentRevision,
      });
    }

    const followUpText = parsedBody.data.text;
    const hidden = insertHiddenContext({
      conversationId: surface.conversationId,
      transcriptId: surface.transcriptId,
      sourceSurfaceId: surface.surfaceId,
      sourceKind: 'mcp_app_context',
      summaryText: followUpText,
      payload: {
        kind: 'follow_up_message',
        text: followUpText,
        ...(widgetState !== undefined ? { widgetState } : {}),
      },
      now,
    });

    if (bridge.dispatchFollowUp) {
      const dispatchResult = await bridge.dispatchFollowUp({
        conversationId: surface.conversationId,
        transcriptId: surface.transcriptId,
        surfaceId: surface.surfaceId,
        text: followUpText,
        hiddenContextId: hidden.id,
      });
      return c.json({
        ok: true,
        surfaceId: surface.surfaceId,
        hiddenContextId: hidden.id,
        revision: currentRevision,
        dispatched: true,
        ...(dispatchResult?.runId ? { triggeredRunId: dispatchResult.runId } : {}),
        handoff: {
          conversationId: surface.conversationId,
          transcriptId: surface.transcriptId,
          text: followUpText,
        },
      });
    }

    return c.json({
      ok: true,
      surfaceId: surface.surfaceId,
      hiddenContextId: hidden.id,
      revision: currentRevision,
      dispatched: false,
      handoff: {
        conversationId: surface.conversationId,
        transcriptId: surface.transcriptId,
        text: followUpText,
      },
      effect: {
        kind: 'fill_composer' as const,
        text: followUpText,
        replace: false,
      },
    });
  });
}
