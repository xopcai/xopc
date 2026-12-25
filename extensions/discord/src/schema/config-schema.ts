import { z } from 'zod';

const DmPolicySchema = z.enum(['pairing', 'allowlist', 'open', 'disabled']);
const GroupPolicySchema = z.enum(['open', 'allowlist', 'disabled']);
const ReplyToModeSchema = z.enum(['off', 'first', 'all']);
const AllowBotsSchema = z.union([z.boolean(), z.literal('mentions')]);
const StreamModeSchema = z.enum(['partial', 'block', 'off']);

export const DiscordChannelRuleSchema = z
  .object({
    enabled: z.boolean().optional(),
    requireMention: z.boolean().optional(),
    ignoreOtherMentions: z.boolean().optional(),
    replyToMode: ReplyToModeSchema.optional(),
    users: z.array(z.string()).optional(),
    allowBots: AllowBotsSchema.optional(),
    systemPrompt: z.string().optional(),
    skills: z.array(z.string()).optional(),
    ambient: z.boolean().optional(),
  })
  .passthrough();

export const DiscordGuildRuleSchema = z
  .object({
    enabled: z.boolean().optional(),
    requireMention: z.boolean().optional(),
    users: z.array(z.string()).optional(),
    channels: z.record(z.string(), DiscordChannelRuleSchema).optional(),
  })
  .passthrough();

export const DiscordActionsSchema = z
  .object({
    messages: z.boolean().optional(),
    reactions: z.boolean().optional(),
    pins: z.boolean().optional(),
    threads: z.boolean().optional(),
    polls: z.boolean().optional(),
    memberInfo: z.boolean().optional(),
    channelInfo: z.boolean().optional(),
    guildInfo: z.boolean().optional(),
    files: z.boolean().optional(),
  })
  .passthrough();

export const DiscordExecApprovalsSchema = z
  .object({
    enabled: z.union([z.boolean(), z.literal('auto')]).optional(),
    approvers: z.array(z.string()).optional(),
    target: z.enum(['dm', 'channel', 'both']).optional(),
    timeoutMs: z.number().int().min(5_000).max(600_000).optional(),
  })
  .passthrough();

export const DiscordAccountFieldsSchema = z.object({
  enabled: z.boolean().optional(),
  botToken: z.string().optional(),
  credentialIdentity: z.string().optional(),
  intents: z.number().int().positive().optional(),
  messageContentIntent: z.boolean().optional(),
  reactionsIntent: z.boolean().optional(),

  dmPolicy: DmPolicySchema.optional(),
  allowFrom: z.array(z.string()).optional(),
  dm: z
    .object({
      enabled: z.boolean().optional(),
      groupEnabled: z.boolean().optional(),
    })
    .passthrough()
    .optional(),

  groupPolicy: GroupPolicySchema.optional(),
  groupAllowFrom: z.array(z.string()).optional(),
  guilds: z.record(z.string(), DiscordGuildRuleSchema).optional(),
  channels: z.record(z.string(), DiscordChannelRuleSchema).optional(),

  requireMention: z.boolean().optional(),
  ignoreOtherMentions: z.boolean().optional(),
  allowBots: AllowBotsSchema.optional(),
  mentionPatterns: z.array(z.string()).optional(),
  implicitMentions: z
    .object({
      replyToBot: z.boolean().optional(),
      threadParticipation: z.boolean().optional(),
    })
    .passthrough()
    .optional(),
  botLoopProtection: z
    .object({
      enabled: z.boolean().optional(),
      maxTurns: z.number().int().min(1).max(100).optional(),
      windowMs: z.number().int().min(1000).max(3_600_000).optional(),
    })
    .passthrough()
    .optional(),

  replyToMode: ReplyToModeSchema.optional(),
  historyLimit: z.number().int().min(0).max(100).optional(),
  debounceMs: z.number().int().min(0).max(5000).optional(),
  textChunkLimit: z.number().int().min(500).max(2000).optional(),
  mediaMaxMb: z.number().min(1).max(50).optional(),

  streaming: z
    .union([
      z.boolean(),
      z
        .object({
          mode: StreamModeSchema.optional(),
          throttleMs: z.number().int().min(400).max(5000).optional(),
        })
        .passthrough(),
    ])
    .optional(),
  ackReaction: z.string().optional(),
  typingIndicator: z.boolean().optional(),

  execApprovals: DiscordExecApprovalsSchema.optional(),
  actions: DiscordActionsSchema.optional(),
  events: z
    .object({
      systemEvents: z.boolean().optional(),
      ambientChannels: z.array(z.string()).optional(),
    })
    .passthrough()
    .optional(),
});

export const DiscordAccountConfigSchema = DiscordAccountFieldsSchema.passthrough();

export const DiscordConfigSchema = DiscordAccountFieldsSchema.extend({
  accounts: z.record(z.string(), DiscordAccountConfigSchema).optional(),
}).passthrough();

export type DiscordChannelRule = z.infer<typeof DiscordChannelRuleSchema>;
export type DiscordGuildRule = z.infer<typeof DiscordGuildRuleSchema>;
export type DiscordActionsConfig = z.infer<typeof DiscordActionsSchema>;
export type DiscordAccountConfig = z.infer<typeof DiscordAccountConfigSchema>;
export type DiscordConfig = z.infer<typeof DiscordConfigSchema>;
