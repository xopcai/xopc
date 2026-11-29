import type { AgentTool } from '@earendil-works/pi-agent-core';

import { getPersonalAgentByConversation } from '../../personal-agent/repository.js';
import { parseLocalCheckTime } from '../../personal-agent/proactivity/follow-up-request.js';
import {
  getAttention,
  getProactivitySettings,
  patchProactivitySettings,
  userText,
} from '../../personal-agent/proactivity/repository.js';
import { getMatter } from '../../proactive-hub/matters.js';
import { resolveUserContextSessionAccess } from '../../user-context/access-policy.js';
import {
  handleFollowAttention,
  handleListCommand,
  handleUnifiedStop,
  handleUpdateAttention,
} from './personal-attention/attention-handlers.js';
import {
  handleFollowMatter,
  handleStopMatterById,
  handleUnifiedCheck,
  handleUpdateMatter,
  isMatterPayloadInput,
} from './personal-attention/matter-handlers.js';
import {
  PERSONAL_ATTENTION_COMMANDS,
  PersonalAttentionSchema,
  type PersonalAttentionInput,
  type PersonalAttentionToolDeps,
} from './personal-attention/schema.js';
import { resolveCurrentUserTurnSource } from './personal-attention/target-resolver.js';

export { PERSONAL_ATTENTION_COMMANDS };

export function createPersonalAttentionTool(
  deps: PersonalAttentionToolDeps,
): AgentTool<typeof PersonalAttentionSchema, Record<string, unknown>> {
  return {
    name: 'personal_attention',
    label: 'Personal follow-up',
    description:
      'Create, inspect, check, update, or stop user Follow-Up Matters and conditional follow-ups using 6 orthogonal commands: follow (ongoing matter with title/goal/notifyWhen/urls/eventSources/searchQueries, one-shot pending-item reminder with oneShot=true, or timed topic check with subject/nextCheckLocal), check (investigate live progress now), update (add sources/notes, pause/resume, adjust preparation, or undo via versionId), stop (resolve or cancel an active matter/follow-up), list (inspect active matters/follow-ups or includeInterests=true), and settings (read/update proactivity mode).',
    parameters: PersonalAttentionSchema,
    async execute(_toolId, rawInput) {
      const input = rawInput as PersonalAttentionInput;
      const conversationId = deps.getConversationId();
      const personal = conversationId ? getPersonalAgentByConversation(conversationId) : null;
      const config = deps.getConfig();
      if (!personal || !conversationId || !config) throw new Error('Personal attention is unavailable');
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

      if (input.command === 'follow' && isMatterPayloadInput(input) && input.oneShot !== true && !input.waitId) {
        return handleFollowMatter({
          ownerId: personal.ownerId,
          conversationId,
          config,
          input,
          sourceText,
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
