import type { AgentToolResult } from '@earendil-works/pi-agent-core';
import {
  appendProductDeliveryText,
  type ProductDeliveryEnvelope,
} from '@xopcai/gateway-contract';

import type { AutomationService } from '../../automations/index.js';
import type { CalendarService } from '../../calendar/index.js';
import type { BrowserSetupService } from '../../browser/setup/service.js';
import type { CapabilityContext, CapabilityDispatcher } from '../../capabilities/runtime/dispatcher.js';
import type { ChatPreviewService } from '../../chat-previews/index.js';
import type { Config } from '../../config/schema.js';
import type { LocalAppService } from '../../local-apps/index.js';
import type { NotesService } from '../../notes/index.js';
import type { ProjectService } from '../../projects/index.js';
import type { SelfConfigService } from '../../self-config/index.js';
import { getSessionMetadata } from '../../storage/sqlite/index.js';
import type { TaskApplicationService } from '../../tasks/task-application-service.js';
import type { McpConversationSetup } from '../mcp/conversation-setup.js';
import type { AgentServiceConfig } from '../service.types.js';
import { formatDidYouMean } from '../../utils/did-you-mean.js';

export const XOPC_USE_MODES = [
  'context',
  'project',
  'automation',
  'note',
  'calendar',
  'task',
  'task_run',
  'local_app',
  'chat_preview',
  'agent',
  'settings',
  'setup',
  'browser_setup',
  'mcp_setup',
] as const;

export type XopcUseMode = (typeof XOPC_USE_MODES)[number];

export interface XopcUseToolInput {
  mode: XopcUseMode;
  command: string;
  args?: Record<string, unknown>;
  dryRun?: boolean;
}

export interface ToolAvailabilityCheck {
  condition: string;
  state: 'verified' | 'blocked';
  reasonCode: string;
  detail: string;
}

export interface XopcUseToolDeps {
  getAgentToolAvailability?: (agentId: string, tool: string) => ToolAvailabilityCheck;
  canConfigureFromConversation?: () => boolean;
  canShowMcpSetupCard?: () => boolean;
  canRequestWeixinMcpSetup?: () => boolean;
  canOpenMobileMcpForm?: () => boolean;
  getBrowserSetupService?: () => BrowserSetupService | undefined;
  getMcpSetupService?: () => McpConversationSetup | undefined;
  getSelfConfigService?: () => SelfConfigService | undefined;
  authorizeCapability?: CapabilityContext['authorize'];
  getWorkspace?: () => string;
  getConfig?: () => Config | undefined;
  getCurrentAgentId?: () => string | undefined;
  getCurrentConversationId?: () => string | undefined;
  getAutomationService?: () => AutomationService | undefined;
  getCalendarService?: () => CalendarService | undefined;
  getNotesService?: () => NotesService | undefined;
  getProjectService?: () => ProjectService | undefined;
  getLocalAppService?: () => LocalAppService | undefined;
  getChatPreviewService?: () => ChatPreviewService | undefined;
  dispatchTaskEvents?: () => void;
  createTask?: TaskApplicationService['create'];
  dispatchTaskRuns?: () => void;
  retryTask?: AgentServiceConfig['retryTask'];
  onAgentCatalogMutate?: () => void;
  getDispatcher?: () => CapabilityDispatcher;
}

export type XopcUseDetails = {
  mode: XopcUseMode;
  command: string;
  dryRun: boolean;
  typed?: boolean;
  result?: unknown;
  delivery?: ProductDeliveryEnvelope;
};

export const XOPC_USE_COMMANDS_BY_MODE: Record<XopcUseMode, readonly string[]> = {
  context: ['resolve'],
  project: [
    'list', 'get', 'create', 'update', 'pin', 'unpin', 'delete', 'resolve_workspace',
    'list_milestones', 'create_milestone', 'update_milestone', 'delete_milestone',
    'list_updates', 'create_update', 'list_context', 'save_context', 'remove_context',
  ],
  automation: [
    'list', 'get', 'create', 'update', 'delete', 'run', 'rerun', 'pause', 'resume', 'cancel',
    'history', 'get_run', 'run_events', 'metrics', 'events', 'deliveries', 'product_events',
    'replay_event', 'retry_delivery', 'read', 'read_all', 'prepare_source', 'draft', 'repair_draft', 'simulate',
  ],
  note: ['list', 'get', 'project_summaries', 'history', 'snapshot', 'create', 'append', 'preview_edit', 'update', 'delete'],
  calendar: ['agenda', 'list', 'search', 'get', 'create', 'upsert', 'batch_upsert', 'update', 'delete', 'check_conflicts', 'find_free_slots'],
  task: [
    'list', 'get', 'create', 'update_dependencies', 'add_context', 'remove_context',
    'command', 'delete', 'metrics', 'delegated_tasks', 'collaboration', 'collaboration_post',
  ],
  task_run: ['list', 'get', 'feedback', 'cancel'],
  local_app: [
    'list', 'get', 'create', 'validate', 'record_acceptance', 'capabilities', 'invoke',
    'layout_get', 'layout_patch', 'records_collections', 'records_list', 'records_upsert',
    'records_delete', 'records_review', 'store_search', 'store_install',
  ],
  chat_preview: ['create', 'revise', 'get'],
  agent: ['list', 'get', 'create', 'update', 'patch_profile', 'set_default', 'disable', 'delete', 'purge'],
  settings: ['open', 'inspect', 'patch', 'set_avatar', 'delete_avatar', 'rollback', 'changes'],
  setup: ['inspect', 'start', 'get', 'recheck', 'verify', 'cancel'],
  browser_setup: ['inspect', 'start', 'get', 'recheck', 'verify', 'cancel'],
  mcp_setup: ['inspect', 'start', 'reauth', 'get', 'advance', 'cancel', 'set_enabled', 'remove'],
};

const MAX_XOPC_USE_OUTPUT_CHARS = 48_000;

function safeUtf16Slice(input: string, maxChars: number): string {
  if (input.length <= maxChars) return input;
  let end = maxChars;
  // Avoid splitting a UTF-16 surrogate pair.
  if (end > 0) {
    const code = input.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) {
      end -= 1;
    }
  }
  return input.slice(0, end);
}

export function okText(details: XopcUseDetails): AgentToolResult<XopcUseDetails> {
  const fullText = JSON.stringify(details.result ?? {}, null, 2);
  let text = fullText;
  if (fullText.length > MAX_XOPC_USE_OUTPUT_CHARS) {
    const previewBudget = MAX_XOPC_USE_OUTPUT_CHARS - 512;
    text = JSON.stringify(
      {
        truncated: true,
        totalChars: fullText.length,
        notice: `Output exceeded ${MAX_XOPC_USE_OUTPUT_CHARS} chars; narrow your query with limit/offset or specific fields.`,
        preview: safeUtf16Slice(fullText, previewBudget),
      },
      null,
      2,
    );
  }
  return {
    content: [{ type: 'text', text: appendProductDeliveryText(text, details.delivery) }],
    details,
  };
}

export function recoveryHintForXopcError(message: string, details: XopcUseDetails): string | undefined {
  const lower = message.toLowerCase();
  if (/unsupported mode|unknown mode/i.test(lower)) {
    const suggestion = formatDidYouMean(String(details.mode), XOPC_USE_MODES);
    return suggestion
      ? `${suggestion} Valid modes: ${XOPC_USE_MODES.join(', ')}.`
      : `Valid modes: ${XOPC_USE_MODES.join(', ')}.`;
  }
  if (/expectedrevision|expectedversion|revision|version|conflict|stale/i.test(lower)) {
    const readCmd = details.mode === 'agent' && details.command === 'set_default' ? 'list'
      : details.mode === 'settings' ? 'inspect' : 'get';
    const tool = details.typed ? `xopc_${details.mode}` : `mode="${details.mode}",`;
    return `Read the current object with ${tool} command="${readCmd}" to get the latest revision/version, preserve concurrent changes, then retry once.`;
  }
  if (/unknown.*command|unsupported.*command|invalid.*command/i.test(lower)) {
    const validCommands = XOPC_USE_COMMANDS_BY_MODE[details.mode];
    const suggestion = validCommands ? formatDidYouMean(details.command, validCommands) : undefined;
    const validList = validCommands?.length ? `Valid commands for mode "${details.mode}": ${validCommands.join(', ')}.` : 'Check the registered tool schema for valid commands.';
    return suggestion ? `${suggestion} ${validList}` : validList;
  }
  if (/not found/i.test(lower) && details.command !== 'list') {
    const inferredMode: XopcUseMode =
      /\bproject\b/i.test(lower) ? 'project'
        : /\bnote\b/i.test(lower) ? 'note'
          : /\bagent\b/i.test(lower) ? 'agent'
            : /\bautomation\b/i.test(lower) ? 'automation'
              : /\btask.?run\b/i.test(lower) ? 'task_run'
                : /\btask\b/i.test(lower) ? 'task'
                  : /\bcalendar|event\b/i.test(lower) ? 'calendar'
                    : /\blocal.?app\b/i.test(lower) ? 'local_app'
                      : details.mode;
    const tool = details.typed && inferredMode === details.mode ? `xopc_${inferredMode}` : `mode="${inferredMode}",`;
    return `Run ${tool} command="list" to discover valid IDs before retrying.`;
  }
  if (/required|missing/i.test(lower) && details.mode === 'settings' && details.command === 'patch') {
    return 'Run settings inspect first, pass { target, patch }, and set confirm:true after a Tier 2 dryRun preview.';
  }
  if (/required|missing/i.test(lower) && details.mode === 'agent' && details.command === 'patch_profile') {
    return 'Read the current agent with command="get", then pass { id, expectedRevision, patch: { name?, description?, style?, language? } }.';
  }
  return undefined;
}

export function errorText(message: string, details: XopcUseDetails): AgentToolResult<XopcUseDetails> {
  const nextAction = recoveryHintForXopcError(message, details);
  return {
    content: [{ type: 'text', text: nextAction ? `Error: ${message}\nNext action: ${nextAction}` : `Error: ${message}` }],
    details: { ...details, result: { ok: false, error: message, ...(nextAction ? { nextAction } : {}) } },
  };
}

export function trimString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export function optionalString(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value === 'string') return value;
  return undefined;
}

export function enumValue<T extends string>(value: unknown, allowed: Set<T>): T | undefined {
  return typeof value === 'string' && allowed.has(value as T) ? (value as T) : undefined;
}

export function finiteNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

export function stringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is string => typeof item === 'string');
}

export function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function taskTextList(value: unknown): string[] | undefined {
  const candidate = record(value)?.item ?? value;
  if (typeof candidate === 'string') {
    const trimmed = candidate.trim();
    if (!trimmed) return undefined;
    if (trimmed.startsWith('[')) {
      try {
        return taskTextList(JSON.parse(trimmed));
      } catch {
        return undefined;
      }
    }
    return [trimmed];
  }
  if (!Array.isArray(candidate) || candidate.some(item => typeof item !== 'string' || !item.trim())) return undefined;
  return candidate.map(item => (item as string).trim());
}

export function ensureArgs(input: XopcUseToolInput): Record<string, unknown> {
  return input.args && typeof input.args === 'object' && !Array.isArray(input.args) ? input.args : {};
}

export function currentProjectId(args: Record<string, unknown>, deps: XopcUseToolDeps): string | undefined {
  const explicit = trimString(args.projectId);
  if (explicit) return explicit;
  const conversationId = trimString(args.conversationId) ?? deps.getCurrentConversationId?.();
  return conversationId ? getSessionMetadata(conversationId)?.projectId : undefined;
}

export function pickDefined(source: Record<string, unknown>, fields: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(
    fields
      .filter(field => source[field] !== undefined)
      .map(field => [field, source[field]]),
  );
}
