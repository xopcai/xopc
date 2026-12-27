import { Type } from '@sinclair/typebox';
import type { AgentToolWithMetadata } from './metadata.js';
import {
  appendProductDeliveryText,
  AutomationMutationOutputSchema,
  AutomationRunMutationOutputSchema,
  AutomationCancelOutputSchema,
  AutomationReadOutputSchema,
  AutomationReadAllOutputSchema,
  AutomationDeleteOutputSchema,
  AutomationRecoveryOutputSchema,
  ProductReadContracts,
  PRODUCT_DELIVERY_VERSION,
  type Automation as AutomationDto,
  type ProductDeliveryEnvelope,
} from '@xopcai/gateway-contract';

import { getAutomationSetup } from '../../automations/configuration-conversation.js';
import type { Automation, AutomationService } from '../../automations/index.js';
import type { ProjectService } from '../../projects/project-service.js';
import { createProductDispatcher } from '../../capabilities/runtime/product.js';
import type { CapabilityContext, CapabilityDispatcher } from '../../capabilities/runtime/dispatcher.js';
import { prepareAutomationMcpSource } from '../../automations/mcp-source.js';
import type { Config } from '../../config/schema.js';
import { buildHostPowerGuidance } from '../../gateway/desktop-power-state.js';
import type { SelfConfigService } from '../../self-config/service.js';

const AutomationToolSchema = Type.Object({
  action: Type.Union([
    Type.Literal('list'),
    Type.Literal('prepare_source'),
    Type.Literal('get'),
    Type.Literal('create'),
    Type.Literal('update'),
    Type.Literal('delete'),
    Type.Literal('run'),
    Type.Literal('rerun'),
    Type.Literal('cancel'),
    Type.Literal('read'),
    Type.Literal('read_all'),
    Type.Literal('pause'),
    Type.Literal('resume'),
    Type.Literal('history'),
    Type.Literal('get_run'),
    Type.Literal('run_events'),
    Type.Literal('metrics'),
    Type.Literal('events'),
    Type.Literal('deliveries'),
    Type.Literal('product_events'),
    Type.Literal('replay_event'),
    Type.Literal('retry_delivery'),
  ]),
  automationId: Type.Optional(Type.String({ description: 'Automation id for update/delete/run/pause/resume/history' })),
  serverId: Type.Optional(Type.String({ description: 'prepare_source: the selected configured custom HTTP MCP server' })),
  toolNames: Type.Optional(Type.Array(Type.String(), { description: 'prepare_source: exact discovered MCP tool names annotated read-only' })),
  toolInputs: Type.Optional(Type.Record(Type.String(), Type.Any(), { description: 'prepare_source: fixed argument objects keyed by the exact tool name; defaults to {}. Future calls cannot change them.' })),
  runId: Type.Optional(Type.String({ description: 'Run id for rerun/cancel/read' })),
  projectId: Type.Optional(Type.String({ description: 'Optional project filter for read_all; omitted means all projects' })),
  automation: Type.Optional(Type.Any({ description: 'Automation create payload' })),
  patch: Type.Optional(Type.Any({ description: 'Automation update patch' })),
  limit: Type.Optional(Type.Number({ description: 'History limit, default 5' })),
  waitMs: Type.Optional(Type.Integer({ minimum: 0, maximum: 30000, description: 'get_run: bounded wait for an actual terminal state; queued/running is not completion' })),
  eventType: Type.Optional(Type.String()),
  eventId: Type.Optional(Type.String({ description: 'Dead-letter event id for replay_event' })),
  destinationKey: Type.Optional(Type.String({ description: 'Dead-letter result destination key for retry_delivery' })),
  reason: Type.Optional(Type.String({ description: 'Operator reason recorded for an explicit recovery action' })),
  source: Type.Optional(Type.String()),
  payloadKey: Type.Optional(Type.String()),
  payloadValue: Type.Optional(Type.String()),
  expectedRevision: Type.Optional(Type.Union([Type.Integer({ minimum: 0 }), Type.Null()], { description: 'Original updatedAtMs for edits/deletion; null only means deletion expects an absent object' })),
  idempotencyKey: Type.Optional(Type.String({ minLength: 1, maxLength: 200, description: 'Stable write retry key, including cancel/read/read_all/recovery; only edits and deletion require expectedRevision' })),
});

type AutomationToolInput = {
  action: 'prepare_source' | 'get' | 'list' | 'create' | 'update' | 'delete' | 'run' | 'rerun' | 'cancel' | 'read' | 'read_all' | 'pause' | 'resume' | 'history' | 'get_run' | 'run_events' | 'metrics' | 'events' | 'deliveries' | 'product_events' | 'replay_event' | 'retry_delivery';
  serverId?: string;
  toolNames?: string[];
  toolInputs?: Record<string, Record<string, unknown>>;
  eventType?: string;
  eventId?: string;
  destinationKey?: string;
  reason?: string;
  source?: string;
  payloadKey?: string;
  payloadValue?: string;
  runId?: string;
  projectId?: string;
  automationId?: string;
  automation?: unknown;
  patch?: unknown;
  limit?: number;
  waitMs?: number;
  expectedRevision?: number | null;
  idempotencyKey?: string;
};

export interface AutomationToolDeps {
  getConfig?: () => Config | undefined;
  getWorkspace?: () => string;
  canConfigureFromConversation?: () => boolean;
  getAutomationService: () => AutomationService | undefined;
  getCurrentConversationId?: () => string | undefined;
  getCurrentAgentId?: () => string | undefined;
  getProjectService?: () => ProjectService | undefined;
  getSelfConfigService?: () => SelfConfigService | undefined;
  getDispatcher?: () => CapabilityDispatcher;
}

function textResult(text: string, details: Record<string, unknown> = {}) {
  return {
    content: [{
      type: 'text' as const,
      text: appendProductDeliveryText(
        text,
        details.delivery as ProductDeliveryEnvelope | undefined,
      ),
    }],
    details,
  };
}

function formatAutomation(item: AutomationDto): string {
  const trigger =
    item.trigger.kind === 'schedule'
      ? `${item.trigger.schedule?.kind ?? 'schedule'}`
      : item.trigger.kind;
  const status = item.enabled ? 'enabled' : 'paused';
  const next = item.state.nextRunAtMs ? new Date(item.state.nextRunAtMs).toISOString() : 'none';
  return `- ${item.id} · ${item.name} · ${status} · trigger=${trigger} · next=${next}`;
}

function automationDelivery(
  automation: Pick<Automation, 'id' | 'name' | 'description' | 'enabled' | 'updatedAtMs' | 'projectId'>,
  operation: 'created' | 'updated' | 'started',
  runId?: string,
): ProductDeliveryEnvelope {
  return {
    version: PRODUCT_DELIVERY_VERSION,
    operation,
    primary: {
      kind: 'automation',
      id: automation.id,
      ...(runId ? { runId } : {}),
      title: automation.name,
      summary: automation.description?.trim() || undefined,
      status: automation.enabled ? 'enabled' : 'paused',
      revision: String(automation.updatedAtMs),
      projectId: automation.projectId ?? undefined,
      capabilities: [
        'open',
        'edit',
        'continue_in_chat',
        'run',
        automation.enabled ? 'pause' : 'resume',
      ],
    },
  };
}

export function createAutomationTool(deps: AutomationToolDeps): AgentToolWithMetadata<typeof AutomationToolSchema, Record<string, unknown>> {
  let cachedDispatcher: CapabilityDispatcher | undefined;
  const getCapabilities = () => deps.getDispatcher?.()
    ?? (cachedDispatcher ??= createProductDispatcher(undefined, { getAutomations: deps.getAutomationService, getProjects: deps.getProjectService }));
  return {
    name: 'automation',
    label: 'Automation',
    description:
      'Manage product automations. A clear request to create, edit, pause, resume or delete a local automation already authorizes that operation: read the target and act without duplicate confirmation. This does not grant permission for external effects. One-time reminders use trigger:{kind:"schedule",schedule:{kind:"once",afterMs:90000}} for 90 seconds from acceptance, or once with an ISO at timestamp. A cron rule repeats; it is never a one-time reminder. For reminders/reports expected by the user, delivery.notificationPolicy:all notifies on success; attention is for exceptional updates. get_run with waitMs up to 30000 waits for an actual result. Use prepare_source for a selected custom HTTP MCP read before creating an action with mcpSourceId.',
    parameters: AutomationToolSchema,
    resolveLockMode: (params: unknown) => {
      const action = params && typeof params === 'object' ? (params as { action?: unknown }).action : undefined;
      return action === 'list' || action === 'get' || action === 'list_runs' || action === 'get_run' ? 'none' : 'exclusive';
    },
    async execute(toolCallId, rawParams, signal) {
      const params = rawParams as AutomationToolInput;
      const service = deps.getAutomationService();
      if (!service) {
        return textResult('Automation service is not available.', { ok: false });
      }
      const call = async (operation: string, input: unknown, scope: 'automations.read' | 'automations.write' = 'automations.write') => {
        const capabilities = getCapabilities();
        const caller: CapabilityContext = { principalId: `agent:${deps.getCurrentAgentId?.() ?? 'main'}`,
          surface: 'agent', conversationId: deps.getCurrentConversationId?.(), scopes: [scope], authorize: () => true, signal };
        return capabilities.call(operation, input, caller,
          { ...capabilities.describe(operation, caller), idempotencyKey: params.idempotencyKey ?? toolCallId });
      };
      const invoke = async (operation: string, input: unknown) => AutomationMutationOutputSchema.parse(await call(operation, input));

      switch (params.action) {
        case 'prepare_source': {
          const config = deps.getConfig?.();
          if (!config || !deps.getWorkspace) return textResult('MCP source preparation is unavailable in this runtime.', { ok: false });
          const source = await prepareAutomationMcpSource({ serverId: params.serverId, toolNames: params.toolNames, toolInputs: params.toolInputs }, {
            conversationId: deps.getCurrentConversationId?.(), agentId: deps.getCurrentAgentId?.(), canConfigure: deps.canConfigureFromConversation?.() === true,
            workspaceDir: deps.getWorkspace(), readConfig: () => deps.getConfig?.() ?? config, signal });
          return textResult(JSON.stringify(source), { source });
        }
        case 'get': {
          const result = ProductReadContracts['xopc.automations.get'].output.parse(await call('xopc.automations.get', { id: params.automationId }, 'automations.read'));
          return textResult(JSON.stringify(result.automation), result);
        }
        case 'list': {
          const { items: automations } = ProductReadContracts['xopc.automations.list'].output.parse(await call('xopc.automations.list', { projectId: params.projectId }, 'automations.read'));
          const body = automations.length > 0
            ? automations.map(formatAutomation).join('\n')
            : 'No automations.';
          return textResult(body, { automations });
        }
        case 'create': {
          if (!params.automation || typeof params.automation !== 'object') {
            return textResult('automation payload is required for create.', { ok: false });
          }
          const { automation } = await invoke('xopc.automations.create', params.automation);
          const hostPower = automation.enabled !== false
            ? buildHostPowerGuidance(deps.getSelfConfigService?.()?.getDesktopPowerSnapshot())
            : undefined;
          const powerNote = hostPower ? `\nHost power: ${hostPower.summary}` : '';
          return textResult(`Created automation ${automation.id}: ${automation.name}${powerNote}`, {
            automation,
            ...(hostPower ? { hostPower } : {}),
            delivery: automationDelivery(automation, 'created'),
          });
        }
        case 'update': {
          const id = params.automationId?.trim();
          if (!id) return textResult('automationId is required for update.', { ok: false });
          if (!params.patch || typeof params.patch !== 'object') {
            return textResult('patch payload is required for update.', { ok: false });
          }
          if ((params.idempotencyKey !== undefined || getAutomationSetup(deps.getCurrentConversationId?.())?.automationId) && params.expectedRevision === undefined) {
            return textResult('Idempotent automation changes require expectedRevision from the original read.', { ok: false });
          }
          const expectedRevision = params.expectedRevision !== undefined ? params.expectedRevision : (await service.get(id))?.updatedAtMs;
          if (expectedRevision === undefined) return textResult(`Automation not found: ${id}`, { ok: false });
          const { automation } = await invoke('xopc.automations.update', { id, patch: params.patch, expectedRevision });
          return textResult(`Updated automation ${automation.id}: ${automation.name}`, {
            automation,
            delivery: automationDelivery(automation, 'updated'),
          });
        }
        case 'delete': {
          const id = params.automationId?.trim();
          if (!id) return textResult('automationId is required for delete.', { ok: false });
          if ((params.idempotencyKey !== undefined || getAutomationSetup(deps.getCurrentConversationId?.())?.automationId) && params.expectedRevision === undefined) {
            return textResult('Idempotent deletion requires the original expectedRevision.', { ok: false });
          }
          const expectedRevision = params.expectedRevision !== undefined ? params.expectedRevision : (await service.get(id))?.updatedAtMs ?? null;
          const { removed } = AutomationDeleteOutputSchema.parse(await call('xopc.automations.delete', { id, expectedRevision }));
          return textResult(removed ? `Deleted automation ${id}.` : `Automation not found: ${id}`, { removed });
        }
        case 'cancel': {
          const result = AutomationCancelOutputSchema.parse(await call('xopc.automations.cancel', { id: params.runId }));
          return textResult(result.cancelled ? (result.confirmed ? 'Queued run cancelled.' : 'Cancellation requested; stopping is not yet confirmed.') : 'No active run to cancel.', result);
        }
        case 'read': {
          const result = AutomationReadOutputSchema.parse(await call('xopc.automations.read', { id: params.runId }));
          return textResult('Run marked read.', result);
        }
        case 'read_all': {
          const result = AutomationReadAllOutputSchema.parse(await call('xopc.automations.read_all', { projectId: params.projectId }));
          return textResult(`Marked ${result.count} completed runs read.`, result);
        }
        case 'replay_event': {
          const eventId = params.eventId?.trim();
          const reason = params.reason?.trim();
          if (!eventId || !reason) return textResult('eventId and reason are required for replay_event.', { ok: false });
          const result = AutomationRecoveryOutputSchema.parse(await call('xopc.automations.replay_event', { id: eventId, reason }));
          return textResult(`Accepted replay for automation event ${eventId}.`, result);
        }
        case 'retry_delivery': {
          const runId = params.runId?.trim();
          const destinationKey = params.destinationKey?.trim();
          const reason = params.reason?.trim();
          if (!runId || !destinationKey || !reason) {
            return textResult('runId, destinationKey, and reason are required for retry_delivery.', { ok: false });
          }
          const result = AutomationRecoveryOutputSchema.parse(await call('xopc.automations.retry_delivery', {
            runId, destinationKey, reason,
          }));
          return textResult(`Accepted retry for automation delivery ${runId}:${destinationKey}.`, result);
        }
        case 'run':
        case 'rerun': {
          const id = params.action === 'run' ? params.automationId?.trim() : params.runId?.trim();
          if (!id) return textResult('An automation id for run or source run id for rerun is required.', { ok: false });
          const { automation, run } = AutomationRunMutationOutputSchema.parse(await call(`xopc.automations.${params.action}`, { id }));
          return textResult(`Queued automation run ${run.id}.`, {
            run,
            ...(automation ? { delivery: automationDelivery(automation, 'started', run.id) } : {}),
          });
        }
        case 'pause':
        case 'resume': {
          const id = params.automationId?.trim();
          if (!id) return textResult(`automationId is required for ${params.action}.`, { ok: false });
          if ((params.idempotencyKey !== undefined || getAutomationSetup(deps.getCurrentConversationId?.())?.automationId) && params.expectedRevision === undefined) {
            return textResult('Idempotent automation changes require expectedRevision from the original read.', { ok: false });
          }
          const expectedRevision = params.expectedRevision !== undefined ? params.expectedRevision : (await service.get(id))?.updatedAtMs;
          if (expectedRevision === undefined) return textResult(`Automation not found: ${id}`, { ok: false });
          const { automation } = await invoke('xopc.automations.set_enabled', { id, enabled: params.action === 'resume', expectedRevision });
          return textResult(`${params.action === 'pause' ? 'Paused' : 'Resumed'} automation ${id}.`, {
            automation,
            delivery: automationDelivery(automation, 'updated'),
          });
        }
        case 'history': {
          const id = params.automationId?.trim();
          const { items: runs } = ProductReadContracts['xopc.automations.history'].output.parse(await call('xopc.automations.history', {
            automationId: id || undefined,
            projectId: id ? undefined : params.projectId,
            limit: params.limit ?? 5,
          }, 'automations.read'));
          const body = runs.length > 0
            ? runs.map((run) => `- ${run.id} · ${run.automationName} · ${run.status}`).join('\n')
            : 'No automation runs.';
          return textResult(body, { runs });
        }
        case 'get_run':
        case 'run_events':
        case 'metrics':
        case 'events':
        case 'deliveries':
        case 'product_events': {
          const operation = `xopc.automations.${params.action}` as const;
          const input = params.action === 'metrics' ? {} : params.action === 'events'
            ? { type: params.eventType, source: params.source, limit: params.limit }
            : params.action === 'deliveries'
            ? { runId: params.runId, limit: params.limit }
            : params.action === 'product_events'
            ? { eventType: params.eventType, source: params.source, payloadKey: params.payloadKey, payloadValue: params.payloadValue, limit: params.limit }
            : { id: params.runId, ...(params.action === 'get_run' && params.waitMs !== undefined ? { waitMs: params.waitMs } : {}) };
          const result = ProductReadContracts[operation].output.parse(await call(operation, input, 'automations.read'));
          return textResult(JSON.stringify(result), result);
        }
      }
    },
  };
}
