import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { ExternalContextAccess } from '../../agent-config/schema.js';
import { resolveEffectiveAgentConfigForAgent } from '../../config/agent-profile.js';
import { loadConfig } from '../../config/loader.js';
import type { Config } from '../../config/schema.js';
import {
  getBuiltinAllowlistKey,
  isAvailableInReadOnlyHosted,
} from '../../mcp/capability-registry.js';
import { createMcpConnection, revokeMcpConnection } from '../../mcp/connection-grants.js';
import { listMcpProductTools } from '../../mcp/product-tools.js';
import { TASK_WORKER_CAPABILITY_IDS } from '../../mcp/task-worker-tools.js';
import { getSessionMetadata } from '../../storage/sqlite/session-read-repository.js';
import { TaskConversationRepository } from '../../tasks/task-conversation-repository.js';
import { resolveUserContextSessionAccess } from '../../user-context/access-policy.js';
import { createLogger } from '../../utils/logger.js';
import { loadMergedMcpConfig } from '../mcp/config.js';
import { getSessionInteractionPolicy } from '../session/interaction-policy-state.js';
import { getExternalConversationAgent } from './session-binding.js';

const log = createLogger('ExternalMcpBridge');

const GRANT_TTL_MS = 2 * 60 * 60_000;
const GRANT_REFRESH_MARGIN_MS = 15 * 60_000;

export type ExternalMcpServerSpec =
  | {
      name: string;
      transport: 'stdio';
      command: string;
      args: string[];
      env?: Record<string, string>;
      cwd?: string;
    }
  | {
      name: string;
      transport: 'http' | 'sse';
      url: string;
      headers?: Record<string, string>;
    };

type CachedSessionGrant = {
  fingerprint: string;
  connectionId: string;
  token: string;
  expiresAt: number;
  transcriptId: string;
  agentId: string;
};

const sessionGrants = new Map<string, CachedSessionGrant>();
let activeExternalMcpGatewayPort: number | undefined;

/** Register the live loopback Gateway HTTP port so external runtimes can auto-mount the built-in `xopc` MCP server. */
export function setActiveExternalMcpGatewayPort(port: number | undefined): void {
  activeExternalMcpGatewayPort =
    typeof port === 'number' && Number.isInteger(port) && port > 0 && port <= 65_535
      ? port
      : undefined;
}

export function getActiveExternalMcpGatewayPort(): number | undefined {
  return activeExternalMcpGatewayPort;
}

/** Revoke any cached ephemeral built-in xopc MCP grant for a conversation. */
export function revokeExternalSessionMcpGrant(conversationId: string): void {
  const existing = sessionGrants.get(conversationId);
  if (!existing) return;
  sessionGrants.delete(conversationId);
  try {
    revokeMcpConnection(existing.connectionId);
  } catch {
    // Best-effort cleanup.
  }
}

/** Revoke all cached ephemeral built-in xopc MCP grants (called on shutdown/cleanup). */
export function revokeAllExternalSessionMcpGrants(): void {
  for (const conversationId of [...sessionGrants.keys()]) {
    revokeExternalSessionMcpGrant(conversationId);
  }
}

function stringMap(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === 'string') out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export interface ResolveXopcCliServeOptions {
  moduleDir?: string;
  execPath?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  isElectronRuntime?: boolean;
}

export function resolveXopcCliServeCommand(
  port: number,
  options: ResolveXopcCliServeOptions = {},
): { command: string; args: string[]; env?: Record<string, string> } | null {
  const here = options.moduleDir ?? dirname(fileURLToPath(import.meta.url));
  const execPath = options.execPath ?? process.execPath;
  const platform = options.platform ?? process.platform;
  const sourceEnv = options.env ?? process.env;
  const isElectron = options.isElectronRuntime
    ?? (sourceEnv.ELECTRON_RUN_AS_NODE === '1' || Boolean(process.versions.electron));
  const electronEnv: Record<string, string> = {};
  if (isElectron) {
    electronEnv.ELECTRON_RUN_AS_NODE = '1';
    if (sourceEnv.NODE_PATH?.trim()) {
      electronEnv.NODE_PATH = sourceEnv.NODE_PATH.trim();
    }
  }
  const withElectronEnv = (command: string, args: string[]) => ({
    command,
    args,
    ...(Object.keys(electronEnv).length > 0 ? { env: electronEnv } : {}),
  });

  // Built unbundled layout: dist/src/agent/external/mcp-bridge.js -> dist/src/cli/bin.js
  const siblingDistBin = resolve(here, '../../cli/bin.js');
  if (existsSync(siblingDistBin)) {
    return withElectronEnv(execPath, [siblingDistBin, 'mcp', 'serve', '--stdio', '--port', String(port)]);
  }
  // Dev source layout (src/agent/external) & npm CLI bundle (dist/gateway/server) -> dist/src/cli/bin.js
  const repoRoot = resolve(here, '../../..');
  const builtFromRoot = resolve(repoRoot, 'dist/src/cli/bin.js');
  if (existsSync(builtFromRoot)) {
    return withElectronEnv(execPath, [builtFromRoot, 'mcp', 'serve', '--stdio', '--port', String(port)]);
  }
  // Packaged Electron bundled server: out/server/gateway.js -> out/server/index.js
  const bundledServerIndex = resolve(here, 'index.js');
  const bundledServerGateway = resolve(here, 'gateway.js');
  if (existsSync(bundledServerIndex) && existsSync(bundledServerGateway) && !existsSync(resolve(here, 'chunks.json'))) {
    return withElectronEnv(execPath, [bundledServerIndex, 'mcp', 'serve', '--stdio', '--port', String(port)]);
  }
  // Dev checkout fallback before dist build: tsx src/cli/bin.ts
  const tsxBin = resolve(repoRoot, platform === 'win32' ? 'node_modules/.bin/tsx.cmd' : 'node_modules/.bin/tsx');
  const devBin = resolve(repoRoot, 'src/cli/bin.ts');
  if (existsSync(tsxBin) && existsSync(devBin)) {
    return {
      command: tsxBin,
      args: [devBin, 'mcp', 'serve', '--stdio', '--port', String(port)],
    };
  }
  return null;
}

function isExternalAgentBrowserAllowed(agentId: string | undefined, cfg: Config | undefined): boolean {
  if (cfg?.browser?.enabled === false) return false;
  if (!agentId) return true;
  try {
    const effective = resolveEffectiveAgentConfigForAgent(agentId);
    return effective.config.tools.browser?.mode !== 'deny'
      && (!effective.config.toolAllowlist || effective.config.toolAllowlist.includes('browser'));
  } catch {
    return false;
  }
}

function filterAgentDisallowedCapabilities(
  ids: Set<string>,
  agentId: string | undefined,
  cfg: Config | undefined,
): void {
  const gw = cfg?.gateway as Record<string, unknown> | undefined;
  const shareExplicitlyDisabled = gw !== undefined
    && (gw.share as { enabled?: boolean } | undefined)?.enabled === false
    && (gw.siteShare as { enabled?: boolean } | undefined)?.enabled === false;
  if (shareExplicitlyDisabled) {
    ids.delete('xopc.share.create');
  }
  if (!isExternalAgentBrowserAllowed(agentId, cfg)) {
    for (const id of [...ids]) {
      if (getBuiltinAllowlistKey(id) === 'browser') ids.delete(id);
    }
  }
  if (!agentId) return;
  try {
    const effective = resolveEffectiveAgentConfigForAgent(agentId);
    const allowlist = effective.config.toolAllowlist;
    if (!allowlist) return;
    for (const id of [...ids]) {
      const builtinTool = getBuiltinAllowlistKey(id);
      if (builtinTool && !allowlist.includes(builtinTool)) {
        ids.delete(id);
      }
    }
  } catch {
    // Keep default grants when agent profile lookup is unavailable.
  }
}

export function resolveBuiltInCapabilityIds(params: {
  contextAccess: 'read_only' | 'read_write';
  agentId?: string;
  conversationId?: string;
  cfg?: Config;
}): string[] {
  const includeWrites = params.contextAccess === 'read_write';
  // Hosted external sessions exclude gateway.admin & low-level runtime diagnostic capabilities by default.
  const ids = new Set<string>(listMcpProductTools(includeWrites, { includeAdmin: false }));
  // Conversation-scoped watch draft/lifecycle and interactive UI tools remain available even in read_only mode.
  if (!includeWrites) {
    for (const id of listMcpProductTools(true, { includeAdmin: false })) {
      if (isAvailableInReadOnlyHosted(id)) ids.add(id);
    }
  }

  filterAgentDisallowedCapabilities(ids, params.agentId, params.cfg);

  const access = resolveUserContextSessionAccess(params.cfg, params.conversationId);
  if (!access.userModel) {
    ids.delete('xopc.user_context.profile');
  }
  if (!access.knowledge) {
    ids.delete('xopc.knowledge.list');
    ids.delete('xopc.knowledge.search');
    ids.delete('xopc.knowledge.write');
  }
  if (!access.crossSessionHistory) {
    ids.delete('xopc.sessions.list');
    ids.delete('xopc.sessions.search');
    ids.delete('xopc.sessions.read');
  }

  // Task-worker collaboration tools are dynamically scoped ONLY to active delegated Task worker sessions.
  const activeTaskSession = (() => {
    if (!params.conversationId) return undefined;
    try {
      return new TaskConversationRepository().resolveActiveExecutionSession(params.conversationId);
    } catch {
      return undefined;
    }
  })();
  if (activeTaskSession) {
    for (const workerCap of TASK_WORKER_CAPABILITY_IDS) {
      if (includeWrites || workerCap === 'xopc.task_worker.handoff_read') {
        ids.add(workerCap);
      }
    }
    // Prevent delegated external workers from recursively spawning new background tasks.
    ids.delete('xopc.tasks.create');
  } else {
    for (const workerCap of TASK_WORKER_CAPABILITY_IDS) {
      ids.delete(workerCap);
    }
  }

  return [...ids];
}

export const DEFAULT_EXTERNAL_CONTEXT_ACCESS: ExternalContextAccess = 'read_write';

export function resolveExternalContextAccess(
  conversationId: string,
  configured: ExternalContextAccess | undefined,
): ExternalContextAccess {
  const access = configured ?? DEFAULT_EXTERNAL_CONTEXT_ACCESS;
  const policy = getSessionInteractionPolicy(conversationId);
  return access === 'read_write' && (policy.mode === 'plan' || policy.access === 'read-only') ? 'read_only' : access;
}

function activeTaskScopeFingerprint(conversationId: string | undefined): string {
  if (!conversationId) return '';
  try {
    const active = new TaskConversationRepository().resolveActiveExecutionSession(conversationId);
    return active ? `${active.taskId}:${active.assignmentEpoch}` : '';
  } catch {
    return '';
  }
}

function grantFingerprint(
  access: 'read_only' | 'read_write',
  capabilities: readonly string[],
  taskScope = '',
): string {
  return JSON.stringify([access, taskScope, [...capabilities].sort()]);
}

/** External credentials are valid only while their issuing Gateway still authorizes the active transcript. */
export function authorizeExternalMcpConnection(connectionId: string, cfg: Config): string | undefined {
  for (const [conversationId, grant] of sessionGrants) {
    if (grant.connectionId !== connectionId) continue;
    const agent = getExternalConversationAgent(conversationId);
    const session = getSessionMetadata(conversationId);
    const contextAccess = resolveExternalContextAccess(conversationId, agent?.execution.contextAccess);
    if (agent?.enabled && !agent.deletedAt && agent.id === grant.agentId
      && session?.transcriptId === grant.transcriptId
      && (contextAccess === 'read_only' || contextAccess === 'read_write')
      && grant.fingerprint === grantFingerprint(
        contextAccess,
        resolveBuiltInCapabilityIds({ contextAccess, agentId: agent.id, conversationId, cfg }),
        activeTaskScopeFingerprint(conversationId),
      )) {
      return conversationId;
    }
    revokeExternalSessionMcpGrant(conversationId);
    return undefined;
  }
}

function getOrCreateBuiltInXopcMcpServer(params: {
  conversationId: string;
  agentId?: string;
  contextAccess: 'read_only' | 'read_write';
  gatewayPort: number;
  capabilityIds?: string[];
  cfg?: Config;
}): ExternalMcpServerSpec | null {
  const cli = resolveXopcCliServeCommand(params.gatewayPort);
  if (!cli) return null;

  const capabilityIds = params.capabilityIds ?? resolveBuiltInCapabilityIds({
    contextAccess: params.contextAccess,
    agentId: params.agentId,
    conversationId: params.conversationId,
    cfg: params.cfg,
  });
  const session = getSessionMetadata(params.conversationId);
  if (!session?.transcriptId) return null;
  const fingerprint = grantFingerprint(
    params.contextAccess,
    capabilityIds,
    activeTaskScopeFingerprint(params.conversationId),
  );

  const now = Date.now();
  const cached = sessionGrants.get(params.conversationId);
  let token: string;

  if (cached && cached.transcriptId === session.transcriptId && cached.agentId === session.agentId && cached.fingerprint === fingerprint && cached.expiresAt - now > GRANT_REFRESH_MARGIN_MS) {
    token = cached.token;
  } else {
    if (cached) revokeExternalSessionMcpGrant(params.conversationId);
    const expiresAt = now + GRANT_TTL_MS;
    const created = createMcpConnection(capabilityIds, {
      name: `External runtime (${params.agentId ?? 'agent'})`,
      toolset: params.contextAccess === 'read_write' ? 'external-read-write' : 'external-read-only',
      expiresAt,
    });
    sessionGrants.set(params.conversationId, {
      fingerprint,
      connectionId: created.connectionId,
      token: created.token,
      expiresAt,
      transcriptId: session.transcriptId,
      agentId: session.agentId,
    });
    token = created.token;
  }

  const env: Record<string, string> = {
    ...(cli.env ?? {}),
    XOPC_MCP_TOKEN: token,
    XOPC_MCP_HOSTED: '1',
  };
  if (process.env.XOPC_CONFIG_PATH?.trim()) env.XOPC_CONFIG_PATH = process.env.XOPC_CONFIG_PATH.trim();
  if (process.env.XOPC_STATE_DIR?.trim()) env.XOPC_STATE_DIR = process.env.XOPC_STATE_DIR.trim();

  return {
    name: 'xopc',
    transport: 'stdio',
    command: cli.command,
    args: cli.args,
    env,
  };
}

/**
 * Resolve enabled third-party MCP servers from xopc config + active agent plugins into a normalized,
 * driver-agnostic list ready for projection into Codex, ACP (AGY), or Claude Code.
 */
export function resolveExternalMcpServers(params: {
  workspaceDir: string;
  agentId?: string;
  cfg?: Config;
}): ExternalMcpServerSpec[] {
  try {
    const cfg = params.cfg ?? loadConfig();
    const merged = loadMergedMcpConfig({
      workspaceDir: params.workspaceDir,
      agentId: params.agentId,
      scope: 'runtime',
      cfg,
    });
    const specs: ExternalMcpServerSpec[] = [];
    for (const [name, raw] of Object.entries(merged.config.mcpServers)) {
      if (!name.trim() || !raw || typeof raw !== 'object') continue;
      const server = raw as Record<string, unknown>;
      if (server.enabled === false) continue;

      const command = typeof server.command === 'string' ? server.command.trim() : '';
      if (command) {
        const args = Array.isArray(server.args)
          ? server.args.filter((item): item is string => typeof item === 'string')
          : [];
        const env = stringMap(server.env);
        const cwd = typeof server.cwd === 'string' && server.cwd.trim() ? server.cwd.trim() : undefined;
        specs.push({
          name,
          transport: 'stdio',
          command,
          args,
          ...(env ? { env } : {}),
          ...(cwd ? { cwd } : {}),
        });
        continue;
      }

      const url = typeof server.url === 'string'
        ? server.url.trim()
        : typeof server.serverUrl === 'string'
          ? server.serverUrl.trim()
          : '';
      if (url) {
        const rawType = typeof server.type === 'string' ? server.type.trim().toLowerCase() : '';
        const transport: 'http' | 'sse' = rawType === 'sse' ? 'sse' : 'http';
        const headers = stringMap(server.headers);
        specs.push({
          name,
          transport,
          url,
          ...(headers ? { headers } : {}),
        });
      }
    }
    return specs;
  } catch (error) {
    log.debug({ err: error, workspaceDir: params.workspaceDir, agentId: params.agentId }, 'Skipped external MCP projection');
    return [];
  }
}

/**
 * Resolve all MCP servers for an external runtime turn: user-configured MCP servers PLUS
 * the scoped built-in `xopc` capability MCP server when `contextAccess` permits it.
 */
export function resolveExternalTurnMcpContext(params: {
  workspaceDir: string;
  agentId?: string;
  conversationId: string;
  projectId?: string;
  contextAccess?: ExternalContextAccess;
  gatewayPort?: number;
  cfg?: Config;
}): { servers: ExternalMcpServerSpec[]; builtInMounted: boolean; grantedCapabilityIds: string[] } {
  const servers = resolveExternalMcpServers({
    workspaceDir: params.workspaceDir,
    agentId: params.agentId,
    cfg: params.cfg,
  });

  const accessTier = resolveExternalContextAccess(params.conversationId, params.contextAccess);
  if ((accessTier !== 'read_only' && accessTier !== 'read_write')
    || servers.some((spec) => spec.name === 'xopc')) {
    revokeExternalSessionMcpGrant(params.conversationId);
    return { servers, builtInMounted: false, grantedCapabilityIds: [] };
  }

  const port = params.gatewayPort ?? activeExternalMcpGatewayPort;
  if (!port) {
    return { servers, builtInMounted: false, grantedCapabilityIds: [] };
  }

  try {
    const cfg = params.cfg ?? loadConfig();
    const grantedCapabilityIds = resolveBuiltInCapabilityIds({
      contextAccess: accessTier,
      agentId: params.agentId,
      conversationId: params.conversationId,
      cfg,
    });
    const builtIn = getOrCreateBuiltInXopcMcpServer({
      conversationId: params.conversationId,
      agentId: params.agentId,
      contextAccess: accessTier,
      gatewayPort: port,
      capabilityIds: grantedCapabilityIds,
      cfg,
    });
    if (builtIn) {
      return { servers: [...servers, builtIn], builtInMounted: true, grantedCapabilityIds };
    }
  } catch (error) {
    log.debug(
      { err: error, conversationId: params.conversationId, agentId: params.agentId },
      'Skipped built-in xopc MCP server attachment',
    );
  }
  return { servers, builtInMounted: false, grantedCapabilityIds: [] };
}

/** Project normalized MCP specs to Codex `thread/start` `config.mcp_servers`. */
export function projectMcpServersForCodex(
  specs: ReadonlyArray<ExternalMcpServerSpec>,
): Record<string, Record<string, unknown>> | undefined {
  if (specs.length === 0) return undefined;
  const out: Record<string, Record<string, unknown>> = {};
  for (const spec of specs) {
    if (spec.transport === 'stdio') {
      out[spec.name] = {
        command: spec.command,
        args: spec.args,
        ...(spec.env ? { env: spec.env } : {}),
        ...(spec.cwd ? { cwd: spec.cwd } : {}),
      };
    } else {
      out[spec.name] = {
        url: spec.url,
        ...(spec.headers ? { http_headers: spec.headers } : {}),
      };
    }
  }
  return out;
}

/** Project normalized MCP specs to ACP `session/new` / `session/load` `mcpServers` array. */
export function projectMcpServersForAcp(
  specs: ReadonlyArray<ExternalMcpServerSpec>,
): Array<Record<string, unknown>> {
  return specs.map((spec) => {
    if (spec.transport === 'stdio') {
      return {
        name: spec.name,
        command: spec.command,
        args: spec.args,
        env: Object.entries(spec.env ?? {}).map(([name, value]) => ({ name, value })),
      };
    }
    return {
      type: spec.transport,
      name: spec.name,
      url: spec.url,
      headers: Object.entries(spec.headers ?? {}).map(([name, value]) => ({ name, value })),
    };
  });
}

/** Project normalized MCP specs to Claude Code `control_request: mcp_set_servers` map. */
export function projectMcpServersForClaude(
  specs: ReadonlyArray<ExternalMcpServerSpec>,
): Record<string, Record<string, unknown>> | undefined {
  if (specs.length === 0) return undefined;
  const out: Record<string, Record<string, unknown>> = {};
  for (const spec of specs) {
    if (spec.transport === 'stdio') {
      out[spec.name] = {
        type: 'stdio',
        command: spec.command,
        args: spec.args,
        ...(spec.env ? { env: spec.env } : {}),
      };
    } else {
      out[spec.name] = {
        type: spec.transport,
        url: spec.url,
        ...(spec.headers ? { headers: spec.headers } : {}),
      };
    }
  }
  return out;
}
