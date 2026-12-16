import { AutomationCancelOutputSchema, AutomationReadOutputSchema, AutomationReadAllInputSchema, AutomationReadAllOutputSchema, AutomationDeleteInputSchema, AutomationDeleteOutputSchema, AutomationMutationOutputSchema, AutomationRunMutationOutputSchema, AutomationSetEnabledInputSchema, CapabilityResourceInputSchema, AutomationReplayEventInputSchema, AutomationRetryDeliveryInputSchema, AutomationRecoveryOutputSchema } from '@xopcai/gateway-contract';
import { z } from 'zod';

import { assertAutomationSetupTarget, bindAutomationSetup, getAutomationSetup } from '../configuration-conversation.js';
import { CapabilityError, defineAtomicCapability, type CapabilityDispatcher } from '../../capabilities/runtime/dispatcher.js';
import { getAutomation, getAutomationRun, markAutomationRunRead, markAllAutomationRunsRead } from '../storage/index.js';
import { AutomationInvalidSourceError, AutomationInvalidAgentError, AutomationInvalidScheduleError, AutomationAlreadyExistsError, AutomationAlreadyRunningError, type AutomationService } from '../service/automation-service.js';
import { AutomationTriggerSchema, CreateAutomationSchema, UpdateAutomationSchema } from '../domain/validation.js';
import type { Automation, AutomationTrigger } from '../domain/types.js';
import type { ProjectService } from '../../projects/project-service.js';
import { getAutomationEventForRun } from '../events/index.js';
import { DurableState } from '../../storage/sqlite/durable-state.js';
import { LocalAppAutomationSubmitSchema } from '../../local-apps/capabilities/projections.js';
import { getSessionMetadata } from '../../storage/sqlite/session-repository.js';
import { getAssistantByConversation } from '../../assistant/repository.js';
import { assistantScheduleInput } from '../../assistant/schedules.js';

const triggerRequest = z.union([AutomationTriggerSchema, z.object({ kind: z.literal('schedule'),
  schedule: z.object({ kind: z.literal('once'), afterMs: z.number().int().min(1).max(366 * 86400000) }).strict() }).strict()]);

/** Anchor a relative one-time intent inside the receipt's single atomic execution. */
export function materializeAutomationTrigger(trigger: z.infer<typeof triggerRequest>): AutomationTrigger {
  if (trigger.kind !== 'schedule') return trigger;
  const schedule = trigger.schedule!;
  return 'afterMs' in schedule
    ? { kind: 'schedule', schedule: { kind: 'once', at: new Date(Date.now() + schedule.afterMs).toISOString() } }
    : { kind: 'schedule', schedule };
}

export const AutomationCreateCapabilityInputSchema = CreateAutomationSchema
  .omit({ state: true, management: true, trigger: true }).extend({ trigger: triggerRequest })
  .refine(input => input.action.kind !== 'system' && input.action.kind !== 'assistant_task', { message: 'This action requires its dedicated creation flow' });
export const AutomationUpdatePatchSchema = z.object({ ...UpdateAutomationSchema.shape,
  trigger: triggerRequest.optional(), state: z.never().optional(), management: z.never().optional() })
  .strict().refine(data => Object.keys(data).length > 0, { message: 'At least one field must be provided' })
  .refine(data => data.action?.kind !== 'assistant_task', { message: 'This action requires its dedicated creation flow' });

function assertManagedOperation(
  automation: NonNullable<ReturnType<typeof getAutomation>>,
  operation: 'run' | 'delete' | 'update',
  patch?: Record<string, unknown>,
): void {
  const management = automation.management;
  if (!management) return;
  if (operation === 'run') {
    if (!management.runnable) throw new CapabilityError('FORBIDDEN', 'This managed automation cannot be run manually');
    return;
  }
  if (operation === 'delete') {
    if (!management.deletable) throw new CapabilityError('FORBIDDEN', 'This managed automation cannot be deleted');
    return;
  }
  const changedFields = Object.entries(patch ?? {})
    .filter(([key, value]) => JSON.stringify(automation[key as keyof typeof automation]) !== JSON.stringify(value))
    .map(([key]) => key);
  const forbidden = changedFields.filter(field => !management.editable.includes(field as 'enabled' | 'trigger'));
  if (forbidden.length > 0) {
    throw new CapabilityError('FORBIDDEN', `Managed fields cannot be changed: ${forbidden.join(', ')}`);
  }
}

function validateSchedule<T>(operation: () => T): T {
  try { return operation(); }
  catch (error) {
    if (error instanceof AutomationInvalidScheduleError || error instanceof AutomationInvalidAgentError || error instanceof AutomationInvalidSourceError) throw new CapabilityError('INVALID_INPUT', error.message);
    throw error;
  }
}

export function registerAutomationWriteCapabilities(dispatcher: CapabilityDispatcher, service: AutomationService, projects?: ProjectService): void {
  const policy = { majorVersion: 1, effect: 'local-write' as const, surfaces: ['http', 'agent'] as const,
    scopes: ['automations.write'] as const, output: AutomationMutationOutputSchema,
    afterCommit: () => service.refreshSchedule() };
  const requireProject = (id?: string) => {
    if (id && !projects?.get(id)) throw new CapabilityError('NOT_FOUND', 'Project not found');
  };
  dispatcher.register(defineAtomicCapability({
    ...policy,
    id: 'xopc.automations.replay_event',
    description: 'Replay dead-letter projection and run-delivery work for one immutable event.',
    input: AutomationReplayEventInputSchema,
    output: AutomationRecoveryOutputSchema,
    execute({ id }) {
      if (!service.replayEventAtomically(id)) throw new CapabilityError('NOT_FOUND', 'Dead-letter event work not found');
      return { ok: true as const, accepted: true as const };
    },
    afterCommit: () => service.dispatchRecoveryWork(),
  }));
  dispatcher.register(defineAtomicCapability({
    ...policy,
    id: 'xopc.automations.retry_delivery',
    description: 'Retry one dead-letter result destination using its stable delivery identity.',
    input: AutomationRetryDeliveryInputSchema,
    output: AutomationRecoveryOutputSchema,
    execute({ runId, destinationKey }) {
      if (!service.retryResultDeliveryAtomically(runId, destinationKey)) {
        throw new CapabilityError('NOT_FOUND', 'Dead-letter result delivery not found');
      }
      return { ok: true as const, accepted: true as const };
    },
    afterCommit: () => service.dispatchRecoveryWork(),
  }));
  dispatcher.register(defineAtomicCapability({
    ...policy, id: 'xopc.automations.cancel',
    surfaces: ['http', 'agent', 'extension'],
    description: 'Persist cancellation intent for a run. Only queued work is confirmed stopped immediately; receipts describe acceptance time.',
    input: CapabilityResourceInputSchema, output: AutomationCancelOutputSchema,
    execute: ({ id }) => ({ ok: true as const, ...service.cancelRunAtomically(id) }),
    afterCommit: (result, { id }) => { if (result.cancelled) service.dispatchCancellation(id); },
  }));
  dispatcher.register(defineAtomicCapability({
    ...policy, id: 'xopc.automations.read', description: 'Mark a completed run read, preserving its first read timestamp.',
    input: CapabilityResourceInputSchema, output: AutomationReadOutputSchema,
    execute({ id }) {
      if (!markAutomationRunRead(id)) throw new CapabilityError('NOT_FOUND', 'Completed run not found');
      return { ok: true as const, marked: true as const };
    },
    afterCommit: (_result, { id }) => service.notifyRunsRead(id),
  }));
  dispatcher.register(defineAtomicCapability({
    ...policy, id: 'xopc.automations.read_all', description: 'Mark currently completed runs read; replay never includes runs completed later.',
    input: AutomationReadAllInputSchema, output: AutomationReadAllOutputSchema,
    execute: input => ({ ok: true as const, count: markAllAutomationRunsRead(input) }),
    afterCommit: result => { if (result.count) service.notifyRunsRead(); },
  }));
  for (const command of ['run', 'rerun'] as const) {
    dispatcher.register(defineAtomicCapability({
      ...policy, id: `xopc.automations.${command}`,
      surfaces: command === 'run' ? ['http', 'agent', 'extension'] : ['http', 'agent'],
      extensionOutput: LocalAppAutomationSubmitSchema,
      description: command === 'run' ? 'Queue a manual run with the currently accepted execution configuration.' : 'Queue a rerun with current configuration and the original trigger event.',
      input: CapabilityResourceInputSchema, output: AutomationRunMutationOutputSchema,
      execute({ id }, context) {
        const automationId = command === 'run' ? id : getAutomationRun(id)?.automationId;
        const automation = automationId ? getAutomation(automationId) : null;
        if (!automation) throw new CapabilityError('NOT_FOUND', 'Automation or source run not found');
        assertManagedOperation(automation, 'run');
        if (context.localApp) {
          context.assertCurrent?.();
          new DurableState<{ start: number; count: number }>('local-app-automation-budget', context.localApp.extensionId).update('hour', previous => {
            const budget = previous && Date.now() - previous.start < 3600000 ? previous : { start: Date.now(), count: 0 };
            if (budget.count >= 20) throw new CapabilityError('UNAVAILABLE', 'This app has reached its hourly automation budget');
            return { value: { ...budget, count: budget.count + 1 }, result: undefined };
          });
        }
        try {
          const request = {
            id: `${command}:${context.operationId}`,
            type: command === 'run' ? 'automation.manual.requested' : 'automation.rerun.requested',
            source: 'user',
            trust: 'user',
            subject: { kind: 'automation', id: automation.id },
            correlationId: context.operationId,
            dedupeKey: context.idempotencyKey,
            payload: command === 'run'
              ? { automationId: automation.id }
              : { automationId: automation.id, previousRunId: id },
          } as const;
          const executionEvent = command === 'rerun' ? getAutomationEventForRun(id) ?? request : request;
          const run = service.queueTriggerAtomically(automation.id, request, executionEvent);
          if (context.localApp) new DurableState('local-app-automation-runs', context.localApp.extensionId)
            .set(run.id, { automationId: automation.id });
          if (context.localApp) {
            const app = context.localApp;
            const approval = app.resourceScopes.automationsRun.mode === 'selected'
              ? app.resourceScopes.automationsRun.approvals.find(item => item.id === automation.id) : undefined;
            if (!approval || !app.releaseId || !app.grantRevision) throw new CapabilityError('FORBIDDEN', 'Bounded execution approval is required');
            if (!app.manifestDigest) throw new CapabilityError('FORBIDDEN', 'Release identity is required');
            new DurableState<number>('local-app-execution-runs', app.extensionId).update(`${app.grantRevision}:${automation.id}`, previous => {
              if ((previous ?? 0) >= approval.authority.maxRuns) throw new CapabilityError('FORBIDDEN', 'Execution count exhausted');
              return { value: (previous ?? 0) + 1, result: undefined };
            });
            new DurableState('local-app-run-authority').set(run.id, { extensionId: app.extensionId, automationId: automation.id,
              manifestDigest: app.manifestDigest, releaseId: app.releaseId, grantRevision: app.grantRevision,
              configurationDigest: approval.configurationDigest, authority: approval.authority });
          }
          return { ok: true as const, automation: { ...automation }, run: { ...run } };
        } catch (error) {
          if (error instanceof AutomationAlreadyRunningError) throw new CapabilityError('IN_PROGRESS', error.message);
          throw error;
        }
      },
      afterCommit: result => service.dispatchQueuedRun(result.run.id),
    }));
  }
  dispatcher.register(defineAtomicCapability({
    ...policy, id: 'xopc.automations.delete', description: 'Delete an automation at an exact revision and persist cancellation intent for its active run.',
    input: AutomationDeleteInputSchema, output: AutomationDeleteOutputSchema,
    execute({ id, expectedRevision }, context) {
      assertAutomationSetupTarget(context.conversationId, id);
      const current = getAutomation(id);
      if (current && current.updatedAtMs !== expectedRevision) throw new CapabilityError('REVISION_CONFLICT', 'Automation changed');
      if (current) assertManagedOperation(current, 'delete');
      const result = service.removeAtomically(id);
      return { ok: true as const, ...result, automation: result.automation ? { ...result.automation } : undefined };
    },
    afterCommit: result => service.finishRemoval(result.cancelRunId),
  }));
  dispatcher.register(defineAtomicCapability({
    ...policy, id: 'xopc.automations.create', description: 'Create an automation without replacing an existing identity.',
    input: AutomationCreateCapabilityInputSchema,
    requestScope: context => context.conversationId ?? '',
    execute(input, context) {
      assertAutomationSetupTarget(context.conversationId);
      const setup = getAutomationSetup(context.conversationId);
      const scopedProjectId = setup && context.conversationId ? getSessionMetadata(context.conversationId)?.projectId : undefined;
      if (scopedProjectId && input.projectId && scopedProjectId !== input.projectId) {
        throw new CapabilityError('INVALID_INPUT', 'This configuration conversation belongs to another project');
      }
      const projectId = scopedProjectId ?? input.projectId;
      requireProject(projectId);
      try {
        const trigger = materializeAutomationTrigger(input.trigger);
        const personal = setup?.personal;
        let automation: Automation;
        if (personal) {
          const profile = getAssistantByConversation(personal.conversationId);
          if (profile?.state !== 'ready') {
            throw new CapabilityError('NOT_FOUND', 'Personal Agent is unavailable');
          }
          if (projectId || trigger.kind !== 'schedule' || !trigger.schedule || input.action.kind !== 'agent' || input.action.mcpSourceId) {
            throw new CapabilityError('INVALID_INPUT', 'Personal schedules require a schedule and a Personal Agent task instruction');
          }
          const request = assistantScheduleInput(profile, {
            id: input.id, name: input.name, description: input.description, enabled: input.enabled,
            schedule: trigger.schedule, instruction: input.action.instruction, locale: personal.locale,
            notificationPolicy: input.delivery?.notificationPolicy,
          });
          automation = validateSchedule(() => service.createAtomically(request));
        } else {
          automation = validateSchedule(() => service.createAtomically({
            ...input, projectId, delivery: service.bindConversationDelivery(context.conversationId, input.delivery), trigger,
          }));
        }
        bindAutomationSetup(context.conversationId, automation.id);
        return { ok: true as const, automation: { ...automation } };
      }
      catch (error) {
        if (error instanceof AutomationAlreadyExistsError) throw new CapabilityError('REVISION_CONFLICT', error.message);
        throw error;
      }
    },
  }));
  dispatcher.register(defineAtomicCapability({
    ...policy, id: 'xopc.automations.update', description: 'Edit automation configuration at an exact revision.',
    input: z.strictObject({ id: z.string().trim().min(1).max(100), expectedRevision: z.number().int().nonnegative(),
      patch: AutomationUpdatePatchSchema }),
    execute({ id, expectedRevision, patch }, context) {
      assertAutomationSetupTarget(context.conversationId, id);
      const current = getAutomation(id);
      if (!current) throw new CapabilityError('NOT_FOUND', 'Automation not found');
      if (current.updatedAtMs !== expectedRevision) throw new CapabilityError('REVISION_CONFLICT', 'Automation changed');
      assertManagedOperation(current, 'update', patch);
      requireProject(patch.projectId);
      const { trigger, ...fields } = patch;
      return { ok: true as const, automation: { ...validateSchedule(() => service.updateAtomically(id,
        { ...fields, ...(fields.delivery ? { delivery: service.bindConversationDelivery(context.conversationId, fields.delivery) } : {}), ...(trigger ? { trigger: materializeAutomationTrigger(trigger) } : {}) }))! } };
    },
  }));
  dispatcher.register(defineAtomicCapability({
    id: 'xopc.automations.set_enabled', majorVersion: 1,
    description: 'Pause or resume future automation scheduling at an exact revision; does not cancel an active run.',
    effect: 'local-write', surfaces: ['http', 'agent'], scopes: ['automations.write'],
    input: AutomationSetEnabledInputSchema, output: AutomationMutationOutputSchema,
    execute({ id, enabled, expectedRevision }, context) {
      assertAutomationSetupTarget(context.conversationId, id);
      const current = getAutomation(id);
      if (!current) throw new CapabilityError('NOT_FOUND', 'Automation not found');
      if (current.updatedAtMs !== expectedRevision) throw new CapabilityError('REVISION_CONFLICT', 'Automation changed');
      assertManagedOperation(current, 'update', { enabled });
      const automation = validateSchedule(() => service.updateAtomically(id, { enabled }));
      if (!automation) throw new CapabilityError('NOT_FOUND', 'Automation not found');
      return { ok: true as const, automation: { ...automation } };
    },
    afterCommit: () => service.refreshSchedule(),
  }));
}
