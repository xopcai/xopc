import { z } from 'zod';

const DmPolicySchema = z.enum(['pairing', 'allowlist', 'open', 'disabled']);
const GroupPolicySchema = z.enum(['open', 'allowlist', 'disabled']);
const ReplyToModeSchema = z.enum(['off', 'first', 'all']);
const TransportModeSchema = z.enum(['socket', 'http']);
const PostAsSchema = z.enum(['bot', 'user']);
const AllowBotsSchema = z.union([z.boolean(), z.literal('mentions')]);
const StreamModeSchema = z.enum(['progress', 'partial', 'block', 'off']);
const ChunkModeSchema = z.enum(['length', 'newline']);

export const SlackBotLoopProtectionSchema = z
  .object({
    enabled: z.boolean().optional(),
    maxTurns: z.number().int().min(1).max(100).optional(),
    windowMs: z.number().int().min(1000).max(3_600_000).optional(),
  })
  .strict();

export const SlackPresenceConfigSchema = z
  .object({
    mode: z.enum(['off', 'auto', 'on']).optional(),
    prompt: z.string().max(20_000).optional(),
  })
  .strict();

export const SlackChannelRuleSchema = z
  .object({
    enabled: z.boolean().optional(),
    requireMention: z.boolean().optional(),
    requireMentionInBotThreads: z.boolean().optional(),
    ignoreOtherMentions: z.boolean().optional(),
    replyToMode: ReplyToModeSchema.optional(),
    users: z.array(z.string()).optional(),
    allowBots: AllowBotsSchema.optional(),
    systemPrompt: z.string().optional(),
    skills: z.array(z.string()).optional(),
    ambient: z.boolean().optional(),
    botLoopProtection: SlackBotLoopProtectionSchema.optional(),
    presenceEvents: SlackPresenceConfigSchema.optional(),
  })
  .passthrough();

export const SlackStreamingProgressSchema = z
  .object({
    nativeTaskCards: z.boolean().optional(),
    style: z.enum(['card', 'compact']).optional(),
    toolProgress: z.boolean().optional(),
    reasoning: z.boolean().optional(),
    commentary: z.boolean().optional(),
    label: z.union([z.string(), z.literal(false)]).optional(),
    maxLines: z.number().int().min(2).max(50).optional(),
  })
  .passthrough();

export const SlackStreamingSchema = z
  .object({
    mode: StreamModeSchema.optional(),
    nativeTransport: z.boolean().optional(),
    chunkMode: ChunkModeSchema.optional(),
    throttleMs: z.number().int().min(250).max(5000).optional(),
    progress: SlackStreamingProgressSchema.optional(),
  })
  .passthrough();

export const SlackActionsConfigSchema = z
  .object({
    messages: z.boolean().optional(),
    reactions: z.boolean().optional(),
    pins: z.boolean().optional(),
    files: z.boolean().optional(),
    memberInfo: z.boolean().optional(),
    emojiList: z.boolean().optional(),
    channelInfo: z.boolean().optional(),
    search: z.boolean().optional(),
    channels: z.boolean().optional(),
  })
  .passthrough();

export const SlackExecApprovalsSchema = z
  .object({
    enabled: z.union([z.boolean(), z.literal('auto')]).optional(),
    approvers: z.array(z.string()).optional(),
    target: z.enum(['dm', 'channel', 'both']).optional(),
    timeoutMs: z.number().int().min(5_000).max(600_000).optional(),
  })
  .passthrough();

export const SlackSlashCommandSchema = z
  .object({
    enabled: z.boolean().optional(),
    name: z.string().min(1).max(32).optional(),
    ephemeral: z.boolean().optional(),
  })
  .passthrough();

export const SlackIdentitySchema = z
  .object({
    username: z.string().min(1).max(80).optional(),
    iconEmoji: z.string().optional(),
    iconUrl: z.string().url().optional(),
  })
  .strict();

export const SlackAccountFieldsSchema = z.object({
  enabled: z.boolean().optional(),
  mode: TransportModeSchema.optional(),
  postAs: PostAsSchema.optional(),
  botToken: z.string().optional(),
  appToken: z.string().optional(),
  signingSecret: z.string().optional(),
  userToken: z.string().optional(),
  userTokenReadOnly: z.boolean().optional(),
  webhookPath: z.string().optional(),
  proxy: z.string().optional(),
  credentialIdentity: z.string().optional(),

  dmPolicy: DmPolicySchema.optional(),
  allowFrom: z.array(z.string()).optional(),
  dm: z
    .object({
      enabled: z.boolean().optional(),
      policy: DmPolicySchema.optional(),
      allowFrom: z.array(z.string()).optional(),
      groupEnabled: z.boolean().optional(),
      groupChannels: z.array(z.string()).optional(),
      historyLimit: z.number().int().min(0).max(200).optional(),
      replyToMode: ReplyToModeSchema.optional(),
    })
    .passthrough()
    .optional(),

  groupPolicy: GroupPolicySchema.optional(),
  groupAllowFrom: z.array(z.string()).optional(),
  channels: z.record(z.string(), SlackChannelRuleSchema).optional(),

  requireMention: z.boolean().optional(),
  requireMentionInBotThreads: z.boolean().optional(),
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
  botLoopProtection: SlackBotLoopProtectionSchema.optional(),

  replyToMode: ReplyToModeSchema.optional(),
  replyToModeByChatType: z
    .object({
      direct: ReplyToModeSchema.optional(),
      group: ReplyToModeSchema.optional(),
      channel: ReplyToModeSchema.optional(),
    })
    .passthrough()
    .optional(),

  historyLimit: z.number().int().min(0).max(200).optional(),
  thread: z
    .object({
      historyScope: z.enum(['thread', 'channel']).optional(),
      initialHistoryLimit: z.number().int().min(0).max(100).optional(),
      inheritRootAttachments: z.boolean().optional(),
    })
    .passthrough()
    .optional(),

  streaming: z.union([z.boolean(), SlackStreamingSchema]).optional(),
  ackReaction: z.string().optional(),
  typingReaction: z.string().optional(),
  textChunkLimit: z.number().int().min(500).max(40_000).optional(),
  mediaMaxMb: z.number().min(1).max(100).optional(),
  unfurlLinks: z.boolean().optional(),
  unfurlMedia: z.boolean().optional(),
  debounceMs: z.number().int().min(0).max(5000).optional(),

  slashCommand: SlackSlashCommandSchema.optional(),
  commands: z
    .object({
      native: z.boolean().optional(),
    })
    .passthrough()
    .optional(),
  execApprovals: SlackExecApprovalsSchema.optional(),
  actions: SlackActionsConfigSchema.optional(),
  events: z
    .object({
      systemEvents: z.boolean().optional(),
      ambientChannels: z.array(z.string()).optional(),
      joinIntro: z.boolean().optional(),
    })
    .passthrough()
    .optional(),
  presenceEvents: SlackPresenceConfigSchema.optional(),
  identity: SlackIdentitySchema.optional(),
  dangerouslyAllowNameMatching: z.boolean().optional(),
});

export const SlackAccountConfigSchema = SlackAccountFieldsSchema.passthrough();

export const SlackConfigSchema = SlackAccountFieldsSchema.extend({
  accounts: z.record(z.string(), SlackAccountConfigSchema).optional(),
}).passthrough();

export type SlackChannelRule = z.infer<typeof SlackChannelRuleSchema>;
export type SlackStreamingConfig = z.infer<typeof SlackStreamingSchema>;
export type SlackActionsConfig = z.infer<typeof SlackActionsConfigSchema>;
export type SlackExecApprovalsConfig = z.infer<typeof SlackExecApprovalsSchema>;
export type SlackAccountConfig = z.infer<typeof SlackAccountConfigSchema>;
export type SlackConfig = z.infer<typeof SlackConfigSchema>;
