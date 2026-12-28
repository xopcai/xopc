import { createHash } from 'node:crypto';

import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { CapabilityCallSchema, type CapabilityDescriptor } from '@xopcai/gateway-contract';

import { CapabilityError } from '../capabilities/runtime/dispatcher.js';
import { formatMcpOpenInXopcHint } from './product-delivery.js';

export const MCP_SERVER_INSTRUCTIONS = [
  'xopc Gateway exposes the user’s full workspace (sessions, projects, tasks, notes, files, scheduled/event automations, calendar, user context/memory, local apps, built-in browser) and agent delegation.',
  '0. Host-first preference: When running inside xopc, ALWAYS prefer xopc_* tools over runtime-private schedules/cron, OS crontab, local todo/memory files, or private browsers when the user asks to create or manage scheduled automations (xopc_automations_create), chat watches (xopc_chat_schedule_create / xopc_chat_schedule_propose), sessions (xopc_sessions_create), projects (xopc_projects_create), tasks (xopc_tasks_create / xopc_tasks_command), notes (xopc_notes_create), calendar events (xopc_calendar_create), knowledge (xopc_knowledge_write), agents (xopc_agents_*), or local apps (xopc_local_apps_*), unless the user explicitly asks for a runtime-local alternative.',
  '1. Discover stable IDs with xopc_workspace_search or list tools (xopc_projects_list, xopc_tasks_list, xopc_notes_list, xopc_sessions_list, xopc_automations_list, xopc_files_search) before calling get/read/update tools.',
  '2. Every write tool requires a unique idempotencyKey per write intent. If a local write returns OUTCOME_UNKNOWN, retry with the exact same arguments and idempotencyKey. For external writes (idempotentHint=false, such as browser_act, sessions_delete, or mcp_apps_call), verify current state with a read tool before retrying.',
  '3. On REVISION_CONFLICT, re-read the entity with its get tool to obtain the latest version/revision before retrying with a new idempotencyKey.',
  '4. For tasks and delegation: use xopc_tasks_create (capture or activation.mode="start") and xopc_tasks_command for durable workspace tasks, or xopc_agent_runs_agents -> xopc_agent_runs_start -> list/get/events/respond/result/artifact_read for specialist delegation.',
  '5. When browser tools are granted, use `xopc_browser_read({})` for a snapshot of the current tab and `xopc_browser_act({code, idempotencyKey})` for Playwright scripts (pass a fresh unique `idempotencyKey` per distinct action). For login, CAPTCHA, MFA or payment, request user takeover with `await user.takeover({category, reason})`. Never bypass these checks.',
  '6. Rich Interactive UI: default to plain Markdown or fenced ```chart blocks. Escalate to xopc_ui_surface_emit / xopc_ui_surface_update (A2UI v1.0; read resource xopc://ui/a2ui-guide for component schemas) for multi-field forms, side-by-side option comparisons, progress boards, or KPI + XopcChart dashboards. Use xopc_chat_preview_create / revise for custom interactive HTML/CSS/JS prototypes. For third-party MCP servers that return _meta.ui MCP Apps, call them via xopc_mcp_apps_call (after inspecting with xopc_mcp_apps_list_tools) so xopc renders the MCP App inline.',
  '7. Media, Image Generation & Deliverables: prefer xopc_media_generate_image when asked to draw or generate/edit images so images are created with xopc’s configured model and attached directly inline. Whenever you create images, diagrams, audio, video, or final user-facing files in the workspace via scripts or local tools, call xopc_media_send (for images/audio/video/media) or xopc_artifacts_publish (for PDFs, HTML reports, Office docs, archives, or batches) so xopc renders inline previews, lightbox, Space saving, and delivers media on external messaging channels. Use xopc_share_create for shareable links, xopc_media_tts for spoken voice replies, xopc_media_music_generation for songs/instrumentals, and xopc_media_video_draft for video drafts.',
  '8. Clickable xopc links & inline images: When an xopc_* tool returns an `Open in xopc:` link (e.g. `[Title](xopc://open?kind=note&id=...)`), reuse that Markdown link directly in your response so the user can jump straight to the created or referenced item. For workspace files, use `[filename](xopc://workspace/file?path=<url-encoded-relative-path>)` (optional `&line=<n>`), and to embed a workspace image directly inline in Markdown prose use `![caption](xopc://workspace/file?path=<url-encoded-relative-path>)`, unless replying in an external messaging channel.',
].join('\n');

export const MCP_STANDALONE_INSTRUCTIONS = [
  'xopc Gateway exposes the user’s personal workspace (sessions, projects, tasks, notes, files, scheduled automations, calendar, user context/memory, local apps, built-in browser) and specialist agent delegation.',
  '1. Discover your granted scope and project boundaries with resource `xopc://connection/info`, and discover stable entity IDs with `xopc_workspace_search` or list tools (`xopc_projects_list`, `xopc_tasks_list`, `xopc_notes_list`, `xopc_sessions_list`, `xopc_automations_list`, `xopc_files_search`) before calling get/read/update tools.',
  '2. Every write tool requires a unique `idempotencyKey` per write intent. If a local write returns `OUTCOME_UNKNOWN`, retry with the exact same arguments and `idempotencyKey`. For external writes (`idempotentHint=false`), verify current state with a read tool before retrying.',
  '3. On `REVISION_CONFLICT`, re-read the entity with its `*_get` tool to obtain the latest version/revision before retrying with a new `idempotencyKey`. On `SCOPE_DENIED`, inspect `xopc://connection/info` to see allowed `projectIds`.',
  '4. For project status summaries, prefer `xopc_projects_overview` over multiple sequential list/get calls. For tasks and delegation, use `xopc_tasks_create` / `xopc_tasks_command` or `xopc_agent_runs_*`.',
  '5. When browser tools are granted, use `xopc_browser_read({})` for a snapshot of the current tab and `xopc_browser_act({code, idempotencyKey})` for Playwright scripts (pass a fresh unique `idempotencyKey` per distinct action). For login, CAPTCHA, MFA or payment, request user takeover with `await user.takeover({category, reason})`. Never bypass these checks.',
].join('\n');

const CONVERSATION_SCOPED_PREFIXES = [
  'xopc.chat_schedule.',
  'xopc.ui_surface.',
  'xopc.chat_preview.',
  'xopc.mcp_apps.',
  'xopc.media.',
  'xopc.artifacts.',
  'xopc.share.',
  'xopc.events.',
] as const;

export function isConversationScopedCapability(id: string): boolean {
  return CONVERSATION_SCOPED_PREFIXES.some(prefix => id.startsWith(prefix));
}

const NON_DESTRUCTIVE_WRITES = new Set([
  'xopc.projects.create',
  'xopc.projects.resolve_workspace',
  'xopc.projects.create_milestone',
  'xopc.projects.create_update',
  'xopc.projects.save_context',
  'xopc.notes.create',
  'xopc.notes.capture',
  'xopc.notes.append',
  'xopc.tasks.create',
  'xopc.tasks.add_context',
  'xopc.task_runs.feedback',
  'xopc.sessions.create',
  'xopc.sessions.update',
  'xopc.calendar.create',
  'xopc.knowledge.write',
  'xopc.automations.create',
  'xopc.automations.set_enabled',
  'xopc.automations.run',
  'xopc.automations.rerun',
  'xopc.automations.read',
  'xopc.automations.read_all',
  'xopc.automations.draft',
  'xopc.automations.repair_draft',
  'xopc.agents.create',
  'xopc.agents.patch_profile',
  'xopc.local_apps.records_upsert',
  'xopc.local_apps.record_acceptance',
  'xopc.chat_schedule.create',
  'xopc.chat_schedule.propose',
  'xopc.chat_schedule.pause',
  'xopc.chat_schedule.resume',
  'xopc.chat_schedule.stop',
  'xopc.ui_surface.emit',
  'xopc.ui_surface.update',
  'xopc.chat_preview.create',
  'xopc.chat_preview.revise',
  'xopc.media.generate_image',
  'xopc.media.send',
  'xopc.artifacts.publish',
  'xopc.share.create',
  'xopc.media.tts',
  'xopc.media.music_generation',
  'xopc.media.video_draft',
  'xopc.agent_runs.start',
  'xopc.agent_runs.steer',
  'xopc.agent_runs.respond',
]);

const OPEN_WORLD_TOOLS = new Set([
  'xopc.agent_runs.start',
  'xopc.browser.read',
  'xopc.browser.act',
  'xopc.mcp_apps.call',
  'xopc.media.generate_image',
  'xopc.media.send',
  'xopc.share.create',
  'xopc.media.tts',
  'xopc.media.music_generation',
]);

export function toolName(id: string): string {
  return id.replaceAll('.', '_');
}

export function describeTool(item: CapabilityDescriptor): Tool {
  const write = item.effect !== 'read';
  const inputSchema: Tool['inputSchema'] = { ...item.inputSchema, type: 'object' };
  if (write) {
    inputSchema.properties = {
      ...inputSchema.properties,
      idempotencyKey: {
        type: 'string',
        minLength: 1,
        maxLength: 200,
        description: 'Choose one stable key for this write intent. Reuse it with the exact same arguments if the outcome is uncertain.',
      },
    };
    inputSchema.required = [...new Set([...(inputSchema.required ?? []), 'idempotencyKey'])];
  }
  const destructiveHint = write && !NON_DESTRUCTIVE_WRITES.has(item.id);
  const openWorldHint = OPEN_WORLD_TOOLS.has(item.id);
  const idempotentHint = item.effect !== 'external-write';
  return {
    name: toolName(item.id),
    description: item.description,
    inputSchema,
    outputSchema: { ...item.outputSchema, type: 'object' },
    annotations: {
      readOnlyHint: !write,
      destructiveHint,
      idempotentHint,
      openWorldHint,
    },
  };
}

function sanitizeHint(hint: string | undefined): string | undefined {
  if (!hint) return undefined;
  const trimmed = hint.trim().replace(/\s+/g, ' ');
  if (!trimmed) return undefined;
  return trimmed.length > 300 ? `${trimmed.slice(0, 297)}...` : trimmed;
}

export function safeCapabilityHint(error: unknown): string | undefined {
  if (!(error instanceof CapabilityError)) return undefined;
  if (error.code === 'INTERNAL' || error.code === 'OUTCOME_UNKNOWN') return undefined;
  // Format Zod JSON array messages into compact readable field hints
  if (error.code === 'INVALID_INPUT' && error.message.startsWith('[')) {
    try {
      const issues = JSON.parse(error.message) as Array<{ path?: Array<string | number>; message?: string }>;
      if (Array.isArray(issues) && issues.length > 0) {
        const formatted = issues.slice(0, 4).map(issue => {
          const path = Array.isArray(issue.path) && issue.path.length ? issue.path.join('.') : 'input';
          return `${path}: ${issue.message ?? 'invalid'}`;
        }).join('; ');
        return sanitizeHint(formatted);
      }
    } catch {
      // fall through
    }
  }
  return sanitizeHint(error.message);
}

export function toolFailure(code: string, operationId?: string, hint?: string) {
  const safeHint = code === 'INTERNAL' || code === 'OUTCOME_UNKNOWN' ? undefined : sanitizeHint(hint);
  return {
    isError: true,
    content: [{
      type: 'text' as const,
      text: JSON.stringify({
        code,
        ...(operationId ? { operationId } : {}),
        ...(safeHint ? { hint: safeHint } : {}),
      }),
    }],
  };
}

function extractBrowserImageBlocks(
  data: Record<string, unknown>,
  capabilityId?: string,
): {
  sanitized: Record<string, unknown>;
  images: Array<{ type: 'image'; data: string; mimeType: string }>;
} {
  if ((capabilityId !== 'xopc.browser.act' && capabilityId !== 'xopc.browser.read') || !Array.isArray(data.images)) {
    return { sanitized: data, images: [] };
  }
  const images: Array<{ type: 'image'; data: string; mimeType: string }> = [];
  for (const item of data.images) {
    if (
      item && typeof item === 'object'
      && typeof (item as { data?: unknown }).data === 'string'
      && typeof (item as { mimeType?: unknown }).mimeType === 'string'
      && (item as { data: string }).data.length > 0
    ) {
      images.push({
        type: 'image',
        data: (item as { data: string }).data,
        mimeType: (item as { mimeType: string }).mimeType,
      });
    }
  }
  const { images: _omitted, ...sanitized } = data;
  return { sanitized, images };
}

export function toolResult(data: Record<string, unknown>, capabilityId?: string) {
  const { sanitized, images } = extractBrowserImageBlocks(data, capabilityId);
  const openHint = capabilityId ? formatMcpOpenInXopcHint(capabilityId, sanitized) : undefined;
  return {
    content: [
      { type: 'text' as const, text: JSON.stringify(sanitized) },
      ...images,
      ...(openHint ? [{ type: 'text' as const, text: openHint }] : []),
    ],
    structuredContent: sanitized,
  };
}

export function parseToolArguments(item: CapabilityDescriptor, args: Record<string, unknown> = {}) {
  const { idempotencyKey, ...input } = args;
  if (item.effect === 'read') return idempotencyKey === undefined ? { input } : undefined;
  const key = CapabilityCallSchema.shape.idempotencyKey.safeParse(idempotencyKey);
  return key.success && key.data?.trim() ? { input, idempotencyKey: key.data } : undefined;
}

export function scopedMcpIdempotencyKey(principalId: string, capabilityId: string, key?: string): string | undefined {
  // Domain-level deduplication must be isolated even when distinct callers choose the same key.
  return key?.trim() ? createHash('sha256').update(JSON.stringify([principalId, capabilityId, key])).digest('hex') : undefined;
}
