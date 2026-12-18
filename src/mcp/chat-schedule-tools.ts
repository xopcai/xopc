import {
  ChatScheduleBusyPolicySchema,
  ChatScheduleModeSchema,
  ChatScheduleSchema,
  ChatScheduleStatePayloadSchema,
  DEFAULT_CHAT_SCHEDULE_EXPIRES_HOURS,
  MIN_CHAT_SCHEDULE_INTERVAL_MS,
  PRODUCT_DELIVERY_VERSION,
  ProductDeliveryEnvelopeSchema,
  type ChatScheduleMode,
  type ChatScheduleRule,
  type ProductDeliveryEnvelope,
} from '@xopcai/gateway-contract';
import { z } from 'zod';

import {
  CapabilityError,
  defineAtomicCapability,
  defineReadCapability,
  type CapabilityContext,
  type CapabilityDispatcher,
} from '../capabilities/runtime/dispatcher.js';
import {
  ChatScheduleError,
  describeScheduleRule,
  type ChatScheduleService,
} from '../chat-schedules/index.js';

const ChatScheduleTargetInputSchema = z.strictObject({
  scheduleId: z.string().trim().min(1).max(120).optional().describe(
    'Optional schedule ID (e.g. cs_...) when the conversation has multiple schedules.',
  ),
});

const ChatScheduleGetInputSchema = z.strictObject({
  limit: z.number().int().min(1).max(25).optional(),
});

const ChatScheduleProposeInputSchema = z.strictObject({
  mode: ChatScheduleModeSchema.optional().describe(
    '"watch" (default, recommended) runs an isolated read-only background watcher that only notifies this chat on actionable changes; "direct" sends prompt directly on every tick.',
  ),
  watchPrompt: z.string().trim().min(1).max(8000).optional().describe(
    'For mode="watch": concise, human-readable check instructions shown directly in the UI (exact PR/file/target, ignore self-replies, strict preconditions for any high-risk action like merge). Avoid internal jargon like noop/dispatch/nextState.',
  ),
  initialWatcherState: z.string().trim().max(8000).optional().describe(
    'For mode="watch": optional compact JSON baseline snapshot captured via read-only probe before proposing (e.g. headSha, selfLogin, seenCommentIds) to prevent duplicate first-round triggers and self-reply echo loops.',
  ),
  missingDetails: z.array(z.string().trim().min(1).max(200)).max(6).optional().describe(
    'Optional short user-facing items still needing review in the prefilled modal form before enabling.',
  ),
  watcherAgentId: z.string().trim().min(1).max(120).optional(),
  watcherModel: z.string().trim().min(1).max(200).optional(),
  prompt: z.string().trim().min(1).max(8000).describe(
    'Concise, human-readable instruction sent to this chat when triggered. Place any /skill:<name> reference at the very start. Avoid internal tool syntax.',
  ),
  intervalMinutes: z.number().min(1).max(10080).optional().describe(
    'Check interval in minutes (minimum 1, e.g. 10, 15, 30, 60). Mutually exclusive with cron.',
  ),
  cron: z.string().trim().min(1).max(120).optional().describe(
    'Optional 5-field cron expression when a calendar schedule is requested.',
  ),
  timezone: z.string().trim().min(1).max(80).optional(),
  stopCondition: z.string().trim().min(1).max(2000).optional().describe(
    'Short, objectively verifiable natural-language condition describing when watching should stop automatically.',
  ),
  busyPolicy: ChatScheduleBusyPolicySchema.optional().describe(
    '"skip" (default) skips the tick if the chat is busy; "queue" queues up to one pending run behind an active turn (recommended for high-priority anomaly alerts).',
  ),
  maxRuns: z.number().int().min(1).max(1000).nullable().optional(),
  expiresInHours: z.number().min(0.25).max(720).nullable().optional(),
  expiresAt: z.string().trim().min(1).max(80).optional().describe(
    'Optional absolute ISO 8601 expiration timestamp with timezone (e.g. "2026-12-18T10:23:00+08:00"). Mutually exclusive with expiresInHours.',
  ),
});

const MAX_EXPIRES_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

function parseMcpExpiresAtIso(raw: string | undefined): number | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) {
    throw new CapabilityError('INVALID_INPUT', 'Invalid `expiresAt` timestamp. Provide an ISO 8601 date-time with timezone.');
  }
  const now = Date.now();
  if (parsed <= now) {
    throw new CapabilityError('INVALID_INPUT', '`expiresAt` must be in the future.');
  }
  if (parsed - now > MAX_EXPIRES_WINDOW_MS) {
    throw new CapabilityError('INVALID_INPUT', '`expiresAt` cannot be more than 30 days in the future.');
  }
  return Math.trunc(parsed);
}

const ChatScheduleStopInputSchema = z.strictObject({
  scheduleId: z.string().trim().min(1).max(120).optional().describe(
    'Optional schedule ID (e.g. cs_...) when the conversation has multiple schedules.',
  ),
  reason: z.string().trim().min(1).max(1000).describe('Concise explanation of why the schedule is stopping.'),
  evidence: z.string().trim().max(2000).optional().describe('Objective facts or tool output proving the stop condition is met.'),
});

const ChatScheduleGetOutputSchema = z.object({
  ok: z.literal(true),
  state: ChatScheduleStatePayloadSchema,
});

const ChatScheduleProposeOutputSchema = z.object({
  ok: z.literal(true),
  summary: z.string(),
  schedule: ChatScheduleSchema,
  delivery: ProductDeliveryEnvelopeSchema,
});

const ChatScheduleMutationOutputSchema = z.object({
  ok: z.literal(true),
  summary: z.string(),
  schedule: ChatScheduleSchema,
});

export const mcpChatScheduleTools = {
  'xopc.chat_schedule.get': {
    scope: 'sessions.read' as const,
    output: ChatScheduleGetOutputSchema,
    description: 'Inspect the current conversation’s active watch/schedule, pending draft, and recent check runs.',
  },
  'xopc.chat_schedule.create': {
    scope: 'sessions.write' as const,
    output: ChatScheduleProposeOutputSchema,
    description:
      'Directly create and activate a sidecar watch (default) or recurring scheduled task for the CURRENT conversation when the user explicitly requests a concrete low-risk monitor, alert, reminder, or periodic check-in.',
  },
  'xopc.chat_schedule.propose': {
    scope: 'sessions.write' as const,
    output: ChatScheduleProposeOutputSchema,
    description:
      'Propose a sidecar watch (default) or recurring follow-up draft for the CURRENT conversation and render an inline confirmation card so the user can enable with one click or edit in the form. Probe workspace context read-only first, clarify ambiguous high-risk gates (like auto-merge), and pass initialWatcherState JSON baseline when available.',
  },
  'xopc.chat_schedule.stop': {
    scope: 'sessions.write' as const,
    output: ChatScheduleMutationOutputSchema,
    description: 'Stop the current conversation’s active watch/schedule when objective facts/tool outputs confirm the stop condition is satisfied or the user asks to stop.',
  },
  'xopc.chat_schedule.pause': {
    scope: 'sessions.write' as const,
    output: ChatScheduleMutationOutputSchema,
    description: 'Pause the current conversation’s active watch/schedule.',
  },
  'xopc.chat_schedule.resume': {
    scope: 'sessions.write' as const,
    output: ChatScheduleMutationOutputSchema,
    description: 'Resume the current conversation’s paused or stopped watch/schedule.',
  },
} as const;

function requireConversationAndService(
  context: CapabilityContext,
  getChatSchedules?: () => ChatScheduleService | undefined,
): { conversationId: string; service: ChatScheduleService } {
  const conversationId = context.conversationId?.trim();
  if (!conversationId) {
    throw new CapabilityError('FORBIDDEN', 'Chat schedule tools are only available inside an active conversation session.');
  }
  const service = getChatSchedules?.();
  if (!service) {
    throw new CapabilityError('UNAVAILABLE', 'Chat scheduling is not available in this gateway runtime.');
  }
  return { conversationId, service };
}

function mapScheduleError(err: unknown): never {
  if (err instanceof CapabilityError) throw err;
  if (err instanceof ChatScheduleError) {
    if (err.code === 'NOT_FOUND') throw new CapabilityError('NOT_FOUND', err.message);
    if (err.code === 'CONFLICT' || err.code === 'SESSION_BUSY') throw new CapabilityError('REVISION_CONFLICT', err.message);
    throw new CapabilityError('INVALID_INPUT', err.message);
  }
  throw new CapabilityError('INTERNAL', err instanceof Error ? err.message : String(err));
}

export function registerChatScheduleTools(
  dispatcher: CapabilityDispatcher,
  getChatSchedules?: () => ChatScheduleService | undefined,
): void {
  dispatcher.register(defineReadCapability({
    id: 'xopc.chat_schedule.get',
    majorVersion: 1,
    description: mcpChatScheduleTools['xopc.chat_schedule.get'].description,
    effect: 'read',
    surfaces: ['mcp'],
    scopes: ['sessions.read'],
    input: ChatScheduleGetInputSchema,
    output: ChatScheduleGetOutputSchema,
    execute(input, context) {
      const { conversationId, service } = requireConversationAndService(context, getChatSchedules);
      try {
        return {
          ok: true as const,
          state: service.getState(conversationId, input.limit ?? 10),
        };
      } catch (err) {
        mapScheduleError(err);
      }
    },
  }));

  const executeCreateOrPropose = (
    input: z.infer<typeof ChatScheduleProposeInputSchema>,
    context: CapabilityContext,
    directActivate: boolean,
  ) => {
    const { conversationId, service } = requireConversationAndService(context, getChatSchedules);
    const missingDetails = (input.missingDetails ?? [])
      .map((item) => item.trim())
      .filter(Boolean)
      .slice(0, 6);
    if (directActivate && missingDetails.length > 0) {
      throw new CapabilityError(
        'INVALID_INPUT',
        'Cannot directly activate a schedule with unresolved `missingDetails`. Use `xopc.chat_schedule.propose` instead.',
      );
    }
    if (input.expiresAt?.trim() && input.expiresInHours !== undefined) {
      throw new CapabilityError('INVALID_INPUT', 'Specify either `expiresAt` or `expiresInHours`, not both.');
    }
    const expiresAtMs = parseMcpExpiresAtIso(input.expiresAt);
    const mode: ChatScheduleMode = input.mode === 'direct' ? 'direct' : 'watch';
    let rule: ChatScheduleRule;
    if (input.cron?.trim()) {
      rule = {
        kind: 'cron',
        expr: input.cron.trim(),
        ...(input.timezone?.trim() ? { tz: input.timezone.trim() } : {}),
      };
    } else {
      const minutes = typeof input.intervalMinutes === 'number' && Number.isFinite(input.intervalMinutes)
        ? input.intervalMinutes
        : 15;
      const everyMs = Math.round(minutes * 60_000);
      if (everyMs < MIN_CHAT_SCHEDULE_INTERVAL_MS) {
        throw new CapabilityError('INVALID_INPUT', 'intervalMinutes must be at least 1 minute.');
      }
      rule = { kind: 'interval', everyMs };
    }

    try {
      const scheduleInput = {
        mode,
        prompt: input.prompt,
        ...(mode === 'watch' && input.watchPrompt?.trim() ? { watchPrompt: input.watchPrompt.trim() } : {}),
        ...(mode === 'watch' && input.initialWatcherState?.trim()
          ? { initialWatcherState: input.initialWatcherState.trim() }
          : {}),
        ...(mode === 'watch' && input.watcherAgentId?.trim() ? { watcherAgentId: input.watcherAgentId.trim() } : {}),
        ...(mode === 'watch' && input.watcherModel?.trim() ? { watcherModel: input.watcherModel.trim() } : {}),
        schedule: rule,
        ...(input.stopCondition?.trim() ? { stopCondition: input.stopCondition.trim() } : {}),
        ...(input.busyPolicy ? { busyPolicy: input.busyPolicy } : {}),
        ...(input.maxRuns !== undefined ? { maxRuns: input.maxRuns } : {}),
        ...(expiresAtMs !== undefined
          ? { expiresAtMs }
          : input.expiresInHours !== undefined
            ? { expiresInHours: input.expiresInHours }
            : {}),
      };
      const created = directActivate
        ? service.create(conversationId, scheduleInput)
        : service.proposeDraft(conversationId, scheduleInput);

      const delivery: ProductDeliveryEnvelope = {
        version: PRODUCT_DELIVERY_VERSION,
        operation: 'created',
        presentation: {
          kind: 'chat_schedule_proposal',
          scheduleId: created.id,
          conversationId,
          mode: created.mode,
          status: directActivate ? 'active' : 'draft',
          prompt: created.prompt,
          ...(created.watchPrompt ? { watchPrompt: created.watchPrompt } : {}),
          ...(created.watcherAgentId ? { watcherAgentId: created.watcherAgentId } : {}),
          ...(created.watcherModel ? { watcherModel: created.watcherModel } : {}),
          schedule: created.schedule,
          ...(created.stopCondition ? { stopCondition: created.stopCondition } : {}),
          busyPolicy: created.busyPolicy,
          maxRuns: created.maxRuns ?? null,
          expiresInHours: expiresAtMs !== undefined
            ? undefined
            : input.expiresInHours === undefined
              ? DEFAULT_CHAT_SCHEDULE_EXPIRES_HOURS
              : input.expiresInHours,
          expiresAtMs: created.expiresAtMs ?? null,
          ...(missingDetails.length > 0 ? { missingDetails } : {}),
          ...(created.watcherState ? { hasBaseline: true } : {}),
        },
      };

      const summary = directActivate
        ? `Active ${created.mode === 'watch' ? 'sidecar watch' : 'scheduled task'} created (${created.id}, ${describeScheduleRule(created.schedule)}${created.expiresAtMs ? `, auto-stops at ${new Date(created.expiresAtMs).toISOString()}` : ''}).`
        : missingDetails.length > 0
          ? `Draft ${created.mode === 'watch' ? 'sidecar watch' : 'scheduled follow-up'} prepared (${describeScheduleRule(created.schedule)}), with details to review in the form: ${missingDetails.join('; ')}. Ask the user to confirm or edit from the card.`
          : `Draft ${created.mode === 'watch' ? 'sidecar watch' : 'scheduled follow-up'} prepared (${describeScheduleRule(created.schedule)}). Ask the user to confirm and enable it from the card.`;

      return {
        ok: true as const,
        summary,
        schedule: created,
        delivery,
      };
    } catch (err) {
      mapScheduleError(err);
    }
  };

  dispatcher.register(defineAtomicCapability({
    id: 'xopc.chat_schedule.create',
    majorVersion: 1,
    description: mcpChatScheduleTools['xopc.chat_schedule.create'].description,
    effect: 'local-write',
    surfaces: ['mcp'],
    scopes: ['sessions.write'],
    requestScope: (context) => context.conversationId ?? context.principalId,
    input: ChatScheduleProposeInputSchema,
    output: ChatScheduleProposeOutputSchema,
    execute(input, context) {
      return executeCreateOrPropose(input, context, true);
    },
  }));

  dispatcher.register(defineAtomicCapability({
    id: 'xopc.chat_schedule.propose',
    majorVersion: 1,
    description: mcpChatScheduleTools['xopc.chat_schedule.propose'].description,
    effect: 'local-write',
    surfaces: ['mcp'],
    scopes: ['sessions.write'],
    requestScope: (context) => context.conversationId ?? context.principalId,
    input: ChatScheduleProposeInputSchema,
    output: ChatScheduleProposeOutputSchema,
    execute(input, context) {
      return executeCreateOrPropose(input, context, false);
    },
  }));

  dispatcher.register(defineAtomicCapability({
    id: 'xopc.chat_schedule.stop',
    majorVersion: 1,
    description: mcpChatScheduleTools['xopc.chat_schedule.stop'].description,
    effect: 'local-write',
    surfaces: ['mcp'],
    scopes: ['sessions.write'],
    requestScope: (context) => context.conversationId ?? context.principalId,
    input: ChatScheduleStopInputSchema,
    output: ChatScheduleMutationOutputSchema,
    execute(input, context) {
      const { conversationId, service } = requireConversationAndService(context, getChatSchedules);
      try {
        const stopped = service.stopByAgent(conversationId, {
          scheduleId: input.scheduleId?.trim() || undefined,
          reason: input.reason,
          evidence: input.evidence?.trim() || undefined,
        });
        return {
          ok: true as const,
          summary: `Scheduled follow-up stopped (${stopped.id}). Reason: ${stopped.stoppedReason ?? input.reason}`,
          schedule: stopped,
        };
      } catch (err) {
        mapScheduleError(err);
      }
    },
  }));

  dispatcher.register(defineAtomicCapability({
    id: 'xopc.chat_schedule.pause',
    majorVersion: 1,
    description: mcpChatScheduleTools['xopc.chat_schedule.pause'].description,
    effect: 'local-write',
    surfaces: ['mcp'],
    scopes: ['sessions.write'],
    requestScope: (context) => context.conversationId ?? context.principalId,
    input: ChatScheduleTargetInputSchema,
    output: ChatScheduleMutationOutputSchema,
    execute(input, context) {
      const { conversationId, service } = requireConversationAndService(context, getChatSchedules);
      try {
        const state = service.getState(conversationId, 1);
        const requestedId = input.scheduleId?.trim();
        const target = requestedId
          ? state.schedules.find((s) => s.id === requestedId && s.status === 'active')
          : state.schedules.find((s) => s.status === 'active');
        if (!target) {
          throw new CapabilityError('REVISION_CONFLICT', 'There is no active watch/schedule to pause in this conversation.');
        }
        const updated = service.update(conversationId, target.id, { status: 'paused' });
        return {
          ok: true as const,
          summary: `Scheduled follow-up paused (${updated.id}).`,
          schedule: updated,
        };
      } catch (err) {
        mapScheduleError(err);
      }
    },
  }));

  dispatcher.register(defineAtomicCapability({
    id: 'xopc.chat_schedule.resume',
    majorVersion: 1,
    description: mcpChatScheduleTools['xopc.chat_schedule.resume'].description,
    effect: 'local-write',
    surfaces: ['mcp'],
    scopes: ['sessions.write'],
    requestScope: (context) => context.conversationId ?? context.principalId,
    input: ChatScheduleTargetInputSchema,
    output: ChatScheduleMutationOutputSchema,
    execute(input, context) {
      const { conversationId, service } = requireConversationAndService(context, getChatSchedules);
      try {
        const state = service.getState(conversationId, 1);
        const requestedId = input.scheduleId?.trim();
        const canResume = (s: { status: string }) => s.status === 'paused' || s.status === 'completed' || s.status === 'expired';
        const target = requestedId
          ? state.schedules.find((s) => s.id === requestedId && canResume(s))
          : state.schedules.find(canResume);
        if (!target) {
          throw new CapabilityError('REVISION_CONFLICT', 'There is no paused or stopped watch/schedule to resume in this conversation.');
        }
        const updated = service.update(conversationId, target.id, { status: 'active' });
        return {
          ok: true as const,
          summary: `Scheduled follow-up resumed (${updated.id}, ${describeScheduleRule(updated.schedule)}).`,
          schedule: updated,
        };
      } catch (err) {
        mapScheduleError(err);
      }
    },
  }));
}
