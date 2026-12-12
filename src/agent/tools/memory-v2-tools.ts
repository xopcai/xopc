import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';
import { Type } from '@sinclair/typebox';

import { getMemoryFileStore } from '../../memory-store/index.js';
import { inferMemorySensitivity } from '../memory/sensitivity.js';

export interface MemoryV2ToolOptions {
  agentId: string;
  getConversationId: () => string | undefined;
  getProjectId?: () => string | undefined;
  canRead: () => boolean;
  canWrite: () => boolean;
}

const MemoryWriteSchema = Type.Object({
  target: Type.String({
    description:
      'Target memory document: "profile" (global user profile & preferences), "project:<name>" (project-scoped decisions/lessons/todos), "topic:<name>" (global topic notes), "agent:<id>" (agent-specific notes), "journal" (monthly episodic log), or an existing docId.',
  }),
  action: Type.Union([
    Type.Literal('add'),
    Type.Literal('replace'),
    Type.Literal('remove'),
    Type.Literal('toggle_pin'),
    Type.Literal('toggle_check'),
    Type.Literal('set_summary'),
  ]),
  section: Type.Optional(
    Type.String({
      description: 'Target ## section heading (e.g., "协作偏好与规则", "身份与背景", "当前重点与目标", "决策与规范", "踩坑与经验", "待办与承诺").',
    }),
  ),
  content: Type.Optional(Type.String({ maxLength: 1_200, description: 'Concise, self-contained memory statement or summary.' })),
  match: Type.Optional(Type.String({ description: 'Substring or existing statement to locate the entry for replace/remove/toggle actions.' })),
  entryKey: Type.Optional(Type.String({ description: 'Exact entryKey if known from memory_search or memory_read.' })),
  pinned: Type.Optional(Type.Boolean({ description: 'Pin entry so it never decays in recall.' })),
  isHardRule: Type.Optional(Type.Boolean({ description: 'Mark as a strict rule or boundary.' })),
  checked: Type.Optional(Type.Boolean({ description: 'For todo items: false = open [ ], true = done [x].' })),
  recordHistory: Type.Optional(Type.Boolean({ description: 'When replacing a decision/fact, preserve the previous version under ## 历史变更.' })),
});

const MemoryReadSchema = Type.Object({
  docId: Type.String({ description: 'Document ID or relative path from INDEX.md (e.g., "profile", "project-xopc", "projects/xopc.md", "topics/coding.md").' }),
});

const MemorySearchSchema = Type.Object({
  query: Type.String({ description: 'Keywords or phrase to search across ~/.xopc/memory/ Markdown notes.' }),
  includeArchive: Type.Optional(Type.Boolean({ description: 'Whether to include archived notes.' })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 30 })),
});

export function createMemoryWriteTool(options: MemoryV2ToolOptions): AgentTool {
  return {
    name: 'memory_write',
    label: 'Memory Write',
    description:
      'Immediately save, update, pin, or forget durable user or project memory in ~/.xopc/memory/ Markdown files. Use immediately whenever the user asks to remember, correct, or forget something, and report the returned receipt accurately.',
    parameters: MemoryWriteSchema,
    async execute(_toolCallId, raw): Promise<AgentToolResult<{}>> {
      if (!options.canWrite()) {
        return {
          content: [{ type: 'text', text: 'Memory writes are disabled for this conversation (temporary or off).' }],
          details: { status: 'denied', error: 'memory_write_disabled' },
        };
      }

      const input = raw as {
        target: string;
        action: 'add' | 'replace' | 'remove' | 'toggle_pin' | 'toggle_check' | 'set_summary';
        section?: string;
        content?: string;
        match?: string;
        entryKey?: string;
        pinned?: boolean;
        isHardRule?: boolean;
        checked?: boolean;
        recordHistory?: boolean;
      };

      if (input.content) {
        const sensitivity = inferMemorySensitivity(input.content);
        if (sensitivity === 'secret' || sensitivity === 'regulated') {
          return {
            content: [{ type: 'text', text: 'Refused to save credentials, private keys, or regulated identifiers into memory.' }],
            details: { status: 'denied', error: 'sensitive_memory_denied', sensitivity },
          };
        }
      }

      const store = getMemoryFileStore();
      let resolvedTarget = input.target.trim();
      if (resolvedTarget === 'project' && options.getProjectId?.()) {
        resolvedTarget = `project:${options.getProjectId()}`;
      } else if (resolvedTarget === 'agent') {
        resolvedTarget = `agent:${options.agentId}`;
      }

      const resolvedMeta = store.resolveTargetDocPath(resolvedTarget);
      if (resolvedMeta.kind === 'archive') {
        return {
          content: [{ type: 'text', text: `Cannot modify archived memory document: ${resolvedTarget}` }],
          details: { status: 'denied', error: 'archive_readonly', target: resolvedTarget },
        };
      }
      if (
        resolvedMeta.scopeType === 'agent'
        && resolvedMeta.scopeId
        && resolvedMeta.scopeId !== options.agentId
      ) {
        return {
          content: [{ type: 'text', text: `Access denied to agent-scoped memory: ${resolvedTarget}` }],
          details: { status: 'denied', error: 'scope_denied', target: resolvedTarget },
        };
      }

      const receipt = await store.patchTarget(
        resolvedTarget,
        {
          action: input.action,
          section: input.section,
          content: input.content,
          match: input.match,
          entryKey: input.entryKey,
          pinned: input.pinned,
          isHardRule: input.isHardRule,
          checked: input.checked,
          recordHistory: input.recordHistory ?? (input.action === 'replace'),
          origin: 'explicit',
        },
        {
          actor: 'agent_tool',
          conversationId: options.getConversationId(),
        },
      );

      return {
        content: [{ type: 'text', text: JSON.stringify(receipt, null, 2) }],
        details: { receipt, memoryReceipt: receipt },
      };
    },
  } as AgentTool;
}

export function createMemoryReadTool(options: MemoryV2ToolOptions): AgentTool {
  return {
    name: 'memory_read',
    label: 'Memory Read',
    description:
      'Read a complete Markdown memory document listed in INDEX.md (such as a project brief, topic note, or monthly journal) when it is semantically relevant to the user request.',
    parameters: MemoryReadSchema,
    supportsParallel: true,
    async execute(_toolCallId, raw): Promise<AgentToolResult<{}>> {
      if (!options.canRead()) {
        return {
          content: [{ type: 'text', text: 'Memory reading is disabled for this conversation.' }],
          details: { error: 'memory_read_disabled' },
        };
      }
      const { docId } = raw as { docId: string };
      const store = getMemoryFileStore();
      let doc: ReturnType<typeof store.readDoc>;
      try {
        doc = store.readDoc(docId) ?? store.readDocByPath(docId);
      } catch {
        return {
          content: [{ type: 'text', text: `Invalid memory document path: ${docId}` }],
          details: { error: 'invalid_path', docId },
        };
      }
      if (!doc) {
        const available = store.listDocs().map((d) => ({ docId: d.docId, title: d.title, relPath: d.relPath }));
        return {
          content: [{ type: 'text', text: JSON.stringify({ error: `Memory document not found: ${docId}`, available }, null, 2) }],
          details: { error: 'not_found', docId },
        };
      }
      if (doc.frontmatter.scopeType === 'agent' && doc.frontmatter.scopeId && doc.frontmatter.scopeId !== options.agentId) {
        return {
          content: [{ type: 'text', text: `Access denied to agent-scoped memory: ${docId}` }],
          details: { error: 'scope_denied', docId },
        };
      }
      return {
        content: [{ type: 'text', text: doc.rawMarkdown }],
        details: {
          docId: doc.docId,
          title: doc.frontmatter.title,
          relPath: doc.relPath,
          entryCount: doc.entries.length,
        },
      };
    },
  } as AgentTool;
}

export function createMemorySearchTool(options: MemoryV2ToolOptions): AgentTool {
  return {
    name: 'memory_search',
    label: 'Memory Search',
    description:
      'Search across ~/.xopc/memory/ Markdown notes (profile, projects, topics, journals) using full-text BM25 + recency ranking.',
    parameters: MemorySearchSchema,
    supportsParallel: true,
    async execute(_toolCallId, raw): Promise<AgentToolResult<{}>> {
      if (!options.canRead()) {
        return {
          content: [{ type: 'text', text: 'Memory search is disabled for this conversation.' }],
          details: { error: 'memory_read_disabled' },
        };
      }
      const input = raw as { query: string; includeArchive?: boolean; limit?: number };
      const store = getMemoryFileStore();
      const hits = store.search(input.query, {
        agentId: options.agentId,
        projectId: options.getProjectId?.(),
        includeArchive: input.includeArchive,
        limit: input.limit ?? 10,
      });
      return {
        content: [{ type: 'text', text: JSON.stringify({ results: hits }, null, 2) }],
        details: { results: hits, count: hits.length },
      };
    },
  } as AgentTool;
}
