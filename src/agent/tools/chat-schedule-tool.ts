import { Type } from '@sinclair/typebox';
import type { AgentTool } from '@earendil-works/pi-agent-core';
import {
  appendProductDeliveryText,
  DEFAULT_CHAT_SCHEDULE_EXPIRES_HOURS,
  DEFAULT_CHAT_SCHEDULE_MAX_RUNS,
  MIN_CHAT_SCHEDULE_INTERVAL_MS,
  PRODUCT_DELIVERY_VERSION,
  type ChatSchedule,
  type ChatScheduleBusyPolicy,
  type ChatScheduleMode,
  type ChatScheduleRule,
  type ProductDeliveryEnvelope,
} from '@xopcai/gateway-contract';

import {
  ChatScheduleError,
  describeScheduleRule,
  type ChatScheduleService,
} from '../../chat-schedules/index.js';

const MAX_EXPIRES_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

function parseExpiresAtIso(raw: string | undefined): { ok: true; expiresAtMs?: number } | { ok: false; error: string } {
  const trimmed = raw?.trim();
  if (!trimmed) return { ok: true };
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) {
    return { ok: false, error: 'Invalid `expiresAt` timestamp. Provide an ISO 8601 date-time with timezone, e.g. "2026-12-18T10:23:00+08:00".' };
  }
  const now = Date.now();
  if (parsed <= now) {
    return { ok: false, error: '`expiresAt` must be in the future.' };
  }
  if (parsed - now > MAX_EXPIRES_WINDOW_MS) {
    return { ok: false, error: '`expiresAt` cannot be more than 30 days in the future.' };
  }
  return { ok: true, expiresAtMs: Math.trunc(parsed) };
}

const ChatScheduleToolSchema = Type.Object({
  action: Type.Union([
    Type.Literal('create'),
    Type.Literal('propose'),
    Type.Literal('stop'),
    Type.Literal('pause'),
    Type.Literal('resume'),
    Type.Literal('get'),
  ], {
    description:
      'create: directly create and activate a watch or scheduled task attached to this conversation (use when the user explicitly requests a concrete low-risk monitor, alert, reminder, or periodic check-in with clear target and cadence); ' +
      'propose: create a pending draft and show a confirmation card for the user to enable (use when targets/gates are ambiguous or when the task involves high-risk write actions like auto-merging a PR or deploying); ' +
      'stop: stop an active schedule in this conversation when its stop condition is objectively met or user asks to stop; ' +
      'pause/resume: pause or resume a schedule; ' +
      'get: inspect the current conversation schedules and recent check/run status.',
  }),
  mode: Type.Optional(Type.Union([Type.Literal('watch'), Type.Literal('direct')], {
    description:
      'For create/propose: "watch" (default, recommended for monitoring) runs an isolated read-only sidecar Watcher (with local + read-only MCP tools) and only messages this chat when actionable changes occur (avoiding noisy heartbeat clutter); ' +
      '"direct" sends `prompt` directly into this chat on every tick (use for fixed periodic check-ins/reports or when checking requires full main-chat context or non-readOnlyHint tools).',
  })),
  watchPrompt: Type.Optional(Type.String({
    description:
      'For propose with mode="watch": concise, natural, human-readable check instructions shown directly to the user in the UI (exact repo/PR/file/target, what changes to notify on, ignoring self-replies, and strict preconditions for any high-risk action like merge). Avoid internal jargon like noop/dispatch/[BRANCH:...]/nextState.',
  })),
  initialWatcherState: Type.Optional(Type.String({
    description:
      'For propose with mode="watch": optional compact JSON baseline snapshot captured from read-only inspection BEFORE creating the watch (e.g. {"target":"PR #418","headSha":"...","selfLogin":"...","seenCommentIds":[...]}), preventing duplicate first-round triggers and self-reply echo loops.',
  })),
  missingDetails: Type.Optional(Type.Array(Type.String({ maxLength: 200 }), {
    maxItems: 6,
    description:
      'For propose: optional list of short user-facing items that still need user review/input in the prefilled modal form before enabling (e.g. target PR number or merge gate confirmation). Omit or pass [] when everything is concrete.',
  })),
  watcherAgentId: Type.Optional(Type.String({
    description: 'For propose with mode="watch": optional native agent ID to run the sidecar Watcher.',
  })),
  watcherModel: Type.Optional(Type.String({
    description: 'For propose with mode="watch": optional explicit model ref (provider/modelId) to run the sidecar Watcher.',
  })),
  prompt: Type.Optional(Type.String({
    description:
      'For propose: concise, human-readable instruction dispatched into the main chat when triggered (place any /skill:<name> reference at the very start). Shown directly to the user in the UI — avoid internal tool syntax like `chat_schedule action=stop` or `[BRANCH: ...]`.',
  })),
  intervalMinutes: Type.Optional(Type.Number({
    minimum: 1,
    maximum: 10080,
    description: 'For propose: interval in minutes (minimum 1, e.g. 10, 15, 30, 60). Mutually exclusive with cron.',
  })),
  cron: Type.Optional(Type.String({
    description: 'For propose: optional 5-field cron expression when the user specifies a calendar schedule instead of a fixed interval.',
  })),
  timezone: Type.Optional(Type.String({
    description: 'For propose with cron: optional IANA timezone such as Asia/Shanghai.',
  })),
  stopCondition: Type.Optional(Type.String({
    description: 'For create/propose: natural-language condition describing when the watch/schedule should automatically stop (e.g. "Stop when PR #418 is merged or closed").',
  })),
  busyPolicy: Type.Optional(Type.Union([Type.Literal('skip'), Type.Literal('queue')], {
    description:
      'For create/propose: "skip" (default) skips the round when the main chat is busy; ' +
      '"queue" queues at most one pending execution behind an active turn (recommended for high-priority anomaly alerts or critical follow-ups so ticks are not dropped when another turn is running).',
  })),
  maxRuns: Type.Optional(Type.Union([Type.Integer({ minimum: 1, maximum: 1000 }), Type.Null()], {
    description: `For create/propose: optional safety cap on check/execution rounds (default ${DEFAULT_CHAT_SCHEDULE_MAX_RUNS} when no explicit expiry is given; defaults to null when expiresInHours or expiresAt is explicitly set).`,
  })),
  expiresInHours: Type.Optional(Type.Union([Type.Number({ minimum: 0.25, maximum: 720 }), Type.Null()], {
    description: `For create/propose: optional relative auto-expiration window in hours (default ${DEFAULT_CHAT_SCHEDULE_EXPIRES_HOURS}; null for no expiration). Mutually exclusive with expiresAt.`,
  })),
  expiresAt: Type.Optional(Type.String({
    description: 'For create/propose: optional absolute ISO 8601 expiration timestamp with timezone (e.g. "2026-12-18T10:23:00+08:00"). Mutually exclusive with expiresInHours.',
  })),
  scheduleId: Type.Optional(Type.String({
    description: 'For stop/pause/resume: optional schedule ID (e.g. cs_...) when the conversation has multiple schedules.',
  })),
  reason: Type.Optional(Type.String({
    description: 'For stop: concise explanation of why the schedule is being stopped.',
  })),
  evidence: Type.Optional(Type.String({
    description: 'For stop: objective facts or tool output proving the stop condition is satisfied.',
  })),
});

type ChatScheduleToolInput = {
  action: 'create' | 'propose' | 'stop' | 'pause' | 'resume' | 'get';
  mode?: ChatScheduleMode;
  watchPrompt?: string;
  initialWatcherState?: string;
  missingDetails?: string[];
  watcherAgentId?: string;
  watcherModel?: string;
  prompt?: string;
  intervalMinutes?: number;
  cron?: string;
  timezone?: string;
  stopCondition?: string;
  busyPolicy?: ChatScheduleBusyPolicy;
  maxRuns?: number | null;
  expiresInHours?: number | null;
  expiresAt?: string;
  scheduleId?: string;
  reason?: string;
  evidence?: string;
};

export interface ChatScheduleToolDeps {
  getChatScheduleService: () => ChatScheduleService | undefined;
  getCurrentConversationId: () => string | undefined;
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

function formatScheduleSummary(schedule: ChatSchedule): string {
  const parts = [
    `id=${schedule.id}`,
    `mode=${schedule.mode}`,
    `status=${schedule.status}`,
    `cadence=${describeScheduleRule(schedule.schedule)}`,
    `runs=${schedule.runCount}${schedule.maxRuns ? `/${schedule.maxRuns}` : ''}`,
    `skips=${schedule.skipCount}`,
  ];
  if (schedule.stopCondition) parts.push(`stopCondition="${schedule.stopCondition}"`);
  if (schedule.nextRunAtMs) parts.push(`nextRunAt=${new Date(schedule.nextRunAtMs).toISOString()}`);
  if (schedule.stoppedReason) parts.push(`stoppedReason="${schedule.stoppedReason}"`);
  return parts.join(', ');
}

export function createChatScheduleTool(
  deps: ChatScheduleToolDeps,
): AgentTool<typeof ChatScheduleToolSchema, Record<string, unknown>> {
  return {
    name: 'chat_schedule',
    label: '⏱ Chat Watch / Schedule',
    description:
      'Manage sidecar watches or recurring scheduled tasks attached to the CURRENT conversation (a conversation can have multiple active schedules, e.g. a 20m periodic report plus a 2m anomaly monitor).\n' +
      '- Natural-language workflow (Probe -> Clarify if needed -> Create or Propose):\n' +
      '  1. First run a quick read-only probe when helpful to resolve concrete targets (PR number, repo, branch, service name, baseline cursor) so you do not guess.\n' +
      '  2. Choose `action: "create"` vs `action: "propose"`:\n' +
      '     - Use `create` (activates immediately) when the user explicitly requests a concrete low-risk recurring check, anomaly monitor, alert/DM notification, or periodic status check-in with clear cadence and target.\n' +
      '     - Use `propose` (draft confirmation card) when critical targets are missing (`missingDetails`), or when the scheduled action performs high-risk writes (such as auto-merging a PR, deploying, or mutating production state) — call `clarify` once first if gates are ambiguous.\n' +
      '  3. Choose `mode: "watch"` vs `mode: "direct"`:\n' +
      '     - Prefer `mode: "watch"` (default) for condition/anomaly monitoring so unchanged rounds stay silent in the background without cluttering this chat. The sidecar Watcher has read-only local tools plus read-only MCP tools.\n' +
      '     - Use `mode: "direct"` for unconditional periodic check-ins/reports or when checking requires full conversation history or tools not annotated read-only.\n' +
      '  4. Keep `watchPrompt`/`prompt`/`stopCondition` in clean natural language (no internal protocol words like `noop`, `dispatch`, `[BRANCH: ...]`, or `chat_schedule action=stop`). Use `expiresAt` (ISO timestamp) or `expiresInHours` for bounded observation windows, and set `busyPolicy: "queue"` for high-priority anomaly alerts that should not be skipped when another turn is running.\n' +
      '- Use `stop` when objective facts/tool outputs confirm the stop condition is met, or when the user asks to stop.\n' +
      '- Use `pause`, `resume`, or `get` to manage or inspect the current conversation schedules.',
    parameters: ChatScheduleToolSchema,
    async execute(_toolCallId, rawParams) {
      const params = rawParams as ChatScheduleToolInput;
      const service = deps.getChatScheduleService();
      if (!service) {
        return textResult('Chat scheduling is not available in this runtime.', { ok: false });
      }
      const conversationId = deps.getCurrentConversationId()?.trim();
      if (!conversationId) {
        return textResult('No active conversation was found for chat scheduling.', { ok: false });
      }

      try {
        if (params.action === 'get') {
          const state = service.getState(conversationId, 10);
          const lines: string[] = [];
          if (state.schedules.length > 0) {
            lines.push(`Schedules (${state.schedules.length}):`);
            for (const sched of state.schedules) {
              lines.push(`- ${formatScheduleSummary(sched)}`);
              if (sched.watchPrompt) lines.push(`  Watch check: ${sched.watchPrompt}`);
              lines.push(`  Main chat prompt: ${sched.prompt}`);
              if (sched.watcherState) lines.push(`  Watcher cursor: ${sched.watcherState}`);
            }
          } else {
            lines.push('No active or recent watch/schedule in this conversation.');
          }
          if (state.drafts.length > 0) {
            lines.push(`Pending draft proposals (${state.drafts.length}):`);
            for (const draft of state.drafts) {
              lines.push(`- ${formatScheduleSummary(draft)}`);
            }
          }
          if (state.runs.length > 0) {
            lines.push(
              'Recent checks: ' + state.runs.slice(0, 8).map((r) =>
                `[${r.scheduleId}] #${r.roundNumber} ${r.status}${r.decision ? `:${r.decision}` : ''}${r.skipReason ? `(${r.skipReason})` : ''}`,
              ).join(', '),
            );
          }
          return textResult(lines.join('\n'), { ok: true, state });
        }

        if (params.action === 'propose' || params.action === 'create') {
          const isDirectCreate = params.action === 'create';
          const prompt = params.prompt?.trim();
          if (!prompt) {
            return textResult(`Missing required field \`prompt\` for ${params.action}.`, { ok: false });
          }
          const missingDetails = (params.missingDetails ?? [])
            .map((item) => item.trim())
            .filter(Boolean)
            .slice(0, 6);
          if (isDirectCreate && missingDetails.length > 0) {
            return textResult(
              'Cannot directly activate a schedule with unresolved `missingDetails`. Use `action: "propose"` instead so the user can review and confirm.',
              { ok: false },
            );
          }
          if (params.expiresAt?.trim() && params.expiresInHours !== undefined) {
            return textResult('Specify either `expiresAt` or `expiresInHours`, not both.', { ok: false });
          }
          const parsedExpiresAt = parseExpiresAtIso(params.expiresAt);
          if (!parsedExpiresAt.ok) {
            return textResult(parsedExpiresAt.error, { ok: false });
          }
          const mode: ChatScheduleMode = params.mode === 'direct' ? 'direct' : 'watch';
          let rule: ChatScheduleRule;
          if (params.cron?.trim()) {
            rule = {
              kind: 'cron',
              expr: params.cron.trim(),
              ...(params.timezone?.trim() ? { tz: params.timezone.trim() } : {}),
            };
          } else if (typeof params.intervalMinutes === 'number' && Number.isFinite(params.intervalMinutes)) {
            const everyMs = Math.round(params.intervalMinutes * 60_000);
            if (everyMs < MIN_CHAT_SCHEDULE_INTERVAL_MS) {
              return textResult('intervalMinutes must be at least 1 minute.', { ok: false });
            }
            rule = { kind: 'interval', everyMs };
          } else {
            return textResult(`Specify either \`intervalMinutes\` (e.g. 15) or \`cron\` for ${params.action}.`, { ok: false });
          }

          const scheduleInput = {
            mode,
            prompt,
            ...(mode === 'watch' && params.watchPrompt?.trim() ? { watchPrompt: params.watchPrompt.trim() } : {}),
            ...(mode === 'watch' && params.initialWatcherState?.trim()
              ? { initialWatcherState: params.initialWatcherState.trim() }
              : {}),
            ...(mode === 'watch' && params.watcherAgentId?.trim() ? { watcherAgentId: params.watcherAgentId.trim() } : {}),
            ...(mode === 'watch' && params.watcherModel?.trim() ? { watcherModel: params.watcherModel.trim() } : {}),
            schedule: rule,
            ...(params.stopCondition?.trim() ? { stopCondition: params.stopCondition.trim() } : {}),
            ...(params.busyPolicy ? { busyPolicy: params.busyPolicy } : {}),
            ...(params.maxRuns !== undefined ? { maxRuns: params.maxRuns } : {}),
            ...(parsedExpiresAt.expiresAtMs !== undefined
              ? { expiresAtMs: parsedExpiresAt.expiresAtMs }
              : params.expiresInHours !== undefined
                ? { expiresInHours: params.expiresInHours }
                : {}),
          };

          const created = isDirectCreate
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
              status: isDirectCreate ? 'active' : 'draft',
              prompt: created.prompt,
              ...(created.watchPrompt ? { watchPrompt: created.watchPrompt } : {}),
              ...(created.watcherAgentId ? { watcherAgentId: created.watcherAgentId } : {}),
              ...(created.watcherModel ? { watcherModel: created.watcherModel } : {}),
              schedule: created.schedule,
              ...(created.stopCondition ? { stopCondition: created.stopCondition } : {}),
              busyPolicy: created.busyPolicy,
              maxRuns: created.maxRuns ?? null,
              expiresInHours: parsedExpiresAt.expiresAtMs !== undefined
                ? undefined
                : params.expiresInHours === undefined
                  ? DEFAULT_CHAT_SCHEDULE_EXPIRES_HOURS
                  : params.expiresInHours,
              expiresAtMs: created.expiresAtMs ?? null,
              ...(missingDetails.length > 0 ? { missingDetails } : {}),
              ...(created.watcherState ? { hasBaseline: true } : {}),
            },
          };

          if (isDirectCreate) {
            const expiryNote = created.expiresAtMs
              ? `, auto-stops at ${new Date(created.expiresAtMs).toISOString()}`
              : '';
            return textResult(
              `Active ${created.mode === 'watch' ? 'sidecar watch' : 'scheduled task'} created (${created.id}, ${describeScheduleRule(created.schedule)}${expiryNote}).`,
              { ok: true, schedule: created, delivery },
            );
          }

          return textResult(
            missingDetails.length > 0
              ? `Draft ${created.mode === 'watch' ? 'sidecar watch' : 'scheduled follow-up'} prepared (${describeScheduleRule(created.schedule)}), with details to review in the form: ${missingDetails.join('; ')}. Ask the user to click Edit to complete or Enable from the card below.`
              : `Draft ${created.mode === 'watch' ? 'sidecar watch' : 'scheduled follow-up'} prepared (${describeScheduleRule(created.schedule)}). Ask the user to confirm and enable it from the card below.`,
            { ok: true, schedule: created, delivery },
          );
        }

        if (params.action === 'stop') {
          const reason = params.reason?.trim();
          if (!reason) {
            return textResult('Missing required field `reason` for stop.', { ok: false });
          }
          const stopped = service.stopByAgent(conversationId, {
            scheduleId: params.scheduleId?.trim() || undefined,
            reason,
            evidence: params.evidence?.trim(),
          });
          return textResult(
            `Scheduled follow-up stopped (${stopped.id}). Reason: ${stopped.stoppedReason}`,
            { ok: true, schedule: stopped },
          );
        }

        if (params.action === 'pause') {
          const state = service.getState(conversationId, 1);
          const requestedId = params.scheduleId?.trim();
          const target = requestedId
            ? state.schedules.find((s) => s.id === requestedId && s.status === 'active')
            : state.schedules.find((s) => s.status === 'active');
          if (!target) {
            return textResult('There is no active scheduled follow-up to pause in this conversation.', { ok: false });
          }
          const updated = service.update(conversationId, target.id, { status: 'paused' });
          return textResult(`Scheduled follow-up paused (${updated.id}).`, { ok: true, schedule: updated });
        }

        if (params.action === 'resume') {
          const state = service.getState(conversationId, 1);
          const requestedId = params.scheduleId?.trim();
          const canResume = (s: ChatSchedule) => s.status === 'paused' || s.status === 'completed' || s.status === 'expired';
          const target = requestedId
            ? state.schedules.find((s) => s.id === requestedId && canResume(s))
            : state.schedules.find(canResume);
          if (!target) {
            return textResult('There is no paused or stopped scheduled follow-up to resume in this conversation.', { ok: false });
          }
          const updated = service.update(conversationId, target.id, { status: 'active' });
          return textResult(
            `Scheduled follow-up resumed (${updated.id}, ${describeScheduleRule(updated.schedule)}).`,
            { ok: true, schedule: updated },
          );
        }

        return textResult(`Unsupported action: ${String(params.action)}`, { ok: false });
      } catch (err) {
        const message = err instanceof ChatScheduleError || err instanceof Error ? err.message : String(err);
        return textResult(`Chat schedule operation failed: ${message}`, { ok: false, error: message });
      }
    },
  };
}
