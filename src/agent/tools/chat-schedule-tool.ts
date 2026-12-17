import { Type } from '@sinclair/typebox';
import type { AgentTool } from '@earendil-works/pi-agent-core';
import {
  appendProductDeliveryText,
  DEFAULT_CHAT_SCHEDULE_EXPIRES_HOURS,
  DEFAULT_CHAT_SCHEDULE_MAX_RUNS,
  MIN_CHAT_SCHEDULE_INTERVAL_MS,
  PRODUCT_DELIVERY_VERSION,
  type ChatSchedule,
  type ChatScheduleMode,
  type ChatScheduleRule,
  type ProductDeliveryEnvelope,
} from '@xopcai/gateway-contract';

import {
  ChatScheduleError,
  describeScheduleRule,
  type ChatScheduleService,
} from '../../chat-schedules/index.js';

const ChatScheduleToolSchema = Type.Object({
  action: Type.Union([
    Type.Literal('propose'),
    Type.Literal('stop'),
    Type.Literal('pause'),
    Type.Literal('resume'),
    Type.Literal('get'),
  ], {
    description:
      'propose: create a draft sidecar watch / scheduled follow-up and show an inline confirmation card for the user to enable; ' +
      'stop: stop the active schedule in this conversation when its stop condition is objectively met or user asks to stop; ' +
      'pause/resume: pause or resume the current schedule; ' +
      'get: inspect the current conversation schedule and recent check/run status.',
  }),
  mode: Type.Optional(Type.Union([Type.Literal('watch'), Type.Literal('direct')], {
    description:
      'For propose: "watch" (default, recommended) runs an isolated sidecar Watcher that fetches data and only sends a message to this chat when actionable new changes occur; ' +
      '"direct" sends `prompt` directly into this chat on every tick.',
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
    description: 'For propose: natural-language condition describing when the watch/schedule should automatically stop (e.g. "Stop when PR #418 is merged or closed").',
  })),
  maxRuns: Type.Optional(Type.Union([Type.Integer({ minimum: 1, maximum: 1000 }), Type.Null()], {
    description: `For propose: optional safety cap on check/execution rounds (default ${DEFAULT_CHAT_SCHEDULE_MAX_RUNS}; null for unlimited).`,
  })),
  expiresInHours: Type.Optional(Type.Union([Type.Number({ minimum: 0.25, maximum: 720 }), Type.Null()], {
    description: `For propose: optional auto-expiration window in hours (default ${DEFAULT_CHAT_SCHEDULE_EXPIRES_HOURS}; null for no expiration).`,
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
  action: 'propose' | 'stop' | 'pause' | 'resume' | 'get';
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
  maxRuns?: number | null;
  expiresInHours?: number | null;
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
      'Manage a sidecar watch or recurring follow-up attached to the CURRENT conversation.\n' +
      '- Natural-language watch workflow (Probe -> Clarify -> Propose):\n' +
      '  1. First run a quick read-only probe (e.g. git/gh/workspace check) to resolve exact targets (PR number, repo, branch, current login, existing comment IDs) so you do not guess or ask avoidable questions.\n' +
      '  2. If critical targets are still missing OR high-risk actions (such as auto-merging a PR or deploying) have ambiguous gates ("if no issues"), call `clarify` once with concise choices (e.g. merge gate & cadence) before proposing.\n' +
      '  3. Call `propose` (default `mode: "watch"`) with concise, user-friendly `watchPrompt`, `prompt`, verifiable `stopCondition`, and `initialWatcherState` JSON baseline. Keep `watchPrompt`/`prompt`/`stopCondition` in clean natural language (no internal protocol words like `noop`, `dispatch`, `[BRANCH: ...]`, or `chat_schedule action=stop` — the runtime handles those automatically). This renders an inline confirmation card where the user can click Enable or open the prefilled form.\n' +
      '- Use `stop` when objective facts/tool outputs confirm the stop condition is met, or when the user asks to stop.\n' +
      '- Use `pause`, `resume`, or `get` to manage or inspect the current conversation watch/schedule.\n' +
      'If the main chat is busy when a tick arrives, that round is skipped automatically without losing pending changes.',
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

        if (params.action === 'propose') {
          const prompt = params.prompt?.trim();
          if (!prompt) {
            return textResult('Missing required field `prompt` for propose.', { ok: false });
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
            return textResult('Specify either `intervalMinutes` (e.g. 15) or `cron` for propose.', { ok: false });
          }

          const draft = service.proposeDraft(conversationId, {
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
            ...(params.maxRuns !== undefined ? { maxRuns: params.maxRuns } : {}),
            ...(params.expiresInHours !== undefined ? { expiresInHours: params.expiresInHours } : {}),
          });

          const missingDetails = (params.missingDetails ?? [])
            .map((item) => item.trim())
            .filter(Boolean)
            .slice(0, 6);

          const delivery: ProductDeliveryEnvelope = {
            version: PRODUCT_DELIVERY_VERSION,
            operation: 'created',
            presentation: {
              kind: 'chat_schedule_proposal',
              scheduleId: draft.id,
              conversationId,
              mode: draft.mode,
              prompt: draft.prompt,
              ...(draft.watchPrompt ? { watchPrompt: draft.watchPrompt } : {}),
              ...(draft.watcherAgentId ? { watcherAgentId: draft.watcherAgentId } : {}),
              ...(draft.watcherModel ? { watcherModel: draft.watcherModel } : {}),
              schedule: draft.schedule,
              ...(draft.stopCondition ? { stopCondition: draft.stopCondition } : {}),
              maxRuns: draft.maxRuns ?? null,
              expiresInHours: params.expiresInHours === undefined
                ? DEFAULT_CHAT_SCHEDULE_EXPIRES_HOURS
                : params.expiresInHours,
              ...(missingDetails.length > 0 ? { missingDetails } : {}),
              ...(draft.watcherState ? { hasBaseline: true } : {}),
            },
          };

          return textResult(
            missingDetails.length > 0
              ? `Draft ${draft.mode === 'watch' ? 'sidecar watch' : 'scheduled follow-up'} prepared (${describeScheduleRule(draft.schedule)}), with details to review in the form: ${missingDetails.join('; ')}. Ask the user to click Edit to complete or Enable from the card below.`
              : `Draft ${draft.mode === 'watch' ? 'sidecar watch' : 'scheduled follow-up'} prepared (${describeScheduleRule(draft.schedule)}). Ask the user to confirm and enable it from the card below.`,
            { ok: true, schedule: draft, delivery },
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
