import { z } from 'zod';

import { inferMemorySensitivity } from '../memory-store/sensitivity.js';
import {
  CapabilityError,
  defineExternalCapability,
  defineReadCapability,
  type CapabilityDispatcher,
} from '../capabilities/runtime/dispatcher.js';
import { ExternalEffectNotAppliedError } from '../capabilities/runtime/external-operations.js';
import {
  getMemoryFileStore,
  listIndexedMemoryEntries,
  searchMemoryEntries,
  type IndexedMemoryEntryRecord,
} from '../memory-store/index.js';
import { listCollaborationRules } from '../storage/sqlite/collaboration-rule-repository.js';
import { getUserProfileSnapshot, listPriorityWindows, listUserGoals } from '../user-model/index.js';

const scopeSchema = z.object({
  type: z.enum(['global', 'agent', 'workspace', 'project', 'session']),
  id: z.string().optional(),
});

const knowledgeSummarySchema = z.object({
  id: z.string(),
  kind: z.string(),
  scope: scopeSchema,
  content: z.string(),
  snippet: z.string().optional(),
  confidence: z.number(),
  importance: z.number(),
  updatedAt: z.number(),
});

type KnowledgeSummary = z.infer<typeof knowledgeSummarySchema>;

export const McpUserProfileOutput = z.object({
  profile: z.object({
    callName: z.string().optional(),
    role: z.string().optional(),
    pronouns: z.string().optional(),
    timezone: z.string().optional(),
    locale: z.string().optional(),
  }),
  activeGoals: z.array(z.object({
    id: z.string(),
    title: z.string(),
    desiredOutcome: z.string(),
    scope: scopeSchema,
    targetAt: z.number().optional(),
  })),
  priorityWindows: z.array(z.object({
    id: z.string(),
    targetType: z.string(),
    targetId: z.string(),
    rank: z.enum(['primary', 'secondary', 'background']),
    urgency: z.number(),
    validTo: z.number(),
  })),
  collaborationRules: z.array(z.object({
    id: z.string(),
    category: z.string(),
    priority: z.number(),
    scope: scopeSchema,
    statement: z.string(),
  })),
});

export const McpKnowledgeListOutput = z.object({
  items: z.array(knowledgeSummarySchema),
  hasMore: z.boolean().optional(),
  truncated: z.boolean().optional(),
});

export const McpKnowledgeSearchOutput = z.object({
  query: z.string(),
  items: z.array(knowledgeSummarySchema),
  hasMore: z.boolean().optional(),
  truncated: z.boolean().optional(),
});

export const McpKnowledgeWriteOutput = z.object({
  ok: z.literal(true),
  action: z.enum(['created', 'updated', 'suppressed']),
  item: knowledgeSummarySchema.optional(),
});

export const mcpUserContextTools = {
  'xopc.user_context.profile': { scope: 'workspace.read' as const, output: McpUserProfileOutput },
  'xopc.knowledge.list': { scope: 'workspace.read' as const, output: McpKnowledgeListOutput },
  'xopc.knowledge.search': { scope: 'workspace.read' as const, output: McpKnowledgeSearchOutput },
  'xopc.knowledge.write': {
    scope: 'workspace.write' as const,
    output: McpKnowledgeWriteOutput,
    description: 'Store or update non-sensitive scoped work knowledge (decisions, facts, lessons, commitments) in xopc memory.',
  },
} as const;

function summarizeMemoryV2Entry(
  entry: Pick<IndexedMemoryEntryRecord, 'entryKey' | 'docKind' | 'scopeType' | 'scopeId' | 'projectId' | 'cleanText' | 'sectionTitle' | 'pinned' | 'updatedAt'>,
  mcpProjectIds?: readonly string[],
): KnowledgeSummary | undefined {
  if (['secret', 'regulated'].includes(inferMemorySensitivity(entry.cleanText))) return undefined;
  const scopeType = entry.scopeType === 'project' ? 'project' : entry.scopeType === 'agent' ? 'agent' : 'global';
  const scopeId = scopeType === 'project' ? (entry.projectId || entry.scopeId || undefined) : (entry.scopeId || undefined);
  if (mcpProjectIds?.length) {
    if (scopeType === 'project' && (!scopeId || !mcpProjectIds.includes(scopeId))) return undefined;
    if (scopeType === 'agent') return undefined;
  }
  const kindMap: Record<IndexedMemoryEntryRecord['docKind'], string> = {
    profile: 'workspace_fact',
    project: 'project_fact',
    topic: 'work_thread',
    agent: 'task_lesson',
    journal: 'episode',
    archive: 'note',
  };
  return {
    id: `v2:${entry.entryKey}`,
    kind: kindMap[entry.docKind] ?? 'note',
    scope: { type: scopeType as 'global' | 'agent' | 'workspace' | 'project' | 'session', ...(scopeId ? { id: scopeId } : {}) },
    content: entry.cleanText.slice(0, 2000),
    ...(entry.sectionTitle ? { snippet: `${entry.sectionTitle}: ${entry.cleanText}`.slice(0, 400) } : {}),
    confidence: entry.pinned ? 0.95 : 0.85,
    importance: entry.pinned ? 0.9 : 0.7,
    updatedAt: entry.updatedAt,
  };
}

function dedupeMemorySummaries(items: KnowledgeSummary[], limit: number) {
  const merged: KnowledgeSummary[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const key = item.content.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    merged.push(item);
  }
  const hasMore = merged.length > limit;
  return {
    items: merged.slice(0, limit),
    hasMore,
    ...(hasMore ? { truncated: true } : {}),
  };
}

export function registerUserContextTools(dispatcher: CapabilityDispatcher): void {
  const policy = { majorVersion: 1, effect: 'read' as const, surfaces: ['mcp'] as const, scopes: ['workspace.read'] as const };

  dispatcher.register(defineReadCapability({
    ...policy,
    id: 'xopc.user_context.profile',
    description: 'Read the user’s confirmed profile preferences, active goals, current priority windows, and active collaboration rules so you can tailor responses and work to their style.',
    input: z.strictObject({
      projectId: z.string().trim().min(1).max(200).optional(),
    }),
    output: McpUserProfileOutput,
    execute({ projectId }, context) {
      context.assertCurrent?.();
      const profile = getUserProfileSnapshot();
      const now = Date.now();
      const matchesProject = (scope: { type: string; id?: string }) =>
        !projectId || scope.type === 'global' || scope.type === 'workspace' || (scope.type === 'project' && scope.id === projectId);

      const activeGoals = listUserGoals()
        .filter(goal => goal.status === 'active' && matchesProject(goal.scope))
        .slice(0, 20)
        .map(goal => ({
          id: goal.id,
          title: goal.title,
          desiredOutcome: goal.desiredOutcome,
          scope: goal.scope,
          ...(goal.targetAt !== undefined ? { targetAt: goal.targetAt } : {}),
        }));

      const priorityWindows = listPriorityWindows()
        .filter(win => win.status === 'active' && win.validTo >= now && matchesProject(win.scope))
        .slice(0, 20)
        .map(win => ({
          id: win.id,
          targetType: win.targetType,
          targetId: win.targetId,
          rank: win.rank,
          urgency: win.urgency,
          validTo: win.validTo,
        }));

      const collaborationRules = listCollaborationRules()
        .filter(rule => rule.status === 'active' && matchesProject(rule.scope))
        .sort((a, b) => b.priority - a.priority)
        .slice(0, 30)
        .map(rule => ({
          id: rule.id,
          category: rule.category,
          priority: rule.priority,
          scope: rule.scope,
          statement: rule.statement,
        }));

      return { profile, activeGoals, priorityWindows, collaborationRules };
    },
  }));

  dispatcher.register(defineReadCapability({
    ...policy,
    id: 'xopc.knowledge.list',
    description: 'List active non-sensitive long-term memory and curated knowledge items from xopc, optionally filtered by projectId.',
    input: z.strictObject({
      projectId: z.string().trim().min(1).max(200).optional(),
      limit: z.number().int().min(1).max(50).default(20),
    }),
    output: McpKnowledgeListOutput,
    execute({ projectId, limit }, context) {
      context.assertCurrent?.();
      const entries = listIndexedMemoryEntries({
        projectId,
        onlyMatchingProject: Boolean(projectId),
        limit: Math.min(100, limit * 3),
      })
        .map(entry => summarizeMemoryV2Entry(entry, context.mcpProjectIds))
        .filter((item): item is KnowledgeSummary => Boolean(item));
      return dedupeMemorySummaries(entries, limit);
    },
  }));

  dispatcher.register(defineReadCapability({
    ...policy,
    id: 'xopc.knowledge.search',
    description: 'Full-text search across active non-sensitive user knowledge memory (decisions, project facts, work threads, commitments, lessons).',
    input: z.strictObject({
      query: z.string().trim().min(1).max(1024),
      projectId: z.string().trim().min(1).max(200).optional(),
      limit: z.number().int().min(1).max(30).default(10),
    }),
    output: McpKnowledgeSearchOutput,
    execute({ query, projectId, limit }, context) {
      context.assertCurrent?.();
      const entries = searchMemoryEntries(query, { projectId, limit: Math.min(60, limit * 3) })
        .filter(hit => !projectId || hit.scopeType !== 'agent')
        .map(hit => summarizeMemoryV2Entry(hit, context.mcpProjectIds))
        .filter((item): item is KnowledgeSummary => Boolean(item));
      return {
        query,
        ...dedupeMemorySummaries(entries, limit),
      };
    },
  }));

  dispatcher.register(defineExternalCapability({
    majorVersion: 1,
    effect: 'external-write',
    recovery: 'provider-idempotent',
    surfaces: ['mcp'],
    scopes: ['workspace.write'],
    id: 'xopc.knowledge.write',
    description: mcpUserContextTools['xopc.knowledge.write'].description,
    input: z.strictObject({
      kind: z.enum([
        'work_thread', 'project_fact', 'workspace_fact', 'decision',
        'task_lesson', 'commitment', 'open_question', 'episode', 'note',
      ]),
      content: z.string().trim().min(1).max(4_000),
      canonicalKey: z.string().trim().min(1).max(200),
      scope: z.enum(['workspace', 'project', 'session']).default('workspace'),
      projectId: z.string().trim().min(1).max(200).optional(),
      importance: z.number().min(0).max(1).optional(),
    }),
    output: McpKnowledgeWriteOutput,
    async execute(input, context) {
      context.assertCurrent?.();
      if (['secret', 'regulated'].includes(inferMemorySensitivity(input.content))) {
        const message = 'Sensitive credentials or regulated information cannot be stored as work knowledge.';
        throw new ExternalEffectNotAppliedError(message, { cause: new CapabilityError('FORBIDDEN', message) });
      }
      if (input.scope === 'project' && !input.projectId) {
        const message = 'projectId is required when scope="project".';
        throw new ExternalEffectNotAppliedError(message, { cause: new CapabilityError('INVALID_INPUT', message) });
      }
      if (input.scope === 'session' && !context.conversationId) {
        const message = 'An active session conversationId is required when scope="session".';
        throw new ExternalEffectNotAppliedError(message, { cause: new CapabilityError('INVALID_INPUT', message) });
      }
      const targetScope = input.scope === 'project'
        ? { type: 'project' as const, id: input.projectId! }
        : input.scope === 'session'
          ? { type: 'session' as const, id: context.conversationId! }
          : { type: 'workspace' as const, id: 'default' };
      const topicSlug = input.canonicalKey.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'work-knowledge';
      const target = input.scope === 'project' ? `project:${input.projectId!}` : `topic:${topicSlug}`;
      const importance = input.importance ?? 0.6;
      const receipt = await getMemoryFileStore().patchTarget(
        target,
        {
          action: 'add',
          section: input.kind,
          content: input.content,
          pinned: importance >= 0.85,
          origin: 'explicit',
          sourceRef: context.conversationId ? `xopc://chat/${context.conversationId}` : 'mcp:xopc_knowledge_write',
        },
        {
          actor: 'agent_tool',
          reason: `MCP xopc_knowledge_write (${input.canonicalKey})`,
          ...(context.conversationId ? { conversationId: context.conversationId } : {}),
        },
      );
      if (receipt.status === 'suppressed') {
        return {
          ok: true as const,
          action: 'suppressed' as const,
        };
      }
      return {
        ok: true as const,
        action: receipt.status === 'saved' ? 'created' as const : 'updated' as const,
        item: {
          id: `v2:${receipt.docId}:${input.canonicalKey}`,
          kind: input.kind,
          scope: targetScope,
          content: input.content.slice(0, 2000),
          confidence: 0.85,
          importance,
          updatedAt: Date.now(),
        },
      };
    },
  }));
}
