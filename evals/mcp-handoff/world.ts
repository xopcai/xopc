import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ProjectStore } from '../../src/projects/project-store.js';
import { SessionStore } from '../../src/session/store.js';
import { canShareConversationHistory, canSearchHistoryEntry } from '../../src/session/history-recall-policy.js';
import { updateSessionConfig } from '../../src/storage/sqlite/config-repository.js';
import { closeXopcDatabase, openXopcDatabase } from '../../src/storage/sqlite/connection.js';
import { createConversation } from '../../src/storage/sqlite/conversation-repository.js';
import { appendTranscriptEntry, loadCompactionSourceSnapshot } from '../../src/storage/sqlite/transcript-repository.js';
import type { McpHandoffCase, McpHandoffExpect, RecordedToolCall } from './schema.js';
import {
  buildExternalWarmContextBrief,
  buildPortableSessionHandoff,
  buildSystemPromptFromSource,
  CapabilityDispatcher,
  CapabilityError,
  ConfigSchema,
  createSessionCapabilityDispatcher,
  createSessionSearchTool,
  getSourceToolCatalogForHarness,
  parseToolArguments,
  toolFailure,
  toolResult,
  wrapExternalFirstTurnHandoffPrompt,
  type CapabilityContext,
  type Config,
  type EvalToolDefinition,
} from './source-context.js';

export interface SeededEvalWorld {
  tempDir: string;
  config: Config;
  dispatcher: CapabilityDispatcher;
  mcpContext: CapabilityContext;
  projectIdsByKey: Map<string, string>;
  conversationIdsByKey: Map<string, string>;
  entryIdsByKey: Map<string, string>;
  activeConversationId?: string;
  activeProjectId?: string;
  handoffPromptBlock?: string;
  warmContextBrief?: string;
  systemPrompt: string;
  userPrompt: string;
  tools: EvalToolDefinition[];
  resolvedExpect: McpHandoffExpect;
  resolvePlaceholders: (text: string) => string;
  executeToolCall: (rawToolName: string, rawArgs: Record<string, unknown>) => Promise<RecordedToolCall>;
  dispose: () => void;
}

export function normalizeEvalToolName(rawName: string): string {
  const trimmed = rawName.trim();
  const stripped = trimmed.replace(/^mcp__[^_]+__/, '');
  if (stripped.startsWith('xopc.sessions.')) {
    return stripped.replaceAll('.', '_');
  }
  return stripped;
}

function resolvePlaceholdersInValue<T>(value: T, replace: (text: string) => string): T {
  if (typeof value === 'string') return replace(value) as T;
  if (Array.isArray(value)) return value.map((item) => resolvePlaceholdersInValue(item, replace)) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = resolvePlaceholdersInValue(v, replace);
    }
    return out as T;
  }
  return value;
}

let worldLockTail: Promise<void> = Promise.resolve();

/**
 * Serializes EvalWorld ownership across concurrent callers in the same Node process
 * because `openXopcDatabase` uses a process-global singleton (`cachedDatabase`) and
 * `createEvalWorld` mutates process-global `process.env.XOPC_STATE_DIR`.
 */
export async function acquireWorldLock(): Promise<() => void> {
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  const previous = worldLockTail;
  worldLockTail = worldLockTail.then(
    () => next,
    () => next,
  );
  await previous;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    release();
  };
}

export async function createEvalWorld(testCase: McpHandoffCase): Promise<SeededEvalWorld> {
  const releaseLock = await acquireWorldLock();
  const prevStateDir = process.env.XOPC_STATE_DIR;
  let tempDir: string | undefined;
  let disposed = false;

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    try {
      try {
        closeXopcDatabase();
      } catch {
        // Ignore cleanup errors.
      }
      if (prevStateDir === undefined) delete process.env.XOPC_STATE_DIR;
      else process.env.XOPC_STATE_DIR = prevStateDir;
      if (tempDir) {
        rmSync(tempDir, { recursive: true, force: true });
      }
    } finally {
      releaseLock();
    }
  };

  try {
    tempDir = mkdtempSync(join(tmpdir(), 'xopc-eval-mcp-handoff-'));
    process.env.XOPC_STATE_DIR = tempDir;
    openXopcDatabase({ path: join(tempDir, 'xopc.db') });
    const worldSpec = testCase.setup.world;
    const config = ConfigSchema.parse({
      userContext: {
        enabled: worldSpec?.crossSessionHistory ?? true,
      },
    });

    const projectStore = new ProjectStore();
    const projectIdsByKey = new Map<string, string>();
    const conversationIdsByKey = new Map<string, string>();
    const entryIdsByKey = new Map<string, string>();

    for (const proj of worldSpec?.projects ?? []) {
      const created = projectStore.create({
        name: proj.name,
        workspaceRoot: tempDir,
        ...(proj.description ? { description: proj.description } : {}),
        ...(proj.outcome ? { outcome: proj.outcome } : {}),
      });
      projectIdsByKey.set(proj.key, created.id);
    }

    const baseTime = 1_760_000_000_000;
    let timeOffset = 0;

    for (const session of worldSpec?.sessions ?? []) {
      const projectId = session.projectKey ? projectIdsByKey.get(session.projectKey) : undefined;
      const parentConversationId = session.parentSessionKey
        ? conversationIdsByKey.get(session.parentSessionKey)
        : undefined;

      const created = createConversation(
        {
          agentId: session.agentId,
          sourceChannel: session.channel ?? 'webchat',
          ...(projectId ? { projectId } : {}),
          ...(session.name ? { name: session.name } : {}),
          ...(parentConversationId ? { parentConversationId } : {}),
          ...(session.sessionType ? { sessionType: session.sessionType } : {}),
          ...(session.hiddenFromSessionList ? { hiddenFromSessionList: true } : {}),
          ...(session.customData ? { customData: session.customData } : {}),
        },
        tempDir,
      );
      conversationIdsByKey.set(session.key, created.key);

      if (session.userContextMode) {
        updateSessionConfig(created.key, { userContextMode: session.userContextMode }, tempDir);
      }

      for (const msg of session.messages) {
        timeOffset += 1_000;
        const ts = msg.timestamp ?? baseTime + timeOffset;
        const metadata = msg.hiddenFromClient ? { hiddenFromClient: true } : undefined;
        if (msg.role === 'user') {
          appendTranscriptEntry(created.key, {
            role: 'user',
            content: msg.text,
            timestamp: ts,
            ...(metadata ? { metadata } : {}),
          });
        } else {
          appendTranscriptEntry(created.key, {
            role: 'assistant',
            content: [{ type: 'text', text: msg.text }],
            timestamp: ts,
            ...(metadata ? { metadata } : {}),
          } as never);
        }
      }

      const snapshot = loadCompactionSourceSnapshot(created.key);
      if (snapshot) {
        let msgCursor = 0;
        for (const entry of snapshot.entries) {
          const rowRole = (entry.row as { role?: unknown }).role;
          if (rowRole !== 'user' && rowRole !== 'assistant') continue;
          const specMsg = session.messages[msgCursor];
          msgCursor += 1;
          if (specMsg?.entryKey) {
            entryIdsByKey.set(`${session.key}:${specMsg.entryKey}`, entry.entryId);
          }
        }
      }
    }

    const activeConversationId = worldSpec?.activeSessionKey
      ? conversationIdsByKey.get(worldSpec.activeSessionKey)
      : undefined;
    const activeProjectId = worldSpec?.activeProjectKey
      ? projectIdsByKey.get(worldSpec.activeProjectKey)
      : undefined;

    const mcpProjectIds = worldSpec?.mcpProjectKeys
      ?.map((key) => projectIdsByKey.get(key))
      .filter((id): id is string => Boolean(id));

    let handoffPromptBlock: string | undefined;
    if (worldSpec?.handoffSourceKey) {
      const sourceId = conversationIdsByKey.get(worldSpec.handoffSourceKey);
      if (!sourceId) {
        throw new Error(`Unknown handoffSourceKey "${worldSpec.handoffSourceKey}" in case ${testCase.id}`);
      }
      const sourceSpec = worldSpec.sessions.find((s) => s.key === worldSpec.handoffSourceKey);
      const sourceSnapshot = loadCompactionSourceSnapshot(sourceId);
      const built = buildPortableSessionHandoff({
        sourceConversationId: sourceId,
        sourceTranscriptId: sourceSnapshot?.transcriptId ?? 'tr-source',
        sourceSessionName: sourceSpec?.name,
        sourceAgentId: sourceSpec?.agentId ?? 'main',
        sourceAgentName: worldSpec.handoffSourceAgentName,
        targetConversationId: activeConversationId ?? 'conv-target',
        targetAgentId: worldSpec.handoffTargetAgentId ?? 'codex-1',
        targetAgentName: worldSpec.handoffTargetAgentName,
        entries: sourceSnapshot?.entries ?? [],
        ...(worldSpec.handoffMaxChars ? { maxChars: worldSpec.handoffMaxChars } : {}),
        ...(worldSpec.handoffMaxTokens ? { maxTokens: worldSpec.handoffMaxTokens } : {}),
        createdAt: '2026-11-28T12:00:00.000Z',
      });
      if (!built) {
        throw new Error(`Failed to build portable session handoff for case ${testCase.id}`);
      }
      handoffPromptBlock = built.externalPromptBlock;
      if (activeConversationId) {
        appendTranscriptEntry(activeConversationId, built.originEntry);
      }
    }

    const dispatcher = createSessionCapabilityDispatcher(() => config);
    const mcpContext: CapabilityContext = {
      principalId: 'eval:mcp-handoff',
      actor: { kind: 'agent', id: worldSpec?.handoffTargetAgentId ?? 'eval-external' },
      surface: 'mcp',
      scopes: ['workspace.read'],
      ...(activeConversationId ? { conversationId: activeConversationId } : {}),
      ...(mcpProjectIds && mcpProjectIds.length > 0 ? { mcpProjectIds } : {}),
      authorize: () => true,
    };

    const warmContextBrief = testCase.setup.harness === 'external-mcp'
      ? buildExternalWarmContextBrief({
          conversationId: activeConversationId ?? 'conv-eval-active',
          projectId: activeProjectId,
          contextAccess: worldSpec?.contextAccess ?? 'read_only',
          builtInMcpMounted: true,
          cfg: config,
        })
      : undefined;

    const resolvePlaceholders = (text: string): string =>
      text
        .replace(/\{\{proj:([^}]+)\}\}/g, (full, key: string) => projectIdsByKey.get(key) ?? full)
        .replace(/\{\{conv:([^}]+)\}\}/g, (full, key: string) => conversationIdsByKey.get(key) ?? full)
        .replace(/\{\{entry:([^:}]+):([^}]+)\}\}/g, (full, sKey: string, eKey: string) =>
          entryIdsByKey.get(`${sKey}:${eKey}`) ?? full,
        );

    const systemPrompt = buildSystemPromptFromSource({
      harness: testCase.setup.harness,
      warmContextBrief,
      systemHint: testCase.setup.systemHint ? resolvePlaceholders(testCase.setup.systemHint) : undefined,
    });

    const rawUserPrompt = resolvePlaceholders(testCase.prompt);
    const userPrompt = testCase.setup.role === 'handoff-child' || handoffPromptBlock
      ? wrapExternalFirstTurnHandoffPrompt(handoffPromptBlock, rawUserPrompt)
      : rawUserPrompt;

    const tools = getSourceToolCatalogForHarness(testCase.setup.harness, config);
    const resolvedExpect = resolvePlaceholdersInValue(testCase.expect, resolvePlaceholders);

    const sessionStore = new SessionStore({ config });
    const embeddedSearchTool = createSessionSearchTool({
      getSessionStore: () => sessionStore,
      getPrimaryModel: () => ({ id: 'eval-model', provider: 'eval', api: 'openai-completions' } as never),
      getCurrentConversationId: () => activeConversationId,
      canAccess: () => worldSpec?.crossSessionHistory ?? true,
      canRecallConversation: (targetId) => canShareConversationHistory(config, targetId, activeConversationId),
      canRecallEntry: (targetId, entryId, content) =>
        canSearchHistoryEntry({ conversationId: activeConversationId }, targetId, entryId, content),
      localOnly: true,
    });

    const executeToolCall = async (
      rawToolName: string,
      rawArgs: Record<string, unknown>,
    ): Promise<RecordedToolCall> => {
      const normalized = normalizeEvalToolName(rawToolName);

      if (normalized === 'session_search' && testCase.setup.harness === 'embedded') {
        try {
          const out = await embeddedSearchTool.execute(`eval-${Date.now()}`, rawArgs);
          const textContent = out.content
            .filter((part): part is { type: 'text'; text: string } => part.type === 'text')
            .map((part) => part.text)
            .join('\n');
          let parsed: unknown = textContent;
          try {
            parsed = JSON.parse(textContent);
          } catch {
            // Keep string payload if non-JSON.
          }
          const detailsError = (out.details as { error?: unknown } | undefined)?.error;
          return {
            tool: normalized,
            rawTool: rawToolName,
            input: rawArgs,
            result: parsed,
            ...(typeof detailsError === 'string' ? { failed: true, errorCode: detailsError } : {}),
          };
        } catch (error) {
          return {
            tool: normalized,
            rawTool: rawToolName,
            input: rawArgs,
            result: { error: error instanceof Error ? error.message : String(error) },
            failed: true,
            errorCode: 'EXECUTION_ERROR',
          };
        }
      }

      if (normalized === 'read_file' && testCase.setup.harness === 'embedded') {
        const filePath = typeof rawArgs.path === 'string' ? rawArgs.path : '';
        const content = worldSpec?.workspaceFiles?.[filePath];
        if (content === undefined) {
          return {
            tool: normalized,
            rawTool: rawToolName,
            input: rawArgs,
            result: { error: `ENOENT: ${filePath}` },
            failed: true,
            errorCode: 'NOT_FOUND',
          };
        }
        return {
          tool: normalized,
          rawTool: rawToolName,
          input: rawArgs,
          result: { path: filePath, content },
        };
      }

      const capabilityId = normalized.startsWith('xopc_sessions_')
        ? normalized.replaceAll('_', '.')
        : normalized;

      try {
        const descriptor = dispatcher.describe(capabilityId, mcpContext);
        const parsed = parseToolArguments(descriptor, rawArgs);
        if (!parsed) {
          const failure = toolFailure(
            'INVALID_INPUT',
            undefined,
            descriptor.effect === 'read'
              ? 'Read tools must omit idempotencyKey'
              : 'Write tools require a valid idempotencyKey',
          );
          return {
            tool: normalized,
            rawTool: rawToolName,
            input: rawArgs,
            result: JSON.parse(failure.content[0]!.text),
            failed: true,
            errorCode: 'INVALID_INPUT',
          };
        }
        const data = (await dispatcher.call(capabilityId, parsed.input, mcpContext)) as Record<string, unknown>;
        const wrapped = toolResult(data);
        return {
          tool: normalized,
          rawTool: rawToolName,
          input: rawArgs,
          result: wrapped.structuredContent,
        };
      } catch (error) {
        const code = error instanceof CapabilityError ? error.code : 'INTERNAL';
        const message = error instanceof Error ? error.message : String(error);
        const failure = toolFailure(code, undefined, message);
        return {
          tool: normalized,
          rawTool: rawToolName,
          input: rawArgs,
          result: JSON.parse(failure.content[0]!.text),
          failed: true,
          errorCode: code,
        };
      }
    };

    return {
      tempDir,
      config,
      dispatcher,
      mcpContext,
      projectIdsByKey,
      conversationIdsByKey,
      entryIdsByKey,
      activeConversationId,
      activeProjectId,
      handoffPromptBlock,
      warmContextBrief,
      systemPrompt,
      userPrompt,
      tools,
      resolvedExpect,
      resolvePlaceholders,
      executeToolCall,
      dispose,
    };
  } catch (error) {
    dispose();
    throw error;
  }
}
