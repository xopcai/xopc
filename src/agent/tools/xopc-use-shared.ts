import type { AgentToolResult } from '@earendil-works/pi-agent-core';
import {
  appendProductDeliveryText,
  type ProductDeliveryEnvelope,
} from '@xopcai/gateway-contract';

import type { AvailabilityCheck } from '../../agent-matching/service.js';
import type { AutomationService } from '../../automations/index.js';
import type { CalendarService } from '../../calendar/index.js';
import type { BrowserSetupService } from '../../browser/setup/service.js';
import type { CapabilityContext } from '../../capabilities/runtime/dispatcher.js';
import type { ChatPreviewService } from '../../chat-previews/index.js';
import type { Config } from '../../config/schema.js';
import type { LocalAppService } from '../../local-apps/index.js';
import type { NotesService } from '../../notes/index.js';
import type { ProjectService } from '../../projects/index.js';
import type { SelfConfigService, UnifiedSetupSceneService } from '../../self-config/index.js';
import { getSessionMetadata } from '../../storage/sqlite/index.js';
import type { TaskApplicationService } from '../../tasks/task-application-service.js';
import type { WorkDiscoveryService } from '../../work-discovery/service.js';
import type { McpConversationSetup } from '../mcp/conversation-setup.js';
import type { AgentServiceConfig } from '../service.types.js';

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

export interface XopcUseToolDeps {
  getAgentToolAvailability?: (agentId: string, tool: string) => AvailabilityCheck;
  canConfigureFromConversation?: () => boolean;
  canShowMcpSetupCard?: () => boolean;
  canRequestWeixinMcpSetup?: () => boolean;
  canOpenMobileMcpForm?: () => boolean;
  getBrowserSetupService?: () => BrowserSetupService | undefined;
  getMcpSetupService?: () => McpConversationSetup | undefined;
  getSelfConfigService?: () => SelfConfigService | undefined;
  getSetupSceneService?: () => UnifiedSetupSceneService | undefined;
  authorizeCapability?: CapabilityContext['authorize'];
  getWorkspace?: () => string;
  getConfig?: () => Config | undefined;
  getCurrentAgentId?: () => string | undefined;
  getCurrentConversationId?: () => string | undefined;
  getAutomationService?: () => AutomationService | undefined;
  getCalendarService?: () => CalendarService | undefined;
  getNotesService?: () => NotesService | undefined;
  getProjectService?: () => ProjectService | undefined;
  getWorkDiscovery?: () => WorkDiscoveryService | undefined;
  getLocalAppService?: () => LocalAppService | undefined;
  getChatPreviewService?: () => ChatPreviewService | undefined;
  dispatchTaskEvents?: () => void;
  createTask?: TaskApplicationService['create'];
  dispatchTaskRuns?: () => void;
  retryTask?: AgentServiceConfig['retryTask'];
  onAgentCatalogMutate?: () => void;
}

export type XopcUseDetails = {
  mode: XopcUseMode;
  command: string;
  dryRun: boolean;
  typed?: boolean;
  result?: unknown;
  delivery?: ProductDeliveryEnvelope;
};

export function okText(details: XopcUseDetails): AgentToolResult<XopcUseDetails> {
  const text = JSON.stringify(details.result ?? {}, null, 2);
  return {
    content: [{ type: 'text', text: appendProductDeliveryText(text, details.delivery) }],
    details,
  };
}

function recoveryHintForXopcError(message: string, details: XopcUseDetails): string | undefined {
  const lower = message.toLowerCase();
  if (/expectedrevision|expectedversion|revision|version|conflict|stale/i.test(lower)) {
    const readCmd = details.mode === 'agent' && details.command === 'set_default' ? 'list'
      : details.mode === 'settings' ? 'inspect' : 'get';
    const tool = details.typed ? `xopc_${details.mode}` : `mode="${details.mode}",`;
    return `Read the current object with ${tool} command="${readCmd}" to get the latest revision/version, preserve concurrent changes, then retry once.`;
  }
  if (/unknown.*command|unsupported.*command|invalid.*command/i.test(lower)) {
    const topic = ['agent', 'settings', 'automation'].includes(details.mode) ? `, topic: "${details.mode}"` : '';
    return `Check valid commands in tool_manual({ tool: "xopc_use"${topic} }).`;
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
