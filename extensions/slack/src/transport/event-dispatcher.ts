import type { Config } from '@xopcai/xopc/config/schema.js';
import type { ChannelPluginInitOptions } from '@xopcai/xopc/channels/plugin-types.js';
import type { MessageBus } from '@xopcai/xopc/infra/bus/index.js';
import { createLogger } from '@xopcai/xopc/utils/logger.js';

import { resolveSlackAccount, resolveSlackWriteToken } from '../state/accounts.js';
import type { SlackRuntimeCaches } from '../state/caches.js';
import type { SlackAuthIdentity } from './client.js';
import { handleSlackAssistantEvent, type SlackAssistantEventCallbacks } from '../inbound/assistant-view.js';
import { handleSlackAppHomeOpened, handleSlackInteractivePayload } from '../inbound/interactivity.js';
import { handleSlackSlashCommand } from '../inbound/slash-commands.js';
import { evaluateSlackInboundAccess } from '../inbound/access-control.js';
import { handleSlackSystemEvent } from '../inbound/system-events.js';
import { noteSlackConversationMessage } from '../streaming/draft-stream.js';
import type { SlackInboundEventInput } from '../inbound/message-pipeline.js';

const log = createLogger('SlackEventDispatcher');

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function asString(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

export interface SlackEventDispatcherDeps {
  getConfig: () => Config;
  bus: MessageBus;
  host: NonNullable<ChannelPluginInitOptions['host']>;
  caches: SlackRuntimeCaches;
  processMessageEvent: (input: SlackInboundEventInput) => Promise<void>;
  assistantCallbacks?: SlackAssistantEventCallbacks;
  onStopChannelThread?: (channelId: string, threadTs?: string) => void;
  onObserveHumanParticipant?: (params: {
    accountId: string;
    userId: string;
    teamId?: string;
    channelId: string;
    threadTs?: string;
  }) => void;
}

/**
 * Verify `event_callback` envelope ownership (matching appId, teamId for workspace installs,
 * and authorized bot/user installation).
 */
export function verifySlackEventCallbackEnvelope(params: {
  payload: Record<string, unknown>;
  identity: SlackAuthIdentity;
  expectedAppId?: string;
  postAs: 'bot' | 'user';
}): { ok: boolean; teamId?: string; eventId?: string; appId?: string } {
  const { payload, identity, expectedAppId, postAs } = params;
  if (payload.type !== 'event_callback') return { ok: false };

  const apiAppId = asString(payload.api_app_id);
  if (expectedAppId && apiAppId !== expectedAppId) return { ok: false };

  const teamId = asString(payload.team_id) || identity.teamId;
  if (!identity.isEnterpriseInstall && teamId !== identity.teamId) {
    return { ok: false };
  }

  // Validate authorizations list when Slack provides it
  if (Array.isArray(payload.authorizations)) {
    const authorized = payload.authorizations.some((entry) => {
      const auth = asRecord(entry);
      const authUser = asString(auth.user_id);
      const authTeam = asString(auth.team_id);
      if (postAs === 'user') {
        return authUser === identity.userId && (identity.isEnterpriseInstall || authTeam === identity.teamId);
      }
      return (
        auth.is_bot === true &&
        authUser === identity.userId &&
        (identity.isEnterpriseInstall || authTeam === identity.teamId)
      );
    });
    if (!authorized) return { ok: false };
  } else {
    return { ok: false };
  }

  return {
    ok: true,
    teamId,
    eventId: asString(payload.event_id) || undefined,
    appId: apiAppId || expectedAppId,
  };
}

export function createSlackEventDispatcher(deps: SlackEventDispatcherDeps) {
  async function dispatch(params: {
    accountId: string;
    kind: 'events_api' | 'interactive' | 'slash_commands';
    payload: Record<string, unknown>;
    identity: SlackAuthIdentity;
    appId?: string;
  }): Promise<void> {
    const { accountId, kind, payload, identity, appId } = params;
    const account = resolveSlackAccount(deps.getConfig(), accountId);
    const writeToken = resolveSlackWriteToken(account) ?? '';

    if (kind === 'slash_commands') {
      await handleSlackSlashCommand({
        payload,
        accountId,
        identity,
        getConfig: deps.getConfig,
        bus: deps.bus,
        host: deps.host,
        caches: deps.caches,
        onStopChannelThread: deps.onStopChannelThread,
      });
      return;
    }

    if (kind === 'interactive') {
      await handleSlackInteractivePayload({
        payload,
        accountId,
        identity,
        getConfig: deps.getConfig,
        bus: deps.bus,
        host: deps.host,
      });
      return;
    }

    // kind === 'events_api'
    const verified = verifySlackEventCallbackEnvelope({
      payload,
      identity,
      expectedAppId: appId,
      postAs: account.postAs,
    });
    if (!verified.ok) return;

    // Event-ID level dedupe
    if (verified.eventId) {
      const evKey = `ev:${accountId}:${verified.eventId}`;
      if (deps.caches.seenEvents.has(evKey)) return;
      deps.caches.seenEvents.set(evKey, Date.now());
    }

    const event = asRecord(payload.event);
    const eventType = asString(event.type);

    // 1. App Home opened
    if (eventType === 'app_home_opened') {
      await handleSlackAppHomeOpened({
        event,
        accountId,
        identity,
        appId: verified.appId,
        getConfig: deps.getConfig,
        caches: deps.caches,
      });
      return;
    }

    // 2. Agent View / Assistant View lifecycle events (including native Stop button)
    const handledAssistant = await handleSlackAssistantEvent({
      event,
      account,
      token: writeToken,
      teamId: verified.teamId,
      appId: verified.appId,
      caches: deps.caches,
      callbacks: deps.assistantCallbacks,
    });
    if (handledAssistant) return;

    // 3. System events (message_changed, message_deleted, reactions, pins, membership, channel renames)
    const handledSystem = await handleSlackSystemEvent({
      event,
      account,
      token: writeToken,
      botUserId: identity.userId,
      teamId: verified.teamId,
      caches: deps.caches,
    });
    if (handledSystem) return;

    // 4. Conversational message / app_mention
    if (eventType === 'message' || eventType === 'app_mention') {
      const channelId = asString(event.channel);
      const threadTs = asString(event.thread_ts) || undefined;
      const senderId = asString(event.user);
      if (channelId && senderId && senderId !== identity.userId) {
        // Notify any active draft stream that a human replied in this conversation
        noteSlackConversationMessage(`${accountId}:${verified.teamId ?? '_'}:${channelId}:${threadTs ?? 'root'}`);
        deps.onObserveHumanParticipant?.({
          accountId,
          userId: senderId,
          teamId: verified.teamId,
          channelId,
          threadTs,
        });
      }

      await deps.processMessageEvent({
        accountId,
        event,
        identity,
        appId: verified.appId,
        teamId: verified.teamId,
        eventId: verified.eventId,
      });
      return;
    }

    log.debug({ accountId, eventType }, `Unhandled Slack event type: ${eventType}`);
  }

  function admitPrivate(params: Parameters<typeof dispatch>[0]): boolean {
    if (!deps.host.acceptPrivateSlackMessage || params.kind !== 'events_api') return false;
    const cfg = deps.getConfig(),
      account = resolveSlackAccount(cfg, params.accountId);
    const verified = verifySlackEventCallbackEnvelope({
      payload: params.payload,
      identity: params.identity,
      expectedAppId: params.appId,
      postAs: account.postAs,
    });
    const e = asRecord(params.payload.event);
    if (!verified.ok || !verified.teamId || account.postAs !== 'bot' || e.type !== 'message') return false;
    const prev = asRecord(e.previous_message);
    const action = e.subtype === 'message_changed' ? 'edited' : e.subtype === 'message_deleted' ? 'deleted' : 'created';
    if (action === 'created' && e.subtype && e.subtype !== 'thread_broadcast') return false;
    const msg = action === 'edited' ? asRecord(e.message) : action === 'deleted' ? prev : e;
    const channel = asString(e.channel),
      user = asString(msg.user),
      ts = asString(msg.ts) || asString(e.deleted_ts);
    const version = asString(asRecord(msg.edited).ts);
    const revision = action === 'deleted' ? asString(e.event_ts) : version || asString(e.event_ts) || ts;
    if (!channel || !ts || !revision || !user || msg.bot_id || msg.bot_profile || user === params.identity.userId)
      return false;
    const channelType =
      e.channel_type === 'im'
        ? 'im'
        : e.channel_type === 'mpim'
          ? 'mpim'
          : e.channel_type === 'group' || channel.startsWith('G')
            ? 'group'
            : 'channel';
    const access = evaluateSlackInboundAccess({
      cfg,
      account,
      channelId: channel,
      channelType,
      senderId: user,
      teamId: verified.teamId,
      isEnterpriseInstall: params.identity.isEnterpriseInstall,
      isBotSender: false,
      threadTs: asString(msg.thread_ts) || undefined,
      caches: deps.caches,
    });
    if (!access.allowed) return false;
    return deps.host.acceptPrivateSlackMessage({
      account: params.accountId,
      team: verified.teamId,
      channel,
      user,
      bot: params.identity.userId,
      ts,
      version: revision,
      action,
      text: action === 'deleted' ? '' : asString(msg.text),
      previous: asString(prev.text),
    });
  }
  return { dispatch, admitPrivate };
}
