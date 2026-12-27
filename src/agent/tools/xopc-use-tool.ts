import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';
import { Type } from '@sinclair/typebox';

import { runWithActivityContext } from '../../activity/index.js';
import type { CapabilityDispatcher } from '../../capabilities/runtime/dispatcher.js';
import { createProductDispatcher } from '../../capabilities/runtime/product.js';

import { handleAgent, handleAutomation, handleDirectAdminCommand } from './xopc-use-admin.js';
import { executeCalendarCommand } from './calendar-tool-handler.js';
import { deliveryForXopcResult, deliveryText } from './xopc-use-delivery.js';
import {
  ensureArgs,
  errorText,
  okText,
  record,
  recoveryHintForXopcError,
  XOPC_USE_MODES,
  type XopcUseDetails,
  type XopcUseMode,
  type XopcUseToolDeps,
  type XopcUseToolInput,
} from './xopc-use-shared.js';
import { handleDirectTaskRead, handleTask, handleTaskRun } from './xopc-use-task.js';
import {
  handleChatPreview,
  handleDirectWorkspaceCommand,
  handleLocalApp,
  handleNote,
  handleProject,
} from './xopc-use-workspace.js';

export type { XopcUseMode, XopcUseToolDeps, XopcUseToolInput } from './xopc-use-shared.js';

const XOPC_USE_MODE_DOCS: Record<XopcUseMode, string> = {
  project: 'project (list|get|create|update|pin|unpin|delete|resolve_workspace|list_milestones|create_milestone|update_milestone|delete_milestone|list_updates|create_update|list_context|save_context|remove_context)',
  automation: 'automation (list|get|create|update|delete|run|rerun|pause|resume|history|draft|repair_draft|simulate|cancel|read|read_all)',
  note: 'note (list|get|project_summaries|history|snapshot|create|append|update|preview_edit|delete)',
  calendar: 'calendar (agenda|list|search|get|create|upsert|batch_upsert|update|delete|check_conflicts|find_free_slots)',
  task: 'task (list|get|create|update_dependencies|add_context|remove_context|command|delete)',
  task_run: 'task_run (list|get|cancel|feedback)',
  agent: 'agent (list|get|create|update|patch_profile|set_default|disable|delete|purge)',
  local_app: 'local_app (list|get|create|validate|record_acceptance|layout_get|layout_patch|records_collections|records_list|records_upsert|records_delete|records_review|store_search|store_install)',
  chat_preview: 'chat_preview (create|revise|get)',
  settings: 'settings (open|inspect|patch|set_avatar|delete_avatar|rollback|changes)',
  setup: 'setup (inspect|start|get|recheck|verify|cancel)',
  browser_setup: 'browser_setup (inspect|start|get|recheck|verify|cancel)',
  mcp_setup: 'mcp_setup (inspect|start|reauth|get|advance|cancel|set_enabled|remove; prefer mcp_setup tool; never pass raw credentials)',
  context: 'context (resolve)',
};

function buildXopcUseSchema(activeModes: readonly XopcUseMode[]) {
  const activeSet = new Set(activeModes);
  const modeDocOrder: readonly XopcUseMode[] = [
    'project', 'automation', 'note', 'calendar', 'task', 'task_run',
    'agent', 'local_app', 'chat_preview', 'settings', 'setup', 'browser_setup', 'mcp_setup', 'context',
  ];
  const commandDocs = modeDocOrder
    .filter(mode => activeSet.has(mode))
    .map(mode => XOPC_USE_MODE_DOCS[mode])
    .join(', ');
  return Type.Object({
    mode: Type.Unsafe<XopcUseMode>(Type.String({ enum: [...activeModes] })),
    command: Type.String({
      description: `Subcommand for mode: ${commandDocs}. Mutating updates take expectedRevision/expectedVersion and optional idempotencyKey.`,
    }),
    args: Type.Optional(Type.Record(Type.String(), Type.Any())),
    dryRun: Type.Optional(Type.Boolean({
      description: 'Validate and preview the action without mutating xopc state.',
    })),
  });
}

const XopcUseToolSchema = buildXopcUseSchema(XOPC_USE_MODES);

const XOPC_USE_READ_ONLY_COMMANDS = new Set([
  'list', 'get', 'search', 'agenda', 'check_conflicts', 'find_free_slots',
  'project_summaries', 'history', 'snapshot', 'preview_edit', 'resolve_workspace',
  'list_milestones', 'list_updates', 'list_context', 'inspect', 'resolve',
  'layout_get', 'records_collections', 'records_list', 'store_search', 'changes', 'open',
  'simulate',
]);

function isXopcUseReadOnlyParams(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') return false;
  const input = raw as { command?: unknown; dryRun?: unknown };
  if (input.dryRun === true) return true;
  return typeof input.command === 'string' && XOPC_USE_READ_ONLY_COMMANDS.has(input.command.trim());
}

export function createXopcUseTool(
  deps: XopcUseToolDeps,
  options?: { typed?: boolean; supersededModes?: readonly XopcUseMode[] },
): AgentTool<typeof XopcUseToolSchema, XopcUseDetails> {
  const suppressed = new Set(options?.supersededModes ?? []);
  const advertisedModes = suppressed.size > 0
    ? XOPC_USE_MODES.filter(mode => !suppressed.has(mode))
    : XOPC_USE_MODES;
  const schema = suppressed.size > 0 ? buildXopcUseSchema(advertisedModes) : XopcUseToolSchema;
  let ownDispatcher: CapabilityDispatcher | undefined;
  const getCapabilities = (): CapabilityDispatcher => {
    if (deps.getDispatcher && !deps.createTask) return deps.getDispatcher();
    return (ownDispatcher ??= createProductDispatcher(deps.getNotesService, {
      createTask: deps.createTask,
      getConfig: deps.getConfig,
      getProjects: deps.getProjectService,
      getLocalApps: deps.getLocalAppService,
      getAutomations: deps.getAutomationService,
      wake: deps.dispatchTaskRuns || deps.dispatchTaskEvents
        ? runs => (runs ? deps.dispatchTaskRuns?.() : deps.dispatchTaskEvents?.())
        : undefined,
    }));
  };

  const dedicatedHints: string[] = [];
  if (suppressed.has('agent')) dedicatedHints.push('`xopc_agent`');
  if (suppressed.has('settings')) dedicatedHints.push('`xopc_settings`');
  if (suppressed.has('mcp_setup')) dedicatedHints.push('`mcp_setup`');
  if (suppressed.has('automation')) dedicatedHints.push('`automation`');
  if (suppressed.has('chat_preview')) dedicatedHints.push('`xopc_chat_preview`');
  const descriptionParts = [
    'Operate xopc workspace objects (projects, notes, calendar, tasks, TaskRuns, local apps, setup, and context resolution).',
    ...(!suppressed.has('task') ? [
      'Immediate task: mode=task, command=create, args={title, objective, body, createMode:"start", agentId:"coder"} (omit createMode for backlog). Start existing: command=command, args={taskId, type:"start", expectedVersion, commandArgs:{executor:{kind:"agent",agentId:"main"}}}.',
    ] : []),
    'Use project save_context/list_context for key PR/doc links, entry files, or decisions.',
    ...(!suppressed.has('chat_preview') ? [
      'Use chat_preview (create/revise/get with {title, markup, styles, script, preferredHeight?:240..720, openInSidepane?, initialState?}; window.xopc provides getState/setState/submit/exportFile) for lightweight previews; create a Local App only for durable apps.',
    ] : [
      'Create a Local App only when asked for a durable app.',
    ]),
    dedicatedHints.length > 0
      ? `Use dedicated typed tools (${dedicatedHints.join(', ')}) directly for those domains.`
      : 'Prefer dedicated typed tools (`xopc_agent`, `xopc_settings`, `xopc_chat_preview`, `mcp_setup`, `automation`, `delegate_task`) when available.',
    'Inspect target/revision before mutating, use patch_profile for profile edits, verify the saved result, and retry once on conflict; never bypass denials or invent links.',
  ];

  return {
    name: 'xopc_use',
    label: 'XOPC Use',
    description: descriptionParts.join(' '),
    parameters: schema,
    mutatesWorkspace: true,
    mutationScope: 'external',
    requiresExclusiveWorkspaceLock: true,
    resolveLockMode: (params: unknown) => (isXopcUseReadOnlyParams(params) ? 'none' : 'exclusive'),
    finalGuardRelevant: true,
    async execute(toolCallId, rawInput, signal): Promise<AgentToolResult<XopcUseDetails>> {
      const input = rawInput as XopcUseToolInput;
      const mode = input.mode;
      const command = input.command.trim();
      const dryRun = input.dryRun === true;
      const args = ensureArgs(input);
      const details: XopcUseDetails = { mode, command, dryRun, ...(options?.typed ? { typed: true } : {}) };
      if (!command) return errorText('command is required', details);

      const capabilities = getCapabilities();
      const adminDirect = await handleDirectAdminCommand(details, args, deps, capabilities, toolCallId, signal);
      if (adminDirect) return adminDirect;

      const workspaceDirect = await handleDirectWorkspaceCommand(details, args, deps, capabilities, toolCallId, signal);
      if (workspaceDirect) return workspaceDirect;

      const taskDirect = await handleDirectTaskRead(details, args, deps, capabilities, signal);
      if (taskDirect) return taskDirect;

      if (mode === 'calendar') {
        const calendar = deps.getCalendarService?.();
        if (!calendar) return errorText('Calendar service is unavailable', details);
        try {
          const conversationId = deps.getCurrentConversationId?.();
          const outcome = executeCalendarCommand(calendar, command, args, { dryRun, conversationId });
          if (outcome.result.ok === false && typeof outcome.result.error === 'string') {
            return errorText(outcome.result.error, details);
          }
          return okText({
            ...details,
            result: outcome.result,
            ...(outcome.delivery ? { delivery: outcome.delivery } : {}),
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          return errorText(message, details);
        }
      }

      try {
        const conversationId = deps.getCurrentConversationId?.();
        const agentId = deps.getCurrentAgentId?.();
        const result = await runWithActivityContext(
          {
            actor: { kind: 'agent', agentId, conversationId },
            initiator: { kind: 'user', conversationId },
            source: { kind: 'xopc_use', toolCallId },
          },
          async () =>
            mode === 'agent'
              ? await handleAgent(command, args, dryRun, capabilities, deps, toolCallId, signal)
              : mode === 'project'
                ? await handleProject(command, args, deps, dryRun, capabilities)
                : mode === 'automation'
                  ? await handleAutomation(command, args, deps, dryRun, capabilities, toolCallId)
                  : mode === 'note'
                    ? await handleNote(command, args, deps, dryRun, capabilities)
                    : mode === 'task'
                      ? await handleTask(command, args, deps, dryRun, capabilities)
                      : mode === 'task_run'
                        ? await handleTaskRun(command, args, dryRun, deps, capabilities)
                        : mode === 'local_app'
                          ? await handleLocalApp(command, args, deps, dryRun)
                          : mode === 'chat_preview'
                            ? await handleChatPreview(command, args, deps, dryRun)
                            : { ok: false, error: `Unsupported mode: ${String(mode)}` },
        );
        const resultRecord = record(result);
        // Ensure `{ ok: false, error }` returns still receive actionable recovery hints & "did you mean" guidance.
        const enrichedResult =
          resultRecord &&
          resultRecord.ok === false &&
          typeof resultRecord.error === 'string' &&
          typeof resultRecord.nextAction !== 'string'
            ? (() => {
                const nextAction = recoveryHintForXopcError(resultRecord.error, details);
                return nextAction ? { ...resultRecord, nextAction } : result;
              })()
            : result;
        const createdApp = mode === 'local_app' && command === 'create' ? record(resultRecord?.app) : undefined;
        const createdAppId = deliveryText(createdApp?.id);
        const deliveryResult = createdAppId
          ? { ...resultRecord, snapshot: deps.getLocalAppService?.()?.materializeSnapshot(createdAppId) }
          : enrichedResult;
        return okText({
          ...details,
          result: enrichedResult,
          delivery: deliveryForXopcResult(mode, command, deliveryResult, dryRun),
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return errorText(message, details);
      }
    },
  } as AgentTool<typeof XopcUseToolSchema, XopcUseDetails>;
}
