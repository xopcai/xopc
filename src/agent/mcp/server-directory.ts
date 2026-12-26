import { createHash } from 'node:crypto';

import type { ExtensionFactory, ToolInfo } from '@earendil-works/pi-coding-agent';

import { isXopcDatabaseOpen } from '../../storage/sqlite/connection.js';
import { DurableState } from '../../storage/sqlite/durable-state.js';
import type { NativeMcpConfig } from './native-mcp.js';
import { extractOriginalMcpToolName, normalizeIdentifier, tokenizeBilingual } from './tool-search-index.js';

export const MCP_SERVERS_SECTION = 'mcp_servers';
export const MAX_MCP_DIRECTORY_CHARS = 4096;
const MAX_TIER1_SERVERS = 15;
const MAX_SERVER_SUMMARY_CHARS = 220;

const GENERIC_TOOL_TOKENS = new Set([
  'mcp', 'tool', 'api', 'get', 'set', 'list', 'read', 'write', 'create', 'update', 'delete',
  'remove', 'add', 'new', 'fetch', 'find', 'search', 'query', 'run', 'exec', 'execute',
  'call', 'post', 'put', 'patch', 'by', 'id', 'ids', 'all', 'item', 'items', 'data', 'info',
  'v1', 'v2', 'v3', 'default', 'current', 'one', 'from', 'with', 'for', 'the', 'and',
]);

export type CachedServerSummary = {
  fingerprint: string;
  toolCount: number;
  summary: string;
  updatedAt: number;
};

const MAX_SERVER_SUMMARY_CACHE_ENTRIES = 256;

export class McpServerSummaryCache {
  private readonly memory = new Map<string, CachedServerSummary>();
  private readonly durable = new DurableState<CachedServerSummary>('mcp.server_summary');

  private putMemory(serverName: string, entry: CachedServerSummary): void {
    if (this.memory.size >= MAX_SERVER_SUMMARY_CACHE_ENTRIES && !this.memory.has(serverName)) {
      const oldest = this.memory.keys().next().value;
      if (oldest !== undefined) this.memory.delete(oldest);
    }
    this.memory.set(serverName, entry);
  }

  get(serverName: string): CachedServerSummary | undefined {
    const mem = this.memory.get(serverName);
    if (mem) return mem;
    if (!isXopcDatabaseOpen()) return undefined;
    try {
      const persisted = this.durable.get(serverName);
      if (persisted) {
        this.putMemory(serverName, persisted);
        return persisted;
      }
    } catch {
      // Ignore storage read errors.
    }
    return undefined;
  }

  set(serverName: string, entry: CachedServerSummary): void {
    this.putMemory(serverName, entry);
    if (!isXopcDatabaseOpen()) return;
    try {
      this.durable.set(serverName, entry);
    } catch {
      // Ignore storage write errors.
    }
  }
}

export const defaultMcpServerSummaryCache = new McpServerSummaryCache();

function truncateText(text: string, maxChars: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) return clean;
  if (maxChars <= 1) return '';
  return `${clean.slice(0, maxChars - 1).trimEnd()}…`;
}

/**
 * Synthesize a compact, high-signal 1-line capability summary from a server's offered tools
 * when the server provides neither `config.description` nor MCP `instructions`.
 */
export function synthesizeServerSummaryFromTools(
  serverName: string,
  tools: readonly Pick<ToolInfo, 'name' | 'description'>[],
): string {
  if (tools.length === 0) return '';
  const serverTokens = new Set(tokenizeBilingual(serverName));
  const freq = new Map<string, number>();

  for (const tool of tools) {
    const original = extractOriginalMcpToolName(tool as { name: string; label?: string; description?: string })
      ?? tool.name.split('__').slice(2).join('__');
    const nameTokens = new Set(tokenizeBilingual(original));
    for (const token of nameTokens) {
      if (token.length < 2 || GENERIC_TOOL_TOKENS.has(token) || serverTokens.has(token)) continue;
      freq.set(token, (freq.get(token) ?? 0) + 3);
    }
    const firstDescLine = (tool.description ?? '').trim().split(/\r?\n/, 1)[0] ?? '';
    const descTokens = new Set(tokenizeBilingual(firstDescLine).slice(0, 10));
    for (const token of descTokens) {
      if (token.length < 2 || GENERIC_TOOL_TOKENS.has(token) || serverTokens.has(token)) continue;
      freq.set(token, (freq.get(token) ?? 0) + 1);
    }
  }

  const topTopics = [...freq.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 6)
    .map(([token]) => token);

  const sampleNames = tools
    .slice(0, 4)
    .map(tool => extractOriginalMcpToolName(tool as { name: string; label?: string; description?: string })
      ?? tool.name.split('__').slice(2).join('__'))
    .filter(Boolean);

  if (topTopics.length > 0) {
    return truncateText(`Capabilities: ${topTopics.join(', ')} (e.g. ${sampleNames.slice(0, 3).join(', ')})`, MAX_SERVER_SUMMARY_CHARS);
  }
  if (sampleNames.length > 0) {
    return truncateText(`Tools include: ${sampleNames.join(', ')}`, MAX_SERVER_SUMMARY_CHARS);
  }
  return '';
}

export type ServerDirectoryEntry = {
  name: string;
  namespace: string;
  exposure: 'codemode' | 'deferred' | 'direct' | 'hidden';
  description?: string;
  instructions?: string;
  tools: readonly Pick<ToolInfo, 'name' | 'description'>[];
  hasActiveTools?: boolean;
};

/**
 * Render a 2-tier `<mcp_servers>` prompt section:
 * - Unified routing guidance (eliminating `codemode` vs `tool_search` conflict).
 * - Tier 1: rich 1-line summaries for top/active servers (auto-synthesized if server omits metadata).
 * - Tier 2: compact named directory for any remaining servers so tail servers are never invisible.
 */
export function renderTwoTierMcpDirectory(
  entries: readonly ServerDirectoryEntry[],
  options: {
    maxChars?: number;
    maxTier1?: number;
    codemodeActive?: boolean;
    toolSearchActive?: boolean;
    cache?: McpServerSummaryCache;
  } = {},
): string | undefined {
  const maxChars = options.maxChars ?? MAX_MCP_DIRECTORY_CHARS;
  const maxTier1 = options.maxTier1 ?? MAX_TIER1_SERVERS;
  const cache = options.cache ?? defaultMcpServerSummaryCache;
  const toolSearchActive = options.toolSearchActive !== false;
  const codemodeActive = options.codemodeActive === true;

  const indirect = entries.filter(entry => entry.exposure === 'codemode' || entry.exposure === 'deferred');
  if (indirect.length === 0) return undefined;

  // Prioritize servers that already have active tools or explicit descriptions, then alphabetical.
  const ordered = [...indirect].sort((a, b) => {
    const aActive = a.hasActiveTools ? 1 : 0;
    const bActive = b.hasActiveTools ? 1 : 0;
    if (aActive !== bActive) return bActive - aActive;
    const aHasDesc = a.description?.trim() || a.instructions?.trim() ? 1 : 0;
    const bHasDesc = b.description?.trim() || b.instructions?.trim() ? 1 : 0;
    if (aHasDesc !== bHasDesc) return bHasDesc - aHasDesc;
    return a.name.localeCompare(b.name);
  });

  const routingParts: string[] = ['MCP servers whose tools are loaded on demand:'];
  if (toolSearchActive) {
    routingParts.push('For focused 1-2 step calls, use `tool_search(query, server?)` to load tools and call them directly, or `tool_search(server="<name>")` to browse a server\'s compact tool menu first.');
  }
  if (codemodeActive) {
    routingParts.push('For batching multiple calls (`Promise.allSettled`), loops, or filtering large payloads, use `codemode` (`api()` / `searchTools()` / `describeNamespace()` / `tools.<name>()`).');
  }
  const intro = routingParts.join(' ');

  const resolvedSummaries = ordered.map(entry => {
    const explicit = [entry.description?.trim(), entry.instructions?.trim()].filter(Boolean).join(' — ');
    if (explicit) {
      return { entry, toolCount: entry.tools.length, summary: explicit };
    }
    if (entry.tools.length > 0) {
      const fingerprint = createHash('sha256')
        .update(entry.tools.map(t => `${t.name}:${(t.description ?? '').slice(0, 80)}`).join('\n'))
        .digest('hex')
        .slice(0, 12);
      const cached = cache.get(entry.name);
      if (cached && cached.fingerprint === fingerprint) {
        return { entry, toolCount: cached.toolCount, summary: cached.summary };
      }
      const summary = synthesizeServerSummaryFromTools(entry.name, entry.tools);
      if (summary) {
        cache.set(entry.name, { fingerprint, toolCount: entry.tools.length, summary, updatedAt: Date.now() });
      }
      return { entry, toolCount: entry.tools.length, summary };
    }
    const cached = cache.get(entry.name);
    if (cached) {
      return { entry, toolCount: cached.toolCount, summary: cached.summary };
    }
    return { entry, toolCount: 0, summary: '' };
  });

  const makeHead = (item: { entry: ServerDirectoryEntry; toolCount: number }): string => {
    const countLabel = item.toolCount > 0 ? `, ${item.toolCount} tools` : '';
    const modeLabel = item.entry.exposure === 'codemode' && codemodeActive
      ? (toolSearchActive ? 'tool_search/codemode' : 'codemode')
      : 'tool_search';
    return `- ${item.entry.namespace} (${modeLabel}${countLabel})`;
  };

  const makeTier2Line = (rest: typeof resolvedSummaries): string => {
    if (rest.length === 0) return '';
    const names = rest.map(item => (item.toolCount > 0 ? `${item.entry.name}(${item.toolCount})` : item.entry.name));
    return `- Additional MCP servers (browse via tool_search with server="<name>"): ${names.join(', ')}`;
  };

  let tier1Count = Math.min(resolvedSummaries.length, maxTier1);
  while (tier1Count > 0) {
    const heads = resolvedSummaries.slice(0, tier1Count).map(makeHead);
    const tier2 = makeTier2Line(resolvedSummaries.slice(tier1Count));
    const baseLen = [intro, ...heads, ...(tier2 ? [tier2] : [])].join('\n').length;
    if (baseLen <= maxChars) break;
    tier1Count -= 1;
  }

  const tier1Items = resolvedSummaries.slice(0, tier1Count);
  const tier2Items = resolvedSummaries.slice(tier1Count);
  const tier2Line = makeTier2Line(tier2Items);
  const heads = tier1Items.map(makeHead);
  const baseLen = [intro, ...heads, ...(tier2Line ? [tier2Line] : [])].join('\n').length;
  const perServerDesc = tier1Count > 0
    ? Math.min(MAX_SERVER_SUMMARY_CHARS, Math.max(0, Math.floor((maxChars - baseLen) / tier1Count) - 2))
    : 0;

  const lines = tier1Items.map((item, idx) => {
    const summary = perServerDesc >= 16 && item.summary ? truncateText(item.summary, perServerDesc) : '';
    return summary ? `${heads[idx]}: ${summary}` : heads[idx]!;
  });

  const sections = [intro, ...lines];
  if (tier2Line) {
    const remainingBudget = Math.max(0, maxChars - sections.join('\n').length - 1);
    if (remainingBudget > 32) {
      sections.push(truncateText(tier2Line, remainingBudget));
    }
  }
  return sections.join('\n');
}

/**
 * Post-MCP extension that enriches the `mcp_servers` system prompt section with
 * auto-synthesized summaries, 2-tier folding for large server counts, and unified routing guidance.
 * Must be registered AFTER `createMcpExtension` in `extensionFactories`.
 */
export function createXopcMcpDirectoryExtension(
  mcp: NativeMcpConfig,
  options: { cache?: McpServerSummaryCache } = {},
): ExtensionFactory {
  return pi => {
    pi.on('before_agent_start', event => {
      const allTools = pi.getAllTools();
      const activeSet = new Set(pi.getActiveTools());
      const toolsByNamespace = new Map<string, ToolInfo[]>();
      const instructionsByNamespace = new Map<string, string>();

      for (const tool of allTools) {
        if (!tool.name.startsWith('mcp__') || tool.exposure === 'hidden') continue;
        const nsName = tool.namespace?.name ?? `mcp__${tool.name.slice('mcp__'.length).split('__')[0] ?? ''}`;
        const list = toolsByNamespace.get(nsName) ?? [];
        list.push(tool);
        toolsByNamespace.set(nsName, list);
        if (tool.namespace?.instructions && !instructionsByNamespace.has(nsName)) {
          instructionsByNamespace.set(nsName, tool.namespace.instructions);
        }
      }

      const entries: ServerDirectoryEntry[] = [];
      for (const server of mcp.servers) {
        if (server.config.enabled === false) continue;
        const exposure = (server.config.exposure ?? 'codemode') as ServerDirectoryEntry['exposure'];
        if (exposure === 'hidden') continue;
        const namespace = `mcp__${normalizeIdentifier(server.name)}`;
        const serverTools = toolsByNamespace.get(namespace) ?? [];
        entries.push({
          name: server.name,
          namespace,
          exposure,
          description: typeof server.config.description === 'string' ? server.config.description : undefined,
          instructions: instructionsByNamespace.get(namespace),
          tools: serverTools,
          hasActiveTools: serverTools.some(tool => activeSet.has(tool.name)),
        });
      }

      const rendered = renderTwoTierMcpDirectory(entries, {
        codemodeActive: activeSet.has('codemode'),
        toolSearchActive: activeSet.has('tool_search'),
        cache: options.cache,
      });

      const sections = event.systemPromptOptions?.sections;
      if (!sections) return;
      if (rendered) sections[MCP_SERVERS_SECTION] = rendered;
      else delete sections[MCP_SERVERS_SECTION];
    });
  };
}
