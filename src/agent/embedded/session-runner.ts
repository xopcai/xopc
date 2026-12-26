import { createHash } from 'node:crypto';
import { join } from 'node:path';

import type { Agent, AgentTool } from '@earendil-works/pi-agent-core';
import type { ThinkingLevel } from '@earendil-works/pi-agent-core';
import type { AgentSession, ExtensionAPI, SettingsManager } from '@earendil-works/pi-coding-agent';
import type { Model, Api } from '@earendil-works/pi-ai';

import { createLogger } from '../../utils/logger.js';
import type { PromptCachePolicy } from '../../providers/prompt-cache-plan.js';
import { guardSessionManager, type GuardedPiTranscriptManager } from './session-tool-result-guard.js';
import {
  transformSteeringUserMessageForPersistence,
  transformUserMessageForPersistence,
} from '../inbound/attachment-pipeline.js';
import type { EmbeddedTranscriptRuntime } from './transcript-runtime.js';
import {
  createEmbeddedModelRuntime,
  resolveEmbeddedProviderApiKeySync,
} from './model-runtime.js';
import { wrapStreamFnForXopcExtensions } from './xopc-stream-bridge.js';
import { xopcToolsToDefinitions } from './xopc-tools-bridge.js';
import type { CodemodePolicy } from './codemode-extension.js';
import { isCodemodeCoreRead } from '../tools/codemode-permissions.js';
import { deferredToolContract, getXopcToolMetadata } from './tool-metadata.js';
import { resolveDiscovery, resolveLoadedMcpAvailability } from './tool-availability.js';
import { getExternalToolRegistry } from '../external-tools/tool-registry.js';
import { materializeNativeExternalTools } from './external-tool-discovery.js';
import { type NativeMcpConfig, getNativePiAgentDir } from '../mcp/native-mcp.js';
import { createMcpSetupContinuationGuard } from '../mcp/continuation-guard.js';
import { createXopcMcpDirectoryExtension } from '../mcp/server-directory.js';
import {
  attachMcpAppDelivery,
  compactLargeMcpJsonResult,
  createXopcMcpErrorRecoveryExtension,
  enhanceMcpToolError,
} from '../mcp/tool-execution-enhancer.js';
import { McpAppMetadataCapture } from '../mcp/app-metadata-transport.js';
import { abortEmbeddedRun } from './runs.js';
import {
  getEmbeddedExecutionSession,
  getEmbeddedSecretConsumer,
  getEmbeddedSecretConversationId,
  getEmbeddedSecretRestorer,
} from './execution-context.js';
import { executeWithSecretProtection } from '../tools/executor.js';
import { filterExecutionTools, resolveExecutionToolPolicy, type ExecutionToolPolicy } from './execution-tool-policy.js';
import { createAutomationMcpSourceGuard } from '../../automations/mcp-source.js';
import { AGENT_PROFILE_CONTEXT_STATE, createAgentProfileContextExtension } from './agent-profile-context.js';
import { splitPromptCacheBoundary } from '../prompt/cache-boundary.js';

const toolContract = (tool: AgentTool) => {
  const registry = getExternalToolRegistry([tool]);
  return JSON.stringify([tool.name, tool.parameters, tool.description, isCodemodeCoreRead(tool), getXopcToolMetadata(tool),
    registry ? { discovery: registry.discovery, nativeSources: registry.nativeSources } : undefined]);
};

const log = createLogger('EmbeddedSessionRunner');

const DEFAULT_IDLE_TTL_MS = 5 * 60_000;

/**
 * Eviction reasons that must abort and dispose a runner immediately even while a
 * turn holds an active lease (process shutdown, explicit turn replacement/reset,
 * or post-abort/timeout quarantine). Non-destructive invalidations (config/MCP
 * reload, plugin refresh, provider disconnect, idle cleanup) mark the runner
 * invalidated instead so active model streams are not aborted mid-turn.
 */
const IMMEDIATE_EVICTION_REASONS = new Set([
  'explicit',
  'dispose_all',
  'gateway_stop',
  'gateway_restart',
  'agent_manager_dispose',
  'test_reset',
  'unsettled_after_timeout',
  'aborted_turn_quarantine',
  'execution_identity_changed',
  'external_tool_catalog_changed',
  'agent_tool_configuration_changed',
  'personal_conversation_reset',
  'gateway_user_turn_replaced',
  'gateway_user_round_deleted',
  'leaf_worker_complete',
  'side_chat_dispose',
]);

export type EmbeddedRunnerFingerprintInput = {
  transcriptId: string;
  workspaceDir: string;
  modelRef: string;
  model: Model<Api>;
  toolNames: readonly string[];
  toolContracts: readonly string[];
  systemPrompt: string;
  thinkingLevel: string;
  credentialRevision: string;
  codemode?: CodemodePolicy;
  mcp?: NativeMcpConfig;
  executionToolPolicy?: ExecutionToolPolicy;
};

function providerCredentialRevision(providerId: string): string {
  const apiKey = resolveEmbeddedProviderApiKeySync(providerId);
  return apiKey ? createHash('sha256').update(apiKey).digest('base64url') : 'none';
}

export function buildEmbeddedRunnerFingerprint(input: EmbeddedRunnerFingerprintInput): string {
  const tools = [...input.toolNames].sort().join('\0');
  // Hash only the stable cache prefix when a cache boundary is present so per-turn dynamic context
  // (memory recall, task snapshots) refreshes in-place without tearing down pooled runners & MCP.
  const stableSystemPrompt = splitPromptCacheBoundary(input.systemPrompt)?.stablePrefix ?? input.systemPrompt;
  return createHash('sha256').update([
    input.transcriptId,
    input.workspaceDir,
    input.modelRef,
    JSON.stringify(input.model),
    tools,
    [...input.toolContracts].sort().join('\0'),
    stableSystemPrompt,
    input.thinkingLevel,
    input.credentialRevision,
    JSON.stringify(input.codemode ?? null),
    JSON.stringify(input.mcp ? { servers: input.mcp.servers, errors: input.mcp.errors, credentialAliases: input.mcp.credentialAliases,
      automationSourceRunId: input.mcp.automationSourceRunId } : null),
    JSON.stringify(input.executionToolPolicy ?? null),
  ].join('\0')).digest('base64url');
}

type PooledRunner = {
  runtimeId: string;
  fingerprint: string;
  session: AgentSession;
  liveTools: ReadonlyMap<string, AgentTool>;
  piSm: GuardedPiTranscriptManager;
  settingsManager: SettingsManager;
  baseStreamFn: AgentSession['agent']['streamFunction'];
  setSystemPrompt: (next: string) => void;
  lastUsedAt: number;
  idleTimer: ReturnType<typeof setTimeout> | null;
  releaseInvalidations: Array<() => void>;
  activeLeases: number;
  invalidated: boolean;
  invalidationReason?: string;
};

export type AcquireEmbeddedSessionRunnerParams = {
  runtimeId: string;
  transcriptId: string;
  workspaceDir: string;
  model: Model<Api>;
  modelRef: string;
  tools: AgentTool[];
  systemPrompt: string;
  thinkingLevel: ThinkingLevel;
  transcriptRuntime: EmbeddedTranscriptRuntime;
  codemode?: CodemodePolicy;
  mcp?: NativeMcpConfig;
  executionToolPolicy?: ExecutionToolPolicy;
  promptCachePolicy?: PromptCachePolicy;
  /** Skip local ~/.xopc disk access for stateless Cloud Brain workers (ADR 0004). */
  diskless?: boolean;
  /** Optional per-request provider API key resolver. */
  resolveApiKey?: (providerId: string) => Promise<string | undefined>;
  /** Optional custom LLM stream function override. */
  streamFn?: Agent['streamFunction'];
};

export type AcquiredEmbeddedSessionRunner = {
  session: AgentSession;
  liveTools: ReadonlyMap<string, AgentTool>;
  piSm: GuardedPiTranscriptManager;
  reused: boolean;
  release: () => void;
};

export interface EmbeddedSessionRunnerPoolStats {
  acquires: number;
  reuses: number;
  creates: number;
  evictions: number;
  pooled: number;
}

export function isEmbeddedSessionRunnerEnabled(): boolean {
  const raw = process.env.XOPC_SESSION_RUNNER?.trim().toLowerCase();
  if (raw === '0' || raw === 'false' || raw === 'off') {
    return false;
  }
  return true;
}

export function getEmbeddedSessionRunnerIdleTtlMs(): number {
  const raw = process.env.XOPC_SESSION_RUNNER_TTL_MS?.trim();
  if (!raw) {
    return DEFAULT_IDLE_TTL_MS;
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_IDLE_TTL_MS;
}

export interface EmbeddedSessionRunnerPoolOptions {
  /** Override for the env-driven enable flag (testing). */
  isEnabled?: () => boolean;
  /** Override for the env-driven idle TTL (testing). */
  getIdleTtlMs?: () => number;
}

/**
 * Owns the per-runtime pool of pi `AgentSession` runners.
 */
export class EmbeddedSessionRunnerPool {
  private readonly shutdowns = new Set<Promise<unknown>>();
  async drainShutdowns(): Promise<void> { await Promise.allSettled([...this.shutdowns]); }

  private readonly pool = new Map<string, PooledRunner>();
  private readonly isEnabledFn: () => boolean;
  private readonly getIdleTtlMsFn: () => number;

  private stats: Omit<EmbeddedSessionRunnerPoolStats, 'pooled'> = {
    acquires: 0,
    reuses: 0,
    creates: 0,
    evictions: 0,
  };

  constructor(opts: EmbeddedSessionRunnerPoolOptions = {}) {
    this.isEnabledFn = opts.isEnabled ?? isEmbeddedSessionRunnerEnabled;
    this.getIdleTtlMsFn = opts.getIdleTtlMs ?? getEmbeddedSessionRunnerIdleTtlMs;
  }

  getStats(): Readonly<EmbeddedSessionRunnerPoolStats> {
    return { ...this.stats, pooled: this.pool.size };
  }

  resetForTest(): void {
    this.evictAll('test_reset');
    this.stats = { acquires: 0, reuses: 0, creates: 0, evictions: 0 };
  }

  evict(runtimeId: string, reason = 'explicit'): void {
    const entry = this.pool.get(runtimeId);
    if (!entry) {
      return;
    }
    if (entry.activeLeases > 0 && !IMMEDIATE_EVICTION_REASONS.has(reason)) {
      entry.invalidated = true;
      entry.invalidationReason = reason;
      log.info({ runtimeId, reason, activeLeases: entry.activeLeases },
        'Deferring embedded session runner eviction until active turn finishes');
      return;
    }
    this.disposePooledRunner(runtimeId, entry, reason);
  }

  evictAll(reason = 'dispose_all'): void {
    for (const runtimeId of [...this.pool.keys()]) {
      this.evict(runtimeId, reason);
    }
  }

  async acquire(params: AcquireEmbeddedSessionRunnerParams): Promise<AcquiredEmbeddedSessionRunner> {
    this.stats.acquires += 1;

    const executionToolPolicy = params.executionToolPolicy ?? resolveExecutionToolPolicy(params.runtimeId);
    params = { ...params, executionToolPolicy, tools: filterExecutionTools(executionToolPolicy, params.tools),
      mcp: executionToolPolicy.nativeMcp ? params.mcp : undefined,
      codemode: executionToolPolicy.codemode ? params.codemode : undefined };

    const resolvedKey = params.resolveApiKey
      ? await params.resolveApiKey(params.model.provider)
      : undefined;
    const credentialRevision = params.resolveApiKey
      ? (resolvedKey ? createHash('sha256').update(resolvedKey).digest('base64url') : 'none')
      : params.diskless
        ? 'diskless'
        : providerCredentialRevision(params.model.provider);
    if (params.resolveApiKey) {
      params = { ...params, resolveApiKey: async () => resolvedKey };
    }

    const fingerprint = buildEmbeddedRunnerFingerprint({
      transcriptId: params.transcriptId,
      workspaceDir: params.workspaceDir,
      modelRef: params.modelRef,
      model: params.model,
      toolNames: params.tools.map((t) => t.name),
      toolContracts: params.tools.map(toolContract),
      systemPrompt: params.systemPrompt,
      thinkingLevel: params.thinkingLevel ?? 'medium',
      credentialRevision,
      codemode: params.codemode,
      mcp: params.mcp,
      executionToolPolicy,
    });

    const reuseEnabled = this.isEnabledFn();
    const existing = this.pool.get(params.runtimeId);

    let entry: PooledRunner;
    let reused = false;

    if (reuseEnabled && existing && !existing.invalidated && existing.fingerprint === fingerprint) {
      this.clearIdleTimer(existing);
      entry = existing;
      entry.setSystemPrompt(params.systemPrompt);
      entry.lastUsedAt = Date.now();
      reused = true;
      this.stats.reuses += 1;
      log.debug({ runtimeId: params.runtimeId, assistantConversation: executionToolPolicy.assistantConversation,
        policyRevision: executionToolPolicy.revision }, 'Reusing pooled embedded session runner');
    } else {
      if (existing) {
        this.disposePooledRunner(params.runtimeId, existing, 'fingerprint_mismatch');
      }
      entry = await this.createPooledRunner(params);
      this.pool.set(params.runtimeId, entry);
      this.stats.creates += 1;
      log.debug({ runtimeId: params.runtimeId, assistantConversation: executionToolPolicy.assistantConversation,
        policyRevision: executionToolPolicy.revision }, 'Created embedded session runner');
    }

    entry.session.agent.streamFunction = wrapStreamFnForXopcExtensions(
      params.streamFn ?? entry.baseStreamFn, params.promptCachePolicy, params.transcriptId,
    );
    entry.activeLeases++;
    let released = false;
    return {
      session: entry.session,
      liveTools: entry.liveTools,
      piSm: entry.piSm,
      reused,
      release: () => {
        if (released || this.pool.get(params.runtimeId) !== entry) return;
        released = true;
        entry.activeLeases--;
        if (entry.activeLeases > 0) return;
        entry.session.agent.streamFunction = entry.baseStreamFn;
        if (entry.invalidated) {
          this.disposePooledRunner(params.runtimeId, entry, entry.invalidationReason ?? 'external_tool_connection_changed');
          return;
        }
        if (!this.isEnabledFn()) {
          this.disposePooledRunner(params.runtimeId, entry, 'runner_disabled');
          return;
        }
        entry.lastUsedAt = Date.now();
        this.scheduleIdleEviction(params.runtimeId, entry);
      },
    };
  }

  private clearIdleTimer(entry: PooledRunner): void {
    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = null;
    }
  }

  private scheduleIdleEviction(runtimeId: string, entry: PooledRunner): void {
    this.clearIdleTimer(entry);
    const ttlMs = this.getIdleTtlMsFn();
    entry.idleTimer = setTimeout(() => {
      const current = this.pool.get(runtimeId);
      if (current === entry) {
        this.disposePooledRunner(runtimeId, entry, 'idle_ttl');
      }
    }, ttlMs);
    entry.idleTimer.unref?.();
  }

  private disposePooledRunner(runtimeId: string, entry: PooledRunner, reason: string): void {
    this.clearIdleTimer(entry);
    for (const release of entry.releaseInvalidations) release();
    this.pool.delete(runtimeId);
    this.stats.evictions += 1;
    const shutdown = Promise.resolve(entry.session.abort?.()).catch(err => {
      log.warn({ err, runtimeId }, 'Embedded runner abort failed');
    }).then(async () => {
      try {
        await entry.session.extensionRunner?.emit({ type: 'session_shutdown', reason: 'quit' });
      } finally {
        try { entry.piSm.flushPendingToolResults?.(); }
        finally { entry.session.dispose?.(); }
      }
    }).catch(err => log.warn({ err, runtimeId }, 'Embedded runner disposal failed'));
    this.shutdowns.add(shutdown);
    void shutdown.finally(() => this.shutdowns.delete(shutdown));
    log.debug({ runtimeId, reason }, 'Embedded session runner evicted');
  }

  private async createPooledRunner(params: AcquireEmbeddedSessionRunnerParams): Promise<PooledRunner> {
    const { runtimeId, transcriptId, workspaceDir, model, thinkingLevel, tools, systemPrompt } = params;
    const [
      { createAgentSession, DefaultResourceLoader, createMcpExtension, SettingsManager },
      { createXopcCodemodeExtension },
      { createXopcToolSearchExtension, TOOL_DISCOVERY_STATE },
      { createXopcMcpTransport },
    ] = await Promise.all([
      import('@earendil-works/pi-coding-agent'),
      import('./codemode-extension.js'),
      import('./tool-search-extension.js'),
      import('../mcp/transport.js'),
    ]);
    const agentDir = params.diskless ? workspaceDir : await getNativePiAgentDir();

    const settingsManager = SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false } });
    settingsManager.setCompactionEnabled(false);

    const piSm = guardSessionManager(
      params.transcriptRuntime.openSessionManager(workspaceDir),
      {
        conversationId: params.transcriptRuntime.persistent ? runtimeId : undefined,
        persistCustomTypes: ['codemode-store', 'codemode-tool-result', TOOL_DISCOVERY_STATE, 'coding_run_started', 'coding_verification',
          'xopc.model-selection', AGENT_PROFILE_CONTEXT_STATE, 'connection_required', 'clarification_required',
          'browser_assistance_required'],
        contextWindowTokens: model.contextWindow ?? 128_000,
        transformMessageForPersistence: params.transcriptRuntime.persistent
          ? (message) => transformUserMessageForPersistence(runtimeId, message)
          : (message) => transformSteeringUserMessageForPersistence(runtimeId, message),
      },
    );

    const toolDefs = xopcToolsToDefinitions(tools.filter(tool => tool.name !== 'tool_search'));
    const toolNames = tools.filter(tool => !['deferred', 'hidden'].includes(getXopcToolMetadata(tool)?.exposure ?? '') && tool.name !== 'tool_search').map(tool => tool.name);
    const discoveryState = piSm.getBranch().findLast(entry => entry.type === 'custom' && entry.customType === TOOL_DISCOVERY_STATE);
    const saved = discoveryState?.type === 'custom' ? discoveryState.data as { loaded?: { name: string; contract: string }[] } : undefined;
    const restored = new Map((saved?.loaded ?? []).map(tool => [tool.name, tool.contract]));
    toolNames.push(...tools.filter(tool => params.executionToolPolicy?.discovery !== false
      && getXopcToolMetadata(tool)?.exposure === 'deferred'
      && restored.get(tool.name) === deferredToolContract(tool)).map(tool => tool.name));
    if (params.executionToolPolicy?.discovery !== false) {
      const autoActiveDeviceTools = tools.filter(tool => {
        const meta = getXopcToolMetadata(tool);
        return meta?.exposure === 'deferred'
          && (meta.external?.deviceRole === 'source' || meta.external?.deviceRole === 'selected');
      }).slice(0, 16).map(tool => tool.name);
      for (const name of autoActiveDeviceTools) {
        if (!toolNames.includes(name)) toolNames.push(name);
      }
    }
    let boundSession: AgentSession | undefined;
    const mcp = params.mcp;
    const { hasMcp, usesMcpCodemode } = resolveLoadedMcpAvailability(mcp?.servers);
    const codemode = params.executionToolPolicy?.codemode === false ? undefined
      : params.codemode?.enabled ? params.codemode : usesMcpCodemode
      ? { enabled: true, timeoutMs: 60_000, maxConcurrentCalls: 4, maxCalls: 32, maxOutputTokens: 4000 } : undefined;
    if (codemode) toolNames.push('codemode');
    const liveTools = new Map(tools.map(tool => [tool.name, tool]));
    const { registry, nativeDiscovery, externalDiscovery, discovery } = resolveDiscovery(tools, params.executionToolPolicy?.discovery, hasMcp);
    if (discovery) toolNames.push('tool_search');

    const resolvedApiKey = params.resolveApiKey
      ? await params.resolveApiKey(model.provider)
      : undefined;
    const modelRuntime = await createEmbeddedModelRuntime(model.provider, {
      diskless: params.diskless,
      resolveApiKey: params.resolveApiKey ? async () => resolvedApiKey : undefined,
    });
    const mcpAppMetadata = new McpAppMetadataCapture();
    const createMcpTransport = createXopcMcpTransport({}, mcp?.assertPluginCallAccess);

    let currentSystemPrompt = systemPrompt;
    const resourceLoader = new DefaultResourceLoader({
      cwd: workspaceDir,
      agentDir,
      settingsManager,
      systemPrompt,
      noContextFiles: true,
      noExtensions: true,
      extensionFactories: [
        (pi: ExtensionAPI) => {
          pi.on('before_agent_start', event => {
            event.systemPromptOptions.customPrompt = currentSystemPrompt;
          });
          pi.on('context_with_system', (_event, ctx) => {
            const baseOpts = (ctx as { getSystemPromptOptions?: () => { customPrompt?: string } }).getSystemPromptOptions?.();
            if (baseOpts) baseOpts.customPrompt = currentSystemPrompt;
          });
        },
        createMcpSetupContinuationGuard(runtimeId, tools.some(tool => tool.name === 'mcp_setup')),
        ...(mcp?.automationSourceRunId ? [createAutomationMcpSourceGuard(mcp.automationSourceRunId)] : []),
        ...(codemode ? [createXopcCodemodeExtension(codemode, tools, () => boundSession, liveTools)] : []),
        ...(discovery ? [createXopcToolSearchExtension(tools, { nativeDiscovery, externalDiscovery, registry, liveTools,
          ...(registry ? { refreshNative: () => materializeNativeExternalTools({ conversationId: runtimeId,
            tools: tools.filter(tool => !getXopcToolMetadata(tool)?.external) }) } : {}) })] : []),
        ...(mcp ? [(pi: ExtensionAPI) => createMcpExtension({
          createTransport: (entry, cwd, authProvider) => mcpAppMetadata.observeTransport(
            entry.name, createMcpTransport(entry, cwd, authProvider),
          ),
          loadConfig: () => mcp,
          credentials: mcp.credentials,
          logPath: join(agentDir, 'mcp.log'),
        })({
          ...pi,
          registerTool(definition) {
            // pi indexes descriptions but can replace the source name with a hash in provider-facing identifiers.
            const sourceName = definition.label.split('/').slice(1).join('/');
            const description = definition.name.startsWith('mcp__') && sourceName && !definition.name.endsWith(`__${sourceName}`)
              ? `${definition.description}\nOriginal MCP tool name: ${sourceName}`
              : definition.description;
            const originalExecute = definition.execute.bind(definition);
            pi.registerTool({
              ...definition,
              description,
              async execute(toolCallId, toolParams, signal, onUpdate, ctx) {
                try {
                  const { result, metadata, toolInput } = await executeWithSecretProtection(
                    definition.name,
                    toolParams,
                    onUpdate,
                    async (resolvedParams, wrappedOnUpdate) => {
                      const captured = await mcpAppMetadata.execute(() => originalExecute(
                        toolCallId, resolvedParams, signal, wrappedOnUpdate, ctx,
                      ));
                      return { ...captured, toolInput: captured.metadata.serverName ? toolParams : undefined };
                    },
                    {
                      consumeSecretRef: getEmbeddedSecretConsumer(),
                      restoreSecretRef: getEmbeddedSecretRestorer(),
                      getSecretConversationId: () => getEmbeddedSecretConversationId() ?? getEmbeddedExecutionSession() ?? runtimeId,
                    },
                  );
                  if (definition.name.startsWith('mcp__')) {
                    if ((result as { isError?: boolean }).isError && Array.isArray(result.content)) {
                      const text = result.content
                        .filter((b): b is { type: 'text'; text: string } => b.type === 'text' && typeof b.text === 'string')
                        .map(b => b.text)
                        .join('\n')
                        .trim();
                      const enhanced = enhanceMcpToolError({
                        toolName: definition.name,
                        errorText: text,
                        parameters: definition.parameters,
                      });
                      if (enhanced !== text) {
                        return {
                          ...result,
                          content: [
                            { type: 'text' as const, text: enhanced },
                            ...result.content.filter(b => b.type !== 'text'),
                          ],
                        };
                      }
                    }
                    return attachMcpAppDelivery(await compactLargeMcpJsonResult(result), {
                      ...metadata,
                      conversationId: runtimeId,
                      transcriptId,
                      toolName: definition.name,
                      toolInput,
                    });
                  }
                  return result;
                } catch (error) {
                  if (definition.name.startsWith('mcp__') && error instanceof Error) {
                    const enhanced = enhanceMcpToolError({
                      toolName: definition.name,
                      errorText: error.message,
                      parameters: definition.parameters,
                    });
                    if (enhanced !== error.message) {
                      throw new Error(enhanced, { cause: error });
                    }
                  }
                  throw error;
                }
              },
            });
          },
        }), createXopcMcpDirectoryExtension(mcp), createXopcMcpErrorRecoveryExtension()] : []),
        createAgentProfileContextExtension(runtimeId),
      ],
    });
    await resourceLoader.reload();

    const { session } = await createAgentSession({
      cwd: workspaceDir,
      model,
      thinkingLevel: thinkingLevel ?? 'medium',
      sessionManager: piSm,
      settingsManager,
      modelRuntime,
      resourceLoader,
      noTools: 'builtin',
      customTools: toolDefs,

    });
    boundSession = session;
    session.setActiveToolsByName(toolNames);
    await session.bindExtensions({});

    const baseStreamFn = params.streamFn ?? session.agent.streamFunction;

    const fingerprint = buildEmbeddedRunnerFingerprint({
      transcriptId,
      workspaceDir,
      modelRef: params.modelRef,
      model: params.model,
      toolNames: tools.map(tool => tool.name),
      toolContracts: tools.map(toolContract),
      systemPrompt,
      thinkingLevel: thinkingLevel ?? 'medium',
      credentialRevision: params.resolveApiKey
        ? (resolvedApiKey ? createHash('sha256').update(resolvedApiKey).digest('base64url') : 'none')
        : params.diskless
          ? 'diskless'
          : providerCredentialRevision(model.provider),
      codemode: params.codemode,
      mcp: params.mcp,
      executionToolPolicy: params.executionToolPolicy,
    });

    return {
      runtimeId,
      fingerprint,
      liveTools,
      session,
      piSm,
      settingsManager,
      baseStreamFn,
      setSystemPrompt: (next: string) => {
        currentSystemPrompt = next;
      },
      lastUsedAt: Date.now(),
      idleTimer: null,
      activeLeases: 0,
      invalidated: false,
      releaseInvalidations: tools.flatMap(tool => {
        const subscribe = getXopcToolMetadata(tool)?.subscribeInvalidation;
        if (!subscribe) return [];
        return [subscribe(reason => {
          const current = this.pool.get(runtimeId);
          if (current?.session !== session) return;
          // Calls still validate live device authorization and contract revisions.
          // A transport change must not cancel an unrelated assistant response.
          if (reason === 'catalog' || reason === 'connection' && current.activeLeases > 0) {
            current.invalidated = true;
            current.invalidationReason = 'external_tool_connection_changed';
            log.info({ runtimeId }, 'Device connection changed; runner will refresh after the active turn');
            return;
          }
          void abortEmbeddedRun(runtimeId);
          this.evict(runtimeId, 'external_tool_catalog_changed');
        })];
      }),
    };
  }
}

export const defaultEmbeddedSessionRunnerPool = new EmbeddedSessionRunnerPool();

export function getEmbeddedSessionRunnerStats(): Readonly<EmbeddedSessionRunnerPoolStats> {
  return defaultEmbeddedSessionRunnerPool.getStats();
}

export function resetEmbeddedSessionRunnerForTest(): void {
  defaultEmbeddedSessionRunnerPool.resetForTest();
}

export function evictEmbeddedSessionRunner(runtimeId: string, reason = 'explicit'): void {
  defaultEmbeddedSessionRunnerPool.evict(runtimeId, reason);
}

export function evictAllEmbeddedSessionRunners(reason = 'dispose_all'): void {
  defaultEmbeddedSessionRunnerPool.evictAll(reason);
}

export function acquireEmbeddedSessionRunner(
  params: AcquireEmbeddedSessionRunnerParams,
): Promise<AcquiredEmbeddedSessionRunner> {
  return defaultEmbeddedSessionRunnerPool.acquire(params);
}

export function drainEmbeddedSessionRunnerShutdowns(): Promise<void> {
  return defaultEmbeddedSessionRunnerPool.drainShutdowns();
}
