import type { AgentTool } from '@earendil-works/pi-agent-core';

import { getAssistantByConversation } from '../../assistant/repository.js';
import {
  createRecurringTask,
  createTaskTrigger,
  endRecurringTask,
  getRecurringTask,
  listRecurringTasks,
  reopenRecurringTask,
  takeoverRecurringTask,
} from '../../proactive-hub/recurring-task-repository.js';
import { parseLocalCheckTime } from '../../proactive-hub/proactivity/follow-up-request.js';
import {
  getAttention,
  getProactivitySettings,
  patchProactivitySettings,
  userText,
} from '../../proactive-hub/proactivity/repository.js';
import { resolveUserContextSessionAccess } from '../../user-context/access-policy.js';
import {
  handleFollowAttention,
  handleListCommand,
  handleUnifiedCheck,
  handleUnifiedStop,
  handleUpdateAttention,
} from './follow-up/attention-handlers.js';
import {
  FOLLOW_UP_COMMANDS,
  FollowUpSchema,
  NEGATED_FOLLOW_UP_RE,
  type FollowUpInput,
  type FollowUpToolDeps,
} from './follow-up/schema.js';
import { resolveCurrentUserTurnSource } from './follow-up/target-resolver.js';

export { FOLLOW_UP_COMMANDS };

export function createFollowUpTool(
  deps: FollowUpToolDeps,
): AgentTool<typeof FollowUpSchema, Record<string, unknown>> {
  return {
    name: 'follow_up',
    label: 'Personal follow-up',
    description:
      'Manage persistent Tracked matters (`matter_create`, `matter_list`, `matter_end`, `matter_reopen`, `matter_takeover`), one-shot Task reminders (`follow` with `oneShot=true`), and Personal proactivity settings (`settings`). Use `matter_create` for multi-step matters that evolve over time with optional schedule or event triggers; use `chat_schedule` for lightweight in-chat polling; use `automation` only for fixed wall-clock recurring reminders explicitly requested by the user.',
    parameters: FollowUpSchema,
    async execute(_toolId, rawInput) {
      const input = rawInput as FollowUpInput;
      const conversationId = deps.getConversationId();
      const personal = conversationId ? getAssistantByConversation(conversationId) : null;
      const config = deps.getConfig();
      if (!personal || !conversationId || !config) throw new Error('Personal attention is unavailable');

      if (input.command === 'matter_list') {
        const status = input.matterStatus === 'ended' || input.matterStatus === 'resolved'
          ? 'ended'
          : input.matterStatus === 'all'
            ? 'all'
            : 'active';
        const items = listRecurringTasks(personal.ownerId, {
          includeUndelegated: false,
          status,
          limit: input.limit ?? 20,
        });
        return {
          content: [{ type: 'text' as const, text: JSON.stringify({ status, count: items.length, items }) }],
          details: { count: items.length },
        };
      }

      if (input.command === 'matter_create'
        || input.command === 'matter_end'
        || input.command === 'matter_reopen'
        || input.command === 'matter_takeover') {
        if (
          !resolveUserContextSessionAccess(config, conversationId).userModel
          || config.userContext.userModel.writePolicy === 'deny'
        ) {
          throw new Error('Personal attention is unavailable');
        }
        const source = resolveCurrentUserTurnSource(conversationId);
        if (!source || source.isSystemActiveTurn) {
          throw new Error('An explicit user turn is required to mutate Tracked matters');
        }
        // Privileged user-only operations cannot run on a stale historical user message after a system/assistant turn.
        if (
          (input.command === 'matter_takeover' || input.command === 'matter_reopen')
          && source.isFallback
          && !source.isLatestTurnUser
        ) {
          throw new Error('A live user turn is required to reopen or take over an Tracked matter');
        }
        const sourceText = userText(JSON.parse(source.payloadJson));

        if (input.command === 'matter_create') {
          if (NEGATED_FOLLOW_UP_RE.test(sourceText.trim())) {
            throw new Error('User message explicitly asked not to track or follow up');
          }
          const title = (input.title || input.subject || '').trim();
          if (!title) throw new Error('title is required for matter_create');
          const matter = createRecurringTask({
            ownerId: personal.ownerId,
            title,
            objective: input.goal?.trim() || input.summary?.trim() || title,
            summary: input.summary?.trim() || input.goal?.trim() || title,
            projectId: input.projectId,
            originConversationId: conversationId,
            delegated: true,
          });
          const createdTriggers = [];
          if (input.checkIntervalMinutes) {
            createdTriggers.push(createTaskTrigger({
              taskId: matter.taskId,
              kind: 'schedule',
              repeat: true,
              schedule: { kind: 'interval', everyMs: input.checkIntervalMinutes * 60_000 },
              watcherPrompt: input.notifyWhen?.trim(),
            }));
          }
          if (input.eventCondition?.trim()) {
            const sources = input.eventSources?.length
              ? input.eventSources.map(s => `*${s.source}*`)
              : ['*'];
            createdTriggers.push(createTaskTrigger({
              taskId: matter.taskId,
              kind: 'event',
              repeat: true,
              conditionText: input.eventCondition.trim(),
              sources,
            }));
          }
          deps.onFollowUpUpdated?.({ followUpId: matter.taskId, taskId: matter.taskId, conversationId });
          return {
            content: [{ type: 'text' as const, text: JSON.stringify({ matter, triggers: createdTriggers }) }],
            details: { taskId: matter.taskId, triggerCount: createdTriggers.length },
          };
        }

        const taskId = input.taskId || input.id;
        if (!taskId) throw new Error('taskId is required');
        const existing = getRecurringTask(taskId);
        if (!existing || existing.ownerId !== personal.ownerId) {
          throw new Error('Tracked matter not found');
        }
        // Audience isolation: `matter_end` and `matter_reopen` never expose or mutate undelegated items.
        if ((input.command === 'matter_end' || input.command === 'matter_reopen') && !existing.delegated) {
          throw new Error('Tracked matter not found');
        }
        const expectedVersion = input.expectedVersion ?? existing.version;

        if (input.command === 'matter_end') {
          const res = endRecurringTask({
            taskId,
            ownerId: personal.ownerId,
            reason: input.endedReason ?? 'user_stopped',
            expectedVersion,
          });
          if (!res.ok) throw new Error(`Could not end tracked matter: ${res.reason}`);
          deps.onFollowUpUpdated?.({ followUpId: taskId, taskId, conversationId });
          return { content: [{ type: 'text' as const, text: JSON.stringify(res.matter) }], details: { taskId } };
        }

        if (input.command === 'matter_reopen') {
          if (NEGATED_FOLLOW_UP_RE.test(sourceText.trim())) {
            throw new Error('User message explicitly asked not to reopen or follow up');
          }
          const res = reopenRecurringTask({ taskId, ownerId: personal.ownerId, expectedVersion, actorKind: 'user' });
          if (!res.ok) throw new Error(`Could not reopen tracked matter: ${res.reason}`);
          deps.onFollowUpUpdated?.({ followUpId: taskId, taskId, conversationId });
          return { content: [{ type: 'text' as const, text: JSON.stringify(res.matter) }], details: { taskId } };
        }

        if (NEGATED_FOLLOW_UP_RE.test(sourceText.trim())) {
          throw new Error('User message explicitly asked not to take over or follow up');
        }
        const res = takeoverRecurringTask({ taskId, ownerId: personal.ownerId, expectedVersion, actorKind: 'user' });
        if (!res.ok) throw new Error(`Could not take over tracked matter: ${res.reason}`);
        deps.onFollowUpUpdated?.({ followUpId: taskId, taskId, conversationId });
        return { content: [{ type: 'text' as const, text: JSON.stringify(res.matter) }], details: { taskId } };
      }

      if (input.command === 'follow' && input.oneShot !== true && !input.waitId) {
        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify({
              saved: false,
              redirected: true,
              useTool: 'chat_schedule',
              suggestedTrackedCommand: 'matter_create',
              message:
                'Legacy follow-up creation is retired. Use `follow_up(command="matter_create")` for persistent Tracked matters with schedule/event triggers, `chat_schedule` (default mode="watch") for in-chat watches, or `automation` for fixed recurring schedules.',
            }),
          }],
          details: { redirected: true, useTool: 'chat_schedule', suggestedTrackedCommand: 'matter_create' },
        };
      }
      if (
        (input.command === 'follow' || input.command === 'update') &&
        (!resolveUserContextSessionAccess(config, conversationId).userModel ||
          config.userContext.userModel.writePolicy === 'deny')
      ) {
        throw new Error('Personal attention is unavailable');
      }
      if (input.command === 'settings' && !input.mode) {
        return { content: [{ type: 'text', text: JSON.stringify(getProactivitySettings(personal.ownerId)) }], details: {} };
      }
      if (input.command === 'list') {
        return handleListCommand({ ownerId: personal.ownerId, conversationId, config, input, deps });
      }

      const source = resolveCurrentUserTurnSource(conversationId);
      if (!source) throw new Error('An explicit user source is required');
      const sourceText = userText(JSON.parse(source.payloadJson));
      const settings = getProactivitySettings(personal.ownerId);
      const nextCheckAt = input.nextCheckLocal
        ? parseLocalCheckTime(input.nextCheckLocal, settings.timezone)
        : input.nextCheckAt;

      if (input.command === 'settings') {
        const patterns = {
          off: /关闭.*主动|不要.*主动|别.*主动|停.*主动|disable|turn off|no.*proactive/iu,
          follow_up: /(?:仅|只|少|only|less).*(?:跟进|提醒|联系|follow|remind|contact)/iu,
          balanced: /(?:开启|恢复|允许|可以|更).*(?:主动|联系)|enable.*proactive|more proactive/iu,
        };
        if (!input.mode || !patterns[input.mode].test(sourceText)) {
          throw new Error('An explicit mode instruction is required');
        }
        const updatedSettings = patchProactivitySettings(personal.ownerId, {
          ...getProactivitySettings(personal.ownerId),
          mode: input.mode,
        });
        return { content: [{ type: 'text', text: JSON.stringify(updatedSettings) }], details: {} };
      }

      if (input.command === 'follow') {
        return handleFollowAttention({
          ownerId: personal.ownerId,
          conversationId,
          config,
          input,
          source,
          sourceText,
          nextCheckAt,
          timezone: settings.timezone,
          deps,
        });
      }

      const targetAttentionThread = input.id ? getAttention(input.id, personal.ownerId) : undefined;

      if (input.command === 'check') {
        return handleUnifiedCheck({
          ownerId: personal.ownerId,
          conversationId,
          input,
          sourceText,
          deps,
        });
      }

      if (input.command === 'stop') {
        return handleUnifiedStop({
          ownerId: personal.ownerId,
          conversationId,
          input,
          source,
          sourceText,
          timezone: settings.timezone,
          targetAttentionThread,
          deps,
        });
      }

      return handleUpdateAttention({
        ownerId: personal.ownerId,
        conversationId,
        input,
        source,
        sourceText,
        nextCheckAt,
        timezone: settings.timezone,
        targetAttentionThread,
        deps,
      });
    },
  };
}
