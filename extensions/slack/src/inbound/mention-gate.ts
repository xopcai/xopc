import type { SlackChannelRule } from '../schema/config-schema.js';
import type { ResolvedSlackAccount } from '../state/accounts.js';
import type { SlackRuntimeCaches } from '../state/caches.js';

const USER_MENTION_RE = /<@([UW][A-Z0-9]+)(?:\|[^>]+)?>/g;
const SUBTEAM_MENTION_RE = /<!subteam\^([A-Z0-9]+)(?:\|[^>]+)?>/g;

export interface MentionGateInput {
  account: ResolvedSlackAccount;
  channelRule?: SlackChannelRule;
  channelType: 'im' | 'mpim' | 'channel' | 'group';
  channelId: string;
  teamId?: string;
  eventType: 'message' | 'app_mention';
  text: string;
  threadTs?: string;
  parentUserId?: string;
  botUserId: string;
  isBotSender: boolean;
  botSubteamIds?: ReadonlySet<string>;
  caches: SlackRuntimeCaches;
}

export interface MentionGateResult {
  admitted: boolean;
  wasExplicitMention: boolean;
  wasImplicitMention: boolean;
  reason?: string;
  cleanedText: string;
}

export function stripSlackBotMention(text: string, botUserId: string): string {
  const escaped = botUserId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text.replace(new RegExp(`<@${escaped}(?:\\|[^>]+)?>`, 'g'), '').trim();
}

export function matchesMentionPatterns(text: string, patterns: readonly string[]): boolean {
  if (!text || patterns.length === 0) return false;
  for (const raw of patterns) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    try {
      const re = new RegExp(trimmed, 'i');
      if (re.test(text)) return true;
    } catch {
      if (text.toLowerCase().includes(trimmed.toLowerCase())) return true;
    }
  }
  return false;
}

function hasOtherUserOrSubteamMention(
  text: string,
  botUserId: string,
  botSubteamIds?: ReadonlySet<string>,
): boolean {
  for (const match of text.matchAll(USER_MENTION_RE)) {
    const id = match[1]?.toUpperCase();
    if (id && id !== botUserId.toUpperCase()) return true;
  }
  for (const match of text.matchAll(SUBTEAM_MENTION_RE)) {
    const subteamId = match[1]?.toUpperCase();
    if (subteamId && !botSubteamIds?.has(subteamId)) return true;
  }
  return false;
}

function hasBotSubteamMention(text: string, botSubteamIds?: ReadonlySet<string>): boolean {
  if (!botSubteamIds || botSubteamIds.size === 0) return false;
  for (const match of text.matchAll(SUBTEAM_MENTION_RE)) {
    const id = match[1]?.toUpperCase();
    if (id && botSubteamIds.has(id)) return true;
  }
  return false;
}

export function evaluateSlackMentionGate(input: MentionGateInput): MentionGateResult {
  const {
    account,
    channelRule,
    channelType,
    channelId,
    teamId,
    eventType,
    text,
    threadTs,
    parentUserId,
    botUserId,
    isBotSender,
    botSubteamIds,
    caches,
  } = input;

  const cleanedText = stripSlackBotMention(text, botUserId);

  // DMs and MPIMs never require a mention
  if (channelType === 'im' || channelType === 'mpim') {
    return {
      admitted: true,
      wasExplicitMention: false,
      wasImplicitMention: false,
      cleanedText: cleanedText || text.trim(),
    };
  }

  const explicitBotMention =
    new RegExp(`<@${botUserId}(?:\\|[^>]+)?>`, 'i').test(text) ||
    hasBotSubteamMention(text, botSubteamIds);
  const patternMatch = matchesMentionPatterns(text, account.mentionPatterns);
  const wasExplicitMention = explicitBotMention || patternMatch;

  // `app_mention` event must still contain an actual mention of our bot (guards against spoofed/empty payloads)
  if (eventType === 'app_mention' && !explicitBotMention && !patternMatch) {
    return {
      admitted: false,
      wasExplicitMention: false,
      wasImplicitMention: false,
      reason: 'app_mention-without-bot-token',
      cleanedText,
    };
  }

  // Optional filter: ignore messages that explicitly @ someone else without mentioning us
  const ignoreOtherMentions = channelRule?.ignoreOtherMentions ?? account.ignoreOtherMentions;
  if (ignoreOtherMentions && !wasExplicitMention && hasOtherUserOrSubteamMention(text, botUserId, botSubteamIds)) {
    return {
      admitted: false,
      wasExplicitMention: false,
      wasImplicitMention: false,
      reason: 'ignored-other-mention',
      cleanedText,
    };
  }

  // Bot-authored messages with `allowBots: 'mentions'` always require an explicit mention
  const effectiveAllowBots = channelRule?.allowBots ?? account.allowBots;
  if (isBotSender && effectiveAllowBots === 'mentions' && !wasExplicitMention) {
    return {
      admitted: false,
      wasExplicitMention: false,
      wasImplicitMention: false,
      reason: 'bot-requires-mention',
      cleanedText,
    };
  }

  // Determine whether mention is required in this channel/thread
  const baseRequireMention = channelRule?.requireMention ?? account.requireMention;
  const threadKey = threadTs ? `${account.accountId}:${teamId ?? '_'}:${channelId}:${threadTs}` : undefined;
  const isBotAuthoredThread =
    Boolean(threadKey && caches.isBotAuthoredThread(threadKey)) ||
    Boolean(threadTs && parentUserId && parentUserId.toUpperCase() === botUserId.toUpperCase());

  const requireMentionInBotThreads =
    channelRule?.requireMentionInBotThreads !== undefined
      ? channelRule.requireMentionInBotThreads
      : account.requireMentionInBotThreads;

  if (isBotAuthoredThread && requireMentionInBotThreads !== undefined) {
    if (!requireMentionInBotThreads) {
      return {
        admitted: true,
        wasExplicitMention,
        wasImplicitMention: !wasExplicitMention,
        cleanedText,
      };
    }
    if (!wasExplicitMention) {
      return {
        admitted: false,
        wasExplicitMention: false,
        wasImplicitMention: false,
        reason: 'mention-required-in-bot-thread',
        cleanedText,
      };
    }
  }

  if (!baseRequireMention) {
    return {
      admitted: true,
      wasExplicitMention,
      wasImplicitMention: false,
      cleanedText,
    };
  }

  if (wasExplicitMention) {
    return {
      admitted: true,
      wasExplicitMention: true,
      wasImplicitMention: false,
      cleanedText,
    };
  }

  // Implicit mention checks for natural thread follow-ups
  const replyToBot =
    account.implicitMentions.replyToBot &&
    Boolean(threadTs && parentUserId && parentUserId.toUpperCase() === botUserId.toUpperCase());
  const threadParticipated =
    account.implicitMentions.threadParticipation &&
    Boolean(threadKey && caches.hasThreadParticipated(threadKey));

  if (replyToBot || threadParticipated) {
    return {
      admitted: true,
      wasExplicitMention: false,
      wasImplicitMention: true,
      cleanedText,
    };
  }

  return {
    admitted: false,
    wasExplicitMention: false,
    wasImplicitMention: false,
    reason: 'mention-required',
    cleanedText,
  };
}
