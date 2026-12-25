import { createHash } from 'node:crypto';

import type { AgentTool } from '@earendil-works/pi-agent-core';
import { createToolSearchExtension, type ExtensionFactory, type ToolInfo } from '@earendil-works/pi-coding-agent';
import { Type, type TSchema } from '@sinclair/typebox';

import { codemodeToolCall } from '../tools/codemode-permissions.js';
import { parseExternalToolRef } from '../external-tools/refs.js';
import { getExternalToolRegistry, type ExternalToolRegistry } from '../external-tools/tool-registry.js';
import type { VersionedExternalToolDescriptor } from '../external-tools/types.js';
import {
  defaultMcpToolEnrichmentCache,
  extractOriginalMcpToolName,
  matchesServerFilter,
  normalizeIdentifier,
  rankToolsHybrid,
  type McpToolEnrichmentCache,
  type SearchableToolMetadata,
} from '../mcp/tool-search-index.js';
import { getEmbeddedExecutionRunId, getEmbeddedExecutionSession, runWithEmbeddedExecutionSession } from './execution-context.js';
import { deferredToolContract, getXopcToolMetadata, setXopcToolMetadata } from './tool-metadata.js';
import { xopcToolsToDefinitions } from './xopc-tools-bridge.js';

export const TOOL_DISCOVERY_STATE = 'xopc-tool-discovery';

const DEFAULT_MAX_ACTIVE_DYNAMIC_TOOLS = 16;
const DEFAULT_TRIM_TARGET_DYNAMIC_TOOLS = 12;
const DEFAULT_RECENT_TURN_GRACE = 2;

const PINNED_SYSTEM_TOOLS = new Set([
  'tool_search',
  'codemode',
  'xopc_tool_describe',
  'xopc_tool_execute',
  'xopc_require_connection',
]);

const xopcToolSearchSchema = Type.Object({
  query: Type.Optional(Type.String({
    description: 'Concise capability keywords (English or Chinese). May be omitted only when `server` is provided to browse that MCP server or connector namespace.',
  })),
  server: Type.Optional(Type.String({
    description: 'Optional MCP server or namespace filter (e.g. "github" or "mcp__github") to scope search or browse its tools.',
  })),
  browse: Type.Optional(Type.Boolean({
    description: 'When true, list compact tool summaries without loading full tool schemas into active declarations yet.',
  })),
  limit: Type.Optional(Type.Number({
    description: 'Maximum number of tools to return (1-20, default 8).',
  })),
});

type ToolSearchInput = {
  query?: string;
  server?: string;
  browse?: boolean;
  limit?: number;
};

type DynamicToolUsage = {
  loadedTurn: number;
  lastUsedTurn: number;
  seq: number;
};

function isSearchableExposure(exposure: string | undefined): boolean {
  return exposure === 'deferred' || exposure === 'codemode';
}

function firstLine(text: string | undefined): string {
  return (text ?? '').trim().split(/\r?\n/, 1)[0]?.trim() ?? '';
}

function buildConnectorNativeToolName(
  descriptor: VersionedExternalToolDescriptor,
  takenNames: ReadonlySet<string>,
  existingByRef: ReadonlyMap<string, string>,
): string {
  const existing = existingByRef.get(descriptor.toolRef);
  if (existing) return existing;
  const parsed = parseExternalToolRef(descriptor.toolRef, descriptor.source);
  const ns = (parsed?.namespace ?? descriptor.namespace ?? descriptor.source)
    .replace(/[^A-Za-z0-9_]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 24) || descriptor.source;
  const action = (parsed?.toolName ?? descriptor.title)
    .replace(/[^A-Za-z0-9_]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 36) || 'action';
  const clean = `${ns}__${action}`.slice(0, 64);
  if (!takenNames.has(clean)) return clean;
  const hash = createHash('sha256').update(descriptor.toolRef).digest('hex').slice(0, 8);
  return `${clean.slice(0, 55)}_${hash}`;
}

function toSearchableMetadata(
  tool: ToolInfo,
  deferredByName: ReadonlyMap<string, AgentTool>,
): SearchableToolMetadata {
  const hostTool = deferredByName.get(tool.name);
  const deviceRole = hostTool ? getXopcToolMetadata(hostTool)?.external?.deviceRole : undefined;
  return {
    name: tool.name,
    label: (tool as { label?: string }).label,
    description: tool.description,
    parameters: tool.parameters,
    namespace: tool.namespace,
    annotations: tool.annotations,
    deviceRole,
  };
}

/** One model-facing discovery entry; execution and connection permissions remain host-owned. */
export function createXopcToolSearchExtension(tools: readonly AgentTool[], options: {
  nativeDiscovery?: boolean;
  externalDiscovery?: boolean;
  registry?: ExternalToolRegistry;
  externalTimeoutMs?: number;
  refreshNative?: () => Promise<AgentTool[]>;
  liveTools?: Map<string, AgentTool>;
  enrichmentCache?: McpToolEnrichmentCache;
  maxActiveDynamicTools?: number;
  trimTargetDynamicTools?: number;
  recentTurnGrace?: number;
} = {}): ExtensionFactory {
  let deferred = tools.filter(tool => getXopcToolMetadata(tool)?.exposure === 'deferred');
  const registry = options.externalDiscovery === false ? undefined : options.registry ?? getExternalToolRegistry(tools);
  const nativeDiscovery = options.nativeDiscovery !== false;
  // Use the host wrapper so aliases inherit timeouts, delegation limits and secret handling.
  const gateway = tools.find(tool => tool.name === 'xopc_tool_execute');
  const connectionAvailable = tools.some(tool => tool.name === 'xopc_require_connection'
    && getXopcToolMetadata(tool)?.exposure !== 'hidden');
  const mcpSetupAvailable = tools.some(tool => tool.name === 'mcp_setup');
  const enrichmentCache = options.enrichmentCache ?? defaultMcpToolEnrichmentCache;
  const maxActiveDynamicTools = options.maxActiveDynamicTools ?? DEFAULT_MAX_ACTIVE_DYNAMIC_TOOLS;
  const trimTargetDynamicTools = Math.min(
    maxActiveDynamicTools,
    options.trimTargetDynamicTools ?? DEFAULT_TRIM_TARGET_DYNAMIC_TOOLS,
  );
  const recentTurnGrace = options.recentTurnGrace ?? DEFAULT_RECENT_TURN_GRACE;

  return pi => {
    let currentTurn = 0;
    let activationSeq = 0;
    const dynamicUsage = new Map<string, DynamicToolUsage>();
    const materializedConnectorNamesByRef = new Map<string, string>();

    const isPinnedTool = (name: string, deferredByName: ReadonlyMap<string, AgentTool>): boolean => {
      if (PINNED_SYSTEM_TOOLS.has(name)) return true;
      const hostTool = deferredByName.get(name);
      const role = hostTool ? getXopcToolMetadata(hostTool)?.external?.deviceRole : undefined;
      return role === 'source' || role === 'selected';
    };

    if (typeof pi.on === 'function') {
      pi.on('turn_start', () => {
        currentTurn += 1;
      });
      pi.on('tool_call', event => {
        const entry = dynamicUsage.get(event.toolName);
        if (entry) entry.lastUsedTurn = currentTurn;
      });
    }

    const setActiveTools = (names: string[]) => {
      pi.setActiveTools(names);
      if (!nativeDiscovery) return;
      const active = new Set(pi.getActiveTools());
      for (const name of [...dynamicUsage.keys()]) {
        if (!active.has(name)) dynamicUsage.delete(name);
      }
      pi.appendEntry(TOOL_DISCOVERY_STATE, {
        loaded: deferred
          .filter(tool => active.has(tool.name))
          .map(tool => ({ name: tool.name, contract: deferredToolContract(tool) })),
      });
    };

    /**
     * Cache-friendly append-only activation with bounded working-set LRU eviction.
     * Existing active tools stay in place until dynamic count exceeds `maxActiveDynamicTools`.
     */
    const activateWithBoundedWorkingSet = (
      newlyLoaded: readonly string[],
      keepActive: ReadonlySet<string>,
      extraPinned: readonly string[],
      deferredByName: ReadonlyMap<string, AgentTool>,
    ): string[] => {
      const currentActive = pi.getActiveTools();
      const nextActive = [...currentActive];
      const nextSet = new Set(nextActive);

      for (const name of extraPinned) {
        if (!nextSet.has(name)) {
          nextActive.push(name);
          nextSet.add(name);
        }
      }

      for (const name of newlyLoaded) {
        if (!nextSet.has(name)) {
          nextActive.push(name);
          nextSet.add(name);
        }
        if (!isPinnedTool(name, deferredByName)) {
          dynamicUsage.set(name, { loadedTurn: currentTurn, lastUsedTurn: currentTurn, seq: ++activationSeq });
        }
      }

      for (const name of keepActive) {
        const tracked = dynamicUsage.get(name);
        if (tracked) tracked.lastUsedTurn = currentTurn;
      }

      const dynamicActive = nextActive.filter(name => dynamicUsage.has(name));
      const evicted: string[] = [];
      if (dynamicActive.length > maxActiveDynamicTools) {
        const protectedNames = new Set([...newlyLoaded, ...keepActive]);
        const evictCount = Math.max(0, dynamicActive.length - trimTargetDynamicTools);
        const candidates = dynamicActive
          .filter(name => !protectedNames.has(name) && !isPinnedTool(name, deferredByName))
          .map(name => ({ name, usage: dynamicUsage.get(name)! }))
          .sort((a, b) => {
            const aGrace = currentTurn - a.usage.lastUsedTurn < recentTurnGrace ? 1 : 0;
            const bGrace = currentTurn - b.usage.lastUsedTurn < recentTurnGrace ? 1 : 0;
            return aGrace - bGrace || a.usage.lastUsedTurn - b.usage.lastUsedTurn || a.usage.seq - b.usage.seq;
          });

        for (const candidate of candidates) {
          if (evicted.length >= evictCount) break;
          // Respect grace window unless significantly over cap (+4 overflow safety valve).
          const withinGrace = currentTurn - candidate.usage.lastUsedTurn < recentTurnGrace;
          if (withinGrace && dynamicActive.length - evicted.length <= maxActiveDynamicTools + 4) continue;
          evicted.push(candidate.name);
        }

        if (evicted.length > 0) {
          const evictedSet = new Set(evicted);
          for (const name of evicted) dynamicUsage.delete(name);
          setActiveTools(nextActive.filter(name => !evictedSet.has(name)));
          return evicted;
        }
      }

      if (newlyLoaded.length > 0 || extraPinned.some(name => !currentActive.includes(name))) {
        setActiveTools(nextActive);
      }
      return evicted;
    };

    return createToolSearchExtension()({
      ...pi,
      registerTool(definition) {
        pi.registerTool({
          ...definition,
          parameters: xopcToolSearchSchema as unknown as typeof definition.parameters,
          description:
            'Search or browse tools and connector capabilities using concise keywords (English or Chinese) and optional `server` filter (e.g. server="github"). '
            + 'Use `server` without `query` (or `browse=true`) to inspect a server\'s compact tool menu before loading specific schemas. '
            + 'loadedTools are available by name from the next model call; prefer direct calls after loading for simple 1-2 step operations and `codemode` for batching/filtering. '
            + 'externalTools require xopc_tool_describe, then xopc_tool_execute with the exact revision. '
            + 'Connection and install candidates are recovery options, not executable tools or proof of missing authorization. '
            + 'Use xopc_require_connection only when authorization, installation or account selection is actually required. Source errors do not mean a capability is unavailable. Searches never grant permissions.',
          executionMode: 'sequential',
          reachesTools(input) {
            const server = typeof (input as ToolSearchInput | undefined)?.server === 'string'
              ? (input as ToolSearchInput).server!.trim()
              : '';
            if (!server) return 'all';
            const normalized = normalizeIdentifier(server);
            const stripped = normalized.startsWith('mcp__') ? normalized.slice('mcp__'.length) : normalized;
            return [server, normalized, `mcp__${stripped}`];
          },
          async execute(_id, params, signal) {
            const input = params as ToolSearchInput;
            const limit = input.limit ?? 8;
            const rawQuery = typeof input.query === 'string' ? input.query.trim() : '';
            const serverFilter = typeof input.server === 'string' ? input.server.trim() : '';
            const browseMode = input.browse === true || (!rawQuery && Boolean(serverFilter));

            if (
              !Number.isInteger(limit)
              || limit < 1
              || limit > 20
              || (!rawQuery && !serverFilter)
              || (typeof input.query === 'string' && input.query.length > 2000)
              || serverFilter.length > 200
            ) {
              throw new Error('Tool search requires a nonempty query of at most 2000 characters (or a server filter) and a limit from 1 to 20');
            }
            signal?.throwIfAborted();

            if (nativeDiscovery && options.refreshNative) {
              const fresh = await options.refreshNative();
              signal?.throwIfAborted();
              const names = new Set(fresh.map(tool => tool.name));
              // A device/plugin refresh only owns its own declarations.
              const previous = deferred.filter(tool => {
                const external = getXopcToolMetadata(tool)?.external;
                return external && !materializedConnectorNamesByRef.has(external.toolRef);
              });
              for (const tool of previous) {
                if (names.has(tool.name)) continue;
                options.liveTools?.delete(tool.name);
                pi.registerTool({ ...xopcToolsToDefinitions([tool])[0], exposure: 'hidden' });
              }
              const previousByName = new Map(previous.map(tool => [tool.name, tool]));
              const refreshed = fresh.map(tool => {
                const old = previousByName.get(tool.name);
                if (old && getXopcToolMetadata(old)?.external?.revision === getXopcToolMetadata(tool)?.external?.revision) return old;
                pi.registerTool(xopcToolsToDefinitions([tool])[0]);
                return tool;
              });
              for (const tool of refreshed) options.liveTools?.set(tool.name, tool);
              deferred = [...deferred.filter(tool => !previousByName.has(tool.name)), ...refreshed];
              const removed = new Set(previous.filter(tool => !names.has(tool.name)).map(tool => tool.name));
              setActiveTools(pi.getActiveTools().filter(name => !removed.has(name)));
            }

            const allTools = pi.getAllTools();
            const allByName = new Map(allTools.map(tool => [tool.name, tool]));
            const deferredByName = new Map(deferred.map(tool => [tool.name, tool]));
            const activeSet = new Set(pi.getActiveTools());

            // Seed usage tracking for any already-active searchable tools (e.g. restored from transcript).
            for (const tool of allTools) {
              if (activeSet.has(tool.name) && isSearchableExposure(tool.exposure) && !isPinnedTool(tool.name, deferredByName) && !dynamicUsage.has(tool.name)) {
                dynamicUsage.set(tool.name, { loadedTurn: 0, lastUsedTurn: 0, seq: ++activationSeq });
              }
            }

            const searchableNative = nativeDiscovery
              ? allTools
                .filter(tool => isSearchableExposure(tool.exposure))
                .map(tool => toSearchableMetadata(tool, deferredByName))
              : [];

            const connectorNames = new Set(materializedConnectorNamesByRef.values());
            const nativeServerMatched = Boolean(serverFilter) && searchableNative.some(tool =>
              matchesServerFilter(tool, serverFilter) && !connectorNames.has(tool.name));
            const exactNative = nativeDiscovery && !serverFilter &&
              (activeSet.has(rawQuery) || searchableNative.some(tool => tool.name === rawQuery));
            const shouldQueryExternal = Boolean(registry) && !exactNative && !nativeServerMatched;
            const discoveryBudgetMs = options.externalTimeoutMs ?? 8000;
            const deadline = Date.now() + discoveryBudgetMs;
            const external = shouldQueryExternal && registry
              ? await boundedSearch(
                () => registry.search({ query: `${serverFilter} ${rawQuery}`.trim(), limit, signal, timeoutMs: 4000 }),
                discoveryBudgetMs, signal,
              ) : undefined;
            signal?.throwIfAborted();
            const namespace = normalizeIdentifier(serverFilter);
            const rawExternalTools = (external?.result?.tools ?? []).filter(hit => !serverFilter || Boolean(namespace)
              && (normalizeIdentifier(hit.namespace) === namespace || normalizeIdentifier(`${hit.source}__${hit.namespace}`) === namespace));
            const directory = {
              connectionCandidates: external?.result?.connectionCandidates ?? [],
              installCandidates: external?.result?.installCandidates ?? [],
              selectedConnections: external?.result?.selectedConnections ?? [],
              selectedAccountId: external?.result?.selectedAccountId,
              waitingObjective: external?.result?.waitingObjective,
              sourceErrors: [
                ...(external?.result?.sourceErrors ?? []),
                ...(external?.error ? [{ source: 'connectors', message: external.error }] : []),
                ...(external?.result?.installCatalogError ? [{ source: 'store', message: external.result.installCatalogError }] : []),
              ],
              unavailableSources: external?.result?.unavailableSources ?? [],
            };

            const hasRecovery = Boolean(directory.connectionCandidates.length || directory.installCandidates.length);
            const incomplete = Boolean(directory.sourceErrors.length || directory.unavailableSources.length);
            // The external directory cannot see native matches or the turn's allowed tools.
            const recoveryInstruction = hasRecovery && connectionAvailable
              ? 'Prefer matching executable tools. Only if the requested service needs authorization, account selection or installation, call xopc_require_connection with an exact candidateRef from this result. The host handles authorization and resumes the task automatically.'
              : '';

            // Browse never loads schemas or changes the active working set.
            if (browseMode) {
              const scoped = serverFilter
                ? searchableNative.filter(tool => matchesServerFilter(tool, serverFilter))
                : searchableNative;
              const rankedBrowse = rawQuery
                ? rankToolsHybrid(rawQuery, scoped, { limit, enrichmentCache })
                : scoped
                  .slice()
                  .sort((a, b) => a.name.localeCompare(b.name))
                  .slice(0, limit)
                  .map(tool => ({ name: tool.name, score: 1, exact: false, serverMatched: Boolean(serverFilter) }));

              const nativeMenu = rankedBrowse.map(match => {
                const tool = allByName.get(match.name);
                const meta = scoped.find(item => item.name === match.name);
                const originalName = meta ? extractOriginalMcpToolName(meta) : undefined;
                return {
                  name: match.name,
                  ...(originalName && !match.name.endsWith(`__${originalName}`) ? { originalName } : {}),
                  summary: firstLine(tool?.description),
                  ...(tool?.annotations?.readOnlyHint !== undefined ? { readOnly: tool.annotations.readOnlyHint } : {}),
                  ...(tool?.annotations?.destructiveHint !== undefined ? { destructive: tool.annotations.destructiveHint } : {}),
                  alreadyLoaded: activeSet.has(match.name),
                  nextAction: activeSet.has(match.name) ? 'call' : 'load',
                };
              });

              const externalMenu = rawExternalTools.flatMap(hit => {
                const name = materializedConnectorNamesByRef.get(hit.toolRef) ?? hit.title;
                return nativeMenu.some(entry => entry.name === name) ? [] : [{
                  name, toolRef: hit.toolRef, summary: hit.summary, source: hit.source,
                  alreadyLoaded: activeSet.has(name), nextAction: activeSet.has(name) ? 'call' : 'load',
                }];
              });
              const browsedTools = [...nativeMenu, ...externalMenu].slice(0, limit);
              const payload = {
                mode: 'browse', empty: false,
                ...(serverFilter ? { server: serverFilter } : {}),
                totalMatchingInScope: scoped.length + externalMenu.length,
                browsedTools,
                loadedTools: [],
                alreadyLoaded: browsedTools.filter(item => item.alreadyLoaded).map(item => item.name),
                externalTools: [],
                ...directory,
                scope: { native: nativeDiscovery, connectors: shouldQueryExternal },
                instruction: browsedTools.length > 0
                  ? 'Call already loaded tools directly. For other entries, use tool_search with the namespace and operation name, without browse=true.'
                  : incomplete
                    ? 'Discovery was incomplete. Retry the failed source before concluding a tool is unavailable.'
                    : recoveryInstruction || 'Try tool_search with specific capability keywords.',
              };
              return {
                content: [{ type: 'text', text: JSON.stringify(payload) }],
                details: { ...payload, loaded: [] },
              } as Awaited<ReturnType<typeof definition.execute>>;
            }

            const nonActiveNative = searchableNative.filter(tool => !activeSet.has(tool.name));
            const activeNative = searchableNative.filter(tool => activeSet.has(tool.name));

            // Smart quota: favor native catalog (70%) when mixed, 100% when scoped to a native server.
            const nativeQuota = !nativeDiscovery
              ? 0
              : !shouldQueryExternal
                ? limit
                : limit === 1
                  ? 1
                  : Math.max(1, Math.ceil(limit * 0.7));
            const externalQuota = !shouldQueryExternal
              ? 0
              : !nativeDiscovery
                ? limit
                : limit === 1
                  ? 1
                  : Math.max(1, limit - nativeQuota);

            // Rank full native shortlist up to `limit` in memory so unused external slots backfill immediately.
            const allNativeRanked = nativeDiscovery
              ? rankToolsHybrid(rawQuery, nonActiveNative, {
                limit,
                server: serverFilter || undefined,
                enrichmentCache,
              })
              : [];

            let nativeCount = Math.min(allNativeRanked.length, nativeQuota);
            let externalCount = Math.min(rawExternalTools.length, Math.max(0, Math.min(externalQuota, limit - nativeCount)));

            // Backfill remaining budget in both directions without exceeding `limit`.
            const remainingAfterInitial = Math.max(0, limit - nativeCount - externalCount);
            if (remainingAfterInitial > 0) {
              if (allNativeRanked.length > nativeCount) {
                const addNative = Math.min(remainingAfterInitial, allNativeRanked.length - nativeCount);
                nativeCount += addNative;
              }
              const remainingForExternal = Math.max(0, limit - nativeCount - externalCount);
              if (remainingForExternal > 0 && rawExternalTools.length > externalCount) {
                externalCount += Math.min(remainingForExternal, rawExternalTools.length - externalCount);
              }
            }

            const requestedService = namespace || normalizeIdentifier(rawQuery.split(/\s+/)[0]);
            const preferredHit = rawExternalTools.findIndex(hit => normalizeIdentifier(hit.namespace) === requestedService);
            if (limit === 1 && !exactNative && !allNativeRanked[0]?.exact && requestedService && preferredHit >= 0) {
              rawExternalTools.unshift(...rawExternalTools.splice(preferredHit, 1));
              nativeCount = 0;
              externalCount = 1;
            }
            const loaded = allNativeRanked.slice(0, nativeCount).map(item => item.name);
            const rawSelectedExternal = rawExternalTools.slice(0, externalCount);
            const alreadyLoadedConnectorNames = new Set<string>();

            // Dynamically materialize connected CLI / Composio connector hits into direct-callable native tools
            // so the model can invoke them in 1 hop instead of 2 extra describe -> execute round-trips.
            let externalTools = rawSelectedExternal;
            if (nativeDiscovery && gateway && registry && rawSelectedExternal.length > 0) {
              // Bound speculative schema loading. Remaining references stay usable through the gateway.
              const remainingMs = deadline - Date.now();
              const described = remainingMs > 0 ? await boundedSearch(
                () => registry.service.describe(rawSelectedExternal.slice(0, 3).map(hit => hit.toolRef), signal),
                remainingMs, signal,
              ) : undefined;
              signal?.throwIfAborted();
              const describedMap = new Map(described?.result?.tools.map(tool => [tool.toolRef, tool]));
              if (describedMap.size > 0) {
                const takenNames = new Set(allTools.map(tool => tool.name));
                const remainingExternal: typeof rawSelectedExternal = [];
                for (const hit of rawSelectedExternal) {
                  const descriptor = describedMap.get(hit.toolRef);
                  if (!descriptor) {
                    remainingExternal.push(hit);
                    continue;
                  }
                  const nativeName = buildConnectorNativeToolName(descriptor, takenNames, materializedConnectorNamesByRef);
                  takenNames.add(nativeName);
                  materializedConnectorNamesByRef.set(descriptor.toolRef, nativeName);
                  connectorNames.add(nativeName);
                  const existingTool = deferredByName.get(nativeName);
                  const sameRevision = existingTool && activeSet.has(nativeName)
                    && getXopcToolMetadata(existingTool)?.external?.revision === descriptor.revision;
                  if (sameRevision) {
                    alreadyLoadedConnectorNames.add(nativeName);
                    continue;
                  }
                  const connectorTool = setXopcToolMetadata({
                    name: nativeName,
                    label: descriptor.title,
                    description: [descriptor.description, descriptor.summary,
                      descriptor.batchRead ? 'For codemode batch reads, supply the exact xopcAccountId for the intended account.' : '',
                    ].filter(Boolean).join('\n'),
                    parameters: descriptor.inputSchema as TSchema,
                    execute(id, args, toolSignal, update) {
                      const sessionId = getEmbeddedExecutionSession();
                      const runId = getEmbeddedExecutionRunId();
                      const invoke = () => gateway.execute(id, {
                        toolRef: descriptor.toolRef,
                        revision: descriptor.revision,
                        arguments: args,
                        ...(codemodeToolCall.getStore() === nativeName ? { readOnly: true } : {}),
                      }, toolSignal, update);
                      return sessionId ? runWithEmbeddedExecutionSession(sessionId, invoke, runId) : invoke();
                    },
                  }, {
                    exposure: 'deferred',
                    namespace: { name: `${descriptor.source}__${descriptor.namespace}`, description: descriptor.namespace },
                    outputSchema: descriptor.outputSchema as TSchema | undefined,
                    annotations: descriptor.annotations,
                    external: {
                      toolRef: descriptor.toolRef,
                      revision: descriptor.revision,
                      readOnly: descriptor.batchRead === true,
                    },
                  });
                  const [def] = xopcToolsToDefinitions([connectorTool]);
                  pi.registerTool(def);
                  options.liveTools?.set(nativeName, connectorTool);
                  allByName.set(nativeName, def as unknown as ToolInfo);
                  deferred = [...deferred.filter(tool => tool.name !== nativeName), connectorTool];
                  deferredByName.set(nativeName, connectorTool);
                  if (!loaded.includes(nativeName)) {
                    loaded.push(nativeName);
                  }
                }
                externalTools = remainingExternal;
              }
            }

            // Report already-loaded tools that match exact names or rank strongly for the query.
            const queryNames = new Set(rawQuery.match(/[\w.:-]+/g));
            const activeRanked = nativeDiscovery && activeNative.length > 0
              ? rankToolsHybrid(rawQuery, activeNative, {
                limit: 5,
                server: serverFilter || undefined,
                enrichmentCache,
              })
              : [];
            const alreadyLoadedSet = new Set<string>(alreadyLoadedConnectorNames);
            if (exactNative && activeSet.has(rawQuery)) alreadyLoadedSet.add(rawQuery);
            if (nativeDiscovery) {
              for (const tool of deferred) {
                if (activeSet.has(tool.name) && !loaded.includes(tool.name) && queryNames.has(tool.name)) {
                  alreadyLoadedSet.add(tool.name);
                }
              }
              for (const match of activeRanked) {
                if (!loaded.includes(match.name) && (match.exact || queryNames.has(match.name) || loaded.length === 0)) {
                  alreadyLoadedSet.add(match.name);
                }
              }
            }
            const alreadyLoaded = [...alreadyLoadedSet];

            const extraPinned = externalTools.length > 0 ? ['xopc_tool_describe', 'xopc_tool_execute'] : [];
            const evictedTools = activateWithBoundedWorkingSet(loaded, alreadyLoadedSet, extraPinned, deferredByName);

            const hasMatches = Boolean(loaded.length || alreadyLoaded.length || externalTools.length);
            const hasExternalExecutable = externalTools.length > 0 || loaded.some(name => connectorNames.has(name))
              || alreadyLoaded.some(name => connectorNames.has(name));
            const empty = !hasMatches && !hasRecovery && !incomplete;
            const nativeSummaryText = loaded.length > 0
              ? `Loaded ${loaded.length} tool${loaded.length === 1 ? '' : 's'}. They are available from your next call:\n${loaded
                .map(name => `- ${name}: ${firstLine(allByName.get(name)?.description)}`)
                .join('\n')}`
              : empty
                ? 'No matching tools found.'
                : '';

            const payload = {
              empty,
              loadedTools: loaded.map(name => ({
                name,
                description: allByName.get(name)?.description,
                nextAction: 'call',
              })),
              alreadyLoaded,
              ...(evictedTools.length > 0 ? { evictedTools } : {}),
              externalTools: externalTools.map(tool => ({ ...tool, nextAction: 'describe' })),
              ...directory,
              scope: {
                native: nativeDiscovery,
                connectors: shouldQueryExternal,
                ...(serverFilter ? { server: serverFilter } : {}),
                ...(nativeDiscovery ? {} : { restriction: 'Only the selected Personal request connector, account and curated reads are discoverable.' }),
              },
              instruction: [
                nativeSummaryText,
                alreadyLoaded.length ? `Already loaded: ${alreadyLoaded.join(', ')}. Call these tools directly.` : '',
                hasExternalExecutable ? '' : recoveryInstruction,
                incomplete ? 'Discovery was incomplete. Use available matches or retry the failed source.' : '',
                mcpSetupAvailable && nativeDiscovery && empty
                  ? 'If none of these tools or connector candidates can do the requested task on its named service, call mcp_setup discover with that service name and original purpose before asking for an address or switching to a device. For a general public lookup, use web search instead.'
                  : '',
                externalTools.length ? 'For unresolved externalTools, use xopc_tool_describe then xopc_tool_execute with the exact revision.' : '',
                'No matches alone do not prove missing authorization.',
              ].filter(Boolean).join('\n'),
            };

            return {
              content: [{ type: 'text', text: JSON.stringify(payload) }],
              details: { ...payload, loaded, evictedTools },
            } as Awaited<ReturnType<typeof definition.execute>>;
          },
        });
      },
      setActiveTools,
    });
  };
}

/** Bound directory latency without cancelling another source or executing any operation. */
async function boundedSearch<T>(search: () => Promise<T>, timeoutMs: number, signal?: AbortSignal): Promise<{
  result?: T; error?: string;
}> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(search).then(result => ({ result })),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Connector discovery timed out; retry before declaring the capability unavailable')), timeoutMs);
        onAbort = () => reject(signal?.reason ?? new Error('Tool search aborted'));
        signal?.addEventListener('abort', onAbort, { once: true });
      }),
    ]);
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  } finally {
    clearTimeout(timer);
    if (onAbort) signal?.removeEventListener('abort', onAbort);
  }
}
