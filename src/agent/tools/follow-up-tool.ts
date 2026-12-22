import type { AgentTool } from '@earendil-works/pi-agent-core';

import { getAssistantByConversation } from '../../assistant/repository.js';
import { parseLocalCheckTime } from '../../proactive-hub/proactivity/follow-up-request.js';
import {
  getAttention,
  getProactivitySettings,
  patchProactivitySettings,
  userText,
} from '../../proactive-hub/proactivity/repository.js';
import { getMatter } from '../../proactive-hub/matters.js';
import { resolveUserContextSessionAccess } from '../../user-context/access-policy.js';
import {
  handleFollowAttention,
  handleListCommand,
  handleUnifiedStop,
  handleUpdateAttention,
} from './follow-up/attention-handlers.js';
import {
  handleStopMatterById,
  handleUnifiedCheck,
  handleUpdateMatter,
} from './follow-up/matter-handlers.js';
import {
  FOLLOW_UP_COMMANDS,
  FollowUpSchema,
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
      'Manage Personal proactivity settings (`settings`) and inspect or stop legacy follow-ups (`list`, `stop`). For all NEW watches, ongoing monitoring, conditional reminders, or scheduled tasks, use `chat_schedule` (in-chat Watch) or `automation` (standalone schedule) instead.',
    parameters: FollowUpSchema,
    async execute(_toolId, rawInput) {
      const input = rawInput as FollowUpInput;
      const conversationId = deps.getConversationId();
      const personal = conversationId ? getAssistantByConversation(conversationId) : null;
      const config = deps.getConfig();
      if (!personal || !conversationId || !config) throw new Error('Personal attention is unavailable');
      if (input.command === 'follow' && input.oneShot !== true && !input.waitId) {
        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify({
              saved: false,
              redirected: true,
              useTool: 'chat_schedule',
              message:
                'Legacy follow-up creation is retired. Use `chat_schedule` (default mode="watch") for ongoing monitoring, change tracking, or in-chat reminders, or `automation` for standalone recurring/wall-clock schedules.',
            }),
          }],
          details: { redirected: true, useTool: 'chat_schedule' },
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
      if (input.command === 'update' && !targetAttentionThread && !input.feedback && !input.versionId) {
        return handleUpdateMatter({
          ownerId: personal.ownerId,
          config,
          input,
          sourceText,
          timezone: settings.timezone,
          deps,
        });
      }

      if (input.command === 'check') {
        return handleUnifiedCheck({
          ownerId: personal.ownerId,
          conversationId,
          input,
          sourceText,
          deps,
        });
      }

      if (input.command === 'stop' && input.id && Boolean(getMatter(personal.ownerId, input.id))) {
        return handleStopMatterById({
          ownerId: personal.ownerId,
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
